import { Class, FeeRecord, User } from '@/types';
import { formatPkPhone } from '@/lib/phoneUtils';
import {
  calculateDiscountedFee,
  calculateMultiMonthArrears,
  convertNumberToWords,
} from '../financeEngine';
import { printHtmlContentSafely } from './printBridge';
import {
  downloadSmartA4Pdf,
  formatActorLabel,
  formatRoleLabel,
  PrintActor,
  resolveCurrentPrintActor,
  SmartPdfResult,
} from './pythonPrintClient';

export interface BulkChallanStudentInput {
  student: User;
  cls?: Class;
  studentFees: FeeRecord[];
}

export interface BulkChallanPrintOptions {
  monthYear: string;
  dueDayOfMonth?: number;
  lateFine?: number;
  includeAnnualAndOther?: boolean;
  schoolName?: string;
  printedByName?: string;
  printedByRole?: string;
  receivedByName?: string;
  receivedByRole?: string;
}

interface ChallanCopyConfig {
  label: string;
  color: string;
  softBg: string;
}

const THREE_PART_COPIES: ChallanCopyConfig[] = [
  { label: 'SCHOOL COPY', color: '#1B5E20', softBg: '#E8F5E9' },
  { label: 'ACCOUNTS COPY', color: '#0D47A1', softBg: '#E3F2FD' },
  { label: 'STUDENT / PARENT COPY', color: '#B71C1C', softBg: '#FFEBEE' },
];

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatOrdinalDay(day: number): string {
  const safeDay = Math.min(31, Math.max(1, Math.floor(day) || 1));
  const padded = String(safeDay).padStart(2, '0');
  const mod100 = safeDay % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${padded}th`;
  switch (safeDay % 10) {
    case 1:
      return `${padded}st`;
    case 2:
      return `${padded}nd`;
    case 3:
      return `${padded}rd`;
    default:
      return `${padded}th`;
  }
}

function parseMonthYearToDate(monthYear: string): Date {
  const now = new Date();
  if (!monthYear) return now;

  const fullMonths = [
    'january', 'february', 'march', 'april', 'may', 'june',
    'july', 'august', 'september', 'october', 'november', 'december',
  ];
  const shortMonths = [
    'jan', 'feb', 'mar', 'apr', 'may', 'jun',
    'jul', 'aug', 'sep', 'oct', 'nov', 'dec',
  ];

  const lower = monthYear.trim().toLowerCase();
  const yearMatch = lower.match(/\b(19|20)\d{2}\b/);
  const year = yearMatch ? parseInt(yearMatch[0], 10) : now.getFullYear();

  let monthIdx = fullMonths.findIndex((m) => lower.includes(m));
  if (monthIdx === -1) {
    monthIdx = shortMonths.findIndex((m) => new RegExp(`\\b${m}\\b`).test(lower));
  }
  if (monthIdx === -1) {
    const numericMatch = lower.match(/\b(0?[1-9]|1[0-2])\b/);
    if (numericMatch) {
      monthIdx = parseInt(numericMatch[1], 10) - 1;
    }
  }

  return monthIdx >= 0 ? new Date(year, monthIdx, 1) : now;
}

function resolveStudentMonthReceivedBy(
  studentFees: FeeRecord[],
  monthYear: string,
  options: BulkChallanPrintOptions,
  actor: PrintActor
): string | null {
  if (options.receivedByName && options.receivedByName.trim()) {
    return formatActorLabel(
      options.receivedByName,
      options.receivedByRole || (options.receivedByName.trim() === actor.name ? actor.role : 'Accountant'),
      actor
    );
  }

  const lowerMonthYear = (monthYear || '').trim().toLowerCase();
  const matched = studentFees.find((f) => {
    if (f.isDeleted) return false;
    const fMonth = (f.month || '').trim().toLowerCase();
    const fYear = String(f.year || '').trim().toLowerCase();
    const matchesCycle =
      Boolean(fMonth && lowerMonthYear.includes(fMonth)) &&
      (!fYear || lowerMonthYear.includes(fYear));
    return (
      matchesCycle &&
      (f.status === 'paid' ||
        (Number(f.paid) || 0) > 0 ||
        (Array.isArray(f.payments) && f.payments.length > 0))
    );
  });

  if (!matched) return null;

  const payments = Array.isArray(matched.payments) ? matched.payments : [];
  const latestPayment = payments[payments.length - 1];
  const rawReceiver = (latestPayment?.receivedBy || matched.recordedBy || '').trim();
  if (!rawReceiver) {
    return matched.status === 'paid' ? actor.label : null;
  }

  const inferredRole =
    options.receivedByRole ||
    (rawReceiver === actor.name ? actor.role : 'Accountant');
  return formatActorLabel(rawReceiver, inferredRole, actor);
}

/**
 * Generates HTML matching BLS Cash Record's Landscape A4 3-Part Challan PDF layout:
 * 1 student per Landscape A4 page with SCHOOL COPY | ACCOUNTS COPY | STUDENT / PARENT COPY.
 */
export function buildBulk3PartChallanHtml(
  items: BulkChallanStudentInput[],
  options: BulkChallanPrintOptions
): string {
  const actor = resolveCurrentPrintActor();
  const printedByName = (options.printedByName || '').trim() || actor.name;
  const printedByRole = formatRoleLabel(options.printedByRole || actor.role);
  const printedByLabel = formatActorLabel(printedByName, printedByRole, actor);

  const schoolName = options.schoolName || 'BISMILLAH LOGICAL SCHOOL (BLS)';
  const monthYear = options.monthYear;
  const dueDayOrdinal = formatOrdinalDay(options.dueDayOfMonth ?? 8);
  const referenceDate = parseMonthYearToDate(monthYear);
  const issueDate = new Date().toLocaleDateString('en-GB');
  const printedTimestamp = new Date().toLocaleString('en-GB');

  const pagesHtml = items
    .map(({ student, cls, studentFees }) => {
      const grossMonthly = Number(student.monthlyFee ?? cls?.defaultMonthlyFee ?? 2500) || 0;
      const discountPolicy = student.discountType || 'None';
      const discountedMonthly = calculateDiscountedFee(grossMonthly, discountPolicy);
      const discountAmt = Math.max(0, grossMonthly - discountedMonthly);

      const annualCharges = options.includeAnnualAndOther
        ? Number(student.annualCharges ?? cls?.defaultAnnualCharges ?? 0) || 0
        : 0;
      const otherCharges = options.includeAnnualAndOther
        ? Number(student.otherCharges ?? cls?.defaultOtherCharges ?? 0) || 0
        : 0;
      const annualAndOther = annualCharges + otherCharges;

      const arrearsInfo = calculateMultiMonthArrears(
        student.admissionDate || student.createdAt,
        discountedMonthly,
        studentFees,
        referenceDate
      );
      const arrears = arrearsInfo.arrearsAmount;
      const lateFine = options.lateFine ?? cls?.defaultLateFine ?? 300;
      const totalWithinDue = discountedMonthly + annualAndOther + arrears;
      const totalAfterDue = totalWithinDue + lateFine;
      const inWords = convertNumberToWords(totalWithinDue);

      const classLabel = cls
        ? `${cls.name}${cls.section ? ` (${cls.section})` : ''}`
        : 'Assigned Class';
      const regOrId = student.regNo || student.schoolId || student.id;
      const challanNo = `CHL-${regOrId}`;
      const rawContact = student.whatsappPhone || student.phone || '';
      const contact = formatPkPhone(rawContact) || rawContact || 'N/A';
      const receivedByLabel = resolveStudentMonthReceivedBy(studentFees, monthYear, options, actor);

      const columnsHtml = THREE_PART_COPIES.map((copy) => {
        return `
          <div class="challan-col">
            <div class="col-top">
              <div class="col-banner" style="background:${copy.color};">
                <div class="school-title">${escapeHtml(schoolName)}</div>
                <div class="school-sub">Affiliated &amp; Registered Institutional Fee Challan</div>
              </div>

              <div class="copy-badge" style="background:${copy.softBg};color:${copy.color};">
                ${copy.label}
              </div>

              <div class="meta-row">
                <div><strong>Challan #:</strong> <span class="mono">${escapeHtml(challanNo)}</span></div>
                <div><strong>Issue:</strong> ${escapeHtml(issueDate)}</div>
              </div>
              <div class="meta-row">
                <div><strong>Month:</strong> ${escapeHtml(monthYear)}</div>
                <div class="due-text">DUE: ${dueDayOrdinal} ${escapeHtml(monthYear)}</div>
              </div>

              <div class="student-box">
                <div class="stu-name">${escapeHtml(student.name)}</div>
                <div>Father: ${escapeHtml(student.fatherName || 'Guardian')}</div>
                <div class="meta-row-tight">
                  <span>Class: ${escapeHtml(classLabel)}</span>
                  <span>Reg: <strong class="mono">${escapeHtml(regOrId)}</strong></span>
                </div>
                <div>Contact: ${escapeHtml(contact)}</div>
              </div>

              <table class="fee-table">
                <thead>
                  <tr>
                    <th>Fee Particulars</th>
                    <th class="right">Amount (Rs)</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <td>Monthly Tuition Fee</td>
                    <td class="right">${grossMonthly.toLocaleString()}</td>
                  </tr>
                  ${
                    discountAmt > 0
                      ? `<tr style="color:#2E7D32;">
                          <td>Discount (${escapeHtml(discountPolicy)})</td>
                          <td class="right">-${discountAmt.toLocaleString()}</td>
                        </tr>`
                      : ''
                  }
                  ${
                    annualAndOther > 0
                      ? `<tr>
                          <td>Annual &amp; Other Charges</td>
                          <td class="right">${annualAndOther.toLocaleString()}</td>
                        </tr>`
                      : ''
                  }
                  ${
                    arrears > 0
                      ? `<tr style="color:#C62828;font-weight:700;">
                          <td>Previous Arrears (${arrearsInfo.unpaidMonths.length}m)</td>
                          <td class="right">${arrears.toLocaleString()}</td>
                        </tr>`
                      : ''
                  }
                </tbody>
              </table>
            </div>

            <div class="col-bottom">
              <div class="totals-box">
                <div class="total-row due-on-time">
                  <span>Payable By ${dueDayOrdinal}:</span>
                  <span>Rs ${totalWithinDue.toLocaleString()}</span>
                </div>
                <div class="total-row fine-row">
                  <span>Late Fee (After ${dueDayOrdinal}):</span>
                  <span>+ Rs ${lateFine.toLocaleString()}</span>
                </div>
                <div class="total-row after-due">
                  <span>Payable After ${dueDayOrdinal}:</span>
                  <span>Rs ${totalAfterDue.toLocaleString()}</span>
                </div>
                <div class="words-line">${escapeHtml(inWords)}</div>
              </div>

              <div class="sig-row">
                <div class="sig-line">Accounts Office</div>
                <div class="sig-line">Cashier / Bank Stamp</div>
              </div>

              <div class="audit-footer">
                <div><strong>Printed By:</strong> ${escapeHtml(printedByLabel)}</div>
                ${
                  receivedByLabel
                    ? `<div><strong>Received By:</strong> ${escapeHtml(receivedByLabel)}</div>`
                    : ''
                }
                <div class="audit-ts">Printed: ${escapeHtml(printedTimestamp)}</div>
              </div>
            </div>
          </div>
        `;
      }).join('');

      return `<div class="challan-page">${columnsHtml}</div>`;
    })
    .join('');

  return `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8" />
        <title>BLS 3-Part Class Fee Challans - ${escapeHtml(monthYear)}</title>
        <style>
          @page { size: A4 landscape; margin: 5mm; }
          * { box-sizing: border-box; }
          body {
            margin: 0;
            font-family: Arial, Helvetica, sans-serif;
            color: #1e293b;
            background: #fff;
            -webkit-print-color-adjust: exact;
            print-color-adjust: exact;
          }
          .challan-page {
            display: grid;
            grid-template-columns: repeat(3, 1fr);
            gap: 8px;
            page-break-after: always;
            break-after: page;
            padding: 2px;
            width: 100%;
          }
          .challan-page:last-child { page-break-after: auto; break-after: auto; }
          .challan-col {
            border: 1.5px dashed #94a3b8;
            border-radius: 8px;
            padding: 9px;
            display: flex;
            flex-direction: column;
            justify-content: space-between;
            min-height: 188mm;
            page-break-inside: avoid;
            break-inside: avoid;
          }
          .col-banner {
            color: #ffffff;
            border-radius: 6px;
            padding: 7px 6px;
            text-align: center;
          }
          .school-title { font-size: 11.5px; font-weight: 800; letter-spacing: 0.4px; }
          .school-sub { font-size: 8px; opacity: 0.92; margin-top: 2px; }
          .copy-badge {
            text-align: center;
            font-size: 9.5px;
            font-weight: 800;
            padding: 3.5px;
            margin: 5px 0;
            border-radius: 4px;
            letter-spacing: 0.6px;
          }
          .meta-row, .meta-row-tight {
            display: flex;
            justify-content: space-between;
            font-size: 9px;
            margin-bottom: 3px;
          }
          .due-text { color: #B71C1C; font-weight: 800; }
          .mono { font-family: monospace; }
          .student-box {
            background: #f1f5f9;
            border: 1px solid #e2e8f0;
            border-radius: 6px;
            padding: 6px 8px;
            font-size: 9px;
            line-height: 1.38;
            margin: 4px 0 6px 0;
          }
          .stu-name { font-size: 10.5px; font-weight: 800; text-transform: uppercase; color: #0f172a; margin-bottom: 2px; }
          .fee-table { width: 100%; border-collapse: collapse; font-size: 9px; margin-bottom: 6px; }
          .fee-table th {
            background: #e2e8f0;
            text-align: left;
            padding: 4px 6px;
            font-size: 8.5px;
            text-transform: uppercase;
          }
          .fee-table td { padding: 3.5px 6px; border-bottom: 1px solid #f1f5f9; }
          .right { text-align: right !important; }
          .totals-box {
            border-top: 1.5px solid #cbd5e1;
            padding-top: 5px;
            font-size: 9.5px;
          }
          .total-row { display: flex; justify-content: space-between; margin-bottom: 2.5px; }
          .due-on-time { font-size: 11.5px; font-weight: 800; color: #0f172a; }
          .fine-row { color: #B71C1C; font-size: 9px; }
          .after-due { font-weight: 800; color: #B71C1C; }
          .words-line { font-size: 8px; font-style: italic; color: #475569; margin-top: 3px; }
          .sig-row {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 10px;
            margin-top: 14px;
          }
          .sig-line {
            border-top: 1px solid #94a3b8;
            padding-top: 3px;
            text-align: center;
            font-size: 8px;
            color: #64748b;
            text-transform: uppercase;
          }
          .audit-footer {
            margin-top: 6px;
            padding-top: 4px;
            border-top: 1px dashed #cbd5e1;
            font-size: 7.5px;
            line-height: 1.35;
            color: #475569;
          }
          .audit-ts {
            font-family: monospace;
            color: #64748b;
          }
        </style>
      </head>
      <body>
        ${pagesHtml}
        <script>
          setTimeout(function () { window.print(); }, 350);
        </script>
      </body>
    </html>
  `;
}

/**
 * Builds a structured payload for the Python A4 Landscape 3-part Challan PDF engine.
 */
export function buildBulkChallanPythonPayload(
  items: BulkChallanStudentInput[],
  options: BulkChallanPrintOptions
): Record<string, unknown> {
  const actor = resolveCurrentPrintActor();
  const printedByName = (options.printedByName || '').trim() || actor.name;
  const printedByRole = formatRoleLabel(options.printedByRole || actor.role);
  const printedBy = formatActorLabel(printedByName, printedByRole, actor);
  const schoolName = options.schoolName || 'BISMILLAH LOGICAL SCHOOL (BLS)';
  const monthYear = options.monthYear;
  const dueDayOfMonth = options.dueDayOfMonth ?? 8;
  const referenceDate = parseMonthYearToDate(monthYear);
  const issueDate = new Date().toLocaleDateString('en-GB');

  const challans = items.map(({ student, cls, studentFees }) => {
    const grossMonthly = Number(student.monthlyFee ?? cls?.defaultMonthlyFee ?? 2500) || 0;
    const discountPolicy = student.discountType || 'None';
    const discountedMonthly = calculateDiscountedFee(grossMonthly, discountPolicy);
    const discountAmt = Math.max(0, grossMonthly - discountedMonthly);
    const annualCharges = options.includeAnnualAndOther
      ? Number(student.annualCharges ?? cls?.defaultAnnualCharges ?? 0) || 0
      : 0;
    const otherCharges = options.includeAnnualAndOther
      ? Number(student.otherCharges ?? cls?.defaultOtherCharges ?? 0) || 0
      : 0;
    const annualAndOther = annualCharges + otherCharges;
    const arrearsInfo = calculateMultiMonthArrears(
      student.admissionDate || student.createdAt,
      discountedMonthly,
      studentFees,
      referenceDate
    );
    const lateFine = options.lateFine ?? cls?.defaultLateFine ?? 300;
    const totalWithinDue = discountedMonthly + annualAndOther + arrearsInfo.arrearsAmount;
    const totalAfterDue = totalWithinDue + lateFine;
    const regOrId = student.regNo || student.schoolId || student.id;
    const rawContact = student.whatsappPhone || student.phone || '';
    const normalizedContact = formatPkPhone(rawContact) || rawContact || 'N/A';
    const receivedBy = resolveStudentMonthReceivedBy(studentFees, monthYear, options, actor);

    return {
      challanNo: `CHL-${regOrId}`,
      issueDate,
      monthYear,
      dueDayOrdinal: formatOrdinalDay(dueDayOfMonth),
      studentId: student.id,
      studentName: student.name,
      fatherName: student.fatherName || 'Guardian',
      regNo: regOrId,
      className: cls ? `${cls.name}${cls.section ? ` (${cls.section})` : ''}` : 'Assigned Class',
      contact: normalizedContact,
      grossMonthly,
      discountPolicy,
      discountAmount: discountAmt,
      annualAndOther,
      arrearsAmount: arrearsInfo.arrearsAmount,
      unpaidMonthsCount: arrearsInfo.unpaidMonths.length,
      lateFine,
      totalWithinDue,
      totalAfterDue,
      amountInWords: convertNumberToWords(totalWithinDue),
      printedBy,
      receivedBy,
    };
  });

  return {
    schoolName,
    monthYear,
    dueDayOfMonth,
    orientation: 'landscape',
    paperSize: 'A4',
    printedBy,
    printedByName,
    printedByRole,
    receivedBy: options.receivedByName
      ? formatActorLabel(options.receivedByName, options.receivedByRole || actor.role, actor)
      : undefined,
    printedAt: new Date().toLocaleString('en-GB'),
    challans,
  };
}

/**
 * Generates and downloads a Landscape A4 3-Part Challan PDF via the Python PDF engine
 * when online, or automatically via the client-side A4 PDF engine when offline.
 */
export async function downloadSmartBulk3PartChallanPdf(
  items: BulkChallanStudentInput[],
  options: BulkChallanPrintOptions,
  filename?: string
): Promise<SmartPdfResult> {
  const safeMonth = (options.monthYear || 'challans')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_');
  const resolvedFilename = filename || `BLS_Challans_${safeMonth}.pdf`;
  if (items.length === 0) {
    return { ok: false, mode: 'failed', filename: resolvedFilename };
  }
  const payload = buildBulkChallanPythonPayload(items, options);
  return downloadSmartA4Pdf('challan', payload, resolvedFilename);
}

/**
 * Generates and downloads a Landscape A4 3-Part Challan PDF via Python (online)
 * or the built-in client A4 PDF engine (offline).
 */
export async function tryDownloadBulk3PartChallanPythonPdf(
  items: BulkChallanStudentInput[],
  options: BulkChallanPrintOptions,
  filename?: string
): Promise<boolean> {
  const result = await downloadSmartBulk3PartChallanPdf(items, options, filename);
  return result.ok;
}

/**
 * Prints the Landscape A4 3-Part Class Challan batch safely using a hidden offscreen
 * iframe on Desktop/Web (avoiding popup blockers), with popup and `.html` download fallbacks.
 */
export function openBulk3PartChallanPrintWindow(
  items: BulkChallanStudentInput[],
  options: BulkChallanPrintOptions
): boolean {
  if (items.length === 0) return false;
  const html = buildBulk3PartChallanHtml(items, options);
  const safeMonth = (options.monthYear || 'challans')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_');
  const result = printHtmlContentSafely(html, {
    title: `BLS 3-Part Class Fee Challans - ${options.monthYear}`,
    downloadFallbackFilename: `BLS_Challans_${safeMonth}.html`,
  });
  return result.ok;
}
