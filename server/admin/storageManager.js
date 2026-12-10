import { S3Client, ListObjectsV2Command, DeleteObjectCommand, GetObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { getVietnamDateInfo, addDaysToDateStr } from '../directives/security.js';

/* global process */

let cachedS3 = null;

export function getAdminS3Client() {
  if (cachedS3) return cachedS3;
  cachedS3 = new S3Client({
    endpoint: process.env.MINIO_ENDPOINT_SERVER || 'http://localhost:9000',
    region: process.env.MINIO_REGION || 'auto',
    credentials: {
      accessKeyId: process.env.MINIO_ACCESS_KEY || '',
      secretAccessKey: process.env.MINIO_SECRET_KEY || '',
    },
    forcePathStyle: true,
  });
  return cachedS3;
}

export function getStorageBuckets() {
  return {
    chatBucket: process.env.CLOUDFLARE_R2_BUCKET_NAME || process.env.MINIO_CHAT_BUCKET || 'message-attachments',
    avatarBucket: process.env.MINIO_AVATAR_BUCKET || 'avatars',
  };
}

export function detectFileFormat(nameOrKey = '', mimeType = '') {
  const lower = String(nameOrKey || '').toLowerCase();
  const mime = String(mimeType || '').toLowerCase();
  if (lower.endsWith('.pdf') || mime.includes('pdf')) return 'PDF';
  if (lower.endsWith('.docx') || mime.includes('wordprocessingml')) return 'DOCX';
  if (lower.endsWith('.doc') || mime === 'application/msword') return 'DOC';
  if (lower.endsWith('.xlsx') || mime.includes('spreadsheetml')) return 'XLSX';
  if (lower.endsWith('.xls') || mime === 'application/vnd.ms-excel') return 'XLS';
  if (lower.endsWith('.png') || mime === 'image/png') return 'PNG';
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg') || mime === 'image/jpeg') return 'JPG';
  return 'Khác';
}

function extractRelativeKeyFromUrl(url = '') {
  if (!url || typeof url !== 'string') return null;
  try {
    const parsed = new URL(url);
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length >= 2) {
      return decodeURIComponent(parts.slice(1).join('/'));
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Liệt kê toàn bộ object thực tế trên 1 bucket S3/R2 (phân trang an toàn tối đa 5000 object)
 */
async function listBucketObjectsSafe(bucket) {
  if (!process.env.MINIO_ACCESS_KEY || !process.env.MINIO_SECRET_KEY) {
    return { objects: [], ok: false, error: 'Chưa cấu hình MINIO_ACCESS_KEY / MINIO_SECRET_KEY' };
  }
  const s3 = getAdminS3Client();
  const objects = [];
  let continuationToken;
  let pages = 0;

  try {
    do {
      const cmd = new ListObjectsV2Command({
        Bucket: bucket,
        MaxKeys: 1000,
        ContinuationToken: continuationToken,
      });
      const resp = await s3.send(cmd);
      for (const obj of resp.Contents || []) {
        if (obj.Key) {
          objects.push({
            bucket,
            key: obj.Key,
            size: Number(obj.Size || 0),
            lastModified: obj.LastModified ? new Date(obj.LastModified).toISOString() : null,
            etag: obj.ETag || null,
          });
        }
      }
      continuationToken = resp.IsTruncated ? resp.NextContinuationToken : undefined;
      pages++;
    } while (continuationToken && pages < 5);

    return { objects, ok: true, error: null };
  } catch (err) {
    console.warn(`[storageManager] ListObjects failed for ${bucket}:`, err?.message);
    return { objects: [], ok: false, error: err?.message || 'Không thể kết nối kho lưu trữ S3/R2' };
  }
}

export async function generateAdminPresignedDownloadUrl(bucket, key, expiresIn = 900) {
  const s3 = getAdminS3Client();
  const cmd = new GetObjectCommand({ Bucket: bucket, Key: key });
  return getSignedUrl(s3, cmd, { expiresIn });
}

export async function deleteAdminStorageObject(bucket, key) {
  const s3 = getAdminS3Client();
  const cmd = new DeleteObjectCommand({ Bucket: bucket, Key: key });
  await s3.send(cmd);
  return true;
}

/**
 * Xác định mức cảnh báo dung lượng theo ngưỡng có thể cấu hình (<70, 70-85, 85-95, >=95)
 */
export function evaluateStorageThreshold(usedPercent, cfg = {}) {
  if (usedPercent == null || !Number.isFinite(usedPercent)) {
    return { level: 'unknown', label: 'Chưa xác định hạn mức', color: 'slate' };
  }
  const watch = Number(cfg.warn_watch_pct ?? 70);
  const high = Number(cfg.warn_high_pct ?? 85);
  const critical = Number(cfg.warn_critical_pct ?? 95);

  if (usedPercent >= critical) {
    return { level: 'critical', label: 'Cảnh báo nghiêm trọng', color: 'red' };
  }
  if (usedPercent >= high) {
    return { level: 'high', label: 'Cảnh báo dung lượng cao', color: 'orange' };
  }
  if (usedPercent >= watch) {
    return { level: 'watch', label: 'Cần theo dõi', color: 'amber' };
  }
  return { level: 'normal', label: 'Bình thường', color: 'emerald' };
}

/**
 * Đối soát thực tế toàn bộ dung lượng giữa R2/MinIO và các bảng CSDL (KHÔNG tính trùng, KHÔNG giả lập số liệu)
 */
export async function reconcileStorageMetrics({ db, profile = null } = {}) {
  const { todayStr } = getVietnamDateInfo();
  const { chatBucket, avatarBucket } = getStorageBuckets();

  // 1. Nạp cấu hình hạn mức & ngưỡng cảnh báo
  const { data: cfgRow } = await db
    .from('directive_system_settings')
    .select('value')
    .eq('key', 'storage_quota_config')
    .maybeSingle();

  const cfg = {
    quota_bytes: process.env.STORAGE_QUOTA_BYTES ? Number(process.env.STORAGE_QUOTA_BYTES) : null,
    warn_watch_pct: 70,
    warn_high_pct: 85,
    warn_critical_pct: 95,
    last_alert_level: null,
    last_alert_date: null,
    ...(cfgRow?.value || {}),
  };

  const quotaBytes =
    cfg.quota_bytes && Number.isFinite(Number(cfg.quota_bytes)) && Number(cfg.quota_bytes) > 0
      ? Number(cfg.quota_bytes)
      : process.env.STORAGE_QUOTA_BYTES && Number(process.env.STORAGE_QUOTA_BYTES) > 0
      ? Number(process.env.STORAGE_QUOTA_BYTES)
      : null;

  // 2. Song song: quét S3/R2 + đọc tham chiếu DB + đo dung lượng PostgreSQL thực tế
  const [r2Chat, r2Avatars, docsRes, evsRes, tasksRes, calAttRes, dbSizesRes] = await Promise.all([
    listBucketObjectsSafe(chatBucket),
    listBucketObjectsSafe(avatarBucket),
    db
      .from('directive_documents')
      .select('id, doc_code, title, category, doc_role, file_name, file_size, mime_type, source_type, storage_bucket, storage_path, storage_url, content_sha256, is_deleted, storage_status, created_at'),
    db
      .from('directive_evidences')
      .select('id, directive_task_id, document_id, title, file_name, file_size, mime_type, storage_bucket, storage_path, storage_url, content_sha256, created_at'),
    db.from('tasks').select('id, code, title, attachments, created_at'),
    db.from('calendar_event_attachments').select('id, file_name, file_path, file_size, mime_type, created_at'),
    db.rpc('get_database_storage_sizes').then((r) => r, () => ({ data: null, error: true })),
  ]);

  const docs = docsRes.data || [];
  const evidences = evsRes.data || [];
  const tasks = tasksRes.data || [];
  const calAttachments = calAttRes.data || [];

  // Map tất cả đường dẫn đã được DB tham chiếu để phân loại chính xác, KHÔNG tính trùng
  const docByPath = new Map();
  for (const d of docs) {
    const key = d.storage_path || extractRelativeKeyFromUrl(d.storage_url);
    if (key) docByPath.set(key, d);
  }

  const evByPath = new Map();
  for (const ev of evidences) {
    const key = ev.storage_path || extractRelativeKeyFromUrl(ev.storage_url);
    if (key && !docByPath.has(key)) evByPath.set(key, ev);
  }

  const taskPathMap = new Map();
  for (const t of tasks) {
    const atts = Array.isArray(t.attachments) ? t.attachments : [];
    for (const a of atts) {
      const key = extractRelativeKeyFromUrl(a.url);
      if (key) taskPathMap.set(key, { taskId: t.id, code: t.code, name: a.name, size: Number(a.size || 0), type: a.type });
    }
  }
  for (const ca of calAttachments) {
    if (ca.file_path) {
      taskPathMap.set(ca.file_path, { calId: ca.id, name: ca.file_name, size: Number(ca.file_size || 0), type: ca.mime_type });
    }
  }

  // Đếm dung lượng theo từng nhóm độc lập (mutually exclusive)
  let directiveDocsBytes = 0;
  let reportsEvidencesBytes = 0;
  let taskAttachmentsBytes = 0;
  let messageAttachmentsBytes = 0;
  let trashBytes = 0;
  let orphanBytes = 0;
  let totalFilesCount = 0;

  const formatBreakdown = { PDF: 0, DOCX: 0, DOC: 0, XLSX: 0, XLS: 0, PNG: 0, JPG: 0, Khác: 0 };
  const allFileItems = [];
  const orphanFiles = [];
  const seenKeys = new Set();

  const recordFormat = (name, mime, bytes) => {
    const fmt = detectFileFormat(name, mime);
    formatBreakdown[fmt] = (formatBreakdown[fmt] || 0) + bytes;
  };

  // 3. Duyệt toàn bộ object thực tế trên R2/MinIO bucket chính (chatBucket)
  const r2Available = r2Chat.ok;
  for (const obj of r2Chat.objects) {
    seenKeys.add(obj.key);
    totalFilesCount++;
    const size = obj.size;
    const baseName = obj.key.split('/').pop() || obj.key;

    if (docByPath.has(obj.key)) {
      const d = docByPath.get(obj.key);
      const isReportOrEv =
        d.category === 'bao_cao_ket_qua_minh_chung' ||
        d.doc_role === 'result_report' ||
        d.doc_role === 'evidence';

      if (d.is_deleted || d.storage_status === 'trashed') {
        trashBytes += size;
      } else if (isReportOrEv) {
        reportsEvidencesBytes += size;
      } else {
        directiveDocsBytes += size;
      }
      recordFormat(d.file_name || baseName, d.mime_type, size);
      allFileItems.push({
        key: obj.key,
        bucket: obj.bucket,
        name: d.file_name || d.title || baseName,
        size,
        category: d.is_deleted ? 'Thùng rác' : isReportOrEv ? 'Báo cáo, minh chứng' : 'Văn bản chỉ đạo',
        format: detectFileFormat(d.file_name || baseName, d.mime_type),
        documentId: d.id,
        docCode: d.doc_code || null,
        lastModified: obj.lastModified || d.created_at,
      });
    } else if (evByPath.has(obj.key)) {
      const ev = evByPath.get(obj.key);
      reportsEvidencesBytes += size;
      recordFormat(ev.file_name || baseName, ev.mime_type, size);
      allFileItems.push({
        key: obj.key,
        bucket: obj.bucket,
        name: ev.file_name || ev.title || baseName,
        size,
        category: 'Báo cáo, minh chứng',
        format: detectFileFormat(ev.file_name || baseName, ev.mime_type),
        lastModified: obj.lastModified || ev.created_at,
      });
    } else if (taskPathMap.has(obj.key)) {
      const tk = taskPathMap.get(obj.key);
      taskAttachmentsBytes += size;
      recordFormat(tk.name || baseName, tk.type, size);
      allFileItems.push({
        key: obj.key,
        bucket: obj.bucket,
        name: tk.name || baseName,
        size,
        category: 'Tệp đính kèm nhiệm vụ',
        format: detectFileFormat(tk.name || baseName, tk.type),
        lastModified: obj.lastModified,
      });
    } else if (obj.key.startsWith('directive-docs/') || obj.key.startsWith('room_tasks/')) {
      // Nằm trong thư mục văn bản/nhiệm vụ nhưng KHÔNG còn bản ghi DB tham chiếu -> Tệp mồ côi (orphan)
      orphanBytes += size;
      recordFormat(baseName, '', size);
      const item = {
        key: obj.key,
        bucket: obj.bucket,
        name: baseName,
        size,
        category: 'Tệp không còn liên kết',
        format: detectFileFormat(baseName, ''),
        lastModified: obj.lastModified,
      };
      orphanFiles.push(item);
      allFileItems.push(item);
    } else {
      // Tin nhắn chat (private_* / room_* / kpi-*)
      messageAttachmentsBytes += size;
      recordFormat(baseName, '', size);
      allFileItems.push({
        key: obj.key,
        bucket: obj.bucket,
        name: baseName,
        size,
        category: 'Tệp đính kèm tin nhắn',
        format: detectFileFormat(baseName, ''),
        lastModified: obj.lastModified,
      });
    }
  }

  // Cộng thêm avatar bucket (tính vào tệp hệ thống/tin nhắn nếu có, không trùng)
  for (const av of r2Avatars.objects) {
    totalFilesCount++;
    messageAttachmentsBytes += av.size;
    const baseName = av.key.split('/').pop() || av.key;
    recordFormat(baseName, '', av.size);
  }

  // Fallback: nếu R2 không truy cập được hoặc văn bản có file_size từ Google Drive / metadata chưa có trên R2
  // CHỈ bổ sung bản ghi upload chưa có trong seenKeys (không tính dung lượng tệp nằm trên Google Drive vào R2 để tránh sai lệch)
  for (const d of docs) {
    if (d.source_type === 'gdrive') continue;
    const key = d.storage_path || extractRelativeKeyFromUrl(d.storage_url);
    if (key && seenKeys.has(key)) continue;
    const sz = Number(d.file_size || 0);
    if (sz <= 0) continue;

    totalFilesCount++;
    const isReportOrEv =
      d.category === 'bao_cao_ket_qua_minh_chung' ||
      d.doc_role === 'result_report' ||
      d.doc_role === 'evidence';
    if (d.is_deleted || d.storage_status === 'trashed') trashBytes += sz;
    else if (isReportOrEv) reportsEvidencesBytes += sz;
    else directiveDocsBytes += sz;

    recordFormat(d.file_name || d.title, d.mime_type, sz);
    allFileItems.push({
      key: key || `db-doc-${d.id}`,
      bucket: d.storage_bucket || 'database-ref',
      name: d.file_name || d.title,
      size: sz,
      category: d.is_deleted ? 'Thùng rác' : isReportOrEv ? 'Báo cáo, minh chứng' : 'Văn bản chỉ đạo',
      format: detectFileFormat(d.file_name || d.title, d.mime_type),
      documentId: d.id,
      docCode: d.doc_code || null,
      lastModified: d.created_at,
    });
  }

  // 4. Phát hiện tệp trùng lặp theo SHA-256 trong directive_documents
  const shaGroups = new Map();
  for (const d of docs) {
    if (!d.content_sha256) continue;
    if (!shaGroups.has(d.content_sha256)) shaGroups.set(d.content_sha256, []);
    shaGroups.get(d.content_sha256).push({
      id: d.id,
      doc_code: d.doc_code,
      title: d.title,
      file_name: d.file_name,
      file_size: Number(d.file_size || 0),
      source_type: d.source_type,
      is_deleted: Boolean(d.is_deleted),
      created_at: d.created_at,
    });
  }
  const duplicateFiles = [];
  for (const [sha, items] of shaGroups.entries()) {
    if (items.length > 1) {
      duplicateFiles.push({
        sha256: sha,
        count: items.length,
        totalSize: items.reduce((s, i) => s + i.file_size, 0),
        reclaimableBytes: items.slice(1).reduce((s, i) => s + i.file_size, 0),
        items,
      });
    }
  }

  const totalUsedBytes =
    directiveDocsBytes +
    reportsEvidencesBytes +
    taskAttachmentsBytes +
    messageAttachmentsBytes +
    trashBytes +
    orphanBytes;

  const topLargestFiles = allFileItems
    .sort((a, b) => b.size - a.size)
    .slice(0, 20);

  const dbSizes = dbSizesRes?.data || {};
  const databaseSizeBytes = dbSizes.database_size_bytes != null ? Number(dbSizes.database_size_bytes) : null;
  const aiDataBytes = dbSizes.ai_data_bytes != null ? Number(dbSizes.ai_data_bytes) : null;

  const snapshotPayload = {
    snapshot_date: todayStr,
    quota_bytes: quotaBytes,
    total_used_bytes: totalUsedBytes,
    directive_docs_bytes: directiveDocsBytes,
    reports_evidences_bytes: reportsEvidencesBytes,
    task_attachments_bytes: taskAttachmentsBytes,
    message_attachments_bytes: messageAttachmentsBytes,
    trash_bytes: trashBytes,
    orphan_bytes: orphanBytes,
    database_size_bytes: databaseSizeBytes,
    ai_data_bytes: aiDataBytes,
    total_files_count: totalFilesCount,
    format_breakdown: formatBreakdown,
    top_largest_files: topLargestFiles,
    duplicate_files: duplicateFiles,
    orphan_files: orphanFiles.slice(0, 100),
    reconciliation_status: r2Available ? 'synced' : 'partial',
    reconciliation_note: r2Available
      ? `Đã đối soát thực tế ${r2Chat.objects.length + r2Avatars.objects.length} tệp từ Cloudflare R2/MinIO và CSDL.`
      : `Đối soát từ CSDL (cảnh báo kho R2/MinIO: ${r2Chat.error || 'chưa kết nối'}).`,
    last_reconciled_at: new Date().toISOString(),
    reconciled_by: profile?.id || null,
    updated_at: new Date().toISOString(),
  };

  // Lưu snapshot ngày hôm nay (upsert theo snapshot_date)
  await db
    .from('storage_metrics_snapshots')
    .upsert(snapshotPayload, { onConflict: 'snapshot_date' });

  // Kiểm tra ngưỡng cảnh báo và gửi thông báo tới Admin (chống gửi trùng theo ngày & mức)
  const usedPercent = quotaBytes ? Number(((totalUsedBytes / quotaBytes) * 100).toFixed(2)) : null;
  const alertState = evaluateStorageThreshold(usedPercent, cfg);
  if (
    ['watch', 'high', 'critical'].includes(alertState.level) &&
    (cfg.last_alert_date !== todayStr || cfg.last_alert_level !== alertState.level)
  ) {
    const { data: admins } = await db.from('profiles').select('id').eq('role', 'admin');
    for (const adm of admins || []) {
      await db.from('notifications').insert({
        recipient_id: adm.id,
        user_id: adm.id,
        title: `⚠️ ${alertState.label}: Dung lượng lưu trữ đạt ${usedPercent}%`,
        body: `Dung lượng lưu trữ hệ thống đang ở mức ${usedPercent}%. Vui lòng kiểm tra Tab Dung lượng lưu trữ để tối ưu tệp thùng rác và tệp không còn liên kết.`,
        message: `Dung lượng lưu trữ đạt ${usedPercent}% (${alertState.label}).`,
        type: 'system_alert',
        entity_type: 'storage',
        url: '/admin?tab=storage',
        related_url: '/admin?tab=storage',
        is_read: false,
      });
    }
    await db.from('directive_system_settings').upsert({
      key: 'storage_quota_config',
      value: { ...cfg, last_alert_date: todayStr, last_alert_level: alertState.level },
      updated_at: new Date().toISOString(),
    });
  }

  return buildStorageResponse({ db, current: snapshotPayload, cfg, allFileItems });
}

async function buildStorageResponse({ db, current, cfg, allFileItems = [] }) {
  const { todayStr } = getVietnamDateInfo();
  const weekAgoStr = addDaysToDateStr(todayStr, -7);
  const monthAgoStr = addDaysToDateStr(todayStr, -30);

  const { data: historyRows } = await db
    .from('storage_metrics_snapshots')
    .select('snapshot_date, total_used_bytes, directive_docs_bytes, reports_evidences_bytes, task_attachments_bytes, message_attachments_bytes, trash_bytes, orphan_bytes, database_size_bytes, ai_data_bytes')
    .gte('snapshot_date', monthAgoStr)
    .order('snapshot_date', { ascending: true });

  const history = historyRows || [];

  // Tính dung lượng tăng thêm trong ngày, tuần, tháng từ file thực tế hoặc chênh lệch snapshot
  let growthDayBytes = 0;
  let growthWeekBytes = 0;
  let growthMonthBytes = 0;

  if (allFileItems.length > 0) {
    for (const item of allFileItems) {
      const dt = (item.lastModified || '').slice(0, 10);
      if (!dt) continue;
      if (dt === todayStr) growthDayBytes += item.size;
      if (dt >= weekAgoStr) growthWeekBytes += item.size;
      if (dt >= monthAgoStr) growthMonthBytes += item.size;
    }
  } else if (history.length >= 2) {
    const latest = history[history.length - 1];
    const prevDay = history[history.length - 2];
    const prevWeek = history.find((h) => h.snapshot_date >= weekAgoStr) || history[0];
    const prevMonth = history[0];
    growthDayBytes = Math.max(0, Number(latest.total_used_bytes) - Number(prevDay.total_used_bytes));
    growthWeekBytes = Math.max(0, Number(latest.total_used_bytes) - Number(prevWeek.total_used_bytes));
    growthMonthBytes = Math.max(0, Number(latest.total_used_bytes) - Number(prevMonth.total_used_bytes));
  }

  const quotaBytes = current.quota_bytes ? Number(current.quota_bytes) : null;
  const totalUsedBytes = Number(current.total_used_bytes || 0);
  const availableBytes = quotaBytes != null ? Math.max(0, quotaBytes - totalUsedBytes) : null;
  const usedPercent = quotaBytes != null && quotaBytes > 0 ? Number(((totalUsedBytes / quotaBytes) * 100).toFixed(2)) : null;
  const alertState = evaluateStorageThreshold(usedPercent, cfg);

  // Đề xuất giải phóng dung lượng an toàn (KHÔNG tự động xóa văn bản nghiệp vụ)
  const recommendations = [];
  if (Number(current.orphan_bytes || 0) > 0) {
    recommendations.push({
      type: 'orphan',
      title: 'Dọn dẹp tệp không còn liên kết (Orphan files)',
      reclaimableBytes: Number(current.orphan_bytes),
      detail: `Phát hiện ${(current.orphan_files || []).length} tệp trên kho lưu trữ không còn liên kết với bất kỳ văn bản hay nhiệm vụ nào.`,
    });
  }
  if (Number(current.trash_bytes || 0) > 0) {
    recommendations.push({
      type: 'trash',
      title: 'Rà soát và dọn Thùng rác văn bản',
      reclaimableBytes: Number(current.trash_bytes),
      detail: 'Kiểm tra các văn bản đã xóa mềm trong Thùng rác; chỉ xóa vĩnh viễn khi đã kiểm tra không còn ràng buộc nhiệm vụ chưa hoàn thành.',
    });
  }
  const dupReclaim = (current.duplicate_files || []).reduce((s, d) => s + Number(d.reclaimableBytes || 0), 0);
  if (dupReclaim > 0) {
    recommendations.push({
      type: 'duplicate',
      title: 'Rà soát tệp tải lên trùng lặp (SHA-256)',
      reclaimableBytes: dupReclaim,
      detail: `Có ${(current.duplicate_files || []).length} nhóm tệp trùng nội dung SHA-256 có thể rà soát hợp nhất.`,
    });
  }

  return {
    quotaKnown: quotaBytes != null,
    quotaBytes,
    quotaLabel: cfg.quota_label || (quotaBytes != null ? 'Hạn mức đã khai báo' : 'Chưa xác định được hạn mức'),
    totalUsedBytes,
    availableBytes,
    usedPercent,
    alertState,
    breakdown: {
      directiveDocsBytes: Number(current.directive_docs_bytes || 0),
      reportsEvidencesBytes: Number(current.reports_evidences_bytes || 0),
      taskAttachmentsBytes: Number(current.task_attachments_bytes || 0),
      messageAttachmentsBytes: Number(current.message_attachments_bytes || 0),
      trashBytes: Number(current.trash_bytes || 0),
      orphanBytes: Number(current.orphan_bytes || 0),
    },
    platformSizes: {
      databaseSizeBytes: current.database_size_bytes != null ? Number(current.database_size_bytes) : null,
      aiDataBytes: current.ai_data_bytes != null ? Number(current.ai_data_bytes) : null,
    },
    growth: {
      dayBytes: growthDayBytes,
      weekBytes: growthWeekBytes,
      monthBytes: growthMonthBytes,
    },
    totalFilesCount: Number(current.total_files_count || 0),
    formatBreakdown: current.format_breakdown || {},
    topLargestFiles: current.top_largest_files || [],
    duplicateFiles: current.duplicate_files || [],
    orphanFiles: current.orphan_files || [],
    history,
    config: cfg,
    recommendations,
    reconciliationStatus: current.reconciliation_status || 'synced',
    reconciliationNote: current.reconciliation_note || '',
    lastReconciledAt: current.last_reconciled_at,
  };
}

/**
 * Đọc thống kê dung lượng (dùng snapshot cache trong ngày nếu < 5 phút, hoặc đối soát trực tiếp nếu forceReconcile = true)
 */
export async function getAdminStorageOverview({ db, forceReconcile = false, profile = null }) {
  const { todayStr } = getVietnamDateInfo();

  if (!forceReconcile) {
    const [{ data: latestSnap }, { data: cfgRow }] = await Promise.all([
      db
        .from('storage_metrics_snapshots')
        .select('*')
        .eq('snapshot_date', todayStr)
        .maybeSingle(),
      db
        .from('directive_system_settings')
        .select('value')
        .eq('key', 'storage_quota_config')
        .maybeSingle(),
    ]);

    if (latestSnap?.last_reconciled_at) {
      const ageMs = Date.now() - new Date(latestSnap.last_reconciled_at).getTime();
      if (ageMs < 5 * 60 * 1000) {
        const cfg = {
          warn_watch_pct: 70,
          warn_high_pct: 85,
          warn_critical_pct: 95,
          ...(cfgRow?.value || {}),
        };
        return buildStorageResponse({ db, current: latestSnap, cfg });
      }
    }
  }

  return reconcileStorageMetrics({ db, profile });
}

export async function saveAdminStorageConfig({ db, profile, config }) {
  const { data: beforeRow } = await db
    .from('directive_system_settings')
    .select('value')
    .eq('key', 'storage_quota_config')
    .maybeSingle();

  const quotaGb = config.quota_gb != null && config.quota_gb !== '' ? Number(config.quota_gb) : null;
  const quotaBytes = quotaGb && Number.isFinite(quotaGb) && quotaGb > 0 ? Math.round(quotaGb * 1024 * 1024 * 1024) : null;

  const nextVal = {
    ...(beforeRow?.value || {}),
    quota_bytes: quotaBytes,
    quota_label: quotaBytes
      ? (config.quota_label || `${quotaGb} GB (Gói quản trị khai báo)`)
      : '',
    warn_watch_pct: Math.min(90, Math.max(10, Number(config.warn_watch_pct || 70))),
    warn_high_pct: Math.min(95, Math.max(20, Number(config.warn_high_pct || 85))),
    warn_critical_pct: Math.min(99, Math.max(30, Number(config.warn_critical_pct || 95))),
  };

  await db.from('directive_system_settings').upsert({
    key: 'storage_quota_config',
    value: nextVal,
    updated_by: profile.id,
    updated_at: new Date().toISOString(),
  });

  await db.from('directive_audit_logs').insert({
    actor_id: profile.id,
    actor_name: profile.full_name || profile.email,
    actor_role: profile.role,
    action_type: 'storage_config_update',
    target_type: 'system_setting',
    target_label: 'Cấu hình ngưỡng cảnh báo & hạn mức lưu trữ',
    summary: `Cập nhật cấu hình lưu trữ (Hạn mức: ${quotaGb ? `${quotaGb} GB` : 'Chưa xác định'}; Ngưỡng: ${nextVal.warn_watch_pct}% / ${nextVal.warn_high_pct}% / ${nextVal.warn_critical_pct}%)`,
    before_data: beforeRow?.value || null,
    after_data: nextVal,
  });

  return reconcileStorageMetrics({ db, profile });
}

/**
 * Dọn dẹp an toàn các tệp không còn liên kết (orphan files) được quản trị viên chọn xác nhận.
 * Luôn tái kiểm tra trên máy chủ rằng tệp KHÔNG còn bản ghi DB nào tham chiếu trước khi xóa trên R2!
 */
export async function cleanAdminOrphanFiles({ db, profile, keys = [] }) {
  if (!Array.isArray(keys) || keys.length === 0) {
    throw new Error('Vui lòng chọn ít nhất 01 tệp không còn liên kết để dọn dẹp.');
  }
  const { chatBucket } = getStorageBuckets();
  const [docsRes, evsRes, tasksRes] = await Promise.all([
    db.from('directive_documents').select('storage_path, storage_url'),
    db.from('directive_evidences').select('storage_path, storage_url'),
    db.from('tasks').select('attachments'),
  ]);

  const referenced = new Set();
  for (const d of docsRes.data || []) {
    if (d.storage_path) referenced.add(d.storage_path);
    const k = extractRelativeKeyFromUrl(d.storage_url);
    if (k) referenced.add(k);
  }
  for (const e of evsRes.data || []) {
    if (e.storage_path) referenced.add(e.storage_path);
    const k = extractRelativeKeyFromUrl(e.storage_url);
    if (k) referenced.add(k);
  }
  for (const t of tasksRes.data || []) {
    for (const a of Array.isArray(t.attachments) ? t.attachments : []) {
      const k = extractRelativeKeyFromUrl(a.url);
      if (k) referenced.add(k);
    }
  }

  const deleted = [];
  const skipped = [];
  const failed = [];

  for (const key of keys.slice(0, 50)) {
    if (!key || (!key.startsWith('directive-docs/') && !key.startsWith('room_tasks/'))) {
      skipped.push({ key, reason: 'Không thuộc thư mục cho phép dọn dẹp' });
      continue;
    }
    if (referenced.has(key)) {
      skipped.push({ key, reason: 'Tệp vẫn đang có liên kết dữ liệu trong CSDL' });
      continue;
    }
    try {
      await deleteAdminStorageObject(chatBucket, key);
      deleted.push(key);
    } catch (err) {
      failed.push({ key, error: err.message });
    }
  }

  if (deleted.length > 0) {
    await db.from('directive_audit_logs').insert({
      actor_id: profile.id,
      actor_name: profile.full_name || profile.email,
      actor_role: profile.role,
      action_type: 'storage_clean_orphans',
      target_type: 'storage',
      target_label: `${deleted.length} tệp không còn liên kết`,
      summary: `Dọn dẹp ${deleted.length} tệp không còn liên kết trên kho lưu trữ (bỏ qua: ${skipped.length}, lỗi: ${failed.length})`,
      after_data: { deleted, skipped, failed },
    });
  }

  const overview = await reconcileStorageMetrics({ db, profile });
  return { deleted, skipped, failed, overview };
}

/**
 * Quét và lập chỉ mục đầy đủ tất cả tệp vật lý hiện có trên kho lưu trữ R2/MinIO
 * phục vụ chức năng duyệt, lọc và giải phóng dung lượng tùy ý của quản trị viên.
 */
export async function listAdminStorageFiles({ db, params = {} }) {
  const { chatBucket, avatarBucket } = getStorageBuckets();
  const [r2Chat, r2Avatars, docsRes, evsRes, tasksRes, calAttRes] = await Promise.all([
    listBucketObjectsSafe(chatBucket),
    listBucketObjectsSafe(avatarBucket),
    db
      .from('directive_documents')
      .select('id, doc_code, title, category, doc_role, file_name, mime_type, storage_path, storage_url, is_deleted, storage_status, created_at'),
    db
      .from('directive_evidences')
      .select('id, directive_task_id, title, file_name, mime_type, storage_path, storage_url, created_at'),
    db.from('tasks').select('id, code, title, attachments'),
    db.from('calendar_event_attachments').select('id, file_name, file_path, mime_type'),
  ]);

  const docByPath = new Map();
  for (const d of docsRes.data || []) {
    const k = d.storage_path || extractRelativeKeyFromUrl(d.storage_url);
    if (k) docByPath.set(k, d);
  }

  const evByPath = new Map();
  for (const ev of evsRes.data || []) {
    const k = ev.storage_path || extractRelativeKeyFromUrl(ev.storage_url);
    if (k && !docByPath.has(k)) evByPath.set(k, ev);
  }

  const taskByPath = new Map();
  for (const t of tasksRes.data || []) {
    for (const a of Array.isArray(t.attachments) ? t.attachments : []) {
      const k = extractRelativeKeyFromUrl(a.url);
      if (k) taskByPath.set(k, { taskId: t.id, taskCode: t.code, taskTitle: t.title, name: a.name, type: a.type });
    }
  }

  const calByPath = new Map();
  for (const ca of calAttRes.data || []) {
    if (ca.file_path) calByPath.set(ca.file_path, ca);
  }

  const allFiles = [];

  for (const obj of r2Chat.objects) {
    const baseName = obj.key.split('/').pop() || obj.key;
    if (docByPath.has(obj.key)) {
      const d = docByPath.get(obj.key);
      const isReportOrEv =
        d.category === 'bao_cao_ket_qua_minh_chung' ||
        d.doc_role === 'result_report' ||
        d.doc_role === 'evidence';
      const category = d.is_deleted || d.storage_status === 'trashed'
        ? 'Thùng rác'
        : isReportOrEv
        ? 'Báo cáo, minh chứng'
        : 'Văn bản chỉ đạo';
      allFiles.push({
        bucket: obj.bucket,
        key: obj.key,
        name: d.file_name || d.title || baseName,
        size: obj.size,
        category,
        format: detectFileFormat(d.file_name || baseName, d.mime_type),
        lastModified: obj.lastModified || d.created_at,
        isLinked: true,
        documentId: d.id,
        docCode: d.doc_code || null,
        linkLabel: d.doc_code ? `Văn bản ${d.doc_code}` : `Văn bản: ${d.title || baseName}`,
      });
    } else if (evByPath.has(obj.key)) {
      const ev = evByPath.get(obj.key);
      allFiles.push({
        bucket: obj.bucket,
        key: obj.key,
        name: ev.file_name || ev.title || baseName,
        size: obj.size,
        category: 'Báo cáo, minh chứng',
        format: detectFileFormat(ev.file_name || baseName, ev.mime_type),
        lastModified: obj.lastModified || ev.created_at,
        isLinked: true,
        evidenceId: ev.id,
        linkLabel: `Minh chứng: ${ev.title || baseName}`,
      });
    } else if (taskByPath.has(obj.key)) {
      const tk = taskByPath.get(obj.key);
      allFiles.push({
        bucket: obj.bucket,
        key: obj.key,
        name: tk.name || baseName,
        size: obj.size,
        category: 'Tệp đính kèm nhiệm vụ',
        format: detectFileFormat(tk.name || baseName, tk.type),
        lastModified: obj.lastModified,
        isLinked: true,
        taskId: tk.taskId,
        taskCode: tk.taskCode || null,
        linkLabel: tk.taskCode ? `Nhiệm vụ ${tk.taskCode}` : `Nhiệm vụ: ${tk.taskTitle || ''}`,
      });
    } else if (calByPath.has(obj.key)) {
      const ca = calByPath.get(obj.key);
      allFiles.push({
        bucket: obj.bucket,
        key: obj.key,
        name: ca.file_name || baseName,
        size: obj.size,
        category: 'Tệp đính kèm nhiệm vụ',
        format: detectFileFormat(ca.file_name || baseName, ca.mime_type),
        lastModified: obj.lastModified,
        isLinked: true,
        calendarAttachmentId: ca.id,
        linkLabel: 'Tệp đính kèm lịch công tác',
      });
    } else if (obj.key.startsWith('directive-docs/') || obj.key.startsWith('room_tasks/')) {
      allFiles.push({
        bucket: obj.bucket,
        key: obj.key,
        name: baseName,
        size: obj.size,
        category: 'Tệp không còn liên kết',
        format: detectFileFormat(baseName, ''),
        lastModified: obj.lastModified,
        isLinked: false,
        linkLabel: 'Không còn liên kết dữ liệu',
      });
    } else {
      allFiles.push({
        bucket: obj.bucket,
        key: obj.key,
        name: baseName,
        size: obj.size,
        category: 'Tệp đính kèm tin nhắn',
        format: detectFileFormat(baseName, ''),
        lastModified: obj.lastModified,
        isLinked: false,
        linkLabel: 'Tệp đính kèm trao đổi / tin nhắn',
      });
    }
  }

  for (const av of r2Avatars.objects) {
    const baseName = av.key.split('/').pop() || av.key;
    allFiles.push({
      bucket: av.bucket,
      key: av.key,
      name: baseName,
      size: av.size,
      category: 'Ảnh đại diện',
      format: detectFileFormat(baseName, ''),
      lastModified: av.lastModified,
      isLinked: true,
      linkLabel: 'Ảnh đại diện người dùng',
    });
  }

  // Lọc theo từ khóa, nhóm dữ liệu, định dạng
  let filtered = allFiles;
  if (params.keyword?.trim()) {
    const kw = params.keyword.trim().toLowerCase();
    filtered = filtered.filter((f) =>
      [f.name, f.key, f.docCode, f.taskCode, f.linkLabel, f.category]
        .filter(Boolean)
        .some((v) => String(v).toLowerCase().includes(kw))
    );
  }
  if (params.category) {
    filtered = filtered.filter((f) => f.category === params.category);
  }
  if (params.format) {
    filtered = filtered.filter((f) => f.format === params.format);
  }

  // Sắp xếp
  const sortBy = params.sortBy || 'size_desc';
  filtered.sort((a, b) => {
    if (sortBy === 'size_asc') return a.size - b.size;
    if (sortBy === 'date_desc') return new Date(b.lastModified || 0).getTime() - new Date(a.lastModified || 0).getTime();
    if (sortBy === 'date_asc') return new Date(a.lastModified || 0).getTime() - new Date(b.lastModified || 0).getTime();
    if (sortBy === 'name_asc') return String(a.name || '').localeCompare(String(b.name || ''), 'vi');
    return b.size - a.size; // default size_desc
  });

  const totalSize = filtered.reduce((s, f) => s + Number(f.size || 0), 0);
  const pageSize = [10, 20, 50, 100].includes(Number(params.pageSize)) ? Number(params.pageSize) : 20;
  const page = Math.max(1, Number(params.page || 1));
  const total = filtered.length;
  const items = filtered.slice((page - 1) * pageSize, page * pageSize);

  return {
    items,
    totalSize,
    r2Ok: r2Chat.ok,
    r2Error: r2Chat.error || null,
    pagination: { page, pageSize, total, totalPages: Math.max(1, Math.ceil(total / pageSize)) },
  };
}

/**
 * Tạo đường dẫn ký tạm (15 phút) cho quản trị viên xem/tải tệp trước khi quyết định xóa
 */
export async function getAdminStorageFileSignedUrl({ bucket, key }) {
  const { chatBucket, avatarBucket } = getStorageBuckets();
  const allowedBuckets = new Set([chatBucket, avatarBucket]);
  if (!bucket || !allowedBuckets.has(bucket)) {
    throw new Error('Bucket lưu trữ không hợp lệ.');
  }
  if (!key || typeof key !== 'string' || key.includes('..')) {
    throw new Error('Đường dẫn tệp không hợp lệ.');
  }
  const url = await generateAdminPresignedDownloadUrl(bucket, key, 900);
  return { url, expiresIn: 900 };
}

/**
 * Giải phóng dung lượng: Xóa các tệp vật lý tùy ý do Quản trị viên lựa chọn trên R2/MinIO.
 * - Bắt buộc xác nhận cụm từ "XOA TEP" (hoặc "XOA VINH VIEN") và ghi rõ lý do.
 * - KHÔNG xóa dây chuyền nhiệm vụ, báo cáo, minh chứng hay lịch sử hệ thống (chỉ gỡ tham chiếu tệp vật lý).
 * - Ghi nhật ký bất biến và đối soát lại dung lượng ngay sau khi xóa.
 */
export async function deleteAdminStorageFiles({
  db,
  profile,
  items = [],
  reason = '',
  confirmPhrase = '',
}) {
  const phrase = String(confirmPhrase || '').trim().toUpperCase();
  if (phrase !== 'XOA TEP' && phrase !== 'XOA VINH VIEN') {
    throw new Error('Xác nhận không hợp lệ: vui lòng nhập chính xác cụm từ "XOA TEP".');
  }
  if (!String(reason || '').trim()) {
    throw new Error('Bắt buộc nhập lý do giải phóng dung lượng / xóa tệp để lưu nhật ký kiểm toán.');
  }
  if (!Array.isArray(items) || items.length === 0) {
    throw new Error('Vui lòng chọn ít nhất 01 tệp cần xóa để giải phóng dung lượng.');
  }

  const { chatBucket, avatarBucket } = getStorageBuckets();
  const allowedBuckets = new Set([chatBucket, avatarBucket]);

  const deleted = [];
  const failed = [];
  let reclaimedBytes = 0;

  for (const raw of items.slice(0, 100)) {
    const bucket = raw?.bucket || chatBucket;
    const key = raw?.key;
    if (!allowedBuckets.has(bucket) || !key || typeof key !== 'string' || key.includes('..')) {
      failed.push({ key: key || '(trống)', error: 'Bucket hoặc đường dẫn tệp không hợp lệ.' });
      continue;
    }

    try {
      // 1. Xóa tệp vật lý trên Cloudflare R2 / MinIO
      await deleteAdminStorageObject(bucket, key);

      // 2. Gỡ tham chiếu tệp vật lý an toàn trong CSDL (KHÔNG xóa dây chuyền nghiệp vụ)
      const detached = [];
      if (raw.documentId) {
        await db
          .from('directive_documents')
          .update({
            storage_path: null,
            storage_url: null,
            file_size: 0,
            updated_at: new Date().toISOString(),
          })
          .eq('id', raw.documentId);
        detached.push(`directive_documents:${raw.documentId}`);
      } else {
        // Trường hợp admin xóa từ danh sách chưa truyền documentId -> kiểm tra theo storage_path
        const { data: matchedDocs } = await db
          .from('directive_documents')
          .select('id')
          .eq('storage_path', key);
        for (const md of matchedDocs || []) {
          await db
            .from('directive_documents')
            .update({
              storage_path: null,
              storage_url: null,
              file_size: 0,
              updated_at: new Date().toISOString(),
            })
            .eq('id', md.id);
          detached.push(`directive_documents:${md.id}`);
        }
      }

      if (raw.evidenceId) {
        await db
          .from('directive_evidences')
          .update({ storage_path: null, storage_url: null, file_size: 0 })
          .eq('id', raw.evidenceId);
        detached.push(`directive_evidences:${raw.evidenceId}`);
      } else {
        const { data: matchedEvs } = await db
          .from('directive_evidences')
          .select('id')
          .eq('storage_path', key);
        for (const me of matchedEvs || []) {
          await db
            .from('directive_evidences')
            .update({ storage_path: null, storage_url: null, file_size: 0 })
            .eq('id', me.id);
          detached.push(`directive_evidences:${me.id}`);
        }
      }

      if (raw.taskId) {
        const { data: tk } = await db.from('tasks').select('id, attachments').eq('id', raw.taskId).maybeSingle();
        if (tk && Array.isArray(tk.attachments)) {
          const nextAtts = tk.attachments.filter((a) => extractRelativeKeyFromUrl(a.url) !== key);
          if (nextAtts.length !== tk.attachments.length) {
            await db.from('tasks').update({ attachments: nextAtts }).eq('id', tk.id);
            detached.push(`tasks:${tk.id}`);
          }
        }
      }

      if (raw.calendarAttachmentId) {
        await db.from('calendar_event_attachments').delete().eq('id', raw.calendarAttachmentId);
        detached.push(`calendar_event_attachments:${raw.calendarAttachmentId}`);
      } else {
        const { data: matchedCal } = await db
          .from('calendar_event_attachments')
          .select('id')
          .eq('file_path', key);
        for (const mc of matchedCal || []) {
          await db.from('calendar_event_attachments').delete().eq('id', mc.id);
          detached.push(`calendar_event_attachments:${mc.id}`);
        }
      }

      const sz = Number(raw.size || 0);
      reclaimedBytes += sz;
      deleted.push({
        bucket,
        key,
        name: raw.name || key.split('/').pop(),
        size: sz,
        category: raw.category || 'Khác',
        detached,
      });
    } catch (err) {
      failed.push({ key, name: raw?.name || key, error: err.message });
    }
  }

  if (deleted.length > 0) {
    await db.from('directive_audit_logs').insert({
      actor_id: profile.id,
      actor_name: profile.full_name || profile.email,
      actor_role: profile.role,
      action_type: 'storage_delete_files',
      target_type: 'storage',
      target_label: `${deleted.length} tệp vật lý`,
      summary: `Giải phóng dung lượng: đã xóa ${deleted.length} tệp tùy chọn (${reclaimedBytes} bytes). Lý do: ${reason.trim()}`,
      before_data: { requestedCount: items.length, files: deleted },
      after_data: {
        deletedCount: deleted.length,
        failedCount: failed.length,
        reclaimedBytes,
        reason: reason.trim(),
        failed,
      },
    });
  }

  const overview = await reconcileStorageMetrics({ db, profile });
  return { deleted, failed, reclaimedBytes, overview };
}
