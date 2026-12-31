/**
 * Quy đổi cụm từ chỉ thời hạn ghi trong văn bản thành ngày cụ thể (YYYY-MM-DD).
 *  - "trước ngày X"            -> ngày liền trước ngày X
 *  - "trong / hết tháng M/Y"   -> ngày cuối tháng
 *  - "trong quý Q/Y", "hết năm Y" -> ngày cuối quý, cuối năm
 * Không suy diễn: cụm từ không rõ năm, thời hạn định kỳ hoặc nhiều mốc khác nhau thì trả về null.
 */

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const PERIODIC = /(hằng|hàng)\s+(năm|quý|tháng|tuần)|định kỳ|mỗi\s+(năm|quý|tháng|tuần)/;
const ROMAN = { i: 1, ii: 2, iii: 3, iv: 4 };

const FULL_DATE = '(\\d{1,2})(?:\\s*[/.-]\\s*|\\s+tháng\\s+)(\\d{1,2})(?:\\s*[/.-]\\s*|\\s+năm\\s+)(\\d{4})(?!\\d)';
const MONTH = 'tháng\\s+(\\d{1,2})(?:\\s*[/.-]\\s*|\\s+năm\\s+)(\\d{4})(?!\\d)';
const QUARTER = 'quý\\s+(iv|iii|ii|i|[1-4])(?:\\s*[/.-]\\s*|\\s+năm\\s+|\\s+)(\\d{4})(?!\\d)';

function toIso(year, month, day) {
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return d.toISOString().slice(0, 10);
}

function dayBefore(iso) {
  if (!iso) return null;
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

function monthEnd(year, month) {
  if (month < 1 || month > 12) return null;
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

function normalize(text) {
  return String(text || '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim();
}

export function isIsoDate(value) {
  if (!ISO_DATE.test(String(value || ''))) return false;
  const [y, m, d] = String(value).split('-').map(Number);
  return toIso(y, m, d) !== null;
}

/** Quy đổi một cụm từ thời hạn ngắn. Trả về null nếu không xác định chắc chắn. */
export function parseDeadlinePhrase(phrase) {
  const text = normalize(phrase);
  if (!text || PERIODIC.test(text)) return null;

  const dates = [...text.matchAll(new RegExp(FULL_DATE, 'g'))];
  if (dates.length > 1) return null;
  if (dates.length === 1) {
    const [, d, m, y] = dates[0].map(Number);
    const iso = toIso(y, m, d);
    const before = text.slice(0, dates[0].index);
    return /trước\s+(ngày\s+)?$/.test(before) ? dayBefore(iso) : iso;
  }

  const months = [...text.matchAll(new RegExp(MONTH, 'g'))];
  if (months.length > 1) return null;
  if (months.length === 1) {
    const month = Number(months[0][1]);
    const year = Number(months[0][2]);
    const before = text.slice(0, months[0].index);
    // "đầu tháng", "giữa tháng", "từ tháng" không đủ rõ để ấn định ngày
    if (/(đầu|giữa|từ|sau)\s+$/.test(before)) return null;
    if (/trước\s+$/.test(before)) return month >= 1 && month <= 12 ? dayBefore(toIso(year, month, 1)) : null;
    return monthEnd(year, month);
  }

  const quarters = [...text.matchAll(new RegExp(QUARTER, 'g'))];
  if (quarters.length > 1) return null;
  if (quarters.length === 1) {
    const q = ROMAN[quarters[0][1]] || Number(quarters[0][1]);
    const year = Number(quarters[0][2]);
    const before = text.slice(0, quarters[0].index);
    if (/(đầu|giữa|từ|sau)\s+$/.test(before)) return null;
    if (/trước\s+$/.test(before)) return dayBefore(toIso(year, (q - 1) * 3 + 1, 1));
    return monthEnd(year, q * 3);
  }

  const year = text.match(/(?:hết|trong|cuối)\s+năm\s+(\d{4})(?!\d)/);
  return year ? `${year[1]}-12-31` : null;
}

/** Tìm cụm từ thời hạn ngay trong đoạn trích, chỉ nhận khi đi liền yêu cầu hoàn thành/trình/báo cáo. */
export function findDeadlinePhrase(quote) {
  const text = normalize(quote);
  const lead = '(?:hoàn thành|hoàn chỉnh|xong|ban hành|trình|gửi|báo cáo|thời hạn|thời gian)[^.;]{0,120}?';
  const phrase = `((?:trước ngày|trước|chậm nhất(?: là)?(?: đến)?(?: ngày)?|trong|hết|cuối)\\s+(?:${FULL_DATE}|${MONTH}|${QUARTER}))`;
  const m = text.match(new RegExp(lead + phrase));
  return m ? m[1] : null;
}

/**
 * Xác định hạn cuối cùng cho một đề xuất.
 * Ưu tiên cụm từ nguyên văn (deadline_text), sau đó đến đoạn trích, cuối cùng là ngày AI tự ghi.
 */
export function resolveDueDate({ deadlineText = '', dueDate = null, quote = '' } = {}) {
  const phrase = String(deadlineText || '').trim();
  const fromPhrase = parseDeadlinePhrase(phrase);
  if (fromPhrase) return { dueDate: fromPhrase, deadlineText: phrase };

  if (!phrase) {
    const found = findDeadlinePhrase(quote);
    const fromQuote = parseDeadlinePhrase(found);
    if (fromQuote) return { dueDate: fromQuote, deadlineText: found };
  }
  return { dueDate: isIsoDate(dueDate) ? dueDate : null, deadlineText: phrase || null };
}

/** Số ngày dùng để đề xuất thời hạn khi văn bản không ghi. */
export const SUGGESTED_DUE_DAYS = 15;

/** Hạn ĐỀ XUẤT (không phải hạn của văn bản): 15 ngày kể từ ngày đưa vào theo dõi, tính theo giờ Việt Nam. */
export function suggestDueDate(now = Date.now()) {
  return new Date(now + 7 * 3600 * 1000 + SUGGESTED_DUE_DAYS * 86400 * 1000).toISOString().slice(0, 10);
}
