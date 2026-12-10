import { createClient } from '@supabase/supabase-js';
import {
  listAdminDocuments,
  getAdminDocumentDetail,
  updateAdminDocument,
  softDeleteAdminDocuments,
  restoreAdminDocuments,
  inspectHardDeleteImpact,
  hardDeleteAdminDocuments,
  reanalyzeAdminDocument,
} from '../server/admin/documentManager.js';
import {
  getAdminStorageOverview,
  saveAdminStorageConfig,
  cleanAdminOrphanFiles,
  listAdminStorageFiles,
  getAdminStorageFileSignedUrl,
  deleteAdminStorageFiles,
} from '../server/admin/storageManager.js';
import {
  runAdminAiDataAudit,
  archiveCompletedAdminDocuments,
} from '../server/admin/aiDataOptimizer.js';
import { listAdminAuditLogs } from '../server/admin/auditManager.js';

/* global process */

function getAdmin() {
  const url = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error('Thiếu SUPABASE_SERVICE_ROLE_KEY trên server');
  return createClient(url, key, { auth: { autoRefreshToken: false, persistSession: false } });
}

const ok  = (res, d = {}) => res.status(200).json({ success: true, ...d });
const err = (res, s, m)   => res.status(s).json({ error: m });

// ── Handlers ──────────────────────────────────────────────────────────────────

async function listUsers(db, res) {
  // Lấy từ auth.users (nguồn sự thật) + join profiles
  const { data: authData, error: authErr } = await db.auth.admin.listUsers({ perPage: 1000 });
  if (authErr) throw authErr;

  const { data: profiles } = await db
    .from('profiles')
    .select('*');

  const profileMap = {};
  (profiles || []).forEach(p => { profileMap[p.id] = p; });

  const now = new Date();
  const users = (authData?.users || []).map(u => {
    const p = profileMap[u.id] || {};
    const isBanned = u.banned_until && new Date(u.banned_until) > now;
    return {
      id: u.id,
      email: u.email || '',
      full_name: p.full_name || u.user_metadata?.full_name || u.email?.split('@')[0] || '',
      role: p.role || u.user_metadata?.role || 'staff',
      position: p.position || '',
      can_manage_directives: Boolean(p.can_manage_directives),
      can_approve_directives: Boolean(p.can_approve_directives),
      agency_id: p.agency_id || null,
      status: isBanned ? 'locked' : (p.status || 'active'),
      is_locked: isBanned || p.status === 'locked' || false,
      is_online: p.is_online || false,
      last_seen_at: p.last_seen_at || null,
      last_login_at: p.last_login_at || u.last_sign_in_at || null,
      created_at: u.created_at,
    };
  });

  // Sắp xếp: admin lên đầu, rồi theo full_name
  users.sort((a, b) => {
    if (a.role === 'admin' && b.role !== 'admin') return -1;
    if (b.role === 'admin' && a.role !== 'admin') return 1;
    return (a.full_name || '').localeCompare(b.full_name || '', 'vi');
  });

  return ok(res, { users });
}

async function createUser(db, d, res) {
  if (!d.email) throw new Error('Email không được để trống');

  let authUser;
  if (d.method === 'invite') {
    const { data, error } = await db.auth.admin.inviteUserByEmail(d.email, {
      data: { full_name: d.full_name, role: d.role },
    });
    if (error) throw error;
    authUser = data.user;
  } else {
    if (!d.password || d.password.length < 6) throw new Error('Mật khẩu phải có ít nhất 6 ký tự');
    const { data, error } = await db.auth.admin.createUser({
      email: d.email,
      password: d.password,
      email_confirm: true,
      user_metadata: { full_name: d.full_name, role: d.role },
    });
    if (error) throw error;
    authUser = data.user;
  }

  // Upsert profile với fallback nếu trigger chưa chạy
  const profilePayload = {
    id: authUser.id,
    email: d.email,
    full_name: d.full_name || '',
    role: d.role || 'staff',
    status: 'active',
    is_locked: false,
  };
  if (typeof d.can_manage_directives === 'boolean') profilePayload.can_manage_directives = d.can_manage_directives;
  if (typeof d.can_approve_directives === 'boolean') profilePayload.can_approve_directives = d.can_approve_directives;
  if (d.agency_id !== undefined) profilePayload.agency_id = d.agency_id || null;

  await db.from('profiles').upsert(profilePayload, { onConflict: 'id', ignoreDuplicates: false });

  return ok(res, { userId: authUser.id });
}

async function updateUser(db, d, res) {
  if (!d.userId) throw new Error('Thiếu userId');
  const updatePayload = { full_name: d.full_name, role: d.role };
  if (typeof d.can_manage_directives === 'boolean') updatePayload.can_manage_directives = d.can_manage_directives;
  if (typeof d.can_approve_directives === 'boolean') updatePayload.can_approve_directives = d.can_approve_directives;
  if (d.agency_id !== undefined) updatePayload.agency_id = d.agency_id || null;

  await Promise.all([
    db.from('profiles').update(updatePayload).eq('id', d.userId),
    db.auth.admin.updateUserById(d.userId, { user_metadata: { full_name: d.full_name, role: d.role } }),
  ]);
  return ok(res);
}

async function resetPassword(db, d, res) {
  if (!d.userId || !d.newPassword) throw new Error('Thiếu thông tin');
  if (d.newPassword.length < 6) throw new Error('Mật khẩu phải có ít nhất 6 ký tự');
  const { error } = await db.auth.admin.updateUserById(d.userId, { password: d.newPassword });
  if (error) throw error;
  return ok(res);
}

async function toggleLock(db, d, res) {
  if (!d.userId) throw new Error('Thiếu userId');
  const ban = d.isLocked ? '876000h' : 'none';
  const [r1, r2] = await Promise.all([
    db.auth.admin.updateUserById(d.userId, { ban_duration: ban }),
    db.from('profiles').update({ status: d.isLocked ? 'locked' : 'active' }).eq('id', d.userId),
  ]);
  if (r1.error) throw r1.error;
  if (r2.error) throw r2.error;
  return ok(res);
}

async function deleteUser(db, d, res) {
  if (!d.userId) throw new Error('Thiếu userId');
  await db.from('profiles').delete().eq('id', d.userId);
  const { error } = await db.auth.admin.deleteUser(d.userId);
  if (error) throw error;
  return ok(res);
}

// ── Main ──────────────────────────────────────────────────────────────────────
export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return err(res, 405, 'Method not allowed');

  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return err(res, 401, 'Unauthorized');
  }
  const token = authHeader.split(' ')[1];

  const { action, userData = {} } = req.body || {};
  if (!action) return err(res, 400, 'Thiếu action');

  let db;
  try { db = getAdmin(); } catch (e) { return err(res, 500, e.message); }

  try {
    // Verify user token using a dedicated anon client to avoid service_role key conflicts
    const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
    const anonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
    const authClient = createClient(url, anonKey, {
      auth: { persistSession: false }
    });

    const { data: { user }, error: authErr } = await authClient.auth.getUser(token);
    if (authErr || !user) return err(res, 401, 'Invalid token: ' + (authErr?.message || 'No user found'));

    // Role PHẢI lấy từ bảng profiles (nguồn tin cậy, do RLS kiểm soát),
    // KHÔNG dùng user_metadata vì user tự ghi được -> leo thang đặc quyền.
    const { data: profile } = await db
      .from('profiles')
      .select('id, full_name, email, role, position, can_manage_directives, can_approve_directives, agency_id')
      .eq('id', user.id)
      .single();
    const role = profile?.role || 'staff';
    const isAdminUser = role === 'admin';

    // Các hành động quản trị hệ thống, xóa văn bản, lưu trữ & cấu hình: BẮT BUỘC role === 'admin'
    if (!isAdminUser && action !== 'list_users') {
      return err(res, 403, 'Không có quyền thực hiện. Yêu cầu quyền Quản trị hệ thống (admin).');
    }

    const authCtx = {
      user,
      profile: profile || { id: user.id, email: user.email, role },
      db,
      isAdmin: isAdminUser,
      isManager: role === 'manager',
      isViewer: role === 'viewer',
      isAgency: role === 'agency',
      canManageDirectives: isAdminUser || role === 'manager' || Boolean(profile?.can_manage_directives),
      canApproveDirectives: Boolean(profile?.can_approve_directives),
    };

    const logAdminUserAction = async (actionType, summary, afterData) => {
      try {
        await db.from('directive_audit_logs').insert({
          actor_id: authCtx.profile.id,
          actor_name: authCtx.profile.full_name || authCtx.profile.email || user.email,
          actor_role: role,
          action_type: actionType,
          target_type: 'user_account',
          target_label: userData?.email || userData?.full_name || userData?.userId || '',
          summary,
          after_data: afterData || null,
        });
      } catch {
        // Không chặn luồng chính nếu bảng audit chưa sẵn sàng
      }
    };

    switch (action) {
      // ── Tab 1: Quản lý tài khoản (giữ nguyên 100%) ──
      case 'list_users':     return await listUsers(db, res);
      case 'create_user': {
        await logAdminUserAction('admin_create_user', `Tạo tài khoản mới: ${userData?.email || ''}`, { role: userData?.role });
        return await createUser(db, userData, res);
      }
      case 'update_user': {
        await logAdminUserAction('admin_update_user', `Cập nhật tài khoản: ${userData?.full_name || userData?.userId}`, {
          role: userData?.role,
          can_manage_directives: userData?.can_manage_directives,
          can_approve_directives: userData?.can_approve_directives,
        });
        return await updateUser(db, userData, res);
      }
      case 'reset_password': {
        await logAdminUserAction('admin_reset_password', `Đặt lại mật khẩu cho tài khoản ${userData?.userId}`, null);
        return await resetPassword(db, userData, res);
      }
      case 'toggle_lock': {
        await logAdminUserAction('admin_toggle_lock', `${userData?.isLocked ? 'Khóa' : 'Mở khóa'} tài khoản ${userData?.userId}`, { isLocked: userData?.isLocked });
        return await toggleLock(db, userData, res);
      }
      case 'delete_user': {
        await logAdminUserAction('admin_delete_user', `Xóa tài khoản ${userData?.userId}`, null);
        return await deleteUser(db, userData, res);
      }

      // ── Tab 2: Quản lý văn bản chỉ đạo ──
      case 'doc_list':
        return ok(res, await listAdminDocuments({ db, params: userData }));
      case 'doc_detail':
        return ok(res, await getAdminDocumentDetail({ db, documentId: userData?.documentId }));
      case 'doc_update':
        return ok(res, await updateAdminDocument({ db, profile: authCtx.profile, payload: userData }));
      case 'doc_soft_delete':
        return ok(res, await softDeleteAdminDocuments({ db, profile: authCtx.profile, documentIds: userData?.documentIds, reason: userData?.reason }));
      case 'doc_restore':
        return ok(res, await restoreAdminDocuments({ db, profile: authCtx.profile, documentIds: userData?.documentIds }));
      case 'doc_inspect_hard_delete':
        return ok(res, await inspectHardDeleteImpact({ db, documentIds: userData?.documentIds }));
      case 'doc_hard_delete':
        return ok(res, await hardDeleteAdminDocuments({
          db,
          profile: authCtx.profile,
          documentIds: userData?.documentIds,
          confirmPhrase: userData?.confirmPhrase,
          reason: userData?.reason,
        }));
      case 'doc_reanalyze':
        return ok(res, await reanalyzeAdminDocument({ auth: authCtx, documentId: userData?.documentId }));
      case 'doc_archive':
        return ok(res, await archiveCompletedAdminDocuments({ db, profile: authCtx.profile, documentIds: userData?.documentIds }));
      case 'doc_ai_audit':
        return ok(res, await runAdminAiDataAudit({ auth: authCtx, includeAiNarrative: userData?.includeAiNarrative !== false }));

      // ── Tab 3: Dung lượng lưu trữ thời gian thực ──
      case 'storage_overview':
        return ok(res, await getAdminStorageOverview({ db, forceReconcile: Boolean(userData?.forceReconcile), profile: authCtx.profile }));
      case 'storage_save_config':
        return ok(res, await saveAdminStorageConfig({ db, profile: authCtx.profile, config: userData?.config || userData }));
      case 'storage_clean_orphans':
        return ok(res, await cleanAdminOrphanFiles({ db, profile: authCtx.profile, keys: userData?.keys }));
      case 'storage_list_files':
        return ok(res, await listAdminStorageFiles({ db, params: userData }));
      case 'storage_preview_file':
        return ok(res, await getAdminStorageFileSignedUrl({ bucket: userData?.bucket, key: userData?.key }));
      case 'storage_delete_files':
        return ok(res, await deleteAdminStorageFiles({
          db,
          profile: authCtx.profile,
          items: userData?.items,
          reason: userData?.reason,
          confirmPhrase: userData?.confirmPhrase,
        }));

      // ── Tab 4: Nhật ký hệ thống ──
      case 'audit_logs':
        return ok(res, await listAdminAuditLogs({ db, params: userData }));

      default:
        return err(res, 400, `Hành động không hợp lệ: ${action}`);
    }
  } catch (e) {
    console.error('[AdminAPI]', action, e.message);
    return err(res, 400, e.message);
  }
}
