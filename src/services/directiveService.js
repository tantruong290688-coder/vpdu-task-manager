import { supabase } from '../lib/supabase';
import { uploadFileToExternalStorage, deleteFileFromExternalStorage } from '../lib/externalStorage';
import { createNotification } from '../hooks/useNotifications';
import { writeLog } from '../lib/logger';
import {
  buildLinkedInternalTaskDefaults,
  checkClientDocumentSecurity,
  computeClientSha256,
  extractTextFromFile,
  readFileAsBase64,
} from '../lib/directiveConstants';
import { findImplementedTask, implementedCodes } from '../lib/directiveMatching';
import { canApproveDirectives } from '../lib/permissions';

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

// ── 4. XÁC NHẬN ĐỀ XUẤT AI (MỤC 5 & 6) ───────────────────────────
// Gắn mã cơ quan theo đúng tên người duyệt đã xác nhận, để nhiệm vụ vào được phần theo dõi, nhắc việc của cơ quan
async function resolveLeadAgencyId(name) {
  const wanted = String(name || '').normalize('NFC').trim().toLowerCase();
  if (!wanted) return null;
  const { data: agencies } = await supabase.from('directive_agencies').select('id, name, short_name').eq('is_active', true);
  const norm = (v) => String(v || '').normalize('NFC').trim().toLowerCase();
  const list = agencies || [];
  const exact = list.find((a) => norm(a.name) === wanted || norm(a.short_name) === wanted);
  const partial = list.find((a) => wanted.includes(norm(a.name)) || (a.short_name && wanted.includes(norm(a.short_name))));
  return (exact || partial)?.id || null;
}

const PRODUCT_DOC_COLUMNS =
  'id, doc_code, issued_date, title, file_name, file_size, mime_type, storage_bucket, storage_path, storage_url, content_sha256, security_level';

async function findDocumentByCode(code) {
  if (!code) return null;
  const { data, error } = await supabase
    .from('directive_documents')
    .select(PRODUCT_DOC_COLUMNS)
    .in('doc_code', [code, `Số ${code}`])
    .eq('is_deleted', false)
    .order('issued_date', { ascending: false })
    .limit(1);
  if (error) throw error;
  return data?.[0] || null;
}

/**
 * Ghi nhận cơ quan đã tham mưu xong: gắn văn bản Ban Thường vụ đã ban hành làm minh chứng rồi chốt hoàn thành.
 * Người không có quyền phê duyệt thì chuyển sang chờ kiểm tra. Ngày hoàn thành là ngày ban hành văn bản.
 */
async function recordIssuedProduct({ taskId, doc, agencyName, quote, profile }) {
  const label = `${doc.doc_code || ''}${doc.issued_date ? ` ngày ${doc.issued_date.split('-').reverse().join('/')}` : ''}`.trim();
  const summary = `Ban Thường vụ Đảng ủy đã ban hành ${label || doc.title}`;
  const { data: report, error: repErr } = await supabase
    .from('directive_reports')
    .insert({
      directive_task_id: taskId,
      document_id: doc.id,
      agency_name: agencyName || null,
      report_number: doc.doc_code || null,
      report_date: doc.issued_date || new Date().toISOString().slice(0, 10),
      summary,
      review_status: 'pending_review',
      submitted_by: profile?.id || null,
    })
    .select('id')
    .single();
  if (repErr) throw repErr;
  const { error: evErr } = await supabase.from('directive_evidences').insert({
    directive_task_id: taskId,
    report_id: report.id,
    document_id: doc.id,
    title: doc.title || doc.doc_code,
    description: quote || null,
    file_name: doc.file_name || null,
    file_size: doc.file_size || null,
    mime_type: doc.mime_type || null,
    storage_bucket: doc.storage_bucket || null,
    storage_path: doc.storage_path || null,
    storage_url: doc.storage_url || null,
    content_sha256: doc.content_sha256 || null,
    security_level: doc.security_level || 'noi_bo',
    uploaded_by: profile?.id || null,
  });
  if (evErr) throw evErr;
  await updateDirectiveTask(taskId, { business_status: 'reported_pending_review', latest_result_summary: summary });
  if (!canApproveDirectives(profile)) return false;
  await approveAndCloseDirectiveTask({
    directiveTaskId: taskId,
    appraisalOpinion: `${summary}.`,
    completedAt: doc.issued_date ? `${doc.issued_date}T12:00:00+07:00` : null,
    profile,
  });
  return true;
}

export async function confirmAiProposal({ proposal, editedData = null, profile }) {
  const data = { ...(editedData || proposal.proposed_data || {}) };
  let completed = false;
  let warning = '';
  if (['create_task', 'amend_task'].includes(proposal.proposal_type)) {
    data.lead_agency_id = await resolveLeadAgencyId(data.lead_agency_name);
  }
  let appliedTaskId = data.target_directive_task_id || proposal.target_directive_task_id || null;

  // Việc tham mưu có thể vừa được duyệt sau lúc phân tích: đối chiếu lại theo số hiệu văn bản cấp trên
  if (proposal.proposal_type === 'attach_report' && !appliedTaskId) {
    const { data: openTasks, error } = await supabase
      .from('directive_tasks')
      .select('id, title, source_doc_number, business_status, tracking_closed')
      .eq('tracking_closed', false);
    if (error) throw error;
    const codes = implementedCodes({
      proposedData: data,
      quote: proposal.citation_quote,
      docTitle: proposal.document?.title,
      docCode: proposal.document?.doc_code,
    });
    appliedTaskId = findImplementedTask(codes, openTasks || [])?.id || null;
    if (!appliedTaskId) throw new Error('Chưa rõ văn bản này hoàn thành việc nào, đề nghị chọn việc tham mưu rồi ghi nhận.');
  }

  if (proposal.proposal_type === 'create_task') {
    const { data: doc } = await supabase
      .from('directive_documents')
      .select('id, doc_code, issued_date')
      .eq('id', proposal.document_id)
      .single();

    const missingLead = !String(data.lead_agency_name || '').trim() || /chưa xác định/i.test(String(data.lead_agency_name || ''));
    const missingDue = !data.due_date && !data.product_document?.doc_code;

    // Công văn của xã giao tham mưu theo văn bản cấp trên: sổ theo dõi ghi số hiệu văn bản cấp trên
    const upperDoc = data.source_doc_number ? await findDocumentByCode(data.source_doc_number) : null;

    const productCode = data.product_document?.doc_code || null;
    const productDoc = await findDocumentByCode(productCode);
    if (productCode && !productDoc) throw new Error(`Chưa thấy ${productCode} trong Thư mục văn bản nên chưa ghi nhận hoàn thành được.`);
    if (productCode && missingLead) throw new Error('Đề nghị chọn cơ quan tham mưu trước khi ghi nhận hoàn thành.');

    const clarifyParts = [];
    if (missingLead) clarifyParts.push('chưa rõ cơ quan chủ trì');
    if (missingDue) clarifyParts.push('chưa rõ thời hạn hoàn thành');
    const basisNotes = [];
    if (!missingLead && data.lead_agency_basis === 'de_xuat') basisNotes.push('Văn bản không nêu cơ quan tham mưu; cơ quan do Văn phòng đề xuất.');
    if (data.due_date && data.due_basis === 'de_xuat') basisNotes.push('Văn bản không ghi thời hạn; thời hạn do Văn phòng đề xuất.');
    else if (data.deadline_text && data.due_date !== proposal.proposed_data?.due_date) basisNotes.push(`Văn bản ghi thời hạn: ${data.deadline_text}; Văn phòng ấn định lại.`);
    // Đủ cơ quan, thời hạn thì vẫn giữ lưu ý của lượt phân tích (quá hạn của tỉnh, đã có sản phẩm...)
    const clarifyLine =
      clarifyParts.length > 0
        ? `[Cần tham mưu làm rõ: ${clarifyParts.join(', ')}] ${data.clarification_note || 'Đề nghị Văn phòng Đảng ủy tham mưu cấp có thẩm quyền xem xét, chỉ đạo cụ thể.'}`
        : data.clarification_note
          ? `Lưu ý khi phân tích văn bản: ${data.clarification_note}`
          : null;

    const created = await createDirectiveTask(
      {
        title: data.title || 'Nhiệm vụ chỉ đạo từ văn bản nguồn',
        content: data.content || data.title || '',
        issuing_body: data.issuing_body || 'Đảng ủy',
        source_document_id: upperDoc?.id || proposal.document_id,
        source_doc_number: data.source_doc_number || doc?.doc_code || null,
        source_doc_date: data.source_doc_number ? data.source_doc_date || upperDoc?.issued_date || null : doc?.issued_date || null,
        source_citation: proposal.citation_quote || null,
        source_page_section: proposal.citation_location || null,
        lead_agency_id: data.lead_agency_id || null,
        lead_agency_name: missingLead ? 'Chưa xác định cơ quan chủ trì' : data.lead_agency_name,
        coordinating_agency_names: Array.isArray(data.coordinating_agency_names) ? data.coordinating_agency_names : [],
        supervising_leader_name: data.supervising_leader_name || null,
        due_date: data.due_date || null,
        required_product: data.required_product || null,
        required_indicators: Array.isArray(data.required_indicators) ? data.required_indicators : [],
        business_status: missingLead ? 'pending_confirm' : 'assigned',
        followup_notes: [...basisNotes, clarifyLine].filter(Boolean).join(' ') || null,
      },
      profile
    );
    appliedTaskId = created.id;
    if (productDoc) {
      // Nhiệm vụ đã lập xong; nếu bước chốt gặp lỗi thì báo để xử lý trong sổ, không để đề xuất bị duyệt lại lần hai
      try {
        completed = await recordIssuedProduct({
          taskId: created.id,
          doc: productDoc,
          agencyName: data.lead_agency_name,
          quote: data.product_document?.quote,
          profile,
        });
      } catch (err) {
        warning = `Đã lập việc ${created.task_code} nhưng chưa ghi nhận hoàn thành: ${err.message}`;
      }
    }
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
    if (data.lead_agency_name) {
      patch.lead_agency_name = data.lead_agency_name;
      patch.lead_agency_id = data.lead_agency_id;
    }
    if (Object.keys(patch).length > 0) await updateDirectiveTask(appliedTaskId, patch);
  } else if (proposal.proposal_type === 'link_reminder' && appliedTaskId) {
    await updateDirectiveTask(appliedTaskId, {
      followup_notes: `[Nhắc lại từ văn bản] ${proposal.citation_quote || data.content || ''}`,
    });
  } else if (proposal.proposal_type === 'attach_report' && data.is_final_product === true) {
    const { data: doc, error } = await supabase
      .from('directive_documents')
      .select(PRODUCT_DOC_COLUMNS)
      .eq('id', proposal.document_id)
      .single();
    if (error) throw error;
    completed = await recordIssuedProduct({
      taskId: appliedTaskId,
      doc,
      agencyName: data.lead_agency_name || proposal.target_task?.lead_agency_name,
      quote: proposal.citation_quote,
      profile,
    });
  } else if (proposal.proposal_type === 'attach_report' && appliedTaskId) {
    const { data: doc } = await supabase
      .from('directive_documents')
      .select('id, doc_code, issued_date, title, file_name, file_size, mime_type, storage_bucket, storage_path, storage_url, content_sha256, security_level, extracted_text')
      .eq('id', proposal.document_id)
      .maybeSingle();

    const summaryText =
      data.report_summary || data.content || proposal.citation_quote || doc?.title || 'Báo cáo kết quả từ văn bản nguồn';

    const { data: createdReport } = await supabase
      .from('directive_reports')
      .insert({
        directive_task_id: appliedTaskId,
        document_id: proposal.document_id,
        agency_name: data.lead_agency_name || null,
        report_number: doc?.doc_code || null,
        report_date: doc?.issued_date || new Date().toISOString().slice(0, 10),
        summary: summaryText,
        review_status: 'pending_review',
        submitted_by: profile?.id || null,
      })
      .select('id')
      .single();

    // Bước 4: Tự động liên kết tài liệu minh chứng với nhiệm vụ
    if (doc) {
      await supabase.from('directive_evidences').insert({
        directive_task_id: appliedTaskId,
        report_id: createdReport?.id || null,
        document_id: proposal.document_id,
        title: doc.title || 'Tài liệu báo cáo & minh chứng',
        description: proposal.citation_quote || null,
        file_name: doc.file_name || null,
        file_size: doc.file_size || null,
        mime_type: doc.mime_type || null,
        storage_bucket: doc.storage_bucket || null,
        storage_path: doc.storage_path || null,
        storage_url: doc.storage_url || null,
        content_sha256: doc.content_sha256 || null,
        security_level: doc.security_level || 'noi_bo',
        uploaded_by: profile?.id || null,
      });
    }

    await updateDirectiveTask(appliedTaskId, {
      business_status: 'reported_pending_review',
      latest_result_summary: summaryText,
    });

    // Bước 4: Tự động gọi AI đối chiếu sản phẩm đầu ra với nhiệm vụ được giao (nếu phi mật)
    const isSecretDoc = ['mat', 'toi_mat', 'tuyet_mat'].includes(doc?.security_level);
    if (createdReport?.id && !isSecretDoc) {
      try {
        await compareReportWithAi({
          reportId: createdReport.id,
          directiveTaskId: appliedTaskId,
          documentId: proposal.document_id,
          reportNumber: doc?.doc_code || '',
          reportDate: doc?.issued_date || null,
          agencyName: data.lead_agency_name || '',
          reportText: doc?.extracted_text || summaryText,
          securityLevel: doc?.security_level || 'noi_bo',
          allowAiProcessing: true,
        });
      } catch (cmpErr) {
        console.warn('[confirmAiProposal] Auto AI compare fallback:', cmpErr?.message);
      }
    }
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

  return { appliedTaskId, completed, warning };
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

  let storageUrl = null;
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
 * Xác nhận hoàn thành & kết thúc theo dõi (chỉ người có can_approve_directives — kiểm tra cả DB trigger!)
 */
export async function approveAndCloseDirectiveTask({ directiveTaskId, appraisalOpinion, closeTracking = true, completedAt = null, profile }) {
  const { data, error } = await supabase
    .from('directive_tasks')
    .update({
      business_status: closeTracking ? 'closed' : 'completed_verified',
      tracking_closed: Boolean(closeTracking),
      progress: 100,
      appraisal_opinion: appraisalOpinion || 'Đã kiểm tra báo cáo và đầy đủ tài liệu minh chứng.',
      completed_at: completedAt || new Date().toISOString(),
      verified_by: profile?.id || null,
      verified_at: new Date().toISOString(),
      closed_at: closeTracking ? new Date().toISOString() : null,
    })
    .eq('id', directiveTaskId)
    .select('*')
    .single();
  if (error) throw error;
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
