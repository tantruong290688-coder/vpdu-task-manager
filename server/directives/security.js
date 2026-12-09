import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

/* global process, Buffer */

export const SECRET_SECURITY_LEVELS = new Set(['mat', 'toi_mat', 'tuyet_mat']);

// Mẫu nhận diện dấu hiệu tài liệu mật / bí mật nhà nước trong tiêu đề, tên tệp hoặc nội dung đầu vào
const SECRET_PATTERNS = [
  /\bTUY[EỆ]T\s+M[AẬ]T\b/i,
  /\bT[OỐ]I\s+M[AẬ]T\b/i,
  /\bĐ[OỘ]\s+M[AẬ]T\s*[:-]\s*(M[AẬ]T|T[OỐ]I\s+M[AẬ]T|TUY[EỆ]T\s+M[AẬ]T)/i,
  /\bB[IÍ]\s+M[AẬ]T\s+NH[AÀ]\s+N[UƯ][OỚ]C\b/i,
  /\bKH[OÔ]NG\s+PH[OỔ]\s+BI[EẾ]N\s+RA\s+NGO[AÀ]I\b/i,
  /(?:^|[\s_\-([])(MAT|TOI_MAT|TUYET_MAT|BAO_MAT_NN)(?:$|[\s_\-)\].])/i,
  /^\s*M[AẬ]T\s*$/m,
];

/**
 * Kiểm tra phạm vi bảo mật trước khi gửi tài liệu lên AI API hoặc dịch vụ cloud bên ngoài.
 */
export function evaluateDocumentSecurity({
  securityLevel = 'noi_bo',
  allowAiProcessing = false,
  title = '',
  fileName = '',
  docCode = '',
  textContent = '',
} = {}) {
  const normalizedLevel = String(securityLevel || 'noi_bo').toLowerCase();

  if (SECRET_SECURITY_LEVELS.has(normalizedLevel)) {
    return {
      allowedForAi: false,
      allowedForCloud: false,
      reason: `Tài liệu có độ mật "${normalizedLevel}" thuộc phạm vi bảo mật. Hệ thống tuyệt đối chặn gửi tới AI API và dịch vụ lưu trữ cloud thông thường.`,
      detectedLevel: normalizedLevel,
    };
  }

  // Quét dấu hiệu văn bản mật trong tên tệp, số ký hiệu, tiêu đề và phần đầu nội dung
  const sample = [docCode, fileName, title, String(textContent || '').slice(0, 6000)].join('\n');
  for (const regex of SECRET_PATTERNS) {
    if (regex.test(sample)) {
      return {
        allowedForAi: false,
        allowedForCloud: false,
        reason: 'Phát hiện dấu hiệu nội dung MẬT / TỐI MẬT / TUYỆT MẬT / BÍ MẬT NHÀ NƯỚC trong văn bản. Hệ thống tự động chặn xử lý bằng AI và dịch vụ cloud.',
        detectedLevel: 'mat',
      };
    }
  }

  if (!allowAiProcessing) {
    return {
      allowedForAi: false,
      allowedForCloud: true,
      reason: 'Tài liệu chưa được xác nhận phạm vi bảo mật cho phép AI xử lý (allow_ai_processing = false).',
      detectedLevel: normalizedLevel,
    };
  }

  return {
    allowedForAi: true,
    allowedForCloud: true,
    reason: null,
    detectedLevel: normalizedLevel,
  };
}

/**
 * Chuẩn hóa nội dung văn bản để tính hash ổn định và chống trùng lặp
 */
export function normalizeTextForHash(text = '') {
  return String(text || '')
    .normalize('NFC')
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim()
    .toLowerCase();
}

/**
 * Tính SHA-256 kết hợp số ký hiệu + ngày ban hành + cơ quan ban hành + nội dung chuẩn hóa (hoặc bytes tệp)
 */
export function computeDocumentFingerprint({
  docCode = '',
  issuedDate = '',
  issuingAuthority = '',
  extractedText = '',
  fileBase64 = '',
  title = '',
} = {}) {
  const normCode = normalizeTextForHash(docCode).replace(/\s+/g, '');
  const normDate = String(issuedDate || '').trim().slice(0, 10);
  const normAuth = normalizeTextForHash(issuingAuthority);
  const normContent = normalizeTextForHash(extractedText || title);

  const normalizedSignature = [normCode, normDate, normAuth].filter(Boolean).join('|') || null;

  const hasher = crypto.createHash('sha256');
  hasher.update(normCode + '\n');
  hasher.update(normDate + '\n');
  hasher.update(normAuth + '\n');
  if (fileBase64) {
    const pureBase64 = fileBase64.includes(';base64,') ? fileBase64.split(';base64,')[1] : fileBase64;
    hasher.update(Buffer.from(pureBase64, 'base64'));
  }
  hasher.update(normContent);

  return {
    contentSha256: hasher.digest('hex'),
    normalizedSignature,
  };
}

/**
 * Lấy Supabase Service Client dùng trên server
 */
export function getServiceClient() {
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !serviceKey) {
    throw new Error('Thiếu cấu hình SUPABASE_URL hoặc SUPABASE_SERVICE_ROLE_KEY trên máy chủ');
  }
  return createClient(url, serviceKey, {
    auth: { autoRefreshToken: false, persistSession: false },
  });
}

/**
 * Xác thực Bearer JWT và nạp hồ sơ phân quyền thực tế từ bảng public.profiles (nguồn tin cậy phía máy chủ)
 */
export async function loadAuthContext(req) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.split(' ')[1];
  const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const anon = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
  if (!url || !anon) return null;

  const authClient = createClient(url, anon, { auth: { persistSession: false } });
  const { data: { user }, error } = await authClient.auth.getUser(token);
  if (error || !user) return null;

  const db = getServiceClient();
  const { data: profile } = await db
    .from('profiles')
    .select('id, full_name, email, role, position, can_manage_directives, can_approve_directives, agency_id')
    .eq('id', user.id)
    .single();

  if (!profile) return null;

  return {
    user,
    profile,
    db,
    isAdmin: profile.role === 'admin',
    isManager: profile.role === 'manager',
    isViewer: profile.role === 'viewer',
    isAgency: profile.role === 'agency',
    canManageDirectives:
      profile.role === 'admin' ||
      profile.role === 'manager' ||
      Boolean(profile.can_manage_directives),
    // Quản trị kỹ thuật KHÔNG mặc nhiên có quyền phê duyệt nghiệp vụ
    canApproveDirectives: Boolean(profile.can_approve_directives),
  };
}

/**
 * Chuẩn hóa ngày hiện tại theo múi giờ Asia/Ho_Chi_Minh (YYYY-MM-DD)
 */
export function getVietnamDateInfo(date = new Date()) {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
  const parts = Object.fromEntries(fmt.formatToParts(date).map(p => [p.type, p.value]));
  const todayStr = `${parts.year}-${parts.month}-${parts.day}`;
  const hhmm = `${parts.hour}:${parts.minute}`;
  return { todayStr, hhmm, year: Number(parts.year), month: Number(parts.month), day: Number(parts.day) };
}

export function addDaysToDateStr(dateStr, days) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}
