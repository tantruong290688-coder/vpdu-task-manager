import { syncGoogleDriveSourceFolder } from './gdriveSync.js';
import { analyzeDirectiveDocument } from './documentAnalyzer.js';
import { importStagedClaudeResults } from './analysisStore.js';

// Văn bản ở trạng thái "đang phân tích" quá thời gian này nghĩa là lượt trước đã bị ngắt giữa chừng
const STUCK_AFTER_MS = 15 * 60 * 1000;
// Không bắt đầu văn bản mới khi lượt chạy đã quá thời gian này, tránh bị máy chủ ngắt giữa chừng
const START_BUDGET_MS = 110 * 1000;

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

/** Đưa các văn bản bị dừng giữa chừng trở lại hàng chờ để được phân tích lại. */
export async function requeueStuckDocuments(db, now = Date.now()) {
  const { data, error } = await db
    .from('directive_documents')
    .update({ ai_status: 'pending', ai_error: 'Lượt phân tích trước bị ngắt giữa chừng, đã đưa lại vào hàng chờ.' })
    .eq('ai_status', 'processing')
    .lt('updated_at', new Date(now - STUCK_AFTER_MS).toISOString())
    .select('id');
  if (error) console.error('[requeueStuckDocuments]', error.message);
  return (data || []).length;
}

/**
 * QUY TRÌNH KHI BẤM ĐỒNG BỘ (hoặc theo lịch hằng ngày):
 *  1. Quét thư mục Google Drive nguồn, thêm tệp mới.
 *  2. Nhận kết quả Claude đã phân tích sẵn.
 *  3. Gemini phân tích các văn bản còn lại (nếu đang bật tự động phân tích).
 * Mọi kết quả đều vào mục "Cần Văn phòng xác nhận"; không tự tạo nhiệm vụ, không tự ghi hoàn thành.
 */
export async function runDriveAutoPipeline({ auth, payload = {} }) {
  const { db, profile } = auth;
  const startedAt = Date.now();

  // Kết quả Claude không phụ thuộc Drive: vẫn nhận kể cả khi quét Drive gặp lỗi
  const claude = await importStagedClaudeResults({ db, profile: profile || null });
  const claudePart =
    claude.imported > 0 ? `nhận ${claude.proposals} đề xuất từ ${claude.imported} văn bản Claude đã phân tích` : null;

  let syncResult;
  try {
    syncResult = await syncGoogleDriveSourceFolder({ auth, payload });
  } catch (err) {
    if (claude.imported === 0) throw err;
    return {
      configured: true,
      synced: 0,
      claudeImported: claude.imported,
      analyzed: 0,
      proposalsPending: claude.proposals,
      errors: [err?.message || 'lỗi quét Google Drive'],
      message: `Đã ${claudePart}, chờ Văn phòng xác nhận. Chưa quét được Google Drive: ${err?.message || 'lỗi kết nối'}.`,
    };
  }

  const base = {
    ...syncResult,
    claudeImported: claude.imported,
    claudeFailed: claude.failed,
    analyzed: 0,
    analyzeFailed: 0,
    proposalsPending: claude.proposals,
    autoAnalyze: false,
    errors: claude.errors.slice(0, 5),
  };

  if (!syncResult?.configured) {
    return claudePart ? { ...base, configured: true, message: `Đã ${claudePart}, chờ Văn phòng xác nhận.` } : base;
  }

  const { data: settingRow } = await db
    .from('directive_system_settings')
    .select('value')
    .eq('key', 'gdrive_source')
    .maybeSingle();
  const cfg = settingRow?.value || {};
  const autoAnalyze = payload.forceAutoAnalyze === true || cfg.auto_analyze_non_secret !== false;

  if (!autoAnalyze) {
    const { count: waiting } = await db
      .from('directive_documents')
      .select('id', { count: 'exact', head: true })
      .eq('source_type', 'gdrive')
      .eq('ai_status', 'pending')
      .eq('is_deleted', false);
    const parts = [syncResult.message];
    if (claudePart) parts.push(`Đã ${claudePart}, chờ Văn phòng xác nhận.`);
    if (waiting > 0) parts.push(`Còn ${waiting} văn bản chờ Claude đọc.`);
    return { ...base, remainingPending: waiting || 0, message: parts.join(' ') };
  }

  await requeueStuckDocuments(db);

  const maxAnalyze = Math.max(1, Math.min(10, Number(payload.maxAutoAnalyze) || 6));
  const { data: pendingDocs } = await db
    .from('directive_documents')
    .select('id, title, security_level')
    .eq('source_type', 'gdrive')
    .eq('ai_status', 'pending')
    .eq('is_deleted', false)
    // Văn bản đã có kết quả Claude thì để lượt sau nhận, không cho Gemini ghi đè
    .or('ai_model.is.null,ai_model.not.ilike.claude%')
    .not('security_level', 'in', '("mat","toi_mat","tuyet_mat")')
    .order('created_at', { ascending: true })
    .limit(maxAnalyze);

  let analyzed = 0;
  let analyzeFailed = 0;
  let blocked = 0;
  let geminiProposals = 0;
  const errors = [...claude.errors];

  for (const doc of pendingDocs || []) {
    if (Date.now() - startedAt > START_BUDGET_MS) break;
    try {
      const res = await analyzeDirectiveDocument({
        auth,
        payload: { documentId: doc.id, allowAiProcessing: true },
      });
      if (res?.blocked) blocked++;
      else {
        analyzed++;
        geminiProposals += res?.proposals?.length || 0;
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
    .eq('ai_status', 'pending')
    .eq('is_deleted', false);

  const summaryParts = [];
  if (syncResult.synced > 0) summaryParts.push(`thêm ${syncResult.synced} tệp mới`);
  if (claudePart) summaryParts.push(claudePart);
  if (analyzed > 0) summaryParts.push(`Gemini phân tích ${analyzed} văn bản, ${geminiProposals} đề xuất`);
  if (analyzeFailed + claude.failed > 0) summaryParts.push(`${analyzeFailed + claude.failed} văn bản lỗi`);
  if (remaining > 0) summaryParts.push(`còn ${remaining} văn bản xử lý lượt sau`);
  const proposalsPending = claude.proposals + geminiProposals;

  return {
    ...base,
    autoAnalyze: true,
    analyzed,
    analyzeFailed,
    analyzeBlocked: blocked,
    proposalsPending,
    remainingPending: remaining || 0,
    errors: errors.slice(0, 5),
    message:
      summaryParts.length > 0
        ? `Đồng bộ xong: ${summaryParts.join(', ')}.${proposalsPending > 0 ? ' Đề nghị xác nhận tại thẻ Thư mục văn bản.' : ''}`
        : 'Thư mục Google Drive đã được đồng bộ mới nhất, không có thay đổi.',
  };
}
