import { isIsoDate, parseDeadlinePhrase, resolveDueDate, suggestDueDate } from './dueDate.js';
import { findImplementedTask, implementedCodes } from '../../src/lib/directiveMatching.js';

export const VALID_DOC_CLASSES = new Set([
  'new_directive',
  'reminder_existing',
  'amendment',
  'extension',
  'result_report',
  'evidence_submission',
  'cancel_or_replace',
  'informational',
]);

export const VALID_PROPOSAL_TYPES = new Set([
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

const DATED_TYPES = new Set(['create_task', 'amend_task', 'extend_deadline']);

/** Bỏ chữ "Số" thừa ở đầu số, ký hiệu văn bản ("Số 01-KH/ĐU" -> "01-KH/ĐU"). */
export function cleanDocCode(value) {
  return String(value || '').normalize('NFC').replace(/^\s*số\s*[:.]?\s*(?=[\d-])/i, '').trim() || null;
}

/**
 * Chuẩn hóa kết quả phân tích (của Gemini hoặc Claude) thành các đề xuất CHỜ DUYỆT.
 * Hàm thuần, không ghi dữ liệu.
 */
export function buildProposalRows({
  parsed,
  documentId,
  agencies = [],
  validTaskIds = new Set(),
  openTasks = [],
  docCode = '',
  now = Date.now(),
}) {
  const agencyMap = new Map(agencies.map((a) => [a.id, a]));
  const rawProposals = Array.isArray(parsed?.proposals) ? parsed.proposals : [];

  const rows = rawProposals.map((p) => {
    const pType = VALID_PROPOSAL_TYPES.has(p.proposal_type) ? p.proposal_type : 'informational';
    let targetId = validTaskIds.has(p.target_directive_task_id) ? p.target_directive_task_id : null;
    const pData = p.proposed_data && typeof p.proposed_data === 'object' ? { ...p.proposed_data } : {};

    // Khớp agency_id an toàn
    if (pData.lead_agency_id && !agencyMap.has(pData.lead_agency_id)) pData.lead_agency_id = null;
    if (!pData.lead_agency_id && pData.lead_agency_name) {
      const lower = String(pData.lead_agency_name).toLowerCase();
      const found = agencies.find(
        (a) =>
          lower.includes(a.name.toLowerCase()) || (a.short_name && lower.includes(a.short_name.toLowerCase()))
      );
      if (found) pData.lead_agency_id = found.id;
    }

    // Quy đổi thời hạn theo đúng cụm từ trong văn bản
    if (DATED_TYPES.has(pType)) {
      const due = resolveDueDate({
        deadlineText: pData.deadline_text,
        dueDate: pData.due_date,
        quote: p.citation_quote,
      });
      pData.due_date = due.dueDate;
      pData.deadline_text = due.deadlineText;
    }

    // Ghi nhận nội dung văn bản không nêu rõ để Văn phòng tham mưu
    if (pType === 'create_task') {
      const allowed = new Set(['lead_agency', 'due_date', 'required_product']);
      const missing = new Set(
        (Array.isArray(pData.missing_fields) ? pData.missing_fields : []).filter((f) => allowed.has(f))
      );
      const leadName = String(pData.lead_agency_name || '').trim();
      if (!leadName || /chưa xác định|không rõ|null/i.test(leadName)) {
        missing.add('lead_agency');
        pData.lead_agency_name = null;
        pData.lead_agency_id = null;
      }
      if (pData.due_date) missing.delete('due_date');
      else missing.add('due_date');
      if (!String(pData.required_product || '').trim()) missing.add('required_product');
      pData.missing_fields = [...missing];

      // Phân biệt rõ điều văn bản ghi với điều hệ thống đề xuất, để người duyệt biết mà quyết định
      if (pData.lead_agency_name) {
        pData.lead_agency_basis = pData.lead_agency_basis === 'de_xuat' ? 'de_xuat' : 'van_ban';
      }
      // Văn bản cụ thể hóa đã ban hành rồi thì không cần đề xuất hạn nữa
      if (!pData.due_date && !pData.product_document?.doc_code) pData.due_date = suggestDueDate(now);
      if (pData.due_date) pData.due_basis = parseDeadlinePhrase(pData.deadline_text) ? 'van_ban' : 'de_xuat';
      pData.needs_clarification = missing.has('lead_agency');
    }

    // Văn bản của Ban Thường vụ đã ban hành: tìm việc tham mưu tương ứng theo số hiệu văn bản cấp trên
    if (pType === 'attach_report' && !targetId) {
      const codes = implementedCodes({
        proposedData: pData,
        quote: p.citation_quote,
        docTitle: parsed?.metadata?.title,
        docCode: docCode || parsed?.metadata?.doc_code,
      });
      pData.implements_doc_codes = codes;
      targetId = findImplementedTask(codes, openTasks)?.id || null;
    }

    const confidence = p.confidence == null ? NaN : Number(p.confidence);
    return {
      document_id: documentId,
      proposal_type: pType,
      target_directive_task_id: targetId,
      proposed_data: pData,
      citation_quote: p.citation_quote || null,
      citation_location: p.citation_location || null,
      confidence: Number.isFinite(confidence) ? Math.min(1, Math.max(0, confidence)) : null,
      rationale: p.rationale || parsed?.classification_reason || null,
      status: 'pending',
    };
  });

  // Không có đề xuất nào vẫn phải có người xem lại, tránh bỏ sót nhiệm vụ
  if (rows.length === 0) {
    rows.push({
      document_id: documentId,
      proposal_type: 'informational',
      target_directive_task_id: null,
      proposed_data: { title: 'AI nhận định văn bản không phát sinh nhiệm vụ, đề nghị kiểm tra lại' },
      citation_quote: null,
      citation_location: null,
      confidence: null,
      rationale: parsed?.classification_reason || null,
      status: 'pending',
    });
  }
  return rows;
}

/** Nạp nhiệm vụ và danh mục cơ quan dùng để đối chiếu kết quả phân tích. */
export async function loadAnalysisContext(db) {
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
  return {
    openTasks: openTasksRes.data || [],
    closedTasks: closedTasksRes.data || [],
    agencies: agenciesRes.data || [],
  };
}

/**
 * Lưu kết quả phân tích vào hệ thống: đề xuất ở trạng thái chờ duyệt, thông tin văn bản và nhật ký.
 * KHÔNG tạo nhiệm vụ, KHÔNG ghi hoàn thành; việc đó chỉ diễn ra khi Văn phòng bấm Xác nhận.
 */
export async function saveAnalysis({
  db,
  documentId,
  existingDoc = null,
  parsed,
  model,
  profile = null,
  context,
  fallback = {},
}) {
  const docClass = VALID_DOC_CLASSES.has(parsed.doc_classification) ? parsed.doc_classification : 'informational';
  const rows = buildProposalRows({
    parsed,
    documentId,
    agencies: context.agencies,
    validTaskIds: new Set([...context.openTasks, ...context.closedTasks].map((t) => t.id)),
    openTasks: context.openTasks,
    docCode: existingDoc?.doc_code || fallback.docCode || '',
  });

  // Thêm đề xuất mới trước, chỉ xóa đề xuất chờ duyệt cũ khi đã lưu thành công
  const { data: inserted, error: propErr } = await db.from('directive_ai_proposals').insert(rows).select('*');
  if (propErr) throw new Error('Không lưu được đề xuất phân tích: ' + propErr.message);
  const proposals = inserted || [];
  const { error: delErr } = await db
    .from('directive_ai_proposals')
    .delete()
    .eq('document_id', documentId)
    .eq('status', 'pending')
    .not('id', 'in', `(${proposals.map((p) => p.id).join(',')})`);
  if (delErr) console.error('[directive_ai_proposals delete]', delErr.message);

  const meta = parsed.metadata || {};
  const { error: docErr } = await db
    .from('directive_documents')
    .update({
      doc_code: cleanDocCode(existingDoc?.doc_code || meta.doc_code || fallback.docCode),
      title: existingDoc?.title || meta.title || fallback.title,
      issuing_authority: existingDoc?.issuing_authority || meta.issuing_authority || fallback.issuingAuthority || null,
      issued_date:
        existingDoc?.issued_date || (isIsoDate(meta.issued_date) ? meta.issued_date : null) || fallback.issuedDate || null,
      summary: existingDoc?.summary || meta.extracted_summary || fallback.summary || null,
      doc_classification: docClass,
      ai_status: 'completed',
      ai_result: parsed,
      ai_model: model,
      ai_processed_at: new Date().toISOString(),
      ai_error: null,
    })
    .eq('id', documentId);
  if (docErr) throw new Error('Không cập nhật được văn bản: ' + docErr.message);

  const clarifyCount = rows.filter((r) => r.proposed_data?.needs_clarification).length;
  await db.from('directive_audit_logs').insert({
    document_id: documentId,
    actor_id: profile?.id || null,
    actor_name: profile?.full_name || profile?.email || 'Hệ thống AI tự động',
    actor_role: profile?.role || 'system',
    action_type: 'ai_analyze_document',
    summary: `AI phân tích văn bản "${existingDoc?.title || meta.title || fallback.title}" -> phân loại: ${docClass}, ${proposals.length} đề xuất chờ Văn phòng xác nhận${clarifyCount ? `, ${clarifyCount} việc chưa rõ cơ quan tham mưu` : ''}`,
    after_data: { doc_classification: docClass, proposals_count: proposals.length, needs_clarification: clarifyCount, model },
  });

  return { docClass, meta, proposals };
}

/**
 * Kết quả do Claude phân tích được ghi sẵn vào văn bản theo quy ước:
 *   ai_status = 'pending', ai_model bắt đầu bằng "claude", ai_result = JSON cùng cấu trúc với Gemini.
 * Khi bấm Đồng bộ, hệ thống nhận các kết quả này vào mục chờ duyệt, không gọi Gemini cho văn bản đó.
 */
export function hasStagedClaudeResult(doc) {
  return Boolean(
    doc?.ai_status === 'pending' &&
      /^claude/i.test(String(doc.ai_model || '')) &&
      doc.ai_result &&
      typeof doc.ai_result === 'object' &&
      Array.isArray(doc.ai_result.proposals)
  );
}

export async function importStagedClaudeResults({ db, profile = null }) {
  const result = { imported: 0, proposals: 0, failed: 0, errors: [] };
  const { data: docs, error } = await db
    .from('directive_documents')
    .select('*')
    .eq('ai_status', 'pending')
    .ilike('ai_model', 'claude%')
    .eq('is_deleted', false)
    .not('security_level', 'in', '("mat","toi_mat","tuyet_mat")')
    .order('created_at', { ascending: true })
    .limit(100);
  if (error) {
    result.errors.push(`Không đọc được kết quả Claude: ${error.message}`);
    return result;
  }

  const staged = docs || [];
  if (staged.length === 0) return result;
  const context = await loadAnalysisContext(db);

  for (const doc of staged) {
    try {
      if (!hasStagedClaudeResult(doc)) throw new Error('kết quả Claude không đúng cấu trúc');
      // Giữ chỗ trước khi ghi: hai người bấm đồng bộ cùng lúc thì mỗi văn bản chỉ một lượt được nhận
      const { data: claimed, error: claimErr } = await db
        .from('directive_documents')
        .update({ ai_status: 'processing' })
        .eq('id', doc.id)
        .eq('ai_status', 'pending')
        .select('id');
      if (claimErr) throw new Error('không giữ chỗ được văn bản: ' + claimErr.message);
      if (!claimed?.length) continue;
      const saved = await saveAnalysis({
        db,
        documentId: doc.id,
        existingDoc: doc,
        parsed: doc.ai_result,
        model: doc.ai_model,
        profile,
        context,
      });
      result.imported++;
      result.proposals += saved.proposals.length;
    } catch (err) {
      result.failed++;
      result.errors.push(`${doc.title}: ${err.message}`);
      await db.from('directive_documents').update({ ai_status: 'failed', ai_error: err.message }).eq('id', doc.id);
    }
  }
  return result;
}
