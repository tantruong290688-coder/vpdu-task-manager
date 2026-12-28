import { callGemini, parseAiJson } from './geminiClient.js';
import { getVietnamDateInfo, addDaysToDateStr } from './security.js';

/**
 * Nạp dữ liệu có cấu trúc theo đúng phạm vi phân quyền của người dùng hiện tại (Mục 11 & 14).
 * Đảm bảo:
 * - AI chỉ truy xuất dữ liệu người dùng được phép xem.
 * - Tách bạch rõ Nhiệm vụ nội bộ (tasks) và Nhiệm vụ chỉ đạo (directive_tasks), KHÔNG thống kê trùng lặp.
 * - Tất cả số liệu đếm đều tính bằng truy vấn CSDL có cấu trúc, không để AI suy đoán.
 */
async function loadScopedWorkspaceData(auth) {
  const { db, profile, isAdmin, isManager, isViewer, isAgency, canManageDirectives } = auth;
  const { todayStr } = getVietnamDateInfo();
  const in2DaysStr = addDaysToDateStr(todayStr, 2);
  const in7DaysStr = addDaysToDateStr(todayStr, 7);

  // 1. Nhiệm vụ NỘI BỘ (public.tasks) theo quyền
  let internalTasks = [];
  if (!isAgency) {
    let tQuery = db
      .from('tasks')
      .select(
        'id, code, title, status, progress, priority, due_date, assigned_date, work_area, task_group, assignee_id, assigned_by, created_by, evaluation_status, assignee:profiles!tasks_assignee_id_fkey(id, full_name)'
      )
      .order('due_date', { ascending: true, nullsFirst: false })
      .limit(120);

    if (!isAdmin && !isViewer) {
      const { data: collabs } = await db
        .from('task_collaborators')
        .select('task_id')
        .eq('user_id', profile.id);
      const collabIds = (collabs || []).map((c) => c.task_id).filter(Boolean);
      let orExpr = `assignee_id.eq.${profile.id},assigned_by.eq.${profile.id},created_by.eq.${profile.id}`;
      if (collabIds.length > 0) orExpr += `,id.in.(${collabIds.join(',')})`;
      tQuery = tQuery.or(orExpr);
    }

    const { data: tData } = await tQuery;
    internalTasks = tData || [];
  }

  // 2. Nhiệm vụ CHỈ ĐẠO (public.directive_tasks) theo quyền
  let dQuery = db
    .from('directive_tasks')
    .select(`
      id, task_code, title, content, issuing_body, source_document_id, source_doc_number, source_doc_date,
      lead_agency_id, lead_agency_name, coordinating_agency_names, supervising_leader_name,
      office_leader_id, monitor_specialist_id, assigned_date, due_date, required_product,
      progress, business_status, tracking_closed, latest_result_summary, appraisal_opinion,
      followup_notes, difficulties, proposed_solution, completed_at, verified_at,
      monitor_specialist:profiles!directive_tasks_monitor_specialist_id_fkey(id, full_name),
      office_leader:profiles!directive_tasks_office_leader_id_fkey(id, full_name)
    `)
    .order('due_date', { ascending: true, nullsFirst: false })
    .limit(150);

  if (isAgency && profile.agency_id) {
    dQuery = dQuery.or(`lead_agency_id.eq.${profile.agency_id},coordinating_agency_ids.cs.{${profile.agency_id}}`);
  } else if (!isAdmin && !isManager && !isViewer && !canManageDirectives) {
    dQuery = dQuery.or(`monitor_specialist_id.eq.${profile.id},created_by.eq.${profile.id},office_leader_id.eq.${profile.id},supervising_leader_id.eq.${profile.id}`);
  }

  const { data: directiveTasksRaw } = await dQuery;
  const directiveTasks = directiveTasksRaw || [];
  const directiveIds = directiveTasks.map((d) => d.id);

  // 3. Nạp báo cáo, minh chứng, văn bản nguồn (chỉ thuộc phạm vi các nhiệm vụ được phép xem & KHÔNG lấy tài liệu mật!)
  let reports = [];
  let evidences = [];
  let documents = [];
  let links = [];

  if (directiveIds.length > 0) {
    const [repRes, evRes, linkRes] = await Promise.all([
      db
        .from('directive_reports')
        .select('id, directive_task_id, report_number, report_date, agency_name, summary, ai_assessment, review_status, ai_supplement_suggestions')
        .in('directive_task_id', directiveIds)
        .order('created_at', { ascending: false })
        .limit(120),
      db
        .from('directive_evidences')
        .select('id, directive_task_id, title, file_name, verification_status, security_level')
        .in('directive_task_id', directiveIds)
        .not('security_level', 'in', '("mat","toi_mat","tuyet_mat")')
        .limit(150),
      db
        .from('directive_task_internal_links')
        .select('directive_task_id, internal_task_id, specialist_id, link_type')
        .in('directive_task_id', directiveIds),
    ]);
    reports = repRes.data || [];
    evidences = evRes.data || [];
    links = linkRes.data || [];
  }

  // Văn bản nguồn phi mật
  const docIds = [...new Set(directiveTasks.map((d) => d.source_document_id).filter(Boolean))];
  if (docIds.length > 0) {
    const { data: docData } = await db
      .from('directive_documents')
      .select('id, doc_code, title, category, issuing_authority, issued_date, doc_classification, ai_status')
      .in('id', docIds)
      .not('security_level', 'in', '("mat","toi_mat","tuyet_mat")');
    documents = docData || [];
  }

  // Tính toán số liệu thực tế bằng code (100% chính xác từ CSDL)
  const openInternal = internalTasks.filter((t) => t.status !== 'completed');
  const openDirectives = directiveTasks.filter(
    (d) => !d.tracking_closed && !['pending_confirm', 'cancelled', 'replaced', 'completed_verified', 'closed'].includes(d.business_status)
  );

  const reportByTask = new Map();
  for (const r of reports) {
    if (!reportByTask.has(r.directive_task_id)) reportByTask.set(r.directive_task_id, []);
    reportByTask.get(r.directive_task_id).push(r);
  }
  const evByTask = new Map();
  for (const e of evidences) {
    if (!evByTask.has(e.directive_task_id)) evByTask.set(e.directive_task_id, []);
    evByTask.get(e.directive_task_id).push(e);
  }

  const structuredSummary = {
    today_vn: todayStr,
    user_scope: {
      full_name: profile.full_name,
      role: profile.role,
      position: profile.position,
      is_agency_only: isAgency,
    },
    internal_tasks_stats: {
      total: internalTasks.length,
      open: openInternal.length,
      due_today: openInternal.filter((t) => t.due_date?.slice(0, 10) === todayStr).length,
      due_soon_2d: openInternal.filter((t) => t.due_date && t.due_date.slice(0, 10) > todayStr && t.due_date.slice(0, 10) <= in2DaysStr).length,
      overdue: openInternal.filter((t) => t.due_date && t.due_date.slice(0, 10) < todayStr).length,
      completed: internalTasks.filter((t) => t.status === 'completed').length,
    },
    directive_tasks_stats: {
      total: directiveTasks.length,
      open: openDirectives.length,
      due_today: openDirectives.filter((d) => d.due_date === todayStr).length,
      due_soon_2d: openDirectives.filter((d) => d.due_date && d.due_date > todayStr && d.due_date <= in2DaysStr).length,
      due_next_7d: openDirectives.filter((d) => d.due_date && d.due_date >= todayStr && d.due_date <= in7DaysStr).length,
      overdue: openDirectives.filter((d) => d.due_date && d.due_date < todayStr).length,
      pending_review: openDirectives.filter((d) => d.business_status === 'reported_pending_review').length,
      needs_supplement: openDirectives.filter((d) => d.business_status === 'needs_supplement').length,
      completed_or_closed: directiveTasks.filter((d) => d.tracking_closed || ['completed_verified', 'closed'].includes(d.business_status)).length,
      has_report_but_missing_evidence: openDirectives.filter((d) => {
        const reps = reportByTask.get(d.id) || [];
        const evs = evByTask.get(d.id) || [];
        return reps.length > 0 && (evs.length === 0 || reps.some((r) => r.ai_assessment === 'missing_evidence'));
      }).length,
      has_difficulties: openDirectives.filter((d) => d.difficulties && d.difficulties.trim().length > 0).length,
    },
  };

  return {
    todayStr,
    structuredSummary,
    internalTasks: internalTasks.map((t) => ({
      id: t.id,
      code: t.code,
      title: t.title,
      status: t.status,
      progress: t.progress,
      due_date: t.due_date?.slice(0, 10) || null,
      assignee: t.assignee?.full_name || null,
      work_area: t.work_area,
      url: `/all-tasks?open=${t.id}`,
    })),
    directiveTasks: directiveTasks.map((d) => {
      const reps = reportByTask.get(d.id) || [];
      const evs = evByTask.get(d.id) || [];
      return {
        id: d.id,
        task_code: d.task_code,
        title: d.title,
        issuing_body: d.issuing_body,
        source_doc_number: d.source_doc_number,
        source_document_id: d.source_document_id,
        lead_agency: d.lead_agency_name,
        coordinating_agencies: d.coordinating_agency_names,
        monitor_specialist: d.monitor_specialist?.full_name || 'Chưa phân công',
        office_leader: d.office_leader?.full_name || null,
        due_date: d.due_date,
        required_product: d.required_product,
        progress: d.progress,
        business_status: d.business_status,
        tracking_closed: d.tracking_closed,
        difficulties: d.difficulties,
        proposed_solution: d.proposed_solution,
        followup_notes: d.followup_notes,
        reports_count: reps.length,
        latest_report: reps[0]
          ? {
              report_number: reps[0].report_number,
              report_date: reps[0].report_date,
              ai_assessment: reps[0].ai_assessment,
              review_status: reps[0].review_status,
              summary: reps[0].summary?.slice(0, 260),
            }
          : null,
        evidences_count: evs.length,
        evidences: evs.slice(0, 5).map((e) => ({ id: e.id, title: e.title, status: e.verification_status })),
        linked_internal_count: links.filter((l) => l.directive_task_id === d.id).length,
        url: `/directives?open=${d.id}`,
      };
    }),
    documents: documents.map((doc) => ({
      id: doc.id,
      doc_code: doc.doc_code,
      title: doc.title,
      issuing_authority: doc.issuing_authority,
      issued_date: doc.issued_date,
      url: `/directives?tab=documents&doc=${doc.id}`,
    })),
  };
}

/**
 * Xử lý câu hỏi cho Trợ lý AI dùng chung (Mục 11)
 */
export async function runSharedAiAssistant({ auth, payload }) {
  const { question = '', history = [] } = payload || {};
  const trimmedQ = String(question || '').trim();
  if (!trimmedQ) {
    throw new Error('Vui lòng nhập câu hỏi hoặc yêu cầu hỗ trợ.');
  }
  if (trimmedQ.length > 3000) {
    throw new Error('Câu hỏi quá dài (tối đa 3000 ký tự).');
  }

  const workspace = await loadScopedWorkspaceData(auth);

  const safeHistory = Array.isArray(history)
    ? history.slice(-6).map((h) => `${h.role === 'user' ? 'Người dùng' : 'Trợ lý AI'}: ${String(h.content || '').slice(0, 600)}`).join('\n')
    : '';

  const prompt = `
Bạn là Trợ lý AI dùng chung của Hệ thống Quản trị nhiệm vụ Văn phòng Đảng ủy xã Trà Bồng.
Bạn khai thác ĐỒNG THỜI 2 nhóm nhiệm vụ (NHƯNG KHÔNG ĐƯỢC CỘNG TRÙNG SỐ LIỆU):
  (A) Nhiệm vụ nội bộ Văn phòng Đảng ủy (internal_tasks)
  (B) Nhiệm vụ chỉ đạo của Đảng ủy / BTV / Thường trực Đảng ủy (directive_tasks)

=== THỐNG KÊ TỔNG HỢP CHÍNH XÁC TỪ CSDL (PHẠM VI QUYỀN CỦA NGƯỜI DÙNG HIỆN TẠI) ===
${JSON.stringify(workspace.structuredSummary, null, 2)}

=== DANH SÁCH NHIỆM VỤ CHỈ ĐẠO TRONG PHẠM VI QUYỀN ===
${JSON.stringify(workspace.directiveTasks.slice(0, 90))}

=== DANH SÁCH NHIỆM VỤ NỘI BỘ TRONG PHẠM VI QUYỀN ===
${JSON.stringify(workspace.internalTasks.slice(0, 80))}

=== VĂN BẢN NGUỒN LIÊN QUAN (PHI MẬT) ===
${JSON.stringify(workspace.documents.slice(0, 40))}

=== LỊCH SỬ HỘI THOẠI GẦN ĐÂY ===
${safeHistory || '(Cuộc hội thoại mới)'}

=== CÂU HỎI / YÊU CẦU CỦA NGƯỜI DÙNG ===
${trimmedQ}

=== QUY TẮC BẮT BUỘC ===
1. CHỈ trả lời dựa trên dữ liệu thực tế ở trên. TUYỆT ĐỐI KHÔNG bịa thêm nhiệm vụ, số liệu, tên cơ quan, ngày hạn hay minh chứng.
2. Phân biệt rõ số liệu Nhiệm vụ nội bộ và Nhiệm vụ chỉ đạo; KHÔNG cộng trùng lặp.
3. Không đánh đồng kết quả thực hiện nhiệm vụ của cơ quan được giao với kết quả thực hiện nhiệm vụ theo dõi của chuyên viên Văn phòng.
4. Nếu người dùng yêu cầu dự thảo văn bản đôn đốc -> ghi rõ nhãn "[DỰ THẢO - CẦN LÃNH ĐẠO XEM XÉT, PHÊ DUYỆT TRƯỚC KHI PHÁT HÀNH]".
5. Trả lời rõ ràng, ngắn gọn, có cấu trúc bằng Markdown (in đậm mã nhiệm vụ, gạch đầu dòng rõ ràng).
6. PHẢI trả về mảng "references" chứa các liên kết tới đúng nhiệm vụ chỉ đạo, nhiệm vụ nội bộ, văn bản nguồn hoặc minh chứng được nhắc trong câu trả lời (dùng đúng URL từ dữ liệu).

=== ĐỊNH DẠNG ĐẦU RA (CHỈ JSON THUẦN, KHÔNG MARKDOWN FENCE) ===
{
  "answer": "Nội dung câu trả lời chi tiết bằng Markdown (tiếng Việt, văn phong hành chính Đảng chuẩn mực)",
  "references": [
    {
      "type": "directive_task | internal_task | document | evidence",
      "code": "Mã nhiệm vụ hoặc số văn bản",
      "label": "Tiêu đề ngắn gọn để hiển thị nút bấm",
      "url": "/directives?open=... hoặc /all-tasks?open=... hoặc /directives?tab=documents&doc=..."
    }
  ],
  "suggestedFollowups": ["Gợi ý câu hỏi tiếp theo 1", "Gợi ý câu hỏi tiếp theo 2"]
}
`.trim();

  const { text, model } = await callGemini({
    prompt,
    temperature: 0.25,
    maxOutputTokens: 5120,
    modelPriority: 'smart',
  });

  const parsed = parseAiJson(text);
  if (parsed && typeof parsed === 'object' && parsed.answer) {
    // Chỉ giữ các reference có URL hợp lệ thuộc ứng dụng nội bộ (chống hallucinated URL)
    const validUrls = new Set([
      ...workspace.directiveTasks.map((d) => d.url),
      ...workspace.internalTasks.map((t) => t.url),
      ...workspace.documents.map((doc) => doc.url),
    ]);

    const cleanRefs = (Array.isArray(parsed.references) ? parsed.references : [])
      .filter((r) => r && typeof r.url === 'string' && (validUrls.has(r.url) || r.url.startsWith('/directives') || r.url.startsWith('/all-tasks')))
      .slice(0, 12);

    return {
      answer: parsed.answer,
      references: cleanRefs,
      suggestedFollowups: Array.isArray(parsed.suggestedFollowups) ? parsed.suggestedFollowups.slice(0, 3) : [],
      statsSnapshot: workspace.structuredSummary,
      model,
    };
  }

  // Fallback nếu model trả plain markdown
  return {
    answer: text || 'Chưa nhận được phản hồi từ trợ lý AI.',
    references: [],
    suggestedFollowups: [],
    statsSnapshot: workspace.structuredSummary,
    model,
  };
}
