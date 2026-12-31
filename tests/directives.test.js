// Kiểm thử bằng DỮ LIỆU MẪU, không dùng văn bản thật.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDeadlinePhrase, resolveDueDate, suggestDueDate } from '../server/directives/dueDate.js';
import {
  buildProposalRows,
  cleanDocCode,
  hasStagedClaudeResult,
  importStagedClaudeResults,
} from '../server/directives/analysisStore.js';
import { extractDocCodes, findImplementedTask, implementedCodes } from '../src/lib/directiveMatching.js';
import { requeueStuckDocuments, runDriveAutoPipeline } from '../server/directives/autoPipeline.js';

test('quy đổi cụm từ thời hạn', () => {
  const cases = {
    'trước ngày 07/4/2030': '2030-04-06',
    'trước ngày 01/3/2028': '2028-02-29',
    'trước 15 tháng 9 năm 2030': '2030-09-14',
    'chậm nhất ngày 20/12/2030': '2030-12-20',
    'hoàn thành trong tháng 11/2030': '2030-11-30',
    'hết tháng 02 năm 2030': '2030-02-28',
    'Trong tháng 9/2030': '2030-09-30',
    'trước tháng 5/2030': '2030-04-30',
    'trong quý IV/2030': '2030-12-31',
    'quý II năm 2030': '2030-06-30',
    'đến hết năm 2030': '2030-12-31',
    'đầu tháng 5/2030': null,
    'trong tháng 11': null,
    'định kỳ trước ngày 15/12/2030': null,
    'hằng năm': null,
    'từ ngày 01/3/2030 đến ngày 05/4/2030': null,
    'trước ngày 31/02/2030': null,
    '': null,
  };
  for (const [phrase, expected] of Object.entries(cases)) {
    assert.equal(parseDeadlinePhrase(phrase), expected, phrase);
  }
});

test('ưu tiên cụm từ nguyên văn, có dự phòng từ đoạn trích', () => {
  assert.equal(resolveDueDate({ deadlineText: 'trước ngày 07/4/2030', dueDate: '2030-04-07' }).dueDate, '2030-04-06');
  assert.equal(
    resolveDueDate({ quote: 'xây dựng kế hoạch thực hiện cho phù hợp (hoàn thành trong tháng 11/2030).' }).dueDate,
    '2030-11-30'
  );
  assert.equal(
    resolveDueDate({ dueDate: '2030-04-07', quote: 'xây dựng kế hoạch, trình Ban Thường vụ trước ngày 07/4/2030.' }).dueDate,
    '2030-04-06'
  );
  // Ngày ban hành văn bản được dẫn trong đoạn trích không phải là thời hạn
  assert.equal(resolveDueDate({ quote: 'Quán triệt Nghị quyết số 01-NQ/TU ngày 05/5/2030 của Tỉnh ủy' }).dueDate, null);
  assert.equal(resolveDueDate({ dueDate: '2030-13-45' }).dueDate, null);
  assert.equal(resolveDueDate({ deadlineText: 'theo yêu cầu', dueDate: '2030-05-01' }).dueDate, '2030-05-01');
});

test('chuẩn hóa số, ký hiệu', () => {
  assert.equal(cleanDocCode('Số 01-KH/ĐU'), '01-KH/ĐU');
  assert.equal(cleanDocCode('-CV/VPĐU'), '-CV/VPĐU');
  assert.equal(cleanDocCode(null), null);
});

const AG = [{ id: 'ag1', name: 'Cơ quan mẫu A', short_name: 'CQ A' }];

test('đề xuất luôn ở trạng thái chờ duyệt; không có đề xuất vẫn báo người kiểm tra', () => {
  const rows = buildProposalRows({
    parsed: {
      proposals: [
        { proposal_type: 'create_task', confidence: 0.99, proposed_data: { title: 'Việc mẫu', lead_agency_name: 'CQ A', deadline_text: 'trong tháng 11/2030', missing_fields: ['due_date'] } },
        { proposal_type: 'attach_report', target_directive_task_id: 'khong-ton-tai', confidence: 0.99, proposed_data: {} },
      ],
    },
    documentId: 'd1',
    agencies: AG,
    validTaskIds: new Set(['t1']),
  });
  assert.deepEqual(rows.map((r) => r.status), ['pending', 'pending']);
  assert.equal(rows[0].proposed_data.lead_agency_id, 'ag1');
  assert.equal(rows[0].proposed_data.due_date, '2030-11-30');
  assert.ok(!rows[0].proposed_data.missing_fields.includes('due_date'));
  assert.equal(rows[1].target_directive_task_id, null);

  const empty = buildProposalRows({ parsed: { classification_reason: 'lý do', proposals: [] }, documentId: 'd1' });
  assert.equal(empty.length, 1);
  assert.equal(empty[0].proposal_type, 'informational');
  assert.equal(empty[0].rationale, 'lý do');
});

/** Cơ sở dữ liệu giả lập trong bộ nhớ, đủ các phép lọc mà mã sử dụng. */
function fakeDb(tables) {
  let seq = 0;
  const from = (name) => {
    const rows = (tables[name] ||= []);
    const filters = [];
    let op = 'select';
    let arg = null;
    let max = Infinity;
    let single = false;
    let counting = false;
    const api = {
      select(_c, o) { if (o?.count) counting = true; return api; },
      insert(v) { op = 'insert'; arg = Array.isArray(v) ? v : [v]; return api; },
      update(v) { op = 'update'; arg = v; return api; },
      upsert() { op = 'noop'; return api; },
      delete() { op = 'delete'; return api; },
      eq(k, v) { filters.push((r) => r[k] === v); return api; },
      lt(k, v) { filters.push((r) => r[k] < v); return api; },
      ilike(k, v) { const p = v.replace('%', '').toLowerCase(); filters.push((r) => String(r[k] || '').toLowerCase().startsWith(p)); return api; },
      not(k, _o, v) { const set = v.replace(/[()"]/g, '').split(','); filters.push((r) => !set.includes(r[k])); return api; },
      or() { return api; },
      order() { return api; },
      limit(n) { max = n; return api; },
      maybeSingle() { single = true; return api; },
      single() { single = true; return api; },
      then(ok, bad) {
        let out;
        if (op === 'insert') {
          out = arg.map((r) => ({ id: `id${++seq}`, ...r }));
          rows.push(...out);
        } else {
          out = rows.filter((r) => filters.every((f) => f(r)));
          if (op === 'update') out.forEach((r) => Object.assign(r, arg));
          if (op === 'delete') rows.splice(0, rows.length, ...rows.filter((r) => !out.includes(r)));
        }
        const count = out.length;
        out = out.slice(0, max).map((r) => ({ ...r }));
        return Promise.resolve({ data: single ? out[0] || null : out, error: null, count: counting ? count : null }).then(ok, bad);
      },
    };
    return api;
  };
  return { from, tables };
}

const sampleDoc = (over = {}) => ({
  id: 'd1', title: 'Văn bản mẫu', source_type: 'gdrive', security_level: 'noi_bo', is_deleted: false,
  ai_status: 'pending', ai_model: 'claude-opus',
  ai_result: {
    metadata: { doc_code: 'Số 01-KH/MAU', issued_date: '2030-01-02' },
    doc_classification: 'new_directive',
    proposals: [{ proposal_type: 'create_task', confidence: 0.95, citation_quote: 'trích', proposed_data: { title: 'Việc mẫu' } }],
  },
  ...over,
});

test('nhận kết quả Claude vào mục chờ duyệt, chạy lại không nhân đôi, không tạo nhiệm vụ', async () => {
  const db = fakeDb({
    directive_documents: [
      sampleDoc(),
      sampleDoc({ id: 'd2', ai_model: null, ai_result: null }),
      sampleDoc({ id: 'd3', ai_result: { sai: true } }),
      sampleDoc({ id: 'd4', security_level: 'mat' }),
    ],
    directive_ai_proposals: [
      { id: 'cu', document_id: 'd1', status: 'pending' },
      { id: 'da-duyet', document_id: 'd1', status: 'applied' },
    ],
    directive_agencies: AG.map((a) => ({ ...a, is_active: true })),
  });
  const first = await importStagedClaudeResults({ db });
  assert.equal(first.imported, 1);
  assert.equal(first.failed, 1);
  const d = Object.fromEntries(db.tables.directive_documents.map((x) => [x.id, x]));
  assert.equal(d.d1.ai_status, 'completed');
  assert.equal(d.d1.doc_code, '01-KH/MAU');
  assert.equal(d.d2.ai_status, 'pending');
  assert.equal(d.d3.ai_status, 'failed');
  assert.equal(d.d4.ai_status, 'pending');
  const props = db.tables.directive_ai_proposals;
  assert.equal(props.filter((p) => p.status === 'pending').length, 1);
  assert.ok(props.some((p) => p.id === 'da-duyet') && !props.some((p) => p.id === 'cu'));
  assert.equal((db.tables.directive_tasks || []).length, 0);

  const second = await importStagedClaudeResults({ db });
  assert.equal(second.imported, 0);
  assert.equal(db.tables.directive_ai_proposals.length, 2);
});

test('hai người bấm Đồng bộ cùng lúc không làm mất đề xuất', async () => {
  const ids = ['d1', 'd2', 'd3', 'd4', 'd5'];
  const db = fakeDb({ directive_documents: ids.map((id) => sampleDoc({ id })) });
  const res = await Promise.all([importStagedClaudeResults({ db }), importStagedClaudeResults({ db })]);
  assert.equal(res[0].imported + res[1].imported, 5);
  assert.deepEqual(db.tables.directive_ai_proposals.map((p) => p.document_id).sort(), ids);
});

test('bấm Đồng bộ khi đã tắt Gemini vẫn nhận kết quả Claude', async () => {
  const db = fakeDb({
    directive_documents: [sampleDoc()],
    directive_system_settings: [{ key: 'gdrive_source', value: { enabled: false, folder_id: '', auto_analyze_non_secret: false } }],
  });
  const res = await runDriveAutoPipeline({ auth: { db, profile: null } });
  assert.equal(res.claudeImported, 1);
  assert.equal(res.proposalsPending, 1);
  assert.match(res.message, /Claude/);
});

test('văn bản bị dừng giữa chừng được đưa lại hàng chờ', async () => {
  const now = Date.parse('2030-01-01T10:00:00Z');
  const db = fakeDb({
    directive_documents: [
      { id: 'cu', ai_status: 'processing', updated_at: '2030-01-01T09:00:00.000Z' },
      { id: 'moi', ai_status: 'processing', updated_at: '2030-01-01T09:55:00.000Z' },
      { id: 'xong', ai_status: 'completed', updated_at: '2030-01-01T08:00:00.000Z' },
    ],
  });
  assert.equal(await requeueStuckDocuments(db, now), 1);
  assert.deepEqual(db.tables.directive_documents.map((d) => d.ai_status), ['pending', 'processing', 'completed']);
  assert.equal(hasStagedClaudeResult({ ai_status: 'completed', ai_model: 'claude', ai_result: { proposals: [] } }), false);
});

test('phân biệt cơ quan, thời hạn văn bản ghi với đề xuất', () => {
  const now = Date.parse('2030-01-01T20:00:00Z'); // 03 giờ ngày 02/01/2030 giờ Việt Nam
  assert.equal(suggestDueDate(now), '2030-01-17');
  const row = (proposed_data) =>
    buildProposalRows({ parsed: { proposals: [{ proposal_type: 'create_task', proposed_data }] }, documentId: 'd1', agencies: AG, now })[0].proposed_data;

  const none = row({ title: 'mẫu', lead_agency_name: 'Cơ quan mẫu A', lead_agency_basis: 'de_xuat' });
  assert.deepEqual([none.due_date, none.due_basis, none.lead_agency_basis], ['2030-01-17', 'de_xuat', 'de_xuat']);
  assert.ok(none.missing_fields.includes('due_date'));

  const written = row({ title: 'mẫu', lead_agency_name: 'Cơ quan mẫu A', deadline_text: 'trong tháng 9/2029' });
  assert.deepEqual([written.due_date, written.due_basis, written.lead_agency_basis], ['2029-09-30', 'van_ban', 'van_ban']);

  // Ngày do mô hình tự ghi, không có cụm từ thời hạn làm căn cứ, thì chỉ là đề xuất
  assert.equal(row({ title: 'mẫu', lead_agency_name: 'Cơ quan mẫu A', due_date: '2030-02-01' }).due_basis, 'de_xuat');
  assert.equal(row({ title: 'mẫu', product_document: { doc_code: '05-KH/ĐU' } }).due_date, null);
});

test('văn bản đã ban hành khớp đúng việc tham mưu theo số hiệu văn bản cấp trên', () => {
  assert.deepEqual(extractDocCodes('Chương trình số 41- CTr/TU, 05-NQ/TU và 5-NQ/TU'), ['41-CTR/TU', '5-NQ/TU']);
  const tasks = [
    { id: 't1', source_doc_number: '901-NQ/TU', title: 'Tham mưu ban hành kế hoạch thực hiện Nghị quyết số 901-NQ/TU', business_status: 'assigned' },
    { id: 't2', source_doc_number: '901-NQ/TW', title: 'Tham mưu ban hành kế hoạch', business_status: 'assigned' },
    { id: 't3', source_doc_number: '902-KH/TU', title: 'Tham mưu ban hành kế hoạch', business_status: 'closed' },
    { id: 't4', source_doc_number: '77-CV/ĐU', title: 'Tham mưu kế hoạch thực hiện Nghị quyết số 903-NQ/TW', business_status: 'assigned' },
    { id: 't5', source_doc_number: '901-NQ/TU', title: 'Phổ biến Nghị quyết số 901-NQ/TU đến chi bộ', business_status: 'assigned' },
  ];
  assert.equal(findImplementedTask(['901-NQ/TU'], tasks)?.id, 't1');
  assert.equal(findImplementedTask(['903-NQ/TW'], tasks)?.id, 't4');
  assert.equal(findImplementedTask(['902-KH/TU'], tasks), null);
  assert.equal(findImplementedTask(['901-NQ/TU', '901-NQ/TW'], tasks), null);
  assert.equal(findImplementedTask([], tasks), null);
  assert.deepEqual(implementedCodes({ docTitle: 'Kế hoạch 05-KH/ĐU thực hiện 901-NQ/TU', docCode: '05-KH/ĐU' }), ['901-NQ/TU']);

  const [row] = buildProposalRows({
    parsed: { metadata: { doc_code: '05-KH/ĐU', title: 'Kế hoạch thực hiện Nghị quyết số 901-NQ/TU' }, proposals: [{ proposal_type: 'attach_report', proposed_data: { is_final_product: true } }] },
    documentId: 'd9',
    openTasks: tasks,
  });
  assert.equal(row.target_directive_task_id, 't1');
  assert.equal(row.status, 'pending');
});
