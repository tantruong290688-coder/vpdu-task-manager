import { useState } from 'react';
import { ArrowLeft } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { getTodayVnStr } from '../../lib/directiveConstants';
import { fmtDate, isDate, isUnknownAgency, lastDayOfMonth, missingFields, workdaysBetween } from '../../lib/directiveRules';
import { approveDirectiveTask, createTaskFromProposal, stopDirectiveTask, undoDirectiveReview } from '../../services/directiveService';
import CompleteTaskDialog from './CompleteTaskDialog';
import ReasonDialog from './ReasonDialog';
import { Btn, Chips, DateField, Dialog, Field } from './DirectiveUi';
import { savedToast } from './directiveToast';
import { INPUT_CLS, PRODUCT_SUGGESTIONS, SKIP_REASONS, errorText } from './directiveStyles';

// Việc còn hạn lên trước, rồi việc hạn đã qua, cuối cùng là việc chưa có hạn
const rank = (t, today) => (!isDate(t.due_date) ? 2 : t.due_date >= today ? 0 : 1);
const sortQueue = (list, today) =>
  [...list].sort(
    (a, b) =>
      rank(a, today) - rank(b, today) ||
      (a.due_date || '').localeCompare(b.due_date || '') ||
      (a.task_code || 'z').localeCompare(b.task_code || 'z')
  );

const dueSuggestions = (today, rules) => {
  const [y, m] = today.split('-').map(Number);
  const nextMonth = lastDayOfMonth(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1);
  const q = Math.ceil(m / 3) * 3;
  let quarter = lastDayOfMonth(y, q);
  if (workdaysBetween(today, quarter, rules) < 15) quarter = q === 12 ? lastDayOfMonth(y + 1, 3) : lastDayOfMonth(y, q + 3);
  return [
    [`Cuối tháng ${Number(nextMonth.slice(5, 7))} (${fmtDate(nextMonth)})`, nextMonth],
    [`Cuối quý (${fmtDate(quarter)})`, quarter],
  ];
};
const capitalize = (s) => s.charAt(0).toUpperCase() + s.slice(1);
// Những điểm đã hiện ngay ở ô nhập thì không nhắc lại
const REPEATED_POINT = /^(sản phẩm|cơ quan chủ trì|chưa thấy văn bản minh chứng|văn bản chưa nêu cơ quan)/i;

function AgencySelect({ value, agencies, onChange }) {
  return (
    <select className={INPUT_CLS} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Chọn cơ quan</option>
      {agencies.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
    </select>
  );
}

const editable = (t) => ({
  lead_agency_id: t.lead_agency_id || '',
  due_date: t.due_date || '',
  required_product: t.required_product || '',
  task_kind: t.task_kind || 'co_han',
  monitor_specialist_id: t.monitor_specialist_id || '',
});

function toFields(form, task, agencies) {
  const agency = agencies.find((a) => a.id === form.lead_agency_id);
  return {
    lead_agency_id: agency?.id || task.lead_agency_id || null,
    lead_agency_name: agency?.name || task.lead_agency_name,
    due_date: form.due_date || null,
    required_product: form.required_product.trim() || null,
    task_kind: form.task_kind,
  };
}

function ReviewCard({ task, agencies, specialists, rules, documents, onApprove, onComplete, onSkip, onLater, onEdit }) {
  const today = getTodayVnStr();
  const [form, setForm] = useState(() => editable(task));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));
  const fields = toFields(form, task, agencies);

  const doc = documents.find((d) => d.id === task.source_document_id);
  const docName = `${task.source_doc_number || doc?.doc_code || 'nhập trực tiếp'}${task.source_doc_date ? ` ngày ${fmtDate(task.source_doc_date)}` : ''}`;
  const url = doc?.storage_url;
  const notes = [
    ...(task.confirm_points || []).filter((p) => !REPEATED_POINT.test(p)).map(capitalize),
    task.suggestion && `Gợi ý: ${task.suggestion}`,
  ].filter(Boolean);
  const wasLate = isDate(task.due_date) && task.due_date < today;
  const recurring = form.task_kind === 'thuong_xuyen';

  const approve = async () => {
    const missing = missingFields({ ...task, ...fields });
    if (missing.length) return setError(`Còn thiếu ${missing.join(', ')}.`);
    setBusy(true);
    setError('');
    try {
      return await onApprove(task, { ...fields, monitor_specialist_id: form.monitor_specialist_id || null });
    } catch (err) {
      setError(errorText(err));
      return setBusy(false);
    }
  };

  const choices = [
    {
      title: 'Giao và theo dõi',
      hint: wasLate ? 'Chưa xong, đưa vào danh sách đôn đốc' : 'Ứng dụng sẽ nhắc khi gần đến hạn',
      onClick: approve,
      primary: !wasLate,
    },
    { title: 'Đã làm xong', hint: 'Có văn bản hoặc kết quả chứng minh', onClick: () => onComplete(task, fields) },
    { title: 'Không cần theo dõi', hint: 'Chỉ để biết, trùng, không thuộc xã', onClick: () => onSkip([task]) },
  ];

  return (
    <div onInputCapture={() => setError('')} className="space-y-5 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-[#0f172a] sm:p-6">
      <div>
        <p className="text-[14px] text-slate-500 dark:text-slate-400">
          Từ{' '}
          {/^https:\/\//.test(url || '') ? (
            <a href={url} target="_blank" rel="noreferrer" className="text-blue-700 underline dark:text-blue-400">{docName}</a>
          ) : (
            docName
          )}
          {doc?.title ? `: ${doc.title}` : ''}
        </p>
        <h1 className="mt-1 text-[20px] font-black leading-snug text-slate-800 dark:text-white">{task.title}</h1>
      </div>

      {task.source_citation && (
        <blockquote className="border-l-4 border-slate-300 pl-4 text-[15px] italic text-slate-700 dark:border-slate-600 dark:text-slate-300">
          “{task.source_citation}”
          {task.source_page_section && <cite className="mt-1 block text-[13px] not-italic text-slate-500">{task.source_page_section}</cite>}
        </blockquote>
      )}

      {notes.length > 0 && (
        <div className="space-y-1 rounded-xl border border-amber-300 bg-amber-50 p-3 text-[14px] text-amber-950 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-100">
          {notes.map((n) => <p key={n}>{n}</p>)}
        </div>
      )}

      <div className="grid gap-4 md:grid-cols-3">
        <Field label="Cơ quan làm" hint={isUnknownAgency(task.lead_agency_name) ? '(văn bản không ghi, cần chọn)' : ''}>
          <AgencySelect value={form.lead_agency_id} agencies={agencies} onChange={(v) => set({ lead_agency_id: v })} />
          {!form.lead_agency_id && !isUnknownAgency(task.lead_agency_name) && (
            <span className="mt-1 block text-[13px] text-slate-500">Văn bản ghi: {task.lead_agency_name}</span>
          )}
        </Field>
        <div>
          <DateField
            label="Hạn"
            hint={!isDate(task.due_date) && !recurring ? '(văn bản không ghi, cần chọn)' : ''}
            value={form.due_date}
            onChange={(v) => set({ due_date: v })}
            note={
              <>
                {isDate(form.due_date) && form.due_date < today ? <b className="text-red-700 dark:text-red-400">, đã qua hạn</b> : ''}
                {recurring && !form.due_date ? 'Việc thường xuyên. Chọn ngày nếu cần nhắc kiểm tra.' : ''}
                {task.due_text ? <span className="block">Văn bản ghi: “{task.due_text}”</span> : ''}
              </>
            }
          />
          {!isDate(task.due_date) && (
            <Chips
              items={[...dueSuggestions(today, rules), [recurring ? 'Bỏ chọn thường xuyên' : 'Việc thường xuyên', 'kind']]}
              onPick={(v) => set(v === 'kind' ? { task_kind: recurring ? 'co_han' : 'thuong_xuyen' } : { due_date: v })}
            />
          )}
        </div>
        <div>
          <Field label="Kết quả phải nộp" hint={task.required_product ? '' : '(văn bản không ghi, cần chọn)'}>
            <input className={INPUT_CLS} value={form.required_product} onChange={(e) => set({ required_product: e.target.value })} placeholder="Ví dụ: Kế hoạch" />
          </Field>
          {!task.required_product && <Chips items={PRODUCT_SUGGESTIONS.map((s) => [s, s])} onPick={(v) => set({ required_product: v })} />}
        </div>
      </div>

      {specialists.length > 0 && (
        <div className="max-w-md">
          <Field label="Chuyên viên Văn phòng theo dõi (có thể để trống)">
            <select className={INPUT_CLS} value={form.monitor_specialist_id} onChange={(e) => set({ monitor_specialist_id: e.target.value })}>
              <option value="">Chưa phân công</option>
              {specialists.map((p) => <option key={p.id} value={p.id}>{p.full_name}</option>)}
            </select>
          </Field>
        </div>
      )}

      <div>
        <h2 className="mb-3 text-[17px] font-black text-slate-800 dark:text-white">Việc này đến đâu rồi?</h2>
        {error && <p role="alert" className="mb-3 font-bold text-red-700 dark:text-red-400">{error}</p>}
        <div className="grid gap-3 sm:grid-cols-3">
          {choices.map((c) => (
            <button
              key={c.title}
              type="button"
              disabled={busy}
              onClick={c.onClick}
              className={`min-h-[76px] rounded-2xl border p-4 text-left transition-colors disabled:opacity-60 ${
                c.primary
                  ? 'border-[#b91c1c] bg-[#b91c1c] text-white hover:bg-[#991b1b]'
                  : 'border-slate-300 bg-white text-slate-800 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100'
              }`}
            >
              <span className="block text-[16px] font-black">{c.title}</span>
              <span className="mt-0.5 block text-[13px] opacity-85">{c.hint}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        {onLater && <Btn kind="quiet" onClick={onLater}>Để sau, xem việc khác</Btn>}
        {!task.proposal && <Btn kind="quiet" onClick={() => onEdit(task)}>Sửa thông tin khác</Btn>}
      </div>
    </div>
  );
}

/** Điền một lần phần còn thiếu, dùng chung cho các việc đã chọn */
function FillMissingDialog({ tasks, agencies, rules, onClose, onSubmit }) {
  const count = (name) => tasks.filter((t) => missingFields(t).includes(name)).length;
  const need = { agency: count('cơ quan làm'), product: count('kết quả phải nộp'), due: count('hạn') };
  const missing = tasks.filter((t) => missingFields(t).length).length;
  const [agencyId, setAgencyId] = useState('');
  const [product, setProduct] = useState('');
  const [due, setDue] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if ((need.agency && !agencyId) || (need.product && !product.trim()) || (need.due && !due)) return setError('Cần điền đủ các ô.');
    setBusy(true);
    const agency = agencies.find((a) => a.id === agencyId);
    try {
      return await onSubmit((t) => {
        const lacks = missingFields(t);
        return {
          ...(lacks.includes('cơ quan làm') ? { lead_agency_id: agency.id, lead_agency_name: agency.name } : {}),
          ...(lacks.includes('kết quả phải nộp') ? { required_product: product.trim() } : {}),
          ...(lacks.includes('hạn') ? { due_date: due } : {}),
        };
      });
    } catch (err) {
      setError(errorText(err));
      return setBusy(false);
    }
  };

  return (
    <Dialog title="Điền thông tin còn thiếu" onClose={onClose} onTouch={() => setError('')}>
      <p>
        Trong {tasks.length} việc đã chọn, {missing} việc còn thiếu thông tin. Nội dung điền dưới đây dùng chung cho các việc còn thiếu, không đổi việc đã có đủ.
      </p>
      {need.agency > 0 && (
        <Field label={`Cơ quan làm (${need.agency} việc)`}>
          <AgencySelect value={agencyId} agencies={agencies} onChange={setAgencyId} />
        </Field>
      )}
      {need.product > 0 && (
        <div>
          <Field label={`Kết quả phải nộp (${need.product} việc)`}>
            <input className={INPUT_CLS} value={product} onChange={(e) => setProduct(e.target.value)} placeholder="Ví dụ: Kế hoạch" />
          </Field>
          <Chips items={PRODUCT_SUGGESTIONS.map((s) => [s, s])} onPick={setProduct} />
        </div>
      )}
      {need.due > 0 && (
        <div>
          <DateField label={`Hạn (${need.due} việc)`} value={due} onChange={setDue} />
          <Chips items={dueSuggestions(getTodayVnStr(), rules)} onPick={setDue} />
        </div>
      )}
      {error && <p role="alert" className="font-bold text-red-700 dark:text-red-400">{error}</p>}
      <Btn kind="primary" big disabled={busy} onClick={save}>{busy ? 'Đang lưu...' : `Giao và theo dõi ${tasks.length} việc`}</Btn>
    </Dialog>
  );
}

function ReviewList({ queue, documents, selected, onSelect, onOpen }) {
  const today = getTodayVnStr();
  const groups = new Map();
  for (const t of queue) {
    const key = t.source_document_id || t.source_doc_number || '';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  }
  return (
    <div className="space-y-4">
      <p className="text-[15px] text-slate-600 dark:text-slate-300">Đánh dấu nhiều việc để quyết định một lần, hoặc bấm tên việc để xem riêng.</p>
      {[...groups].map(([key, group]) => {
        const doc = documents.find((d) => d.id === key);
        return (
          <div key={key || 'direct'} className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-[#0f172a]">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <h3 className="text-[16px] font-extrabold text-slate-800 dark:text-white">{group[0].source_doc_number || doc?.doc_code || 'Nhập trực tiếp'}</h3>
                {doc && <p className="text-[14px] text-slate-500 dark:text-slate-400">{doc.title}</p>}
              </div>
              <label className="flex min-h-[40px] cursor-pointer items-center gap-2 text-[14px] font-bold">
                <input
                  type="checkbox"
                  className="h-5 w-5 accent-red-700"
                  checked={group.every((t) => selected.has(t.id))}
                  onChange={(e) => onSelect(group.map((t) => t.id), e.target.checked)}
                />
                Chọn cả {group.length}
              </label>
            </div>
            {group.map((t) => (
              <div key={t.id} className="mt-2 flex items-start gap-3 border-t border-slate-100 pt-3 dark:border-slate-800">
                <input
                  type="checkbox"
                  aria-label={`Chọn: ${t.title}`}
                  className="mt-0.5 h-5 w-5 shrink-0 accent-red-700"
                  checked={selected.has(t.id)}
                  onChange={(e) => onSelect([t.id], e.target.checked)}
                />
                <div className="min-w-0">
                  <button type="button" onClick={() => onOpen(t.id)} className="text-left text-[15px] font-semibold text-slate-800 hover:text-red-700 hover:underline dark:text-slate-100">
                    {t.title}
                  </button>
                  <p className="text-[14px] text-slate-500 dark:text-slate-400">
                    {[
                      isUnknownAgency(t.lead_agency_name) ? 'Chưa rõ cơ quan' : t.lead_agency_name,
                      isDate(t.due_date)
                        ? `hạn ${fmtDate(t.due_date)}${t.due_date < today ? ' (đã qua)' : ''}`
                        : t.task_kind === 'thuong_xuyen' ? 'thường xuyên' : 'chưa có hạn',
                      !t.required_product && 'chưa rõ kết quả phải nộp',
                    ].filter(Boolean).join(', ')}
                  </p>
                </div>
              </div>
            ))}
          </div>
        );
      })}
    </div>
  );
}

export default function DirectiveReviewTab({ initialTaskId = '', pendingTasks, draftTasks, agencies, profiles, documents, rules, onChanged, onEdit, onBack }) {
  const { profile } = useAuth();
  const today = getTodayVnStr();
  const queue = sortQueue([...pendingTasks, ...draftTasks], today);
  const activeAgencies = agencies.filter((a) => a.is_active !== false);
  const specialists = profiles.filter((p) => ['specialist', 'staff', 'manager'].includes(p.role));

  const [mode, setMode] = useState('one');
  const [currentId, setCurrentId] = useState(initialTaskId);
  const [later, setLater] = useState(() => new Set());
  const [selected, setSelected] = useState(() => new Set());
  const [dialog, setDialog] = useState(null);
  const [busy, setBusy] = useState(false);

  if (!queue.length) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center dark:border-slate-800 dark:bg-[#0f172a]">
        <h2 className="text-[20px] font-black text-slate-800 dark:text-white">Đã duyệt hết việc mới</h2>
        <Btn kind="primary" className="mt-4" onClick={onBack}>Về Việc cần làm</Btn>
      </div>
    );
  }

  const fresh = queue.filter((t) => !later.has(t.id));
  const current = queue.find((t) => t.id === currentId) || fresh[0] || queue[0];
  const chosen = queue.filter((t) => selected.has(t.id));

  // Đề xuất do AI bóc tách được lưu thành nhiệm vụ ngay trước khi quyết định
  const persist = (t) => {
    if (!t.proposal) return Promise.resolve(t);
    // eslint-disable-next-line no-unused-vars
    const { id, proposal, ...draft } = t;
    return createTaskFromProposal({ proposal, draft, profile });
  };
  const finish = () => {
    setDialog(null);
    setCurrentId('');
    setSelected(new Set());
    onChanged();
    window.scrollTo(0, 0);
  };
  const undo = (rows) => async () => {
    try {
      for (const row of rows) await undoDirectiveReview(row);
      savedToast('Đã hoàn tác.');
    } catch (err) {
      savedToast(errorText(err));
    }
    onChanged();
  };

  const runAll = async (tasks, action, message) => {
    const rows = [];
    try {
      for (const t of tasks) {
        const row = await persist(t);
        await action(row, t);
        rows.push(row);
      }
    } catch (err) {
      onChanged();
      if (rows.length) throw new Error(`Đã lưu ${rows.length} trên ${tasks.length} việc. ${errorText(err)}`, { cause: err });
      throw err;
    }
    finish();
    savedToast(message, undo(rows));
  };

  const approveOne = (task, fields) =>
    runAll([task], (row) => approveDirectiveTask({ task: row, fields, profile }), `Đã giao ${fields.lead_agency_name}.`);

  const approveMany = (tasks, extra = () => ({})) =>
    runAll(
      tasks,
      (row, t) =>
        approveDirectiveTask({
          task: row,
          fields: {
            lead_agency_id: t.lead_agency_id || null,
            lead_agency_name: t.lead_agency_name,
            due_date: t.due_date || null,
            required_product: t.required_product || null,
            ...extra(t),
          },
          profile,
        }),
      `Đã giao ${tasks.length} việc.`
    );

  const startApproveMany = async () => {
    if (chosen.some((t) => missingFields(t).length)) return setDialog({ type: 'fill', tasks: chosen });
    setBusy(true);
    try {
      await approveMany(chosen);
    } catch (err) {
      setDialog({ type: 'error', text: errorText(err) });
    }
    return setBusy(false);
  };

  const select = (ids, on) =>
    setSelected((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => (on ? next.add(id) : next.delete(id)));
      return next;
    });

  return (
    <div className="space-y-4">
      <Btn kind="quiet" onClick={onBack}><ArrowLeft size={17} /> Về Việc cần làm</Btn>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-[20px] font-black text-slate-800 dark:text-white">Duyệt việc mới: còn {queue.length} việc</h2>
        <Btn onClick={() => setMode(mode === 'one' ? 'list' : 'one')}>{mode === 'one' ? 'Xem cả danh sách' : 'Duyệt từng việc'}</Btn>
      </div>

      {mode === 'one' ? (
        <ReviewCard
          key={`${current.id}-${current.updated_at || ''}`}
          task={current}
          agencies={activeAgencies}
          specialists={specialists}
          rules={rules}
          documents={documents}
          onApprove={approveOne}
          onComplete={(task, fields) => setDialog({ type: 'complete', task, fields })}
          onSkip={(tasks) => setDialog({ type: 'skip', tasks })}
          onLater={
            queue.length > 1
              ? () => {
                  setLater((prev) => (fresh.length <= 1 ? new Set([current.id]) : new Set(prev).add(current.id)));
                  setCurrentId('');
                  window.scrollTo(0, 0);
                }
              : null
          }
          onEdit={onEdit}
        />
      ) : (
        <>
          <ReviewList
            queue={queue}
            documents={documents}
            selected={selected}
            onSelect={select}
            onOpen={(id) => {
              setCurrentId(id);
              setMode('one');
              window.scrollTo(0, 0);
            }}
          />
          {chosen.length > 0 && (
            <div className="sticky bottom-20 z-10 flex flex-wrap items-center gap-2 rounded-2xl border border-slate-300 bg-white p-3 shadow-lg dark:border-slate-700 dark:bg-slate-900 lg:bottom-4">
              <b className="mr-2 text-[15px]">Đã chọn {chosen.length} việc</b>
              <Btn kind="primary" disabled={busy} onClick={startApproveMany}>{busy ? 'Đang lưu...' : 'Giao và theo dõi'}</Btn>
              <Btn disabled={busy} onClick={() => setDialog({ type: 'skip', tasks: chosen })}>Không cần theo dõi</Btn>
              <Btn kind="quiet" onClick={() => setSelected(new Set())}>Bỏ chọn</Btn>
            </div>
          )}
        </>
      )}

      {dialog?.type === 'complete' && (
        <CompleteTaskDialog
          task={dialog.task}
          fields={dialog.fields}
          agencies={activeAgencies}
          prepare={() => persist(dialog.task)}
          onClose={() => setDialog(null)}
          onDone={(message) => {
            finish();
            savedToast(message);
          }}
        />
      )}
      {dialog?.type === 'skip' && (
        <ReasonDialog
          title="Không cần theo dõi"
          subject={dialog.tasks.length === 1 ? dialog.tasks[0].title : `${dialog.tasks.length} việc đã chọn`}
          suggestions={SKIP_REASONS}
          confirmLabel="Không theo dõi"
          onClose={() => setDialog(null)}
          onConfirm={(reason) =>
            runAll(dialog.tasks, (row) => stopDirectiveTask({ task: row, reason, profile }), 'Đã bỏ khỏi danh sách theo dõi.')
          }
          onComplete={dialog.tasks.length === 1 ? () => setDialog({ type: 'complete', task: dialog.tasks[0], fields: {} }) : undefined}
        />
      )}
      {dialog?.type === 'fill' && (
        <FillMissingDialog tasks={dialog.tasks} agencies={activeAgencies} rules={rules} onClose={() => setDialog(null)} onSubmit={(extra) => approveMany(dialog.tasks, extra)} />
      )}
      {dialog?.type === 'error' && (
        <Dialog title="Chưa lưu được" onClose={() => setDialog(null)}>
          <p>{dialog.text}</p>
          <Btn onClick={() => setDialog(null)}>Đóng</Btn>
        </Dialog>
      )}
    </div>
  );
}
