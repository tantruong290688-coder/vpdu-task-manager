import { useEffect, useState } from 'react';
import { Building2, Plus, Save, Cloud, Loader2, CheckCircle2, ExternalLink, Clock, Play } from 'lucide-react';
import toast from 'react-hot-toast';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { canManageDirectives } from '../../lib/permissions';
import { AGENCY_TYPES } from '../../lib/directiveConstants';
import { runDirectiveMonitorNow, saveDirectiveAgency, saveDirectiveSystemSetting } from '../../services/directiveService';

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

  const [driveCfg, setDriveCfg] = useState({
    enabled: false,
    folder_id: '',
    folder_name: '',
    auto_sync: true,
    auto_analyze_non_secret: true,
    auto_complete_on_output: true,
    last_synced_at: null,
  });
  const [savingDrive, setSavingDrive] = useState(false);

  const [cronCfg, setCronCfg] = useState({ enabled: true, time_hhmm: '07:30', warn_days_before: 2 });
  const [savingCron, setSavingCron] = useState(false);
  const [runningMonitor, setRunningMonitor] = useState(false);

  useEffect(() => {
    supabase
      .from('directive_system_settings')
      .select('key, value')
      .in('key', ['gdrive_source', 'cron_schedule'])
      .then(({ data }) => {
        for (const row of data || []) {
          if (row.key === 'gdrive_source' && row.value) setDriveCfg((prev) => ({ ...prev, ...row.value }));
          if (row.key === 'cron_schedule' && row.value) setCronCfg((prev) => ({ ...prev, ...row.value }));
        }
      });
  }, []);

  const handleSaveCron = async () => {
    setSavingCron(true);
    try {
      await saveDirectiveSystemSetting('cron_schedule', cronCfg, profile?.id);
      toast.success('Đã lưu lịch rà soát tự động');
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSavingCron(false);
    }
  };

  const handleRunMonitor = async () => {
    setRunningMonitor(true);
    try {
      const res = await runDirectiveMonitorNow();
      toast.success(`Đã rà soát ${res.scanned || 0} nhiệm vụ, gửi ${res.notificationsSent || 0} nhắc việc.`);
      onChanged?.();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setRunningMonitor(false);
    }
  };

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
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[15px] font-bold text-slate-800 dark:text-white flex items-center gap-2">
              <Cloud size={17} className="text-blue-600" /> Kết nối thư mục Google Drive nguồn (Bước 1 &amp; Bước 4)
            </h3>
            {driveCfg.folder_id && (
              <a
                href={`https://drive.google.com/drive/folders/${driveCfg.folder_id}`}
                target="_blank"
                rel="noreferrer"
                className="px-3 py-1.5 rounded-xl bg-blue-50 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 text-[11px] font-bold flex items-center gap-1 hover:bg-blue-100"
              >
                Mở thư mục Google Drive <ExternalLink size={12} />
              </a>
            )}
          </div>
          <p className="text-[11px] text-slate-500">
            Chỉ kết nối thư mục chứa văn bản <strong>KHÔNG MẬT</strong> (hỗ trợ cả thư mục con như Văn bản giao nhiệm vụ / Kết quả minh chứng). Có thể dán trực tiếp link Google Drive hoặc Folder ID.
            {driveCfg.last_synced_at && (
              <span className="ml-1 text-emerald-700 dark:text-emerald-400 font-semibold">
                • Đồng bộ gần nhất: {new Date(driveCfg.last_synced_at).toLocaleString('vi-VN')}
              </span>
            )}
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
            <div>
              <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">Link hoặc Folder ID Google Drive</label>
              <input
                className={inputCls}
                value={driveCfg.folder_id || ''}
                onChange={(e) => setDriveCfg({ ...driveCfg, folder_id: e.target.value })}
                placeholder="Dán link https://drive.google.com/... hoặc ID"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">Tên thư mục hiển thị</label>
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
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t border-slate-100 dark:border-slate-800">
            <label className="flex items-start gap-2 text-[12px] cursor-pointer p-2.5 rounded-xl bg-slate-50 dark:bg-slate-800/50">
              <input
                type="checkbox"
                checked={driveCfg.auto_sync !== false}
                onChange={(e) => setDriveCfg({ ...driveCfg, auto_sync: e.target.checked })}
                className="mt-0.5 w-4 h-4 rounded text-blue-600"
              />
              <span>
                <strong>Tự động đồng bộ hằng ngày</strong>
                <span className="block text-[11px] text-slate-500">Tự quét tệp mới (kể cả thư mục con) theo lịch hằng ngày.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-[12px] cursor-pointer p-2.5 rounded-xl bg-blue-50/50 dark:bg-blue-950/25 border border-blue-100 dark:border-blue-900/40">
              <input
                type="checkbox"
                checked={driveCfg.auto_analyze_non_secret !== false}
                onChange={(e) => setDriveCfg({ ...driveCfg, auto_analyze_non_secret: e.target.checked })}
                className="mt-0.5 w-4 h-4 rounded text-blue-600"
              />
              <span>
                <strong>AI tự đọc &amp; cập nhật nhiệm vụ</strong>
                <span className="block text-[11px] text-slate-500">Chỉ áp dụng văn bản không mật; tự ghi nhận vào Sổ theo dõi.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-[12px] cursor-pointer p-2.5 rounded-xl bg-emerald-50/60 dark:bg-emerald-950/25 border border-emerald-200 dark:border-emerald-900/50">
              <input
                type="checkbox"
                checked={driveCfg.auto_complete_on_output !== false}
                onChange={(e) => setDriveCfg({ ...driveCfg, auto_complete_on_output: e.target.checked })}
                className="mt-0.5 w-4 h-4 rounded text-emerald-600"
              />
              <span>
                <strong>Tự chốt "Hoàn thành" khi có văn bản xong</strong>
                <span className="block text-[11px] text-slate-500">Khi bỏ kế hoạch/văn bản đã xây dựng vào Drive, tự đối chiếu &amp; hoàn thành luôn.</span>
              </span>
            </label>
          </div>
        </div>
      )}

      {/* Lịch rà soát & nhắc việc tự động hằng ngày (gọn 1 dòng) */}
      {canManage && (
        <div className="bg-white dark:bg-[#0f172a] rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-sm space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-[15px] font-bold text-slate-800 dark:text-white flex items-center gap-2">
              <Clock size={16} className="text-amber-600" /> Lịch rà soát &amp; nhắc việc tự động
            </h3>
            <button
              type="button"
              disabled={runningMonitor}
              onClick={handleRunMonitor}
              className="px-3 py-1.5 rounded-xl bg-amber-50 dark:bg-amber-900/30 hover:bg-amber-100 text-amber-800 dark:text-amber-300 text-[11.5px] font-bold flex items-center gap-1"
            >
              {runningMonitor ? <Loader2 size={12} className="animate-spin" /> : <Play size={12} />} Rà soát nhắc việc ngay
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
            <label className="flex items-center gap-2 text-[12px] font-bold">
              <input
                type="checkbox"
                checked={Boolean(cronCfg.enabled)}
                onChange={(e) => setCronCfg({ ...cronCfg, enabled: e.target.checked })}
                className="w-4 h-4 rounded text-blue-600"
              />
              Bật nhắc việc hằng ngày
            </label>
            <div>
              <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">Giờ rà soát (VN)</label>
              <input
                type="time"
                value={cronCfg.time_hhmm || '07:30'}
                onChange={(e) => setCronCfg({ ...cronCfg, time_hhmm: e.target.value })}
                className={inputCls}
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase text-slate-500 mb-1">Nhắc trước hạn (ngày)</label>
              <input
                type="number"
                min={1}
                max={14}
                value={cronCfg.warn_days_before ?? 2}
                onChange={(e) => setCronCfg({ ...cronCfg, warn_days_before: Number(e.target.value) })}
                className={inputCls}
              />
            </div>
            <button
              type="button"
              onClick={handleSaveCron}
              disabled={savingCron}
              className="px-4 py-2 rounded-xl bg-slate-900 dark:bg-slate-700 text-white text-[12px] font-bold flex items-center justify-center gap-1.5"
            >
              {savingCron ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />} Lưu lịch
            </button>
          </div>
        </div>
      )}

      {/* Biểu mẫu thêm / sửa Cơ quan, đơn vị */}
      {canManage && (
        <form onSubmit={handleSaveAgency} className="bg-white dark:bg-[#0f172a] rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 shadow-sm space-y-3">
          <h3 className="text-[15px] font-bold text-slate-800 dark:text-white flex items-center gap-2">
            <Plus size={17} className="text-[#b91c1c]" /> {form.id ? 'Cập nhật cơ quan, đơn vị' : 'Thêm cơ quan, đơn vị, tổ chức đảng trực thuộc'}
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
