import { syncGoogleDriveSourceFolder } from './gdriveSync.js';
import { analyzeDirectiveDocument } from './documentAnalyzer.js';

/**
 * Ngữ cảnh "hệ thống" dùng cho tác vụ chạy nền (Vercel Cron) — không gắn với người dùng cụ thể.
 */
export function buildSystemAuthContext(db) {
  return {
    user: null,
    profile: null,
    db,
    isSystem: true,
    isAdmin: false,
    isManager: false,
    isViewer: false,
    isAgency: false,
    canManageDirectives: true,
    canApproveDirectives: false,
  };
}

/**
 * Tự động áp dụng đề xuất AI cho 1 văn bản đã phân tích:
 * - Văn bản giao nhiệm vụ mới (`create_task`): tự động đưa vào Sổ theo dõi.
 * - Văn bản sản phẩm / kế hoạch đã xây dựng (`attach_report` / `attach_evidence`):
 *   tự động gắn tệp minh chứng và (nếu `autoCompleteOnOutput` bật và độ tin cậy >= 0.7)
 *   TỰ ĐỘNG CẬP NHẬT HOÀN THÀNH XONG (100%, closed) để Văn phòng không phải thao tác nhiều bước.
 * - Gia hạn (`extend_deadline`): tự cập nhật thời hạn mới và lưu vết.
 * - Đề xuất độ tin cậy thấp (< 0.7) hoặc cần xem xét mở lại (`reopen_review`): giữ ở hàng đợi chờ Văn phòng kiểm tra.
 */
export async function autoApplyDocumentProposals({
  db,
  documentId,
  proposals = [],
  autoCompleteOnOutput = true,
  actorProfile = null,
}) {
  const stats = {
    tasksCreated: 0,
    tasksAutoCompleted: 0,
    tasksUpdated: 0,
    keptPending: 0,
    completedTaskCodes: [],
  };

  if (!documentId || !Array.isArray(proposals) || proposals.length === 0) {
    return stats;
  }

  const { data: doc } = await db
    .from('directive_documents')
    .select('id, doc_code, title, issued_date, issuing_authority, file_name, file_size, mime_type, storage_bucket, storage_path, storage_url, content_sha256, security_level')
    .eq('id', documentId)
    .maybeSingle();

  if (!doc) return stats;

  const nowIso = new Date().toISOString();
  const actorId = actorProfile?.id || null;
  const actorName = actorProfile?.full_name || actorProfile?.email || 'Hệ thống AI tự động';
  let anyApplied = false;

  for (const prop of proposals) {
    if (prop.status && prop.status !== 'pending') continue;
    const pType = prop.proposal_type;
    const pData = prop.proposed_data && typeof prop.proposed_data === 'object' ? prop.proposed_data : {};
    const confidence = prop.confidence == null ? 0.85 : Number(prop.confidence);

    // 1. Văn bản chỉ mang tính thông tin -> tự đóng đề xuất
    if (pType === 'informational') {
      await db
        .from('directive_ai_proposals')
        .update({ status: 'applied', reviewed_by: actorId, reviewed_at: nowIso, review_note: 'Văn bản thông tin' })
        .eq('id', prop.id);
      anyApplied = true;
      continue;
    }

    // 2. Tạo nhiệm vụ chỉ đạo mới vào Sổ theo dõi
    if (pType === 'create_task') {
      const missingLead = !String(pData.lead_agency_name || '').trim() || /chưa xác định/i.test(String(pData.lead_agency_name || ''));
      const missingDue = !pData.due_date;
      const clarifyParts = [];
      if (missingLead) clarifyParts.push('chưa rõ cơ quan tham mưu');
      if (missingDue) clarifyParts.push('chưa rõ thời hạn');
      const clarifyNote = clarifyParts.length > 0
        ? `[Cần bổ sung: ${clarifyParts.join(', ')}] ${pData.clarification_note || 'Đề nghị Văn phòng xem xét, bổ sung.'}`
        : null;

      const { data: created, error: createErr } = await db
        .from('directive_tasks')
        .insert({
          task_code: '',
          title: pData.title || doc.title || 'Nhiệm vụ tham mưu từ văn bản nguồn',
          content: pData.content || pData.title || doc.title || '',
          issuing_body: pData.issuing_body || 'Ban Thường vụ Đảng ủy',
          source_document_id: doc.id,
          source_doc_number: doc.doc_code || null,
          source_doc_date: doc.issued_date || null,
          source_citation: prop.citation_quote || null,
          source_page_section: prop.citation_location || null,
          lead_agency_id: pData.lead_agency_id || null,
          lead_agency_name: missingLead ? 'Chưa xác định cơ quan tham mưu' : pData.lead_agency_name,
          coordinating_agency_names: Array.isArray(pData.coordinating_agency_names) ? pData.coordinating_agency_names : [],
          supervising_leader_name: pData.supervising_leader_name || null,
          assigned_date: doc.issued_date || nowIso.slice(0, 10),
          due_date: pData.due_date || null,
          required_product: pData.required_product || null,
          required_indicators: Array.isArray(pData.required_indicators) ? pData.required_indicators : [],
          progress: 0,
          business_status: 'assigned',
          followup_notes: clarifyNote,
          created_by: actorId,
        })
        .select('id, task_code')
        .single();

      if (!createErr && created) {
        await db
          .from('directive_ai_proposals')
          .update({
            status: 'applied',
            target_directive_task_id: created.id,
            reviewed_by: actorId,
            reviewed_at: nowIso,
            review_note: 'Tự động cập nhật vào Sổ theo dõi từ thư mục văn bản',
          })
          .eq('id', prop.id);
        stats.tasksCreated++;
        anyApplied = true;
      } else {
        stats.keptPending++;
      }
      continue;
    }

    // 3. Văn bản sản phẩm / kế hoạch đã xây dựng -> liên kết minh chứng & TỰ ĐỘNG HOÀN THÀNH XONG
    if ((pType === 'attach_report' || pType === 'attach_evidence') && prop.target_directive_task_id) {
      const { data: targetTask } = await db
        .from('directive_tasks')
        .select('id, task_code, title, lead_agency_name, monitor_specialist_id, office_leader_id, tracking_closed')
        .eq('id', prop.target_directive_task_id)
        .maybeSingle();

      if (!targetTask || targetTask.tracking_closed) {
        stats.keptPending++;
        continue;
      }

      // Độ tin cậy thấp -> giữ chờ Văn phòng xác nhận để tránh chốt nhầm
      if (confidence < 0.7) {
        stats.keptPending++;
        continue;
      }

      const summaryText =
        pData.report_summary ||
        `Đã xây dựng văn bản: ${doc.doc_code ? `[${doc.doc_code}] ` : ''}${doc.title}`;

      // Lưu bản ghi báo cáo/sản phẩm
      const { data: createdReport } = await db
        .from('directive_reports')
        .insert({
          directive_task_id: targetTask.id,
          document_id: doc.id,
          agency_name: pData.lead_agency_name || targetTask.lead_agency_name || null,
          report_number: doc.doc_code || null,
          report_date: doc.issued_date || nowIso.slice(0, 10),
          summary: summaryText,
          reported_progress: autoCompleteOnOutput && pData.is_final_product !== false ? 100 : 80,
          ai_assessment: autoCompleteOnOutput && pData.is_final_product !== false ? 'meets_requirements' : 'partially_meets',
          ai_compared_at: nowIso,
          review_status: autoCompleteOnOutput && pData.is_final_product !== false ? 'approved' : 'pending_review',
          reviewer_notes: `Tự động đối chiếu khớp văn bản "${doc.title}" trong thư mục nguồn (độ tin cậy ${Math.round(confidence * 100)}%).`,
          reviewed_at: autoCompleteOnOutput && pData.is_final_product !== false ? nowIso : null,
          submitted_by: actorId,
        })
        .select('id')
        .single();

      // Liên kết tệp minh chứng vào nhiệm vụ
      await db.from('directive_evidences').insert({
        directive_task_id: targetTask.id,
        report_id: createdReport?.id || null,
        document_id: doc.id,
        title: doc.title || doc.file_name || 'Văn bản sản phẩm hoàn thành',
        description: prop.citation_quote || summaryText,
        file_name: doc.file_name || null,
        file_size: doc.file_size || null,
        mime_type: doc.mime_type || null,
        storage_bucket: doc.storage_bucket || null,
        storage_path: doc.storage_path || null,
        storage_url: doc.storage_url || null,
        content_sha256: doc.content_sha256 || null,
        security_level: doc.security_level || 'noi_bo',
        verification_status: autoCompleteOnOutput && pData.is_final_product !== false ? 'verified' : 'pending',
        verified_at: autoCompleteOnOutput && pData.is_final_product !== false ? nowIso : null,
        uploaded_by: actorId,
      });

      const shouldAutoComplete = autoCompleteOnOutput && pData.is_final_product !== false;
      const doneTimestamp = doc.issued_date ? `${doc.issued_date}T10:00:00+07:00` : nowIso;

      if (shouldAutoComplete) {
        await db
          .from('directive_tasks')
          .update({
            business_status: 'completed_verified',
            tracking_closed: true,
            progress: 100,
            latest_result_summary: summaryText,
            appraisal_opinion: `Tự động hoàn thành khi tiếp nhận văn bản "${doc.doc_code ? `[${doc.doc_code}] ` : ''}${doc.title}" trong thư mục nguồn.`,
            completed_at: doneTimestamp,
            verified_at: nowIso,
            closed_at: nowIso,
          })
          .eq('id', targetTask.id);

        await db.from('directive_audit_logs').insert({
          directive_task_id: targetTask.id,
          document_id: doc.id,
          actor_id: actorId,
          actor_name: actorName,
          actor_role: actorProfile?.role || 'system',
          action_type: 'auto_complete_from_document',
          summary: `Tự động hoàn thành [${targetTask.task_code}] từ văn bản "${doc.doc_code ? `[${doc.doc_code}] ` : ''}${doc.title}" (độ tin cậy ${Math.round(confidence * 100)}%)`,
          after_data: { document_id: doc.id, doc_code: doc.doc_code, confidence },
        });

        // Thông báo gọn tới chuyên viên theo dõi & lãnh đạo Văn phòng
        const notifyIds = [...new Set([targetTask.monitor_specialist_id, targetTask.office_leader_id].filter((id) => id && id !== actorId))];
        for (const uid of notifyIds) {
          await db.from('notifications').insert({
            recipient_id: uid,
            user_id: uid,
            title: `✅ Tự động hoàn thành [${targetTask.task_code}]`,
            body: `Đã nhận văn bản "${doc.doc_code ? `[${doc.doc_code}] ` : ''}${doc.title}" trong thư mục nguồn — nhiệm vụ đã tự cập nhật Hoàn thành.`,
            message: `Đã nhận văn bản "${doc.doc_code ? `[${doc.doc_code}] ` : ''}${doc.title}" trong thư mục nguồn — nhiệm vụ đã tự cập nhật Hoàn thành.`,
            type: 'task_updated',
            entity_type: 'directive_task',
            entity_id: targetTask.id,
            url: `/directives?open=${targetTask.id}`,
            related_url: `/directives?open=${targetTask.id}`,
            is_read: false,
          });
        }

        stats.tasksAutoCompleted++;
        stats.completedTaskCodes.push(targetTask.task_code);
      } else {
        await db
          .from('directive_tasks')
          .update({
            business_status: 'reported_pending_review',
            latest_result_summary: summaryText,
          })
          .eq('id', targetTask.id);
        stats.tasksUpdated++;
      }

      await db
        .from('directive_ai_proposals')
        .update({
          status: 'applied',
          reviewed_by: actorId,
          reviewed_at: nowIso,
          review_note: shouldAutoComplete ? 'Tự động liên kết văn bản & hoàn thành nhiệm vụ' : 'Tự động gắn báo cáo chờ kiểm tra',
        })
        .eq('id', prop.id);
      anyApplied = true;
      continue;
    }

    // 4. Gia hạn thời hạn
    if (pType === 'extend_deadline' && prop.target_directive_task_id && pData.due_date && confidence >= 0.75) {
      await db
        .from('directive_tasks')
        .update({
          due_date: pData.due_date,
          followup_notes: `[Tự động gia hạn theo VB ${doc.doc_code || doc.title}] Hạn mới: ${pData.due_date}`,
        })
        .eq('id', prop.target_directive_task_id);
      await db
        .from('directive_ai_proposals')
        .update({ status: 'applied', reviewed_by: actorId, reviewed_at: nowIso, review_note: 'Tự động cập nhật gia hạn' })
        .eq('id', prop.id);
      stats.tasksUpdated++;
      anyApplied = true;
      continue;
    }

    stats.keptPending++;
  }

  if (anyApplied) {
    await db.from('directive_documents').update({ ai_status: 'confirmed' }).eq('id', doc.id);
  }

  return stats;
}

/**
 * QUY TRÌNH TỰ ĐỘNG 1 CHẠM:
 *  1. Quét thư mục Google Drive nguồn (kể cả thư mục con).
 *  2. AI tự phân loại văn bản:
 *     - Văn bản giao nhiệm vụ -> tự thêm vào Sổ theo dõi.
 *     - Văn bản kế hoạch / báo cáo đã xây dựng xong -> tự gắn tệp và TỰ ĐỘNG CẬP NHẬT HOÀN THÀNH XONG!
 */
export async function runDriveAutoPipeline({ auth, payload = {} }) {
  const { db, profile } = auth;

  const syncResult = await syncGoogleDriveSourceFolder({ auth, payload });
  if (!syncResult?.configured) {
    return {
      ...syncResult,
      analyzed: 0,
      analyzeFailed: 0,
      tasksCreated: 0,
      tasksAutoCompleted: 0,
      completedTaskCodes: [],
      autoAnalyze: false,
    };
  }

  const { data: settingRow } = await db
    .from('directive_system_settings')
    .select('value')
    .eq('key', 'gdrive_source')
    .maybeSingle();
  const cfg = settingRow?.value || {};
  // Mặc định cho phép tự phân tích khi bấm đồng bộ thủ công nếu người dùng truyền autoAnalyze=true hoặc đã bật trong cấu hình
  const autoAnalyze = payload.forceAutoAnalyze === true || cfg.auto_analyze_non_secret !== false;
  const autoCompleteOnOutput = cfg.auto_complete_on_output !== false;

  if (!autoAnalyze) {
    return {
      ...syncResult,
      autoAnalyze: false,
      analyzed: 0,
      analyzeFailed: 0,
      tasksCreated: 0,
      tasksAutoCompleted: 0,
      completedTaskCodes: [],
      message: `${syncResult.message} (Đang tắt tự động phân tích AI trong Cài đặt Drive).`,
    };
  }

  const maxAnalyze = Math.max(1, Math.min(10, Number(payload.maxAutoAnalyze) || 6));

  const { data: pendingDocs } = await db
    .from('directive_documents')
    .select('id, title, security_level')
    .eq('source_type', 'gdrive')
    .eq('ai_status', 'pending')
    .not('security_level', 'in', '("mat","toi_mat","tuyet_mat")')
    .order('created_at', { ascending: true })
    .limit(maxAnalyze);

  let analyzed = 0;
  let analyzeFailed = 0;
  let blocked = 0;
  let tasksCreated = 0;
  let tasksAutoCompleted = 0;
  let keptPending = 0;
  const completedTaskCodes = [];
  const errors = [];

  for (const doc of pendingDocs || []) {
    try {
      const res = await analyzeDirectiveDocument({
        auth,
        payload: { documentId: doc.id, allowAiProcessing: true },
      });
      if (res?.blocked) {
        blocked++;
      } else {
        analyzed++;
        const applied = await autoApplyDocumentProposals({
          db,
          documentId: doc.id,
          proposals: res?.proposals || [],
          autoCompleteOnOutput,
          actorProfile: profile || null,
        });
        tasksCreated += applied.tasksCreated;
        tasksAutoCompleted += applied.tasksAutoCompleted;
        keptPending += applied.keptPending;
        completedTaskCodes.push(...applied.completedTaskCodes);
      }
    } catch (err) {
      analyzeFailed++;
      errors.push(`${doc.title}: ${err?.message || 'lỗi AI'}`);
    }
  }

  const { count: remaining } = await db
    .from('directive_documents')
    .select('id', { count: 'exact', head: true })
    .eq('source_type', 'gdrive')
    .eq('ai_status', 'pending');

  const summaryParts = [];
  if (syncResult.synced > 0) summaryParts.push(`thêm ${syncResult.synced} tệp mới`);
  if (tasksCreated > 0) summaryParts.push(`tạo ${tasksCreated} nhiệm vụ mới`);
  if (tasksAutoCompleted > 0) summaryParts.push(`tự động hoàn thành ${tasksAutoCompleted} nhiệm vụ (${completedTaskCodes.join(', ')})`);
  if (keptPending > 0) summaryParts.push(`${keptPending} mục cần kiểm tra`);
  if (remaining > 0) summaryParts.push(`còn ${remaining} tệp xử lý lượt sau`);

  return {
    ...syncResult,
    autoAnalyze: true,
    analyzed,
    analyzeFailed,
    analyzeBlocked: blocked,
    tasksCreated,
    tasksAutoCompleted,
    completedTaskCodes,
    keptPending,
    remainingPending: remaining || 0,
    errors: errors.slice(0, 5),
    message:
      summaryParts.length > 0
        ? `Đồng bộ Drive xong: ${summaryParts.join(', ')}.`
        : 'Thư mục Google Drive đã được đồng bộ mới nhất, không có thay đổi.',
  };
}
