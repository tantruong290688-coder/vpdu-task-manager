-- ============================================================
-- HOÀN TÁC MIGRATION 053
-- File: supabase/migrations/053_directive_ledger_workflow_rollback.sql
-- Lưu ý: hoàn tác sẽ xóa dữ liệu trong các cột mới (nguồn giao, ngày nộp, người xác nhận,
-- lý do chậm, mức đôn đốc...). Phải sao lưu trước khi chạy. Nhiệm vụ, văn bản, minh chứng vẫn giữ.
-- ============================================================
DROP TRIGGER IF EXISTS trg_guard_directive_completion_evidence ON public.directive_tasks;
DROP FUNCTION IF EXISTS public.guard_directive_completion_evidence();

ALTER TABLE public.directive_tasks
  DROP CONSTRAINT IF EXISTS directive_tasks_task_kind_check,
  DROP CONSTRAINT IF EXISTS directive_tasks_priority_check,
  DROP COLUMN IF EXISTS directive_source,
  DROP COLUMN IF EXISTS task_kind,
  DROP COLUMN IF EXISTS priority,
  DROP COLUMN IF EXISTS field_area,
  DROP COLUMN IF EXISTS due_text,
  DROP COLUMN IF EXISTS confirm_points,
  DROP COLUMN IF EXISTS suggestion,
  DROP COLUMN IF EXISTS extra_citations,
  DROP COLUMN IF EXISTS approved_on,
  DROP COLUMN IF EXISTS submitted_on,
  DROP COLUMN IF EXISTS confirmed_by_name,
  DROP COLUMN IF EXISTS delay_reason,
  DROP COLUMN IF EXISTS delay_kind,
  DROP COLUMN IF EXISTS stop_reason,
  DROP COLUMN IF EXISTS is_paused;

ALTER TABLE public.directive_evidences DROP COLUMN IF EXISTS evidence_date;

ALTER TABLE public.directive_documents
  DROP CONSTRAINT IF EXISTS directive_documents_doc_level_check,
  DROP COLUMN IF EXISTS doc_level,
  DROP COLUMN IF EXISTS doc_type,
  DROP COLUMN IF EXISTS chain_ids,
  DROP COLUMN IF EXISTS note;

ALTER TABLE public.directive_reminders
  DROP CONSTRAINT IF EXISTS directive_reminders_urge_level_check,
  DROP COLUMN IF EXISTS urge_level;

DELETE FROM public.directive_system_settings WHERE key IN ('tracking_rules', 'directive_chains');

-- Khôi phục hàm sinh mã và hàm thống kê của migration 051
CREATE OR REPLACE FUNCTION public.generate_directive_task_code()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  yr TEXT := to_char(now() AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY');
  seq_val BIGINT;
BEGIN
  IF NEW.task_code IS NULL OR btrim(NEW.task_code) = '' THEN
    seq_val := nextval('public.directive_task_code_seq');
    NEW.task_code := 'NVCD-' || yr || '-' || lpad(seq_val::text, 4, '0');
  END IF;
  IF NEW.original_due_date IS NULL AND NEW.due_date IS NOT NULL THEN
    NEW.original_due_date := NEW.due_date;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_directive_dashboard_stats(
  p_start_date DATE DEFAULT NULL,
  p_end_date   DATE DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
AS $$
DECLARE
  today_vn     DATE := (now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date;
  two_days_vn  DATE := today_vn + 2;
  v_stats      RECORD;
  v_by_agency  JSONB;
  v_by_issuer  JSONB;
  v_pending_docs INT := 0;
BEGIN
  SELECT
    COUNT(*) AS total,
    COUNT(*) FILTER (WHERE tracking_closed = false AND business_status NOT IN ('cancelled', 'replaced')) AS active_total,
    COUNT(*) FILTER (WHERE business_status IN ('completed_verified', 'closed') OR tracking_closed = true) AS completed_total,
    COUNT(*) FILTER (WHERE tracking_closed = false AND business_status NOT IN ('cancelled', 'replaced', 'completed_verified', 'closed') AND due_date = today_vn) AS due_today,
    COUNT(*) FILTER (WHERE tracking_closed = false AND business_status NOT IN ('cancelled', 'replaced', 'completed_verified', 'closed') AND due_date > today_vn AND due_date <= two_days_vn) AS due_soon_2d,
    COUNT(*) FILTER (WHERE tracking_closed = false AND business_status NOT IN ('cancelled', 'replaced', 'completed_verified', 'closed') AND due_date < today_vn) AS overdue,
    COUNT(*) FILTER (WHERE tracking_closed = false AND business_status = 'reported_pending_review') AS pending_review,
    COUNT(*) FILTER (WHERE tracking_closed = false AND business_status = 'needs_supplement') AS needs_supplement,
    COUNT(*) FILTER (WHERE tracking_closed = false AND business_status NOT IN ('cancelled', 'replaced', 'completed_verified', 'closed') AND monitor_specialist_id IS NULL) AS unassigned_specialist,
    COUNT(*) FILTER (WHERE tracking_closed = false AND difficulties IS NOT NULL AND btrim(difficulties) <> '') AS has_difficulties,
    COUNT(*) FILTER (WHERE (business_status IN ('completed_verified', 'closed') OR tracking_closed = true) AND due_date IS NOT NULL AND COALESCE((completed_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, (verified_at AT TIME ZONE 'Asia/Ho_Chi_Minh')::date, today_vn) <= due_date) AS completed_on_time
  INTO v_stats
  FROM public.directive_tasks
  WHERE (p_start_date IS NULL OR assigned_date >= p_start_date)
    AND (p_end_date   IS NULL OR assigned_date <= p_end_date);

  SELECT COUNT(*) INTO v_pending_docs
  FROM public.directive_documents
  WHERE ai_status IN ('pending', 'completed')
    AND security_level NOT IN ('mat', 'toi_mat', 'tuyet_mat');

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_by_agency
  FROM (
    SELECT
      lead_agency_name AS name,
      COUNT(*) AS total,
      COUNT(*) FILTER (WHERE business_status IN ('completed_verified', 'closed') OR tracking_closed = true) AS completed,
      COUNT(*) FILTER (WHERE tracking_closed = false AND business_status NOT IN ('cancelled', 'replaced', 'completed_verified', 'closed') AND due_date < today_vn) AS overdue
    FROM public.directive_tasks
    WHERE (p_start_date IS NULL OR assigned_date >= p_start_date)
      AND (p_end_date   IS NULL OR assigned_date <= p_end_date)
    GROUP BY lead_agency_name
    ORDER BY total DESC
    LIMIT 12
  ) t;

  SELECT COALESCE(jsonb_agg(row_to_json(t)), '[]'::jsonb) INTO v_by_issuer
  FROM (
    SELECT
      issuing_body AS name,
      COUNT(*) AS total,
      COUNT(*) FILTER (WHERE business_status IN ('completed_verified', 'closed') OR tracking_closed = true) AS completed,
      COUNT(*) FILTER (WHERE tracking_closed = false AND business_status NOT IN ('cancelled', 'replaced', 'completed_verified', 'closed') AND due_date < today_vn) AS overdue
    FROM public.directive_tasks
    WHERE (p_start_date IS NULL OR assigned_date >= p_start_date)
      AND (p_end_date   IS NULL OR assigned_date <= p_end_date)
    GROUP BY issuing_body
    ORDER BY total DESC
  ) t;

  RETURN jsonb_build_object(
    'total',                 COALESCE(v_stats.total, 0),
    'activeTotal',           COALESCE(v_stats.active_total, 0),
    'completedTotal',        COALESCE(v_stats.completed_total, 0),
    'dueToday',              COALESCE(v_stats.due_today, 0),
    'dueSoon2d',             COALESCE(v_stats.due_soon_2d, 0),
    'overdue',               COALESCE(v_stats.overdue, 0),
    'pendingReview',         COALESCE(v_stats.pending_review, 0),
    'needsSupplement',       COALESCE(v_stats.needs_supplement, 0),
    'unassignedSpecialist',  COALESCE(v_stats.unassigned_specialist, 0),
    'hasDifficulties',       COALESCE(v_stats.has_difficulties, 0),
    'completedOnTime',       COALESCE(v_stats.completed_on_time, 0),
    'pendingDocuments',      COALESCE(v_pending_docs, 0),
    'byAgency',              v_by_agency,
    'byIssuer',              v_by_issuer
  );
END;
$$;
