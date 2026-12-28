import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import ReactMarkdown from 'react-markdown';
import {
  X, FileText, UserCheck, Link2, Upload, Sparkles, CheckCircle2, RotateCcw,
  AlertTriangle, Clock, ShieldCheck, ExternalLink, Copy, Loader2, Edit2,
  Paperclip, Send, History, Lock, ShieldAlert, Scale, Download, CalendarClock,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import {
  canApproveDirectives,
  canAssignDirectiveSpecialist,
  canManageDirectives,
  canSubmitDirectiveReport,
  canUpdateDirectiveTask,
} from '../../lib/permissions';
import {
  AI_ASSESSMENT_MAP,
  SECURITY_LEVELS,
  checkClientDocumentSecurity,
  extractTextFromFile,
  fmtDateVn,
  getTodayVnStr,
  readFileAsBase64,
} from '../../lib/directiveConstants';
import {
  addDirectiveEvidence,
  compareReportWithAi,
  draftUrgeWithAi,
  extendDirectiveDeadline,
  reopenDirectiveTask,
  reviewDirectiveReport,
  submitDirectiveReport,
  syncLinkedInternalTaskContent,
  updateDirectiveTask,
} from '../../services/directiveService';
import { exportUrgeDraftDocx } from '../../utils/exportDirectiveDocx';
import { PRIORITIES, describeDue, describeStatus, isPaused, isPending, isRunning, isStopped, isWaitingReview, submittedDate } from '../../lib/directiveRules';
import AssignSpecialistModal from './AssignSpecialistModal';
import { Btn, StatusTag } from './DirectiveUi';

export default function DirectiveDetailDrawer({
  taskId,
  onClose,
  profiles = [],
  onEditTask,
  onChanged,
  actions,
  rules,
  refreshKey = 0,
}) {
  const { profile } = useAuth();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [task, setTask] = useState(null);
  const [reports, setReports] = useState([]);
  const [evidences, setEvidences] = useState([]);
  const [linkedInternals, setLinkedInternals] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [activeSubTab, setActiveSubTab] = useState('overview');

  // Modals / Inline States
  const [isAssignOpen, setIsAssignOpen] = useState(false);
  const [showReportForm, setShowReportForm] = useState(false);
  const [reportForm, setReportForm] = useState({
    report_number: '',
    report_date: new Date().toISOString().slice(0, 10),
    summary: '',
    reported_progress: 80,
    difficulties: '',
    proposals: '',
    security_level: 'noi_bo',
  });
  const [reportFile, setReportFile] = useState(null);
  const [submittingReport, setSubmittingReport] = useState(false);

  const [comparingId, setComparingId] = useState(null);
  const [reviewingId, setReviewingId] = useState(null);
  const [reviewNotes, setReviewNotes] = useState({});

  const [evidenceTitle, setEvidenceTitle] = useState('');
  const [evidenceFile, setEvidenceFile] = useState(null);
  const [evidenceSec, setEvidenceSec] = useState('noi_bo');
  const [uploadingEv, setUploadingEv] = useState(false);

  // Governance Approve / Close / Reopen
  const [reopenReason, setReopenReason] = useState('');
  const [reopening, setReopening] = useState(false);

  // Quick Progress & Notes
  const [quickProgress, setQuickProgress] = useState(0);
  const [quickFollowup, setQuickFollowup] = useState('');
  const [quickDiff, setQuickDiff] = useState('');
  const [quickProposal, setQuickProposal] = useState('');
  const [savingQuick, setSavingQuick] = useState(false);

  // AI Draft Urge
  const [urgeDraft, setUrgeDraft] = useState('');
  const [draftingUrge, setDraftingUrge] = useState(false);
  const [syncingLinkId, setSyncingLinkId] = useState(null);

  // Formal Deadline Extension
  const [extNewDueDate, setExtNewDueDate] = useState('');
  const [extDocNumber, setExtDocNumber] = useState('');
  const [extReason, setExtReason] = useState('');
  const [extending, setExtending] = useState(false);
  const [reportExtractedText, setReportExtractedText] = useState('');
  const [autoCompareOnSubmit, setAutoCompareOnSubmit] = useState(true);

  const loadDossier = useCallback(async () => {
    if (!taskId) return;
    setLoading(true);
    try {
      const [taskRes, repRes, evRes, linkRes, logRes] = await Promise.all([
        supabase
          .from('directive_tasks')
          .select(`
            *,
            monitor_specialist:profiles!directive_tasks_monitor_specialist_id_fkey(id, full_name, position),
            office_leader:profiles!directive_tasks_office_leader_id_fkey(id, full_name, position),
            verified_user:profiles!directive_tasks_verified_by_fkey(id, full_name),
            source_document:directive_documents!directive_tasks_source_document_id_fkey(id, doc_code, title, issued_date, storage_url, security_level)
          `)
          .eq('id', taskId)
          .single(),
        supabase
          .from('directive_reports')
          .select('*, submitter:profiles!directive_reports_submitted_by_fkey(id, full_name), reviewer:profiles!directive_reports_reviewer_id_fkey(id, full_name)')
          .eq('directive_task_id', taskId)
          .order('created_at', { ascending: false }),
        supabase
          .from('directive_evidences')
          .select('*, uploader:profiles!directive_evidences_uploaded_by_fkey(id, full_name)')
          .eq('directive_task_id', taskId)
          .order('created_at', { ascending: false }),
        supabase
          .from('directive_task_internal_links')
          .select('id, link_type, notes, created_at, internal_task_id, specialist:profiles!directive_task_internal_links_specialist_id_fkey(id, full_name)')
          .eq('directive_task_id', taskId)
          .order('created_at', { ascending: false }),
        supabase
          .from('directive_audit_logs')
          .select('*')
          .eq('directive_task_id', taskId)
          .order('created_at', { ascending: false })
          .limit(50),
      ]);

      if (taskRes.error) throw taskRes.error;
      const t = taskRes.data;
      setTask(t);
      setQuickProgress(t.progress ?? 0);
      setQuickFollowup(t.followup_notes || '');
      setQuickDiff(t.difficulties || '');
      setQuickProposal(t.proposed_solution || '');

      setReports(repRes.data || []);
      setEvidences(evRes.data || []);
      setAuditLogs(logRes.data || []);

      // Nạp chi tiết các nhiệm vụ nội bộ đã liên kết
      const links = linkRes.data || [];
      const intIds = links.map((l) => l.internal_task_id).filter(Boolean);
      if (intIds.length > 0) {
        const { data: intTasks } = await supabase
          .from('tasks')
          .select('id, code, title, status, progress, due_date, completed_at, assignee:profiles!tasks_assignee_id_fkey(id, full_name)')
          .in('id', intIds);
        const map = new Map((intTasks || []).map((i) => [i.id, i]));
        setLinkedInternals(links.map((l) => ({ ...l, internal_task: map.get(l.internal_task_id) || null })));
      } else {
        setLinkedInternals([]);
      }
    } catch (err) {
      toast.error('Không thể tải hồ sơ nhiệm vụ chỉ đạo: ' + err.message);
    } finally {
      setLoading(false);
    }
  }, [taskId]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadDossier();
    }, 0);
    return () => clearTimeout(timer);
  }, [loadDossier, refreshKey]);

  if (!taskId) return null;

  const canAssign = canAssignDirectiveSpecialist(profile);
  const canApprove = canApproveDirectives(profile);
  const canManage = canManageDirectives(profile);
  const canUpdate = canUpdateDirectiveTask(profile, task);
  const canSubmit = canSubmitDirectiveReport(profile, task);

  const handleSaveQuickUpdate = async () => {
    setSavingQuick(true);
    try {
      await updateDirectiveTask(task.id, {
        progress: Number(quickProgress),
        followup_notes: quickFollowup.trim() || null,
        difficulties: quickDiff.trim() || null,
        proposed_solution: quickProposal.trim() || null,
        business_status:
          task.business_status === 'assigned' && Number(quickProgress) > 0
            ? 'in_progress'
            : task.business_status,
      });
      toast.success('Đã lưu cập nhật theo dõi');
      loadDossier();
      onChanged?.();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSavingQuick(false);
    }
  };

  const handleReportFileSelect = async (file) => {
    setReportFile(file || null);
    setReportExtractedText('');
    if (!file) return;
    try {
      const txt = await extractTextFromFile(file);
      if (txt) {
        setReportExtractedText(txt);
        setReportForm((prev) => ({
          ...prev,
          summary: prev.summary.trim() ? prev.summary : txt.slice(0, 4000),
        }));
        toast.success(`Đã tự động đọc nội dung từ tệp "${file.name}"`);
      }
    } catch {
      // PDF sẽ được đọc trực tiếp bằng Gemini multimodal khi gửi
    }
  };

  const handleSubmitReport = async (e) => {
    e.preventDefault();
    const effectiveSummary =
      reportForm.summary.trim() ||
      reportExtractedText.trim() ||
      (reportFile ? `Báo cáo kết quả theo tệp đính kèm: ${reportFile.name}` : '');

    if (!effectiveSummary) {
      return toast.error('Vui lòng nhập nội dung báo cáo hoặc chọn tệp báo cáo (PDF/Word/Excel).');
    }

    setSubmittingReport(true);
    try {
      const { report } = await submitDirectiveReport({
        directiveTask: task,
        payload: { ...reportForm, summary: effectiveSummary },
        evidenceFile: reportFile,
        profile,
      });
      toast.success('Đã tiếp nhận báo cáo kết quả (trạng thái: Chờ kiểm tra)');

      // Nếu bật tự động AI đối chiếu ngay & tệp không thuộc diện MẬT -> gửi luôn file PDF/text cho AI đọc & đối chiếu!
      if (autoCompareOnSubmit && report?.id) {
        const sec = checkClientDocumentSecurity({
          securityLevel: reportForm.security_level,
          fileName: reportFile?.name || '',
          text: effectiveSummary,
        });
        if (!sec.isSecret) {
          let fileData = null;
          let mimeType = '';
          if (
            reportFile &&
            !reportExtractedText &&
            reportFile.size <= 3.5 * 1024 * 1024 &&
            (reportFile.type === 'application/pdf' || reportFile.type?.startsWith('image/'))
          ) {
            fileData = await readFileAsBase64(reportFile);
            mimeType = reportFile.type;
          }
          try {
            await compareReportWithAi({
              reportId: report.id,
              directiveTaskId: task.id,
              reportNumber: reportForm.report_number,
              reportDate: reportForm.report_date,
              agencyName: task.lead_agency_name,
              reportText: reportExtractedText || effectiveSummary,
              fileData,
              mimeType,
              securityLevel: reportForm.security_level,
              allowAiProcessing: true,
            });
            toast.success('AI đã đọc báo cáo và lập bảng đối chiếu từng yêu cầu & minh chứng');
          } catch (aiErr) {
            toast.error(`Đã lưu báo cáo nhưng AI đối chiếu lỗi: ${aiErr.message}`);
          }
        }
      }

      setShowReportForm(false);
      setReportFile(null);
      setReportExtractedText('');
      setReportForm({
        report_number: '',
        report_date: new Date().toISOString().slice(0, 10),
        summary: '',
        reported_progress: 80,
        difficulties: '',
        proposals: '',
        security_level: 'noi_bo',
      });
      loadDossier();
      onChanged?.();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSubmittingReport(false);
    }
  };

  const handleExtendDeadline = async (e) => {
    e.preventDefault();
    if (!extNewDueDate) return toast.error('Vui lòng chọn thời hạn mới.');
    if (!extReason.trim()) return toast.error('Bắt buộc nhập lý do / căn cứ gia hạn.');
    setExtending(true);
    try {
      await extendDirectiveDeadline({
        directiveTask: task,
        newDueDate: extNewDueDate,
        reason: extReason,
        docNumber: extDocNumber,
        profile,
      });
      toast.success(`Đã gia hạn nhiệm vụ sang ngày ${fmtDateVn(extNewDueDate)} (đã lưu vết lịch sử)`);
      setExtNewDueDate('');
      setExtDocNumber('');
      setExtReason('');
      loadDossier();
      onChanged?.();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setExtending(false);
    }
  };

  const handleRunAiCompare = async (rep) => {
    setComparingId(rep.id);
    try {
      const res = await compareReportWithAi({
        reportId: rep.id,
        directiveTaskId: task.id,
        reportNumber: rep.report_number,
        reportDate: rep.report_date,
        agencyName: rep.agency_name || task.lead_agency_name,
        reportText: rep.summary,
        securityLevel: 'noi_bo',
        allowAiProcessing: true,
      });
      if (res.blocked) {
        toast.error(res.error);
      } else {
        toast.success('AI đã đối chiếu báo cáo theo từng yêu cầu & minh chứng');
        loadDossier();
      }
    } catch (err) {
      toast.error(err.message || 'AI đối chiếu lỗi — bạn vẫn có thể thẩm định thủ công.');
    } finally {
      setComparingId(null);
    }
  };

  const handleReviewReport = async (rep, status) => {
    setReviewingId(rep.id);
    try {
      await reviewDirectiveReport({
        reportId: rep.id,
        directiveTaskId: task.id,
        reviewStatus: status,
        reviewerNotes: reviewNotes[rep.id] || '',
        profile,
      });
      toast.success(status === 'approved' ? 'Đã ghi nhận đạt yêu cầu báo cáo' : 'Đã gửi yêu cầu bổ sung hồ sơ/minh chứng');
      loadDossier();
      onChanged?.();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setReviewingId(null);
    }
  };

  const handleUploadEvidence = async (e) => {
    e.preventDefault();
    if (!evidenceTitle.trim() && !evidenceFile) return toast.error('Vui lòng chọn tệp hoặc nhập tên minh chứng.');
    setUploadingEv(true);
    try {
      await addDirectiveEvidence({
        directiveTaskId: task.id,
        title: evidenceTitle.trim() || evidenceFile?.name,
        securityLevel: evidenceSec,
        file: evidenceFile,
        profile,
      });
      toast.success('Đã bổ sung tài liệu minh chứng');
      setEvidenceTitle('');
      setEvidenceFile(null);
      loadDossier();
      onChanged?.();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setUploadingEv(false);
    }
  };

  const handleReopen = async () => {
    if (!reopenReason.trim()) return toast.error('Bắt buộc nhập lý do mở lại nhiệm vụ.');
    setReopening(true);
    try {
      await reopenDirectiveTask({
        directiveTaskId: task.id,
        reopenReason,
        profile,
      });
      toast.success('Đã mở lại theo dõi nhiệm vụ chỉ đạo');
      setReopenReason('');
      loadDossier();
      onChanged?.();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setReopening(false);
    }
  };

  const handleDraftUrge = async () => {
    setDraftingUrge(true);
    try {
      const res = await draftUrgeWithAi({ directiveTaskId: task.id });
      setUrgeDraft(res.draft || '');
      toast.success('Đã sinh dự thảo Công văn đôn đốc đúng mẫu VPĐU (chưa phát hành chính thức)');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setDraftingUrge(false);
    }
  };

  const handleSyncInternalContent = async (internalTaskId) => {
    setSyncingLinkId(internalTaskId);
    try {
      await syncLinkedInternalTaskContent({ directiveTask: task, internalTaskId });
      toast.success('Đã cập nhật đầy đủ nội dung chỉ đạo & trích dẫn nguyên văn sang Nhiệm vụ của chuyên viên!');
      loadDossier();
    } catch (err) {
      toast.error(err.message || 'Không thể đồng bộ nội dung (chỉ người giao việc hoặc Admin được cập nhật nội dung NV nội bộ)');
    } finally {
      setSyncingLinkId(null);
    }
  };

  const today = getTodayVnStr();
  const dossier = task ? { ...task, directive_evidences: evidences } : null;
  const ledgerRows = task
    ? [
        ['Nguồn giao', task.directive_source],
        ['Mức độ', task.priority && task.priority !== 'thuong' ? PRIORITIES[task.priority] : ''],
        ['Lĩnh vực', task.field_area],
        ['Văn bản ghi hạn', task.due_text ? `“${task.due_text}”` : ''],
        ['Ngày nộp kết quả', submittedDate(task) ? fmtDateVn(submittedDate(task)) : ''],
        ['Người xác nhận', task.confirmed_by_name],
        ['Lý do chậm', task.delay_reason ? `${task.delay_reason}${task.delay_kind ? ` (${task.delay_kind.toLowerCase()})` : ''}` : ''],
        [isPaused(task) ? 'Lý do tạm dừng' : 'Lý do không theo dõi', task.stop_reason],
        ['Gợi ý', task.suggestion],
      ].filter(([, v]) => v)
    : [];

  return (
    <>
      <div className="fixed inset-0 z-[65] bg-slate-900/50 backdrop-blur-[2px] flex justify-end" onClick={onClose}>
        <div
          className="w-full max-w-4xl bg-white dark:bg-[#0f172a] h-full shadow-2xl border-l border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden"
          onClick={(e) => e.stopPropagation()}
        >
          {/* Top Bar */}
          <div className="px-5 py-4 bg-gradient-to-r from-[#b91c1c] to-[#991b1b] text-white flex items-start justify-between gap-3 shrink-0">
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2 mb-1">
                <span className="px-2.5 py-0.5 rounded-lg bg-white/20 text-[11px] font-black tracking-wide">
                  {task?.task_code || '...'}
                </span>
                {task?.tracking_closed && (
                  <span className="px-2 py-0.5 rounded-lg bg-emerald-500 text-white text-[10px] font-black flex items-center gap-1">
                    <Lock size={11} /> KẾT THÚC THEO DÕI
                  </span>
                )}
                {task?.needs_reopen_review && (
                  <span className="px-2 py-0.5 rounded-lg bg-amber-400 text-slate-900 text-[10px] font-black">
                    ⚠️ Có văn bản mới cần xem xét mở lại
                  </span>
                )}
              </div>
              <h2 className="text-[16px] sm:text-[18px] font-black leading-snug line-clamp-2">
                {task?.title || 'Đang tải hồ sơ...'}
              </h2>
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              {canManage && task && !task.tracking_closed && (
                <button
                  onClick={() => onEditTask?.(task)}
                  className="p-2 rounded-xl bg-white/15 hover:bg-white/25 transition-colors"
                  title="Chỉnh sửa nhiệm vụ"
                >
                  <Edit2 size={16} />
                </button>
              )}
              <button
                onClick={onClose}
                className="p-2 rounded-xl bg-white/15 hover:bg-white/25 transition-colors"
                title="Đóng hồ sơ"
              >
                <X size={18} />
              </button>
            </div>
          </div>

          {/* Thao tác chính theo tình trạng của việc */}
          {task && !loading && !task.tracking_closed && (canUpdate || canApprove) && (
            <div className="px-5 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap gap-2 shrink-0">
              {isPending(task) && (canManage || canApprove) && (
                <Btn kind="primary" onClick={() => actions.reviewTask(dossier)}>Duyệt việc này</Btn>
              )}
              {isRunning(task) && (
                <>
                  <Btn kind="primary" onClick={() => actions.progress(dossier)}>Cập nhật tiến độ</Btn>
                  <Btn onClick={() => actions.complete(dossier)}>Đã xong</Btn>
                  {actions.canUrge(task) && <Btn onClick={() => actions.urge(task.lead_agency_name, [dossier])}>Đôn đốc</Btn>}
                </>
              )}
              {isWaitingReview(task) && canApprove && (
                <Btn kind="primary" onClick={() => actions.complete(dossier)}>Kiểm tra, xác nhận</Btn>
              )}
              {(canManage || canApprove) && (
                <>
                  {isRunning(task) && <Btn kind="quiet" onClick={() => actions.pause(dossier)}>Tạm dừng</Btn>}
                  {isPaused(task) && <Btn kind="primary" onClick={() => actions.resume(dossier)}>Tiếp tục thực hiện</Btn>}
                  {!isPending(task) && !isStopped(task) && <Btn kind="quiet" onClick={() => actions.stop(dossier)}>Dừng theo dõi</Btn>}
                  {isStopped(task) && <Btn onClick={() => actions.restore(dossier)}>Đưa lại vào danh sách chờ duyệt</Btn>}
                </>
              )}
            </div>
          )}

          {/* Sub-tabs */}
          <div className="px-5 pt-2.5 border-b border-slate-200 dark:border-slate-800 flex items-center gap-1 overflow-x-auto bg-slate-50/70 dark:bg-slate-900/50 shrink-0">
            {[
              { id: 'overview', label: 'Hồ sơ & Liên kết', icon: FileText },
              { id: 'reports', label: `Báo cáo & Đối chiếu AI (${reports.length})`, icon: Scale },
              { id: 'evidences', label: `Minh chứng (${evidences.length})`, icon: Paperclip },
              { id: 'urge', label: 'Đôn đốc & Phê duyệt', icon: ShieldCheck },
              { id: 'history', label: `Diễn biến (${auditLogs.length})`, icon: History },
            ].map((t) => {
              const Icon = t.icon;
              const active = activeSubTab === t.id;
              return (
                <button
                  key={t.id}
                  onClick={() => setActiveSubTab(t.id)}
                  className={`flex items-center gap-1.5 px-3.5 py-2.5 text-[12px] font-extrabold border-b-2 whitespace-nowrap transition-colors ${
                    active
                      ? 'border-[#b91c1c] text-[#b91c1c] dark:text-red-400'
                      : 'border-transparent text-slate-500 hover:text-slate-800 dark:hover:text-slate-200'
                  }`}
                >
                  <Icon size={14} />
                  <span>{t.label}</span>
                </button>
              );
            })}
          </div>

          {/* Body */}
          <div className="flex-1 overflow-y-auto p-5 space-y-5">
            {loading || !task ? (
              <div className="py-16 flex flex-col items-center justify-center text-slate-400">
                <Loader2 size={28} className="animate-spin mb-2" />
                <p className="text-[12px] font-bold">Đang tải hồ sơ nhiệm vụ chỉ đạo...</p>
              </div>
            ) : (
              <>
                {/* ── TAB 1: OVERVIEW & LINKED INTERNAL TASK ── */}
                {activeSubTab === 'overview' && (
                  <div className="space-y-5">
                    {/* Status Row */}
                    <div className="flex flex-wrap items-center gap-2">
                      <StatusTag status={describeStatus(task, today, rules)} />
                      <span className="text-[14px] font-semibold text-slate-700 dark:text-slate-200">
                        {task.due_date ? `Hạn ${fmtDateVn(task.due_date)}` : task.task_kind === 'thuong_xuyen' ? 'Việc thường xuyên' : 'Chưa có hạn'}
                        {describeDue(task, today, rules) ? ` (${describeDue(task, today, rules).toLowerCase()})` : ''}
                      </span>
                      <span className="px-3 py-1 rounded-full text-[12px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                        Tiến độ cơ quan: {task.progress}%
                      </span>
                    </div>

                    {/* Grid Metadata */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200/80 dark:border-slate-700/60 text-[13px]">
                      <div>
                        <p className="text-[10px] font-black uppercase text-slate-400">Chủ thể giao nhiệm vụ</p>
                        <p className="font-bold text-slate-800 dark:text-white mt-0.5">{task.issuing_body}</p>
                      </div>
                      <div>
                        <p className="text-[10px] font-black uppercase text-slate-400">Cơ quan chủ trì thực hiện</p>
                        <p className="font-extrabold text-[#b91c1c] dark:text-red-400 mt-0.5">{task.lead_agency_name}</p>
                      </div>
                      <div>
                        <p className="text-[10px] font-black uppercase text-slate-400">Cơ quan phối hợp</p>
                        <p className="font-medium text-slate-700 dark:text-slate-300 mt-0.5">
                          {task.coordinating_agency_names?.length ? task.coordinating_agency_names.join(', ') : 'Không có'}
                        </p>
                      </div>
                      <div>
                        <p className="text-[10px] font-black uppercase text-slate-400">Lãnh đạo Đảng ủy phụ trách</p>
                        <p className="font-medium text-slate-700 dark:text-slate-300 mt-0.5">{task.supervising_leader_name || '—'}</p>
                      </div>
                      <div>
                        <p className="text-[10px] font-black uppercase text-slate-400">Lãnh đạo Văn phòng phụ trách</p>
                        <p className="font-medium text-slate-700 dark:text-slate-300 mt-0.5">{task.office_leader?.full_name || 'Chưa phân công'}</p>
                      </div>
                      <div>
                        <p className="text-[10px] font-black uppercase text-slate-400">Chuyên viên VP theo dõi</p>
                        <div className="flex items-center gap-2 mt-0.5">
                          <span className="font-bold text-blue-700 dark:text-blue-400">
                            {task.monitor_specialist?.full_name || 'Chưa phân công'}
                          </span>
                          {canAssign && !task.tracking_closed && (
                            <button
                              onClick={() => setIsAssignOpen(true)}
                              className="px-2.5 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold flex items-center gap-1"
                            >
                              <UserCheck size={12} /> Giao chuyên viên theo dõi
                            </button>
                          )}
                        </div>
                      </div>
                      <div>
                        <p className="text-[10px] font-black uppercase text-slate-400">Ngày giao / Thời hạn</p>
                        <p className="font-medium text-slate-700 dark:text-slate-300 mt-0.5">
                          {fmtDateVn(task.assigned_date)} → <strong>{fmtDateVn(task.due_date)}</strong>
                          {task.original_due_date && task.due_date && task.original_due_date !== task.due_date && (
                            <span className="ml-1.5 text-[11px] text-amber-700 dark:text-amber-400 font-bold">
                              (Hạn gốc: {fmtDateVn(task.original_due_date)} • Đã gia hạn {auditLogs.filter((l) => l.action_type === 'extend_deadline').length || 1} lần)
                            </span>
                          )}
                        </p>
                      </div>
                      <div>
                        <p className="text-[10px] font-black uppercase text-slate-400">Văn bản chỉ đạo nguồn</p>
                        <p className="font-medium text-slate-700 dark:text-slate-300 mt-0.5">
                          {task.source_doc_number || task.source_document?.doc_code || '—'}
                          {task.source_page_section ? ` (${task.source_page_section})` : ''}
                        </p>
                      </div>
                    </div>

                    {ledgerRows.length > 0 && (
                      <dl className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-[14px]">
                        {ledgerRows.map(([label, value]) => (
                          <div key={label}>
                            <dt className="text-[13px] text-slate-500 dark:text-slate-400">{label}</dt>
                            <dd className="font-semibold text-slate-800 dark:text-slate-100">{value}</dd>
                          </div>
                        ))}
                      </dl>
                    )}

                    {task.confirm_points?.length > 0 && !task.tracking_closed && (
                      <div className="p-3.5 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-[14px]">
                        <p className="font-bold mb-1">Điểm cần xác nhận</p>
                        <ul className="list-disc pl-5 space-y-1">{task.confirm_points.map((c) => <li key={c}>{c}</li>)}</ul>
                      </div>
                    )}

                    {/* Nội dung chỉ đạo & Trích dẫn nguyên văn */}
                    <div className="space-y-3">
                      <div>
                        <p className="text-[11px] font-black uppercase text-slate-500 mb-1">Nội dung chỉ đạo</p>
                        <div className="p-3.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[13px] whitespace-pre-wrap leading-relaxed">
                          {task.content}
                        </div>
                      </div>

                      {task.source_citation && (
                        <div className="p-3.5 rounded-xl bg-amber-50/70 dark:bg-amber-900/15 border-l-4 border-amber-500 text-[12px]">
                          <p className="font-black text-amber-800 dark:text-amber-300 uppercase text-[10px] mb-1">
                            Trích dẫn nguyên văn từ văn bản nguồn {task.source_page_section ? `— ${task.source_page_section}` : ''}
                          </p>
                          <p className="italic text-slate-700 dark:text-slate-300">“{task.source_citation}”</p>
                        </div>
                      )}

                      {(task.extra_citations || []).map((c, i) => (
                        <div key={i} className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/40 border-l-4 border-slate-300 text-[13px]">
                          <p className="font-bold mb-1">
                            Căn cứ bổ sung: {c.so || '[...]'}{c.ngay ? ` ngày ${fmtDateVn(c.ngay)}` : ''}{c.muc ? ` (${c.muc})` : ''}
                          </p>
                          {c.trich && <p className="italic text-slate-700 dark:text-slate-300">“{c.trich}”</p>}
                        </div>
                      ))}

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700">
                          <p className="text-[10px] font-black uppercase text-slate-400 mb-1">Sản phẩm yêu cầu</p>
                          <p className="text-[13px] font-medium">{task.required_product || 'Chưa ghi rõ'}</p>
                        </div>
                        <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-700">
                          <p className="text-[10px] font-black uppercase text-slate-400 mb-1">Chỉ tiêu cụ thể</p>
                          {task.required_indicators?.length > 0 ? (
                            <ul className="text-[12px] space-y-1 list-disc pl-4">
                              {task.required_indicators.map((ind, i) => <li key={i}>{ind}</li>)}
                            </ul>
                          ) : (
                            <p className="text-[12px] text-slate-400 italic">Chưa khai báo chỉ tiêu định lượng</p>
                          )}
                        </div>
                      </div>
                    </div>

                    {/* Liên kết Nhiệm vụ nội bộ Văn phòng (Mục 3) */}
                    <div className="p-4 rounded-2xl border border-blue-200 dark:border-blue-800/50 bg-blue-50/40 dark:bg-blue-900/10 space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <Link2 size={16} className="text-blue-600" />
                          <h4 className="text-[13px] font-black text-slate-800 dark:text-white">
                            Nhiệm vụ nội bộ Văn phòng được liên kết (Theo dõi / Đôn đốc)
                          </h4>
                        </div>
                        {canAssign && !task.tracking_closed && (
                          <button
                            onClick={() => setIsAssignOpen(true)}
                            className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold"
                          >
                            + Giao chuyên viên & tạo NV nội bộ
                          </button>
                        )}
                      </div>

                      {linkedInternals.length === 0 ? (
                        <p className="text-[12px] text-slate-500 italic">
                          Chưa có nhiệm vụ nội bộ nào liên kết. Lãnh đạo Văn phòng có thể bấm “Giao chuyên viên theo dõi” để tạo nhiệm vụ nội bộ tương ứng.
                        </p>
                      ) : (
                        <div className="space-y-2">
                          {linkedInternals.map((lnk) => (
                            <div
                              key={lnk.id}
                              className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
                            >
                              <div className="min-w-0">
                                <div className="flex items-center gap-2 flex-wrap">
                                  <span className="text-[11px] font-black text-blue-700 dark:text-blue-400">
                                    [{lnk.internal_task?.code || 'NV Nội bộ'}]
                                  </span>
                                  <span className="text-[12px] font-bold text-slate-800 dark:text-white truncate">
                                    {lnk.internal_task?.title || 'Nhiệm vụ theo dõi nội bộ'}
                                  </span>
                                </div>
                                <p className="text-[11px] text-slate-500 mt-0.5">
                                  Chuyên viên: <strong>{lnk.internal_task?.assignee?.full_name || lnk.specialist?.full_name || '—'}</strong> •
                                  Trạng thái NV nội bộ (độc lập):{' '}
                                  <strong className={lnk.internal_task?.status === 'completed' ? 'text-emerald-600' : 'text-blue-600'}>
                                    {lnk.internal_task?.status === 'completed' ? 'Chuyên viên đã hoàn thành theo dõi' : `Đang xử lý (${lnk.internal_task?.progress ?? 0}%)`}
                                  </strong>
                                </p>
                              </div>
                              {lnk.internal_task?.id && (
                                <div className="flex items-center gap-1.5 shrink-0">
                                  {canAssign && (
                                    <button
                                      disabled={syncingLinkId === lnk.internal_task.id}
                                      onClick={() => handleSyncInternalContent(lnk.internal_task.id)}
                                      className="px-2.5 py-1.5 rounded-lg bg-emerald-50 dark:bg-emerald-900/30 hover:bg-emerald-100 text-[11px] font-bold text-emerald-700 dark:text-emerald-300 flex items-center gap-1"
                                      title="Cập nhật tên, nội dung chỉ đạo & trích dẫn nguyên văn vào nhiệm vụ nội bộ này"
                                    >
                                      {syncingLinkId === lnk.internal_task.id ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}
                                      Đồng bộ nội dung
                                    </button>
                                  )}
                                  <button
                                    onClick={() => navigate(`/all-tasks?open=${lnk.internal_task.id}`)}
                                    className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-blue-50 text-[11px] font-bold text-blue-600 flex items-center gap-1"
                                  >
                                    Mở NV nội bộ <ExternalLink size={12} />
                                  </button>
                                </div>
                              )}
                            </div>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Cập nhật nhanh tiến độ, đôn đốc, khó khăn */}
                    {canUpdate && (
                      <div className="p-4 rounded-2xl border border-slate-200 dark:border-slate-700 space-y-3">
                        <h4 className="text-[12px] font-black uppercase tracking-wider text-slate-600 dark:text-slate-300">
                          Cập nhật tiến độ & ghi chú theo dõi
                        </h4>
                        <div>
                          <div className="flex items-center justify-between text-[12px] font-bold mb-1">
                            <span>Tiến độ thực hiện của cơ quan chủ trì</span>
                            <span className="text-blue-600">{quickProgress}%</span>
                          </div>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            step={5}
                            value={quickProgress}
                            onChange={(e) => setQuickProgress(Number(e.target.value))}
                            className="w-full accent-blue-600"
                          />
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                          <div>
                            <label className="block text-[10px] font-extrabold uppercase text-slate-400 mb-1">Nội dung cần tiếp tục đôn đốc</label>
                            <textarea
                              rows={2}
                              value={quickFollowup}
                              onChange={(e) => setQuickFollowup(e.target.value)}
                              className="w-full px-3 py-2 text-[12px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-extrabold uppercase text-slate-400 mb-1">Khó khăn, vướng mắc</label>
                            <textarea
                              rows={2}
                              value={quickDiff}
                              onChange={(e) => setQuickDiff(e.target.value)}
                              className="w-full px-3 py-2 text-[12px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-extrabold uppercase text-slate-400 mb-1">Đề xuất xử lý</label>
                            <textarea
                              rows={2}
                              value={quickProposal}
                              onChange={(e) => setQuickProposal(e.target.value)}
                              className="w-full px-3 py-2 text-[12px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
                            />
                          </div>
                        </div>
                        <div className="flex justify-end">
                          <button
                            onClick={handleSaveQuickUpdate}
                            disabled={savingQuick}
                            className="px-4 py-2 rounded-xl bg-slate-900 dark:bg-blue-600 text-white text-[12px] font-bold flex items-center gap-1.5"
                          >
                            {savingQuick && <Loader2 size={13} className="animate-spin" />}
                            Lưu cập nhật theo dõi
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* ── TAB 2: REPORTS & AI COMPARISON (Mục 8) ── */}
                {activeSubTab === 'reports' && (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <h3 className="text-[14px] font-black text-slate-800 dark:text-white">
                          Tiếp nhận báo cáo kết quả & Đối chiếu AI
                        </h3>
                        <p className="text-[11px] text-slate-500">
                          AI lập bảng đối chiếu từng yêu cầu với báo cáo và minh chứng; AI không tự động phê duyệt hoàn thành.
                        </p>
                      </div>
                      {canSubmit && (
                        <button
                          onClick={() => setShowReportForm((v) => !v)}
                          className="px-3.5 py-2 rounded-xl bg-[#b91c1c] hover:bg-[#991b1b] text-white text-[12px] font-bold flex items-center gap-1.5 shrink-0"
                        >
                          <Upload size={14} /> {showReportForm ? 'Ẩn biểu mẫu' : 'Tiếp nhận báo cáo'}
                        </button>
                      )}
                    </div>

                    {showReportForm && (
                      <form onSubmit={handleSubmitReport} className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-3">
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                          <div>
                            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Số báo cáo</label>
                            <input
                              className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[12px]"
                              value={reportForm.report_number}
                              onChange={(e) => setReportForm({ ...reportForm, report_number: e.target.value })}
                              placeholder="VD: 45/BC-UBND"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Ngày báo cáo</label>
                            <input
                              type="date"
                              className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[12px]"
                              value={reportForm.report_date}
                              onChange={(e) => setReportForm({ ...reportForm, report_date: e.target.value })}
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Tiến độ tự báo cáo (%)</label>
                            <input
                              type="number"
                              min={0}
                              max={100}
                              className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[12px]"
                              value={reportForm.reported_progress}
                              onChange={(e) => setReportForm({ ...reportForm, reported_progress: Number(e.target.value) })}
                            />
                          </div>
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                            Nội dung kết quả thực hiện (tự điền khi chọn tệp Word/Excel, hoặc để trống nếu tải tệp PDF cho AI tự đọc)
                          </label>
                          <textarea
                            rows={4}
                            className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[12px]"
                            value={reportForm.summary}
                            onChange={(e) => setReportForm({ ...reportForm, summary: e.target.value })}
                            placeholder="Dán nội dung báo cáo hoặc chỉ cần chọn tệp PDF/Word báo cáo bên dưới..."
                          />
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <div>
                            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                              Tải tệp báo cáo / minh chứng (PDF, DOCX, XLSX, TXT — phi mật)
                            </label>
                            <input
                              type="file"
                              accept=".pdf,.doc,.docx,.xls,.xlsx,.txt,.png,.jpg,.jpeg"
                              onChange={(e) => handleReportFileSelect(e.target.files?.[0] || null)}
                              className="w-full text-[12px]"
                            />
                            {reportFile && (
                              <p className="text-[11px] text-emerald-600 font-bold mt-1">
                                ✓ Đã chọn: {reportFile.name} {reportExtractedText ? '(đã trích xuất nội dung)' : '(AI sẽ đọc trực tiếp tệp)'}
                              </p>
                            )}
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Phạm vi bảo mật tệp</label>
                            <select
                              className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[12px]"
                              value={reportForm.security_level}
                              onChange={(e) => setReportForm({ ...reportForm, security_level: e.target.value })}
                            >
                              {SECURITY_LEVELS.map((s) => (
                                <option key={s.value} value={s.value}>{s.label}</option>
                              ))}
                            </select>
                          </div>
                        </div>
                        {!['mat', 'toi_mat', 'tuyet_mat'].includes(reportForm.security_level) && (
                          <label className="flex items-center gap-2 text-[12px] font-bold text-indigo-700 dark:text-indigo-300 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={autoCompareOnSubmit}
                              onChange={(e) => setAutoCompareOnSubmit(e.target.checked)}
                              className="w-4 h-4 rounded text-indigo-600"
                            />
                            Tự động chạy AI đọc tệp &amp; đối chiếu từng yêu cầu ngay sau khi gửi báo cáo
                          </label>
                        )}
                        <div className="flex justify-end gap-2">
                          <button type="button" onClick={() => setShowReportForm(false)} className="px-3.5 py-2 rounded-xl border text-[12px] font-bold">
                            Hủy
                          </button>
                          <button
                            type="submit"
                            disabled={submittingReport}
                            className="px-4 py-2 rounded-xl bg-blue-600 text-white text-[12px] font-bold flex items-center gap-1.5"
                          >
                            {submittingReport && <Loader2 size={13} className="animate-spin" />}
                            {autoCompareOnSubmit ? 'Gửi báo cáo & AI đối chiếu ngay' : 'Gửi báo cáo'}
                          </button>
                        </div>
                      </form>
                    )}

                    {reports.length === 0 ? (
                      <div className="py-10 text-center rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 text-slate-400 text-[13px]">
                        Chưa có báo cáo kết quả nào được tiếp nhận cho nhiệm vụ này.
                      </div>
                    ) : (
                      <div className="space-y-4">
                        {reports.map((rep) => {
                          const aiMeta = rep.ai_assessment ? AI_ASSESSMENT_MAP[rep.ai_assessment] : null;
                          const compTable = rep.ai_comparison?.comparison_table || [];
                          return (
                            <div key={rep.id} className="p-4 rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900/70 space-y-3">
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <div>
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="font-black text-[13px] text-slate-800 dark:text-white">
                                      Báo cáo {rep.report_number || '(không số)'}
                                    </span>
                                    <span className="text-[11px] text-slate-500">• Ngày {fmtDateVn(rep.report_date)}</span>
                                    <span className="text-[11px] font-bold text-slate-600 dark:text-slate-300">
                                      • {rep.agency_name || task.lead_agency_name}
                                    </span>
                                  </div>
                                  <div className="flex items-center gap-2 mt-1 flex-wrap">
                                    <span className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold ${
                                      rep.review_status === 'approved'
                                        ? 'bg-emerald-100 text-emerald-700'
                                        : rep.review_status === 'needs_supplement'
                                        ? 'bg-orange-100 text-orange-700'
                                        : 'bg-violet-100 text-violet-700'
                                    }`}>
                                      Thẩm định: {rep.review_status === 'approved' ? 'Đạt yêu cầu' : rep.review_status === 'needs_supplement' ? 'Yêu cầu bổ sung' : 'Chờ kiểm tra'}
                                    </span>
                                    {aiMeta && (
                                      <span className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold border ${aiMeta.color}`}>
                                        AI tham khảo: {aiMeta.label}
                                      </span>
                                    )}
                                  </div>
                                </div>

                                {profile?.role !== 'viewer' && (
                                  <button
                                    onClick={() => handleRunAiCompare(rep)}
                                    disabled={comparingId === rep.id}
                                    className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold flex items-center gap-1.5"
                                  >
                                    {comparingId === rep.id ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
                                    AI đối chiếu kết quả
                                  </button>
                                )}
                              </div>

                              <p className="text-[13px] text-slate-700 dark:text-slate-300 whitespace-pre-wrap bg-slate-50 dark:bg-slate-800/60 p-3 rounded-xl">
                                {rep.summary}
                              </p>

                              {/* Bảng đối chiếu AI */}
                              {rep.ai_comparison && (
                                <div className="p-3.5 rounded-xl bg-indigo-50/60 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800/50 space-y-2.5">
                                  <p className="text-[11px] font-black uppercase text-indigo-800 dark:text-indigo-300 flex items-center gap-1.5">
                                    <Sparkles size={13} /> Bảng đối chiếu AI theo từng yêu cầu & minh chứng
                                  </p>
                                  {rep.ai_comparison.executive_summary && (
                                    <p className="text-[12px] text-slate-700 dark:text-slate-300">{rep.ai_comparison.executive_summary}</p>
                                  )}
                                  {compTable.length > 0 && (
                                    <div className="overflow-x-auto">
                                      <table className="w-full text-[11px] border-collapse">
                                        <thead>
                                          <tr className="bg-indigo-100/70 dark:bg-indigo-900/40 text-left">
                                            <th className="p-2 font-bold">Tiêu chí</th>
                                            <th className="p-2 font-bold">Yêu cầu chỉ đạo</th>
                                            <th className="p-2 font-bold">Nội dung báo cáo</th>
                                            <th className="p-2 font-bold">Minh chứng</th>
                                            <th className="p-2 font-bold">Đánh giá</th>
                                          </tr>
                                        </thead>
                                        <tbody className="divide-y divide-indigo-100 dark:divide-indigo-900/40">
                                          {compTable.map((row, idx) => {
                                            const st = AI_ASSESSMENT_MAP[row.status] || AI_ASSESSMENT_MAP.insufficient_basis;
                                            return (
                                              <tr key={idx}>
                                                <td className="p-2 font-bold">{row.criterion}</td>
                                                <td className="p-2">{row.directive_requirement}</td>
                                                <td className="p-2">{row.report_content}</td>
                                                <td className="p-2">{row.evidence_status}</td>
                                                <td className="p-2">
                                                  <span className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${st.color}`}>
                                                    {st.label}
                                                  </span>
                                                </td>
                                              </tr>
                                            );
                                          })}
                                        </tbody>
                                      </table>
                                    </div>
                                  )}
                                  {rep.ai_supplement_suggestions && (
                                    <div className="text-[11px] bg-white/80 dark:bg-slate-900/60 p-2.5 rounded-lg whitespace-pre-wrap">
                                      <strong>Đề xuất bổ sung & hướng xử lý:</strong>
                                      <div className="mt-1">{rep.ai_supplement_suggestions}</div>
                                    </div>
                                  )}
                                  <p className="text-[10px] italic text-slate-500">
                                    Lưu ý: AI chỉ hỗ trợ đối chiếu tham khảo, không tự động phê duyệt hoàn thành nhiệm vụ.
                                  </p>
                                </div>
                              )}

                              {/* Khu vực Văn phòng kiểm tra, phản hồi báo cáo */}
                              {(canManage || canApprove || task.monitor_specialist_id === profile?.id) && !task.tracking_closed && (
                                <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-2">
                                  <input
                                    className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px]"
                                    placeholder="Ý kiến kiểm tra / nội dung yêu cầu cơ quan bổ sung..."
                                    value={reviewNotes[rep.id] ?? rep.reviewer_notes ?? ''}
                                    onChange={(e) => setReviewNotes({ ...reviewNotes, [rep.id]: e.target.value })}
                                  />
                                  <div className="flex flex-wrap gap-2">
                                    <button
                                      disabled={reviewingId === rep.id}
                                      onClick={() => handleReviewReport(rep, 'approved')}
                                      className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold"
                                    >
                                      Ghi nhận báo cáo đạt
                                    </button>
                                    <button
                                      disabled={reviewingId === rep.id}
                                      onClick={() => handleReviewReport(rep, 'needs_supplement')}
                                      className="px-3 py-1.5 rounded-lg bg-orange-500 hover:bg-orange-600 text-white text-[11px] font-bold"
                                    >
                                      Yêu cầu bổ sung hồ sơ/minh chứng
                                    </button>
                                  </div>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* ── TAB 3: EVIDENCES ── */}
                {activeSubTab === 'evidences' && (
                  <div className="space-y-4">
                    {canSubmit && (
                      <form onSubmit={handleUploadEvidence} className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-3">
                        <h4 className="text-[12px] font-black uppercase text-slate-600 dark:text-slate-300">Bổ sung tài liệu minh chứng</h4>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                          <input
                            className="px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[12px]"
                            placeholder="Tên tài liệu minh chứng..."
                            value={evidenceTitle}
                            onChange={(e) => setEvidenceTitle(e.target.value)}
                          />
                          <select
                            className="px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[12px]"
                            value={evidenceSec}
                            onChange={(e) => setEvidenceSec(e.target.value)}
                          >
                            {SECURITY_LEVELS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                          </select>
                          <input type="file" onChange={(e) => setEvidenceFile(e.target.files?.[0] || null)} className="text-[12px]" />
                        </div>
                        <div className="flex justify-end">
                          <button
                            type="submit"
                            disabled={uploadingEv}
                            className="px-4 py-2 rounded-xl bg-blue-600 text-white text-[12px] font-bold flex items-center gap-1.5"
                          >
                            {uploadingEv ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
                            Tải lên minh chứng
                          </button>
                        </div>
                      </form>
                    )}

                    {evidences.length === 0 ? (
                      <div className="py-10 text-center rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 text-slate-400 text-[13px]">
                        Chưa có tài liệu minh chứng đính kèm.
                      </div>
                    ) : (
                      <div className="space-y-2.5">
                        {evidences.map((ev) => (
                          <div key={ev.id} className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-3">
                            <div className="min-w-0">
                              <p className="text-[13px] font-bold text-slate-800 dark:text-white truncate">{ev.title}</p>
                              <p className="text-[11px] text-slate-500">
                                {ev.file_name || 'Ghi nhận hồ sơ'} • {ev.evidence_date ? `Ngày: ${fmtDateVn(ev.evidence_date)}` : `Tải lên: ${fmtDateVn(ev.created_at)}`}
                              </p>
                            </div>
                            {ev.storage_url && (
                              <a
                                href={ev.storage_url}
                                target="_blank"
                                rel="noreferrer"
                                className="px-3 py-1.5 rounded-lg bg-blue-50 text-blue-700 text-[11px] font-bold flex items-center gap-1 shrink-0"
                              >
                                Xem tệp <ExternalLink size={12} />
                              </a>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {/* ── TAB 4: URGING & APPROVAL / REOPEN GOVERNANCE ── */}
                {activeSubTab === 'urge' && (
                  <div className="space-y-5">
                    {/* Dự thảo văn bản đôn đốc AI */}
                    {profile?.role !== 'viewer' && profile?.role !== 'agency' && (
                      <div className="p-4 rounded-2xl border border-amber-200 dark:border-amber-800/50 bg-amber-50/40 dark:bg-amber-900/10 space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <h4 className="text-[13px] font-black text-slate-800 dark:text-white">
                              Công văn đôn đốc theo mẫu chuẩn VPĐU xã Trà Bồng
                            </h4>
                            <p className="text-[11px] text-slate-500">
                              Tải ngay file Word (.docx) đúng mẫu công văn đôn đốc hoặc để AI hoàn thiện thêm — KHÔNG tự động phát hành chính thức.
                            </p>
                          </div>
                          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                exportUrgeDraftDocx({ task, draftMarkdown: '' });
                                toast.success('Đã tải file Word (.docx) đúng mẫu Công văn đôn đốc VPĐU xã Trà Bồng');
                              }}
                              className="px-3 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-[12px] font-bold flex items-center gap-1.5"
                            >
                              <Download size={13} /> Tải ngay mẫu đôn đốc (.docx)
                            </button>
                            <button
                              onClick={handleDraftUrge}
                              disabled={draftingUrge}
                              className="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-[12px] font-bold flex items-center gap-1.5"
                            >
                              {draftingUrge ? <Loader2 size={13} className="animate-spin" /> : <Send size={13} />}
                              AI soạn dự thảo theo mẫu
                            </button>
                          </div>
                        </div>

                        {urgeDraft && (
                          <div className="space-y-2">
                            <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 prose prose-sm dark:prose-invert max-w-none text-[13px]">
                              <ReactMarkdown>{urgeDraft}</ReactMarkdown>
                            </div>
                            <div className="flex flex-wrap gap-2">
                              <button
                                onClick={() => {
                                  exportUrgeDraftDocx({ task, draftMarkdown: urgeDraft });
                                  toast.success('Đã tải file Word (.docx) chuẩn thể thức văn bản Đảng');
                                }}
                                className="px-3.5 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-[11px] font-bold flex items-center gap-1.5"
                              >
                                <Download size={12} /> Tải file Word (.docx) chuẩn văn bản Đảng
                              </button>
                              <button
                                onClick={() => { navigator.clipboard.writeText(urgeDraft); toast.success('Đã sao chép dự thảo đôn đốc'); }}
                                className="px-3 py-1.5 rounded-lg bg-slate-800 text-white text-[11px] font-bold flex items-center gap-1.5"
                              >
                                <Copy size={12} /> Sao chép nội dung
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Gia hạn thời hạn chính thức (giữ hạn gốc + lưu vết lịch sử) */}
                    {(canManage || canApprove) && !task.tracking_closed && (
                      <form
                        onSubmit={handleExtendDeadline}
                        className="p-4 rounded-2xl border border-blue-200 dark:border-blue-800/50 bg-blue-50/40 dark:bg-blue-900/10 space-y-3"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <h4 className="text-[13px] font-black text-slate-800 dark:text-white flex items-center gap-1.5">
                            <CalendarClock size={16} className="text-blue-600" /> Gia hạn thời hạn chính thức (có lưu vết)
                          </h4>
                          <span className="text-[11px] text-slate-500">
                            Hạn gốc: <strong>{fmtDateVn(task.original_due_date || task.due_date)}</strong> • Hiện tại: <strong>{fmtDateVn(task.due_date)}</strong>
                          </span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                          <div>
                            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Thời hạn mới *</label>
                            <input
                              type="date"
                              required
                              value={extNewDueDate}
                              onChange={(e) => setExtNewDueDate(e.target.value)}
                              className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[12px]"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Số văn bản cho phép gia hạn</label>
                            <input
                              value={extDocNumber}
                              onChange={(e) => setExtDocNumber(e.target.value)}
                              placeholder="VD: 120-CV/VPĐU (nếu có)"
                              className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[12px]"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Lý do gia hạn *</label>
                            <input
                              required
                              value={extReason}
                              onChange={(e) => setExtReason(e.target.value)}
                              placeholder="Nêu rõ lý do/ý kiến Thường trực..."
                              className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[12px]"
                            />
                          </div>
                        </div>
                        <div className="flex justify-end">
                          <button
                            type="submit"
                            disabled={extending}
                            className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-[12px] font-bold flex items-center gap-1.5"
                          >
                            {extending ? <Loader2 size={13} className="animate-spin" /> : <CalendarClock size={13} />}
                            Xác nhận gia hạn
                          </button>
                        </div>
                      </form>
                    )}

                    {/* Xác nhận hoàn thành & Kết thúc theo dõi (Mục 6 & 14) */}
                    {!task.tracking_closed ? (
                      <div className="p-4 rounded-2xl border border-emerald-200 dark:border-emerald-800/50 bg-emerald-50/40 dark:bg-emerald-900/10 space-y-3">
                        <div className="flex items-center gap-2">
                          <CheckCircle2 size={18} className="text-emerald-600" />
                          <h4 className="text-[14px] font-black text-slate-800 dark:text-white">
                            Thẩm định & Xác nhận hoàn thành (Kết thúc theo dõi)
                          </h4>
                        </div>
                        <p className="text-[12px] text-slate-600 dark:text-slate-300">
                          Chỉ ghi nhận hoàn thành khi có văn bản hoặc kết quả chứng minh. Sau khi xác nhận, ứng dụng ngừng nhắc hạn; việc vẫn được lưu để thống kê, tìm kiếm và báo cáo.
                        </p>

                        {isRunning(task) || isWaitingReview(task) ? (
                          <button
                            onClick={() => actions.complete(dossier)}
                            className="px-5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[13px] font-bold flex items-center gap-2"
                          >
                            <CheckCircle2 size={15} />
                            {canApprove ? 'Ghi nhận hoàn thành' : 'Gửi kết quả, chờ xác nhận'}
                          </button>
                        ) : (
                          <p className="text-[13px] text-slate-600 dark:text-slate-300">Việc chưa giao, tạm dừng hoặc không theo dõi thì chưa ghi nhận hoàn thành được.</p>
                        )}
                      </div>
                    ) : (
                      <div className="p-4 rounded-2xl border border-amber-300 dark:border-amber-800 bg-amber-50/50 dark:bg-amber-900/15 space-y-3">
                        <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300">
                          <Lock size={17} />
                          <h4 className="text-[14px] font-black">Nhiệm vụ đã kết thúc theo dõi</h4>
                        </div>
                        <p className="text-[12px] text-slate-600 dark:text-slate-300">
                          Xác nhận bởi: <strong>{task.confirmed_by_name || task.verified_user?.full_name || '[...]'}</strong>{submittedDate(task) ? `, ngày xong ${fmtDateVn(submittedDate(task))}` : ''}.
                          {task.appraisal_opinion ? ` Ý kiến thẩm định: ${task.appraisal_opinion}.` : ''}
                        </p>
                        {task.needs_reopen_review && (
                          <div className="p-3 rounded-xl bg-amber-100 dark:bg-amber-900/30 text-[12px] text-amber-900 dark:text-amber-200 flex items-start gap-2">
                            <AlertTriangle size={15} className="shrink-0 mt-0.5" />
                            <span>AI phát hiện văn bản mới có ảnh hưởng trực tiếp: {task.reopen_review_note}</span>
                          </div>
                        )}
                        {canApprove ? (
                          <div className="space-y-2 pt-2 border-t border-amber-200 dark:border-amber-800/50">
                            <label className="block text-[11px] font-bold text-slate-600 dark:text-slate-300">
                              Mở lại theo dõi (bắt buộc nêu lý do rõ ràng):
                            </label>
                            <textarea
                              rows={2}
                              value={reopenReason}
                              onChange={(e) => setReopenReason(e.target.value)}
                              placeholder="Nêu căn cứ văn bản mới hoặc lý do mở lại nhiệm vụ..."
                              className="w-full px-3 py-2 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[12px]"
                            />
                            <button
                              onClick={handleReopen}
                              disabled={reopening}
                              className="px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-[12px] font-bold flex items-center gap-1.5"
                            >
                              {reopening ? <Loader2 size={13} className="animate-spin" /> : <RotateCcw size={13} />}
                              Xác nhận mở lại nhiệm vụ
                            </button>
                          </div>
                        ) : (
                          <p className="text-[11px] italic text-slate-500">Chỉ người có thẩm quyền phê duyệt mới được mở lại nhiệm vụ đã đóng.</p>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* ── TAB 5: AUDIT HISTORY ── */}
                {activeSubTab === 'history' && (
                  <div className="space-y-2.5">
                    {auditLogs.length === 0 ? (
                      <p className="text-center py-8 text-slate-400 text-[13px]">Chưa có lịch sử diễn biến.</p>
                    ) : (
                      auditLogs.map((lg) => (
                        <div key={lg.id} className="p-3 rounded-xl border border-slate-200 dark:border-slate-800 flex items-start gap-3">
                          <Clock size={14} className="text-slate-400 mt-0.5 shrink-0" />
                          <div className="min-w-0 flex-1">
                            <p className="text-[12px] font-bold text-slate-800 dark:text-slate-100">{lg.summary}</p>
                            <p className="text-[11px] text-slate-500 mt-0.5">
                              {lg.actor_name || 'Hệ thống'} ({lg.action_type}) • {new Date(lg.created_at).toLocaleString('vi-VN')}
                            </p>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </div>

      <AssignSpecialistModal
        isOpen={isAssignOpen}
        onClose={() => setIsAssignOpen(false)}
        directiveTask={task}
        profiles={profiles}
        onAssigned={() => {
          loadDossier();
          onChanged?.();
        }}
      />
    </>
  );
}
