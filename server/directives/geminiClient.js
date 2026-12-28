import { runGemini, toFilePart } from '../ai/geminiModels.js';

const DEFAULT_SYSTEM_INSTRUCTION =
  'Bạn là chuyên gia tham mưu, theo dõi văn bản chỉ đạo của Văn phòng Đảng ủy xã Trà Bồng. TUYỆT ĐỐI KHÔNG suy diễn nội dung, thời hạn, trách nhiệm hoặc số liệu không có trong tài liệu hoặc dữ liệu cung cấp. Luôn trích dẫn căn cứ rõ ràng.';

/**
 * Gọi Gemini cho phân hệ nhiệm vụ chỉ đạo. Thứ tự mô hình đặt tại server/ai/geminiModels.js
 */
export async function callGemini({
  prompt,
  systemInstruction,
  fileData = null,
  mimeType = 'application/pdf',
  modelPriority = 'smart',
  preferredModel = null,
}) {
  const { text, model } = await runGemini({
    parts: [{ text: prompt }, toFilePart(fileData, mimeType)],
    priority: modelPriority,
    preferredModel,
    systemInstruction: systemInstruction || DEFAULT_SYSTEM_INSTRUCTION,
    label: 'directive-gemini',
  });
  return { text, model };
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
