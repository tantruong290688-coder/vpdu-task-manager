import crypto from 'node:crypto';
import PizZip from 'pizzip';
import * as XLSX from 'xlsx';
import { computeDocumentFingerprint, evaluateDocumentSecurity } from './security.js';

/* global process, Buffer */

/**
 * Tách Google Drive Folder ID từ URL đầy đủ hoặc chuỗi ID thuần
 * VD: https://drive.google.com/drive/u/1/folders/1QDoD3MZd4YTbpvLLnP0JU-I9PsAHKXp1 -> 1QDoD3MZd4YTbpvLLnP0JU-I9PsAHKXp1
 */
export function extractGoogleDriveFolderId(raw = '') {
  const s = String(raw || '').trim();
  if (!s) return '';
  const m = s.match(/\/folders\/([a-zA-Z0-9_-]{10,})/);
  if (m) return m[1];
  const m2 = s.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
  if (m2) return m2[1];
  return s.replace(/[^a-zA-Z0-9_-]/g, '');
}

/**
 * Tạo OAuth2 Access Token tạm thời từ GOOGLE_SERVICE_ACCOUNT_JSON bằng RS256 JWT thuần Node.js
 * (Khuyên dùng cho thư mục Google Drive nội bộ riêng tư — chỉ cần share quyền Xem cho email Service Account)
 */
async function getServiceAccountAccessToken(rawJson) {
  let sa;
  try {
    const trimmed = String(rawJson || '').trim();
    const decoded = trimmed.startsWith('{') ? trimmed : Buffer.from(trimmed, 'base64').toString('utf8');
    sa = JSON.parse(decoded);
  } catch {
    throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON không đúng định dạng JSON (hoặc base64 JSON).');
  }

  if (!sa.client_email || !sa.private_key) {
    throw new Error('GOOGLE_SERVICE_ACCOUNT_JSON thiếu client_email hoặc private_key.');
  }

  const now = Math.floor(Date.now() / 1000);
  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const claim = Buffer.from(
    JSON.stringify({
      iss: sa.client_email,
      scope: 'https://www.googleapis.com/auth/drive.readonly',
      aud: 'https://oauth2.googleapis.com/token',
      iat: now,
      exp: now + 3600,
    })
  ).toString('base64url');

  const unsigned = `${header}.${claim}`;
  const privateKey = String(sa.private_key).replace(/\\n/g, '\n');
  const signature = crypto.sign('RSA-SHA256', Buffer.from(unsigned), privateKey).toString('base64url');
  const assertion = `${unsigned}.${signature}`;

  const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
  });

  if (!tokenRes.ok) {
    const errTxt = await tokenRes.text().catch(() => '');
    throw new Error(`Lỗi xác thực Google Service Account (HTTP ${tokenRes.status}): ${errTxt.slice(0, 200)}`);
  }

  const tokenJson = await tokenRes.json();
  if (!tokenJson.access_token) {
    throw new Error('Không nhận được access_token từ Google OAuth2.');
  }
  return tokenJson.access_token;
}

/**
 * Tải tệp phi mật (PDF/ảnh) từ Google Drive dưới dạng base64 để Gemini đọc trực tiếp
 * (giới hạn an toàn <= 8MB, chỉ gọi sau khi đã kiểm tra không phải tài liệu mật)
 */
export async function downloadDriveFileAsBase64(fileId) {
  if (!fileId) return null;
  const serviceAccountJson = process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '';
  const staticAccessToken = process.env.GOOGLE_DRIVE_ACCESS_TOKEN || '';
  const apiKey = process.env.GOOGLE_DRIVE_API_KEY || '';

  let accessToken = staticAccessToken;
  if (serviceAccountJson) {
    accessToken = await getServiceAccountAccessToken(serviceAccountJson);
  }
  if (!accessToken && !apiKey) return null;

  const headers = accessToken ? { Authorization: `Bearer ${accessToken}` } : {};
  const keyParam = !accessToken && apiKey ? `&key=${encodeURIComponent(apiKey)}` : '';
  const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media${keyParam}`;

  const r = await fetch(url, { headers });
  if (!r.ok) return null;
  const arrBuf = await r.arrayBuffer();
  if (arrBuf.byteLength > 8 * 1024 * 1024) return null;
  return Buffer.from(arrBuf).toString('base64');
}

/**
 * Tải nội dung văn bản phi mật từ Google Drive để AI phân tích được ngữ nghĩa
 */
async function fetchDriveFileText({ file, apiKey, accessToken }) {
  const headers = accessToken ? { Authorization: `Bearer ${accessToken}` } : {};
  const keyParam = !accessToken && apiKey ? `&key=${encodeURIComponent(apiKey)}` : '';
  const name = (file.name || '').toLowerCase();
  const mime = file.mimeType || '';

  try {
    // 1. Google Docs -> export text/plain
    if (mime === 'application/vnd.google-apps.document') {
      const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}/export?mimeType=text%2Fplain${keyParam}`;
      const r = await fetch(url, { headers });
      if (r.ok) return (await r.text()).slice(0, 30000);
      return '';
    }

    // 2. Google Sheets -> export text/csv
    if (mime === 'application/vnd.google-apps.spreadsheet') {
      const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}/export?mimeType=text%2Fcsv${keyParam}`;
      const r = await fetch(url, { headers });
      if (r.ok) return (await r.text()).slice(0, 30000);
      return '';
    }

    // Giới hạn tải nội dung file nhị phân <= 8MB
    if (file.size && Number(file.size) > 8 * 1024 * 1024) return '';

    const mediaUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}?alt=media${keyParam}`;

    if (name.endsWith('.txt') || name.endsWith('.md') || name.endsWith('.csv') || mime.startsWith('text/')) {
      const r = await fetch(mediaUrl, { headers });
      if (r.ok) return (await r.text()).slice(0, 30000);
      return '';
    }

    if (name.endsWith('.docx')) {
      const r = await fetch(mediaUrl, { headers });
      if (!r.ok) return '';
      const arrBuf = await r.arrayBuffer();
      const zip = new PizZip(Buffer.from(arrBuf));
      const docXml = zip.file('word/document.xml')?.asText() || '';
      return docXml
        .replace(/<\/w:p>/g, '\n')
        .replace(/<\/w:tr>/g, '\n')
        .replace(/<\/w:tc>/g, ' | ')
        .replace(/<[^>]+>/g, '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
        .slice(0, 30000);
    }

    if (name.endsWith('.xlsx') || name.endsWith('.xls')) {
      const r = await fetch(mediaUrl, { headers });
      if (!r.ok) return '';
      const arrBuf = await r.arrayBuffer();
      const wb = XLSX.read(Buffer.from(arrBuf), { type: 'buffer' });
      return wb.SheetNames.slice(0, 5)
        .map((sn) => `[Sheet: ${sn}]\n${XLSX.utils.sheet_to_csv(wb.Sheets[sn], { blankrows: false })}`)
        .join('\n\n')
        .slice(0, 30000);
    }
  } catch (err) {
    console.warn(`[gdriveSync] extract text failed for ${file.name}:`, err?.message);
  }
  return '';
}

const RESULT_FOLDER_REGEX = /(k[eế]t\s*qu[aả]|b[aá]o\s*c[aá]o|minh\s*ch[uứ]ng|s[aả]n\s*ph[aẩ]m|ket[_\s-]*qua|bao[_\s-]*cao|minh[_\s-]*chung)/i;

/**
 * Liệt kê toàn bộ tệp trong thư mục nguồn và các thư mục con (tối đa maxDepth cấp),
 * có phân trang (nextPageToken) để không bỏ sót khi thư mục có hơn 100 tệp.
 */
async function listDriveFilesRecursive({ folderId, accessToken, apiKey, maxDepth = 2, maxFiles = 300 }) {
  const headers = accessToken ? { Authorization: `Bearer ${accessToken}` } : {};
  const keyParam = !accessToken && apiKey ? `&key=${encodeURIComponent(apiKey)}` : '';
  const fields = encodeURIComponent('nextPageToken,files(id,name,mimeType,size,modifiedTime,webViewLink,md5Checksum)');
  const results = [];
  const queue = [{ id: folderId, depth: 0, path: '' }];

  while (queue.length > 0 && results.length < maxFiles) {
    const { id, depth, path } = queue.shift();
    let pageToken = '';
    do {
      const q = encodeURIComponent(`'${id}' in parents and trashed = false`);
      const url = `https://www.googleapis.com/drive/v3/files?q=${q}&fields=${fields}&pageSize=100&supportsAllDrives=true&includeItemsFromAllDrives=true${
        pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''
      }${keyParam}`;
      const response = await fetch(url, { headers });
      if (!response.ok) {
        if (depth === 0) {
          const errText = await response.text().catch(() => '');
          throw new Error(
            `Không thể đọc thư mục Google Drive (HTTP ${response.status}). Kiểm tra Google Drive API đã bật và quyền chia sẻ thư mục (${folderId}). Chi tiết: ${errText.slice(0, 220)}`
          );
        }
        break; // Bỏ qua thư mục con không đọc được
      }
      const json = await response.json();
      for (const f of Array.isArray(json.files) ? json.files : []) {
        if (f.mimeType === 'application/vnd.google-apps.folder') {
          if (depth < maxDepth) queue.push({ id: f.id, depth: depth + 1, path: path ? `${path}/${f.name}` : f.name });
          continue;
        }
        results.push({ ...f, folderPath: path });
        if (results.length >= maxFiles) break;
      }
      pageToken = json.nextPageToken || '';
    } while (pageToken && results.length < maxFiles);
  }
  return results;
}

/**
 * Đồng bộ danh sách văn bản nguồn từ thư mục Google Drive (Mục 4 & 14).
 * - Quét cả thư mục con (VD: "01. Văn bản giao nhiệm vụ", "02. Kết quả - Minh chứng").
 * - Tệp trong thư mục con có tên chứa "Kết quả / Báo cáo / Minh chứng / Sản phẩm" được xếp nhóm
 *   "Báo cáo, kết quả và minh chứng" để AI đối chiếu sản phẩm đầu ra (Bước 4).
 * - Có thể chạy bởi người dùng (auth có profile) hoặc tác vụ hệ thống (profile = null).
 * Hỗ trợ 3 phương thức xác thực (ưu tiên theo thứ tự):
 *  1. GOOGLE_SERVICE_ACCOUNT_JSON (khuyên dùng cho thư mục riêng tư)
 *  2. GOOGLE_DRIVE_ACCESS_TOKEN
 *  3. GOOGLE_DRIVE_API_KEY (cho thư mục bật chia sẻ xem bằng liên kết)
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
  const rawFolder = payload?.folderId || cfg.folder_id || process.env.GOOGLE_DRIVE_SOURCE_FOLDER_ID || '';
  const folderId = extractGoogleDriveFolderId(rawFolder);

  if (!folderId) {
    return {
      configured: false,
      synced: 0,
      skipped: 0,
      blockedSecurity: 0,
      message: 'Chưa cấu hình ID hoặc đường link thư mục Google Drive nguồn (mục Cơ quan & Cấu hình).',
    };
  }

  const serviceAccountJson = process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '';
  const staticAccessToken = process.env.GOOGLE_DRIVE_ACCESS_TOKEN || '';
  const apiKey = process.env.GOOGLE_DRIVE_API_KEY || '';

  let accessToken = staticAccessToken;
  let authMode = 'access_token';

  if (serviceAccountJson) {
    accessToken = await getServiceAccountAccessToken(serviceAccountJson);
    authMode = 'service_account';
  } else if (!accessToken && apiKey) {
    authMode = 'api_key';
  } else if (!accessToken && !apiKey) {
    return {
      configured: false,
      synced: 0,
      skipped: 0,
      blockedSecurity: 0,
      folderId,
      message:
        'Máy chủ đã nhận Folder ID (' +
        folderId +
        ') nhưng chưa cấu hình biến môi trường GOOGLE_SERVICE_ACCOUNT_JSON (cho thư mục riêng tư) hoặc GOOGLE_DRIVE_API_KEY (cho thư mục chia sẻ link) trên Vercel.',
    };
  }

  const files = await listDriveFilesRecursive({ folderId, accessToken, apiKey });

  let synced = 0;
  let skipped = 0;
  let blockedSecurity = 0;
  const importedDocs = [];

  for (const file of files) {
    if (file.mimeType === 'application/vnd.google-apps.folder') continue;

    // 1. Kiểm tra bảo mật theo tên tệp trước
    const nameSec = evaluateDocumentSecurity({
      securityLevel: 'noi_bo',
      allowAiProcessing: true,
      title: file.name,
      fileName: file.name,
    });
    if (!nameSec.allowedForCloud) {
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

    // 3. Tải nội dung văn bản (nếu là Google Docs/Sheets/DOCX/XLSX/TXT) và quét bảo mật nội dung
    const extractedText = await fetchDriveFileText({ file, apiKey, accessToken });
    if (extractedText) {
      const contentSec = evaluateDocumentSecurity({
        securityLevel: 'noi_bo',
        allowAiProcessing: true,
        title: file.name,
        fileName: file.name,
        textContent: extractedText,
      });
      if (!contentSec.allowedForCloud) {
        blockedSecurity++;
        continue;
      }
    }

    const { contentSha256 } = computeDocumentFingerprint({
      title: file.name,
      extractedText: extractedText || `${file.id}|${file.md5Checksum || file.modifiedTime || ''}`,
    });

    // Kiểm tra trùng theo content_sha256
    const { data: dupSha } = await db
      .from('directive_documents')
      .select('id')
      .eq('content_sha256', contentSha256)
      .maybeSingle();
    if (dupSha) {
      skipped++;
      continue;
    }

    const inferredCategory = RESULT_FOLDER_REGEX.test(file.folderPath || '')
      ? 'bao_cao_ket_qua_minh_chung'
      : payload?.defaultCategory || 'chi_dao_dang_uy';

    const { data: inserted, error: insErr } = await db
      .from('directive_documents')
      .insert({
        title: file.name.replace(/\.[^.]+$/, ''),
        category: inferredCategory,
        security_level: 'noi_bo',
        allow_ai_processing: false, // Văn phòng xác nhận phạm vi bảo mật trước khi chạy AI
        source_type: 'gdrive',
        external_source_id: file.id,
        file_name: file.name,
        file_size: file.size ? Number(file.size) : null,
        mime_type: file.mimeType || 'application/octet-stream',
        storage_url: file.webViewLink || null,
        content_sha256: contentSha256,
        extracted_text: extractedText || null,
        ai_status: 'pending',
        uploaded_by: profile?.id || null,
      })
      .select('id, title, file_name, category')
      .single();

    if (!insErr && inserted) {
      synced++;
      importedDocs.push(inserted);
    }
  }

  // Cập nhật mốc đồng bộ gần nhất
  await db.from('directive_system_settings').upsert({
    key: 'gdrive_source',
    value: {
      ...cfg,
      enabled: true,
      folder_id: folderId,
      last_synced_at: new Date().toISOString(),
    },
    updated_by: profile?.id || null,
    updated_at: new Date().toISOString(),
  });

  await db.from('directive_audit_logs').insert({
    actor_id: profile?.id || null,
    actor_name: profile?.full_name || profile?.email || 'Hệ thống đồng bộ tự động',
    actor_role: profile?.role || 'system',
    action_type: 'gdrive_sync',
    summary: `Đồng bộ Google Drive (${authMode}): thêm mới ${synced} văn bản, bỏ qua ${skipped} trùng lặp, chặn bảo mật ${blockedSecurity} tệp.`,
    after_data: { folderId, authMode, synced, skipped, blockedSecurity },
  });

  return {
    configured: true,
    authMode,
    folderId,
    synced,
    skipped,
    blockedSecurity,
    importedDocs,
    message: `Đồng bộ hoàn tất (${files.length} tệp quét): ${synced} văn bản mới, ${skipped} đã tồn tại, ${blockedSecurity} tệp bị chặn bảo mật.`,
  };
}
