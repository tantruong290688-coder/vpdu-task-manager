import { supabase } from '../lib/supabase';
import { uploadFileToExternalStorage, deleteFileFromExternalStorage } from '../lib/externalStorage';
import { createNotification } from '../hooks/useNotifications';
import { writeLog } from '../lib/logger';
import { UNKNOWN_AGENCY, docNumberKey, findDocumentByNumber, fmtDate } from '../lib/directiveRules';
import {
  buildLinkedInternalTaskDefaults,
  checkClientDocumentSecurity,
  computeClientSha256,
  extractTextFromFile,
  getTodayVnStr,
  readFileAsBase64,
} from '../lib/directiveConstants';

async function callDirectiveAiApi(action, payload = {}) {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const headers = { 'Content-Type': 'application/json' };
  if (session?.access_token) headers.Authorization = `Bearer ${session.access_token}`;

  const res = await fetch('/api/ai-assistant', {
    method: 'POST',
    headers,
    body: JSON.stringify({ action, payload }),
  });

  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(json.error || `Lỗi máy chủ (${res.status})`);
  }
  return json;
}

// ── 1. CƠ QUAN, ĐƠN VỊ ───────────────────────────────────────────
export async function saveDirectiveAgency(agency) {
  if (agency.id) {
    const { data, error } = await supabase
      .from('directive_agencies')
      .update({
        code: agency.code,
        name: agency.name,
        short_name: agency.short_name || null,
        agency_type: agency.agency_type || 'co_quan_chinh_quyen',
        has_account: Boolean(agency.has_account),
        focal_user_id: agency.focal_user_id || null,
        contact_name: agency.contact_name || null,
        contact_phone: agency.contact_phone || null,
        contact_email: agency.contact_email || null,
        is_active: agency.is_active !== false,
        updated_at: new Date().toISOString(),
      })
      .eq('id', agency.id)
      .select('*')
      .single();
    if (error) throw error;
    return data;
  }

  const { data, error } = await supabase
    .from('directive_agencies')
    .insert({
      code: agency.code || `CQ_${Date.now().toString().slice(-5)}`,
      name: agency.name,
      short_name: agency.short_name || null,
      agency_type: agency.agency_type || 'co_quan_chinh_quyen',
      has_account: Boolean(agency.has_account),
      focal_user_id: agency.focal_user_id || null,
      contact_name: agency.contact_name || null,
      contact_phone: agency.contact_phone || null,
      contact_email: agency.contact_email || null,
      is_active: true,
    })
    .select('*')
    .single();
  if (error) throw error;
  return data;
}

// ── 2. KHO NGUỒN VĂN BẢN ĐẦU VÀO & PHÂN TÍCH AI ──────────────────
export async function intakeDirectiveDocument({
  file = null,
  docCode = '',
  title = '',
  category = 'chi_dao_dang_uy',
  issuingAuthority = '',
  issuedDate = '',
  summary = '',
  securityLevel = 'noi_bo',
  allowAiProcessing = false,
  extractedText = '',
  sourceType = 'upload',
  profile,
}) {
  let finalText = extractedText || '';
  if (file && !finalText) {
    finalText = await extractTextFromFile(file);
  }

  // Kiểm tra bảo mật trước khi tải lên cloud hay gửi AI
  const sec = checkClientDocumentSecurity({
    securityLevel,
    title: title || file?.name || '',
    fileName: file?.name || '',
    docCode,
    text: finalText,
  });

  if (sec.isSecret) {
    // Lưu bản ghi siêu dữ liệu không có tệp cloud & chặn AI tuyệt đối
    const { data: metaOnlyDoc, error: metaErr } = await supabase
      .from('directive_documents')
      .insert({
        doc_code: docCode || null,
        title: title || file?.name || 'Tài liệu mật (chỉ lưu sổ mục lục nội bộ)',
        category,
        issuing_authority: issuingAuthority || null,
        issued_date: issuedDate || null,
        summary: 'Tài liệu thuộc phạm vi mật — không tải tệp lên cloud và không gửi tới AI.',
        security_level: ['mat', 'toi_mat', 'tuyet_mat'].includes(securityLevel) ? securityLevel : 'mat',
        allow_ai_processing: false,
        security_checked_by: profile?.id || null,
        security_checked_at: new Date().toISOString(),
        source_type: 'manual',
        file_name: file?.name || null,
        ai_status: 'blocked_security',
        ai_error: sec.reason,
        uploaded_by: profile?.id || null,
      })
      .select('*')
      .single();
    if (metaErr) throw metaErr;
    return { document: metaOnlyDoc, blockedSecurity: true, message: sec.reason };
  }

  // Tính SHA-256 kiểm tra trùng lặp trước khi tải tệp lên storage (tránh tạo bản sao thừa)
  const sha256 = file
    ? await computeClientSha256(file)
    : await computeClientSha256(`${docCode}|${issuedDate}|${issuingAuthority}|${title}|${finalText}`);

  const { data: existingDup } = await supabase
    .from('directive_documents')
    .select('id, doc_code, title, ai_status, doc_classification, storage_url')
    .eq('content_sha256', sha256)
    .maybeSingle();

  if (existingDup) {
    return {
      document: existingDup,
      isDuplicate: true,
      message: `Văn bản đã tồn tại trong kho (${existingDup.doc_code || existingDup.title}). Không tạo bản sao trùng lặp.`,
    };
  }

  // Chống trùng theo số, ký hiệu văn bản (cùng năm ban hành)
  if (docNumberKey(docCode)) {
    const { data: numbered } = await supabase
      .from('directive_documents')
      .select('id, doc_code, title, issued_date, ai_status, doc_classification, storage_url')
      .not('doc_code', 'is', null)
      .eq('is_deleted', false);
    const sameNumber = findDocumentByNumber(numbered || [], docCode, issuedDate);
    if (sameNumber) {
      return {
        document: sameNumber,
        isDuplicate: true,
        message: `Văn bản số ${sameNumber.doc_code} đã có trong kho. Không tạo bản sao trùng lặp.`,
      };
    }
  }

  // Tải tệp lên private storage hiện có (chỉ khi là tệp phi mật)
  let storageUrl = null;
  let storagePath = null;
  let storageBucket = null;
  if (file && profile?.id) {
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    storageBucket = 'message-attachments';
    storagePath = `directive-docs/${profile.id}/${Date.now()}_${safeName}`;
    try {
      storageUrl = await uploadFileToExternalStorage(file, storageBucket, storagePath);
    } catch (uploadErr) {
      // Fallback gracefully if local MinIO/R2 is unavailable in dev: still keep metadata & extracted text
      console.warn('[DirectiveDoc Upload] External storage fallback:', uploadErr?.message);
      storagePath = null;
      storageBucket = null;
    }
  }

  const { data: insertedDoc, error } = await supabase
    .from('directive_documents')
    .insert({
      doc_code: docCode || null,
      title: title || (file ? file.name.replace(/\.[^.]+$/, '') : 'Văn bản đầu vào'),
      category,
      issuing_authority: issuingAuthority || null,
      issued_date: issuedDate || null,
      summary: summary || null,
      security_level: securityLevel,
      allow_ai_processing: Boolean(allowAiProcessing),
      security_checked_by: profile?.id || null,
      security_checked_at: new Date().toISOString(),
      source_type: sourceType,
      file_name: file?.name || null,
      file_size: file?.size || null,
      mime_type: file?.type || null,
      storage_bucket: storageBucket,
      storage_path: storagePath,
      storage_url: storageUrl,
      content_sha256: sha256,
      extracted_text: finalText || null,
      ai_status: 'pending',
      uploaded_by: profile?.id || null,
    })
    .select('*')
    .single();

  if (error) throw error;

  let fileBase64 = null;
  if (file && allowAiProcessing && file.size <= 3.5 * 1024 * 1024 && (file.type === 'application/pdf' || file.type?.startsWith('image/'))) {
    fileBase64 = await readFileAsBase64(file);
  }

  return { document: insertedDoc, fileBase64, extractedText: finalText, blockedSecurity: false, isDuplicate: false };
}

export async function analyzeDocumentWithAi({
  documentId,
  fileData = null,
  mimeType = '',
  extractedText = '',
  allowAiProcessing = false,
  forceReanalyze = false,
}) {
  return callDirectiveAiApi('directive_analyze_document', {
    documentId,
    fileData,
    mimeType,
    extractedText,
    allowAiProcessing,
    forceReanalyze,
  });
}

export async function syncGdriveDocuments(folderId = '', defaultCategory = 'chi_dao_dang_uy') {
  return callDirectiveAiApi('directive_gdrive_sync', { folderId, defaultCategory });
}

/** Cập nhật cấp ban hành, chủ trương của văn bản */
export async function updateDirectiveDocument(id, patch) {
  const { data, error } = await supabase.from('directive_documents').update(patch).eq('id', id).select('id').single();
  if (error) throw error;
  return data;
}

/**
 * Xóa văn bản khỏi Kho văn bản nguồn:
 * - Xóa tệp vật lý trên R2/MinIO nếu là tệp tải lên trực tiếp (KHÔNG xóa tệp gốc trên Google Drive).
 * - Các đề xuất AI đi kèm tự động xóa theo ON DELETE CASCADE.
 * - Các nhiệm vụ chỉ đạo đã xác nhận vẫn giữ nguyên trong sổ theo dõi (ON DELETE SET NULL).
 */
export async function deleteDirectiveDocument({ doc, profile }) {
  if (!doc?.id) throw new Error('Thiếu mã văn bản cần xóa.');

  // 1. Xóa tệp vật lý trên Private Storage (R2/MinIO) nếu là tệp tải lên trực tiếp
  if (doc.source_type === 'upload' && doc.storage_path && doc.storage_bucket) {
    try {
      await deleteFileFromExternalStorage(doc.storage_path, doc.storage_bucket);
    } catch (storageErr) {
      console.warn('[deleteDirectiveDocument] Storage cleanup warning:', storageErr?.message);
    }
  }

  // 2. Xóa bản ghi trong bảng directive_documents (RLS kiểm tra quyền ở DB)
  const { error } = await supabase.from('directive_documents').delete().eq('id', doc.id);
  if (error) throw error;

  // 3. Ghi nhật ký kiểm toán
  await supabase.from('directive_audit_logs').insert({
    actor_id: profile?.id || null,
    actor_name: profile?.full_name || profile?.email || 'Người dùng',
    actor_role: profile?.role || 'user',
    action_type: 'delete_document',
    summary: `Xóa văn bản khỏi kho nguồn: ${doc.doc_code ? `[${doc.doc_code}] ` : ''}${doc.title}`,
    before_data: {
      id: doc.id,
      doc_code: doc.doc_code,
      title: doc.title,
      source_type: doc.source_type,
      file_name: doc.file_name,
    },
  });

  await writeLog({
    actorId: profile?.id,
    actorName: profile?.full_name,
    actorRole: profile?.role,
    action: 'Xóa văn bản nguồn chỉ đạo',
    taskCode: doc.doc_code || null,
    note: `Đã xóa "${doc.title}" (${doc.source_type === 'gdrive' ? 'chỉ xóa khỏi kho app, giữ nguyên tệp trên Google Drive' : 'đã xóa khỏi kho & storage'})`,
  });

  return true;
}

// ── 3. SỔ THEO DÕI NHIỆM VỤ CHỈ ĐẠO ─────────────────────────────
// Các trường bổ sung từ migration 053, chỉ ghi khi có giá trị
const LEDGER_FIELDS = [
  'directive_source', 'task_kind', 'priority', 'field_area', 'due_text',
  'confirm_points', 'suggestion', 'extra_citations', 'approved_on',
];
const pickLedgerFields = (payload) =>
  Object.fromEntries(LEDGER_FIELDS.filter((k) => payload[k] !== undefined).map((k) => [k, payload[k]]));

export async function createDirectiveTask(payload, profile) {
  const { data, error } = await supabase
    .from('directive_tasks')
    .insert({
      task_code: payload.task_code || '',
      title: payload.title,
      content: payload.content || payload.title,
      issuing_body: payload.issuing_body || 'Đảng ủy',
      source_document_id: payload.source_document_id || null,
      source_doc_number: payload.source_doc_number || null,
      source_doc_date: payload.source_doc_date || null,
      source_citation: payload.source_citation || null,
      source_page_section: payload.source_page_section || null,
      lead_agency_id: payload.lead_agency_id || null,
      lead_agency_name: payload.lead_agency_name,
      coordinating_agency_ids: payload.coordinating_agency_ids || [],
      coordinating_agency_names: payload.coordinating_agency_names || [],
      supervising_leader_id: payload.supervising_leader_id || null,
      supervising_leader_name: payload.supervising_leader_name || null,
      office_leader_id: payload.office_leader_id || null,
      monitor_specialist_id: payload.monitor_specialist_id || null,
      assigned_date: payload.assigned_date || new Date().toISOString().slice(0, 10),
      due_date: payload.due_date || null,
      required_product: payload.required_product || null,
      required_indicators: Array.isArray(payload.required_indicators) ? payload.required_indicators : [],
      progress: Number(payload.progress || 0),
      business_status: payload.business_status || 'assigned',
      followup_notes: payload.followup_notes || null,
      difficulties: payload.difficulties || null,
      proposed_solution: payload.proposed_solution || null,
      created_by: profile?.id || null,
      ...pickLedgerFields(payload),
    })
    .select('*')
    .single();
  if (error) throw error;

  await writeLog({
    actorId: profile?.id,
    actorName: profile?.full_name,
    actorRole: profile?.role,
    action: 'Tạo nhiệm vụ chỉ đạo',
    taskCode: data.task_code,
    note: `Giao ${data.lead_agency_name}: ${data.title}`,
  });

  return data;
}

export async function updateDirectiveTask(taskId, updates) {
  const { data, error } = await supabase
    .from('directive_tasks')
    .update(updates)
    .eq('id', taskId)
    .select('*')
    .single();
  if (error) throw error;
  return data;
}

/**
 * Xóa nhiệm vụ chỉ đạo khỏi Sổ theo dõi (chỉ admin / manager / can_manage_directives theo RLS).
 * - Dọn tệp minh chứng tải lên riêng của nhiệm vụ (nếu có).
 * - Chỉ gỡ liên kết với nhiệm vụ nội bộ (không xóa nhiệm vụ nội bộ trong public.tasks).
 * - Lưu vết vào directive_audit_logs & activity_logs.
 */
export async function deleteDirectiveTask({ task, profile }) {
  if (!task?.id) throw new Error('Thiếu mã nhiệm vụ chỉ đạo cần xóa.');

  // 1. Dọn tệp minh chứng riêng của nhiệm vụ trên R2/MinIO (không đụng tệp thuộc kho văn bản nguồn)
  try {
    const { data: evs } = await supabase
      .from('directive_evidences')
      .select('storage_path, storage_bucket, document_id')
      .eq('directive_task_id', task.id)
      .is('document_id', null);

    for (const ev of evs || []) {
      if (ev.storage_path && ev.storage_bucket) {
        try {
          await deleteFileFromExternalStorage(ev.storage_path, ev.storage_bucket);
        } catch (stErr) {
          console.warn('[deleteDirectiveTask] Evidence storage cleanup warning:', stErr?.message);
        }
      }
    }
  } catch (e) {
    console.warn('[deleteDirectiveTask] Evidence fetch warning:', e?.message);
  }

  // 2. Xóa bản ghi nhiệm vụ chỉ đạo (RLS kiểm tra phân quyền tại DB)
  const { error } = await supabase.from('directive_tasks').delete().eq('id', task.id);
  if (error) throw error;

  // 3. Ghi nhật ký kiểm toán
  await supabase.from('directive_audit_logs').insert({
    actor_id: profile?.id || null,
    actor_name: profile?.full_name || profile?.email || 'Người dùng',
    actor_role: profile?.role || 'user',
    action_type: 'delete_task',
    summary: `Xóa nhiệm vụ chỉ đạo [${task.task_code}] ${task.title}`,
    before_data: {
      id: task.id,
      task_code: task.task_code,
      title: task.title,
      lead_agency_name: task.lead_agency_name,
      business_status: task.business_status,
    },
  });

  await writeLog({
    actorId: profile?.id,
    actorName: profile?.full_name,
    actorRole: profile?.role,
    action: 'Xóa nhiệm vụ chỉ đạo',
    taskCode: task.task_code,
    note: `Đã xóa nhiệm vụ [${task.task_code}] (${task.lead_agency_name}): ${task.title}`,
  });

  return true;
}

/**
 * Mục 3: Chức năng "Giao chuyên viên theo dõi"
 * - Cập nhật monitor_specialist_id trên nhiệm vụ chỉ đạo
 * - Tùy chọn tạo Nhiệm vụ nội bộ tương ứng trong bảng public.tasks và liên kết qua directive_task_internal_links
 * - Quản lý ĐỘC LẬP trạng thái của hai nhiệm vụ!
 */
export async function assignSpecialistWithInternalTask({
  directiveTask,
  specialistId,
  specialistName,
  officeLeaderId,
  createInternalTask = true,
  internalTaskTitle,
  internalTaskDescription,
  internalTaskExpectedOutput,
  internalTaskDueDate,
  internalTaskPriority = 'normal',
  profile,
}) {
  // 1. Cập nhật chuyên viên theo dõi & lãnh đạo Văn phòng trên nhiệm vụ chỉ đạo
  const { data: updatedDirective, error: updErr } = await supabase
    .from('directive_tasks')
    .update({
      monitor_specialist_id: specialistId,
      office_leader_id: officeLeaderId || directiveTask.office_leader_id || profile?.id || null,
    })
    .eq('id', directiveTask.id)
    .select('*')
    .single();

  if (updErr) throw updErr;

  let createdInternalTask = null;

  if (createInternalTask) {
    // 2. Tạo nhiệm vụ nội bộ trong bảng public.tasks hiện có (đầy đủ nội dung chỉ đạo + trích dẫn nguyên văn)
    const todayStr = new Date().toISOString().slice(0, 10);
    const autoCode = `TD-${directiveTask.task_code || Date.now().toString().slice(-5)}`;
    const defaults = buildLinkedInternalTaskDefaults(directiveTask);
    const finalTitle = internalTaskTitle || defaults.title;
    const finalDesc = internalTaskDescription || defaults.description;
    const finalExpectedOutput = internalTaskExpectedOutput || defaults.expectedOutput;

    const { data: intTask, error: intErr } = await supabase
      .from('tasks')
      .insert({
        code: autoCode,
        title: finalTitle,
        description: finalDesc,
        expected_output: finalExpectedOutput,
        task_group: 'Theo dõi, đôn đốc',
        work_area: 'Tổng hợp chung',
        task_type: 'Đột xuất',
        priority: internalTaskPriority,
        status: 'pending',
        progress: 0,
        assigned_date: todayStr,
        start_date: todayStr,
        due_date: internalTaskDueDate || directiveTask.due_date || null,
        original_due_date: internalTaskDueDate || directiveTask.due_date || null,
        assignee_id: specialistId,
        assigned_by: profile?.id || null,
        created_by: profile?.id || null,
      })
      .select('*')
      .single();

    if (intErr) throw intErr;
    createdInternalTask = intTask;

    // 3. Tạo bản ghi liên kết hai chiều
    const { error: linkErr } = await supabase.from('directive_task_internal_links').insert({
      directive_task_id: directiveTask.id,
      internal_task_id: intTask.id,
      specialist_id: specialistId,
      link_type: 'monitoring',
      notes: `Giao chuyên viên ${specialistName || ''} theo dõi, đôn đốc độc lập.`,
      created_by: profile?.id || null,
    });
    if (linkErr) throw linkErr;
  }

  // 4. Thông báo tới chuyên viên được phân công
  await createNotification({
    userIds: [specialistId],
    actorId: profile?.id,
    title: `Được giao theo dõi nhiệm vụ chỉ đạo [${directiveTask.task_code}]`,
    body: `Bạn được phân công theo dõi, đôn đốc ${directiveTask.lead_agency_name}: ${directiveTask.title}`,
    type: 'task_assigned',
    entityType: 'directive_task',
    entityId: directiveTask.id,
    url: `/directives?open=${directiveTask.id}`,
    relatedUrl: `/directives?open=${directiveTask.id}`,
  });

  await writeLog({
    actorId: profile?.id,
    actorName: profile?.full_name,
    actorRole: profile?.role,
    action: 'Giao chuyên viên theo dõi nhiệm vụ chỉ đạo',
    taskCode: directiveTask.task_code,
    note: `Giao ${specialistName || specialistId} theo dõi ${directiveTask.task_code}${createdInternalTask ? ` (liên kết NV nội bộ ${createdInternalTask.code})` : ''}`,
  });

  return { directiveTask: updatedDirective, internalTask: createdInternalTask };
}

/**
 * Đồng bộ lại Tên nhiệm vụ, Nội dung chỉ đạo & Trích dẫn nguyên văn từ nhiệm vụ chỉ đạo gốc
 * sang nhiệm vụ nội bộ đã liên kết (giúp cập nhật cả những nhiệm vụ đã giao trước đó).
 */
export async function syncLinkedInternalTaskContent({ directiveTask, internalTaskId }) {
  if (!directiveTask || !internalTaskId) throw new Error('Thiếu thông tin nhiệm vụ liên kết.');
  const defaults = buildLinkedInternalTaskDefaults(directiveTask);
  const { data, error } = await supabase
    .from('tasks')
    .update({
      title: defaults.title,
      description: defaults.description,
      expected_output: defaults.expectedOutput,
    })
    .eq('id', internalTaskId)
    .select('id, code, title')
    .single();
  if (error) throw error;
  return data;
}

// ── 3b. DUYỆT, CẬP NHẬT, HOÀN THÀNH, ĐÔN ĐỐC ────────────────────
async function logDirectiveAction({ task, actionType, summary, profile, after = null }) {
  await supabase.from('directive_audit_logs').insert({
    directive_task_id: task.id,
    actor_id: profile?.id || null,
    actor_name: profile?.full_name || profile?.email || 'Người dùng',
    actor_role: profile?.role || 'user',
    action_type: actionType,
    summary,
    after_data: after,
  });
}

/** Chuyển đề xuất giao việc mới do AI bóc tách thành dòng nhiệm vụ (chưa lưu) để duyệt như các việc khác */
export function proposalToDraftTask(proposal, agencies = []) {
  const d = proposal.proposed_data || {};
  const name = String(d.lead_agency_name || '').trim();
  const agency =
    agencies.find((a) => a.id === d.lead_agency_id) ||
    agencies.find((a) => name && [a.name, a.short_name].some((n) => n && n.toLowerCase() === name.toLowerCase()));
  return {
    title: d.title || 'Nhiệm vụ từ văn bản nguồn',
    content: d.content || d.title || '',
    issuing_body: d.issuing_body || 'Đảng ủy',
    source_document_id: proposal.document_id,
    source_doc_number: proposal.document?.doc_code || null,
    source_doc_date: proposal.document?.issued_date || null,
    source_citation: proposal.citation_quote || null,
    source_page_section: proposal.citation_location || null,
    lead_agency_id: agency?.id || null,
    lead_agency_name: agency?.name || name || UNKNOWN_AGENCY,
    coordinating_agency_names: Array.isArray(d.coordinating_agency_names) ? d.coordinating_agency_names : [],
    supervising_leader_name: d.supervising_leader_name || null,
    due_date: d.due_date || null,
    required_product: d.required_product || null,
    required_indicators: Array.isArray(d.required_indicators) ? d.required_indicators : [],
    assigned_date: proposal.document?.issued_date || getTodayVnStr(),
    business_status: 'pending_confirm',
    suggestion: proposal.rationale || null,
  };
}

/** Lưu đề xuất AI thành nhiệm vụ chờ duyệt, đánh dấu đề xuất đã áp dụng */
export async function createTaskFromProposal({ proposal, draft, profile }) {
  const task = await createDirectiveTask(draft, profile);
  const { error } = await supabase
    .from('directive_ai_proposals')
    .update({
      status: 'applied',
      target_directive_task_id: task.id,
      reviewed_by: profile?.id || null,
      reviewed_at: new Date().toISOString(),
    })
    .eq('id', proposal.id);
  if (error) throw error;
  await supabase.from('directive_documents').update({ ai_status: 'confirmed' }).eq('id', proposal.document_id);
  return task;
}

/** Duyệt một việc: giao cơ quan chủ trì và đưa vào theo dõi */
export async function approveDirectiveTask({ task, fields, profile }) {
  const { monitor_specialist_id: specialistId, ...rest } = fields;
  const data = await updateDirectiveTask(task.id, {
    ...rest,
    business_status: 'assigned',
    approved_on: getTodayVnStr(),
    original_due_date: rest.due_date || null,
    stop_reason: null,
  });
  if (specialistId && specialistId !== task.monitor_specialist_id) {
    await assignSpecialistWithInternalTask({
      directiveTask: data,
      specialistId,
      createInternalTask: false,
      profile,
    });
  }
  return data;
}

/** Trả việc về như trước khi bấm duyệt hoặc bỏ theo dõi */
export async function undoDirectiveReview(task) {
  return updateDirectiveTask(task.id, {
    lead_agency_id: task.lead_agency_id || null,
    lead_agency_name: task.lead_agency_name,
    due_date: task.due_date || null,
    original_due_date: task.original_due_date || null,
    required_product: task.required_product || null,
    task_kind: task.task_kind || 'co_han',
    monitor_specialist_id: task.monitor_specialist_id || null,
    business_status: 'pending_confirm',
    approved_on: null,
    stop_reason: null,
  });
}

/** Không theo dõi hoặc dừng thực hiện, bắt buộc có lý do */
export async function stopDirectiveTask({ task, reason, profile }) {
  if (!reason?.trim()) throw new Error('Cần chọn hoặc ghi lý do.');
  const data = await updateDirectiveTask(task.id, {
    business_status: 'cancelled',
    is_paused: false,
    stop_reason: reason.trim(),
  });
  await logDirectiveAction({ task, actionType: 'stop_tracking', summary: `Không theo dõi [${task.task_code}]: ${reason.trim()}`, profile });
  return data;
}

/** Tạm dừng hoặc tiếp tục thực hiện */
export async function pauseDirectiveTask({ task, paused, reason = '', profile }) {
  if (paused && !reason.trim()) throw new Error('Cần ghi lý do tạm dừng.');
  const data = await updateDirectiveTask(task.id, { is_paused: paused, stop_reason: paused ? reason.trim() : null });
  await logDirectiveAction({
    task,
    actionType: paused ? 'pause_task' : 'resume_task',
    summary: paused ? `Tạm dừng [${task.task_code}]: ${reason.trim()}` : `Tiếp tục thực hiện [${task.task_code}]`,
    profile,
  });
  return data;
}

/** Ghi tiến độ theo báo cáo của cơ quan */
export async function saveDirectiveProgress({ task, progress, note, delayReason, reportDate, profile }) {
  const patch = { progress: Number(progress) };
  if (task.business_status === 'assigned') patch.business_status = 'in_progress';
  if (note) patch.latest_result_summary = note;
  if (delayReason !== undefined) patch.delay_reason = delayReason || null;
  const data = await updateDirectiveTask(task.id, patch);
  await logDirectiveAction({
    task,
    actionType: 'progress_update',
    summary: `Tiến độ ${progress}% (cơ quan báo ngày ${fmtDate(reportDate || getTodayVnStr())})${note ? `: ${note}` : ''}`,
    after: { progress: Number(progress), report_date: reportDate || getTodayVnStr(), note: note || null },
    profile,
  });
  return data;
}

// Bấm lại sau khi lỗi mạng không tạo thêm minh chứng trùng tên
async function ensureEvidence({ task, evidence, profile }) {
  const { data: current, error } = await supabase
    .from('directive_evidences')
    .select('id, title')
    .eq('directive_task_id', task.id);
  if (error) throw error;
  const title = (evidence?.title || '').trim();
  if (!title) {
    if (!current?.length) throw new Error('Chưa có văn bản hoặc kết quả chứng minh nên chưa ghi nhận hoàn thành.');
    return;
  }
  if (current?.some((e) => e.title.trim().toLowerCase() === title.toLowerCase())) return;
  await addDirectiveEvidence({
    directiveTaskId: task.id,
    title,
    link: evidence.link || '',
    file: evidence.file || null,
    evidenceDate: evidence.date || undefined,
    profile,
  });
}

/** Cơ quan đã nộp kết quả, chờ người có thẩm quyền xác nhận */
export async function submitDirectiveResult({ task, evidence, submittedOn, fields = {}, profile }) {
  await ensureEvidence({ task, evidence, profile });
  return updateDirectiveTask(task.id, {
    ...fields,
    business_status: 'reported_pending_review',
    submitted_on: submittedOn,
    approved_on: task.approved_on || getTodayVnStr(),
  });
}

/**
 * Xác nhận hoàn thành: bắt buộc có minh chứng, ngày xong, người xác nhận (cơ sở dữ liệu kiểm tra lại).
 * Việc thường xuyên có thể đặt ngày kiểm tra kỳ tới, khi đó tiếp tục theo dõi.
 */
export async function completeDirectiveTask({
  task, evidence, submittedOn, confirmer, delayReason = '', delayKind = '', nextCheckDate = '', fields = {}, profile,
}) {
  if (!submittedOn) throw new Error('Cần ghi ngày xong.');
  if (!confirmer?.trim()) throw new Error('Cần ghi người xác nhận.');
  await ensureEvidence({ task, evidence, profile });

  if (nextCheckDate) {
    const data = await updateDirectiveTask(task.id, {
      ...fields,
      business_status: 'in_progress',
      progress: 0,
      due_date: nextCheckDate,
      original_due_date: nextCheckDate,
      submitted_on: null,
      delay_reason: null,
      approved_on: task.approved_on || getTodayVnStr(),
    });
    await logDirectiveAction({
      task,
      actionType: 'confirm_period',
      summary: `Xác nhận kết quả kỳ này (${confirmer.trim()}); kiểm tra lại ngày ${fmtDate(nextCheckDate)}`,
      profile,
    });
    return data;
  }

  const now = new Date().toISOString();
  const data = await updateDirectiveTask(task.id, {
    ...fields,
    business_status: 'closed',
    tracking_closed: true,
    is_paused: false,
    progress: 100,
    approved_on: task.approved_on || getTodayVnStr(),
    submitted_on: submittedOn,
    completed_at: `${submittedOn}T12:00:00+07:00`,
    confirmed_by_name: confirmer.trim(),
    delay_reason: delayReason || null,
    delay_kind: delayKind || null,
    stop_reason: null,
    verified_by: profile?.id || null,
    verified_at: now,
    closed_at: now,
  });
  // Báo cáo đang chờ kiểm tra coi như đã được chấp nhận cùng lúc
  await supabase
    .from('directive_reports')
    .update({ review_status: 'approved', reviewer_id: profile?.id || null, reviewed_at: now })
    .eq('directive_task_id', task.id)
    .eq('review_status', 'pending_review');
  return data;
}

/** Trả lại để cơ quan bổ sung */
export async function returnDirectiveResult({ task, reason, profile }) {
  if (!reason?.trim()) throw new Error('Cần ghi lý do trả lại.');
  const data = await updateDirectiveTask(task.id, {
    business_status: 'needs_supplement',
    submitted_on: null,
    appraisal_opinion: reason.trim(),
  });
  await supabase
    .from('directive_reports')
    .update({
      review_status: 'needs_supplement',
      reviewer_id: profile?.id || null,
      reviewer_notes: reason.trim(),
      reviewed_at: new Date().toISOString(),
    })
    .eq('directive_task_id', task.id)
    .eq('review_status', 'pending_review');
  await logDirectiveAction({ task, actionType: 'return_result', summary: `Trả lại để bổ sung: ${reason.trim()}`, profile });
  return data;
}

/** Ghi lại việc đã đôn đốc (ứng dụng không tự gửi văn bản, tin nhắn) */
export async function recordDirectiveUrge({ tasks, level, agency, content, profile }) {
  const now = new Date().toISOString();
  const today = getTodayVnStr();
  const { error } = await supabase.from('directive_reminders').insert(
    tasks.map((t) => ({
      directive_task_id: t.id,
      reminder_type: 'manual_urge',
      reminder_date: today,
      recipient_role: 'agency',
      channel: 'manual_office_queue',
      needs_manual_office_urge: false,
      title: `Đôn đốc ${agency}`,
      message: content,
      status: 'processed',
      processed_by: profile?.id || null,
      processed_at: now,
      urge_level: level,
    }))
  );
  if (error) throw error;
  await supabase
    .from('directive_reminders')
    .update({ status: 'processed', processed_by: profile?.id || null, processed_at: now })
    .in('directive_task_id', tasks.map((t) => t.id))
    .eq('status', 'queued_for_office');
}

// ── 4. XÁC NHẬN ĐỀ XUẤT AI (MỤC 5 & 6) ───────────────────────────
export async function confirmAiProposal({ proposal, editedData = null, profile }) {
  const data = editedData || proposal.proposed_data || {};
  let appliedTaskId = proposal.target_directive_task_id || null;

  if (proposal.proposal_type === 'create_task') {
    const { data: doc } = await supabase
      .from('directive_documents')
      .select('id, doc_code, issued_date')
      .eq('id', proposal.document_id)
      .single();

    const created = await createDirectiveTask(
      {
        title: data.title || 'Nhiệm vụ chỉ đạo từ văn bản nguồn',
        content: data.content || data.title || '',
        issuing_body: data.issuing_body || 'Đảng ủy',
        source_document_id: proposal.document_id,
        source_doc_number: doc?.doc_code || null,
        source_doc_date: doc?.issued_date || null,
        source_citation: proposal.citation_quote || null,
        source_page_section: proposal.citation_location || null,
        lead_agency_id: data.lead_agency_id || null,
        lead_agency_name: data.lead_agency_name || 'Chưa xác định cơ quan chủ trì',
        coordinating_agency_names: Array.isArray(data.coordinating_agency_names) ? data.coordinating_agency_names : [],
        supervising_leader_name: data.supervising_leader_name || null,
        due_date: data.due_date || null,
        required_product: data.required_product || null,
        required_indicators: Array.isArray(data.required_indicators) ? data.required_indicators : [],
        business_status: 'assigned',
      },
      profile
    );
    appliedTaskId = created.id;
  } else if (proposal.proposal_type === 'extend_deadline' && appliedTaskId && data.due_date) {
    await updateDirectiveTask(appliedTaskId, {
      due_date: data.due_date,
      followup_notes: `Gia hạn theo văn bản nguồn (${proposal.citation_location || ''}): ${proposal.citation_quote || ''}`,
    });
  } else if (proposal.proposal_type === 'amend_task' && appliedTaskId) {
    const patch = {};
    if (data.content) patch.content = data.content;
    if (data.due_date) patch.due_date = data.due_date;
    if (data.required_product) patch.required_product = data.required_product;
    if (data.lead_agency_name) patch.lead_agency_name = data.lead_agency_name;
    if (Object.keys(patch).length > 0) await updateDirectiveTask(appliedTaskId, patch);
  } else if (proposal.proposal_type === 'link_reminder' && appliedTaskId) {
    await updateDirectiveTask(appliedTaskId, {
      followup_notes: `[Nhắc lại từ văn bản] ${proposal.citation_quote || data.content || ''}`,
    });
  } else if (proposal.proposal_type === 'attach_report' && appliedTaskId) {
    await supabase.from('directive_reports').insert({
      directive_task_id: appliedTaskId,
      document_id: proposal.document_id,
      agency_name: data.lead_agency_name || null,
      summary: data.report_summary || data.content || proposal.citation_quote || 'Báo cáo kết quả từ văn bản đầu vào',
      review_status: 'pending_review',
      submitted_by: profile?.id || null,
    });
    await updateDirectiveTask(appliedTaskId, { business_status: 'reported_pending_review' });
  } else if (proposal.proposal_type === 'attach_evidence' && appliedTaskId) {
    const { data: doc } = await supabase
      .from('directive_documents')
      .select('title, file_name, file_size, mime_type, storage_bucket, storage_path, storage_url, content_sha256, security_level')
      .eq('id', proposal.document_id)
      .single();
    await supabase.from('directive_evidences').insert({
      directive_task_id: appliedTaskId,
      document_id: proposal.document_id,
      title: data.title || doc?.title || 'Tài liệu minh chứng',
      description: proposal.citation_quote || null,
      file_name: doc?.file_name || null,
      file_size: doc?.file_size || null,
      mime_type: doc?.mime_type || null,
      storage_bucket: doc?.storage_bucket || null,
      storage_path: doc?.storage_path || null,
      storage_url: doc?.storage_url || null,
      content_sha256: doc?.content_sha256 || null,
      security_level: doc?.security_level || 'noi_bo',
      uploaded_by: profile?.id || null,
    });
  } else if (proposal.proposal_type === 'cancel_or_replace' && appliedTaskId) {
    await updateDirectiveTask(appliedTaskId, {
      business_status: 'cancelled',
      followup_notes: `[Hủy/Thay thế theo văn bản] ${proposal.citation_quote || ''}`,
    });
  } else if (proposal.proposal_type === 'reopen_review' && appliedTaskId) {
    // KHÔNG tự mở lại nhiệm vụ đã đóng! Chỉ gắn cờ để người có thẩm quyền xem xét.
    await supabase
      .from('directive_tasks')
      .update({
        needs_reopen_review: true,
        reopen_review_note: proposal.rationale || proposal.citation_quote || 'Có văn bản mới ảnh hưởng kết quả đã xác nhận.',
      })
      .eq('id', appliedTaskId);
  }

  await supabase
    .from('directive_ai_proposals')
    .update({
      status: 'applied',
      target_directive_task_id: appliedTaskId,
      reviewed_by: profile?.id || null,
      reviewed_at: new Date().toISOString(),
    })
    .eq('id', proposal.id);

  await supabase
    .from('directive_documents')
    .update({ ai_status: 'confirmed' })
    .eq('id', proposal.document_id);

  return { appliedTaskId };
}

export async function rejectAiProposal({ proposalId, note = '', profile }) {
  const { error } = await supabase
    .from('directive_ai_proposals')
    .update({
      status: 'rejected',
      reviewed_by: profile?.id || null,
      reviewed_at: new Date().toISOString(),
      review_note: note || 'Văn phòng từ chối đề xuất AI',
    })
    .eq('id', proposalId);
  if (error) throw error;
}

// ── 5. BÁO CÁO KẾT QUẢ, MINH CHỨNG & ĐỐI CHIẾU AI (MỤC 8) ───────
export async function submitDirectiveReport({ directiveTask, payload, evidenceFile = null, profile }) {
  const { data: report, error } = await supabase
    .from('directive_reports')
    .insert({
      directive_task_id: directiveTask.id,
      agency_id: directiveTask.lead_agency_id || null,
      agency_name: payload.agency_name || directiveTask.lead_agency_name,
      report_number: payload.report_number || null,
      report_date: payload.report_date || new Date().toISOString().slice(0, 10),
      summary: payload.summary,
      reported_progress: payload.reported_progress != null ? Number(payload.reported_progress) : null,
      difficulties: payload.difficulties || null,
      proposals: payload.proposals || null,
      review_status: 'pending_review',
      submitted_by: profile?.id || null,
    })
    .select('*')
    .single();
  if (error) throw error;

  // Upload minh chứng nếu có (có kiểm tra bảo mật!)
  let evidence = null;
  if (evidenceFile) {
    evidence = await addDirectiveEvidence({
      directiveTaskId: directiveTask.id,
      reportId: report.id,
      title: payload.evidence_title || evidenceFile.name,
      description: payload.evidence_description || '',
      securityLevel: payload.security_level || 'noi_bo',
      file: evidenceFile,
      profile,
    });
  }

  // Cập nhật trạng thái nhiệm vụ sang "Đã báo cáo - Chờ kiểm tra" (KHÔNG tự hoàn thành!)
  const taskPatch = {
    business_status: 'reported_pending_review',
    latest_result_summary: payload.summary,
  };
  if (payload.reported_progress != null) taskPatch.progress = Number(payload.reported_progress);
  if (payload.difficulties) taskPatch.difficulties = payload.difficulties;
  if (payload.proposals) taskPatch.proposed_solution = payload.proposals;

  await supabase.from('directive_tasks').update(taskPatch).eq('id', directiveTask.id);

  // Thông báo chuyên viên theo dõi & lãnh đạo Văn phòng
  const notifyIds = [directiveTask.monitor_specialist_id, directiveTask.office_leader_id].filter(
    (id) => id && id !== profile?.id
  );
  if (notifyIds.length > 0) {
    await createNotification({
      userIds: notifyIds,
      actorId: profile?.id,
      title: `Có báo cáo kết quả mới [${directiveTask.task_code}]`,
      body: `${report.agency_name} đã nộp báo cáo ${report.report_number || ''} — chờ Văn phòng kiểm tra, đối chiếu.`,
      type: 'task_updated',
      entityType: 'directive_task',
      entityId: directiveTask.id,
      url: `/directives?open=${directiveTask.id}`,
    });
  }

  return { report, evidence };
}

export async function addDirectiveEvidence({
  directiveTaskId,
  reportId = null,
  title,
  description = '',
  securityLevel = 'noi_bo',
  file = null,
  link = '',
  evidenceDate = undefined,
  profile,
}) {
  const sec = checkClientDocumentSecurity({
    securityLevel,
    title,
    fileName: file?.name || '',
  });
  if (sec.isSecret) {
    throw new Error(sec.reason);
  }

  let storageUrl = link || null;
  let storagePath = null;
  let storageBucket = null;
  let sha256 = null;

  if (file && profile?.id) {
    sha256 = await computeClientSha256(file);
    const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
    storageBucket = 'message-attachments';
    storagePath = `directive-docs/${profile.id}/${Date.now()}_${safeName}`;
    try {
      storageUrl = await uploadFileToExternalStorage(file, storageBucket, storagePath);
    } catch (e) {
      console.warn('[addDirectiveEvidence] Storage upload fallback:', e?.message);
      storagePath = null;
      storageBucket = null;
    }
  }

  const { data, error } = await supabase
    .from('directive_evidences')
    .insert({
      directive_task_id: directiveTaskId,
      report_id: reportId,
      title: title || file?.name || 'Tài liệu minh chứng',
      description: description || null,
      file_name: file?.name || null,
      file_size: file?.size || null,
      mime_type: file?.type || null,
      storage_bucket: storageBucket,
      storage_path: storagePath,
      storage_url: storageUrl,
      content_sha256: sha256,
      security_level: securityLevel,
      uploaded_by: profile?.id || null,
      ...(evidenceDate ? { evidence_date: evidenceDate } : {}),
    })
    .select('*')
    .single();
  if (error) throw error;
  return data;
}

export async function compareReportWithAi(payload) {
  return callDirectiveAiApi('directive_compare_report', payload);
}

/**
 * Gia hạn thời hạn chính thức có lưu vết (giữ nguyên original_due_date, ghi lịch sử extend_deadline)
 */
export async function extendDirectiveDeadline({ directiveTask, newDueDate, reason, docNumber = '', profile }) {
  if (!directiveTask?.id) throw new Error('Thiếu thông tin nhiệm vụ.');
  if (!newDueDate) throw new Error('Vui lòng chọn thời hạn mới.');
  if (!reason || !reason.trim()) throw new Error('Bắt buộc nhập lý do / căn cứ gia hạn.');

  const oldDue = directiveTask.due_date || null;
  const originalDue = directiveTask.original_due_date || oldDue || newDueDate;
  const extLine = `[Gia hạn ${new Date().toLocaleDateString('vi-VN')}] ${oldDue || 'Chưa đặt'} → ${newDueDate}${docNumber ? ` (VB: ${docNumber})` : ''}: ${reason.trim()}`;
  const mergedFollowup = [directiveTask.followup_notes, extLine].filter(Boolean).join('\n');

  const { data, error } = await supabase
    .from('directive_tasks')
    .update({
      due_date: newDueDate,
      original_due_date: originalDue,
      followup_notes: mergedFollowup,
    })
    .eq('id', directiveTask.id)
    .select('*')
    .single();
  if (error) throw error;

  await supabase.from('directive_audit_logs').insert({
    directive_task_id: directiveTask.id,
    actor_id: profile?.id || null,
    actor_name: profile?.full_name || profile?.email || 'Người dùng',
    actor_role: profile?.role || 'user',
    action_type: 'extend_deadline',
    summary: `Gia hạn nhiệm vụ [${directiveTask.task_code}] từ ${oldDue || '—'} sang ${newDueDate}${docNumber ? ` (VB: ${docNumber})` : ''}. Lý do: ${reason.trim()}`,
    before_data: { due_date: oldDue, original_due_date: originalDue },
    after_data: { due_date: newDueDate, reason: reason.trim(), doc_number: docNumber || null },
  });

  await writeLog({
    actorId: profile?.id,
    actorName: profile?.full_name,
    actorRole: profile?.role,
    action: 'Gia hạn nhiệm vụ chỉ đạo',
    taskCode: directiveTask.task_code,
    note: extLine,
  });

  return data;
}

export async function reviewDirectiveReport({ reportId, directiveTaskId, reviewStatus, reviewerNotes, profile }) {
  const { data, error } = await supabase
    .from('directive_reports')
    .update({
      review_status: reviewStatus,
      reviewer_id: profile?.id || null,
      reviewer_notes: reviewerNotes || null,
      reviewed_at: new Date().toISOString(),
    })
    .eq('id', reportId)
    .select('*')
    .single();
  if (error) throw error;

  if (reviewStatus === 'needs_supplement') {
    await supabase
      .from('directive_tasks')
      .update({
        business_status: 'needs_supplement',
        appraisal_opinion: reviewerNotes || 'Yêu cầu cơ quan bổ sung nội dung và minh chứng.',
      })
      .eq('id', directiveTaskId);
  }
  return data;
}

/**
 * Mở lại nhiệm vụ đã kết thúc theo dõi (bắt buộc người có thẩm quyền + lý do mở lại!)
 */
export async function reopenDirectiveTask({ directiveTaskId, reopenReason, profile }) {
  if (!reopenReason || !reopenReason.trim()) {
    throw new Error('Bắt buộc nhập lý do khi mở lại nhiệm vụ đã kết thúc theo dõi.');
  }
  const { data, error } = await supabase
    .from('directive_tasks')
    .update({
      tracking_closed: false,
      business_status: 'in_progress',
      reopen_reason: reopenReason.trim(),
      reopened_by: profile?.id || null,
      reopened_at: new Date().toISOString(),
      needs_reopen_review: false,
      progress: 75,
      submitted_on: null,
      completed_at: null,
      verified_by: null,
      verified_at: null,
      closed_at: null,
    })
    .eq('id', directiveTaskId)
    .select('*')
    .single();
  if (error) throw error;
  return data;
}

// ── 6. ĐÔN ĐỐC, BÁO CÁO ĐIỀU HÀNH & TRỢ LÝ AI DÙNG CHUNG ─────────
export async function draftUrgeWithAi({ directiveTaskId = null, directiveTaskIds = [], extraNote = '' }) {
  return callDirectiveAiApi('directive_draft_urge', { directiveTaskId, directiveTaskIds, extraNote });
}

export async function runDirectiveMonitorNow() {
  return callDirectiveAiApi('directive_run_monitor', {});
}

export async function fetchExecutiveReport(params) {
  return callDirectiveAiApi('directive_executive_report', params);
}

export async function askSharedAiAssistant({ question, history = [] }) {
  return callDirectiveAiApi('shared_assistant_chat', { question, history });
}

export async function saveDirectiveSystemSetting(key, value, profileId) {
  const { data, error } = await supabase
    .from('directive_system_settings')
    .upsert({
      key,
      value,
      updated_by: profileId || null,
      updated_at: new Date().toISOString(),
    })
    .select('*')
    .single();
  if (error) throw error;
  return data;
}
