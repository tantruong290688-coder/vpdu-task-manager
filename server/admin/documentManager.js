import {
  deleteAdminStorageObject,
  generateAdminPresignedDownloadUrl,
  reconcileStorageMetrics,
} from './storageManager.js';
import { analyzeDirectiveDocument } from '../directives/documentAnalyzer.js';

function inferIssuingGroup(doc) {
  if (doc.issuing_group) return doc.issuing_group;
  const auth = String(doc.issuing_authority || '').toLowerCase();
  if (doc.category === 'chi_dao_btv' || auth.includes('ban thường vụ')) return 'btv_dang_uy';
  if (doc.category === 'chi_dao_ttdu' || auth.includes('thường trực')) return 'tt_dang_uy';
  if (auth.includes('văn phòng đảng ủy') || auth.includes('vpđu')) return 'vp_dang_uy';
  if (auth.includes('đảng ủy') || ['chi_dao_dang_uy', 'nghi_quyet_ket_luan', 'chuong_trinh_ke_hoach'].includes(doc.category)) return 'dang_uy';
  return 'co_quan_khac';
}

function inferDocRole(doc) {
  if (doc.doc_role) return doc.doc_role;
  if (doc.category === 'bao_cao_ket_qua_minh_chung') {
    return doc.doc_classification === 'evidence_submission' ? 'evidence' : 'result_report';
  }
  if (doc.category === 'nghi_quyet_ket_luan') return 'conclusion';
  if (doc.doc_classification === 'new_directive') return 'assignment';
  if (doc.doc_classification === 'informational') return 'informational';
  return 'directive';
}

/**
 * Danh sách quản lý văn bản chỉ đạo đầy đủ (KPI thời gian thực + tìm kiếm + lọc + sắp xếp + phân trang)
 */
export async function listAdminDocuments({ db, params = {} }) {
  const [docsRes, tasksRes, reportsRes, evsRes, agenciesRes] = await Promise.all([
    db
      .from('directive_documents')
      .select(`
        *,
        uploader:profiles!directive_documents_uploaded_by_fkey(id, full_name, email),
        deleter:profiles!directive_documents_deleted_by_fkey(id, full_name, email)
      `)
      .order('created_at', { ascending: false }),
    db
      .from('directive_tasks')
      .select('id, task_code, title, source_document_id, lead_agency_id, lead_agency_name, business_status, tracking_closed, progress, due_date'),
    db
      .from('directive_reports')
      .select('id, directive_task_id, document_id, report_number, review_status'),
    db
      .from('directive_evidences')
      .select('id, directive_task_id, document_id, title, verification_status, file_size'),
    db.from('directive_agencies').select('id, name, short_name').order('sort_order', { ascending: true }),
  ]);

  if (docsRes.error) throw new Error('Lỗi tải danh sách văn bản: ' + docsRes.error.message);

  const rawDocs = docsRes.data || [];
  const tasks = tasksRes.data || [];
  const reports = reportsRes.data || [];
  const evidences = evsRes.data || [];

  const tasksByDoc = new Map();
  for (const t of tasks) {
    if (!t.source_document_id) continue;
    if (!tasksByDoc.has(t.source_document_id)) tasksByDoc.set(t.source_document_id, []);
    tasksByDoc.get(t.source_document_id).push(t);
  }
  const reportsByDoc = new Map();
  for (const r of reports) {
    if (!r.document_id) continue;
    if (!reportsByDoc.has(r.document_id)) reportsByDoc.set(r.document_id, []);
    reportsByDoc.get(r.document_id).push(r);
  }
  const evsByDoc = new Map();
  for (const e of evidences) {
    if (!e.document_id) continue;
    if (!evsByDoc.has(e.document_id)) evsByDoc.set(e.document_id, []);
    evsByDoc.get(e.document_id).push(e);
  }

  // Làm giàu dữ liệu từng văn bản
  const enriched = rawDocs.map((d) => {
    const linkedTasks = tasksByDoc.get(d.id) || [];
    const linkedReports = reportsByDoc.get(d.id) || [];
    const linkedEvs = evsByDoc.get(d.id) || [];
    const totalTasks = linkedTasks.length;
    const completedTasks = linkedTasks.filter(
      (t) => t.tracking_closed || ['completed_verified', 'closed'].includes(t.business_status)
    ).length;
    const avgProgress =
      totalTasks > 0
        ? Math.round(linkedTasks.reduce((sum, t) => sum + Number(t.progress || 0), 0) / totalTasks)
        : 0;
    const allTasksCompleted = totalTasks > 0 && completedTasks === totalTasks;
    const agenciesInvolved = [...new Set(linkedTasks.map((t) => t.lead_agency_name).filter(Boolean))];
    const agencyIdsInvolved = [...new Set(linkedTasks.map((t) => t.lead_agency_id).filter(Boolean))];

    const isDeleted = Boolean(d.is_deleted);
    const storageStatus = isDeleted ? 'trashed' : d.storage_status || (allTasksCompleted ? 'archived' : 'active');

    return {
      ...d,
      is_deleted: isDeleted,
      storage_status: storageStatus,
      issuing_group: inferIssuingGroup(d),
      doc_role: inferDocRole(d),
      tasks_count: totalTasks,
      tasks_completed_count: completedTasks,
      tasks_progress_pct: allTasksCompleted ? 100 : avgProgress,
      all_tasks_completed: allTasksCompleted,
      reports_count: linkedReports.length,
      evidences_count: linkedEvs.length,
      agencies_involved: agenciesInvolved,
      agency_ids_involved: agencyIdsInvolved,
    };
  });

  // 1. Tính 9 chỉ số KPI tổng quan theo thời gian thực (Mục II.1)
  const activeDocs = enriched.filter((d) => !d.is_deleted);
  const trashedDocs = enriched.filter((d) => d.is_deleted);

  const isReportOrEvidence = (d) =>
    d.category === 'bao_cao_ket_qua_minh_chung' || ['result_report', 'evidence'].includes(d.doc_role);

  const kpis = {
    totalManaged: activeDocs.length,
    directiveAndConclusion: activeDocs.filter((d) => !isReportOrEvidence(d)).length,
    reportsAndEvidences: activeDocs.filter(isReportOrEvidence).length,
    aiAnalyzed: activeDocs.filter((d) => ['completed', 'confirmed'].includes(d.ai_status)).length,
    aiNotAnalyzed: activeDocs.filter((d) => ['pending', 'blocked_security', 'skipped_duplicate'].includes(d.ai_status)).length,
    aiProcessingOrFailed: activeDocs.filter((d) => ['processing', 'failed'].includes(d.ai_status)).length,
    allTasksCompleted: activeDocs.filter((d) => d.all_tasks_completed).length,
    inTrash: trashedDocs.length,
    totalStorageBytes: enriched.reduce((sum, d) => sum + Number(d.file_size || 0), 0),
  };

  // 2. Lọc theo tham số người dùng (KPI card click, tìm kiếm, bộ lọc nâng cao)
  let filtered = enriched;

  const kpiFilter = params.kpiFilter || '';
  if (kpiFilter === 'trash') {
    filtered = filtered.filter((d) => d.is_deleted);
  } else {
    // Mặc định ẩn thùng rác trừ khi chọn xem thùng rác hoặc filter='all_including_trash'
    if (params.includeTrash !== true && params.storageStatus !== 'trashed') {
      filtered = filtered.filter((d) => !d.is_deleted);
    }
    if (kpiFilter === 'directive_conclusion') filtered = filtered.filter((d) => !isReportOrEvidence(d));
    else if (kpiFilter === 'report_evidence') filtered = filtered.filter(isReportOrEvidence);
    else if (kpiFilter === 'ai_done') filtered = filtered.filter((d) => ['completed', 'confirmed'].includes(d.ai_status));
    else if (kpiFilter === 'ai_pending') filtered = filtered.filter((d) => ['pending', 'blocked_security', 'skipped_duplicate'].includes(d.ai_status));
    else if (kpiFilter === 'ai_error') filtered = filtered.filter((d) => ['processing', 'failed'].includes(d.ai_status));
    else if (kpiFilter === 'tasks_completed') filtered = filtered.filter((d) => d.all_tasks_completed);
  }

  if (params.keyword?.trim()) {
    const kw = params.keyword.trim().toLowerCase();
    filtered = filtered.filter((d) =>
      [d.doc_code, d.title, d.summary, d.extracted_text, d.file_name, d.issuing_authority]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(kw))
    );
  }

  if (params.issuingGroup) filtered = filtered.filter((d) => d.issuing_group === params.issuingGroup);
  if (params.docRole) filtered = filtered.filter((d) => d.doc_role === params.docRole);
  if (params.category) filtered = filtered.filter((d) => d.category === params.category);
  if (params.agencyId) filtered = filtered.filter((d) => d.agency_ids_involved.includes(params.agencyId));
  if (params.aiStatus) filtered = filtered.filter((d) => d.ai_status === params.aiStatus);
  if (params.storageStatus) filtered = filtered.filter((d) => d.storage_status === params.storageStatus);

  if (params.taskState === 'all_completed') filtered = filtered.filter((d) => d.all_tasks_completed);
  else if (params.taskState === 'in_progress') filtered = filtered.filter((d) => d.tasks_count > 0 && !d.all_tasks_completed);
  else if (params.taskState === 'no_tasks') filtered = filtered.filter((d) => d.tasks_count === 0);

  if (params.dateField === 'uploaded') {
    if (params.dateFrom) filtered = filtered.filter((d) => (d.created_at || '').slice(0, 10) >= params.dateFrom);
    if (params.dateTo) filtered = filtered.filter((d) => (d.created_at || '').slice(0, 10) <= params.dateTo);
  } else {
    if (params.dateFrom) filtered = filtered.filter((d) => d.issued_date && d.issued_date >= params.dateFrom);
    if (params.dateTo) filtered = filtered.filter((d) => d.issued_date && d.issued_date <= params.dateTo);
  }

  if (params.sizeRange === 'small') filtered = filtered.filter((d) => Number(d.file_size || 0) < 512 * 1024);
  else if (params.sizeRange === 'medium') filtered = filtered.filter((d) => Number(d.file_size || 0) >= 512 * 1024 && Number(d.file_size || 0) <= 5 * 1024 * 1024);
  else if (params.sizeRange === 'large') filtered = filtered.filter((d) => Number(d.file_size || 0) > 5 * 1024 * 1024);

  // 3. Sắp xếp
  const sortBy = params.sortBy || 'updated_at';
  const sortDir = params.sortDir === 'asc' ? 1 : -1;
  filtered.sort((a, b) => {
    if (sortBy === 'file_size') return (Number(a.file_size || 0) - Number(b.file_size || 0)) * sortDir;
    if (sortBy === 'issued_date') return String(a.issued_date || '').localeCompare(String(b.issued_date || '')) * sortDir;
    if (sortBy === 'created_at') return String(a.created_at || '').localeCompare(String(b.created_at || '')) * sortDir;
    return String(a.updated_at || a.created_at || '').localeCompare(String(b.updated_at || b.created_at || '')) * sortDir;
  });

  // 4. Phân trang (10 / 20 / 50 / 100)
  const totalFiltered = filtered.length;
  const pageSize = [10, 20, 50, 100].includes(Number(params.pageSize)) ? Number(params.pageSize) : 20;
  const page = Math.max(1, Number(params.page || 1));
  const skipPagination = Boolean(params.exportAll);
  const items = skipPagination ? filtered.slice(0, 2000) : filtered.slice((page - 1) * pageSize, page * pageSize);

  // Giảm tải payload: bỏ extracted_text đầy đủ ở danh sách (xem chi tiết sẽ lấy đủ)
  const compactItems = items.map(({ extracted_text, ...rest }) => ({
    ...rest,
    has_extracted_text: Boolean(extracted_text && extracted_text.length > 0),
  }));

  return {
    kpis,
    items: compactItems,
    pagination: { page, pageSize, total: totalFiltered, totalPages: Math.max(1, Math.ceil(totalFiltered / pageSize)) },
    agencies: agenciesRes.data || [],
  };
}

/**
 * Chi tiết 1 văn bản + danh sách nhiệm vụ, báo cáo, minh chứng liên quan + link xem trước/tải an toàn
 */
export async function getAdminDocumentDetail({ db, documentId }) {
  const { data: doc, error } = await db
    .from('directive_documents')
    .select(`
      *,
      uploader:profiles!directive_documents_uploaded_by_fkey(id, full_name, email),
      deleter:profiles!directive_documents_deleted_by_fkey(id, full_name, email)
    `)
    .eq('id', documentId)
    .single();
  if (error || !doc) throw new Error('Không tìm thấy văn bản.');

  const [tasksRes, proposalsRes] = await Promise.all([
    db
      .from('directive_tasks')
      .select('id, task_code, title, lead_agency_name, due_date, progress, business_status, tracking_closed')
      .eq('source_document_id', documentId)
      .order('created_at', { ascending: false }),
    db
      .from('directive_ai_proposals')
      .select('*')
      .eq('document_id', documentId)
      .order('created_at', { ascending: false }),
  ]);

  const relatedTasks = tasksRes.data || [];
  const taskIds = relatedTasks.map((t) => t.id);

  // Báo cáo và minh chứng liên quan (trực tiếp qua document_id HOẶC gián tiếp qua các nhiệm vụ được tạo từ văn bản này)
  const [directRepRes, directEvRes] = await Promise.all([
    db
      .from('directive_reports')
      .select('id, directive_task_id, report_number, report_date, agency_name, summary, review_status, ai_assessment')
      .or(taskIds.length > 0 ? `document_id.eq.${documentId},directive_task_id.in.(${taskIds.join(',')})` : `document_id.eq.${documentId}`)
      .order('created_at', { ascending: false }),
    db
      .from('directive_evidences')
      .select('id, directive_task_id, title, file_name, file_size, verification_status, storage_url, created_at')
      .or(taskIds.length > 0 ? `document_id.eq.${documentId},directive_task_id.in.(${taskIds.join(',')})` : `document_id.eq.${documentId}`)
      .order('created_at', { ascending: false }),
  ]);

  // Ký URL tải/xem trước tạm thời (15 phút) cho tệp phi mật lưu trên R2/MinIO
  const isSecret = ['mat', 'toi_mat', 'tuyet_mat'].includes(doc.security_level);
  let signedUrl = null;
  if (!isSecret) {
    if (doc.source_type === 'upload' && doc.storage_bucket && doc.storage_path) {
      try {
        signedUrl = await generateAdminPresignedDownloadUrl(doc.storage_bucket, doc.storage_path, 900);
      } catch {
        signedUrl = doc.storage_url || null;
      }
    } else if (doc.storage_url) {
      signedUrl = doc.storage_url;
    }
  }

  return {
    document: {
      ...doc,
      issuing_group: inferIssuingGroup(doc),
      doc_role: inferDocRole(doc),
      signed_url: signedUrl,
    },
    relatedTasks,
    relatedReports: directRepRes.data || [],
    relatedEvidences: directEvRes.data || [],
    proposals: proposalsRes.data || [],
  };
}

/**
 * Chỉnh sửa thông tin mô tả văn bản (ghi đầy đủ trạng thái trước/sau vào Nhật ký hệ thống)
 */
export async function updateAdminDocument({ db, profile, payload }) {
  const { documentId, doc_code, title, issued_date, issuing_authority, issuing_group, category, doc_role, summary, storage_status } = payload || {};
  if (!documentId) throw new Error('Thiếu mã văn bản cần chỉnh sửa.');

  const { data: beforeDoc, error: fErr } = await db.from('directive_documents').select('*').eq('id', documentId).single();
  if (fErr || !beforeDoc) throw new Error('Không tìm thấy văn bản.');

  const patch = { updated_at: new Date().toISOString() };
  if (doc_code !== undefined) patch.doc_code = doc_code || null;
  if (title !== undefined && String(title).trim()) patch.title = String(title).trim();
  if (issued_date !== undefined) patch.issued_date = issued_date || null;
  if (issuing_authority !== undefined) patch.issuing_authority = issuing_authority || null;
  if (issuing_group) patch.issuing_group = issuing_group;
  if (category) patch.category = category;
  if (doc_role) patch.doc_role = doc_role;
  if (summary !== undefined) patch.summary = summary || null;
  if (storage_status && ['active', 'archived'].includes(storage_status) && !beforeDoc.is_deleted) {
    patch.storage_status = storage_status;
  }

  const { data: updated, error: uErr } = await db
    .from('directive_documents')
    .update(patch)
    .eq('id', documentId)
    .select('*')
    .single();
  if (uErr) throw new Error('Không thể cập nhật thông tin văn bản: ' + uErr.message);

  await db.from('directive_audit_logs').insert({
    document_id: documentId,
    actor_id: profile.id,
    actor_name: profile.full_name || profile.email,
    actor_role: profile.role,
    action_type: 'admin_edit_document',
    target_type: 'directive_document',
    target_id: documentId,
    target_label: `${updated.doc_code ? `[${updated.doc_code}] ` : ''}${updated.title}`,
    summary: `Chỉnh sửa thông tin văn bản "${updated.title}"`,
    before_data: {
      doc_code: beforeDoc.doc_code,
      title: beforeDoc.title,
      issued_date: beforeDoc.issued_date,
      issuing_authority: beforeDoc.issuing_authority,
      issuing_group: beforeDoc.issuing_group,
      category: beforeDoc.category,
      doc_role: beforeDoc.doc_role,
      storage_status: beforeDoc.storage_status,
    },
    after_data: patch,
  });

  return { document: updated };
}

/**
 * Xóa mềm (Soft Delete) 1 hoặc nhiều văn bản -> chuyển vào Thùng rác, giữ nguyên tệp & liên kết
 */
export async function softDeleteAdminDocuments({ db, profile, documentIds = [], reason = '' }) {
  const ids = (Array.isArray(documentIds) ? documentIds : [documentIds]).filter(Boolean);
  if (ids.length === 0) throw new Error('Vui lòng chọn ít nhất 01 văn bản.');
  if (!String(reason || '').trim()) throw new Error('Vui lòng nhập lý do chuyển văn bản vào thùng rác.');

  const { data: beforeDocs } = await db
    .from('directive_documents')
    .select('id, doc_code, title, is_deleted, storage_status')
    .in('id', ids);

  const nowIso = new Date().toISOString();
  const { error } = await db
    .from('directive_documents')
    .update({
      is_deleted: true,
      deleted_at: nowIso,
      deleted_by: profile.id,
      delete_reason: String(reason).trim(),
      storage_status: 'trashed',
    })
    .in('id', ids);
  if (error) throw new Error('Lỗi xóa mềm văn bản: ' + error.message);

  for (const d of beforeDocs || []) {
    await db.from('directive_audit_logs').insert({
      document_id: d.id,
      actor_id: profile.id,
      actor_name: profile.full_name || profile.email,
      actor_role: profile.role,
      action_type: 'soft_delete_document',
      target_type: 'directive_document',
      target_id: d.id,
      target_label: `${d.doc_code ? `[${d.doc_code}] ` : ''}${d.title}`,
      summary: `Chuyển văn bản "${d.title}" vào thùng rác. Lý do: ${String(reason).trim()}`,
      before_data: { is_deleted: d.is_deleted, storage_status: d.storage_status },
      after_data: { is_deleted: true, storage_status: 'trashed', delete_reason: String(reason).trim() },
    });
  }

  await reconcileStorageMetrics({ db, profile }).catch(() => {});
  return { affected: ids.length };
}

/**
 * Khôi phục nguyên trạng 1 hoặc nhiều văn bản từ Thùng rác
 */
export async function restoreAdminDocuments({ db, profile, documentIds = [] }) {
  const ids = (Array.isArray(documentIds) ? documentIds : [documentIds]).filter(Boolean);
  if (ids.length === 0) throw new Error('Vui lòng chọn ít nhất 01 văn bản để khôi phục.');

  const { data: beforeDocs } = await db
    .from('directive_documents')
    .select('id, doc_code, title, delete_reason')
    .in('id', ids);

  const { error } = await db
    .from('directive_documents')
    .update({
      is_deleted: false,
      deleted_at: null,
      deleted_by: null,
      delete_reason: null,
      storage_status: 'active',
    })
    .in('id', ids);
  if (error) throw new Error('Lỗi khôi phục văn bản: ' + error.message);

  for (const d of beforeDocs || []) {
    await db.from('directive_audit_logs').insert({
      document_id: d.id,
      actor_id: profile.id,
      actor_name: profile.full_name || profile.email,
      actor_role: profile.role,
      action_type: 'restore_document',
      target_type: 'directive_document',
      target_id: d.id,
      target_label: `${d.doc_code ? `[${d.doc_code}] ` : ''}${d.title}`,
      summary: `Khôi phục nguyên trạng văn bản "${d.title}" từ thùng rác`,
      before_data: { is_deleted: true, storage_status: 'trashed', delete_reason: d.delete_reason },
      after_data: { is_deleted: false, storage_status: 'active' },
    });
  }

  await reconcileStorageMetrics({ db, profile }).catch(() => {});
  return { affected: ids.length };
}

/**
 * Kiểm tra tác động trước khi Xóa vĩnh viễn (Mục III.2)
 * Bắt buộc kiểm tra: nhiệm vụ liên quan (đang mở vs đã xong), báo cáo/minh chứng cần lưu giữ, dữ liệu AI, dung lượng giải phóng.
 */
export async function inspectHardDeleteImpact({ db, documentIds = [] }) {
  const ids = (Array.isArray(documentIds) ? documentIds : [documentIds]).filter(Boolean);
  if (ids.length === 0) throw new Error('Thiếu danh sách văn bản cần kiểm tra tác động.');

  const [docsRes, tasksRes, repsRes, evsRes, propsRes] = await Promise.all([
    db.from('directive_documents').select('id, doc_code, title, file_name, file_size, source_type, storage_bucket, storage_path, is_deleted, ai_status').in('id', ids),
    db.from('directive_tasks').select('id, task_code, title, source_document_id, business_status, tracking_closed').in('source_document_id', ids),
    db.from('directive_reports').select('id, document_id, report_number, review_status').in('document_id', ids),
    db.from('directive_evidences').select('id, document_id, title, verification_status').in('document_id', ids),
    db.from('directive_ai_proposals').select('id, document_id, status').in('document_id', ids),
  ]);

  const docs = docsRes.data || [];
  const tasks = tasksRes.data || [];
  const reps = repsRes.data || [];
  const evs = evsRes.data || [];
  const props = propsRes.data || [];

  const openTasks = tasks.filter(
    (t) => !t.tracking_closed && !['completed_verified', 'closed', 'cancelled', 'replaced'].includes(t.business_status)
  );
  const closedTasks = tasks.filter(
    (t) => t.tracking_closed || ['completed_verified', 'closed'].includes(t.business_status)
  );
  const retainedEvidences = evs.filter((e) => e.verification_status === 'verified');
  const retainedReports = reps.filter((r) => r.review_status === 'approved');
  const notInTrash = docs.filter((d) => !d.is_deleted);

  const reclaimableBytes = docs
    .filter((d) => d.source_type === 'upload' && d.storage_path)
    .reduce((sum, d) => sum + Number(d.file_size || 0), 0);

  const blockReasons = [];
  if (notInTrash.length > 0) {
    blockReasons.push(`Có ${notInTrash.length} văn bản chưa chuyển vào Thùng rác. Bắt buộc xóa mềm trước khi xóa vĩnh viễn.`);
  }
  if (openTasks.length > 0) {
    blockReasons.push(
      `Không được xóa trực tiếp vì có ${openTasks.length} nhiệm vụ chỉ đạo CHƯA HOÀN THÀNH đang lấy văn bản này làm căn cứ (${openTasks.slice(0, 5).map((t) => t.task_code).join(', ')}). Phải xử lý/gỡ liên kết trước.`
    );
  }
  if (retainedEvidences.length > 0 || retainedReports.length > 0) {
    blockReasons.push(
      `Văn bản đang là báo cáo/minh chứng đã thẩm định cần lưu giữ (${retainedReports.length} báo cáo đạt, ${retainedEvidences.length} minh chứng đã xác minh).`
    );
  }

  return {
    documentsCount: docs.length,
    documents: docs.map((d) => ({
      id: d.id,
      doc_code: d.doc_code,
      title: d.title,
      source_type: d.source_type,
      file_size: Number(d.file_size || 0),
      is_deleted: Boolean(d.is_deleted),
    })),
    relatedTasksTotal: tasks.length,
    openTasksCount: openTasks.length,
    closedTasksCount: closedTasks.length,
    openTasksSample: openTasks.slice(0, 10),
    relatedReportsCount: reps.length,
    relatedEvidencesCount: evs.length,
    retainedEvidencesCount: retainedEvidences.length,
    aiProposalsCount: props.length,
    aiAnalyzedCount: docs.filter((d) => ['completed', 'confirmed'].includes(d.ai_status)).length,
    reclaimableBytes,
    canHardDelete: blockReasons.length === 0,
    blockReasons,
    impactNotes: [
      'Các nhiệm vụ chỉ đạo, báo cáo, minh chứng và lịch sử kiểm toán hiện có KHÔNG bị xóa dây chuyền (chỉ gỡ tham chiếu nguồn).',
      'Nếu văn bản đồng bộ từ Google Drive: tệp gốc trên Google Drive vẫn được giữ nguyên.',
      'Nếu văn bản tải lên từ máy tính: tệp vật lý trên Cloudflare R2/MinIO sẽ bị xóa vĩnh viễn và giải phóng dung lượng ngay.',
    ],
  };
}

/**
 * Xóa vĩnh viễn (Hard Delete) — Bắt buộc xác nhận 2 bước + kiểm tra ràng buộc nghiệp vụ trên máy chủ
 */
export async function hardDeleteAdminDocuments({ db, profile, documentIds = [], confirmPhrase = '', reason = '' }) {
  if (String(confirmPhrase || '').trim().toUpperCase() !== 'XOA VINH VIEN') {
    throw new Error('Xác nhận bước 2 không hợp lệ: vui lòng nhập chính xác cụm từ "XOA VINH VIEN".');
  }
  if (!String(reason || '').trim()) {
    throw new Error('Bắt buộc nhập lý do xóa vĩnh viễn để lưu nhật ký kiểm toán.');
  }

  // Tái kiểm tra tác động tại máy chủ (không tin tưởng kết quả từ client!)
  const impact = await inspectHardDeleteImpact({ db, documentIds });
  if (!impact.canHardDelete) {
    throw new Error('Bị chặn xóa vĩnh viễn do ràng buộc nghiệp vụ: ' + impact.blockReasons.join(' '));
  }

  const ids = impact.documents.map((d) => d.id);
  const { data: fullDocs } = await db.from('directive_documents').select('*').in('id', ids);

  const storageErrors = [];
  const deletedDocs = [];

  for (const doc of fullDocs || []) {
    // 1. Xóa tệp vật lý trên R2/MinIO trước nếu là tệp tải lên
    let storageDeleted = false;
    if (doc.source_type === 'upload' && doc.storage_bucket && doc.storage_path) {
      try {
        await deleteAdminStorageObject(doc.storage_bucket, doc.storage_path);
        storageDeleted = true;
      } catch (s3Err) {
        storageErrors.push({ id: doc.id, title: doc.title, error: s3Err.message });
        // Nếu xóa tệp kho lưu trữ thất bại -> dừng xóa bản ghi DB của tệp này để tránh tạo file mồ côi không đồng bộ!
        continue;
      }
    }

    // 2. Xóa bản ghi văn bản (KHÔNG xóa dây chuyền directive_tasks/reports/evidences/audit_logs vì FK là ON DELETE SET NULL)
    const { error: delErr } = await db.from('directive_documents').delete().eq('id', doc.id);
    if (delErr) {
      storageErrors.push({ id: doc.id, title: doc.title, error: 'Lỗi xóa DB: ' + delErr.message });
      continue;
    }

    deletedDocs.push(doc);

    // 3. Ghi nhật ký hệ thống bất biến
    await db.from('directive_audit_logs').insert({
      actor_id: profile.id,
      actor_name: profile.full_name || profile.email,
      actor_role: profile.role,
      action_type: 'hard_delete_document',
      target_type: 'directive_document',
      target_id: doc.id,
      target_label: `${doc.doc_code ? `[${doc.doc_code}] ` : ''}${doc.title}`,
      summary: `Xóa vĩnh viễn văn bản "${doc.title}" (giải phóng ${storageDeleted ? Number(doc.file_size || 0) : 0} bytes). Lý do: ${String(reason).trim()}`,
      before_data: {
        id: doc.id,
        doc_code: doc.doc_code,
        title: doc.title,
        file_name: doc.file_name,
        file_size: doc.file_size,
        source_type: doc.source_type,
        storage_path: doc.storage_path,
      },
      after_data: { deleted_permanently: true, storage_deleted: storageDeleted, reason: String(reason).trim() },
    });
  }

  // 4. Đồng bộ lại bộ đếm dung lượng sau xóa
  await reconcileStorageMetrics({ db, profile }).catch(() => {});

  return {
    deletedCount: deletedDocs.length,
    storageErrors,
    reclaimedBytes: deletedDocs
      .filter((d) => d.source_type === 'upload')
      .reduce((sum, d) => sum + Number(d.file_size || 0), 0),
  };
}

/**
 * Yêu cầu AI phân tích lại văn bản (chặn văn bản trong thùng rác & văn bản mật)
 */
export async function reanalyzeAdminDocument({ auth, documentId }) {
  const { db, profile } = auth;
  const { data: doc, error } = await db.from('directive_documents').select('*').eq('id', documentId).single();
  if (error || !doc) throw new Error('Không tìm thấy văn bản.');
  if (doc.is_deleted || doc.storage_status === 'trashed') {
    throw new Error('Không được phân tích AI đối với văn bản đang ở trong Thùng rác. Hãy khôi phục trước.');
  }
  if (['mat', 'toi_mat', 'tuyet_mat'].includes(doc.security_level)) {
    throw new Error('Tài liệu thuộc phạm vi mật: hệ thống tuyệt đối chặn gửi tới AI API.');
  }

  const res = await analyzeDirectiveDocument({
    auth,
    payload: {
      documentId,
      allowAiProcessing: true,
      forceReanalyze: true,
    },
  });

  await db.from('directive_audit_logs').insert({
    document_id: documentId,
    actor_id: profile.id,
    actor_name: profile.full_name || profile.email,
    actor_role: profile.role,
    action_type: 'admin_reanalyze_ai',
    target_type: 'directive_document',
    target_id: documentId,
    target_label: `${doc.doc_code ? `[${doc.doc_code}] ` : ''}${doc.title}`,
    summary: `Quản trị viên yêu cầu AI phân tích lại văn bản "${doc.title}"`,
    after_data: { status: res.status, proposals_count: res.proposals?.length || 0, model: res.model || null },
  });

  return res;
}
