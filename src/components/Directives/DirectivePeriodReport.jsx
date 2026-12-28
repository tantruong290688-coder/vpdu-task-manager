import { useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { getTodayVnStr } from '../../lib/directiveConstants';
import { REPORT_PERIODS, fmtDate, fmtDateFile, isDate, reportPeriod } from '../../lib/directiveRules';
import { asciiName, saveDirectiveDocx } from '../../utils/directiveDocx';
import { buildPeriodReport } from '../../utils/directiveReportModel';
import { Btn, DateField, Field, Fold } from './DirectiveUi';
import { INPUT_CLS } from './directiveStyles';

const runStyle = (o = {}) => ({
  fontWeight: o.b ? 700 : undefined,
  fontStyle: o.i ? 'italic' : undefined,
  textDecoration: o.u ? 'underline' : undefined,
  fontSize: o.size ? `${o.size / 14}em` : undefined,
  whiteSpace: 'pre-wrap',
});

function Block({ block }) {
  if (block.kind === 'p') {
    return (
      <p style={{ textAlign: block.align, textIndent: block.indent ? '1.6em' : undefined, margin: '4px 0' }}>
        {block.runs.map(([text, o], i) => <span key={i} style={runStyle(o)}>{text}</span>)}
      </p>
    );
  }
  if (block.kind === 'table') {
    return (
      <div className="overflow-x-auto">
        <table className="my-2 w-full min-w-[600px] border-collapse text-[0.86em]">
          <thead>
            <tr>{block.head.map((t) => <th key={t} className="border border-slate-500 px-1.5 py-1">{t}</th>)}</tr>
          </thead>
          <tbody>
            {block.rows.map((r, i) => (
              <tr key={i} className={block.boldLast && i === block.rows.length - 1 ? 'font-bold' : ''}>
                {r.map((t, j) => <td key={j} className={`border border-slate-500 px-1.5 py-1 align-top ${block.center?.includes(j) ? 'text-center' : ''}`}>{t}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  return (
    <div className="my-2 grid grid-cols-2 gap-3 text-center">
      {[block.left, block.right].map((side, i) => (
        <div key={i}>
          {side.map(([text, o = {}], j) => (
            <div key={j} style={{ ...runStyle(o), textAlign: o.align, minHeight: '1.2em' }}>{text}</div>
          ))}
        </div>
      ))}
    </div>
  );
}

export default function DirectivePeriodReport({ tasks, rules }) {
  const today = getTodayVnStr();
  const [kind, setKind] = useState('week');
  const [[from, to], setRange] = useState(() => reportPeriod('week', today));
  const [notes, setNotes] = useState('');
  const valid = isDate(from) && isDate(to) && from <= to;
  const blocks = useMemo(
    () => (valid ? buildPeriodReport({ kind, from, to, notes, tasks, rules, today }) : []),
    [valid, kind, from, to, notes, tasks, rules, today]
  );

  const pick = (k) => {
    setKind(k);
    setRange(reportPeriod(k, today));
  };
  const download = () => {
    const name = `BC ${asciiName(REPORT_PERIODS[kind]).toLowerCase()} ket qua nhiem vu ${fmtDateFile(to)}.docx`;
    saveDirectiveDocx(blocks, name);
    toast.success(`Đã tạo tệp ${name}`);
  };

  return (
    <div className="space-y-4">
      <h2 className="text-[20px] font-black text-slate-800 dark:text-white">Báo cáo Thường trực, Ban Thường vụ Đảng ủy</h2>
      <div className="flex flex-wrap gap-2" role="group" aria-label="Loại báo cáo">
        {Object.entries(REPORT_PERIODS).map(([k, label]) => (
          <Btn key={k} kind={k === kind ? 'primary' : 'plain'} aria-pressed={k === kind} onClick={() => pick(k)}>
            Báo cáo {label.toLowerCase()}
          </Btn>
        ))}
      </div>
      <p className="text-[15px] text-slate-600 dark:text-slate-300">
        Từ ngày {fmtDate(from)} đến ngày {fmtDate(to)}. Chỉ tính việc đã duyệt.
      </p>
      <Fold title="Đổi ngày báo cáo">
        <div className="grid max-w-lg gap-4 sm:grid-cols-2">
          <DateField label="Từ ngày" value={from} onChange={(v) => setRange([v, to])} />
          <DateField label="Đến ngày" value={to} onChange={(v) => setRange([from, v])} />
        </div>
        <p className="text-[13px] text-slate-500">Mặc định: tuần chốt thứ Ba, tháng chốt ngày 25, tháng cuối quý chốt ngày 20.</p>
      </Fold>
      <div className="max-w-3xl">
        <Field label="Nhận định, kiến nghị thêm (có thể để trống, mỗi dòng một ý)">
          <textarea rows={3} className={INPUT_CLS} value={notes} onChange={(e) => setNotes(e.target.value)} />
        </Field>
      </div>
      {valid ? (
        <>
          <Btn kind="primary" big onClick={download}>Tải báo cáo Word</Btn>
          <h3 className="text-[16px] font-black text-slate-800 dark:text-white">Xem trước</h3>
          <div
            className="max-w-4xl rounded-lg border border-slate-300 bg-white p-5 text-slate-900 shadow-sm sm:p-10"
            style={{ fontFamily: '"Times New Roman", Times, serif', fontSize: 17, lineHeight: 1.4 }}
          >
            {blocks.map((b, i) => <Block key={i} block={b} />)}
          </div>
        </>
      ) : (
        <p role="alert" className="font-bold text-red-700">Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.</p>
      )}
    </div>
  );
}
