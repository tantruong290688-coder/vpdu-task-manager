import PizZip from 'pizzip';
import * as XLSX from 'xlsx';

export const ISSUING_BODIES = [
  'Đảng ủy',
  'Ban Thường vụ Đảng ủy',
  'Thường trực Đảng ủy',
  'Bí thư Đảng ủy',
  'Phó Bí thư Đảng ủy',
  'Khác',
];

export const DOCUMENT_CATEGORIES = [
  { value: 'nghi_quyet_ket_luan', label: 'Nghị quyết, chỉ thị, kết luận (TW, Tỉnh, Đảng ủy xã)' },
  { value: 'chi_dao_dang_uy', label: 'Văn bản giao nhiệm vụ của Đảng ủy' },
  { value: 'chi_dao_btv', label: 'Văn bản chỉ đạo của Ban Thường vụ Đảng ủy' },
  { value: 'chi_dao_ttdu', label: 'Văn bản chỉ đạo của Thường trực Đảng ủy' },
  { value: 'chuong_trinh_ke_hoach', label: 'Chương trình, kế hoạch công tác' },
  { value: 'don_doc_dieu_chinh_gia_han', label: 'Văn bản đôn đốc, điều chỉnh, gia hạn' },
  { value: 'bao_cao_ket_qua_minh_chung', label: 'Sản phẩm đầu ra, báo cáo kết quả & minh chứng' },
];

export const DOC_CLASSIFICATION_MAP = {
  new_directive: { label: 'Giao nhiệm vụ mới', color: 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-900/30 dark:text-blue-300' },
  reminder_existing: { label: 'Nhắc lại / đôn đốc nhiệm vụ cũ', color: 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-300' },
  amendment: { label: 'Điều chỉnh nhiệm vụ', color: 'bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-900/30 dark:text-indigo-300' },
  extension: { label: 'Gia hạn thời hạn', color: 'bg-purple-50 text-purple-700 border-purple-200 dark:bg-purple-900/30 dark:text-purple-300' },
  result_report: { label: 'Báo cáo kết quả', color: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300' },
  evidence_submission: { label: 'Cung cấp minh chứng', color: 'bg-teal-50 text-teal-700 border-teal-200 dark:bg-teal-900/30 dark:text-teal-300' },
  cancel_or_replace: { label: 'Hủy / thay thế nhiệm vụ', color: 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-900/30 dark:text-rose-300' },
  informational: { label: 'Mang tính thông tin', color: 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300' },
};

export const SECURITY_LEVELS = [
  { value: 'cong_khai', label: 'Công khai', blocked: false, badge: 'bg-emerald-50 text-emerald-700' },
  { value: 'noi_bo', label: 'Nội bộ (không thuộc bí mật NN)', blocked: false, badge: 'bg-blue-50 text-blue-700' },
  { value: 'han_che', label: 'Lưu hành hạn chế', blocked: false, badge: 'bg-amber-50 text-amber-700' },
  { value: 'mat', label: 'MẬT (Chặn AI & Cloud)', blocked: true, badge: 'bg-red-100 text-red-700' },
  { value: 'toi_mat', label: 'TỐI MẬT (Chặn AI & Cloud)', blocked: true, badge: 'bg-red-200 text-red-800' },
  { value: 'tuyet_mat', label: 'TUYỆT MẬT (Chặn AI & Cloud)', blocked: true, badge: 'bg-red-900 text-white' },
];

export const DIRECTIVE_STATUS_MAP = {
  pending_confirm: { label: 'Chờ xác nhận', color: 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300' },
  assigned: { label: 'Đã giao', color: 'bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-900/30 dark:text-sky-300' },
  in_progress: { label: 'Đang thực hiện', color: 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-900/30 dark:text-blue-300' },
  reported_pending_review: { label: 'Đã báo cáo - Chờ kiểm tra', color: 'bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-900/30 dark:text-violet-300' },
  needs_supplement: { label: 'Yêu cầu bổ sung', color: 'bg-orange-50 text-orange-700 border-orange-200 dark:bg-orange-900/30 dark:text-orange-300' },
  completed_verified: { label: 'Hoàn thành (Đã kiểm tra)', color: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300' },
  closed: { label: 'Kết thúc theo dõi', color: 'bg-green-100 text-green-800 border-green-300 dark:bg-green-900/40 dark:text-green-300' },
  cancelled: { label: 'Đã hủy', color: 'bg-slate-200 text-slate-500 border-slate-300 dark:bg-slate-800 dark:text-slate-500' },
  replaced: { label: 'Đã thay thế', color: 'bg-slate-200 text-slate-500 border-slate-300 dark:bg-slate-800 dark:text-slate-500' },
};

export const AI_ASSESSMENT_MAP = {
  meets_requirements: { label: 'Đáp ứng yêu cầu', color: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  partially_meets: { label: 'Đáp ứng một phần', color: 'bg-amber-50 text-amber-700 border-amber-200' },
  no_result: { label: 'Chưa có kết quả', color: 'bg-red-50 text-red-700 border-red-200' },
  missing_evidence: { label: 'Thiếu minh chứng', color: 'bg-orange-50 text-orange-700 border-orange-200' },
  data_conflict: { label: 'Có mâu thuẫn dữ liệu', color: 'bg-rose-100 text-rose-800 border-rose-300' },
  insufficient_basis: { label: 'Chưa đủ căn cứ đánh giá', color: 'bg-slate-100 text-slate-700 border-slate-200' },
};

export const PROPOSAL_TYPE_LABELS = {
  create_task: 'Tạo nhiệm vụ chỉ đạo mới',
  link_reminder: 'Ghi nhận nhắc lại/đôn đốc nhiệm vụ cũ',
  amend_task: 'Điều chỉnh nội dung nhiệm vụ cũ',
  extend_deadline: 'Gia hạn thời hạn nhiệm vụ cũ',
  attach_report: 'Gắn báo cáo kết quả vào nhiệm vụ cũ',
  attach_evidence: 'Bổ sung minh chứng vào nhiệm vụ cũ',
  cancel_or_replace: 'Hủy / thay thế nhiệm vụ cũ',
  reopen_review: 'Đề xuất xem xét mở lại nhiệm vụ đã đóng',
  informational: 'Văn bản chỉ mang tính thông tin',
};

export const AGENCY_TYPES = [
  { value: 'co_quan_chinh_quyen', label: 'Cơ quan chính quyền' },
  { value: 'dang_uy', label: 'Cơ quan Đảng ủy' },
  { value: 'ban_dang', label: 'Ban Đảng / UBKT' },
  { value: 'mttq_doan_the', label: 'MTTQ & Đoàn thể' },
  { value: 'luc_luong_vu_trang', label: 'Lực lượng vũ trang' },
  { value: 'chi_bo_truc_thuoc', label: 'Chi bộ trực thuộc' },
  { value: 'don_vi_su_nghiep', label: 'Đơn vị sự nghiệp' },
  { value: 'khac', label: 'Khác' },
];

export function getTodayVnStr() {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return fmt.format(new Date());
}

/**
 * Kiểm tra nhiệm vụ có bị thiếu cơ quan chủ trì hoặc chưa rõ thời hạn để Văn phòng tham mưu (Bước 2)
 */
export function taskNeedsClarification(task) {
  if (!task || task.tracking_closed) return false;
  if (['completed_verified', 'closed', 'cancelled', 'replaced'].includes(task.business_status)) return false;
  const missingLead =
    !String(task.lead_agency_name || '').trim() || /chưa xác định/i.test(String(task.lead_agency_name || ''));
  const missingDue = !task.due_date;
  return missingLead || missingDue;
}

export function getDirectiveDeadlineState(task) {
  if (!task) return { key: 'none', label: 'Chưa đặt hạn', color: 'bg-slate-100 text-slate-500' };
  if (task.tracking_closed || ['completed_verified', 'closed'].includes(task.business_status)) {
    const doneDate = (task.completed_at || task.verified_at || '').slice(0, 10);
    if (task.due_date && doneDate && doneDate > task.due_date) {
      return { key: 'done_late', label: 'Hoàn thành (trễ hạn)', color: 'bg-amber-50 text-amber-700' };
    }
    return { key: 'done_on_time', label: 'Đã kết thúc đúng hạn', color: 'bg-emerald-50 text-emerald-700' };
  }
  if (['cancelled', 'replaced'].includes(task.business_status)) {
    return { key: 'inactive', label: 'Ngừng theo dõi', color: 'bg-slate-100 text-slate-500' };
  }
  if (!task.due_date) {
    return { key: 'no_due', label: 'Không ghi hạn', color: 'bg-slate-100 text-slate-600' };
  }
  const today = getTodayVnStr();
  const [y, m, d] = today.split('-').map(Number);
  const in2d = new Date(Date.UTC(y, m - 1, d + 2)).toISOString().slice(0, 10);

  if (task.due_date < today) {
    return { key: 'overdue', label: 'Quá hạn', color: 'bg-red-100 text-red-700 font-bold' };
  }
  if (task.due_date === today) {
    return { key: 'due_today', label: 'Đến hạn hôm nay', color: 'bg-rose-100 text-rose-700 font-bold' };
  }
  if (task.due_date <= in2d) {
    return { key: 'due_soon', label: 'Sắp đến hạn (≤2 ngày)', color: 'bg-amber-100 text-amber-800 font-bold' };
  }
  return { key: 'on_track', label: 'Trong hạn', color: 'bg-emerald-50 text-emerald-700' };
}

export function fmtDateVn(d) {
  if (!d) return '—';
  const s = String(d).slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, day] = s.split('-');
    return `${day}/${m}/${y}`;
  }
  const dt = new Date(d);
  return isNaN(dt) ? '—' : dt.toLocaleDateString('vi-VN');
}

/**
 * Chuẩn hóa Tên nhiệm vụ, Nội dung yêu cầu và Sản phẩm đầu ra khi liên kết sang "Nhiệm vụ của tôi" (public.tasks).
 * Đảm bảo người thực hiện chính thấy rõ, cụ thể:
 * - Tên nhiệm vụ ngắn gọn, không bị lặp từ ("Theo dõi, đôn đốc ...: Theo dõi, đôn đốc ...")
 * - Nội dung chỉ đạo đầy đủ + Trích dẫn nguyên văn từ văn bản nguồn + Sản phẩm & Chỉ tiêu yêu cầu.
 */
export function buildLinkedInternalTaskDefaults(directiveTask = {}) {
  const agency = String(directiveTask.lead_agency_name || '').trim();
  const rawTitle = String(directiveTask.title || '').trim();
  const isOfficeLead = /văn phòng đảng ủy|vpđu|vp đảng ủy/i.test(agency);
  const alreadyHasFollowPrefix = /^(theo dõi|đôn đốc)/i.test(rawTitle);

  let title;
  if (isOfficeLead || alreadyHasFollowPrefix || !agency) {
    title = directiveTask.task_code ? `[${directiveTask.task_code}] ${rawTitle}` : rawTitle;
  } else {
    title = `Theo dõi, đôn đốc ${agency}: ${rawTitle}`;
  }

  const docNumber = directiveTask.source_doc_number || directiveTask.source_document?.doc_code || '';
  const docDate = directiveTask.source_doc_date || directiveTask.source_document?.issued_date || '';
  const docLocation = directiveTask.source_page_section || '';
  const docInfoLine = [
    docNumber || 'Theo sổ theo dõi chỉ đạo',
    docDate ? `ngày ${fmtDateVn(docDate)}` : null,
    docLocation ? `(${docLocation})` : null,
  ]
    .filter(Boolean)
    .join(' ');

  const coordText =
    Array.isArray(directiveTask.coordinating_agency_names) && directiveTask.coordinating_agency_names.length > 0
      ? directiveTask.coordinating_agency_names.join(', ')
      : 'Không có';

  const indicators =
    Array.isArray(directiveTask.required_indicators) && directiveTask.required_indicators.length > 0
      ? directiveTask.required_indicators.map((ind) => `  + ${ind}`).join('\n')
      : '';

  const sections = [];
  sections.push(
    `1. NỘI DUNG CHỈ ĐẠO CỤ THỂ (${directiveTask.task_code || 'NV chỉ đạo'}):\n${directiveTask.content || rawTitle}`
  );

  if (directiveTask.source_citation) {
    sections.push(
      `2. TRÍCH DẪN NGUYÊN VĂN TỪ VĂN BẢN NGUỒN (${docInfoLine}):\n“${directiveTask.source_citation}”`
    );
  }

  sections.push(
    `${directiveTask.source_citation ? '3' : '2'}. THÔNG TIN GIAO NHIỆM VỤ:\n` +
      `- Chủ thể giao: ${directiveTask.issuing_body || 'Đảng ủy'}\n` +
      `- Văn bản chỉ đạo: ${docInfoLine}\n` +
      `- Cơ quan chủ trì thực hiện: ${agency || 'Chưa xác định'}\n` +
      `- Cơ quan phối hợp: ${coordText}\n` +
      `- Thời hạn hoàn thành: ${fmtDateVn(directiveTask.due_date)}\n` +
      `- Sản phẩm yêu cầu: ${directiveTask.required_product || 'Theo nội dung chỉ đạo'}` +
      (indicators ? `\n- Chỉ tiêu cụ thể:\n${indicators}` : '')
  );

  const actionStepNo = directiveTask.source_citation ? '4' : '3';
  const actionText = isOfficeLead
    ? `Trực tiếp triển khai, tham mưu thực hiện đầy đủ nội dung chỉ đạo nêu trên; hoàn thiện sản phẩm và báo cáo trình Lãnh đạo Văn phòng đúng thời hạn.`
    : `Theo dõi, đôn đốc ${agency} triển khai thực hiện, gửi báo cáo kết quả và tài liệu minh chứng đúng hạn; kiểm tra, đối chiếu nội dung và tham mưu tổng hợp trình Lãnh đạo Văn phòng.\n(Lưu ý: Hoàn thành nhiệm vụ theo dõi nội bộ không đồng nghĩa cơ quan thực hiện đã hoàn thành nhiệm vụ chỉ đạo gốc).`;

  sections.push(`${actionStepNo}. YÊU CẦU THỰC HIỆN CỦA CHUYÊN VIÊN:\n${actionText}`);

  const expectedOutput = directiveTask.required_product
    ? isOfficeLead
      ? directiveTask.required_product
      : `Báo cáo theo dõi, kiểm tra kết quả & tổng hợp sản phẩm: ${directiveTask.required_product}`
    : `Báo cáo kiểm tra, tổng hợp kết quả thực hiện nhiệm vụ [${directiveTask.task_code || ''}]`;

  return {
    title,
    description: sections.join('\n\n'),
    expectedOutput,
  };
}

const CLIENT_SECRET_REGEX = [
  /\bTUY[EỆ]T\s+M[AẬ]T\b/i,
  /\bT[OỐ]I\s+M[AẬ]T\b/i,
  /\bĐ[OỘ]\s+M[AẬ]T\s*[:-]\s*(M[AẬ]T|T[OỐ]I\s+M[AẬ]T|TUY[EỆ]T\s+M[AẬ]T)/i,
  /\bB[IÍ]\s+M[AẬ]T\s+NH[AÀ]\s+N[UƯ][OỚ]C\b/i,
  /(?:^|[\s_\-([])(MAT|TOI_MAT|TUYET_MAT|BAO_MAT_NN)(?:$|[\s_\-)\].])/i,
];

/**
 * Kiểm tra bảo mật ngay trên trình duyệt TRƯỚC KHI tải tệp lên cloud hoặc gửi AI
 */
export function checkClientDocumentSecurity({ securityLevel = 'noi_bo', title = '', fileName = '', docCode = '', text = '' }) {
  if (['mat', 'toi_mat', 'tuyet_mat'].includes(securityLevel)) {
    return {
      isSecret: true,
      reason: 'Tài liệu được phân loại MẬT / TỐI MẬT / TUYỆT MẬT. Hệ thống tuyệt đối không tải tệp lên Cloud và không gửi tới AI API.',
    };
  }
  const sample = [docCode, fileName, title, String(text || '').slice(0, 5000)].join('\n');
  for (const rx of CLIENT_SECRET_REGEX) {
    if (rx.test(sample)) {
      return {
        isSecret: true,
        reason: 'Phát hiện dấu hiệu tài liệu MẬT / BÍ MẬT NHÀ NƯỚC trong tên tệp hoặc nội dung. Hệ thống tự động chặn tải lên Cloud và chặn gửi AI.',
      };
    }
  }
  return { isSecret: false, reason: null };
}

/**
 * Tính SHA-256 phía client bằng Web Crypto API để kiểm tra trùng lặp trước khi tải lên
 */
export async function computeClientSha256(fileOrText) {
  let buffer;
  if (fileOrText instanceof File || fileOrText instanceof Blob) {
    buffer = await fileOrText.arrayBuffer();
  } else {
    buffer = new TextEncoder().encode(String(fileOrText || ''));
  }
  const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(hashBuffer))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Đọc file sang base64 (chỉ dùng cho tệp phi mật gửi phân tích PDF/ảnh trực tiếp)
 */
export function readFileAsBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Không thể đọc tệp tin.'));
    reader.readAsDataURL(file);
  });
}

/**
 * Trích xuất nội dung văn bản từ tệp TXT, DOCX, XLSX ngay trên trình duyệt
 * (PDF hỗ trợ gửi inline multimodal hoặc trích xuất nhanh; không gửi nếu là tài liệu mật)
 */
export async function extractTextFromFile(file) {
  if (!file) return '';
  const name = (file.name || '').toLowerCase();

  try {
    if (name.endsWith('.txt') || name.endsWith('.md') || name.endsWith('.csv') || file.type?.startsWith('text/')) {
      return await file.text();
    }

    if (name.endsWith('.docx')) {
      const arrayBuffer = await file.arrayBuffer();
      const zip = new PizZip(arrayBuffer);
      const docXml = zip.file('word/document.xml')?.asText() || '';
      const plain = docXml
        .replace(/<\/w:p>/g, '\n')
        .replace(/<\/w:tr>/g, '\n')
        .replace(/<\/w:tc>/g, ' | ')
        .replace(/<[^>]+>/g, '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      return plain;
    }

    if (name.endsWith('.xlsx') || name.endsWith('.xls')) {
      const arrayBuffer = await file.arrayBuffer();
      const wb = XLSX.read(arrayBuffer, { type: 'array' });
      const parts = wb.SheetNames.slice(0, 5).map((sheetName) => {
        const ws = wb.Sheets[sheetName];
        const csv = XLSX.utils.sheet_to_csv(ws, { blankrows: false });
        return `[Sheet: ${sheetName}]\n${csv}`;
      });
      return parts.join('\n\n').slice(0, 30000);
    }
  } catch (err) {
    console.warn('[extractTextFromFile] fallback:', err?.message);
  }
  return '';
}
