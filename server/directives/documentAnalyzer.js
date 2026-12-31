import { callGemini, parseAiJson } from './geminiClient.js';
import { computeDocumentFingerprint, evaluateDocumentSecurity } from './security.js';
import { downloadDriveFileAsBase64 } from './gdriveSync.js';
import { hasStagedClaudeResult, loadAnalysisContext, saveAnalysis } from './analysisStore.js';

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

  // Văn bản đã có kết quả Claude phân tích sẵn -> nhận vào mục chờ duyệt, không gọi Gemini
  const isSecretLevel = ['mat', 'toi_mat', 'tuyet_mat'].includes(existingDoc?.security_level);
  if (!forceReanalyze && !isSecretLevel && hasStagedClaudeResult(existingDoc)) {
    const saved = await saveAnalysis({
      db,
      documentId: existingDoc.id,
      existingDoc,
      parsed: existingDoc.ai_result,
      model: existingDoc.ai_model,
      profile,
      context: await loadAnalysisContext(db),
    });
    return {
      status: 'completed',
      fromCache: false,
      documentId: existingDoc.id,
      classification: saved.docClass,
      metadata: saved.meta,
      aiResult: existingDoc.ai_result,
      proposals: saved.proposals,
      model: existingDoc.ai_model,
    };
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
  const context = await loadAnalysisContext(db);
  const { openTasks, closedTasks, agencies } = context;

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
   LƯU Ý: Văn bản cấp trên giao "các cấp ủy, tổ chức đảng", "đảng ủy các xã, phường, đặc khu" hoặc có tên các đối tượng này trong phần cơ quan thực hiện, tổ chức thực hiện LÀ văn bản giao nhiệm vụ cho Đảng ủy xã -> "new_directive", KHÔNG xếp "informational". Phải đọc đến hết phần Tổ chức thực hiện và phụ lục trước khi kết luận.
2. TUYỆT ĐỐI KHÔNG suy diễn nội dung, thời hạn, cơ quan chịu trách nhiệm hoặc kết quả không có trong tài liệu (riêng cơ quan tham mưu được đề xuất theo quy tắc 7). Nếu tài liệu không ghi hạn hoàn thành -> để null.
   Nếu tài liệu CÓ ghi thời hạn: chép nguyên văn cụm từ thời hạn của chính nhiệm vụ đó vào "deadline_text" (ví dụ "trước ngày 10/4/2030", "trong tháng 8/2030") và ghi "due_date": "trước ngày X" là ngày liền trước ngày X; "trong tháng" hoặc "hết tháng" là ngày cuối tháng; "trong quý", "hết năm" là ngày cuối quý, cuối năm. Thời hạn định kỳ (hằng năm, hằng quý) thì ghi "deadline_text", để "due_date" null.
3. MỖI đề xuất nhiệm vụ hoặc liên kết PHẢI có trích dẫn nguyên văn ("citation_quote") và vị trí trang/mục/khoản cụ thể ("citation_location") từ tài liệu nguồn.
4. Đối chiếu với danh sách nhiệm vụ ĐANG THEO DÕI để KHÔNG tạo trùng: cùng một nghị quyết, chương trình, kế hoạch cấp trên (kể cả công văn của xã giao lại việc đó) thì chỉ có MỘT nhiệm vụ.
   - VĂN BẢN CỦA XÃ ĐÃ BAN HÀNH (ký hiệu /ĐU: kế hoạch, chương trình, nghị quyết, công văn triển khai của Ban Thường vụ, Ban Chấp hành Đảng ủy xã) để cụ thể hóa văn bản cấp trên -> phân loại "result_report", đúng MỘT đề xuất proposal_type = "attach_report", "is_final_product": true, "implements_doc_codes" là số hiệu các văn bản cấp trên được cụ thể hóa, "target_directive_task_id" là nhiệm vụ tương ứng nếu có. Không lập nhiệm vụ từ nội dung văn bản này. Dự thảo, tờ trình, báo cáo tiến độ thì "is_final_product": false.
   - Nếu văn bản nhắc lại, điều chỉnh, gia hạn hoặc hủy nhiệm vụ đã có -> gán "target_directive_task_id" tương ứng.
5. Nếu văn bản mới liên quan đến nhiệm vụ ĐÃ KẾT THÚC THEO DÕI và làm thay đổi trực tiếp kết quả đã xác nhận -> chỉ tạo đề xuất loại "reopen_review" (KHÔNG tự mở lại).
6. PHẠM VI THEO DÕI: hệ thống chỉ theo dõi việc CƠ QUAN NÀO THAM MƯU Ban Thường vụ Đảng ủy ban hành văn bản cụ thể hóa (kế hoạch, chương trình, công văn triển khai).
   - Mỗi nghị quyết, chỉ thị, kết luận, chương trình, kế hoạch của Trung ương, của tỉnh -> TỐI ĐA MỘT đề xuất "create_task", tên dạng "Tham mưu Ban Thường vụ Đảng ủy ban hành kế hoạch thực hiện ...", "required_product" là văn bản cần ban hành.
   - Công văn của xã giao tham mưu nhiều văn bản cấp trên -> mỗi văn bản cấp trên một đề xuất, ghi "source_doc_number" là số hiệu văn bản cấp trên đó.
   - KHÔNG lập nhiệm vụ cho từng chỉ tiêu, giải pháp, việc quán triệt, tuyên truyền, chế độ báo cáo trong văn bản.
   - Văn bản của Trung ương chỉ giao các tỉnh ủy, thành ủy, hoặc văn bản không yêu cầu xã ban hành văn bản -> "informational".
7. Cơ quan, thời hạn của nhiệm vụ:
   - Văn bản (hoặc công văn giao việc của xã) nêu rõ cơ quan tham mưu -> ghi "lead_agency_name", "lead_agency_basis": "van_ban".
   - Không nêu -> ĐỀ XUẤT một cơ quan trong danh mục theo chức năng: công tác xây dựng Đảng, tư tưởng, tổ chức, dân vận, hội quần chúng là Ban Xây dựng Đảng; kiểm tra, giám sát, kỷ luật là Ủy ban Kiểm tra; kinh tế, xã hội, đất đai, đầu tư là Ủy ban nhân dân xã; an ninh trật tự là Công an xã; quân sự, quốc phòng là Ban Chỉ huy Quân sự xã; ghi "lead_agency_basis": "de_xuat" và liệt kê "lead_agency" vào "missing_fields".
   - Thời hạn: chỉ ghi hạn có trong văn bản. Không ghi hạn -> "due_date": null, liệt kê "due_date" vào "missing_fields"; hệ thống sẽ tự đề xuất hạn và gắn nhãn đề xuất.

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
        "lead_agency_name": "Tên cơ quan tham mưu",
        "lead_agency_basis": "van_ban | de_xuat",
        "source_doc_number": "Số hiệu văn bản cấp trên cần cụ thể hóa nếu khác văn bản đang đọc, hoặc null",
        "implements_doc_codes": ["Chỉ dùng cho attach_report: số hiệu văn bản cấp trên mà văn bản của xã cụ thể hóa"],
        "coordinating_agency_names": ["Cơ quan phối hợp nếu có"],
        "supervising_leader_name": "Lãnh đạo phụ trách theo dõi nếu văn bản ghi, hoặc null",
        "due_date": "YYYY-MM-DD nếu văn bản ghi rõ, hoặc null",
        "deadline_text": "Cụm từ thời hạn chép nguyên văn từ văn bản, hoặc null",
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

    const saved = await saveAnalysis({
      db,
      documentId: targetDocId,
      existingDoc,
      parsed,
      model,
      profile,
      context,
      fallback: {
        docCode: effectiveDocCode,
        title: effectiveTitle,
        issuingAuthority: effectiveAuthority,
        issuedDate: effectiveIssuedDate,
        summary,
      },
    });

    return {
      status: 'completed',
      fromCache: false,
      documentId: targetDocId,
      classification: saved.docClass,
      classificationReason: parsed.classification_reason || '',
      metadata: saved.meta,
      aiResult: parsed,
      proposals: saved.proposals,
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
