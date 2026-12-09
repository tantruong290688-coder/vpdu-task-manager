import { useEffect, useState } from 'react';
import { Building2, Plus, Save, Cloud, Loader2, CheckCircle2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { canManageDirectives } from '../../lib/permissions';
import { AGENCY_TYPES } from '../../lib/directiveConstants';
import { saveDirectiveAgency, saveDirectiveSystemSetting } from '../../services/directiveService';

export default function DirectiveAgenciesTab({ agencies = [], profiles = [], onChanged }) {
  const { profile } = useAuth();
  const canManage = canManageDirectives(profile);

  const [form, setForm] = useState({
    id: null,
    code: '',
    name: '',
    short_name: '',
    agency_type: 'co_quan_chinh_quyen',
    has_account: false,
    focal_user_id: '',
    contact_name: '',
    contact_phone: '',
    contact_email: '',
  });
  const [saving, setSaving] = useState(false);

  const [driveCfg, setDriveCfg] = useState({ enabled: false, folder_id: '', folder_name: '' });
  const [savingDrive, setSavingDrive] = useState(false);

  useEffect(() => {
    supabase
      .from('directive_system_settings')
      .select('value')
      .eq('key', 'gdrive_source')
      .maybeSingle()
      .then(({ data }) => {
        if (data?.value) setDriveCfg((prev) => ({ ...prev, ...data.value }));
      });
  }, []);

  const handleSaveAgency = async (e) => {
    e.preventDefault();
    if (!form.name.trim()) return toast.error('Vui lòng nhập tên cơ quan/đơn vị');
    setSaving(true);
    try {
      await saveDirectiveAgency({
        ...form,
        has_account: Boolean(form.focal_user_id) || form.has_account,
      });
      toast.success(form.id ? 'Đã cập nhật cơ quan/đơn vị' : 'Đã thêm cơ quan/đơn vị mới');
      setForm({
        id: null,
        code: '',
        name: '',
        short_name: '',
        agency_type: 'co_quan_chinh_quyen',
        has_account: false,
        focal_user_id: '',
        contact_name: '',
        contact_phone: '',
        contact_email: '',
      });
      onChanged?.();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveDrive = async () => {
    setSavingDrive(true);
    try {
      const raw = String(driveCfg.folder_id || '').trim();
      const match = raw.match(/\/folders\/([a-zA-Z0-9_-]{10,})/) || raw.match(/[?&]id=([a-zA-Z0-9_-]{10,})/);
      const cleanFolderId = match ? match[1] : raw;
      const nextCfg = { ...driveCfg, folder_id: cleanFolderId, enabled: Boolean(cleanFolderId) };
      await saveDirectiveSystemSetting('gdrive_source', nextCfg, profile?.id);
      setDriveCfg(nextCfg);
      toast.success(`Đã lưu thư mục Google Drive nguồn (ID: ${cleanFolderId || 'trống'})`);
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSavingDrive(false);
    }
  };

  const inputCls =
    'w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px]';

  return (
    <div className="space-y-5">
      {/* Cấu hình Google Drive nguồn */}
      {canManage && (
        <div className="bg-white dark:bg-[#0f172a] rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 shadow-sm space-y-3">
          <h3 className="text-[14px] font-black text-slate-800 dark:text-white flex items-center gap-2">
            <Cloud size={16} className="text-blue-600" /> Kết nối thư mục Google Drive nguồn văn bản đầu vào (tùy chọn)
          </h3>
          <p className="text-[11px] text-slate-500">
            Chỉ kết nối thư mục chứa văn bản KHÔNG MẬT. Có thể dán trực tiếp link thư mục Google Drive hoặc Folder ID. Trên Vercel cần thêm <code>GOOGLE_SERVICE_ACCOUNT_JSON</code> (khuyên dùng cho thư mục riêng tư) hoặc <code>GOOGLE_DRIVE_API_KEY</code> (cho thư mục chia sẻ xem bằng liên kết).
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
            <div>
              <label className="block text-[10px] font-black uppercase text-slate-400 mb-1">Link hoặc Folder ID Google Drive</label>
              <input
                className={inputCls}
                value={driveCfg.folder_id || ''}
                onChange={(e) => setDriveCfg({ ...driveCfg, folder_id: e.target.value })}
                placeholder="Dán link https://drive.google.com/... hoặc ID"
              />
            </div>
            <div>
              <label className="block text-[10px] font-black uppercase text-slate-400 mb-1">Tên thư mục hiển thị</label>
              <input
                className={inputCls}
                value={driveCfg.folder_name || ''}
                onChange={(e) => setDriveCfg({ ...driveCfg, folder_name: e.target.value })}
                placeholder="VD: Nguồn văn bản chỉ đạo ĐU xã Trà Bồng"
              />
            </div>
            <button
              onClick={handleSaveDrive}
              disabled={savingDrive}
              className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-[12px] font-bold flex items-center justify-center gap-1.5"
            >
              {savingDrive ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />} Lưu cấu hình Drive
            </button>
          </div>
        </div>
      )}

      {/* Biểu mẫu thêm / sửa Cơ quan, đơn vị */}
      {canManage && (
        <form onSubmit={handleSaveAgency} className="bg-white dark:bg-[#0f172a] rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 shadow-sm space-y-3">
          <h3 className="text-[14px] font-black text-slate-800 dark:text-white flex items-center gap-2">
            <Plus size={16} className="text-[#b91c1c]" /> {form.id ? 'Cập nhật cơ quan, đơn vị' : 'Thêm cơ quan, đơn vị, tổ chức đảng trực thuộc'}
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <input className={inputCls} placeholder="Mã (VD: UBND_XA)" value={form.code} onChange={(e) => setForm({ ...form, code: e.target.value })} />
            <input required className={inputCls} placeholder="Tên đầy đủ cơ quan, đơn vị *" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
            <input className={inputCls} placeholder="Tên viết tắt" value={form.short_name} onChange={(e) => setForm({ ...form, short_name: e.target.value })} />
            <select className={inputCls} value={form.agency_type} onChange={(e) => setForm({ ...form, agency_type: e.target.value })}>
              {AGENCY_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
            <select
              className={inputCls}
              value={form.focal_user_id || ''}
              onChange={(e) => setForm({ ...form, focal_user_id: e.target.value, has_account: Boolean(e.target.value) })}
            >
              <option value="">— Chưa có tài khoản đầu mối (Đôn đốc qua VP) —</option>
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>{p.full_name} ({p.email || p.role})</option>
              ))}
            </select>
            <input className={inputCls} placeholder="Đầu mối liên hệ / SĐT" value={form.contact_name} onChange={(e) => setForm({ ...form, contact_name: e.target.value })} />
          </div>
          <div className="flex justify-end gap-2">
            {form.id && (
              <button
                type="button"
                onClick={() => setForm({ id: null, code: '', name: '', short_name: '', agency_type: 'co_quan_chinh_quyen', has_account: false, focal_user_id: '', contact_name: '', contact_phone: '', contact_email: '' })}
                className="px-3.5 py-2 rounded-xl border text-[12px] font-bold"
              >
                Hủy sửa
              </button>
            )}
            <button type="submit" disabled={saving} className="px-4 py-2 rounded-xl bg-[#b91c1c] text-white text-[12px] font-bold flex items-center gap-1.5">
              {saving ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
              {form.id ? 'Lưu cập nhật' : 'Thêm đơn vị'}
            </button>
          </div>
        </form>
      )}

      {/* Danh sách cơ quan */}
      <div className="bg-white dark:bg-[#0f172a] rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 font-black text-[14px] flex items-center gap-2">
          <Building2 size={16} className="text-blue-600" /> Danh mục cơ quan, đơn vị trực thuộc ({agencies.length})
        </div>
        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {agencies.map((a) => (
            <div key={a.id} className="px-5 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[12px]">
              <div>
                <p className="font-bold text-slate-800 dark:text-white">
                  {a.name} <span className="text-[11px] font-normal text-slate-400">({a.code})</span>
                </p>
                <p className="text-[11px] text-slate-500">
                  {AGENCY_TYPES.find((t) => t.value === a.agency_type)?.label || a.agency_type} •{' '}
                  {a.has_account && a.focal_user ? (
                    <span className="text-emerald-600 font-bold inline-flex items-center gap-1">
                      <CheckCircle2 size={11} /> Tài khoản đầu mối: {a.focal_user.full_name}
                    </span>
                  ) : (
                    <span className="text-amber-600">Chưa có tài khoản (tự động đưa vào danh sách đôn đốc VP)</span>
                  )}
                </p>
              </div>
              {canManage && (
                <button
                  onClick={() =>
                    setForm({
                      id: a.id,
                      code: a.code,
                      name: a.name,
                      short_name: a.short_name || '',
                      agency_type: a.agency_type,
                      has_account: Boolean(a.has_account),
                      focal_user_id: a.focal_user_id || '',
                      contact_name: a.contact_name || '',
                      contact_phone: a.contact_phone || '',
                      contact_email: a.contact_email || '',
                    })
                  }
                  className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-[11px] font-bold self-start sm:self-center"
                >
                  Chỉnh sửa
                </button>
              )}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
