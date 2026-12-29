import { callGemini } from './geminiClient.js';
import { getVietnamDateInfo, addDaysToDateStr } from './security.js';

const CLOSED_STATUSES = new Set(['completed_verified', 'closed']);
const INACTIVE_STATUSES = new Set(['cancelled', 'replaced']);

/**
 * Báo cáo điều hành tự động 100% lấy từ dữ liệu thực tế CSDL (Mục 10).
 * Hỗ trợ 5 loại báo cáo:
 *  1. daily          - Báo cáo nhanh hằng ngày
 *  2. weekly         - Báo cáo hằng tuần
 *  3. meeting        - Báo cáo phục vụ cuộc họp Thường trực, Ban Thường vụ Đảng ủy
 *  4. by_agency      - Báo cáo theo cơ quan, đơn vị
 *  5. by_specialist  - Báo cáo theo chuyên viên Văn phòng (tách bạch kết quả cơ quan vs kết quả theo dõi chuyên viên)
 */
export async function generateExecutiveReport({ auth, payload }) {
  const { db, profile, isAdmin, isManager, isViewer, isAgency, canManageDirectives } = auth;
  const {
    reportType = 'daily',
    startDate = null,
    endDate = null,
    issuingBody = null,
    agencyId = null,
    sourceDocumentId = null,
    withAiNarrative = false,
  } = payload || {};

  const { todayStr } = getVietnamDateInfo();
  const in2DaysStr = addDaysToDateStr(todayStr, 2);
  const weekAgoStr = addDaysToDateStr(todayStr, -7);

  // Nạp nhiệm vụ chỉ đạo trong phạm vi phân quyền
  let q = db
    .from('directive_tasks')
    .select(`
      id, task_code, title, content, issuing_body, source_document_id, source_doc_number, source_doc_date,
      lead_agency_id, lead_agency_name, coordinating_agency_names,
      office_leader_id, monitor_specialist_id, assigned_date, due_date, required_product,
      progress, business_status, tracking_closed, latest_result_summary, appraisal_opinion,
      followup_notes, difficulties, proposed_solution, completed_at, verified_at, created_at,
      source_document:directive_documents!directive_tasks_source_document_id_fkey(id, doc_code, title, issued_date, issuing_authority),
      monitor_specialist:profiles!directive_tasks_monitor_specialist_id_fkey(id, full_name, position),
      office_leader:profiles!directive_tasks_office_leader_id_fkey(id, full_name)
    `)
    .order('due_date', { ascending: true, nullsFirst: false });

  if (startDate) q = q.gte('assigned_date', startDate);
  if (endDate) q = q.lte('assigned_date', endDate);
  if (issuingBody) q = q.eq('issuing_body', issuingBody);
  if (agencyId) q = q.eq('lead_agency_id', agencyId);
  if (sourceDocumentId) q = q.eq('source_document_id', sourceDocumentId);

  if (isAgency && profile.agency_id) {
    q = q.or(`lead_agency_id.eq.${profile.agency_id},coordinating_agency_ids.cs.{${profile.agency_id}}`);
  } else if (!isAdmin && !isManager && !isViewer && !canManageDirectives) {
    q = q.or(`monitor_specialist_id.eq.${profile.id},created_by.eq.${profile.id}`);
  }

  const { data: tasksRaw, error } = await q;
  if (error) throw new Error('Lỗi truy vấn báo cáo: ' + error.message);
  const tasks = tasksRaw || [];
  const taskIds = tasks.map((t) => t.id);

  // Nạp báo cáo kết quả, nhắc việc đôn đốc và liên kết nhiệm vụ nội bộ
  let reports = [];
  let reminders = [];
  let internalLinks = [];
  let linkedInternalTasks = [];

  if (taskIds.length > 0) {
    const [repRes, remRes, linkRes] = await Promise.all([
      db
        .from('directive_reports')
        .select('id, directive_task_id, report_number, report_date, review_status, ai_assessment, created_at')
        .in('directive_task_id', taskIds),
      db
        .from('directive_reminders')
        .select('id, directive_task_id, reminder_type, reminder_date, status, processed_by')
        .in('directive_task_id', taskIds),
      db
        .from('directive_task_internal_links')
        .select('directive_task_id, internal_task_id, specialist_id')
        .in('directive_task_id', taskIds),
    ]);
    reports = repRes.data || [];
    reminders = remRes.data || [];
    internalLinks = linkRes.data || [];

    const internalIds = [...new Set(internalLinks.map((l) => l.internal_task_id).filter(Boolean))];
    if (internalIds.length > 0) {
      const { data: intData } = await db
        .from('tasks')
        .select('id, code, title, status, progress, assignee_id, completed_at')
        .in('id', internalIds);
      linkedInternalTasks = intData || [];
    }
  }

  const isCompleted = (t) => t.tracking_closed || CLOSED_STATUSES.has(t.business_status);
  const isActive = (t) => !t.tracking_closed && !INACTIVE_STATUSES.has(t.business_status) && !CLOSED_STATUSES.has(t.business_status);
  const isOverdue = (t) => isActive(t) && Boolean(t.due_date) && t.due_date < todayStr;
  const isDueToday = (t) => isActive(t) && t.due_date === todayStr;
  const isDueSoon = (t) => isActive(t) && Boolean(t.due_date) && t.due_date > todayStr && t.due_date <= in2DaysStr;
  const isCompletedOnTime = (t) => {
    if (!isCompleted(t) || !t.due_date) return false;
    const doneDate = (t.completed_at || t.verified_at || '').slice(0, 10);
    return doneDate ? doneDate <= t.due_date : true;
  };

  // Tổng hợp chung
  const total = tasks.length;
  const completedList = tasks.filter(isCompleted);
  const activeList = tasks.filter(isActive);
  const overdueList = tasks.filter(isOverdue);
  const dueTodayList = tasks.filter(isDueToday);
  const dueSoonList = tasks.filter(isDueSoon);
  const pendingReviewList = tasks.filter((t) => !t.tracking_closed && t.business_status === 'reported_pending_review');
  const needsSupplementList = tasks.filter((t) => !t.tracking_closed && t.business_status === 'needs_supplement');
  const newTodayList = tasks.filter((t) => t.assigned_date === todayStr || (t.created_at || '').slice(0, 10) === todayStr);
  const recentResultList = reports.filter((r) => (r.created_at || '').slice(0, 10) >= weekAgoStr);
  const difficultiesList = activeList.filter((t) => t.difficulties && t.difficulties.trim().length > 0);
  const onTimeCount = completedList.filter(isCompletedOnTime).length;

  // Tổng hợp theo cơ quan, đơn vị
  const agencyMap = new Map();
  for (const t of tasks) {
    const key = t.lead_agency_name || 'Chưa xác định';
    if (!agencyMap.has(key)) {
      agencyMap.set(key, {
        agency_name: key,
        total: 0,
        completed: 0,
        completed_on_time: 0,
        in_progress: 0,
        overdue: 0,
        pending_review: 0,
        needs_supplement: 0,
        backlog_tasks: [],
      });
    }
    const row = agencyMap.get(key);
    row.total += 1;
    if (isCompleted(t)) {
      row.completed += 1;
      if (isCompletedOnTime(t)) row.completed_on_time += 1;
    } else if (!INACTIVE_STATUSES.has(t.business_status)) {
      row.in_progress += 1;
      if (isOverdue(t)) row.overdue += 1;
      if (t.business_status === 'reported_pending_review') row.pending_review += 1;
      if (t.business_status === 'needs_supplement') row.needs_supplement += 1;
      row.backlog_tasks.push({
        id: t.id,
        task_code: t.task_code,
        title: t.title,
        due_date: t.due_date,
        business_status: t.business_status,
        is_overdue: isOverdue(t),
        difficulties: t.difficulties,
        proposed_solution: t.proposed_solution,
      });
    }
  }

  const byAgency = Array.from(agencyMap.values())
    .map((r) => ({
      ...r,
      completion_rate: r.total > 0 ? Number(((r.completed / r.total) * 100).toFixed(1)) : 0,
      on_time_rate: r.completed > 0 ? Number(((r.completed_on_time / r.completed) * 100).toFixed(1)) : 0,
    }))
    .sort((a, b) => b.total - a.total);

  // Tổng hợp theo chuyên viên Văn phòng (TÁCH BẠCH kết quả theo dõi của chuyên viên vs kết quả cơ quan!)
  const internalMap = new Map(linkedInternalTasks.map((it) => [it.id, it]));
  const specMap = new Map();

  for (const t of tasks) {
    const specId = t.monitor_specialist_id || 'unassigned';
    const specName = t.monitor_specialist?.full_name || 'Chưa phân công chuyên viên';
    if (!specMap.has(specId)) {
      specMap.set(specId, {
        specialist_id: specId === 'unassigned' ? null : specId,
        specialist_name: specName,
        assigned_to_monitor: 0,
        urged_tasks_count: 0,
        checked_reports_count: 0,
        unchecked_reports_count: 0,
        linked_internal_tasks_total: 0,
        linked_internal_tasks_completed: 0,
        // Thông tin tham khảo tách riêng về phía cơ quan (không đánh đồng vào hiệu suất chuyên viên)
        agency_completed_count: 0,
        agency_overdue_count: 0,
      });
    }
    const row = specMap.get(specId);
    row.assigned_to_monitor += 1;
    if (isCompleted(t)) row.agency_completed_count += 1;
    if (isOverdue(t)) row.agency_overdue_count += 1;

    const taskRems = reminders.filter((r) => r.directive_task_id === t.id && (r.status === 'processed' || r.reminder_type === 'manual_urge'));
    if (taskRems.length > 0 || (t.followup_notes && t.followup_notes.trim())) {
      row.urged_tasks_count += 1;
    }

    const taskReps = reports.filter((r) => r.directive_task_id === t.id);
    row.checked_reports_count += taskReps.filter((r) => r.review_status !== 'pending_review').length;
    row.unchecked_reports_count += taskReps.filter((r) => r.review_status === 'pending_review').length;

    const taskLinks = internalLinks.filter((l) => l.directive_task_id === t.id);
    row.linked_internal_tasks_total += taskLinks.length;
    row.linked_internal_tasks_completed += taskLinks.filter((l) => internalMap.get(l.internal_task_id)?.status === 'completed').length;
  }

  const bySpecialist = Array.from(specMap.values()).sort((a, b) => b.assigned_to_monitor - a.assigned_to_monitor);

  // Tổng hợp theo từng Nghị quyết / Văn bản nguồn (Bước 5 quy trình)
  const docMap = new Map();
  for (const t of tasks) {
    const docKey = t.source_document_id || t.source_doc_number || 'manual_no_doc';
    if (!docMap.has(docKey)) {
      const docCode = t.source_document?.doc_code || t.source_doc_number || '';
      const docTitle =
        t.source_document?.title ||
        (docCode ? `Văn bản số ${docCode}` : 'Nhiệm vụ nhập trực tiếp (chưa gắn văn bản nguồn)');
      docMap.set(docKey, {
        document_id: t.source_document_id || null,
        doc_code: docCode || '—',
        doc_title: docTitle,
        issued_date: t.source_document?.issued_date || t.source_doc_date || null,
        issuing_body: t.source_document?.issuing_authority || t.issuing_body || '—',
        total: 0,
        completed: 0,
        completed_on_time: 0,
        in_progress: 0,
        not_started: 0,
        overdue: 0,
        pending_review: 0,
        tasks: [],
      });
    }
    const dRow = docMap.get(docKey);
    dRow.total += 1;
    if (isCompleted(t)) {
      dRow.completed += 1;
      if (isCompletedOnTime(t)) dRow.completed_on_time += 1;
    } else if (!INACTIVE_STATUSES.has(t.business_status)) {
      if (t.business_status === 'assigned' && Number(t.progress || 0) === 0) dRow.not_started += 1;
      else dRow.in_progress += 1;
      if (isOverdue(t)) dRow.overdue += 1;
      if (t.business_status === 'reported_pending_review') dRow.pending_review += 1;
    }
    dRow.tasks.push({
      id: t.id,
      task_code: t.task_code,
      title: t.title,
      lead_agency_name: t.lead_agency_name,
      due_date: t.due_date,
      progress: t.progress,
      business_status: t.business_status,
      tracking_closed: t.tracking_closed,
      is_overdue: isOverdue(t),
    });
  }
  const byDocument = Array.from(docMap.values())
    .map((d) => ({
      ...d,
      completion_rate: d.total > 0 ? Number(((d.completed / d.total) * 100).toFixed(1)) : 0,
    }))
    .sort((a, b) => (b.issued_date || '').localeCompare(a.issued_date || '') || b.total - a.total);

  const reportPayload = {
    reportType,
    generatedAt: new Date().toISOString(),
    todayVn: todayStr,
    period: { startDate, endDate, issuingBody, agencyId, sourceDocumentId },
    overview: {
      total,
      active: activeList.length,
      completed: completedList.length,
      completed_on_time: onTimeCount,
      completion_rate: total > 0 ? Number(((completedList.length / total) * 100).toFixed(1)) : 0,
      on_time_rate: completedList.length > 0 ? Number(((onTimeCount / completedList.length) * 100).toFixed(1)) : 0,
      new_today: newTodayList.length,
      due_today: dueTodayList.length,
      due_soon_2d: dueSoonList.length,
      overdue: overdueList.length,
      pending_review: pendingReviewList.length,
      needs_supplement: needsSupplementList.length,
      recent_reports_7d: recentResultList.length,
      with_difficulties: difficultiesList.length,
    },
    sections: {
      newToday: newTodayList.slice(0, 30),
      dueToday: dueTodayList.slice(0, 30),
      dueSoon2d: dueSoonList.slice(0, 30),
      overdue: overdueList.slice(0, 50),
      pendingReview: pendingReviewList.slice(0, 30),
      needsSupplement: needsSupplementList.slice(0, 30),
      difficulties: difficultiesList.slice(0, 30),
      byAgency,
      bySpecialist,
      byDocument,
    },
    aiNarrative: null,
  };

  // Nếu người dùng bật AI tổng hợp lời văn báo cáo -> chỉ diễn giải trên số liệu thật ở trên!
  if (withAiNarrative) {
    const titleMap = {
      daily: 'Báo cáo nhanh hằng ngày tình hình thực hiện nhiệm vụ chỉ đạo',
      weekly: 'Báo cáo hằng tuần kết quả thực hiện nhiệm vụ chỉ đạo của Đảng ủy',
      meeting: 'Báo cáo phục vụ cuộc họp Thường trực, Ban Thường vụ Đảng ủy xã Trà Bồng',
      by_document: 'Báo cáo tổng hợp kết quả thực hiện theo từng nghị quyết, văn bản chỉ đạo',
      by_agency: 'Báo cáo tổng hợp kết quả thực hiện nhiệm vụ chỉ đạo theo cơ quan, đơn vị',
      by_specialist: 'Báo cáo theo dõi, đôn đốc nhiệm vụ chỉ đạo theo chuyên viên Văn phòng Đảng ủy',
    };

    const prompt = `
Bạn là lãnh đạo tham mưu Văn phòng Đảng ủy xã Trà Bồng.
Hãy viết bản nhận xét tổng hợp (${titleMap[reportType] || 'Báo cáo điều hành'}) dựa 100% trên số liệu CSDL thực tế dưới đây.

=== SỐ LIỆU THỰC TẾ TỪ CSDL (TUYỆT ĐỐI KHÔNG THAY ĐỔI HAY BỊA THÊM SỐ LIỆU) ===
${JSON.stringify(
  {
    todayVn: todayStr,
    period: reportPayload.period,
    overview: reportPayload.overview,
    byDocument: byDocument.slice(0, 15).map((d) => ({
      doc_code: d.doc_code,
      doc_title: d.doc_title,
      issued_date: d.issued_date,
      issuing_body: d.issuing_body,
      total: d.total,
      completed: d.completed,
      completion_rate: d.completion_rate,
      not_started: d.not_started,
      in_progress: d.in_progress,
      overdue: d.overdue,
    })),
    byAgency: byAgency.slice(0, 15).map(({ backlog_tasks, ...rest }) => ({ ...rest, backlog_count: backlog_tasks.length })),
    bySpecialist: bySpecialist.slice(0, 15),
    overdueSample: overdueList.slice(0, 15).map((t) => ({
      task_code: t.task_code,
      title: t.title,
      lead_agency_name: t.lead_agency_name,
      due_date: t.due_date,
      difficulties: t.difficulties,
      proposed_solution: t.proposed_solution,
    })),
    difficultiesSample: difficultiesList.slice(0, 10).map((t) => ({
      task_code: t.task_code,
      lead_agency_name: t.lead_agency_name,
      difficulties: t.difficulties,
      proposed_solution: t.proposed_solution,
    })),
  },
  null,
  2
)}

=== YÊU CẦU ===
- Trình bày bằng Markdown chuẩn văn phong báo cáo hành chính Đảng.
- Bắt buộc giữ đúng 100% các con số đã cung cấp; không tự suy diễn số liệu.
- Với báo cáo theo chuyên viên: nêu rõ nguyên tắc không đánh đồng kết quả thực hiện của cơ quan được giao với kết quả thực hiện công tác theo dõi, đôn đốc của chuyên viên Văn phòng.
- Có phần: 1) Kết quả nổi bật, 2) Tồn tại/quá hạn/khó khăn, 3) Kiến nghị hướng chỉ đạo, xử lý của Thường trực / Ban Thường vụ / Lãnh đạo Văn phòng.
`.trim();

    const { text, model } = await callGemini({
      prompt,
      temperature: 0.25,
      maxOutputTokens: 4096,
      modelPriority: 'smart',
    });
    reportPayload.aiNarrative = text;
    reportPayload.aiModel = model;
  }

  return reportPayload;
}
