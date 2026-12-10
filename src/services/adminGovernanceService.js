import { supabase } from '../lib/supabase';

export async function callAdminGovernanceApi(action, payload = {}) {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const token = session?.access_token;

  const res = await fetch('/api/admin', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ action, userData: payload }),
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) {
    throw new Error(json.error || `Lỗi máy chủ (${res.status})`);
  }
  return json;
}

export function formatBytes(bytes) {
  if (bytes == null || Number.isNaN(Number(bytes))) return '—';
  const n = Number(bytes);
  if (n === 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(units.length - 1, Math.floor(Math.log(Math.abs(n)) / Math.log(1024)));
  return `${(n / 1024 ** i).toFixed(i === 0 ? 0 : 2)} ${units[i]}`;
}

export const ISSUING_GROUP_OPTIONS = [
  { value: 'dang_uy', label: 'Đảng ủy' },
  { value: 'btv_dang_uy', label: 'Ban Thường vụ Đảng ủy' },
  { value: 'tt_dang_uy', label: 'Thường trực Đảng ủy' },
  { value: 'vp_dang_uy', label: 'Văn phòng Đảng ủy' },
  { value: 'co_quan_khac', label: 'Cơ quan, đơn vị khác' },
];

export const DOC_ROLE_OPTIONS = [
  { value: 'assignment', label: 'Văn bản giao nhiệm vụ' },
  { value: 'directive', label: 'Văn bản chỉ đạo' },
  { value: 'conclusion', label: 'Kết luận / Nghị quyết' },
  { value: 'result_report', label: 'Báo cáo kết quả' },
  { value: 'evidence', label: 'Văn bản minh chứng' },
  { value: 'informational', label: 'Văn bản thông tin' },
];

export const STORAGE_STATUS_MAP = {
  active: { label: 'Đang theo dõi', cls: 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-900/30 dark:text-blue-300' },
  archived: { label: 'Đã lưu trữ', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-300' },
  trashed: { label: 'Trong thùng rác', cls: 'bg-red-50 text-red-700 border-red-200 dark:bg-red-900/30 dark:text-red-300' },
};

export const AI_STATUS_ADMIN_MAP = {
  pending: { label: 'Chưa phân tích', cls: 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300' },
  processing: { label: 'Đang xử lý', cls: 'bg-amber-50 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300' },
  completed: { label: 'Đã phân tích AI', cls: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300' },
  confirmed: { label: 'Đã xác nhận AI', cls: 'bg-green-100 text-green-800 dark:bg-green-900/30 dark:text-green-300' },
  failed: { label: 'Xử lý lỗi', cls: 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-300' },
  blocked_security: { label: 'Chặn AI (Mật)', cls: 'bg-rose-100 text-rose-800 dark:bg-rose-900/30 dark:text-rose-300' },
  skipped_duplicate: { label: 'Bỏ qua (Trùng)', cls: 'bg-purple-50 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300' },
};
