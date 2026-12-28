import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { canManageDirectives } from '../../lib/permissions';
import { fmtDate, isTracked } from '../../lib/directiveRules';
import {
  analyzeDocumentWithAi,
  saveDirectiveSystemSetting,
  syncGdriveDocuments,
  updateDirectiveDocument,
} from '../../services/directiveService';
import DirectiveDocumentsTab from './DirectiveDocumentsTab';
import { Btn, Dialog, Field, Fold, Panel } from './DirectiveUi';
import { savedToast } from './directiveToast';
import { INPUT_CLS, errorText } from './directiveStyles';

const LEVELS = { tw: 'Trung ương', tinh: 'Tỉnh ủy', xa: 'Đảng ủy xã' };
const SECRET = ['mat', 'toi_mat', 'tuyet_mat'];

/** Cấp ban hành: lấy theo khai báo, chưa khai báo thì suy từ đuôi ký hiệu */
const levelOf = (d) => {
  if (d.doc_level) return d.doc_level;
  const code = (d.doc_code || '').toUpperCase();
  if (/\/ĐU\b|\/VPĐU|\/UBND|\/HĐND/.test(code)) return 'xa';
  if (/[/-]TU\b|\/VPTU|\/BTGDVTU/.test(code)) return 'tinh';
  if (/[/-]TW\b|\/VPTW|\/BTCTW/.test(code)) return 'tw';
  return '';
};
const docName = (d) => `${d.doc_code || d.title}${d.issued_date ? ` ngày ${fmtDate(d.issued_date)}` : ''}`;
const byDate = (a, b) => (a.issued_date || '').localeCompare(b.issued_date || '');

function DocLink({ doc }) {
  return /^https:\/\//.test(doc.storage_url || '') ? (
    <a href={doc.storage_url} target="_blank" rel="noreferrer" className="font-semibold text-blue-700 underline dark:text-blue-400">{docName(doc)}</a>
  ) : (
    <span className="font-semibold">{docName(doc)}</span>
  );
}

function PlaceDialog({ doc, chains, onClose, onSave }) {
  const [level, setLevel] = useState(levelOf(doc));
  const [ids, setIds] = useState(doc.chain_ids || []);
  const [error, setError] = useState('');
  const save = async () => {
    try {
      await onSave({ doc_level: level || null, chain_ids: ids });
    } catch (err) {
      setError(errorText(err));
    }
  };
  return (
    <Dialog title="Xếp văn bản vào chủ trương" onClose={onClose} onTouch={() => setError('')}>
      <p className="font-bold">{docName(doc)}</p>
      <Field label="Cấp ban hành">
        <select className={INPUT_CLS} value={level} onChange={(e) => setLevel(e.target.value)}>
          <option value="">Chưa rõ</option>
          {Object.entries(LEVELS).map(([k, t]) => <option key={k} value={k}>{t}</option>)}
        </select>
      </Field>
      <fieldset>
        <legend className="mb-1 text-[14px] font-bold">Thuộc chủ trương</legend>
        <div className="max-h-72 overflow-y-auto rounded-xl border border-slate-200 dark:border-slate-700">
          {chains.map((c) => (
            <label key={c.id} className="flex min-h-[44px] cursor-pointer items-center gap-3 border-b border-slate-100 px-3 py-2 last:border-0 dark:border-slate-800">
              <input
                type="checkbox"
                className="h-5 w-5 shrink-0 accent-red-700"
                checked={ids.includes(c.id)}
                onChange={(e) => setIds(e.target.checked ? [...ids, c.id] : ids.filter((x) => x !== c.id))}
              />
              {c.name}
            </label>
          ))}
        </div>
      </fieldset>
      {error && <p role="alert" className="font-bold text-red-700">{error}</p>}
      <Btn kind="primary" big onClick={save}>Lưu</Btn>
    </Dialog>
  );
}

function ChainDialog({ onClose, onSave }) {
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const save = async () => {
    if (!name.trim()) return setError('Cần ghi tên chủ trương.');
    try {
      return await onSave({ id: `ct-${Date.now().toString(36)}`, name: name.trim(), note: note.trim() });
    } catch (err) {
      return setError(errorText(err));
    }
  };
  return (
    <Dialog title="Thêm chủ trương" onClose={onClose} onTouch={() => setError('')}>
      <Field label="Tên chủ trương">
        <input className={INPUT_CLS} value={name} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Ghi chú (có thể để trống)">
        <input className={INPUT_CLS} value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      {error && <p role="alert" className="font-bold text-red-700">{error}</p>}
      <Btn kind="primary" big onClick={save}>Lưu</Btn>
    </Dialog>
  );
}

export default function DirectiveSourceTab({ documents, proposals, tasks, chains, isLoading, onChanged, onOpenTask, onReview }) {
  const { profile } = useAuth();
  const queryClient = useQueryClient();
  const canManage = canManageDirectives(profile);
  const [syncing, setSyncing] = useState(false);
  const [syncMessage, setSyncMessage] = useState('');
  const [analyzing, setAnalyzing] = useState('');
  const [results, setResults] = useState({});
  const [dialog, setDialog] = useState(null);

  const waiting = documents.filter((d) => ['pending', 'failed'].includes(d.ai_status) && !SECRET.includes(d.security_level));
  const shown = documents.filter((d) => waiting.includes(d) || results[d.id]);
  const updates = proposals.filter((p) => p.proposal_type !== 'create_task');

  const taskCount = (d) =>
    tasks.filter((t) => isTracked(t) && (t.source_document_id === d.id || (t.extra_citations || []).some((c) => c.document_id === d.id))).length;
  const inChain = (chain, level) => documents.filter((d) => (d.chain_ids || []).includes(chain.id) && levelOf(d) === level).sort(byDate);
  const missing = chains.filter((c) => !inChain(c, 'xa').length).length;
  const others = documents.filter((d) => !(d.chain_ids || []).length).sort((a, b) => byDate(b, a));

  const sync = async () => {
    setSyncing(true);
    setSyncMessage('');
    try {
      const res = await syncGdriveDocuments();
      setSyncMessage(res.message);
      onChanged();
    } catch (err) {
      setSyncMessage(errorText(err));
    }
    setSyncing(false);
  };

  const analyze = async (doc) => {
    setDialog(null);
    setAnalyzing(doc.id);
    const report = (r) => setResults((prev) => ({ ...prev, [doc.id]: r }));
    try {
      const res = await analyzeDocumentWithAi({ documentId: doc.id, extractedText: doc.extracted_text || '', allowAiProcessing: true });
      const n = (res.proposals || []).filter((p) => p.proposal_type === 'create_task').length;
      if (res.blocked) report({ error: true, text: res.message });
      else if (res.isDuplicate) report({ text: res.message });
      else report({ review: n > 0, text: n ? `Đã đưa ${n} việc vào danh sách chờ duyệt.` : 'Không thấy việc mới giao cho xã, lưu để biết.' });
      onChanged();
    } catch (err) {
      report({ error: true, text: errorText(err) });
    }
    setAnalyzing('');
  };

  const place = async (doc, patch) => {
    await updateDirectiveDocument(doc.id, patch);
    setDialog(null);
    savedToast('Đã lưu.');
    onChanged();
  };
  const addChain = async (chain) => {
    await saveDirectiveSystemSetting('directive_chains', { items: [...chains, chain] }, profile?.id);
    setDialog(null);
    savedToast('Đã thêm chủ trương.');
    queryClient.invalidateQueries({ queryKey: ['directive-setting'] });
  };

  const docItem = (d) => {
    const n = taskCount(d);
    return (
      <li key={d.id} className="text-[14px]">
        <DocLink doc={d} />
        <p className="text-[13px] text-slate-500 dark:text-slate-400">
          {d.title}
          {n ? ` (${n} nhiệm vụ)` : ''}
        </p>
        {d.note && <p className="text-[13px] text-slate-500 dark:text-slate-400">{d.note}</p>}
        {canManage && chains.length > 0 && (
          <button type="button" onClick={() => setDialog({ type: 'place', doc: d })} className="min-h-[32px] text-[13px] text-slate-500 underline hover:text-red-700">
            Xếp vào chủ trương
          </button>
        )}
      </li>
    );
  };

  return (
    <div className="space-y-4">
      <Panel>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div>
            <h2 className="text-[18px] font-black text-slate-800 dark:text-white">Có văn bản mới?</h2>
            <p className="text-[14px] text-slate-600 dark:text-slate-300">
              Bỏ tệp vào thư mục Drive, bấm Kiểm tra văn bản mới, bấm Phân tích, rồi duyệt việc. Không đưa văn bản có độ mật vào thư mục này.
            </p>
          </div>
          {canManage && (
            <Btn kind="primary" className="shrink-0" disabled={syncing} onClick={sync}>{syncing ? 'Đang kiểm tra...' : 'Kiểm tra văn bản mới'}</Btn>
          )}
        </div>
        {syncMessage && <p role="status" className="mt-3 text-[14px] font-semibold">{syncMessage}</p>}
        {shown.length > 0 && (
          <ul className="mt-3">
            {shown.map((d) => {
              const r = results[d.id];
              return (
                <li key={d.id} className="flex flex-col gap-2 border-t border-slate-100 py-3 text-[14px] dark:border-slate-800 sm:flex-row sm:items-center sm:justify-between">
                  <div className="min-w-0">
                    <DocLink doc={d} />
                    {d.doc_code && <p className="text-[13px] text-slate-500 dark:text-slate-400">{d.title}</p>}
                    <p role="status" className={`text-[13px] ${r?.error ? 'font-bold text-red-700 dark:text-red-400' : 'text-slate-500 dark:text-slate-400'}`}>
                      {analyzing === d.id ? 'Đang bóc tách nhiệm vụ, khoảng 1 phút...' : r?.text || (d.ai_status === 'failed' ? 'Lần phân tích trước bị lỗi' : 'Chưa phân tích')}
                    </p>
                  </div>
                  {r?.review ? (
                    <Btn kind="primary" className="shrink-0" onClick={onReview}>Duyệt việc mới</Btn>
                  ) : (
                    (!r || r.error) && canManage && (
                      <Btn className="shrink-0" disabled={Boolean(analyzing)} onClick={() => setDialog({ type: 'confirm', doc: d })}>
                        {analyzing === d.id ? 'Đang phân tích...' : 'Phân tích'}
                      </Btn>
                    )
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      {(chains.length > 0 || canManage) && (
        <Panel title="Trung ương, tỉnh chỉ đạo: xã đã triển khai chưa?">
          <div className="mb-3 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-[14px] text-slate-600 dark:text-slate-300">
              {missing > 0 && <b>{missing} trong {chains.length} chủ trương chưa thấy văn bản của xã trong kho. </b>}
              {chains.length > 0 ? 'Chưa thấy trong kho không có nghĩa là chưa ban hành. Bấm từng dòng để xem văn bản.' : 'Chưa có chủ trương nào trong danh sách.'}
            </p>
            {canManage && <Btn className="shrink-0" onClick={() => setDialog({ type: 'chain' })}><Plus size={16} /> Thêm chủ trương</Btn>}
          </div>
          <div className="space-y-2">
            {chains.map((c) => {
              const local = inChain(c, 'xa');
              return (
                <Fold
                  key={c.id}
                  title={
                    <span className="flex flex-1 flex-wrap items-center justify-between gap-2 py-2">
                      <span>{c.name}</span>
                      <span className={`rounded-lg px-2.5 py-1 text-[13px] ${local.length ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200' : 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200'}`}>
                        {local.length ? `Đã có ${local.length} văn bản của xã` : 'Chưa thấy văn bản của xã'}
                      </span>
                    </span>
                  }
                >
                  <div className="grid gap-4 md:grid-cols-3">
                    {Object.entries(LEVELS).map(([level, label]) => {
                      const docs = inChain(c, level);
                      return (
                        <div key={level}>
                          <p className="mb-1 text-[13px] font-bold text-slate-500 dark:text-slate-400">{label}</p>
                          {docs.length ? <ul className="space-y-2">{docs.map(docItem)}</ul> : <p className="text-[13px] text-slate-500">Chưa thấy trong kho</p>}
                        </div>
                      );
                    })}
                  </div>
                  {c.note && <p className="mt-3 text-[13px] text-slate-500 dark:text-slate-400">{c.note}</p>}
                </Fold>
              );
            })}
          </div>
        </Panel>
      )}

      {others.length > 0 && (
        <Fold title={`Văn bản khác (${others.length})`}>
          <ul className="space-y-3">{others.map(docItem)}</ul>
        </Fold>
      )}

      <Fold
        key={updates.length ? 'has-updates' : 'none'}
        open={updates.length > 0}
        title={updates.length ? `Tải tệp lên, kho văn bản (${updates.length} đề xuất cập nhật việc cũ chờ xác nhận)` : 'Tải tệp lên, tìm và quản lý kho văn bản'}
      >
        <DirectiveDocumentsTab documents={documents} proposals={updates} tasks={tasks} isLoading={isLoading} onChanged={onChanged} onOpenTask={onOpenTask} />
      </Fold>

      {dialog?.type === 'confirm' && (
        <Dialog title="Xác nhận trước khi phân tích" onClose={() => setDialog(null)}>
          <p className="font-bold">{docName(dialog.doc)}</p>
          <p>Nội dung văn bản sẽ được gửi tới dịch vụ trí tuệ nhân tạo để bóc tách nhiệm vụ. Chỉ tiếp tục khi văn bản này không có độ mật.</p>
          <div className="flex flex-wrap gap-2">
            <Btn kind="primary" big onClick={() => analyze(dialog.doc)}>Không có độ mật, phân tích</Btn>
            <Btn big onClick={() => setDialog(null)}>Dừng lại</Btn>
          </div>
        </Dialog>
      )}
      {dialog?.type === 'place' && <PlaceDialog doc={dialog.doc} chains={chains} onClose={() => setDialog(null)} onSave={(patch) => place(dialog.doc, patch)} />}
      {dialog?.type === 'chain' && <ChainDialog onClose={() => setDialog(null)} onSave={addChain} />}
    </div>
  );
}
