-- ============================================================
-- PHƯƠNG ÁN SAO LƯU & KHÔI PHỤC CHO MIGRATION 052
-- File: supabase/migrations/052_admin_document_storage_rollback.sql
-- ============================================================

-- ── PHẦN A: SAO LƯU TRƯỚC KHI CHẠY MIGRATION 052 ─────────────
-- 1. Supabase Dashboard -> Database -> Backups -> Tạo bản sao lưu mới nhất
--    hoặc: pg_dump "$DATABASE_URL" --schema=public --format=custom --file="backup_vpdu_before_052.dump"
-- 2. Snapshot nhanh bảng directive_documents:
--    CREATE TABLE IF NOT EXISTS public._backup_directive_docs_before_052 AS SELECT * FROM public.directive_documents;

-- ── PHẦN B: HOÀN TÁC AN TOÀN (KHÔNG MẤT VĂN BẢN HIỆN CÓ) ─────
DROP FUNCTION IF EXISTS public.get_database_storage_sizes();
DROP TRIGGER IF EXISTS trg_guard_directive_document_trash ON public.directive_documents;
DROP FUNCTION IF EXISTS public.guard_directive_document_trash();
DROP TABLE IF EXISTS public.storage_metrics_snapshots CASCADE;

ALTER TABLE public.directive_audit_logs
  DROP COLUMN IF EXISTS target_type,
  DROP COLUMN IF EXISTS target_id,
  DROP COLUMN IF EXISTS target_label;

ALTER TABLE public.directive_documents
  DROP CONSTRAINT IF EXISTS directive_documents_storage_status_check,
  DROP CONSTRAINT IF EXISTS directive_documents_issuing_group_check,
  DROP CONSTRAINT IF EXISTS directive_documents_doc_role_check,
  DROP COLUMN IF EXISTS is_deleted,
  DROP COLUMN IF EXISTS deleted_at,
  DROP COLUMN IF EXISTS deleted_by,
  DROP COLUMN IF EXISTS delete_reason,
  DROP COLUMN IF EXISTS storage_status,
  DROP COLUMN IF EXISTS issuing_group,
  DROP COLUMN IF EXISTS doc_role;
