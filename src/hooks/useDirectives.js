import { useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../lib/supabase';
import { getTodayVnStr, taskNeedsClarification } from '../lib/directiveConstants';

const EMPTY_DIRECTIVE_STATS = {
  total: 0,
  activeTotal: 0,
  completedTotal: 0,
  dueToday: 0,
  dueSoon2d: 0,
  overdue: 0,
  pendingReview: 0,
  needsSupplement: 0,
  unassignedSpecialist: 0,
  hasDifficulties: 0,
  completedOnTime: 0,
  pendingDocuments: 0,
  byAgency: [],
  byIssuer: [],
  moduleReady: true,
};

async function fetchDirectiveDashboardStats({ startDate = null, endDate = null } = {}) {
  try {
    const { data, error } = await supabase.rpc('get_directive_dashboard_stats', {
      p_start_date: startDate || null,
      p_end_date: endDate || null,
    });
    if (!error && data) {
      return { ...EMPTY_DIRECTIVE_STATS, ...data, moduleReady: true };
    }
    // Fallback JS calculation (if RPC not yet installed or schema check)
    let q = supabase
      .from('directive_tasks')
      .select('id, lead_agency_name, issuing_body, due_date, business_status, tracking_closed, monitor_specialist_id, difficulties, completed_at, verified_at, assigned_date');
    if (startDate) q = q.gte('assigned_date', startDate);
    if (endDate) q = q.lte('assigned_date', endDate);
    const { data: rows, error: tblErr } = await q;
    if (tblErr) {
      // Nếu migration 051 chưa chạy -> không làm vỡ Dashboard cũ!
      return { ...EMPTY_DIRECTIVE_STATS, moduleReady: false };
    }

    const tasks = rows || [];
    const today = getTodayVnStr();
    const [y, m, d] = today.split('-').map(Number);
    const in2d = new Date(Date.UTC(y, m - 1, d + 2)).toISOString().slice(0, 10);

    const isDone = (t) => t.tracking_closed || ['completed_verified', 'closed'].includes(t.business_status);
    const isActive = (t) => !isDone(t) && !['cancelled', 'replaced'].includes(t.business_status);

    const byAgencyMap = {};
    const byIssuerMap = {};
    for (const t of tasks) {
      const ag = t.lead_agency_name || 'Chưa xác định';
      if (!byAgencyMap[ag]) byAgencyMap[ag] = { name: ag, total: 0, completed: 0, overdue: 0 };
      byAgencyMap[ag].total++;
      if (isDone(t)) byAgencyMap[ag].completed++;
      if (isActive(t) && t.due_date && t.due_date < today) byAgencyMap[ag].overdue++;

      const isr = t.issuing_body || 'Khác';
      if (!byIssuerMap[isr]) byIssuerMap[isr] = { name: isr, total: 0, completed: 0, overdue: 0 };
      byIssuerMap[isr].total++;
      if (isDone(t)) byIssuerMap[isr].completed++;
      if (isActive(t) && t.due_date && t.due_date < today) byIssuerMap[isr].overdue++;
    }

    const { count: pendingDocs } = await supabase
      .from('directive_documents')
      .select('*', { count: 'exact', head: true })
      .in('ai_status', ['pending', 'completed'])
      .not('security_level', 'in', '("mat","toi_mat","tuyet_mat")');

    return {
      moduleReady: true,
      total: tasks.length,
      activeTotal: tasks.filter(isActive).length,
      completedTotal: tasks.filter(isDone).length,
      dueToday: tasks.filter((t) => isActive(t) && t.due_date === today).length,
      dueSoon2d: tasks.filter((t) => isActive(t) && t.due_date && t.due_date > today && t.due_date <= in2d).length,
      overdue: tasks.filter((t) => isActive(t) && t.due_date && t.due_date < today).length,
      pendingReview: tasks.filter((t) => !t.tracking_closed && t.business_status === 'reported_pending_review').length,
      needsSupplement: tasks.filter((t) => !t.tracking_closed && t.business_status === 'needs_supplement').length,
      unassignedSpecialist: tasks.filter((t) => isActive(t) && !t.monitor_specialist_id).length,
      hasDifficulties: tasks.filter((t) => isActive(t) && t.difficulties?.trim()).length,
      completedOnTime: tasks.filter((t) => isDone(t) && t.due_date && (t.completed_at || t.verified_at || today).slice(0, 10) <= t.due_date).length,
      pendingDocuments: pendingDocs || 0,
      byAgency: Object.values(byAgencyMap).sort((a, b) => b.total - a.total).slice(0, 12),
      byIssuer: Object.values(byIssuerMap).sort((a, b) => b.total - a.total),
    };
  } catch {
    return { ...EMPTY_DIRECTIVE_STATS, moduleReady: false };
  }
}

export function useDirectiveDashboardStats({ startDate = null, endDate = null, enabled = true } = {}) {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: ['directive-dashboard-stats', startDate, endDate],
    queryFn: () => fetchDirectiveDashboardStats({ startDate, endDate }),
    enabled,
    staleTime: 15000,
    placeholderData: EMPTY_DIRECTIVE_STATS,
  });

  useEffect(() => {
    if (!enabled) return;
    const channel = supabase
      .channel('directive-dashboard-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'directive_tasks' }, () => {
        queryClient.invalidateQueries({ queryKey: ['directive-dashboard-stats'] });
        queryClient.invalidateQueries({ queryKey: ['directive-tasks'] });
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'directive_documents' }, () => {
        queryClient.invalidateQueries({ queryKey: ['directive-dashboard-stats'] });
        queryClient.invalidateQueries({ queryKey: ['directive-documents'] });
      })
      .subscribe();
    return () => {
      supabase.removeChannel(channel);
    };
  }, [enabled, queryClient]);

  return query;
}

export function useDirectiveTasks(filters = {}) {
  return useQuery({
    queryKey: ['directive-tasks', filters],
    queryFn: async () => {
      let q = supabase
        .from('directive_tasks')
        .select(`
          *,
          monitor_specialist:profiles!directive_tasks_monitor_specialist_id_fkey(id, full_name, position),
          office_leader:profiles!directive_tasks_office_leader_id_fkey(id, full_name, position),
          source_document:directive_documents!directive_tasks_source_document_id_fkey(id, doc_code, title, issued_date, storage_url),
          directive_reports(id, report_number, report_date, review_status, ai_assessment),
          directive_evidences(id, title, file_name, storage_url, verification_status, created_at),
          directive_task_internal_links(id, internal_task_id, specialist_id, link_type)
        `)
        .order('tracking_closed', { ascending: true })
        .order('due_date', { ascending: true, nullsFirst: false })
        .order('created_at', { ascending: false });

      if (filters.issuingBody) q = q.eq('issuing_body', filters.issuingBody);
      if (filters.leadAgencyId) q = q.eq('lead_agency_id', filters.leadAgencyId);
      if (filters.monitorSpecialistId) q = q.eq('monitor_specialist_id', filters.monitorSpecialistId);
      if (filters.businessStatus) q = q.eq('business_status', filters.businessStatus);
      if (filters.sourceDocumentId) q = q.eq('source_document_id', filters.sourceDocumentId);
      if (filters.startDate) q = q.gte('assigned_date', filters.startDate);
      if (filters.endDate) q = q.lte('assigned_date', filters.endDate);

      const { data, error } = await q;
      if (error) throw error;
      let list = data || [];

      const today = getTodayVnStr();
      const [y, m, d] = today.split('-').map(Number);
      const in2d = new Date(Date.UTC(y, m - 1, d + 2)).toISOString().slice(0, 10);

      if (filters.quickFilter) {
        const isActive = (t) => !t.tracking_closed && !['completed_verified', 'closed', 'cancelled', 'replaced'].includes(t.business_status);
        switch (filters.quickFilter) {
          case 'active':
            list = list.filter((t) => isActive(t));
            break;
          case 'not_started':
            list = list.filter((t) => isActive(t) && (t.business_status === 'assigned' || t.business_status === 'pending_confirm') && Number(t.progress || 0) === 0);
            break;
          case 'in_progress':
            list = list.filter((t) => isActive(t) && (t.business_status === 'in_progress' || Number(t.progress || 0) > 0));
            break;
          case 'needs_clarification':
            list = list.filter((t) => taskNeedsClarification(t));
            break;
          case 'overdue':
            list = list.filter((t) => isActive(t) && t.due_date && t.due_date < today);
            break;
          case 'due_today':
            list = list.filter((t) => isActive(t) && t.due_date === today);
            break;
          case 'due_soon':
            list = list.filter((t) => isActive(t) && t.due_date && t.due_date >= today && t.due_date <= in2d);
            break;
          case 'pending_review':
            list = list.filter((t) => !t.tracking_closed && t.business_status === 'reported_pending_review');
            break;
          case 'needs_supplement':
            list = list.filter((t) => !t.tracking_closed && t.business_status === 'needs_supplement');
            break;
          case 'unassigned':
            list = list.filter((t) => isActive(t) && !t.monitor_specialist_id);
            break;
          case 'difficulties':
            list = list.filter((t) => isActive(t) && t.difficulties?.trim());
            break;
          case 'stopped':
            list = list.filter((t) => ['cancelled', 'replaced'].includes(t.business_status));
            break;
          case 'closed':
            list = list.filter((t) => t.tracking_closed || ['completed_verified', 'closed'].includes(t.business_status));
            break;
          default:
            break;
        }
      }

      if (filters.keyword?.trim()) {
        const kw = filters.keyword.trim().toLowerCase();
        list = list.filter((t) =>
          [t.task_code, t.title, t.content, t.lead_agency_name, t.source_doc_number, t.required_product, t.difficulties]
            .filter(Boolean)
            .some((v) => String(v).toLowerCase().includes(kw))
        );
      }

      return list;
    },
    staleTime: 10000,
  });
}

export function useDirectiveAgencies() {
  return useQuery({
    queryKey: ['directive-agencies'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('directive_agencies')
        .select('*, focal_user:profiles!directive_agencies_focal_user_id_fkey(id, full_name, email)')
        .order('sort_order', { ascending: true })
        .order('name', { ascending: true });
      if (error) throw error;
      return data || [];
    },
    staleTime: 60000,
  });
}

export function useDirectiveDocuments() {
  return useQuery({
    queryKey: ['directive-documents'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('directive_documents')
        .select('*, uploader:profiles!directive_documents_uploaded_by_fkey(id, full_name)')
        .order('created_at', { ascending: false })
        .limit(150);
      if (error) throw error;
      // Ẩn các văn bản đã xóa mềm (trong thùng rác) khỏi kho vận hành bình thường
      return (data || []).filter((d) => !d.is_deleted && d.storage_status !== 'trashed');
    },
    staleTime: 10000,
  });
}

export function useDirectiveProposals(status = 'pending') {
  return useQuery({
    queryKey: ['directive-proposals', status],
    queryFn: async () => {
      let q = supabase
        .from('directive_ai_proposals')
        .select(`
          *,
          document:directive_documents!directive_ai_proposals_document_id_fkey(id, doc_code, title, issued_date, category, ai_model),
          target_task:directive_tasks!directive_ai_proposals_target_directive_task_id_fkey(id, task_code, title, source_doc_number, lead_agency_name, due_date, tracking_closed)
        `)
        .order('created_at', { ascending: false })
        .limit(100);
      if (status && status !== 'all') q = q.eq('status', status);
      const { data, error } = await q;
      if (error) throw error;
      return data || [];
    },
    staleTime: 10000,
  });
}

export function useDirectiveReminders() {
  return useQuery({
    queryKey: ['directive-reminders'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('directive_reminders')
        .select(`
          *,
          task:directive_tasks!directive_reminders_directive_task_id_fkey(id, task_code, title, lead_agency_name, due_date, business_status, tracking_closed),
          recipient:profiles!directive_reminders_recipient_user_id_fkey(id, full_name)
        `)
        .order('sent_at', { ascending: false })
        .limit(150);
      if (error) throw error;
      return data || [];
    },
    staleTime: 10000,
  });
}

export function useOfficeProfiles() {
  return useQuery({
    queryKey: ['office-profiles-list'],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('profiles')
        .select('id, full_name, email, role, position, can_manage_directives, can_approve_directives, agency_id')
        .order('full_name', { ascending: true });
      if (error) throw error;
      return data || [];
    },
    staleTime: 60000,
  });
}
