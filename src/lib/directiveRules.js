/**
 * Quy tắc theo dõi, đôn đốc nhiệm vụ chỉ đạo (hàm thuần, không phụ thuộc trình duyệt).
 * Dùng chung cho giao diện (src/) và tác vụ nhắc việc tự động (server/).
 *
 * - Thời hạn tính theo ngày làm việc (trừ thứ Bảy, Chủ nhật, ngày lễ cố định và ngày nghỉ nhập thêm).
 * - Mức đôn đốc: 1 nhắc trước hạn; 2 nhắn tin, gọi điện; 3 gửi công văn; 4 báo cáo Thường trực.
 */

export const DEFAULT_TRACKING_RULES = {
  holidays: [],
  thresholds: { short: 1, medium: 3, long: 7 },
};

export const DIRECTIVE_SOURCES = [
  'Cấp trên giao',
  'Đảng ủy',
  'Ban Thường vụ',
  'Thường trực Đảng ủy',
  'Khắc phục sau kiểm tra',
  'Đối thoại, đơn thư',
];

export const PRIORITIES = { thuong: 'Thường', quan_trong: 'Quan trọng', khan: 'Khẩn' };

export const URGE_LEVELS = {
  1: 'nhắc trước hạn',
  2: 'nhắn tin, gọi điện',
  3: 'gửi công văn',
  4: 'báo cáo Thường trực',
};

const FIXED_HOLIDAYS = ['01-01', '04-30', '05-01', '09-02'];
const DONE = ['completed_verified', 'closed'];
const STOPPED = ['cancelled', 'replaced'];

// ── Ngày tháng (chuỗi YYYY-MM-DD) ─────────────────────────────
const pad = (n) => String(n).padStart(2, '0');
const toUtc = (s) => {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d));
};
export const isDate = (s) => /^\d{4}-\d\d-\d\d$/.test(s || '') && toUtc(s).toISOString().slice(0, 10) === s;
export const addDays = (s, n) => {
  const d = toUtc(s);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
export const lastDayOfMonth = (year, month) => new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
export const fmtDate = (s) => (isDate(s) ? s.split('-').reverse().join('/') : s || '[...]');
/** Ngày trong tên tệp: DD.M.YYYY */
export const fmtDateFile = (s) => {
  const [y, m, d] = s.split('-');
  return `${d}.${Number(m)}.${y}`;
};
const WEEKDAYS = ['Chủ nhật', 'Thứ Hai', 'Thứ Ba', 'Thứ Tư', 'Thứ Năm', 'Thứ Sáu', 'Thứ Bảy'];
export const fmtWeekday = (s) => (isDate(s) ? `${WEEKDAYS[toUtc(s).getUTCDay()]}, ${fmtDate(s)}` : '');

export function normalizeRules(value) {
  const v = value || {};
  return {
    holidays: Array.isArray(v.holidays) ? v.holidays.filter(isDate) : [],
    thresholds: { ...DEFAULT_TRACKING_RULES.thresholds, ...(v.thresholds || {}) },
  };
}

export function isDayOff(s, rules = DEFAULT_TRACKING_RULES) {
  const w = toUtc(s).getUTCDay();
  return w === 0 || w === 6 || FIXED_HOLIDAYS.includes(s.slice(5)) || (rules.holidays || []).includes(s);
}

/** Số ngày làm việc sau ngày a đến hết ngày b */
export function workdaysBetween(a, b, rules) {
  let n = 0;
  let s = a;
  for (let i = 0; i < 4000 && s < b; i++) {
    s = addDays(s, 1);
    if (!isDayOff(s, rules)) n++;
  }
  return n;
}

// ── Trạng thái ────────────────────────────────────────────────
export const isDone = (t) => Boolean(t.tracking_closed) || DONE.includes(t.business_status);
export const isPending = (t) => t.business_status === 'pending_confirm' && !t.tracking_closed;
export const isStopped = (t) => STOPPED.includes(t.business_status);
export const isPaused = (t) => Boolean(t.is_paused) && !isDone(t) && !isStopped(t) && !isPending(t);
export const isWaitingReview = (t) => t.business_status === 'reported_pending_review' && !t.tracking_closed && !t.is_paused;
/** Đang thực hiện: đã giao, chưa nộp kết quả, không tạm dừng */
export const isRunning = (t) =>
  !t.tracking_closed && !t.is_paused && ['assigned', 'in_progress', 'needs_supplement'].includes(t.business_status);
/** Thuộc sổ theo dõi: đã duyệt giao và không bị bỏ theo dõi */
export const isTracked = (t) => !isPending(t) && !isStopped(t);

export const dateOnly = (v) => {
  if (!v) return '';
  const s = String(v);
  if (s.length <= 10) return s;
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) return s.slice(0, 10);
  // Giờ Việt Nam (UTC+7), không có giờ mùa hè
  return new Date(d.getTime() + 7 * 3600 * 1000).toISOString().slice(0, 10);
};
export const submittedDate = (t) => t.submitted_on || dateOnly(t.completed_at || t.verified_at);

/**
 * Cảnh báo thời hạn của một nhiệm vụ.
 * @returns {{tone: ''|'ok'|'soon'|'late', level: number, days: number}}
 */
export function getAlert(t, today, rules = DEFAULT_TRACKING_RULES) {
  if (!isRunning(t)) return { tone: '', level: 0, days: 0 };
  if (!isDate(t.due_date)) return { tone: 'ok', level: 0, days: 0 };

  if (today > t.due_date) {
    const days = Math.max(1, workdaysBetween(t.due_date, today, rules));
    let level = days <= 3 ? 2 : days <= 10 ? 3 : 4;
    if (level < 3 && (t.priority === 'khan' || t.directive_source === 'Cấp trên giao')) level = 3;
    return { tone: 'late', level, days };
  }

  const days = workdaysBetween(today, t.due_date, rules);
  const g = { ...DEFAULT_TRACKING_RULES.thresholds, ...(rules.thresholds || {}) };
  const length = isDate(t.assigned_date) ? workdaysBetween(t.assigned_date, t.due_date, rules) : 31;
  const threshold = length <= 5 ? g.short : length <= 30 ? g.medium : g.long;
  return days <= threshold ? { tone: 'soon', level: 1, days } : { tone: 'ok', level: 0, days };
}

export function describeDue(t, today, rules) {
  const a = getAlert(t, today, rules);
  if (isPending(t) && isDate(t.due_date) && today > t.due_date) return 'Hạn trong văn bản đã qua';
  if (a.tone === 'late') return `Quá hạn ${a.days} ngày làm việc`;
  if (a.tone === 'soon') return a.days === 0 ? 'Đến hạn' : `Còn ${a.days} ngày làm việc`;
  return '';
}

/** Kết quả so với thời hạn của việc đã hoàn thành */
export function dueResult(t) {
  const done = submittedDate(t);
  if (!isDone(t) || !isDate(t.due_date) || !isDate(done)) return '';
  if (done < t.due_date) return 'early';
  return done === t.due_date ? 'on_time' : 'late';
}

/** Nhãn tình trạng ngắn gọn, thống nhất trên mọi màn hình */
export function describeStatus(t, today, rules) {
  if (isPending(t)) return { key: 'pending', label: 'Chờ duyệt' };
  if (isDone(t)) return { key: 'done', label: 'Hoàn thành' };
  if (isStopped(t)) return { key: 'stopped', label: 'Không theo dõi' };
  if (isPaused(t)) return { key: 'paused', label: 'Tạm dừng' };
  if (isWaitingReview(t)) return { key: 'review', label: 'Chờ xác nhận' };
  const tone = getAlert(t, today, rules).tone;
  if (tone === 'late') return { key: 'late', label: 'Quá hạn' };
  if (tone === 'soon') return { key: 'soon', label: 'Sắp đến hạn' };
  if (t.business_status === 'needs_supplement') return { key: 'ok', label: 'Yêu cầu bổ sung' };
  return { key: 'ok', label: t.business_status === 'assigned' ? 'Đã giao' : 'Đang thực hiện' };
}

/** Bộ lọc dùng cho danh sách và các liên kết /directives?filter=... */
export function matchesFilter(t, filter, today, rules) {
  const open = isRunning(t) || isWaitingReview(t);
  const { tone } = getAlert(t, today, rules);
  switch (filter) {
    case 'overdue':
      return tone === 'late';
    case 'due_today':
      return isRunning(t) && t.due_date === today;
    case 'due_soon':
      return tone === 'soon' || (isRunning(t) && isDate(t.due_date) && t.due_date >= today && t.due_date <= addDays(today, 2));
    case 'on_track':
      return tone === 'ok';
    case 'pending_review':
      return isWaitingReview(t);
    case 'needs_supplement':
      return isRunning(t) && t.business_status === 'needs_supplement';
    case 'unassigned':
      return open && !t.monitor_specialist_id;
    case 'difficulties':
      return open && Boolean(t.difficulties?.trim());
    case 'closed':
      return isDone(t);
    case 'pending':
      return isPending(t);
    case 'paused':
      return isPaused(t);
    case 'stopped':
      return isStopped(t);
    case 'all':
      return isTracked(t);
    default:
      return open;
  }
}

/** Thông tin bắt buộc phải có trước khi giao và theo dõi */
export function missingFields(t) {
  return [
    (!t.lead_agency_name || isUnknownAgency(t.lead_agency_name)) && 'cơ quan làm',
    !String(t.required_product || '').trim() && 'kết quả phải nộp',
    t.task_kind !== 'thuong_xuyen' && !isDate(t.due_date) && 'hạn',
  ].filter(Boolean);
}

/** Cột lead_agency_name bắt buộc có giá trị nên việc chưa rõ chủ trì được ghi bằng nhãn này */
export const UNKNOWN_AGENCY = 'Chưa xác định cơ quan chủ trì';
export const isUnknownAgency = (name) => !name || /^chưa xác định/i.test(name);

// ── Kỳ báo cáo: tuần chốt thứ Ba; tháng chốt ngày 25, tháng cuối quý chốt ngày 20 ──
export const REPORT_PERIODS = { week: 'Tuần', month: 'Tháng', quarter: 'Quý', year: 'Năm' };
const monthClose = (y, m) => `${y}-${pad(m)}-${m % 3 === 0 ? '20' : '25'}`;

export function reportPeriod(kind, today) {
  const [y, m] = today.split('-').map(Number);
  if (kind === 'week') {
    const back = (toUtc(today).getUTCDay() - 2 + 7) % 7;
    const end = back === 0 ? today : addDays(today, 7 - back);
    return [addDays(end, -6), end];
  }
  if (kind === 'month') {
    const prev = m === 1 ? monthClose(y - 1, 12) : monthClose(y, m - 1);
    return [addDays(prev, 1), monthClose(y, m)];
  }
  if (kind === 'quarter') {
    const q = Math.ceil(m / 3) * 3;
    const prev = q === 3 ? monthClose(y - 1, 12) : monthClose(y, q - 3);
    return [addDays(prev, 1), monthClose(y, q)];
  }
  return [`${y}-01-01`, `${y}-12-31`];
}

const emptyRow = () => ({ due: 0, early: 0, onTime: 0, doneLate: 0, overdue: 0, extended: 0 });

/** Tổng hợp việc đến hạn trong kỳ theo cơ quan chủ trì */
export function summarizeByAgency(tasks, from, to, today) {
  const until = to < today ? to : today;
  const total = emptyRow();
  const byAgency = {};
  for (const t of tasks) {
    if (!isTracked(t) || isPaused(t) || t.task_kind === 'thuong_xuyen') continue;
    if (!isDate(t.due_date) || t.due_date < from || t.due_date > until) continue;
    const key = t.lead_agency_name || '[Chưa xác định chủ trì]';
    const row = (byAgency[key] = byAgency[key] || emptyRow());
    const add = (f) => {
      row[f]++;
      total[f]++;
    };
    add('due');
    const r = dueResult(t);
    if (r === 'early') add('early');
    else if (r === 'on_time') add('onTime');
    else if (r === 'late') add('doneLate');
    else if (isRunning(t) && today > t.due_date) add('overdue');
    if (isDate(t.original_due_date) && t.original_due_date < t.due_date) add('extended');
  }
  return { byAgency, total };
}

export const onTimeRate = (row) => (row.due ? Math.round(((row.early + row.onTime) / row.due) * 1000) / 10 : null);

// ── Chống trùng văn bản theo số, ký hiệu ──────────────────────
/** "595 - CV/ĐU" và "0595-cv/đu" cho cùng một khóa "595-CV/ĐU" */
export function docNumberKey(s) {
  const m = /^\s*0*(\d+)\s*[-–]\s*([\p{L}]+)\s*\/\s*([\p{L}]+)/u.exec(String(s || '').normalize('NFC'));
  return m ? `${m[1]}-${m[2]}/${m[3]}`.toUpperCase() : '';
}

/** Tìm văn bản đã có cùng số, ký hiệu (và cùng năm khi biết ngày ban hành) */
export function findDocumentByNumber(documents, number, issuedDate = '') {
  const key = docNumberKey(number);
  if (!key) return null;
  const year = String(issuedDate || '').slice(0, 4);
  return (
    documents.find(
      (d) => docNumberKey(d.doc_code) === key && (!year || !d.issued_date || String(d.issued_date).slice(0, 4) === year)
    ) || null
  );
}
