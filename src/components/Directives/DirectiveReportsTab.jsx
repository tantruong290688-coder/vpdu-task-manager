import { useCallback, useEffect, useState } from 'react';
import ReactMarkdown from 'react-markdown';
import ExcelJS from 'exceljs';
import { saveAs } from 'file-saver';
import {
  FileBarChart2, Sparkles, Download, Loader2, RefreshCw, Info,
  Calendar, Building2, Users, ClipboardCheck, AlertTriangle, FileText,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { fetchExecutiveReport } from '../../services/directiveService';
import { ISSUING_BODIES, fmtDateVn } from '../../lib/directiveConstants';
import { exportDirectiveReportDocx } from '../../utils/exportDirectiveDocx';

const REPORT_TYPES = [
  { id: 'daily', label: 'Báo cáo nhanh hằng ngày', icon: Calendar },
  { id: 'weekly', label: 'Báo cáo hằng tuần', icon: FileBarChart2 },
  { id: 'meeting', label: 'Phục vụ họp TT / BTV Đảng ủy', icon: ClipboardCheck },
  { id: 'by_agency', label: 'Theo cơ quan, đơn vị', icon: Building2 },
  { id: 'by_specialist', label: 'Theo chuyên viên Văn phòng', icon: Users },
];

function computePeriodRange(mode) {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  if (mode === 'month') {
    const start = `${y}-${String(m).padStart(2, '0')}-01`;
    const end = new Date(y, m, 0).toISOString().slice(0, 10);
    return { startDate: start, endDate: end };
  }
  if (mode === 'quarter') {
    const q = Math.ceil(m / 3);
    const sM = (q - 1) * 3 + 1;
    const eM = q * 3;
    return {
      startDate: `${y}-${String(sM).padStart(2, '0')}-01`,
      endDate: new Date(y, eM, 0).toISOString().slice(0, 10),
    };
  }
  if (mode === 'year') {
    return { startDate: `${y}-01-01`, endDate: `${y}-12-31` };
  }
  return { startDate: '', endDate: '' };
}

export default function DirectiveReportsTab({ onOpenTask }) {
  const [reportType, setReportType] = useState('daily');
  const [periodMode, setPeriodMode] = useState('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [issuingBody, setIssuingBody] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [loadingAi, setLoadingAi] = useState(false);

  const loadReport = useCallback(
    async (withAi = false) => {
      if (withAi) setLoadingAi(true);
      else setLoading(true);
      try {
        const res = await fetchExecutiveReport({
          reportType,
          startDate: startDate || null,
          endDate: endDate || null,
          issuingBody: issuingBody || null,
          withAiNarrative: withAi,
        });
        setData(res);
        if (withAi) toast.success('AI đã tổng hợp lời văn báo cáo dựa trên số liệu thực tế CSDL');
      } catch (err) {
        toast.error(err.message || 'Không thể tải báo cáo điều hành');
      } finally {
        setLoading(false);
        setLoadingAi(false);
      }
    },
    [reportType, startDate, endDate, issuingBody]
  );

  useEffect(() => {
    const timer = setTimeout(() => {
      loadReport(false);
    }, 0);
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
      const ov = data.overview || {};

      const ws1 = wb.addWorksheet('Tổng hợp chung');
      ws1.addRow(['BÁO CÁO ĐIỀU HÀNH NHIỆM VỤ CHỈ ĐẠO ĐẢNG ỦY XÃ TRÀ BỒNG']);
      ws1.addRow(['Loại báo cáo', REPORT_TYPES.find((r) => r.id === reportType)?.label || reportType]);
      ws1.addRow(['Ngày lập', fmtDateVn(data.todayVn)]);
      ws1.addRow([]);
      ws1.addRow(['Chỉ tiêu', 'Giá trị']);
      ws1.addRow(['Tổng nhiệm vụ chỉ đạo', ov.total]);
      ws1.addRow(['Đang theo dõi', ov.active]);
      ws1.addRow(['Đã hoàn thành / Kết thúc', ov.completed]);
      ws1.addRow(['Tỷ lệ hoàn thành (%)', ov.completion_rate]);
      ws1.addRow(['Tỷ lệ đúng hạn (%)', ov.on_time_rate]);
      ws1.addRow(['Đến hạn hôm nay', ov.due_today]);
      ws1.addRow(['Sắp đến hạn (≤2 ngày)', ov.due_soon_2d]);
      ws1.addRow(['Quá hạn', ov.overdue]);
      ws1.addRow(['Chờ kiểm tra kết quả', ov.pending_review]);
      ws1.addRow(['Yêu cầu bổ sung', ov.needs_supplement]);

      const ws2 = wb.addWorksheet('Theo cơ quan đơn vị');
      ws2.addRow(['Cơ quan, đơn vị', 'Tổng NV', 'Hoàn thành', 'Đúng hạn', 'Tỷ lệ HT (%)', 'Tỷ lệ đúng hạn (%)', 'Quá hạn', 'Tồn đọng']);
      for (const a of data.sections?.byAgency || []) {
        ws2.addRow([a.agency_name, a.total, a.completed, a.completed_on_time, a.completion_rate, a.on_time_rate, a.overdue, a.backlog_tasks?.length || 0]);
      }

      const ws3 = wb.addWorksheet('Theo chuyên viên VP');
      ws3.addRow([
        'Chuyên viên Văn phòng',
        'NV chỉ đạo được giao theo dõi',
        'Đã đôn đốc',
        'Hồ sơ đã kiểm tra',
        'Hồ sơ chưa xử lý',
        'NV nội bộ liên kết (HT/Tổng)',
        'Tham khảo: Cơ quan HT',
        'Tham khảo: Cơ quan quá hạn',
      ]);
      for (const s of data.sections?.bySpecialist || []) {
        ws3.addRow([
          s.specialist_name,
          s.assigned_to_monitor,
          s.urged_tasks_count,
          s.checked_reports_count,
          s.unchecked_reports_count,
          `${s.linked_internal_tasks_completed}/${s.linked_internal_tasks_total}`,
          s.agency_completed_count,
          s.agency_overdue_count,
        ]);
      }

      const buf = await wb.xlsx.writeBuffer();
      saveAs(new Blob([buf]), `Bao_Cao_Dieu_Hanh_Chi_Dao_${reportType}_${data.todayVn}.xlsx`);
      toast.success('Đã xuất báo cáo điều hành ra Excel');
    } catch (err) {
      toast.error('Lỗi xuất Excel: ' + err.message);
    }
  };

  const ov = data?.overview || {};
  const sec = data?.sections || {};

  return (
    <div className="space-y-5">
      {/* Chọn loại báo cáo & bộ lọc thời gian */}
      <div className="bg-white dark:bg-[#0f172a] p-4 sm:p-5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm space-y-4">
        <div className="flex flex-wrap gap-2">
          {REPORT_TYPES.map((rt) => {
            const Icon = rt.icon;
            const active = reportType === rt.id;
            return (
              <button
                key={rt.id}
                onClick={() => setReportType(rt.id)}
                className={`px-3.5 py-2 rounded-xl text-[12px] font-extrabold flex items-center gap-1.5 transition-all ${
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

        <div className="flex flex-wrap items-center gap-2.5 pt-3 border-t border-slate-100 dark:border-slate-800">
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

          <select
            value={issuingBody}
            onChange={(e) => setIssuingBody(e.target.value)}
            className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[12px]"
          >
            <option value="">Tất cả chủ thể giao</option>
            {ISSUING_BODIES.map((b) => <option key={b} value={b}>{b}</option>)}
          </select>

          <div className="ml-auto flex flex-wrap items-center gap-2">
            <button
              onClick={() => loadReport(false)}
              disabled={loading}
              className="px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-[12px] font-bold flex items-center gap-1.5"
            >
              <RefreshCw size={13} className={loading ? 'animate-spin' : ''} /> Cập nhật
            </button>
            <button
              onClick={() => loadReport(true)}
              disabled={loadingAi}
              className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[12px] font-bold flex items-center gap-1.5"
            >
              {loadingAi ? <Loader2 size={13} className="animate-spin" /> : <Sparkles size={13} />}
              AI tổng hợp lời văn
            </button>
            <button
              onClick={() => {
                if (!data) return;
                exportDirectiveReportDocx({ reportType, data });
                toast.success('Đã xuất file Word (.docx) chuẩn thể thức văn bản Đảng');
              }}
              disabled={!data}
              className="px-3.5 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-[12px] font-bold flex items-center gap-1.5"
            >
              <FileText size={13} /> Xuất Word (.docx)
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
      </div>

      {/* KPI Strip từ CSDL thực tế */}
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2.5">
        {[
          { label: 'Tổng NV chỉ đạo', val: ov.total ?? 0, cls: 'text-slate-800 dark:text-white' },
          { label: 'Đang theo dõi', val: ov.active ?? 0, cls: 'text-blue-600' },
          { label: 'Đã hoàn thành', val: ov.completed ?? 0, cls: 'text-emerald-600' },
          { label: 'Tỷ lệ HT', val: `${ov.completion_rate ?? 0}%`, cls: 'text-emerald-700' },
          { label: 'Đúng hạn', val: `${ov.on_time_rate ?? 0}%`, cls: 'text-sky-600' },
          { label: 'Sắp hạn (≤2N)', val: (ov.due_today ?? 0) + (ov.due_soon_2d ?? 0), cls: 'text-amber-600' },
          { label: 'Quá hạn', val: ov.overdue ?? 0, cls: 'text-red-600' },
          { label: 'Chờ kiểm tra', val: ov.pending_review ?? 0, cls: 'text-violet-600' },
        ].map((k, idx) => (
          <div key={idx} className="bg-white dark:bg-[#0f172a] p-3.5 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm">
            <p className="text-[10px] font-bold uppercase text-slate-400 truncate">{k.label}</p>
            <p className={`text-xl font-black mt-1 ${k.cls}`}>{k.val}</p>
          </div>
        ))}
      </div>

      {/* Lời văn AI tổng hợp (nếu người dùng yêu cầu) */}
      {data?.aiNarrative && (
        <div className="bg-indigo-50/60 dark:bg-indigo-950/25 border border-indigo-200 dark:border-indigo-800 rounded-2xl p-5 space-y-2">
          <p className="text-[11px] font-black uppercase text-indigo-700 dark:text-indigo-300 flex items-center gap-1.5">
            <Sparkles size={14} /> Bản tổng hợp lời văn AI (Bám 100% số liệu thực tế từ CSDL)
          </p>
          <div className="prose prose-sm dark:prose-invert max-w-none bg-white dark:bg-[#0f172a] p-4 rounded-xl border border-indigo-100 dark:border-slate-800">
            <ReactMarkdown>{data.aiNarrative}</ReactMarkdown>
          </div>
        </div>
      )}

      {/* Nội dung chi tiết theo từng loại báo cáo */}
      {loading ? (
        <div className="p-12 text-center text-slate-400">Đang tổng hợp số liệu từ cơ sở dữ liệu...</div>
      ) : (
        <>
          {/* Bảng theo Cơ quan, đơn vị (cho weekly, meeting, by_agency) */}
          {['weekly', 'meeting', 'by_agency'].includes(reportType) && (
            <div className="bg-white dark:bg-[#0f172a] rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
              <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 font-black text-[14px]">
                Thống kê kết quả thực hiện theo Cơ quan, đơn vị
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-[12px] text-left border-collapse min-w-[700px]">
                  <thead>
                    <tr className="bg-slate-50 dark:bg-slate-800 text-[10px] font-black uppercase text-slate-500">
                      <th className="p-3">Cơ quan, đơn vị</th>
                      <th className="p-3 text-center">Tổng giao</th>
                      <th className="p-3 text-center">Hoàn thành</th>
                      <th className="p-3 text-center">Tỷ lệ HT</th>
                      <th className="p-3 text-center">Tỷ lệ đúng hạn</th>
                      <th className="p-3 text-center">Quá hạn</th>
                      <th className="p-3 text-center">Tồn đọng</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {(sec.byAgency || []).map((a, idx) => (
                      <tr key={idx} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                        <td className="p-3 font-bold text-slate-800 dark:text-white">{a.agency_name}</td>
                        <td className="p-3 text-center font-black">{a.total}</td>
                        <td className="p-3 text-center font-bold text-emerald-600">{a.completed}</td>
                        <td className="p-3 text-center font-bold">{a.completion_rate}%</td>
                        <td className="p-3 text-center font-bold text-sky-600">{a.on_time_rate}%</td>
                        <td className="p-3 text-center font-black text-red-600">{a.overdue}</td>
                        <td className="p-3 text-center">{a.backlog_tasks?.length || 0}</td>
                      </tr>
                    ))}
                    {(sec.byAgency || []).length === 0 && (
                      <tr><td colSpan={7} className="p-8 text-center text-slate-400">Chưa có dữ liệu trong kỳ báo cáo.</td></tr>
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Bảng theo Chuyên viên Văn phòng (Mục 10: Tách bạch kết quả cơ quan vs kết quả theo dõi chuyên viên) */}
          {reportType === 'by_specialist' && (
            <div className="space-y-3">
              <div className="p-3.5 rounded-xl bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 text-[12px] text-blue-900 dark:text-blue-200 flex items-start gap-2">
                <Info size={16} className="shrink-0 mt-0.5 text-blue-600" />
                <span>
                  <strong>Nguyên tắc đánh giá tách bạch:</strong> Bảng dưới thống kê riêng công tác theo dõi, đôn đốc, kiểm tra hồ sơ của chuyên viên Văn phòng và KHÔNG đánh đồng kết quả thực hiện của cơ quan được giao với kết quả công tác của chuyên viên.
                </span>
              </div>

              <div className="bg-white dark:bg-[#0f172a] rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-[12px] text-left border-collapse min-w-[780px]">
                    <thead>
                      <tr className="bg-slate-50 dark:bg-slate-800 text-[10px] font-black uppercase text-slate-500">
                        <th className="p-3">Chuyên viên Văn phòng</th>
                        <th className="p-3 text-center">NV chỉ đạo giao theo dõi</th>
                        <th className="p-3 text-center">Đã thực hiện đôn đốc</th>
                        <th className="p-3 text-center">Hồ sơ đã kiểm tra</th>
                        <th className="p-3 text-center">Hồ sơ chưa xử lý</th>
                        <th className="p-3 text-center">NV nội bộ liên kết (HT/Tổng)</th>
                        <th className="p-3 text-center text-slate-400">Tham khảo: Cơ quan HT / Quá hạn</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {(sec.bySpecialist || []).map((s, idx) => (
                        <tr key={idx}>
                          <td className="p-3 font-bold text-slate-800 dark:text-white">{s.specialist_name}</td>
                          <td className="p-3 text-center font-black">{s.assigned_to_monitor}</td>
                          <td className="p-3 text-center font-bold text-blue-600">{s.urged_tasks_count}</td>
                          <td className="p-3 text-center font-bold text-emerald-600">{s.checked_reports_count}</td>
                          <td className="p-3 text-center font-bold text-amber-600">{s.unchecked_reports_count}</td>
                          <td className="p-3 text-center font-bold">
                            {s.linked_internal_tasks_completed} / {s.linked_internal_tasks_total}
                          </td>
                          <td className="p-3 text-center text-slate-500">
                            {s.agency_completed_count} HT / <span className="text-red-500">{s.agency_overdue_count} QH</span>
                          </td>
                        </tr>
                      ))}
                      {(sec.bySpecialist || []).length === 0 && (
                        <tr><td colSpan={7} className="p-8 text-center text-slate-400">Chưa có dữ liệu phân công chuyên viên.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* Danh sách quá hạn, sắp hạn & khó khăn vướng mắc (daily, weekly, meeting) */}
          {['daily', 'weekly', 'meeting'].includes(reportType) && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="bg-white dark:bg-[#0f172a] rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5">
                <h4 className="text-[13px] font-black text-red-700 dark:text-red-400 flex items-center gap-1.5">
                  <AlertTriangle size={15} /> Nhiệm vụ quá hạn & đến hạn ({(sec.overdue || []).length + (sec.dueToday || []).length})
                </h4>
                {[...(sec.overdue || []), ...(sec.dueToday || [])].slice(0, 15).map((t) => (
                  <div
                    key={t.id}
                    onClick={() => onOpenTask?.(t.id)}
                    className="p-3 rounded-xl bg-red-50/50 dark:bg-red-950/20 border border-red-100 dark:border-red-900/40 cursor-pointer hover:border-red-400 text-[12px]"
                  >
                    <p className="font-bold text-slate-800 dark:text-white">[{t.task_code}] {t.title}</p>
                    <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                      {t.lead_agency_name} • Hạn: <strong className="text-red-600">{fmtDateVn(t.due_date)}</strong>
                    </p>
                  </div>
                ))}
                {(sec.overdue || []).length + (sec.dueToday || []).length === 0 && (
                  <p className="text-[12px] text-slate-400 italic py-4 text-center">Không có nhiệm vụ quá hạn hoặc đến hạn hôm nay.</p>
                )}
              </div>

              <div className="bg-white dark:bg-[#0f172a] rounded-2xl border border-slate-200 dark:border-slate-800 p-4 space-y-2.5">
                <h4 className="text-[13px] font-black text-amber-700 dark:text-amber-400">
                  Khó khăn, vướng mắc & Chờ lãnh đạo xử lý ({(sec.difficulties || []).length + (sec.pendingReview || []).length})
                </h4>
                {[...(sec.difficulties || []), ...(sec.pendingReview || [])]
                  .filter((v, i, arr) => arr.findIndex((x) => x.id === v.id) === i)
                  .slice(0, 15)
                  .map((t) => (
                    <div
                      key={t.id}
                      onClick={() => onOpenTask?.(t.id)}
                      className="p-3 rounded-xl bg-amber-50/50 dark:bg-amber-950/20 border border-amber-100 dark:border-amber-900/40 cursor-pointer hover:border-amber-400 text-[12px]"
                    >
                      <p className="font-bold text-slate-800 dark:text-white">[{t.task_code}] {t.title}</p>
                      <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5">
                        {t.lead_agency_name} {t.difficulties ? `• Khó khăn: ${t.difficulties}` : '• Đã gửi báo cáo chờ kiểm tra'}
                      </p>
                    </div>
                  ))}
                {(sec.difficulties || []).length + (sec.pendingReview || []).length === 0 && (
                  <p className="text-[12px] text-slate-400 italic py-4 text-center">Không có vướng mắc hoặc hồ sơ tồn đọng chờ xử lý.</p>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
