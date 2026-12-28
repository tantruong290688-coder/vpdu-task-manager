import { useState } from 'react';
import { Btn, Chips, Dialog, Field } from './DirectiveUi';
import { INPUT_CLS, errorText } from './directiveStyles';

const LOOKS_DONE = /đã\s+(triển khai|xây dựng|hoàn thành|xong|làm|ban hành|thực hiện)/i;

/** Hỏi lý do trước khi bỏ theo dõi, tạm dừng hoặc mở lại */
export default function ReasonDialog({ title, subject, label = 'Vì sao?', suggestions = [], confirmLabel = 'Lưu', onConfirm, onClose, onComplete }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!reason.trim()) return setError('Chọn hoặc ghi lý do.');
    setBusy(true);
    setError('');
    try {
      return await onConfirm(reason.trim());
    } catch (err) {
      setError(errorText(err));
      return setBusy(false);
    }
  };

  return (
    <Dialog title={title} onClose={onClose} onTouch={() => setError('')}>
      <p className="font-bold">{subject}</p>
      <div>
        <Field label={label}>
          <input className={INPUT_CLS} value={reason} onChange={(e) => setReason(e.target.value)} />
        </Field>
        {suggestions.length > 0 && <Chips items={suggestions.map((s) => [s, s])} onPick={setReason} />}
      </div>
      {onComplete && LOOKS_DONE.test(reason) && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-amber-300 bg-amber-50 p-3 dark:border-amber-800 dark:bg-amber-950/30">
          <span>Nếu việc đã làm xong, nên ghi nhận đã xong để được tính vào báo cáo.</span>
          <Btn onClick={onComplete}>Đã làm xong</Btn>
        </div>
      )}
      {error && <p role="alert" className="font-bold text-red-700 dark:text-red-400">{error}</p>}
      <Btn kind="primary" big disabled={busy} onClick={save}>{busy ? 'Đang lưu...' : confirmLabel}</Btn>
    </Dialog>
  );
}
