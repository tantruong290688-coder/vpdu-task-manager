import { useState } from 'react';
import ExcelJS from 'exceljs';
import { saveAs } from 'file-saver';
import {
  Search, Plus, Download, Eye, UserCheck, Lock, AlertTriangle,
  FileText, Paperclip, Filter, RefreshCw, Trash2, Loader2, Columns3, LayoutList,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/AuthContext';
import { canAssignDirectiveSpecialist, canManageDirectives } from '../../lib/permissions';
import {
  DIRECTIVE_STATUS_MAP,
  ISSUING_BODIES,
  fmtDateVn,
  getDirectiveDeadlineState,
} from '../../lib/directiveConstants';

const QUICK_FILTERS = [
  { id: 'all', label: 'Tất cả' },
  { id: 'overdue', label: 'Quá hạn' },
  { id: 'due_today', label: 'Hạn hôm nay' },
  { id: 'due_soon', label: 'Sắp hạn (≤2 ngày)' },
  { id: 'pending_review', label: 'Chờ kiểm tra' },
  { id: 'needs_supplement', label: 'Yêu cầu bổ sung' },
  { id: 'unassigned', label: 'Chưa giao CV theo dõi' },
  { id: 'difficulties', label: 'Có khó khăn' },
  { id: 'closed', label: 'Đã kết thúc theo dõi' },
];

export default function DirectiveLedgerTab({
  tasks = [],
  isLoading,
  filters,
  onFiltersChange,
  agencies = [],
  profiles = [],
  onOpenDetail,
  onCreateNew,
  onAssignSpecialist,
  onDeleteTask,
  deletingTaskId = null,
  onRefresh,
}) {
  const { profile } = useAuth();
  const [showAdvFilters, setShowAdvFilters] = useState(false);
  // Mặc định hiển thị Gọn (vừa khít màn hình laptop không cần cuộn ngang) cho lãnh đạo dễ đọc
  const [viewMode, setViewMode] = useState('compact'); // 'compact' | 'full'

  const canCreate = profile?.role !== 'viewer' && profile?.role !== 'agency';
  const canAssign = canAssignDirectiveSpecialist(profile);
  const canDelete = canManageDirectives(profile);
  const specialists = profiles.filter((p) => ['specialist', 'staff', 'manager', 'admin'].includes(p.role));

  const exportExcel = async () => {
    if (!tasks.length) return toast.error('Không có dữ liệu để xuất Excel');
    try {
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Sổ theo dõi NV chỉ đạo');
      ws.columns = [
        { header: 'Mã nhiệm vụ', key: 'task_code', width: 16 },
        { header: 'Nội dung chỉ đạo', key: 'content', width: 38 },
        { header: 'Chủ thể giao', key: 'issuing_body', width: 22 },
        { header: 'Văn bản chỉ đạo', key: 'source_doc', width: 18 },
        { header: 'Ngày giao', key: 'assigned_date', width: 13 },
        { header: 'Cơ quan chủ trì', key: 'lead_agency_name', width: 24 },
        { header: 'Cơ quan phối hợp', key: 'coord', width: 22 },
        { header: 'Chuyên viên VP theo dõi', key: 'specialist', width: 22 },
        { header: 'Thời hạn', key: 'due_date', width: 13 },
        { header: 'Sản phẩm yêu cầu', key: 'required_product', width: 26 },
        { header: 'Tiến độ (%)', key: 'progress', width: 12 },
        { header: 'Trạng thái nghiệp vụ', key: 'status', width: 22 },
        { header: 'Tình trạng thời hạn', key: 'deadline_state', width: 18 },
        { header: 'Báo cáo kết quả', key: 'reports', width: 22 },
        { header: 'Tài liệu minh chứng', key: 'evidences', width: 18 },
        { header: 'Ý kiến thẩm định', key: 'appraisal_opinion', width: 24 },
        { header: 'Nội dung cần đôn đốc', key: 'followup_notes', width: 24 },
        { header: 'Khó khăn, vướng mắc', key: 'difficulties', width: 24 },
        { header: 'Đề xuất xử lý', key: 'proposed_solution', width: 24 },
      ];
      ws.getRow(1).font = { bold: true };

      for (const t of tasks) {
        const st = DIRECTIVE_STATUS_MAP[t.business_status]?.label || t.business_status;
        const dl = getDirectiveDeadlineState(t).label;
        ws.addRow({
          task_code: t.task_code,
          content: `${t.title}${t.content && t.content !== t.title ? '\n' + t.content : ''}`,
          issuing_body: t.issuing_body,
          source_doc: t.source_doc_number || t.source_document?.doc_code || '',
          assigned_date: fmtDateVn(t.assigned_date),
          lead_agency_name: t.lead_agency_name,
          coord: (t.coordinating_agency_names || []).join(', '),
          specialist: t.monitor_specialist?.full_name || 'Chưa phân công',
          due_date: fmtDateVn(t.due_date),
          required_product: t.required_product || '',
          progress: t.progress ?? 0,
          status: st,
          deadline_state: dl,
          reports: (t.directive_reports || []).length > 0 ? `${t.directive_reports.length} báo cáo` : 'Chưa có',
          evidences: (t.directive_evidences || []).length > 0 ? `${t.directive_evidences.length} minh chứng` : 'Chưa có',
          appraisal_opinion: t.appraisal_opinion || '',
          followup_notes: t.followup_notes || '',
          difficulties: t.difficulties || '',
          proposed_solution: t.proposed_solution || '',
        });
      }

      const buf = await wb.xlsx.writeBuffer();
      saveAs(new Blob([buf]), `So_Theo_Doi_Nhiem_Vu_Chi_Dao_${new Date().toISOString().slice(0, 10)}.xlsx`);
      toast.success('Đã xuất Sổ theo dõi nhiệm vụ chỉ đạo ra Excel');
    } catch (err) {
      toast.error('Lỗi xuất Excel: ' + err.message);
    }
  };

  return (
    <div className="space-y-4">
      {/* Action & Search Toolbar */}
      <div className="bg-white dark:bg-[#0f172a] p-4 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-3">
        <div className="flex flex-col md:flex-row gap-2.5 items-stretch md:items-center justify-between">
          <div className="relative flex-1">
            <Search size={16} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              value={filters.keyword || ''}
              onChange={(e) => onFiltersChange({ ...filters, keyword: e.target.value })}
              placeholder="Tìm mã nhiệm vụ, nội dung chỉ đạo, số văn bản, cơ quan chủ trì..."
              className="w-full pl-10 pr-4 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px] focus:outline-none focus:ring-2 focus:ring-red-500/20 focus:border-red-500"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Chuyển chế độ Gọn cho Lãnh đạo / Đầy đủ 19 cột */}
            <div className="hidden lg:flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700">
              <button
                type="button"
                onClick={() => setViewMode('compact')}
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-extrabold flex items-center gap-1 transition-all ${
                  viewMode === 'compact'
                    ? 'bg-white dark:bg-slate-700 text-[#b91c1c] dark:text-white shadow-sm'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
                title="Xem gọn vừa màn hình, không cần cuộn ngang"
              >
                <LayoutList size={13} /> Xem gọn
              </button>
              <button
                type="button"
                onClick={() => setViewMode('full')}
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-extrabold flex items-center gap-1 transition-all ${
                  viewMode === 'full'
                    ? 'bg-white dark:bg-slate-700 text-[#b91c1c] dark:text-white shadow-sm'
                    : 'text-slate-500 hover:text-slate-800'
                }`}
                title="Xem đầy đủ toàn bộ 19 cột sổ theo dõi"
              >
                <Columns3 size={13} /> Đầy đủ 19 cột
              </button>
            </div>
            <button
              onClick={() => setShowAdvFilters((v) => !v)}
              className={`px-3.5 py-2.5 rounded-xl border text-[12px] font-bold flex items-center gap-1.5 ${
                showAdvFilters
                  ? 'bg-slate-900 text-white border-slate-900 dark:bg-blue-600'
                  : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
              }`}
            >
              <Filter size={14} /> Bộ lọc
            </button>
            <button
              onClick={exportExcel}
              className="px-3.5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[12px] font-bold flex items-center gap-1.5"
            >
              <Download size={14} /> Xuất sổ Excel
            </button>
            <button
              onClick={onRefresh}
              className="p-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-600 dark:text-slate-300"
              title="Làm mới"
            >
              <RefreshCw size={15} className={isLoading ? 'animate-spin' : ''} />
            </button>
            {canCreate && (
              <button
                onClick={onCreateNew}
                className="px-4 py-2.5 rounded-xl bg-[#b91c1c] hover:bg-[#991b1b] text-white text-[12px] font-extrabold flex items-center gap-1.5 shadow-sm"
              >
                <Plus size={15} /> Thêm nhiệm vụ chỉ đạo
              </button>
            )}
          </div>
        </div>

        {/* Quick Filter Chips */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
          {QUICK_FILTERS.map((qf) => {
            const active = (filters.quickFilter || '') === qf.id;
            return (
              <button
                key={qf.id}
                onClick={() => onFiltersChange({ ...filters, quickFilter: qf.id })}
                className={`px-3 py-1.5 rounded-full text-[11px] font-extrabold whitespace-nowrap transition-all ${
                  active
                    ? 'bg-[#b91c1c] text-white shadow-sm'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200'
                }`}
              >
                {qf.label}
              </button>
            );
          })}
        </div>

        {/* Advanced Filters */}
        {showAdvFilters && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
            <select
              value={filters.issuingBody || ''}
              onChange={(e) => onFiltersChange({ ...filters, issuingBody: e.target.value })}
              className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px]"
            >
              <option value="">Tất cả chủ thể giao</option>
              {ISSUING_BODIES.map((b) => <option key={b} value={b}>{b}</option>)}
            </select>
            <select
              value={filters.leadAgencyId || ''}
              onChange={(e) => onFiltersChange({ ...filters, leadAgencyId: e.target.value })}
              className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px]"
            >
              <option value="">Tất cả cơ quan chủ trì</option>
              {agencies.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>
            <select
              value={filters.monitorSpecialistId || ''}
              onChange={(e) => onFiltersChange({ ...filters, monitorSpecialistId: e.target.value })}
              className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px]"
            >
              <option value="">Tất cả chuyên viên theo dõi</option>
              {specialists.map((s) => <option key={s.id} value={s.id}>{s.full_name}</option>)}
            </select>
            <select
              value={filters.businessStatus || ''}
              onChange={(e) => onFiltersChange({ ...filters, businessStatus: e.target.value })}
              className="px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px]"
            >
              <option value="">Tất cả trạng thái nghiệp vụ</option>
              {Object.entries(DIRECTIVE_STATUS_MAP).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
            </select>
          </div>
        )}
      </div>

      {/* Loading / Empty */}
      {isLoading ? (
        <div className="bg-white dark:bg-[#0f172a] p-12 rounded-2xl border border-slate-200 dark:border-slate-800 text-center text-slate-400">
          Đang tải sổ theo dõi nhiệm vụ chỉ đạo...
        </div>
      ) : tasks.length === 0 ? (
        <div className="bg-white dark:bg-[#0f172a] p-12 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 text-center space-y-2">
          <p className="text-[14px] font-extrabold text-slate-700 dark:text-slate-200">
            Chưa có nhiệm vụ chỉ đạo nào phù hợp bộ lọc
          </p>
          <p className="text-[12px] text-slate-500">
            Bạn có thể tải văn bản chỉ đạo tại tab “Nguồn văn bản đầu vào” để AI bóc tách tự động, hoặc bấm “Thêm nhiệm vụ chỉ đạo” để nhập thủ công.
          </p>
        </div>
      ) : (
        <>
          {/* DESKTOP VIEW: GỌN CHO LÃNH ĐẠO (KHÔNG CUỘN NGANG) */}
          {viewMode === 'compact' && (
            <div className="hidden lg:block bg-white dark:bg-[#0f172a] rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
              <table className="w-full text-left border-collapse text-[12px]">
                <thead>
                  <tr className="bg-slate-100/90 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 text-[10px] font-black uppercase tracking-wider border-b border-slate-200 dark:border-slate-700">
                    <th className="p-3.5 w-[135px]">Mã &amp; Văn bản</th>
                    <th className="p-3.5">Nội dung chỉ đạo &amp; Sản phẩm</th>
                    <th className="p-3.5 w-[185px]">Cơ quan chủ trì</th>
                    <th className="p-3.5 w-[150px]">Chuyên viên theo dõi</th>
                    <th className="p-3.5 w-[140px]">Thời hạn</th>
                    <th className="p-3.5 w-[170px]">Tiến độ &amp; Trạng thái</th>
                    <th className="p-3.5 text-right w-[125px]">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {tasks.map((t) => {
                    const st = DIRECTIVE_STATUS_MAP[t.business_status] || DIRECTIVE_STATUS_MAP.assigned;
                    const dl = getDirectiveDeadlineState(t);
                    const repCount = (t.directive_reports || []).length;
                    const evCount = (t.directive_evidences || []).length;
                    const linkCount = (t.directive_task_internal_links || []).length;

                    return (
                      <tr
                        key={t.id}
                        onClick={() => onOpenDetail(t.id)}
                        className="hover:bg-blue-50/40 dark:hover:bg-slate-800/50 cursor-pointer transition-colors align-top"
                      >
                        <td className="p-3.5">
                          <div className="font-black text-[#b91c1c] dark:text-red-400 flex items-center gap-1">
                            {t.tracking_closed && <Lock size={12} className="text-emerald-600 shrink-0" />}
                            <span>{t.task_code}</span>
                          </div>
                          <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 mt-0.5 truncate">
                            {t.source_doc_number || t.source_document?.doc_code || '—'}
                          </p>
                          <p className="text-[10px] text-slate-400">{t.issuing_body}</p>
                        </td>
                        <td className="p-3.5">
                          <p className="font-extrabold text-slate-800 dark:text-white leading-snug line-clamp-2">
                            {t.title}
                          </p>
                          {t.required_product && (
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 line-clamp-1">
                              Sản phẩm: {t.required_product}
                            </p>
                          )}
                          {t.difficulties && (
                            <p className="text-[11px] text-red-600 dark:text-red-400 mt-1 line-clamp-1 flex items-center gap-1 font-semibold">
                              <AlertTriangle size={12} className="shrink-0" /> Khó khăn: {t.difficulties}
                            </p>
                          )}
                        </td>
                        <td className="p-3.5">
                          <p className="font-bold text-slate-800 dark:text-white leading-snug">{t.lead_agency_name}</p>
                          {t.coordinating_agency_names?.length > 0 && (
                            <p className="text-[10px] text-slate-500 mt-0.5 line-clamp-1">
                              PH: {t.coordinating_agency_names.join(', ')}
                            </p>
                          )}
                        </td>
                        <td className="p-3.5" onClick={(e) => e.stopPropagation()}>
                          {t.monitor_specialist ? (
                            <div>
                              <p className="font-bold text-blue-700 dark:text-blue-400">{t.monitor_specialist.full_name}</p>
                              {linkCount > 0 && (
                                <span className="inline-block mt-0.5 px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 text-[10px] font-bold">
                                  Đã gắn {linkCount} NV nội bộ
                                </span>
                              )}
                            </div>
                          ) : canAssign && !t.tracking_closed ? (
                            <button
                              onClick={() => onAssignSpecialist(t)}
                              className="px-2.5 py-1.5 rounded-xl bg-amber-50 hover:bg-blue-600 border border-amber-300 hover:border-blue-600 text-amber-800 hover:text-white text-[11px] font-extrabold flex items-center gap-1 transition-colors"
                            >
                              <UserCheck size={12} /> + Giao chuyên viên
                            </button>
                          ) : (
                            <span className="text-[11px] italic text-amber-600">Chưa phân công</span>
                          )}
                        </td>
                        <td className="p-3.5">
                          <p className="font-bold text-slate-800 dark:text-slate-200">{fmtDateVn(t.due_date)}</p>
                          <span className={`inline-block mt-1 px-2 py-0.5 rounded-full text-[10px] ${dl.color}`}>
                            {dl.label}
                          </span>
                        </td>
                        <td className="p-3.5 space-y-1.5">
                          <span className={`inline-block px-2 py-0.5 rounded-lg text-[10px] font-extrabold border ${st.color}`}>
                            {st.label}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <div className="flex-1 h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                              <div className="h-full bg-blue-600 rounded-full" style={{ width: `${t.progress || 0}%` }} />
                            </div>
                            <span className="font-black text-[10px] text-slate-600 dark:text-slate-300">{t.progress || 0}%</span>
                          </div>
                          <div className="flex items-center gap-2 text-[10px] text-slate-500">
                            <span className="flex items-center gap-0.5"><FileText size={11} className="text-indigo-500" /> {repCount} BC</span>
                            <span className="flex items-center gap-0.5"><Paperclip size={11} className="text-emerald-500" /> {evCount} MC</span>
                          </div>
                        </td>
                        <td className="p-3.5 text-right" onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center justify-end gap-1">
                            <button
                              onClick={() => onOpenDetail(t.id)}
                              className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-blue-100 text-blue-600"
                              title="Mở hồ sơ chi tiết"
                            >
                              <Eye size={14} />
                            </button>
                            {canAssign && !t.tracking_closed && (
                              <button
                                onClick={() => onAssignSpecialist(t)}
                                className="p-1.5 rounded-lg bg-blue-50 dark:bg-blue-900/30 hover:bg-blue-100 text-blue-700 dark:text-blue-300"
                                title="Giao chuyên viên theo dõi"
                              >
                                <UserCheck size={14} />
                              </button>
                            )}
                            {canDelete && (
                              <button
                                disabled={deletingTaskId === t.id}
                                onClick={() => onDeleteTask?.(t)}
                                className="p-1.5 rounded-lg bg-red-50 dark:bg-red-900/25 hover:bg-red-600 text-red-600 dark:text-red-400 hover:text-white transition-colors disabled:opacity-50"
                                title="Xóa nhiệm vụ chỉ đạo"
                              >
                                {deletingTaskId === t.id ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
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
          )}

          {/* DESKTOP ELECTRONIC LEDGER TABLE (đầy đủ 19 trường theo Mục 7) */}
          {viewMode === 'full' && (
          <div className="hidden lg:block bg-white dark:bg-[#0f172a] rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[1700px] text-[12px]">
                <thead>
                  <tr className="bg-slate-100/90 dark:bg-slate-800/80 text-slate-600 dark:text-slate-300 text-[10px] font-black uppercase tracking-wider border-b border-slate-200 dark:border-slate-700">
                    <th className="p-3 sticky left-0 bg-slate-100 dark:bg-slate-800 z-10 w-[130px]">Mã NV</th>
                    <th className="p-3 w-[260px]">Nội dung chỉ đạo</th>
                    <th className="p-3 w-[150px]">Chủ thể giao</th>
                    <th className="p-3 w-[140px]">Văn bản / Ngày giao</th>
                    <th className="p-3 w-[190px]">Cơ quan chủ trì & Phối hợp</th>
                    <th className="p-3 w-[150px]">Chuyên viên VP theo dõi</th>
                    <th className="p-3 w-[145px]">Thời hạn & Tình trạng</th>
                    <th className="p-3 w-[180px]">Sản phẩm yêu cầu</th>
                    <th className="p-3 w-[95px]">Tiến độ</th>
                    <th className="p-3 w-[155px]">Trạng thái nghiệp vụ</th>
                    <th className="p-3 w-[130px]">Báo cáo & Minh chứng</th>
                    <th className="p-3 w-[170px]">Thẩm định / Đôn đốc</th>
                    <th className="p-3 w-[180px]">Khó khăn / Đề xuất</th>
                    <th className="p-3 text-right sticky right-0 bg-slate-100 dark:bg-slate-800 z-10 w-[135px]">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {tasks.map((t) => {
                    const st = DIRECTIVE_STATUS_MAP[t.business_status] || DIRECTIVE_STATUS_MAP.assigned;
                    const dl = getDirectiveDeadlineState(t);
                    const repCount = (t.directive_reports || []).length;
                    const evCount = (t.directive_evidences || []).length;
                    const linkCount = (t.directive_task_internal_links || []).length;

                    return (
                      <tr
                        key={t.id}
                        onClick={() => onOpenDetail(t.id)}
                        className="hover:bg-blue-50/40 dark:hover:bg-slate-800/50 cursor-pointer transition-colors align-top"
                      >
                        <td className="p-3 sticky left-0 bg-white dark:bg-[#0f172a] font-black text-[#b91c1c] dark:text-red-400">
                          <div className="flex items-center gap-1">
                            {t.tracking_closed && <Lock size={12} className="text-emerald-600 shrink-0" />}
                            <span>{t.task_code}</span>
                          </div>
                          {t.needs_reopen_review && (
                            <span className="inline-block mt-1 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[9px] font-bold">
                              Cần xem mở lại
                            </span>
                          )}
                        </td>
                        <td className="p-3">
                          <p className="font-bold text-slate-800 dark:text-white line-clamp-2">{t.title}</p>
                          {t.content && t.content !== t.title && (
                            <p className="text-[11px] text-slate-500 line-clamp-2 mt-0.5">{t.content}</p>
                          )}
                        </td>
                        <td className="p-3 font-semibold text-slate-700 dark:text-slate-300">{t.issuing_body}</td>
                        <td className="p-3">
                          <p className="font-bold text-slate-700 dark:text-slate-200">
                            {t.source_doc_number || t.source_document?.doc_code || '—'}
                          </p>
                          <p className="text-[11px] text-slate-400">Giao: {fmtDateVn(t.assigned_date)}</p>
                        </td>
                        <td className="p-3">
                          <p className="font-bold text-slate-800 dark:text-white">{t.lead_agency_name}</p>
                          {t.coordinating_agency_names?.length > 0 && (
                            <p className="text-[11px] text-slate-500 mt-0.5 line-clamp-2">
                              PH: {t.coordinating_agency_names.join(', ')}
                            </p>
                          )}
                        </td>
                        <td className="p-3">
                          <p className={`font-bold ${t.monitor_specialist ? 'text-blue-700 dark:text-blue-400' : 'text-amber-600 italic'}`}>
                            {t.monitor_specialist?.full_name || 'Chưa phân công'}
                          </p>
                          {linkCount > 0 && (
                            <span className="inline-block mt-1 px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 text-[10px] font-bold">
                              {linkCount} NV nội bộ liên kết
                            </span>
                          )}
                        </td>
                        <td className="p-3">
                          <p className="font-bold text-slate-800 dark:text-slate-200">{fmtDateVn(t.due_date)}</p>
                          <span className={`inline-block mt-1 px-2 py-0.5 rounded-full text-[10px] ${dl.color}`}>
                            {dl.label}
                          </span>
                        </td>
                        <td className="p-3 text-slate-600 dark:text-slate-300">
                          <p className="line-clamp-3">{t.required_product || '—'}</p>
                        </td>
                        <td className="p-3">
                          <div className="flex items-center gap-1.5">
                            <div className="flex-1 h-2 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                              <div className="h-full bg-blue-600 rounded-full" style={{ width: `${t.progress || 0}%` }} />
                            </div>
                            <span className="font-black text-[11px]">{t.progress || 0}%</span>
                          </div>
                        </td>
                        <td className="p-3">
                          <span className={`inline-block px-2.5 py-1 rounded-lg text-[10px] font-extrabold border ${st.color}`}>
                            {st.label}
                          </span>
                        </td>
                        <td className="p-3">
                          <div className="flex flex-col gap-1 text-[11px]">
                            <span className="flex items-center gap-1 text-slate-700 dark:text-slate-300">
                              <FileText size={12} className="text-indigo-500" /> {repCount} báo cáo
                            </span>
                            <span className="flex items-center gap-1 text-slate-700 dark:text-slate-300">
                              <Paperclip size={12} className="text-emerald-500" /> {evCount} minh chứng
                            </span>
                          </div>
                        </td>
                        <td className="p-3 text-[11px] text-slate-600 dark:text-slate-400">
                          {t.appraisal_opinion && <p className="line-clamp-2"><strong>TĐ:</strong> {t.appraisal_opinion}</p>}
                          {t.followup_notes && <p className="line-clamp-2 mt-0.5 text-amber-700 dark:text-amber-400"><strong>ĐĐ:</strong> {t.followup_notes}</p>}
                          {!t.appraisal_opinion && !t.followup_notes && '—'}
                        </td>
                        <td className="p-3 text-[11px] text-slate-600 dark:text-slate-400">
                          {t.difficulties && (
                            <p className="line-clamp-2 text-red-600 dark:text-red-400 flex items-start gap-1">
                              <AlertTriangle size={12} className="shrink-0 mt-0.5" /> {t.difficulties}
                            </p>
                          )}
                          {t.proposed_solution && <p className="line-clamp-2 mt-0.5"><strong>ĐX:</strong> {t.proposed_solution}</p>}
                          {!t.difficulties && !t.proposed_solution && '—'}
                        </td>
                        <td
                          className="p-3 text-right sticky right-0 bg-white dark:bg-[#0f172a]"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div className="flex items-center justify-end gap-1">
                            <button
                              onClick={() => onOpenDetail(t.id)}
                              className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-blue-100 text-blue-600"
                              title="Mở hồ sơ chi tiết"
                            >
                              <Eye size={14} />
                            </button>
                            {canAssign && !t.tracking_closed && (
                              <button
                                onClick={() => onAssignSpecialist(t)}
                                className="p-1.5 rounded-lg bg-blue-50 dark:bg-blue-900/30 hover:bg-blue-100 text-blue-700 dark:text-blue-300"
                                title="Giao chuyên viên theo dõi"
                              >
                                <UserCheck size={14} />
                              </button>
                            )}
                            {canDelete && (
                              <button
                                disabled={deletingTaskId === t.id}
                                onClick={() => onDeleteTask?.(t)}
                                className="p-1.5 rounded-lg bg-red-50 dark:bg-red-900/25 hover:bg-red-600 text-red-600 dark:text-red-400 hover:text-white transition-colors disabled:opacity-50"
                                title="Xóa nhiệm vụ chỉ đạo"
                              >
                                {deletingTaskId === t.id ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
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
          )}

          {/* MOBILE / TABLET CARD LIST (Mục 15: ưu tiên nội dung, thời hạn, trạng thái, thao tác nhanh) */}
          <div className="lg:hidden space-y-3">
            {tasks.map((t) => {
              const st = DIRECTIVE_STATUS_MAP[t.business_status] || DIRECTIVE_STATUS_MAP.assigned;
              const dl = getDirectiveDeadlineState(t);
              return (
                <div
                  key={t.id}
                  onClick={() => onOpenDetail(t.id)}
                  className="bg-white dark:bg-[#0f172a] p-4 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-2.5 active:scale-[0.99] transition-transform"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-black text-[#b91c1c] dark:text-red-400 flex items-center gap-1">
                      {t.tracking_closed && <Lock size={11} className="text-emerald-600" />}
                      {t.task_code} • {t.issuing_body}
                    </span>
                    <span className={`px-2 py-0.5 rounded-full text-[10px] ${dl.color}`}>{dl.label}</span>
                  </div>

                  <h4 className="text-[14px] font-extrabold text-slate-800 dark:text-white leading-snug">
                    {t.title}
                  </h4>

                  <div className="text-[12px] text-slate-600 dark:text-slate-300 space-y-1">
                    <p>Cơ quan chủ trì: <strong>{t.lead_agency_name}</strong></p>
                    <p>Hạn: <strong>{fmtDateVn(t.due_date)}</strong> • CV theo dõi: <strong>{t.monitor_specialist?.full_name || 'Chưa giao'}</strong></p>
                  </div>

                  <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                    <span className={`px-2.5 py-0.5 rounded-lg text-[10px] font-extrabold border ${st.color}`}>
                      {st.label} ({t.progress || 0}%)
                    </span>
                    <div className="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                      {canAssign && !t.tracking_closed && (
                        <button
                          onClick={() => onAssignSpecialist(t)}
                          className="px-2.5 py-1.5 rounded-lg bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 text-[11px] font-bold flex items-center gap-1"
                        >
                          <UserCheck size={12} /> Giao CV
                        </button>
                      )}
                      {canDelete && (
                        <button
                          disabled={deletingTaskId === t.id}
                          onClick={() => onDeleteTask?.(t)}
                          className="px-2.5 py-1.5 rounded-lg bg-red-50 dark:bg-red-900/25 text-red-600 dark:text-red-400 text-[11px] font-bold flex items-center gap-1 disabled:opacity-50"
                        >
                          {deletingTaskId === t.id ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />} Xóa
                        </button>
                      )}
                      <button
                        onClick={() => onOpenDetail(t.id)}
                        className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-bold"
                      >
                        Hồ sơ →
                      </button>
                    </div>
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
