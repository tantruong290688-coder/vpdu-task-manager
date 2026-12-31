import { useMemo, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import ExcelJS from 'exceljs';
import { saveAs } from 'file-saver';
import {
  Search, Download, Eye, CheckCircle2, AlertTriangle,
  FileText, RefreshCw, Trash2, Loader2, BellRing, Send,
  Sparkles, Copy, ExternalLink, Building2, X, RotateCcw,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/AuthContext';
import { useResizableColumns } from '../../hooks/useResizableColumns';
import { canManageDirectives } from '../../lib/permissions';
import {
  DIRECTIVE_STATUS_MAP,
  fmtDateVn,
  getDirectiveDeadlineState,
  getTodayVnStr,
  taskNeedsClarification,
} from '../../lib/directiveConstants';
import { draftUrgeWithAi } from '../../services/directiveService';
import {
  buildAgencyZaloUrgeText,
  buildZaloBriefingText,
  exportUrgeDraftDocx,
} from '../../utils/exportDirectiveDocx';

const LEDGER_DEFAULT_WIDTHS = {
  stt: 54,
  doc: 145,
  content: 380,
  agency: 220,
  due: 130,
  status: 195,
  actions: 155,
};

const LEDGER_MIN_WIDTHS = {
  stt: 44,
  doc: 95,
  content: 200,
  agency: 120,
  due: 95,
  status: 120,
  actions: 125,
};

const LEDGER_COLUMNS = [
  { key: 'stt', label: 'STT', align: 'center' },
  { key: 'doc', label: 'Văn bản giao', align: 'center' },
  { key: 'content', label: 'Nội dung tham mưu & Sản phẩm', align: 'left' },
  { key: 'agency', label: 'Cơ quan tham mưu', align: 'left' },
  { key: 'due', label: 'Thời hạn', align: 'center' },
  { key: 'status', label: 'Trạng thái & File kết quả', align: 'center' },
  { key: 'actions', label: 'Thao tác', align: 'center' },
];

export default function DirectiveLedgerTab({
  tasks = [],
  allTasks = [],
  isLoading,
  filters,
  onFiltersChange,
  agencies = [],
  onOpenDetail,
  onDeleteTask,
  onBulkDeleteTasks,
  deletingTaskId = null,
  bulkDeleting = false,
  onRefresh,
  defaultUrgeMode = false,
}) {
  const { profile } = useAuth();
  const [urgeMode, setUrgeMode] = useState(defaultUrgeMode);
  const [draftingKey, setDraftingKey] = useState(null);
  const [draftText, setDraftText] = useState('');
  const [draftTitle, setDraftTitle] = useState('');
  const [draftTaskRef, setDraftTaskRef] = useState(null);
  const [selectedIds, setSelectedIds] = useState([]);

  const {
    widths: colWidths,
    totalWidth: tableMinWidth,
    resizingCol,
    isCustomized: isColCustomized,
    startResize,
    resetColumn,
    resetAll: resetColWidths,
  } = useResizableColumns('vpdu_directive_ledger_col_widths_v1', LEDGER_DEFAULT_WIDTHS, LEDGER_MIN_WIDTHS);

  const canDelete = canManageDirectives(profile);
  const todayVn = getTodayVnStr();

  // Chỉ giữ các ID đang còn tồn tại trong danh sách đang hiển thị
  const visibleIdSet = useMemo(() => new Set(tasks.map((t) => t.id)), [tasks]);
  const effectiveSelectedIds = useMemo(
    () => selectedIds.filter((id) => visibleIdSet.has(id)),
    [selectedIds, visibleIdSet]
  );
  const selectedIdSet = useMemo(() => new Set(effectiveSelectedIds), [effectiveSelectedIds]);
  const allVisibleSelected = tasks.length > 0 && effectiveSelectedIds.length === tasks.length;

  const toggleSelectRow = (id) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleSelectAll = () => {
    if (allVisibleSelected) setSelectedIds([]);
    else setSelectedIds(tasks.map((t) => t.id));
  };

  const handleBulkDeleteClick = async () => {
    const selectedTasks = tasks.filter((t) => selectedIdSet.has(t.id));
    if (!selectedTasks.length) return;
    const ok = await onBulkDeleteTasks?.(selectedTasks);
    if (ok) setSelectedIds([]);
  };

  // Đếm nhanh các nhóm chính trực tiếp trên nút lọc (bỏ toàn bộ thẻ KPI rối mắt)
  const counts = useMemo(() => {
    const [y, m, d] = todayVn.split('-').map(Number);
    const in2d = new Date(Date.UTC(y, m - 1, d + 2)).toISOString().slice(0, 10);
    const isClosed = (t) => t.tracking_closed || ['completed_verified', 'closed'].includes(t.business_status);
    const isActive = (t) => !isClosed(t) && !['cancelled', 'replaced'].includes(t.business_status);

    return {
      all: allTasks.filter((t) => isClosed(t) || isActive(t)).length,
      stopped: allTasks.filter((t) => !isClosed(t) && !isActive(t)).length,
      active: allTasks.filter(isActive).length,
      overdue: allTasks.filter((t) => isActive(t) && t.due_date && t.due_date < todayVn).length,
      dueSoon: allTasks.filter((t) => isActive(t) && t.due_date && t.due_date >= todayVn && t.due_date <= in2d).length,
      closed: allTasks.filter(isClosed).length,
    };
  }, [allTasks, todayVn]);

  // Gom nhóm nhiệm vụ chưa xong theo từng cơ quan để đôn đốc nhanh
  const agencyUrgeGroups = useMemo(() => {
    const [y, m, d] = todayVn.split('-').map(Number);
    const in2d = new Date(Date.UTC(y, m - 1, d + 2)).toISOString().slice(0, 10);
    const isOpen = (t) =>
      !t.tracking_closed && !['completed_verified', 'closed', 'cancelled', 'replaced'].includes(t.business_status);

    const openTasks = allTasks.filter(isOpen);
    const map = new Map();
    for (const t of openTasks) {
      const name = t.lead_agency_name || 'Chưa xác định cơ quan tham mưu';
      if (!map.has(name)) {
        map.set(name, { agencyName: name, tasks: [], overdueCount: 0, dueSoonCount: 0 });
      }
      const g = map.get(name);
      g.tasks.push(t);
      if (t.due_date && t.due_date < todayVn) g.overdueCount++;
      else if (t.due_date && t.due_date >= todayVn && t.due_date <= in2d) g.dueSoonCount++;
    }
    return Array.from(map.values()).sort(
      (a, b) => b.overdueCount - a.overdueCount || b.dueSoonCount - a.dueSoonCount || b.tasks.length - a.tasks.length
    );
  }, [allTasks, todayVn]);

  const statusTabs = [
    { id: '', label: 'Tất cả', count: counts.all },
    { id: 'active', label: 'Đang thực hiện', count: counts.active },
    { id: 'overdue', label: 'Quá hạn', count: counts.overdue, danger: counts.overdue > 0 },
    { id: 'due_soon', label: 'Sắp hạn (≤2N)', count: counts.dueSoon, warn: counts.dueSoon > 0 },
    { id: 'closed', label: 'Đã hoàn thành', count: counts.closed, success: true },
    ...(counts.stopped > 0 ? [{ id: 'stopped', label: 'Dừng theo dõi', count: counts.stopped }] : []),
  ];

  const handleCopyBriefingZalo = async () => {
    try {
      await navigator.clipboard.writeText(buildZaloBriefingText(allTasks));
      toast.success('Đã sao chép bản tin nhanh — dán thẳng vào nhóm Zalo!');
    } catch {
      toast.error('Không thể tự động sao chép.');
    }
  };

  const handleCopyAgencyZalo = async (group) => {
    try {
      await navigator.clipboard.writeText(buildAgencyZaloUrgeText(group.agencyName, group.tasks));
      toast.success(`Đã sao chép tin nhắn đôn đốc gửi Zalo cho ${group.agencyName}`);
    } catch {
      toast.error('Không thể tự động sao chép.');
    }
  };

  const handleDraftAgencyUrge = async (group) => {
    const key = `agency:${group.agencyName}`;
    setDraftingKey(key);
    try {
      const ids = group.tasks.map((t) => t.id);
      const res = await draftUrgeWithAi({
        directiveTaskIds: ids,
        extraNote: `Đôn đốc ${group.agencyName} hoàn thiện kế hoạch/văn bản tham mưu (${ids.length} nhiệm vụ).`,
      });
      setDraftText(res.draft || '');
      setDraftTitle(`Công văn đôn đốc ${group.agencyName} (${ids.length} nhiệm vụ)`);
      setDraftTaskRef({
        task_code: group.agencyName.slice(0, 20),
        lead_agency_name: group.agencyName,
        title: `các nhiệm vụ tham mưu kế hoạch cho BTV Đảng ủy (${ids.length} nhiệm vụ)`,
      });
      toast.success(`AI đã soạn dự thảo đôn đốc cho ${group.agencyName}`);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setDraftingKey(null);
    }
  };

  const exportExcel = async () => {
    if (!tasks.length) return toast.error('Không có dữ liệu để xuất Excel');
    try {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Theo dõi tham mưu BTV');
      ws.columns = [
        { header: 'Mã NV', key: 'task_code', width: 15 },
        { header: 'Văn bản giao', key: 'source_doc', width: 20 },
        { header: 'Nội dung tham mưu / Kế hoạch cần xây dựng', key: 'title', width: 42 },
        { header: 'Sản phẩm yêu cầu', key: 'product', width: 26 },
        { header: 'Cơ quan tham mưu', key: 'agency', width: 24 },
        { header: 'Cơ quan phối hợp', key: 'coord', width: 22 },
        { header: 'Thời hạn', key: 'due_date', width: 13 },
        { header: 'Trạng thái', key: 'status', width: 18 },
        { header: 'Văn bản hoàn thành', key: 'result', width: 30 },
      ];
      ws.getRow(1).font = { bold: true };
      for (const t of tasks) {
        const done = t.tracking_closed || ['completed_verified', 'closed'].includes(t.business_status);
        const latestEv = (t.directive_evidences || [])[0];
        ws.addRow({
          task_code: t.task_code,
          source_doc: t.source_doc_number || t.source_document?.doc_code || '—',
          title: t.title,
          product: t.required_product || '—',
          agency: t.lead_agency_name,
          coord: (t.coordinating_agency_names || []).join(', ') || '—',
          due_date: fmtDateVn(t.due_date),
          status: done ? 'Đã hoàn thành' : getDirectiveDeadlineState(t).label,
          result: latestEv?.title || t.latest_result_summary || '—',
        });
      }
      const buf = await wb.xlsx.writeBuffer();
      saveAs(new Blob([buf]), `Theo_Doi_Tham_Muu_BTV_${todayVn}.xlsx`);
      toast.success('Đã xuất file Excel');
    } catch (err) {
      toast.error('Lỗi xuất Excel: ' + err.message);
    }
  };

  return (
    <div className="space-y-3.5">
      {/* Thanh điều khiển 1 khối gọn: Lọc trạng thái + Tìm kiếm + Nút Đôn đốc */}
      <div className="bg-white dark:bg-[#0f172a] p-4 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-3">
        {/* Dòng 1: Lọc trạng thái có số đếm */}
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 overflow-x-auto">
            {statusTabs.map((st) => {
              const active = !urgeMode && (filters.quickFilter || '') === st.id;
              return (
                <button
                  key={st.id}
                  type="button"
                  onClick={() => {
                    setUrgeMode(false);
                    onFiltersChange({ ...filters, quickFilter: st.id });
                  }}
                  className={`px-3.5 py-2 rounded-xl text-[13px] font-semibold whitespace-nowrap transition-all flex items-center gap-2 border ${
                    active
                      ? 'bg-[#b91c1c] text-white border-[#b91c1c] shadow-sm'
                      : st.danger
                      ? 'bg-red-50/80 dark:bg-red-950/30 text-red-700 dark:text-red-300 border-red-200 dark:border-red-900 hover:bg-red-100'
                      : st.warn
                      ? 'bg-amber-50/80 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-900 hover:bg-amber-100'
                      : 'bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-200 dark:border-slate-700 hover:bg-slate-100'
                  }`}
                >
                  <span>{st.label}</span>
                  <span className={`px-1.5 py-0.5 rounded-md text-[11.5px] font-bold tabular-nums ${
                    active ? 'bg-white/25 text-white' : 'bg-white dark:bg-slate-900/70'
                  }`}>
                    {st.count}
                  </span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setUrgeMode((v) => !v)}
            className={`px-4 py-2 rounded-xl text-[13px] font-semibold whitespace-nowrap flex items-center gap-1.5 transition-all border ${
              urgeMode
                ? 'bg-amber-600 text-white border-amber-600 shadow-sm'
                : 'bg-amber-50/80 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800 hover:bg-amber-100'
            }`}
          >
            <BellRing size={15} />
            {urgeMode ? 'Quay lại bảng theo dõi' : `Đôn đốc theo cơ quan (${agencyUrgeGroups.length})`}
          </button>
        </div>

        {/* Dòng 2: Tìm kiếm + Cơ quan + Xuất nhanh (chỉ hiện ở chế độ bảng) */}
        {!urgeMode && (
          <div className="flex flex-wrap items-center gap-2.5 pt-2.5 border-t border-slate-100 dark:border-slate-800">
            <div className="relative flex-1 min-w-[220px]">
              <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={filters.keyword || ''}
                onChange={(e) => onFiltersChange({ ...filters, keyword: e.target.value })}
                placeholder="Tìm tên kế hoạch, số văn bản, cơ quan..."
                className="w-full pl-10 pr-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13.5px] text-slate-800 dark:text-slate-100 placeholder:text-slate-400"
              />
            </div>

            <select
              value={filters.leadAgencyId || ''}
              onChange={(e) => onFiltersChange({ ...filters, leadAgencyId: e.target.value })}
              className="px-3.5 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] text-slate-700 dark:text-slate-200 max-w-[240px]"
            >
              <option value="">Tất cả cơ quan tham mưu</option>
              {agencies.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </select>

            <button
              type="button"
              onClick={handleCopyBriefingZalo}
              className="px-3.5 py-2.5 rounded-xl bg-sky-50 dark:bg-sky-900/30 hover:bg-sky-100 text-sky-700 dark:text-sky-300 text-[13px] font-semibold whitespace-nowrap flex items-center gap-1.5"
            >
              <Send size={14} /> Chép Zalo
            </button>

            <button
              type="button"
              onClick={exportExcel}
              className="px-3.5 py-2.5 rounded-xl bg-emerald-50 dark:bg-emerald-900/30 hover:bg-emerald-100 text-emerald-700 dark:text-emerald-300 text-[13px] font-semibold whitespace-nowrap flex items-center gap-1.5"
            >
              <Download size={14} /> Excel
            </button>

            <button
              type="button"
              onClick={onRefresh}
              title="Làm mới"
              className="p-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-600 dark:text-slate-300"
            >
              <RefreshCw size={15} className={isLoading ? 'animate-spin' : ''} />
            </button>
          </div>
        )}
      </div>

      {/* Dự thảo Công văn đôn đốc AI (hiện gọn khi người dùng bấm AI soạn) */}
      {draftText && (
        <div className="bg-white dark:bg-[#0f172a] rounded-2xl border-2 border-indigo-300 dark:border-indigo-700 p-4 space-y-3 shadow-md">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-[14.5px] font-bold text-indigo-800 dark:text-indigo-300">{draftTitle}</h4>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  exportUrgeDraftDocx({ task: draftTaskRef || {}, draftMarkdown: draftText });
                  toast.success('Đã tải Công văn đôn đốc (.docx)');
                }}
                className="px-3 py-1.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-[11px] font-bold flex items-center gap-1"
              >
                <Download size={12} /> Tải Word (.docx)
              </button>
              <button
                type="button"
                onClick={() => { navigator.clipboard.writeText(draftText); toast.success('Đã sao chép nội dung'); }}
                className="px-3 py-1.5 rounded-lg bg-slate-900 text-white text-[11px] font-bold flex items-center gap-1"
              >
                <Copy size={12} /> Sao chép
              </button>
              <button
                type="button"
                onClick={() => setDraftText('')}
                className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500"
              >
                <X size={15} />
              </button>
            </div>
          </div>
          <div className="prose prose-sm dark:prose-invert max-w-none bg-slate-50 dark:bg-slate-800/50 p-3.5 rounded-xl max-h-[380px] overflow-y-auto">
            <ReactMarkdown>{draftText}</ReactMarkdown>
          </div>
        </div>
      )}

      {/* CHẾ ĐỘ ĐÔN ĐỐC GOM THEO TỪNG CƠ QUAN */}
      {urgeMode ? (
        <div className="space-y-3">
          {agencyUrgeGroups.length === 0 ? (
            <div className="bg-emerald-50/70 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800 rounded-2xl p-10 text-center text-emerald-700 dark:text-emerald-300 font-bold text-[13px]">
              Tất cả cơ quan, đơn vị đều đã hoàn thành nhiệm vụ được giao!
            </div>
          ) : (
            agencyUrgeGroups.map((group) => {
              const key = `agency:${group.agencyName}`;
              return (
                <div
                  key={group.agencyName}
                  className="bg-white dark:bg-[#0f172a] rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden"
                >
                  <div className="px-4 py-3 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Building2 size={16} className="text-[#b91c1c]" />
                      <span className="text-[14.5px] font-bold text-slate-800 dark:text-white">{group.agencyName}</span>
                      <span className="px-2.5 py-0.5 rounded-full bg-slate-200 dark:bg-slate-700 text-[11.5px] font-medium">
                        {group.tasks.length} việc chưa xong
                      </span>
                      {group.overdueCount > 0 && (
                        <span className="px-2.5 py-0.5 rounded-full bg-red-100 text-red-700 text-[11.5px] font-semibold">
                          {group.overdueCount} quá hạn
                        </span>
                      )}
                      {group.dueSoonCount > 0 && (
                        <span className="px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[11.5px] font-semibold">
                          {group.dueSoonCount} sắp hạn
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => handleCopyAgencyZalo(group)}
                        className="px-3 py-1.5 rounded-lg bg-sky-50 dark:bg-sky-900/30 hover:bg-sky-100 text-sky-700 dark:text-sky-300 text-[11.5px] font-bold flex items-center gap-1"
                      >
                        <Send size={12} /> Chép nhắc Zalo
                      </button>
                      <button
                        type="button"
                        disabled={draftingKey === key}
                        onClick={() => handleDraftAgencyUrge(group)}
                        className="px-3 py-1.5 rounded-lg bg-[#b91c1c] hover:bg-[#991b1b] text-white text-[11.5px] font-bold flex items-center gap-1"
                      >
                        {draftingKey === key ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
                        Soạn Công văn đôn đốc
                      </button>
                    </div>
                  </div>
                  <div className="divide-y divide-slate-100 dark:divide-slate-800">
                    {group.tasks.map((t) => {
                      const isOd = Boolean(t.due_date && t.due_date < todayVn);
                      return (
                        <div
                          key={t.id}
                          onClick={() => onOpenDetail(t.id)}
                          className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[12px] hover:bg-slate-50/70 dark:hover:bg-slate-800/40 cursor-pointer"
                        >
                          <div className="min-w-0">
                            <p className="font-bold text-slate-800 dark:text-white">
                              <span className="text-[#b91c1c] dark:text-red-400 mr-1.5">{t.source_doc_number || t.task_code}</span>
                              {t.title}
                            </p>
                            <p className="text-[11px] text-slate-500 mt-0.5">
                              Hạn: <strong className={isOd ? 'text-red-600' : ''}>{fmtDateVn(t.due_date)}</strong>
                              {t.required_product ? ` • Sản phẩm: ${t.required_product}` : ''}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              exportUrgeDraftDocx({ task: t, draftMarkdown: '' });
                              toast.success('Đã tải Công văn đôn đốc (.docx)');
                            }}
                            className="px-2.5 py-1 rounded-lg bg-blue-50 dark:bg-blue-900/30 hover:bg-blue-100 text-blue-700 dark:text-blue-300 text-[11px] font-bold flex items-center gap-1 shrink-0"
                          >
                            <Download size={11} /> Công văn (.docx)
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </div>
              );
            })
          )}
        </div>
      ) : isLoading ? (
        <div className="bg-white dark:bg-[#0f172a] p-12 rounded-2xl border border-slate-200 dark:border-slate-800 text-center text-slate-400 text-[13px]">
          Đang tải danh sách theo dõi...
        </div>
      ) : tasks.length === 0 ? (
        <div className="bg-white dark:bg-[#0f172a] p-10 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 text-center space-y-1.5">
          <p className="text-[14.5px] font-semibold text-slate-700 dark:text-slate-200">
            Không có nhiệm vụ nào phù hợp bộ lọc
          </p>
          <p className="text-[12px] text-slate-500">
            Bỏ văn bản vào thư mục Google Drive rồi bấm <strong>Đồng bộ Drive</strong> ở góc trên, hoặc bấm <strong>+ Thêm nhiệm vụ</strong>.
          </p>
        </div>
      ) : (
        <>
          {/* THANH XÓA HÀNG LOẠT KHI ĐÃ CHỌN NHIỀU DÒNG */}
          {canDelete && effectiveSelectedIds.length > 0 && (
            <div className="bg-red-50 dark:bg-red-950/35 border border-red-200 dark:border-red-800 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2.5 shadow-xs">
              <span className="text-[13px] font-semibold text-red-800 dark:text-red-200">
                Đã chọn <strong className="tabular-nums">{effectiveSelectedIds.length}</strong> / {tasks.length} nhiệm vụ
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedIds([])}
                  disabled={bulkDeleting}
                  className="px-3 py-1.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-[12.5px] font-medium hover:bg-slate-50 disabled:opacity-50"
                >
                  Bỏ chọn
                </button>
                <button
                  type="button"
                  disabled={bulkDeleting}
                  onClick={handleBulkDeleteClick}
                  className="px-3.5 py-1.5 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[12.5px] font-semibold flex items-center gap-1.5 shadow-xs disabled:opacity-60"
                >
                  {bulkDeleting ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                  {bulkDeleting ? 'Đang xóa...' : `Xóa đã chọn (${effectiveSelectedIds.length})`}
                </button>
              </div>
            </div>
          )}

          {/* BẢNG DẠNG Ô LƯỚI CÓ KÉO GIÃN ĐỘ RỘNG CỘT (DESKTOP) */}
          <div className="hidden lg:block bg-white dark:bg-[#0f172a] rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm overflow-hidden">
            <div className="px-3.5 py-2 bg-slate-50/70 dark:bg-slate-800/40 border-b border-slate-200 dark:border-slate-700 flex items-center justify-between gap-2 text-[12px] text-slate-500">
              <span>
                Hiển thị <strong className="text-slate-700 dark:text-slate-200">{tasks.length}</strong> nhiệm vụ · Kéo đường kẻ ở thanh tiêu đề để giãn rộng/thu hẹp cột (nhấp đúp để về mặc định)
              </span>
              {isColCustomized && (
                <button
                  type="button"
                  onClick={resetColWidths}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 text-[11.5px] font-medium"
                >
                  <RotateCcw size={12} /> Đặt lại cột
                </button>
              )}
            </div>

            <div className="overflow-x-auto">
              <table
                className="w-full table-fixed text-left border-collapse"
                style={{ minWidth: `${tableMinWidth + (canDelete ? 44 : 0)}px` }}
              >
                <colgroup>
                  {canDelete && <col style={{ width: '44px' }} />}
                  {LEDGER_COLUMNS.map((col) => (
                    <col key={col.key} style={{ width: `${colWidths[col.key]}px` }} />
                  ))}
                </colgroup>
                <thead>
                  <tr className="bg-slate-100/95 dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-[13px] font-semibold select-none">
                    {canDelete && (
                      <th className="py-3 px-2 border border-slate-200 dark:border-slate-700 text-center align-middle">
                        <input
                          type="checkbox"
                          checked={allVisibleSelected}
                          ref={(el) => {
                            if (el) el.indeterminate = effectiveSelectedIds.length > 0 && !allVisibleSelected;
                          }}
                          onChange={toggleSelectAll}
                          title={allVisibleSelected ? 'Bỏ chọn tất cả' : 'Chọn tất cả'}
                          className="w-4 h-4 rounded border-slate-300 text-[#b91c1c] cursor-pointer align-middle"
                        />
                      </th>
                    )}
                    {LEDGER_COLUMNS.map((col) => (
                      <th
                        key={col.key}
                        className={`relative py-3 px-3 border border-slate-200 dark:border-slate-700 align-middle ${
                          col.align === 'center' ? 'text-center' : 'text-left'
                        }`}
                      >
                        <span className="block truncate">{col.label}</span>
                        <div
                          role="separator"
                          aria-orientation="vertical"
                          title="Kéo trái/phải để thay đổi độ rộng cột · Nhấp đúp để đặt lại"
                          onMouseDown={(e) => startResize(col.key, e)}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            resetColumn(col.key);
                          }}
                          className={`group absolute top-0 right-0 h-full w-2.5 cursor-col-resize z-10 flex justify-end`}
                        >
                          <span
                            className={`w-[2px] h-full transition-colors ${
                              resizingCol === col.key
                                ? 'bg-blue-600'
                                : 'bg-transparent group-hover:bg-blue-400'
                            }`}
                          />
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {tasks.map((t, index) => {
                    const isDone = t.tracking_closed || ['completed_verified', 'closed'].includes(t.business_status);
                    const isSelected = selectedIdSet.has(t.id);
                    const dl = getDirectiveDeadlineState(t);
                    const st = DIRECTIVE_STATUS_MAP[t.business_status] || DIRECTIVE_STATUS_MAP.assigned;
                    const latestEv = (t.directive_evidences || []).find((e) => e.storage_url) || (t.directive_evidences || [])[0];

                    return (
                      <tr
                        key={t.id}
                        onClick={() => onOpenDetail(t.id)}
                        className={`hover:bg-blue-50/40 dark:hover:bg-slate-800/50 cursor-pointer transition-colors align-top ${
                          isSelected
                            ? 'bg-red-50/55 dark:bg-red-950/25'
                            : isDone
                            ? 'bg-emerald-50/25 dark:bg-emerald-950/10'
                            : index % 2 === 1
                            ? 'bg-slate-50/40 dark:bg-slate-900/20'
                            : 'bg-white dark:bg-[#0f172a]'
                        }`}
                      >
                        {canDelete && (
                          <td
                            className="py-3.5 px-2 border border-slate-200 dark:border-slate-700 text-center align-middle"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => toggleSelectRow(t.id)}
                              aria-label={`Chọn nhiệm vụ ${t.task_code}`}
                              className="w-4 h-4 rounded border-slate-300 text-[#b91c1c] cursor-pointer align-middle"
                            />
                          </td>
                        )}

                        {/* STT */}
                        <td className="py-3.5 px-2.5 border border-slate-200 dark:border-slate-700 text-center text-[13.5px] font-medium text-slate-600 dark:text-slate-300 tabular-nums align-middle">
                          {index + 1}
                        </td>

                        {/* Văn bản giao */}
                        <td className="py-3.5 px-3 border border-slate-200 dark:border-slate-700 break-words">
                          <p className="text-[13px] font-semibold text-[#b91c1c] dark:text-red-400 leading-snug">
                            {t.source_doc_number || t.source_document?.doc_code || t.task_code}
                          </p>
                          <p className="text-[12px] text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
                            {t.source_doc_date ? fmtDateVn(t.source_doc_date) : t.task_code}
                          </p>
                          {t.source_document?.storage_url && (
                            <a
                              href={t.source_document.storage_url}
                              target="_blank"
                              rel="noreferrer"
                              onClick={(e) => e.stopPropagation()}
                              className="inline-flex items-center gap-1 text-[12px] font-medium text-blue-600 dark:text-blue-400 hover:underline mt-1"
                            >
                              Xem VB gốc <ExternalLink size={11} />
                            </a>
                          )}
                        </td>

                        {/* Nội dung tham mưu & Sản phẩm */}
                        <td className="py-3.5 px-3.5 border border-slate-200 dark:border-slate-700 break-words">
                          <p className="text-[14px] font-medium text-slate-900 dark:text-slate-100 leading-relaxed">
                            {t.title}
                          </p>
                          {t.required_product && (
                            <p className="text-[12.5px] text-slate-600 dark:text-slate-400 mt-1.5 leading-snug">
                              <span className="text-slate-400 dark:text-slate-500">Sản phẩm:</span>{' '}
                              <span className="font-medium text-slate-700 dark:text-slate-300">{t.required_product}</span>
                            </p>
                          )}
                          {taskNeedsClarification(t) && (
                            <span className="inline-flex items-center gap-1 mt-1.5 px-2 py-0.5 rounded bg-orange-50 dark:bg-orange-950/40 text-orange-700 dark:text-orange-300 border border-orange-200/80 text-[11.5px] font-medium">
                              <AlertTriangle size={12} /> Thiếu cơ quan / thời hạn
                            </span>
                          )}
                        </td>

                        {/* Cơ quan tham mưu */}
                        <td className="py-3.5 px-3 border border-slate-200 dark:border-slate-700 break-words">
                          <p className="text-[13.5px] font-medium text-slate-800 dark:text-slate-200 leading-snug">
                            {t.lead_agency_name}
                          </p>
                          {t.coordinating_agency_names?.length > 0 && (
                            <p className="text-[12px] text-slate-500 dark:text-slate-400 mt-1 leading-snug">
                              PH: {t.coordinating_agency_names.join(', ')}
                            </p>
                          )}
                        </td>

                        {/* Thời hạn */}
                        <td className="py-3.5 px-2.5 border border-slate-200 dark:border-slate-700 text-center">
                          <p className="text-[13.5px] font-medium text-slate-800 dark:text-slate-100 tabular-nums whitespace-nowrap">
                            {fmtDateVn(t.due_date)}
                          </p>
                          {!isDone && (
                            <span className={`inline-block mt-1.5 px-2.5 py-0.5 rounded-full text-[11.5px] font-medium whitespace-nowrap ${dl.color}`}>
                              {dl.label}
                            </span>
                          )}
                        </td>

                        {/* Trạng thái & File kết quả */}
                        <td className="py-3.5 px-3 border border-slate-200 dark:border-slate-700 break-words" onClick={(e) => e.stopPropagation()}>
                          {isDone ? (
                            <div className="space-y-1.5">
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-100 dark:bg-emerald-900/40 text-emerald-800 dark:text-emerald-300 text-[12px] font-semibold whitespace-nowrap">
                                <CheckCircle2 size={13} /> Đã hoàn thành
                              </span>
                              {latestEv && (
                                latestEv.storage_url ? (
                                  <a
                                    href={latestEv.storage_url}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="flex items-start gap-1.5 text-[12.5px] font-semibold text-blue-700 dark:text-blue-400 hover:underline leading-snug"
                                    title={latestEv.title || latestEv.file_name}
                                  >
                                    <FileText size={13} className="shrink-0 mt-0.5" />
                                    <span className="break-words">{latestEv.title || latestEv.file_name}</span>
                                  </a>
                                ) : (
                                  <p className="text-[12px] text-slate-600 break-words">{latestEv.title || latestEv.file_name}</p>
                                )
                              )}
                            </div>
                          ) : (
                            <div className="space-y-1.5 text-center">
                              <span className={`inline-block px-2.5 py-0.5 rounded-md border text-[12px] font-medium ${st.color}`}>
                                {st.label}
                              </span>
                              {Number(t.progress || 0) > 0 && (
                                <div className="flex items-center justify-center gap-1.5">
                                  <div className="flex-1 h-1.5 rounded-full bg-slate-200 dark:bg-slate-700 overflow-hidden max-w-[90px]">
                                    <div className="h-full bg-blue-600 rounded-full" style={{ width: `${t.progress}%` }} />
                                  </div>
                                  <span className="text-[11.5px] font-medium text-slate-500 tabular-nums">{t.progress}%</span>
                                </div>
                              )}
                            </div>
                          )}
                        </td>

                        {/* Thao tác */}
                        <td className="py-3.5 px-2.5 border border-slate-200 dark:border-slate-700 text-center align-middle" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center justify-center gap-1 whitespace-nowrap">
                            {!isDone && (
                              <button
                                type="button"
                                title="Tải Công văn đôn đốc mẫu Word (.docx)"
                                onClick={() => {
                                  exportUrgeDraftDocx({ task: t, draftMarkdown: '' });
                                  toast.success(`Đã tải Công văn đôn đốc ${t.lead_agency_name}`);
                                }}
                                className="px-2.5 py-1.5 rounded-lg bg-amber-50 dark:bg-amber-900/30 hover:bg-amber-600 text-amber-800 dark:text-amber-300 hover:text-white border border-amber-200/80 dark:border-amber-800 text-[12px] font-semibold whitespace-nowrap transition-colors"
                              >
                                Đôn đốc
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => onOpenDetail(t.id)}
                              title="Xem chi tiết / cập nhật"
                              className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500 hover:text-blue-600"
                            >
                              <Eye size={16} />
                            </button>
                            {canDelete && (
                              <button
                                type="button"
                                disabled={deletingTaskId === t.id}
                                onClick={() => onDeleteTask?.(t)}
                                title="Xóa nhiệm vụ"
                                className="p-1.5 rounded-lg hover:bg-red-50 dark:hover:bg-red-900/30 text-slate-400 hover:text-red-600 disabled:opacity-50"
                              >
                                {deletingTaskId === t.id ? <Loader2 size={15} className="animate-spin" /> : <Trash2 size={15} />}
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* THẺ GỌN TRÊN ĐIỆN THOẠI / TABLET */}
          <div className="lg:hidden space-y-2.5">
            {tasks.map((t) => {
              const isDone = t.tracking_closed || ['completed_verified', 'closed'].includes(t.business_status);
              const isSelected = selectedIdSet.has(t.id);
              const dl = getDirectiveDeadlineState(t);
              const latestEv = (t.directive_evidences || []).find((e) => e.storage_url) || (t.directive_evidences || [])[0];
              return (
                <div
                  key={t.id}
                  onClick={() => onOpenDetail(t.id)}
                  className={`p-3.5 rounded-2xl border shadow-sm space-y-2 ${
                    isSelected
                      ? 'bg-red-50/50 dark:bg-red-950/25 border-red-300 dark:border-red-800'
                      : 'bg-white dark:bg-[#0f172a] border-slate-200 dark:border-slate-800'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
                      {canDelete && (
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelectRow(t.id)}
                          className="w-4 h-4 rounded border-slate-300 text-[#b91c1c] cursor-pointer"
                        />
                      )}
                      <span className="text-[12px] font-semibold text-[#b91c1c] dark:text-red-400">
                        {t.source_doc_number || t.task_code}
                      </span>
                    </div>
                    {isDone ? (
                      <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-semibold">
                        <CheckCircle2 size={12} /> Hoàn thành
                      </span>
                    ) : (
                      <span className={`px-2.5 py-0.5 rounded-full text-[11px] font-semibold ${dl.color}`}>{dl.label}</span>
                    )}
                  </div>
                  <p className="text-[14px] font-semibold text-slate-900 dark:text-white leading-relaxed">{t.title}</p>
                  <p className="text-[11.5px] text-slate-600 dark:text-slate-300">
                    <strong>{t.lead_agency_name}</strong> • Hạn: <strong>{fmtDateVn(t.due_date)}</strong>
                  </p>
                  {isDone && latestEv?.storage_url && (
                    <a
                      href={latestEv.storage_url}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      className="inline-flex items-center gap-1 text-[11px] font-bold text-blue-600 hover:underline"
                    >
                      <FileText size={11} /> {latestEv.title || latestEv.file_name}
                    </a>
                  )}
                  <div className="flex items-center justify-end gap-1.5 pt-1.5 border-t border-slate-100 dark:border-slate-800" onClick={(e) => e.stopPropagation()}>
                    {!isDone && (
                      <button
                        type="button"
                        onClick={() => {
                          exportUrgeDraftDocx({ task: t, draftMarkdown: '' });
                          toast.success(`Đã tải Công văn đôn đốc ${t.lead_agency_name}`);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-amber-50 text-amber-800 text-[11px] font-bold"
                      >
                        Đôn đốc (.docx)
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => onOpenDetail(t.id)}
                      className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-bold"
                    >
                      Chi tiết
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
