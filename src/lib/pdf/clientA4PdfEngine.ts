import { convertNumberToWords } from '@/lib/financeEngine';
import { formatPkPhone } from '@/lib/phoneUtils';

export type PdfFontId = 'F1' | 'F2' | 'F3' | 'F4';

export interface PdfPageSize {
  width: number;
  height: number;
}

export const A4_PORTRAIT: PdfPageSize = { width: 595.28, height: 841.89 };
export const A4_LANDSCAPE: PdfPageSize = { width: 841.89, height: 595.28 };

const SLATE_50 = '#F8FAFC';
const SLATE_100 = '#F1F5F9';
const SLATE_200 = '#E2E8F0';
const SLATE_300 = '#CBD5E1';
const SLATE_400 = '#94A3B8';
const SLATE_500 = '#64748B';
const SLATE_700 = '#334155';
const SLATE_900 = '#0F172A';
const WHITE = '#FFFFFF';
const GREEN_DARK = '#1B5E20';
const GREEN_SOFT = '#E8F5E9';
const BLUE_DARK = '#0D47A1';
const BLUE_SOFT = '#E3F2FD';
const RED_DARK = '#B71C1C';
const RED_SOFT = '#FFEBEE';

interface ChallanCopyTheme {
  label: string;
  accent: string;
  soft: string;
}

const THREE_PART_COPIES: ChallanCopyTheme[] = [
  { label: 'SCHOOL COPY', accent: GREEN_DARK, soft: GREEN_SOFT },
  { label: 'ACCOUNTS COPY', accent: BLUE_DARK, soft: BLUE_SOFT },
  { label: 'STUDENT / PARENT COPY', accent: RED_DARK, soft: RED_SOFT },
];

const ID_CARD_ROLE_THEMES: Record<string, { accent: string; soft: string; label: string }> = {
  student: { accent: '#0D47A1', soft: '#EFF6FF', label: 'STUDENT' },
  teacher: { accent: '#047857', soft: '#ECFDF5', label: 'TEACHER' },
  principal: { accent: '#6D28D9', soft: '#F5F3FF', label: 'PRINCIPAL' },
  accountant: { accent: '#B45309', soft: '#FFFBEB', label: 'ACCOUNTANT' },
  admin: { accent: '#0F172A', soft: '#F1F5F9', label: 'ADMIN' },
  superadmin: { accent: '#0F172A', soft: '#F1F5F9', label: 'SUPER ADMIN' },
  parent: { accent: '#0E7490', soft: '#ECFEFF', label: 'PARENT' },
};

function safeStr(value: unknown, fallback = ''): string {
  if (value === null || value === undefined) return fallback;
  const text = String(value).trim();
  return text || fallback;
}

function safeNum(value: unknown, fallback = 0): number {
  if (value === null || value === undefined || typeof value === 'boolean') return fallback;
  const num = Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function fmtMoney(amount: unknown, prefix = 'Rs '): string {
  const num = Math.round(safeNum(amount, 0) * 100) / 100;
  const formatted = Number.isInteger(num)
    ? num.toLocaleString('en-US')
    : num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${prefix}${formatted}`;
}

function normalizeAsciiForPdf(text: string): string {
  return (text || '')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2013\u2014\u2015]/g, '-')
    .replace(/[\u2022\u2023\u25E6\u2043\u2219]/g, '*')
    .replace(/\u2026/g, '...')
    .replace(/\u20A8|\u20B9/g, 'Rs ')
    .replace(/\u00A0/g, ' ')
    .replace(/[^\x20-\x7E\n]/g, ' ');
}

function escapePdfLiteral(text: string): string {
  const clean = normalizeAsciiForPdf(text).replace(/[^\x20-\x7E]/g, ' ');
  return clean.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function hexToRgb01(hex: string): string {
  const cleaned = hex.replace('#', '').trim();
  if (!/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return '0.059 0.090 0.165';
  }
  const r = parseInt(cleaned.slice(0, 2), 16) / 255;
  const g = parseInt(cleaned.slice(2, 4), 16) / 255;
  const b = parseInt(cleaned.slice(4, 6), 16) / 255;
  return `${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)}`;
}

function estimateCharWidthRatio(ch: string, font: PdfFontId): number {
  if (font === 'F4') return 0.6;
  const boldBoost = font === 'F2' ? 1.06 : 1.0;
  if (ch === ' ') return 0.28 * boldBoost;
  if ('ilIjft.,:;|\'!`'.includes(ch)) return 0.28 * boldBoost;
  if ('r()[]{}/\\-"'.includes(ch)) return 0.36 * boldBoost;
  if ('WMm@%&_'.includes(ch)) return 0.84 * boldBoost;
  if (ch >= 'A' && ch <= 'Z') return 0.66 * boldBoost;
  if (ch >= '0' && ch <= '9') return 0.56 * boldBoost;
  return 0.52 * boldBoost;
}

function estimateTextWidthPt(text: string, size: number, font: PdfFontId = 'F1'): number {
  const clean = normalizeAsciiForPdf(text).replace(/\n/g, ' ');
  let sum = 0;
  for (let i = 0; i < clean.length; i += 1) {
    sum += estimateCharWidthRatio(clean[i], font);
  }
  return sum * size;
}

function wrapTextToWidth(
  text: string,
  maxWidthPt: number,
  size: number,
  font: PdfFontId = 'F1'
): string[] {
  const safeMax = Math.max(18, maxWidthPt);
  const paragraphs = normalizeAsciiForPdf(text).replace(/\r/g, '').split('\n');
  const out: string[] = [];

  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      out.push('');
      continue;
    }

    const tokens: string[] = [];
    for (const word of words) {
      if (estimateTextWidthPt(word, size, font) <= safeMax) {
        tokens.push(word);
      } else {
        let chunk = '';
        for (const ch of word) {
          if (chunk && estimateTextWidthPt(chunk + ch, size, font) > safeMax) {
            tokens.push(chunk);
            chunk = ch;
          } else {
            chunk += ch;
          }
        }
        if (chunk) tokens.push(chunk);
      }
    }

    let current = '';
    for (const token of tokens) {
      const candidate = current ? `${current} ${token}` : token;
      if (!current || estimateTextWidthPt(candidate, size, font) <= safeMax) {
        current = candidate;
      } else {
        out.push(current);
        current = token;
      }
    }
    if (current) out.push(current);
  }

  return out.length > 0 ? out : [''];
}

function truncateTextToWidth(
  text: string,
  maxWidthPt: number,
  size: number,
  font: PdfFontId = 'F1'
): string {
  const clean = normalizeAsciiForPdf(text).replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (estimateTextWidthPt(clean, size, font) <= maxWidthPt) return clean;
  let result = clean;
  while (result.length > 1 && estimateTextWidthPt(`${result}...`, size, font) > maxWidthPt) {
    result = result.slice(0, -1);
  }
  return `${result.trimEnd()}...`;
}

function normalizePhoneDisplay(raw: unknown): string {
  const text = safeStr(raw);
  if (!text || text.toUpperCase() === 'N/A') return 'N/A';
  const normalized = formatPkPhone(text);
  return normalized || text;
}

function resolvePrintedByStamp(payload: Record<string, unknown>): string {
  const explicit = safeStr(payload.printedBy);
  if (explicit) return explicit;
  const name = safeStr(payload.printedByName, 'BLS Staff');
  const role = safeStr(payload.printedByRole, 'Staff');
  return /\([^)]+\)$/.test(name) ? name : `${name} (${role})`;
}

class PdfPageCanvas {
  readonly width: number;
  readonly height: number;
  readonly ops: string[] = [];

  constructor(size: PdfPageSize) {
    this.width = size.width;
    this.height = size.height;
  }

  private toPdfY(yTop: number): number {
    return this.height - yTop;
  }

  drawRect(
    x: number,
    yTop: number,
    w: number,
    h: number,
    opts: { fillHex?: string; strokeHex?: string; lineWidth?: number; dash?: string } = {}
  ): void {
    const yBottom = this.height - yTop - h;
    const parts: string[] = ['q'];
    if (opts.lineWidth !== undefined) {
      parts.push(`${opts.lineWidth.toFixed(2)} w`);
    }
    if (opts.dash) {
      parts.push(`${opts.dash} d`);
    }
    if (opts.fillHex) {
      parts.push(`${hexToRgb01(opts.fillHex)} rg`);
    }
    if (opts.strokeHex) {
      parts.push(`${hexToRgb01(opts.strokeHex)} RG`);
    }
    parts.push(`${x.toFixed(2)} ${yBottom.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re`);
    if (opts.fillHex && opts.strokeHex) {
      parts.push('B');
    } else if (opts.fillHex) {
      parts.push('f');
    } else {
      parts.push('S');
    }
    parts.push('Q');
    this.ops.push(parts.join(' '));
  }

  drawLine(
    x1: number,
    y1Top: number,
    x2: number,
    y2Top: number,
    opts: { strokeHex?: string; lineWidth?: number; dash?: string } = {}
  ): void {
    const parts: string[] = ['q'];
    parts.push(`${(opts.lineWidth ?? 0.75).toFixed(2)} w`);
    if (opts.dash) {
      parts.push(`${opts.dash} d`);
    }
    parts.push(`${hexToRgb01(opts.strokeHex ?? SLATE_300)} RG`);
    parts.push(
      `${x1.toFixed(2)} ${this.toPdfY(y1Top).toFixed(2)} m ${x2.toFixed(2)} ${this.toPdfY(y2Top).toFixed(2)} l S`
    );
    parts.push('Q');
    this.ops.push(parts.join(' '));
  }

  drawText(
    text: string,
    x: number,
    yBaselineTop: number,
    opts: {
      font?: PdfFontId;
      size?: number;
      colorHex?: string;
      align?: 'left' | 'right' | 'center';
      maxWidthPt?: number;
    } = {}
  ): void {
    const font = opts.font ?? 'F1';
    const size = opts.size ?? 9;
    const align = opts.align ?? 'left';
    let rendered = normalizeAsciiForPdf(text).replace(/\n/g, ' ');
    if (opts.maxWidthPt !== undefined && opts.maxWidthPt > 0) {
      rendered = truncateTextToWidth(rendered, opts.maxWidthPt, size, font);
    }
    if (!rendered) return;

    const textWidth = estimateTextWidthPt(rendered, size, font);
    let drawX = x;
    if (align === 'right') {
      drawX = x - textWidth;
    } else if (align === 'center') {
      drawX = x - textWidth / 2;
    }

    const pdfY = this.toPdfY(yBaselineTop);
    const rgb = hexToRgb01(opts.colorHex ?? SLATE_900);
    this.ops.push(
      `q ${rgb} rg BT /${font} ${size.toFixed(1)} Tf ${drawX.toFixed(2)} ${pdfY.toFixed(2)} Td (${escapePdfLiteral(rendered)}) Tj ET Q`
    );
  }
}

function assemblePdfDocument(pages: PdfPageCanvas[]): Uint8Array {
  const safePages = pages.length > 0 ? pages : [new PdfPageCanvas(A4_PORTRAIT)];
  const objects: string[] = [];

  objects.push('1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj');

  const pageObjectIds: number[] = safePages.map((_, idx) => 7 + idx * 2);
  objects.push(
    `2 0 obj << /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${safePages.length} >> endobj`
  );
  objects.push('3 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj');
  objects.push('4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >> endobj');
  objects.push('5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique >> endobj');
  objects.push('6 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Courier >> endobj');

  safePages.forEach((page, idx) => {
    const pageObjId = 7 + idx * 2;
    const contentObjId = pageObjId + 1;
    const stream = page.ops.join('\n');
    objects.push(
      `${pageObjId} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.width.toFixed(2)} ${page.height.toFixed(2)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R /F4 6 0 R >> >> /Contents ${contentObjId} 0 R >> endobj`
    );
    objects.push(
      `${contentObjId} 0 obj << /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj`
    );
  });

  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const headerBytes = encoder.encode('%PDF-1.4\n');
  chunks.push(headerBytes);

  let byteCursor = headerBytes.length;
  const offsets: number[] = [0];

  for (const obj of objects) {
    offsets.push(byteCursor);
    const objBytes = encoder.encode(`${obj}\n`);
    chunks.push(objBytes);
    byteCursor += objBytes.length;
  }

  const xrefStart = byteCursor;
  let xrefStr = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    xrefStr += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  xrefStr += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;
  chunks.push(encoder.encode(xrefStr));

  const totalLength = chunks.reduce((acc, c) => acc + c.length, 0);
  const output = new Uint8Array(totalLength);
  let pos = 0;
  for (const chunk of chunks) {
    output.set(chunk, pos);
    pos += chunk.length;
  }
  return output;
}

interface NormalizedChallanEntry {
  schoolName: string;
  challanNo: string;
  issueDate: string;
  monthYear: string;
  dueLabel: string;
  studentName: string;
  fatherName: string;
  regNo: string;
  className: string;
  contact: string;
  grossMonthly: number;
  discountPolicy: string;
  discountAmount: number;
  annualAndOther: number;
  arrearsAmount: number;
  unpaidMonthsCount: number;
  paidAmount: number;
  lateFine: number;
  totalWithinDue: number;
  totalAfterDue: number;
  amountInWords: string;
  printedBy: string;
  receivedBy: string;
  printedAt: string;
}

function normalizeChallanEntry(
  raw: Record<string, unknown>,
  parentPayload: Record<string, unknown>
): NormalizedChallanEntry {
  const schoolName = safeStr(raw.schoolName || parentPayload.schoolName, 'BISMILLAH LOGICAL SCHOOL (BLS)');
  const regNo = safeStr(raw.regNo || raw.studentId, 'BLS-STU');
  const challanNo = safeStr(raw.challanNo || raw.voucherNo, `CHL-${regNo}`);
  const issueDate = safeStr(raw.issueDate, new Date().toLocaleDateString('en-GB'));
  const monthPart = safeStr(raw.monthYear || raw.month, '');
  const yearPart = safeStr(raw.year, '');
  const monthYear =
    monthPart && yearPart && !monthPart.includes(yearPart)
      ? `${monthPart} ${yearPart}`
      : monthPart || new Date().toLocaleDateString('en-GB', { month: 'long', year: 'numeric' });
  const dueOrdinal = safeStr(raw.dueDayOrdinal);
  const dueDateRaw = safeStr(raw.dueDate);
  const dueLabel = dueOrdinal
    ? `${dueOrdinal} ${monthYear}`
    : dueDateRaw
      ? dueDateRaw.slice(0, 16)
      : `08th ${monthYear}`;

  const grossMonthly = safeNum(raw.grossMonthly ?? raw.baseFee ?? raw.totalFee, 0);
  const discountAmount = Math.max(0, safeNum(raw.discountAmount ?? raw.concessionAmount, 0));
  const discountPolicy = safeStr(raw.discountPolicy ?? raw.concessionType, 'Discount');
  const annualAndOther = Math.max(0, safeNum(raw.annualAndOther, 0));
  const arrearsAmount = Math.max(0, safeNum(raw.arrearsAmount, 0));
  const unpaidMonthsCount = Math.max(0, Math.floor(safeNum(raw.unpaidMonthsCount, 0)));
  const paidAmount = Math.max(0, safeNum(raw.paid, 0));
  const lateFine = Math.max(0, safeNum(raw.lateFine ?? raw.standardLateFine, 0));

  const computedDue = Math.max(
    0,
    grossMonthly - discountAmount + annualAndOther + arrearsAmount - paidAmount
  );
  const totalWithinDue = safeNum(
    raw.totalWithinDue ?? raw.primaryPayableAmount ?? raw.balance,
    computedDue
  );
  const totalAfterDue = safeNum(
    raw.totalAfterDue ?? raw.payableAfterDueDate,
    totalWithinDue + lateFine
  );
  const amountInWords =
    safeStr(raw.amountInWords) || convertNumberToWords(Math.round(totalWithinDue));

  const contact = normalizePhoneDisplay(
    raw.contact ?? raw.whatsappPhone ?? raw.phone ?? parentPayload.contact
  );

  return {
    schoolName,
    challanNo,
    issueDate,
    monthYear,
    dueLabel,
    studentName: safeStr(raw.studentName, 'Student'),
    fatherName: safeStr(raw.fatherName, 'Guardian'),
    regNo,
    className: safeStr(raw.className, 'Assigned Class'),
    contact,
    grossMonthly,
    discountPolicy,
    discountAmount,
    annualAndOther,
    arrearsAmount,
    unpaidMonthsCount,
    paidAmount,
    lateFine,
    totalWithinDue,
    totalAfterDue,
    amountInWords,
    printedBy: safeStr(raw.printedBy) || resolvePrintedByStamp(parentPayload),
    receivedBy: safeStr(raw.receivedBy || parentPayload.receivedBy),
    printedAt: safeStr(raw.printedAt || parentPayload.printedAt, new Date().toLocaleString('en-GB')),
  };
}

function renderChallanColumn(
  page: PdfPageCanvas,
  entry: NormalizedChallanEntry,
  copy: ChallanCopyTheme,
  x: number,
  y: number,
  w: number,
  h: number
): void {
  // Dashed outer border
  page.drawRect(x, y, w, h, {
    fillHex: WHITE,
    strokeHex: SLATE_400,
    lineWidth: 0.9,
    dash: '[4 3] 0',
  });

  const pad = 8;
  const innerX = x + pad;
  const innerW = w - pad * 2;
  let cy = y + pad;

  // Top colored banner
  const bannerH = 34;
  page.drawRect(innerX, cy, innerW, bannerH, { fillHex: copy.accent });
  page.drawText(entry.schoolName, innerX + innerW / 2, cy + 14, {
    font: 'F2',
    size: 9.5,
    colorHex: WHITE,
    align: 'center',
    maxWidthPt: innerW - 8,
  });
  page.drawText('Official 3-Part Institutional Fee Challan', innerX + innerW / 2, cy + 26, {
    font: 'F1',
    size: 6.8,
    colorHex: WHITE,
    align: 'center',
    maxWidthPt: innerW - 8,
  });
  cy += bannerH + 5;

  // Copy badge
  const badgeH = 17;
  page.drawRect(innerX, cy, innerW, badgeH, { fillHex: copy.soft });
  page.drawText(copy.label, innerX + innerW / 2, cy + 11.8, {
    font: 'F2',
    size: 8.5,
    colorHex: copy.accent,
    align: 'center',
  });
  cy += badgeH + 10;

  // Meta rows
  page.drawText(`Challan #: ${entry.challanNo}`, innerX, cy, {
    font: 'F2',
    size: 7.5,
    colorHex: SLATE_900,
    maxWidthPt: innerW * 0.62,
  });
  page.drawText(`Issue: ${entry.issueDate}`, innerX + innerW, cy, {
    font: 'F1',
    size: 7.5,
    colorHex: SLATE_700,
    align: 'right',
  });
  cy += 11;

  page.drawText(`Month: ${entry.monthYear}`, innerX, cy, {
    font: 'F1',
    size: 7.5,
    colorHex: SLATE_700,
    maxWidthPt: innerW * 0.54,
  });
  page.drawText(`DUE: ${entry.dueLabel}`, innerX + innerW, cy, {
    font: 'F2',
    size: 7.5,
    colorHex: RED_DARK,
    align: 'right',
    maxWidthPt: innerW * 0.48,
  });
  cy += 7;

  // Student Box
  const stuBoxH = 56;
  page.drawRect(innerX, cy, innerW, stuBoxH, {
    fillHex: SLATE_100,
    strokeHex: SLATE_300,
    lineWidth: 0.6,
  });
  page.drawText(entry.studentName.toUpperCase(), innerX + 6, cy + 13, {
    font: 'F2',
    size: 9.2,
    colorHex: SLATE_900,
    maxWidthPt: innerW - 12,
  });
  page.drawText(`Father: ${entry.fatherName}`, innerX + 6, cy + 25, {
    font: 'F1',
    size: 7.8,
    colorHex: SLATE_700,
    maxWidthPt: innerW - 12,
  });
  page.drawText(`Class: ${entry.className}`, innerX + 6, cy + 37, {
    font: 'F1',
    size: 7.8,
    colorHex: SLATE_700,
    maxWidthPt: innerW * 0.52,
  });
  page.drawText(`Reg: ${entry.regNo}`, innerX + innerW - 6, cy + 37, {
    font: 'F2',
    size: 7.8,
    colorHex: SLATE_900,
    align: 'right',
    maxWidthPt: innerW * 0.46,
  });
  page.drawText(`Contact: ${entry.contact}`, innerX + 6, cy + 49, {
    font: 'F4',
    size: 7.6,
    colorHex: SLATE_700,
    maxWidthPt: innerW - 12,
  });
  cy += stuBoxH + 8;

  // Fee Table Header
  const thH = 18;
  page.drawRect(innerX, cy, innerW, thH, { fillHex: SLATE_200 });
  page.drawText('FEE PARTICULARS', innerX + 5, cy + 12, {
    font: 'F2',
    size: 7.4,
    colorHex: SLATE_900,
  });
  page.drawText('AMOUNT (RS)', innerX + innerW - 5, cy + 12, {
    font: 'F2',
    size: 7.4,
    colorHex: SLATE_900,
    align: 'right',
  });
  cy += thH;

  const feeRows: Array<{ label: string; amount: string; color?: string; bold?: boolean }> = [
    { label: 'Monthly Tuition Fee', amount: fmtMoney(entry.grossMonthly, '') },
  ];
  if (entry.discountAmount > 0) {
    feeRows.push({
      label: `Discount (${entry.discountPolicy})`,
      amount: `-${fmtMoney(entry.discountAmount, '')}`,
      color: '#2E7D32',
    });
  }
  if (entry.annualAndOther > 0) {
    feeRows.push({
      label: 'Annual & Other Charges',
      amount: fmtMoney(entry.annualAndOther, ''),
    });
  }
  if (entry.arrearsAmount > 0) {
    feeRows.push({
      label: `Previous Arrears (${entry.unpaidMonthsCount || 1}m)`,
      amount: fmtMoney(entry.arrearsAmount, ''),
      color: RED_DARK,
      bold: true,
    });
  }
  if (entry.paidAmount > 0) {
    feeRows.push({
      label: 'Already Paid',
      amount: `-${fmtMoney(entry.paidAmount, '')}`,
      color: BLUE_DARK,
    });
  }

  for (const row of feeRows) {
    cy += 14;
    page.drawText(row.label, innerX + 5, cy, {
      font: row.bold ? 'F2' : 'F1',
      size: 8.2,
      colorHex: row.color ?? SLATE_900,
      maxWidthPt: innerW - 70,
    });
    page.drawText(row.amount, innerX + innerW - 5, cy, {
      font: row.bold ? 'F2' : 'F1',
      size: 8.2,
      colorHex: row.color ?? SLATE_900,
      align: 'right',
    });
    page.drawLine(innerX, cy + 4, innerX + innerW, cy + 4, {
      strokeHex: SLATE_200,
      lineWidth: 0.5,
    });
    cy += 4;
  }

  // Bottom anchored totals + signatures + audit block
  const footerHeight = entry.receivedBy ? 42 : 31;
  const sigBlockY = y + h - pad - footerHeight - 22;
  const wordsLines = wrapTextToWidth(`In Words: ${entry.amountInWords}`, innerW - 10, 7.2, 'F3').slice(0, 2);
  const totalsBoxH = 54 + wordsLines.length * 10;
  const totalsY = sigBlockY - totalsBoxH - 12;

  page.drawLine(innerX, totalsY, innerX + innerW, totalsY, {
    strokeHex: SLATE_400,
    lineWidth: 1,
  });

  let ty = totalsY + 14;
  page.drawText('Payable By Due Date:', innerX + 4, ty, {
    font: 'F2',
    size: 9.5,
    colorHex: SLATE_900,
  });
  page.drawText(fmtMoney(entry.totalWithinDue), innerX + innerW - 4, ty, {
    font: 'F2',
    size: 10,
    colorHex: SLATE_900,
    align: 'right',
  });

  ty += 14;
  page.drawText('Late Fee (After Due Date):', innerX + 4, ty, {
    font: 'F1',
    size: 8.2,
    colorHex: RED_DARK,
  });
  page.drawText(`+ ${fmtMoney(entry.lateFine)}`, innerX + innerW - 4, ty, {
    font: 'F1',
    size: 8.2,
    colorHex: RED_DARK,
    align: 'right',
  });

  ty += 14;
  page.drawText('After Due Date:', innerX + 4, ty, {
    font: 'F2',
    size: 9,
    colorHex: RED_DARK,
  });
  page.drawText(fmtMoney(entry.totalAfterDue), innerX + innerW - 4, ty, {
    font: 'F2',
    size: 9.2,
    colorHex: RED_DARK,
    align: 'right',
  });

  ty += 13;
  for (const wLine of wordsLines) {
    page.drawText(wLine, innerX + 4, ty, {
      font: 'F3',
      size: 7.2,
      colorHex: SLATE_500,
    });
    ty += 10;
  }

  // Signatures
  const sigHalf = (innerW - 12) / 2;
  page.drawLine(innerX, sigBlockY, innerX + sigHalf, sigBlockY, {
    strokeHex: SLATE_400,
    lineWidth: 0.7,
  });
  page.drawText('ACCOUNTS OFFICE', innerX + sigHalf / 2, sigBlockY + 10, {
    font: 'F1',
    size: 6.8,
    colorHex: SLATE_500,
    align: 'center',
  });

  const rightSigX = innerX + sigHalf + 12;
  page.drawLine(rightSigX, sigBlockY, rightSigX + sigHalf, sigBlockY, {
    strokeHex: SLATE_400,
    lineWidth: 0.7,
  });
  page.drawText('CASHIER / BANK STAMP', rightSigX + sigHalf / 2, sigBlockY + 10, {
    font: 'F1',
    size: 6.8,
    colorHex: SLATE_500,
    align: 'center',
  });

  // Audit footer
  const auditTopY = sigBlockY + 18;
  page.drawLine(innerX, auditTopY, innerX + innerW, auditTopY, {
    strokeHex: SLATE_300,
    lineWidth: 0.6,
    dash: '[2 2] 0',
  });
  let ay = auditTopY + 10;
  page.drawText(`Printed By: ${entry.printedBy}`, innerX, ay, {
    font: 'F2',
    size: 7.0,
    colorHex: SLATE_700,
    maxWidthPt: innerW,
  });
  if (entry.receivedBy) {
    ay += 10;
    page.drawText(`Received By: ${entry.receivedBy}`, innerX, ay, {
      font: 'F2',
      size: 7.0,
      colorHex: GREEN_DARK,
      maxWidthPt: innerW,
    });
  }
  ay += 10;
  page.drawText(`Printed: ${entry.printedAt}`, innerX, ay, {
    font: 'F4',
    size: 6.5,
    colorHex: SLATE_500,
    maxWidthPt: innerW,
  });
}

/**
 * Generates a Landscape A4 3-Part Challan PDF (`SCHOOL COPY | ACCOUNTS COPY | STUDENT / PARENT COPY`).
 * Supports both single challan payloads and bulk `payload.challans[]` arrays (one A4 page per student).
 */
export function generateClientA4ChallanPdfBytes(payload: Record<string, unknown>): Uint8Array {
  const rawList = Array.isArray(payload.challans)
    ? (payload.challans as Array<Record<string, unknown>>)
    : [payload];

  const entries =
    rawList.length > 0 ? rawList.map((item) => normalizeChallanEntry(item, payload)) : [];

  if (entries.length === 0) {
    const emptyPage = new PdfPageCanvas(A4_LANDSCAPE);
    emptyPage.drawText('No fee challans selected for generation.', 40, 80, {
      font: 'F2',
      size: 13,
      colorHex: SLATE_700,
    });
    return assemblePdfDocument([emptyPage]);
  }

  const margin = 16;
  const colGap = 14;
  const colW = (A4_LANDSCAPE.width - margin * 2 - colGap * 2) / 3;
  const colH = A4_LANDSCAPE.height - margin * 2;

  const pages = entries.map((entry) => {
    const page = new PdfPageCanvas(A4_LANDSCAPE);
    THREE_PART_COPIES.forEach((copy, colIdx) => {
      const colX = margin + colIdx * (colW + colGap);
      renderChallanColumn(page, entry, copy, colX, margin, colW, colH);
      if (colIdx < THREE_PART_COPIES.length - 1) {
        const cutX = colX + colW + colGap / 2;
        page.drawLine(cutX, margin, cutX, margin + colH, {
          strokeHex: SLATE_300,
          lineWidth: 0.6,
          dash: '[3 3] 0',
        });
      }
    });
    return page;
  });

  return assemblePdfDocument(pages);
}

/**
 * Generates a Portrait A4 Official Fee Payment Receipt PDF with itemized breakdown,
 * highlighted Amount Received box, In Words line, signature lines, and audit stamps.
 */
export function generateClientA4ReceiptPdfBytes(payload: Record<string, unknown>): Uint8Array {
  const page = new PdfPageCanvas(A4_PORTRAIT);
  const margin = 32;
  const contentW = A4_PORTRAIT.width - margin * 2;

  const schoolName = safeStr(payload.schoolName, 'BISMILLAH LOGICAL SCHOOL (BLS)');
  const voucherNo = safeStr(payload.voucherNo || payload.receiptNo, 'REC-0001');
  const status = safeStr(payload.status, 'PAID').toUpperCase();
  const studentName = safeStr(payload.studentName, 'Student');
  const fatherName = safeStr(payload.fatherName, 'Guardian');
  const regNo = safeStr(payload.regNo || payload.studentId, 'N/A');
  const className = safeStr(payload.className, 'Assigned Class');
  const contact = normalizePhoneDisplay(payload.contact ?? payload.whatsappPhone ?? payload.phone);
  const paymentDate = safeStr(payload.paymentDate || payload.paidAt, new Date().toLocaleDateString('en-GB'));
  const paymentMethod = safeStr(payload.paymentMethod, 'CASH').toUpperCase();
  const reference = safeStr(payload.reference, '-');
  const cycle = [safeStr(payload.month), safeStr(payload.year)].filter(Boolean).join(' ') || 'Current Cycle';

  const baseFee = safeNum(payload.baseFee ?? payload.totalFee ?? payload.amount, 0);
  const concession = Math.max(0, safeNum(payload.concessionAmount ?? payload.concession, 0));
  const lateFine = Math.max(0, safeNum(payload.lateFine ?? payload.appliedLateFine, 0));
  const totalFee = Math.max(0, safeNum(payload.totalFee, Math.max(0, baseFee - concession + lateFine)));
  const amountReceived = Math.max(
    0,
    safeNum(payload.amount ?? payload.paid ?? payload.primaryPayableAmount, totalFee)
  );
  const balance = Math.max(0, safeNum(payload.balance, totalFee - amountReceived));
  const amountInWords =
    safeStr(payload.amountInWords) || convertNumberToWords(Math.round(amountReceived));

  const printedBy = resolvePrintedByStamp(payload);
  const receivedBy = safeStr(payload.receivedBy || payload.receivedByName);
  const printedAt = safeStr(payload.printedAt, new Date().toLocaleString('en-GB'));

  let cy = margin;

  // Header Banner
  const headerH = 68;
  page.drawRect(margin, cy, contentW, headerH, { fillHex: BLUE_DARK });
  page.drawText(schoolName, margin + 16, cy + 25, {
    font: 'F2',
    size: 14,
    colorHex: WHITE,
    maxWidthPt: contentW - 160,
  });
  page.drawText('OFFICIAL FEE PAYMENT RECEIPT', margin + 16, cy + 44, {
    font: 'F1',
    size: 9.5,
    colorHex: BLUE_SOFT,
  });
  page.drawRect(margin + contentW - 138, cy + 14, 124, 40, { fillHex: WHITE });
  page.drawText(`RECEIPT # ${voucherNo}`, margin + contentW - 76, cy + 30, {
    font: 'F2',
    size: 8.5,
    colorHex: BLUE_DARK,
    align: 'center',
    maxWidthPt: 116,
  });
  page.drawText(`STATUS: ${status}`, margin + contentW - 76, cy + 44, {
    font: 'F2',
    size: 8,
    colorHex: GREEN_DARK,
    align: 'center',
  });
  cy += headerH + 16;

  // Payee & Payment Info Card
  const infoH = 92;
  page.drawRect(margin, cy, contentW, infoH, {
    fillHex: SLATE_50,
    strokeHex: SLATE_300,
    lineWidth: 0.8,
  });
  const halfW = contentW / 2;
  page.drawLine(margin + halfW, cy + 8, margin + halfW, cy + infoH - 8, {
    strokeHex: SLATE_200,
    lineWidth: 0.7,
  });

  page.drawText('PAYEE DETAILS', margin + 12, cy + 16, {
    font: 'F2',
    size: 8,
    colorHex: SLATE_500,
  });
  page.drawText(`Student: ${studentName}`, margin + 12, cy + 31, {
    font: 'F2',
    size: 9.5,
    colorHex: SLATE_900,
    maxWidthPt: halfW - 20,
  });
  page.drawText(`Father: ${fatherName}`, margin + 12, cy + 45, {
    font: 'F1',
    size: 8.8,
    colorHex: SLATE_700,
    maxWidthPt: halfW - 20,
  });
  page.drawText(`Reg / ID: ${regNo}  |  Class: ${className}`, margin + 12, cy + 59, {
    font: 'F1',
    size: 8.5,
    colorHex: SLATE_700,
    maxWidthPt: halfW - 20,
  });
  page.drawText(`Contact: ${contact}`, margin + 12, cy + 73, {
    font: 'F4',
    size: 8.2,
    colorHex: SLATE_700,
    maxWidthPt: halfW - 20,
  });

  const rightX = margin + halfW + 12;
  page.drawText('TRANSACTION METADATA', rightX, cy + 16, {
    font: 'F2',
    size: 8,
    colorHex: SLATE_500,
  });
  page.drawText(`Payment Date: ${paymentDate}`, rightX, cy + 31, {
    font: 'F1',
    size: 8.8,
    colorHex: SLATE_900,
  });
  page.drawText(`Billing Cycle: ${cycle}`, rightX, cy + 45, {
    font: 'F1',
    size: 8.8,
    colorHex: SLATE_700,
  });
  page.drawText(`Method: ${paymentMethod}`, rightX, cy + 59, {
    font: 'F2',
    size: 8.8,
    colorHex: BLUE_DARK,
  });
  page.drawText(`Reference: ${reference}`, rightX, cy + 73, {
    font: 'F1',
    size: 8.5,
    colorHex: SLATE_700,
    maxWidthPt: halfW - 20,
  });
  cy += infoH + 18;

  // Itemized Fee Schedule
  page.drawText('ITEMIZED FEE SCHEDULE', margin, cy, {
    font: 'F2',
    size: 9.5,
    colorHex: SLATE_900,
  });
  cy += 8;

  const thH = 22;
  page.drawRect(margin, cy, contentW, thH, { fillHex: SLATE_200 });
  page.drawText('DESCRIPTION', margin + 10, cy + 14.5, {
    font: 'F2',
    size: 8.5,
    colorHex: SLATE_900,
  });
  page.drawText('CATEGORY', margin + contentW * 0.56, cy + 14.5, {
    font: 'F2',
    size: 8.5,
    colorHex: SLATE_900,
  });
  page.drawText('AMOUNT (RS)', margin + contentW - 10, cy + 14.5, {
    font: 'F2',
    size: 8.5,
    colorHex: SLATE_900,
    align: 'right',
  });
  cy += thH;

  const scheduleRows: Array<{ desc: string; cat: string; amt: string; color?: string }> = [];
  if (Array.isArray(payload.items) && payload.items.length > 0) {
    for (const rawItem of payload.items as Array<Record<string, unknown>>) {
      scheduleRows.push({
        desc: safeStr(rawItem.description || rawItem.label, 'Fee Item'),
        cat: safeStr(rawItem.category, safeStr(payload.feeType, 'Tuition')),
        amt: fmtMoney(rawItem.amount, ''),
      });
    }
  } else {
    scheduleRows.push({
      desc: safeStr(payload.feeType, 'Monthly Tuition & School Fee'),
      cat: cycle,
      amt: fmtMoney(baseFee, ''),
    });
    if (concession > 0) {
      scheduleRows.push({
        desc: `Concession (${safeStr(payload.concessionType, 'Discount')})`,
        cat: 'Waiver',
        amt: `-${fmtMoney(concession, '')}`,
        color: GREEN_DARK,
      });
    }
    if (lateFine > 0) {
      scheduleRows.push({
        desc: 'Late Payment Fine',
        cat: 'Surcharge',
        amt: fmtMoney(lateFine, ''),
        color: RED_DARK,
      });
    }
    if (payload.allocatedAmount !== undefined) {
      scheduleRows.push({
        desc: 'Allocated to Invoices',
        cat: 'Ledger',
        amt: fmtMoney(payload.allocatedAmount, ''),
      });
    }
    if (safeNum(payload.unallocatedAmount, 0) > 0) {
      scheduleRows.push({
        desc: 'Advance Credit Balance',
        cat: 'Wallet',
        amt: fmtMoney(payload.unallocatedAmount, ''),
        color: BLUE_DARK,
      });
    }
  }

  scheduleRows.forEach((row, idx) => {
    const rowH = 22;
    page.drawRect(margin, cy, contentW, rowH, {
      fillHex: idx % 2 === 0 ? WHITE : SLATE_50,
      strokeHex: SLATE_200,
      lineWidth: 0.4,
    });
    page.drawText(row.desc, margin + 10, cy + 14.5, {
      font: 'F1',
      size: 8.8,
      colorHex: row.color ?? SLATE_900,
      maxWidthPt: contentW * 0.52,
    });
    page.drawText(row.cat, margin + contentW * 0.56, cy + 14.5, {
      font: 'F1',
      size: 8.5,
      colorHex: SLATE_500,
      maxWidthPt: contentW * 0.22,
    });
    page.drawText(row.amt, margin + contentW - 10, cy + 14.5, {
      font: 'F2',
      size: 8.8,
      colorHex: row.color ?? SLATE_900,
      align: 'right',
    });
    cy += rowH;
  });

  cy += 18;

  // Highlighted Amount Received Box
  const highlightH = balance > 0 ? 78 : 62;
  page.drawRect(margin, cy, contentW, highlightH, {
    fillHex: GREEN_SOFT,
    strokeHex: GREEN_DARK,
    lineWidth: 1.2,
  });
  page.drawText('AMOUNT RECEIVED', margin + 14, cy + 22, {
    font: 'F2',
    size: 11,
    colorHex: GREEN_DARK,
  });
  page.drawText(fmtMoney(amountReceived), margin + contentW - 14, cy + 23, {
    font: 'F2',
    size: 14,
    colorHex: GREEN_DARK,
    align: 'right',
  });
  page.drawText(`In Words: ${amountInWords}`, margin + 14, cy + 43, {
    font: 'F3',
    size: 8.8,
    colorHex: SLATE_700,
    maxWidthPt: contentW - 28,
  });
  if (balance > 0) {
    page.drawText(`Remaining Balance Due: ${fmtMoney(balance)}`, margin + 14, cy + 62, {
      font: 'F2',
      size: 9,
      colorHex: RED_DARK,
    });
  }
  cy += highlightH + 22;

  // Payment History (if provided)
  if (Array.isArray(payload.payments) && payload.payments.length > 0) {
    page.drawText('PAYMENT INSTALLMENT HISTORY', margin, cy, {
      font: 'F2',
      size: 8.8,
      colorHex: SLATE_700,
    });
    cy += 8;
    const recent = (payload.payments as Array<Record<string, unknown>>).slice(-5);
    for (const p of recent) {
      const pRow = `${safeStr(p.receiptNo, 'REC')}  |  ${safeStr(p.date, '-').slice(0, 16)}  |  ${safeStr(p.method, 'CASH').toUpperCase()}  |  ${fmtMoney(p.amount)}`;
      page.drawText(pRow, margin + 6, cy + 10, {
        font: 'F4',
        size: 8,
        colorHex: SLATE_700,
      });
      cy += 14;
    }
  }

  // Signature Block anchored near bottom
  const sigY = A4_PORTRAIT.height - 130;
  const sigW = (contentW - 48) / 2;
  page.drawLine(margin, sigY, margin + sigW, sigY, { strokeHex: SLATE_400, lineWidth: 0.8 });
  page.drawText('ACCOUNTANT / CASHIER SIGNATURE', margin + sigW / 2, sigY + 13, {
    font: 'F2',
    size: 8,
    colorHex: SLATE_500,
    align: 'center',
  });

  const rightSigX = margin + sigW + 48;
  page.drawLine(rightSigX, sigY, rightSigX + sigW, sigY, { strokeHex: SLATE_400, lineWidth: 0.8 });
  page.drawText('PARENT / GUARDIAN ACKNOWLEDGEMENT', rightSigX + sigW / 2, sigY + 13, {
    font: 'F2',
    size: 8,
    colorHex: SLATE_500,
    align: 'center',
  });

  // Audit Stamp Box
  const auditY = A4_PORTRAIT.height - 86;
  page.drawRect(margin, auditY, contentW, 48, {
    fillHex: SLATE_50,
    strokeHex: SLATE_300,
    lineWidth: 0.7,
  });
  if (receivedBy) {
    page.drawText(`Received By: ${receivedBy}`, margin + 12, auditY + 17, {
      font: 'F2',
      size: 8.5,
      colorHex: GREEN_DARK,
      maxWidthPt: contentW - 24,
    });
  }
  page.drawText(`Printed By: ${printedBy}`, margin + 12, auditY + (receivedBy ? 33 : 20), {
    font: 'F2',
    size: 8.5,
    colorHex: SLATE_700,
    maxWidthPt: contentW * 0.65,
  });
  page.drawText(`Printed: ${printedAt}`, margin + contentW - 12, auditY + (receivedBy ? 33 : 20), {
    font: 'F4',
    size: 7.8,
    colorHex: SLATE_500,
    align: 'right',
  });

  return assemblePdfDocument([page]);
}

interface ReportSectionNorm {
  heading: string;
  headers: string[];
  rows: string[][];
  summary: Array<{ label: string; value: string }>;
}

function normalizeReportSections(payload: Record<string, unknown>): ReportSectionNorm[] {
  const sections: ReportSectionNorm[] = [];
  if (Array.isArray(payload.sections)) {
    for (const rawSec of payload.sections as Array<Record<string, unknown>>) {
      const heading = safeStr(rawSec.heading || rawSec.title);
      const rawHeaders = Array.isArray(rawSec.headers)
        ? rawSec.headers
        : Array.isArray(rawSec.columns)
          ? rawSec.columns
          : [];
      const headers = rawHeaders.map((h) => safeStr(h));
      const rows = Array.isArray(rawSec.rows)
        ? (rawSec.rows as unknown[]).map((r) =>
            Array.isArray(r) ? r.map((cell) => safeStr(cell)) : [safeStr(r)]
          )
        : [];
      const secSummary = Array.isArray(rawSec.summary)
        ? (rawSec.summary as Array<Record<string, unknown>>).map((s) => ({
            label: safeStr(s.label || s.title, 'Metric'),
            value: safeStr(s.value, '0'),
          }))
        : [];
      if (heading || headers.length > 0 || rows.length > 0 || secSummary.length > 0) {
        sections.push({ heading, headers, rows, summary: secSummary });
      }
    }
  }

  if (sections.length === 0) {
    const rawHeaders = Array.isArray(payload.headers)
      ? payload.headers
      : Array.isArray(payload.columns)
        ? payload.columns
        : [];
    const headers = rawHeaders.map((h) => safeStr(h));
    const rows = Array.isArray(payload.rows)
      ? (payload.rows as unknown[]).map((r) =>
          Array.isArray(r) ? r.map((cell) => safeStr(cell)) : [safeStr(r)]
        )
      : [];
    if (headers.length > 0 || rows.length > 0) {
      sections.push({ heading: '', headers, rows, summary: [] });
    }
  }

  if (sections.length === 0 && typeof payload.htmlContent === 'string' && payload.htmlContent.trim()) {
    const stripped = payload.htmlContent
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<\/(tr|div|p|h1|h2|h3|h4|li)>/gi, '\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/[ \t]+/g, ' ')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .slice(0, 80);
    if (stripped.length > 0) {
      sections.push({
        heading: 'Report Details',
        headers: ['Particulars'],
        rows: stripped.map((line) => [line]),
        summary: [],
      });
    }
  }

  return sections;
}

function computeColumnWidths(headers: string[], rows: string[][], totalWidth: number): number[] {
  const colCount = Math.max(
    headers.length,
    rows.reduce((max, r) => Math.max(max, r.length), 0),
    1
  );
  const weights = new Array<number>(colCount).fill(8);
  for (let c = 0; c < colCount; c += 1) {
    const hLen = safeStr(headers[c]).length;
    weights[c] = Math.max(weights[c], Math.min(28, hLen + 4));
  }
  for (const row of rows.slice(0, 60)) {
    for (let c = 0; c < colCount; c += 1) {
      const cellLen = safeStr(row[c]).length;
      weights[c] = Math.max(weights[c], Math.min(36, cellLen + 2));
    }
  }
  const sum = weights.reduce((a, b) => a + b, 0) || colCount;
  return weights.map((w) => (w / sum) * totalWidth);
}

/**
 * Generates a multi-page Portrait or Landscape A4 structured Report PDF with
 * KPI summary cards, multi-section tables, repeating table headers across page breaks,
 * `Printed By: <Name> (<Role>)`, and `Page X of Y` footers.
 */
export function generateClientA4ReportPdfBytes(payload: Record<string, unknown>): Uint8Array {
  const isLandscape = safeStr(payload.orientation).toLowerCase() === 'landscape';
  const pageSize = isLandscape ? A4_LANDSCAPE : A4_PORTRAIT;
  const margin = 30;
  const contentW = pageSize.width - margin * 2;
  const bottomLimit = pageSize.height - 46;

  const schoolName = safeStr(payload.schoolName, 'BISMILLAH LOGICAL SCHOOL (BLS)');
  const title = safeStr(payload.title, 'Institutional Report');
  const subtitle = safeStr(payload.subtitle);
  const docRef = safeStr(payload.docRef);
  const printedBy = resolvePrintedByStamp(payload);
  const printedAt = safeStr(payload.printedAt, new Date().toLocaleString('en-GB'));

  const kpiCards = Array.isArray(payload.summary)
    ? (payload.summary as Array<Record<string, unknown>>).map((item) => ({
        label: safeStr(item.label || item.title, 'Metric'),
        value: safeStr(item.value, '0'),
        sub: safeStr(item.subtitle || item.sub),
      }))
    : [];
  const sections = normalizeReportSections(payload);

  const pages: PdfPageCanvas[] = [];
  let page = new PdfPageCanvas(pageSize);
  pages.push(page);
  let cy = margin;

  const drawReportHeader = (isContinuation: boolean) => {
    const hdrH = isContinuation ? 34 : 56;
    page.drawRect(margin, cy, contentW, hdrH, { fillHex: SLATE_900 });
    page.drawText(schoolName, margin + 12, cy + 17, {
      font: 'F2',
      size: isContinuation ? 10 : 12.5,
      colorHex: WHITE,
      maxWidthPt: contentW * 0.68,
    });
    if (docRef) {
      page.drawText(docRef, margin + contentW - 12, cy + 17, {
        font: 'F4',
        size: 8.5,
        colorHex: SLATE_200,
        align: 'right',
        maxWidthPt: contentW * 0.28,
      });
    }
    if (!isContinuation) {
      page.drawText(title, margin + 12, cy + 35, {
        font: 'F2',
        size: 11,
        colorHex: BLUE_SOFT,
        maxWidthPt: contentW - 24,
      });
      if (subtitle) {
        page.drawText(subtitle, margin + 12, cy + 48, {
          font: 'F1',
          size: 8.2,
          colorHex: SLATE_200,
          maxWidthPt: contentW - 24,
        });
      }
    } else {
      page.drawText(`${title} (Continued)`, margin + 12, cy + 29, {
        font: 'F1',
        size: 8.5,
        colorHex: SLATE_200,
        maxWidthPt: contentW - 24,
      });
    }
    cy += hdrH + 12;
  };

  const startNewPage = () => {
    page = new PdfPageCanvas(pageSize);
    pages.push(page);
    cy = margin;
    drawReportHeader(true);
  };

  drawReportHeader(false);

  // KPI Summary Cards (4 per row max)
  if (kpiCards.length > 0) {
    const perRow = Math.min(4, kpiCards.length);
    const gap = 8;
    const cardW = (contentW - gap * (perRow - 1)) / perRow;
    const cardH = 44;

    for (let i = 0; i < kpiCards.length; i += perRow) {
      if (cy + cardH > bottomLimit) {
        startNewPage();
      }
      const slice = kpiCards.slice(i, i + perRow);
      slice.forEach((card, idx) => {
        const cx = margin + idx * (cardW + gap);
        page.drawRect(cx, cy, cardW, cardH, {
          fillHex: SLATE_50,
          strokeHex: SLATE_300,
          lineWidth: 0.7,
        });
        page.drawRect(cx, cy, cardW, 3, { fillHex: BLUE_DARK });
        page.drawText(card.label.toUpperCase(), cx + 8, cy + 15, {
          font: 'F2',
          size: 6.8,
          colorHex: SLATE_500,
          maxWidthPt: cardW - 16,
        });
        page.drawText(card.value, cx + 8, cy + 31, {
          font: 'F2',
          size: 10.5,
          colorHex: SLATE_900,
          maxWidthPt: cardW - 16,
        });
      });
      cy += cardH + 10;
    }
  }

  const drawTableHeaders = (headers: string[], colWidths: number[]) => {
    if (headers.length === 0) return;
    const thH = 20;
    page.drawRect(margin, cy, contentW, thH, { fillHex: SLATE_200, strokeHex: SLATE_300, lineWidth: 0.6 });
    let xCursor = margin;
    headers.forEach((h, idx) => {
      const cw = colWidths[idx] ?? 60;
      page.drawText(h.toUpperCase(), xCursor + 5, cy + 13.5, {
        font: 'F2',
        size: 7.4,
        colorHex: SLATE_900,
        maxWidthPt: cw - 10,
      });
      xCursor += cw;
    });
    cy += thH;
  };

  if (sections.length === 0) {
    page.drawText('No tabular records included in this report.', margin, cy + 14, {
      font: 'F1',
      size: 9.5,
      colorHex: SLATE_500,
    });
  } else {
    for (const sec of sections) {
      if (cy + 42 > bottomLimit) {
        startNewPage();
      }
      if (sec.heading) {
        page.drawText(sec.heading, margin, cy + 11, {
          font: 'F2',
          size: 10.5,
          colorHex: BLUE_DARK,
          maxWidthPt: contentW,
        });
        cy += 17;
      }

      const colWidths = computeColumnWidths(sec.headers, sec.rows, contentW);
      drawTableHeaders(sec.headers, colWidths);

      sec.rows.forEach((row, rowIdx) => {
        const wrappedCells = colWidths.map((cw, colIdx) =>
          wrapTextToWidth(safeStr(row[colIdx], ''), Math.max(20, cw - 10), 7.8, 'F1').slice(0, 4)
        );
        const maxLines = wrappedCells.reduce((m, lines) => Math.max(m, lines.length), 1);
        const rowH = Math.max(17, maxLines * 10 + 7);

        if (cy + rowH > bottomLimit) {
          startNewPage();
          if (sec.heading) {
            page.drawText(`${sec.heading} (cont.)`, margin, cy + 11, {
              font: 'F2',
              size: 9.5,
              colorHex: BLUE_DARK,
            });
            cy += 16;
          }
          drawTableHeaders(sec.headers, colWidths);
        }

        page.drawRect(margin, cy, contentW, rowH, {
          fillHex: rowIdx % 2 === 0 ? WHITE : SLATE_50,
          strokeHex: SLATE_200,
          lineWidth: 0.4,
        });

        let xCursor = margin;
        colWidths.forEach((cw, colIdx) => {
          const lines = wrappedCells[colIdx] || [''];
          const rawCell = safeStr(row[colIdx], '');
          const isNumeric = /^[-+]?(?:Rs\.?\s*)?[\d,]+(?:\.\d+)?%?$/.test(rawCell);
          lines.forEach((line, lineIdx) => {
            const baseline = cy + 12 + lineIdx * 10;
            if (isNumeric && lines.length === 1) {
              page.drawText(line, xCursor + cw - 5, baseline, {
                font: 'F1',
                size: 7.8,
                colorHex: SLATE_900,
                align: 'right',
                maxWidthPt: cw - 10,
              });
            } else {
              page.drawText(line, xCursor + 5, baseline, {
                font: 'F1',
                size: 7.8,
                colorHex: SLATE_900,
                maxWidthPt: cw - 10,
              });
            }
          });
          xCursor += cw;
        });
        cy += rowH;
      });

      if (sec.summary.length > 0) {
        if (cy + 24 > bottomLimit) {
          startNewPage();
        }
        page.drawRect(margin, cy + 2, contentW, 20, {
          fillHex: BLUE_SOFT,
          strokeHex: SLATE_300,
          lineWidth: 0.5,
        });
        const summaryLine = sec.summary.map((s) => `${s.label}: ${s.value}`).join('   |   ');
        page.drawText(summaryLine, margin + 8, cy + 15, {
          font: 'F2',
          size: 8,
          colorHex: BLUE_DARK,
          maxWidthPt: contentW - 16,
        });
        cy += 26;
      }

      cy += 12;
    }
  }

  // Stamp footer on every page with accurate Page X of Y
  const totalPages = pages.length;
  pages.forEach((p, idx) => {
    const footerY = pageSize.height - 26;
    p.drawLine(margin, footerY - 10, pageSize.width - margin, footerY - 10, {
      strokeHex: SLATE_300,
      lineWidth: 0.6,
    });
    p.drawText(`Printed By: ${printedBy}  |  ${printedAt}`, margin, footerY, {
      font: 'F1',
      size: 7.8,
      colorHex: SLATE_500,
      maxWidthPt: contentW - 90,
    });
    p.drawText(`Page ${idx + 1} of ${totalPages}`, pageSize.width - margin, footerY, {
      font: 'F2',
      size: 8,
      colorHex: SLATE_700,
      align: 'right',
    });
  });

  return assemblePdfDocument(pages);
}

function drawQrMatrixBlock(
  page: PdfPageCanvas,
  seedText: string,
  x: number,
  y: number,
  sizePt: number,
  accentHex: string
): void {
  page.drawRect(x, y, sizePt, sizePt, {
    fillHex: WHITE,
    strokeHex: SLATE_300,
    lineWidth: 0.5,
  });
  const grid = 9;
  const pad = 2.5;
  const cell = (sizePt - pad * 2) / grid;
  let hash = 2166136261;
  for (let i = 0; i < seedText.length; i += 1) {
    hash ^= seedText.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }

  for (let r = 0; r < grid; r += 1) {
    for (let c = 0; c < grid; c += 1) {
      const inCorner =
        (r < 3 && c < 3) || (r < 3 && c >= grid - 3) || (r >= grid - 3 && c < 3);
      let filled = false;
      if (inCorner) {
        const lr = r >= grid - 3 ? r - (grid - 3) : r;
        const lc = c >= grid - 3 ? c - (grid - 3) : c;
        filled = lr === 0 || lr === 2 || lc === 0 || lc === 2 || (lr === 1 && lc === 1);
      } else {
        hash ^= hash << 13;
        hash ^= hash >>> 17;
        hash ^= hash << 5;
        filled = ((hash >>> 0) & 1) === 1;
      }
      if (filled) {
        page.drawRect(x + pad + c * cell, y + pad + r * cell, cell, cell, {
          fillHex: accentHex,
        });
      }
    }
  }
}

/**
 * Generates a Portrait A4 8-up Photo ID Cards PDF (2 cols x 4 rows per sheet)
 * with role colors, ID/RegNo, Class/Designation, `+923...` emergency phone,
 * verification QR grid, and `Printed By` / `Page X of Y` footers.
 */
export function generateClientA4IdCardsPdfBytes(payload: Record<string, unknown>): Uint8Array {
  const cards = Array.isArray(payload.cards)
    ? (payload.cards as Array<Record<string, unknown>>)
    : [];
  const schoolName = safeStr(payload.schoolName, 'BISMILLAH LOGICAL SCHOOL (BLS)');
  const schoolSubtitle = safeStr(payload.schoolSubtitle, 'Official Identity Card');
  const academicYear = safeStr(payload.academicYear, '2026-2027');
  const printedBy = resolvePrintedByStamp(payload);
  const printedAt = safeStr(payload.printedAt, new Date().toLocaleString('en-GB'));

  const chunks: Array<Array<Record<string, unknown>>> = [];
  for (let i = 0; i < cards.length; i += 8) {
    chunks.push(cards.slice(i, i + 8));
  }
  if (chunks.length === 0) {
    chunks.push([]);
  }

  const margin = 26;
  const contentW = A4_PORTRAIT.width - margin * 2;
  const colGap = 16;
  const rowGap = 14;
  const cardW = (contentW - colGap) / 2;
  const cardH = 164;
  const totalPages = chunks.length;

  const pages = chunks.map((sheetCards, pageIdx) => {
    const page = new PdfPageCanvas(A4_PORTRAIT);

    // Sheet Header
    page.drawText(`${schoolName} - Official Photo ID Cards (8 Cards / A4 Sheet)`, margin, 32, {
      font: 'F2',
      size: 10,
      colorHex: SLATE_900,
      maxWidthPt: contentW * 0.72,
    });
    page.drawText(`Session ${academicYear} | Total: ${cards.length}`, A4_PORTRAIT.width - margin, 32, {
      font: 'F1',
      size: 8.5,
      colorHex: SLATE_500,
      align: 'right',
    });
    page.drawLine(margin, 38, A4_PORTRAIT.width - margin, 38, {
      strokeHex: SLATE_300,
      lineWidth: 0.8,
    });

    if (sheetCards.length === 0) {
      page.drawText('No ID cards selected for printing.', margin, 80, {
        font: 'F1',
        size: 11,
        colorHex: SLATE_500,
      });
    }

    sheetCards.forEach((card, idx) => {
      const col = idx % 2;
      const row = Math.floor(idx / 2);
      const cx = margin + col * (cardW + colGap);
      const cy = 50 + row * (cardH + rowGap);

      const roleKey = safeStr(card.role, 'student').toLowerCase();
      const theme = ID_CARD_ROLE_THEMES[roleKey] ?? {
        accent: BLUE_DARK,
        soft: BLUE_SOFT,
        label: roleKey.toUpperCase() || 'MEMBER',
      };

      // Card outer cut border
      page.drawRect(cx, cy, cardW, cardH, {
        fillHex: WHITE,
        strokeHex: SLATE_400,
        lineWidth: 0.8,
        dash: '[3 2] 0',
      });

      // Header bar
      const hdrH = 30;
      page.drawRect(cx, cy, cardW, hdrH, { fillHex: theme.accent });
      page.drawText(schoolName, cx + 8, cy + 13, {
        font: 'F2',
        size: 8,
        colorHex: WHITE,
        maxWidthPt: cardW - 72,
      });
      page.drawText(schoolSubtitle, cx + 8, cy + 23, {
        font: 'F1',
        size: 6.2,
        colorHex: theme.soft,
        maxWidthPt: cardW - 72,
      });
      page.drawRect(cx + cardW - 62, cy + 7, 54, 15, { fillHex: theme.soft });
      page.drawText(theme.label, cx + cardW - 35, cy + 17.5, {
        font: 'F2',
        size: 6.4,
        colorHex: theme.accent,
        align: 'center',
        maxWidthPt: 50,
      });

      // Monogram avatar box
      const bodyY = cy + hdrH + 10;
      const avW = 44;
      const avH = 54;
      page.drawRect(cx + 8, bodyY, avW, avH, {
        fillHex: theme.soft,
        strokeHex: theme.accent,
        lineWidth: 1,
      });
      const fullName = safeStr(card.name, 'Campus Member');
      const parts = fullName.split(/\s+/).filter(Boolean);
      const initials =
        parts.length >= 2
          ? `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase()
          : fullName.slice(0, 2).toUpperCase() || 'BL';
      page.drawText(initials, cx + 8 + avW / 2, bodyY + 32, {
        font: 'F2',
        size: 14,
        colorHex: theme.accent,
        align: 'center',
      });

      // QR verification grid on right
      const qrSize = 40;
      const qrX = cx + cardW - qrSize - 8;
      drawQrMatrixBlock(
        page,
        `${safeStr(card.schoolId)}|${safeStr(card.regNo)}|${fullName}|${roleKey}`,
        qrX,
        bodyY + 4,
        qrSize,
        theme.accent
      );
      page.drawText('SCAN VERIFY', qrX + qrSize / 2, bodyY + qrSize + 13, {
        font: 'F2',
        size: 5,
        colorHex: SLATE_500,
        align: 'center',
      });

      // Center details column
      const detX = cx + 8 + avW + 8;
      const detMaxW = qrX - detX - 6;
      const schoolId = safeStr(card.schoolId || card.id, 'N/A');
      const regNo = safeStr(card.regNo);
      const idLine = regNo && regNo !== schoolId ? `${schoolId} | ${regNo}` : schoolId;
      const classOrDesigLabel =
        roleKey === 'student' || roleKey === 'parent' ? 'CLASS / SECTION' : 'DESIGNATION';
      const classOrDesigVal = safeStr(
        card.classLabel || card.className || card.designation,
        roleKey === 'student' ? 'Assigned Class' : roleKey.toUpperCase()
      );
      const emergencyPhone = normalizePhoneDisplay(
        card.emergencyPhone ?? card.whatsappPhone ?? card.phone
      );

      page.drawText(fullName, detX, bodyY + 10, {
        font: 'F2',
        size: 9.5,
        colorHex: SLATE_900,
        maxWidthPt: detMaxW,
      });

      page.drawText('SCHOOL ID / REG NO', detX, bodyY + 23, {
        font: 'F2',
        size: 5.5,
        colorHex: SLATE_500,
      });
      page.drawText(idLine, detX, bodyY + 32, {
        font: 'F4',
        size: 7.4,
        colorHex: theme.accent,
        maxWidthPt: detMaxW,
      });

      page.drawText(classOrDesigLabel, detX, bodyY + 44, {
        font: 'F2',
        size: 5.5,
        colorHex: SLATE_500,
      });
      page.drawText(classOrDesigVal, detX, bodyY + 53, {
        font: 'F2',
        size: 7.5,
        colorHex: SLATE_900,
        maxWidthPt: detMaxW,
      });

      page.drawText('EMERGENCY PHONE', detX, bodyY + 65, {
        font: 'F2',
        size: 5.5,
        colorHex: SLATE_500,
      });
      page.drawText(emergencyPhone, detX, bodyY + 74, {
        font: 'F4',
        size: 7.6,
        colorHex: SLATE_900,
        maxWidthPt: detMaxW,
      });

      // Card Footer
      const ftrH = 20;
      const ftrY = cy + cardH - ftrH;
      page.drawRect(cx, ftrY, cardW, ftrH, {
        fillHex: theme.soft,
        strokeHex: SLATE_200,
        lineWidth: 0.4,
      });
      const leftFooter =
        roleKey === 'student' && safeStr(card.fatherName)
          ? `S/D of: ${safeStr(card.fatherName)}`
          : `Session: ${academicYear}`;
      page.drawText(leftFooter, cx + 8, ftrY + 13, {
        font: 'F1',
        size: 6.8,
        colorHex: SLATE_700,
        maxWidthPt: cardW * 0.56,
      });
      page.drawText('Authorized Campus ID', cx + cardW - 8, ftrY + 13, {
        font: 'F2',
        size: 6.8,
        colorHex: theme.accent,
        align: 'right',
      });
    });

    // Sheet Footer
    const sheetFtrY = A4_PORTRAIT.height - 24;
    page.drawLine(margin, sheetFtrY - 10, A4_PORTRAIT.width - margin, sheetFtrY - 10, {
      strokeHex: SLATE_300,
      lineWidth: 0.7,
    });
    page.drawText(`Printed By: ${printedBy}  |  ${printedAt}`, margin, sheetFtrY, {
      font: 'F1',
      size: 8,
      colorHex: SLATE_500,
      maxWidthPt: contentW - 80,
    });
    page.drawText(`Page ${pageIdx + 1} of ${totalPages}`, A4_PORTRAIT.width - margin, sheetFtrY, {
      font: 'F2',
      size: 8,
      colorHex: SLATE_700,
      align: 'right',
    });

    return page;
  });

  return assemblePdfDocument(pages);
}
