import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import {
  ResponsiveContainer,
  PieChart,
  Pie,
  Cell,
  Tooltip as RechartsTooltip,
  Legend,
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  BarChart,
  Bar,
} from 'recharts';
import {
  HardDrive,
  RefreshCw,
  Database,
  Sparkles,
  FileText,
  FileCheck2,
  Paperclip,
  MessageSquare,
  Trash2,
  Unlink,
  TrendingUp,
  AlertTriangle,
  CheckCircle2,
  ShieldAlert,
  Settings2,
  Copy,
  Files,
  Loader2,
  Save,
  Clock,
  Info,
  ExternalLink,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { callAdminGovernanceApi, formatBytes } from '../../services/adminGovernanceService';
import AdminStorageFileManager, { StorageDeleteConfirmModal } from './AdminStorageFileManager';

const PIE_COLORS = ['#dc2626', '#2563eb', '#059669', '#7c3aed', '#f59e0b', '#64748b'];

const FORMAT_ORDER = ['PDF', 'DOCX', 'DOC', 'XLSX', 'XLS', 'PNG', 'JPG', 'Khác'];

function formatDateTime(ts) {
  if (!ts) return 'Chưa đối soát';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('vi-VN');
}

function getAlertBadgeStyle(level) {
  switch (level) {
    case 'critical':
      return {
        wrap: 'bg-red-50 border-red-200 text-red-700 dark:bg-red-900/20 dark:border-red-800 dark:text-red-300',
        bar: 'bg-red-600',
        icon: ShieldAlert,
      };
    case 'high':
      return {
        wrap: 'bg-orange-50 border-orange-200 text-orange-700 dark:bg-orange-900/20 dark:border-orange-800 dark:text-orange-300',
        bar: 'bg-orange-500',
        icon: AlertTriangle,
      };
    case 'watch':
      return {
        wrap: 'bg-amber-50 border-amber-200 text-amber-700 dark:bg-amber-900/20 dark:border-amber-800 dark:text-amber-300',
        bar: 'bg-amber-500',
        icon: AlertTriangle,
      };
    case 'normal':
      return {
        wrap: 'bg-emerald-50 border-emerald-200 text-emerald-700 dark:bg-emerald-900/20 dark:border-emerald-800 dark:text-emerald-300',
        bar: 'bg-emerald-500',
        icon: CheckCircle2,
      };
    default:
      return {
        wrap: 'bg-slate-50 border-slate-200 text-slate-700 dark:bg-slate-800/70 dark:border-slate-700 dark:text-slate-300',
        bar: 'bg-blue-500',
        icon: Info,
      };
  }
}

export default function AdminStorageTab() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [reconciling, setReconciling] = useState(false);
  const [error, setError] = useState('');
  const [historyRange, setHistoryRange] = useState(30); // 7 | 14 | 30
  const [selectedOrphans, setSelectedOrphans] = useState([]);
  const [cleaningOrphans, setCleaningOrphans] = useState(false);
  const [quickDeleteTargets, setQuickDeleteTargets] = useState([]);
  const [openingTopKey, setOpeningTopKey] = useState(null);
  const [fileManagerRefresh, setFileManagerRefresh] = useState(0);

  // Cấu hình hạn mức & ngưỡng cảnh báo
  const [showConfig, setShowConfig] = useState(false);
  const [savingConfig, setSavingConfig] = useState(false);
  const [configForm, setConfigForm] = useState({
    quota_gb: '',
    quota_label: '',
    warn_watch_pct: 70,
    warn_high_pct: 85,
    warn_critical_pct: 95,
  });

  const realtimeTimerRef = useRef(null);

  const syncConfigForm = useCallback((overview) => {
    const cfg = overview?.config || {};
    const qBytes = overview?.quotaBytes || cfg.quota_bytes || null;
    setConfigForm({
      quota_gb: qBytes ? String(Number((qBytes / (1024 * 1024 * 1024)).toFixed(2))) : '',
      quota_label: cfg.quota_label || '',
      warn_watch_pct: Number(cfg.warn_watch_pct ?? 70),
      warn_high_pct: Number(cfg.warn_high_pct ?? 85),
      warn_critical_pct: Number(cfg.warn_critical_pct ?? 95),
    });
  }, []);

  const loadOverview = useCallback(
    async ({ forceReconcile = false, silent = false } = {}) => {
      if (forceReconcile) setReconciling(true);
      else if (!silent) setLoading(true);
      setError('');
      try {
        const res = await callAdminGovernanceApi('storage_overview', { forceReconcile });
        setData(res);
        syncConfigForm(res);
        if (forceReconcile) {
          toast.success('Đã đối soát và đồng bộ dung lượng lưu trữ thực tế!');
        }
      } catch (err) {
        setError(err.message || 'Không thể tải thống kê dung lượng lưu trữ.');
        if (!silent) toast.error(err.message || 'Lỗi tải thống kê dung lượng.');
      } finally {
        setLoading(false);
        setReconciling(false);
      }
    },
    [syncConfigForm]
  );

  useEffect(() => {
    const t = setTimeout(() => {
      loadOverview({ forceReconcile: false });
    }, 0);
    return () => clearTimeout(t);
  }, [loadOverview]);

  // Realtime subscription: tự động cập nhật khi có tải lên/xóa/khôi phục hoặc snapshot mới
  useEffect(() => {
    const scheduleRefresh = (forceReconcile = false) => {
      if (realtimeTimerRef.current) clearTimeout(realtimeTimerRef.current);
      realtimeTimerRef.current = setTimeout(() => {
        loadOverview({ forceReconcile, silent: true });
      }, 1200);
    };

    const channel = supabase
      .channel('admin-storage-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'storage_metrics_snapshots' }, () =>
        scheduleRefresh(false)
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'directive_documents' }, () =>
        scheduleRefresh(true)
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'directive_evidences' }, () =>
        scheduleRefresh(true)
      )
      .on('postgres_changes', { event: '*', schema: 'public', table: 'tasks' }, () =>
        scheduleRefresh(false)
      )
      .subscribe();

    return () => {
      if (realtimeTimerRef.current) clearTimeout(realtimeTimerRef.current);
      supabase.removeChannel(channel);
    };
  }, [loadOverview]);

  const handleSaveConfig = async (e) => {
    e.preventDefault();
    const watch = Number(configForm.warn_watch_pct);
    const high = Number(configForm.warn_high_pct);
    const critical = Number(configForm.warn_critical_pct);
    if (!(watch < high && high < critical)) {
      toast.error('Ngưỡng cảnh báo phải tăng dần: Theo dõi < Cao < Nghiêm trọng.');
      return;
    }

    setSavingConfig(true);
    try {
      const parsedGb = configForm.quota_gb.trim() === '' ? null : Number(configForm.quota_gb);
      if (parsedGb != null && parsedGb > 100000) {
        toast.error(
          `Giá trị ${parsedGb} GB quá lớn (hơn 100 TB). Bạn đang nhập theo đơn vị GB (ví dụ: nhập 10 cho 10 GB, KHÔNG nhập số bytes).`
        );
        setSavingConfig(false);
        return;
      }
      const res = await callAdminGovernanceApi('storage_save_config', {
        quota_gb: parsedGb,
        quota_label: configForm.quota_label.trim(),
        warn_watch_pct: watch,
        warn_high_pct: high,
        warn_critical_pct: critical,
      });
      setData(res);
      syncConfigForm(res);
      setShowConfig(false);
      toast.success('Đã lưu cấu hình hạn mức & ngưỡng cảnh báo lưu trữ!');
    } catch (err) {
      toast.error('Lỗi lưu cấu hình: ' + err.message);
    } finally {
      setSavingConfig(false);
    }
  };

  const handleCleanOrphans = async () => {
    if (selectedOrphans.length === 0) return;
    if (
      !window.confirm(
        `Xác nhận dọn dẹp ${selectedOrphans.length} tệp không còn liên kết dữ liệu trên kho lưu trữ?\n\nHệ thống sẽ tái kiểm tra trên máy chủ để bảo đảm KHÔNG xóa bất kỳ tệp nào còn liên kết với văn bản hay nhiệm vụ.`
      )
    ) {
      return;
    }

    setCleaningOrphans(true);
    try {
      const res = await callAdminGovernanceApi('storage_clean_orphans', { keys: selectedOrphans });
      if (res.overview) {
        setData(res.overview);
        syncConfigForm(res.overview);
      }
      setFileManagerRefresh((n) => n + 1);
      setSelectedOrphans([]);
      toast.success(
        `Đã dọn dẹp ${res.deleted?.length || 0} tệp không còn liên kết` +
          (res.skipped?.length ? ` (bỏ qua ${res.skipped.length} tệp an toàn)` : '')
      );
    } catch (err) {
      toast.error('Lỗi dọn tệp: ' + err.message);
    } finally {
      setCleaningOrphans(false);
    }
  };

  const toggleOrphanKey = (key) => {
    setSelectedOrphans((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]));
  };

  const handleOpenTopFile = async (f) => {
    if (!f?.bucket || f.bucket === 'database-ref' || !f?.key) {
      toast.error('Tệp này không nằm trực tiếp trên kho R2/MinIO.');
      return;
    }
    const id = `${f.bucket}:${f.key}`;
    setOpeningTopKey(id);
    try {
      const res = await callAdminGovernanceApi('storage_preview_file', {
        bucket: f.bucket,
        key: f.key,
      });
      if (res.url) window.open(res.url, '_blank', 'noopener,noreferrer');
    } catch (err) {
      toast.error('Không thể mở tệp: ' + err.message);
    } finally {
      setOpeningTopKey(null);
    }
  };

  const scrollToCleanupManager = () => {
    const el = document.getElementById('storage-file-cleanup-manager');
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const pieData = useMemo(() => {
    if (!data?.breakdown) return [];
    const b = data.breakdown;
    return [
      { name: 'Văn bản chỉ đạo', value: b.directiveDocsBytes || 0 },
      { name: 'Báo cáo, minh chứng', value: b.reportsEvidencesBytes || 0 },
      { name: 'Tệp đính kèm nhiệm vụ', value: b.taskAttachmentsBytes || 0 },
      { name: 'Tệp đính kèm tin nhắn', value: b.messageAttachmentsBytes || 0 },
      { name: 'Thùng rác', value: b.trashBytes || 0 },
      { name: 'Tệp không còn liên kết', value: b.orphanBytes || 0 },
    ].filter((item) => item.value > 0);
  }, [data]);

  const formatChartData = useMemo(() => {
    const fb = data?.formatBreakdown || {};
    return FORMAT_ORDER.map((fmt) => ({
      format: fmt,
      bytes: Number(fb[fmt] || 0),
      mb: Number((Number(fb[fmt] || 0) / (1024 * 1024)).toFixed(2)),
    }));
  }, [data]);

  const lineChartData = useMemo(() => {
    const rows = Array.isArray(data?.history) ? data.history : [];
    const sliced = rows.slice(-historyRange);
    return sliced.map((r) => ({
      date: r.snapshot_date ? `${r.snapshot_date.slice(8, 10)}/${r.snapshot_date.slice(5, 7)}` : '',
      totalMb: Number((Number(r.total_used_bytes || 0) / (1024 * 1024)).toFixed(2)),
      directiveMb: Number((Number(r.directive_docs_bytes || 0) / (1024 * 1024)).toFixed(2)),
      reportsMb: Number((Number(r.reports_evidences_bytes || 0) / (1024 * 1024)).toFixed(2)),
    }));
  }, [data, historyRange]);

  if (loading && !data) {
    return (
      <div className="bg-white dark:bg-[#111827] rounded-[24px] p-12 border border-slate-100 dark:border-slate-800 flex flex-col items-center justify-center gap-3 text-slate-500">
        <Loader2 size={32} className="animate-spin text-blue-600" />
        <p className="text-[14px] font-semibold">Đang đo dung lượng thực tế từ kho lưu trữ và cơ sở dữ liệu...</p>
      </div>
    );
  }

  if (error && !data) {
    return (
      <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-[24px] p-6 flex items-start gap-3">
        <AlertTriangle size={22} className="text-red-500 shrink-0 mt-0.5" />
        <div className="flex-1">
          <p className="font-bold text-red-700 dark:text-red-300">Không thể tải dữ liệu dung lượng lưu trữ</p>
          <p className="text-[13px] text-red-600 dark:text-red-400 mt-1">{error}</p>
          <button
            onClick={() => loadOverview({ forceReconcile: true })}
            className="mt-3 px-4 py-2 rounded-xl bg-red-600 text-white text-[13px] font-bold hover:bg-red-700"
          >
            Thử đối soát lại
          </button>
        </div>
      </div>
    );
  }

  const alertInfo = getAlertBadgeStyle(data?.alertState?.level);
  const AlertIcon = alertInfo.icon;
  const usedPct = data?.usedPercent;
  const barWidth = usedPct != null ? Math.min(100, Math.max(2, usedPct)) : 0;

  return (
    <div className="space-y-6">
      {/* Thanh trạng thái Realtime + Đối soát thủ công + Cấu hình ngưỡng */}
      <div className="bg-white dark:bg-[#111827] rounded-[24px] shadow-sm border border-slate-100 dark:border-slate-800 p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">
              <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
              Cập nhật Realtime
            </span>
            <span className="text-[12px] text-slate-500 dark:text-slate-400 flex items-center gap-1">
              <Clock size={13} /> Đồng bộ gần nhất: <strong className="text-slate-700 dark:text-slate-200">{formatDateTime(data?.lastReconciledAt)}</strong>
            </span>
          </div>
          <p className="text-[12px] text-slate-500 dark:text-slate-400">
            {data?.reconciliationNote || 'Số liệu được tính từ kích thước thực tế của tệp trên kho lưu trữ, không dùng dữ liệu giả lập.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={scrollToCleanupManager}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-[13px] font-bold shadow-sm transition-colors"
          >
            <Trash2 size={16} /> Giải phóng dung lượng
          </button>
          <button
            onClick={() => setShowConfig((v) => !v)}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[13px] font-bold hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
          >
            <Settings2 size={16} /> Cấu hình ngưỡng & Hạn mức
          </button>
          <button
            onClick={() => loadOverview({ forceReconcile: true })}
            disabled={reconciling}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-[13px] font-bold shadow-sm transition-colors disabled:opacity-50"
          >
            <RefreshCw size={16} className={reconciling ? 'animate-spin' : ''} />
            {reconciling ? 'Đang đối soát...' : 'Đồng bộ & Đối soát ngay'}
          </button>
        </div>
      </div>

      {/* Panel cấu hình ngưỡng & hạn mức */}
      {showConfig && (
        <form
          onSubmit={handleSaveConfig}
          className="bg-white dark:bg-[#111827] rounded-[24px] shadow-sm border border-blue-200 dark:border-blue-900/60 p-6 space-y-4"
        >
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-[15px] font-extrabold text-slate-800 dark:text-white">
                Cấu hình hạn mức lưu trữ thực tế & ngưỡng cảnh báo
              </h3>
              <p className="text-[12px] text-slate-500 mt-0.5">
                Cloudflare R2 S3 API không tự công bố hạn mức gói qua API. Để trống ô hạn mức nếu chưa xác định; hệ thống tuyệt đối không tự đặt hạn mức giả định.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-5 gap-4">
            <div>
              <label className="block text-[12px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                Hạn mức thực tế (Đơn vị: GB)
              </label>
              <input
                type="number"
                step="0.1"
                min="0"
                placeholder="VD: 10 (cho 10 GB)"
                value={configForm.quota_gb}
                onChange={(e) => setConfigForm((f) => ({ ...f, quota_gb: e.target.value }))}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[13px]"
              />
              <div className="flex flex-wrap gap-1 mt-1.5">
                {[
                  { gb: '10', label: '10 GB (R2 Free)' },
                  { gb: '50', label: '50 GB' },
                  { gb: '100', label: '100 GB' },
                  { gb: '', label: 'Bỏ hạn mức' },
                ].map((p) => (
                  <button
                    type="button"
                    key={p.label}
                    onClick={() =>
                      setConfigForm((f) => ({
                        ...f,
                        quota_gb: p.gb,
                        quota_label: p.gb ? `${p.label} (Cloudflare R2)` : '',
                      }))
                    }
                    className="px-2 py-0.5 rounded-md bg-slate-100 hover:bg-blue-50 hover:text-blue-600 dark:bg-slate-800 text-[10px] font-bold text-slate-600 dark:text-slate-300"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              {Number(configForm.quota_gb) > 100000 && (
                <p className="text-[11px] text-red-600 font-semibold mt-1">
                  Có vẻ bạn đang nhập số byte!{' '}
                  <button
                    type="button"
                    onClick={() =>
                      setConfigForm((f) => ({
                        ...f,
                        quota_gb: String(Number((Number(f.quota_gb) / (1024 * 1024 * 1024)).toFixed(2))),
                        quota_label: 'Cloudflare R2',
                      }))
                    }
                    className="underline font-bold"
                  >
                    Chuyển sang GB ngay
                  </button>
                </p>
              )}
            </div>
            <div>
              <label className="block text-[12px] font-bold text-slate-600 dark:text-slate-300 mb-1">
                Ghi chú gói lưu trữ
              </label>
              <input
                type="text"
                placeholder="VD: Cloudflare R2 Free 10GB"
                value={configForm.quota_label}
                onChange={(e) => setConfigForm((f) => ({ ...f, quota_label: e.target.value }))}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[13px]"
              />
            </div>
            <div>
              <label className="block text-[12px] font-bold text-amber-600 mb-1">Ngưỡng Cần theo dõi (%)</label>
              <input
                type="number"
                min="10"
                max="90"
                value={configForm.warn_watch_pct}
                onChange={(e) => setConfigForm((f) => ({ ...f, warn_watch_pct: e.target.value }))}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[13px]"
              />
            </div>
            <div>
              <label className="block text-[12px] font-bold text-orange-600 mb-1">Ngưỡng Cảnh báo cao (%)</label>
              <input
                type="number"
                min="20"
                max="95"
                value={configForm.warn_high_pct}
                onChange={(e) => setConfigForm((f) => ({ ...f, warn_high_pct: e.target.value }))}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[13px]"
              />
            </div>
            <div>
              <label className="block text-[12px] font-bold text-red-600 mb-1">Ngưỡng Nghiêm trọng (%)</label>
              <input
                type="number"
                min="30"
                max="99"
                value={configForm.warn_critical_pct}
                onChange={(e) => setConfigForm((f) => ({ ...f, warn_critical_pct: e.target.value }))}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[13px]"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowConfig(false)}
              className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-[13px] font-semibold"
            >
              Đóng
            </button>
            <button
              type="submit"
              disabled={savingConfig}
              className="flex items-center gap-2 px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-[13px] font-bold disabled:opacity-50"
            >
              {savingConfig ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
              Lưu cấu hình
            </button>
          </div>
        </form>
      )}

      {/* Thanh tiến độ tổng thể + Cảnh báo ngưỡng */}
      <div className="bg-white dark:bg-[#111827] rounded-[24px] shadow-sm border border-slate-100 dark:border-slate-800 p-6 space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-2xl bg-blue-50 dark:bg-blue-900/20 text-blue-600 flex items-center justify-center">
              <HardDrive size={22} />
            </div>
            <div>
              <h2 className="text-[16px] font-extrabold text-slate-800 dark:text-white">
                Tổng quan dung lượng kho lưu trữ tệp
              </h2>
              <p className="text-[12px] text-slate-500">
                Tổng cộng <strong>{data?.totalFilesCount || 0}</strong> tệp thực tế — Không tính trùng dung lượng giữa các phân nhóm
              </p>
            </div>
          </div>

          <div className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border text-[13px] font-bold ${alertInfo.wrap}`}>
            <AlertIcon size={16} />
            <span>{data?.alertState?.label || 'Chưa xác định hạn mức'}</span>
            {usedPct != null && <span className="ml-1">({usedPct}%)</span>}
          </div>
        </div>

        {/* 4 KPI Tổng hợp chính */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-700/60">
            <p className="text-[11px] font-bold uppercase text-slate-400">Tổng hạn mức lưu trữ</p>
            <p className="text-[20px] font-extrabold text-slate-800 dark:text-white mt-1">
              {data?.quotaKnown ? formatBytes(data.quotaBytes) : 'Chưa xác định được hạn mức'}
            </p>
            <p className="text-[11px] text-slate-500 mt-0.5">{data?.quotaLabel}</p>
          </div>

          <div className="p-4 rounded-2xl bg-blue-50/70 dark:bg-blue-900/20 border border-blue-100 dark:border-blue-800/40">
            <p className="text-[11px] font-bold uppercase text-blue-600 dark:text-blue-400">Tổng dung lượng tệp đã sử dụng</p>
            <p className="text-[22px] font-extrabold text-blue-700 dark:text-blue-300 mt-1">
              {formatBytes(data?.totalUsedBytes || 0)}
            </p>
            <p className="text-[11px] text-blue-600/80 dark:text-blue-400 mt-0.5">
              Đo trực tiếp từ kho lưu trữ tệp (R2/MinIO)
            </p>
          </div>

          <div className="p-4 rounded-2xl bg-emerald-50/70 dark:bg-emerald-900/20 border border-emerald-100 dark:border-emerald-800/40">
            <p className="text-[11px] font-bold uppercase text-emerald-600 dark:text-emerald-400">Dung lượng còn khả dụng</p>
            <p className="text-[20px] font-extrabold text-emerald-700 dark:text-emerald-300 mt-1">
              {data?.quotaKnown ? formatBytes(data.availableBytes) : 'Chưa xác định'}
            </p>
            <p className="text-[11px] text-emerald-600/80 dark:text-emerald-400 mt-0.5">
              {data?.quotaKnown ? `Còn ${(100 - (usedPct || 0)).toFixed(2)}% hạn mức` : 'Cần khai báo hạn mức gói để tính'}
            </p>
          </div>

          <div className="p-4 rounded-2xl bg-purple-50/70 dark:bg-purple-900/20 border border-purple-100 dark:border-purple-800/40">
            <p className="text-[11px] font-bold uppercase text-purple-600 dark:text-purple-400">Tăng trưởng tệp (Ngày / Tuần / Tháng)</p>
            <div className="mt-1 space-y-0.5 text-[12px] font-bold text-purple-800 dark:text-purple-200">
              <div className="flex justify-between">
                <span className="font-medium text-slate-500">Hôm nay:</span>
                <span>+{formatBytes(data?.growth?.dayBytes || 0)}</span>
              </div>
              <div className="flex justify-between">
                <span className="font-medium text-slate-500">7 ngày:</span>
                <span>+{formatBytes(data?.growth?.weekBytes || 0)}</span>
              </div>
              <div className="flex justify-between">
                <span className="font-medium text-slate-500">30 ngày:</span>
                <span>+{formatBytes(data?.growth?.monthBytes || 0)}</span>
              </div>
            </div>
          </div>
        </div>

        {/* Thanh tiến độ tỷ lệ sử dụng */}
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[12px] font-semibold text-slate-600 dark:text-slate-300">
            <span>Tỷ lệ sử dụng dung lượng tệp</span>
            <span>
              {usedPct != null
                ? `${usedPct}% (${formatBytes(data.totalUsedBytes)} / ${formatBytes(data.quotaBytes)})`
                : 'Chưa xác định tỷ lệ % do nhà cung cấp chưa trả hạn mức gói'}
            </span>
          </div>
          <div className="w-full h-3.5 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
            <div
              className={`h-full rounded-full transition-all duration-500 ${alertInfo.bar}`}
              style={{ width: `${usedPct != null ? barWidth : 100}%`, opacity: usedPct != null ? 1 : 0.2 }}
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400 pt-1">
            <span>Bình thường: &lt;{data?.config?.warn_watch_pct ?? 70}%</span>
            <span>Cần theo dõi: {data?.config?.warn_watch_pct ?? 70}%–{data?.config?.warn_high_pct ?? 85}%</span>
            <span>Cảnh báo cao: {data?.config?.warn_high_pct ?? 85}%–{data?.config?.warn_critical_pct ?? 95}%</span>
            <span>Nghiêm trọng: &ge;{data?.config?.warn_critical_pct ?? 95}%</span>
          </div>
        </div>
      </div>

      {/* 6 nhóm dung lượng tệp độc lập + 2 thẻ dung lượng CSDL & dữ liệu AI tách biệt */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[
          { label: 'Văn bản chỉ đạo', value: data?.breakdown?.directiveDocsBytes, icon: FileText, color: 'text-red-600 bg-red-50 dark:bg-red-900/20' },
          { label: 'Báo cáo, minh chứng', value: data?.breakdown?.reportsEvidencesBytes, icon: FileCheck2, color: 'text-blue-600 bg-blue-50 dark:bg-blue-900/20' },
          { label: 'Tệp đính kèm nhiệm vụ', value: data?.breakdown?.taskAttachmentsBytes, icon: Paperclip, color: 'text-emerald-600 bg-emerald-50 dark:bg-emerald-900/20' },
          { label: 'Tệp đính kèm tin nhắn', value: data?.breakdown?.messageAttachmentsBytes, icon: MessageSquare, color: 'text-purple-600 bg-purple-50 dark:bg-purple-900/20' },
          { label: 'Văn bản trong thùng rác', value: data?.breakdown?.trashBytes, icon: Trash2, color: 'text-amber-600 bg-amber-50 dark:bg-amber-900/20' },
          { label: 'Tệp không còn liên kết', value: data?.breakdown?.orphanBytes, icon: Unlink, color: 'text-slate-600 bg-slate-100 dark:bg-slate-800' },
          {
            label: 'Cơ sở dữ liệu PostgreSQL (Tách biệt)',
            value: data?.platformSizes?.databaseSizeBytes,
            isNullable: true,
            icon: Database,
            color: 'text-indigo-600 bg-indigo-50 dark:bg-indigo-900/20',
          },
          {
            label: 'Dữ liệu phân tích AI (Tách biệt)',
            value: data?.platformSizes?.aiDataBytes,
            isNullable: true,
            icon: Sparkles,
            color: 'text-fuchsia-600 bg-fuchsia-50 dark:bg-fuchsia-900/20',
          },
        ].map((card) => {
          const Icon = card.icon;
          return (
            <div
              key={card.label}
              className="bg-white dark:bg-[#111827] rounded-2xl p-4 border border-slate-100 dark:border-slate-800 shadow-sm flex items-center gap-3.5"
            >
              <div className={`w-11 h-11 rounded-xl flex items-center justify-center shrink-0 ${card.color}`}>
                <Icon size={20} />
              </div>
              <div className="min-w-0">
                <p className="text-[11px] font-bold text-slate-500 dark:text-slate-400 truncate">{card.label}</p>
                <p className="text-[17px] font-extrabold text-slate-800 dark:text-white mt-0.5">
                  {card.isNullable && card.value == null ? 'Chưa kích hoạt RPC' : formatBytes(card.value || 0)}
                </p>
              </div>
            </div>
          );
        })}
      </div>

      {/* Đề xuất tối ưu dung lượng an toàn */}
      {Array.isArray(data?.recommendations) && data.recommendations.length > 0 && (
        <div className="bg-amber-50/70 dark:bg-amber-900/10 border border-amber-200 dark:border-amber-800/60 rounded-[24px] p-5 space-y-3">
          <div className="flex items-center gap-2 text-amber-800 dark:text-amber-300 font-extrabold text-[14px]">
            <Sparkles size={18} />
            Đề xuất giải phóng dung lượng an toàn (Hệ thống không tự động xóa văn bản nghiệp vụ)
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {data.recommendations.map((rec) => (
              <div
                key={rec.type}
                className="bg-white dark:bg-[#111827] rounded-2xl p-4 border border-amber-100 dark:border-amber-900/40"
              >
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[13px] font-bold text-slate-800 dark:text-white">{rec.title}</p>
                  <span className="px-2 py-0.5 rounded-lg bg-amber-100 text-amber-800 text-[11px] font-extrabold shrink-0">
                    ~{formatBytes(rec.reclaimableBytes)}
                  </span>
                </div>
                <p className="text-[12px] text-slate-500 dark:text-slate-400 mt-1.5">{rec.detail}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Biểu đồ trực quan: Tròn + Đường + Cột định dạng */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Pie chart: Phân bổ theo nhóm dữ liệu */}
        <div className="bg-white dark:bg-[#111827] rounded-[24px] p-6 border border-slate-100 dark:border-slate-800 shadow-sm">
          <h3 className="text-[15px] font-extrabold text-slate-800 dark:text-white mb-4">
            Phân bổ dung lượng theo nhóm dữ liệu
          </h3>
          {pieData.length === 0 ? (
            <div className="h-64 flex items-center justify-center text-[13px] text-slate-400">
              Chưa có tệp lưu trữ để thống kê.
            </div>
          ) : (
            <div className="h-72">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie
                    data={pieData}
                    dataKey="value"
                    nameKey="name"
                    cx="50%"
                    cy="50%"
                    innerRadius={55}
                    outerRadius={95}
                    paddingAngle={2}
                  >
                    {pieData.map((entry, idx) => (
                      <Cell key={entry.name} fill={PIE_COLORS[idx % PIE_COLORS.length]} />
                    ))}
                  </Pie>
                  <RechartsTooltip formatter={(val) => formatBytes(val)} />
                  <Legend wrapperStyle={{ fontSize: '12px' }} />
                </PieChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* Bar chart: Thống kê theo định dạng */}
        <div className="bg-white dark:bg-[#111827] rounded-[24px] p-6 border border-slate-100 dark:border-slate-800 shadow-sm">
          <h3 className="text-[15px] font-extrabold text-slate-800 dark:text-white mb-4">
            Dung lượng theo định dạng tệp (MB)
          </h3>
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={formatChartData} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="format" tick={{ fontSize: 12 }} />
                <YAxis tick={{ fontSize: 12 }} unit=" MB" />
                <RechartsTooltip formatter={(_, __, props) => formatBytes(props?.payload?.bytes || 0)} />
                <Bar dataKey="mb" name="Dung lượng" fill="#2563eb" radius={[8, 8, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>
      </div>

      {/* Line chart: Biến động dung lượng theo ngày/tuần/tháng */}
      <div className="bg-white dark:bg-[#111827] rounded-[24px] p-6 border border-slate-100 dark:border-slate-800 shadow-sm">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
          <div className="flex items-center gap-2">
            <TrendingUp size={18} className="text-blue-600" />
            <h3 className="text-[15px] font-extrabold text-slate-800 dark:text-white">
              Biến động dung lượng lưu trữ theo thời gian (MB)
            </h3>
          </div>
          <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
            {[
              { days: 7, label: '7 ngày' },
              { days: 14, label: '14 ngày' },
              { days: 30, label: '30 ngày' },
            ].map((opt) => (
              <button
                key={opt.days}
                onClick={() => setHistoryRange(opt.days)}
                className={`px-3 py-1 rounded-lg text-[12px] font-bold transition-colors ${
                  historyRange === opt.days
                    ? 'bg-white dark:bg-slate-700 text-blue-600 dark:text-blue-300 shadow-sm'
                    : 'text-slate-500 hover:text-slate-700'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {lineChartData.length === 0 ? (
          <div className="h-60 flex items-center justify-center text-[13px] text-slate-400">
            Hệ thống sẽ tích lũy điểm dữ liệu biểu đồ đường sau mỗi ngày đối soát.
          </div>
        ) : (
          <div className="h-72">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={lineChartData} margin={{ top: 8, right: 16, left: 0, bottom: 8 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                <XAxis dataKey="date" tick={{ fontSize: 12 }} />
                <YAxis tick={{ fontSize: 12 }} unit=" MB" />
                <RechartsTooltip formatter={(v) => `${v} MB`} />
                <Legend wrapperStyle={{ fontSize: '12px' }} />
                <Line type="monotone" dataKey="totalMb" name="Tổng dung lượng (MB)" stroke="#2563eb" strokeWidth={2.5} dot={{ r: 3 }} />
                <Line type="monotone" dataKey="directiveMb" name="Văn bản chỉ đạo (MB)" stroke="#dc2626" strokeWidth={2} dot={{ r: 2 }} />
                <Line type="monotone" dataKey="reportsMb" name="Báo cáo, minh chứng (MB)" stroke="#059669" strokeWidth={2} dot={{ r: 2 }} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      {/* Trình quản lý & Giải phóng dung lượng — Duyệt & Xóa tệp tùy ý của Admin */}
      <AdminStorageFileManager
        refreshSignal={fileManagerRefresh}
        onFilesDeleted={(nextOverview) => {
          if (nextOverview) {
            setData(nextOverview);
            syncConfigForm(nextOverview);
          } else {
            loadOverview({ forceReconcile: true, silent: true });
          }
        }}
      />

      {/* Top 20 tệp có dung lượng lớn nhất */}
      <div className="bg-white dark:bg-[#111827] rounded-[24px] border border-slate-100 dark:border-slate-800 shadow-sm overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <h3 className="text-[15px] font-extrabold text-slate-800 dark:text-white flex items-center gap-2">
            <Files size={18} className="text-blue-600" />
            Top 20 tệp có dung lượng lớn nhất
          </h3>
          <span className="text-[12px] font-bold text-slate-400">{(data?.topLargestFiles || []).length} tệp</span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left text-[13px]">
            <thead>
              <tr className="bg-slate-50/80 dark:bg-slate-900/50 text-[11px] font-bold text-slate-500 uppercase">
                <th className="px-5 py-3 w-12">STT</th>
                <th className="px-5 py-3">Tên tệp</th>
                <th className="px-5 py-3">Phân nhóm</th>
                <th className="px-5 py-3">Định dạng</th>
                <th className="px-5 py-3 text-right">Dung lượng</th>
                <th className="px-5 py-3">Cập nhật</th>
                <th className="px-5 py-3 text-center">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
              {(data?.topLargestFiles || []).length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-10 text-center text-slate-400">
                    Chưa có tệp nào trong kho lưu trữ.
                  </td>
                </tr>
              ) : (
                (data?.topLargestFiles || []).map((f, idx) => {
                  const canDeleteDirect = Boolean(f.bucket && f.bucket !== 'database-ref' && f.key);
                  const rowId = `${f.bucket}:${f.key}`;
                  return (
                    <tr key={`${f.bucket}-${f.key}-${idx}`} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                      <td className="px-5 py-3 font-bold text-slate-400">{idx + 1}</td>
                      <td className="px-5 py-3">
                        <p className="font-bold text-slate-800 dark:text-slate-100 truncate max-w-md" title={f.name}>
                          {f.name}
                        </p>
                        {f.docCode && <span className="text-[11px] text-blue-600 font-semibold">{f.docCode}</span>}
                      </td>
                      <td className="px-5 py-3">
                        <span className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-semibold text-slate-600 dark:text-slate-300">
                          {f.category}
                        </span>
                      </td>
                      <td className="px-5 py-3 font-bold text-slate-600 dark:text-slate-300">{f.format}</td>
                      <td className="px-5 py-3 text-right font-extrabold text-slate-800 dark:text-white">
                        {formatBytes(f.size)}
                      </td>
                      <td className="px-5 py-3 text-[12px] text-slate-500">{formatDateTime(f.lastModified)}</td>
                      <td className="px-5 py-3">
                        {canDeleteDirect ? (
                          <div className="flex items-center justify-center gap-1">
                            <button
                              onClick={() => handleOpenTopFile(f)}
                              disabled={openingTopKey === rowId}
                              title="Mở / Tải tệp"
                              className="p-1.5 rounded-lg text-slate-400 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/20"
                            >
                              {openingTopKey === rowId ? <Loader2 size={14} className="animate-spin" /> : <ExternalLink size={14} />}
                            </button>
                            <button
                              onClick={() => setQuickDeleteTargets([f])}
                              title="Xóa tệp để giải phóng dung lượng"
                              className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20"
                            >
                              <Trash2 size={14} />
                            </button>
                          </div>
                        ) : (
                          <span className="block text-center text-[11px] text-slate-400">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Modal xác nhận xóa nhanh từ Top 20 */}
      <StorageDeleteConfirmModal
        key={quickDeleteTargets.map((t) => `${t.bucket}:${t.key}`).join('|')}
        targets={quickDeleteTargets}
        onClose={() => setQuickDeleteTargets([])}
        onCompleted={(res) => {
          setQuickDeleteTargets([]);
          setFileManagerRefresh((n) => n + 1);
          if (res?.overview) {
            setData(res.overview);
            syncConfigForm(res.overview);
          } else {
            loadOverview({ forceReconcile: true, silent: true });
          }
        }}
      />

      {/* Hai bảng: Tệp trùng lặp SHA-256 & Tệp không còn liên kết (Orphan) */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Danh sách tệp trùng lặp SHA-256 */}
        <div className="bg-white dark:bg-[#111827] rounded-[24px] border border-slate-100 dark:border-slate-800 shadow-sm overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
            <h3 className="text-[15px] font-extrabold text-slate-800 dark:text-white flex items-center gap-2">
              <Copy size={17} className="text-amber-500" />
              Tệp trùng lặp theo mã băm SHA-256
            </h3>
            <span className="px-2 py-0.5 rounded-lg bg-amber-50 text-amber-700 text-[12px] font-bold">
              {(data?.duplicateFiles || []).length} nhóm
            </span>
          </div>
          <div className="p-5 space-y-3 max-h-96 overflow-y-auto">
            {(data?.duplicateFiles || []).length === 0 ? (
              <div className="py-8 text-center text-[13px] text-emerald-600 font-semibold flex flex-col items-center gap-2">
                <CheckCircle2 size={26} />
                Không phát hiện tệp trùng lặp SHA-256.
              </div>
            ) : (
              (data?.duplicateFiles || []).map((grp) => (
                <div
                  key={grp.sha256}
                  className="p-3.5 rounded-2xl border border-amber-200/70 dark:border-amber-900/50 bg-amber-50/40 dark:bg-amber-900/10 space-y-2"
                >
                  <div className="flex items-center justify-between gap-2 text-[12px]">
                    <span className="font-mono text-slate-600 dark:text-slate-300">
                      SHA-256: {grp.sha256.slice(0, 14)}...
                    </span>
                    <span className="font-bold text-amber-700">
                      {grp.count} bản • Tiết kiệm ~{formatBytes(grp.reclaimableBytes)}
                    </span>
                  </div>
                  <ul className="space-y-1 text-[12px]">
                    {(grp.items || []).map((item) => (
                      <li key={item.id} className="flex items-center justify-between gap-2 text-slate-700 dark:text-slate-200">
                        <span className="truncate">
                          • {item.doc_code ? `[${item.doc_code}] ` : ''}
                          {item.file_name || item.title}
                        </span>
                        <span className="text-[11px] text-slate-400 shrink-0">
                          {formatBytes(item.file_size)}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Danh sách tệp không còn liên kết (Orphan files) */}
        <div className="bg-white dark:bg-[#111827] rounded-[24px] border border-slate-100 dark:border-slate-800 shadow-sm overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
            <h3 className="text-[15px] font-extrabold text-slate-800 dark:text-white flex items-center gap-2">
              <Unlink size={17} className="text-slate-500" />
              Tệp không còn liên kết dữ liệu
            </h3>
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 text-[12px] font-bold">
                {(data?.orphanFiles || []).length} tệp
              </span>
              {selectedOrphans.length > 0 && (
                <button
                  onClick={handleCleanOrphans}
                  disabled={cleaningOrphans}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-[12px] font-bold disabled:opacity-50"
                >
                  {cleaningOrphans ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                  Dọn {selectedOrphans.length} tệp
                </button>
              )}
            </div>
          </div>

          <div className="p-5 space-y-2 max-h-96 overflow-y-auto">
            {(data?.orphanFiles || []).length === 0 ? (
              <div className="py-8 text-center text-[13px] text-emerald-600 font-semibold flex flex-col items-center gap-2">
                <CheckCircle2 size={26} />
                Kho lưu trữ sạch — không có tệp mồ côi.
              </div>
            ) : (
              (data?.orphanFiles || []).map((f) => {
                const checked = selectedOrphans.includes(f.key);
                return (
                  <label
                    key={f.key}
                    className={`flex items-center justify-between gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${
                      checked
                        ? 'border-red-300 bg-red-50/50 dark:border-red-800 dark:bg-red-900/10'
                        : 'border-slate-100 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleOrphanKey(f.key)}
                        className="w-4 h-4 rounded accent-red-600 shrink-0"
                      />
                      <div className="min-w-0">
                        <p className="text-[13px] font-bold text-slate-800 dark:text-slate-100 truncate">{f.name}</p>
                        <p className="text-[11px] text-slate-400 truncate">{formatDateTime(f.lastModified)}</p>
                      </div>
                    </div>
                    <span className="text-[12px] font-extrabold text-slate-700 dark:text-slate-200 shrink-0">
                      {formatBytes(f.size)}
                    </span>
                  </label>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
