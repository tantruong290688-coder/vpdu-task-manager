import { useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import {
  BellRing, Clock, Play, CheckCircle2, Sparkles, Copy, Loader2,
  Building2, Save, Download,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { canManageDirectives } from '../../lib/permissions';
import { fmtDateVn } from '../../lib/directiveConstants';
import {
  draftUrgeWithAi,
  runDirectiveMonitorNow,
  saveDirectiveSystemSetting,
} from '../../services/directiveService';
import { exportUrgeDraftDocx } from '../../utils/exportDirectiveDocx';

const REMINDER_TYPE_LABELS = {
  due_soon_2d: 'Sắp đến hạn (≤02 ngày)',
  due_today: 'Đến hạn hôm nay',
  overdue: 'Quá hạn',
  no_report: 'Chưa có báo cáo',
  report_pending_review: 'Báo cáo chờ kiểm tra',
  supplement_pending: 'Yêu cầu bổ sung chưa xong',
  manual_urge: 'Đôn đốc thủ công',
};

export default function DirectiveRemindersTab({ reminders = [], onOpenTask, onChanged }) {
  const { profile } = useAuth();
  const canManage = canManageDirectives(profile);

  const [running, setRunning] = useState(false);
  const [cronCfg, setCronCfg] = useState({
    enabled: true,
    time_hhmm: '07:30',
    timezone: 'Asia/Ho_Chi_Minh',
    warn_days_before: 2,
  });
  const [savingCfg, setSavingCfg] = useState(false);
  const [draftingForId, setDraftingForId] = useState(null);
  const [draftText, setDraftText] = useState('');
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
    setDraftingForId(taskId);
    try {
      const res = await draftUrgeWithAi({ directiveTaskId: taskId });
      setDraftText(res.draft || '');
      setDraftTaskRef(taskObj);
      toast.success('Đã tạo dự thảo nội dung đôn đốc');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setDraftingForId(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Cấu hình tác vụ định kỳ trên máy chủ (Mục 9) */}
      <div className="bg-white dark:bg-[#0f172a] rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[15px] font-black text-slate-800 dark:text-white flex items-center gap-2">
              <Clock size={17} className="text-blue-600" /> Tác vụ rà soát & nhắc việc định kỳ (Asia/Ho_Chi_Minh)
            </h3>
            <p className="text-[11px] text-slate-500">
              Hoạt động tự động trên máy chủ Vercel Cron kể cả khi không đăng nhập. Tự động ngừng nhắc nhiệm vụ đã kết thúc theo dõi hoặc đã hủy, chống gửi trùng theo ngày.
            </p>
          </div>
          {canManage && (
            <button
              onClick={handleRunNow}
              disabled={running}
              className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-[12px] font-bold flex items-center gap-1.5"
            >
              {running ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
              Chạy rà soát ngay
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 pt-2 border-t border-slate-100 dark:border-slate-800 items-end">
          <label className="flex items-center gap-2 text-[12px] font-bold">
            <input
              type="checkbox"
              checked={Boolean(cronCfg.enabled)}
              disabled={!canManage}
              onChange={(e) => setCronCfg({ ...cronCfg, enabled: e.target.checked })}
              className="w-4 h-4 rounded text-blue-600"
            />
            Bật nhắc việc tự động
          </label>
          <div>
            <label className="block text-[10px] font-black uppercase text-slate-400 mb-1">Giờ rà soát hằng ngày (VN)</label>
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
              {savingCfg ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />} Lưu cấu hình
            </button>
          )}
        </div>
      </div>

      {/* Danh sách cần Văn phòng đôn đốc thủ công (Cơ quan chưa có tài khoản) */}
      <div className="bg-amber-50/60 dark:bg-amber-950/20 rounded-2xl border border-amber-200 dark:border-amber-800/50 p-4 sm:p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-[14px] font-black text-amber-900 dark:text-amber-200 flex items-center gap-2">
              <Building2 size={16} /> Danh sách cần Văn phòng đôn đốc trực tiếp ({manualQueue.length})
            </h3>
            <p className="text-[11px] text-amber-800/80 dark:text-amber-300/80">
              Áp dụng cho các cơ quan, đơn vị chưa có tài khoản trên hệ thống — Văn phòng liên hệ trực tiếp hoặc trình ban hành văn bản đôn đốc.
            </p>
          </div>
        </div>

        {manualQueue.length === 0 ? (
          <p className="text-[12px] text-slate-500 italic">Hiện không có nhiệm vụ nào tồn đọng trong hàng đợi đôn đốc thủ công.</p>
        ) : (
          <div className="space-y-2.5">
            {manualQueue.map((rem) => (
              <div
                key={rem.id}
                className="bg-white dark:bg-[#0f172a] p-3.5 rounded-xl border border-amber-200 dark:border-slate-700 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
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
                  <p className="text-[11px] text-slate-600 dark:text-slate-300 mt-1">{rem.message}</p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                  <button
                    onClick={() => {
                      exportUrgeDraftDocx({ task: rem.task || {}, draftMarkdown: '' });
                      toast.success('Đã tải file Word (.docx) đúng mẫu Công văn đôn đốc VPĐU');
                    }}
                    className="px-2.5 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-[11px] font-bold flex items-center gap-1"
                  >
                    <Download size={12} /> Tải mẫu (.docx)
                  </button>
                  <button
                    disabled={draftingForId === rem.directive_task_id}
                    onClick={() => handleDraftUrge(rem.directive_task_id, rem.task)}
                    className="px-2.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold flex items-center gap-1"
                  >
                    {draftingForId === rem.directive_task_id ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
                    AI soạn mẫu
                  </button>
                  <button
                    onClick={() => handleMarkProcessed(rem.id)}
                    className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold flex items-center gap-1"
                  >
                    <CheckCircle2 size={12} /> Đã đôn đốc
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Dự thảo đôn đốc vừa sinh */}
      {draftText && (
        <div className="bg-white dark:bg-[#0f172a] rounded-2xl border border-indigo-200 dark:border-indigo-800 p-5 space-y-3 shadow-sm">
          <div className="flex items-center justify-between">
            <h4 className="text-[14px] font-black text-indigo-800 dark:text-indigo-300">
              Dự thảo văn bản đôn đốc (Chưa phát hành chính thức)
            </h4>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => {
                  exportUrgeDraftDocx({ task: draftTaskRef, draftMarkdown: draftText });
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

      {/* Nhật ký nhắc việc gần đây */}
      <div className="bg-white dark:bg-[#0f172a] rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800">
          <h3 className="text-[14px] font-black text-slate-800 dark:text-white flex items-center gap-2">
            <BellRing size={16} className="text-[#b91c1c]" /> Nhật ký thông báo & đôn đốc ({recentLog.length})
          </h3>
        </div>
        {recentLog.length === 0 ? (
          <div className="p-8 text-center text-slate-400 text-[13px]">Chưa có lịch sử nhắc việc.</div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {recentLog.map((rem) => (
              <div key={rem.id} className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[12px]">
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
        )}
      </div>
    </div>
  );
}
