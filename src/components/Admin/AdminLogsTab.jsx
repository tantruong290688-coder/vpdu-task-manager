import { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import ExcelJS from 'exceljs';
import { saveAs } from 'file-saver';
import {
  ScrollText,
  Search,
  RefreshCw,
  Download,
  ShieldCheck,
  Eye,
  X,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Clock,
  User,
  ArrowRightLeft,
} from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { callAdminGovernanceApi } from '../../services/adminGovernanceService';

const ACTION_CATEGORIES = [
  { value: '', label: 'Tất cả nhóm hoạt động' },
  { value: 'document', label: 'Văn bản (tải lên, chỉnh sửa, đồng bộ)' },
  { value: 'ai', label: 'Phân tích & Phân tích lại bằng AI' },
  { value: 'delete_restore', label: 'Xóa mềm, Khôi phục & Xóa vĩnh viễn' },
  { value: 'storage', label: 'Dung lượng lưu trữ & Dọn dẹp' },
  { value: 'admin', label: 'Quản trị tài khoản & Cấu hình' },
];

const ACTION_BADGE_MAP = {
  document_upload: { label: 'Tải lên văn bản', cls: 'bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300' },
  document_update: { label: 'Chỉnh sửa văn bản', cls: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-300' },
  document_soft_delete: { label: 'Xóa mềm (Thùng rác)', cls: 'bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300' },
  document_restore: { label: 'Khôi phục văn bản', cls: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300' },
  document_hard_delete: { label: 'Xóa vĩnh viễn', cls: 'bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300' },
  document_archive: { label: 'Chuyển lưu trữ', cls: 'bg-teal-50 text-teal-700 dark:bg-teal-900/30 dark:text-teal-300' },
  ai_reanalyze: { label: 'Yêu cầu AI phân tích lại', cls: 'bg-purple-50 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300' },
  ai_analyze: { label: 'AI phân tích văn bản', cls: 'bg-purple-50 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300' },
  storage_config_update: { label: 'Cấu hình dung lượng', cls: 'bg-cyan-50 text-cyan-700 dark:bg-cyan-900/30 dark:text-cyan-300' },
  storage_clean_orphans: { label: 'Dọn tệp mồ côi', cls: 'bg-orange-50 text-orange-700 dark:bg-orange-900/30 dark:text-orange-300' },
  storage_delete_files: { label: 'Giải phóng / Xóa tệp', cls: 'bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300' },
  admin_create_user: { label: 'Tạo tài khoản', cls: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300' },
  admin_update_user: { label: 'Cập nhật tài khoản', cls: 'bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300' },
  admin_toggle_lock: { label: 'Khóa / Mở khóa TK', cls: 'bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300' },
  admin_delete_user: { label: 'Xóa tài khoản', cls: 'bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300' },
  admin_reset_password: { label: 'Đặt lại mật khẩu', cls: 'bg-orange-50 text-orange-700 dark:bg-orange-900/30 dark:text-orange-300' },
};

function formatTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('vi-VN');
}

function getActionBadge(actionType) {
  const key = String(actionType || '');
  if (ACTION_BADGE_MAP[key]) return ACTION_BADGE_MAP[key];
  return {
    label: key || 'Hoạt động',
    cls: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  };
}

export default function AdminLogsTab() {
  const [items, setItems] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, pageSize: 20, total: 0, totalPages: 1 });
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);

  const [filters, setFilters] = useState({
    keyword: '',
    actionCategory: '',
    dateFrom: '',
    dateTo: '',
    page: 1,
    pageSize: 20,
  });

  const [selectedLog, setSelectedLog] = useState(null);
  const realtimeTimerRef = useRef(null);

  const fetchLogs = useCallback(async (activeFilters, silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await callAdminGovernanceApi('audit_logs', activeFilters);
      setItems(res.items || []);
      setPagination(res.pagination || { page: 1, pageSize: 20, total: 0, totalPages: 1 });
    } catch (err) {
      if (!silent) toast.error('Không thể tải nhật ký hệ thống: ' + err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      fetchLogs(filters);
    }, 0);
    return () => clearTimeout(t);
  }, [filters, fetchLogs]);

  // Realtime cập nhật nhật ký mới ngay lập tức
  useEffect(() => {
    const schedule = () => {
      if (realtimeTimerRef.current) clearTimeout(realtimeTimerRef.current);
      realtimeTimerRef.current = setTimeout(() => {
        fetchLogs(filters, true);
      }, 900);
    };

    const channel = supabase
      .channel('admin-audit-logs-realtime')
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'directive_audit_logs' }, schedule)
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'activity_logs' }, schedule)
      .subscribe();

    return () => {
      if (realtimeTimerRef.current) clearTimeout(realtimeTimerRef.current);
      supabase.removeChannel(channel);
    };
  }, [filters, fetchLogs]);

  const handleExportExcel = async () => {
    setExporting(true);
    try {
      const res = await callAdminGovernanceApi('audit_logs', { ...filters, exportAll: true });
      const rows = res.items || [];
      if (rows.length === 0) {
        toast.error('Không có dòng nhật ký nào để xuất.');
        return;
      }

      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('NhatKyHeThong');
      ws.columns = [
        { header: 'STT', key: 'stt', width: 6 },
        { header: 'Thời gian', key: 'created_at', width: 22 },
        { header: 'Người thực hiện', key: 'actor_name', width: 24 },
        { header: 'Vai trò', key: 'actor_role', width: 14 },
        { header: 'Hành động', key: 'action_label', width: 24 },
        { header: 'Đối tượng', key: 'target', width: 32 },
        { header: 'Nội dung tóm tắt', key: 'summary', width: 46 },
        { header: 'Trạng thái trước', key: 'before_data', width: 36 },
        { header: 'Trạng thái sau', key: 'after_data', width: 36 },
      ];
      ws.getRow(1).font = { bold: true };

      rows.forEach((row, idx) => {
        const badge = getActionBadge(row.action_type);
        ws.addRow({
          stt: idx + 1,
          created_at: formatTime(row.created_at),
          actor_name: row.actor_name || 'Hệ thống',
          actor_role: row.actor_role || 'system',
          action_label: badge.label,
          target: [row.target_type, row.target_label || row.target_id].filter(Boolean).join(' — '),
          summary: row.summary || '',
          before_data: row.before_data ? JSON.stringify(row.before_data) : '',
          after_data: row.after_data ? JSON.stringify(row.after_data) : '',
        });
      });

      const buffer = await wb.xlsx.writeBuffer();
      const blob = new Blob([buffer], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      saveAs(blob, `Nhat_Ky_He_Thong_VPDU_${new Date().toISOString().slice(0, 10)}.xlsx`);
      toast.success(`Đã xuất ${rows.length} dòng nhật ký ra Excel!`);
    } catch (err) {
      toast.error('Lỗi xuất Excel: ' + err.message);
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Banner bất biến & bảo mật */}
      <div className="bg-slate-900 dark:bg-slate-950 text-white rounded-[24px] p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-emerald-500/20 text-emerald-400 flex items-center justify-center shrink-0">
            <ShieldCheck size={20} />
          </div>
          <div>
            <h2 className="text-[15px] font-extrabold">Nhật ký hệ thống bất biến (Chỉ đọc — Append-Only)</h2>
            <p className="text-[12px] text-slate-300 mt-0.5">
              Ghi nhận đầy đủ mọi thao tác tải lên, chỉnh sửa, phân tích AI, xóa mềm, khôi phục, xóa vĩnh viễn, thay đổi dung lượng và cấu hình. Cơ sở dữ liệu khóa quyền sửa/xóa đối với mọi người dùng.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() => fetchLogs(filters)}
            disabled={loading}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/20 text-[12px] font-bold transition-colors"
          >
            <RefreshCw size={15} className={loading ? 'animate-spin' : ''} /> Làm mới
          </button>
          <button
            onClick={handleExportExcel}
            disabled={exporting}
            className="flex items-center gap-1.5 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-[12px] font-bold transition-colors disabled:opacity-50"
          >
            {exporting ? <Loader2 size={15} className="animate-spin" /> : <Download size={15} />}
            Xuất Excel
          </button>
        </div>
      </div>

      {/* Bộ lọc tìm kiếm */}
      <div className="bg-white dark:bg-[#111827] rounded-[24px] shadow-sm border border-slate-100 dark:border-slate-800 p-5">
        <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
          <div className="md:col-span-4 relative">
            <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              placeholder="Tìm người thực hiện, hành động, đối tượng..."
              value={filters.keyword}
              onChange={(e) => setFilters((f) => ({ ...f, keyword: e.target.value, page: 1 }))}
              className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div className="md:col-span-3">
            <select
              value={filters.actionCategory}
              onChange={(e) => setFilters((f) => ({ ...f, actionCategory: e.target.value, page: 1 }))}
              className="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] outline-none focus:ring-2 focus:ring-blue-500"
            >
              {ACTION_CATEGORIES.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-2">
            <input
              type="date"
              value={filters.dateFrom}
              onChange={(e) => setFilters((f) => ({ ...f, dateFrom: e.target.value, page: 1 }))}
              className="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px]"
              title="Từ ngày"
            />
          </div>

          <div className="md:col-span-2">
            <input
              type="date"
              value={filters.dateTo}
              onChange={(e) => setFilters((f) => ({ ...f, dateTo: e.target.value, page: 1 }))}
              className="w-full px-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px]"
              title="Đến ngày"
            />
          </div>

          <div className="md:col-span-1">
            <select
              value={filters.pageSize}
              onChange={(e) => setFilters((f) => ({ ...f, pageSize: Number(e.target.value), page: 1 }))}
              className="w-full px-2.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] font-bold"
              title="Số dòng/trang"
            >
              {[10, 20, 50, 100].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {/* Bảng nhật ký Desktop + Mobile cards */}
      <div className="bg-white dark:bg-[#111827] rounded-[24px] shadow-sm border border-slate-100 dark:border-slate-800 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <h3 className="text-[14px] font-extrabold text-slate-800 dark:text-white flex items-center gap-2">
            <ScrollText size={17} className="text-blue-600" />
            Lịch sử hoạt động hệ thống
            <span className="px-2 py-0.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-[12px] text-slate-500">
              {pagination.total} bản ghi
            </span>
          </h3>
        </div>

        {/* Desktop Table */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left text-[13px]">
            <thead>
              <tr className="bg-slate-50/80 dark:bg-slate-900/50 text-[11px] font-bold text-slate-500 uppercase">
                <th className="px-4 py-3.5">Thời gian</th>
                <th className="px-4 py-3.5">Người thực hiện</th>
                <th className="px-4 py-3.5">Hành động</th>
                <th className="px-4 py-3.5">Đối tượng tác động</th>
                <th className="px-4 py-3.5">Nội dung chi tiết</th>
                <th className="px-4 py-3.5 text-center">Trước / Sau</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
              {loading && items.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-slate-400">
                    <Loader2 size={24} className="animate-spin mx-auto mb-2 text-blue-500" />
                    Đang tải nhật ký hệ thống...
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-14 text-center text-slate-400">
                    Không có bản ghi nhật ký phù hợp bộ lọc.
                  </td>
                </tr>
              ) : (
                items.map((log) => {
                  const badge = getActionBadge(log.action_type);
                  const hasDiff = Boolean(log.before_data || log.after_data);
                  return (
                    <tr key={log.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                      <td className="px-4 py-3.5 whitespace-nowrap text-[12px] text-slate-500">
                        {formatTime(log.created_at)}
                      </td>
                      <td className="px-4 py-3.5">
                        <p className="font-bold text-slate-800 dark:text-slate-100">{log.actor_name}</p>
                        <p className="text-[11px] text-slate-400 uppercase">{log.actor_role}</p>
                      </td>
                      <td className="px-4 py-3.5 whitespace-nowrap">
                        <span className={`inline-flex px-2.5 py-1 rounded-lg text-[11px] font-bold ${badge.cls}`}>
                          {badge.label}
                        </span>
                      </td>
                      <td className="px-4 py-3.5">
                        <p className="font-semibold text-slate-700 dark:text-slate-200 max-w-[200px] truncate" title={log.target_label || log.target_id || ''}>
                          {log.target_label || log.target_id || '—'}
                        </p>
                        <p className="text-[11px] text-slate-400">{log.target_type}</p>
                      </td>
                      <td className="px-4 py-3.5 max-w-md">
                        <p className="text-slate-700 dark:text-slate-300 line-clamp-2">{log.summary}</p>
                      </td>
                      <td className="px-4 py-3.5 text-center">
                        <button
                          onClick={() => setSelectedLog(log)}
                          className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[12px] font-bold transition-colors ${
                            hasDiff
                              ? 'bg-blue-50 text-blue-700 hover:bg-blue-100 dark:bg-blue-900/30 dark:text-blue-300'
                              : 'bg-slate-100 text-slate-500 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-400'
                          }`}
                        >
                          <Eye size={14} /> {hasDiff ? 'So sánh' : 'Chi tiết'}
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Mobile Cards */}
        <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800">
          {items.length === 0 ? (
            <div className="p-8 text-center text-[13px] text-slate-400">
              {loading ? 'Đang tải nhật ký...' : 'Không có bản ghi phù hợp.'}
            </div>
          ) : (
            items.map((log) => {
              const badge = getActionBadge(log.action_type);
              return (
                <div key={log.id} className="p-4 space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className={`px-2 py-0.5 rounded-lg text-[11px] font-bold ${badge.cls}`}>{badge.label}</span>
                    <span className="text-[11px] text-slate-400 flex items-center gap-1">
                      <Clock size={11} /> {formatTime(log.created_at)}
                    </span>
                  </div>
                  <p className="text-[13px] text-slate-800 dark:text-slate-100 font-semibold">{log.summary}</p>
                  <div className="flex items-center justify-between text-[12px] text-slate-500">
                    <span className="flex items-center gap-1">
                      <User size={12} /> {log.actor_name}
                    </span>
                    <button
                      onClick={() => setSelectedLog(log)}
                      className="text-blue-600 font-bold flex items-center gap-1"
                    >
                      <ArrowRightLeft size={13} /> Trước / Sau
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Phân trang */}
        <div className="px-5 py-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-[12px] text-slate-500">
          <span>
            Trang <strong>{pagination.page}</strong> / {pagination.totalPages} ({pagination.total} bản ghi)
          </span>
          <div className="flex items-center gap-1.5">
            <button
              disabled={pagination.page <= 1}
              onClick={() => setFilters((f) => ({ ...f, page: Math.max(1, f.page - 1) }))}
              className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 disabled:opacity-40 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <ChevronLeft size={15} />
            </button>
            <button
              disabled={pagination.page >= pagination.totalPages}
              onClick={() => setFilters((f) => ({ ...f, page: Math.min(pagination.totalPages, f.page + 1) }))}
              className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 disabled:opacity-40 hover:bg-slate-50 dark:hover:bg-slate-800"
            >
              <ChevronRight size={15} />
            </button>
          </div>
        </div>
      </div>

      {/* Modal so sánh trạng thái Trước & Sau */}
      {selectedLog && (
        <div
          className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-[70] flex items-center justify-center p-4"
          onClick={() => setSelectedLog(null)}
        >
          <div
            className="bg-white dark:bg-[#111827] rounded-[24px] w-full max-w-4xl max-h-[85vh] overflow-hidden shadow-2xl border border-slate-100 dark:border-slate-800 flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
              <div>
                <h3 className="text-[16px] font-extrabold text-slate-800 dark:text-white flex items-center gap-2">
                  <ArrowRightLeft size={18} className="text-blue-600" />
                  Chi tiết bản ghi nhật ký hệ thống
                </h3>
                <p className="text-[12px] text-slate-500 mt-0.5">
                  {formatTime(selectedLog.created_at)} • {selectedLog.actor_name} ({selectedLog.actor_role})
                </p>
              </div>
              <button
                onClick={() => setSelectedLog(null)}
                className="w-8 h-8 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center justify-center text-slate-400"
              >
                <X size={16} />
              </button>
            </div>

            <div className="p-6 overflow-y-auto space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-[13px]">
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                  <p className="text-[11px] font-bold uppercase text-slate-400">Hành động</p>
                  <p className="font-bold text-slate-800 dark:text-white mt-0.5">
                    {getActionBadge(selectedLog.action_type).label}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                  <p className="text-[11px] font-bold uppercase text-slate-400">Đối tượng</p>
                  <p className="font-bold text-slate-800 dark:text-white mt-0.5">
                    {selectedLog.target_label || selectedLog.target_id || selectedLog.target_type}
                  </p>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60">
                  <p className="text-[11px] font-bold uppercase text-slate-400">Nguồn nhật ký</p>
                  <p className="font-mono text-[12px] font-bold text-slate-700 dark:text-slate-300 mt-0.5">
                    {selectedLog.source}
                  </p>
                </div>
              </div>

              <div className="p-4 rounded-xl bg-blue-50/60 dark:bg-blue-900/20 border border-blue-100 dark:border-blue-800/40 text-[13px] text-slate-800 dark:text-slate-100">
                <strong>Tóm tắt:</strong> {selectedLog.summary}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-2xl border border-slate-200 dark:border-slate-700 overflow-hidden">
                  <div className="px-4 py-2.5 bg-slate-100 dark:bg-slate-800 text-[12px] font-extrabold text-slate-600 dark:text-slate-300">
                    Trạng thái TRƯỚC khi xử lý
                  </div>
                  <pre className="p-4 text-[11px] font-mono overflow-x-auto max-h-72 text-slate-700 dark:text-slate-300 bg-slate-50/50 dark:bg-slate-900/40">
                    {selectedLog.before_data ? JSON.stringify(selectedLog.before_data, null, 2) : '— Không có dữ liệu trước —'}
                  </pre>
                </div>
                <div className="rounded-2xl border border-emerald-200 dark:border-emerald-900/60 overflow-hidden">
                  <div className="px-4 py-2.5 bg-emerald-50 dark:bg-emerald-900/30 text-[12px] font-extrabold text-emerald-700 dark:text-emerald-300">
                    Trạng thái SAU khi xử lý
                  </div>
                  <pre className="p-4 text-[11px] font-mono overflow-x-auto max-h-72 text-slate-700 dark:text-slate-300 bg-emerald-50/20 dark:bg-slate-900/40">
                    {selectedLog.after_data ? JSON.stringify(selectedLog.after_data, null, 2) : '— Không có dữ liệu sau —'}
                  </pre>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
