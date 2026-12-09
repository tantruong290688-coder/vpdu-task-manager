-- ============================================================
-- Migration: 051_directive_tracking_module.sql
-- Phân hệ: Theo dõi nhiệm vụ chỉ đạo của Đảng ủy xã Trà Bồng
-- Nguyên tắc:
--   1. KHÔNG phá vỡ schema, bảng, dữ liệu hay RLS hiện có.
--   2. Tách bạch tuyệt đối Nhiệm vụ nội bộ (public.tasks) và
--      Nhiệm vụ chỉ đạo (public.directive_tasks), liên kết qua
--      bảng trung gian directive_task_internal_links.
--   3. Bảo mật đa lớp: RLS + Trigger kiểm soát phê duyệt, mở lại,
--      chặn tài liệu mật gửi AI/Cloud và chống tự leo thang quyền.
-- ============================================================
-- LƯU Ý TRƯỚC KHI CHẠY MIGRATION:
-- Hãy sao lưu DB trước (pg_dump hoặc Supabase Dashboard -> Backups).
-- Có kèm script khôi phục tại: 051_directive_tracking_rollback.sql
-- ============================================================

-- ────────────────────────────────────────────────────────────
-- 1. DANH MỤC CƠ QUAN, ĐƠN VỊ, TỔ CHỨC ĐẢNG TRỰC THUỘC
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.directive_agencies (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code            TEXT UNIQUE NOT NULL,
  name            TEXT NOT NULL,
  short_name      TEXT,
  agency_type     TEXT NOT NULL DEFAULT 'co_quan_chinh_quyen'
                  CHECK (agency_type IN (
                    'dang_uy', 'ban_dang', 'co_quan_chinh_quyen',
                    'mttq_doan_the', 'luc_luong_vu_trang',
                    'chi_bo_truc_thuoc', 'don_vi_su_nghiep', 'khac'
                  )),
  has_account     BOOLEAN NOT NULL DEFAULT false,
  focal_user_id   UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  contact_name    TEXT,
  contact_phone   TEXT,
  contact_email   TEXT,
  is_active       BOOLEAN NOT NULL DEFAULT true,
  sort_order      INT NOT NULL DEFAULT 100,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_directive_agencies_active ON public.directive_agencies(is_active, sort_order);

-- ────────────────────────────────────────────────────────────
-- 2. MỞ RỘNG BẢNG PROFILES (ADDITIVE, AN TOÀN 100%)
-- ────────────────────────────────────────────────────────────
ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_role_check;
ALTER TABLE public.profiles
  ADD CONSTRAINT profiles_role_check
  CHECK (role IN ('admin', 'manager', 'specialist', 'staff', 'viewer', 'agency'));

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS can_manage_directives  BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS can_approve_directives BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS agency_id              UUID REFERENCES public.directive_agencies(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.profiles.can_manage_directives IS 'Quyền quản trị nghiệp vụ phân hệ theo dõi nhiệm vụ chỉ đạo (phân công chuyên viên, quản lý văn bản đầu vào).';
COMMENT ON COLUMN public.profiles.can_approve_directives IS 'Quyền phê duyệt/xác nhận hoàn thành và mở lại nhiệm vụ chỉ đạo (Lãnh đạo Văn phòng/cấp có thẩm quyền; Quản trị kỹ thuật không mặc nhiên có quyền này).';
COMMENT ON COLUMN public.profiles.agency_id IS 'Liên kết tài khoản đầu mối cơ quan/đơn vị trực thuộc (nếu role = agency hoặc kiêm nhiệm).';

-- Seed quyền nghiệp vụ chỉ đạo cho Lãnh đạo Văn phòng hiện hữu
-- Lưu ý: Quản trị viên kỹ thuật (role = admin) KHÔNG mặc nhiên có quyền phê duyệt nghiệp vụ
-- trừ khi giữ chức vụ Chánh/Phó Chánh Văn phòng hoặc được cấp tường minh.
UPDATE public.profiles
SET can_manage_directives  = true,
    can_approve_directives = true
WHERE role = 'manager'
   OR position ILIKE '%Chánh Văn phòng%'
   OR position ILIKE '%Phó Chánh Văn phòng%'
   OR position ILIKE '%Lãnh đạo Văn phòng%';

-- Bảo vệ chống tự leo thang quyền trên các cột phân quyền chỉ đạo mới
CREATE OR REPLACE FUNCTION public.prevent_directive_privilege_escalation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.can_manage_directives IS NOT DISTINCT FROM OLD.can_manage_directives
     AND NEW.can_approve_directives IS NOT DISTINCT FROM OLD.can_approve_directives
     AND NEW.agency_id IS NOT DISTINCT FROM OLD.agency_id THEN
    RETURN NEW;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = auth.uid() AND role = 'admin'
  ) THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'Bảo mật: Chỉ quản trị hệ thống mới được thay đổi quyền phân hệ chỉ đạo hoặc đơn vị liên kết.'
    USING ERRCODE = '42501';
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_directive_privilege_escalation ON public.profiles;
CREATE TRIGGER trg_prevent_directive_privilege_escalation
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_directive_privilege_escalation();

-- ────────────────────────────────────────────────────────────
-- 3. KHO NGUỒN VĂN BẢN ĐẦU VÀO (DIRECTIVE DOCUMENTS)
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.directive_documents (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_code             TEXT,
  title                TEXT NOT NULL,
  category             TEXT NOT NULL DEFAULT 'chi_dao_dang_uy'
                       CHECK (category IN (
                         'nghi_quyet_ket_luan',
                         'chi_dao_dang_uy',
                         'chi_dao_btv',
                         'chi_dao_ttdu',
                         'chuong_trinh_ke_hoach',
                         'don_doc_dieu_chinh_gia_han',
                         'bao_cao_ket_qua_minh_chung'
                       )),
  issuing_authority    TEXT,
  issued_date          DATE,
  summary              TEXT,
  -- Kiểm soát bảo mật tài liệu (Mục 4 & 14)
  security_level       TEXT NOT NULL DEFAULT 'noi_bo'
                       CHECK (security_level IN (
                         'cong_khai', 'noi_bo', 'han_che',
                         'mat', 'toi_mat', 'tuyet_mat'
                       )),
  allow_ai_processing  BOOLEAN NOT NULL DEFAULT false,
  security_checked_by  UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  security_checked_at  TIMESTAMPTZ,
  -- Nguồn tệp & chống nhân bản
  source_type          TEXT NOT NULL DEFAULT 'upload'
                       CHECK (source_type IN ('upload', 'library', 'gdrive', 'manual')),
  external_source_id   TEXT,
  file_name            TEXT,
  file_size            INTEGER,
  mime_type            TEXT,
  storage_bucket       TEXT,
  storage_path         TEXT,
  storage_url          TEXT,
  -- Định danh duy nhất & ghi nhớ kết quả phân tích (Mục 6)
  content_sha256       TEXT,
  normalized_signature TEXT,
  version_no           INT NOT NULL DEFAULT 1,
  parent_document_id   UUID REFERENCES public.directive_documents(id) ON DELETE SET NULL,
  extracted_text       TEXT,
  doc_classification   TEXT CHECK (doc_classification IN (
                         'new_directive',
                         'reminder_existing',
                         'amendment',
                         'extension',
                         'result_report',
                         'evidence_submission',
                         'cancel_or_replace',
                         'informational'
                       )),
  ai_status            TEXT NOT NULL DEFAULT 'pending'
                       CHECK (ai_status IN (
                         'pending', 'blocked_security', 'processing',
                         'completed', 'confirmed', 'failed', 'skipped_duplicate'
                       )),
  ai_result            JSONB,
  ai_model             TEXT,
  ai_processed_at      TIMESTAMPTZ,
  ai_error             TEXT,
  uploaded_by          UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_directive_docs_sha256       ON public.directive_documents(content_sha256);
CREATE INDEX IF NOT EXISTS idx_directive_docs_signature    ON public.directive_documents(normalized_signature);
CREATE INDEX IF NOT EXISTS idx_directive_docs_category     ON public.directive_documents(category);
CREATE INDEX IF NOT EXISTS idx_directive_docs_ai_status    ON public.directive_documents(ai_status);
CREATE INDEX IF NOT EXISTS idx_directive_docs_external_id  ON public.directive_documents(external_source_id);
CREATE INDEX IF NOT EXISTS idx_directive_docs_created_at   ON public.directive_documents(created_at DESC);

-- Trigger bảo mật: TUYỆT ĐỐI chặn tài liệu mật gửi AI hoặc lưu cloud công cộng
CREATE OR REPLACE FUNCTION public.guard_directive_document_security()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.security_level IN ('mat', 'toi_mat', 'tuyet_mat') THEN
    NEW.allow_ai_processing := false;
    NEW.ai_status := 'blocked_security';
    IF NEW.storage_url IS NOT NULL AND NEW.storage_url <> '' THEN
      RAISE EXCEPTION 'Bảo mật tài liệu mật: Không được lưu trữ tệp thuộc phạm vi bí mật nhà nước lên dịch vụ cloud thông thường.'
        USING ERRCODE = '42501';
    END IF;
    IF NEW.source_type = 'gdrive' THEN
      RAISE EXCEPTION 'Bảo mật tài liệu mật: Không được đồng bộ tài liệu mật từ Google Drive.'
        USING ERRCODE = '42501';
    END IF;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_directive_document_security ON public.directive_documents;
CREATE TRIGGER trg_guard_directive_document_security
  BEFORE INSERT OR UPDATE ON public.directive_documents
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_directive_document_security();

-- ────────────────────────────────────────────────────────────
-- 4. SỔ THEO DÕI NHIỆM VỤ CHỈ ĐẠO (DIRECTIVE TASKS)
-- ────────────────────────────────────────────────────────────
CREATE SEQUENCE IF NOT EXISTS public.directive_task_code_seq START 1;

CREATE TABLE IF NOT EXISTS public.directive_tasks (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  task_code                TEXT UNIQUE NOT NULL,
  title                    TEXT NOT NULL,
  content                  TEXT NOT NULL,
  issuing_body             TEXT NOT NULL DEFAULT 'Đảng ủy'
                           CHECK (issuing_body IN (
                             'Đảng ủy',
                             'Ban Thường vụ Đảng ủy',
                             'Thường trực Đảng ủy',
                             'Bí thư Đảng ủy',
                             'Phó Bí thư Đảng ủy',
                             'Khác'
                           )),
  source_document_id       UUID REFERENCES public.directive_documents(id) ON DELETE SET NULL,
  source_doc_number        TEXT,
  source_doc_date          DATE,
  source_citation          TEXT,
  source_page_section      TEXT,
  -- Các chủ thể tham gia (Mục 3 & 7)
  lead_agency_id           UUID REFERENCES public.directive_agencies(id) ON DELETE SET NULL,
  lead_agency_name         TEXT NOT NULL,
  coordinating_agency_ids  UUID[] NOT NULL DEFAULT '{}'::uuid[],
  coordinating_agency_names TEXT[] NOT NULL DEFAULT '{}'::text[],
  supervising_leader_id    UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  supervising_leader_name  TEXT,
  office_leader_id         UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  monitor_specialist_id    UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  -- Thời hạn & sản phẩm yêu cầu
  assigned_date            DATE NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date),
  due_date                 DATE,
  original_due_date        DATE,
  required_product         TEXT,
  required_indicators      JSONB NOT NULL DEFAULT '[]'::jsonb,
  -- Tiến độ & Trạng thái nghiệp vụ (độc lập với nhiệm vụ nội bộ!)
  progress                 INT NOT NULL DEFAULT 0 CHECK (progress >= 0 AND progress <= 100),
  business_status          TEXT NOT NULL DEFAULT 'assigned'
                           CHECK (business_status IN (
                             'pending_confirm',
                             'assigned',
                             'in_progress',
                             'reported_pending_review',
                             'needs_supplement',
                             'completed_verified',
                             'closed',
                             'cancelled',
                             'replaced'
                           )),
  tracking_closed          BOOLEAN NOT NULL DEFAULT false,
  -- Thẩm định, đôn đốc, khó khăn, đề xuất (Mục 7)
  latest_result_summary    TEXT,
  appraisal_opinion        TEXT,
  followup_notes           TEXT,
  difficulties             TEXT,
  proposed_solution        TEXT,
  -- Dấu vết phê duyệt & mở lại (Mục 6 & 14)
  completed_at             TIMESTAMPTZ,
  verified_by              UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  verified_at              TIMESTAMPTZ,
  closed_at                TIMESTAMPTZ,
  reopened_by              UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  reopened_at              TIMESTAMPTZ,
  reopen_reason            TEXT,
  needs_reopen_review      BOOLEAN NOT NULL DEFAULT false,
  reopen_review_note       TEXT,
  created_by               UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_directive_tasks_status         ON public.directive_tasks(business_status);
CREATE INDEX IF NOT EXISTS idx_directive_tasks_closed         ON public.directive_tasks(tracking_closed);
CREATE INDEX IF NOT EXISTS idx_directive_tasks_due_date       ON public.directive_tasks(due_date);
CREATE INDEX IF NOT EXISTS idx_directive_tasks_lead_agency    ON public.directive_tasks(lead_agency_id);
CREATE INDEX IF NOT EXISTS idx_directive_tasks_monitor_spec   ON public.directive_tasks(monitor_specialist_id);
CREATE INDEX IF NOT EXISTS idx_directive_tasks_office_leader  ON public.directive_tasks(office_leader_id);
CREATE INDEX IF NOT EXISTS idx_directive_tasks_issuing_body   ON public.directive_tasks(issuing_body);
CREATE INDEX IF NOT EXISTS idx_directive_tasks_source_doc     ON public.directive_tasks(source_document_id);

-- Tự động sinh mã nhiệm vụ chỉ đạo (NVCD-YYYY-XXXX) nếu chưa có
CREATE OR REPLACE FUNCTION public.generate_directive_task_code()
RETURNS TRIGGER
LANGUAGE plpgsql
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

DROP TRIGGER IF EXISTS trg_generate_directive_task_code ON public.directive_tasks;
CREATE TRIGGER trg_generate_directive_task_code
  BEFORE INSERT ON public.directive_tasks
  FOR EACH ROW
  EXECUTE FUNCTION public.generate_directive_task_code();

-- ────────────────────────────────────────────────────────────
-- 5. LIÊN KẾT NHIỆM VỤ CHỈ ĐẠO <-> NHIỆM VỤ NỘI BỘ (PUBLIC.TASKS)
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.directive_task_internal_links (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  directive_task_id UUID NOT NULL REFERENCES public.directive_tasks(id) ON DELETE CASCADE,
  internal_task_id  UUID NOT NULL REFERENCES public.tasks(id) ON DELETE CASCADE,
  specialist_id     UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  link_type         TEXT NOT NULL DEFAULT 'monitoring'
                    CHECK (link_type IN ('monitoring', 'advisory', 'urging', 'verification')),
  notes             TEXT,
  created_by        UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(directive_task_id, internal_task_id)
);

CREATE INDEX IF NOT EXISTS idx_directive_links_directive ON public.directive_task_internal_links(directive_task_id);
CREATE INDEX IF NOT EXISTS idx_directive_links_internal  ON public.directive_task_internal_links(internal_task_id);
CREATE INDEX IF NOT EXISTS idx_directive_links_spec      ON public.directive_task_internal_links(specialist_id);

-- ────────────────────────────────────────────────────────────
-- 6. BÁO CÁO KẾT QUẢ & ĐỐI CHIẾU AI (MỤC 8)
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.directive_reports (
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  directive_task_id         UUID NOT NULL REFERENCES public.directive_tasks(id) ON DELETE CASCADE,
  document_id               UUID REFERENCES public.directive_documents(id) ON DELETE SET NULL,
  agency_id                 UUID REFERENCES public.directive_agencies(id) ON DELETE SET NULL,
  agency_name               TEXT,
  report_number             TEXT,
  report_date               DATE DEFAULT ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date),
  summary                   TEXT NOT NULL,
  reported_progress         INT CHECK (reported_progress >= 0 AND reported_progress <= 100),
  difficulties              TEXT,
  proposals                 TEXT,
  -- Kết quả đối chiếu AI (chỉ tham khảo, AI KHÔNG tự phê duyệt hoàn thành)
  ai_comparison             JSONB,
  ai_assessment             TEXT CHECK (ai_assessment IN (
                              'meets_requirements',
                              'partially_meets',
                              'no_result',
                              'missing_evidence',
                              'data_conflict',
                              'insufficient_basis'
                            )),
  ai_supplement_suggestions TEXT,
  ai_compared_at            TIMESTAMPTZ,
  ai_model                  TEXT,
  -- Thẩm định bởi người có thẩm quyền
  review_status             TEXT NOT NULL DEFAULT 'pending_review'
                            CHECK (review_status IN ('pending_review', 'approved', 'needs_supplement', 'rejected')),
  reviewer_id               UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  reviewer_notes            TEXT,
  reviewed_at               TIMESTAMPTZ,
  submitted_by              UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_directive_reports_task    ON public.directive_reports(directive_task_id);
CREATE INDEX IF NOT EXISTS idx_directive_reports_status  ON public.directive_reports(review_status);
CREATE INDEX IF NOT EXISTS idx_directive_reports_created ON public.directive_reports(created_at DESC);

-- ────────────────────────────────────────────────────────────
-- 7. TÀI LIỆU MINH CHỨNG (MỤC 7 & 8)
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.directive_evidences (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  directive_task_id   UUID NOT NULL REFERENCES public.directive_tasks(id) ON DELETE CASCADE,
  report_id           UUID REFERENCES public.directive_reports(id) ON DELETE SET NULL,
  document_id         UUID REFERENCES public.directive_documents(id) ON DELETE SET NULL,
  title               TEXT NOT NULL,
  description         TEXT,
  file_name           TEXT,
  file_size           INTEGER,
  mime_type           TEXT,
  storage_bucket      TEXT,
  storage_path        TEXT,
  storage_url         TEXT,
  content_sha256      TEXT,
  security_level      TEXT NOT NULL DEFAULT 'noi_bo'
                      CHECK (security_level IN ('cong_khai', 'noi_bo', 'han_che', 'mat', 'toi_mat', 'tuyet_mat')),
  verification_status TEXT NOT NULL DEFAULT 'pending'
                      CHECK (verification_status IN ('pending', 'verified', 'insufficient')),
  verified_by         UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  verified_at         TIMESTAMPTZ,
  verification_note   TEXT,
  uploaded_by         UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_directive_evidences_task   ON public.directive_evidences(directive_task_id);
CREATE INDEX IF NOT EXISTS idx_directive_evidences_report ON public.directive_evidences(report_id);

-- ────────────────────────────────────────────────────────────
-- 8. HÀNG ĐỢI ĐỀ XUẤT AI CHỜ VĂN PHÒNG XÁC NHẬN (MỤC 5 & 6)
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.directive_ai_proposals (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id              UUID NOT NULL REFERENCES public.directive_documents(id) ON DELETE CASCADE,
  proposal_type            TEXT NOT NULL
                           CHECK (proposal_type IN (
                             'create_task',
                             'link_reminder',
                             'amend_task',
                             'extend_deadline',
                             'attach_report',
                             'attach_evidence',
                             'cancel_or_replace',
                             'reopen_review',
                             'informational'
                           )),
  target_directive_task_id UUID REFERENCES public.directive_tasks(id) ON DELETE SET NULL,
  proposed_data            JSONB NOT NULL DEFAULT '{}'::jsonb,
  citation_quote           TEXT,
  citation_location        TEXT,
  confidence               NUMERIC(4,2),
  rationale                TEXT,
  status                   TEXT NOT NULL DEFAULT 'pending'
                           CHECK (status IN ('pending', 'confirmed', 'rejected', 'applied')),
  reviewed_by              UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  reviewed_at              TIMESTAMPTZ,
  review_note              TEXT,
  created_at               TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_directive_proposals_doc    ON public.directive_ai_proposals(document_id);
CREATE INDEX IF NOT EXISTS idx_directive_proposals_status ON public.directive_ai_proposals(status);

-- ────────────────────────────────────────────────────────────
-- 9. NHẬT KÝ NHẮC VIỆC, ĐÔN ĐỐC & HÀNG ĐỢI XỬ LÝ THỦ CÔNG (MỤC 9)
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.directive_reminders (
  id                       UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  directive_task_id        UUID NOT NULL REFERENCES public.directive_tasks(id) ON DELETE CASCADE,
  reminder_type            TEXT NOT NULL
                           CHECK (reminder_type IN (
                             'due_soon_2d',
                             'due_today',
                             'overdue',
                             'no_report',
                             'report_pending_review',
                             'supplement_pending',
                             'manual_urge'
                           )),
  reminder_date            DATE NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date),
  recipient_user_id        UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  recipient_role           TEXT,
  channel                  TEXT NOT NULL DEFAULT 'in_app'
                           CHECK (channel IN ('in_app', 'push', 'manual_office_queue')),
  needs_manual_office_urge BOOLEAN NOT NULL DEFAULT false,
  title                    TEXT,
  message                  TEXT,
  draft_urge_content       TEXT,
  status                   TEXT NOT NULL DEFAULT 'sent'
                           CHECK (status IN ('sent', 'queued_for_office', 'processed', 'dismissed')),
  processed_by             UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  processed_at             TIMESTAMPTZ,
  sent_at                  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Chống gửi trùng thông báo cùng loại trong cùng ngày cho cùng 1 người nhận
CREATE UNIQUE INDEX IF NOT EXISTS uq_directive_reminders_user_daily
  ON public.directive_reminders(directive_task_id, reminder_type, reminder_date, recipient_user_id)
  WHERE recipient_user_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_directive_reminders_office_queue_daily
  ON public.directive_reminders(directive_task_id, reminder_type, reminder_date)
  WHERE recipient_user_id IS NULL AND needs_manual_office_urge = true;

CREATE INDEX IF NOT EXISTS idx_directive_reminders_date   ON public.directive_reminders(reminder_date DESC);
CREATE INDEX IF NOT EXISTS idx_directive_reminders_status ON public.directive_reminders(status);

-- ────────────────────────────────────────────────────────────
-- 10. NHẬT KÝ KIỂM TOÁN PHÂN HỆ CHỈ ĐẠO (MỤC 14)
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.directive_audit_logs (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  directive_task_id UUID REFERENCES public.directive_tasks(id) ON DELETE SET NULL,
  document_id       UUID REFERENCES public.directive_documents(id) ON DELETE SET NULL,
  actor_id          UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  actor_name        TEXT,
  actor_role        TEXT,
  action_type       TEXT NOT NULL,
  summary           TEXT,
  before_data       JSONB,
  after_data        JSONB,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_directive_audit_task    ON public.directive_audit_logs(directive_task_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_directive_audit_doc     ON public.directive_audit_logs(document_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_directive_audit_created ON public.directive_audit_logs(created_at DESC);

-- ────────────────────────────────────────────────────────────
-- 11. CẤU HÌNH PHÂN HỆ CHỈ ĐẠO (CRON & GOOGLE DRIVE)
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.directive_system_settings (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.directive_system_settings (key, value)
VALUES
  ('cron_schedule', '{"enabled": true, "time_hhmm": "07:30", "timezone": "Asia/Ho_Chi_Minh", "warn_days_before": 2, "no_report_remind_days_before": 2}'::jsonb),
  ('gdrive_source', '{"enabled": false, "folder_id": "", "folder_name": "", "last_synced_at": null, "auto_analyze_non_secret": false}'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- ────────────────────────────────────────────────────────────
-- 12. TRIGGER KIỂM SOÁT NGHIỆP VỤ PHÊ DUYỆT & MỞ LẠI (MỤC 6 & 14)
-- ────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.guard_directive_task_governance()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_can_approve BOOLEAN := false;
  v_actor_name  TEXT := 'Hệ thống';
  v_actor_role  TEXT := 'system';
BEGIN
  NEW.updated_at := now();

  IF auth.uid() IS NOT NULL THEN
    SELECT COALESCE(can_approve_directives, false), COALESCE(full_name, email), role
    INTO v_can_approve, v_actor_name, v_actor_role
    FROM public.profiles
    WHERE id = auth.uid();

    -- 1. Phê duyệt hoàn thành / kết thúc theo dõi: chỉ người có can_approve_directives = true
    IF (NEW.business_status IN ('completed_verified', 'closed') AND OLD.business_status IS DISTINCT FROM NEW.business_status)
       OR (NEW.tracking_closed = true AND OLD.tracking_closed = false) THEN
      IF NOT v_can_approve THEN
        RAISE EXCEPTION 'Không có quyền phê duyệt hoàn thành hoặc kết thúc theo dõi nhiệm vụ chỉ đạo (yêu cầu quyền Lãnh đạo Văn phòng/cấp có thẩm quyền; quản trị kỹ thuật không mặc nhiên có quyền này).'
          USING ERRCODE = '42501';
      END IF;
      NEW.verified_by := COALESCE(NEW.verified_by, auth.uid());
      NEW.verified_at := COALESCE(NEW.verified_at, now());
      IF NEW.tracking_closed = true AND NEW.closed_at IS NULL THEN
        NEW.closed_at := now();
      END IF;
    END IF;

    -- 2. Mở lại nhiệm vụ đã kết thúc theo dõi: bắt buộc có thẩm quyền + lý do mở lại
    IF OLD.tracking_closed = true AND (NEW.tracking_closed = false OR NEW.business_status NOT IN ('completed_verified', 'closed')) THEN
      IF NOT v_can_approve THEN
        RAISE EXCEPTION 'Chỉ người có thẩm quyền mới được mở lại nhiệm vụ chỉ đạo đã kết thúc theo dõi.'
          USING ERRCODE = '42501';
      END IF;
      IF NEW.reopen_reason IS NULL OR btrim(NEW.reopen_reason) = '' THEN
        RAISE EXCEPTION 'Bắt buộc nhập lý do khi mở lại nhiệm vụ chỉ đạo đã kết thúc theo dõi.'
          USING ERRCODE = '22023';
      END IF;
      NEW.reopened_by := auth.uid();
      NEW.reopened_at := now();
      NEW.needs_reopen_review := false;
    END IF;
  END IF;

  -- Ghi lịch sử kiểm toán tự động khi đổi trạng thái, phê duyệt hoặc mở lại
  IF OLD.business_status IS DISTINCT FROM NEW.business_status
     OR OLD.tracking_closed IS DISTINCT FROM NEW.tracking_closed
     OR OLD.monitor_specialist_id IS DISTINCT FROM NEW.monitor_specialist_id
     OR OLD.due_date IS DISTINCT FROM NEW.due_date THEN
    INSERT INTO public.directive_audit_logs (
      directive_task_id, actor_id, actor_name, actor_role, action_type, summary, before_data, after_data
    ) VALUES (
      NEW.id,
      auth.uid(),
      v_actor_name,
      v_actor_role,
      CASE
        WHEN OLD.tracking_closed = true AND NEW.tracking_closed = false THEN 'reopen_task'
        WHEN NEW.tracking_closed = true AND OLD.tracking_closed = false THEN 'close_tracking'
        WHEN NEW.business_status = 'completed_verified' AND OLD.business_status IS DISTINCT FROM 'completed_verified' THEN 'approve_completion'
        WHEN OLD.monitor_specialist_id IS DISTINCT FROM NEW.monitor_specialist_id THEN 'assign_specialist'
        ELSE 'update_task'
      END,
      'Cập nhật nhiệm vụ ' || NEW.task_code || ': trạng thái ' || OLD.business_status || ' -> ' || NEW.business_status,
      jsonb_build_object(
        'business_status', OLD.business_status,
        'tracking_closed', OLD.tracking_closed,
        'progress', OLD.progress,
        'due_date', OLD.due_date,
        'monitor_specialist_id', OLD.monitor_specialist_id
      ),
      jsonb_build_object(
        'business_status', NEW.business_status,
        'tracking_closed', NEW.tracking_closed,
        'progress', NEW.progress,
        'due_date', NEW.due_date,
        'monitor_specialist_id', NEW.monitor_specialist_id,
        'reopen_reason', NEW.reopen_reason
      )
    );
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_directive_task_governance ON public.directive_tasks;
CREATE TRIGGER trg_guard_directive_task_governance
  BEFORE UPDATE ON public.directive_tasks
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_directive_task_governance();

-- ────────────────────────────────────────────────────────────
-- 13. ROW LEVEL SECURITY (RLS) CHO TOÀN BỘ PHÂN HỆ MỚI (MỤC 14)
-- ────────────────────────────────────────────────────────────
ALTER TABLE public.directive_agencies            ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.directive_documents           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.directive_tasks               ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.directive_task_internal_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.directive_reports             ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.directive_evidences           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.directive_ai_proposals        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.directive_reminders           ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.directive_audit_logs          ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.directive_system_settings     ENABLE ROW LEVEL SECURITY;

-- Hàm helper kiểm tra vai trò nội bộ (SECURITY DEFINER để tránh đệ quy RLS)
CREATE OR REPLACE FUNCTION public.get_my_directive_profile()
RETURNS TABLE(role TEXT, can_manage_directives BOOLEAN, can_approve_directives BOOLEAN, agency_id UUID)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT p.role, p.can_manage_directives, p.can_approve_directives, p.agency_id
  FROM public.profiles p
  WHERE p.id = auth.uid();
$$;

-- 13.1 directive_agencies
DROP POLICY IF EXISTS "directive_agencies_select" ON public.directive_agencies;
CREATE POLICY "directive_agencies_select" ON public.directive_agencies
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "directive_agencies_write" ON public.directive_agencies;
CREATE POLICY "directive_agencies_write" ON public.directive_agencies
  FOR ALL TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.get_my_directive_profile() p WHERE p.role IN ('admin', 'manager') OR p.can_manage_directives)
  )
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.get_my_directive_profile() p WHERE p.role IN ('admin', 'manager') OR p.can_manage_directives)
  );

-- 13.2 directive_documents
DROP POLICY IF EXISTS "directive_documents_select" ON public.directive_documents;
CREATE POLICY "directive_documents_select" ON public.directive_documents
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.get_my_directive_profile() p
      WHERE p.role IN ('admin', 'manager', 'viewer', 'specialist', 'staff')
         OR p.can_manage_directives
         OR (
           p.role = 'agency' AND (
             directive_documents.uploaded_by = auth.uid()
             OR EXISTS (
               SELECT 1 FROM public.directive_tasks dt
               WHERE dt.source_document_id = directive_documents.id
                 AND (dt.lead_agency_id = p.agency_id OR p.agency_id = ANY(dt.coordinating_agency_ids))
             )
           )
         )
    )
  );

DROP POLICY IF EXISTS "directive_documents_insert" ON public.directive_documents;
CREATE POLICY "directive_documents_insert" ON public.directive_documents
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.get_my_directive_profile() p
      WHERE p.role IN ('admin', 'manager', 'specialist', 'staff', 'agency')
         OR p.can_manage_directives
    )
  );

DROP POLICY IF EXISTS "directive_documents_update" ON public.directive_documents;
CREATE POLICY "directive_documents_update" ON public.directive_documents
  FOR UPDATE TO authenticated
  USING (
    uploaded_by = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.get_my_directive_profile() p
      WHERE p.role IN ('admin', 'manager') OR p.can_manage_directives
    )
  );

DROP POLICY IF EXISTS "directive_documents_delete" ON public.directive_documents;
CREATE POLICY "directive_documents_delete" ON public.directive_documents
  FOR DELETE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.get_my_directive_profile() p
      WHERE p.role IN ('admin', 'manager') OR p.can_manage_directives
    )
  );

-- 13.3 directive_tasks
DROP POLICY IF EXISTS "directive_tasks_select" ON public.directive_tasks;
CREATE POLICY "directive_tasks_select" ON public.directive_tasks
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.get_my_directive_profile() p
      WHERE p.role IN ('admin', 'manager', 'viewer')
         OR p.can_manage_directives
         OR p.can_approve_directives
         -- Chuyên viên / nhân viên: xem nhiệm vụ được giao theo dõi, mình tạo, hoặc toàn bộ trong văn phòng để phối hợp
         OR (p.role IN ('specialist', 'staff') AND (
              directive_tasks.monitor_specialist_id = auth.uid()
              OR directive_tasks.created_by = auth.uid()
              OR directive_tasks.office_leader_id = auth.uid()
              OR directive_tasks.supervising_leader_id = auth.uid()
            ))
         -- Cơ quan, đơn vị: CHỈ xem nhiệm vụ được giao cho cơ quan mình
         OR (p.role = 'agency' AND p.agency_id IS NOT NULL AND (
              directive_tasks.lead_agency_id = p.agency_id
              OR p.agency_id = ANY(directive_tasks.coordinating_agency_ids)
            ))
    )
  );

DROP POLICY IF EXISTS "directive_tasks_insert" ON public.directive_tasks;
CREATE POLICY "directive_tasks_insert" ON public.directive_tasks
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.get_my_directive_profile() p
      WHERE p.role IN ('admin', 'manager', 'specialist', 'staff')
         OR p.can_manage_directives
    )
  );

DROP POLICY IF EXISTS "directive_tasks_update" ON public.directive_tasks;
CREATE POLICY "directive_tasks_update" ON public.directive_tasks
  FOR UPDATE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.get_my_directive_profile() p
      WHERE p.role IN ('admin', 'manager')
         OR p.can_manage_directives
         OR p.can_approve_directives
         OR directive_tasks.monitor_specialist_id = auth.uid()
         OR (p.role = 'agency' AND p.agency_id IS NOT NULL AND directive_tasks.lead_agency_id = p.agency_id)
    )
  );

DROP POLICY IF EXISTS "directive_tasks_delete" ON public.directive_tasks;
CREATE POLICY "directive_tasks_delete" ON public.directive_tasks
  FOR DELETE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.get_my_directive_profile() p
      WHERE p.role IN ('admin', 'manager') OR p.can_manage_directives
    )
  );

-- 13.4 directive_task_internal_links
DROP POLICY IF EXISTS "directive_links_select" ON public.directive_task_internal_links;
CREATE POLICY "directive_links_select" ON public.directive_task_internal_links
  FOR SELECT TO authenticated
  USING (
    specialist_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.get_my_directive_profile() p
      WHERE p.role IN ('admin', 'manager', 'viewer') OR p.can_manage_directives
    )
  );

DROP POLICY IF EXISTS "directive_links_write" ON public.directive_task_internal_links;
CREATE POLICY "directive_links_write" ON public.directive_task_internal_links
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.get_my_directive_profile() p
      WHERE p.role IN ('admin', 'manager') OR p.can_manage_directives
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.get_my_directive_profile() p
      WHERE p.role IN ('admin', 'manager') OR p.can_manage_directives
    )
  );

-- 13.5 directive_reports
DROP POLICY IF EXISTS "directive_reports_select" ON public.directive_reports;
CREATE POLICY "directive_reports_select" ON public.directive_reports
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.directive_tasks dt
      WHERE dt.id = directive_reports.directive_task_id
    )
  );

DROP POLICY IF EXISTS "directive_reports_insert" ON public.directive_reports;
CREATE POLICY "directive_reports_insert" ON public.directive_reports
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.get_my_directive_profile() p
      WHERE p.role <> 'viewer'
    )
  );

DROP POLICY IF EXISTS "directive_reports_update" ON public.directive_reports;
CREATE POLICY "directive_reports_update" ON public.directive_reports
  FOR UPDATE TO authenticated
  USING (
    submitted_by = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.get_my_directive_profile() p
      WHERE p.role IN ('admin', 'manager')
         OR p.can_manage_directives
         OR p.can_approve_directives
    )
    OR EXISTS (
      SELECT 1 FROM public.directive_tasks dt
      WHERE dt.id = directive_reports.directive_task_id
        AND dt.monitor_specialist_id = auth.uid()
    )
  );

-- 13.6 directive_evidences
DROP POLICY IF EXISTS "directive_evidences_select" ON public.directive_evidences;
CREATE POLICY "directive_evidences_select" ON public.directive_evidences
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.directive_tasks dt
      WHERE dt.id = directive_evidences.directive_task_id
    )
  );

DROP POLICY IF EXISTS "directive_evidences_insert" ON public.directive_evidences;
CREATE POLICY "directive_evidences_insert" ON public.directive_evidences
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.get_my_directive_profile() p
      WHERE p.role <> 'viewer'
    )
  );

DROP POLICY IF EXISTS "directive_evidences_update" ON public.directive_evidences;
CREATE POLICY "directive_evidences_update" ON public.directive_evidences
  FOR UPDATE TO authenticated
  USING (
    uploaded_by = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.get_my_directive_profile() p
      WHERE p.role IN ('admin', 'manager') OR p.can_manage_directives OR p.can_approve_directives
    )
    OR EXISTS (
      SELECT 1 FROM public.directive_tasks dt
      WHERE dt.id = directive_evidences.directive_task_id
        AND dt.monitor_specialist_id = auth.uid()
    )
  );

-- 13.7 directive_ai_proposals
DROP POLICY IF EXISTS "directive_proposals_select" ON public.directive_ai_proposals;
CREATE POLICY "directive_proposals_select" ON public.directive_ai_proposals
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.get_my_directive_profile() p
      WHERE p.role IN ('admin', 'manager', 'specialist', 'staff', 'viewer')
         OR p.can_manage_directives
    )
  );

DROP POLICY IF EXISTS "directive_proposals_write" ON public.directive_ai_proposals;
CREATE POLICY "directive_proposals_write" ON public.directive_ai_proposals
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.get_my_directive_profile() p
      WHERE p.role IN ('admin', 'manager', 'specialist', 'staff')
         OR p.can_manage_directives
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.get_my_directive_profile() p
      WHERE p.role IN ('admin', 'manager', 'specialist', 'staff')
         OR p.can_manage_directives
    )
  );

-- 13.8 directive_reminders
DROP POLICY IF EXISTS "directive_reminders_select" ON public.directive_reminders;
CREATE POLICY "directive_reminders_select" ON public.directive_reminders
  FOR SELECT TO authenticated
  USING (
    recipient_user_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.get_my_directive_profile() p
      WHERE p.role IN ('admin', 'manager', 'viewer', 'specialist', 'staff')
         OR p.can_manage_directives
    )
  );

DROP POLICY IF EXISTS "directive_reminders_write" ON public.directive_reminders;
CREATE POLICY "directive_reminders_write" ON public.directive_reminders
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.get_my_directive_profile() p
      WHERE p.role IN ('admin', 'manager', 'specialist', 'staff')
         OR p.can_manage_directives
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.get_my_directive_profile() p
      WHERE p.role IN ('admin', 'manager', 'specialist', 'staff')
         OR p.can_manage_directives
    )
  );

-- 13.9 directive_audit_logs
DROP POLICY IF EXISTS "directive_audit_select" ON public.directive_audit_logs;
CREATE POLICY "directive_audit_select" ON public.directive_audit_logs
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.get_my_directive_profile() p
      WHERE p.role IN ('admin', 'manager', 'viewer')
         OR p.can_manage_directives
    )
    OR actor_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.directive_tasks dt
      WHERE dt.id = directive_audit_logs.directive_task_id
        AND dt.monitor_specialist_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS "directive_audit_insert" ON public.directive_audit_logs;
CREATE POLICY "directive_audit_insert" ON public.directive_audit_logs
  FOR INSERT TO authenticated
  WITH CHECK (true);

-- 13.10 directive_system_settings
DROP POLICY IF EXISTS "directive_settings_select" ON public.directive_system_settings;
CREATE POLICY "directive_settings_select" ON public.directive_system_settings
  FOR SELECT TO authenticated USING (true);

DROP POLICY IF EXISTS "directive_settings_write" ON public.directive_system_settings;
CREATE POLICY "directive_settings_write" ON public.directive_system_settings
  FOR ALL TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.get_my_directive_profile() p
      WHERE p.role IN ('admin', 'manager') OR p.can_manage_directives
    )
  )
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.get_my_directive_profile() p
      WHERE p.role IN ('admin', 'manager') OR p.can_manage_directives
    )
  );

-- ────────────────────────────────────────────────────────────
-- 14. RPC THỐNG KÊ DASHBOARD PHÂN HỆ CHỈ ĐẠO (KHÔNG TRÙNG LẶP NỘI BỘ)
-- ────────────────────────────────────────────────────────────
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

-- ────────────────────────────────────────────────────────────
-- 15. SEED DANH MỤC CƠ QUAN, ĐƠN VỊ XÃ TRÀ BỒNG
-- ────────────────────────────────────────────────────────────
INSERT INTO public.directive_agencies (code, name, short_name, agency_type, sort_order)
VALUES
  ('UBND_XA',      'Ủy ban nhân dân xã Trà Bồng',                 'UBND xã',          'co_quan_chinh_quyen', 10),
  ('HDND_XA',      'Thường trực HĐND xã Trà Bồng',                'HĐND xã',          'co_quan_chinh_quyen', 15),
  ('MTTQ_XA',      'Ủy ban MTTQ Việt Nam xã Trà Bồng',            'Ủy ban MTTQ xã',   'mttq_doan_the',       20),
  ('CONG_AN_XA',   'Công an xã Trà Bồng',                         'Công an xã',       'luc_luong_vu_trang',  30),
  ('QS_XA',        'Ban Chỉ huy Quân sự xã Trà Bồng',             'Ban CHQS xã',      'luc_luong_vu_trang',  35),
  ('BAN_XD_DANG',  'Ban Xây dựng Đảng xã Trà Bồng',               'Ban Xây dựng Đảng','ban_dang',            40),
  ('UBKT_DANG_UY', 'Ủy ban Kiểm tra Đảng ủy xã Trà Bồng',         'UBKT Đảng ủy',     'ban_dang',            45),
  ('VP_DANG_UY',   'Văn phòng Đảng ủy xã Trà Bồng',               'Văn phòng Đảng ủy','dang_uy',             50),
  ('HOI_PN_XA',    'Hội Liên hiệp Phụ nữ xã Trà Bồng',            'Hội Phụ nữ xã',    'mttq_doan_the',       60),
  ('DOAN_TN_XA',   'Đoàn TNCS Hồ Chí Minh xã Trà Bồng',           'Đoàn Thanh niên',  'mttq_doan_the',       65),
  ('HOI_ND_XA',    'Hội Nông dân xã Trà Bồng',                    'Hội Nông dân xã',  'mttq_doan_the',       70),
  ('HOI_CCB_XA',   'Hội Cựu chiến binh xã Trà Bồng',              'Hội CCB xã',       'mttq_doan_the',       75),
  ('CHI_BO_TT',    'Các Chi bộ trực thuộc Đảng ủy xã Trà Bồng',   'Các Chi bộ trực thuộc', 'chi_bo_truc_thuoc', 80)
ON CONFLICT (code) DO NOTHING;

-- Bật Realtime cho các bảng chỉ đạo chính (bỏ qua nếu đã bật)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.directive_tasks; EXCEPTION WHEN duplicate_object THEN NULL; END;
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.directive_documents; EXCEPTION WHEN duplicate_object THEN NULL; END;
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.directive_reports; EXCEPTION WHEN duplicate_object THEN NULL; END;
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.directive_reminders; EXCEPTION WHEN duplicate_object THEN NULL; END;
  END IF;
END $$;
