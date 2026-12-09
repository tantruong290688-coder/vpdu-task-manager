import { useState } from 'react';
import { X, UserCheck, Link2, Loader2, Info } from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/AuthContext';
import { assignSpecialistWithInternalTask } from '../../services/directiveService';
import { buildLinkedInternalTaskDefaults } from '../../lib/directiveConstants';

function AssignSpecialistForm({ onClose, directiveTask, profiles, onAssigned }) {
  const { profile } = useAuth();
  const defaults = buildLinkedInternalTaskDefaults(directiveTask);
  const [specialistId, setSpecialistId] = useState(directiveTask.monitor_specialist_id || '');
  const [officeLeaderId, setOfficeLeaderId] = useState(
    directiveTask.office_leader_id || (profile?.role === 'manager' ? profile.id : '')
  );
  const [createInternalTask, setCreateInternalTask] = useState(true);
  const [internalTitle, setInternalTitle] = useState(defaults.title);
  const [internalDesc, setInternalDesc] = useState(defaults.description);
  const [internalExpectedOutput, setInternalExpectedOutput] = useState(defaults.expectedOutput);
  const [internalDueDate, setInternalDueDate] = useState(directiveTask.due_date || '');
  const [internalPriority, setInternalPriority] = useState('normal');
  const [saving, setSaving] = useState(false);

  const specialists = profiles.filter((p) => ['specialist', 'staff', 'manager', 'admin'].includes(p.role));
  const leaders = profiles.filter((p) => p.role === 'manager' || p.can_approve_directives || p.role === 'admin');

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!specialistId) return toast.error('Vui lòng chọn chuyên viên Văn phòng theo dõi.');
    setSaving(true);
    try {
      const sp = specialists.find((s) => s.id === specialistId);
      const res = await assignSpecialistWithInternalTask({
        directiveTask,
        specialistId,
        specialistName: sp?.full_name || '',
        officeLeaderId: officeLeaderId || null,
        createInternalTask,
        internalTaskTitle: internalTitle.trim(),
        internalTaskDescription: internalDesc.trim(),
        internalTaskExpectedOutput: internalExpectedOutput.trim(),
        internalTaskDueDate: internalDueDate || null,
        internalTaskPriority: internalPriority,
        profile,
      });

      toast.success(
        res.internalTask
          ? `Đã giao ${sp?.full_name} theo dõi và tạo nhiệm vụ nội bộ liên kết [${res.internalTask.code}]`
          : `Đã phân công ${sp?.full_name} theo dõi nhiệm vụ chỉ đạo`
      );
      onAssigned?.();
      onClose();
    } catch (err) {
      toast.error(err.message || 'Không thể giao chuyên viên theo dõi');
    } finally {
      setSaving(false);
    }
  };

  const inputCls =
    'w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-[13px] text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-blue-500/30 focus:border-blue-500';

  return (
    <div className="fixed inset-0 z-[80] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4" onClick={onClose}>
      <div
        className="bg-white dark:bg-[#0f172a] w-full max-w-xl rounded-[24px] shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 bg-gradient-to-r from-blue-700 to-indigo-700 text-white flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <UserCheck size={20} />
            <div>
              <h3 className="text-[16px] font-black">Giao chuyên viên Văn phòng theo dõi</h3>
              <p className="text-[11px] text-blue-100">[{directiveTask.task_code}] {directiveTask.lead_agency_name}</p>
            </div>
          </div>
          <button onClick={onClose} className="w-8 h-8 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center">
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 sm:p-6 space-y-4 max-h-[80vh] overflow-y-auto">
          <div className="p-3.5 rounded-xl bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800/40 text-[12px] text-blue-900 dark:text-blue-200 flex items-start gap-2.5">
            <Info size={16} className="shrink-0 mt-0.5 text-blue-600 dark:text-blue-400" />
            <div>
              <p className="font-bold">Quản lý độc lập hai nhóm nhiệm vụ:</p>
              <p className="mt-0.5 opacity-90">
                Khi chuyên viên hoàn thành nhiệm vụ nội bộ theo dõi/đôn đốc, hệ thống <strong>không tự động xác nhận</strong> cơ quan thực hiện đã hoàn thành nhiệm vụ chỉ đạo gốc.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <div>
              <label className="block text-[11px] font-extrabold uppercase tracking-wider text-slate-500 mb-1.5">
                Chuyên viên theo dõi *
              </label>
              <select required className={inputCls} value={specialistId} onChange={(e) => setSpecialistId(e.target.value)}>
                <option value="">— Chọn chuyên viên —</option>
                {specialists.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.full_name} {p.position ? `(${p.position})` : ''}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-extrabold uppercase tracking-wider text-slate-500 mb-1.5">
                Lãnh đạo Văn phòng phụ trách
              </label>
              <select className={inputCls} value={officeLeaderId} onChange={(e) => setOfficeLeaderId(e.target.value)}>
                <option value="">— Chọn lãnh đạo VP —</option>
                {leaders.map((p) => (
                  <option key={p.id} value={p.id}>{p.full_name}</option>
                ))}
              </select>
            </div>
          </div>

          <label className="flex items-start gap-3 p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={createInternalTask}
              onChange={(e) => setCreateInternalTask(e.target.checked)}
              className="mt-1 w-4 h-4 rounded text-blue-600 focus:ring-blue-500"
            />
            <div className="text-[12px]">
              <p className="font-extrabold text-slate-800 dark:text-white flex items-center gap-1.5">
                <Link2 size={14} className="text-blue-600" />
                Đồng thời tạo Nhiệm vụ nội bộ Văn phòng và liên kết tự động
              </p>
              <p className="text-slate-500 dark:text-slate-400 mt-0.5">
                Nhiệm vụ sẽ xuất hiện trong danh sách "Nhiệm vụ của tôi" của chuyên viên để theo dõi, đôn đốc, kiểm tra báo cáo.
              </p>
            </div>
          </label>

          {createInternalTask && (
            <div className="space-y-3 pl-3 border-l-2 border-blue-500">
              <div>
                <label className="block text-[11px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">
                  Tên nhiệm vụ nội bộ liên kết
                </label>
                <input className={inputCls} value={internalTitle} onChange={(e) => setInternalTitle(e.target.value)} required />
              </div>
              <div>
                <label className="block text-[11px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">
                  Nội dung yêu cầu chi tiết (đã kèm nội dung chỉ đạo &amp; trích dẫn nguyên văn)
                </label>
                <textarea rows={7} className={inputCls} value={internalDesc} onChange={(e) => setInternalDesc(e.target.value)} />
              </div>
              <div>
                <label className="block text-[11px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">
                  Sản phẩm đầu ra yêu cầu
                </label>
                <input className={inputCls} value={internalExpectedOutput} onChange={(e) => setInternalExpectedOutput(e.target.value)} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">
                    Hạn hoàn thành (NV nội bộ)
                  </label>
                  <input type="date" className={inputCls} value={internalDueDate} onChange={(e) => setInternalDueDate(e.target.value)} />
                </div>
                <div>
                  <label className="block text-[11px] font-extrabold uppercase tracking-wider text-slate-500 mb-1">
                    Mức độ ưu tiên
                  </label>
                  <select className={inputCls} value={internalPriority} onChange={(e) => setInternalPriority(e.target.value)}>
                    <option value="high">Cao</option>
                    <option value="normal">Trung bình</option>
                    <option value="low">Thấp</option>
                  </select>
                </div>
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 rounded-xl border border-slate-200 dark:border-slate-700 text-[13px] font-bold text-slate-600 dark:text-slate-300"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-[13px] font-bold flex items-center gap-2 disabled:opacity-60"
            >
              {saving ? <Loader2 size={15} className="animate-spin" /> : <UserCheck size={15} />}
              <span>Xác nhận giao theo dõi</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function AssignSpecialistModal({ isOpen, onClose, directiveTask, profiles = [], onAssigned }) {
  if (!isOpen || !directiveTask) return null;
  return (
    <AssignSpecialistForm
      key={directiveTask.id}
      onClose={onClose}
      directiveTask={directiveTask}
      profiles={profiles}
      onAssigned={onAssigned}
    />
  );
}
