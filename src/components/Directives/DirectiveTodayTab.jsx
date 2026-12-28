import { useAuth } from '../../context/AuthContext';
import { canApproveDirectives, canManageDirectives, canUpdateDirectiveTask } from '../../lib/permissions';
import { getTodayVnStr } from '../../lib/directiveConstants';
import {
  URGE_LEVELS,
  describeDue,
  fmtDate,
  fmtWeekday,
  getAlert,
  isDate,
  isDone,
  isPaused,
  isPending,
  isTracked,
  isUnknownAgency,
  isWaitingReview,
  workdaysBetween,
} from '../../lib/directiveRules';
import { Btn, Panel } from './DirectiveUi';
import { TONE_TEXT } from './directiveStyles';

const groupByAgency = (tasks) => {
  const map = new Map();
  for (const t of tasks) {
    if (!map.has(t.lead_agency_name)) map.set(t.lead_agency_name, []);
    map.get(t.lead_agency_name).push(t);
  }
  return [...map];
};
const agencyLabel = (name) => (isUnknownAgency(name) ? 'Chưa rõ cơ quan làm' : name);

function TaskLine({ task, urge, today, rules, actions, canUpdate, review = false }) {
  const { tone } = getAlert(task, today, rules);
  return (
    <div className="flex flex-col gap-3 border-t border-slate-100 py-3 dark:border-slate-800 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <button
          type="button"
          onClick={() => actions.open(task.id)}
          className="text-left text-[15px] font-semibold text-slate-800 hover:text-red-700 hover:underline dark:text-slate-100"
        >
          {task.title}
        </button>
        {review ? (
          <p className="text-[14px] text-slate-500 dark:text-slate-400">
            {agencyLabel(task.lead_agency_name)}
            {task.submitted_on ? `, nộp ngày ${fmtDate(task.submitted_on)}` : ''}
          </p>
        ) : (
          <>
            <p className="text-[14px]">
              <span className={TONE_TEXT[tone]}>{describeDue(task, today, rules)}</span>
              <span className="text-slate-500 dark:text-slate-400">
                {' '}(hạn {fmtDate(task.due_date)}){task.progress ? `, đã làm ${task.progress}%` : ''}
              </span>
            </p>
            <p className="text-[13px] text-slate-500 dark:text-slate-400">
              {urge
                ? `Đôn đốc gần nhất: ${fmtDate(urge.date)}${urge.level ? `, ${URGE_LEVELS[urge.level]}` : ''}`
                : 'Chưa đôn đốc lần nào'}
            </p>
          </>
        )}
      </div>
      {canUpdate && (
        <div className="flex shrink-0 flex-wrap gap-2">
          {review ? (
            <Btn kind="primary" onClick={() => actions.complete(task)}>Kiểm tra, xác nhận</Btn>
          ) : (
            <>
              <Btn onClick={() => actions.progress(task)}>Cập nhật</Btn>
              <Btn onClick={() => actions.complete(task)}>Đã xong</Btn>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function AgencyGroups({ tasks, verb, urges, today, rules, actions, profile }) {
  return groupByAgency(tasks).map(([name, group]) => {
    const canUpdate = group.every((t) => canUpdateDirectiveTask(profile, t));
    const urgedToday = group.every((t) => urges[t.id]?.date === today);
    return (
      <div key={name} className="mt-4 first:mt-0">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-[16px] font-extrabold text-slate-800 dark:text-white">{agencyLabel(name)}</h3>
          {canUpdate && !isUnknownAgency(name) && (
            urgedToday ? (
              <span className="flex flex-wrap items-center gap-2">
                <span className="text-[14px] font-bold text-emerald-700 dark:text-emerald-400">Đã đôn đốc hôm nay</span>
                <Btn onClick={() => actions.urge(name, group)}>Đôn đốc lại</Btn>
              </span>
            ) : (
              <Btn kind="primary" onClick={() => actions.urge(name, group)}>
                {verb}{group.length > 1 ? ` cả ${group.length} việc` : ''}
              </Btn>
            )
          )}
        </div>
        {group.map((t) => (
          <TaskLine
            key={t.id}
            task={t}
            urge={urges[t.id]}
            today={today}
            rules={rules}
            actions={actions}
            canUpdate={canUpdateDirectiveTask(profile, t)}
          />
        ))}
      </div>
    );
  });
}

function AgencyTable({ tasks, today, rules, actions }) {
  const rows = groupByAgency(tasks.filter((t) => !isPaused(t)))
    .map(([name, group]) => {
      const count = { late: 0, soon: 0, open: 0, done: 0 };
      for (const t of group) {
        const { tone } = getAlert(t, today, rules);
        count[isDone(t) ? 'done' : tone === 'late' || tone === 'soon' ? tone : 'open']++;
      }
      return { name, ...count };
    })
    .sort((a, b) => b.late - a.late || b.soon - a.soon || b.open - a.open);
  const cell = (n, cls) => <td className={`px-2 py-3 text-center ${n ? cls : 'text-slate-300 dark:text-slate-600'}`}>{n}</td>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[15px]">
        <thead>
          <tr className="text-[13px] text-slate-500 dark:text-slate-400">
            <th scope="col" className="px-1 py-2 text-left font-bold">Cơ quan</th>
            {['Quá hạn', 'Sắp đến hạn', 'Đang làm', 'Đã xong'].map((h) => (
              <th key={h} scope="col" className="px-2 py-2 text-center font-bold">{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.name} className="border-t border-slate-100 dark:border-slate-800">
              <td className="px-1 py-3">
                <button type="button" onClick={() => actions.list('all', r.name)} className="text-left font-semibold text-slate-800 hover:text-red-700 hover:underline dark:text-slate-100">
                  {agencyLabel(r.name)}
                </button>
              </td>
              {cell(r.late, TONE_TEXT.late)}
              {cell(r.soon, TONE_TEXT.soon)}
              {cell(r.open, 'font-bold text-slate-700 dark:text-slate-200')}
              {cell(r.done, TONE_TEXT.done)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function DirectiveTodayTab({ tasks, draftTasks, urges, rules, actions }) {
  const { profile } = useAuth();
  const today = getTodayVnStr();
  const canReview = canManageDirectives(profile) || canApproveDirectives(profile);
  const alertOf = (t) => getAlert(t, today, rules);

  const tracked = tasks.filter(isTracked);
  const pending = [...tasks.filter(isPending), ...draftTasks];
  const late = tracked.filter((t) => alertOf(t).tone === 'late').sort((a, b) => alertOf(b).days - alertOf(a).days);
  const soon = tracked.filter((t) => alertOf(t).tone === 'soon').sort((a, b) => a.due_date.localeCompare(b.due_date));
  const onTrack = tracked.filter((t) => alertOf(t).tone === 'ok');
  const review = tracked.filter(isWaitingReview);
  const done = tracked.filter(isDone);
  const urgent = pending
    .filter((t) => isDate(t.due_date) && t.due_date >= today && workdaysBetween(today, t.due_date, rules) <= 7)
    .sort((a, b) => a.due_date.localeCompare(b.due_date))[0];

  const counts = [
    [late.length, 'việc quá hạn'],
    [soon.length, 'việc sắp đến hạn'],
    [review.length, 'việc chờ xác nhận'],
  ].filter(([n]) => n);
  const conclusion = counts.length
    ? `${counts.map((c) => c.join(' ')).join(', ')}.`
    : tracked.length
      ? 'Hôm nay không có việc nào phải đôn đốc.'
      : pending.length
        ? 'Chưa có việc nào được giao theo dõi.'
        : 'Chưa có nhiệm vụ nào.';

  const tiles = [
    { n: late.length, label: 'Quá hạn', filter: 'overdue', cls: 'border-red-300 bg-red-50 text-red-800 dark:border-red-900 dark:bg-red-950/40 dark:text-red-200' },
    { n: soon.length, label: 'Sắp đến hạn', filter: 'due_soon', cls: 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/40 dark:text-amber-200' },
    { n: onTrack.length, label: 'Đang làm, còn hạn', filter: 'on_track', cls: 'border-slate-300 bg-white text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100' },
    { n: done.length, label: 'Đã xong', filter: 'closed', cls: 'border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-200' },
  ];
  const groupProps = { urges, today, rules, actions, profile };

  return (
    <div className="space-y-4">
      <div>
        <p className="text-[14px] text-slate-500 dark:text-slate-400">{fmtWeekday(today)}</p>
        <p className="text-[22px] font-black text-slate-800 dark:text-white">{conclusion}</p>
      </div>

      {canReview && pending.length > 0 && (
        <div className="flex flex-col gap-3 rounded-2xl border border-red-200 bg-red-50 p-4 dark:border-red-900 dark:bg-red-950/30 sm:flex-row sm:items-center sm:justify-between sm:p-5">
          <div>
            <h2 className="text-[18px] font-black text-slate-800 dark:text-white">{pending.length} việc mới chờ duyệt</h2>
            <p className="text-[15px] text-slate-600 dark:text-slate-300">
              {urgent ? <b>Gấp: {urgent.title}, hạn {fmtDate(urgent.due_date)}.</b> : 'Xem lần lượt từng việc, mỗi việc chọn một trong ba nút.'}
            </p>
          </div>
          <Btn kind="primary" big className="shrink-0" onClick={actions.review}>Bắt đầu duyệt</Btn>
        </div>
      )}

      {canReview && !tasks.length && !draftTasks.length && (
        <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-5 dark:border-slate-800 dark:bg-[#0f172a] sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-[18px] font-black text-slate-800 dark:text-white">Bắt đầu từ văn bản</h2>
            <p className="text-[15px] text-slate-600 dark:text-slate-300">Đưa văn bản vào ứng dụng để bóc tách nhiệm vụ, sau đó duyệt từng việc.</p>
          </div>
          <Btn kind="primary" big className="shrink-0" onClick={actions.documents}>Mở mục Văn bản</Btn>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {tiles.map((t) => (
          <button
            key={t.filter}
            type="button"
            onClick={() => actions.list(t.filter)}
            className={`min-h-[84px] rounded-2xl border p-4 text-left transition-shadow hover:shadow-md ${t.n ? t.cls : 'border-slate-200 bg-white text-slate-400 dark:border-slate-800 dark:bg-slate-900'}`}
          >
            <span className="block text-[28px] font-black leading-none">{t.n}</span>
            <span className="mt-1.5 block text-[14px] font-bold">{t.label}</span>
          </button>
        ))}
      </div>

      {late.length > 0 && (
        <Panel tone="late" title={`Quá hạn: ${late.length} việc`}>
          <AgencyGroups tasks={late} verb="Đôn đốc" {...groupProps} />
        </Panel>
      )}
      {soon.length > 0 && (
        <Panel tone="soon" title={`Sắp đến hạn: ${soon.length} việc`}>
          <AgencyGroups tasks={soon} verb="Nhắc việc" {...groupProps} />
        </Panel>
      )}
      {review.length > 0 && (
        <Panel title={`Đã nộp kết quả, chờ xác nhận: ${review.length} việc`}>
          {review.map((t) => (
            <TaskLine key={t.id} review task={t} today={today} rules={rules} actions={actions} canUpdate={canApproveDirectives(profile)} />
          ))}
        </Panel>
      )}
      {tracked.length > 0 && (
        <Panel title="Từng cơ quan">
          <AgencyTable tasks={tracked} today={today} rules={rules} actions={actions} />
        </Panel>
      )}
    </div>
  );
}
