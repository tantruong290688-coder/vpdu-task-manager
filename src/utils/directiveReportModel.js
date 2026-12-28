/**
 * Nội dung báo cáo tuần, tháng, quý, năm và văn bản đôn đốc theo cơ quan.
 * Số liệu lấy trực tiếp từ sổ theo dõi; chỗ chưa có thông tin để [...].
 */
import {
  REPORT_PERIODS,
  addDays,
  describeStatus,
  fmtDate,
  getAlert,
  isDate,
  isDone,
  isRunning,
  isTracked,
  isWaitingReview,
  onTimeRate,
  submittedDate,
  summarizeByAgency,
} from '../lib/directiveRules';
import { paragraph as P } from './directiveDocx';

const vnNumber = (n) => String(n).replace('.', ',');

/** Tên văn bản căn cứ: "85-KH/ĐU ngày 17/09/2026 (mục III.1)" */
export function citationText(task) {
  const one = (so, ngay, muc) => `${so || '[...]'}${ngay ? ` ngày ${fmtDate(ngay)}` : ''}${muc ? ` (${muc})` : ''}`;
  const main = one(
    task.source_doc_number || task.source_document?.doc_code,
    task.source_doc_date || task.source_document?.issued_date,
    task.source_page_section
  );
  const more = (Array.isArray(task.extra_citations) ? task.extra_citations : []).map((c) => one(c.so, c.ngay, c.muc));
  return [main, ...more].join('; ');
}

const signingDate = (today) => `Trà Bồng, ngày       tháng ${today.slice(5, 7)} năm ${today.slice(0, 4)}`;

const partyHeader = (symbol, today, subject = '') => ({
  kind: 'header',
  left: [
    ['ĐẢNG ỦY XÃ TRÀ BỒNG', {}],
    ['VĂN PHÒNG', { b: true }],
    ['*', {}],
    [`Số        ${symbol}`, {}],
    ...(subject ? [[subject, { i: true, size: 12 }]] : []),
  ],
  right: [
    ['ĐẢNG CỘNG SẢN VIỆT NAM', { b: true, u: true, size: 15 }],
    ['', {}],
    [signingDate(today), { i: true }],
  ],
});

const signature = (recipients) => ({
  kind: 'sign',
  left: [['Nơi nhận:', { u: true, align: 'left' }], ...recipients.map((t) => [t, { size: 12, align: 'left' }])],
  right: [['CHÁNH VĂN PHÒNG', { b: true }], ['', {}], ['', {}], ['', {}], ['[...]', { b: true }]],
});

const separator = () => P('-----', { align: 'center' });
const heading = (t) => P(t, { b: true });

/** Báo cáo kết quả theo dõi, đôn đốc trong kỳ */
export function buildPeriodReport({ kind, from, to, notes = '', tasks, rules, today }) {
  const alertOf = (t) => getAlert(t, today, rules);
  const tracked = tasks.filter(isTracked);
  const { byAgency, total } = summarizeByAgency(tasks, from, to, today);
  const late = tracked.filter((t) => alertOf(t).tone === 'late').sort((a, b) => alertOf(b).days - alertOf(a).days);
  const done = tracked.filter((t) => isDone(t) && submittedDate(t) >= from && submittedDate(t) <= to);
  const nextEnd = addDays(to, { week: 7, month: 31, quarter: 92, year: 366 }[kind]);
  const horizon = nextEnd > today ? nextEnd : today;
  const upcoming = tracked
    .filter((t) => isRunning(t) && isDate(t.due_date) && t.due_date >= today && t.due_date <= horizon)
    .sort((a, b) => (a.due_date < b.due_date ? -1 : 1));
  const rate = onTimeRate(total);
  const short = kind === 'week';
  const extra = notes.split('\n').map((s) => s.trim()).filter(Boolean);
  const open = tracked.filter((t) => isRunning(t) || isWaitingReview(t)).length;

  const blocks = [];
  let no = 1;
  const agencyOf = (t) => t.lead_agency_name || '[...]';

  blocks.push(
    partyHeader('-BC/VPĐU', today),
    P('BÁO CÁO', { b: true, size: 16, align: 'center' }),
    P(
      `kết quả theo dõi, đôn đốc thực hiện nhiệm vụ ${REPORT_PERIODS[kind].toLowerCase()}\n(từ ngày ${fmtDate(from)} đến ngày ${fmtDate(to)})`,
      { b: true, align: 'center' }
    ),
    separator()
  );

  blocks.push(
    heading(`${no++}. Kết luận chính`),
    P(
      `Văn phòng Đảng ủy đang theo dõi ${open} nhiệm vụ. Trong kỳ có ${done.length} nhiệm vụ hoàn thành, ${total.due} nhiệm vụ đến hạn${rate == null ? '.' : `, tỷ lệ đúng hạn ${vnNumber(rate)}%.`}`
    ),
    P(
      late.length
        ? `Đến ngày ${fmtDate(today)} có ${late.length} nhiệm vụ quá hạn, chậm nhất ${alertOf(late[0]).days} ngày làm việc (${agencyOf(late[0])}).`
        : `Đến ngày ${fmtDate(today)} không có nhiệm vụ quá hạn.`
    )
  );

  if (!short) {
    const line = (name, r) =>
      [name, r.due, r.early, r.onTime, r.doneLate, r.overdue, r.extended, onTimeRate(r) == null ? '-' : `${vnNumber(onTimeRate(r))}%`].map(String);
    blocks.push(
      heading(`${no++}. Kết quả theo cơ quan chủ trì`),
      total.due
        ? {
            kind: 'table',
            size: 11,
            boldLast: true,
            widths: [2554, 900, 950, 950, 1150, 950, 900, 1000],
            center: [1, 2, 3, 4, 5, 6, 7],
            head: ['Cơ quan', 'Đến hạn', 'Trước hạn', 'Đúng hạn', 'Hoàn thành quá hạn', 'Đang quá hạn', 'Có gia hạn', 'Tỷ lệ đúng hạn'],
            rows: [
              ...Object.entries(byAgency).sort((a, b) => b[1].due - a[1].due).map(([n, r]) => line(n, r)),
              line('Tổng cộng', total),
            ],
          }
        : P('Trong kỳ không có nhiệm vụ đến hạn.')
    );
  }

  const proposal = (level) =>
    level === 4 ? 'Thường trực cho ý kiến xử lý' : level === 3 ? 'Đôn đốc bằng văn bản' : 'Đôn đốc trực tiếp';
  blocks.push(
    heading(`${no++}. Nhiệm vụ quá hạn`),
    late.length
      ? {
          kind: 'table',
          size: 11,
          widths: [1450, 2754, 1700, 850, 1300, 1300],
          center: [0, 3],
          head: ['Mã', 'Nhiệm vụ', 'Chủ trì', 'Số ngày chậm', 'Nguyên nhân', 'Đề xuất'],
          rows: late.map((t) => [
            t.task_code,
            `${t.title} (hạn ${fmtDate(t.due_date)})`,
            agencyOf(t),
            String(alertOf(t).days),
            t.delay_reason || '[...]',
            proposal(alertOf(t).level),
          ]),
        }
      : P('Không có.')
  );

  if (!short) {
    const fromAbove = tracked.filter((t) => t.directive_source === 'Cấp trên giao' && (!isDone(t) || done.includes(t)));
    blocks.push(
      heading(`${no++}. Nhiệm vụ cấp trên giao`),
      fromAbove.length
        ? {
            kind: 'table',
            size: 11,
            widths: [1450, 3204, 1900, 1300, 1500],
            center: [0, 3],
            head: ['Mã', 'Nhiệm vụ', 'Chủ trì', 'Hạn', 'Trạng thái'],
            rows: fromAbove.map((t) => [
              t.task_code,
              t.title,
              agencyOf(t),
              isDate(t.due_date) ? fmtDate(t.due_date) : '[...]',
              describeStatus(t, today, rules).label,
            ]),
          }
        : P('Chưa có nhiệm vụ cấp trên giao trong danh sách theo dõi.')
    );
  }

  blocks.push(heading(`${no}. Việc trọng tâm kỳ tới và kiến nghị`));
  upcoming
    .slice(0, short ? 8 : 20)
    .forEach((t) => blocks.push(P(`- ${t.title} (${agencyOf(t)}, hạn ${fmtDate(t.due_date)}).`)));
  if (!upcoming.length) blocks.push(P('Không có nhiệm vụ đến hạn trong kỳ tới.'));
  extra.forEach((t) => blocks.push(P(`- ${t.replace(/^[-+•]\s*/, '')}`)));

  blocks.push(
    signature([
      '- Thường trực Đảng ủy;',
      ...(short ? [] : ['- Ban Thường vụ Đảng ủy;']),
      '- Lưu Văn phòng Đảng ủy.',
    ])
  );
  return blocks;
}

/** Nội dung đôn đốc soạn sẵn theo mức; người dùng sửa được trước khi gửi */
export function buildUrgeText({ level, agency, tasks, rules, today }) {
  const state = (t) => {
    const a = getAlert(t, today, rules);
    if (a.tone === 'late') return `quá hạn ${a.days} ngày làm việc`;
    return a.days ? `còn ${a.days} ngày làm việc` : 'đến hạn hôm nay';
  };
  const list = tasks
    .map((t, i) => `${tasks.length > 1 ? `${i + 1}. ` : ''}${t.title}, hạn ${fmtDate(t.due_date)} (${state(t)}), theo ${citationText(t)}.`)
    .join('\n');
  if (level === 1) {
    return `Kính gửi ${agency},\nVăn phòng Đảng ủy nhắc tiến độ nhiệm vụ sau:\n${list}\nĐề nghị cơ quan báo tiến độ và gửi sản phẩm, văn bản minh chứng đúng hạn về Văn phòng Đảng ủy.`;
  }
  if (level === 2) {
    return `Kính gửi ${agency},\nNhiệm vụ sau đã quá hạn, Văn phòng Đảng ủy chưa nhận được sản phẩm:\n${list}\nĐề nghị cơ quan báo rõ kết quả, nguyên nhân chậm và thời điểm hoàn thành trong ngày làm việc hôm nay.`;
  }
  if (level === 3) {
    return `Theo dõi việc thực hiện các văn bản chỉ đạo của cấp trên và Đảng ủy xã, Văn phòng Đảng ủy nhận thấy ${agency} còn ${tasks.length} nhiệm vụ quá hạn (danh sách kèm theo). Đề nghị cơ quan:\n1. Tập trung hoàn thành, gửi sản phẩm và văn bản minh chứng về Văn phòng Đảng ủy trước ngày [...].\n2. Báo cáo bằng văn bản nguyên nhân chậm, trách nhiệm và thời điểm hoàn thành từng nhiệm vụ.\nNội dung vượt thẩm quyền, cơ quan nêu rõ kiến nghị để Văn phòng tổng hợp, báo cáo Thường trực Đảng ủy.`;
  }
  return `Văn phòng Đảng ủy báo cáo Thường trực Đảng ủy các nhiệm vụ do ${agency} chủ trì đã quá hạn trên 10 ngày làm việc (danh sách kèm theo). Kính đề nghị Thường trực Đảng ủy xem xét:\n1. Yêu cầu người đứng đầu cơ quan chủ trì báo cáo nguyên nhân, trách nhiệm và cam kết thời điểm hoàn thành.\n2. Cho ý kiến về việc gia hạn, điều chỉnh hoặc tiếp tục yêu cầu thực hiện đối với từng nhiệm vụ.`;
}

/** Công văn đôn đốc (mức 3) hoặc báo cáo Thường trực (mức 4) kèm danh sách nhiệm vụ */
export function buildUrgeDocument({ level, agency, tasks, text, rules, today }) {
  const body = text.split('\n').filter((s) => s.trim()).map((s) => P(s));
  const list = {
    kind: 'table',
    size: 12,
    widths: [600, 3554, 2300, 1300, 1600],
    center: [0, 3, 4],
    head: ['TT', 'Nhiệm vụ', 'Căn cứ', 'Hạn', 'Số ngày quá hạn (ngày làm việc)'],
    rows: tasks.map((t, i) => [
      String(i + 1),
      t.title,
      citationText(t),
      fmtDate(t.due_date),
      String(getAlert(t, today, rules).days),
    ]),
  };
  if (level === 3) {
    return [
      partyHeader('-CV/VPĐU', today, 'Về việc đôn đốc thực hiện nhiệm vụ quá hạn'),
      P([['Kính gửi: ', { i: true }], [`${agency}.`, {}]], { align: 'center' }),
      ...body,
      list,
      signature(['- Như trên;', '- Thường trực Đảng ủy (báo cáo);', '- Lưu Văn phòng Đảng ủy.']),
    ];
  }
  return [
    partyHeader('-BC/VPĐU', today),
    P('BÁO CÁO', { b: true, size: 16, align: 'center' }),
    P('về nhiệm vụ quá hạn trên 10 ngày làm việc', { b: true, align: 'center' }),
    separator(),
    ...body,
    list,
    signature(['- Thường trực Đảng ủy;', '- Lưu Văn phòng Đảng ủy.']),
  ];
}

