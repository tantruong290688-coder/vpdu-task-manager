import { useState } from 'react';
import { X, Save, Loader2, ShieldAlert, Plus, Trash2 } from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/AuthContext';
import { ISSUING_BODIES, DIRECTIVE_STATUS_MAP } from '../../lib/directiveConstants';
import { createDirectiveTask, updateDirectiveTask } from '../../services/directiveService';

function buildInitialForm(initialTask, profile) {
  if (initialTask) {
    return {
      task_code: initialTask.task_code || '',
      title: initialTask.title || '',
      content: initialTask.content || '',
      issuing_body: initialTask.issuing_body || 'Đảng ủy',
      source_document_id: initialTask.source_document_id || '',
      source_doc_number: initialTask.source_doc_number || '',
      source_doc_date: initialTask.source_doc_date || '',
      source_citation: initialTask.source_citation || '',
      source_page_section: initialTask.source_page_section || '',
      lead_agency_id: initialTask.lead_agency_id || '',
      lead_agency_name: initialTask.lead_agency_name || '',
      coordinating_agency_names_text: Array.isArray(initialTask.coordinating_agency_names)
        ? initialTask.coordinating_agency_names.join(', ')
        : '',
      supervising_leader_name: initialTask.supervising_leader_name || '',
      office_leader_id: initialTask.office_leader_id || '',
      monitor_specialist_id: initialTask.monitor_specialist_id || '',
      assigned_date: initialTask.assigned_date || new Date().toISOString().slice(0, 10),
      due_date: initialTask.due_date || '',
      required_product: initialTask.required_product || '',
      required_indicators: Array.isArray(initialTask.required_indicators) ? initialTask.required_indicators : [],
      progress: initialTask.progress ?? 0,
      business_status: initialTask.business_status || 'assigned',
      followup_notes: initialTask.followup_notes || '',
      difficulties: initialTask.difficulties || '',
      proposed_solution: initialTask.proposed_solution || '',
    };
  }
  return {
    task_code: '',
    title: '',
    content: '',
    issuing_body: 'Ban Thường vụ Đảng ủy',
    source_document_id: '',
    source_doc_number: '',
    source_doc_date: '',
    source_citation: '',
    source_page_section: '',
    lead_agency_id: '',
    lead_agency_name: '',
    coordinating_agency_names_text: '',
    supervising_leader_name: '',
    office_leader_id: profile?.role === 'manager' ? profile.id : '',
    monitor_specialist_id: '',
    assigned_date: new Date().toISOString().slice(0, 10),
    due_date: '',
    required_product: '',
    required_indicators: [],
    progress: 0,
    business_status: 'assigned',
    followup_notes: '',
    difficulties: '',
    proposed_solution: '',
  };
}

function DirectiveTaskFormInner({
  onClose,
  initialTask = null,
  agencies = [],
  profiles = [],
  documents = [],
  onSaved,
}) {
  const { profile } = useAuth();
  const isEditing = Boolean(initialTask?.id);

  const [form, setForm] = useState(() => buildInitialForm(initialTask, profile));
  const [newIndicator, setNewIndicator] = useState('');
  const [saving, setSaving] = useState(false);

  const officeLeaders = profiles.filter((p) => p.role === 'manager' || p.can_approve_directives || p.role === 'admin');
  const specialists = profiles.filter((p) => ['staff', 'specialist', 'manager', 'admin'].includes(p.role));

  const handleAgencyChange = (agencyId) => {
    const found = agencies.find((a) => a.id === agencyId);
    setForm((prev) => ({
      ...prev,
      lead_agency_id: agencyId,
      lead_agency_name: found ? found.name : prev.lead_agency_name,
    }));
  };

  const handleSourceDocChange = (docId) => {
    const found = documents.find((d) => d.id === docId);
    setForm((prev) => ({
      ...prev,
      source_document_id: docId,
      source_doc_number: found?.doc_code || prev.source_doc_number,
      source_doc_date: found?.issued_date || prev.source_doc_date,
    }));
  };

  const addIndicator = () => {
    if (!newIndicator.trim()) return;
    setForm((prev) => ({
      ...prev,
      required_indicators: [...prev.required_indicators, newIndicator.trim()],
    }));
    setNewIndicator('');
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!form.title.trim()) return toast.error('Vui lòng nhập tiêu đề/nội dung ngắn gọn của nhiệm vụ.');
    if (!form.lead_agency_name.trim()) return toast.error('Vui lòng chọn hoặc nhập cơ quan chủ trì thực hiện.');

    setSaving(true);
    try {
      const coordNames = form.coordinating_agency_names_text
        .split(/[,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);

      const coordIds = coordNames
        .map((n) => agencies.find((a) => a.name.toLowerCase() === n.toLowerCase() || a.short_name?.toLowerCase() === n.toLowerCase())?.id)
        .filter(Boolean);

      const payload = {
        task_code: form.task_code.trim() || undefined,
        title: form.title.trim(),
        content: form.content.trim() || form.title.trim(),
        issuing_body: form.issuing_body,
        source_document_id: form.source_document_id || null,
        source_doc_number: form.source_doc_number.trim() || null,
        source_doc_date: form.source_doc_date || null,
        source_citation: form.source_citation.trim() || null,
        source_page_section: form.source_page_section.trim() || null,
        lead_agency_id: form.lead_agency_id || null,
        lead_agency_name: form.lead_agency_name.trim(),
        coordinating_agency_ids: coordIds,
        coordinating_agency_names: coordNames,
        supervising_leader_name: form.supervising_leader_name.trim() || null,
        office_leader_id: form.office_leader_id || null,
        monitor_specialist_id: form.monitor_specialist_id || null,
        assigned_date: form.assigned_date || new Date().toISOString().slice(0, 10),
        due_date: form.due_date || null,
        required_product: form.required_product.trim() || null,
        required_indicators: form.required_indicators,
        progress: Number(form.progress || 0),
        business_status: form.business_status,
        followup_notes: form.followup_notes.trim() || null,
        difficulties: form.difficulties.trim() || null,
        proposed_solution: form.proposed_solution.trim() || null,
      };

      if (isEditing) {
        await updateDirectiveTask(initialTask.id, payload);
        toast.success('Đã cập nhật nhiệm vụ chỉ đạo');
      } else {
        await createDirectiveTask(payload, profile);
        toast.success('Đã thêm nhiệm vụ chỉ đạo vào sổ theo dõi');
      }
      onSaved?.();
      onClose();
    } catch (err) {
      toast.error(err.message || 'Lỗi lưu nhiệm vụ chỉ đạo');
    } finally {
      setSaving(false);
    }
  };

  const inputCls =
    'w-full px-3.5 py-2.5 bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 rounded-xl text-[13px] text-slate-800 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-red-500/30 focus:border-red-500';
  const labelCls = 'block text-[11px] font-extrabold uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5';

  return (
    <div className="fixed inset-0 z-[70] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4" onClick={onClose}>
      <div
        className="bg-white dark:bg-[#0f172a] w-full max-w-3xl max-h-[92vh] rounded-[24px] shadow-2xl border border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-6 py-4 bg-gradient-to-r from-[#b91c1c] to-[#dc2626] text-white flex items-center justify-between shrink-0">
          <div>
            <h2 className="text-[17px] font-black">
              {isEditing ? `Chỉnh sửa nhiệm vụ chỉ đạo [${initialTask.task_code}]` : 'Thêm nhiệm vụ chỉ đạo mới (Nhập thủ công)'}
            </h2>
            <p className="text-[11px] text-red-100 font-medium">
              Quản lý độc lập với nhiệm vụ nội bộ Văn phòng — không thống kê trùng lặp
            </p>
          </div>
          <button onClick={onClose} className="w-8 h-8 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center">
            <X size={16} />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className={labelCls}>Mã nhiệm vụ (để trống tự sinh)</label>
              <input
                className={inputCls}
                value={form.task_code}
                onChange={(e) => setForm({ ...form, task_code: e.target.value })}
                placeholder="Để trống để tự đánh mã, ví dụ NV.2026.045"
                disabled={isEditing}
              />
            </div>
            <div>
              <label className={labelCls}>Chủ thể giao nhiệm vụ *</label>
              <select
                className={inputCls}
                value={form.issuing_body}
                onChange={(e) => setForm({ ...form, issuing_body: e.target.value })}
              >
                {ISSUING_BODIES.map((b) => (
                  <option key={b} value={b}>{b}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Trạng thái nghiệp vụ</label>
              <select
                className={inputCls}
                value={form.business_status}
                onChange={(e) => setForm({ ...form, business_status: e.target.value })}
              >
                {Object.entries(DIRECTIVE_STATUS_MAP)
                  .filter(([k]) => !['completed_verified', 'closed'].includes(k) || form.business_status === k)
                  .map(([k, v]) => (
                    <option key={k} value={k}>{v.label}</option>
                  ))}
              </select>
            </div>
          </div>

          <div>
            <label className={labelCls}>Tên / Trích yếu nhiệm vụ chỉ đạo *</label>
            <input
              required
              className={inputCls}
              value={form.title}
              onChange={(e) => setForm({ ...form, title: e.target.value })}
              placeholder="VD: Xây dựng báo cáo kết quả thực hiện nhiệm vụ phát triển KT-XH 6 tháng đầu năm"
            />
          </div>

          <div>
            <label className={labelCls}>Nội dung chỉ đạo chi tiết *</label>
            <textarea
              rows={3}
              required
              className={inputCls}
              value={form.content}
              onChange={(e) => setForm({ ...form, content: e.target.value })}
              placeholder="Mô tả đầy đủ yêu cầu chỉ đạo theo nghị quyết/kết luận/văn bản..."
            />
          </div>

          {/* Văn bản nguồn & trích dẫn */}
          <div className="p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/70 space-y-3">
            <p className="text-[11px] font-black uppercase tracking-wider text-slate-600 dark:text-slate-300">
              Căn cứ văn bản chỉ đạo
            </p>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className={labelCls}>Chọn từ kho văn bản</label>
                <select
                  className={inputCls}
                  value={form.source_document_id}
                  onChange={(e) => handleSourceDocChange(e.target.value)}
                >
                  <option value="">— Không chọn / Nhập số tay —</option>
                  {documents.map((doc) => (
                    <option key={doc.id} value={doc.id}>
                      {doc.doc_code ? `[${doc.doc_code}] ` : ''}{doc.title}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Số, ký hiệu văn bản</label>
                <input
                  className={inputCls}
                  value={form.source_doc_number}
                  onChange={(e) => setForm({ ...form, source_doc_number: e.target.value })}
                  placeholder="VD: 12-TB/ĐU"
                />
              </div>
              <div>
                <label className={labelCls}>Trang / Mục trích dẫn</label>
                <input
                  className={inputCls}
                  value={form.source_page_section}
                  onChange={(e) => setForm({ ...form, source_page_section: e.target.value })}
                  placeholder="VD: Trang 2, Mục II.1"
                />
              </div>
            </div>
            <div>
              <label className={labelCls}>Trích dẫn nguyên văn từ văn bản nguồn</label>
              <textarea
                rows={2}
                className={inputCls}
                value={form.source_citation}
                onChange={(e) => setForm({ ...form, source_citation: e.target.value })}
                placeholder="Trích nguyên văn đoạn giao nhiệm vụ trong văn bản nguồn..."
              />
            </div>
          </div>

          {/* Cơ quan & Phân công */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label className={labelCls}>Cơ quan chủ trì thực hiện (chọn danh mục)</label>
              <select
                className={inputCls}
                value={form.lead_agency_id}
                onChange={(e) => handleAgencyChange(e.target.value)}
              >
                <option value="">— Chọn cơ quan/đơn vị —</option>
                {agencies.map((a) => (
                  <option key={a.id} value={a.id}>{a.name}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Tên cơ quan chủ trì *</label>
              <input
                required
                className={inputCls}
                value={form.lead_agency_name}
                onChange={(e) => setForm({ ...form, lead_agency_name: e.target.value })}
                placeholder="VD: Ủy ban nhân dân xã Trà Bồng"
              />
            </div>
            <div>
              <label className={labelCls}>Cơ quan phối hợp (cách nhau dấu phẩy)</label>
              <input
                className={inputCls}
                value={form.coordinating_agency_names_text}
                onChange={(e) => setForm({ ...form, coordinating_agency_names_text: e.target.value })}
                placeholder="VD: Ủy ban MTTQ xã, Công an xã"
              />
            </div>
            <div>
              <label className={labelCls}>Lãnh đạo Đảng ủy phụ trách theo dõi</label>
              <input
                className={inputCls}
                value={form.supervising_leader_name}
                onChange={(e) => setForm({ ...form, supervising_leader_name: e.target.value })}
                placeholder="VD: Đ/c Phó Bí thư Thường trực Đảng ủy"
              />
            </div>
            <div>
              <label className={labelCls}>Lãnh đạo Văn phòng phụ trách</label>
              <select
                className={inputCls}
                value={form.office_leader_id}
                onChange={(e) => setForm({ ...form, office_leader_id: e.target.value })}
              >
                <option value="">— Chưa phân công —</option>
                {officeLeaders.map((p) => (
                  <option key={p.id} value={p.id}>{p.full_name} {p.position ? `(${p.position})` : ''}</option>
                ))}
              </select>
            </div>
            <div>
              <label className={labelCls}>Chuyên viên Văn phòng theo dõi</label>
              <select
                className={inputCls}
                value={form.monitor_specialist_id}
                onChange={(e) => setForm({ ...form, monitor_specialist_id: e.target.value })}
              >
                <option value="">— Chưa phân công (có thể giao sau kèm NV nội bộ) —</option>
                {specialists.map((p) => (
                  <option key={p.id} value={p.id}>{p.full_name}</option>
                ))}
              </select>
            </div>
          </div>

          {/* Thời hạn & Sản phẩm */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className={labelCls}>Ngày giao</label>
              <input
                type="date"
                className={inputCls}
                value={form.assigned_date}
                onChange={(e) => setForm({ ...form, assigned_date: e.target.value })}
              />
            </div>
            <div>
              <label className={labelCls}>Thời hạn hoàn thành</label>
              <input
                type="date"
                className={inputCls}
                value={form.due_date}
                onChange={(e) => setForm({ ...form, due_date: e.target.value })}
              />
            </div>
            <div>
              <label className={labelCls}>Tiến độ thực hiện (%)</label>
              <input
                type="number"
                min={0}
                max={100}
                className={inputCls}
                value={form.progress}
                onChange={(e) => setForm({ ...form, progress: Number(e.target.value) })}
              />
            </div>
          </div>

          <div>
            <label className={labelCls}>Sản phẩm yêu cầu</label>
            <input
              className={inputCls}
              value={form.required_product}
              onChange={(e) => setForm({ ...form, required_product: e.target.value })}
              placeholder="VD: Báo cáo bằng văn bản kèm biểu mẫu số liệu gửi về Văn phòng Đảng ủy"
            />
          </div>

          {/* Chỉ tiêu cụ thể */}
          <div>
            <label className={labelCls}>Chỉ tiêu cụ thể (phục vụ AI đối chiếu kết quả)</label>
            <div className="flex gap-2 mb-2">
              <input
                className={inputCls}
                value={newIndicator}
                onChange={(e) => setNewIndicator(e.target.value)}
                placeholder="Nhập chỉ tiêu cụ thể rồi bấm Thêm..."
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addIndicator(); } }}
              />
              <button
                type="button"
                onClick={addIndicator}
                className="px-4 py-2 rounded-xl bg-slate-800 dark:bg-slate-700 text-white text-[12px] font-bold flex items-center gap-1 shrink-0"
              >
                <Plus size={14} /> Thêm
              </button>
            </div>
            {form.required_indicators.length > 0 && (
              <ul className="space-y-1.5">
                {form.required_indicators.map((ind, idx) => (
                  <li key={idx} className="flex items-center justify-between gap-2 px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-[12px]">
                    <span>• {ind}</span>
                    <button
                      type="button"
                      onClick={() =>
                        setForm((prev) => ({
                          ...prev,
                          required_indicators: prev.required_indicators.filter((_, i) => i !== idx),
                        }))
                      }
                      className="text-red-500 hover:text-red-700"
                    >
                      <Trash2 size={13} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>

          {/* Đôn đốc, khó khăn, đề xuất */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className={labelCls}>Nội dung cần tiếp tục đôn đốc</label>
              <textarea rows={2} className={inputCls} value={form.followup_notes} onChange={(e) => setForm({ ...form, followup_notes: e.target.value })} />
            </div>
            <div>
              <label className={labelCls}>Khó khăn, vướng mắc</label>
              <textarea rows={2} className={inputCls} value={form.difficulties} onChange={(e) => setForm({ ...form, difficulties: e.target.value })} />
            </div>
            <div>
              <label className={labelCls}>Đề xuất xử lý</label>
              <textarea rows={2} className={inputCls} value={form.proposed_solution} onChange={(e) => setForm({ ...form, proposed_solution: e.target.value })} />
            </div>
          </div>

          <div className="flex items-center gap-2 text-[11px] text-amber-700 dark:text-amber-300 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800/40 rounded-xl px-3.5 py-2.5">
            <ShieldAlert size={15} className="shrink-0" />
            <span>Việc xác nhận hoàn thành / kết thúc theo dõi được thực hiện trong Hồ sơ chi tiết bởi Lãnh đạo có thẩm quyền sau khi kiểm tra báo cáo và minh chứng.</span>
          </div>
        </form>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-slate-100 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-900/60 flex items-center justify-end gap-2.5 shrink-0">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 text-[13px] font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            Hủy
          </button>
          <button
            type="button"
            disabled={saving}
            onClick={handleSubmit}
            className="px-5 py-2.5 rounded-xl bg-[#b91c1c] hover:bg-[#991b1b] text-white text-[13px] font-bold flex items-center gap-2 shadow-sm disabled:opacity-60"
          >
            {saving ? <Loader2 size={15} className="animate-spin" /> : <Save size={15} />}
            <span>{isEditing ? 'Lưu thay đổi' : 'Tạo nhiệm vụ chỉ đạo'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}

export default function DirectiveTaskModal({ isOpen, initialTask = null, ...props }) {
  if (!isOpen) return null;
  return <DirectiveTaskFormInner key={initialTask?.id || 'new'} initialTask={initialTask} {...props} />;
}
