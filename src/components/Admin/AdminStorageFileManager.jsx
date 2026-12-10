import { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import {
  Search,
  Trash2,
  ExternalLink,
  RefreshCw,
  Loader2,
  AlertTriangle,
  ShieldAlert,
  ChevronLeft,
  ChevronRight,
  X,
  HardDrive,
  Link2,
  CheckCircle2,
} from 'lucide-react';
import { callAdminGovernanceApi, formatBytes } from '../../services/adminGovernanceService';

const CATEGORY_OPTIONS = [
  { value: '', label: 'Tất cả nhóm tệp' },
  { value: 'Văn bản chỉ đạo', label: 'Văn bản chỉ đạo' },
  { value: 'Báo cáo, minh chứng', label: 'Báo cáo, minh chứng' },
  { value: 'Tệp đính kèm nhiệm vụ', label: 'Tệp đính kèm nhiệm vụ' },
  { value: 'Tệp đính kèm tin nhắn', label: 'Tệp đính kèm tin nhắn' },
  { value: 'Thùng rác', label: 'Thùng rác' },
  { value: 'Tệp không còn liên kết', label: 'Tệp không còn liên kết' },
  { value: 'Ảnh đại diện', label: 'Ảnh đại diện' },
];

const FORMAT_OPTIONS = ['', 'PDF', 'DOCX', 'DOC', 'XLSX', 'XLS', 'PNG', 'JPG', 'Khác'];

const REASON_PRESETS = [
  'Giải phóng dung lượng lưu trữ hệ thống',
  'Xóa tệp đính kèm tin nhắn dung lượng lớn / đã cũ',
  'Xóa tệp trùng lặp không còn nhu cầu lưu giữ',
  'Dọn dẹp tệp tạm / tệp không còn liên kết',
];

function formatDateTime(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('vi-VN');
}

function getCategoryStyle(category) {
  switch (category) {
    case 'Văn bản chỉ đạo':
      return 'bg-red-50 text-red-700 dark:bg-red-900/30 dark:text-red-300';
    case 'Báo cáo, minh chứng':
      return 'bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300';
    case 'Tệp đính kèm nhiệm vụ':
      return 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300';
    case 'Tệp đính kèm tin nhắn':
      return 'bg-purple-50 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300';
    case 'Thùng rác':
      return 'bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300';
    case 'Tệp không còn liên kết':
      return 'bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200';
    default:
      return 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300';
  }
}

export function StorageDeleteConfirmModal({ targets = [], onClose, onCompleted }) {
  const [reason, setReason] = useState(REASON_PRESETS[0]);
  const [confirmPhrase, setConfirmPhrase] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (!targets.length) return null;

  const totalBytes = targets.reduce((s, f) => s + Number(f.size || 0), 0);
  const linkedCount = targets.filter((f) => f.isLinked || f.documentId || f.taskId || f.evidenceId).length;
  const canSubmit =
    !submitting &&
    reason.trim().length > 0 &&
    ['XOA TEP', 'XOA VINH VIEN'].includes(confirmPhrase.trim().toUpperCase());

  const handleConfirm = async (e) => {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      const res = await callAdminGovernanceApi('storage_delete_files', {
        items: targets.map((t) => ({
          bucket: t.bucket,
          key: t.key,
          name: t.name,
          size: t.size,
          category: t.category,
          documentId: t.documentId || null,
          taskId: t.taskId || null,
          evidenceId: t.evidenceId || null,
          calendarAttachmentId: t.calendarAttachmentId || null,
        })),
        reason: reason.trim(),
        confirmPhrase: confirmPhrase.trim(),
      });

      const okCount = res.deleted?.length || 0;
      const failCount = res.failed?.length || 0;
      if (okCount > 0) {
        toast.success(
          `Đã xóa ${okCount} tệp và giải phóng ${formatBytes(res.reclaimedBytes || 0)}!` +
            (failCount ? ` (${failCount} tệp lỗi)` : '')
        );
      } else if (failCount > 0) {
        toast.error(`Không thể xóa tệp: ${res.failed[0]?.error || 'Lỗi lưu trữ'}`);
      }
      onCompleted?.(res);
      onClose();
    } catch (err) {
      toast.error('Lỗi giải phóng dung lượng: ' + err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[85] bg-slate-900/65 backdrop-blur-sm flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-white dark:bg-[#0f172a] w-full max-w-2xl max-h-[90vh] rounded-[24px] shadow-2xl border border-red-200 dark:border-red-900/60 overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 bg-red-50 dark:bg-red-950/40 border-b border-red-200 dark:border-red-900 flex items-center justify-between">
          <h3 className="text-[16px] font-black text-red-800 dark:text-red-200 flex items-center gap-2">
            <ShieldAlert size={20} />
            Xác nhận xóa tệp &amp; giải phóng dung lượng ({targets.length} tệp)
          </h3>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-full hover:bg-red-100 dark:hover:bg-red-900/40 flex items-center justify-center text-red-600"
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleConfirm} className="p-6 overflow-y-auto space-y-4 text-[13px]">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="p-3.5 rounded-2xl bg-emerald-50 dark:bg-emerald-900/20 border border-emerald-200 dark:border-emerald-800">
              <p className="text-[11px] font-bold uppercase text-emerald-700 dark:text-emerald-300">
                Dung lượng sẽ giải phóng ngay
              </p>
              <p className="text-[20px] font-black text-emerald-700 dark:text-emerald-200 mt-0.5">
                {formatBytes(totalBytes)}
              </p>
            </div>
            <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700">
              <p className="text-[11px] font-bold uppercase text-slate-500">Số tệp đang có liên kết CSDL</p>
              <p className="text-[20px] font-black text-slate-800 dark:text-white mt-0.5">
                {linkedCount} / {targets.length} tệp
              </p>
            </div>
          </div>

          {linkedCount > 0 && (
            <div className="p-3.5 rounded-xl bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 flex items-start gap-2.5 text-[12px] text-amber-800 dark:text-amber-200">
              <AlertTriangle size={18} className="shrink-0 mt-0.5 text-amber-600" />
              <div>
                <strong>Lưu ý bảo toàn dữ liệu:</strong> Có {linkedCount} tệp đang gắn với văn bản/nhiệm vụ/minh chứng. Khi xóa tại đây, hệ thống sẽ <strong>xóa vĩnh viễn tệp vật lý trên Cloudflare R2</strong> để giải phóng dung lượng và gỡ liên kết tệp, đồng thời <strong>GIỮ NGUYÊN</strong> hồ sơ nhiệm vụ, nội dung trích xuất, kết quả AI và nhật ký hệ thống (không xóa dây chuyền).
              </div>
            </div>
          )}

          {/* Danh sách tệp sẽ xóa */}
          <div className="rounded-xl border border-slate-200 dark:border-slate-700 max-h-44 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
            {targets.map((f) => (
              <div key={`${f.bucket}:${f.key}`} className="px-3.5 py-2 flex items-center justify-between gap-2 text-[12px]">
                <div className="min-w-0">
                  <p className="font-bold text-slate-800 dark:text-slate-100 truncate">{f.name}</p>
                  <p className="text-[11px] text-slate-400 truncate">
                    {f.category} {f.linkLabel ? `• ${f.linkLabel}` : ''}
                  </p>
                </div>
                <span className="font-extrabold text-slate-700 dark:text-slate-200 shrink-0">
                  {formatBytes(f.size)}
                </span>
              </div>
            ))}
          </div>

          {/* Lý do xóa */}
          <div>
            <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1.5">
              Lý do xóa tệp &amp; giải phóng dung lượng * (ghi vào Nhật ký hệ thống)
            </label>
            <div className="flex flex-wrap gap-1.5 mb-2">
              {REASON_PRESETS.map((preset) => (
                <button
                  type="button"
                  key={preset}
                  onClick={() => setReason(preset)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors ${
                    reason === preset
                      ? 'bg-blue-50 border-blue-300 text-blue-700 dark:bg-blue-900/30 dark:border-blue-700 dark:text-blue-300'
                      : 'bg-slate-50 border-slate-200 text-slate-600 hover:bg-slate-100 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-300'
                  }`}
                >
                  {preset}
                </button>
              ))}
            </div>
            <input
              type="text"
              required
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Nhập lý do xóa tệp..."
              className="w-full px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] outline-none focus:ring-2 focus:ring-red-500"
            />
          </div>

          {/* Bước 2: Nhập cụm từ xác nhận */}
          <div>
            <label className="block text-[11px] font-bold uppercase text-red-600 dark:text-red-400 mb-1">
              Xác nhận bước 2: Nhập chính xác cụm từ <code className="px-1.5 py-0.5 rounded bg-red-100 dark:bg-red-900/40">XOA TEP</code>
            </label>
            <input
              type="text"
              required
              value={confirmPhrase}
              onChange={(e) => setConfirmPhrase(e.target.value)}
              placeholder="Nhập: XOA TEP"
              className="w-full px-3.5 py-2.5 rounded-xl bg-red-50/40 dark:bg-red-950/20 border border-red-300 dark:border-red-800 text-[13px] font-bold uppercase outline-none focus:ring-2 focus:ring-red-500"
            />
          </div>

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-[13px] font-bold"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              className="flex items-center gap-2 px-5 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-[13px] font-bold disabled:opacity-40 transition-colors"
            >
              {submitting ? <Loader2 size={15} className="animate-spin" /> : <Trash2 size={15} />}
              Xóa vĩnh viễn &amp; Giải phóng {formatBytes(totalBytes)}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function AdminStorageFileManager({ refreshSignal = 0, onFilesDeleted }) {
  const [files, setFiles] = useState([]);
  const [totalSize, setTotalSize] = useState(0);
  const [pagination, setPagination] = useState({ page: 1, pageSize: 20, total: 0, totalPages: 1 });
  const [loading, setLoading] = useState(true);
  const [openingKey, setOpeningKey] = useState(null);

  const [filters, setFilters] = useState({
    keyword: '',
    category: '',
    format: '',
    sortBy: 'size_desc',
    page: 1,
    pageSize: 20,
  });

  const [selectedMap, setSelectedMap] = useState({}); // { `${bucket}:${key}`: fileObj }
  const [deleteTargets, setDeleteTargets] = useState([]);

  const loadFiles = useCallback(async (activeFilters, silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await callAdminGovernanceApi('storage_list_files', activeFilters);
      setFiles(res.items || []);
      setTotalSize(Number(res.totalSize || 0));
      setPagination(res.pagination || { page: 1, pageSize: 20, total: 0, totalPages: 1 });
    } catch (err) {
      if (!silent) toast.error('Không thể tải danh sách tệp lưu trữ: ' + err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      loadFiles(filters);
    }, 0);
    return () => clearTimeout(t);
  }, [filters, refreshSignal, loadFiles]);

  const selectedList = useMemo(() => Object.values(selectedMap), [selectedMap]);
  const selectedTotalBytes = useMemo(
    () => selectedList.reduce((s, f) => s + Number(f.size || 0), 0),
    [selectedList]
  );

  const allOnPageSelected =
    files.length > 0 && files.every((f) => Boolean(selectedMap[`${f.bucket}:${f.key}`]));

  const toggleSelectOne = (file) => {
    const id = `${file.bucket}:${file.key}`;
    setSelectedMap((prev) => {
      const next = { ...prev };
      if (next[id]) delete next[id];
      else next[id] = file;
      return next;
    });
  };

  const toggleSelectAllOnPage = () => {
    setSelectedMap((prev) => {
      const next = { ...prev };
      if (allOnPageSelected) {
        for (const f of files) delete next[`${f.bucket}:${f.key}`];
      } else {
        for (const f of files) next[`${f.bucket}:${f.key}`] = f;
      }
      return next;
    });
  };

  const handleOpenFile = async (file) => {
    const id = `${file.bucket}:${file.key}`;
    setOpeningKey(id);
    try {
      const res = await callAdminGovernanceApi('storage_preview_file', {
        bucket: file.bucket,
        key: file.key,
      });
      if (res.url) {
        window.open(res.url, '_blank', 'noopener,noreferrer');
      }
    } catch (err) {
      toast.error('Không thể mở tệp: ' + err.message);
    } finally {
      setOpeningKey(null);
    }
  };

  const handleDeleteCompleted = (res) => {
    setSelectedMap({});
    setDeleteTargets([]);
    loadFiles(filters, true);
    onFilesDeleted?.(res?.overview || null);
  };

  return (
    <div
      id="storage-file-cleanup-manager"
      className="bg-white dark:bg-[#111827] rounded-[24px] border border-slate-100 dark:border-slate-800 shadow-sm overflow-hidden"
    >
      {/* Header */}
      <div className="px-6 py-5 border-b border-slate-100 dark:border-slate-800 flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-xl bg-red-50 dark:bg-red-900/20 text-red-600 flex items-center justify-center shrink-0">
            <HardDrive size={20} />
          </div>
          <div>
            <h3 className="text-[16px] font-extrabold text-slate-800 dark:text-white">
              Giải phóng dung lượng — Duyệt &amp; Xóa tệp tùy ý của Quản trị viên
            </h3>
            <p className="text-[12px] text-slate-500 mt-0.5">
              Hiển thị <strong>{pagination.total}</strong> tệp thực tế ({formatBytes(totalSize)}) trên Cloudflare R2/MinIO. Quản trị viên có thể lọc, xem trước và chọn xóa bất kỳ tệp nào để giải phóng dung lượng ngay.
            </p>
          </div>
        </div>
        <button
          onClick={() => loadFiles(filters)}
          disabled={loading}
          className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[12px] font-bold hover:bg-slate-100 self-start md:self-auto"
        >
          <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Tải lại danh sách
        </button>
      </div>

      {/* Bộ lọc */}
      <div className="p-5 border-b border-slate-100 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-900/30">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-3">
          <div className="lg:col-span-4 relative">
            <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              placeholder="Tìm tên tệp, mã văn bản, mã nhiệm vụ..."
              value={filters.keyword}
              onChange={(e) => setFilters((f) => ({ ...f, keyword: e.target.value, page: 1 }))}
              className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] outline-none focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div className="lg:col-span-3">
            <select
              value={filters.category}
              onChange={(e) => setFilters((f) => ({ ...f, category: e.target.value, page: 1 }))}
              className="w-full px-3 py-2.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px]"
            >
              {CATEGORY_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-2">
            <select
              value={filters.format}
              onChange={(e) => setFilters((f) => ({ ...f, format: e.target.value, page: 1 }))}
              className="w-full px-3 py-2.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px]"
            >
              <option value="">Tất cả định dạng</option>
              {FORMAT_OPTIONS.filter(Boolean).map((fmt) => (
                <option key={fmt} value={fmt}>
                  {fmt}
                </option>
              ))}
            </select>
          </div>

          <div className="lg:col-span-2">
            <select
              value={filters.sortBy}
              onChange={(e) => setFilters((f) => ({ ...f, sortBy: e.target.value, page: 1 }))}
              className="w-full px-3 py-2.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px]"
            >
              <option value="size_desc">Dung lượng: Lớn → Nhỏ</option>
              <option value="size_asc">Dung lượng: Nhỏ → Lớn</option>
              <option value="date_desc">Cập nhật: Mới nhất</option>
              <option value="date_asc">Cập nhật: Cũ nhất</option>
              <option value="name_asc">Tên tệp: A → Z</option>
            </select>
          </div>

          <div className="lg:col-span-1">
            <select
              value={filters.pageSize}
              onChange={(e) => setFilters((f) => ({ ...f, pageSize: Number(e.target.value), page: 1 }))}
              className="w-full px-2.5 py-2.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] font-bold"
              title="Số tệp mỗi trang"
            >
              {[10, 20, 50, 100].map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Thanh hành động hàng loạt khi đã chọn tệp */}
        {selectedList.length > 0 && (
          <div className="mt-4 p-3.5 rounded-2xl bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-[13px] text-red-800 dark:text-red-200 font-semibold">
              Đã chọn <strong>{selectedList.length} tệp</strong> — Dự kiến giải phóng{' '}
              <strong className="text-red-700 dark:text-red-300">{formatBytes(selectedTotalBytes)}</strong>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => setSelectedMap({})}
                className="px-3 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-red-200 dark:border-red-800 text-[12px] font-bold text-slate-600 dark:text-slate-300"
              >
                Bỏ chọn
              </button>
              <button
                onClick={() => setDeleteTargets(selectedList)}
                className="flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-[12px] font-bold shadow-sm"
              >
                <Trash2 size={14} /> Xóa &amp; Giải phóng {formatBytes(selectedTotalBytes)}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Desktop Table */}
      <div className="hidden md:block overflow-x-auto">
        <table className="w-full text-left text-[13px]">
          <thead>
            <tr className="bg-slate-50/80 dark:bg-slate-900/50 text-[11px] font-bold text-slate-500 uppercase">
              <th className="px-4 py-3.5 w-10">
                <input
                  type="checkbox"
                  checked={allOnPageSelected}
                  onChange={toggleSelectAllOnPage}
                  className="w-4 h-4 rounded accent-red-600"
                  title="Chọn tất cả trang này"
                />
              </th>
              <th className="px-4 py-3.5">Tên tệp &amp; Liên kết dữ liệu</th>
              <th className="px-4 py-3.5">Nhóm dữ liệu</th>
              <th className="px-4 py-3.5">Định dạng</th>
              <th className="px-4 py-3.5 text-right">Dung lượng</th>
              <th className="px-4 py-3.5">Cập nhật</th>
              <th className="px-4 py-3.5 text-center">Thao tác</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
            {loading && files.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-12 text-center text-slate-400">
                  <Loader2 size={24} className="animate-spin mx-auto mb-2 text-blue-500" />
                  Đang tải danh sách tệp từ kho lưu trữ...
                </td>
              </tr>
            ) : files.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-12 text-center text-slate-400">
                  <CheckCircle2 size={28} className="mx-auto mb-2 text-emerald-500" />
                  Không có tệp nào phù hợp bộ lọc hiện tại.
                </td>
              </tr>
            ) : (
              files.map((file) => {
                const id = `${file.bucket}:${file.key}`;
                const checked = Boolean(selectedMap[id]);
                return (
                  <tr
                    key={id}
                    className={`transition-colors ${
                      checked
                        ? 'bg-red-50/40 dark:bg-red-900/10'
                        : 'hover:bg-slate-50/70 dark:hover:bg-slate-800/30'
                    }`}
                  >
                    <td className="px-4 py-3.5">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleSelectOne(file)}
                        className="w-4 h-4 rounded accent-red-600"
                      />
                    </td>
                    <td className="px-4 py-3.5 max-w-md">
                      <p className="font-bold text-slate-800 dark:text-slate-100 truncate" title={file.name}>
                        {file.name}
                      </p>
                      <p className="text-[11px] text-slate-400 flex items-center gap-1 mt-0.5 truncate" title={file.linkLabel || file.key}>
                        {file.isLinked && <Link2 size={11} className="text-blue-500 shrink-0" />}
                        <span className="truncate">{file.linkLabel || file.key}</span>
                      </p>
                    </td>
                    <td className="px-4 py-3.5 whitespace-nowrap">
                      <span className={`inline-flex px-2.5 py-0.5 rounded-lg text-[11px] font-bold ${getCategoryStyle(file.category)}`}>
                        {file.category}
                      </span>
                    </td>
                    <td className="px-4 py-3.5 font-bold text-slate-600 dark:text-slate-300">{file.format}</td>
                    <td className="px-4 py-3.5 text-right font-extrabold text-slate-800 dark:text-white whitespace-nowrap">
                      {formatBytes(file.size)}
                    </td>
                    <td className="px-4 py-3.5 text-[12px] text-slate-500 whitespace-nowrap">
                      {formatDateTime(file.lastModified)}
                    </td>
                    <td className="px-4 py-3.5">
                      <div className="flex items-center justify-center gap-1.5">
                        <button
                          onClick={() => handleOpenFile(file)}
                          disabled={openingKey === id}
                          title="Mở / Tải tệp để kiểm tra"
                          className="p-2 rounded-lg text-slate-500 hover:text-blue-600 hover:bg-blue-50 dark:hover:bg-blue-900/20 transition-colors"
                        >
                          {openingKey === id ? <Loader2 size={15} className="animate-spin" /> : <ExternalLink size={15} />}
                        </button>
                        <button
                          onClick={() => setDeleteTargets([file])}
                          title="Xóa tệp để giải phóng dung lượng"
                          className="p-2 rounded-lg text-slate-500 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors"
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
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
        {files.length === 0 ? (
          <div className="p-8 text-center text-[13px] text-slate-400">
            {loading ? 'Đang tải danh sách tệp...' : 'Không có tệp phù hợp.'}
          </div>
        ) : (
          files.map((file) => {
            const id = `${file.bucket}:${file.key}`;
            const checked = Boolean(selectedMap[id]);
            return (
              <div key={id} className="p-4 space-y-2.5">
                <div className="flex items-start gap-2.5">
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggleSelectOne(file)}
                    className="w-4 h-4 mt-1 rounded accent-red-600 shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <p className="text-[13px] font-bold text-slate-800 dark:text-slate-100 break-all">{file.name}</p>
                    <p className="text-[11px] text-slate-400 mt-0.5">{file.linkLabel || file.key}</p>
                  </div>
                </div>
                <div className="flex items-center justify-between gap-2 text-[12px]">
                  <div className="flex items-center gap-2">
                    <span className={`px-2 py-0.5 rounded-lg text-[11px] font-bold ${getCategoryStyle(file.category)}`}>
                      {file.category}
                    </span>
                    <span className="font-bold text-slate-600">{file.format}</span>
                  </div>
                  <span className="font-extrabold text-slate-800 dark:text-white">{formatBytes(file.size)}</span>
                </div>
                <div className="flex items-center justify-between pt-1 border-t border-slate-100 dark:border-slate-800">
                  <span className="text-[11px] text-slate-400">{formatDateTime(file.lastModified)}</span>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => handleOpenFile(file)}
                      className="px-2.5 py-1 rounded-lg bg-blue-50 text-blue-600 text-[12px] font-bold"
                    >
                      Xem tệp
                    </button>
                    <button
                      onClick={() => setDeleteTargets([file])}
                      className="px-2.5 py-1 rounded-lg bg-red-50 text-red-600 text-[12px] font-bold"
                    >
                      Xóa
                    </button>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Phân trang */}
      <div className="px-5 py-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-[12px] text-slate-500">
        <span>
          Trang <strong>{pagination.page}</strong> / {pagination.totalPages} ({pagination.total} tệp)
        </span>
        <div className="flex items-center gap-1.5">
          <button
            disabled={pagination.page <= 1}
            onClick={() => setFilters((f) => ({ ...f, page: Math.max(1, f.page - 1) }))}
            className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 disabled:opacity-40 hover:bg-slate-50"
          >
            <ChevronLeft size={15} />
          </button>
          <button
            disabled={pagination.page >= pagination.totalPages}
            onClick={() => setFilters((f) => ({ ...f, page: Math.min(pagination.totalPages, f.page + 1) }))}
            className="p-2 rounded-xl border border-slate-200 dark:border-slate-700 disabled:opacity-40 hover:bg-slate-50"
          >
            <ChevronRight size={15} />
          </button>
        </div>
      </div>

      {/* Modal xác nhận xóa tệp */}
      <StorageDeleteConfirmModal
        key={deleteTargets.map((t) => `${t.bucket}:${t.key}`).join('|')}
        targets={deleteTargets}
        onClose={() => setDeleteTargets([])}
        onCompleted={handleDeleteCompleted}
      />
    </div>
  );
}
