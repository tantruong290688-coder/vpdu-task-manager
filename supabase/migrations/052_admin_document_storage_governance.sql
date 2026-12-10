-- ============================================================
-- Migration: 052_admin_document_storage_governance.sql
-- Mục đích:
--   1. Bổ sung cơ chế Xóa mềm (Soft Delete), phân loại chủ thể/vai trò
--      văn bản và trạng thái lưu trữ cho public.directive_documents.
--   2. Tạo bảng public.storage_metrics_snapshots lưu bộ đếm dung lượng
--      thực tế & lịch sử biến động (tránh quét toàn bộ R2 mỗi lần tải).
--   3. Mở rộng public.directive_audit_logs phục vụ Nhật ký hệ thống
--      bất biến (chặn người dùng thường sửa/xóa nhật ký quản trị).
--   4. Tạo RPC get_database_storage_sizes() đo dung lượng CSDL & dữ liệu AI
--      thực tế từ PostgreSQL (chỉ admin được gọi).
-- ============================================================
-- LƯU Ý SAO LƯU:
-- Hãy sao lưu DB trước khi chạy (Supabase Dashboard -> Backups hoặc pg_dump).
-- Có kèm script khôi phục tại: 052_admin_document_storage_rollback.sql
-- ============================================================

-- ────────────────────────────────────────────────────────────
-- 1. MỞ RỘNG BẢNG public.directive_documents (ADDITIVE, AN TOÀN)
-- ────────────────────────────────────────────────────────────
ALTER TABLE public.directive_documents
  ADD COLUMN IF NOT EXISTS is_deleted     BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS deleted_at     TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deleted_by     UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS delete_reason  TEXT,
  ADD COLUMN IF NOT EXISTS storage_status TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS issuing_group  TEXT NOT NULL DEFAULT 'dang_uy',
  ADD COLUMN IF NOT EXISTS doc_role       TEXT NOT NULL DEFAULT 'directive';

ALTER TABLE public.directive_documents DROP CONSTRAINT IF EXISTS directive_documents_storage_status_check;
ALTER TABLE public.directive_documents
  ADD CONSTRAINT directive_documents_storage_status_check
  CHECK (storage_status IN ('active', 'archived', 'trashed'));

ALTER TABLE public.directive_documents DROP CONSTRAINT IF EXISTS directive_documents_issuing_group_check;
ALTER TABLE public.directive_documents
  ADD CONSTRAINT directive_documents_issuing_group_check
  CHECK (issuing_group IN ('dang_uy', 'btv_dang_uy', 'tt_dang_uy', 'vp_dang_uy', 'co_quan_khac'));

ALTER TABLE public.directive_documents DROP CONSTRAINT IF EXISTS directive_documents_doc_role_check;
ALTER TABLE public.directive_documents
  ADD CONSTRAINT directive_documents_doc_role_check
  CHECK (doc_role IN ('assignment', 'directive', 'conclusion', 'result_report', 'evidence', 'informational'));

-- Chuẩn hóa dữ liệu sẵn có cho issuing_group và doc_role từ category/issuing_authority hiện tại
UPDATE public.directive_documents
SET issuing_group = CASE
  WHEN category = 'chi_dao_btv' OR issuing_authority ILIKE '%Ban Thường vụ%' THEN 'btv_dang_uy'
  WHEN category = 'chi_dao_ttdu' OR issuing_authority ILIKE '%Thường trực%' THEN 'tt_dang_uy'
  WHEN issuing_authority ILIKE '%Văn phòng Đảng ủy%' OR issuing_authority ILIKE '%VPĐU%' THEN 'vp_dang_uy'
  WHEN category IN ('chi_dao_dang_uy', 'nghi_quyet_ket_luan', 'chuong_trinh_ke_hoach') OR issuing_authority ILIKE '%Đảng ủy%' THEN 'dang_uy'
  ELSE 'co_quan_khac'
END,
doc_role = CASE
  WHEN category = 'bao_cao_ket_qua_minh_chung' AND doc_classification = 'evidence_submission' THEN 'evidence'
  WHEN category = 'bao_cao_ket_qua_minh_chung' OR doc_classification = 'result_report' THEN 'result_report'
  WHEN category = 'nghi_quyet_ket_luan' THEN 'conclusion'
  WHEN doc_classification = 'new_directive' THEN 'assignment'
  WHEN doc_classification = 'informational' THEN 'informational'
  ELSE 'directive'
END
WHERE issuing_group = 'dang_uy' AND doc_role = 'directive';

CREATE INDEX IF NOT EXISTS idx_directive_docs_deleted_status ON public.directive_documents(is_deleted, storage_status);
CREATE INDEX IF NOT EXISTS idx_directive_docs_issuing_group  ON public.directive_documents(issuing_group);
CREATE INDEX IF NOT EXISTS idx_directive_docs_doc_role       ON public.directive_documents(doc_role);
CREATE INDEX IF NOT EXISTS idx_directive_docs_file_size      ON public.directive_documents(file_size DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS idx_directive_docs_updated_at     ON public.directive_documents(updated_at DESC);

-- Trigger bảo đảm trạng thái Thùng rác nhất quán & chặn tự động phân tích AI với văn bản đã xóa mềm
CREATE OR REPLACE FUNCTION public.guard_directive_document_trash()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.is_deleted = true THEN
    NEW.storage_status := 'trashed';
    IF NEW.deleted_at IS NULL THEN
      NEW.deleted_at := now();
    END IF;
  ELSIF OLD.is_deleted = true AND NEW.is_deleted = false THEN
    -- Khôi phục nguyên trạng
    NEW.storage_status := CASE WHEN NEW.storage_status = 'trashed' THEN 'active' ELSE NEW.storage_status END;
    NEW.deleted_at := NULL;
    NEW.deleted_by := NULL;
    NEW.delete_reason := NULL;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_directive_document_trash ON public.directive_documents;
CREATE TRIGGER trg_guard_directive_document_trash
  BEFORE UPDATE ON public.directive_documents
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_directive_document_trash();

-- ────────────────────────────────────────────────────────────
-- 2. BẢNG THỐNG KÊ & LỊCH SỬ DUNG LƯỢNG LƯU TRỮ THỰC TẾ
-- ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS public.storage_metrics_snapshots (
  id                        UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  snapshot_date             DATE UNIQUE NOT NULL DEFAULT ((now() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date),
  quota_bytes               BIGINT, -- NULL nếu nhà cung cấp không trả hạn mức và quản trị chưa khai báo
  total_used_bytes          BIGINT NOT NULL DEFAULT 0,
  directive_docs_bytes      BIGINT NOT NULL DEFAULT 0,
  reports_evidences_bytes   BIGINT NOT NULL DEFAULT 0,
  task_attachments_bytes    BIGINT NOT NULL DEFAULT 0,
  message_attachments_bytes BIGINT NOT NULL DEFAULT 0,
  trash_bytes               BIGINT NOT NULL DEFAULT 0,
  orphan_bytes              BIGINT NOT NULL DEFAULT 0,
  database_size_bytes       BIGINT,
  ai_data_bytes             BIGINT,
  total_files_count         INT NOT NULL DEFAULT 0,
  format_breakdown          JSONB NOT NULL DEFAULT '{}'::jsonb,
  top_largest_files         JSONB NOT NULL DEFAULT '[]'::jsonb,
  duplicate_files           JSONB NOT NULL DEFAULT '[]'::jsonb,
  orphan_files              JSONB NOT NULL DEFAULT '[]'::jsonb,
  reconciliation_status     TEXT NOT NULL DEFAULT 'synced' CHECK (reconciliation_status IN ('synced', 'partial', 'error')),
  reconciliation_note       TEXT,
  last_reconciled_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  reconciled_by             UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at                TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_storage_snapshots_date ON public.storage_metrics_snapshots(snapshot_date DESC);

ALTER TABLE public.storage_metrics_snapshots ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "storage_snapshots_admin_select" ON public.storage_metrics_snapshots;
CREATE POLICY "storage_snapshots_admin_select" ON public.storage_metrics_snapshots
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.profiles p
      WHERE p.id = auth.uid() AND (p.role = 'admin' OR p.can_manage_directives = true)
    )
  );

DROP POLICY IF EXISTS "storage_snapshots_admin_write" ON public.storage_metrics_snapshots;
CREATE POLICY "storage_snapshots_admin_write" ON public.storage_metrics_snapshots
  FOR ALL TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role = 'admin')
  )
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = auth.uid() AND p.role = 'admin')
  );

-- Cấu hình ngưỡng cảnh báo dung lượng mặc định (Mục IV.4)
INSERT INTO public.directive_system_settings (key, value)
VALUES (
  'storage_quota_config',
  '{"quota_bytes": null, "quota_label": "", "warn_watch_pct": 70, "warn_high_pct": 85, "warn_critical_pct": 95, "last_alert_level": null, "last_alert_date": null}'::jsonb
)
ON CONFLICT (key) DO NOTHING;

-- ────────────────────────────────────────────────────────────
-- 3. MỞ RỘNG & BẢO VỆ NHẬT KÝ HỆ THỐNG BẤT BIẾN (MỤC VI)
-- ────────────────────────────────────────────────────────────
ALTER TABLE public.directive_audit_logs
  ADD COLUMN IF NOT EXISTS target_type  TEXT,
  ADD COLUMN IF NOT EXISTS target_id    UUID,
  ADD COLUMN IF NOT EXISTS target_label TEXT;

CREATE INDEX IF NOT EXISTS idx_directive_audit_action ON public.directive_audit_logs(action_type, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_directive_audit_target ON public.directive_audit_logs(target_type, target_id);

-- Không cho phép người dùng thường UPDATE hoặc DELETE nhật ký quản trị
REVOKE UPDATE, DELETE ON public.directive_audit_logs FROM authenticated;
REVOKE UPDATE, DELETE ON public.directive_audit_logs FROM anon;

-- ────────────────────────────────────────────────────────────
-- 4. RPC ĐO DUNG LƯỢNG CSDL POSTGRESQL & DỮ LIỆU AI THỰC TẾ
-- ────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.get_database_storage_sizes()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_db_bytes     BIGINT := 0;
  v_docs_bytes   BIGINT := 0;
  v_ai_bytes     BIGINT := 0;
  v_logs_bytes   BIGINT := 0;
BEGIN
  -- Chỉ cho phép service_role (auth.uid() IS NULL) hoặc tài khoản admin
  IF auth.uid() IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.profiles WHERE id = auth.uid() AND role = 'admin'
  ) THEN
    RAISE EXCEPTION 'Không có quyền truy vấn thống kê dung lượng cơ sở dữ liệu (yêu cầu quyền admin).'
      USING ERRCODE = '42501';
  END IF;

  SELECT pg_database_size(current_database()) INTO v_db_bytes;
  SELECT COALESCE(pg_total_relation_size('public.directive_documents'), 0) INTO v_docs_bytes;
  SELECT COALESCE(pg_total_relation_size('public.directive_ai_proposals'), 0)
       + COALESCE((SELECT SUM(octet_length(COALESCE(ai_result::text, ''))) FROM public.directive_documents), 0)
       + COALESCE((SELECT SUM(octet_length(COALESCE(ai_comparison::text, ''))) FROM public.directive_reports), 0)
  INTO v_ai_bytes;
  SELECT COALESCE(pg_total_relation_size('public.directive_audit_logs'), 0)
       + COALESCE(pg_total_relation_size('public.activity_logs'), 0)
  INTO v_logs_bytes;

  RETURN jsonb_build_object(
    'database_size_bytes', v_db_bytes,
    'directive_documents_table_bytes', v_docs_bytes,
    'ai_data_bytes', v_ai_bytes,
    'audit_logs_bytes', v_logs_bytes,
    'measured_at', now()
  );
END;
$$;

-- Bật Realtime cho bảng storage_metrics_snapshots và directive_audit_logs
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.storage_metrics_snapshots; EXCEPTION WHEN duplicate_object THEN NULL; END;
    BEGIN ALTER PUBLICATION supabase_realtime ADD TABLE public.directive_audit_logs; EXCEPTION WHEN duplicate_object THEN NULL; END;
  END IF;
END $$;
