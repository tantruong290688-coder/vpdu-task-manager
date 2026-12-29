import { callGemini, parseAiJson } from './geminiClient.js';
import { computeDocumentFingerprint, evaluateDocumentSecurity } from './security.js';
import { downloadDriveFileAsBase64 } from './gdriveSync.js';

const VALID_DOC_CLASSES = new Set([
  'new_directive',
  'reminder_existing',
  'amendment',
  'extension',
  'result_report',
  'evidence_submission',
  'cancel_or_replace',
  'informational',
]);

const VALID_PROPOSAL_TYPES = new Set([
  'create_task',
  'link_reminder',
  'amend_task',
  'extend_deadline',
  'attach_report',
  'attach_evidence',
  'cancel_or_replace',
  'reopen_review',
  'informational',
]);

/**
 * Quy trình xử lý văn bản đầu vào bằng AI (Mục 5 & 6):
 * Tiếp nhận -> Kiểm tra bảo mật -> Kiểm tra trùng lặp (SHA-256 + signature)
 * -> Kiểm tra cache kết quả đã phân tích -> AI phân loại 8 nhóm & bóc tách có trích dẫn nguyên văn
 * -> Đề xuất tạo mới / liên kết / cập nhật / đề xuất xem xét mở lại (không tự động mở lại hay tự phê duyệt)
 * -> Lưu vào directive_documents & directive_ai_proposals chờ Văn phòng xác nhận.
 */
export async function analyzeDirectiveDocument({ auth, payload }) {
  const { db, profile } = auth;
  const {
    documentId = null,
    docCode = '',
    title = '',
    category = 'chi_dao_dang_uy',
    issuingAuthority = '',
    issuedDate = null,
    summary = '',
    securityLevel = 'noi_bo',
    allowAiProcessing = false,
    extractedText = '',
    fileData = null,
    mimeType = '',
    fileName = '',
    forceReanalyze = false,
  } = payload || {};

  // 1. Nạp bản ghi hiện có nếu gọi theo documentId
  let existingDoc = null;
  if (documentId) {
    const { data, error } = await db
      .from('directive_documents')
      .select('*')
      .eq('id', documentId)
      .single();
    if (error || !data) {
      throw new Error('Không tìm thấy văn bản đầu vào tương ứng.');
    }
    if (data.is_deleted || data.storage_status === 'trashed') {
      throw new Error('Văn bản đã được chuyển vào Thùng rác — hệ thống không thực hiện phân tích AI.');
    }
    if (data.storage_status === 'archived' && !forceReanalyze) {
      return {
        status: 'archived',
        fromCache: true,
        message: 'Văn bản đã hoàn thành nhiệm vụ và chuyển sang trạng thái Lưu trữ, không tiếp tục phân tích định kỳ.',
        documentId: data.id,
        classification: data.doc_classification,
        aiResult: data.ai_result,
        proposals: [],
      };
    }
    existingDoc = data;
  }

  const effectiveSecurityLevel = existingDoc?.security_level || securityLevel;
  // Nếu tài liệu đang tồn tại trong kho ở trạng thái phi mật và người dùng xác nhận tường minh allowAiProcessing = true
  const userConfirmedAi = Boolean(allowAiProcessing);
  const effectiveAllowAi = existingDoc
    ? Boolean(existingDoc.allow_ai_processing) || userConfirmedAi
    : userConfirmedAi;
  const effectiveDocCode = existingDoc?.doc_code || docCode || '';
  const effectiveTitle = existingDoc?.title || title || fileName || 'Văn bản chưa đặt tiêu đề';
  const effectiveAuthority = existingDoc?.issuing_authority || issuingAuthority || '';
  const effectiveIssuedDate = existingDoc?.issued_date || issuedDate || null;
  const effectiveText = extractedText || existingDoc?.extracted_text || summary || '';
  const effectiveFileName = existingDoc?.file_name || fileName || '';
  let effectiveFileData = fileData || null;
  const effectiveMimeType = mimeType || existingDoc?.mime_type || 'application/pdf';

  // 2. KIỂM TRA BẢO MẬT BẮT BUỘC TRƯỚC KHI GỬI AI
  const secCheck = evaluateDocumentSecurity({
    securityLevel: effectiveSecurityLevel,
    allowAiProcessing: effectiveAllowAi,
    title: effectiveTitle,
    fileName: effectiveFileName,
    docCode: effectiveDocCode,
    textContent: effectiveText,
  });

  if (!secCheck.allowedForAi) {
    if (existingDoc) {
      await db
        .from('directive_documents')
        .update({
          ai_status: secCheck.allowedForCloud ? 'pending' : 'blocked_security',
          allow_ai_processing: false,
          ai_error: secCheck.reason,
        })
        .eq('id', existingDoc.id);
    }
    return {
      status: 'blocked_security',
      blocked: true,
      message: secCheck.reason,
      documentId: existingDoc?.id || null,
    };
  }

  // Nếu người dùng vừa xác nhận phi mật cho văn bản trong kho -> lưu dấu vết xác nhận bảo mật
  if (existingDoc && !existingDoc.allow_ai_processing && userConfirmedAi) {
    await db
      .from('directive_documents')
      .update({
        allow_ai_processing: true,
        security_checked_by: profile?.id || null,
        security_checked_at: new Date().toISOString(),
      })
      .eq('id', existingDoc.id);
  }

  // Nếu là tệp PDF/Ảnh đồng bộ từ Google Drive chưa có text trích xuất -> tải trực tiếp bytes từ Drive để Gemini đọc
  if (
    !effectiveFileData &&
    !effectiveText &&
    existingDoc?.source_type === 'gdrive' &&
    existingDoc?.external_source_id &&
    (effectiveMimeType === 'application/pdf' || effectiveMimeType.startsWith('image/'))
  ) {
    try {
      effectiveFileData = await downloadDriveFileAsBase64(existingDoc.external_source_id);
    } catch (dlErr) {
      console.warn('[documentAnalyzer] Drive PDF download fallback:', dlErr?.message);
    }
  }

  // Không có nội dung thì dừng: phân tích chỉ dựa vào tên văn bản sẽ tạo đề xuất không có căn cứ
  if (!effectiveFileData && !effectiveText.trim()) {
    const reason =
      existingDoc?.source_type === 'gdrive'
        ? 'Chưa đọc được tệp trên Google Drive (tệp có thể đã bị xóa, nằm trong thùng rác, chưa chia sẻ cho ứng dụng hoặc lớn hơn 8 MB). Chưa phân tích.'
        : 'Chưa có nội dung văn bản. Tải tệp lên hoặc dán nội dung rồi phân tích lại.';
    if (existingDoc) {
      await db.from('directive_documents').update({ ai_error: reason }).eq('id', existingDoc.id);
    }
    throw new Error(reason);
  }

  // 3. TÍNH SHA-256 + CHỮ KÝ CHUẨN HÓA ĐỂ CHỐNG TRÙNG LẶP & GHI NHỚ PHÂN TÍCH
  const { contentSha256, normalizedSignature } = computeDocumentFingerprint({
    docCode: effectiveDocCode,
    issuedDate: effectiveIssuedDate,
    issuingAuthority: effectiveAuthority,
    extractedText: effectiveText,
    fileBase64: effectiveFileData,
    title: effectiveTitle,
  });

  // Kiểm tra cache trên chính văn bản này (không phân tích lại nếu nội dung không đổi và đã thành công)
  if (
    existingDoc &&
    !forceReanalyze &&
    existingDoc.content_sha256 === contentSha256 &&
    ['completed', 'confirmed'].includes(existingDoc.ai_status) &&
    existingDoc.ai_result
  ) {
    const { data: cachedProposals } = await db
      .from('directive_ai_proposals')
      .select('*')
      .eq('document_id', existingDoc.id)
      .order('created_at', { ascending: true });

    return {
      status: 'cached',
      fromCache: true,
      message: 'Văn bản đã được phân tích thành công trước đó và nội dung không thay đổi. Hệ thống sử dụng lại kết quả đã lưu.',
      documentId: existingDoc.id,
      classification: existingDoc.doc_classification,
      aiResult: existingDoc.ai_result,
      proposals: cachedProposals || [],
    };
  }

  // Kiểm tra trùng lặp với văn bản khác đã tồn tại trong kho
  const dupFilter = normalizedSignature
    ? `content_sha256.eq.${contentSha256},normalized_signature.eq.${normalizedSignature}`
    : `content_sha256.eq.${contentSha256}`;

  const { data: duplicates } = await db
    .from('directive_documents')
    .select('id, doc_code, title, issued_date, ai_status, doc_classification, ai_result')
    .or(dupFilter)
    .limit(5);

  const duplicateDoc = (duplicates || []).find((d) => !existingDoc || d.id !== existingDoc.id);
  if (duplicateDoc && !forceReanalyze) {
    if (existingDoc) {
      await db
        .from('directive_documents')
        .update({
          content_sha256: contentSha256,
          normalized_signature: normalizedSignature,
          ai_status: 'skipped_duplicate',
          parent_document_id: duplicateDoc.id,
          ai_error: `Trùng lặp với văn bản đã có (${duplicateDoc.doc_code || duplicateDoc.title})`,
        })
        .eq('id', existingDoc.id);
    }

    return {
      status: 'duplicate',
      isDuplicate: true,
      duplicateDocument: duplicateDoc,
      message: `Văn bản trùng lặp với tài liệu đã tồn tại trong hệ thống (${duplicateDoc.doc_code || duplicateDoc.title}). Không tạo bản sao và không phân tích lại.`,
      documentId: existingDoc?.id || duplicateDoc.id,
    };
  }

  // Tạo hoặc cập nhật bản ghi document ở trạng thái processing
  let targetDocId = existingDoc?.id || null;
  if (!targetDocId) {
    const { data: insertedDoc, error: insErr } = await db
      .from('directive_documents')
      .insert({
        doc_code: effectiveDocCode || null,
        title: effectiveTitle,
        category,
        issuing_authority: effectiveAuthority || null,
        issued_date: effectiveIssuedDate || null,
        summary: summary || null,
        security_level: effectiveSecurityLevel,
        allow_ai_processing: true,
        security_checked_by: profile?.id || null,
        security_checked_at: new Date().toISOString(),
        extracted_text: effectiveText || null,
        content_sha256: contentSha256,
        normalized_signature: normalizedSignature,
        ai_status: 'processing',
        uploaded_by: profile?.id || null,
      })
      .select('id')
      .single();

    if (insErr) throw new Error('Không thể lưu văn bản vào cơ sở dữ liệu: ' + insErr.message);
    targetDocId = insertedDoc.id;
  } else {
    await db
      .from('directive_documents')
      .update({
        extracted_text: effectiveText || existingDoc.extracted_text,
        content_sha256: contentSha256,
        normalized_signature: normalizedSignature,
        ai_status: 'processing',
        ai_error: null,
      })
      .eq('id', targetDocId);
  }

  // 4. NẠP DANH SÁCH NHIỆM VỤ CHỈ ĐẠO ĐANG THEO DÕI (VÀ TÓM TẮT NHIỆM VỤ ĐÃ ĐÓNG ĐỂ ĐỐI CHIẾU TÁC ĐỘNG)
  // Lưu ý Mục 6: Nhiệm vụ đã kết thúc theo dõi KHÔNG đưa vào hàng đợi phân tích định kỳ,
  // chỉ cung cấp danh sách tối giản để AI phát hiện khi văn bản mới có ảnh hưởng trực tiếp đến kết quả đã xác nhận.
  const [openTasksRes, closedTasksRes, agenciesRes] = await Promise.all([
    db
      .from('directive_tasks')
      .select('id, task_code, title, content, issuing_body, source_doc_number, lead_agency_name, due_date, required_product, business_status')
      .eq('tracking_closed', false)
      .not('business_status', 'in', '("cancelled","replaced")')
      .order('created_at', { ascending: false })
      .limit(80),
    db
      .from('directive_tasks')
      .select('id, task_code, title, source_doc_number, lead_agency_name, completed_at')
      .eq('tracking_closed', true)
      .order('closed_at', { ascending: false })
      .limit(40),
    db
      .from('directive_agencies')
      .select('id, code, name, short_name')
      .eq('is_active', true)
      .order('sort_order', { ascending: true }),
  ]);

  const openTasks = openTasksRes.data || [];
  const closedTasks = closedTasksRes.data || [];
  const agencies = agenciesRes.data || [];

  const prompt = `
Bạn là chuyên gia phân tích văn bản chỉ đạo của Văn phòng Đảng ủy xã Trà Bồng.
Hãy đọc kỹ văn bản đầu vào (nội dung văn bản và/hoặc tệp đính kèm) và phân tích BẰNG NGỮ NGHĨA (không chỉ dựa vào tên tệp hay số ký hiệu).

=== THÔNG TIN KHAI BÁO VĂN BẢN ===
- Số, ký hiệu: ${effectiveDocCode || '(chưa khai báo - hãy trích xuất nếu có trong văn bản)'}
- Tiêu đề/Trích yếu: ${effectiveTitle}
- Nhóm văn bản: ${category}
- Cơ quan ban hành: ${effectiveAuthority || '(trích xuất nếu có)'}
- Ngày ban hành: ${effectiveIssuedDate || '(trích xuất YYYY-MM-DD nếu có)'}
- Tên tệp: ${effectiveFileName || 'Không có'}

=== NỘI DUNG VĂN BẢN ===
${effectiveText ? effectiveText.slice(0, 28000) : '(Xem trực tiếp nội dung tệp đính kèm)'}

=== DANH MỤC CƠ QUAN, ĐƠN VỊ TRỰC THUỘC ===
${JSON.stringify(agencies.map((a) => ({ id: a.id, name: a.name, short_name: a.short_name })))}

=== CÁC NHIỆM VỤ CHỈ ĐẠO ĐANG THEO DÕI (CHƯA KẾT THÚC) ===
${JSON.stringify(openTasks)}

=== CÁC NHIỆM VỤ ĐÃ KẾT THÚC THEO DÕI (CHỈ ĐỐI CHIẾU KHI CÓ TÁC ĐỘNG TRỰC TIẾP ĐẾN KẾT QUẢ ĐÃ XÁC NHẬN) ===
${JSON.stringify(closedTasks)}

=== QUY TẮC BẮT BUỘC ===
1. Phân loại văn bản vào ĐÚNG 1 trong 8 loại (doc_classification):
   - "new_directive": Văn bản giao nhiệm vụ mới
   - "reminder_existing": Văn bản nhắc lại / đôn đốc nhiệm vụ đã giao
   - "amendment": Văn bản điều chỉnh nội dung / cơ quan thực hiện nhiệm vụ
   - "extension": Văn bản gia hạn thời hạn nhiệm vụ
   - "result_report": Văn bản báo cáo kết quả thực hiện
   - "evidence_submission": Văn bản cung cấp tài liệu minh chứng
   - "cancel_or_replace": Văn bản hủy hoặc thay thế nhiệm vụ
   - "informational": Văn bản chỉ mang tính thông tin, không phát sinh nhiệm vụ
2. TUYỆT ĐỐI KHÔNG suy diễn nội dung, thời hạn, cơ quan chịu trách nhiệm hoặc kết quả không có trong tài liệu. Nếu tài liệu không ghi hạn hoàn thành -> để null.
3. MỖI đề xuất nhiệm vụ hoặc liên kết PHẢI có trích dẫn nguyên văn ("citation_quote") và vị trí trang/mục/khoản cụ thể ("citation_location") từ tài liệu nguồn.
4. Đối chiếu với danh sách nhiệm vụ ĐANG THEO DÕI để KHÔNG tạo trùng nhiệm vụ.
   - ĐẶC BIỆT CHÚ Ý: Nếu văn bản đầu vào là Kế hoạch, Chương trình hành động, Báo cáo, Đề án, Tờ trình, Quy chế hoặc văn bản đã được cơ quan tham mưu xây dựng/ban hành để thực hiện một nhiệm vụ ĐANG THEO DÕI -> phân loại "result_report" (hoặc "evidence_submission"), gán đúng "target_directive_task_id" của nhiệm vụ đó, đặt proposal_type = "attach_report" và ghi rõ "is_final_product": true nếu văn bản là sản phẩm hoàn chỉnh đáp ứng yêu cầu nhiệm vụ.
   - Nếu văn bản nhắc lại, điều chỉnh, gia hạn hoặc hủy nhiệm vụ đã có -> gán "target_directive_task_id" tương ứng.
5. Nếu văn bản mới liên quan đến nhiệm vụ ĐÃ KẾT THÚC THEO DÕI và làm thay đổi trực tiếp kết quả đã xác nhận -> chỉ tạo đề xuất loại "reopen_review" (KHÔNG tự mở lại).
6. Mỗi nhiệm vụ mới phải xác định đủ 6 nội dung: căn cứ giao nhiệm vụ (citation), nội dung nhiệm vụ (trọng tâm tham mưu xây dựng kế hoạch/văn bản gì cho BTV/Đảng ủy), cơ quan chủ trì/tham mưu, cơ quan phối hợp, thời hạn thực hiện, sản phẩm/kết quả cần đạt.
   Nếu văn bản KHÔNG ghi rõ cơ quan chủ trì hoặc thời hạn -> để null, liệt kê vào "missing_fields" và ghi "clarification_note" để Văn phòng Đảng ủy tham mưu cấp có thẩm quyền xem xét, chỉ đạo (TUYỆT ĐỐI không tự đoán).

=== ĐỊNH DẠNG ĐẦU RA (CHỈ TRẢ VỀ JSON THUẦN, KHÔNG MARKDOWN) ===
{
  "metadata": {
    "doc_code": "Số ký hiệu trích xuất được hoặc null",
    "title": "Trích yếu chuẩn xác",
    "issuing_authority": "Cơ quan ban hành hoặc null",
    "issued_date": "YYYY-MM-DD hoặc null",
    "extracted_summary": "Tóm tắt ngắn gọn nội dung văn bản (2-4 câu)"
  },
  "doc_classification": "new_directive | reminder_existing | amendment | extension | result_report | evidence_submission | cancel_or_replace | informational",
  "classification_reason": "Giải thích ngữ nghĩa vì sao phân loại như vậy",
  "proposals": [
    {
      "proposal_type": "create_task | link_reminder | amend_task | extend_deadline | attach_report | attach_evidence | cancel_or_replace | reopen_review | informational",
      "target_directive_task_id": "UUID nhiệm vụ cũ nếu liên quan, hoặc null",
      "confidence": 0.92,
      "rationale": "Lý do đề xuất và phân tích trùng lặp",
      "citation_quote": "Trích dẫn nguyên văn từ văn bản nguồn",
      "citation_location": "Trang X, Mục Y / Điều Z (hoặc Đoạn tương ứng)",
      "proposed_data": {
        "title": "Tên nhiệm vụ ngắn gọn, rõ việc (bắt đầu bằng động từ hành động)",
        "content": "Nội dung chỉ đạo chi tiết bám sát văn bản nguồn",
        "issuing_body": "Đảng ủy | Ban Thường vụ Đảng ủy | Thường trực Đảng ủy | Bí thư Đảng ủy | Phó Bí thư Đảng ủy | Khác",
        "lead_agency_id": "UUID từ danh mục cơ quan nếu khớp, hoặc null",
        "lead_agency_name": "Tên cơ quan chủ trì thực hiện đúng như văn bản ghi",
        "coordinating_agency_names": ["Cơ quan phối hợp nếu có"],
        "supervising_leader_name": "Lãnh đạo phụ trách theo dõi nếu văn bản ghi, hoặc null",
        "due_date": "YYYY-MM-DD nếu văn bản ghi rõ, hoặc null",
        "required_product": "Sản phẩm yêu cầu (báo cáo, kế hoạch, đề án...) nếu văn bản ghi, hoặc null",
        "required_indicators": ["Chỉ tiêu cụ thể 1 nếu có"],
        "missing_fields": ["lead_agency | due_date | required_product — các nội dung văn bản KHÔNG ghi rõ"],
        "clarification_note": "Gợi ý nội dung Văn phòng cần tham mưu làm rõ (nếu có), hoặc null",
        "is_final_product": true,
        "report_summary": "Nếu là văn bản sản phẩm/kế hoạch/báo cáo kết quả: tóm tắt ngắn gọn văn bản đã xây dựng đáp ứng nhiệm vụ"
      }
    }
  ]
}
`.trim();

  try {
    const { text: aiText, model } = await callGemini({
      prompt,
      fileData: effectiveFileData || null,
      mimeType: effectiveMimeType || 'application/pdf',
      temperature: 0.15,
      maxOutputTokens: 6144,
      modelPriority: 'smart',
      jsonMode: true,
    });

    const parsed = parseAiJson(aiText);
    if (!parsed || typeof parsed !== 'object') {
      throw new Error('AI trả về định dạng không hợp lệ. Văn phòng có thể nhập thủ công.');
    }

    const docClass = VALID_DOC_CLASSES.has(parsed.doc_classification)
      ? parsed.doc_classification
      : 'informational';

    const rawProposals = Array.isArray(parsed.proposals) ? parsed.proposals : [];
    const validTaskIds = new Set([...openTasks.map((t) => t.id), ...closedTasks.map((t) => t.id)]);
    const validAgencyMap = new Map(agencies.map((a) => [a.id, a]));

    // Xóa các proposal pending cũ của document này nếu chạy phân tích lại
    await db
      .from('directive_ai_proposals')
      .delete()
      .eq('document_id', targetDocId)
      .eq('status', 'pending');

    const proposalRows = rawProposals.map((p) => {
      const pType = VALID_PROPOSAL_TYPES.has(p.proposal_type) ? p.proposal_type : 'informational';
      const targetId = p.target_directive_task_id && validTaskIds.has(p.target_directive_task_id)
        ? p.target_directive_task_id
        : null;
      const pData = p.proposed_data && typeof p.proposed_data === 'object' ? { ...p.proposed_data } : {};

      // Khớp agency_id an toàn
      if (pData.lead_agency_id && !validAgencyMap.has(pData.lead_agency_id)) {
        pData.lead_agency_id = null;
      }
      if (!pData.lead_agency_id && pData.lead_agency_name) {
        const lower = String(pData.lead_agency_name).toLowerCase();
        const found = agencies.find(
          (a) =>
            lower.includes(a.name.toLowerCase()) ||
            (a.short_name && lower.includes(a.short_name.toLowerCase()))
        );
        if (found) pData.lead_agency_id = found.id;
      }

      // Bước 2 (quy trình): ghi nhận nhiệm vụ chưa xác định rõ trách nhiệm hoặc thời hạn để Văn phòng tham mưu
      if (pType === 'create_task') {
        const allowed = new Set(['lead_agency', 'due_date', 'required_product']);
        const missing = new Set(
          (Array.isArray(pData.missing_fields) ? pData.missing_fields : []).filter((f) => allowed.has(f))
        );
        const leadName = String(pData.lead_agency_name || '').trim();
        if (!leadName || /chưa xác định|không rõ|null/i.test(leadName)) {
          missing.add('lead_agency');
          pData.lead_agency_name = null;
        }
        if (!pData.due_date || !/^\d{4}-\d{2}-\d{2}$/.test(String(pData.due_date))) {
          missing.add('due_date');
          pData.due_date = null;
        }
        if (!String(pData.required_product || '').trim()) missing.add('required_product');
        pData.missing_fields = [...missing];
        pData.needs_clarification = missing.has('lead_agency') || missing.has('due_date');
      }

      return {
        document_id: targetDocId,
        proposal_type: pType,
        target_directive_task_id: targetId,
        proposed_data: pData,
        citation_quote: p.citation_quote || null,
        citation_location: p.citation_location || null,
        confidence: Number.isFinite(Number(p.confidence)) ? Math.min(1, Math.max(0, Number(p.confidence))) : null,
        rationale: p.rationale || parsed.classification_reason || null,
        status: 'pending',
      };
    });

    let insertedProposals = [];
    if (proposalRows.length > 0) {
      const { data: insProps, error: propErr } = await db
        .from('directive_ai_proposals')
        .insert(proposalRows)
        .select('*');
      if (propErr) console.error('[directive_ai_proposals insert]', propErr.message);
      insertedProposals = insProps || [];
    }

    // Cập nhật metadata & lưu kết quả AI vào directive_documents (ghi nhớ để không phân tích lại)
    const meta = parsed.metadata || {};
    await db
      .from('directive_documents')
      .update({
        doc_code: existingDoc?.doc_code || meta.doc_code || effectiveDocCode || null,
        title: existingDoc?.title || meta.title || effectiveTitle,
        issuing_authority: existingDoc?.issuing_authority || meta.issuing_authority || effectiveAuthority || null,
        issued_date: existingDoc?.issued_date || (meta.issued_date && /^\d{4}-\d{2}-\d{2}$/.test(meta.issued_date) ? meta.issued_date : null) || effectiveIssuedDate || null,
        summary: existingDoc?.summary || meta.extracted_summary || summary || null,
        doc_classification: docClass,
        ai_status: 'completed',
        ai_result: parsed,
        ai_model: model,
        ai_processed_at: new Date().toISOString(),
        ai_error: null,
      })
      .eq('id', targetDocId);

    // Ghi nhật ký kiểm toán phân tích AI
    const clarifyCount = proposalRows.filter((r) => r.proposed_data?.needs_clarification).length;
    await db.from('directive_audit_logs').insert({
      document_id: targetDocId,
      actor_id: profile?.id || null,
      actor_name: profile?.full_name || profile?.email || 'Hệ thống AI tự động',
      actor_role: profile?.role || 'system',
      action_type: 'ai_analyze_document',
      summary: `AI phân tích văn bản "${effectiveTitle}" -> phân loại: ${docClass}, ${insertedProposals.length} đề xuất chờ Văn phòng xác nhận${clarifyCount ? `, ${clarifyCount} nhiệm vụ chưa rõ trách nhiệm/thời hạn cần tham mưu` : ''}`,
      after_data: { doc_classification: docClass, proposals_count: insertedProposals.length, needs_clarification: clarifyCount, model },
    });

    return {
      status: 'completed',
      fromCache: false,
      documentId: targetDocId,
      classification: docClass,
      classificationReason: parsed.classification_reason || '',
      metadata: meta,
      aiResult: parsed,
      proposals: insertedProposals,
      model,
    };
  } catch (error) {
    await db
      .from('directive_documents')
      .update({
        ai_status: 'failed',
        ai_error: error.message || 'Lỗi phân tích AI',
      })
      .eq('id', targetDocId);
    throw error;
  }
}
