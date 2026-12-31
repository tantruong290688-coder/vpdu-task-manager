import { useMemo, useState } from 'react';
import { AlertTriangle, CheckCheck, CheckCircle2, ChevronDown, ChevronUp, FileCheck2, Loader2, X } from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/AuthContext';
import { PROPOSAL_TYPE_LABELS, fmtDateVn } from '../../lib/directiveConstants';
import { confirmAiProposal, rejectAiProposal } from '../../services/directiveService';

const GRID = 'lg:grid lg:grid-cols-[130px_minmax(0,1fr)_210px_170px_140px_124px] lg:gap-3';
const FIELD =
  'w-full px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800 border text-[13px] text-slate-800 dark:text-slate-100';
const DATED = ['create_task', 'amend_task', 'extend_deadline'];
const isOpenTask = (t) =>
  !t.tracking_closed && !['completed_verified', 'closed', 'cancelled', 'replaced'].includes(t.business_status);

/** Dòng chưa đủ điều kiện duyệt hàng loạt: thiếu cơ quan, hoặc chưa rõ hoàn thành việc nào. */
function missingInfo(prop, data) {
  if (prop.proposal_type === 'create_task' && !data.lead_agency_name) return 'Chọn cơ quan tham mưu';
  if (prop.proposal_type === 'attach_report' && !prop.target_directive_task_id && !data.target_directive_task_id) {
    return 'Chọn việc đã hoàn thành';
  }
  return '';
}

function SuggestTag() {
  return <span className="text-[11.5px] font-medium text-amber-700 dark:text-amber-300">Đề xuất, văn bản không ghi</span>;
}

export default function DirectiveProposalReview({ proposals = [], agencies = [], tasks = [], onChanged }) {
  const { profile } = useAuth();
  const [drafts, setDrafts] = useState({});
  const [busyId, setBusyId] = useState(null);
  const [openId, setOpenId] = useState(null);
  const [showInfo, setShowInfo] = useState(false);

  const work = useMemo(
    () =>
      proposals
        .filter((p) => p.proposal_type !== 'informational')
        .sort((a, b) => String(a.proposed_data?.due_date || '9').localeCompare(String(b.proposed_data?.due_date || '9'))),
    [proposals]
  );
  const infos = useMemo(() => proposals.filter((p) => p.proposal_type === 'informational'), [proposals]);
  const openTasks = useMemo(() => tasks.filter(isOpenTask), [tasks]);
  if (proposals.length === 0) return null;

  const dataOf = (p) => ({ ...(p.proposed_data || {}), ...(drafts[p.id] || {}) });
  const setDraft = (id, patch) => setDrafts((prev) => ({ ...prev, [id]: { ...(prev[id] || {}), ...patch } }));
  const ready = work.filter((p) => !missingInfo(p, dataOf(p)));

  const handleConfirm = async (prop) => {
    setBusyId(prop.id);
    try {
      const res = await confirmAiProposal({ proposal: prop, editedData: dataOf(prop), profile });
      if (res.warning) toast.error(res.warning, { duration: 8000 });
      else toast.success(res.completed ? 'Đã ghi nhận cơ quan tham mưu hoàn thành' : 'Đã cập nhật vào Sổ theo dõi');
      onChanged?.();
    } catch (err) {
      toast.error(err.message, { duration: 7000 });
    } finally {
      setBusyId(null);
    }
  };

  const handleMany = async (list, doneText) => {
    setBusyId('all');
    let ok = 0;
    let firstError = '';
    // Lập việc trước, ghi nhận hoàn thành sau để văn bản đã ban hành tìm được việc tương ứng
    const ordered = [...list].sort((a, b) => (b.proposal_type === 'create_task') - (a.proposal_type === 'create_task'));
    for (const p of ordered) {
      try {
        const res = await confirmAiProposal({ proposal: p, editedData: dataOf(p), profile });
        ok++;
        if (res.warning) firstError ||= res.warning;
      } catch (err) {
        firstError ||= err.message;
      }
    }
    setBusyId(null);
    if (ok > 0) toast.success(`${doneText} ${ok}/${list.length}`);
    if (firstError) toast.error(firstError, { duration: 8000 });
    onChanged?.();
  };

  const handleReject = async (prop) => {
    setBusyId(prop.id);
    try {
      await rejectAiProposal({ proposalId: prop.id, profile });
      toast.success('Đã bỏ đề xuất');
      onChanged?.();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="bg-white dark:bg-[#0f172a] rounded-xl border border-amber-300/80 dark:border-amber-800/60 shadow-sm overflow-hidden">
      <div className="px-4 py-3 bg-amber-50/70 dark:bg-amber-950/25 border-b border-amber-200/80 dark:border-amber-800/50 flex flex-wrap items-center justify-between gap-2.5">
        <h3 className="text-[14.5px] font-bold text-slate-800 dark:text-amber-100 flex items-center gap-2">
          <AlertTriangle size={16} className="text-amber-600 shrink-0" />
          Chờ Văn phòng duyệt ({work.length} việc)
        </h3>
        {ready.length >= 2 && (
          <button
            type="button"
            disabled={Boolean(busyId)}
            onClick={() => handleMany(ready, 'Đã duyệt')}
            className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[12.5px] font-semibold flex items-center gap-1.5 whitespace-nowrap disabled:opacity-60"
          >
            {busyId === 'all' ? <Loader2 size={14} className="animate-spin" /> : <CheckCheck size={15} />}
            Duyệt {ready.length} việc đủ thông tin
          </button>
        )}
      </div>

      {work.length > 0 && (
        <div className={`hidden ${GRID} px-4 py-2 bg-slate-100/95 dark:bg-slate-800 text-[12.5px] font-semibold text-slate-700 dark:text-slate-200`}>
          <span>Văn bản cấp trên</span>
          <span>Việc tham mưu Ban Thường vụ</span>
          <span>Cơ quan tham mưu</span>
          <span>Thời hạn</span>
          <span>Đã ban hành</span>
          <span className="text-center">Thao tác</span>
        </div>
      )}

      <div className="divide-y divide-slate-200 dark:divide-slate-700">
        {work.map((prop) => {
          const data = dataOf(prop);
          const isNew = prop.proposal_type === 'create_task';
          const isDone = prop.proposal_type === 'attach_report' && data.is_final_product === true;
          const target = prop.target_task;
          const product = isDone ? prop.document : data.product_document;
          const missing = missingInfo(prop, data);
          const busy = busyId === prop.id || busyId === 'all';
          const showAgencies = isNew || prop.proposal_type === 'amend_task';
          const agencyName = data.lead_agency_name || '';
          const isOpen = openId === prop.id;

          return (
            <div key={prop.id} className={`px-4 py-3 space-y-2 lg:space-y-0 ${GRID} lg:items-start`}>
              <div className="text-[13px]">
                <p className="font-semibold text-[#b91c1c] dark:text-red-400">
                  {(isDone && (target?.source_doc_number || 'Chưa rõ')) || data.source_doc_number || prop.document?.doc_code || prop.document?.title}
                </p>
                {!isDone && (
                  <p className="text-[12px] text-slate-500 tabular-nums">
                    {fmtDateVn(data.source_doc_number ? data.source_doc_date : prop.document?.issued_date)}
                  </p>
                )}
              </div>

              <div className="min-w-0">
                {!isNew && !isDone && (
                  <p className="text-[12px] font-medium text-blue-700 dark:text-blue-300">
                    {PROPOSAL_TYPE_LABELS[prop.proposal_type] || prop.proposal_type}
                  </p>
                )}
                {prop.proposal_type === 'attach_report' && !prop.target_directive_task_id ? (
                  <select
                    className={`${FIELD} border-amber-400`}
                    value={data.target_directive_task_id || ''}
                    onChange={(e) => setDraft(prop.id, { target_directive_task_id: e.target.value })}
                    aria-label="Việc đã hoàn thành"
                  >
                    <option value="">Chọn việc mà văn bản này hoàn thành</option>
                    {openTasks.map((t) => (
                      <option key={t.id} value={t.id}>{`${t.source_doc_number || t.task_code}: ${t.title}`}</option>
                    ))}
                  </select>
                ) : (
                  <p className="text-[14px] font-medium text-slate-900 dark:text-slate-100 leading-snug">
                    {(isNew ? data.title : target?.title || data.title) || 'Đề xuất cập nhật'}
                  </p>
                )}
                <button
                  type="button"
                  onClick={() => setOpenId(isOpen ? null : prop.id)}
                  className="mt-1 text-[12px] font-medium text-blue-600 dark:text-blue-400 hover:underline inline-flex items-center gap-0.5"
                >
                  Căn cứ {isOpen ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                </button>
                {isOpen && (
                  <div className="mt-1 space-y-1 text-[12.5px] leading-relaxed text-slate-600 dark:text-slate-400">
                    {prop.citation_quote && (
                      <p className="border-l-2 border-slate-300 dark:border-slate-600 pl-2.5">
                        “{prop.citation_quote}”{prop.citation_location ? ` (${prop.citation_location})` : ''}
                      </p>
                    )}
                    {data.clarification_note && <p className="text-amber-800 dark:text-amber-300">Lưu ý: {data.clarification_note}</p>}
                    <p className="text-slate-400">
                      {/^claude/i.test(prop.document?.ai_model || '') ? 'Claude' : 'Gemini'} phân tích
                      {prop.document?.doc_code ? ` ${prop.document.doc_code}` : ''}
                    </p>
                  </div>
                )}
              </div>

              <div className="text-[13px]">
                {showAgencies ? (
                  <>
                    <select
                      className={`${FIELD} ${agencyName || !isNew ? 'border-slate-200 dark:border-slate-700' : 'border-amber-400'}`}
                      value={agencyName}
                      onChange={(e) => setDraft(prop.id, { lead_agency_name: e.target.value })}
                      aria-label="Cơ quan tham mưu"
                    >
                      <option value="">{isNew ? 'Chọn cơ quan' : 'Giữ nguyên'}</option>
                      {agencyName && !agencies.some((a) => a.name === agencyName) && <option value={agencyName}>{agencyName}</option>}
                      {agencies.map((a) => <option key={a.id} value={a.name}>{a.name}</option>)}
                    </select>
                    {isNew && agencyName && data.lead_agency_basis === 'de_xuat' && <SuggestTag />}
                  </>
                ) : (
                  <span>{target?.lead_agency_name || agencyName || '—'}</span>
                )}
              </div>

              <div className="text-[13px]">
                {DATED.includes(prop.proposal_type) ? (
                  <>
                    <input
                      type="date"
                      className={`${FIELD} border-slate-200 dark:border-slate-700`}
                      value={data.due_date || ''}
                      onChange={(e) => setDraft(prop.id, { due_date: e.target.value })}
                      aria-label="Thời hạn"
                    />
                    {isNew && data.due_basis === 'de_xuat' ? (
                      <SuggestTag />
                    ) : (
                      data.deadline_text && <span className="text-[11.5px] text-slate-500">Văn bản ghi: {data.deadline_text}</span>
                    )}
                  </>
                ) : (
                  <span className="tabular-nums">{fmtDateVn(target?.due_date)}</span>
                )}
              </div>

              <div className="text-[13px]">
                {product?.doc_code ? (
                  <span className="inline-flex items-start gap-1 font-semibold text-emerald-700 dark:text-emerald-300">
                    <FileCheck2 size={14} className="shrink-0 mt-0.5" />
                    <span>
                      {product.doc_code}
                      <span className="block text-[12px] font-normal text-slate-500 tabular-nums">{fmtDateVn(product.issued_date)}</span>
                    </span>
                  </span>
                ) : (
                  <span className="text-slate-400">Chưa ban hành</span>
                )}
              </div>

              <div className="flex lg:justify-center items-center gap-1">
                <button
                  type="button"
                  disabled={busy || Boolean(missing)}
                  title={missing || undefined}
                  onClick={() => handleConfirm(prop)}
                  className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[12.5px] font-semibold flex items-center gap-1 whitespace-nowrap disabled:opacity-45"
                >
                  {busyId === prop.id ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle2 size={14} />}
                  {product?.doc_code ? 'Ghi nhận' : 'Duyệt'}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleReject(prop)}
                  className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50"
                  title="Bỏ đề xuất này"
                  aria-label="Bỏ đề xuất này"
                >
                  <X size={16} />
                </button>
              </div>
            </div>
          );
        })}
      </div>

      {infos.length > 0 && (
        <div className="px-4 py-2.5 border-t border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/40 text-[12.5px]">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setShowInfo((v) => !v)}
              className="font-medium text-slate-600 dark:text-slate-300 inline-flex items-center gap-1 hover:underline"
            >
              {infos.length} văn bản không phát sinh việc tham mưu riêng {showInfo ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
            </button>
            <button
              type="button"
              disabled={Boolean(busyId)}
              onClick={() => handleMany(infos, 'Đã xem')}
              className="px-3 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 disabled:opacity-60"
            >
              Đã xem tất cả
            </button>
          </div>
          {showInfo && (
            <ul className="mt-2 space-y-1.5 text-slate-600 dark:text-slate-400">
              {infos.map((p) => (
                <li key={p.id}>
                  <strong className="text-slate-700 dark:text-slate-200">{p.document?.doc_code || p.document?.title}</strong>:{' '}
                  {p.rationale || p.proposed_data?.title}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
