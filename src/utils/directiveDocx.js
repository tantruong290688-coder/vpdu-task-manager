/**
 * Dựng tệp Word cho công văn đôn đốc và báo cáo theo dõi nhiệm vụ chỉ đạo.
 * Thể thức văn bản của Đảng: Times New Roman, nội dung cỡ 14, số trang giữa lề trên (trừ trang đầu).
 *
 * Mô hình văn bản là mảng khối, dùng chung cho xem trước trên màn hình và xuất Word:
 *   { kind: 'header', left: [[chữ, kiểu]], right: [...] }
 *   { kind: 'p', runs: [[chữ, kiểu]], align, indent }
 *   { kind: 'table', widths, head, rows, center: [chỉ số cột], size, boldLast }
 *   { kind: 'sign', left: [...], right: [...] }
 * kiểu: { b, i, u, size, align }
 */
import PizZip from 'pizzip';
import { saveAs } from 'file-saver';

const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

export const paragraph = (text, opt = {}) => {
  const align = opt.align || 'justify';
  return {
    kind: 'p',
    runs: typeof text === 'string' ? [[text, opt]] : text,
    align,
    indent: opt.indent !== false && align === 'justify',
  };
};

const esc = (s) =>
  String(s ?? '')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const runXml = ([text, o = {}]) => {
  const props =
    (o.b ? '<w:b/>' : '') +
    (o.i ? '<w:i/>' : '') +
    (o.size ? `<w:sz w:val="${o.size * 2}"/><w:szCs w:val="${o.size * 2}"/>` : '') +
    (o.u ? '<w:u w:val="single"/>' : '');
  return String(text)
    .split('\n')
    .map(
      (line, i) =>
        `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}${i ? '<w:br/>' : ''}<w:t xml:space="preserve">${esc(line)}</w:t></w:r>`
    )
    .join('');
};

const pXml = ({ runs, align = 'justify', indent, before = 60, after = 60, line = 264, keepNext }) => {
  const jc = { justify: 'both', center: 'center', left: 'left' }[align] || 'both';
  return (
    `<w:p><w:pPr>${keepNext ? '<w:keepNext/>' : ''}<w:spacing w:before="${before}" w:after="${after}" w:line="${line}" w:lineRule="auto"/>` +
    `${indent ? '<w:ind w:firstLine="567"/>' : ''}<w:jc w:val="${jc}"/></w:pPr>${runs.map(runXml).join('')}</w:p>`
  );
};

const tableXml = (widths, rows, { border, head }) => {
  const borders = border
    ? `<w:tblBorders>${['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
        .map((n) => `<w:${n} w:val="single" w:sz="4" w:space="0" w:color="auto"/>`)
        .join('')}</w:tblBorders>`
    : '';
  const body = rows
    .map((cells, i) => {
      const isHead = head && i === 0;
      const tds = cells
        .map(
          (c, j) =>
            `<w:tc><w:tcPr><w:tcW w:w="${widths[j]}" w:type="dxa"/>${isHead ? '<w:vAlign w:val="center"/>' : ''}</w:tcPr>${c}</w:tc>`
        )
        .join('');
      return `<w:tr><w:trPr><w:cantSplit/>${isHead ? '<w:tblHeader/>' : ''}</w:trPr>${tds}</w:tr>`;
    })
    .join('');
  return (
    `<w:tbl><w:tblPr><w:tblW w:w="${widths.reduce((a, b) => a + b, 0)}" w:type="dxa"/><w:tblInd w:w="0" w:type="dxa"/>${borders}` +
    `<w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="70" w:type="dxa"/><w:right w:w="70" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
    `<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${body}</w:tbl>`
  );
};

const linesXml = (lines) =>
  lines
    .map(([text, o = {}]) => pXml({ runs: [[text, o]], align: o.align || 'center', before: 0, after: 0, line: 240 }))
    .join('');

const blockXml = (block, next) => {
  if (block.kind === 'p') return pXml({ ...block, keepNext: next?.kind === 'sign' });
  if (block.kind === 'header' || block.kind === 'sign') {
    const widths = block.kind === 'header' ? [4300, 5054] : [4600, 4754];
    const gap = block.kind === 'header' ? pXml({ runs: [['', {}]], align: 'left' }) : '';
    return tableXml(widths, [[linesXml(block.left), linesXml(block.right)]], { border: false }) + gap;
  }
  const size = block.size || 12;
  const cell = (text, j, b) =>
    pXml({
      runs: [[text, { b, size }]],
      align: b || (block.center || []).includes(j) ? 'center' : 'left',
      before: 30,
      after: 30,
      line: 240,
    });
  const lastRow = block.rows.length - 1;
  const rows = [
    block.head.map((t, j) => cell(t, j, true)),
    ...block.rows.map((r, i) => r.map((t, j) => cell(t, j, Boolean(block.boldLast) && i === lastRow))),
  ];
  return (
    tableXml(block.widths, rows, { border: true, head: true }) + pXml({ runs: [['', {}]], align: 'left', before: 0, after: 0 })
  );
};

/** Tạo tệp .docx (Blob) từ mô hình văn bản */
export function buildDirectiveDocx(blocks) {
  const body = blocks.map((b, i) => blockXml(b, blocks[i + 1])).join('');
  const field = (t) => `<w:r><w:fldChar w:fldCharType="${t}"/></w:r>`;
  const rel = (id, type, target) =>
    `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
  const rels = (items) =>
    `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items}</Relationships>`;
  const part = (name, type) =>
    `<Override PartName="/word/${name}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${type}+xml"/>`;

  const zip = new PizZip();
  zip.file(
    '[Content_Types].xml',
    `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${part('document', 'document.main')}${part('styles', 'styles')}${part('header1', 'header')}</Types>`
  );
  zip.file('_rels/.rels', rels(rel('rId1', 'officeDocument', 'word/document.xml')));
  zip.file(
    'word/_rels/document.xml.rels',
    rels(rel('rId1', 'styles', 'styles.xml') + rel('rId2', 'header', 'header1.xml'))
  );
  zip.file(
    'word/styles.xml',
    `${XML}<w:styles ${NS}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="Times New Roman" w:cs="Times New Roman"/><w:sz w:val="28"/><w:szCs w:val="28"/><w:lang w:val="vi-VN"/></w:rPr></w:rPrDefault><w:pPrDefault/></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style></w:styles>`
  );
  zip.file(
    'word/header1.xml',
    `${XML}<w:hdr ${NS}><w:p><w:pPr><w:jc w:val="center"/></w:pPr>${field('begin')}<w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>${field('separate')}<w:r><w:t>2</w:t></w:r>${field('end')}</w:p></w:hdr>`
  );
  zip.file(
    'word/document.xml',
    `${XML}<w:document ${NS}><w:body>${body}<w:sectPr><w:headerReference w:type="default" r:id="rId2"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="851" w:bottom="1134" w:left="1701" w:header="567" w:footer="567" w:gutter="0"/><w:titlePg/></w:sectPr></w:body></w:document>`
  );
  return zip.generate({ type: 'blob', mimeType: DOCX_MIME });
}

export const saveDirectiveDocx = (blocks, fileName) => saveAs(buildDirectiveDocx(blocks), fileName);

/** Bỏ dấu tiếng Việt để đặt tên tệp */
export const asciiName = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .replace(/[^\w ]+/g, '')
    .slice(0, 50)
    .trim();
