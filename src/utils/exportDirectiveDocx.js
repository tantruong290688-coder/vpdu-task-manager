import { para, emptyPara, cell, row, table, saveDocx, headerBlock, USABLE_WIDTH } from './docxBuilder';
import { fmtDateVn, getTodayVnStr } from '../lib/directiveConstants';

const REPORT_TITLES = {
  daily: 'BÁO CÁO NHANH HẰNG NGÀY\nTÌNH HÌNH THỰC HIỆN NHIỆM VỤ CHỈ ĐẠO CỦA ĐẢNG ỦY',
  weekly: 'BÁO CÁO HẰNG TUẦN\nKẾT QUẢ THỰC HIỆN NHIỆM VỤ CHỈ ĐẠO CỦA ĐẢNG ỦY',
  meeting: 'BÁO CÁO\nTÌNH HÌNH THỰC HIỆN KẾT LUẬN, CHỈ ĐẠO PHỤC VỤ HỌP THƯỜNG TRỰC, BAN THƯỜNG VỤ ĐẢNG ỦY',
  by_agency: 'BÁO CÁO TỔNG HỢP\nKẾT QUẢ THỰC HIỆN NHIỆM VỤ CHỈ ĐẠO THEO CƠ QUAN, ĐƠN VỊ',
  by_specialist: 'BÁO CÁO TỔNG HỢP\nCÔNG TÁC THEO DÕI, ĐÔN ĐỐC NHIỆM VỤ CHỈ ĐẠO THEO CHUYÊN VIÊN VĂN PHÒNG',
};

/**
 * Chuyển đổi văn bản Markdown (từ AI) sang mảng đoạn văn OOXML sạch, không dính ký tự #, **
 */
function markdownToDocxParagraphs(md = '') {
  const lines = String(md || '').split(/\r?\n/);
  const xml = [];

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      xml.push(emptyPara(10));
      continue;
    }

    // Tiêu đề Markdown ### / ## / #
    const headingMatch = line.match(/^(#{1,4})\s+(.*)$/);
    if (headingMatch) {
      const cleanHeading = headingMatch[2].replace(/\*\*/g, '').replace(/\*/g, '').trim();
      xml.push(para(cleanHeading, { bold: true, size: 26, spacingBefore: 120, spacingAfter: 60 }));
      continue;
    }

    // Dòng kẻ ngang
    if (/^[-*_]{3,}$/.test(line)) continue;

    // Gạch đầu dòng
    const bulletMatch = line.match(/^[-*+]\s+(.*)$/);
    const contentLine = bulletMatch ? `- ${bulletMatch[1]}` : line;

    // Phân tách đoạn in đậm **...**
    const parts = [];
    const regex = /\*\*(.+?)\*\*/g;
    let lastIdx = 0;
    let m;
    while ((m = regex.exec(contentLine)) !== null) {
      if (m.index > lastIdx) {
        parts.push({ text: contentLine.slice(lastIdx, m.index).replace(/\*/g, '') });
      }
      parts.push({ text: m[1], bold: true });
      lastIdx = regex.lastIndex;
    }
    if (lastIdx < contentLine.length) {
      parts.push({ text: contentLine.slice(lastIdx).replace(/\*/g, '') });
    }

    xml.push(
      para(parts.length > 0 ? parts : contentLine, {
        align: 'both',
        size: 26,
        indent: bulletMatch ? 360 : 567,
        spacingAfter: 60,
      })
    );
  }
  return xml.join('');
}

function signatureBlock({ leftRecipients = ['Thường trực Đảng ủy (b/c),', 'Ban Thường vụ Đảng ủy (b/c),', 'Lưu Văn phòng Đảng ủy.'], signerTitle = 'CHÁNH VĂN PHÒNG' } = {}) {
  const left = [
    para('Nơi nhận:', { bold: true, italic: true, size: 22, spacingAfter: 20 }),
    ...leftRecipients.map((r) => para(`- ${r}`, { size: 20, spacingAfter: 10 })),
  ].join('');
  const right = [
    para(signerTitle, { align: 'center', bold: true, size: 26, spacingAfter: 20 }),
    para('(Ký, ghi rõ họ tên)', { align: 'center', italic: true, size: 22, spacingAfter: 0 }),
  ].join('');
  const noBorder = `<w:tblPr><w:tblW w:w="${USABLE_WIDTH}" w:type="dxa"/><w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((b) => `<w:${b} w:val="none" w:sz="0" w:space="0" w:color="auto"/>`).join('')}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr>`;
  const grid = `<w:tblGrid><w:gridCol w:w="4800"/><w:gridCol w:w="4555"/></w:tblGrid>`;
  return `<w:tbl>${noBorder}${grid}<w:tr><w:tc><w:tcPr><w:tcW w:w="4800" w:type="dxa"/></w:tcPr>${left}</w:tc><w:tc><w:tcPr><w:tcW w:w="4555" w:type="dxa"/></w:tcPr>${right}</w:tc></w:tr></w:tbl>`;
}

/**
 * Xuất Báo cáo điều hành nhiệm vụ chỉ đạo ra file Word (.docx) chuẩn thể thức văn bản Đảng
 */
export function exportDirectiveReportDocx({ reportType = 'weekly', data }) {
  if (!data) return;
  const ov = data.overview || {};
  const sec = data.sections || {};
  const todayFormatted = fmtDateVn(data.todayVn || getTodayVnStr());

  const blocks = [];
  blocks.push(headerBlock({ orgTop: 'ĐẢNG ỦY XÃ TRÀ BỒNG', orgSub: 'VĂN PHÒNG', place: 'Trà Bồng' }));
  blocks.push(para('Số: ……-BC/VPĐU', { size: 24, spacingBefore: 40, spacingAfter: 120 }));

  const titleLines = (REPORT_TITLES[reportType] || REPORT_TITLES.weekly).split('\n');
  titleLines.forEach((tl, idx) => {
    blocks.push(para(tl, { align: 'center', bold: true, size: idx === 0 ? 28 : 26, spacingAfter: idx === 0 ? 40 : 80 }));
  });
  blocks.push(
    para(`(Số liệu tổng hợp thực tế từ hệ thống tính đến ngày ${todayFormatted})`, {
      align: 'center',
      italic: true,
      size: 24,
      spacingAfter: 160,
    })
  );

  // Phần I: Số liệu tổng quan
  blocks.push(para('I. TÌNH HÌNH CHUNG', { bold: true, size: 26, spacingAfter: 80 }));
  const overviewRows = [
    row(
      [
        cell('Chỉ tiêu theo dõi', { width: 5200, bold: true, align: 'center', fill: 'E2E8F0' }),
        cell('Số liệu thực tế', { width: 2000, bold: true, align: 'center', fill: 'E2E8F0' }),
        cell('Ghi chú', { width: 2155, bold: true, align: 'center', fill: 'E2E8F0' }),
      ],
      { header: true }
    ),
    row([cell('Tổng số nhiệm vụ chỉ đạo trong kỳ', { width: 5200 }), cell(String(ov.total ?? 0), { width: 2000, align: 'center', bold: true }), cell('Tách bạch NV nội bộ', { width: 2155 })]),
    row([cell('Đang theo dõi, triển khai', { width: 5200 }), cell(String(ov.active ?? 0), { width: 2000, align: 'center', bold: true }), cell('', { width: 2155 })]),
    row([cell('Đã hoàn thành / Kết thúc theo dõi', { width: 5200 }), cell(`${ov.completed ?? 0} (${ov.completion_rate ?? 0}%)`, { width: 2000, align: 'center', bold: true }), cell(`Đúng hạn: ${ov.on_time_rate ?? 0}%`, { width: 2155 })]),
    row([cell('Đến hạn hôm nay / Sắp đến hạn (≤ 02 ngày)', { width: 5200 }), cell(String((ov.due_today ?? 0) + (ov.due_soon_2d ?? 0)), { width: 2000, align: 'center', bold: true }), cell('Cần đôn đốc ngay', { width: 2155 })]),
    row([cell('Nhiệm vụ quá hạn chưa hoàn thành', { width: 5200 }), cell(String(ov.overdue ?? 0), { width: 2000, align: 'center', bold: true }), cell('Báo cáo Thường trực', { width: 2155 })]),
    row([cell('Đã gửi báo cáo, chờ kiểm tra thẩm định', { width: 5200 }), cell(String(ov.pending_review ?? 0), { width: 2000, align: 'center', bold: true }), cell(`Cần bổ sung: ${ov.needs_supplement ?? 0}`, { width: 2155 })]),
  ];
  blocks.push(table(overviewRows, [5200, 2000, 2155]));
  blocks.push(emptyPara(12));

  // Phần II: Theo cơ quan hoặc theo chuyên viên
  if (reportType === 'by_specialist') {
    blocks.push(para('II. KẾT QUẢ THEO DÕI, ĐÔN ĐỐC THEO CHUYÊN VIÊN VĂN PHÒNG', { bold: true, size: 26, spacingAfter: 60 }));
    blocks.push(
      para(
        '(Lưu ý: Thống kê tách bạch công tác theo dõi, đôn đốc của chuyên viên Văn phòng với kết quả thực hiện của cơ quan được giao nhiệm vụ).',
        { italic: true, size: 22, spacingAfter: 80 }
      )
    );
    const spRows = [
      row(
        [
          cell('Chuyên viên VP', { width: 2600, bold: true, align: 'center', fill: 'E2E8F0' }),
          cell('NV giao theo dõi', { width: 1350, bold: true, align: 'center', fill: 'E2E8F0' }),
          cell('Đã đôn đốc', { width: 1350, bold: true, align: 'center', fill: 'E2E8F0' }),
          cell('HS đã KT', { width: 1350, bold: true, align: 'center', fill: 'E2E8F0' }),
          cell('HS chờ XL', { width: 1350, bold: true, align: 'center', fill: 'E2E8F0' }),
          cell('NV nội bộ HT', { width: 1355, bold: true, align: 'center', fill: 'E2E8F0' }),
        ],
        { header: true }
      ),
      ...(sec.bySpecialist || []).map((s) =>
        row([
          cell(s.specialist_name, { width: 2600 }),
          cell(String(s.assigned_to_monitor), { width: 1350, align: 'center' }),
          cell(String(s.urged_tasks_count), { width: 1350, align: 'center' }),
          cell(String(s.checked_reports_count), { width: 1350, align: 'center' }),
          cell(String(s.unchecked_reports_count), { width: 1350, align: 'center' }),
          cell(`${s.linked_internal_tasks_completed}/${s.linked_internal_tasks_total}`, { width: 1355, align: 'center' }),
        ])
      ),
    ];
    blocks.push(table(spRows, [2600, 1350, 1350, 1350, 1350, 1355]));
    blocks.push(emptyPara(12));
  } else if ((sec.byAgency || []).length > 0) {
    blocks.push(para('II. KẾT QUẢ THỰC HIỆN THEO CƠ QUAN, ĐƠN VỊ', { bold: true, size: 26, spacingAfter: 80 }));
    const agRows = [
      row(
        [
          cell('STT', { width: 650, bold: true, align: 'center', fill: 'E2E8F0' }),
          cell('Cơ quan, đơn vị chủ trì', { width: 3405, bold: true, align: 'center', fill: 'E2E8F0' }),
          cell('Tổng giao', { width: 1050, bold: true, align: 'center', fill: 'E2E8F0' }),
          cell('Hoàn thành', { width: 1100, bold: true, align: 'center', fill: 'E2E8F0' }),
          cell('Tỷ lệ HT', { width: 1050, bold: true, align: 'center', fill: 'E2E8F0' }),
          cell('Quá hạn', { width: 1050, bold: true, align: 'center', fill: 'E2E8F0' }),
          cell('Tồn đọng', { width: 1050, bold: true, align: 'center', fill: 'E2E8F0' }),
        ],
        { header: true }
      ),
      ...(sec.byAgency || []).map((a, idx) =>
        row([
          cell(String(idx + 1), { width: 650, align: 'center' }),
          cell(a.agency_name, { width: 3405 }),
          cell(String(a.total), { width: 1050, align: 'center' }),
          cell(String(a.completed), { width: 1100, align: 'center' }),
          cell(`${a.completion_rate}%`, { width: 1050, align: 'center' }),
          cell(String(a.overdue), { width: 1050, align: 'center', bold: a.overdue > 0 }),
          cell(String(a.backlog_tasks?.length || 0), { width: 1050, align: 'center' }),
        ])
      ),
    ];
    blocks.push(table(agRows, [650, 3405, 1050, 1100, 1050, 1050, 1050]));
    blocks.push(emptyPara(12));
  }

  // Phần III: Danh sách nhiệm vụ quá hạn / khó khăn cần tập trung chỉ đạo
  const urgentList = [...(sec.overdue || []), ...(sec.dueToday || [])];
  if (urgentList.length > 0) {
    blocks.push(para('III. DANH SÁCH NHIỆM VỤ QUÁ HẠN, ĐẾN HẠN CẦN ĐÔN ĐỐC', { bold: true, size: 26, spacingAfter: 80 }));
    const uRows = [
      row(
        [
          cell('Mã NV', { width: 1500, bold: true, align: 'center', fill: 'FEE2E2' }),
          cell('Nội dung chỉ đạo', { width: 3355, bold: true, align: 'center', fill: 'FEE2E2' }),
          cell('Cơ quan chủ trì', { width: 2100, bold: true, align: 'center', fill: 'FEE2E2' }),
          cell('Hạn HT', { width: 1200, bold: true, align: 'center', fill: 'FEE2E2' }),
          cell('Ghi chú / Khó khăn', { width: 1200, bold: true, align: 'center', fill: 'FEE2E2' }),
        ],
        { header: true }
      ),
      ...urgentList.slice(0, 30).map((t) =>
        row([
          cell(t.task_code, { width: 1500, bold: true }),
          cell(t.title, { width: 3355 }),
          cell(t.lead_agency_name, { width: 2100 }),
          cell(fmtDateVn(t.due_date), { width: 1200, align: 'center' }),
          cell(t.difficulties || t.followup_notes || 'Chưa có BC', { width: 1200 }),
        ])
      ),
    ];
    blocks.push(table(uRows, [1500, 3355, 2100, 1200, 1200]));
    blocks.push(emptyPara(12));
  }

  // Phần IV: Nhận xét & Kiến nghị (nếu đã chạy AI tổng hợp lời văn)
  if (data.aiNarrative) {
    blocks.push(para('IV. NHẬN XÉT, ĐÁNH GIÁ VÀ ĐỀ XUẤT HƯỚNG XỬ LÝ', { bold: true, size: 26, spacingAfter: 80 }));
    blocks.push(markdownToDocxParagraphs(data.aiNarrative));
    blocks.push(emptyPara(12));
  }

  blocks.push(signatureBlock());
  saveDocx(blocks.join(''), `Bao_Cao_Chi_Dao_${reportType}_${data.todayVn || getTodayVnStr()}.docx`);
}

/**
 * Xuất Dự thảo Công văn đôn đốc ra file Word (.docx) chuẩn thể thức văn bản Đảng
 */
export function exportUrgeDraftDocx({ task, draftMarkdown }) {
  const blocks = [];
  blocks.push(headerBlock({ orgTop: 'ĐẢNG ỦY XÃ TRÀ BỒNG', orgSub: 'VĂN PHÒNG', place: 'Trà Bồng' }));
  blocks.push(para('Số: ……-CV/VPĐU', { size: 24, spacingBefore: 40, spacingAfter: 20 }));
  blocks.push(
    para(`V/v đôn đốc thực hiện nhiệm vụ chỉ đạo [${task?.task_code || '…'}]`, {
      italic: true,
      size: 24,
      spacingAfter: 100,
    })
  );
  blocks.push(
    para('[DỰ THẢO — TRÌNH LÃNH ĐẠO XEM XÉT, KÝ PHÁT HÀNH]', {
      align: 'center',
      bold: true,
      size: 22,
      color: 'B91C1C',
      spacingAfter: 100,
    })
  );
  if (task?.lead_agency_name) {
    blocks.push(para(`Kính gửi: ${task.lead_agency_name}.`, { align: 'center', bold: true, size: 26, spacingAfter: 120 }));
  }

  blocks.push(markdownToDocxParagraphs(draftMarkdown || ''));
  blocks.push(emptyPara(16));
  blocks.push(
    signatureBlock({
      leftRecipients: [
        'Như trên,',
        'Thường trực Đảng ủy (b/c),',
        'Lưu Văn phòng Đảng ủy.',
      ],
    })
  );

  saveDocx(blocks.join(''), `Du_Thao_Don_Doc_${task?.task_code || getTodayVnStr()}.docx`);
}

/**
 * Sinh đoạn tin ngắn gọn, rõ ràng để dán thẳng vào nhóm Zalo Thường trực / Ban Thường vụ / Cơ quan
 */
export function buildZaloBriefingText(tasks = []) {
  const today = getTodayVnStr();
  const [y, m, d] = today.split('-').map(Number);
  const in2d = new Date(Date.UTC(y, m - 1, d + 2)).toISOString().slice(0, 10);

  const isActive = (t) =>
    !t.tracking_closed && !['completed_verified', 'closed', 'cancelled', 'replaced'].includes(t.business_status);

  const active = tasks.filter(isActive);
  const overdue = active.filter((t) => t.due_date && t.due_date < today);
  const dueToday = active.filter((t) => t.due_date === today);
  const dueSoon = active.filter((t) => t.due_date && t.due_date > today && t.due_date <= in2d);
  const pendingReview = tasks.filter((t) => !t.tracking_closed && t.business_status === 'reported_pending_review');
  const unassigned = active.filter((t) => !t.monitor_specialist_id);

  const lines = [
    `📌 BẢN TIN NHANH THEO DÕI NHIỆM VỤ CHỈ ĐẠO ĐẢNG ỦY XÃ TRÀ BỒNG`,
    `📅 Ngày: ${fmtDateVn(today)}`,
    `━━━━━━━━━━━━━━━━━━`,
    `• Đang theo dõi: ${active.length} nhiệm vụ`,
    `• 🔴 Quá hạn: ${overdue.length}`,
    `• ⏰ Đến hạn hôm nay: ${dueToday.length}`,
    `• 🟡 Sắp đến hạn (≤2 ngày): ${dueSoon.length}`,
    `• 🟣 Đã gửi báo cáo chờ kiểm tra: ${pendingReview.length}`,
    `• 🔵 Chưa giao chuyên viên theo dõi: ${unassigned.length}`,
  ];

  if (overdue.length > 0) {
    lines.push('', '🔴 CÁC NHIỆM VỤ QUÁ HẠN CẦN ĐÔN ĐỐC GẤP:');
    overdue.slice(0, 8).forEach((t, i) => {
      lines.push(`${i + 1}. [${t.task_code}] ${t.title} — ${t.lead_agency_name} (Hạn: ${fmtDateVn(t.due_date)})`);
    });
  }

  if (dueToday.length > 0 || dueSoon.length > 0) {
    lines.push('', '⏰ ĐẾN HẠN HÔM NAY & TRONG 02 NGÀY TỚI:');
    [...dueToday, ...dueSoon].slice(0, 8).forEach((t, i) => {
      lines.push(`${i + 1}. [${t.task_code}] ${t.title} — ${t.lead_agency_name} (Hạn: ${fmtDateVn(t.due_date)})`);
    });
  }

  if (pendingReview.length > 0) {
    lines.push('', '🟣 BÁO CÁO ĐÃ GỬI CHỜ VĂN PHÒNG KIỂM TRA:');
    pendingReview.slice(0, 5).forEach((t, i) => {
      lines.push(`${i + 1}. [${t.task_code}] ${t.lead_agency_name}: ${t.title}`);
    });
  }

  lines.push('', '🔗 Xem chi tiết trên hệ thống: https://quantrivpdutrabong.vercel.app/directives');
  return lines.join('\n');
}
