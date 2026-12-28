import { useMemo } from 'react';
import { Plus } from 'lucide-react';
import { getTodayVnStr } from '../../lib/directiveConstants';
import { describeDue, describeStatus, fmtDate, getAlert, isDate, isUnknownAgency, matchesFilter } from '../../lib/directiveRules';
import { Btn, StatusTag } from './DirectiveUi';
import { INPUT_CLS, TONE_TEXT } from './directiveStyles';

const FILTERS = [
  ['', 'Đang theo dõi'],
  ['overdue', 'Quá hạn'],
  ['due_soon', 'Sắp đến hạn'],
  ['due_today', 'Đến hạn hôm nay'],
  ['on_track', 'Đang làm, còn hạn'],
  ['pending_review', 'Chờ xác nhận'],
  ['needs_supplement', 'Yêu cầu bổ sung'],
  ['unassigned', 'Chưa giao chuyên viên theo dõi'],
  ['difficulties', 'Có khó khăn, vướng mắc'],
  ['closed', 'Đã xong'],
  ['pending', 'Chờ duyệt'],
  ['paused', 'Tạm dừng'],
  ['stopped', 'Không theo dõi'],
  ['all', 'Tất cả việc đã giao'],
];

export default function DirectiveTaskList({ tasks, isLoading, rules, filters, onFiltersChange, canCreate, onCreate, onOpen, onReview, children }) {
  const today = getTodayVnStr();
  const { quickFilter = '', keyword = '', agency = '' } = filters;
  const agencies = useMemo(
    () => [...new Set(tasks.map((t) => t.lead_agency_name).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'vi')),
    [tasks]
  );

  const q = keyword.trim().toLowerCase();
  const list = tasks
    .filter(
      (t) =>
        matchesFilter(t, quickFilter, today, rules) &&
        (!agency || t.lead_agency_name === agency) &&
        (!q ||
          [t.task_code, t.title, t.content, t.lead_agency_name, t.required_product, t.source_doc_number, ...(t.extra_citations || []).map((c) => c.so)]
            .join(' ')
            .toLowerCase()
            .includes(q))
    )
    .sort((a, b) => (a.due_date || '9').localeCompare(b.due_date || '9'));

  const set = (patch) => onFiltersChange({ ...filters, ...patch });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h2 className="text-[20px] font-black text-slate-800 dark:text-white">Nhiệm vụ</h2>
        {canCreate && <Btn onClick={onCreate}><Plus size={17} /> Thêm việc</Btn>}
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <label className="block text-[14px] font-bold text-slate-700 dark:text-slate-200">
          Tìm
          <input type="search" className={`${INPUT_CLS} mt-1 font-normal`} value={keyword} onChange={(e) => set({ keyword: e.target.value })} placeholder="Gõ nội dung hoặc số văn bản" />
        </label>
        <label className="block text-[14px] font-bold text-slate-700 dark:text-slate-200">
          Tình trạng
          <select className={`${INPUT_CLS} mt-1 font-normal`} value={quickFilter} onChange={(e) => set({ quickFilter: e.target.value })}>
            {FILTERS.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
          </select>
        </label>
        <label className="block text-[14px] font-bold text-slate-700 dark:text-slate-200">
          Cơ quan
          <select className={`${INPUT_CLS} mt-1 font-normal`} value={agency} onChange={(e) => set({ agency: e.target.value })}>
            <option value="">Tất cả</option>
            {agencies.map((a) => <option key={a} value={a}>{a}</option>)}
          </select>
        </label>
      </div>

      <p className="text-[14px] text-slate-500 dark:text-slate-400">{isLoading ? 'Đang tải...' : `${list.length} việc`}</p>

      {!isLoading && list.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 p-6 text-center text-[15px] text-slate-600 dark:border-slate-700 dark:text-slate-300">
          <p>Không có việc nào phù hợp.</p>
          <div className="mt-3 flex flex-wrap justify-center gap-2">
            <Btn onClick={() => onFiltersChange({ quickFilter: 'all', keyword: '', agency: '' })}>Xem tất cả</Btn>
            {onReview && <Btn onClick={onReview}>Duyệt việc mới</Btn>}
          </div>
        </div>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0f172a]">
          <table className="block w-full text-[15px] md:table">
            <thead className="hidden bg-slate-50 text-left text-[13px] text-slate-500 dark:bg-slate-900 dark:text-slate-400 md:table-header-group">
              <tr>
                {['Nhiệm vụ', 'Cơ quan làm', 'Hạn', 'Tình trạng'].map((h) => (
                  <th key={h} scope="col" className="px-4 py-3 font-bold">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="block md:table-row-group">
              {list.map((t) => {
                const status = describeStatus(t, today, rules);
                const due = describeDue(t, today, rules);
                const source = t.source_doc_number || t.source_document?.doc_code;
                return (
                  <tr key={t.id} className="block border-t border-slate-100 p-4 first:border-t-0 dark:border-slate-800 md:table-row md:p-0">
                    <td className="block md:table-cell md:w-[40%] md:px-4 md:py-3">
                      <button type="button" onClick={() => onOpen(t.id)} className="text-left font-semibold text-slate-800 hover:text-red-700 hover:underline dark:text-slate-100">
                        {t.title}
                      </button>
                      <p className="text-[13px] text-slate-500 dark:text-slate-400">{[t.task_code, source].filter(Boolean).join(', ')}</p>
                    </td>
                    <td className="mt-1 block md:mt-0 md:table-cell md:min-w-[170px] md:px-4 md:py-3">
                      {isUnknownAgency(t.lead_agency_name) ? <span className="text-slate-500">Chưa rõ</span> : t.lead_agency_name}
                    </td>
                    <td className="mt-1 block md:mt-0 md:table-cell md:whitespace-nowrap md:px-4 md:py-3">
                      <span className="text-slate-500 md:hidden">Hạn: </span>
                      {isDate(t.due_date) ? fmtDate(t.due_date) : t.task_kind === 'thuong_xuyen' ? 'Thường xuyên' : <span className="text-slate-500">Chưa có hạn</span>}
                      {due && <span className={`block text-[13px] ${TONE_TEXT[getAlert(t, today, rules).tone] || 'text-slate-500'}`}>{due}</span>}
                    </td>
                    <td className="mt-2 block md:mt-0 md:table-cell md:px-4 md:py-3">
                      <StatusTag status={status}>
                        {['late', 'soon', 'ok'].includes(status.key) && t.progress ? `, đã làm ${t.progress}%` : ''}
                      </StatusTag>
                      {t.stop_reason && <p className="mt-1 text-[13px] text-slate-500 dark:text-slate-400">{t.stop_reason}</p>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {children}
    </div>
  );
}
