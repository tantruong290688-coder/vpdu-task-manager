import { useEffect, useMemo, useState } from 'react';
import {
  Upload, Sparkles, ShieldAlert, CheckCircle2, XCircle, FileText,
  Cloud, Loader2, RefreshCw, AlertTriangle, ExternalLink, Trash2,
  Edit3, FolderOpen, Settings, ChevronDown, ChevronUp, CheckCheck, RotateCcw,
} from 'lucide-react';
import toast from 'react-hot-toast';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { useResizableColumns } from '../../hooks/useResizableColumns';
import { canManageDirectives } from '../../lib/permissions';
import {
  DOC_CLASSIFICATION_MAP,
  ISSUING_BODIES,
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

const DOC_DEFAULT_WIDTHS = {
  stt: 54,
  code: 120,
  type: 160,
  title: 380,
  source: 135,
  tasks: 135,
  file: 185,
};

const DOC_MIN_WIDTHS = {
  stt: 44,
  code: 85,
  type: 110,
  title: 180,
  source: 95,
  tasks: 95,
  file: 120,
};

const DOC_COLUMNS = [
  { key: 'stt', label: 'STT', align: 'center' },
  { key: 'code', label: 'Số hiệu', align: 'center' },
  { key: 'type', label: 'Loại văn bản', align: 'center' },
  { key: 'title', label: 'Trích yếu nội dung văn bản', align: 'left' },
  { key: 'source', label: 'Nguồn & Ngày', align: 'center' },
  { key: 'tasks', label: 'Nhiệm vụ gắn', align: 'center' },
  { key: 'file', label: 'File văn bản & Thao tác', align: 'center' },
];

export default function DirectiveDocumentsTab({
  documents = [],
  proposals = [],
  tasks = [],
  agencies = [],
  isLoading,
  onChanged,
  onOpenTask,
  onOpenSettings,
}) {
  const { profile } = useAuth();
  const canUpload = profile?.role !== 'viewer';
  const canSyncDrive = canManageDirectives(profile);

  const {
    widths: docColWidths,
    totalWidth: docTableMinWidth,
    resizingCol: docResizingCol,
    isCustomized: isDocColCustomized,
    startResize: startDocResize,
    resetColumn: resetDocCol,
    resetAll: resetAllDocCols,
  } = useResizableColumns('vpdu_directive_docs_col_widths_v1', DOC_DEFAULT_WIDTHS, DOC_MIN_WIDTHS);

  const [files, setFiles] = useState([]);
  const [securityLevel, setSecurityLevel] = useState('noi_bo');
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [docCode, setDocCode] = useState('');
  const [title, setTitle] = useState('');
  const [manualText, setManualText] = useState('');
  const [uploading, setUploading] = useState(false);

  const [analyzingId, setAnalyzingId] = useState(null);
  const [deletingId, setDeletingId] = useState(null);
  const [selectedDocIds, setSelectedDocIds] = useState([]);
  const [bulkDeletingDocs, setBulkDeletingDocs] = useState(false);
  const [processingProposalId, setProcessingProposalId] = useState(null);
  const [confirmingAll, setConfirmingAll] = useState(false);
  const [syncingDrive, setSyncingDrive] = useState(false);
  const [editingProposalId, setEditingProposalId] = useState(null);
  const [proposalDrafts, setProposalDrafts] = useState({});
  const [showAllProposals, setShowAllProposals] = useState(false);
  const [driveCfg, setDriveCfg] = useState(null);

  useEffect(() => {
    supabase
      .from('directive_system_settings')
      .select('value')
      .eq('key', 'gdrive_source')
      .maybeSingle()
      .then(({ data }) => {
        if (data?.value) setDriveCfg(data.value);
      });
  }, [syncingDrive]);

  const isSecretSelected = ['mat', 'toi_mat', 'tuyet_mat'].includes(securityLevel);

  const handleSyncDrive = async () => {
    setSyncingDrive(true);
    try {
      const res = await syncGdriveDocuments();
      if (!res.configured) {
        toast(res.message, { icon: '⚙️', duration: 5000 });
        onOpenSettings?.();
      } else {
        toast.success(res.message, { duration: 5000 });
        onChanged?.();
      }
    } catch (err) {
      toast.error(err.message);
    } finally {
      setSyncingDrive(false);
    }
  };

  const handleQuickUpload = async (e) => {
    e.preventDefault();
    if (files.length === 0 && !title.trim() && !manualText.trim()) {
      return toast.error('Vui lòng chọn ít nhất 01 tệp văn bản.');
    }

    setUploading(true);
    let uploaded = 0;
    let proposalCount = 0;
    let dupCount = 0;

    try {
      const items = files.length > 0 ? files : [null];
      for (const f of items) {
        const res = await intakeDirectiveDocument({
          file: f,
          docCode: files.length <= 1 ? docCode : '',
          title: files.length <= 1 ? title : '',
          category: 'nghi_quyet_ket_luan',
          issuingAuthority: 'Ban Thường vụ Đảng ủy xã Trà Bồng',
          issuedDate: new Date().toISOString().slice(0, 10),
          securityLevel,
          allowAiProcessing: !isSecretSelected,
          extractedText: files.length <= 1 ? manualText : '',
          sourceType: f ? 'upload' : 'manual',
          profile,
        });

        if (res.blockedSecurity) {
          toast.error(res.message, { duration: 5000 });
          continue;
        }
        if (res.isDuplicate) {
          dupCount++;
          continue;
        }
        uploaded++;

        if (!isSecretSelected && res.document?.id) {
          try {
            const aiRes = await analyzeDocumentWithAi({
              documentId: res.document.id,
              fileData: res.fileBase64 || null,
              mimeType: f?.type || '',
              extractedText: res.extractedText || '',
              allowAiProcessing: true,
            });
            proposalCount += aiRes.proposals?.length || 0;
          } catch (aiErr) {
            toast.error(`Đã lưu "${res.document.title}" nhưng AI lỗi: ${aiErr.message}`);
          }
        }
      }

      if (uploaded > 0) {
        const parts = [`Đã xử lý ${uploaded} văn bản`];
        if (proposalCount > 0) parts.push(`${proposalCount} đề xuất chờ xác nhận`);
        if (dupCount > 0) parts.push(`bỏ qua ${dupCount} trùng`);
        toast.success(parts.join(' • '), { duration: 5000 });
      } else if (dupCount > 0) {
        toast('Văn bản đã tồn tại trong thư mục, không tạo bản sao.', { icon: 'ℹ️' });
      }

      setFiles([]);
      setDocCode('');
      setTitle('');
      setManualText('');
      onChanged?.();
    } catch (err) {
      toast.error(err.message || 'Lỗi tải văn bản');
    } finally {
      setUploading(false);
    }
  };

  const handleAnalyzeExisting = async (doc, forceReanalyze = false) => {
    if (['mat', 'toi_mat', 'tuyet_mat'].includes(doc.security_level)) {
      return toast.error('Tài liệu mật: tuyệt đối không gửi tới AI.');
    }
    setAnalyzingId(doc.id);
    try {
      const res = await analyzeDocumentWithAi({
        documentId: doc.id,
        extractedText: doc.extracted_text || '',
        allowAiProcessing: true,
        forceReanalyze,
      });
      if (res.blocked) {
        toast.error(res.message);
      } else {
        toast.success(`AI đã phân tích xong: ${res.proposals?.length || 0} đề xuất chờ xác nhận.`);
      }
      onChanged?.();
    } catch (err) {
      toast.error(err.message || 'Lỗi phân tích AI');
    } finally {
      setAnalyzingId(null);
    }
  };

  const handleConfirmProposal = async (proposal) => {
    setProcessingProposalId(proposal.id);
    try {
      const editedData = editingProposalId === proposal.id ? proposalDrafts[proposal.id] : null;
      await confirmAiProposal({ proposal, editedData, profile });
      toast.success('Đã xác nhận cập nhật vào Sổ theo dõi');
      if (editingProposalId === proposal.id) setEditingProposalId(null);
      onChanged?.();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setProcessingProposalId(null);
    }
  };

  const handleConfirmAll = async () => {
    const actionable = proposals.filter((p) => p.proposal_type !== 'informational');
    if (actionable.length === 0) return;
    setConfirmingAll(true);
    let ok = 0;
    try {
      for (const p of actionable) {
        try {
          await confirmAiProposal({ proposal: p, editedData: proposalDrafts[p.id] || null, profile });
          ok++;
        } catch {
          // continue
        }
      }
      toast.success(`Đã xác nhận ${ok}/${actionable.length} đề xuất`);
      onChanged?.();
    } finally {
      setConfirmingAll(false);
    }
  };

  const handleRejectProposal = async (proposal) => {
    setProcessingProposalId(proposal.id);
    try {
      await rejectAiProposal({ proposalId: proposal.id, profile });
      toast.success('Đã bỏ qua đề xuất');
      onChanged?.();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setProcessingProposalId(null);
    }
  };

  const visibleDocIdSet = useMemo(() => new Set(documents.map((d) => d.id)), [documents]);
  const effectiveDocSelectedIds = useMemo(
    () => selectedDocIds.filter((id) => visibleDocIdSet.has(id)),
    [selectedDocIds, visibleDocIdSet]
  );
  const selectedDocIdSet = useMemo(() => new Set(effectiveDocSelectedIds), [effectiveDocSelectedIds]);
  const allDocsSelected = documents.length > 0 && effectiveDocSelectedIds.length === documents.length;

  const toggleDocRow = (id) => {
    setSelectedDocIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const toggleAllDocs = () => {
    if (allDocsSelected) setSelectedDocIds([]);
    else setSelectedDocIds(documents.map((d) => d.id));
  };

  const handleBulkDeleteDocuments = async () => {
    const selectedDocs = documents.filter((d) => selectedDocIdSet.has(d.id));
    if (!selectedDocs.length) return;
    const hasGdrive = selectedDocs.some((d) => d.source_type === 'gdrive');
    const ok = window.confirm(
      `Bạn có chắc muốn xóa ${selectedDocs.length} văn bản đã chọn khỏi danh sách?${
        hasGdrive ? '\n(Các tệp đồng bộ từ Google Drive chỉ xóa khỏi ứng dụng, KHÔNG xóa tệp gốc trên Drive.)' : ''
      }`
    );
    if (!ok) return;

    setBulkDeletingDocs(true);
    let deleted = 0;
    let failed = 0;
    try {
      for (const doc of selectedDocs) {
        try {
          await deleteDirectiveDocument({ doc, profile });
          deleted++;
        } catch {
          failed++;
        }
      }
      if (deleted > 0) {
        toast.success(`Đã xóa ${deleted}/${selectedDocs.length} văn bản${failed ? ` (${failed} lỗi)` : ''}`);
        setSelectedDocIds([]);
        onChanged?.();
      } else {
        toast.error('Không thể xóa các văn bản đã chọn.');
      }
    } finally {
      setBulkDeletingDocs(false);
    }
  };

  const handleDeleteDocument = async (doc) => {
    const ok = window.confirm(
      `Xóa "${doc.title}" khỏi danh sách?${doc.source_type === 'gdrive' ? '\n(Chỉ xóa trên ứng dụng, tệp gốc trên Google Drive vẫn giữ nguyên.)' : ''}`
    );
    if (!ok) return;
    setDeletingId(doc.id);
    try {
      await deleteDirectiveDocument({ doc, profile });
      toast.success('Đã xóa văn bản');
      onChanged?.();
    } catch (err) {
      toast.error(err.message);
    } finally {
      setDeletingId(null);
    }
  };

  const inputCls =
    'w-full px-3 py-2 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-[12px]';

  return (
    <div className="space-y-4">
      {/* 2 cách nạp văn bản cạnh nhau: Google Drive & Tải tệp từ máy */}
      {canUpload && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-3.5">
          {/* Thẻ Google Drive nguồn */}
          <div className="bg-blue-50/70 dark:bg-blue-950/25 border border-blue-200 dark:border-blue-800/60 rounded-2xl p-4 flex flex-col justify-between gap-3">
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[15px] font-bold text-blue-950 dark:text-blue-100 flex items-center gap-2">
                  <Cloud size={18} className="text-blue-600" /> Thư mục Google Drive nguồn
                </h3>
                {canSyncDrive && (
                  <button
                    type="button"
                    onClick={onOpenSettings}
                    className="text-[11px] font-bold text-blue-700 dark:text-blue-300 hover:underline flex items-center gap-1"
                  >
                    <Settings size={12} /> Cấu hình
                  </button>
                )}
              </div>
              <p className="text-[13px] text-blue-900/80 dark:text-blue-200/80 leading-relaxed">
                Bỏ văn bản vào Drive rồi bấm <strong>Đồng bộ</strong>: hệ thống nhận kết quả <strong>Claude đã phân tích</strong>, văn bản còn lại do Gemini đọc. Tất cả chờ Văn phòng <strong>xác nhận</strong> trước khi vào Sổ theo dõi.
              </p>
              {driveCfg?.folder_id && (
                <p className="text-[12px] text-blue-800/75 dark:text-blue-300/75">
                  Thư mục: <strong>{driveCfg.folder_name || driveCfg.folder_id}</strong>
                  {driveCfg.last_synced_at && ` • Đồng bộ lúc ${new Date(driveCfg.last_synced_at).toLocaleString('vi-VN')}`}
                </p>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {driveCfg?.folder_id && (
                <a
                  href={`https://drive.google.com/drive/folders/${driveCfg.folder_id}`}
                  target="_blank"
                  rel="noreferrer"
                  className="px-3.5 py-2 rounded-xl bg-white dark:bg-slate-800 border border-blue-200 dark:border-slate-700 text-blue-700 dark:text-blue-300 text-[12px] font-bold flex items-center gap-1.5 hover:bg-blue-50"
                >
                  <FolderOpen size={14} /> Mở Google Drive
                </a>
              )}
              {canSyncDrive && (
                <button
                  type="button"
                  onClick={handleSyncDrive}
                  disabled={syncingDrive}
                  className="px-4 py-2 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-[13px] font-semibold flex items-center gap-1.5 shadow-sm disabled:opacity-60 whitespace-nowrap"
                >
                  {syncingDrive ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
                  Đồng bộ
                </button>
              )}
            </div>
          </div>

          {/* Thẻ tải tệp trực tiếp từ máy tính */}
          <form
            onSubmit={handleQuickUpload}
            className="bg-white dark:bg-[#0f172a] border border-slate-200 dark:border-slate-800 rounded-2xl p-4 shadow-sm flex flex-col justify-between gap-3"
          >
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-[15px] font-bold text-slate-800 dark:text-white flex items-center gap-2">
                  <Upload size={17} className="text-[#b91c1c]" /> Hoặc tải tệp trực tiếp từ máy tính
                </h3>
                <button
                  type="button"
                  onClick={() => setShowAdvanced((v) => !v)}
                  className="text-[11px] font-bold text-slate-500 hover:text-slate-800 flex items-center gap-0.5"
                >
                  Tùy chọn {showAdvanced ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                </button>
              </div>
              <input
                type="file"
                multiple
                accept=".pdf,.doc,.docx,.xls,.xlsx,.txt,.md,.png,.jpg,.jpeg"
                onChange={(e) => setFiles(Array.from(e.target.files || []))}
                className="w-full text-[12px] p-2.5 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/40"
              />
              {files.length > 0 && (
                <p className="text-[11px] font-bold text-blue-600 truncate">
                  Đã chọn {files.length} tệp: {files.map((f) => f.name).join(', ')}
                </p>
              )}

              {showAdvanced && (
                <div className="space-y-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <select
                      className={inputCls}
                      value={securityLevel}
                      onChange={(e) => setSecurityLevel(e.target.value)}
                    >
                      {SECURITY_LEVELS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
                    </select>
                    <input
                      className={inputCls}
                      value={docCode}
                      onChange={(e) => setDocCode(e.target.value)}
                      placeholder="Số ký hiệu (tùy chọn)"
                    />
                  </div>
                  <input
                    className={inputCls}
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="Trích yếu (để trống tự lấy theo tên tệp)"
                  />
                  <textarea
                    rows={2}
                    className={inputCls}
                    value={manualText}
                    onChange={(e) => setManualText(e.target.value)}
                    placeholder="Hoặc dán nội dung văn bản..."
                  />
                </div>
              )}
            </div>

            <div className="flex items-center justify-between gap-2">
              {isSecretSelected ? (
                <span className="text-[11px] font-bold text-red-600 flex items-center gap-1">
                  <ShieldAlert size={13} /> Tài liệu MẬT: không gửi AI
                </span>
              ) : (
                <span className="text-[11px] text-slate-500">Chỉ tải văn bản không mật (PDF, Word, Excel)</span>
              )}
              <button
                type="submit"
                disabled={uploading}
                className="px-4 py-2 rounded-xl bg-[#b91c1c] hover:bg-[#991b1b] text-white text-[13px] font-semibold flex items-center gap-1.5 shadow-sm disabled:opacity-60 shrink-0 whitespace-nowrap"
              >
                {uploading ? <Loader2 size={14} className="animate-spin" /> : <Sparkles size={14} />}
                {isSecretSelected ? 'Lưu mục lục' : 'Tải lên & Phân tích'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Hàng đợi chờ xác nhận: mọi kết quả AI (Gemini, Claude) đều qua bước này */}
      {proposals.length > 0 && (
        <div className="bg-amber-50/40 dark:bg-amber-950/20 border border-amber-200/80 dark:border-amber-800/50 rounded-2xl p-4 sm:p-5 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div>
              <h3 className="text-[15px] font-bold text-slate-800 dark:text-amber-100 flex items-center gap-2">
                <AlertTriangle size={17} className="text-amber-600 shrink-0" />
                <span>Cần Văn phòng xác nhận ({proposals.length})</span>
              </h3>
              <p className="text-[12.5px] text-slate-600 dark:text-slate-400 mt-0.5">
                Kết quả AI phân tích. Đối chiếu trích dẫn, sửa cơ quan, thời hạn nếu cần rồi bấm xác nhận để đưa vào Sổ theo dõi.
              </p>
            </div>
            {proposals.filter((p) => p.proposal_type !== 'informational').length >= 2 && (
              <button
                type="button"
                disabled={confirmingAll}
                onClick={handleConfirmAll}
                className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-[13px] font-semibold flex items-center gap-1.5 shadow-sm whitespace-nowrap"
              >
                {confirmingAll ? <Loader2 size={14} className="animate-spin" /> : <CheckCheck size={15} />}
                Xác nhận tất cả
              </button>
            )}
          </div>

          <datalist id="directive-agency-names">
            {agencies.map((a) => <option key={a.id} value={a.name} />)}
          </datalist>
          <div className="space-y-2.5">
            {(showAllProposals ? proposals : proposals.slice(0, 6)).map((prop) => {
              const isEdit = editingProposalId === prop.id;
              const pData = isEdit ? proposalDrafts[prop.id] || {} : prop.proposed_data || {};
              const updateDraft = (k, v) =>
                setProposalDrafts((prev) => ({
                  ...prev,
                  [prop.id]: { ...(prev[prop.id] || prop.proposed_data || {}), [k]: v },
                }));

              return (
                <div key={prop.id} className="bg-white dark:bg-[#0f172a] rounded-xl px-4 py-3.5 border border-slate-200/90 dark:border-slate-700 shadow-xs space-y-2">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2.5 py-0.5 rounded-md bg-blue-50 dark:bg-blue-900/40 text-blue-700 dark:text-blue-300 text-[11.5px] font-medium">
                          {PROPOSAL_TYPE_LABELS[prop.proposal_type] || prop.proposal_type}
                        </span>
                        <span className="text-[12.5px] text-slate-500 dark:text-slate-400 font-medium">
                          {prop.document?.doc_code || prop.document?.title}
                        </span>
                        {prop.document?.ai_model && (
                          <span className="text-[11.5px] text-slate-400">
                            {/^claude/i.test(prop.document.ai_model) ? 'Claude phân tích' : 'Gemini phân tích'}
                          </span>
                        )}
                      </div>
                      {!isEdit && (
                        <p className="text-[14.5px] font-semibold text-slate-900 dark:text-slate-100 leading-relaxed">
                          {pData.title || prop.target_task?.title || 'Đề xuất cập nhật'}
                        </p>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => {
                          if (isEdit) setEditingProposalId(null);
                          else {
                            setEditingProposalId(prop.id);
                            setProposalDrafts((prev) => ({ ...prev, [prop.id]: { ...(prop.proposed_data || {}) } }));
                          }
                        }}
                        className="px-3 py-1.5 rounded-lg bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-700 dark:text-slate-200 text-[12.5px] font-medium flex items-center gap-1 whitespace-nowrap"
                      >
                        <Edit3 size={13} /> {isEdit ? 'Hủy' : 'Sửa'}
                      </button>
                      <button
                        type="button"
                        disabled={processingProposalId === prop.id}
                        onClick={() => handleConfirmProposal(prop)}
                        className="px-3.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[12.5px] font-semibold flex items-center gap-1 whitespace-nowrap"
                      >
                        {processingProposalId === prop.id ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle2 size={14} />}
                        Xác nhận
                      </button>
                      <button
                        type="button"
                        disabled={processingProposalId === prop.id}
                        onClick={() => handleRejectProposal(prop)}
                        className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50"
                        title="Bỏ qua"
                      >
                        <XCircle size={16} />
                      </button>
                    </div>
                  </div>

                  {isEdit ? (
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                      <input className={`${inputCls} sm:col-span-3 text-[13px]`} value={pData.title || ''} onChange={(e) => updateDraft('title', e.target.value)} placeholder="Nội dung nhiệm vụ" />
                      <select className={`${inputCls} text-[13px]`} value={pData.issuing_body || 'Ban Thường vụ Đảng ủy'} onChange={(e) => updateDraft('issuing_body', e.target.value)}>
                        {ISSUING_BODIES.map((b) => <option key={b} value={b}>{b}</option>)}
                      </select>
                      <input className={`${inputCls} text-[13px]`} value={pData.lead_agency_name || ''} onChange={(e) => updateDraft('lead_agency_name', e.target.value)} placeholder="Cơ quan tham mưu" list="directive-agency-names" />
                      <input type="date" className={`${inputCls} text-[13px]`} value={pData.due_date || ''} onChange={(e) => updateDraft('due_date', e.target.value)} />
                    </div>
                  ) : (
                    <p className="text-[13px] text-slate-600 dark:text-slate-400 leading-relaxed">
                      Cơ quan: <span className="font-medium text-slate-800 dark:text-slate-200">{pData.lead_agency_name || prop.target_task?.lead_agency_name || 'Chưa ghi rõ'}</span>
                      {' · '}Hạn: <span className="font-medium text-slate-800 dark:text-slate-200 tabular-nums">{fmtDateVn(pData.due_date || prop.target_task?.due_date)}</span>
                      {pData.deadline_text ? <span className="text-slate-500"> (văn bản ghi: {pData.deadline_text})</span> : ''}
                      {pData.required_product ? <> · Sản phẩm: <span className="font-medium text-slate-800 dark:text-slate-200">{pData.required_product}</span></> : ''}
                    </p>
                  )}
                  {prop.citation_quote && (
                    <p className="text-[12.5px] text-slate-600 dark:text-slate-400 leading-relaxed border-l-2 border-slate-300 dark:border-slate-600 pl-2.5">
                      “{prop.citation_quote}”{prop.citation_location ? ` (${prop.citation_location})` : ''}
                    </p>
                  )}
                  {(pData.clarification_note || (prop.proposal_type === 'informational' && prop.rationale)) && (
                    <p className="text-[12.5px] text-amber-800 dark:text-amber-300 leading-relaxed">
                      Lưu ý: {pData.clarification_note || prop.rationale}
                    </p>
                  )}
                </div>
              );
            })}
          </div>

          {proposals.length > 6 && (
            <div className="text-center pt-1">
              <button
                type="button"
                onClick={() => setShowAllProposals((v) => !v)}
                className="px-4 py-1.5 rounded-xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-[12.5px] font-medium hover:bg-slate-50"
              >
                {showAllProposals ? 'Thu gọn bớt' : `Xem thêm ${proposals.length - 6} mục khác`}
              </button>
            </div>
          )}
        </div>
      )}

      {/* Danh sách văn bản trong thư mục — DẠNG BẢNG Ô LƯỚI KÉO GIÃN CỘT */}
      <div className="bg-white dark:bg-[#0f172a] rounded-xl border border-slate-200 dark:border-slate-700 shadow-sm overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-700 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70 dark:bg-slate-800/40">
          <div>
            <h3 className="text-[14.5px] font-bold text-slate-800 dark:text-white flex items-center gap-2">
              <FileText size={16} className="text-blue-600" /> Danh sách văn bản đã đồng bộ ({documents.length})
            </h3>
            <p className="text-[11.5px] text-slate-500 mt-0.5 hidden lg:block">
              Kéo đường kẻ trên thanh tiêu đề để giãn rộng/thu hẹp từng cột theo nhu cầu
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            {isDocColCustomized && (
              <button
                type="button"
                onClick={resetAllDocCols}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 text-[11.5px] font-medium"
              >
                <RotateCcw size={12} /> Đặt lại cột
              </button>
            )}
            <button
              type="button"
              onClick={onChanged}
              className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 text-slate-500"
              title="Làm mới"
            >
              <RefreshCw size={14} className={isLoading ? 'animate-spin' : ''} />
            </button>
          </div>
        </div>

        {canSyncDrive && effectiveDocSelectedIds.length > 0 && (
          <div className="px-4 py-2.5 bg-red-50 dark:bg-red-950/35 border-b border-red-200 dark:border-red-800 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[13px] font-semibold text-red-800 dark:text-red-200">
              Đã chọn <strong className="tabular-nums">{effectiveDocSelectedIds.length}</strong> / {documents.length} văn bản
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setSelectedDocIds([])}
                disabled={bulkDeletingDocs}
                className="px-3 py-1 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 text-[12px] font-medium hover:bg-slate-50"
              >
                Bỏ chọn
              </button>
              <button
                type="button"
                disabled={bulkDeletingDocs}
                onClick={handleBulkDeleteDocuments}
                className="px-3.5 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[12px] font-semibold flex items-center gap-1.5 disabled:opacity-60"
              >
                {bulkDeletingDocs ? <Loader2 size={13} className="animate-spin" /> : <Trash2 size={13} />}
                {bulkDeletingDocs ? 'Đang xóa...' : `Xóa đã chọn (${effectiveDocSelectedIds.length})`}
              </button>
            </div>
          </div>
        )}

        {documents.length === 0 ? (
          <div className="p-8 text-center text-slate-400 text-[13px]">Chưa có văn bản nào.</div>
        ) : (
          <>
            {/* BẢNG Ô LƯỚI DESKTOP */}
            <div className="hidden lg:block overflow-x-auto">
              <table
                className="w-full table-fixed text-left border-collapse"
                style={{ minWidth: `${docTableMinWidth + (canSyncDrive ? 44 : 0)}px` }}
              >
                <colgroup>
                  {canSyncDrive && <col style={{ width: '44px' }} />}
                  {DOC_COLUMNS.map((col) => (
                    <col key={col.key} style={{ width: `${docColWidths[col.key]}px` }} />
                  ))}
                </colgroup>
                <thead>
                  <tr className="bg-slate-100/95 dark:bg-slate-800 text-slate-800 dark:text-slate-100 text-[13px] font-semibold select-none">
                    {canSyncDrive && (
                      <th className="py-3 px-2 border border-slate-200 dark:border-slate-700 text-center align-middle">
                        <input
                          type="checkbox"
                          checked={allDocsSelected}
                          ref={(el) => {
                            if (el) el.indeterminate = effectiveDocSelectedIds.length > 0 && !allDocsSelected;
                          }}
                          onChange={toggleAllDocs}
                          title={allDocsSelected ? 'Bỏ chọn tất cả' : 'Chọn tất cả'}
                          className="w-4 h-4 rounded border-slate-300 text-[#b91c1c] cursor-pointer align-middle"
                        />
                      </th>
                    )}
                    {DOC_COLUMNS.map((col) => (
                      <th
                        key={col.key}
                        className={`relative py-3 px-3 border border-slate-200 dark:border-slate-700 align-middle ${
                          col.align === 'center' ? 'text-center' : 'text-left'
                        }`}
                      >
                        <span className="block truncate">{col.label}</span>
                        <div
                          role="separator"
                          aria-orientation="vertical"
                          title="Kéo trái/phải để thay đổi độ rộng cột · Nhấp đúp để đặt lại"
                          onMouseDown={(e) => startDocResize(col.key, e)}
                          onDoubleClick={(e) => {
                            e.stopPropagation();
                            resetDocCol(col.key);
                          }}
                          className="group absolute top-0 right-0 h-full w-2.5 cursor-col-resize z-10 flex justify-end"
                        >
                          <span
                            className={`w-[2px] h-full transition-colors ${
                              docResizingCol === col.key
                                ? 'bg-blue-600'
                                : 'bg-transparent group-hover:bg-blue-400'
                            }`}
                          />
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {documents.map((doc, idx) => {
                    const clsMeta = doc.doc_classification ? DOC_CLASSIFICATION_MAP[doc.doc_classification] : null;
                    const isSecret = ['mat', 'toi_mat', 'tuyet_mat'].includes(doc.security_level);
                    const hasAiDone = doc.ai_status === 'completed' || doc.ai_status === 'confirmed';
                    const createdTasks = tasks.filter((t) => t.source_document_id === doc.id);
                    const isOutputDoc = ['result_report', 'evidence_submission'].includes(doc.doc_classification);
                    const isSelected = selectedDocIdSet.has(doc.id);

                    return (
                      <tr
                        key={doc.id}
                        className={`hover:bg-blue-50/35 dark:hover:bg-slate-800/40 align-top ${
                          isSelected
                            ? 'bg-red-50/55 dark:bg-red-950/25'
                            : idx % 2 === 1
                            ? 'bg-slate-50/40 dark:bg-slate-900/20'
                            : 'bg-white dark:bg-[#0f172a]'
                        }`}
                      >
                        {canSyncDrive && (
                          <td className="py-3 px-2 border border-slate-200 dark:border-slate-700 text-center align-middle">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => toggleDocRow(doc.id)}
                              aria-label={`Chọn văn bản ${doc.title}`}
                              className="w-4 h-4 rounded border-slate-300 text-[#b91c1c] cursor-pointer align-middle"
                            />
                          </td>
                        )}
                        <td className="py-3 px-2 border border-slate-200 dark:border-slate-700 text-center text-[13px] text-slate-600 dark:text-slate-300 tabular-nums align-middle">
                          {idx + 1}
                        </td>
                        <td className="py-3 px-2.5 border border-slate-200 dark:border-slate-700 text-center text-[13px] font-medium text-slate-700 dark:text-slate-200 break-words">
                          {doc.doc_code || '—'}
                        </td>
                        <td className="py-3 px-2.5 border border-slate-200 dark:border-slate-700 text-center">
                          <div className="flex flex-col items-center gap-1">
                            {isOutputDoc ? (
                              <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[11.5px] font-medium">
                                Văn bản hoàn thành
                              </span>
                            ) : clsMeta ? (
                              <span className={`px-2 py-0.5 rounded text-[11.5px] font-medium border ${clsMeta.color}`}>
                                {clsMeta.label}
                              </span>
                            ) : (
                              <span className="text-[12px] text-slate-400">Chưa phân loại</span>
                            )}
                            {isSecret && (
                              <span className="px-2 py-0.5 rounded bg-red-100 text-red-700 text-[11px] font-medium">Mật</span>
                            )}
                            {doc.ai_status === 'failed' && (
                              <span className="px-2 py-0.5 rounded bg-rose-50 text-rose-700 text-[11px] font-medium">Chưa đọc được</span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-3.5 border border-slate-200 dark:border-slate-700 text-[13.5px] font-medium text-slate-900 dark:text-slate-100 leading-relaxed break-words">
                          {doc.title}
                        </td>
                        <td className="py-3 px-2.5 border border-slate-200 dark:border-slate-700 text-center text-[12.5px] text-slate-600 dark:text-slate-300">
                          <p className="font-medium">{doc.source_type === 'gdrive' ? 'Google Drive' : 'Tải lên'}</p>
                          <p className="text-[12px] text-slate-500 tabular-nums mt-0.5">{fmtDateVn(doc.issued_date || doc.created_at)}</p>
                        </td>
                        <td className="py-3 px-2.5 border border-slate-200 dark:border-slate-700 text-center">
                          {createdTasks.length > 0 ? (
                            <div className="flex flex-wrap justify-center gap-1">
                              {createdTasks.map((ct) => (
                                <button
                                  key={ct.id}
                                  type="button"
                                  onClick={() => onOpenTask?.(ct.id)}
                                  className="px-2 py-0.5 rounded bg-red-50 dark:bg-red-900/30 text-[#b91c1c] dark:text-red-300 hover:underline text-[11.5px] font-semibold"
                                >
                                  {ct.task_code}
                                </button>
                              ))}
                            </div>
                          ) : (
                            <span className="text-[12px] text-slate-400">—</span>
                          )}
                        </td>
                        <td className="py-3 px-2.5 border border-slate-200 dark:border-slate-700 break-words">
                          <div className="flex flex-col items-center gap-1.5">
                            {doc.storage_url && !isSecret && (
                              <a
                                href={doc.storage_url}
                                target="_blank"
                                rel="noreferrer"
                                className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-blue-700 dark:text-blue-400 hover:underline text-center break-all"
                              >
                                <span className="line-clamp-2">{doc.file_name || 'Mở tệp'}</span>
                                <ExternalLink size={12} className="shrink-0" />
                              </a>
                            )}
                            <div className="flex items-center gap-1.5">
                              {canUpload && !isSecret && (!hasAiDone || doc.ai_status === 'failed') && (
                                <button
                                  type="button"
                                  disabled={analyzingId === doc.id}
                                  onClick={() => handleAnalyzeExisting(doc, doc.ai_status === 'failed')}
                                  className="px-2.5 py-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-[11.5px] font-medium flex items-center gap-1 whitespace-nowrap"
                                >
                                  {analyzingId === doc.id ? <Loader2 size={11} className="animate-spin" /> : <Sparkles size={11} />}
                                  Phân tích
                                </button>
                              )}
                              {canSyncDrive && (
                                <button
                                  type="button"
                                  disabled={deletingId === doc.id}
                                  onClick={() => handleDeleteDocument(doc)}
                                  title="Xóa văn bản"
                                  className="p-1.5 rounded-lg text-slate-400 hover:text-red-600 hover:bg-red-50 dark:hover:bg-red-900/30 disabled:opacity-50"
                                >
                                  {deletingId === doc.id ? <Loader2 size={14} className="animate-spin" /> : <Trash2 size={14} />}
                                </button>
                              )}
                            </div>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* DANH SÁCH GỌN MOBILE */}
            <div className="lg:hidden divide-y divide-slate-100 dark:divide-slate-800">
              {documents.map((doc) => {
                const isSecret = ['mat', 'toi_mat', 'tuyet_mat'].includes(doc.security_level);
                const isSelected = selectedDocIdSet.has(doc.id);
                return (
                  <div key={doc.id} className={`p-3.5 space-y-1.5 ${isSelected ? 'bg-red-50/40 dark:bg-red-950/20' : ''}`}>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        {canSyncDrive && (
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleDocRow(doc.id)}
                            className="w-4 h-4 rounded border-slate-300 text-[#b91c1c] cursor-pointer"
                          />
                        )}
                        <span className="text-[12px] font-semibold text-slate-600">{doc.doc_code || '—'}</span>
                      </div>
                      <span className="text-[11.5px] text-slate-500">{fmtDateVn(doc.issued_date || doc.created_at)}</span>
                    </div>
                    <p className="text-[13.5px] font-semibold text-slate-800 dark:text-white">{doc.title}</p>
                    <div className="flex items-center justify-between pt-1">
                      <span className="text-[12px] text-slate-500">{doc.source_type === 'gdrive' ? 'Google Drive' : 'Tải lên'}</span>
                      {doc.storage_url && !isSecret && (
                        <a href={doc.storage_url} target="_blank" rel="noreferrer" className="text-[12px] font-semibold text-blue-600 hover:underline flex items-center gap-1">
                          Mở tệp <ExternalLink size={11} />
                        </a>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
