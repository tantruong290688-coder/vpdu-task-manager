/**
 * Nhật ký hệ thống hợp nhất (Mục VI):
 * Tổng hợp từ directive_audit_logs (có before_data/after_data chi tiết) và activity_logs (nhật ký nghiệp vụ chung).
 * Chỉ đọc — KHÔNG cho phép người dùng thường sửa hoặc xóa.
 */
export async function listAdminAuditLogs({ db, params = {} }) {
  const limit = Math.min(500, Math.max(20, Number(params.limit || 200)));

  const [dirLogsRes, actLogsRes] = await Promise.all([
    db
      .from('directive_audit_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit),
    db
      .from('activity_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(limit),
  ]);

  const dirLogs = (dirLogsRes.data || []).map((l) => ({
    id: `dir_${l.id}`,
    source: 'directive_audit_logs',
    created_at: l.created_at,
    actor_id: l.actor_id,
    actor_name: l.actor_name || 'Hệ thống',
    actor_role: l.actor_role || 'system',
    action_type: l.action_type,
    target_type: l.target_type || (l.document_id ? 'directive_document' : l.directive_task_id ? 'directive_task' : 'system'),
    target_id: l.target_id || l.document_id || l.directive_task_id || null,
    target_label: l.target_label || '',
    summary: l.summary || l.action_type,
    before_data: l.before_data || null,
    after_data: l.after_data || null,
  }));

  const actLogs = (actLogsRes.data || []).map((l) => ({
    id: `act_${l.id}`,
    source: 'activity_logs',
    created_at: l.created_at,
    actor_id: l.actor_id,
    actor_name: l.actor_name || 'Người dùng',
    actor_role: l.actor_role || 'user',
    action_type: l.action || 'activity',
    target_type: l.task_id ? 'task' : 'system',
    target_id: l.task_id || null,
    target_label: l.task_code || '',
    summary: l.note ? `${l.action}: ${l.note}` : l.action || 'Hoạt động hệ thống',
    before_data: null,
    after_data: l.metadata || null,
  }));

  let merged = [...dirLogs, ...actLogs].sort(
    (a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime()
  );

  if (params.keyword?.trim()) {
    const kw = params.keyword.trim().toLowerCase();
    merged = merged.filter((item) =>
      [item.actor_name, item.action_type, item.target_label, item.summary]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(kw))
    );
  }

  if (params.actionCategory) {
    const cat = params.actionCategory;
    merged = merged.filter((item) => {
      const a = String(item.action_type || '').toLowerCase();
      if (cat === 'document') return a.includes('document') || a.includes('gdrive') || a.includes('văn bản');
      if (cat === 'ai') return a.includes('ai_') || a.includes('reanalyze');
      if (cat === 'delete_restore') return a.includes('delete') || a.includes('restore') || a.includes('xóa');
      if (cat === 'storage') return a.includes('storage');
      if (cat === 'admin') return a.includes('user') || a.includes('config') || a.includes('role') || a.includes('mật khẩu');
      return true;
    });
  }

  if (params.dateFrom) {
    merged = merged.filter((i) => (i.created_at || '').slice(0, 10) >= params.dateFrom);
  }
  if (params.dateTo) {
    merged = merged.filter((i) => (i.created_at || '').slice(0, 10) <= params.dateTo);
  }

  const pageSize = [10, 20, 50, 100].includes(Number(params.pageSize)) ? Number(params.pageSize) : 20;
  const page = Math.max(1, Number(params.page || 1));
  const total = merged.length;
  const items = params.exportAll ? merged.slice(0, 1000) : merged.slice((page - 1) * pageSize, page * pageSize);

  return {
    items,
    pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
  };
}
