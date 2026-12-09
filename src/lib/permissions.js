/**
 * Hệ thống phân quyền (RBAC) cho QUẢN TRỊ NHIỆM VỤ VPĐU
 */

export const ROLES = {
  ADMIN: 'admin',
  MANAGER: 'manager',
  STAFF: 'staff',
  SPECIALIST: 'specialist',
  VIEWER: 'viewer',
  AGENCY: 'agency'
};

/**
 * Kiểm tra xem user có quyền sửa nhiệm vụ không
 */
export function canEditTask(profile, task) {
  if (!profile || !task) return false;
  
  // 1. Admin được sửa tất cả
  if (profile.role === ROLES.ADMIN) return true;
  
  // 2. Assignee với vai trò Manager được sửa nhiệm vụ mình là người thực hiện chính
  if (profile.role === ROLES.MANAGER && task.assignee_id === profile.id) {
    return true;
  }
  
  // 3. Người tạo/Người giao (Admin) - Code cũ cho phép
  if (profile.id === task.assigned_by || profile.id === task.created_by) {
    // Nếu là manager nhưng ko phải assignee_id thì ko được sửa (theo yêu cầu mới)
    // Trừ khi họ là admin
    return profile.role === ROLES.ADMIN;
  }

  return false;
}

/**
 * Kiểm tra xem user có quyền giao thêm việc (thêm người phối hợp) không
 */
export function canDelegateToStaff(profile, task, targetUserRole) {
  if (!profile || !task) return false;

  // 1. Admin được giao cho bất kỳ ai
  if (profile.role === ROLES.ADMIN) return true;

  // 2. Manager được giao tiếp cho STAFF nếu họ là người thực hiện chính
  if (profile.role === ROLES.MANAGER && task.assignee_id === profile.id) {
    // Manager chỉ được giao cho Staff
    return targetUserRole === ROLES.STAFF;
  }

  return false;
}

/**
 * Kiểm tra xem user có quyền cập nhật tiến độ không
 */
export function canUpdateProgress(profile, task) {
  if (!profile || !task) return false;
  
  return (
    profile.role === ROLES.ADMIN ||
    task.assignee_id === profile.id ||
    (task.task_collaborators || []).some(c => c.user_id === profile.id) ||
    profile.id === task.assigned_by
  ) && profile.role !== ROLES.VIEWER;
}

/**
 * Kiểm tra xem user có quyền đánh giá không
 */
export function canEvaluate(profile, task) {
  if (!profile || !task || task.status !== 'completed') return false;
  
  return (
    profile.role === ROLES.ADMIN ||
    profile.role === ROLES.MANAGER ||
    profile.id === task.assigned_by
  ) && profile.role !== ROLES.VIEWER;
}

/**
 * 1. Quyền tự đề xuất điểm (Người thực hiện chính hoặc Người phối hợp)
 */
export function canSelfProposeEvaluation(profile, task) {
  if (!profile || !task || task.status !== 'completed') return false;
  
  if (profile.role === ROLES.VIEWER) return false;
  
  const isMain = task.assignee_id === profile.id;
  const isCollab = (task.task_collaborators || []).some(c => c.user_id === profile.id);
  
  return isMain || isCollab;
}

/**
 * 2. Quyền người thực hiện chính đánh giá (Dành cho người thực hiện chính hoặc Admin/Manager)
 */
export function canMainAssigneeReview(profile, task) {
  if (!profile || !task || task.status !== 'completed') return false;
  
  // Viewer không có quyền review
  if (profile.role === ROLES.VIEWER) return false;

  // Admin/Manager luôn có quyền can thiệp
  if (profile.role === ROLES.ADMIN || profile.role === ROLES.MANAGER) return true;
  
  // Người thực hiện chính
  return task.assignee_id === profile.id;
}

/**
 * 3. Quyền Admin chốt điểm cuối cùng
 */
export function canAdminFinalizeEvaluation(profile) {
  if (!profile) return false;
  if (profile.role === ROLES.VIEWER) return false;
  return profile.role === ROLES.ADMIN || profile.role === ROLES.MANAGER;
}

/**
 * 5. Quyền mở Modal Đánh giá (Admin, Manager, Viewer, Assignee, Collab)
 */
export function canOpenEvaluationModal(profile, task) {
  if (!profile || !task || task.status !== 'completed') return false;
  
  const isParticipant = 
    task.assignee_id === profile.id || 
    (task.task_collaborators || []).some(c => c.user_id === profile.id) ||
    task.assigned_by === profile.id;
    
  return profile.role === ROLES.ADMIN || profile.role === ROLES.MANAGER || isParticipant;
}

/**
 * 4. Quyền xem đánh giá
 */
export function canViewEvaluation(profile, task) {
  if (!profile || !task) return false;
  
  const isParticipant = 
    task.assignee_id === profile.id || 
    (task.task_collaborators || []).some(c => c.user_id === profile.id) ||
    task.assigned_by === profile.id;
    
  return profile.role === ROLES.ADMIN || profile.role === ROLES.MANAGER || isParticipant;
}

/**
 * Kiểm tra xem nhiệm vụ có đang trong quá trình chờ đánh giá không
 */
export function isTaskStillPendingFinalEvaluation(task, evaluations = []) {
  if (!task || task.status !== 'completed') return false;
  
  // Nếu chưa có bất kỳ bản ghi finalized nào cho người thực hiện chính
  const mainEval = evaluations.find(e => e.evaluated_user_id === task.assignee_id);
  if (!mainEval || mainEval.status !== 'finalized') return true;
  
  // Kiểm tra tất cả người phối hợp
  const collabs = task.task_collaborators || [];
  for (const collab of collabs) {
    const evalItem = evaluations.find(e => e.evaluated_user_id === collab.user_id);
    if (!evalItem || evalItem.status !== 'finalized') return true;
  }
  
  return false;
}

/**
 * Kiểm tra xem user có quyền quản lý lịch công tác không
 */
export function canManageSchedules(profile) {
  if (!profile) return false;
  return (
    profile.role === ROLES.ADMIN ||
    profile.role === ROLES.MANAGER ||
    !!profile.can_manage_schedules
  );
}

/**
 * Kiểm tra xem user có quyền tạo nhiệm vụ mới không
 */
export function canCreateTask(profile) {
  if (!profile) return false;
  return (
    (profile.role === ROLES.ADMIN || profile.role === ROLES.MANAGER) && 
    profile.role !== ROLES.VIEWER
  );
}

// ═══════════════════════════════════════════════════════════════
// PHÂN QUYỀN PHÂN HỆ THEO DÕI NHIỆM VỤ CHỈ ĐẠO (Mục 14)
// ═══════════════════════════════════════════════════════════════

/**
 * Lãnh đạo Văn phòng / người được cấp quyền quản lý phân hệ chỉ đạo
 */
export function canManageDirectives(profile) {
  if (!profile) return false;
  if (profile.role === ROLES.VIEWER || profile.role === ROLES.AGENCY) return false;
  return (
    profile.role === ROLES.MANAGER ||
    profile.role === ROLES.ADMIN ||
    Boolean(profile.can_manage_directives)
  );
}

/**
 * Quyền phê duyệt kết quả, xác nhận hoàn thành / kết thúc theo dõi và mở lại nhiệm vụ chỉ đạo.
 * LƯU Ý BẮT BUỘC: Quản trị viên kỹ thuật (role = admin) KHÔNG mặc nhiên có quyền phê duyệt nghiệp vụ
 * trừ khi được gán tường minh cờ can_approve_directives = true trong CSDL.
 */
export function canApproveDirectives(profile) {
  if (!profile) return false;
  if (profile.role === ROLES.VIEWER || profile.role === ROLES.AGENCY) return false;
  return Boolean(profile.can_approve_directives);
}

/**
 * Quyền giao chuyên viên Văn phòng theo dõi nhiệm vụ chỉ đạo (tạo liên kết nhiệm vụ nội bộ)
 */
export function canAssignDirectiveSpecialist(profile) {
  if (!profile) return false;
  if (profile.role === ROLES.VIEWER || profile.role === ROLES.AGENCY) return false;
  return (
    profile.role === ROLES.MANAGER ||
    Boolean(profile.can_manage_directives) ||
    Boolean(profile.can_approve_directives)
  );
}

/**
 * Quyền cập nhật tiến độ, ghi chú đôn đốc, khó khăn vướng mắc của nhiệm vụ chỉ đạo
 */
export function canUpdateDirectiveTask(profile, directiveTask) {
  if (!profile || !directiveTask) return false;
  if (profile.role === ROLES.VIEWER) return false;
  if (directiveTask.tracking_closed) return false; // Nhiệm vụ đã đóng phải được người có thẩm quyền mở lại
  if (canManageDirectives(profile) || canApproveDirectives(profile)) return true;
  if (profile.id && directiveTask.monitor_specialist_id && directiveTask.monitor_specialist_id === profile.id) return true;
  if (profile.role === ROLES.AGENCY && profile.agency_id && directiveTask.lead_agency_id === profile.agency_id) {
    return true;
  }
  return false;
}

/**
 * Quyền nộp báo cáo kết quả & minh chứng cho nhiệm vụ chỉ đạo
 */
export function canSubmitDirectiveReport(profile, directiveTask) {
  if (!profile || !directiveTask) return false;
  if (profile.role === ROLES.VIEWER) return false;
  if (directiveTask.tracking_closed) return false;
  if (canManageDirectives(profile) || canApproveDirectives(profile)) return true;
  if (profile.id && directiveTask.monitor_specialist_id && directiveTask.monitor_specialist_id === profile.id) return true;
  if (profile.role === ROLES.AGENCY && profile.agency_id) {
    return (
      directiveTask.lead_agency_id === profile.agency_id ||
      (directiveTask.coordinating_agency_ids || []).includes(profile.agency_id)
    );
  }
  return false;
}
