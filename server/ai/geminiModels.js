import { GoogleGenerativeAI } from '@google/generative-ai';

/* global process */

/**
 * Thứ tự mô hình dùng chung cho toàn ứng dụng. Muốn đổi mô hình chỉ cần sửa tại đây.
 * Hạn mức của Google tính riêng cho từng mô hình, nên khi một mô hình hết lượt thì chuyển sang mô hình kế tiếp.
 *
 * - precise: đọc văn bản, đối chiếu báo cáo. Hydrogen đứng đầu vì ít trả lời sai khi không chắc chắn.
 * - smart:   trợ lý, tổng hợp, KPI, lịch công tác. Để dành lượt của Hydrogen cho nhóm precise.
 * - fast:    gợi ý ngắn, dùng nhiều lần trong ngày.
 */
export const MODEL_ORDER = {
  precise: ['gemini-4-hydrogen', 'gemini-helium', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-3.5-flash-lite'],
  smart: ['gemini-helium', 'gemini-3.8-flash', 'gemini-3.6-flash', 'gemini-4-hydrogen', 'gemini-3.5-flash-lite'],
  fast: ['gemini-3.5-flash-lite', 'gemini-3.6-flash', 'gemini-3.8-flash'],
};

const THINKING_LEVEL = { precise: 'high', smart: 'medium' };

// Hàm máy chủ trên Vercel chạy tối đa 300 giây: chừa thời gian để còn lưu kết quả.
const ATTEMPT_TIMEOUT_MS = 110_000;
const TOTAL_TIMEOUT_MS = 270_000;
const MIN_ATTEMPT_MS = 10_000;

export function getGeminiApiKey() {
  return process.env.GEMINI_API_KEY || process.env.VITE_GEMINI_API_KEY || '';
}

export function toFilePart(fileData, mimeType = 'application/pdf') {
  if (!fileData) return null;
  const data = fileData.includes(';base64,') ? fileData.split(';base64,')[1] : fileData;
  return { inlineData: { data, mimeType: mimeType || 'application/pdf' } };
}

/**
 * Gọi lần lượt các mô hình cho tới khi có kết quả dùng được.
 * Không đặt temperature (các mô hình mới bỏ qua) và không đặt trần số chữ trả lời:
 * trần này tính cả phần suy luận nên đặt thấp sẽ làm câu trả lời bị cắt giữa chừng.
 *
 * @param {(text: string) => any} [parse] Đọc kết quả; nếu báo lỗi thì chuyển sang mô hình kế tiếp.
 */
export async function runGemini({
  parts,
  priority = 'fast',
  preferredModel = null,
  systemInstruction,
  json = false,
  parse = (text) => text,
  label = 'gemini',
}) {
  const apiKey = getGeminiApiKey();
  if (!apiKey) throw new Error('Chưa cấu hình GEMINI_API_KEY trên máy chủ.');

  const order = MODEL_ORDER[priority] || MODEL_ORDER.fast;
  const models = order.includes(preferredModel)
    ? [preferredModel, ...order.filter((m) => m !== preferredModel)]
    : order;

  const thinkingLevel = THINKING_LEVEL[priority];
  const generationConfig = {
    ...(json ? { responseMimeType: 'application/json' } : {}),
    ...(thinkingLevel ? { thinkingConfig: { thinkingLevel } } : {}),
  };

  const genAI = new GoogleGenerativeAI(apiKey);
  const deadline = Date.now() + TOTAL_TIMEOUT_MS;
  let lastError = null;

  for (const model of models) {
    const timeout = Math.min(ATTEMPT_TIMEOUT_MS, deadline - Date.now());
    if (timeout < MIN_ATTEMPT_MS) break;
    try {
      const { response } = await genAI
        .getGenerativeModel({ model, generationConfig, systemInstruction }, { timeout })
        .generateContent({ contents: [{ role: 'user', parts: parts.filter(Boolean) }] });

      const text = response.text();
      if (response.candidates?.[0]?.finishReason === 'MAX_TOKENS') throw new Error('Câu trả lời bị cắt giữa chừng.');
      if (!text.trim()) throw new Error('Mô hình không trả về nội dung.');
      return { text, data: parse(text), model };
    } catch (error) {
      console.error(`[${label}] ${model} failed:`, error?.message);
      lastError = error;
      // Sai khóa hoặc bị cấm quyền thì mô hình khác cũng không dùng được.
      if (error?.status === 401 || error?.status === 403) break;
    }
  }

  throw lastError || new Error('Không thể kết nối tới dịch vụ Gemini AI.');
}
