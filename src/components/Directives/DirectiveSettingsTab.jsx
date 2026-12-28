import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/AuthContext';
import { canManageDirectives } from '../../lib/permissions';
import { fmtDate, isDate } from '../../lib/directiveRules';
import { saveDirectiveSystemSetting } from '../../services/directiveService';
import DirectiveAgenciesTab from './DirectiveAgenciesTab';
import DirectiveRemindersTab from './DirectiveRemindersTab';
import { Btn, Field, Fold, Panel } from './DirectiveUi';
import { INPUT_CLS, errorText } from './directiveStyles';

const THRESHOLDS = [
  ['short', 'Việc đến 5 ngày: báo trước'],
  ['medium', 'Việc 6 đến 30 ngày: báo trước'],
  ['long', 'Việc trên 30 ngày: báo trước'],
];

function RulesForm({ rules }) {
  const { profile } = useAuth();
  const queryClient = useQueryClient();
  const [holidays, setHolidays] = useState(() => rules.holidays.map(fmtDate).join('\n'));
  const [thresholds, setThresholds] = useState(rules.thresholds);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const canManage = canManageDirectives(profile);

  const save = async () => {
    const dates = [];
    for (const line of holidays.split('\n').map((s) => s.trim()).filter(Boolean)) {
      const m = /^(\d{1,2})[/.](\d{1,2})[/.](\d{4})$/.exec(line);
      const date = m ? `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}` : '';
      if (!isDate(date)) return setError(`Ngày chưa đúng dạng: ${line}`);
      dates.push(date);
    }
    setBusy(true);
    setError('');
    try {
      await saveDirectiveSystemSetting(
        'tracking_rules',
        {
          holidays: [...new Set(dates)].sort(),
          thresholds: Object.fromEntries(THRESHOLDS.map(([k]) => [k, Math.min(30, Math.max(0, Number(thresholds[k]) || 0))])),
        },
        profile?.id
      );
      queryClient.invalidateQueries({ queryKey: ['directive-setting'] });
      toast.success('Đã lưu cài đặt.');
    } catch (err) {
      setError(errorText(err));
    }
    return setBusy(false);
  };

  return (
    <Panel title="Ngày nghỉ và ngưỡng cảnh báo">
      <div className="space-y-4">
        <p className="text-[14px] text-slate-600 dark:text-slate-300">
          Đã trừ thứ Bảy, Chủ nhật, 01/01, 30/4, 01/5, 02/9. Nhập thêm ngày nghỉ Tết, Giỗ Tổ, nghỉ bù khi có thông báo chính thức.
        </p>
        <div className="max-w-md">
          <Field label="Ngày nghỉ khác (mỗi dòng một ngày, dạng 05/4/2027)">
            <textarea rows={4} className={INPUT_CLS} value={holidays} disabled={!canManage} onChange={(e) => setHolidays(e.target.value)} />
          </Field>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          {THRESHOLDS.map(([k, label]) => (
            <Field key={k} label={`${label} (ngày làm việc)`}>
              <input type="number" min={0} max={30} className={INPUT_CLS} value={thresholds[k]} disabled={!canManage} onChange={(e) => setThresholds({ ...thresholds, [k]: e.target.value })} />
            </Field>
          ))}
        </div>
        {error && <p role="alert" className="font-bold text-red-700 dark:text-red-400">{error}</p>}
        {canManage && <Btn kind="primary" disabled={busy} onClick={save}>{busy ? 'Đang lưu...' : 'Lưu ngày nghỉ, ngưỡng'}</Btn>}
      </div>
    </Panel>
  );
}

export default function DirectiveSettingsTab({ rules, rulesReady, agencies, profiles, reminders, onChanged, onOpenTask, showReminders = false }) {
  return (
    <div className="space-y-4">
      <h2 className="text-[20px] font-black text-slate-800 dark:text-white">Cài đặt</h2>
      {rulesReady && <RulesForm rules={rules} />}
      <Fold title="Cơ quan, đơn vị và thư mục Google Drive">
        <DirectiveAgenciesTab agencies={agencies} profiles={profiles} onChanged={onChanged} />
      </Fold>
      <Fold title="Lịch nhắc việc tự động và nhật ký nhắc" open={showReminders}>
        <DirectiveRemindersTab reminders={reminders} onOpenTask={onOpenTask} onChanged={onChanged} />
      </Fold>
    </div>
  );
}
