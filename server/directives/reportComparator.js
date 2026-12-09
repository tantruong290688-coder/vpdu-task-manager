import { callGemini, parseAiJson } from './geminiClient.js';
import { evaluateDocumentSecurity } from './security.js';

const VALID_ASSESSMENTS = new Set([
  'meets_requirements',
  'partially_meets',
  'no_result',
  'missing_evidence',
  'data_conflict',
  'insufficient_basis',
]);

/**
 * Tiếp nhận báo cáo & AI đối chiếu kết quả theo từng yêu cầu, chỉ tiêu và minh chứng (Mục 8).
 * Nguyên tắc:
 * - Không căn cứ đơn thuần vào tên văn bản hay cụm từ "đã hoàn thành".
 * - AI KHÔNG tự động phê duyệt hoàn thành nhiệm vụ.
 */
export async function compareDirectiveReport({ auth, payload }) {
  const { db, profile } = auth;
  const {
    reportId = null,
    directiveTaskId = null,
    reportNumber = '',
    reportDate = null,
    agencyName = '',
    reportText = '',
    fileData = null,
    mimeType = '',
    securityLevel = 'noi_bo',
    allowAiProcessing = true,
  } = payload || {};

  // Kiểm tra bảo mật trước khi gửi AI
  const sec = evaluateDocumentSecurity({
    securityLevel,
    allowAiProcessing,
    docCode: reportNumber,
    textContent: reportText,
  });
  if (!sec.allowedForAi) {
    return { blocked: true, error: sec.reason };
  }

  // Nạp báo cáo nếu có reportId
  let reportRecord = null;
  if (reportId) {
    const { data, error } = await db
      .from('directive_reports')
      .select('*')
      .eq('id', reportId)
      .single();
    if (error || !data) throw new Error('Không tìm thấy báo cáo cần đối chiếu.');
    reportRecord = data;
  }

  const taskId = directiveTaskId || reportRecord?.directive_task_id || null;

  // Nếu chưa chỉ định nhiệm vụ -> tìm các nhiệm vụ chưa kết thúc để AI tự nhận diện khớp
  let candidateTasks = [];
  if (taskId) {
    const { data: task } = await db
      .from('directive_tasks')
      .select('*')
      .eq('id', taskId)
      .single();
    if (!task) throw new Error('Không tìm thấy nhiệm vụ chỉ đạo tương ứng.');
    candidateTasks = [task];
  } else {
    const { data: openTasks } = await db
      .from('directive_tasks')
      .select('*')
      .eq('tracking_closed', false)
      .not('business_status', 'in', '("cancelled","replaced")')
      .order('due_date', { ascending: true })
      .limit(60);
    candidateTasks = openTasks || [];
  }

  if (candidateTasks.length === 0) {
    throw new Error('Không có nhiệm vụ chỉ đạo đang theo dõi nào để đối chiếu.');
  }

  // Nạp minh chứng hiện có của nhiệm vụ (nếu đã xác định 1 nhiệm vụ)
  let evidences = [];
  if (taskId) {
    const { data: evs } = await db
      .from('directive_evidences')
      .select('id, title, description, file_name, mime_type, verification_status, created_at')
      .eq('directive_task_id', taskId);
    evidences = evs || [];
  }

  const effectiveSummary = reportText || reportRecord?.summary || '';
  const effectiveReportNo = reportNumber || reportRecord?.report_number || '';
  const effectiveReportDate = reportDate || reportRecord?.report_date || '';
  const effectiveAgency = agencyName || reportRecord?.agency_name || '';

  const prompt = `
Bạn là chuyên gia thẩm định báo cáo thực hiện nhiệm vụ chỉ đạo của Văn phòng Đảng ủy xã Trà Bồng.
Hãy đối chiếu báo cáo kết quả thực hiện dưới đây với nhiệm vụ chỉ đạo tương ứng (trong nhóm chưa kết thúc).

=== THÔNG TIN BÁO CÁO KẾT QUẢ ===
- Số báo cáo: ${effectiveReportNo || '(chưa ghi)'}
- Ngày báo cáo: ${effectiveReportDate || '(chưa ghi)'}
- Cơ quan báo cáo: ${effectiveAgency || '(chưa ghi)'}
- Nội dung báo cáo:
${effectiveSummary ? effectiveSummary.slice(0, 24000) : '(Xem tệp đính kèm)'}

=== TÀI LIỆU MINH CHỨNG ĐÃ NỘP ===
${JSON.stringify(evidences)}

=== NHIỆM VỤ CHỈ ĐẠO ĐỂ ĐỐI CHIẾU ===
${JSON.stringify(
  candidateTasks.map((t) => ({
    id: t.id,
    task_code: t.task_code,
    title: t.title,
    content: t.content,
    source_doc_number: t.source_doc_number,
    source_citation: t.source_citation,
    lead_agency_name: t.lead_agency_name,
    assigned_date: t.assigned_date,
    due_date: t.due_date,
    required_product: t.required_product,
    required_indicators: t.required_indicators,
  }))
)}

=== NGUYÊN TẮC THẨM ĐỊNH BẮT BUỘC ===
1. Đối chiếu lần lượt theo: Số/ký hiệu văn bản, Cơ quan thực hiện, Nội dung chỉ đạo, Thời gian/thời hạn, Sản phẩm phải hoàn thành, Chỉ tiêu được giao, Kết quả và minh chứng thực tế.
2. TUYỆT ĐỐI KHÔNG căn cứ đơn thuần vào tên văn bản hay cụm từ "đã hoàn thành", "đã triển khai xong" để kết luận đáp ứng yêu cầu nếu thiếu số liệu, sản phẩm hoặc minh chứng cụ thể.
3. Kết quả đánh giá (overall_assessment) CHỈ được chọn 1 trong 6 mức:
   - "meets_requirements": Đã có kết quả đáp ứng yêu cầu (có nội dung rõ + đủ minh chứng)
   - "partially_meets": Đáp ứng một phần
   - "no_result": Chưa có kết quả
   - "missing_evidence": Thiếu minh chứng
   - "data_conflict": Có mâu thuẫn dữ liệu
   - "insufficient_basis": Chưa đủ căn cứ đánh giá
4. Ghi rõ ghi chú: AI chỉ hỗ trợ đối chiếu, KHÔNG tự động phê duyệt hoàn thành nhiệm vụ.

=== ĐỊNH DẠNG ĐẦU RA (CHỈ JSON THUẦN, KHÔNG MARKDOWN) ===
{
  "matched_directive_task_id": "UUID nhiệm vụ khớp nhất từ danh sách trên",
  "match_confidence": 0.95,
  "overall_assessment": "meets_requirements | partially_meets | no_result | missing_evidence | data_conflict | insufficient_basis",
  "executive_summary": "Nhận xét tổng quát (2-3 câu, khách quan, nêu rõ điểm đạt và điểm còn thiếu).",
  "comparison_table": [
    {
      "criterion": "Tên tiêu chí/yêu cầu (Ví dụ: Thời hạn, Sản phẩm yêu cầu, Chỉ tiêu 1, Minh chứng...)",
      "directive_requirement": "Yêu cầu cụ thể trong văn bản chỉ đạo",
      "report_content": "Nội dung tương ứng có trong báo cáo (hoặc 'Không nêu trong báo cáo')",
      "evidence_status": "Có minh chứng phù hợp | Thiếu minh chứng | Chưa kiểm chứng",
      "status": "meets_requirements | partially_meets | no_result | missing_evidence | data_conflict | insufficient_basis",
      "note": "Phân tích chi tiết ngắn gọn"
    }
  ],
  "missing_items": ["Nội dung/minh chứng cần bổ sung 1", "Nội dung cần bổ sung 2"],
  "recommended_action": "Đề xuất hướng xử lý cụ thể cho Văn phòng Đảng ủy (trình xác nhận hoàn thành / yêu cầu bổ sung / tổ chức kiểm tra thực tế...)",
  "ai_disclaimer": "Kết quả đối chiếu AI chỉ có giá trị tham khảo hỗ trợ thẩm định; việc xác nhận hoàn thành do người có thẩm quyền quyết định."
}
`.trim();

  const { text: aiText, model } = await callGemini({
    prompt,
    fileData: fileData || null,
    mimeType: mimeType || 'application/pdf',
    temperature: 0.15,
    maxOutputTokens: 5120,
    modelPriority: 'smart',
  });

  const parsed = parseAiJson(aiText);
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('AI không trả về bảng đối chiếu hợp lệ. Vui lòng thẩm định thủ công.');
  }

  const assessment = VALID_ASSESSMENTS.has(parsed.overall_assessment)
    ? parsed.overall_assessment
    : 'insufficient_basis';

  const matchedId =
    taskId ||
    (candidateTasks.some((t) => t.id === parsed.matched_directive_task_id)
      ? parsed.matched_directive_task_id
      : candidateTasks[0].id);

  const supplementText = [
    ...(Array.isArray(parsed.missing_items) ? parsed.missing_items.map((i) => `- ${i}`) : []),
    parsed.recommended_action ? `\nHướng xử lý đề xuất: ${parsed.recommended_action}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  // Lưu kết quả đối chiếu vào directive_reports nếu có reportId (KHÔNG đổi trạng thái phê duyệt!)
  if (reportRecord?.id) {
    await db
      .from('directive_reports')
      .update({
        ai_comparison: parsed,
        ai_assessment: assessment,
        ai_supplement_suggestions: supplementText || null,
        ai_compared_at: new Date().toISOString(),
        ai_model: model,
      })
      .eq('id', reportRecord.id);
  }

  await db.from('directive_audit_logs').insert({
    directive_task_id: matchedId,
    actor_id: profile.id,
    actor_name: profile.full_name || profile.email,
    actor_role: profile.role,
    action_type: 'ai_compare_report',
    summary: `AI đối chiếu báo cáo ${effectiveReportNo || '(không số)'} -> đánh giá tham khảo: ${assessment}`,
    after_data: {
      report_id: reportRecord?.id || null,
      overall_assessment: assessment,
      model,
    },
  });

  return {
    matchedDirectiveTaskId: matchedId,
    overallAssessment: assessment,
    comparison: parsed,
    supplementSuggestions: supplementText,
    model,
  };
}

/**
 * AI soạn dự thảo văn bản/thông báo đôn đốc nhiệm vụ chỉ đạo (Mục 9 & 11).
 * Nguyên tắc: Chỉ soạn DỰ THẢO, KHÔNG tự động gửi hoặc phát hành văn bản chính thức.
 */
export async function draftUrgeDocument({ auth, payload }) {
  const { db, profile } = auth;
  const { directiveTaskIds = [], directiveTaskId = null, extraNote = '' } = payload || {};

  const ids = directiveTaskId ? [directiveTaskId] : Array.isArray(directiveTaskIds) ? directiveTaskIds : [];
  if (ids.length === 0) {
    throw new Error('Vui lòng chọn ít nhất 01 nhiệm vụ chỉ đạo cần soạn dự thảo đôn đốc.');
  }

  const { data: tasks, error } = await db
    .from('directive_tasks')
    .select(
      'id, task_code, title, content, issuing_body, source_doc_number, source_doc_date, lead_agency_name, coordinating_agency_names, assigned_date, due_date, required_product, business_status, progress, followup_notes, difficulties'
    )
    .in('id', ids);

  if (error || !tasks?.length) {
    throw new Error('Không tìm thấy dữ liệu nhiệm vụ chỉ đạo để dự thảo.');
  }

  const prompt = `
Bạn là chuyên viên tổng hợp Văn phòng Đảng ủy xã Trà Bồng.
Hãy soạn DỰ THẢO văn bản / công văn đôn đốc thực hiện nhiệm vụ chỉ đạo theo đúng thể thức và văn phong hành chính Đảng.

=== DANH SÁCH NHIỆM VỤ CẦN ĐÔN ĐỐC (DỮ LIỆU THỰC TẾ TỪ CSDL) ===
${JSON.stringify(tasks, null, 2)}

=== GHI CHÚ BỔ SUNG CỦA VĂN PHÒNG ===
${extraNote || 'Không có'}

=== NGUYÊN TẮC ===
1. Mở đầu PHẢI ghi rõ nhãn "[DỰ THẢO - CHƯA PHÁT HÀNH CHÍNH THỨC]".
2. Chỉ sử dụng số liệu, tên cơ quan, số văn bản, thời hạn có trong dữ liệu cung cấp; phần nào chưa có ghi "[bổ sung]".
3. Nêu rõ yêu cầu báo cáo kết quả, sản phẩm, minh chứng và đề nghị gửi về Văn phòng Đảng ủy xã Trà Bồng để tổng hợp báo cáo Thường trực / Ban Thường vụ Đảng ủy.
4. Trình bày gọn gàng bằng Markdown rõ ràng, có thể sao chép ngay để Lãnh đạo Văn phòng xem xét, ký duyệt.
`.trim();

  const { text, model } = await callGemini({
    prompt,
    temperature: 0.25,
    maxOutputTokens: 4096,
    modelPriority: 'smart',
  });

  await db.from('directive_audit_logs').insert({
    directive_task_id: tasks[0].id,
    actor_id: profile.id,
    actor_name: profile.full_name || profile.email,
    actor_role: profile.role,
    action_type: 'ai_draft_urge',
    summary: `AI soạn dự thảo đôn đốc cho ${tasks.length} nhiệm vụ chỉ đạo (${tasks.map((t) => t.task_code).join(', ')})`,
    after_data: { directive_task_ids: ids, model },
  });

  return { draft: text, model, tasksCount: tasks.length };
}
