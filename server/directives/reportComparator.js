import { callGemini, parseAiJson } from './geminiClient.js';
import { evaluateDocumentSecurity } from './security.js';
import { downloadDriveFileAsBase64 } from './gdriveSync.js';

const VALID_ASSESSMENTS = new Set([
  'meets_requirements',
  'partially_meets',
  'no_result',
  'missing_evidence',
  'data_conflict',
  'insufficient_basis',
]);

const ASSESSMENT_LABELS = {
  meets_requirements: 'Đáp ứng yêu cầu',
  partially_meets: 'Đáp ứng một phần',
  no_result: 'Chưa có kết quả',
  missing_evidence: 'Thiếu minh chứng',
  data_conflict: 'Có mâu thuẫn dữ liệu',
  insufficient_basis: 'Chưa đủ căn cứ đánh giá',
};

/**
 * Bước 4 (quy trình): sau khi AI đối chiếu, thông báo cho chuyên viên theo dõi & lãnh đạo Văn phòng.
 * - Đáp ứng yêu cầu -> nhắc trình xác nhận hoàn thành.
 * - Chưa đủ căn cứ -> thông báo để chuyên viên kiểm tra, bổ sung hoặc tiếp tục theo dõi.
 */
async function notifyComparisonResult({ db, task, assessment, missingItems = [], actorId = null }) {
  if (!task) return;
  const recipients = [task.monitor_specialist_id, task.office_leader_id].filter((id) => id && id !== actorId);
  if (recipients.length === 0) return;

  const ok = assessment === 'meets_requirements';
  const title = ok
    ? `✅ Báo cáo đáp ứng yêu cầu — chờ xác nhận [${task.task_code}]`
    : `🔎 Chưa đủ căn cứ xác định hoàn thành [${task.task_code}]`;
  const missingText = missingItems.slice(0, 3).join('; ');
  const body = ok
    ? `${task.title} — AI đối chiếu: Đáp ứng yêu cầu. Đề nghị kiểm tra, trình lãnh đạo xác nhận hoàn thành.`
    : `${task.title} — AI đối chiếu: ${ASSESSMENT_LABELS[assessment] || assessment}.${missingText ? ` Cần bổ sung: ${missingText}.` : ''} Đề nghị chuyên viên kiểm tra, bổ sung hoặc tiếp tục theo dõi.`;
  const url = `/directives?open=${task.id}`;

  for (const uid of recipients) {
    const { error } = await db.from('notifications').insert({
      recipient_id: uid,
      user_id: uid,
      title,
      body,
      message: body,
      type: 'task_updated',
      entity_type: 'directive_task',
      entity_id: task.id,
      url,
      related_url: url,
      is_read: false,
    });
    if (error) console.warn('[reportComparator notify]', error.message);
  }
}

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
    documentId = null,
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

  // Nạp văn bản nguồn đính kèm (nếu báo cáo được đồng bộ từ Google Drive / kho văn bản nguồn)
  let linkedDoc = null;
  const linkedDocId = documentId || reportRecord?.document_id || null;
  if (linkedDocId) {
    const { data: docData } = await db
      .from('directive_documents')
      .select('id, doc_code, title, issued_date, source_type, external_source_id, mime_type, extracted_text, security_level')
      .eq('id', linkedDocId)
      .maybeSingle();
    if (docData) {
      linkedDoc = docData;
      const docSec = evaluateDocumentSecurity({
        securityLevel: docData.security_level || securityLevel,
        allowAiProcessing,
        title: docData.title,
        docCode: docData.doc_code,
        textContent: docData.extracted_text || '',
      });
      if (!docSec.allowedForAi) {
        return { blocked: true, error: docSec.reason };
      }
    }
  }

  let effectiveFileData = fileData || null;
  const effectiveMimeType = mimeType || linkedDoc?.mime_type || 'application/pdf';
  const effectiveSummary = reportText || linkedDoc?.extracted_text || reportRecord?.summary || '';
  const effectiveReportNo = reportNumber || reportRecord?.report_number || linkedDoc?.doc_code || '';
  const effectiveReportDate = reportDate || reportRecord?.report_date || linkedDoc?.issued_date || '';
  const effectiveAgency = agencyName || reportRecord?.agency_name || '';

  // Nếu báo cáo/sản phẩm là PDF/Ảnh trên Google Drive chưa có text -> tải bytes trực tiếp cho Gemini đọc đối chiếu
  if (
    !effectiveFileData &&
    (!effectiveSummary || effectiveSummary.length < 150) &&
    linkedDoc?.source_type === 'gdrive' &&
    linkedDoc?.external_source_id &&
    (effectiveMimeType === 'application/pdf' || effectiveMimeType.startsWith('image/'))
  ) {
    try {
      effectiveFileData = await downloadDriveFileAsBase64(linkedDoc.external_source_id);
    } catch (dlErr) {
      console.warn('[reportComparator] Drive file download fallback:', dlErr?.message);
    }
  }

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
  "estimated_progress": 60,
  "ai_disclaimer": "Kết quả đối chiếu AI chỉ có giá trị tham khảo hỗ trợ thẩm định; việc xác nhận hoàn thành do người có thẩm quyền quyết định."
}
("estimated_progress": % khối lượng yêu cầu đã có kết quả THỰC TẾ theo báo cáo & minh chứng, số nguyên 0-100; không có căn cứ thì để null.)
`.trim();

  const { text: aiText, model } = await callGemini({
    prompt,
    fileData: effectiveFileData || null,
    mimeType: effectiveMimeType || 'application/pdf',
    temperature: 0.15,
    maxOutputTokens: 5120,
    modelPriority: 'smart',
    jsonMode: true,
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
    actor_id: profile?.id || null,
    actor_name: profile?.full_name || profile?.email || 'Hệ thống AI tự động',
    actor_role: profile?.role || 'system',
    action_type: 'ai_compare_report',
    summary: `AI đối chiếu báo cáo ${effectiveReportNo || '(không số)'} -> đánh giá tham khảo: ${assessment}`,
    after_data: {
      report_id: reportRecord?.id || null,
      overall_assessment: assessment,
      model,
    },
  });

  // Cập nhật tiến độ tham khảo (chỉ tăng, tối đa 95% — mức 100% dành cho lãnh đạo xác nhận hoàn thành)
  const matchedTask = candidateTasks.find((t) => t.id === matchedId) || null;
  let progressUpdated = null;
  const estimated = Number(parsed.estimated_progress);
  if (reportRecord?.id && matchedTask && Number.isFinite(estimated) && !matchedTask.tracking_closed) {
    const nextProgress = Math.min(95, Math.max(0, Math.round(estimated)));
    if (nextProgress > Number(matchedTask.progress || 0)) {
      const { error: progErr } = await db
        .from('directive_tasks')
        .update({ progress: nextProgress })
        .eq('id', matchedTask.id);
      if (!progErr) progressUpdated = nextProgress;
    }
  }

  // Thông báo kết quả đối chiếu cho chuyên viên theo dõi & lãnh đạo Văn phòng
  try {
    await notifyComparisonResult({
      db,
      task: matchedTask,
      assessment,
      missingItems: Array.isArray(parsed.missing_items) ? parsed.missing_items : [],
      actorId: profile?.id || null,
    });
  } catch (notifyErr) {
    console.warn('[reportComparator] notify failed:', notifyErr?.message);
  }

  return {
    matchedDirectiveTaskId: matchedId,
    overallAssessment: assessment,
    assessmentLabel: ASSESSMENT_LABELS[assessment] || assessment,
    comparison: parsed,
    supplementSuggestions: supplementText,
    progressUpdated,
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
    .select(`
      id, task_code, title, content, issuing_body, source_doc_number, source_doc_date,
      source_citation, source_page_section, lead_agency_name, coordinating_agency_names,
      assigned_date, due_date, required_product, business_status, progress, followup_notes, difficulties,
      source_document:directive_documents!directive_tasks_source_document_id_fkey(doc_code, title, issued_date, issuing_authority)
    `)
    .in('id', ids);

  if (error || !tasks?.length) {
    throw new Error('Không tìm thấy dữ liệu nhiệm vụ chỉ đạo để dự thảo.');
  }

  const prompt = `
Bạn là chuyên viên tổng hợp Văn phòng Đảng ủy xã Trà Bồng.
Hãy soạn DỰ THẢO Công văn đôn đốc thực hiện nhiệm vụ chỉ đạo THEO ĐÚNG MẪU CHÍNH THỨC CỦA VĂN PHÒNG ĐẢNG ỦY XÃ TRÀ BỒNG DƯỚI ĐÂY.

=== MẪU CÔNG VĂN ĐÔN ĐỐC CHUẨN (PHẢI GIỮ NGUYÊN CẤU TRÚC & VĂN PHONG) ===
ĐẢNG ỦY XÃ TRÀ BỒNG                         ĐẢNG CỘNG SẢN VIỆT NAM
VĂN PHÒNG                                    Trà Bồng, ngày ... tháng ... năm ...
*
Số ...-CV/VPĐU
về việc đôn đốc thực hiện [nội dung nhiệm vụ hoặc văn bản giao nhiệm vụ]

Kính gửi: [Cơ quan, đơn vị, cá nhân được giao nhiệm vụ].

Thực hiện ý kiến chỉ đạo của Thường trực Đảng ủy về việc theo dõi, đôn đốc thực hiện các nhiệm vụ được Đảng ủy, Ban Thường vụ Đảng ủy, Thường trực Đảng ủy giao; qua theo dõi, rà soát tiến độ thực hiện nhiệm vụ tại [tên loại, số, ký hiệu, ngày ban hành, cơ quan ban hành văn bản], đến nay, [tình hình, tiến độ thực hiện nhiệm vụ].

Để bảo đảm tiến độ, chất lượng và thời hạn hoàn thành nhiệm vụ theo chỉ đạo của cấp có thẩm quyền, Văn phòng Đảng ủy đề nghị [tên cơ quan, đơn vị, cá nhân được giao nhiệm vụ] quan tâm, tập trung triển khai thực hiện tốt các nội dung sau:

1. Khẩn trương triển khai thực hiện nhiệm vụ: [Nội dung nhiệm vụ được giao]; chủ động phối hợp với các cơ quan, đơn vị có liên quan trong quá trình thực hiện, bảo đảm chất lượng, tiến độ theo yêu cầu.

2. Hoàn thành nhiệm vụ chậm nhất ngày [thời hạn hoàn thành]; gửi [sản phẩm, kết quả thực hiện nhiệm vụ] và các hồ sơ, tài liệu có liên quan về Văn phòng Đảng ủy để tổng hợp, báo cáo Thường trực Đảng ủy.

3. Kịp thời cập nhật tiến độ, kết quả thực hiện nhiệm vụ trên hệ thống cơ sở dữ liệu theo dõi nhiệm vụ. Trường hợp có khó khăn, vướng mắc hoặc dự kiến không bảo đảm thời hạn hoàn thành, đề nghị chủ động báo cáo Thường trực Đảng ủy (qua Văn phòng Đảng ủy), nêu rõ nguyên nhân và đề xuất hướng giải quyết để xem xét, chỉ đạo.

Văn phòng Đảng ủy trân trọng đề nghị [tên cơ quan, đơn vị, cá nhân được giao nhiệm vụ] quan tâm phối hợp, triển khai thực hiện./.

Nơi nhận:                                            CHÁNH VĂN PHÒNG
- Như trên;
- Thường trực Đảng ủy (để b/c);
- VPĐU: CVP, PCVP, CV;
- Lưu VPĐU.

=== DỮ LIỆU NHIỆM VỤ CẦN ĐÔN ĐỐC (DỮ LIỆU THỰC TẾ TỪ CSDL) ===
${JSON.stringify(tasks, null, 2)}

=== GHI CHÚ BỔ SUNG CỦA VĂN PHÒNG ===
${extraNote || 'Không có'}

=== NGUYÊN TẮC BẮT BUỘC ===
1. Bám sát 100% bố cục và câu chữ của Mẫu chuẩn ở trên, chỉ thay các phần trong ngoặc vuông [...] bằng dữ liệu thực tế từ CSDL (định dạng ngày DD/MM/YYYY). Nếu trường nào chưa có trong CSDL thì giữ nguyên dấu "[...]" để Văn phòng tự điền, TUYỆT ĐỐI KHÔNG tự bịa số liệu hay ngày tháng.
2. Không thêm mở đầu dư thừa ngoài nội dung công văn mẫu.
3. Nếu đôn đốc nhiều nhiệm vụ cùng lúc, liệt kê rõ từng nhiệm vụ tại mục 1 và mục 2.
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
