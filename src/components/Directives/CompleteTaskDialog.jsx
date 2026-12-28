import { useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { canApproveDirectives } from '../../lib/permissions';
import { getTodayVnStr } from '../../lib/directiveConstants';
import { fmtDate, isDate, isRunning, isUnknownAgency, isWaitingReview } from '../../lib/directiveRules';
import { completeDirectiveTask, returnDirectiveResult, submitDirectiveResult } from '../../services/directiveService';
import { Btn, Chips, DateField, Dialog, Field, Fold } from './DirectiveUi';
import { DELAY_REASONS, INPUT_CLS, errorText } from './directiveStyles';

const LAST_CONFIRMER = 'directive_last_confirmer';
const readLastConfirmer = () => {
  try {
    return localStorage.getItem(LAST_CONFIRMER) || '';
  } catch {
    return '';
  }
};
const saveLastConfirmer = (name) => {
  try {
    localStorage.setItem(LAST_CONFIRMER, name);
  } catch {
    // Trình duyệt chặn lưu trữ thì lần sau nhập lại
  }
};

/**
 * Biểu mẫu duy nhất cho mọi trường hợp hoàn thành: bắt buộc có minh chứng, ngày xong, người xác nhận,
 * và lý do chậm nếu trễ hạn.
 */
export default function CompleteTaskDialog({ task, fields = {}, agencies = [], prepare, onClose, onDone }) {
  const { profile } = useAuth();
  const canApprove = canApproveDirectives(profile);
  const today = getTodayVnStr();
  const evidences = task.directive_evidences || [];
  const waiting = isWaitingReview(task);
  const running = isRunning(task);
  const recurring = task.task_kind === 'thuong_xuyen' && (running || waiting);
  const needAgency = isUnknownAgency(fields.lead_agency_name || task.lead_agency_name);
  const pastDue = isDate(task.due_date) && task.due_date < today;

  const [title, setTitle] = useState('');
  const [link, setLink] = useState('');
  const [file, setFile] = useState(null);
  const [doneOn, setDoneOn] = useState(task.submitted_on || (running && !pastDue ? today : ''));
  const [confirmer, setConfirmer] = useState(() => readLastConfirmer() || (canApprove ? profile?.full_name || '' : ''));
  const [delayReason, setDelayReason] = useState(task.delay_reason || '');
  const [delayKind, setDelayKind] = useState(task.delay_kind || '');
  const [nextCheck, setNextCheck] = useState('');
  const [agencyId, setAgencyId] = useState('');
  const [returnReason, setReturnReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const due = fields.due_date || task.due_date;
  const isLate = isDate(due) && isDate(doneOn) && doneOn > due;

  const validate = (final) => {
    const missing = [
      needAgency && !agencyId && 'cơ quan làm',
      !evidences.length && !title.trim() && !file && 'tên văn bản hoặc kết quả',
      !doneOn && 'ngày xong',
      final && !confirmer.trim() && 'người xác nhận',
      final && isLate && !delayReason.trim() && 'lý do chậm',
    ].filter(Boolean);
    if (missing.length) return `Còn thiếu ${missing.join(', ')}.`;
    if (doneOn > today) return 'Ngày xong không được sau hôm nay.';
    if (link && !/^https:\/\//.test(link)) return 'Liên kết phải bắt đầu bằng https://';
    if (final && nextCheck && nextCheck <= today) return 'Ngày kiểm tra lại phải sau hôm nay.';
    return '';
  };

  const run = async (action, message) => {
    setBusy(true);
    setError('');
    try {
      const row = prepare ? await prepare() : task;
      await action(row);
      onDone(message);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  const submit = (final) => {
    const problem = validate(final);
    if (problem) return setError(problem);
    const agency = agencies.find((a) => a.id === agencyId);
    const extra = { ...fields, ...(agency ? { lead_agency_id: agency.id, lead_agency_name: agency.name } : {}) };
    const evidence = { title: title.trim() || file?.name || '', link: link.trim(), file, date: doneOn };
    if (!final) {
      return run(
        (row) => submitDirectiveResult({ task: row, evidence, submittedOn: doneOn, fields: extra, profile }),
        'Đã lưu, chờ xác nhận.'
      );
    }
    saveLastConfirmer(confirmer.trim());
    return run(
      (row) =>
        completeDirectiveTask({
          task: row,
          evidence,
          submittedOn: doneOn,
          confirmer,
          delayReason: isLate ? delayReason.trim() : '',
          delayKind: isLate ? delayKind : '',
          nextCheckDate: recurring ? nextCheck : '',
          fields: extra,
          profile,
        }),
      recurring && nextCheck ? `Đã xác nhận, kiểm tra lại ngày ${fmtDate(nextCheck)}.` : 'Đã ghi nhận hoàn thành.'
    );
  };

  const sendBack = () => {
    if (!returnReason.trim()) return setError('Cần ghi lý do trả lại.');
    return run((row) => returnDirectiveResult({ task: row, reason: returnReason, profile }), 'Đã trả lại để bổ sung.');
  };

  return (
    <Dialog title={waiting ? 'Kiểm tra, xác nhận' : 'Ghi nhận đã xong'} onClose={onClose} onTouch={() => setError('')}>
      <div>
        <p className="font-bold">{task.title}</p>
        <p className="text-slate-500 dark:text-slate-400">
          {needAgency ? 'Chưa rõ cơ quan làm' : fields.lead_agency_name || task.lead_agency_name}
          {isDate(due) ? `, hạn ${fmtDate(due)}` : ''}
        </p>
      </div>

      {needAgency && (
        <Field label="Cơ quan làm">
          <select className={INPUT_CLS} value={agencyId} onChange={(e) => setAgencyId(e.target.value)}>
            <option value="">Chọn cơ quan</option>
            {agencies.map((a) => (
              <option key={a.id} value={a.id}>{a.name}</option>
            ))}
          </select>
        </Field>
      )}

      {evidences.length > 0 && (
        <div>
          <p className="font-bold">Văn bản, kết quả đã nộp</p>
          <ul className="mt-1 list-disc space-y-1 pl-5">
            {evidences.map((e) => (
              <li key={e.id}>
                {/^https:\/\//.test(e.storage_url || '') ? (
                  <a className="text-blue-700 underline dark:text-blue-400" href={e.storage_url} target="_blank" rel="noreferrer">{e.title}</a>
                ) : (
                  e.title
                )}
                {e.evidence_date && <span className="text-slate-500"> ({fmtDate(e.evidence_date)})</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      {evidences.length === 0 && (
        <div>
          <Field label="Văn bản hoặc kết quả chứng minh">
            <input
              className={INPUT_CLS}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Ví dụ: Kế hoạch số ... ngày ..."
            />
          </Field>
          {(fields.required_product || task.required_product) && !title && (
            <Chips items={[[fields.required_product || task.required_product, fields.required_product || task.required_product]]} onPick={setTitle} />
          )}
        </div>
      )}

      <div>
        <DateField label={waiting ? 'Ngày nộp' : 'Xong ngày nào?'} value={doneOn} onChange={setDoneOn} />
        {!doneOn && <Chips items={[['Hôm nay', today]]} onPick={setDoneOn} />}
      </div>

      {isLate && canApprove && (
        <div className="space-y-3 rounded-xl border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/30">
          <Field label="Lý do chậm">
            <input className={INPUT_CLS} value={delayReason} onChange={(e) => setDelayReason(e.target.value)} />
          </Field>
          <Chips items={DELAY_REASONS.map((r) => [r, r])} onPick={setDelayReason} />
          <Field label="Loại lý do (có thể để trống)">
            <select className={INPUT_CLS} value={delayKind} onChange={(e) => setDelayKind(e.target.value)}>
              <option value="">Chưa phân loại</option>
              <option value="Khách quan">Khách quan</option>
              <option value="Chủ quan">Chủ quan</option>
            </select>
          </Field>
        </div>
      )}

      {canApprove && (
        <Field label="Người xác nhận">
          <input className={INPUT_CLS} value={confirmer} onChange={(e) => setConfirmer(e.target.value)} />
        </Field>
      )}

      {canApprove && recurring && (
        <DateField label="Kiểm tra lại vào ngày (để trống nếu thôi theo dõi)" value={nextCheck} onChange={setNextCheck} />
      )}

      {evidences.length === 0 && (
        <Fold title="Đính kèm tệp hoặc liên kết Drive (không bắt buộc)">
          <div className="space-y-3">
            <Field label="Tệp trên máy">
              <input type="file" className="text-[14px]" onChange={(e) => setFile(e.target.files?.[0] || null)} />
            </Field>
            <Field label="Liên kết">
              <input type="url" className={INPUT_CLS} value={link} onChange={(e) => setLink(e.target.value)} placeholder="https://" />
            </Field>
            <p className="text-[13px] text-slate-500">Không đưa văn bản có độ mật lên ứng dụng.</p>
          </div>
        </Fold>
      )}

      {error && <p role="alert" className="font-bold text-red-700 dark:text-red-400">{error}</p>}

      <div className="flex flex-wrap gap-2">
        {canApprove && (
          <Btn kind="primary" big disabled={busy} onClick={() => submit(true)}>
            {busy ? 'Đang lưu...' : 'Xác nhận đã xong'}
          </Btn>
        )}
        {!waiting && (
          <Btn big kind={canApprove ? 'plain' : 'primary'} disabled={busy} onClick={() => submit(false)}>
            {canApprove ? 'Mới nộp, xác nhận sau' : 'Gửi kết quả, chờ xác nhận'}
          </Btn>
        )}
      </div>
      {!canApprove && waiting && <p className="text-slate-500">Lãnh đạo Văn phòng sẽ kiểm tra và xác nhận.</p>}

      {waiting && canApprove && (
        <Fold title="Chưa đạt, trả lại để bổ sung">
          <div className="space-y-3">
            <Field label="Lý do trả lại">
              <input className={INPUT_CLS} value={returnReason} onChange={(e) => setReturnReason(e.target.value)} />
            </Field>
            <Btn disabled={busy} onClick={sendBack}>Trả lại</Btn>
          </div>
        </Fold>
      )}
    </Dialog>
  );
}
