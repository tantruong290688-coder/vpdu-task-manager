import { fmtDate, getAlert, isPaused, isPending, isWaitingReview, normalizeRules } from '../../src/lib/directiveRules.js';
import { getVietnamDateInfo, addDaysToDateStr } from './security.js';

const REMINDER_LABELS = {
  overdue: 'quá hạn',
  due_today: 'đến hạn hôm nay',
  due_soon_2d: 'sắp đến hạn',
  supplement_pending: 'cần bổ sung kết quả',
  report_pending_review: 'chờ xác nhận kết quả',
};

/** Mỗi nhiệm vụ mỗi ngày chỉ thuộc một nhóm nhắc, lấy nhóm gấp nhất */
function classifyReminder(task, { todayStr, warnDateStr, rules, hasPendingReport }) {
  if (isWaitingReview(task)) return 'report_pending_review';
  const { tone } = getAlert(task, todayStr, rules);
  if (tone === 'late') return 'overdue';
  if (task.due_date && task.due_date === todayStr) return 'due_today';
  if (tone === 'soon' || (task.due_date && task.due_date <= warnDateStr)) return 'due_soon_2d';
  if (hasPendingReport) return 'report_pending_review';
  if (task.business_status === 'needs_supplement') return 'supplement_pending';
  return null;
}

/**
 * Tác vụ rà soát, nhắc việc và đôn đốc tự động cho phân hệ Nhiệm vụ chỉ đạo (Mục 9).
 * - Chạy định kỳ trên máy chủ (Vercel Cron), mặc định 07:30 hằng ngày, giờ Việt Nam.
 * - Bỏ qua việc chờ duyệt, tạm dừng, không theo dõi, đã hoàn thành.
 * - Mỗi người nhận một thông báo tổng hợp mỗi ngày; chạy lại trong ngày chỉ nhắc phần mới phát sinh
 *   (unique index theo việc, loại, ngày, người nhận).
 * - Cơ quan chưa có tài khoản: đưa vào danh sách Văn phòng đôn đốc trực tiếp, mỗi việc một dòng chờ xử lý.
 */
export async function runDirectiveMonitor({ db, sendPushToUser = null, forceRun = false } = {}) {
  const { todayStr, hhmm } = getVietnamDateInfo();

  // 1. Đọc cấu hình lịch chạy từ DB
  const { data: settingRow } = await db
    .from('directive_system_settings')
    .select('value')
    .eq('key', 'cron_schedule')
    .maybeSingle();

  const cfg = {
    enabled: true,
    time_hhmm: '07:30',
    timezone: 'Asia/Ho_Chi_Minh',
    warn_days_before: 2,
    ...(settingRow?.value || {}),
  };

  if (!cfg.enabled && !forceRun) {
    return { skipped: true, reason: 'Tác vụ nhắc việc chỉ đạo đang tắt trong cấu hình.', todayStr, hhmm };
  }

  const warnDays = Number(cfg.warn_days_before) || 2;
  const warnDateStr = addDaysToDateStr(todayStr, warnDays);

  // 2. Lấy toàn bộ nhiệm vụ chỉ đạo ĐANG THEO DÕI (ngừng nhắc nhiệm vụ đã kết thúc theo dõi hoặc bị hủy/thay thế)
  const { data: activeTasks, error: tErr } = await db
    .from('directive_tasks')
    .select(`
      *,
      lead_agency:directive_agencies!directive_tasks_lead_agency_id_fkey(id, name, has_account, focal_user_id)
    `)
    .eq('tracking_closed', false)
    .not('business_status', 'in', '("completed_verified","closed","cancelled","replaced")');

  if (tErr) throw new Error('Lỗi truy vấn nhiệm vụ chỉ đạo: ' + tErr.message);

  const { data: rulesRow } = await db
    .from('directive_system_settings')
    .select('value')
    .eq('key', 'tracking_rules')
    .maybeSingle();
  const rules = normalizeRules(rulesRow?.value);

  const tasks = (activeTasks || []).filter((t) => !isPending(t) && !isPaused(t));
  if (tasks.length === 0) {
    return {
      success: true,
      todayStr,
      scanned: 0,
      notificationsSent: 0,
      officeQueueAdded: 0,
      breakdown: { due_soon_2d: 0, due_today: 0, overdue: 0, report_pending_review: 0, supplement_pending: 0 },
    };
  }

  // Nạp danh sách Lãnh đạo Văn phòng mặc định (fallback khi nhiệm vụ chưa gắn office_leader_id cụ thể)
  const { data: officeLeaders } = await db
    .from('profiles')
    .select('id, role, can_approve_directives')
    .or('role.eq.manager,can_approve_directives.eq.true');
  const defaultLeaderIds = (officeLeaders || []).map((p) => p.id);

  const taskIds = tasks.map((t) => t.id);
  const { data: pendingReports } = await db
    .from('directive_reports')
    .select('directive_task_id')
    .in('directive_task_id', taskIds)
    .eq('review_status', 'pending_review');
  const withPendingReport = new Set((pendingReports || []).map((r) => r.directive_task_id));

  const { data: queuedRows } = await db
    .from('directive_reminders')
    .select('directive_task_id')
    .in('directive_task_id', taskIds)
    .eq('status', 'queued_for_office');
  const alreadyQueued = new Set((queuedRows || []).map((r) => r.directive_task_id));

  const breakdown = { due_soon_2d: 0, due_today: 0, overdue: 0, report_pending_review: 0, supplement_pending: 0 };
  const digest = new Map(); // userId -> [{ task, reminderType }]
  let officeQueueAdded = 0;

  // 3. Phân nhóm từng nhiệm vụ, ghi sổ nhắc và gom theo người nhận
  for (const task of tasks) {
    const reminderType = classifyReminder(task, {
      todayStr,
      warnDateStr,
      rules,
      hasPendingReport: withPendingReport.has(task.id),
    });
    if (!reminderType) continue;
    breakdown[reminderType]++;

    const title = `Nhiệm vụ ${REMINDER_LABELS[reminderType]} [${task.task_code}]`;
    const body = `${task.title}. Cơ quan chủ trì: ${task.lead_agency_name}.${task.due_date ? ` Hạn: ${fmtDate(task.due_date)}.` : ''}`;

    const recipients = new Map(); // userId -> vai trò
    if (task.monitor_specialist_id) recipients.set(task.monitor_specialist_id, 'monitor_specialist');
    const leaderIds = task.office_leader_id ? [task.office_leader_id] : defaultLeaderIds;
    for (const id of leaderIds) if (!recipients.has(id)) recipients.set(id, 'office_leader');
    const agency = task.lead_agency;
    const agencyHasAccount = Boolean(agency?.has_account && agency?.focal_user_id);
    if (agencyHasAccount && reminderType !== 'report_pending_review') recipients.set(agency.focal_user_id, 'agency_focal');

    for (const [uid, role] of recipients) {
      const { error } = await db.from('directive_reminders').insert({
        directive_task_id: task.id,
        reminder_type: reminderType,
        reminder_date: todayStr,
        recipient_user_id: uid,
        recipient_role: role,
        channel: 'in_app',
        needs_manual_office_urge: false,
        title,
        message: body,
        status: 'sent',
      });
      if (error) {
        // 23505: đã nhắc trong ngày
        if (error.code !== '23505') console.warn('[directive_reminders insert]', error.message);
        continue;
      }
      if (!digest.has(uid)) digest.set(uid, []);
      digest.get(uid).push({ task, reminderType, title, body });
    }

    if (!agencyHasAccount && reminderType !== 'report_pending_review' && !alreadyQueued.has(task.id)) {
      const { error } = await db.from('directive_reminders').insert({
        directive_task_id: task.id,
        reminder_type: reminderType,
        reminder_date: todayStr,
        recipient_user_id: null,
        recipient_role: 'agency_no_account',
        channel: 'manual_office_queue',
        needs_manual_office_urge: true,
        title: `Cần đôn đốc trực tiếp ${task.lead_agency_name}`,
        message: `${body} Cơ quan chưa có tài khoản, đề nghị Văn phòng đôn đốc trực tiếp hoặc gửi văn bản.`,
        status: 'queued_for_office',
      });
      if (!error) officeQueueAdded++;
    }
  }

  // 4. Mỗi người một thông báo: một việc thì mở thẳng hồ sơ, nhiều việc thì mở mục Việc cần làm
  let notificationsSent = 0;
  for (const [uid, items] of digest) {
    const single = items.length === 1;
    const counts = Object.keys(REMINDER_LABELS)
      .map((type) => [items.filter((i) => i.reminderType === type).length, REMINDER_LABELS[type]])
      .filter(([n]) => n)
      .map(([n, label]) => `${n} việc ${label}`)
      .join(', ');
    const title = single ? items[0].title : `Nhiệm vụ chỉ đạo: ${counts}`;
    const body = single
      ? items[0].body
      : items.slice(0, 3).map((i) => `${i.task.title} (${REMINDER_LABELS[i.reminderType]})`).join('; ') +
        (items.length > 3 ? `; và ${items.length - 3} việc khác.` : '.');
    const url = single ? `/directives?open=${items[0].task.id}` : '/directives';
    const hasOverdue = items.some((i) => i.reminderType === 'overdue');

    const { error } = await db.from('notifications').insert({
      recipient_id: uid,
      user_id: uid,
      title,
      body,
      message: body,
      type: hasOverdue ? 'task_overdue' : 'task_deadline',
      entity_type: 'directive_task',
      entity_id: items[0].task.id,
      url,
      related_url: url,
      is_read: false,
    });
    if (error) console.warn('[directive notification]', error.message);

    if (typeof sendPushToUser === 'function') {
      try {
        await sendPushToUser(db, uid, {
          title,
          body,
          icon: '/icon-512.png',
          badge: '/favicon.svg',
          url,
          type: 'directive_digest',
        });
      } catch (pushErr) {
        console.warn('[directive push err]', pushErr?.message);
      }
    }
    notificationsSent++;
  }

  // Ghi nhật ký kiểm toán tác vụ giám sát
  await db.from('directive_audit_logs').insert({
    actor_name: 'Hệ thống rà soát tự động',
    actor_role: 'system',
    action_type: 'cron_monitor_run',
    summary: `Rà soát ${tasks.length} nhiệm vụ chỉ đạo (${todayStr}): ${breakdown.overdue} quá hạn, ${breakdown.due_today} hạn hôm nay, ${breakdown.due_soon_2d} sắp hạn, gửi ${notificationsSent} thông báo, ${officeQueueAdded} mục đôn đốc thủ công.`,
    after_data: { todayStr, hhmm, scanned: tasks.length, notificationsSent, officeQueueAdded, breakdown },
  });

  return {
    success: true,
    todayStr,
    hhmm,
    scanned: tasks.length,
    notificationsSent,
    officeQueueAdded,
    breakdown,
  };
}
