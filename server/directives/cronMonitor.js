import { getVietnamDateInfo, addDaysToDateStr } from './security.js';

/**
 * Tác vụ rà soát, nhắc việc & đôn đốc tự động cho phân hệ Nhiệm vụ chỉ đạo (Mục 9).
 * - Chạy định kỳ trên máy chủ (Vercel Cron) kể cả khi người dùng không đăng nhập.
 * - Múi giờ Asia/Ho_Chi_Minh, mặc định 07:30 hằng ngày (có thể cấu hình trong directive_system_settings).
 * - Tự động xác định 6 nhóm:
 *   1. Sắp đến hạn trong 02 ngày (due_soon_2d)
 *   2. Đến hạn hôm nay (due_today)
 *   3. Quá hạn (overdue)
 *   4. Chưa có báo cáo (no_report — khi còn <= 2 ngày hoặc đã quá hạn mà chưa nộp báo cáo nào)
 *   5. Đã gửi báo cáo nhưng chưa được kiểm tra (report_pending_review)
 *   6. Được yêu cầu bổ sung nhưng chưa bổ sung (supplement_pending)
 * - Ngừng nhắc việc đối với nhiệm vụ đã xác nhận hoàn thành (tracking_closed = true) hoặc đã hủy/thay thế.
 * - Chống gửi trùng thông báo bằng unique index theo ngày/loại/người nhận.
 * - Cơ quan chưa có tài khoản -> đưa vào danh sách cần đôn đốc thủ công của Văn phòng.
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
    no_report_remind_days_before: 2,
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
      id, task_code, title, lead_agency_id, lead_agency_name, due_date,
      business_status, tracking_closed, monitor_specialist_id, office_leader_id,
      lead_agency:directive_agencies!directive_tasks_lead_agency_id_fkey(id, name, has_account, focal_user_id)
    `)
    .eq('tracking_closed', false)
    .not('business_status', 'in', '("completed_verified","closed","cancelled","replaced")');

  if (tErr) throw new Error('Lỗi truy vấn nhiệm vụ chỉ đạo: ' + tErr.message);

  const tasks = activeTasks || [];
  if (tasks.length === 0) {
    return {
      success: true,
      todayStr,
      scanned: 0,
      notificationsSent: 0,
      officeQueueAdded: 0,
      breakdown: { due_soon_2d: 0, due_today: 0, overdue: 0, no_report: 0, report_pending_review: 0, supplement_pending: 0 },
    };
  }

  // Nạp danh sách Lãnh đạo Văn phòng mặc định (fallback khi nhiệm vụ chưa gắn office_leader_id cụ thể)
  const { data: officeLeaders } = await db
    .from('profiles')
    .select('id, role, can_approve_directives')
    .or('role.eq.manager,can_approve_directives.eq.true');
  const defaultLeaderIds = (officeLeaders || []).map((p) => p.id);

  // Nạp báo cáo của các nhiệm vụ đang mở
  const taskIds = tasks.map((t) => t.id);
  const { data: allReports } = await db
    .from('directive_reports')
    .select('id, directive_task_id, review_status, created_at')
    .in('directive_task_id', taskIds);

  const reportsByTask = new Map();
  for (const r of allReports || []) {
    if (!reportsByTask.has(r.directive_task_id)) reportsByTask.set(r.directive_task_id, []);
    reportsByTask.get(r.directive_task_id).push(r);
  }

  const breakdown = {
    due_soon_2d: 0,
    due_today: 0,
    overdue: 0,
    no_report: 0,
    report_pending_review: 0,
    supplement_pending: 0,
  };

  let notificationsSent = 0;
  let officeQueueAdded = 0;

  async function dispatchReminder({ task, reminderType, title, body }) {
    const recipients = new Map(); // userId -> role label

    if (task.monitor_specialist_id) {
      recipients.set(task.monitor_specialist_id, 'monitor_specialist');
    }
    if (task.office_leader_id) {
      recipients.set(task.office_leader_id, 'office_leader');
    } else {
      for (const lid of defaultLeaderIds) {
        if (!recipients.has(lid)) recipients.set(lid, 'office_leader');
      }
    }

    const agency = task.lead_agency;
    const agencyHasAccount = Boolean(agency?.has_account && agency?.focal_user_id);
    if (agencyHasAccount) {
      recipients.set(agency.focal_user_id, 'agency_focal');
    }

    const targetUrl = `/directives?open=${task.id}`;

    // Gửi cho từng user nội bộ / đầu mối cơ quan có tài khoản (chống trùng qua unique index)
    for (const [uid, roleLabel] of recipients.entries()) {
      const { error: remErr } = await db.from('directive_reminders').insert({
        directive_task_id: task.id,
        reminder_type: reminderType,
        reminder_date: todayStr,
        recipient_user_id: uid,
        recipient_role: roleLabel,
        channel: 'in_app',
        needs_manual_office_urge: false,
        title,
        message: body,
        status: 'sent',
      });

      // Nếu vi phạm unique index (23505) => đã gửi trong ngày hôm nay -> bỏ qua chống trùng!
      if (remErr) {
        if (remErr.code === '23505') continue;
        console.warn('[directive_reminders insert]', remErr.message);
        continue;
      }

      // Tạo thông báo vào bảng notifications chung của Web App
      await db.from('notifications').insert({
        recipient_id: uid,
        user_id: uid,
        title,
        body,
        message: body,
        type: reminderType === 'overdue' ? 'task_overdue' : 'task_deadline',
        entity_type: 'directive_task',
        entity_id: task.id,
        url: targetUrl,
        related_url: targetUrl,
        is_read: false,
      });

      if (typeof sendPushToUser === 'function') {
        try {
          await sendPushToUser(db, uid, {
            title,
            body,
            icon: '/icon-512.png',
            badge: '/favicon.svg',
            url: targetUrl,
            type: `directive_${reminderType}`,
          });
        } catch (pushErr) {
          console.warn('[directive push err]', pushErr?.message);
        }
      }
      notificationsSent++;
    }

    // Nếu cơ quan thực hiện KHÔNG có tài khoản -> đưa vào danh sách cần đôn đốc thủ công để Văn phòng xử lý
    if (!agencyHasAccount && ['due_soon_2d', 'due_today', 'overdue', 'no_report', 'supplement_pending'].includes(reminderType)) {
      const { error: qErr } = await db.from('directive_reminders').insert({
        directive_task_id: task.id,
        reminder_type: reminderType,
        reminder_date: todayStr,
        recipient_user_id: null,
        recipient_role: 'agency_no_account',
        channel: 'manual_office_queue',
        needs_manual_office_urge: true,
        title: `[Đôn đốc thủ công] ${task.lead_agency_name}: ${title}`,
        message: `${body} (Cơ quan "${task.lead_agency_name}" chưa có tài khoản trên hệ thống — đề nghị Văn phòng đôn đốc trực tiếp/gửi văn bản).`,
        status: 'queued_for_office',
      });
      if (!qErr) officeQueueAdded++;
    }
  }

  // 3. Đánh giá 6 điều kiện nhắc việc trên từng nhiệm vụ chỉ đạo đang mở
  for (const task of tasks) {
    const taskReports = reportsByTask.get(task.id) || [];
    const due = task.due_date;

    // 3.1 Quá hạn
    if (due && due < todayStr) {
      breakdown.overdue++;
      await dispatchReminder({
        task,
        reminderType: 'overdue',
        title: `⚠️ Nhiệm vụ chỉ đạo quá hạn [${task.task_code}]`,
        body: `[${task.task_code}] ${task.title} — Cơ quan chủ trì: ${task.lead_agency_name}. Hạn hoàn thành: ${due} (đã quá hạn).`,
      });
    }
    // 3.2 Đến hạn hôm nay
    else if (due && due === todayStr) {
      breakdown.due_today++;
      await dispatchReminder({
        task,
        reminderType: 'due_today',
        title: `⏰ Nhiệm vụ chỉ đạo đến hạn hôm nay [${task.task_code}]`,
        body: `[${task.task_code}] ${task.title} — Cơ quan chủ trì: ${task.lead_agency_name}. Hạn hoàn thành: hôm nay (${due}).`,
      });
    }
    // 3.3 Sắp đến hạn trong 02 ngày
    else if (due && due > todayStr && due <= warnDateStr) {
      breakdown.due_soon_2d++;
      await dispatchReminder({
        task,
        reminderType: 'due_soon_2d',
        title: `📌 Nhiệm vụ chỉ đạo sắp đến hạn (${warnDays} ngày) [${task.task_code}]`,
        body: `[${task.task_code}] ${task.title} — Cơ quan chủ trì: ${task.lead_agency_name}. Hạn hoàn thành: ${due}.`,
      });
    }

    // 3.4 Chưa có báo cáo (khi đã đến ngưỡng 2 ngày trước hạn hoặc quá hạn mà chưa có báo cáo nào)
    if (taskReports.length === 0 && due && due <= warnDateStr) {
      breakdown.no_report++;
      await dispatchReminder({
        task,
        reminderType: 'no_report',
        title: `📄 Nhiệm vụ chỉ đạo chưa có báo cáo [${task.task_code}]`,
        body: `[${task.task_code}] ${task.title} (${task.lead_agency_name}) chưa ghi nhận báo cáo kết quả thực hiện (hạn: ${due}).`,
      });
    }

    // 3.5 Đã gửi báo cáo nhưng chưa được kiểm tra
    const hasPendingReview =
      task.business_status === 'reported_pending_review' ||
      taskReports.some((r) => r.review_status === 'pending_review');
    if (hasPendingReview) {
      breakdown.report_pending_review++;
      await dispatchReminder({
        task,
        reminderType: 'report_pending_review',
        title: `🔎 Báo cáo kết quả chờ kiểm tra [${task.task_code}]`,
        body: `[${task.task_code}] ${task.title} (${task.lead_agency_name}) đã gửi báo cáo, cần Văn phòng kiểm tra đối chiếu và tham mưu xác nhận.`,
      });
    }

    // 3.6 Được yêu cầu bổ sung nhưng chưa bổ sung
    if (task.business_status === 'needs_supplement') {
      breakdown.supplement_pending++;
      await dispatchReminder({
        task,
        reminderType: 'supplement_pending',
        title: `🔁 Nhiệm vụ cần bổ sung hồ sơ/minh chứng [${task.task_code}]`,
        body: `[${task.task_code}] ${task.title} (${task.lead_agency_name}) đang ở trạng thái yêu cầu bổ sung, cần tiếp tục theo dõi đôn đốc.`,
      });
    }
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
