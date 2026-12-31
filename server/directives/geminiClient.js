import { GoogleGenerativeAI } from '@google/generative-ai';

/* global process */

const DEFAULT_SMART_MODELS = [
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
];
const DEFAULT_FAST_MODELS = [
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
  'gemini-3.5-flash-lite',
  'gemini-2.5-flash-lite',
  'gemini-2.5-flash',
];

// Các mô hình thế hệ mới có suy luận nội bộ: không ép temperature/trần output thấp để tránh cắt câu trả lời
const REASONING_MODELS = new Set([
  'gemini-helium',
  'gemini-4-hydrogen',
  'gemini-3.8-flash',
  'gemini-3.6-flash',
]);

export function isReasoningGeminiModel(modelName) {
  return REASONING_MODELS.has(modelName);
}

const ATTEMPT_TIMEOUT_MS = 90_000;
// Sau thời gian này không thử thêm mô hình khác, để kịp ghi nhận lỗi trước khi máy chủ ngắt lượt chạy
const TOTAL_BUDGET_MS = 100_000;

function parseEnvModels(raw) {
  if (!raw || typeof raw !== 'string') return [];
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Lấy danh sách mô hình Gemini tập trung cho toàn hệ thống.
 * Hỗ trợ ghi đè linh hoạt trên Vercel qua biến môi trường:
 * - GEMINI_SMART_MODELS (VD: "gemini-3.8-flash,gemini-2.5-flash")
 * - GEMINI_FAST_MODELS  (VD: "gemini-3.5-flash-lite,gemini-2.5-flash-lite")
 */
export function getGeminiModelList(priority = 'smart', preferredModel = null) {
  const envSmart = parseEnvModels(process.env.GEMINI_SMART_MODELS);
  const envFast = parseEnvModels(process.env.GEMINI_FAST_MODELS);
  const baseModels =
    priority === 'smart'
      ? (envSmart.length > 0 ? envSmart : DEFAULT_SMART_MODELS)
      : (envFast.length > 0 ? envFast : DEFAULT_FAST_MODELS);

  if (preferredModel && baseModels.includes(preferredModel)) {
    return [preferredModel, ...baseModels.filter((m) => m !== preferredModel)];
  }
  return [...baseModels];
}

/**
 * Tái sử dụng duy nhất GEMINI_API_KEY hiện có trên Vercel với cơ chế fallback ổn định
 */
export async function callGemini({
  prompt,
  systemInstruction,
  fileData = null,
  mimeType = 'application/pdf',
  temperature = 0.2,
  maxOutputTokens = 4096,
  modelPriority = 'smart',
  preferredModel = null,
  jsonMode = false,
}) {
  const apiKey = process.env.GEMINI_API_KEY || process.env.VITE_GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('Chưa cấu hình GEMINI_API_KEY trên máy chủ.');
  }

  const candidateModels = getGeminiModelList(modelPriority, preferredModel);

  let filePart = null;
  if (fileData) {
    const pureBase64 = fileData.includes(';base64,') ? fileData.split(';base64,')[1] : fileData;
    filePart = {
      inlineData: {
        data: pureBase64,
        mimeType: mimeType || 'application/pdf',
      },
    };
  }

  let lastError = null;
  const genAI = new GoogleGenerativeAI(apiKey);

  const startedAt = Date.now();
  for (const modelName of candidateModels) {
    if (lastError && Date.now() - startedAt > TOTAL_BUDGET_MS) break;
    try {
      const isReasoning = REASONING_MODELS.has(modelName);
      const generationConfig = {};
      if (!isReasoning) {
        generationConfig.temperature = Number.isFinite(Number(temperature)) ? Number(temperature) : 0.2;
        if (maxOutputTokens && Number.isFinite(Number(maxOutputTokens))) {
          generationConfig.maxOutputTokens = Number(maxOutputTokens);
        }
      }
      if (jsonMode) {
        generationConfig.responseMimeType = 'application/json';
      }

      const model = genAI.getGenerativeModel(
        {
          model: modelName,
          generationConfig,
          systemInstruction:
            systemInstruction ||
            'Bạn là chuyên gia tham mưu, theo dõi văn bản chỉ đạo của Văn phòng Đảng ủy xã Trà Bồng. TUYỆT ĐỐI KHÔNG suy diễn nội dung, thời hạn, trách nhiệm hoặc số liệu không có trong tài liệu hoặc dữ liệu cung cấp. Luôn trích dẫn căn cứ rõ ràng.',
        },
        { timeout: ATTEMPT_TIMEOUT_MS }
      );

      const result = filePart
        ? await model.generateContent([prompt, filePart])
        : await model.generateContent(prompt);

      const text = result.response.text();
      if (!text || !text.trim()) throw new Error('Mô hình trả về nội dung trống.');
      return { text, model: modelName };
    } catch (error) {
      console.error(`[directive-gemini] ${modelName} failed:`, error?.message);
      lastError = error;
      if (error?.status === 401 || error?.status === 403) {
        break;
      }
    }
  }

  throw lastError || new Error('Không thể kết nối tới dịch vụ Gemini AI.');
}

/**
 * Parse JSON từ phản hồi AI an toàn (hỗ trợ loại bỏ markdown fence và tìm JSON block)
 */
export function parseAiJson(text, fallback = null) {
  if (!text || typeof text !== 'string') return fallback;
  const cleaned = text.replace(/```json\s*/gi, '').replace(/```\s*/g, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    const startObj = cleaned.indexOf('{');
    const endObj = cleaned.lastIndexOf('}');
    if (startObj !== -1 && endObj > startObj) {
      try {
        return JSON.parse(cleaned.slice(startObj, endObj + 1));
      } catch {
        // continue
      }
    }
    const startArr = cleaned.indexOf('[');
    const endArr = cleaned.lastIndexOf(']');
    if (startArr !== -1 && endArr > startArr) {
      try {
        return JSON.parse(cleaned.slice(startArr, endArr + 1));
      } catch {
        // continue
      }
    }
    return fallback;
  }
}
