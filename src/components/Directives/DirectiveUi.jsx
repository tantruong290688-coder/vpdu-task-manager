import { useEffect, useId, useRef, useState } from 'react';
import { ChevronRight, X } from 'lucide-react';
import { fmtWeekday, isDate } from '../../lib/directiveRules';
import { BUTTON_CLS, INPUT_CLS, STATUS_TAG } from './directiveStyles';

export function Btn({ kind = 'plain', big = false, className = '', type = 'button', ...rest }) {
  return (
    <button
      type={type}
      className={`inline-flex items-center justify-center gap-2 rounded-xl border font-bold transition-colors disabled:opacity-60 ${
        big ? 'min-h-[48px] px-5 text-[15px]' : 'min-h-[42px] px-4 text-[14px]'
      } ${BUTTON_CLS[kind]} ${className}`}
      {...rest}
    />
  );
}

export function StatusTag({ status, children }) {
  return (
    <span className={`inline-block whitespace-nowrap rounded-lg px-2.5 py-1 text-[13px] font-bold ${STATUS_TAG[status.key] || STATUS_TAG.ok}`}>
      {status.label}
      {children}
    </span>
  );
}

export function Panel({ title, tone = '', children, className = '' }) {
  const edge = { late: 'border-l-4 border-l-red-600', soon: 'border-l-4 border-l-amber-500' }[tone] || '';
  return (
    <section
      className={`rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-[#0f172a] sm:p-5 ${edge} ${className}`}
    >
      {title && <h2 className="mb-3 text-[17px] font-black text-slate-800 dark:text-white">{title}</h2>}
      {children}
    </section>
  );
}

/** Phần ít dùng được gấp lại; nội dung chỉ dựng khi mở lần đầu */
export function Fold({ title, children, open = false }) {
  const [opened, setOpened] = useState(open);
  return (
    <details
      open={open}
      onToggle={(e) => e.currentTarget.open && setOpened(true)}
      className="group rounded-2xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-[#0f172a]"
    >
      <summary className="flex min-h-[48px] cursor-pointer list-none items-center gap-2 px-4 text-[15px] font-bold text-slate-700 dark:text-slate-200">
        <ChevronRight size={18} className="shrink-0 transition-transform group-open:rotate-90" />
        {title}
      </summary>
      {opened && <div className="border-t border-slate-100 p-4 dark:border-slate-800">{children}</div>}
    </details>
  );
}

export function Field({ label, hint, children }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[14px] font-bold text-slate-700 dark:text-slate-200">
        {label}
        {hint && <span className="font-normal text-red-700 dark:text-red-400"> {hint}</span>}
      </span>
      {children}
    </label>
  );
}

// Trình duyệt có thể hiện tháng trước ngày, nên ghi lại ngày bằng chữ bên dưới
export function DateField({ label, hint, value, onChange, disabled, note }) {
  return (
    <div>
      <Field label={label} hint={hint}>
        <input type="date" className={INPUT_CLS} value={value || ''} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
      </Field>
      <p className="mt-1 min-h-[20px] text-[13px] text-slate-500 dark:text-slate-400">
        {isDate(value) ? fmtWeekday(value) : ''}
        {note}
      </p>
    </div>
  );
}

export function Chips({ items, onPick }) {
  return (
    <div className="mt-2 flex flex-wrap gap-2">
      {items.map(([label, value]) => (
        <button
          key={label}
          type="button"
          onClick={() => onPick(value)}
          className="min-h-[36px] rounded-full border border-slate-300 px-3 text-[13px] font-semibold text-slate-600 hover:border-red-600 hover:text-red-700 dark:border-slate-700 dark:text-slate-300"
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** onTouch: xóa thông báo lỗi cũ ngay khi người dùng sửa hoặc bấm tiếp */
export function Dialog({ title, onClose, onTouch, children, wide = false }) {
  const id = useId();
  const box = useRef(null);
  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const before = document.activeElement;
    box.current?.focus();
    const onKey = (e) => {
      if (e.key === 'Escape') close.current?.();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      before?.focus?.();
    };
  }, []);

  return (
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-slate-900/60 sm:items-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-labelledby={id}
        tabIndex={-1}
        className={`flex max-h-[94dvh] w-full flex-col overflow-hidden rounded-t-2xl bg-white shadow-2xl outline-none dark:bg-[#0f172a] sm:rounded-2xl ${wide ? 'sm:max-w-3xl' : 'sm:max-w-xl'}`}
      >
        <div className="flex items-center justify-between gap-3 border-b border-slate-200 px-5 py-3 dark:border-slate-800">
          <h2 id={id} className="text-[18px] font-black text-slate-800 dark:text-white">{title}</h2>
          <button type="button" onClick={onClose} aria-label="Đóng" className="flex h-11 w-11 items-center justify-center rounded-xl text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800">
            <X size={20} />
          </button>
        </div>
        <div onInputCapture={onTouch} onClickCapture={onTouch} className="space-y-4 overflow-y-auto p-5 text-[15px] text-slate-700 dark:text-slate-200">{children}</div>
      </div>
    </div>
  );
}
