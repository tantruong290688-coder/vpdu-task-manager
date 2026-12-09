import { GoogleGenerativeAI } from '@google/generative-ai';

/* global process */

const DEFAULT_SMART_MODELS = ['gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash'];
const DEFAULT_FAST_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.5-flash', 'gemini-2.5-flash'];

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
}) {
  const apiKey = process.env.GEMINI_API_KEY || process.env.VITE_GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('Chưa cấu hình GEMINI_API_KEY trên máy chủ.');
  }

  const baseModels = modelPriority === 'smart' ? DEFAULT_SMART_MODELS : DEFAULT_FAST_MODELS;
  const candidateModels =
    preferredModel && baseModels.includes(preferredModel)
      ? [preferredModel, ...baseModels.filter((m) => m !== preferredModel)]
      : baseModels;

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

  for (const modelName of candidateModels) {
    try {
      const generationConfig = {
        temperature: Number.isFinite(Number(temperature)) ? Number(temperature) : 0.2,
      };
      if (maxOutputTokens && Number.isFinite(Number(maxOutputTokens))) {
        generationConfig.maxOutputTokens = Number(maxOutputTokens);
      }

      const model = genAI.getGenerativeModel({
        model: modelName,
        generationConfig,
        systemInstruction:
          systemInstruction ||
          'Bạn là chuyên gia tham mưu, theo dõi văn bản chỉ đạo của Văn phòng Đảng ủy xã Trà Bồng. TUYỆT ĐỐI KHÔNG suy diễn nội dung, thời hạn, trách nhiệm hoặc số liệu không có trong tài liệu hoặc dữ liệu cung cấp. Luôn trích dẫn căn cứ rõ ràng.',
      });

      const result = filePart
        ? await model.generateContent([prompt, filePart])
        : await model.generateContent(prompt);

      const text = result.response.text();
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
