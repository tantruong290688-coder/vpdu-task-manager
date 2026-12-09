import { createClient } from '@supabase/supabase-js';
import { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';

// Helper response functions
const ok = (res, d = {}) => res.status(200).json({ success: true, ...d });
const err = (res, s, m) => res.status(s).json({ error: m });

// Initialize S3 Client for MinIO or Cloudflare R2.
// Credentials PHẢI lấy từ biến môi trường — không hardcode secret mặc định.
const s3Client = new S3Client({
  endpoint: process.env.MINIO_ENDPOINT_SERVER || 'http://localhost:9000',
  region: process.env.MINIO_REGION || 'auto', // 'auto' is recommended for Cloudflare R2, falling back to local S3 compatibility
  credentials: {
    accessKeyId: process.env.MINIO_ACCESS_KEY,
    secretAccessKey: process.env.MINIO_SECRET_KEY,
  },
  forcePathStyle: true, // Necessary for both MinIO and Cloudflare R2 compatibility
});

export default async function handler(req, res) {
  // ── CORS Headers ────────────────────────────────────────────────────────────
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return err(res, 405, 'Phương thức không được hỗ trợ');
  }

  // ── Authenticate User with Supabase Token ──────────────────────────────────
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return err(res, 401, 'Không có quyền truy cập. Vui lòng đăng nhập.');
  }

  const token = authHeader.split(' ')[1];
  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseAnonKey) {
    return err(res, 500, 'Thiếu cấu hình Supabase trên máy chủ');
  }

  let user;
  try {
    const authClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: { persistSession: false }
    });

    const { data: { user: authUser }, error: authErr } = await authClient.auth.getUser(token);
    if (authErr || !authUser) {
      return err(res, 401, 'Token không hợp lệ hoặc đã hết hạn: ' + (authErr?.message || ''));
    }
    user = authUser;
  } catch (e) {
    return err(res, 500, 'Lỗi xác thực người dùng: ' + e.message);
  }

  // ── Process Request ────────────────────────────────────────────────────────
  const { action, bucket, filePath, fileType } = req.body || {};

  if (!action || !bucket || !filePath) {
    return err(res, 400, 'Thiếu tham số bắt buộc (action, bucket, filePath)');
  }

  const minioAvatarBucket = process.env.MINIO_AVATAR_BUCKET || 'avatars';
  const minioChatBucket = process.env.MINIO_CHAT_BUCKET || 'message-attachments';

  // Map bucket name from client to actual MinIO bucket name
  let targetBucket = bucket;
  if (bucket === 'avatars') targetBucket = minioAvatarBucket;
  if (bucket === 'message-attachments') targetBucket = minioChatBucket;

  try {
    if (action === 'getUploadUrl') {
      // ── Enforce Folder Security Rules for Upload ───────────────────────────
      if (bucket === 'avatars') {
        // Avatars must be saved in a folder named after the user's ID
        if (!filePath.startsWith(`${user.id}/`)) {
          return err(res, 403, 'Từ chối truy cập: Bạn chỉ có thể tải lên ảnh đại diện của chính mình');
        }
      } else if (bucket === 'message-attachments') {
        // Chat attachments & directive docs path structure:
        // - private_{receiverId}/{senderId}/{fileName}
        // - room_{roomId}/{senderId}/{fileName}
        // - directive-docs/{senderId}/{fileName}
        // The senderId (second folder level) MUST match the authenticated user.id
        const parts = filePath.split('/');
        if (parts.length < 2 || parts[1] !== user.id) {
          return err(res, 403, 'Từ chối truy cập: Đường dẫn tệp đính kèm không hợp lệ hoặc không có quyền gửi');
        }
        // Bảo mật: chặn tải tệp có nhãn tài liệu mật lên cloud storage thông thường
        if (
          parts[0] === 'directive-docs' &&
          /(^|[\s_\-([])(mat|toi_mat|tuyet_mat|bi_mat_nha_nuoc)($|[\s_\-)\].])/i.test(filePath)
        ) {
          return err(res, 403, 'Từ chối tải lên: Phát hiện dấu hiệu tài liệu mật / bí mật nhà nước. Không được lưu lên dịch vụ cloud thông thường.');
        }
      }

      // Generate Presigned PUT URL
      const command = new PutObjectCommand({
        Bucket: targetBucket,
        Key: filePath,
        ContentType: fileType || 'application/octet-stream',
      });

      // Presigned PUT expires in 15 minutes (900 seconds)
      const uploadUrl = await getSignedUrl(s3Client, command, { expiresIn: 900 });

      // Generate Read URL (Public dynamic endpoint for read or static URL fallback)
      const publicEndpoint = process.env.VITE_MINIO_ENDPOINT || 'http://localhost:9000';
      let readUrl = `${publicEndpoint}/${targetBucket}/${filePath}`;

      return ok(res, { uploadUrl, readUrl });

    } else if (action === 'getDownloadUrl') {
      // ── Enforce Folder Security Rules for Download ─────────────────────────
      if (bucket === 'message-attachments') {
        const parts = filePath.split('/');
        
        // Private chat path: private_{receiverId}/{senderId}/{fileName}
        // Ensure user is either senderId or receiverId
        if (parts[0].startsWith('private_')) {
          const receiverId = parts[0].substring(8);
          const senderId = parts[1];
          if (user.id !== senderId && user.id !== receiverId) {
            return err(res, 403, 'Từ chối truy cập: Bạn không có quyền xem tệp đính kèm này');
          }
        }
        // Room chats are room_{roomId}/{senderId}/{fileName}
        // Under our current policy, any authenticated user can read room chat attachments
      }

      // Generate Presigned GET URL for private buckets
      const command = new GetObjectCommand({
        Bucket: targetBucket,
        Key: filePath,
      });

      // Presigned GET link expires in 7 days (604800 seconds) as per Option B requirement
      const downloadUrl = await getSignedUrl(s3Client, command, { expiresIn: 604800 });

      return ok(res, { downloadUrl });

    } else if (action === 'deleteObject') {
      // ── Enforce Folder Security Rules for Delete ───────────────────────────
      if (bucket === 'avatars') {
        // Avatars must be saved in a folder named after the user's ID
        if (!filePath.startsWith(`${user.id}/`)) {
          return err(res, 403, 'Từ chối truy cập: Bạn chỉ có quyền xóa ảnh đại diện của chính mình');
        }
      } else if (bucket === 'message-attachments') {
        const parts = filePath.split('/');
        // Thư mục chứa tệp đính kèm nhiệm vụ hoặc tin nhắn thường có cấu trúc:
        // - room_tasks/{senderId}/{fileName}
        // - room_{roomId}/{senderId}/{fileName}
        // - private_{receiverId}/{senderId}/{fileName}
        // senderId (phần tử thứ 2) phải khớp với user.id hoặc người thực hiện là Admin/Manager
        const isOwner = parts.length >= 2 && parts[1] === user.id;

        if (!isOwner) {
          const authClient = createClient(supabaseUrl, supabaseAnonKey, {
            auth: { persistSession: false }
          });
          const { data: profile } = await authClient
            .from('profiles')
            .select('role')
            .eq('id', user.id)
            .single();

          const isAdminOrManager = profile && (profile.role === 'admin' || profile.role === 'manager');
          if (!isAdminOrManager) {
            return err(res, 403, 'Từ chối truy cập: Bạn không có quyền xóa tệp đính kèm này');
          }
        }
      }

      // Thực thi lệnh xóa DeleteObjectCommand
      const command = new DeleteObjectCommand({
        Bucket: targetBucket,
        Key: filePath,
      });

      await s3Client.send(command);

      return ok(res, { message: 'Xóa tệp tin thành công' });

    } else {
      return err(res, 400, `Hành động không hợp lệ: ${action}`);
    }
  } catch (error) {
    console.error('[StoragePresignError]', action, error);
    return err(res, 500, 'Lỗi hệ thống khi xử lý tệp tin: ' + error.message);
  }
}
