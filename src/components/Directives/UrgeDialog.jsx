import { useState } from 'react';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/AuthContext';
import { getTodayVnStr } from '../../lib/directiveConstants';
import { fmtDateFile, getAlert } from '../../lib/directiveRules';
import { recordDirectiveUrge } from '../../services/directiveService';
import { asciiName, saveDirectiveDocx } from '../../utils/directiveDocx';
import { buildUrgeDocument, buildUrgeText } from '../../utils/directiveReportModel';
import { Btn, Dialog, Field } from './DirectiveUi';
import { INPUT_CLS, errorText } from './directiveStyles';

/** Đôn đốc một cơ quan, gộp mọi việc quá hạn hoặc sắp đến hạn của cơ quan đó */
export default function UrgeDialog({ agency, tasks, rules, onClose, onDone }) {
  const { profile } = useAuth();
  const today = getTodayVnStr();
  const alertOf = (t) => getAlert(t, today, rules);
  const late = tasks.filter((t) => alertOf(t).tone === 'late');
  const base = late.length ? 2 : 1;
  const recommended = Math.max(base, ...tasks.map((t) => alertOf(t).level));
  const groups = { [base]: tasks, 3: late, 4: late.filter((t) => alertOf(t).level === 4) };
  const choices = [
    [base, 'Nhắn tin, gọi điện', 'Nhắc trực tiếp người phụ trách'],
    [3, 'Gửi công văn', 'Chánh Văn phòng ký'],
    [4, 'Báo cáo Thường trực', 'Việc quá hạn trên 10 ngày làm việc'],
  ].filter(([l]) => groups[l]?.length);

  const compose = (l) => buildUrgeText({ level: l, agency, tasks: groups[l], rules, today });
  const [level, setLevel] = useState(recommended);
  const [text, setText] = useState(() => compose(recommended));
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const group = groups[level];
  const isDocument = level >= 3;

  const pick = (l) => {
    setLevel(l);
    setText(compose(l));
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toast.success('Đã sao chép.');
    } catch {
      toast.error('Trình duyệt không cho sao chép. Hãy chọn nội dung rồi nhấn Ctrl+C.');
    }
  };

  const download = () => {
    const name = `${level === 3 ? 'CV don doc' : 'BC xu ly qua han'} ${asciiName(agency)} ${fmtDateFile(today)}.docx`;
    saveDirectiveDocx(buildUrgeDocument({ level, agency, tasks: group, text, rules, today }), name);
    toast.success(`Đã tạo tệp ${name}`);
  };

  const record = async () => {
    setBusy(true);
    setError('');
    try {
      await recordDirectiveUrge({ tasks: group, level, agency, content: text, profile });
      onDone(`Đã ghi nhận đôn đốc ${group.length} việc.`);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <Dialog wide title={`${late.length ? 'Đôn đốc' : 'Nhắc việc'} ${agency}`} onClose={onClose} onTouch={() => setError('')}>
      <p className="text-slate-500 dark:text-slate-400">
        {tasks.length} việc{late.length ? (late.length === tasks.length ? ' quá hạn' : `, trong đó ${late.length} việc quá hạn`) : ' sắp đến hạn'}.
      </p>
      <fieldset>
        <legend className="mb-2 text-[16px] font-black">1. Chọn cách đôn đốc</legend>
        <div className="grid gap-2 sm:grid-cols-3">
          {choices.map(([l, label, hint]) => (
            <label
              key={l}
              className={`cursor-pointer rounded-xl border p-3 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-red-500 ${
                l === level ? 'border-red-700 bg-red-50 dark:bg-red-950/40' : 'border-slate-300 dark:border-slate-700'
              }`}
            >
              <input type="radio" name="urge-level" className="sr-only" checked={l === level} onChange={() => pick(l)} />
              <span className="block font-bold">{label}</span>
              <span className="block text-[13px] text-slate-500 dark:text-slate-400">{hint}</span>
              {l === recommended && <span className="mt-1 block text-[13px] font-bold text-red-700 dark:text-red-400">Nên chọn</span>}
            </label>
          ))}
        </div>
      </fieldset>
      <div>
        <h3 className="mb-2 text-[16px] font-black">2. Xem lại nội dung</h3>
        {group.length < tasks.length && (
          <p className="mb-2 text-[14px] text-slate-500">
            Gồm {group.length} việc quá hạn{level === 4 ? ' trên 10 ngày làm việc' : ''}.
          </p>
        )}
        <Field label="Có thể sửa trực tiếp">
          <textarea rows={isDocument ? 9 : 10} className={INPUT_CLS} value={text} onChange={(e) => setText(e.target.value)} />
        </Field>
        {isDocument && (
          <p className="mt-1 text-[13px] text-slate-500">Danh sách nhiệm vụ được kèm sẵn trong tệp Word. Số văn bản, ngày ký, người ký để trống.</p>
        )}
        <div className="mt-3 flex flex-wrap gap-2">
          {isDocument && <Btn kind="primary" onClick={download}>Tải tệp Word</Btn>}
          <Btn kind={isDocument ? 'plain' : 'primary'} onClick={copy}>{isDocument ? 'Sao chép nội dung' : 'Sao chép để gửi'}</Btn>
        </div>
      </div>
      <div>
        <h3 className="mb-1 text-[16px] font-black">3. Gửi xong thì ghi lại</h3>
        <p className="mb-3 text-[14px] text-slate-500">Ứng dụng không tự gửi. Ghi lại để biết đã đôn đốc ngày nào.</p>
        {error && <p role="alert" className="mb-2 font-bold text-red-700 dark:text-red-400">{error}</p>}
        <Btn disabled={busy} onClick={record}>{busy ? 'Đang lưu...' : 'Đã đôn đốc hôm nay'}</Btn>
      </div>
    </Dialog>
  );
}
