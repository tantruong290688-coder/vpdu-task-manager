-- ============================================================
-- Migration: 053_directive_ledger_workflow.sql
-- Phân hệ: Theo dõi nhiệm vụ chỉ đạo (sổ chính thay trang theo dõi trên Claude)
-- Nguyên tắc:
--   1. CHỈ bổ sung cột mới (cho phép trống hoặc có giá trị mặc định), không xóa,
--      không đổi tên cột cũ. Bản web cũ vẫn chạy bình thường sau khi thực hiện.
--   2. Chỉ ghi nhận hoàn thành khi đã có minh chứng (kiểm tra tại cơ sở dữ liệu).
--   3. Việc "chờ duyệt" chưa phải nhiệm vụ đã giao: không tính vào số liệu theo dõi.
-- Hoàn tác: 053_directive_ledger_workflow_rollback.sql
-- ============================================================

-- ── 1. NHIỆM VỤ CHỈ ĐẠO ──────────────────────────────────────
ALTER TABLE public.directive_tasks
  ADD COLUMN IF NOT EXISTS directive_source  TEXT,
  ADD COLUMN IF NOT EXISTS task_kind         TEXT NOT NULL DEFAULT 'co_han',
  ADD COLUMN IF NOT EXISTS priority          TEXT NOT NULL DEFAULT 'thuong',
  ADD COLUMN IF NOT EXISTS field_area        TEXT,
  ADD COLUMN IF NOT EXISTS due_text          TEXT,
  ADD COLUMN IF NOT EXISTS confirm_points    TEXT[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS suggestion        TEXT,
  ADD COLUMN IF NOT EXISTS extra_citations   JSONB NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS approved_on       DATE,
  ADD COLUMN IF NOT EXISTS submitted_on      DATE,
  ADD COLUMN IF NOT EXISTS confirmed_by_name TEXT,
  ADD COLUMN IF NOT EXISTS delay_reason      TEXT,
  ADD COLUMN IF NOT EXISTS delay_kind        TEXT,
  ADD COLUMN IF NOT EXISTS stop_reason       TEXT,
  ADD COLUMN IF NOT EXISTS is_paused         BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.directive_tasks DROP CONSTRAINT IF EXISTS directive_tasks_task_kind_check;
ALTER TABLE public.directive_tasks
  ADD CONSTRAINT directive_tasks_task_kind_check CHECK (task_kind IN ('co_han', 'thuong_xuyen'));

ALTER TABLE public.directive_tasks DROP CONSTRAINT IF EXISTS directive_tasks_priority_check;
ALTER TABLE public.directive_tasks
  ADD CONSTRAINT directive_tasks_priority_check CHECK (priority IN ('thuong', 'quan_trong', 'khan'));

COMMENT ON COLUMN public.directive_tasks.directive_source  IS 'Nguồn giao: Cấp trên giao, Đảng ủy, Ban Thường vụ, Thường trực Đảng ủy, Khắc phục sau kiểm tra, Đối thoại, đơn thư.';
COMMENT ON COLUMN public.directive_tasks.due_text          IS 'Cách ghi thời hạn nguyên văn trong văn bản nguồn.';
COMMENT ON COLUMN public.directive_tasks.confirm_points    IS 'Các điểm văn bản không ghi rõ, cần người duyệt xác nhận.';
COMMENT ON COLUMN public.directive_tasks.extra_citations   IS 'Căn cứ bổ sung ngoài văn bản nguồn chính: [{so, ngay, muc, trich, document_id}].';
COMMENT ON COLUMN public.directive_tasks.submitted_on      IS 'Ngày cơ quan nộp kết quả; dùng để xác định đúng hạn hay quá hạn.';
COMMENT ON COLUMN public.directive_tasks.stop_reason       IS 'Lý do không theo dõi, tạm dừng hoặc dừng thực hiện.';

-- ── 2. MINH CHỨNG, VĂN BẢN, NHẬT KÝ ĐÔN ĐỐC ──────────────────
ALTER TABLE public.directive_evidences
  ADD COLUMN IF NOT EXISTS evidence_date DATE;

ALTER TABLE public.directive_documents
  ADD COLUMN IF NOT EXISTS doc_level TEXT,
  ADD COLUMN IF NOT EXISTS doc_type  TEXT,
  ADD COLUMN IF NOT EXISTS chain_ids TEXT[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS note      TEXT;

ALTER TABLE public.directive_documents DROP CONSTRAINT IF EXISTS directive_documents_doc_level_check;
ALTER TABLE public.directive_documents
  ADD CONSTRAINT directive_documents_doc_level_check CHECK (doc_level IS NULL OR doc_level IN ('tw', 'tinh', 'xa'));

COMMENT ON COLUMN public.directive_documents.doc_level IS 'Cấp ban hành: tw (Trung ương), tinh (Tỉnh ủy), xa (Đảng ủy xã).';
COMMENT ON COLUMN public.directive_documents.chain_ids IS 'Mã chủ trương mà văn bản thuộc về (cấu hình directive_chains).';

ALTER TABLE public.directive_reminders
  ADD COLUMN IF NOT EXISTS urge_level SMALLINT;

ALTER TABLE public.directive_reminders DROP CONSTRAINT IF EXISTS directive_reminders_urge_level_check;
ALTER TABLE public.directive_reminders
  ADD CONSTRAINT directive_reminders_urge_level_check CHECK (urge_level IS NULL OR urge_level BETWEEN 1 AND 4);

COMMENT ON COLUMN public.directive_reminders.urge_level IS 'Mức đôn đốc: 1 nhắc trước hạn, 2 nhắn tin/gọi điện, 3 gửi công văn, 4 báo cáo Thường trực.';

-- ── 3. CẤU HÌNH MẶC ĐỊNH ─────────────────────────────────────
INSERT INTO public.directive_system_settings (key, value)
VALUES
  ('tracking_rules', '{"holidays": [], "thresholds": {"short": 1, "medium": 3, "long": 7}}'::jsonb),
  ('directive_chains', '{"items": []}'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- ── 4. CHỈ HOÀN THÀNH KHI CÓ MINH CHỨNG ──────────────────────
CREATE OR REPLACE FUNCTION public.guard_directive_completion_evidence()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  -- Tác vụ quản trị cơ sở dữ liệu (chuyển dữ liệu) không có người đăng nhập thì bỏ qua
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.business_status NOT IN ('completed_verified', 'closed') AND NEW.tracking_closed = false THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    RAISE EXCEPTION 'Không lập nhiệm vụ ở trạng thái hoàn thành. Hãy lập nhiệm vụ, bổ sung minh chứng rồi xác nhận hoàn thành.'
      USING ERRCODE = '22023';
  END IF;

  IF OLD.business_status IN ('completed_verified', 'closed') OR OLD.tracking_closed = true THEN
    RETURN NEW;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.directive_evidences e WHERE e.directive_task_id = NEW.id)
     AND NOT EXISTS (
       SELECT 1 FROM public.directive_reports r
       WHERE r.directive_task_id = NEW.id AND btrim(COALESCE(r.report_number, '')) <> ''
     ) THEN
    RAISE EXCEPTION 'Chưa có văn bản hoặc kết quả chứng minh nên chưa ghi nhận hoàn thành.'
      USING ERRCODE = '22023';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_directive_completion_evidence() FROM PUBLIC;

DROP TRIGGER IF EXISTS trg_guard_directive_completion_evidence ON public.directive_tasks;
CREATE TRIGGER trg_guard_directive_completion_evidence
  BEFORE INSERT OR UPDATE ON public.directive_tasks
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_directive_completion_evidence();

-- ── 5. MÃ NHIỆM VỤ THỐNG NHẤT NV.<năm>.<số thứ tự> ───────────
CREATE OR REPLACE FUNCTION public.generate_directive_task_code()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  yr      TEXT := to_char(now() AT TIME ZONE 'Asia/Ho_Chi_Minh', 'YYYY');
  v_next  INT;
BEGIN
  IF NEW.task_code IS NULL OR btrim(NEW.task_code) = '' THEN
    -- Khóa theo năm để hai người cùng lập nhiệm vụ không nhận trùng mã
    PERFORM pg_advisory_xact_lock(hashtext('directive_task_code_' || yr));
    SELECT COALESCE(MAX((substring(task_code FROM '^NV\.\d{4}\.(\d+)$'))::int), 0) + 1
    INTO v_next
    FROM public.directive_tasks
    WHERE task_code LIKE 'NV.' || yr || '.%';
    NEW.task_code := 'NV.' || yr || '.' || lpad(v_next::text, GREATEST(3, length(v_next::text)), '0');
  END IF;
  IF NEW.original_due_date IS NULL AND NEW.due_date IS NOT NULL THEN
    NEW.original_due_date := NEW.due_date;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.generate_directive_task_code() FROM PUBLIC;

-- ── 6. SỐ LIỆU TỔNG QUAN: KHÔNG TÍNH VIỆC CHỜ DUYỆT, ĐÃ BỎ THEO DÕI ──
CREATE OR REPLACE FUNCTION public.get_directive_dashboard_stats(
  p_start_date DATE DEFAULT NULL,
  p_end_date   DATE DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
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
  WHERE business_status NOT IN ('pending_confirm', 'cancelled', 'replaced')
    AND (p_start_date IS NULL OR assigned_date >= p_start_date)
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
    WHERE business_status NOT IN ('pending_confirm', 'cancelled', 'replaced')
    AND (p_start_date IS NULL OR assigned_date >= p_start_date)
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
    WHERE business_status NOT IN ('pending_confirm', 'cancelled', 'replaced')
    AND (p_start_date IS NULL OR assigned_date >= p_start_date)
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
