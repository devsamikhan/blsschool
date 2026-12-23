import { Class, FeeRecord, User } from '@/types';
import { formatPkPhone } from '@/lib/phoneUtils';
import {
  calculateDiscountedFee,
  calculateMultiMonthArrears,
  convertNumberToWords,
  hasAnnualChargeBilledForYear,
  hasOtherChargeBilledForCycle,
  resolveReceivedAmount,
  sanitizeMoney,
} from '../financeEngine';
import { printHtmlContentSafely, type PrintBridgeResult } from './printBridge';
import {
  resolveChallanReference,
  resolveStudentFatherName,
  resolveStudentRegNo,
} from '@/lib/studentIdentity';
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
  /** Optional single fee record (used by FeeVoucherModal for exact 1-to-1 WYSIWYG parity). */
  singleFee?: FeeRecord;
}

export interface BulkChallanPrintOptions {
  monthYear: string;
  dueDayOfMonth?: number;
  lateFine?: number;
  /** Backwards-compatible flag to include both annualCharges and otherCharges on bulk monthly challans. Default false. */
  includeAnnualAndOther?: boolean;
  /** Explicit toggle for Annual Charges on bulk monthly challans (overrides includeAnnualAndOther). Default false. */
  includeAnnualCharges?: boolean;
  /** Explicit toggle for Other Charges on bulk monthly challans (overrides includeAnnualAndOther). Default false. */
  includeOtherCharges?: boolean;
  schoolName?: string;
  printedByName?: string;
  printedByRole?: string;
  receivedByName?: string;
  receivedByRole?: string;
  /** Optional directory list used to look up linked parent accounts for missing fatherName. */
  allUsers?: User[];
}

interface ChallanCopyConfig {
  label: string;
  color: string;
  softBg: string;
}

export const TWO_PART_A5_COPIES: ChallanCopyConfig[] = [
  { label: 'SCHOOL COPY', color: '#1B5E20', softBg: '#E8F5E9' },
  { label: 'STUDENT / PARENT COPY', color: '#B71C1C', softBg: '#FFEBEE' },
];

type FeeRecordWithHeads = FeeRecord & {
  annualCharges?: number;
  otherCharges?: number;
};

interface ResolvedChallanData {
  challanNo: string;
  issueDate: string;
  monthYear: string;
  dueDayOrdinal: string;
  displayDueLabel: string;
  studentId: string;
  regNo: string;
  studentName: string;
  fatherName: string;
  className: string;
  contact: string;
  feeType: string;
  status: string;
  grossMonthly: number;
  discountPolicy: string;
  discountAmount: number;
  tuitionFee: number;
  annualCharges: number;
  otherCharges: number;
  annualAndOther: number;
  arrearsAmount: number;
  unpaidMonthsCount: number;
  appliedLateFine: number;
  lateFine: number;
  totalPayable: number;
  totalWithinDue: number;
  totalAfterDue: number;
  receivedAmount: number;
  balance: number;
  amountInWords: string;
  receivedBy: string | null;
  singlePayments: FeeRecord['payments'];
  useSingle: boolean;
}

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

function findMatchingCycleFee(studentFees: FeeRecord[], monthYear: string): FeeRecord | undefined {
  const lowerMonthYear = (monthYear || '').trim().toLowerCase();
  if (!lowerMonthYear) return undefined;
  return studentFees.find((f) => {
    if (f.isDeleted) return false;
    const fMonth = (f.month || '').trim().toLowerCase();
    const fYear = String(f.year || '').trim().toLowerCase();
    const matchesCycle =
      Boolean(fMonth && lowerMonthYear.includes(fMonth)) &&
      (!fYear || lowerMonthYear.includes(fYear));
    return matchesCycle;
  });
}

function resolveStudentMonthReceivedBy(
  studentFees: FeeRecord[],
  monthYear: string,
  options: BulkChallanPrintOptions,
  actor: PrintActor,
  singleFee?: FeeRecord
): string | null {
  if (options.receivedByName && options.receivedByName.trim()) {
    return formatActorLabel(
      options.receivedByName,
      options.receivedByRole || (options.receivedByName.trim() === actor.name ? actor.role : 'Accountant'),
      actor
    );
  }

  const targetPool = singleFee ? [singleFee, ...studentFees] : studentFees;
  const matched = singleFee
    ? singleFee.status === 'paid' ||
      (Number(singleFee.paid) || 0) > 0 ||
      (Array.isArray(singleFee.payments) && singleFee.payments.length > 0)
      ? singleFee
      : undefined
    : (() => {
        const lowerMonthYear = (monthYear || '').trim().toLowerCase();
        return targetPool.find((f) => {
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
      })();

  if (!matched) return null;

  const payments = Array.isArray(matched.payments) ? matched.payments : [];
  const latestPayment = payments[payments.length - 1];
  const rawReceiver = (latestPayment?.receivedBy || matched.recordedBy || '').trim();
  if (!rawReceiver) {
    return matched.status === 'paid' || (Number(matched.paid) || 0) > 0 ? actor.label : null;
  }

  const inferredRole =
    options.receivedByRole ||
    (rawReceiver === actor.name ? actor.role : 'Accountant');
  return formatActorLabel(rawReceiver, inferredRole, actor);
}

/**
 * Single source of truth for the 11-Field BLS Cash Record Challan math & metadata.
 * Shared across `buildBulk3PartChallanHtml` and `buildBulkChallanPythonPayload` so
 * Preview, Print HTML, Client PDF, and Python PDF stay 100% in sync with zero double-counting.
 */
function resolveChallanData(
  item: BulkChallanStudentInput,
  options: BulkChallanPrintOptions,
  actor: PrintActor,
  issueDate: string,
  referenceDate: Date
): ResolvedChallanData {
  const { student, cls, studentFees, singleFee } = item;
  const monthYear = options.monthYear;
  const dueDayOfMonth = options.dueDayOfMonth ?? 8;
  const dueDayOrdinal = formatOrdinalDay(dueDayOfMonth);
  const regNo = resolveStudentRegNo({
    student,
    fee: singleFee,
    allUsers: options.allUsers,
    fallback: student.id,
  });
  const fatherName = resolveStudentFatherName({
    student,
    fee: singleFee,
    allUsers: options.allUsers,
    fallback: '—',
  });
  const className = cls
    ? `${cls.name}${cls.section ? ` (${cls.section})` : ''}`
    : singleFee?.className || 'Assigned Class';
  const rawContact = student.whatsappPhone || student.phone || '';
  const contact = formatPkPhone(rawContact) || rawContact || 'N/A';

  const useSingle = Boolean(singleFee);
  let grossMonthly = 0;
  let discountPolicy = 'None';
  let discountAmount = 0;
  let tuitionFee = 0;
  let annualCharges = 0;
  let otherCharges = 0;
  let arrearsAmount = 0;
  let unpaidMonthsCount = 0;
  let appliedLateFine = 0;
  let lateFine = sanitizeMoney(options.lateFine ?? cls?.defaultLateFine ?? 300);
  let totalPayable = 0;
  let receivedAmount = 0;
  let balance = 0;
  let feeType = 'monthly';
  let status = '';
  let singlePayments: FeeRecord['payments'] = [];

  if (useSingle && singleFee) {
    const feeExt = singleFee as FeeRecordWithHeads;
    feeType = singleFee.feeType || 'monthly';
    status = (singleFee.status || '').toUpperCase();
    singlePayments = Array.isArray(singleFee.payments) ? singleFee.payments : [];
    discountAmount = sanitizeMoney(singleFee.concessionAmount ?? 0);
    discountPolicy = singleFee.concessionType || student.discountType || 'Policy';
    appliedLateFine = sanitizeMoney(singleFee.lateFine ?? 0);
    const rawTotal = sanitizeMoney(singleFee.totalFee);
    grossMonthly =
      singleFee.baseFee !== undefined && singleFee.baseFee !== null
        ? sanitizeMoney(singleFee.baseFee)
        : Math.max(0, rawTotal + discountAmount - appliedLateFine);
    const netBase = Math.max(0, grossMonthly - discountAmount);

    const hasExplicitAnnual = feeExt.annualCharges !== undefined && feeExt.annualCharges !== null;
    const hasExplicitOther = feeExt.otherCharges !== undefined && feeExt.otherCharges !== null;

    if (hasExplicitAnnual || hasExplicitOther) {
      annualCharges = hasExplicitAnnual ? sanitizeMoney(feeExt.annualCharges) : 0;
      otherCharges = hasExplicitOther ? sanitizeMoney(feeExt.otherCharges) : 0;
      if (feeType === 'annual' && annualCharges === 0 && otherCharges === 0) {
        annualCharges = netBase;
        tuitionFee = 0;
      } else if (
        (feeType === 'other' || feeType === 'exam' || feeType === 'transport' || feeType === 'admission') &&
        annualCharges === 0 &&
        otherCharges === 0
      ) {
        otherCharges = netBase;
        tuitionFee = 0;
      } else if (
        Math.abs(netBase + appliedLateFine - rawTotal) <= 1 &&
        netBase >= annualCharges + otherCharges
      ) {
        // Explicit heads are already included inside baseFee/totalFee — subtract cleanly (no double-count).
        tuitionFee = Math.max(0, netBase - annualCharges - otherCharges);
      } else {
        tuitionFee = netBase;
      }
    } else if (feeType === 'annual') {
      tuitionFee = 0;
      annualCharges = netBase;
      otherCharges = 0;
    } else if (
      feeType === 'other' ||
      feeType === 'exam' ||
      feeType === 'transport' ||
      feeType === 'admission'
    ) {
      tuitionFee = 0;
      annualCharges = 0;
      otherCharges = netBase;
    } else {
      tuitionFee = netBase;
      annualCharges = 0;
      otherCharges = 0;
    }

    receivedAmount = resolveReceivedAmount(singleFee);
    totalPayable =
      rawTotal > 0 ? rawTotal : tuitionFee + annualCharges + otherCharges + appliedLateFine;
    balance =
      singleFee.balance !== undefined && singleFee.balance !== null
        ? Math.max(0, sanitizeMoney(singleFee.balance))
        : Math.max(0, totalPayable - receivedAmount);
    lateFine = appliedLateFine > 0 ? appliedLateFine : sanitizeMoney(options.lateFine ?? cls?.defaultLateFine ?? 300);
  } else {
    const includeAnnual = options.includeAnnualCharges ?? options.includeAnnualAndOther ?? false;
    const includeOther = options.includeOtherCharges ?? options.includeAnnualAndOther ?? false;

    const targetMonthName = referenceDate.toLocaleString('en-US', { month: 'long' });
    const targetYearStr = String(referenceDate.getFullYear());
    const annualAlreadyBilled = hasAnnualChargeBilledForYear(studentFees, targetYearStr);
    const otherAlreadyBilled = hasOtherChargeBilledForCycle(
      studentFees,
      targetMonthName,
      targetYearStr
    );

    grossMonthly = sanitizeMoney(student.monthlyFee ?? cls?.defaultMonthlyFee ?? 2500);
    discountPolicy = student.discountType || 'None';
    tuitionFee = calculateDiscountedFee(grossMonthly, discountPolicy);
    discountAmount = Math.max(0, grossMonthly - tuitionFee);

    annualCharges =
      includeAnnual && !annualAlreadyBilled
        ? sanitizeMoney(student.annualCharges ?? cls?.defaultAnnualCharges ?? 0)
        : 0;
    otherCharges =
      includeOther && !otherAlreadyBilled
        ? sanitizeMoney(student.otherCharges ?? cls?.defaultOtherCharges ?? 0)
        : 0;

    const arrearsInfo = calculateMultiMonthArrears(
      student.admissionDate || student.createdAt,
      tuitionFee,
      studentFees,
      referenceDate
    );
    arrearsAmount = arrearsInfo.arrearsAmount;
    unpaidMonthsCount = arrearsInfo.unpaidMonths.length;

    const matchedCycle = findMatchingCycleFee(studentFees, monthYear);
    receivedAmount = matchedCycle ? sanitizeMoney(matchedCycle.paid ?? 0) : 0;
    totalPayable = tuitionFee + annualCharges + otherCharges + arrearsAmount;
    balance = Math.max(0, totalPayable - receivedAmount);
    status = matchedCycle?.status ? matchedCycle.status.toUpperCase() : '';
  }

  const annualAndOther = annualCharges + otherCharges;
  const totalWithinDue = useSingle
    ? totalPayable
    : tuitionFee + annualAndOther + arrearsAmount;
  const totalAfterDue =
    useSingle && (balance === 0 || appliedLateFine > 0)
      ? totalWithinDue
      : totalWithinDue + lateFine;

  const challanNo = useSingle
    ? resolveChallanReference(singleFee, regNo)
    : `CHL-${regNo}`;
  const displayDueLabel =
    useSingle && singleFee!.dueDate
      ? new Date(singleFee!.dueDate).toLocaleDateString('en-GB')
      : `${dueDayOrdinal} ${monthYear}`;
  const receivedBy = resolveStudentMonthReceivedBy(
    studentFees,
    monthYear,
    options,
    actor,
    singleFee
  );

  return {
    challanNo,
    issueDate,
    monthYear,
    dueDayOrdinal,
    displayDueLabel,
    studentId: student.id,
    regNo,
    studentName: student.name,
    fatherName,
    className,
    contact,
    feeType,
    status,
    grossMonthly,
    discountPolicy,
    discountAmount,
    tuitionFee,
    annualCharges,
    otherCharges,
    annualAndOther,
    arrearsAmount,
    unpaidMonthsCount,
    appliedLateFine,
    lateFine,
    totalPayable: totalWithinDue,
    totalWithinDue,
    totalAfterDue,
    receivedAmount,
    balance,
    amountInWords: convertNumberToWords(totalWithinDue),
    receivedBy,
    singlePayments,
    useSingle,
  };
}

/**
 * Generates HTML matching BLS Cash Record's Landscape A4 2-Part (2 × A5 Portrait) Challan layout
 * with the exact 11-field order inside each A5 copy:
 *   1. Reg No  2. Date  3. Name  4. Father Name  5. Class  6. Tuition Fee
 *   7. Annual Charges  8. Other  9. Total  10. Received  11. Received By
 *
 * Split cleanly at center into:
 *   - Left A5:  SCHOOL COPY (A5) (#1B5E20)
 *   - Right A5: STUDENT / PARENT COPY (A5) (#B71C1C)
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
  const referenceDate = parseMonthYearToDate(monthYear);
  const issueDate = new Date().toLocaleDateString('en-GB');
  const printedTimestamp = new Date().toLocaleString('en-GB');

  const pagesHtml = items
    .map((item) => {
      const data = resolveChallanData(item, options, actor, issueDate, referenceDate);
      const isPaid = data.receivedAmount > 0;
      const hasDiscount = data.discountAmount > 0 && data.tuitionFee > 0;
      const hasHelperLines = data.arrearsAmount > 0 || data.appliedLateFine > 0;
      const showAfterDue = !data.useSingle || (data.balance > 0 && data.appliedLateFine === 0);

      const columnsHtml = TWO_PART_A5_COPIES.map((copy) => {
        return `
          <div class="challan-col">
            <div class="col-top">
              <div class="col-banner" style="background:${copy.color};">
                <div class="school-title">${escapeHtml(schoolName)}</div>
                <div class="school-sub">BLS Cash Record &bull; Official A5 Fee Challan (${escapeHtml(data.monthYear)})</div>
              </div>

              <div class="copy-badge-row">
                <div class="copy-badge" style="background:${copy.softBg};color:${copy.color};border:1px solid ${copy.color}33;">
                  ${copy.label} (A5)
                </div>
                ${
                  data.status
                    ? `<span class="status-pill">${escapeHtml(data.status)}</span>`
                    : ''
                }
              </div>

              <div class="challan-submeta">
                <span><strong>Challan #:</strong> <span class="mono">${escapeHtml(data.challanNo)}</span></span>
                <span class="due-text">DUE: ${escapeHtml(data.displayDueLabel)}</span>
              </div>

              <table class="ledger-11-table">
                <tbody>
                  <tr class="reg-highlight" style="background:${copy.softBg};">
                    <td class="f-idx">1.</td>
                    <td class="f-lbl">Reg No</td>
                    <td class="f-val mono reg-val" style="color:${copy.color};">${escapeHtml(data.regNo)}</td>
                  </tr>
                  <tr>
                    <td class="f-idx">2.</td>
                    <td class="f-lbl">Date</td>
                    <td class="f-val mono">${escapeHtml(data.issueDate)}</td>
                  </tr>
                  <tr>
                    <td class="f-idx">3.</td>
                    <td class="f-lbl">Name</td>
                    <td class="f-val stu-name-val">${escapeHtml(data.studentName)}</td>
                  </tr>
                  <tr>
                    <td class="f-idx">4.</td>
                    <td class="f-lbl">Father Name</td>
                    <td class="f-val">${escapeHtml(data.fatherName)}</td>
                  </tr>
                  <tr class="section-sep">
                    <td class="f-idx">5.</td>
                    <td class="f-lbl">Class</td>
                    <td class="f-val">${escapeHtml(data.className)}</td>
                  </tr>
                  <tr>
                    <td class="f-idx">6.</td>
                    <td class="f-lbl">
                      Tuition Fee
                      ${
                        hasDiscount
                          ? `<div class="sub-note">(- Rs ${data.discountAmount.toLocaleString()} Discount: ${escapeHtml(data.discountPolicy)})</div>`
                          : ''
                      }
                    </td>
                    <td class="f-val right mono">Rs ${data.tuitionFee.toLocaleString()}</td>
                  </tr>
                  <tr>
                    <td class="f-idx">7.</td>
                    <td class="f-lbl">Annual Charges</td>
                    <td class="f-val right mono">Rs ${data.annualCharges.toLocaleString()}</td>
                  </tr>
                  <tr>
                    <td class="f-idx">8.</td>
                    <td class="f-lbl">Other</td>
                    <td class="f-val right mono">Rs ${data.otherCharges.toLocaleString()}</td>
                  </tr>
                  <tr class="total-highlight" style="background:${copy.softBg};border-top:1.5px solid ${copy.color};border-bottom:1.5px solid ${copy.color};">
                    <td class="f-idx" style="color:${copy.color};">9.</td>
                    <td class="f-lbl total-lbl" style="color:${copy.color};">
                      Total
                      ${
                        hasHelperLines
                          ? `<div class="sub-note-dark">${
                              data.arrearsAmount > 0
                                ? `Incl. Prev. Arrears (${data.unpaidMonthsCount}m): Rs ${data.arrearsAmount.toLocaleString()}`
                                : ''
                            }${
                              data.arrearsAmount > 0 && data.appliedLateFine > 0 ? ' &bull; ' : ''
                            }${
                              data.appliedLateFine > 0
                                ? `Incl. Late Fine: Rs ${data.appliedLateFine.toLocaleString()}`
                                : ''
                            }</div>`
                          : ''
                      }
                    </td>
                    <td class="f-val right mono total-amt" style="color:${copy.color};">Rs ${data.totalPayable.toLocaleString()}</td>
                  </tr>
                  <tr class="${isPaid ? 'received-highlight' : ''}">
                    <td class="f-idx">10.</td>
                    <td class="f-lbl">Received</td>
                    <td class="f-val right mono ${isPaid ? 'received-val' : 'muted-val'}">Rs ${data.receivedAmount.toLocaleString()}</td>
                  </tr>
                  <tr>
                    <td class="f-idx">11.</td>
                    <td class="f-lbl">Received By</td>
                    <td class="f-val ${data.receivedBy ? 'received-by-val' : 'pending-line'}">${
                      data.receivedBy ? escapeHtml(data.receivedBy) : '_________________'
                    }</td>
                  </tr>
                </tbody>
              </table>

              <div class="helper-strip">
                <div class="words-line"><strong>In Words:</strong> ${escapeHtml(data.amountInWords)}</div>
                ${
                  data.balance > 0 && data.receivedAmount > 0
                    ? `<div class="helper-kv"><span>Balance Due:</span><strong class="mono">Rs ${data.balance.toLocaleString()}</strong></div>`
                    : ''
                }
                ${
                  showAfterDue
                    ? `<div class="helper-kv due-text"><span>After Due (+Rs ${data.lateFine.toLocaleString()} Fine):</span><strong class="mono">Rs ${data.totalAfterDue.toLocaleString()}</strong></div>`
                    : ''
                }
                <div class="helper-contact">Contact: <span class="mono">${escapeHtml(data.contact)}</span></div>
              </div>

              ${
                data.singlePayments.length > 0
                  ? `<div class="receipt-history">
                      <div class="rh-title">Payment History (${data.singlePayments.length})</div>
                      ${data.singlePayments
                        .map(
                          (p) =>
                            `<div class="rh-row">
                              <span class="mono">${escapeHtml(p.receiptNo || 'REC')} &bull; ${escapeHtml(new Date(p.date).toLocaleDateString('en-GB'))} &bull; ${escapeHtml((p.method || 'cash').toUpperCase())}</span>
                              <strong>Rs ${Number(p.amount).toLocaleString()}</strong>
                            </div>`
                        )
                        .join('')}
                    </div>`
                  : ''
              }
            </div>

            <div class="col-bottom">
              <div class="sig-row">
                <div class="sig-line">Accounts / Office Signature</div>
                <div class="sig-line">Cashier Stamp</div>
              </div>

              <div class="audit-footer">
                <div><strong>Printed By:</strong> ${escapeHtml(printedByLabel)}</div>
                <div class="audit-ts">Printed: ${escapeHtml(printedTimestamp)}</div>
              </div>
            </div>
          </div>
        `;
      }).join('<div class="a5-cut-divider"><span>&#9986; CUT (2 &times; A5)</span></div>');

      return `<div class="challan-page">${columnsHtml}</div>`;
    })
    .join('');

  return `
    <!DOCTYPE html>
    <html>
      <head>
        <meta charset="utf-8" />
        <title>BLS 2-Part A5 Fee Challans - ${escapeHtml(monthYear)}</title>
        <style>
          @page { size: A4 landscape; margin: 4mm; }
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
            grid-template-columns: minmax(0, 1fr) 16px minmax(0, 1fr);
            gap: 4px;
            page-break-after: always;
            break-after: page;
            padding: 1px;
            width: 100%;
            align-items: stretch;
          }
          .challan-page:last-child { page-break-after: auto; break-after: auto; }
          .a5-cut-divider {
            position: relative;
            display: flex;
            align-items: center;
            justify-content: center;
          }
          .a5-cut-divider::before {
            content: '';
            position: absolute;
            top: 4px;
            bottom: 4px;
            left: 50%;
            border-left: 1.5px dashed #94a3b8;
          }
          .a5-cut-divider span {
            position: relative;
            background: #fff;
            color: #64748b;
            font-size: 7px;
            font-weight: 800;
            letter-spacing: 0.6px;
            writing-mode: vertical-rl;
            transform: rotate(180deg);
            padding: 6px 1px;
            white-space: nowrap;
          }
          .challan-col {
            border: 1.5px solid #cbd5e1;
            border-radius: 9px;
            padding: 11px 12px;
            display: flex;
            flex-direction: column;
            justify-content: space-between;
            min-height: 196mm;
            page-break-inside: avoid;
            break-inside: avoid;
          }
          .col-banner {
            color: #ffffff;
            border-radius: 7px;
            padding: 9px 10px;
            text-align: center;
          }
          .school-title { font-size: 13.5px; font-weight: 800; letter-spacing: 0.4px; }
          .school-sub { font-size: 8.6px; opacity: 0.94; margin-top: 2px; }
          .copy-badge-row {
            display: flex;
            align-items: center;
            gap: 6px;
            margin: 6px 0 5px 0;
          }
          .copy-badge {
            flex: 1;
            text-align: center;
            font-size: 10px;
            font-weight: 800;
            padding: 4px 8px;
            border-radius: 5px;
            letter-spacing: 0.7px;
          }
          .status-pill {
            font-size: 8.5px;
            font-weight: 800;
            padding: 4px 7px;
            border-radius: 5px;
            background: #0f172a;
            color: #fff;
            letter-spacing: 0.4px;
            white-space: nowrap;
          }
          .challan-submeta {
            display: flex;
            justify-content: space-between;
            gap: 8px;
            font-size: 9px;
            color: #475569;
            margin-bottom: 6px;
          }
          .due-text { color: #B71C1C; font-weight: 800; }
          .mono { font-family: monospace; }
          .ledger-11-table {
            width: 100%;
            border-collapse: collapse;
            border: 1.5px solid #cbd5e1;
            border-radius: 6px;
            font-size: 10.2px;
            margin-bottom: 7px;
          }
          .ledger-11-table td {
            padding: 5.5px 7px;
            border-bottom: 1px solid #e2e8f0;
            vertical-align: middle;
          }
          .ledger-11-table tr:last-child td { border-bottom: none; }
          .f-idx {
            width: 22px;
            font-size: 9px;
            font-weight: 800;
            color: #64748b;
            text-align: right;
            padding-right: 4px !important;
          }
          .f-lbl {
            width: 44%;
            font-weight: 700;
            color: #334155;
            font-size: 9.8px;
          }
          .f-val {
            font-weight: 600;
            color: #0f172a;
            font-size: 10.2px;
          }
          .reg-val { font-size: 11px; font-weight: 800; letter-spacing: 0.3px; }
          .stu-name-val { font-size: 11px; font-weight: 800; text-transform: uppercase; }
          .section-sep td { border-bottom: 1.5px solid #94a3b8 !important; }
          .sub-note { font-size: 8px; font-weight: 700; color: #2E7D32; margin-top: 1px; }
          .sub-note-dark { font-size: 8px; font-weight: 600; color: #475569; margin-top: 1px; }
          .total-lbl { font-size: 11px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.4px; }
          .total-amt { font-size: 13px; font-weight: 800; }
          .received-highlight { background: #E8F5E9; }
          .received-val { color: #1B5E20; font-weight: 800; }
          .received-by-val { color: #1B5E20; font-weight: 700; }
          .muted-val { color: #64748b; }
          .pending-line { color: #94a3b8; font-weight: 400; letter-spacing: 0.6px; }
          .right { text-align: right !important; }
          .helper-strip {
            background: #f8fafc;
            border: 1px solid #e2e8f0;
            border-radius: 6px;
            padding: 6px 8px;
            font-size: 8.6px;
            color: #334155;
            line-height: 1.45;
            margin-bottom: 6px;
          }
          .words-line { font-style: italic; color: #334155; }
          .helper-kv {
            display: flex;
            justify-content: space-between;
            gap: 8px;
            margin-top: 2px;
          }
          .helper-contact { margin-top: 2px; color: #475569; font-size: 8.2px; }
          .receipt-history {
            background: #f8fafc;
            border: 1px solid #e2e8f0;
            border-radius: 6px;
            padding: 5px 8px;
            margin-bottom: 6px;
            font-size: 8.5px;
          }
          .rh-title { font-weight: 800; text-transform: uppercase; color: #475569; margin-bottom: 2px; font-size: 8px; }
          .rh-row { display: flex; justify-content: space-between; gap: 6px; padding: 1px 0; }
          .sig-row {
            display: grid;
            grid-template-columns: 1fr 1fr;
            gap: 14px;
            margin-top: 22px;
          }
          .sig-line {
            border-top: 1px solid #94a3b8;
            padding-top: 4px;
            text-align: center;
            font-size: 8.5px;
            color: #475569;
            text-transform: uppercase;
            font-weight: 700;
          }
          .audit-footer {
            margin-top: 8px;
            padding-top: 5px;
            border-top: 1px dashed #cbd5e1;
            display: flex;
            justify-content: space-between;
            align-items: center;
            gap: 8px;
            font-size: 8px;
            color: #475569;
          }
          .audit-ts {
            font-family: monospace;
            color: #64748b;
            font-size: 7.8px;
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
 * Builds a structured payload for the Python & Client A4 Landscape 2-Part (2 × A5) Challan PDF engines.
 * Explicitly includes all 11 fields (`regNo`, `issueDate`, `studentName`, `fatherName`, `className`,
 * `tuitionFee`, `annualCharges`, `otherCharges`, `totalPayable`, `receivedAmount`, `receivedBy`)
 * plus legacy compatibility fields (`grossMonthly`, `annualAndOther`, `totalWithinDue`, `paid`).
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

  const challans = items.map((item) => {
    const data = resolveChallanData(item, options, actor, issueDate, referenceDate);

    return {
      challanNo: data.challanNo,
      issueDate: data.issueDate,
      monthYear: data.monthYear,
      dueDayOrdinal: data.dueDayOrdinal,
      studentId: data.studentId,
      regNo: data.regNo,
      studentName: data.studentName,
      fatherName: data.fatherName,
      className: data.className,
      contact: data.contact,
      feeType: data.feeType,
      status: data.status || undefined,
      tuitionFee: data.tuitionFee,
      grossMonthly: data.grossMonthly,
      discountPolicy: data.discountPolicy,
      discountAmount: data.discountAmount,
      annualCharges: data.annualCharges,
      otherCharges: data.otherCharges,
      annualAndOther: data.annualAndOther,
      arrearsAmount: data.arrearsAmount,
      unpaidMonthsCount: data.unpaidMonthsCount,
      appliedLateFine: data.appliedLateFine,
      lateFine: data.lateFine,
      totalPayable: data.totalPayable,
      totalWithinDue: data.totalWithinDue,
      totalAfterDue: data.totalAfterDue,
      receivedAmount: data.receivedAmount,
      paid: data.receivedAmount,
      balance: data.balance,
      amountInWords: data.amountInWords,
      printedBy,
      receivedBy: data.receivedBy,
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
 * Generates and downloads a Landscape A4 2-Part (2 × A5) Challan PDF via the Python PDF engine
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
 * Generates and downloads a Landscape A4 2-Part (2 × A5) Challan PDF via Python (online)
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
 * Prints the Landscape A4 2-Part (2 × A5) Class Challan batch safely using the zero-popup
 * print bridge (hidden offscreen iframe -> in-DOM @media print -> popup -> .html download),
 * returning full result metadata for accurate user feedback.
 */
export function printBulk3PartChallanSafely(
  items: BulkChallanStudentInput[],
  options: BulkChallanPrintOptions
): PrintBridgeResult {
  if (items.length === 0) return { ok: false, method: 'blocked', reason: 'empty_items' };
  const html = buildBulk3PartChallanHtml(items, options);
  const safeMonth = (options.monthYear || 'challans')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_');
  return printHtmlContentSafely(html, {
    title: `BLS 2-Part A5 Fee Challans - ${options.monthYear}`,
    downloadFallbackFilename: `BLS_Challans_${safeMonth}.html`,
  });
}

/**
 * Prints the Landscape A4 2-Part (2 × A5) Class Challan batch safely using a hidden offscreen
 * iframe on Desktop/Web (avoiding popup blockers), with inline, popup, and `.html` download fallbacks.
 */
export function openBulk3PartChallanPrintWindow(
  items: BulkChallanStudentInput[],
  options: BulkChallanPrintOptions
): boolean {
  return printBulk3PartChallanSafely(items, options).ok;
}
