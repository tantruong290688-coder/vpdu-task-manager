import { useState } from 'react';
import {
  X, Download, ExternalLink, Sparkles, Loader2, Save, Trash2,
  AlertTriangle, ShieldAlert, FileText, CheckCircle2, Paperclip, Eye,
} from 'lucide-react';
import toast from 'react-hot-toast';
import {
  DOCUMENT_CATEGORIES,
  DOC_CLASSIFICATION_MAP,
  DIRECTIVE_STATUS_MAP,
  fmtDateVn,
} from '../../lib/directiveConstants';
import {
  DOC_ROLE_OPTIONS,
  ISSUING_GROUP_OPTIONS,
  STORAGE_STATUS_MAP,
  callAdminGovernanceApi,
  formatBytes,
} from '../../services/adminGovernanceService';

// ── 1. Modal Xem chi tiết, Xem trước tệp, Kết quả AI, Nhiệm vụ & Minh chứng liên quan ──
export function AdminDocumentDetailModal({ detail, loading, onClose, onReanalyze, onOpenDirective }) {
  const [subTab, setSubTab] = useState('info');
  if (!detail && !loading) return null;

  const doc = detail?.document;
  const relatedTasks = detail?.relatedTasks || [];
  const relatedReports = detail?.relatedReports || [];
  const relatedEvidences = detail?.relatedEvidences || [];
  const proposals = detail?.proposals || [];

  const isSecret = ['mat', 'toi_mat', 'tuyet_mat'].includes(doc?.security_level);
  const canPreviewPdf = !isSecret && doc?.signed_url && (doc.mime_type === 'application/pdf' || doc.file_name?.toLowerCase().endsWith('.pdf'));
  const canPreviewImg = !isSecret && doc?.signed_url && doc.mime_type?.startsWith('image/');

  return (
    <div className="fixed inset-0 z-[80] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-3 sm:p-4" onClick={onClose}>
      <div
        className="bg-white dark:bg-[#0f172a] w-full max-w-4xl max-h-[90vh] rounded-[24px] shadow-2xl border border-slate-200 dark:border-slate-800 flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="px-6 py-4 bg-gradient-to-r from-slate-900 to-indigo-900 text-white flex items-center justify-between shrink-0">
          <div className="min-w-0 pr-3">
            <p className="text-[10px] font-black uppercase tracking-wider text-indigo-300">Hồ sơ quản trị văn bản chỉ đạo</p>
            <h3 className="text-[16px] font-black truncate">
              {doc ? `${doc.doc_code ? `[${doc.doc_code}] ` : ''}${doc.title}` : 'Đang tải chi tiết văn bản...'}
            </h3>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {doc?.signed_url && !isSecret && (
              <a
                href={doc.signed_url}
                target="_blank"
                rel="noreferrer"
                className="px-3 py-1.5 rounded-xl bg-white/15 hover:bg-white/25 text-[12px] font-bold flex items-center gap-1"
              >
                <Download size={14} /> Tải bản gốc
              </a>
            )}
            <button onClick={onClose} className="w-8 h-8 rounded-full bg-white/15 hover:bg-white/25 flex items-center justify-center">
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Sub-tabs */}
        <div className="px-5 pt-2 border-b border-slate-200 dark:border-slate-800 flex items-center gap-1 overflow-x-auto bg-slate-50 dark:bg-slate-900/60 shrink-0 text-[12px]">
          {[
            { id: 'info', label: 'Thông tin & Xem trước', icon: Eye },
            { id: 'ai', label: `Kết quả AI (${proposals.length})`, icon: Sparkles },
            { id: 'tasks', label: `Nhiệm vụ liên quan (${relatedTasks.length})`, icon: CheckCircle2 },
            { id: 'reports', label: `Báo cáo & Minh chứng (${relatedReports.length + relatedEvidences.length})`, icon: Paperclip },
          ].map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                onClick={() => setSubTab(t.id)}
                className={`px-3.5 py-2.5 font-extrabold border-b-2 flex items-center gap-1.5 whitespace-nowrap ${
                  subTab === t.id ? 'border-blue-600 text-blue-600' : 'border-transparent text-slate-500 hover:text-slate-800'
                }`}
              >
                <Icon size={14} /> {t.label}
              </button>
            );
          })}
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-[13px]">
          {loading || !doc ? (
            <div className="py-16 flex flex-col items-center text-slate-400">
              <Loader2 size={28} className="animate-spin mb-2" />
              Đang nạp thông tin văn bản...
            </div>
          ) : (
            <>
              {subTab === 'info' && (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 p-4 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 text-[12px]">
                    <div><span className="text-[10px] font-bold uppercase text-slate-400 block">Số, ký hiệu</span><strong>{doc.doc_code || '—'}</strong></div>
                    <div><span className="text-[10px] font-bold uppercase text-slate-400 block">Ngày ban hành</span><strong>{fmtDateVn(doc.issued_date)}</strong></div>
                    <div><span className="text-[10px] font-bold uppercase text-slate-400 block">Cơ quan ban hành</span><strong>{doc.issuing_authority || '—'}</strong></div>
                    <div><span className="text-[10px] font-bold uppercase text-slate-400 block">Chủ thể ban hành</span><strong>{ISSUING_GROUP_OPTIONS.find((o) => o.value === doc.issuing_group)?.label || doc.issuing_group}</strong></div>
                    <div><span className="text-[10px] font-bold uppercase text-slate-400 block">Vai trò văn bản</span><strong>{DOC_ROLE_OPTIONS.find((o) => o.value === doc.doc_role)?.label || doc.doc_role}</strong></div>
                    <div><span className="text-[10px] font-bold uppercase text-slate-400 block">Tệp đính kèm / Dung lượng</span><strong>{doc.file_name || '—'} ({formatBytes(doc.file_size)})</strong></div>
                    <div><span className="text-[10px] font-bold uppercase text-slate-400 block">Người tải lên</span><strong>{doc.uploader?.full_name || '—'}</strong></div>
                    <div><span className="text-[10px] font-bold uppercase text-slate-400 block">Thời gian tải lên</span><strong>{new Date(doc.created_at).toLocaleString('vi-VN')}</strong></div>
                    <div><span className="text-[10px] font-bold uppercase text-slate-400 block">Trạng thái lưu trữ</span><strong>{STORAGE_STATUS_MAP[doc.storage_status]?.label || doc.storage_status}</strong></div>
                  </div>

                  {doc.is_deleted && (
                    <div className="p-3.5 rounded-xl bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-800 text-[12px] text-red-700 dark:text-red-300">
                      <strong>Đang trong Thùng rác:</strong> Xóa mềm bởi {doc.deleter?.full_name || 'Quản trị viên'} lúc {doc.deleted_at ? new Date(doc.deleted_at).toLocaleString('vi-VN') : '—'}. Lý do: <em>{doc.delete_reason || 'Không ghi'}</em>.
                    </div>
                  )}

                  {doc.summary && (
                    <div>
                      <p className="text-[11px] font-black uppercase text-slate-400 mb-1">Trích yếu / Tóm tắt</p>
                      <p className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 whitespace-pre-wrap">{doc.summary}</p>
                    </div>
                  )}

                  {/* Xem trước tệp hoặc nội dung đã trích xuất */}
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <p className="text-[11px] font-black uppercase text-slate-400">Xem trước nội dung tệp</p>
                      {doc.signed_url && !isSecret && (
                        <a href={doc.signed_url} target="_blank" rel="noreferrer" className="text-[12px] font-bold text-blue-600 flex items-center gap-1 hover:underline">
                          Mở cửa sổ mới <ExternalLink size={12} />
                        </a>
                      )}
                    </div>
                    {isSecret ? (
                      <div className="p-4 rounded-xl bg-red-50 border border-red-200 text-red-700 text-[12px] flex items-center gap-2">
                        <ShieldAlert size={16} /> Tài liệu độ mật cao — không hiển thị xem trước trên giao diện cloud.
                      </div>
                    ) : canPreviewPdf && doc.source_type === 'upload' ? (
                      <iframe src={doc.signed_url} title={doc.title} className="w-full h-[380px] rounded-xl border border-slate-200 dark:border-slate-700" />
                    ) : canPreviewImg ? (
                      <img src={doc.signed_url} alt={doc.title} className="max-h-[380px] rounded-xl border border-slate-200 mx-auto" />
                    ) : doc.extracted_text ? (
                      <pre className="p-4 rounded-xl bg-slate-50 dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-[12px] whitespace-pre-wrap max-h-[320px] overflow-y-auto font-sans">
                        {doc.extracted_text.slice(0, 12000)}
                      </pre>
                    ) : (
                      <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-dashed border-slate-300 dark:border-slate-700 text-[12px] text-slate-500">
                        Định dạng tệp lưu trên {doc.source_type === 'gdrive' ? 'Google Drive' : 'Storage'} — bấm <strong>Mở cửa sổ mới</strong> hoặc <strong>Tải bản gốc</strong> để xem đầy đủ.
                      </div>
                    )}
                  </div>
                </div>
              )}

              {subTab === 'ai' && (
                <div className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <p className="font-bold">Phân loại AI: <span className="text-indigo-600">{DOC_CLASSIFICATION_MAP[doc.doc_classification]?.label || doc.doc_classification || 'Chưa phân loại'}</span></p>
                      <p className="text-[11px] text-slate-500">
                        Model: {doc.ai_model || '—'} • Thời điểm: {doc.ai_processed_at ? new Date(doc.ai_processed_at).toLocaleString('vi-VN') : 'Chưa phân tích'} • SHA-256: <code className="text-[10px]">{doc.content_sha256 ? `${doc.content_sha256.slice(0, 16)}…` : '—'}</code>
                      </p>
                    </div>
                    {!doc.is_deleted && !isSecret && (
                      <button
                        onClick={() => onReanalyze?.(doc)}
                        className="px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-[12px] font-bold flex items-center gap-1.5"
                      >
                        <Sparkles size={14} /> Yêu cầu AI phân tích lại
                      </button>
                    )}
                  </div>

                  {doc.ai_result?.classification_reason && (
                    <p className="p-3 rounded-xl bg-indigo-50/60 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 text-[12px]">
                      <strong>Lý do phân loại:</strong> {doc.ai_result.classification_reason}
                    </p>
                  )}

                  {proposals.length === 0 ? (
                    <p className="text-slate-400 italic py-6 text-center">Chưa có đề xuất trích xuất nào từ AI.</p>
                  ) : (
                    <div className="space-y-2">
                      {proposals.map((p) => (
                        <div key={p.id} className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 space-y-1 text-[12px]">
                          <div className="flex items-center justify-between">
                            <span className="font-extrabold text-slate-800 dark:text-white">{p.proposed_data?.title || p.proposal_type}</span>
                            <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[10px] font-bold uppercase">{p.status}</span>
                          </div>
                          {p.citation_quote && (
                            <p className="italic text-[11px] text-amber-800 dark:text-amber-300">
                              Trích dẫn ({p.citation_location || 'nguồn'}): “{p.citation_quote}”
                            </p>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {subTab === 'tasks' && (
                <div className="space-y-2.5">
                  {relatedTasks.length === 0 ? (
                    <p className="text-slate-400 italic py-8 text-center">Chưa có nhiệm vụ chỉ đạo nào liên kết với văn bản này.</p>
                  ) : (
                    relatedTasks.map((t) => (
                      <div key={t.id} className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-700 flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <p className="font-extrabold text-slate-800 dark:text-white">
                            <span className="text-[#b91c1c] mr-1.5">[{t.task_code}]</span>{t.title}
                          </p>
                          <p className="text-[11px] text-slate-500 mt-0.5">
                            Cơ quan: <strong>{t.lead_agency_name}</strong> • Hạn: {fmtDateVn(t.due_date)} • Tiến độ: <strong>{t.progress}%</strong> • {DIRECTIVE_STATUS_MAP[t.business_status]?.label || t.business_status}
                          </p>
                        </div>
                        <button
                          onClick={() => { onClose(); onOpenDirective?.(t.id); }}
                          className="px-3 py-1.5 rounded-lg bg-blue-50 text-blue-700 text-[11px] font-bold shrink-0"
                        >
                          Mở hồ sơ →
                        </button>
                      </div>
                    ))
                  )}
                </div>
              )}

              {subTab === 'reports' && (
                <div className="space-y-4">
                  <div>
                    <h4 className="text-[12px] font-black uppercase text-slate-500 mb-2">Báo cáo kết quả liên quan ({relatedReports.length})</h4>
                    {relatedReports.length === 0 ? (
                      <p className="text-slate-400 italic text-[12px]">Chưa có báo cáo liên quan.</p>
                    ) : (
                      <div className="space-y-2">
                        {relatedReports.map((r) => (
                          <div key={r.id} className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 text-[12px]">
                            <p className="font-bold">Báo cáo {r.report_number || '(không số)'} • {r.agency_name || '—'} • {fmtDateVn(r.report_date)}</p>
                            <p className="text-slate-600 dark:text-slate-300 mt-1 line-clamp-2">{r.summary}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                  <div>
                    <h4 className="text-[12px] font-black uppercase text-slate-500 mb-2">Tài liệu minh chứng liên quan ({relatedEvidences.length})</h4>
                    {relatedEvidences.length === 0 ? (
                      <p className="text-slate-400 italic text-[12px]">Chưa có minh chứng liên quan.</p>
                    ) : (
                      <div className="space-y-2">
                        {relatedEvidences.map((e) => (
                          <div key={e.id} className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 flex items-center justify-between text-[12px]">
                            <div>
                              <p className="font-bold">{e.title}</p>
                              <p className="text-[11px] text-slate-500">{e.file_name || 'Hồ sơ'} • {formatBytes(e.file_size)} • Trạng thái: {e.verification_status}</p>
                            </div>
                            {e.storage_url && (
                              <a href={e.storage_url} target="_blank" rel="noreferrer" className="text-blue-600 font-bold text-[11px]">Mở tệp</a>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ── 2. Modal Chỉnh sửa thông tin mô tả văn bản ───────────────────────
export function AdminEditDocumentModal({ doc, onClose, onSaved }) {
  const [form, setForm] = useState(() => ({
    doc_code: doc?.doc_code || '',
    title: doc?.title || '',
    issued_date: doc?.issued_date || '',
    issuing_authority: doc?.issuing_authority || '',
    issuing_group: doc?.issuing_group || 'dang_uy',
    category: doc?.category || 'chi_dao_dang_uy',
    doc_role: doc?.doc_role || 'directive',
    summary: doc?.summary || '',
    storage_status: doc?.storage_status === 'archived' ? 'archived' : 'active',
  }));
  const [saving, setSaving] = useState(false);

  if (!doc) return null;

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!form.title.trim()) return toast.error('Trích yếu nội dung không được để trống');
    setSaving(true);
    try {
      await callAdminGovernanceApi('doc_update', { documentId: doc.id, ...form });
      toast.success('Đã cập nhật thông tin văn bản và ghi nhật ký hệ thống');
      onSaved?.();
      onClose();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSaving(false);
    }
  };

  const cls = 'w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px]';

  return (
    <div className="fixed inset-0 z-[85] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white dark:bg-[#0f172a] w-full max-w-2xl rounded-[24px] shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <h3 className="text-[16px] font-black flex items-center gap-2"><FileText size={18} className="text-blue-600" /> Chỉnh sửa thông tin văn bản</h3>
          <button onClick={onClose} className="p-1.5 rounded-full hover:bg-slate-100 dark:hover:bg-slate-800"><X size={16} /></button>
        </div>
        <form onSubmit={handleSubmit} className="p-6 space-y-3.5 max-h-[78vh] overflow-y-auto">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1">Số, ký hiệu văn bản</label>
              <input className={cls} value={form.doc_code} onChange={(e) => setForm({ ...form, doc_code: e.target.value })} />
            </div>
            <div>
              <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1">Ngày ban hành</label>
              <input type="date" className={cls} value={form.issued_date} onChange={(e) => setForm({ ...form, issued_date: e.target.value })} />
            </div>
          </div>
          <div>
            <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1">Trích yếu nội dung *</label>
            <input required className={cls} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1">Chủ thể ban hành</label>
              <select className={cls} value={form.issuing_group} onChange={(e) => setForm({ ...form, issuing_group: e.target.value })}>
                {ISSUING_GROUP_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1">Tên cơ quan ban hành</label>
              <input className={cls} value={form.issuing_authority} onChange={(e) => setForm({ ...form, issuing_authority: e.target.value })} />
            </div>
            <div>
              <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1">Nhóm văn bản</label>
              <select className={cls} value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })}>
                {DOCUMENT_CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1">Vai trò văn bản</label>
              <select className={cls} value={form.doc_role} onChange={(e) => setForm({ ...form, doc_role: e.target.value })}>
                {DOC_ROLE_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
          </div>
          {!doc.is_deleted && (
            <div>
              <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1">Trạng thái lưu trữ</label>
              <select className={cls} value={form.storage_status} onChange={(e) => setForm({ ...form, storage_status: e.target.value })}>
                <option value="active">Đang theo dõi (Active)</option>
                <option value="archived">Đã lưu trữ (Ngừng phân tích AI định kỳ)</option>
              </select>
            </div>
          )}
          <div>
            <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1">Ghi chú / Tóm tắt</label>
            <textarea rows={3} className={cls} value={form.summary} onChange={(e) => setForm({ ...form, summary: e.target.value })} />
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
            <button type="button" onClick={onClose} className="px-4 py-2 rounded-xl border text-[13px] font-bold">Hủy</button>
            <button type="submit" disabled={saving} className="px-5 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-[13px] font-bold flex items-center gap-1.5">
              {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />} Lưu thay đổi
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ── 3. Modal Xóa mềm (Soft Delete -> Thùng rác) ──────────────────────
export function AdminSoftDeleteModal({ targets = [], onClose, onCompleted }) {
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (!targets.length) return null;

  const handleConfirm = async (e) => {
    e.preventDefault();
    if (!reason.trim()) return toast.error('Bắt buộc nhập lý do chuyển vào thùng rác.');
    setSubmitting(true);
    try {
      await callAdminGovernanceApi('doc_soft_delete', {
        documentIds: targets.map((t) => t.id),
        reason: reason.trim(),
      });
      toast.success(`Đã chuyển ${targets.length} văn bản vào Thùng rác (có thể khôi phục nguyên trạng)`);
      onCompleted?.();
      onClose();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[85] bg-slate-900/60 backdrop-blur-sm flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white dark:bg-[#0f172a] w-full max-w-lg rounded-[24px] shadow-2xl border border-slate-200 dark:border-slate-800 overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="px-6 py-4 bg-amber-50 dark:bg-amber-950/30 border-b border-amber-200 dark:border-amber-900 flex items-center justify-between">
          <h3 className="text-[16px] font-black text-amber-900 dark:text-amber-200 flex items-center gap-2">
            <Trash2 size={18} /> Chuyển vào Thùng rác (Xóa mềm)
          </h3>
          <button onClick={onClose} className="p-1 rounded-full hover:bg-amber-100"><X size={16} /></button>
        </div>
        <form onSubmit={handleConfirm} className="p-6 space-y-4 text-[13px]">
          <p className="text-slate-600 dark:text-slate-300">
            Bạn sắp chuyển <strong>{targets.length} văn bản</strong> vào Thùng rác. Tệp gốc, kết quả AI và các nhiệm vụ liên kết sẽ <strong>được giữ nguyên</strong> và có thể khôi phục bất kỳ lúc nào. Hệ thống sẽ ngừng tự động phân tích AI đối với các văn bản này.
          </p>
          <ul className="max-h-28 overflow-y-auto bg-slate-50 dark:bg-slate-800/60 p-3 rounded-xl space-y-1 text-[12px]">
            {targets.map((d) => <li key={d.id}>• {d.doc_code ? `[${d.doc_code}] ` : ''}{d.title}</li>)}
          </ul>
          <div>
            <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1">Lý do xóa mềm *</label>
            <textarea
              rows={2}
              required
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="VD: Văn bản trùng lặp, tải nhầm bản nháp chưa ký..."
              className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[13px]"
            />
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="px-4 py-2 rounded-xl border font-bold">Hủy</button>
            <button type="submit" disabled={submitting} className="px-5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold flex items-center gap-1.5">
              {submitting ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />} Chuyển vào Thùng rác
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

// ── 4. Modal Xóa vĩnh viễn 2 bước có kiểm tra tác động (Mục III.2) ───
export function AdminHardDeleteModal({ impact, loading, onClose, onCompleted }) {
  const [confirmPhrase, setConfirmPhrase] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  if (!impact && !loading) return null;

  const handleHardDelete = async (e) => {
    e.preventDefault();
    if (!impact?.canHardDelete) return;
    setSubmitting(true);
    try {
      const res = await callAdminGovernanceApi('doc_hard_delete', {
        documentIds: impact.documents.map((d) => d.id),
        confirmPhrase,
        reason,
      });
      if (res.storageErrors?.length > 0) {
        toast.error(`Xóa xong ${res.deletedCount} văn bản, nhưng có ${res.storageErrors.length} lỗi đồng bộ kho lưu trữ.`);
      } else {
        toast.success(`Đã xóa vĩnh viễn ${res.deletedCount} văn bản (giải phóng ${formatBytes(res.reclaimedBytes)})`);
      }
      onCompleted?.();
      onClose();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[90] bg-slate-900/70 backdrop-blur-sm flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-white dark:bg-[#0f172a] w-full max-w-xl rounded-[24px] shadow-2xl border border-red-200 dark:border-red-900 overflow-hidden" onClick={(e) => e.stopPropagation()}>
        <div className="px-6 py-4 bg-red-600 text-white flex items-center justify-between">
          <h3 className="text-[16px] font-black flex items-center gap-2">
            <ShieldAlert size={18} /> Kiểm tra tác động &amp; Xóa vĩnh viễn (2 bước)
          </h3>
          <button onClick={onClose} className="p-1 rounded-full bg-white/15 hover:bg-white/25"><X size={16} /></button>
        </div>

        <div className="p-6 space-y-4 max-h-[82vh] overflow-y-auto text-[13px]">
          {loading || !impact ? (
            <div className="py-10 flex flex-col items-center text-slate-400">
              <Loader2 size={24} className="animate-spin mb-2" />
              Đang kiểm tra ràng buộc nhiệm vụ, minh chứng và dung lượng...
            </div>
          ) : (
            <>
              {/* Bảng phân tích ảnh hưởng */}
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-[12px]">
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                  <p className="text-[10px] font-bold uppercase text-slate-400">Nhiệm vụ liên quan</p>
                  <p className="text-lg font-black">{impact.relatedTasksTotal} <span className="text-[11px] font-semibold text-red-600">({impact.openTasksCount} chưa xong)</span></p>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                  <p className="text-[10px] font-bold uppercase text-slate-400">Báo cáo / Minh chứng</p>
                  <p className="text-lg font-black">{impact.relatedReportsCount} BC / {impact.relatedEvidencesCount} MC</p>
                </div>
                <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700">
                  <p className="text-[10px] font-bold uppercase text-slate-400">Dung lượng giải phóng</p>
                  <p className="text-lg font-black text-emerald-600">{formatBytes(impact.reclaimableBytes)}</p>
                </div>
              </div>

              <div className="p-3 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 text-[12px] space-y-1">
                <p className="font-bold">Dữ liệu AI liên quan: {impact.aiAnalyzedCount} kết quả phân tích AI • {impact.aiProposalsCount} đề xuất AI</p>
                {(impact.impactNotes || []).map((n, i) => <p key={i} className="text-slate-600 dark:text-slate-300">• {n}</p>)}
              </div>

              {!impact.canHardDelete ? (
                <div className="p-4 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-300 dark:border-red-800 space-y-2 text-red-800 dark:text-red-200">
                  <p className="font-black flex items-center gap-1.5"><AlertTriangle size={16} /> BỊ CHẶN XÓA VĨNH VIỄN</p>
                  {impact.blockReasons.map((r, i) => <p key={i} className="text-[12px]">• {r}</p>)}
                  <div className="pt-2 flex justify-end">
                    <button onClick={onClose} className="px-4 py-2 rounded-xl bg-slate-900 text-white text-[12px] font-bold">Đã hiểu</button>
                  </div>
                </div>
              ) : (
                <form onSubmit={handleHardDelete} className="space-y-3 pt-2 border-t border-slate-200 dark:border-slate-800">
                  <div>
                    <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1">Lý do xóa vĩnh viễn *</label>
                    <input
                      required
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="Nhập căn cứ xóa vĩnh viễn để lưu nhật ký kiểm toán..."
                      className="w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold uppercase text-red-600 mb-1">
                      Xác nhận bước 2: Gõ chính xác cụm từ <code>XOA VINH VIEN</code>
                    </label>
                    <input
                      required
                      value={confirmPhrase}
                      onChange={(e) => setConfirmPhrase(e.target.value)}
                      placeholder="XOA VINH VIEN"
                      className="w-full px-3 py-2 rounded-xl bg-red-50/40 dark:bg-red-950/20 border border-red-300 dark:border-red-800 font-mono font-bold"
                    />
                  </div>
                  <div className="flex justify-end gap-2 pt-2">
                    <button type="button" onClick={onClose} className="px-4 py-2 rounded-xl border font-bold">Hủy</button>
                    <button
                      type="submit"
                      disabled={submitting || confirmPhrase.trim().toUpperCase() !== 'XOA VINH VIEN'}
                      className="px-5 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white font-bold flex items-center gap-1.5 disabled:opacity-50"
                    >
                      {submitting ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                      Xác nhận xóa vĩnh viễn
                    </button>
                  </div>
                </form>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
