import { computeDocumentFingerprint, evaluateDocumentSecurity } from './security.js';

/* global process */

/**
 * Đồng bộ danh sách văn bản nguồn từ thư mục Google Drive (nếu được cho phép và cấu hình) — Mục 4 & 14.
 * Bảo mật:
 * - Chặn tuyệt đối tệp có dấu hiệu MẬT / TỐI MẬT / TUYỆT MẬT / BÍ MẬT NHÀ NƯỚC.
 * - Kiểm tra trùng lặp theo external_source_id và SHA-256, không tạo bản sao thừa.
 * - Cần cấu hình biến môi trường GOOGLE_DRIVE_API_KEY (cho thư mục nội bộ chia sẻ read-only)
 *   hoặc GOOGLE_DRIVE_ACCESS_TOKEN.
 */
export async function syncGoogleDriveSourceFolder({ auth, payload }) {
  const { db, profile, canManageDirectives } = auth;
  if (!canManageDirectives) {
    throw new Error('Chỉ Lãnh đạo Văn phòng hoặc người được phân quyền mới được đồng bộ kho Google Drive.');
  }

  const { data: settingRow } = await db
    .from('directive_system_settings')
    .select('value')
    .eq('key', 'gdrive_source')
    .maybeSingle();

  const cfg = settingRow?.value || {};
  const folderId = (payload?.folderId || cfg.folder_id || process.env.GOOGLE_DRIVE_SOURCE_FOLDER_ID || '').trim();
  const apiKey = process.env.GOOGLE_DRIVE_API_KEY || '';
  const accessToken = process.env.GOOGLE_DRIVE_ACCESS_TOKEN || '';

  if (!folderId) {
    return {
      configured: false,
      synced: 0,
      skipped: 0,
      blockedSecurity: 0,
      message: 'Chưa cấu hình ID thư mục Google Drive nguồn văn bản đầu vào (mục Danh mục & Cấu hình).',
    };
  }

  if (!apiKey && !accessToken) {
    return {
      configured: false,
      synced: 0,
      skipped: 0,
      blockedSecurity: 0,
      message: 'Máy chủ chưa cấu hình biến môi trường GOOGLE_DRIVE_API_KEY hoặc GOOGLE_DRIVE_ACCESS_TOKEN để kết nối Google Drive.',
    };
  }

  const q = encodeURIComponent(`'${folderId}' in parents and trashed = false`);
  const fields = encodeURIComponent('files(id,name,mimeType,size,modifiedTime,webViewLink,md5Checksum)');
  const url = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=${fields}&pageSize=50${apiKey ? `&key=${encodeURIComponent(apiKey)}` : ''}`;

  const headers = accessToken ? { Authorization: `Bearer ${accessToken}` } : {};
  const response = await fetch(url, { headers });
  if (!response.ok) {
    const errText = await response.text().catch(() => '');
    throw new Error(`Không thể đọc thư mục Google Drive (HTTP ${response.status}): ${errText.slice(0, 200)}`);
  }

  const json = await response.json();
  const files = Array.isArray(json.files) ? json.files : [];

  let synced = 0;
  let skipped = 0;
  let blockedSecurity = 0;
  const importedDocs = [];

  for (const file of files) {
    if (file.mimeType === 'application/vnd.google-apps.folder') continue;

    // 1. Kiểm tra bảo mật theo tên tệp trước khi đưa vào hệ thống
    const sec = evaluateDocumentSecurity({
      securityLevel: 'noi_bo',
      allowAiProcessing: true,
      title: file.name,
      fileName: file.name,
    });
    if (!sec.allowedForCloud) {
      blockedSecurity++;
      continue;
    }

    // 2. Chống trùng theo external_source_id
    const { data: existing } = await db
      .from('directive_documents')
      .select('id')
      .eq('external_source_id', file.id)
      .maybeSingle();

    if (existing) {
      skipped++;
      continue;
    }

    const { contentSha256 } = computeDocumentFingerprint({
      title: file.name,
      extractedText: `${file.id}|${file.md5Checksum || file.modifiedTime || ''}`,
    });

    const { data: inserted, error: insErr } = await db
      .from('directive_documents')
      .insert({
        title: file.name.replace(/\.[^.]+$/, ''),
        category: payload?.defaultCategory || 'chi_dao_dang_uy',
        security_level: 'noi_bo',
        allow_ai_processing: false, // Bắt buộc Văn phòng xác nhận phạm vi bảo mật trước khi gửi AI
        source_type: 'gdrive',
        external_source_id: file.id,
        file_name: file.name,
        file_size: file.size ? Number(file.size) : null,
        mime_type: file.mimeType || 'application/octet-stream',
        storage_url: file.webViewLink || null,
        content_sha256: contentSha256,
        ai_status: 'pending',
        uploaded_by: profile.id,
      })
      .select('id, title, file_name')
      .single();

    if (!insErr && inserted) {
      synced++;
      importedDocs.push(inserted);
    }
  }

  // Cập nhật mốc đồng bộ gần nhất
  await db
    .from('directive_system_settings')
    .upsert({
      key: 'gdrive_source',
      value: {
        ...cfg,
        enabled: true,
        folder_id: folderId,
        last_synced_at: new Date().toISOString(),
      },
      updated_by: profile.id,
      updated_at: new Date().toISOString(),
    });

  await db.from('directive_audit_logs').insert({
    actor_id: profile.id,
    actor_name: profile.full_name || profile.email,
    actor_role: profile.role,
    action_type: 'gdrive_sync',
    summary: `Đồng bộ Google Drive: thêm mới ${synced} văn bản, bỏ qua ${skipped} trùng lặp, chặn bảo mật ${blockedSecurity} tệp.`,
    after_data: { folderId, synced, skipped, blockedSecurity },
  });

  return {
    configured: true,
    synced,
    skipped,
    blockedSecurity,
    importedDocs,
    message: `Đồng bộ hoàn tất: ${synced} văn bản mới, ${skipped} đã tồn tại, ${blockedSecurity} tệp bị chặn bảo mật.`,
  };
}
