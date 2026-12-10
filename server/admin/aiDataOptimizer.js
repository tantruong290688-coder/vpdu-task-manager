import { callGemini, parseAiJson } from '../directives/geminiClient.js';
import { getAdminStorageOverview } from './storageManager.js';

function tokenizeTitle(str = '') {
  return new Set(
    String(str || '')
      .toLowerCase()
      .normalize('NFC')
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3)
  );
}

function jaccardSimilarity(setA, setB) {
  if (setA.size === 0 || setB.size === 0) return 0;
  let inter = 0;
  for (const w of setA) if (setB.has(w)) inter++;
  return inter / (setA.size + setB.size - inter);
}

/**
 * AI Quản lý & Tối ưu dữ liệu văn bản, lưu trữ (Mục V)
 * - Chỉ phân tích, phát hiện và đề xuất; TUYỆT ĐỐI KHÔNG tự xóa văn bản/minh chứng hay xác nhận hoàn thành.
 * - KHÔNG gửi nội dung văn bản mật hoặc văn bản chưa cho phép xử lý AI ra bên ngoài.
 */
export async function runAdminAiDataAudit({ auth, includeAiNarrative = true }) {
  const { db, profile } = auth;

  const [docsRes, tasksRes, storageOverview] = await Promise.all([
    db
      .from('directive_documents')
      .select('id, doc_code, title, category, doc_role, issuing_authority, issued_date, file_name, file_size, source_type, content_sha256, security_level, allow_ai_processing, doc_classification, ai_status, is_deleted, storage_status, created_at')
      .order('created_at', { ascending: false }),
    db
      .from('directive_tasks')
      .select('id, task_code, source_document_id, business_status, tracking_closed'),
    getAdminStorageOverview({ db, forceReconcile: false, profile }),
  ]);

  const docs = docsRes.data || [];
  const tasks = tasksRes.data || [];

  const activeDocs = docs.filter((d) => !d.is_deleted && d.storage_status !== 'trashed');

  // 1. Phát hiện trùng lặp tuyệt đối theo SHA-256 (tải lên nhiều lần)
  const shaMap = new Map();
  for (const d of activeDocs) {
    if (!d.content_sha256) continue;
    if (!shaMap.has(d.content_sha256)) shaMap.set(d.content_sha256, []);
    shaMap.get(d.content_sha256).push(d);
  }
  const exactDuplicates = [];
  for (const [sha, arr] of shaMap.entries()) {
    if (arr.length > 1) {
      exactDuplicates.push({
        sha256: sha,
        count: arr.length,
        reclaimableBytes: arr.slice(1).reduce((s, x) => s + Number(x.file_size || 0), 0),
        documents: arr.map((x) => ({ id: x.id, doc_code: x.doc_code, title: x.title, file_size: x.file_size, created_at: x.created_at })),
      });
    }
  }

  // 2. Phát hiện văn bản tương đồng nội dung / sửa đổi / thay thế
  const similarPairs = [];
  const tokenCache = activeDocs.map((d) => ({ doc: d, tokens: tokenizeTitle(`${d.doc_code || ''} ${d.title || ''}`) }));
  for (let i = 0; i < tokenCache.length; i++) {
    for (let j = i + 1; j < tokenCache.length; j++) {
      const a = tokenCache[i];
      const b = tokenCache[j];
      if (a.doc.content_sha256 && a.doc.content_sha256 === b.doc.content_sha256) continue;
      const sim = jaccardSimilarity(a.tokens, b.tokens);
      const sameCode = a.doc.doc_code && b.doc.doc_code && a.doc.doc_code.trim().toLowerCase() === b.doc.doc_code.trim().toLowerCase();
      if (sameCode || sim >= 0.55) {
        similarPairs.push({
          similarity: sameCode ? 1 : Number(sim.toFixed(2)),
          reason: sameCode ? 'Trùng số, ký hiệu văn bản' : 'Trích yếu nội dung tương đồng cao',
          docA: { id: a.doc.id, doc_code: a.doc.doc_code, title: a.doc.title, issued_date: a.doc.issued_date },
          docB: { id: b.doc.id, doc_code: b.doc.doc_code, title: b.doc.title, issued_date: b.doc.issued_date },
        });
      }
    }
  }

  const replacementCandidates = activeDocs
    .filter((d) => ['amendment', 'extension', 'cancel_or_replace'].includes(d.doc_classification))
    .map((d) => ({
      id: d.id,
      doc_code: d.doc_code,
      title: d.title,
      doc_classification: d.doc_classification,
      issued_date: d.issued_date,
    }));

  // 3. Phát hiện văn bản đã hoàn thành 100% nhiệm vụ -> đề xuất chuyển sang Lưu trữ (ngừng phân tích định kỳ)
  const tasksByDoc = new Map();
  for (const t of tasks) {
    if (!t.source_document_id) continue;
    if (!tasksByDoc.has(t.source_document_id)) tasksByDoc.set(t.source_document_id, []);
    tasksByDoc.get(t.source_document_id).push(t);
  }
  const archiveCandidates = activeDocs
    .filter((d) => {
      if (d.storage_status === 'archived') return false;
      const list = tasksByDoc.get(d.id) || [];
      return list.length > 0 && list.every((t) => t.tracking_closed || ['completed_verified', 'closed'].includes(t.business_status));
    })
    .map((d) => ({
      id: d.id,
      doc_code: d.doc_code,
      title: d.title,
      tasksCount: (tasksByDoc.get(d.id) || []).length,
    }));

  // 4. Phát hiện bất thường lưu trữ
  const anomalies = [];
  if (storageOverview.orphanFiles.length > 0) {
    anomalies.push({
      severity: 'medium',
      type: 'orphan_files',
      message: `Phát hiện ${storageOverview.orphanFiles.length} tệp trên kho lưu trữ không còn liên kết dữ liệu (${storageOverview.breakdown.orphanBytes} bytes).`,
    });
  }
  const failedAiDocs = activeDocs.filter((d) => d.ai_status === 'failed');
  if (failedAiDocs.length > 0) {
    anomalies.push({
      severity: 'medium',
      type: 'ai_failed',
      message: `Có ${failedAiDocs.length} văn bản bị lỗi phân tích AI cần kiểm tra hoặc yêu cầu phân tích lại.`,
    });
  }
  const largeDocs = activeDocs.filter((d) => Number(d.file_size || 0) > 10 * 1024 * 1024);
  if (largeDocs.length > 0) {
    anomalies.push({
      severity: 'low',
      type: 'oversized_docs',
      message: `Có ${largeDocs.length} tệp văn bản dung lượng lớn hơn 10MB (nên kiểm tra nén PDF scan).`,
    });
  }
  if (storageOverview.alertState?.level === 'high' || storageOverview.alertState?.level === 'critical') {
    anomalies.push({
      severity: 'high',
      type: 'high_storage_usage',
      message: `Dung lượng lưu trữ đạt ${storageOverview.usedPercent}% (${storageOverview.alertState.label}).`,
    });
  }

  const deterministicSummary = {
    totalActiveDocs: activeDocs.length,
    inTrashCount: docs.filter((d) => d.is_deleted).length,
    exactDuplicatesCount: exactDuplicates.length,
    similarPairsCount: similarPairs.length,
    replacementCandidatesCount: replacementCandidates.length,
    archiveCandidatesCount: archiveCandidates.length,
    orphanFilesCount: storageOverview.orphanFiles.length,
    failedAiCount: failedAiDocs.length,
    totalUsedBytes: storageOverview.totalUsedBytes,
    usedPercent: storageOverview.usedPercent,
  };

  let aiAdvisor = null;
  if (includeAiNarrative) {
    try {
      // CHỈ gửi số liệu tổng hợp & siêu dữ liệu công khai (KHÔNG gửi nội dung tài liệu mật/nội bộ!)
      const prompt = `
Bạn là chuyên gia quản trị dữ liệu và tối ưu lưu trữ cho Văn phòng Đảng ủy xã Trà Bồng.
Dựa trên kết quả quét hệ thống thực tế dưới đây, hãy đưa ra nhận xét ngắn gọn và các đề xuất hành động AN TOÀN cho Quản trị viên.

=== KẾT QUẢ QUÉT THỰC TẾ ===
${JSON.stringify(
  {
    summary: deterministicSummary,
    anomalies,
    recommendations: storageOverview.recommendations,
    quotaKnown: storageOverview.quotaKnown,
  },
  null,
  2
)}

=== NGUYÊN TẮC BẮT BUỘC ===
- Không suy đoán số liệu ngoài dữ liệu cung cấp.
- Nhấn mạnh AI chỉ đề xuất, KHÔNG tự xóa văn bản/minh chứng hay tự xác nhận hoàn thành nhiệm vụ.
- Trả về JSON thuần (không markdown fence):
{
  "overallStatus": "Ổn định | Cần rà soát | Cần tối ưu sớm",
  "summary": "Tóm tắt tình trạng xử lý văn bản & lưu trữ trong 2-3 câu.",
  "actionItems": ["Đề xuất tối ưu cụ thể 1", "Đề xuất tối ưu cụ thể 2", "Đề xuất tối ưu cụ thể 3"]
}
`.trim();

      const { text, model } = await callGemini({
        prompt,
        temperature: 0.2,
        maxOutputTokens: 1500,
        modelPriority: 'fast',
      });
      const parsed = parseAiJson(text);
      if (parsed) aiAdvisor = { ...parsed, model };
    } catch (err) {
      aiAdvisor = {
        overallStatus: anomalies.length > 0 ? 'Cần rà soát' : 'Ổn định',
        summary: 'Đã hoàn tất quét dữ liệu tự động từ CSDL và kho lưu trữ (AI diễn giải tạm thời không khả dụng: ' + err.message + ').',
        actionItems: storageOverview.recommendations.map((r) => r.title),
      };
    }
  }

  return {
    scannedAt: new Date().toISOString(),
    summary: deterministicSummary,
    exactDuplicates,
    similarPairs: similarPairs.slice(0, 20),
    replacementCandidates,
    archiveCandidates,
    orphanFiles: storageOverview.orphanFiles,
    anomalies,
    aiAdvisor,
  };
}

/**
 * Chuyển các văn bản đã hoàn thành 100% nhiệm vụ sang trạng thái Lưu trữ (archived) để ngừng phân tích định kỳ
 */
export async function archiveCompletedAdminDocuments({ db, profile, documentIds = [] }) {
  const ids = (Array.isArray(documentIds) ? documentIds : [documentIds]).filter(Boolean);
  if (ids.length === 0) throw new Error('Vui lòng chọn ít nhất 01 văn bản để chuyển trạng thái lưu trữ.');

  const { error } = await db
    .from('directive_documents')
    .update({ storage_status: 'archived', updated_at: new Date().toISOString() })
    .in('id', ids)
    .eq('is_deleted', false);
  if (error) throw new Error('Không thể chuyển trạng thái lưu trữ: ' + error.message);

  await db.from('directive_audit_logs').insert({
    actor_id: profile.id,
    actor_name: profile.full_name || profile.email,
    actor_role: profile.role,
    action_type: 'archive_documents',
    target_type: 'directive_document',
    target_label: `${ids.length} văn bản`,
    summary: `Chuyển ${ids.length} văn bản sang trạng thái Lưu trữ (ngừng phân tích AI định kỳ)`,
    after_data: { document_ids: ids, storage_status: 'archived' },
  });

  return { archivedCount: ids.length };
}
