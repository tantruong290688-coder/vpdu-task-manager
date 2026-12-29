import { useCallback, useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import ExcelJS from 'exceljs';
import { saveAs } from 'file-saver';
import {
  Sparkles, Download, Loader2, Building2, ClipboardCheck,
  AlertTriangle, FileText, BookMarked, Edit3, Check,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { fetchExecutiveReport } from '../../services/directiveService';
import { fmtDateVn } from '../../lib/directiveConstants';
import { exportDirectiveReportDocx } from '../../utils/exportDirectiveDocx';

const REPORT_TYPES = [
  { id: 'by_document', label: 'Theo văn bản / nghị quyết', icon: BookMarked },
  { id: 'by_agency', label: 'Theo cơ quan tham mưu', icon: Building2 },
  { id: 'meeting', label: 'Phục vụ họp TT / BTV', icon: ClipboardCheck },
];

function computePeriodRange(mode) {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  if (mode === 'month') {
    return { startDate: `${y}-${String(m).padStart(2, '0')}-01`, endDate: new Date(y, m, 0).toISOString().slice(0, 10) };
  }
  if (mode === 'quarter') {
    const q = Math.ceil(m / 3);
    return {
      startDate: `${y}-${String((q - 1) * 3 + 1).padStart(2, '0')}-01`,
      endDate: new Date(y, q * 3, 0).toISOString().slice(0, 10),
    };
  }
  if (mode === 'year') return { startDate: `${y}-01-01`, endDate: `${y}-12-31` };
  return { startDate: '', endDate: '' };
}

export default function DirectiveReportsTab({ documents = [], onOpenTask }) {
  const [reportType, setReportType] = useState('by_document');
  const [periodMode, setPeriodMode] = useState('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [sourceDocumentId, setSourceDocumentId] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loadingAi, setLoadingAi] = useState(false);
  const [editingNarrative, setEditingNarrative] = useState(false);
  const [narrativeDraft, setNarrativeDraft] = useState('');

  const loadReport = useCallback(
    async (withAi = false) => {
      if (withAi) setLoadingAi(true);
      else setLoading(true);
      try {
        const res = await fetchExecutiveReport({
          reportType,
          startDate: startDate || null,
          endDate: endDate || null,
          sourceDocumentId: sourceDocumentId || null,
          withAiNarrative: withAi,
        });
        setData(res);
        if (withAi) {
          setNarrativeDraft(res.aiNarrative || '');
          setEditingNarrative(false);
          toast.success('AI đã viết dự thảo nhận xét báo cáo');
        }
      } catch (err) {
        toast.error(err.message || 'Không thể tải báo cáo');
      } finally {
        setLoading(false);
        setLoadingAi(false);
      }
    },
    [reportType, startDate, endDate, sourceDocumentId]
  );

  useEffect(() => {
    const timer = setTimeout(() => loadReport(false), 0);
    return () => clearTimeout(timer);
  }, [loadReport]);

  const handlePeriodPreset = (mode) => {
    setPeriodMode(mode);
    if (mode === 'custom') return;
    const range = computePeriodRange(mode);
    setStartDate(range.startDate);
    setEndDate(range.endDate);
  };

  const handleExportExcel = async () => {
    if (!data) return;
    try {
      const wb = new ExcelJS.Workbook();
      const wsDoc = wb.addWorksheet('Theo văn bản nghị quyết');
      wsDoc.addRow(['Số hiệu', 'Nghị quyết / Văn bản', 'Ngày BH', 'Tổng NV', 'Hoàn thành', 'Tỷ lệ HT (%)', 'Quá hạn']);
      for (const d of data.sections?.byDocument || []) {
        wsDoc.addRow([d.doc_code, d.doc_title, fmtDateVn(d.issued_date), d.total, d.completed, d.completion_rate, d.overdue]);
      }

      const ws2 = wb.addWorksheet('Theo cơ quan tham mưu');
      ws2.addRow(['Cơ quan tham mưu', 'Tổng giao', 'Hoàn thành', 'Tỷ lệ HT (%)', 'Quá hạn', 'Còn tồn đọng']);
      for (const a of data.sections?.byAgency || []) {
        ws2.addRow([a.agency_name, a.total, a.completed, a.completion_rate, a.overdue, a.backlog_tasks?.length || 0]);
      }

      const buf = await wb.xlsx.writeBuffer();
      saveAs(new Blob([buf]), `Bao_Cao_Tham_Muu_BTV_${data.todayVn}.xlsx`);
      toast.success('Đã xuất file Excel');
    } catch (err) {
      toast.error('Lỗi xuất Excel: ' + err.message);
    }
  };

  const ov = data?.overview || {};
  const sec = data?.sections || {};

  return (
    <div className="space-y-4">
      {/* Thanh chọn báo cáo & nút xuất gọn 1 khối */}
      <div className="bg-white dark:bg-[#0f172a] p-4 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {REPORT_TYPES.map((rt) => {
              const Icon = rt.icon;
              const active = reportType === rt.id;
              return (
                <button
                  key={rt.id}
                  onClick={() => setReportType(rt.id)}
                  className={`px-4 py-2 rounded-xl text-[13px] font-semibold flex items-center gap-1.5 transition-all whitespace-nowrap ${
                    active
                      ? 'bg-[#b91c1c] text-white shadow-sm'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200'
                  }`}
                >
                  <Icon size={14} /> {rt.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => loadReport(true)}
              disabled={loadingAi}
              className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[12px] font-bold flex items-center gap-1.5"
            >
              {loadingAi ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
              AI viết nhận xét
            </button>
            <button
              onClick={() => {
                if (!data) return;
                exportDirectiveReportDocx({ reportType, data: narrativeDraft ? { ...data, aiNarrative: narrativeDraft } : data });
                toast.success('Đã xuất file Word (.docx) chuẩn văn bản Đảng');
              }}
              disabled={!data}
              className="px-3.5 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-[12px] font-bold flex items-center gap-1.5"
            >
              <FileText size={13} /> Xuất Word
            </button>
            <button
              onClick={handleExportExcel}
              disabled={!data}
              className="px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[12px] font-bold flex items-center gap-1.5"
            >
              <Download size={13} /> Xuất Excel
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 pt-2.5 border-t border-slate-100 dark:border-slate-800">
          <div className="flex items-center gap-1 bg-slate-100 dark:bg-slate-800 p-1 rounded-xl">
            {[
              { id: 'all', label: 'Tất cả' },
              { id: 'month', label: 'Tháng này' },
              { id: 'quarter', label: 'Quý này' },
              { id: 'year', label: 'Năm nay' },
              { id: 'custom', label: 'Tùy chọn' },
            ].map((p) => (
              <button
                key={p.id}
                onClick={() => handlePeriodPreset(p.id)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold ${
                  periodMode === p.id ? 'bg-white dark:bg-slate-700 shadow-sm text-slate-900 dark:text-white' : 'text-slate-500'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          {periodMode === 'custom' && (
            <div className="flex items-center gap-1.5 text-[12px]">
              <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className="px-2.5 py-1.5 rounded-lg border bg-slate-50 dark:bg-slate-800" />
              <span>→</span>
              <input type="date" value={endDate} onChange={(e) => setEndDate(e.target.value)} className="px-2.5 py-1.5 rounded-lg border bg-slate-50 dark:bg-slate-800" />
            </div>
          )}

          {documents.length > 0 && (
            <select
              value={sourceDocumentId}
              onChange={(e) => setSourceDocumentId(e.target.value)}
              className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[12px] max-w-[260px]"
            >
              <option value="">Tất cả nghị quyết / văn bản</option>
              {documents.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.doc_code ? `[${d.doc_code}] ` : ''}{d.title}
                </option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* 4 số liệu cốt lõi */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          { label: 'Tổng nhiệm vụ', val: ov.total ?? 0, cls: 'text-slate-800 dark:text-white' },
          { label: 'Đang thực hiện', val: ov.active ?? 0, cls: 'text-blue-600' },
          { label: 'Quá hạn', val: ov.overdue ?? 0, cls: 'text-red-600' },
          { label: 'Đã hoàn thành', val: `${ov.completed ?? 0} (${ov.completion_rate ?? 0}%)`, cls: 'text-emerald-600' },
        ].map((k, idx) => (
          <div key={idx} className="bg-white dark:bg-[#0f172a] p-4 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm">
            <p className="text-[12px] font-semibold text-slate-500">{k.label}</p>
            <p className={`text-2xl font-bold mt-1 tabular-nums ${k.cls}`}>{k.val}</p>
          </div>
        ))}
      </div>

      {/* Lời văn AI (có nút chỉnh sửa trước khi xuất Word trình ký) */}
      {(narrativeDraft || data?.aiNarrative) && (
        <div className="bg-indigo-50/60 dark:bg-indigo-950/25 border border-indigo-200 dark:border-indigo-800 rounded-2xl p-4 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[12px] font-semibold uppercase text-indigo-700 dark:text-indigo-300 flex items-center gap-1.5">
              <Sparkles size={14} /> Dự thảo nhận xét báo cáo (kiểm tra, chỉnh sửa trước khi xuất Word)
            </p>
            <button
              type="button"
              onClick={() => {
                if (!editingNarrative && !narrativeDraft) setNarrativeDraft(data?.aiNarrative || '');
                setEditingNarrative((v) => !v);
              }}
              className="px-3 py-1 rounded-lg bg-white dark:bg-slate-800 border border-indigo-200 dark:border-slate-700 text-indigo-700 dark:text-indigo-300 text-[11px] font-bold flex items-center gap-1"
            >
              {editingNarrative ? <><Check size={12} /> Xong</> : <><Edit3 size={12} /> Sửa lời văn</>}
            </button>
          </div>
          {editingNarrative ? (
            <textarea
              rows={9}
              value={narrativeDraft}
              onChange={(e) => setNarrativeDraft(e.target.value)}
              className="w-full p-3 rounded-xl bg-white dark:bg-[#0f172a] border border-indigo-200 dark:border-slate-700 text-[12.5px] leading-relaxed"
            />
          ) : (
            <div className="prose prose-sm dark:prose-invert max-w-none bg-white dark:bg-[#0f172a] p-4 rounded-xl border border-indigo-100 dark:border-slate-800">
              <ReactMarkdown>{narrativeDraft || data.aiNarrative}</ReactMarkdown>
            </div>
          )}
        </div>
      )}

      {loading ? (
        <div className="p-10 text-center text-slate-400 text-[13px]">Đang tổng hợp số liệu...</div>
      ) : (
        <>
          {reportType === 'by_document' && (
            <div className="bg-white dark:bg-[#0f172a] rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
              {(sec.byDocument || []).length === 0 ? (
                <div className="p-8 text-center text-slate-400 text-[13px]">Chưa có dữ liệu trong kỳ báo cáo.</div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800">
                  {(sec.byDocument || []).map((d, idx) => (
                    <div key={idx} className="p-4 space-y-2">
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            {d.doc_code && d.doc_code !== '—' && (
                              <span className="px-2.5 py-0.5 rounded bg-red-50 dark:bg-red-900/30 text-[#b91c1c] dark:text-red-300 text-[12px] font-semibold">
                                {d.doc_code}
                              </span>
                            )}
                            <span className="text-[14.5px] font-semibold text-slate-800 dark:text-white">{d.doc_title}</span>
                          </div>
                          <p className="text-[12px] text-slate-500 mt-1 tabular-nums">Ngày BH: {fmtDateVn(d.issued_date)}</p>
                        </div>
                        <div className="flex items-center gap-1.5 text-[11px] shrink-0">
                          <span className="px-2.5 py-1 rounded-lg bg-slate-100 dark:bg-slate-800 font-bold">Tổng: {d.total}</span>
                          <span className="px-2.5 py-1 rounded-lg bg-emerald-50 text-emerald-700 font-bold">Xong: {d.completed} ({d.completion_rate}%)</span>
                          {d.overdue > 0 && (
                            <span className="px-2.5 py-1 rounded-lg bg-red-100 text-red-700 font-semibold">Quá hạn: {d.overdue}</span>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {(d.tasks || []).map((t) => (
                          <button
                            key={t.id}
                            type="button"
                            onClick={() => onOpenTask?.(t.id)}
                            className={`px-2.5 py-1 rounded-lg border text-[11px] font-bold transition-colors ${
                              t.tracking_closed
                                ? 'bg-emerald-50/70 border-emerald-200 text-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-300'
                                : t.is_overdue
                                ? 'bg-red-50/70 border-red-200 text-red-700 dark:bg-red-950/30 dark:text-red-300'
                                : 'bg-slate-50 border-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-200 hover:border-blue-400'
                            }`}
                          >
                            {t.lead_agency_name}: {t.tracking_closed ? 'Đã xong' : t.is_overdue ? 'Quá hạn' : 'Đang làm'}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {(reportType === 'by_agency' || reportType === 'meeting') && (
            <div className="bg-white dark:bg-[#0f172a] rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-[13.5px] text-left border-collapse min-w-[600px]">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-800 text-[11.5px] font-semibold uppercase text-slate-600">
                      <th className="py-3.5 px-4">Cơ quan, đơn vị tham mưu</th>
                      <th className="py-3.5 px-4 text-center">Tổng giao</th>
                      <th className="py-3.5 px-4 text-center">Hoàn thành</th>
                      <th className="py-3.5 px-4 text-center">Tỷ lệ HT</th>
                      <th className="py-3.5 px-4 text-center">Quá hạn</th>
                      <th className="py-3.5 px-4 text-center">Chưa xong</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {(sec.byAgency || []).map((a, idx) => (
                      <tr key={idx} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="py-3.5 px-4 font-medium text-slate-800 dark:text-white">{a.agency_name}</td>
                        <td className="py-3.5 px-4 text-center font-semibold tabular-nums">{a.total}</td>
                        <td className="py-3.5 px-4 text-center font-semibold text-emerald-600 tabular-nums">{a.completed}</td>
                        <td className="py-3.5 px-4 text-center font-semibold tabular-nums">{a.completion_rate}%</td>
                        <td className="py-3.5 px-4 text-center font-semibold text-red-600 tabular-nums">{a.overdue}</td>
                        <td className="py-3.5 px-4 text-center tabular-nums">{a.backlog_tasks?.length || 0}</td>
                      </tr>
                    ))}
                    {(sec.byAgency || []).length === 0 && (
                      <tr><td colSpan={6} className="p-8 text-center text-slate-400">Chưa có dữ liệu.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {reportType === 'meeting' && ((sec.overdue || []).length > 0 || (sec.dueToday || []).length > 0) && (
            <div className="bg-white dark:bg-[#0f172a] rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5">
              <h4 className="text-[14px] font-bold text-red-700 dark:text-red-400 flex items-center gap-1.5">
                <AlertTriangle size={15} /> Nhiệm vụ quá hạn, đến hạn cần báo cáo Thường trực / BTV ({(sec.overdue || []).length + (sec.dueToday || []).length})
              </h4>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2">
                {[...(sec.overdue || []), ...(sec.dueToday || [])].slice(0, 16).map((t) => (
                  <div
                    key={t.id}
                    onClick={() => onOpenTask?.(t.id)}
                    className="p-3 rounded-xl bg-red-50/50 dark:bg-red-950/20 border border-red-100 dark:border-red-900/40 cursor-pointer hover:border-red-400 text-[12px]"
                  >
                    <p className="font-bold text-slate-800 dark:text-white">{t.title}</p>
                    <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                      {t.lead_agency_name} • Hạn: <strong className="text-red-600">{fmtDateVn(t.due_date)}</strong>
                    </p>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
