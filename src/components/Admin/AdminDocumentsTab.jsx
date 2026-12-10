import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import ExcelJS from 'exceljs';
import { saveAs } from 'file-saver';
import {
  Search, RefreshCw, Download, Eye, Edit3, Sparkles, Trash2, RotateCcw,
  Archive, ShieldAlert, Loader2, CheckCircle2, FileText, HardDrive,
  AlertTriangle, Copy, FolderArchive, ChevronLeft, ChevronRight,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { supabase } from '../../lib/supabase';
import { DOCUMENT_CATEGORIES, fmtDateVn } from '../../lib/directiveConstants';
import {
  AI_STATUS_ADMIN_MAP,
  DOC_ROLE_OPTIONS,
  ISSUING_GROUP_OPTIONS,
  STORAGE_STATUS_MAP,
  callAdminGovernanceApi,
  formatBytes,
} from '../../services/adminGovernanceService';
import {
  AdminDocumentDetailModal,
  AdminEditDocumentModal,
  AdminHardDeleteModal,
  AdminSoftDeleteModal,
} from './AdminDocumentModals';

export default function AdminDocumentsTab() {
  const navigate = useNavigate();

  const [params, setParams] = useState({
    kpiFilter: '',
    keyword: '',
    issuingGroup: '',
    docRole: '',
    agencyId: '',
    aiStatus: '',
    taskState: '',
    dateField: 'issued',
    dateFrom: '',
    dateTo: '',
    sizeRange: '',
    sortBy: 'updated_at',
    sortDir: 'desc',
    page: 1,
    pageSize: 20,
  });

  const [loading, setLoading] = useState(true);
  const [data, setData] = useState({ kpis: {}, items: [], pagination: { page: 1, pageSize: 20, total: 0, totalPages: 1 }, agencies: [] });
  const [selectedIds, setSelectedIds] = useState([]);

  // Modals
  const [detailState, setDetailState] = useState({ open: false, loading: false, data: null });
  const [editingDoc, setEditingDoc] = useState(null);
  const [softDeleteTargets, setSoftDeleteTargets] = useState([]);
  const [hardDeleteState, setHardDeleteState] = useState({ open: false, loading: false, impact: null });
  const [reanalyzingId, setReanalyzingId] = useState(null);

  // AI Data Optimizer panel
  const [aiAudit, setAiAudit] = useState(null);
  const [runningAiAudit, setRunningAiAudit] = useState(false);

  const loadDocuments = useCallback(async (overrideParams = null) => {
    setLoading(true);
    try {
      const res = await callAdminGovernanceApi('doc_list', overrideParams || params);
      setData(res);
    } catch (err) {
      toast.error('Lỗi tải danh sách văn bản: ' + err.message);
    } finally {
      setLoading(false);
    }
  }, [params]);

  useEffect(() => {
    const t = setTimeout(() => { loadDocuments(); }, 0);
    return () => clearTimeout(t);
  }, [loadDocuments]);

  // Realtime auto-refresh khi văn bản hoặc nhiệm vụ thay đổi
  useEffect(() => {
    const channel = supabase
      .channel('admin-documents-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'directive_documents' }, () => loadDocuments())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'directive_tasks' }, () => loadDocuments())
      .subscribe();
    return () => { supabase.removeChannel(channel); };
  }, [loadDocuments]);

  const updateFilter = (patch) => {
    setSelectedIds([]);
    setParams((prev) => ({ ...prev, ...patch, page: patch.page ?? 1 }));
  };

  const handleOpenDetail = async (docId) => {
    setDetailState({ open: true, loading: true, data: null });
    try {
      const res = await callAdminGovernanceApi('doc_detail', { documentId: docId });
      setDetailState({ open: true, loading: false, data: res });
    } catch (err) {
      toast.error(err.message);
      setDetailState({ open: false, loading: false, data: null });
    }
  };

  const handleReanalyze = async (doc) => {
    setReanalyzingId(doc.id);
    try {
      await callAdminGovernanceApi('doc_reanalyze', { documentId: doc.id });
      toast.success(`AI đã phân tích lại văn bản "${doc.title}"`);
      loadDocuments();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setReanalyzingId(null);
    }
  };

  const handleRestore = async (ids) => {
    if (!ids.length) return;
    try {
      await callAdminGovernanceApi('doc_restore', { documentIds: ids });
      toast.success(`Đã khôi phục nguyên trạng ${ids.length} văn bản`);
      setSelectedIds([]);
      loadDocuments();
    } catch (err) {
      toast.error(err.message);
    }
  };

  const handleArchive = async (ids) => {
    if (!ids.length) return;
    try {
      await callAdminGovernanceApi('doc_archive', { documentIds: ids });
      toast.success(`Đã chuyển ${ids.length} văn bản sang trạng thái Lưu trữ (ngừng phân tích định kỳ)`);
      setSelectedIds([]);
      loadDocuments();
    } catch (err) {
      toast.error(err.message);
    }
  };

  const handleStartHardDelete = async (ids) => {
    if (!ids.length) return;
    setHardDeleteState({ open: true, loading: true, impact: null });
    try {
      const impact = await callAdminGovernanceApi('doc_inspect_hard_delete', { documentIds: ids });
      setHardDeleteState({ open: true, loading: false, impact });
    } catch (err) {
      toast.error(err.message);
      setHardDeleteState({ open: false, loading: false, impact: null });
    }
  };

  const handleRunAiAudit = async () => {
    setRunningAiAudit(true);
    try {
      const res = await callAdminGovernanceApi('doc_ai_audit', { includeAiNarrative: true });
      setAiAudit(res);
      toast.success('Đã hoàn tất quét & phân tích tối ưu dữ liệu văn bản bằng AI');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setRunningAiAudit(false);
    }
  };

  const handleExportExcel = async () => {
    try {
      toast.loading('Đang xuất danh sách văn bản...', { id: 'exp-docs' });
      const res = await callAdminGovernanceApi('doc_list', { ...params, exportAll: true });
      const rows = res.items || [];
      if (!rows.length) {
        toast.error('Không có văn bản nào để xuất', { id: 'exp-docs' });
        return;
      }
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet('Quản lý văn bản chỉ đạo');
      ws.columns = [
        { header: 'STT', key: 'stt', width: 6 },
        { header: 'Số, ký hiệu', key: 'doc_code', width: 18 },
        { header: 'Ngày ban hành', key: 'issued_date', width: 14 },
        { header: 'Cơ quan ban hành', key: 'issuing_authority', width: 24 },
        { header: 'Chủ thể ban hành', key: 'issuing_group', width: 22 },
        { header: 'Trích yếu nội dung', key: 'title', width: 38 },
        { header: 'Loại văn bản', key: 'doc_role', width: 20 },
        { header: 'Tên tệp đính kèm', key: 'file_name', width: 26 },
        { header: 'Dung lượng', key: 'file_size', width: 14 },
        { header: 'Người tải lên', key: 'uploader', width: 20 },
        { header: 'Thời gian tải lên', key: 'created_at', width: 18 },
        { header: 'Trạng thái AI', key: 'ai_status', width: 18 },
        { header: 'Số NV trích xuất', key: 'tasks_count', width: 15 },
        { header: 'Tiến độ HT (%)', key: 'tasks_progress_pct', width: 14 },
        { header: 'Trạng thái lưu trữ', key: 'storage_status', width: 18 },
      ];
      ws.getRow(1).font = { bold: true };
      rows.forEach((d, idx) => {
        ws.addRow({
          stt: idx + 1,
          doc_code: d.doc_code || '',
          issued_date: fmtDateVn(d.issued_date),
          issuing_authority: d.issuing_authority || '',
          issuing_group: ISSUING_GROUP_OPTIONS.find((o) => o.value === d.issuing_group)?.label || d.issuing_group,
          title: d.title,
          doc_role: DOC_ROLE_OPTIONS.find((o) => o.value === d.doc_role)?.label || d.doc_role,
          file_name: d.file_name || '',
          file_size: formatBytes(d.file_size),
          uploader: d.uploader?.full_name || '',
          created_at: new Date(d.created_at).toLocaleString('vi-VN'),
          ai_status: AI_STATUS_ADMIN_MAP[d.ai_status]?.label || d.ai_status,
          tasks_count: d.tasks_count,
          tasks_progress_pct: d.tasks_progress_pct,
          storage_status: STORAGE_STATUS_MAP[d.storage_status]?.label || d.storage_status,
        });
      });
      const buf = await wb.xlsx.writeBuffer();
      saveAs(new Blob([buf]), `Quan_Ly_Van_Ban_Chi_Dao_${new Date().toISOString().slice(0, 10)}.xlsx`);
      toast.success(`Đã xuất ${rows.length} văn bản ra Excel`, { id: 'exp-docs' });
    } catch (err) {
      toast.error(err.message, { id: 'exp-docs' });
    }
  };

  const kpis = data.kpis || {};
  const items = data.items || [];
  const pg = data.pagination || { page: 1, pageSize: 20, total: 0, totalPages: 1 };
  const selectedDocs = items.filter((d) => selectedIds.includes(d.id));
  const isTrashView = params.kpiFilter === 'trash';

  const kpiCards = [
    { id: '', label: 'Tổng VB đang quản lý', val: kpis.totalManaged ?? 0, cls: 'text-slate-800 dark:text-white border-slate-200 dark:border-slate-700' },
    { id: 'directive_conclusion', label: 'VB chỉ đạo, kết luận', val: kpis.directiveAndConclusion ?? 0, cls: 'text-[#b91c1c] border-red-200 dark:border-red-900' },
    { id: 'report_evidence', label: 'Báo cáo, minh chứng', val: kpis.reportsAndEvidences ?? 0, cls: 'text-teal-700 border-teal-200 dark:border-teal-900' },
    { id: 'ai_done', label: 'Đã AI phân tích', val: kpis.aiAnalyzed ?? 0, cls: 'text-emerald-700 border-emerald-200 dark:border-emerald-900' },
    { id: 'ai_pending', label: 'Chưa phân tích AI', val: kpis.aiNotAnalyzed ?? 0, cls: 'text-slate-600 border-slate-200 dark:border-slate-700' },
    { id: 'ai_error', label: 'Đang xử lý / Lỗi', val: kpis.aiProcessingOrFailed ?? 0, cls: 'text-amber-700 border-amber-200 dark:border-amber-900' },
    { id: 'tasks_completed', label: 'Hoàn thành 100% NV', val: kpis.allTasksCompleted ?? 0, cls: 'text-blue-700 border-blue-200 dark:border-blue-900' },
    { id: 'trash', label: 'Trong thùng rác', val: kpis.inTrash ?? 0, cls: 'text-rose-700 border-rose-200 dark:border-rose-900' },
    { id: '__size__', label: 'Tổng dung lượng VB', val: formatBytes(kpis.totalStorageBytes ?? 0), cls: 'text-indigo-700 border-indigo-200 dark:border-indigo-900', nonClickable: true },
  ];

  const selectCls = 'px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px]';

  return (
    <div className="space-y-5">
      {/* 1. 9 thẻ KPI bấm lọc trực tiếp */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 xl:grid-cols-9 gap-2.5">
        {kpiCards.map((c) => {
          const active = !c.nonClickable && params.kpiFilter === c.id;
          return (
            <button
              key={c.label}
              type="button"
              disabled={c.nonClickable}
              onClick={() => !c.nonClickable && updateFilter({ kpiFilter: c.id })}
              className={`p-3 rounded-2xl border text-left transition-all bg-white dark:bg-[#0f172a] ${c.cls} ${
                active ? 'ring-2 ring-blue-600 shadow-md -translate-y-0.5' : c.nonClickable ? '' : 'hover:shadow-sm'
              }`}
            >
              <p className="text-[10px] font-bold uppercase text-slate-400 leading-tight line-clamp-2">{c.label}</p>
              <p className="text-lg font-black mt-1 truncate">{c.val}</p>
            </button>
          );
        })}
      </div>

      {/* 2. Khung AI Quản lý & Tối ưu dữ liệu (Mục V) */}
      <div className="bg-indigo-50/60 dark:bg-indigo-950/25 rounded-2xl border border-indigo-200 dark:border-indigo-800/60 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[14px] font-black text-indigo-900 dark:text-indigo-200 flex items-center gap-2">
              <Sparkles size={16} /> AI Quản lý, Phát hiện trùng lặp &amp; Tối ưu dữ liệu văn bản
            </h3>
            <p className="text-[11px] text-indigo-800/80 dark:text-indigo-300/80">
              Phát hiện trùng SHA-256, văn bản tương đồng/thay thế, tệp mồ côi và văn bản đủ điều kiện lưu trữ. AI chỉ đề xuất — không tự xóa hay tự phê duyệt.
            </p>
          </div>
          <button
            onClick={handleRunAiAudit}
            disabled={runningAiAudit}
            className="px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[12px] font-bold flex items-center gap-1.5"
          >
            {runningAiAudit ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
            Quét &amp; Phân tích tối ưu AI
          </button>
        </div>

        {aiAudit && (
          <div className="bg-white dark:bg-[#0f172a] rounded-xl p-4 border border-indigo-100 dark:border-slate-800 space-y-3 text-[12px]">
            {aiAudit.aiAdvisor && (
              <div className="p-3 rounded-xl bg-indigo-50/70 dark:bg-indigo-900/20 space-y-1">
                <p className="font-black text-indigo-800 dark:text-indigo-300">
                  Đánh giá tổng thể: {aiAudit.aiAdvisor.overallStatus}
                </p>
                <p className="text-slate-700 dark:text-slate-300">{aiAudit.aiAdvisor.summary}</p>
                {aiAudit.aiAdvisor.actionItems?.length > 0 && (
                  <ul className="list-disc pl-5 text-[11px] text-slate-600 dark:text-slate-300 pt-1 space-y-0.5">
                    {aiAudit.aiAdvisor.actionItems.map((it, i) => <li key={i}>{it}</li>)}
                  </ul>
                )}
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                <p className="font-black text-slate-700 dark:text-slate-200 flex items-center gap-1.5"><Copy size={13} className="text-purple-600" /> Trùng SHA-256 ({aiAudit.exactDuplicates?.length || 0})</p>
                {(aiAudit.exactDuplicates || []).length === 0 ? (
                  <p className="text-[11px] text-slate-400 mt-1">Không phát hiện tệp trùng lặp.</p>
                ) : (
                  aiAudit.exactDuplicates.slice(0, 4).map((g, i) => (
                    <p key={i} className="text-[11px] mt-1">• {g.documents[0]?.title} ({g.count} bản, tiết kiệm {formatBytes(g.reclaimableBytes)})</p>
                  ))
                )}
              </div>

              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                <p className="font-black text-slate-700 dark:text-slate-200 flex items-center gap-1.5"><AlertTriangle size={13} className="text-amber-600" /> Tương đồng / Thay thế ({(aiAudit.similarPairs?.length || 0) + (aiAudit.replacementCandidates?.length || 0)})</p>
                {(aiAudit.similarPairs || []).slice(0, 3).map((p, i) => (
                  <p key={i} className="text-[11px] mt-1">• {p.reason}: {p.docA.title} ↔ {p.docB.title}</p>
                ))}
                {(aiAudit.replacementCandidates || []).slice(0, 2).map((r, i) => (
                  <p key={`r${i}`} className="text-[11px] mt-1 text-amber-700">• Đề xuất rà soát ({r.doc_classification}): {r.title}</p>
                ))}
              </div>

              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700">
                <p className="font-black text-slate-700 dark:text-slate-200 flex items-center gap-1.5"><FolderArchive size={13} className="text-emerald-600" /> Đủ điều kiện Lưu trữ ({aiAudit.archiveCandidates?.length || 0})</p>
                {(aiAudit.archiveCandidates || []).length === 0 ? (
                  <p className="text-[11px] text-slate-400 mt-1">Chưa có văn bản mới cần chuyển lưu trữ.</p>
                ) : (
                  <>
                    <p className="text-[11px] text-slate-500 mt-1">Đã hoàn thành 100% nhiệm vụ, có thể ngừng phân tích định kỳ:</p>
                    <button
                      onClick={() => handleArchive(aiAudit.archiveCandidates.map((c) => c.id))}
                      className="mt-2 px-3 py-1 rounded-lg bg-emerald-600 text-white text-[11px] font-bold"
                    >
                      Chuyển {aiAudit.archiveCandidates.length} VB sang Lưu trữ
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </div>

      {/* 3. Thanh tìm kiếm, bộ lọc nâng cao, sắp xếp & xuất Excel */}
      <div className="bg-white dark:bg-[#0f172a] p-4 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-3">
        <div className="flex flex-col lg:flex-row gap-2.5">
          <div className="relative flex-1">
            <Search size={15} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-slate-400" />
            <input
              value={params.keyword}
              onChange={(e) => updateFilter({ keyword: e.target.value })}
              placeholder="Tìm số ký hiệu, trích yếu, tên tệp hoặc nội dung đã trích xuất..."
              className="w-full pl-9 pr-3 py-2.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px]"
            />
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button onClick={() => loadDocuments()} className="px-3 py-2.5 rounded-xl bg-slate-100 dark:bg-slate-800 text-[12px] font-bold flex items-center gap-1">
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} /> Làm mới
            </button>
            <button onClick={handleExportExcel} className="px-3.5 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[12px] font-bold flex items-center gap-1.5">
              <Download size={14} /> Xuất Excel
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
          <select className={selectCls} value={params.issuingGroup} onChange={(e) => updateFilter({ issuingGroup: e.target.value })}>
            <option value="">Tất cả chủ thể ban hành</option>
            {ISSUING_GROUP_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <select className={selectCls} value={params.docRole} onChange={(e) => updateFilter({ docRole: e.target.value })}>
            <option value="">Tất cả loại văn bản</option>
            {DOC_ROLE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <select className={selectCls} value={params.agencyId} onChange={(e) => updateFilter({ agencyId: e.target.value })}>
            <option value="">Tất cả cơ quan thực hiện</option>
            {(data.agencies || []).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
          </select>
          <select className={selectCls} value={params.aiStatus} onChange={(e) => updateFilter({ aiStatus: e.target.value })}>
            <option value="">Trạng thái AI</option>
            {Object.entries(AI_STATUS_ADMIN_MAP).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </select>
          <select className={selectCls} value={params.taskState} onChange={(e) => updateFilter({ taskState: e.target.value })}>
            <option value="">Tình trạng nhiệm vụ</option>
            <option value="all_completed">Hoàn thành toàn bộ NV</option>
            <option value="in_progress">Đang còn NV chưa xong</option>
            <option value="no_tasks">Chưa phát sinh NV</option>
          </select>
          <select className={selectCls} value={params.sizeRange} onChange={(e) => updateFilter({ sizeRange: e.target.value })}>
            <option value="">Mọi dung lượng</option>
            <option value="small">&lt; 512 KB</option>
            <option value="medium">512 KB – 5 MB</option>
            <option value="large">&gt; 5 MB</option>
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          <select className={selectCls} value={params.dateField} onChange={(e) => updateFilter({ dateField: e.target.value })}>
            <option value="issued">Lọc theo ngày ban hành</option>
            <option value="uploaded">Lọc theo ngày tải lên</option>
          </select>
          <input type="date" className={selectCls} value={params.dateFrom} onChange={(e) => updateFilter({ dateFrom: e.target.value })} />
          <span>→</span>
          <input type="date" className={selectCls} value={params.dateTo} onChange={(e) => updateFilter({ dateTo: e.target.value })} />

          <div className="ml-auto flex flex-wrap items-center gap-2">
            <select
              className={selectCls}
              value={`${params.sortBy}:${params.sortDir}`}
              onChange={(e) => {
                const [sortBy, sortDir] = e.target.value.split(':');
                updateFilter({ sortBy, sortDir });
              }}
            >
              <option value="updated_at:desc">Mới cập nhật nhất</option>
              <option value="issued_date:desc">Ngày ban hành (mới → cũ)</option>
              <option value="issued_date:asc">Ngày ban hành (cũ → mới)</option>
              <option value="file_size:desc">Dung lượng (lớn → nhỏ)</option>
              <option value="file_size:asc">Dung lượng (nhỏ → lớn)</option>
            </select>
            <select className={selectCls} value={params.pageSize} onChange={(e) => updateFilter({ pageSize: Number(e.target.value) })}>
              {[10, 20, 50, 100].map((n) => <option key={n} value={n}>{n} dòng/trang</option>)}
            </select>
          </div>
        </div>
      </div>

      {/* Thanh thao tác hàng loạt */}
      {selectedIds.length > 0 && (
        <div className="px-4 py-3 rounded-2xl bg-slate-900 text-white flex flex-wrap items-center justify-between gap-2 text-[12px]">
          <span className="font-bold">Đã chọn {selectedIds.length} văn bản</span>
          <div className="flex flex-wrap items-center gap-2">
            {!isTrashView ? (
              <>
                <button onClick={() => handleArchive(selectedIds)} className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 font-bold flex items-center gap-1">
                  <Archive size={13} /> Chuyển Lưu trữ
                </button>
                <button onClick={() => setSoftDeleteTargets(selectedDocs)} className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 font-bold flex items-center gap-1">
                  <Trash2 size={13} /> Chuyển Thùng rác
                </button>
              </>
            ) : (
              <>
                <button onClick={() => handleRestore(selectedIds)} className="px-3 py-1.5 rounded-xl bg-blue-600 hover:bg-blue-700 font-bold flex items-center gap-1">
                  <RotateCcw size={13} /> Khôi phục hàng loạt
                </button>
                <button onClick={() => handleStartHardDelete(selectedIds)} className="px-3 py-1.5 rounded-xl bg-red-600 hover:bg-red-700 font-bold flex items-center gap-1">
                  <ShieldAlert size={13} /> Xóa vĩnh viễn ({selectedIds.length})
                </button>
              </>
            )}
            <button onClick={() => setSelectedIds([])} className="px-3 py-1.5 rounded-xl bg-white/15 font-bold">Bỏ chọn</button>
          </div>
        </div>
      )}

      {/* 4. Bảng 15 cột quản lý văn bản (Desktop) + Thẻ (Mobile) */}
      <div className="bg-white dark:bg-[#0f172a] rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
        {loading && items.length === 0 ? (
          <div className="p-12 text-center text-slate-400">Đang tải danh sách văn bản chỉ đạo...</div>
        ) : items.length === 0 ? (
          <div className="p-12 text-center text-slate-400 text-[13px]">
            {isTrashView ? 'Thùng rác đang trống.' : 'Không có văn bản nào khớp điều kiện lọc.'}
          </div>
        ) : (
          <>
            <div className="hidden lg:block overflow-x-auto">
              <table className="w-full text-left border-collapse min-w-[1620px] text-[12px]">
                <thead>
                  <tr className="bg-slate-100/90 dark:bg-slate-800/80 text-[10px] font-black uppercase text-slate-500 border-b border-slate-200 dark:border-slate-700">
                    <th className="p-3 w-10">
                      <input
                        type="checkbox"
                        checked={items.length > 0 && selectedIds.length === items.length}
                        onChange={(e) => setSelectedIds(e.target.checked ? items.map((d) => d.id) : [])}
                      />
                    </th>
                    <th className="p-3 w-12">STT</th>
                    <th className="p-3 w-32">Số, ký hiệu</th>
                    <th className="p-3 w-28">Ngày BH</th>
                    <th className="p-3 w-44">Cơ quan ban hành</th>
                    <th className="p-3 w-64">Trích yếu nội dung</th>
                    <th className="p-3 w-36">Loại văn bản</th>
                    <th className="p-3 w-44">Tên tệp đính kèm</th>
                    <th className="p-3 w-24">Dung lượng</th>
                    <th className="p-3 w-36">Người tải lên</th>
                    <th className="p-3 w-32">Thời gian tải</th>
                    <th className="p-3 w-32">Trạng thái AI</th>
                    <th className="p-3 w-20 text-center">Số NV</th>
                    <th className="p-3 w-28">Tiến độ NV</th>
                    <th className="p-3 w-32">Lưu trữ</th>
                    <th className="p-3 text-right sticky right-0 bg-slate-100 dark:bg-slate-800 w-44">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {items.map((d, idx) => {
                    const aiMeta = AI_STATUS_ADMIN_MAP[d.ai_status] || AI_STATUS_ADMIN_MAP.pending;
                    const stMeta = STORAGE_STATUS_MAP[d.storage_status] || STORAGE_STATUS_MAP.active;
                    const rowStt = (pg.page - 1) * pg.pageSize + idx + 1;
                    return (
                      <tr key={d.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40 align-top">
                        <td className="p-3">
                          <input
                            type="checkbox"
                            checked={selectedIds.includes(d.id)}
                            onChange={(e) =>
                              setSelectedIds((prev) =>
                                e.target.checked ? [...prev, d.id] : prev.filter((id) => id !== d.id)
                              )
                            }
                          />
                        </td>
                        <td className="p-3 font-bold text-slate-400">{rowStt}</td>
                        <td className="p-3 font-black text-slate-800 dark:text-white">{d.doc_code || '—'}</td>
                        <td className="p-3">{fmtDateVn(d.issued_date)}</td>
                        <td className="p-3">
                          <p className="font-semibold text-slate-700 dark:text-slate-200">{d.issuing_authority || '—'}</p>
                          <p className="text-[10px] text-slate-400">{ISSUING_GROUP_OPTIONS.find((o) => o.value === d.issuing_group)?.label}</p>
                        </td>
                        <td className="p-3">
                          <p className="font-bold text-slate-800 dark:text-white line-clamp-2">{d.title}</p>
                          {d.is_deleted && d.delete_reason && (
                            <p className="text-[10px] text-red-600 mt-0.5">Lý do xóa: {d.delete_reason}</p>
                          )}
                        </td>
                        <td className="p-3">
                          <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-bold">
                            {DOC_ROLE_OPTIONS.find((o) => o.value === d.doc_role)?.label || d.doc_role}
                          </span>
                        </td>
                        <td className="p-3">
                          <p className="truncate max-w-[170px]" title={d.file_name || ''}>{d.file_name || '—'}</p>
                          <span className="text-[10px] text-slate-400">{d.source_type === 'gdrive' ? 'Google Drive' : d.source_type === 'upload' ? 'R2/MinIO' : 'Nhập tay'}</span>
                        </td>
                        <td className="p-3 font-semibold tabular-nums">{formatBytes(d.file_size)}</td>
                        <td className="p-3">{d.uploader?.full_name || '—'}</td>
                        <td className="p-3 text-[11px] text-slate-500">{new Date(d.created_at).toLocaleDateString('vi-VN')}</td>
                        <td className="p-3">
                          <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${aiMeta.cls}`}>{aiMeta.label}</span>
                        </td>
                        <td className="p-3 text-center font-black">{d.tasks_count}</td>
                        <td className="p-3">
                          <div className="flex items-center gap-1.5">
                            <div className="flex-1 h-1.5 bg-slate-100 dark:bg-slate-800 rounded-full overflow-hidden">
                              <div className="h-full bg-emerald-500" style={{ width: `${d.tasks_progress_pct}%` }} />
                            </div>
                            <span className="text-[10px] font-bold">{d.tasks_progress_pct}%</span>
                          </div>
                        </td>
                        <td className="p-3">
                          <span className={`px-2 py-0.5 rounded-lg border text-[10px] font-bold ${stMeta.cls}`}>{stMeta.label}</span>
                        </td>
                        <td className="p-3 text-right sticky right-0 bg-white dark:bg-[#0f172a]">
                          <div className="flex items-center justify-end gap-1">
                            <button onClick={() => handleOpenDetail(d.id)} className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-blue-100 text-blue-600" title="Xem chi tiết, xem trước & tải xuống">
                              <Eye size={14} />
                            </button>
                            {!d.is_deleted ? (
                              <>
                                <button onClick={() => setEditingDoc(d)} className="p-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-indigo-100 text-indigo-600" title="Chỉnh sửa thông tin mô tả">
                                  <Edit3 size={14} />
                                </button>
                                <button
                                  disabled={reanalyzingId === d.id}
                                  onClick={() => handleReanalyze(d)}
                                  className="p-1.5 rounded-lg bg-indigo-50 dark:bg-indigo-900/30 hover:bg-indigo-600 text-indigo-600 hover:text-white"
                                  title="Yêu cầu AI phân tích lại"
                                >
                                  {reanalyzingId === d.id ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
                                </button>
                                <button
                                  onClick={() => setSoftDeleteTargets([d])}
                                  className="p-1.5 rounded-lg bg-amber-50 dark:bg-amber-900/30 hover:bg-amber-600 text-amber-700 hover:text-white"
                                  title="Chuyển vào Thùng rác (Xóa mềm)"
                                >
                                  <Trash2 size={14} />
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  onClick={() => handleRestore([d.id])}
                                  className="p-1.5 rounded-lg bg-emerald-50 hover:bg-emerald-600 text-emerald-700 hover:text-white"
                                  title="Khôi phục nguyên trạng"
                                >
                                  <RotateCcw size={14} />
                                </button>
                                <button
                                  onClick={() => handleStartHardDelete([d.id])}
                                  className="p-1.5 rounded-lg bg-red-50 hover:bg-red-600 text-red-600 hover:text-white"
                                  title="Xóa vĩnh viễn (2 bước)"
                                >
                                  <ShieldAlert size={14} />
                                </button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Mobile Card List */}
            <div className="lg:hidden divide-y divide-slate-100 dark:divide-slate-800">
              {items.map((d) => {
                const stMeta = STORAGE_STATUS_MAP[d.storage_status] || STORAGE_STATUS_MAP.active;
                return (
                  <div key={d.id} className="p-4 space-y-2 text-[12px]">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-black text-[#b91c1c]">{d.doc_code || 'Chưa có số'}</span>
                      <span className={`px-2 py-0.5 rounded border text-[10px] font-bold ${stMeta.cls}`}>{stMeta.label}</span>
                    </div>
                    <p className="font-bold text-slate-800 dark:text-white">{d.title}</p>
                    <p className="text-[11px] text-slate-500">
                      {d.issuing_authority || '—'} • {formatBytes(d.file_size)} • {d.tasks_count} NV ({d.tasks_progress_pct}%)
                    </p>
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      <button onClick={() => handleOpenDetail(d.id)} className="px-2.5 py-1 rounded-lg bg-blue-50 text-blue-700 font-bold text-[11px]">Chi tiết</button>
                      {!d.is_deleted ? (
                        <>
                          <button onClick={() => setEditingDoc(d)} className="px-2.5 py-1 rounded-lg bg-slate-100 font-bold text-[11px]">Sửa</button>
                          <button onClick={() => setSoftDeleteTargets([d])} className="px-2.5 py-1 rounded-lg bg-amber-50 text-amber-700 font-bold text-[11px]">Thùng rác</button>
                        </>
                      ) : (
                        <>
                          <button onClick={() => handleRestore([d.id])} className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 font-bold text-[11px]">Khôi phục</button>
                          <button onClick={() => handleStartHardDelete([d.id])} className="px-2.5 py-1 rounded-lg bg-red-50 text-red-700 font-bold text-[11px]">Xóa vĩnh viễn</button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Pagination */}
            <div className="px-4 py-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-[12px]">
              <span className="text-slate-500">
                Hiển thị <strong>{items.length}</strong> / <strong>{pg.total}</strong> văn bản (Trang {pg.page}/{pg.totalPages})
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  disabled={pg.page <= 1}
                  onClick={() => updateFilter({ page: pg.page - 1 })}
                  className="p-1.5 rounded-lg border disabled:opacity-40"
                >
                  <ChevronLeft size={15} />
                </button>
                <button
                  disabled={pg.page >= pg.totalPages}
                  onClick={() => updateFilter({ page: pg.page + 1 })}
                  className="p-1.5 rounded-lg border disabled:opacity-40"
                >
                  <ChevronRight size={15} />
                </button>
              </div>
            </div>
          </>
        )}
      </div>

      {/* Modals */}
      {detailState.open && (
        <AdminDocumentDetailModal
          detail={detailState.data}
          loading={detailState.loading}
          onClose={() => setDetailState({ open: false, loading: false, data: null })}
          onReanalyze={(doc) => {
            setDetailState({ open: false, loading: false, data: null });
            handleReanalyze(doc);
          }}
          onOpenDirective={(taskId) => navigate(`/directives?open=${taskId}`)}
        />
      )}

      {editingDoc && (
        <AdminEditDocumentModal
          key={editingDoc.id}
          doc={editingDoc}
          onClose={() => setEditingDoc(null)}
          onSaved={() => loadDocuments()}
        />
      )}

      <AdminSoftDeleteModal
        targets={softDeleteTargets}
        onClose={() => setSoftDeleteTargets([])}
        onCompleted={() => { setSelectedIds([]); loadDocuments(); }}
      />

      {hardDeleteState.open && (
        <AdminHardDeleteModal
          impact={hardDeleteState.impact}
          loading={hardDeleteState.loading}
          onClose={() => setHardDeleteState({ open: false, loading: false, impact: null })}
          onCompleted={() => { setSelectedIds([]); loadDocuments(); }}
        />
      )}
    </div>
  );
}
