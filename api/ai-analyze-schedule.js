import { GoogleGenerativeAI } from '@google/generative-ai';
import { createClient } from '@supabase/supabase-js';
import { getGeminiModelList } from '../server/directives/geminiClient.js';

/* global process */

// Bộ nhớ đệm cho Rate Limiting
const rateLimit = new Map();

// Xác thực user qua Supabase access token (Bearer). Trả về user hoặc null.
async function verifyUser(req) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.split(' ')[1];
  const url  = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const anon = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
  if (!url || !anon) return null;
  const client = createClient(url, anon, { auth: { persistSession: false } });
  const { data: { user }, error } = await client.auth.getUser(token);
  if (error || !user) return null;
  return user;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method Not Allowed' });
  }

  // Bắt buộc đăng nhập: chặn lạm dụng proxy AI / tiêu quota Gemini.
  const user = await verifyUser(req);
  if (!user) {
    return res.status(401).json({ error: 'Unauthorized: vui lòng đăng nhập để sử dụng AI' });
  }

  // BẢO MẬT: Rate limiting đơn giản (Chống lạm dụng AI quota)
  const now = Date.now();
  const userHits = rateLimit.get(user.id) || [];
  const recentHits = userHits.filter(time => now - time < 60000); // 1 phút
  if (recentHits.length >= 10) { // Tối đa 10 request / phút / user
    return res.status(429).json({ error: 'Quá nhiều yêu cầu AI. Vui lòng thử lại sau 1 phút.' });
  }
  recentHits.push(now);
  rateLimit.set(user.id, recentHits);

  const { rawText, fileData, mimeType, currentWeek, currentYear, userRole } = req.body;
  const apiKey = process.env.GEMINI_API_KEY || process.env.VITE_GEMINI_API_KEY;

  if (!apiKey) {
    return res.status(500).json({ error: 'Gemini API Key is not configured.' });
  }

  if (!rawText && !fileData) {
    return res.status(400).json({ error: 'Vui lòng cung cấp nội dung chữ hoặc tệp đính kèm (PDF/Ảnh) để AI phân tích.' });
  }

  // BẢO MẬT & AN TOÀN: Giới hạn đầu vào để tránh lạm dụng
  if (rawText && rawText.length > 20000) {
    return res.status(400).json({ error: 'Nội dung văn bản quá dài, vượt quá giới hạn an toàn.' });
  }
  if (fileData && fileData.length > 10 * 1024 * 1024) { // Max ~7.5MB base64
    return res.status(400).json({ error: 'Kích thước tệp đính kèm vượt mức cho phép phân tích.' });
  }

  // Danh sách models chuẩn hóa tập trung (ưu tiên mô hình miễn phí thông minh nhất)
  const candidateModels = getGeminiModelList('smart');

  let filePart = null;
  if (fileData) {
    try {
      const base64Data = fileData.includes(';base64,') 
        ? fileData.split(';base64,')[1] 
        : fileData;
      
      filePart = {
        inlineData: {
          data: base64Data,
          mimeType: mimeType || 'application/pdf'
        }
      };
    } catch (e) {
      console.error('Lỗi giải mã fileData cho lịch:', e);
    }
  }

  const systemPrompt = `Bạn là trợ lý AI chuyên phân tích lịch công tác cho Văn phòng Đảng ủy cấp xã.
Nhiệm vụ của bạn là bóc tách sự kiện từ văn bản thô (giấy mời, thông báo, kế hoạch) và chuyển thành dữ liệu JSON.

HƯỚNG DẪN QUAN TRỌNG:
1. NẾU SỰ KIỆN KÉO DÀI NHIỀU NGÀY: Bạn PHẢI tách thành nhiều đối tượng JSON riêng biệt, mỗi đối tượng tương ứng với 1 ngày.
   - Ví dụ: "Từ ngày 20 đến 22/5" -> Phải tạo 3 dòng cho ngày 20, 21, 22.
   - Nếu văn bản không nói rõ nội dung của các ngày ở giữa, hãy điền content: "Tiếp tục tham dự theo chương trình/kế hoạch".
2. TÍNH TOÁN TUẦN/NĂM:
   - Dựa vào ngày bóc tách được (ví dụ 20/05/2026), hãy tự tính toán \`week_number\` (số tuần trong năm) và \`year\`. Nếu văn bản không có năm, dùng currentYear: ${currentYear}.
   - Ghi chú: Tuần bắt đầu từ Thứ Hai.
3. CHUẨN HÓA DỮ LIỆU:
   - \`work_time\`: Chuẩn hóa về định dạng HHhMM (ví dụ: "7h30", "14h00"). Nếu là "Cả ngày", để "Cả ngày". Nếu không có, để trống "".
   - \`work_date\`: Chuẩn hóa về DD/MM/YYYY.
   - \`weekday\`: Bắt buộc là một trong: "Thứ Hai", "Thứ Ba", "Thứ Tư", "Thứ Năm", "Thứ Sáu", "Thứ Bảy", "Chủ nhật".
   - \`session\`: "Sáng", "Chiều", hoặc "Cả ngày". Tự suy luận từ giờ (trước 12h là Sáng).
4. QUY TẮC CHỦ TRÌ (CHAIR) VÀ THAM DỰ:
   - "Bí thư Đảng ủy" hoặc "Đ/c Hoàng Anh Ngọc" -> chair: "Đ/c Bí thư"
   - "Phó Bí thư Thường trực Đảng ủy" hoặc "Đ/c Lê Thị Hồng Hải" -> chair: "Đ/c Phó Bí thư"
   - "Phó Bí thư Đảng ủy, Chủ tịch UBND" -> chair: "Phó Bí thư"
   - "Thường trực Đảng ủy" -> chair: "TTĐU", leader_attendees: ["Đ/c Bí thư", "Đ/c Phó Bí thư"]
   - NẾU văn bản ghi "Đại diện Thường trực" hoặc "Đại diện lãnh đạo", thì KHÔNG gán cứng \`chair\`, mà gán \`requires_assignment\`: true, \`assignment_note\`: "Cần phân công đại diện".
5. LOẠI HÌNH (type): "Hội nghị", "Họp", "Làm việc", "Kiểm tra", "Tiếp dân", "Nghỉ", "Khác".

CẤU TRÚC JSON BẮT BUỘC (Trả về MẢNG các object, không kèm Markdown code block):
[
  {
    "week_number": <number>,
    "year": <number>,
    "work_date": "DD/MM/YYYY",
    "weekday": "Thứ...",
    "work_time": "HHhMM",
    "session": "Sáng/Chiều/Cả ngày",
    "content": "Nội dung...",
    "chair": "...",
    "participants": "...",
    "location": "...",
    "preparation": "...",
    "type": "Hội nghị",
    "leader_attendees": ["...", "..."],
    "requires_assignment": <boolean>,
    "assignment_note": "...",
    "source_excerpt": "Trích đoạn ngắn văn bản gốc làm căn cứ",
    "original_date_range": "Nếu sự kiện kéo dài, ghi khoảng thời gian gốc ở đây",
    "ai_confidence": <number từ 0 đến 1, nếu chắc chắn thì 0.9 - 1>
  }
]
CHỈ TRẢ VỀ JSON, KHÔNG CÓ BẤT KỲ VĂN BẢN NÀO KHÁC.`;

  let lastError = null;

  for (const modelName of candidateModels) {
    try {
      const genAI = new GoogleGenerativeAI(apiKey);
      const model = genAI.getGenerativeModel({ 
        model: modelName,
        generationConfig: {
          responseMimeType: "application/json",
        }
      });

      const parts = [];
      parts.push({ text: systemPrompt });
      if (rawText) {
        parts.push({ text: "\n\n=== VĂN BẢN CẦN PHÂN TÍCH ===\n" + rawText });
      }
      if (filePart) {
        parts.push(filePart);
        parts.push({ text: "\n\nHãy đọc kỹ tệp đính kèm và trích xuất lịch họp sang danh sách đối tượng JSON theo hướng dẫn hệ thống." });
      }

      const result = await model.generateContent({
        contents: [
          { role: 'user', parts: parts }
        ]
      });

      const responseText = result.response.text();
      // Chắc chắn trả về mảng JSON
      const parsedJSON = JSON.parse(responseText);

      return res.status(200).json({ 
        success: true, 
        data: parsedJSON, 
        model: modelName 
      });

    } catch (error) {
      console.error(`[AI-Parse] Attempt with ${modelName} failed:`, error.message);
      lastError = error;
      
      // Chỉ dừng fallback khi lỗi là sai API Key hoặc bị cấm quyền (401, 403).
      // Tiếp tục thử model dự phòng nếu gặp 429 (hết quota), 503 (quá tải), 500 hoặc 404.
      if (error.status === 401 || error.status === 403) {
        break; // Lỗi 401/403 không cần thử model khác
      }
    }
  }

  return res.status(500).json({ 
    success: false,
    error: 'Hệ thống AI chưa phân tích được văn bản, vui lòng thử lại sau ít phút.',
    details: lastError?.message
  });
}
