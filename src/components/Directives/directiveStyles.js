// Kiểu dáng dùng chung cho các màn hình theo dõi nhiệm vụ chỉ đạo (chữ to, ít màu, dễ đọc)
export const INPUT_CLS =
  'w-full min-h-[44px] px-3.5 py-2.5 rounded-xl bg-white dark:bg-slate-900 border border-slate-300 dark:border-slate-700 text-[15px] text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-red-500/30 focus:border-red-600 disabled:opacity-60';

export const BUTTON_CLS = {
  primary: 'bg-[#b91c1c] hover:bg-[#991b1b] text-white border-transparent',
  plain:
    'bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200 border-slate-300 dark:border-slate-700',
  quiet: 'bg-transparent hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 border-transparent underline underline-offset-2',
};

export const TONE_TEXT = {
  late: 'text-red-700 dark:text-red-400 font-bold',
  soon: 'text-amber-700 dark:text-amber-400 font-bold',
  done: 'text-emerald-700 dark:text-emerald-400 font-bold',
};

export const STATUS_TAG = {
  late: 'bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-200',
  soon: 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200',
  review: 'bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-200',
  done: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200',
  ok: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200',
  pending: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200',
  paused: 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400',
  stopped: 'bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400',
};

export const DELAY_REASONS = [
  'Chờ cấp trên hướng dẫn',
  'Chờ cơ quan phối hợp',
  'Chậm tham mưu',
  'Đã làm xong, cập nhật muộn',
];

export const PRODUCT_SUGGESTIONS = ['Kế hoạch', 'Báo cáo', 'Biên bản', 'Văn bản triển khai'];
export const SKIP_REASONS = ['Chỉ để biết', 'Trùng việc khác', 'Không thuộc trách nhiệm của xã'];

export const errorText = (err) => {
  const msg = err?.message || '';
  if (/schema cache|column .* does not exist/i.test(msg)) {
    return 'Cơ sở dữ liệu chưa được bổ sung cấu trúc mới (migration 053). Chưa lưu được.';
  }
  if (/row-level security|permission denied|0 rows|multiple \(or no\) rows/i.test(msg)) {
    return 'Tài khoản này chưa có quyền thực hiện thao tác vừa chọn.';
  }
  return msg || 'Chưa lưu được. Kiểm tra kết nối mạng rồi thử lại.';
};
