/**
 * Đối chiếu văn bản của Ban Thường vụ Đảng ủy đã ban hành với việc tham mưu đang theo dõi.
 * Hàm thuần, dùng chung cho máy chủ và giao diện.
 */
const DOC_CODE = /(\d{1,4})\s*-\s*([a-zđ]+)\s*\/\s*([a-zđ]+)/gi;

/** Tách các số, ký hiệu văn bản trong một đoạn chữ, đưa về cùng một dạng ("05 -NQ/TU" -> "5-NQ/TU"). */
export function extractDocCodes(text) {
  const src = String(text || '').normalize('NFC');
  return [...new Set([...src.matchAll(DOC_CODE)].map((m) => `${Number(m[1])}-${m[2]}/${m[3]}`.toUpperCase()))];
}

const isOpen = (t) =>
  !t.tracking_closed && !['completed_verified', 'closed', 'cancelled', 'replaced'].includes(t.business_status);

/**
 * Tìm việc tham mưu mà văn bản đã ban hành cụ thể hóa.
 * Chỉ trả về khi khớp đúng MỘT việc; không chắc chắn thì trả về null để Văn phòng tự chọn.
 */
export function findImplementedTask(codes, tasks = []) {
  const wanted = new Set(codes);
  if (wanted.size === 0) return null;
  const has = (text) => extractDocCodes(text).some((c) => wanted.has(c));
  const open = tasks.filter(isOpen);
  let hits = open.filter((t) => has(t.source_doc_number));
  if (hits.length === 0) hits = open.filter((t) => has(t.title));
  if (hits.length > 1) hits = hits.filter((t) => /ban hành|xây dựng|kế hoạch/i.test(`${t.title}`.split(/thực hiện/i)[0]));
  return hits.length === 1 ? hits[0] : null;
}

/** Các văn bản cấp trên mà một đề xuất "đã ban hành" dẫn chiếu, trừ chính số hiệu của văn bản đó. */
export function implementedCodes({ proposedData = {}, quote = '', docTitle = '', docCode = '' }) {
  const own = new Set(extractDocCodes(docCode));
  const declared = Array.isArray(proposedData.implements_doc_codes) ? proposedData.implements_doc_codes.join('; ') : '';
  const pick = (text) => extractDocCodes(text).filter((c) => !own.has(c));
  const main = pick(declared);
  return main.length > 0 ? main : pick(`${docTitle}; ${quote}`);
}
