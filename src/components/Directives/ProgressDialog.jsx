import { useState } from 'react';
import { useAuth } from '../../context/AuthContext';
import { getTodayVnStr } from '../../lib/directiveConstants';
import { fmtDate, getAlert, isDate } from '../../lib/directiveRules';
import { saveDirectiveProgress } from '../../services/directiveService';
import { Btn, Chips, DateField, Dialog, Field, Fold } from './DirectiveUi';
import { DELAY_REASONS, INPUT_CLS, errorText } from './directiveStyles';

const STEPS = [
  [0, 'Chưa làm'],
  [25, 'Mới bắt đầu'],
  [50, 'Được một nửa'],
  [75, 'Gần xong'],
];
const nearestStep = (n) => [...STEPS].reverse().find(([v]) => (n || 0) >= v)[0];

export default function ProgressDialog({ task, rules, onClose, onDone, onComplete }) {
  const { profile } = useAuth();
  const today = getTodayVnStr();
  const isLate = getAlert(task, today, rules).tone === 'late';
  const [step, setStep] = useState(nearestStep(task.progress));
  const [note, setNote] = useState('');
  const [delayReason, setDelayReason] = useState(task.delay_reason || '');
  const [reportDate, setReportDate] = useState(today);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (step === nearestStep(task.progress) && !note.trim() && delayReason === (task.delay_reason || '')) {
      return setError('Chưa có gì thay đổi để lưu.');
    }
    setBusy(true);
    setError('');
    try {
      await saveDirectiveProgress({
        task,
        progress: step === nearestStep(task.progress) ? task.progress || 0 : step,
        note: note.trim(),
        delayReason: isLate ? delayReason.trim() : undefined,
        reportDate: reportDate || today,
        profile,
      });
      return onDone('Đã lưu tiến độ.');
    } catch (err) {
      setError(errorText(err));
      return setBusy(false);
    }
  };

  return (
    <Dialog title="Cập nhật tiến độ" onClose={onClose} onTouch={() => setError('')}>
      <div>
        <p className="font-bold">{task.title}</p>
        <p className="text-slate-500 dark:text-slate-400">
          {task.lead_agency_name}
          {isDate(task.due_date) ? `, hạn ${fmtDate(task.due_date)}` : ''}
        </p>
      </div>
      <fieldset>
        <legend className="mb-1.5 text-[14px] font-bold">Đã làm đến đâu?</legend>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
          {STEPS.map(([value, label]) => (
            <label
              key={value}
              className={`flex min-h-[58px] cursor-pointer flex-col items-center justify-center rounded-xl border text-center has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-red-500 ${
                step === value
                  ? 'border-red-700 bg-red-50 font-bold text-red-800 dark:bg-red-950/40 dark:text-red-200'
                  : 'border-slate-300 dark:border-slate-700'
              }`}
            >
              <input type="radio" name="progress-step" className="sr-only" checked={step === value} onChange={() => setStep(value)} />
              <span className="text-[14px]">{label}</span>
              <span className="text-[13px] opacity-70">{value}%</span>
            </label>
          ))}
        </div>
      </fieldset>
      <Field label="Cơ quan báo thế nào? (có thể để trống)">
        <textarea rows={3} className={INPUT_CLS} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Kết quả, vướng mắc" />
      </Field>
      {isLate && (
        <div>
          <Field label="Lý do chậm (đưa vào báo cáo, có thể để trống)">
            <input className={INPUT_CLS} value={delayReason} onChange={(e) => setDelayReason(e.target.value)} />
          </Field>
          <Chips items={DELAY_REASONS.slice(0, 3).map((r) => [r, r])} onPick={setDelayReason} />
        </div>
      )}
      <Fold title="Cơ quan báo vào ngày khác">
        <DateField label="Ngày báo cáo" value={reportDate} onChange={setReportDate} />
      </Fold>
      {error && <p role="alert" className="font-bold text-red-700 dark:text-red-400">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <Btn kind="primary" big disabled={busy} onClick={save}>{busy ? 'Đang lưu...' : 'Lưu'}</Btn>
        <Btn big disabled={busy} onClick={onComplete}>Đã xong hẳn</Btn>
      </div>
    </Dialog>
  );
}
