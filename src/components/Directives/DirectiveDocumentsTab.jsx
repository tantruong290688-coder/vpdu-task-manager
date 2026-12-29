import { useEffect, useState } from 'react';
import {
  Upload, Sparkles, ShieldAlert, CheckCircle2, XCircle, FileText,
  Cloud, Loader2, RefreshCw, AlertTriangle, ExternalLink, Trash2,
  Edit3, FolderOpen, Settings, ChevronDown, ChevronUp, CheckCheck,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { canManageDirectives } from '../../lib/permissions';
import {
  DOC_CLASSIFICATION_MAP,
  ISSUING_BODIES,
  PROPOSAL_TYPE_LABELS,
  SECURITY_LEVELS,
  fmtDateVn,
} from '../../lib/directiveConstants';
import {
  analyzeDocumentWithAi,
  confirmAiProposal,
  deleteDirectiveDocument,
  intakeDirectiveDocument,
  rejectAiProposal,
  syncGdriveDocuments,
} from '../../services/directiveService';

export default function DirectiveDocumentsTab({
  documents = [],
  proposals = [],
  tasks = [],
  isLoading,
  onChanged,
  onOpenTask,
  onOpenSettings,
}) {
  const { profile } = useAuth();
  const canUpload = profile?.role !== 'viewer';
  const canSyncDrive = canManageDirectives(profile);

  const [files, setFiles] = useState([]);
  const [securityLevel, setSecurityLevel] = useState('noi_bo');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [docCode, setDocCode] = useState('');
  const [title, setTitle] = useState('');
  const [manualText, setManualText] = useState('');
  const [uploading, setUploading] = useState(false);

  const [analyzingId, setAnalyzingId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [processingProposalId, setProcessingProposalId] = useState(null);
  const [confirmingAll, setConfirmingAll] = useState(false);
  const [syncingDrive, setSyncingDrive] = useState(false);
  const [editingProposalId, setEditingProposalId] = useState(null);
  const [proposalDrafts, setProposalDrafts] = useState({});
  const [showAllProposals, setShowAllProposals] = useState(false);
  const [driveCfg, setDriveCfg] = useState(null);

  useEffect(() => {
    supabase
      .from('directive_system_settings')
      .select('value')
      .eq('key', 'gdrive_source')
      .maybeSingle()
      .then(({ data }) => {
        if (data?.value) setDriveCfg(data.value);
      });
  }, [syncingDrive]);

  const isSecretSelected = ['mat', 'toi_mat', 'tuyet_mat'].includes(securityLevel);

  const handleSyncDrive = async () => {
    setSyncingDrive(true);
    try {
      const res = await syncGdriveDocuments();
      if (!res.configured) {
        toast(res.message, { icon: '⚙️', duration: 5000 });
        onOpenSettings?.();
      } else {
        toast.success(res.message, { duration: 5000 });
        onChanged?.();
      }
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSyncingDrive(false);
    }
  };

  const handleQuickUpload = async (e) => {
    e.preventDefault();
    if (files.length === 0 && !title.trim() && !manualText.trim()) {
      return toast.error('Vui lòng chọn ít nhất 01 tệp văn bản.');
    }

    setUploading(true);
    let uploaded = 0;
    let tasksCreated = 0;
    let tasksCompleted = 0;
    let dupCount = 0;

    try {
      const items = files.length > 0 ? files : [null];
      for (const f of items) {
        const res = await intakeDirectiveDocument({
          file: f,
          docCode: files.length <= 1 ? docCode : '',
          title: files.length <= 1 ? title : '',
          category: 'nghi_quyet_ket_luan',
          issuingAuthority: 'Ban Thường vụ Đảng ủy xã Trà Bồng',
          issuedDate: new Date().toISOString().slice(0, 10),
          securityLevel,
          allowAiProcessing: !isSecretSelected,
          extractedText: files.length <= 1 ? manualText : '',
          sourceType: f ? 'upload' : 'manual',
          profile,
        });

        if (res.blockedSecurity) {
          toast.error(res.message, { duration: 5000 });
          continue;
        }
        if (res.isDuplicate) {
          dupCount++;
          continue;
        }
        uploaded++;

        if (!isSecretSelected && res.document?.id) {
          try {
            const aiRes = await analyzeDocumentWithAi({
              documentId: res.document.id,
              fileData: res.fileBase64 || null,
              mimeType: f?.type || '',
              extractedText: res.extractedText || '',
              allowAiProcessing: true,
            });
            tasksCreated += aiRes.autoApplied?.tasksCreated || 0;
            tasksCompleted += aiRes.autoApplied?.tasksAutoCompleted || 0;
          } catch (aiErr) {
            toast.error(`Đã lưu "${res.document.title}" nhưng AI lỗi: ${aiErr.message}`);
          }
        }
      }

      if (uploaded > 0) {
        const parts = [`Đã xử lý ${uploaded} văn bản`];
        if (tasksCreated > 0) parts.push(`thêm ${tasksCreated} nhiệm vụ mới`);
        if (tasksCompleted > 0) parts.push(`tự động hoàn thành ${tasksCompleted} nhiệm vụ`);
        if (dupCount > 0) parts.push(`bỏ qua ${dupCount} trùng`);
        toast.success(parts.join(' • '), { duration: 5000 });
      } else if (dupCount > 0) {
        toast('Văn bản đã tồn tại trong thư mục, không tạo bản sao.', { icon: 'ℹ️' });
      }

      setFiles([]);
      setDocCode('');
      setTitle('');
      setManualText('');
      onChanged?.();
    } catch (err) {
      toast.error(err.message || 'Lỗi tải văn bản');
    } finally {
      setUploading(false);
    }
  };

  const handleAnalyzeExisting = async (doc, forceReanalyze = false) => {
    if (['mat', 'toi_mat', 'tuyet_mat'].includes(doc.security_level)) {
      return toast.error('Tài liệu mật: tuyệt đối không gửi tới AI.');
    }
    setAnalyzingId(doc.id);
    try {
      const res = await analyzeDocumentWithAi({
        documentId: doc.id,
        extractedText: doc.extracted_text || '',
        allowAiProcessing: true,
        forceReanalyze,
      });
      if (res.blocked) {
        toast.error(res.message);
      } else {
        const created = res.autoApplied?.tasksCreated || 0;
        const done = res.autoApplied?.tasksAutoCompleted || 0;
        if (done > 0) toast.success(`AI đối chiếu khớp và đã tự động hoàn thành ${done} nhiệm vụ!`);
        else if (created > 0) toast.success(`AI đã tự động thêm ${created} nhiệm vụ vào Sổ theo dõi.`);
        else toast.success(`AI đã phân tích xong (${res.proposals?.length || 0} đề xuất).`);
      }
      onChanged?.();
    } catch (err) {
      toast.error(err.message || 'Lỗi phân tích AI');
    } finally {
      setAnalyzingId(null);
    }
  };

  const handleConfirmProposal = async (proposal) => {
    setProcessingProposalId(proposal.id);
    try {
      const editedData = editingProposalId === proposal.id ? proposalDrafts[proposal.id] : null;
      await confirmAiProposal({ proposal, editedData, profile });
      toast.success('Đã xác nhận cập nhật vào Sổ theo dõi');
      if (editingProposalId === proposal.id) setEditingProposalId(null);
      onChanged?.();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setProcessingProposalId(null);
    }
  };

  const handleConfirmAll = async () => {
    const actionable = proposals.filter((p) => p.proposal_type !== 'informational');
    if (actionable.length === 0) return;
    setConfirmingAll(true);
    let ok = 0;
    try {
      for (const p of actionable) {
        try {
          await confirmAiProposal({ proposal: p, editedData: proposalDrafts[p.id] || null, profile });
          ok++;
        } catch {
          // continue
        }
      }
      toast.success(`Đã xác nhận ${ok}/${actionable.length} đề xuất`);
      onChanged?.();
    } finally {
      setConfirmingAll(false);
    }
  };

  const handleRejectProposal = async (proposal) => {
    setProcessingProposalId(proposal.id);
    try {
      await rejectAiProposal({ proposalId: proposal.id, profile });
      toast.success('Đã bỏ qua đề xuất');
      onChanged?.();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setProcessingProposalId(null);
    }
  };

  const handleDeleteDocument = async (doc) => {
    const ok = window.confirm(
      `Xóa "${doc.title}" khỏi danh sách?${doc.source_type === 'gdrive' ? '\n(Chỉ xóa trên ứng dụng, tệp gốc trên Google Drive vẫn giữ nguyên.)' : ''}`
    );
    if (!ok) return;
    setDeletingId(doc.id);
    try {
      await deleteDirectiveDocument({ doc, profile });
      toast.success('Đã xóa văn bản');
      onChanged?.();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setDeletingId(null);
    }
  };

  const inputCls =
    'w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px]';

  return (
    <div className="space-y-4">
      {/* 2 cách nạp văn bản cạnh nhau: Google Drive & Tải tệp từ máy */}
      {canUpload && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
          {/* Thẻ Google Drive nguồn */}
          <div className="bg-blue-50/70 dark:bg-blue-950/25 border border-blue-200 dark:border-blue-800/60 rounded-2xl p-4 flex flex-col justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[15px] font-bold text-blue-950 dark:text-blue-100 flex items-center gap-2">
                  <Cloud size={18} className="text-blue-600" /> Thư mục Google Drive nguồn
                </h3>
                {canSyncDrive && (
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="text-[11px] font-bold text-blue-700 dark:text-blue-300 hover:underline flex items-center gap-1"
                  >
                    <Settings size={12} /> Cấu hình
                  </button>
                )}
              </div>
              <p className="text-[13px] text-blue-900/80 dark:text-blue-200/80 leading-relaxed">
                Bỏ <strong>văn bản giao nhiệm vụ</strong> vào Drive để tự tạo nhiệm vụ, hoặc bỏ <strong>kế hoạch/văn bản đã xây dựng xong</strong> để hệ thống tự chốt <strong>Hoàn thành</strong>.
              </p>
              {driveCfg?.folder_id && (
                <p className="text-[12px] text-blue-800/75 dark:text-blue-300/75">
                  Thư mục: <strong>{driveCfg.folder_name || driveCfg.folder_id}</strong>
                  {driveCfg.last_synced_at && ` • Đồng bộ lúc ${new Date(driveCfg.last_synced_at).toLocaleString('vi-VN')}`}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {driveCfg?.folder_id && (
                <a
                  href={`https://drive.google.com/drive/folders/${driveCfg.folder_id}`}
                  target="_blank"
                  rel="noreferrer"
                  className="px-3.5 py-2 rounded-xl bg-white dark:bg-slate-800 border border-blue-200 dark:border-slate-700 text-blue-700 dark:text-blue-300 text-[12px] font-bold flex items-center gap-1.5 hover:bg-blue-50"
                >
                  <FolderOpen size={14} /> Mở Google Drive
                </a>
              )}
              {canSyncDrive && (
                <button
                  type="button"
                  onClick={handleSyncDrive}
                  disabled={syncingDrive}
                  className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-[13px] font-semibold flex items-center gap-1.5 shadow-sm disabled:opacity-60 whitespace-nowrap"
                >
                  {syncingDrive ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                  Đồng bộ &amp; Tự cập nhật
                </button>
              )}
            </div>
          </div>

          {/* Thẻ tải tệp trực tiếp từ máy tính */}
          <form
            onSubmit={handleQuickUpload}
            className="bg-white dark:bg-[#0f172a] border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm flex flex-col justify-between gap-3"
          >
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[15px] font-bold text-slate-800 dark:text-white flex items-center gap-2">
                  <Upload size={17} className="text-[#b91c1c]" /> Hoặc tải tệp trực tiếp từ máy tính
                </h3>
                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  className="text-[11px] font-bold text-slate-500 hover:text-slate-800 flex items-center gap-0.5"
                >
                  Tùy chọn {showAdvanced ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                </button>
              </div>
              <input
                type="file"
                multiple
                accept=".pdf,.doc,.docx,.xls,.xlsx,.txt,.md,.png,.jpg,.jpeg"
                onChange={(e) => setFiles(Array.from(e.target.files || []))}
                className="w-full text-[12px] p-2.5 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/40"
              />
              {files.length > 0 && (
                <p className="text-[11px] font-bold text-blue-600 truncate">
                  Đã chọn {files.length} tệp: {files.map((f) => f.name).join(', ')}
                </p>
              )}

              {showAdvanced && (
                <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <select
                      className={inputCls}
                      value={securityLevel}
                      onChange={(e) => setSecurityLevel(e.target.value)}
                    >
                      {SECURITY_LEVELS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                    </select>
                    <input
                      className={inputCls}
                      value={docCode}
                      onChange={(e) => setDocCode(e.target.value)}
                      placeholder="Số ký hiệu (tùy chọn)"
                    />
                  </div>
                  <input
                    className={inputCls}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Trích yếu (để trống tự lấy theo tên tệp)"
                  />
                  <textarea
                    rows={2}
                    className={inputCls}
                    value={manualText}
                    onChange={(e) => setManualText(e.target.value)}
                    placeholder="Hoặc dán nội dung văn bản..."
                  />
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-2">
              {isSecretSelected ? (
                <span className="text-[11px] font-bold text-red-600 flex items-center gap-1">
                  <ShieldAlert size={13} /> Tài liệu MẬT: không gửi AI
                </span>
              ) : (
                <span className="text-[11px] text-slate-500">Chỉ tải văn bản không mật (PDF, Word, Excel)</span>
              )}
              <button
                type="submit"
                disabled={uploading}
                className="px-4 py-2 rounded-xl bg-[#b91c1c] hover:bg-[#991b1b] text-white text-[13px] font-semibold flex items-center gap-1.5 shadow-sm disabled:opacity-60 shrink-0 whitespace-nowrap"
              >
                {uploading ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
                {isSecretSelected ? 'Lưu mục lục' : 'Tải lên & Tự cập nhật'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Hàng đợi chờ kiểm tra (CHỈ HIỆN khi có mục AI chưa chắc chắn cần Văn phòng xác nhận) */}
      {proposals.length > 0 && (
        <div className="bg-amber-50/40 dark:bg-amber-950/20 border border-amber-200/80 dark:border-amber-800/50 rounded-2xl p-4 sm:p-5 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div>
              <h3 className="text-[15px] font-bold text-slate-800 dark:text-amber-100 flex items-center gap-2">
                <AlertTriangle size={17} className="text-amber-600 shrink-0" />
                <span>Cần Văn phòng xác nhận ({proposals.length})</span>
              </h3>
              <p className="text-[12.5px] text-slate-600 dark:text-slate-400 mt-0.5">
                Các mục AI chưa chắc chắn hoàn toàn (hoặc còn thiếu cơ quan/thời hạn) — bạn có thể sửa nhanh hoặc bấm xác nhận.
              </p>
            </div>
            {proposals.filter((p) => p.proposal_type !== 'informational').length >= 2 && (
              <button
                type="button"
                disabled={confirmingAll}
                onClick={handleConfirmAll}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[13px] font-semibold flex items-center gap-1.5 shadow-sm whitespace-nowrap"
              >
                {confirmingAll ? <Loader2 size={14} className="animate-spin" /> : <CheckCheck size={15} />}
                Xác nhận tất cả
              </button>
            )}
          </div>

          <div className="space-y-2.5">
            {(showAllProposals ? proposals : proposals.slice(0, 6)).map((prop) => {
              const isEdit = editingProposalId === prop.id;
              const pData = isEdit ? proposalDrafts[prop.id] || {} : prop.proposed_data || {};
              const updateDraft = (k, v) =>
                setProposalDrafts((prev) => ({
                  ...prev,
                  [prop.id]: { ...(prev[prop.id] || prop.proposed_data || {}), [k]: v },
                }));

              return (
                <div key={prop.id} className="bg-white dark:bg-[#0f172a] rounded-xl px-4 py-3.5 border border-slate-200/90 dark:border-slate-700 shadow-xs space-y-2">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2.5 py-0.5 rounded-md bg-blue-50 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 text-[11.5px] font-medium">
                          {PROPOSAL_TYPE_LABELS[prop.proposal_type] || prop.proposal_type}
                        </span>
                        <span className="text-[12.5px] text-slate-500 dark:text-slate-400 font-medium">
                          {prop.document?.doc_code || prop.document?.title}
                        </span>
                      </div>
                      {!isEdit && (
                        <p className="text-[14.5px] font-semibold text-slate-900 dark:text-slate-100 leading-relaxed">
                          {pData.title || prop.target_task?.title || 'Đề xuất cập nhật'}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          if (isEdit) setEditingProposalId(null);
                          else {
                            setEditingProposalId(prop.id);
                            setProposalDrafts((prev) => ({ ...prev, [prop.id]: { ...(prop.proposed_data || {}) } }));
                          }
                        }}
                        className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-700 dark:text-slate-200 text-[12.5px] font-medium flex items-center gap-1 whitespace-nowrap"
                      >
                        <Edit3 size={13} /> {isEdit ? 'Hủy' : 'Sửa'}
                      </button>
                      <button
                        type="button"
                        disabled={processingProposalId === prop.id}
                        onClick={() => handleConfirmProposal(prop)}
                        className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[12.5px] font-semibold flex items-center gap-1 whitespace-nowrap"
                      >
                        {processingProposalId === prop.id ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle2 size={14} />}
                        Xác nhận
                      </button>
                      <button
                        type="button"
                        disabled={processingProposalId === prop.id}
                        onClick={() => handleRejectProposal(prop)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50"
                        title="Bỏ qua"
                      >
                        <XCircle size={16} />
                      </button>
                    </div>
                  </div>

                  {isEdit ? (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                      <input className={`${inputCls} sm:col-span-3 text-[13px]`} value={pData.title || ''} onChange={(e) => updateDraft('title', e.target.value)} placeholder="Nội dung nhiệm vụ" />
                      <select className={`${inputCls} text-[13px]`} value={pData.issuing_body || 'Ban Thường vụ Đảng ủy'} onChange={(e) => updateDraft('issuing_body', e.target.value)}>
                        {ISSUING_BODIES.map((b) => <option key={b} value={b}>{b}</option>)}
                      </select>
                      <input className={`${inputCls} text-[13px]`} value={pData.lead_agency_name || ''} onChange={(e) => updateDraft('lead_agency_name', e.target.value)} placeholder="Cơ quan tham mưu" />
                      <input type="date" className={`${inputCls} text-[13px]`} value={pData.due_date || ''} onChange={(e) => updateDraft('due_date', e.target.value)} />
                    </div>
                  ) : (
                    <p className="text-[13px] text-slate-600 dark:text-slate-400 leading-relaxed">
                      Cơ quan: <span className="font-medium text-slate-800 dark:text-slate-200">{pData.lead_agency_name || prop.target_task?.lead_agency_name || 'Chưa ghi rõ'}</span>
                      {' · '}Hạn: <span className="font-medium text-slate-800 dark:text-slate-200 tabular-nums">{fmtDateVn(pData.due_date || prop.target_task?.due_date)}</span>
                      {pData.required_product ? <> · Sản phẩm: <span className="font-medium text-slate-800 dark:text-slate-200">{pData.required_product}</span></> : ''}
                    </p>
                  )}
                </div>
              );
            })}
          </div>

          {proposals.length > 6 && (
            <div className="text-center pt-1">
              <button
                type="button"
                onClick={() => setShowAllProposals((v) => !v)}
                className="px-4 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-[12.5px] font-medium hover:bg-slate-50"
              >
                {showAllProposals ? 'Thu gọn bớt' : `Xem thêm ${proposals.length - 6} mục khác`}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Danh sách văn bản trong thư mục */}
      <div className="bg-white dark:bg-[#0f172a] rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <h3 className="text-[14.5px] font-bold text-slate-800 dark:text-white flex items-center gap-2">
            <FileText size={16} className="text-blue-600" /> Văn bản đã đồng bộ ({documents.length})
          </h3>
          <button
            type="button"
            onClick={onChanged}
            className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500"
          >
            <RefreshCw size={14} className={isLoading ? 'animate-spin' : ''} />
          </button>
        </div>

        {documents.length === 0 ? (
          <div className="p-8 text-center text-slate-400 text-[12.5px]">Chưa có văn bản nào.</div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {documents.map((doc) => {
              const clsMeta = doc.doc_classification ? DOC_CLASSIFICATION_MAP[doc.doc_classification] : null;
              const isSecret = ['mat', 'toi_mat', 'tuyet_mat'].includes(doc.security_level);
              const hasAiDone = doc.ai_status === 'completed' || doc.ai_status === 'confirmed';
              const createdTasks = tasks.filter((t) => t.source_document_id === doc.id);
              const isOutputDoc = ['result_report', 'evidence_submission'].includes(doc.doc_classification);

              return (
                <div
                  key={doc.id}
                  className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 hover:bg-slate-50/70 dark:hover:bg-slate-800/40"
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {doc.doc_code && (
                        <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[11.5px] font-semibold">
                          {doc.doc_code}
                        </span>
                      )}
                      {isOutputDoc ? (
                        <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
                          Văn bản hoàn thành
                        </span>
                      ) : clsMeta ? (
                        <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${clsMeta.color}`}>
                          {clsMeta.label}
                        </span>
                      ) : null}
                      {isSecret && (
                        <span className="px-2 py-0.5 rounded bg-red-100 text-red-700 text-[10px] font-bold">Mật</span>
                      )}
                      {doc.ai_status === 'failed' && (
                        <span className="px-2 py-0.5 rounded bg-rose-50 text-rose-700 text-[10px] font-bold">Chưa phân tích được</span>
                      )}
                    </div>

                    <p className="text-[14px] font-semibold text-slate-800 dark:text-white truncate">{doc.title}</p>
                    <div className="flex flex-wrap items-center gap-2 text-[12px] text-slate-500">
                      <span>{doc.source_type === 'gdrive' ? 'Google Drive' : 'Tải lên'}</span>
                      <span>• {fmtDateVn(doc.issued_date || doc.created_at)}</span>
                      {createdTasks.map((ct) => (
                        <button
                          key={ct.id}
                          type="button"
                          onClick={() => onOpenTask?.(ct.id)}
                          className="px-2 py-0.5 rounded bg-red-50 dark:bg-red-900/30 text-[#b91c1c] dark:text-red-300 hover:underline text-[11px] font-semibold"
                        >
                          {ct.task_code}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    {doc.storage_url && !isSecret && (
                      <a
                        href={doc.storage_url}
                        target="_blank"
                        rel="noreferrer"
                        className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-bold flex items-center gap-1"
                      >
                        Mở <ExternalLink size={11} />
                      </a>
                    )}
                    {canUpload && !isSecret && (!hasAiDone || doc.ai_status === 'failed') && (
                      <button
                        type="button"
                        disabled={analyzingId === doc.id}
                        onClick={() => handleAnalyzeExisting(doc, doc.ai_status === 'failed')}
                        className="px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold flex items-center gap-1"
                      >
                        {analyzingId === doc.id ? <Loader2 size={11} className="animate-spin" /> : <Sparkles size={11} />}
                        Phân tích
                      </button>
                    )}
                    {canSyncDrive && (
                      <button
                        type="button"
                        disabled={deletingId === doc.id}
                        onClick={() => handleDeleteDocument(doc)}
                        title="Xóa văn bản"
                        className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/30 disabled:opacity-50"
                      >
                        {deletingId === doc.id ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
