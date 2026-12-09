import { useState } from 'react';
import {
  Upload, Sparkles, ShieldAlert, CheckCircle2, XCircle, FileText,
  Cloud, Loader2, RefreshCw, AlertTriangle, CopyCheck, ExternalLink, Trash2,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { useAuth } from '../../context/AuthContext';
import { canManageDirectives } from '../../lib/permissions';
import {
  DOC_CLASSIFICATION_MAP,
  DOCUMENT_CATEGORIES,
  PROPOSAL_TYPE_LABELS,
  SECURITY_LEVELS,
  fmtDateVn,
} from '../../lib/directiveConstants';
import {
  analyzeDocumentWithAi,
  confirmAiProposal,
  deleteDirectiveDocument,
  intakeDirectiveDocument,
  rejectAiProposal,
  syncGdriveDocuments,
} from '../../services/directiveService';

export default function DirectiveDocumentsTab({
  documents = [],
  proposals = [],
  isLoading,
  onChanged,
  onOpenTask,
}) {
  const { profile } = useAuth();
  const canUpload = profile?.role !== 'viewer';
  const canSyncDrive = canManageDirectives(profile);

  // Multi-file upload form
  const [files, setFiles] = useState([]);
  const [category, setCategory] = useState('nghi_quyet_ket_luan');
  const [securityLevel, setSecurityLevel] = useState('noi_bo');
  const [allowAi, setAllowAi] = useState(false);
  const [docCode, setDocCode] = useState('');
  const [title, setTitle] = useState('');
  const [issuingAuthority, setIssuingAuthority] = useState('Ban Thường vụ Đảng ủy xã Trà Bồng');
  const [issuedDate, setIssuedDate] = useState(new Date().toISOString().slice(0, 10));
  const [manualText, setManualText] = useState('');
  const [uploading, setUploading] = useState(false);

  const [analyzingId, setAnalyzingId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [processingProposalId, setProcessingProposalId] = useState(null);
  const [syncingDrive, setSyncingDrive] = useState(false);
  const [selectedLibraryDocId, setSelectedLibraryDocId] = useState('');

  const isSecretSelected = ['mat', 'toi_mat', 'tuyet_mat'].includes(securityLevel);

  const handleIntakeSubmit = async (e) => {
    e.preventDefault();
    if (files.length === 0 && !title.trim() && !manualText.trim()) {
      return toast.error('Vui lòng chọn ít nhất 01 tệp hoặc nhập trích yếu / nội dung văn bản.');
    }

    setUploading(true);
    let successCount = 0;
    let dupCount = 0;
    let blockedCount = 0;
    let aiDoneCount = 0;

    try {
      const itemsToProcess = files.length > 0 ? files : [null];
      for (const f of itemsToProcess) {
        const res = await intakeDirectiveDocument({
          file: f,
          docCode: files.length <= 1 ? docCode : '',
          title: files.length <= 1 ? title : '',
          category,
          issuingAuthority,
          issuedDate,
          securityLevel,
          allowAiProcessing: !isSecretSelected && allowAi,
          extractedText: files.length <= 1 ? manualText : '',
          sourceType: f ? 'upload' : 'manual',
          profile,
        });

        if (res.blockedSecurity) {
          blockedCount++;
          toast.error(res.message, { duration: 6000 });
          continue;
        }
        if (res.isDuplicate) {
          dupCount++;
          toast(res.message, { icon: '♻️' });
          continue;
        }
        successCount++;

        // Nếu người dùng đã xác nhận phạm vi bảo mật cho phép AI phân tích ngay
        if (!isSecretSelected && allowAi && res.document?.id) {
          try {
            const aiRes = await analyzeDocumentWithAi({
              documentId: res.document.id,
              fileData: res.fileBase64 || null,
              mimeType: f?.type || '',
              extractedText: res.extractedText || '',
            });
            if (aiRes.status === 'completed' || aiRes.status === 'cached') aiDoneCount++;
          } catch (aiErr) {
            toast.error(`Văn bản "${res.document.title}" đã lưu kho nhưng AI phân tích lỗi: ${aiErr.message}`);
          }
        }
      }

      if (successCount > 0) {
        toast.success(
          `Đã tiếp nhận ${successCount} văn bản${aiDoneCount ? ` (AI phân tích xong ${aiDoneCount})` : ''}${dupCount ? `, bỏ qua ${dupCount} trùng lặp` : ''}.`
        );
      } else if (dupCount > 0 && blockedCount === 0) {
        toast('Tất cả tệp đã tồn tại trong hệ thống, không tạo bản sao thừa.', { icon: 'ℹ️' });
      }

      setFiles([]);
      setDocCode('');
      setTitle('');
      setManualText('');
      onChanged?.();
    } catch (err) {
      toast.error(err.message || 'Lỗi tiếp nhận văn bản');
    } finally {
      setUploading(false);
    }
  };

  const handleAnalyzeExisting = async (doc, forceReanalyze = false) => {
    if (['mat', 'toi_mat', 'tuyet_mat'].includes(doc.security_level)) {
      return toast.error('Tài liệu mật: hệ thống tuyệt đối chặn gửi tới AI API.');
    }

    let confirmAllow = Boolean(doc.allow_ai_processing);
    if (!confirmAllow) {
      const ok = window.confirm(
        `Xác nhận phạm vi bảo mật cho văn bản:\n"${doc.title}"\n\nVăn bản này KHÔNG thuộc bí mật nhà nước và được phép gửi AI đọc, phân loại, bóc tách nhiệm vụ?`
      );
      if (!ok) return;
      confirmAllow = true;
    }

    setAnalyzingId(doc.id);
    try {
      const res = await analyzeDocumentWithAi({
        documentId: doc.id,
        extractedText: doc.extracted_text || '',
        allowAiProcessing: confirmAllow,
        forceReanalyze,
      });
      if (res.blocked) {
        toast.error(res.message);
      } else if (res.fromCache) {
        toast.success(res.message);
      } else if (res.isDuplicate) {
        toast(res.message, { icon: '♻️' });
      } else {
        toast.success(`AI phân tích hoàn tất (${res.proposals?.length || 0} đề xuất chờ xác nhận)`);
      }
      onChanged?.();
    } catch (err) {
      toast.error(err.message || 'Lỗi AI phân tích văn bản');
    } finally {
      setAnalyzingId(null);
    }
  };

  const handleConfirmProposal = async (proposal) => {
    setProcessingProposalId(proposal.id);
    try {
      const res = await confirmAiProposal({ proposal, profile });
      toast.success('Đã xác nhận và áp dụng đề xuất AI vào sổ theo dõi');
      onChanged?.();
      if (res.appliedTaskId) {
        // Optional quick open
      }
    } catch (err) {
      toast.error(err.message);
    } finally {
      setProcessingProposalId(null);
    }
  };

  const handleRejectProposal = async (proposal) => {
    setProcessingProposalId(proposal.id);
    try {
      await rejectAiProposal({ proposalId: proposal.id, profile });
      toast.success('Đã bỏ qua đề xuất AI');
      onChanged?.();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setProcessingProposalId(null);
    }
  };

  const handleDeleteDocument = async (doc) => {
    const driveNote =
      doc.source_type === 'gdrive'
        ? '\n(Lưu ý: Chỉ xóa bản ghi khỏi kho Web App, KHÔNG xóa tệp gốc trên Google Drive.)'
        : doc.source_type === 'upload'
        ? '\n(Tệp đã tải lên trên kho lưu trữ riêng cũng sẽ được dọn sạch.)'
        : '';
    const confirmed = window.confirm(
      `Bạn có chắc muốn xóa văn bản "${doc.doc_code ? `[${doc.doc_code}] ` : ''}${doc.title}" khỏi Kho văn bản nguồn?${driveNote}\nCác nhiệm vụ chỉ đạo đã xác nhận trong sổ theo dõi sẽ KHÔNG bị mất.`
    );
    if (!confirmed) return;

    setDeletingId(doc.id);
    try {
      await deleteDirectiveDocument({ doc, profile });
      toast.success('Đã xóa văn bản khỏi kho nguồn');
      onChanged?.();
    } catch (err) {
      toast.error(err.message || 'Không thể xóa văn bản (chỉ Lãnh đạo VP/quản trị phân hệ có quyền xóa)');
    } finally {
      setDeletingId(null);
    }
  };

  const handleSyncDrive = async () => {
    setSyncingDrive(true);
    try {
      const res = await syncGdriveDocuments();
      if (!res.configured) {
        toast(res.message, { icon: '⚙️', duration: 5000 });
      } else {
        toast.success(res.message);
        onChanged?.();
      }
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSyncingDrive(false);
    }
  };

  const inputCls =
    'w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px] text-slate-800 dark:text-slate-100';

  return (
    <div className="space-y-5">
      {/* ── HÀNG ĐỢI ĐỀ XUẤT AI CHỜ VĂN PHÒNG XÁC NHẬN (Mục 5) ── */}
      {proposals.length > 0 && (
        <div className="bg-amber-50/70 dark:bg-amber-950/25 border border-amber-200 dark:border-amber-800/50 rounded-2xl p-4 sm:p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="text-[15px] font-black text-amber-900 dark:text-amber-200 flex items-center gap-2">
                <Sparkles size={17} /> Hàng đợi đề xuất AI chờ Văn phòng xác nhận ({proposals.length})
              </h3>
              <p className="text-[11px] text-amber-800/80 dark:text-amber-300/80">
                Mọi nhiệm vụ/liên kết do AI bóc tách đều có trích dẫn nguyên văn và vị trí trang/mục để Văn phòng kiểm tra trước khi ghi vào Sổ theo dõi.
              </p>
            </div>
          </div>

          <div className="space-y-3">
            {proposals.map((prop) => {
              const pData = prop.proposed_data || {};
              return (
                <div
                  key={prop.id}
                  className="bg-white dark:bg-[#0f172a] rounded-xl p-4 border border-amber-200/80 dark:border-slate-700 shadow-sm space-y-2.5"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2.5 py-0.5 rounded-md bg-blue-100 dark:bg-blue-900/40 text-blue-800 dark:text-blue-300 text-[10px] font-black uppercase">
                          {PROPOSAL_TYPE_LABELS[prop.proposal_type] || prop.proposal_type}
                        </span>
                        {prop.confidence != null && (
                          <span className="text-[10px] font-bold text-slate-500">
                            Độ tin cậy: {Math.round(Number(prop.confidence) * 100)}%
                          </span>
                        )}
                        <span className="text-[11px] text-slate-500">
                          Nguồn: <strong>{prop.document?.doc_code || prop.document?.title || 'Văn bản'}</strong>
                        </span>
                      </div>
                      <h4 className="text-[14px] font-extrabold text-slate-800 dark:text-white">
                        {pData.title || prop.target_task?.title || 'Đề xuất cập nhật từ văn bản nguồn'}
                      </h4>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        disabled={processingProposalId === prop.id}
                        onClick={() => handleConfirmProposal(prop)}
                        className="px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold flex items-center gap-1"
                      >
                        {processingProposalId === prop.id ? <Loader2 size={12} className="animate-spin" /> : <CheckCircle2 size={13} />}
                        Xác nhận áp dụng
                      </button>
                      <button
                        disabled={processingProposalId === prop.id}
                        onClick={() => handleRejectProposal(prop)}
                        className="px-3 py-1.5 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-red-50 text-slate-600 hover:text-red-600 text-[11px] font-bold flex items-center gap-1"
                      >
                        <XCircle size={13} /> Bỏ qua
                      </button>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[12px] text-slate-600 dark:text-slate-300">
                    <div>Chủ thể giao: <strong>{pData.issuing_body || '—'}</strong></div>
                    <div>Cơ quan chủ trì: <strong>{pData.lead_agency_name || prop.target_task?.lead_agency_name || '—'}</strong></div>
                    <div>Thời hạn: <strong>{fmtDateVn(pData.due_date || prop.target_task?.due_date)}</strong></div>
                  </div>

                  {pData.required_product && (
                    <p className="text-[12px] text-slate-600 dark:text-slate-300">
                      Sản phẩm yêu cầu: <strong>{pData.required_product}</strong>
                    </p>
                  )}

                  {prop.target_task && (
                    <div className="text-[11px] text-indigo-700 dark:text-indigo-300 bg-indigo-50 dark:bg-indigo-900/20 px-3 py-1.5 rounded-lg flex items-center justify-between">
                      <span>
                        Liên kết nhiệm vụ cũ: <strong>[{prop.target_task.task_code}] {prop.target_task.title}</strong>
                        {prop.target_task.tracking_closed ? ' (ĐÃ KẾT THÚC — chỉ gắn cờ xem xét mở lại)' : ''}
                      </span>
                      <button onClick={() => onOpenTask?.(prop.target_task.id)} className="underline font-bold ml-2">
                        Xem hồ sơ
                      </button>
                    </div>
                  )}

                  {prop.citation_quote && (
                    <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-800/70 border-l-3 border-amber-500 text-[11px]">
                      <span className="font-black text-amber-700 dark:text-amber-400">
                        Căn cứ trích dẫn ({prop.citation_location || 'Văn bản nguồn'}):
                      </span>{' '}
                      <span className="italic">“{prop.citation_quote}”</span>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* ── TIẾP NHẬN VĂN BẢN ĐẦU VÀO (Mục 4) ── */}
      {canUpload && (
        <form
          onSubmit={handleIntakeSubmit}
          className="bg-white dark:bg-[#0f172a] rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 shadow-sm space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-[15px] font-black text-slate-800 dark:text-white flex items-center gap-2">
                <Upload size={17} className="text-[#b91c1c]" /> Tiếp nhận nguồn văn bản đầu vào
              </h3>
              <p className="text-[11px] text-slate-500">
                Hỗ trợ tải nhiều tệp cùng lúc (PDF, DOCX, XLSX, TXT), chọn tài liệu từ kho hiện có hoặc đồng bộ thư mục Google Drive nguồn.
              </p>
            </div>
            {canSyncDrive && (
              <button
                type="button"
                onClick={handleSyncDrive}
                disabled={syncingDrive}
                className="px-3.5 py-2 rounded-xl bg-blue-50 dark:bg-blue-900/30 hover:bg-blue-100 text-blue-700 dark:text-blue-300 text-[12px] font-bold flex items-center gap-1.5"
              >
                {syncingDrive ? <Loader2 size={14} className="animate-spin" /> : <Cloud size={14} />}
                Đồng bộ Google Drive nguồn
              </button>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-[10px] font-black uppercase text-slate-500 mb-1">Nhóm văn bản *</label>
              <select className={inputCls} value={category} onChange={(e) => setCategory(e.target.value)}>
                {DOCUMENT_CATEGORIES.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-[10px] font-black uppercase text-slate-500 mb-1">Phạm vi bảo mật *</label>
              <select
                className={inputCls}
                value={securityLevel}
                onChange={(e) => {
                  const val = e.target.value;
                  setSecurityLevel(val);
                  if (['mat', 'toi_mat', 'tuyet_mat'].includes(val)) setAllowAi(false);
                }}
              >
                {SECURITY_LEVELS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
              </select>
            </div>
            <div>
              <label className="block text-[10px] font-black uppercase text-slate-500 mb-1">Số, ký hiệu văn bản</label>
              <input className={inputCls} value={docCode} onChange={(e) => setDocCode(e.target.value)} placeholder="VD: 15-KL/ĐU" />
            </div>
            <div>
              <label className="block text-[10px] font-black uppercase text-slate-500 mb-1">Ngày ban hành</label>
              <input type="date" className={inputCls} value={issuedDate} onChange={(e) => setIssuedDate(e.target.value)} />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-[10px] font-black uppercase text-slate-500 mb-1">Trích yếu / Tiêu đề văn bản</label>
              <input
                className={inputCls}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Để trống sẽ tự lấy theo tên tệp khi tải nhiều tệp..."
              />
            </div>
            <div>
              <label className="block text-[10px] font-black uppercase text-slate-500 mb-1">Cơ quan ban hành</label>
              <input className={inputCls} value={issuingAuthority} onChange={(e) => setIssuingAuthority(e.target.value)} />
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div className="p-3.5 rounded-xl border-2 border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/30 space-y-2">
              <label className="block text-[11px] font-black text-slate-700 dark:text-slate-200">
                Chọn một hoặc nhiều tệp từ máy tính (PDF, DOCX, XLSX, TXT)
              </label>
              <input
                type="file"
                multiple
                accept=".pdf,.doc,.docx,.xls,.xlsx,.txt,.md,.png,.jpg,.jpeg"
                onChange={(e) => setFiles(Array.from(e.target.files || []))}
                className="w-full text-[12px]"
              />
              {files.length > 0 && (
                <p className="text-[11px] font-bold text-blue-600">
                  Đã chọn {files.length} tệp: {files.map((f) => f.name).join(', ')}
                </p>
              )}
            </div>

            <div>
              <label className="block text-[10px] font-black uppercase text-slate-500 mb-1">
                Hoặc dán trực tiếp nội dung văn bản (tùy chọn / dùng khi không có tệp)
              </label>
              <textarea
                rows={3}
                className={inputCls}
                value={manualText}
                onChange={(e) => setManualText(e.target.value)}
                placeholder="Dán nội dung kết luận, nghị quyết, công văn chỉ đạo hoặc báo cáo..."
              />
            </div>
          </div>

          {isSecretSelected ? (
            <div className="p-3 rounded-xl bg-red-50 dark:bg-red-900/25 border border-red-200 dark:border-red-800 text-[12px] text-red-700 dark:text-red-300 flex items-center gap-2">
              <ShieldAlert size={16} className="shrink-0" />
              <span>
                <strong>Cảnh báo bảo mật:</strong> Tài liệu mức MẬT / TỐI MẬT / TUYỆT MẬT sẽ KHÔNG được tải tệp lên cloud và KHÔNG được gửi tới AI API. Chỉ lưu thông tin mục lục theo dõi nội bộ.
              </span>
            </div>
          ) : (
            <label className="flex items-start gap-2.5 p-3 rounded-xl bg-blue-50/60 dark:bg-blue-900/15 border border-blue-200 dark:border-blue-800/40 cursor-pointer text-[12px]">
              <input
                type="checkbox"
                checked={allowAi}
                onChange={(e) => setAllowAi(e.target.checked)}
                className="mt-0.5 w-4 h-4 rounded text-blue-600"
              />
              <span>
                <strong>Xác nhận phạm vi bảo mật:</strong> Văn bản KHÔNG thuộc phạm vi bí mật nhà nước, cho phép AI đọc ngữ nghĩa, phân loại 8 nhóm và bóc tách đề xuất nhiệm vụ có trích dẫn nguyên văn.
              </span>
            </label>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            {/* Chọn tài liệu từ kho hiện có */}
            <div className="flex items-center gap-2 flex-1 min-w-[240px]">
              <select
                className={inputCls}
                value={selectedLibraryDocId}
                onChange={(e) => setSelectedLibraryDocId(e.target.value)}
              >
                <option value="">— Hoặc chọn văn bản có sẵn trong kho để AI phân tích —</option>
                {documents
                  .filter((d) => !['mat', 'toi_mat', 'tuyet_mat'].includes(d.security_level))
                  .map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.doc_code ? `[${d.doc_code}] ` : ''}{d.title}
                    </option>
                  ))}
              </select>
              {selectedLibraryDocId && (
                <button
                  type="button"
                  onClick={() => {
                    const target = documents.find((d) => d.id === selectedLibraryDocId);
                    if (target) handleAnalyzeExisting(target, false);
                  }}
                  className="px-3 py-2 rounded-xl bg-indigo-600 text-white text-[11px] font-bold shrink-0"
                >
                  Phân tích
                </button>
              )}
            </div>

            <button
              type="submit"
              disabled={uploading}
              className="px-5 py-2.5 rounded-xl bg-[#b91c1c] hover:bg-[#991b1b] text-white text-[13px] font-extrabold flex items-center gap-2 shadow-sm disabled:opacity-60"
            >
              {uploading ? <Loader2 size={15} className="animate-spin" /> : <Upload size={15} />}
              <span>{allowAi && !isSecretSelected ? 'Tiếp nhận & AI phân tích' : 'Tiếp nhận vào kho'}</span>
            </button>
          </div>
        </form>
      )}

      {/* ── DANH SÁCH KHO VĂN BẢN ĐẦU VÀO ── */}
      <div className="bg-white dark:bg-[#0f172a] rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between">
          <h3 className="text-[14px] font-black text-slate-800 dark:text-white flex items-center gap-2">
            <FileText size={16} className="text-blue-600" /> Kho văn bản nguồn ({documents.length})
          </h3>
          <button onClick={onChanged} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500">
            <RefreshCw size={14} className={isLoading ? 'animate-spin' : ''} />
          </button>
        </div>

        {documents.length === 0 ? (
          <div className="p-10 text-center text-slate-400 text-[13px]">Chưa có văn bản đầu vào nào trong kho.</div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {documents.map((doc) => {
              const catLabel = DOCUMENT_CATEGORIES.find((c) => c.value === doc.category)?.label || doc.category;
              const clsMeta = doc.doc_classification ? DOC_CLASSIFICATION_MAP[doc.doc_classification] : null;
              const secMeta = SECURITY_LEVELS.find((s) => s.value === doc.security_level);
              const isSecret = ['mat', 'toi_mat', 'tuyet_mat'].includes(doc.security_level);

              return (
                <div key={doc.id} className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {doc.doc_code && (
                        <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-[11px] font-black text-slate-700 dark:text-slate-200">
                          {doc.doc_code}
                        </span>
                      )}
                      <span className={`px-2 py-0.5 rounded text-[10px] font-bold ${secMeta?.badge || 'bg-slate-100'}`}>
                        {secMeta?.label || doc.security_level}
                      </span>
                      {clsMeta && (
                        <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${clsMeta.color}`}>
                          {clsMeta.label}
                        </span>
                      )}
                      {doc.ai_status === 'completed' || doc.ai_status === 'confirmed' ? (
                        <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 text-[10px] font-bold flex items-center gap-1">
                          <CopyCheck size={11} /> Đã ghi nhớ kết quả AI
                        </span>
                      ) : doc.ai_status === 'blocked_security' ? (
                        <span className="px-2 py-0.5 rounded bg-red-100 text-red-700 text-[10px] font-bold flex items-center gap-1">
                          <ShieldAlert size={11} /> Chặn AI (Mật)
                        </span>
                      ) : doc.ai_status === 'failed' ? (
                        <span className="px-2 py-0.5 rounded bg-rose-50 text-rose-700 text-[10px] font-bold flex items-center gap-1">
                          <AlertTriangle size={11} /> AI lỗi (có thể nhập tay)
                        </span>
                      ) : null}
                    </div>

                    <p className="text-[13px] font-extrabold text-slate-800 dark:text-white">{doc.title}</p>
                    <p className="text-[11px] text-slate-500">
                      {catLabel} • {doc.issuing_authority || '—'} • Ngày BH: {fmtDateVn(doc.issued_date)}
                      {' • '}Nguồn:{' '}
                      <strong>
                        {doc.source_type === 'gdrive'
                          ? 'Google Drive'
                          : doc.source_type === 'upload'
                          ? 'Tải lên (Storage riêng)'
                          : 'Nhập trực tiếp'}
                      </strong>
                      {doc.content_sha256 ? ` • SHA-256: ${doc.content_sha256.slice(0, 10)}…` : ''}
                    </p>
                  </div>

                  <div className="flex items-center gap-2 shrink-0 flex-wrap">
                    {doc.storage_url && !isSecret && (
                      <a
                        href={doc.storage_url}
                        target="_blank"
                        rel="noreferrer"
                        className="px-2.5 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[11px] font-bold flex items-center gap-1"
                      >
                        Mở tệp <ExternalLink size={12} />
                      </a>
                    )}
                    {canUpload && !isSecret && (
                      <button
                        disabled={analyzingId === doc.id}
                        onClick={() => handleAnalyzeExisting(doc, false)}
                        className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11px] font-bold flex items-center gap-1"
                      >
                        {analyzingId === doc.id ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
                        {doc.ai_status === 'completed' || doc.ai_status === 'confirmed'
                          ? 'Xem cache AI'
                          : !doc.allow_ai_processing
                          ? 'Xác nhận phi mật & AI phân tích'
                          : 'AI phân tích'}
                      </button>
                    )}
                    {canSyncDrive && (
                      <button
                        disabled={deletingId === doc.id}
                        onClick={() => handleDeleteDocument(doc)}
                        title="Xóa văn bản khỏi kho nguồn"
                        className="px-2.5 py-1.5 rounded-lg bg-red-50 dark:bg-red-900/25 hover:bg-red-600 text-red-600 dark:text-red-400 hover:text-white text-[11px] font-bold flex items-center gap-1 transition-colors disabled:opacity-50"
                      >
                        {deletingId === doc.id ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
                        Xóa
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
