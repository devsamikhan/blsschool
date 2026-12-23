import {
  TeacherPaySlipBreakdown,
  formatMoneyExact,
  formatPayrollMonthLabel,
} from '@/lib/accounting/teacherPayrollEngine';
import { convertNumberToWords } from '@/lib/financeEngine';
import {
  BUNDLED_DEFAULT_LOGO_PATH,
  DEFAULT_SCHOOL_NAME,
  getTenantInitials,
} from '@/lib/pdf/idCardSpec';
import { formatRoleLabel, resolveCurrentPrintActor } from '@/lib/pdf/pythonPrintClient';
import { formatPkPhone } from '@/lib/phoneUtils';

export interface TeacherPaySlipPrintMeta {
  schoolName?: string;
  schoolSubtitle?: string;
  schoolAddress?: string;
  schoolLogoUrl?: string;
  issueDate?: string;
  printedAt?: string;
  printedByName?: string;
  printedByRole?: string;
  preparedByName?: string;
  notes?: string;
}

const SAFE_DATA_IMAGE_RE = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=\s]+$/i;

function escapeHtml(raw: unknown): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeLogoUrl(raw?: string | null): string {
  const value = (raw || '').trim();
  if (!value) return BUNDLED_DEFAULT_LOGO_PATH;
  if (SAFE_DATA_IMAGE_RE.test(value)) return value;
  if (/^https?:\/\//i.test(value)) return value;
  if (value.startsWith('/') && !value.startsWith('//')) return value;
  return BUNDLED_DEFAULT_LOGO_PATH;
}

function formatStatusMeta(status: TeacherPaySlipBreakdown['status']): {
  label: string;
  bg: string;
  color: string;
  border: string;
} {
  switch (status) {
    case 'paid':
      return { label: 'PAID', bg: '#ecfdf5', color: '#047857', border: '#a7f3d0' };
    case 'posted':
      return { label: 'POSTED', bg: '#eff6ff', color: '#1d4ed8', border: '#bfdbfe' };
    case 'draft':
    default:
      return { label: 'DRAFT', bg: '#fffbeb', color: '#b45309', border: '#fde68a' };
  }
}

function formatPaymentMethodLabel(method?: TeacherPaySlipBreakdown['paymentMethod']): string {
  if (method === 'bank') return 'Bank Transfer';
  if (method === 'cash') return 'Cash';
  return '';
}

function formatEmployeeCode(slip: TeacherPaySlipBreakdown): string {
  const schoolId = (slip.schoolId || '').trim();
  const regNo = (slip.regNo || '').trim();
  if (schoolId && regNo && schoolId !== regNo && regNo !== 'N/A') {
    return `${schoolId} / ${regNo}`;
  }
  return schoolId || regNo || 'N/A';
}

/**
 * Builds a clean, CSP-safe A4 Portrait Official Teacher Pay Slip HTML document
 * following the exact BLS Hisab Kitab hierarchy.
 */
export function buildTeacherPaySlipHtml(
  slip: TeacherPaySlipBreakdown,
  meta: TeacherPaySlipPrintMeta = {}
): string {
  const actor = resolveCurrentPrintActor();
  const schoolName = (meta.schoolName || '').trim() || DEFAULT_SCHOOL_NAME;
  const schoolSubtitle =
    (meta.schoolSubtitle || '').trim() || 'Quality Education · Character · Excellence';
  const schoolAddress = (meta.schoolAddress || '').trim();
  const logoSrc = sanitizeLogoUrl(meta.schoolLogoUrl);
  const monogram = getTenantInitials(schoolName) || 'BLS';

  const monthLabel = formatPayrollMonthLabel(slip.month) || slip.month || 'Current Month';
  const issueDate =
    (meta.issueDate || '').trim() ||
    new Date().toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  const printedAt = (meta.printedAt || '').trim() || new Date().toLocaleString('en-GB');
  const printedByName = (meta.printedByName || '').trim() || actor.name;
  const printedByRole = formatRoleLabel(meta.printedByRole || actor.role);
  const preparedByName = (meta.preparedByName || '').trim() || printedByName;

  const statusMeta = formatStatusMeta(slip.status);
  const formattedPhone = formatPkPhone(slip.phone) || slip.phone || '—';
  const employeeCode = formatEmployeeCode(slip);
  const paymentMethodLabel = formatPaymentMethodLabel(slip.paymentMethod);
  const amountInWords = convertNumberToWords(Math.round(slip.netBalance));

  const documentTitle = `Teacher Pay Slip - ${slip.teacherName} - ${monthLabel}`;

  const otherAllowanceRow =
    slip.otherAllowance > 0
      ? `
      <tr>
        <td class="part-cell">
          <div class="row-title">Other Allowance</div>
          <div class="row-sub">Additional monthly allowance</div>
        </td>
        <td class="amt-cell pos">+ ${escapeHtml(formatMoneyExact(slip.otherAllowance))}</td>
      </tr>`
      : '';

  const advanceRecoveryRow =
    slip.advanceRecovery > 0
      ? `
      <tr class="sub-row">
        <td class="part-cell indent">
          <div class="row-title-sub">Advance Recovery</div>
          <div class="row-sub">Monthly salary advance adjustment</div>
        </td>
        <td class="amt-cell neg">&minus; ${escapeHtml(formatMoneyExact(slip.advanceRecovery))}</td>
      </tr>`
      : '';

  const otherDeductionRow =
    slip.otherDeduction > 0
      ? `
      <tr class="sub-row">
        <td class="part-cell indent">
          <div class="row-title-sub">Other Deduction</div>
          <div class="row-sub">Manual adjustment / recovery</div>
        </td>
        <td class="amt-cell neg">&minus; ${escapeHtml(formatMoneyExact(slip.otherDeduction))}</td>
      </tr>`
      : '';

  const excessWarningBanner =
    slip.excessDeduction > 0
      ? `
      <div class="warning-banner">
        <strong>Notice:</strong> Total deductions exceed total earnings by
        <strong>${escapeHtml(formatMoneyExact(slip.excessDeduction))}</strong>.
        Net balance payable has been floored at <strong>Rs 0</strong>. Please reconcile the excess amount separately.
      </div>`
      : '';

  const notesBlock =
    meta.notes && meta.notes.trim()
      ? `
      <div class="notes-box">
        <span class="meta-label">Notes / Remarks:</span>
        <span>${escapeHtml(meta.notes.trim())}</span>
      </div>`
      : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(documentTitle)}</title>
  <style>
    @page {
      size: A4 portrait;
      margin: 12mm;
    }
    * {
      box-sizing: border-box;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    html, body {
      margin: 0;
      padding: 0;
      background: #ffffff;
      color: #0f172a;
      font-family: "Segoe UI", -apple-system, BlinkMacSystemFont, Roboto, Helvetica, Arial, sans-serif;
      font-size: 12px;
      line-height: 1.4;
    }
    .sheet {
      width: 100%;
      max-width: 186mm;
      margin: 0 auto;
      border: 1.5px solid #cbd5e1;
      border-radius: 10px;
      overflow: hidden;
      background: #ffffff;
    }
    .top-accent {
      height: 5px;
      background: linear-gradient(90deg, #0f172a 0%, #047857 60%, #10b981 100%);
    }
    .slip-body {
      padding: 18px 20px 14px;
    }
    .header {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 16px;
      padding-bottom: 14px;
      border-bottom: 1.5px solid #e2e8f0;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
      flex: 1;
    }
    .logo-wrap {
      width: 58px;
      height: 58px;
      border-radius: 10px;
      border: 1px solid #cbd5e1;
      background: #0f172a;
      color: #ffffff;
      display: flex;
      align-items: center;
      justify-content: center;
      font-weight: 800;
      font-size: 18px;
      letter-spacing: 0.04em;
      overflow: hidden;
      flex-shrink: 0;
    }
    .logo-wrap img {
      width: 100%;
      height: 100%;
      object-fit: contain;
      background: #ffffff;
      padding: 3px;
    }
    .brand-text {
      min-width: 0;
    }
    .school-name {
      margin: 0;
      font-size: 17px;
      font-weight: 800;
      letter-spacing: -0.01em;
      color: #0f172a;
      line-height: 1.2;
      word-break: break-word;
    }
    .school-sub {
      margin: 2px 0 0;
      font-size: 10.5px;
      color: #475569;
    }
    .doc-pill {
      display: inline-block;
      margin-top: 6px;
      padding: 2px 8px;
      border-radius: 4px;
      background: #0f172a;
      color: #ffffff;
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
    }
    .meta-block {
      text-align: right;
      flex-shrink: 0;
      min-width: 170px;
    }
    .month-title {
      font-size: 15px;
      font-weight: 800;
      color: #047857;
      margin-bottom: 4px;
    }
    .status-badge {
      display: inline-block;
      padding: 2px 9px;
      border-radius: 999px;
      font-size: 9.5px;
      font-weight: 800;
      letter-spacing: 0.07em;
      text-transform: uppercase;
      border: 1px solid ${statusMeta.border};
      background: ${statusMeta.bg};
      color: ${statusMeta.color};
      margin-bottom: 5px;
    }
    .meta-line {
      font-size: 10.5px;
      color: #475569;
      margin-top: 1px;
    }
    .meta-line strong {
      color: #0f172a;
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 10px;
    }

    .section-title {
      margin: 14px 0 6px;
      font-size: 9.5px;
      font-weight: 800;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: #475569;
    }
    .info-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 8px 12px;
      padding: 10px 12px;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      background: #f8fafc;
    }
    .info-item {
      min-width: 0;
    }
    .info-label {
      font-size: 9px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: #64748b;
    }
    .info-value {
      font-size: 11.5px;
      font-weight: 700;
      color: #0f172a;
      margin-top: 1px;
      word-break: break-word;
    }
    .mono {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-variant-numeric: tabular-nums;
    }

    .attendance-strip {
      margin-top: 10px;
      border: 1px solid #d1fae5;
      border-radius: 8px;
      background: #f0fdf4;
      overflow: hidden;
    }
    .attendance-metrics {
      display: grid;
      grid-template-columns: repeat(7, minmax(0, 1fr));
      border-bottom: 1px solid #d1fae5;
    }
    .att-cell {
      padding: 7px 6px;
      text-align: center;
      border-right: 1px solid #d1fae5;
    }
    .att-cell:last-child {
      border-right: none;
    }
    .att-num {
      font-size: 13px;
      font-weight: 800;
      color: #0f172a;
      font-variant-numeric: tabular-nums;
    }
    .att-num.warn {
      color: #b45309;
    }
    .att-num.danger {
      color: #be123c;
    }
    .att-num.ok {
      color: #047857;
    }
    .att-label {
      font-size: 8.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.03em;
      color: #475569;
      margin-top: 1px;
    }
    .rule-bar {
      padding: 6px 10px;
      font-size: 10.5px;
      color: #065f46;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
    }
    .rule-bar strong {
      color: #064e3b;
    }

    table.hisab {
      width: 100%;
      border-collapse: collapse;
      margin-top: 10px;
      border: 1.5px solid #cbd5e1;
      border-radius: 8px;
      overflow: hidden;
    }
    table.hisab thead th {
      background: #0f172a;
      color: #ffffff;
      padding: 9px 12px;
      font-size: 10px;
      font-weight: 800;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      text-align: left;
    }
    table.hisab thead th.right {
      text-align: right;
      width: 195px;
    }
    table.hisab tbody td {
      padding: 8px 12px;
      border-bottom: 1px solid #e2e8f0;
      vertical-align: top;
    }
    .part-cell.indent {
      padding-left: 28px !important;
    }
    .row-title {
      font-size: 12px;
      font-weight: 700;
      color: #0f172a;
    }
    .row-title-sub {
      font-size: 11.5px;
      font-weight: 600;
      color: #1e293b;
    }
    .row-sub {
      font-size: 9.8px;
      color: #64748b;
      margin-top: 1px;
    }
    .amt-cell {
      text-align: right;
      font-weight: 700;
      font-size: 12px;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      color: #0f172a;
    }
    .amt-cell.pos {
      color: #047857;
    }
    .amt-cell.neg {
      color: #be123c;
    }
    tr.subtotal-row td {
      background: #f1f5f9;
      font-weight: 800;
      color: #0f172a;
      border-top: 1px solid #cbd5e1;
      border-bottom: 1.5px solid #cbd5e1;
      font-size: 11.5px;
    }
    tr.section-header-row td {
      background: #fff1f2;
      color: #9f1239;
      font-size: 11px;
      font-weight: 800;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      padding: 7px 12px;
      border-bottom: 1px solid #fecdd3;
    }
    tr.sub-row td {
      background: #ffffff;
    }
    tr.deduction-total-row td {
      background: #fef2f2;
      color: #9f1239;
      font-weight: 800;
      border-top: 1px solid #fecdd3;
      border-bottom: 1.5px solid #cbd5e1;
      font-size: 11.5px;
    }
    tr.net-row td {
      background: linear-gradient(90deg, #0f172a 0%, #064e3b 100%);
      color: #ffffff;
      padding: 12px 12px;
      border-bottom: none;
    }
    .net-label {
      font-size: 12.5px;
      font-weight: 800;
      letter-spacing: 0.02em;
      text-transform: uppercase;
    }
    .net-sub {
      font-size: 9.5px;
      color: #a7f3d0;
      margin-top: 2px;
      font-weight: 500;
    }
    .net-amount {
      text-align: right;
      font-size: 18px;
      font-weight: 900;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      color: #ffffff;
    }

    .warning-banner {
      margin-top: 10px;
      padding: 8px 12px;
      border-radius: 7px;
      border: 1px solid #fda4af;
      background: #fff1f2;
      color: #9f1239;
      font-size: 10.5px;
    }
    .summary-strip {
      margin-top: 12px;
      padding: 10px 12px;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      background: #f8fafc;
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 12px;
    }
    .words-wrap {
      flex: 1;
      min-width: 0;
    }
    .meta-label {
      display: block;
      font-size: 9px;
      font-weight: 800;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: #64748b;
      margin-bottom: 2px;
    }
    .words-value {
      font-size: 11px;
      font-weight: 700;
      color: #0f172a;
      font-style: italic;
    }
    .method-box {
      flex-shrink: 0;
      text-align: right;
    }
    .method-pill {
      display: inline-block;
      padding: 3px 9px;
      border-radius: 6px;
      background: #e2e8f0;
      color: #0f172a;
      font-size: 10.5px;
      font-weight: 700;
    }
    .notes-box {
      margin-top: 8px;
      padding: 8px 12px;
      border-radius: 7px;
      border: 1px dashed #cbd5e1;
      background: #ffffff;
      font-size: 10.5px;
      color: #334155;
    }

    .signatures {
      margin-top: 34px;
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 20px;
      page-break-inside: avoid;
      break-inside: avoid;
    }
    .sig-col {
      text-align: center;
    }
    .sig-space {
      height: 32px;
    }
    .sig-name {
      font-size: 10px;
      font-weight: 700;
      color: #0f172a;
      margin-bottom: 2px;
      min-height: 14px;
    }
    .sig-line {
      border-top: 1.2px solid #475569;
      padding-top: 5px;
      font-size: 10px;
      font-weight: 700;
      color: #334155;
    }
    .sig-sub {
      font-size: 8.8px;
      color: #64748b;
      margin-top: 1px;
    }

    .footer {
      margin-top: 16px;
      padding: 8px 20px;
      border-top: 1px solid #e2e8f0;
      background: #f8fafc;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      font-size: 9.2px;
      color: #64748b;
      flex-wrap: wrap;
    }
    .footer strong {
      color: #334155;
    }
    @media print {
      body { background: #ffffff; }
      .sheet {
        max-width: none;
        border: 1.2px solid #cbd5e1;
      }
    }
  </style>
</head>
<body>
  <div class="sheet">
    <div class="top-accent"></div>
    <div class="slip-body">
      <!-- Header -->
      <div class="header">
        <div class="brand">
          <div class="logo-wrap">
            <img src="${escapeHtml(logoSrc)}" alt="${escapeHtml(monogram)}" data-fallback="${escapeHtml(monogram)}" />
          </div>
          <div class="brand-text">
            <h1 class="school-name">${escapeHtml(schoolName)}</h1>
            <p class="school-sub">${escapeHtml(schoolSubtitle)}${schoolAddress ? ` · ${escapeHtml(schoolAddress)}` : ''}</p>
            <span class="doc-pill">OFFICIAL TEACHER PAY SLIP</span>
          </div>
        </div>
        <div class="meta-block">
          <div class="month-title">${escapeHtml(monthLabel)}</div>
          <div class="status-badge">${escapeHtml(statusMeta.label)}</div>
          <div class="meta-line">Slip #: <strong>${escapeHtml(slip.slipNo)}</strong></div>
          <div class="meta-line">Issue Date: <strong>${escapeHtml(issueDate)}</strong></div>
        </div>
      </div>

      <!-- Teacher Info Bar -->
      <div class="section-title">Teacher Information</div>
      <div class="info-grid">
        <div class="info-item">
          <div class="info-label">Teacher Name</div>
          <div class="info-value">${escapeHtml(slip.teacherName)}</div>
        </div>
        <div class="info-item">
          <div class="info-label">Employee ID</div>
          <div class="info-value mono">${escapeHtml(employeeCode)}</div>
        </div>
        <div class="info-item">
          <div class="info-label">Designation</div>
          <div class="info-value">${escapeHtml(slip.designation || 'Teacher')}</div>
        </div>
        <div class="info-item">
          <div class="info-label">Contact</div>
          <div class="info-value mono">${escapeHtml(formattedPhone)}</div>
        </div>
        <div class="info-item">
          <div class="info-label">CNIC</div>
          <div class="info-value mono">${escapeHtml(slip.cnic || '—')}</div>
        </div>
        <div class="info-item">
          <div class="info-label">Qualification</div>
          <div class="info-value">${escapeHtml(slip.qualification || '—')}</div>
        </div>
      </div>

      <!-- Attendance & Leave Policy Strip -->
      <div class="section-title">Attendance &amp; Leave Policy</div>
      <div class="attendance-strip">
        <div class="attendance-metrics">
          <div class="att-cell">
            <div class="att-num ok">${escapeHtml(slip.presentDays)}</div>
            <div class="att-label">Present</div>
          </div>
          <div class="att-cell">
            <div class="att-num warn">${escapeHtml(slip.lateDays)}</div>
            <div class="att-label">Late</div>
          </div>
          <div class="att-cell">
            <div class="att-num warn">${escapeHtml(slip.leaveDays)}</div>
            <div class="att-label">Leaves</div>
          </div>
          <div class="att-cell">
            <div class="att-num danger">${escapeHtml(slip.absentDays)}</div>
            <div class="att-label">Absent</div>
          </div>
          <div class="att-cell">
            <div class="att-num">${escapeHtml(slip.totalLeaves)}</div>
            <div class="att-label">Total Leaves</div>
          </div>
          <div class="att-cell">
            <div class="att-num ok">${escapeHtml(slip.freeLeaves)} / mo</div>
            <div class="att-label">Free Leave</div>
          </div>
          <div class="att-cell">
            <div class="att-num ${slip.chargeableLeaves > 0 ? 'danger' : 'ok'}">${escapeHtml(slip.chargeableLeaves)}</div>
            <div class="att-label">Deducted Days</div>
          </div>
        </div>
        <div class="rule-bar">
          <span><strong>Leave Policy Formula:</strong> ${escapeHtml(slip.leaveRuleDescription)}</span>
          <span><strong>Per Day Rate:</strong> ${escapeHtml(formatMoneyExact(slip.perDayRate))} (Pay &divide; ${escapeHtml(slip.divisorDays)})</span>
        </div>
      </div>

      <!-- Main Hisab Kitab Table -->
      <table class="hisab">
        <thead>
          <tr>
            <th>PARTICULARS (EARNINGS &amp; DEDUCTIONS)</th>
            <th class="right">AMOUNT / BALANCE (PKR)</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td class="part-cell">
              <div class="row-title">Gross Pay</div>
              <div class="row-sub">Monthly Basic Salary</div>
            </td>
            <td class="amt-cell">${escapeHtml(formatMoneyExact(slip.grossPay))}</td>
          </tr>
          <tr>
            <td class="part-cell">
              <div class="row-title">Allowance (Best Teacher)</div>
              <div class="row-sub">Monthly performance / appreciation allowance</div>
            </td>
            <td class="amt-cell pos">+ ${escapeHtml(formatMoneyExact(slip.bestTeacherAllowance))}</td>
          </tr>
          ${otherAllowanceRow}
          <tr class="subtotal-row">
            <td class="part-cell">Earnings Subtotal (Total Earnings)</td>
            <td class="amt-cell">${escapeHtml(formatMoneyExact(slip.totalEarnings))}</td>
          </tr>

          <tr class="section-header-row">
            <td colspan="2">Deduction</td>
          </tr>
          <tr class="sub-row">
            <td class="part-cell indent">
              <div class="row-title-sub">Leaves Deduct</div>
              <div class="row-sub">${escapeHtml(slip.leaveRuleDescription)} &middot; Per day: ${escapeHtml(formatMoneyExact(slip.perDayRate))}</div>
            </td>
            <td class="amt-cell neg">&minus; ${escapeHtml(formatMoneyExact(slip.leaveDeduction))}</td>
          </tr>
          <tr class="sub-row">
            <td class="part-cell indent">
              <div class="row-title-sub">Insurance Deduct</div>
              <div class="row-sub">Monthly staff insurance / contribution</div>
            </td>
            <td class="amt-cell neg">&minus; ${escapeHtml(formatMoneyExact(slip.insuranceDeduction))}</td>
          </tr>
          ${advanceRecoveryRow}
          ${otherDeductionRow}
          <tr class="deduction-total-row">
            <td class="part-cell">Total Deductions</td>
            <td class="amt-cell neg">&minus; ${escapeHtml(formatMoneyExact(slip.totalDeductions))}</td>
          </tr>

          <tr class="net-row">
            <td>
              <div class="net-label">Final Hisab Kitab &amp; Net Balance Payable</div>
              <div class="net-sub">Total Earnings (${escapeHtml(formatMoneyExact(slip.totalEarnings))}) &minus; Total Deductions (${escapeHtml(formatMoneyExact(slip.totalDeductions))})</div>
            </td>
            <td class="net-amount">${escapeHtml(formatMoneyExact(slip.netBalance))}</td>
          </tr>
        </tbody>
      </table>

      ${excessWarningBanner}

      <!-- Amount in Words & Payment Method -->
      <div class="summary-strip">
        <div class="words-wrap">
          <span class="meta-label">Amount in Words</span>
          <div class="words-value">${escapeHtml(amountInWords)}</div>
        </div>
        ${
          paymentMethodLabel
            ? `<div class="method-box">
                <span class="meta-label">Payment Method</span>
                <span class="method-pill">${escapeHtml(paymentMethodLabel)}</span>
              </div>`
            : ''
        }
      </div>

      ${notesBlock}

      <!-- Signature Strip -->
      <div class="signatures">
        <div class="sig-col">
          <div class="sig-space"></div>
          <div class="sig-name">${escapeHtml(preparedByName)}</div>
          <div class="sig-line">Prepared / Issued By</div>
          <div class="sig-sub">Payroll Desk</div>
        </div>
        <div class="sig-col">
          <div class="sig-space"></div>
          <div class="sig-name">&nbsp;</div>
          <div class="sig-line">Received By (Teacher)</div>
          <div class="sig-sub">${escapeHtml(slip.teacherName)}</div>
        </div>
        <div class="sig-col">
          <div class="sig-space"></div>
          <div class="sig-name">&nbsp;</div>
          <div class="sig-line">Principal / Accountant Approval</div>
          <div class="sig-sub">Authorized Sign &amp; Stamp</div>
        </div>
      </div>
    </div>

    <div class="footer">
      <span>Printed By: <strong>${escapeHtml(printedByName)} (${escapeHtml(printedByRole)})</strong> &middot; ${escapeHtml(printedAt)}</span>
      <span>Computer-generated official pay slip &middot; Ref: <strong>${escapeHtml(slip.slipNo)}</strong></span>
    </div>
  </div>
</body>
</html>`;
}

/**
 * Formats a clean WhatsApp summary message for a teacher's monthly pay slip.
 */
export function buildTeacherPaySlipWhatsAppMessage(
  slip: TeacherPaySlipBreakdown,
  schoolName?: string
): string {
  const resolvedSchool = (schoolName || '').trim() || DEFAULT_SCHOOL_NAME;
  const monthLabel = formatPayrollMonthLabel(slip.month) || slip.month;
  const lines: string[] = [
    `*${resolvedSchool}*`,
    `*OFFICIAL TEACHER PAY SLIP — ${monthLabel}*`,
    `Slip #: ${slip.slipNo} (${slip.status.toUpperCase()})`,
    `────────────────────`,
    `Teacher: *${slip.teacherName}*`,
    `Employee ID: ${formatEmployeeCode(slip)}`,
    `Designation: ${slip.designation || 'Teacher'}`,
    ``,
    `*Attendance & Leaves*`,
    `Present: ${slip.presentDays} | Late: ${slip.lateDays} | Leaves: ${slip.leaveDays} | Absent: ${slip.absentDays}`,
    `Total Leaves: ${slip.totalLeaves} (Free: ${slip.freeLeaves}/mo | Deducted: ${slip.chargeableLeaves})`,
    `Rule: ${slip.leaveRuleDescription}`,
    ``,
    `*Earnings*`,
    `• Gross Pay: ${formatMoneyExact(slip.grossPay)}`,
    `• Allowance (Best Teacher): + ${formatMoneyExact(slip.bestTeacherAllowance)}`,
  ];

  if (slip.otherAllowance > 0) {
    lines.push(`• Other Allowance: + ${formatMoneyExact(slip.otherAllowance)}`);
  }
  lines.push(`Total Earnings: *${formatMoneyExact(slip.totalEarnings)}*`);
  lines.push(``);
  lines.push(`*Deductions*`);
  lines.push(`• Leaves Deduct: − ${formatMoneyExact(slip.leaveDeduction)}`);
  lines.push(`• Insurance Deduct: − ${formatMoneyExact(slip.insuranceDeduction)}`);
  if (slip.advanceRecovery > 0) {
    lines.push(`• Advance Recovery: − ${formatMoneyExact(slip.advanceRecovery)}`);
  }
  if (slip.otherDeduction > 0) {
    lines.push(`• Other Deduction: − ${formatMoneyExact(slip.otherDeduction)}`);
  }
  lines.push(`Total Deductions: *− ${formatMoneyExact(slip.totalDeductions)}*`);
  lines.push(`────────────────────`);
  lines.push(`*Net Balance Payable: ${formatMoneyExact(slip.netBalance)}*`);
  lines.push(`(${convertNumberToWords(Math.round(slip.netBalance))})`);

  if (slip.excessDeduction > 0) {
    lines.push(``);
    lines.push(
      `Note: Deductions exceed earnings by ${formatMoneyExact(slip.excessDeduction)}.`
    );
  }

  const method = formatPaymentMethodLabel(slip.paymentMethod);
  if (method) {
    lines.push(`Payment Method: ${method}`);
  }

  lines.push(``);
  lines.push(`Thank you for your dedication and service.`);

  return lines.join('\n');
}
