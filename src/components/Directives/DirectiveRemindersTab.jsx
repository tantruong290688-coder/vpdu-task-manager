import { useEffect, useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  BellRing, Clock, Play, CheckCircle2, Sparkles, Copy, Loader2,
  Building2, Save, Download, ChevronDown, ChevronUp, AlertTriangle, Send,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { canManageDirectives } from '../../lib/permissions';
import { fmtDateVn, getTodayVnStr } from '../../lib/directiveConstants';
import {
  draftUrgeWithAi,
  runDirectiveMonitorNow,
  saveDirectiveSystemSetting,
} from '../../services/directiveService';
import { buildAgencyZaloUrgeText, exportUrgeDraftDocx } from '../../utils/exportDirectiveDocx';

const REMINDER_TYPE_LABELS = {
  due_soon_2d: 'Sắp đến hạn (≤02 ngày)',
  due_today: 'Đến hạn hôm nay',
  overdue: 'Quá hạn',
  no_report: 'Chưa có báo cáo',
  report_pending_review: 'Báo cáo chờ kiểm tra',
  supplement_pending: 'Yêu cầu bổ sung chưa xong',
  manual_urge: 'Đôn đốc thủ công',
};

export default function DirectiveRemindersTab({ reminders = [], tasks = [], onOpenTask, onChanged }) {
  const { profile } = useAuth();
  const canManage = canManageDirectives(profile);

  const [running, setRunning] = useState(false);
  const [showCronCfg, setShowCronCfg] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const [cronCfg, setCronCfg] = useState({
    enabled: true,
    time_hhmm: '07:30',
    timezone: 'Asia/Ho_Chi_Minh',
    warn_days_before: 2,
  });
  const [savingCfg, setSavingCfg] = useState(false);
  const [draftingKey, setDraftingKey] = useState(null);
  const [draftText, setDraftText] = useState('');
  const [draftTitle, setDraftTitle] = useState('');
  const [draftTaskRef, setDraftTaskRef] = useState(null);

  useEffect(() => {
    supabase
      .from('directive_system_settings')
      .select('value')
      .eq('key', 'cron_schedule')
      .maybeSingle()
      .then(({ data }) => {
        if (data?.value) setCronCfg((prev) => ({ ...prev, ...data.value }));
      });
  }, []);

  // Bước 3: Phân loại 4 nhóm tiến độ + lập danh sách nhiệm vụ cần đôn đốc gom theo từng cơ quan, đơn vị
  const { progressSummary, agencyUrgeGroups } = useMemo(() => {
    const today = getTodayVnStr();
    const [y, m, d] = today.split('-').map(Number);
    const in2d = new Date(Date.UTC(y, m - 1, d + (Number(cronCfg.warn_days_before) || 2))).toISOString().slice(0, 10);

    const isOpen = (t) =>
      !t.tracking_closed && !['completed_verified', 'closed', 'cancelled', 'replaced'].includes(t.business_status);
    const openTasks = (tasks || []).filter(isOpen);

    const overdue = openTasks.filter((t) => t.due_date && t.due_date < today);
    const dueSoon = openTasks.filter((t) => t.due_date && t.due_date >= today && t.due_date <= in2d);
    const notStarted = openTasks.filter(
      (t) => ['assigned', 'pending_confirm'].includes(t.business_status) && Number(t.progress || 0) === 0
    );
    const inProgress = openTasks.filter(
      (t) => t.business_status === 'in_progress' || (Number(t.progress || 0) > 0 && t.business_status !== 'reported_pending_review')
    );

    // Nhiệm vụ cần đôn đốc: quá hạn, sắp đến hạn, yêu cầu bổ sung, hoặc chưa triển khai
    const needUrge = openTasks.filter((t) => {
      const isOd = Boolean(t.due_date && t.due_date < today);
      const isDs = Boolean(t.due_date && t.due_date >= today && t.due_date <= in2d);
      const isSup = t.business_status === 'needs_supplement';
      const isNs = ['assigned', 'pending_confirm'].includes(t.business_status) && Number(t.progress || 0) === 0;
      return isOd || isDs || isSup || isNs;
    });

    const map = new Map();
    for (const t of needUrge) {
      const name = t.lead_agency_name || 'Chưa xác định cơ quan chủ trì';
      if (!map.has(name)) {
        map.set(name, { agencyName: name, tasks: [], overdueCount: 0, dueSoonCount: 0, notStartedCount: 0 });
      }
      const g = map.get(name);
      g.tasks.push(t);
      if (t.due_date && t.due_date < today) g.overdueCount++;
      else if (t.due_date && t.due_date >= today && t.due_date <= in2d) g.dueSoonCount++;
      else g.notStartedCount++;
    }

    const groups = Array.from(map.values()).sort(
      (a, b) => b.overdueCount - a.overdueCount || b.dueSoonCount - a.dueSoonCount || b.tasks.length - a.tasks.length
    );

    return {
      progressSummary: {
        notStarted: notStarted.length,
        inProgress: inProgress.length,
        dueSoon: dueSoon.length,
        overdue: overdue.length,
      },
      agencyUrgeGroups: groups,
    };
  }, [tasks, cronCfg.warn_days_before]);

  const manualQueue = reminders.filter((r) => r.needs_manual_office_urge && r.status === 'queued_for_office');
  const recentLog = reminders.slice(0, 60);

  const handleRunNow = async () => {
    setRunning(true);
    try {
      const res = await runDirectiveMonitorNow();
      toast.success(
        `Đã rà soát ${res.scanned || 0} nhiệm vụ đang mở: gửi ${res.notificationsSent || 0} thông báo, thêm ${res.officeQueueAdded || 0} mục đôn đốc thủ công.`
      );
      onChanged?.();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setRunning(false);
    }
  };

  const handleSaveCron = async () => {
    setSavingCfg(true);
    try {
      await saveDirectiveSystemSetting('cron_schedule', cronCfg, profile?.id);
      toast.success('Đã lưu cấu hình rà soát tự động');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSavingCfg(false);
    }
  };

  const handleMarkProcessed = async (remId) => {
    const { error } = await supabase
      .from('directive_reminders')
      .update({
        status: 'processed',
        processed_by: profile?.id || null,
        processed_at: new Date().toISOString(),
      })
      .eq('id', remId);
    if (error) return toast.error(error.message);
    toast.success('Đã đánh dấu đã đôn đốc cơ quan');
    onChanged?.();
  };

  const handleDraftUrge = async (taskId, taskObj = null) => {
    setDraftingKey(taskId);
    try {
      const res = await draftUrgeWithAi({ directiveTaskId: taskId });
      setDraftText(res.draft || '');
      setDraftTitle(`Dự thảo đôn đốc: [${taskObj?.task_code || ''}] ${taskObj?.lead_agency_name || ''}`);
      setDraftTaskRef(taskObj);
      toast.success('Đã tạo dự thảo nội dung đôn đốc');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setDraftingKey(null);
    }
  };

  const handleDraftAgencyUrge = async (group) => {
    const key = `agency:${group.agencyName}`;
    setDraftingKey(key);
    try {
      const ids = group.tasks.map((t) => t.id);
      const res = await draftUrgeWithAi({
        directiveTaskIds: ids,
        extraNote: `Đôn đốc tổng hợp ${ids.length} nhiệm vụ của ${group.agencyName} (${group.overdueCount} quá hạn, ${group.dueSoonCount} sắp đến hạn).`,
      });
      setDraftText(res.draft || '');
      setDraftTitle(`Dự thảo công văn đôn đốc ${group.agencyName} (${ids.length} nhiệm vụ)`);
      setDraftTaskRef({
        task_code: group.agencyName.slice(0, 20),
        lead_agency_name: group.agencyName,
        title: `các nhiệm vụ chỉ đạo quá hạn, sắp đến hạn (${ids.length} nhiệm vụ)`,
      });
      toast.success(`AI đã tham mưu dự thảo nhắc việc cho ${group.agencyName}`);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setDraftingKey(null);
    }
  };

  const handleCopyAgencyZalo = async (group) => {
    const msg = buildAgencyZaloUrgeText(group.agencyName, group.tasks);
    try {
      await navigator.clipboard.writeText(msg);
      toast.success(`Đã sao chép tin nhắn nhắc việc gửi Zalo cho ${group.agencyName}`);
    } catch {
      toast.error('Không thể tự động sao chép.');
    }
  };

  const todayVn = getTodayVnStr();

  return (
    <div className="space-y-4">
      {/* Thanh tổng hợp 4 nhóm tiến độ (Bước 3) + nút chạy rà soát & cài lịch gọn */}
      <div className="bg-white dark:bg-[#0f172a] rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[15px] font-black text-slate-800 dark:text-white flex items-center gap-2">
              <BellRing size={17} className="text-[#b91c1c]" /> Bước 3: Rà soát tiến độ & Đôn đốc theo cơ quan
            </h3>
            <p className="text-[11px] text-slate-500">
              Hệ thống tự động rà soát hằng ngày lúc <strong>{cronCfg.time_hhmm || '07:30'}</strong> (giờ VN) và gom danh sách cần nhắc việc cho từng cơ quan, đơn vị.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {canManage && (
              <button
                onClick={handleRunNow}
                disabled={running}
                className="px-3.5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-[12px] font-bold flex items-center gap-1.5"
              >
                {running ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
                Rà soát ngay
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowCronCfg((v) => !v)}
              className="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[12px] font-bold flex items-center gap-1"
            >
              <Clock size={13} /> Cài lịch rà soát {showCronCfg ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
          {[
            { label: 'Chưa triển khai (0%)', val: progressSummary.notStarted, cls: 'bg-slate-50 dark:bg-slate-800/60 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200' },
            { label: 'Đang thực hiện', val: progressSummary.inProgress, cls: 'bg-blue-50/70 dark:bg-blue-950/30 border-blue-200 dark:border-blue-900 text-blue-700 dark:text-blue-300' },
            { label: `Sắp đến hạn (≤${cronCfg.warn_days_before || 2} ngày)`, val: progressSummary.dueSoon, cls: 'bg-amber-50/70 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900 text-amber-800 dark:text-amber-300' },
            { label: 'Quá hạn', val: progressSummary.overdue, cls: 'bg-red-50/70 dark:bg-red-950/30 border-red-200 dark:border-red-900 text-red-700 dark:text-red-300' },
          ].map((s, idx) => (
            <div key={idx} className={`px-3.5 py-2.5 rounded-xl border flex items-center justify-between ${s.cls}`}>
              <span className="text-[11px] font-bold">{s.label}</span>
              <span className="text-xl font-black">{s.val}</span>
            </div>
          ))}
        </div>

        {showCronCfg && (
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-3 border-t border-slate-100 dark:border-slate-800 items-end">
            <label className="flex items-center gap-2 text-[12px] font-bold">
              <input
                type="checkbox"
                checked={Boolean(cronCfg.enabled)}
                disabled={!canManage}
                onChange={(e) => setCronCfg({ ...cronCfg, enabled: e.target.checked })}
                className="w-4 h-4 rounded text-blue-600"
              />
              Bật nhắc việc tự động hằng ngày
            </label>
            <div>
              <label className="block text-[10px] font-black uppercase text-slate-400 mb-1">Giờ rà soát (VN)</label>
              <input
                type="time"
                disabled={!canManage}
                value={cronCfg.time_hhmm || '07:30'}
                onChange={(e) => setCronCfg({ ...cronCfg, time_hhmm: e.target.value })}
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px]"
              />
            </div>
            <div>
              <label className="block text-[10px] font-black uppercase text-slate-400 mb-1">Cảnh báo trước hạn (ngày)</label>
              <input
                type="number"
                min={1}
                max={14}
                disabled={!canManage}
                value={cronCfg.warn_days_before ?? 2}
                onChange={(e) => setCronCfg({ ...cronCfg, warn_days_before: Number(e.target.value) })}
                className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px]"
              />
            </div>
            {canManage && (
              <button
                onClick={handleSaveCron}
                disabled={savingCfg}
                className="px-4 py-2 rounded-xl bg-slate-900 dark:bg-slate-700 text-white text-[12px] font-bold flex items-center justify-center gap-1.5"
              >
                {savingCfg ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />} Lưu cài đặt
              </button>
            )}
          </div>
        )}
      </div>

      {/* Dự thảo đôn đốc vừa sinh (đưa lên trên ngay khi có để tiện xem & tải ngay) */}
      {draftText && (
        <div className="bg-white dark:bg-[#0f172a] rounded-2xl border-2 border-indigo-300 dark:border-indigo-700 p-5 space-y-3 shadow-md">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-[14px] font-black text-indigo-800 dark:text-indigo-300">
                {draftTitle || 'Dự thảo văn bản đôn đốc'}
              </h4>
              <p className="text-[11px] text-slate-500">Dự thảo tham mưu — Văn phòng kiểm tra, chỉnh sửa trước khi trình ký phát hành.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => {
                  exportUrgeDraftDocx({ task: draftTaskRef || {}, draftMarkdown: draftText });
                  toast.success('Đã tải file Word (.docx) dự thảo đôn đốc');
                }}
                className="px-3 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-[11px] font-bold flex items-center gap-1"
              >
                <Download size={12} /> Tải Word (.docx)
              </button>
              <button
                onClick={() => { navigator.clipboard.writeText(draftText); toast.success('Đã sao chép dự thảo'); }}
                className="px-3 py-1.5 rounded-lg bg-slate-900 text-white text-[11px] font-bold flex items-center gap-1"
              >
                <Copy size={12} /> Sao chép
              </button>
              <button onClick={() => setDraftText('')} className="px-3 py-1.5 rounded-lg border text-[11px] font-bold">
                Đóng
              </button>
            </div>
          </div>
          <div className="prose prose-sm dark:prose-invert max-w-none bg-slate-50 dark:bg-slate-800/50 p-4 rounded-xl">
            <ReactMarkdown>{draftText}</ReactMarkdown>
          </div>
        </div>
      )}

      {/* DANH SÁCH NHIỆM VỤ CẦN ĐÔN ĐỐC GOM THEO TỪNG CƠ QUAN, ĐƠN VỊ (Bước 3) */}
      <div className="bg-white dark:bg-[#0f172a] rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 shadow-sm space-y-3">
        <div>
          <h3 className="text-[14px] font-black text-slate-800 dark:text-white flex items-center gap-2">
            <Building2 size={16} className="text-[#b91c1c]" /> Danh sách cần đôn đốc theo từng cơ quan, đơn vị ({agencyUrgeGroups.length} đơn vị)
          </h3>
          <p className="text-[11px] text-slate-500">
            Gồm các nhiệm vụ quá hạn, sắp đến hạn, yêu cầu bổ sung hoặc chưa triển khai — bấm 1 chạm để AI tham mưu nội dung nhắc việc hoặc chép gửi Zalo cho từng cơ quan.
          </p>
        </div>

        {agencyUrgeGroups.length === 0 ? (
          <div className="p-8 text-center text-emerald-700 dark:text-emerald-300 bg-emerald-50/50 dark:bg-emerald-950/20 rounded-xl text-[13px] font-bold">
            Tuyệt vời! Hiện không có cơ quan nào tồn đọng nhiệm vụ quá hạn, sắp đến hạn hoặc chưa triển khai.
          </div>
        ) : (
          <div className="space-y-3">
            {agencyUrgeGroups.map((group) => {
              const draftKey = `agency:${group.agencyName}`;
              return (
                <div
                  key={group.agencyName}
                  className="rounded-xl border border-slate-200 dark:border-slate-700 overflow-hidden"
                >
                  <div className="px-4 py-3 bg-slate-50 dark:bg-slate-800/70 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 dark:border-slate-700">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-black text-slate-800 dark:text-white">{group.agencyName}</span>
                      {group.overdueCount > 0 && (
                        <span className="px-2 py-0.5 rounded-full bg-red-100 text-red-700 text-[10px] font-black">
                          {group.overdueCount} quá hạn
                        </span>
                      )}
                      {group.dueSoonCount > 0 && (
                        <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-black">
                          {group.dueSoonCount} sắp hạn
                        </span>
                      )}
                      {group.notStartedCount > 0 && (
                        <span className="px-2 py-0.5 rounded-full bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200 text-[10px] font-bold">
                          {group.notStartedCount} chưa triển khai / bổ sung
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleCopyAgencyZalo(group)}
                        className="px-2.5 py-1.5 rounded-lg bg-sky-50 dark:bg-sky-900/30 hover:bg-sky-100 text-sky-700 dark:text-sky-300 text-[11px] font-bold flex items-center gap-1"
                      >
                        <Send size={12} /> Chép nhắc Zalo
                      </button>
                      <button
                        type="button"
                        disabled={draftingKey === draftKey}
                        onClick={() => handleDraftAgencyUrge(group)}
                        className="px-3 py-1.5 rounded-lg bg-[#b91c1c] hover:bg-[#991b1b] text-white text-[11px] font-bold flex items-center gap-1"
                      >
                        {draftingKey === draftKey ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
                        AI tham mưu công văn đôn đốc ({group.tasks.length} việc)
                      </button>
                    </div>
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {group.tasks.map((t) => {
                      const isOd = Boolean(t.due_date && t.due_date < todayVn);
                      return (
                        <div
                          key={t.id}
                          className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[12px] hover:bg-slate-50/70 dark:hover:bg-slate-800/40"
                        >
                          <div className="min-w-0">
                            <button
                              type="button"
                              onClick={() => onOpenTask?.(t.id)}
                              className="font-bold text-slate-800 dark:text-white hover:text-[#b91c1c] text-left"
                            >
                              <span className="text-[#b91c1c] dark:text-red-400 mr-1">[{t.task_code}]</span>
                              {t.title}
                            </button>
                            <p className="text-[11px] text-slate-500 mt-0.5">
                              Hạn: <strong className={isOd ? 'text-red-600' : 'text-slate-700 dark:text-slate-300'}>{fmtDateVn(t.due_date)}</strong>
                              {t.source_doc_number ? ` • VB: ${t.source_doc_number}` : ''}
                              {' • '}Tiến độ: {t.progress || 0}%
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                exportUrgeDraftDocx({ task: t, draftMarkdown: '' });
                                toast.success('Đã tải file Word (.docx) đúng mẫu Công văn đôn đốc VPĐU');
                              }}
                              className="px-2.5 py-1 rounded-lg bg-blue-50 dark:bg-blue-900/30 hover:bg-blue-100 text-blue-700 dark:text-blue-300 text-[11px] font-bold flex items-center gap-1"
                            >
                              <Download size={11} /> Mẫu Word
                            </button>
                            <button
                              type="button"
                              disabled={draftingKey === t.id}
                              onClick={() => handleDraftUrge(t.id, t)}
                              className="px-2.5 py-1 rounded-lg bg-amber-50 dark:bg-amber-900/30 hover:bg-amber-100 text-amber-800 dark:text-amber-300 text-[11px] font-bold flex items-center gap-1"
                            >
                              {draftingKey === t.id ? <Loader2 size={11} className="animate-spin" /> : <Sparkles size={11} />}
                              AI soạn
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Hàng đợi cơ quan chưa có tài khoản (chỉ hiện khi có mục tồn đọng) */}
      {manualQueue.length > 0 && (
        <div className="bg-amber-50/60 dark:bg-amber-950/20 rounded-2xl border border-amber-200 dark:border-amber-800/50 p-4 space-y-2.5">
          <h3 className="text-[13px] font-black text-amber-900 dark:text-amber-200 flex items-center gap-2">
            <AlertTriangle size={15} /> Nhắc việc tự động chờ Văn phòng xác nhận đã đôn đốc ({manualQueue.length})
          </h3>
          <div className="space-y-2">
            {manualQueue.map((rem) => (
              <div
                key={rem.id}
                className="bg-white dark:bg-[#0f172a] p-3 rounded-xl border border-amber-200 dark:border-slate-700 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="px-2 py-0.5 rounded bg-red-100 text-red-700 text-[10px] font-black">
                      {REMINDER_TYPE_LABELS[rem.reminder_type] || rem.reminder_type}
                    </span>
                    <button
                      onClick={() => onOpenTask?.(rem.directive_task_id)}
                      className="text-[12px] font-black text-blue-700 dark:text-blue-400 hover:underline"
                    >
                      [{rem.task?.task_code}] {rem.task?.title}
                    </button>
                  </div>
                  <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-0.5">{rem.message}</p>
                </div>
                <button
                  onClick={() => handleMarkProcessed(rem.id)}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold flex items-center gap-1 shrink-0"
                >
                  <CheckCircle2 size={12} /> Đánh dấu đã đôn đốc
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Nhật ký nhắc việc gần đây (thu gọn mặc định để đỡ rối mắt) */}
      <div className="bg-white dark:bg-[#0f172a] rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
        <button
          type="button"
          onClick={() => setShowHistory((v) => !v)}
          className="w-full px-5 py-3.5 flex items-center justify-between text-left hover:bg-slate-50 dark:hover:bg-slate-800/40"
        >
          <span className="text-[13px] font-black text-slate-800 dark:text-white flex items-center gap-2">
            <BellRing size={15} className="text-slate-500" /> Nhật ký thông báo & đôn đốc tự động ({recentLog.length})
          </span>
          {showHistory ? <ChevronUp size={15} className="text-slate-400" /> : <ChevronDown size={15} className="text-slate-400" />}
        </button>
        {showHistory && (
          recentLog.length === 0 ? (
            <div className="p-6 text-center text-slate-400 text-[12px] border-t border-slate-100 dark:border-slate-800">Chưa có lịch sử nhắc việc.</div>
          ) : (
            <div className="divide-y divide-slate-100 dark:divide-slate-800 border-t border-slate-100 dark:border-slate-800">
              {recentLog.map((rem) => (
                <div key={rem.id} className="px-5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[12px]">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-bold">
                        {REMINDER_TYPE_LABELS[rem.reminder_type] || rem.reminder_type}
                      </span>
                      <button
                        onClick={() => onOpenTask?.(rem.directive_task_id)}
                        className="font-bold text-slate-800 dark:text-white hover:text-blue-600"
                      >
                        {rem.title || `[${rem.task?.task_code}] ${rem.task?.title}`}
                      </button>
                    </div>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Người nhận: {rem.recipient?.full_name || 'Hàng đợi đôn đốc Văn phòng'} • Ngày: {fmtDateVn(rem.reminder_date)}
                    </p>
                  </div>
                  <span className={`px-2 py-0.5 rounded text-[10px] font-extrabold shrink-0 ${
                    rem.status === 'processed'
                      ? 'bg-emerald-100 text-emerald-700'
                      : rem.status === 'queued_for_office'
                      ? 'bg-amber-100 text-amber-800'
                      : 'bg-blue-50 text-blue-700'
                  }`}>
                    {rem.status === 'processed' ? 'Đã xử lý' : rem.status === 'queued_for_office' ? 'Chờ VP đôn đốc' : 'Đã gửi'}
                  </span>
                </div>
              ))}
            </div>
          )
        )}
      </div>
    </div>
  );
}
