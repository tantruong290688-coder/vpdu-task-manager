-- ============================================================
-- PHƯƠNG ÁN SAO LƯU & KHÔI PHỤC CHO MIGRATION 051
-- File: supabase/migrations/051_directive_tracking_rollback.sql
-- ============================================================

-- ── PHẦN A: HƯỚNG DẪN SAO LƯU TRƯỚC KHI CHẠY MIGRATION 051 ───
-- 1. Trên Supabase Dashboard -> Database -> Backups -> Tạo bản sao lưu thủ công (hoặc dùng pg_dump):
--    pg_dump "$DATABASE_URL" --schema=public --format=custom --file="backup_vpdu_before_051.dump"
-- 2. Sao lưu nhanh bảng profiles & tasks trong SQL Editor (tùy chọn):
--    CREATE TABLE IF NOT EXISTS public._backup_profiles_before_051 AS SELECT * FROM public.profiles;
--    CREATE TABLE IF NOT EXISTS public._backup_tasks_before_051    AS SELECT * FROM public.tasks;

-- ── PHẦN B: SCRIPT KHÔI PHỤC (CHỈ CHẠY KHI CẦN HOÀN TÁC 051) ─
-- Lưu ý: Chỉ xóa các bảng & cột do migration 051 tạo ra.
-- KHÔNG ảnh hưởng đến tasks, profiles gốc, schedules, messages, notifications.

DROP FUNCTION IF EXISTS public.get_directive_dashboard_stats(DATE, DATE);
DROP TRIGGER IF EXISTS trg_guard_directive_task_governance ON public.directive_tasks;
DROP FUNCTION IF EXISTS public.guard_directive_task_governance();
DROP TRIGGER IF EXISTS trg_generate_directive_task_code ON public.directive_tasks;
DROP FUNCTION IF EXISTS public.generate_directive_task_code();
DROP TRIGGER IF EXISTS trg_guard_directive_document_security ON public.directive_documents;
DROP FUNCTION IF EXISTS public.guard_directive_document_security();
DROP TRIGGER IF EXISTS trg_prevent_directive_privilege_escalation ON public.profiles;
DROP FUNCTION IF EXISTS public.prevent_directive_privilege_escalation();
DROP FUNCTION IF EXISTS public.get_my_directive_profile();

DROP TABLE IF EXISTS public.directive_system_settings     CASCADE;
DROP TABLE IF EXISTS public.directive_audit_logs          CASCADE;
DROP TABLE IF EXISTS public.directive_reminders           CASCADE;
DROP TABLE IF EXISTS public.directive_ai_proposals        CASCADE;
DROP TABLE IF EXISTS public.directive_evidences           CASCADE;
DROP TABLE IF EXISTS public.directive_reports             CASCADE;
DROP TABLE IF EXISTS public.directive_task_internal_links CASCADE;
DROP TABLE IF EXISTS public.directive_tasks               CASCADE;
DROP TABLE IF EXISTS public.directive_documents           CASCADE;

ALTER TABLE public.profiles
  DROP COLUMN IF EXISTS agency_id,
  DROP COLUMN IF EXISTS can_approve_directives,
  DROP COLUMN IF EXISTS can_manage_directives;

DROP TABLE IF EXISTS public.directive_agencies            CASCADE;
DROP SEQUENCE IF EXISTS public.directive_task_code_seq;

-- Khôi phục constraint role cũ của migration 031 (nếu chưa có user role='agency')
-- ALTER TABLE public.profiles DROP CONSTRAINT IF EXISTS profiles_role_check;
-- ALTER TABLE public.profiles ADD CONSTRAINT profiles_role_check
--   CHECK (role IN ('admin', 'manager', 'specialist', 'staff', 'viewer'));
