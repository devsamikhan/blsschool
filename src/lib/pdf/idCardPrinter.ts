import { Class, User, UserRole } from '@/types';
import { formatPkPhone } from '@/lib/phoneUtils';
import { printHtmlContentSafely } from '@/lib/pdf/printBridge';
import { buildRealQrSvg } from '@/lib/pdf/qrMatrix';
import {
  PYTHON_PDF_ENGINE_URL,
  PYTHON_PDF_GENERATION_TIMEOUT_MS,
  SmartPdfResult,
  downloadSmartA4Pdf,
  formatActorLabel,
  formatRoleLabel,
  resolveCurrentPrintActor,
  triggerPdfBlobDownload,
} from '@/lib/pdf/pythonPrintClient';

export const DEFAULT_CARD_VALIDITY_LABEL = 'Valid from 2026 - 2028';

export interface IdCardData {
  id: string;
  name: string;
  role: UserRole | string;
  schoolId: string;
  regNo?: string;
  classLabel?: string;
  designation?: string;
  fatherName?: string;
  emergencyPhone: string;
  profilePic?: string;
  validityLabel?: string;
}

export interface IdCardPrintOptions {
  schoolName?: string;
  schoolSubtitle?: string;
  academicYear?: string;
  validityLabel?: string;
  printedByName?: string;
  printedByRole?: string;
  filename?: string;
  classes?: Class[];
}

export interface IdCardPrintResult {
  ok: boolean;
  mode: 'python_pdf' | 'print_preview' | 'empty' | 'popup_blocked';
  count: number;
}

interface RoleTheme {
  accent: string;
  soft: string;
  label: string;
}

const ROLE_THEMES: Record<string, RoleTheme> = {
  student: { accent: '#0D47A1', soft: '#EFF6FF', label: 'STUDENT' },
  teacher: { accent: '#047857', soft: '#ECFDF5', label: 'TEACHER' },
  principal: { accent: '#6D28D9', soft: '#F5F3FF', label: 'PRINCIPAL' },
  accountant: { accent: '#B45309', soft: '#FFFBEB', label: 'ACCOUNTANT' },
  admin: { accent: '#0F172A', soft: '#F1F5F9', label: 'ADMIN' },
  superadmin: { accent: '#0F172A', soft: '#F1F5F9', label: 'SUPER ADMIN' },
  parent: { accent: '#0E7490', soft: '#ECFEFF', label: 'PARENT' },
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'BL';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function isUserRecord(input: IdCardData | User): input is User {
  return 'createdAt' in input || 'status' in input;
}

/**
 * Converts `User[]` and `Class[]` into normalized ID Card payloads with `+923...` emergency phones.
 */
export function mapUsersToIdCards(
  users: User[],
  classes: Class[] = [],
  validityLabel?: string
): IdCardData[] {
  const classMap = new Map<string, Class>();
  for (const cls of classes) {
    classMap.set(cls.id, cls);
  }
  const resolvedValidity = (validityLabel || '').trim() || DEFAULT_CARD_VALIDITY_LABEL;

  return users.map((u) => {
    const cls = u.classId ? classMap.get(u.classId) : undefined;
    const classLabel = cls
      ? cls.section
        ? `${cls.name} (${cls.section})`
        : cls.name
      : undefined;
    const normalizedEmergency =
      formatPkPhone(u.whatsappPhone || u.phone) || 'N/A';

    return {
      id: u.id,
      name: u.name,
      role: u.role,
      schoolId: u.schoolId || u.id,
      regNo: u.regNo,
      classLabel,
      designation: u.designation,
      fatherName: u.fatherName,
      emergencyPhone: normalizedEmergency,
      profilePic: u.profilePic,
      validityLabel: resolvedValidity,
    };
  });
}

/**
 * Builds a real scannable ISO-18004 QR Code SVG encoding the exact RegNo / ID.
 */
function buildVerificationQrSvg(qrValue: string, color = '#0F172A'): string {
  return buildRealQrSvg(qrValue, color, 56);
}

/**
 * Generates standardized Portrait A4 HTML (8 CR80 cards per sheet in a 2x4 grid)
 * with `@page { size: A4 portrait; margin: 8mm; }`, `break-inside: avoid`,
 * real ISO-18004 QR verification SVG badges, `+923...` phones, and `Printed By <Name> (<Role>)` footers.
 */
export function buildIdCardPrintHtml(
  cardsInput: Array<IdCardData | User>,
  options: IdCardPrintOptions = {}
): string {
  const classes = options.classes || [];
  const defaultValidity = (options.validityLabel || '').trim() || DEFAULT_CARD_VALIDITY_LABEL;
  const cards: IdCardData[] = cardsInput.map((item) => {
    if (isUserRecord(item)) {
      return mapUsersToIdCards([item], classes, defaultValidity)[0];
    }
    return {
      ...item,
      emergencyPhone: formatPkPhone(item.emergencyPhone) || item.emergencyPhone || 'N/A',
      validityLabel: (item.validityLabel || '').trim() || defaultValidity,
    };
  });

  const actor = resolveCurrentPrintActor();
  const printedByName = (options.printedByName || '').trim() || actor.name;
  const printedByRole = formatRoleLabel(options.printedByRole || actor.role);
  const printedBy = formatActorLabel(printedByName, printedByRole, actor);
  const printedAt = new Date().toLocaleString('en-GB');
  const schoolName = options.schoolName || 'BISMILLAH LOGICAL SCHOOL (BLS)';
  const schoolSubtitle = options.schoolSubtitle || 'Esakhel Campus • Official Identity Card';
  const academicYear = options.academicYear || '2026-2027';

  const pages: IdCardData[][] = [];
  for (let i = 0; i < cards.length; i += 8) {
    pages.push(cards.slice(i, i + 8));
  }
  if (pages.length === 0) {
    pages.push([]);
  }

  const sheetsHtml = pages
    .map((pageCards, pageIdx) => {
      const cardsHtml = pageCards
        .map((card) => {
          const roleKey = String(card.role || 'student').toLowerCase();
          const theme = ROLE_THEMES[roleKey] || {
            accent: '#0D47A1',
            soft: '#EFF6FF',
            label: roleKey.toUpperCase() || 'MEMBER',
          };
          const primaryRegNo = (card.regNo || card.schoolId || card.id || 'N/A').trim();
          const classOrDesigVal =
            card.classLabel ||
            card.designation ||
            (roleKey === 'student' ? 'Assigned Class' : formatRoleLabel(roleKey));
          const emergency = formatPkPhone(card.emergencyPhone) || card.emergencyPhone || 'N/A';
          const validityText = (card.validityLabel || '').trim() || defaultValidity;
          const qrValue = (card.regNo || card.schoolId || card.id || '').trim() || 'BLS';
          const qrSvg = buildVerificationQrSvg(qrValue, '#0F172A');

          const avatarHtml = card.profilePic
            ? `<img src="${escapeHtml(card.profilePic)}" alt="${escapeHtml(card.name)}" class="avatar-img" />`
            : `<div class="avatar-monogram" style="background:${theme.soft};color:${theme.accent};border-color:${theme.accent};">${escapeHtml(
                getInitials(card.name)
              )}</div>`;

          const secondaryLineLabel =
            roleKey === 'student'
              ? 'FATHER NAME'
              : card.fatherName
                ? 'FATHER NAME'
                : 'DESIGNATION';
          const secondaryLineVal =
            roleKey === 'student' || card.fatherName
              ? (card.fatherName || 'Guardian')
              : classOrDesigVal;

          return `
            <article class="id-card" style="border-color:#cbd5e1;">
              <header class="card-header" style="background:${theme.accent};">
                <div class="school-block">
                  <div class="school-name">${escapeHtml(classOrDesigVal)}</div>
                  <div class="school-sub">${escapeHtml(schoolSubtitle)}</div>
                </div>
                <span class="role-badge" style="background:${theme.soft};color:${theme.accent};">
                  ${escapeHtml(theme.label)}
                </span>
              </header>
              <div class="card-body">
                <div class="avatar-col">${avatarHtml}</div>
                <div class="details-col">
                  <div class="person-name">${escapeHtml(card.name)}</div>
                  <div class="meta-row">
                    <span class="meta-label">${secondaryLineLabel}</span>
                    <span class="meta-value">${escapeHtml(secondaryLineVal)}</span>
                  </div>
                  <div class="meta-row">
                    <span class="meta-label">CONTACT</span>
                    <span class="meta-value mono">${escapeHtml(emergency)}</span>
                  </div>
                  <div class="meta-row">
                    <span class="meta-label">VALIDITY</span>
                    <span class="meta-value" style="color:${theme.accent};">${escapeHtml(validityText)}</span>
                  </div>
                </div>
                <div class="qr-col">
                  <div class="qr-box">${qrSvg}</div>
                  <span class="qr-regno mono" style="color:${theme.accent};">${escapeHtml(primaryRegNo)}</span>
                </div>
              </div>
              <footer class="card-footer" style="background:${theme.soft};">
                <span class="footer-school">${escapeHtml(schoolName)}</span>
                <span style="color:${theme.accent};font-weight:700;white-space:nowrap;">Official ID</span>
              </footer>
            </article>
          `;
        })
        .join('');

      return `
        <section class="sheet">
          <div class="sheet-header">
            <div>
              <strong>${escapeHtml(schoolName)}</strong> — Official Photo ID Cards (CR80 • 8 Cards/Sheet)
            </div>
            <div class="sheet-meta">Session ${escapeHtml(academicYear)} • Total: ${cards.length}</div>
          </div>
          <div class="cards-grid">
            ${cardsHtml || '<div class="empty-msg">No ID cards selected for printing.</div>'}
          </div>
          <div class="sheet-footer">
            <span>Printed By: <strong>${escapeHtml(printedBy)}</strong> • ${escapeHtml(printedAt)}</span>
            <span>Page ${pageIdx + 1} of ${pages.length}</span>
          </div>
        </section>
      `;
    })
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>BLS A4 Photo ID Cards</title>
  <style>
    @page { size: A4 portrait; margin: 8mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      color: #0f172a;
      background: #ffffff;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .sheet {
      width: 100%;
      page-break-after: always;
      display: flex;
      flex-direction: column;
      gap: 6mm;
    }
    .sheet:last-child { page-break-after: auto; }
    .sheet-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      border-bottom: 1.5px solid #cbd5e1;
      padding-bottom: 3mm;
      font-size: 10px;
      color: #334155;
    }
    .sheet-meta { color: #64748b; }
    .cards-grid {
      display: grid;
      grid-template-columns: repeat(2, 1fr);
      gap: 6mm 8mm;
      align-items: start;
    }
    .id-card {
      width: 100%;
      aspect-ratio: 85.6 / 53.98;
      border: 1px dashed #94a3b8;
      border-radius: 3mm;
      overflow: hidden;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      background: #ffffff;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .card-header {
      padding: 2.2mm 3mm;
      color: #ffffff;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 2mm;
    }
    .school-name { font-size: 8.5px; font-weight: 800; letter-spacing: 0.03em; }
    .school-sub { font-size: 6.5px; opacity: 0.88; }
    .role-badge {
      font-size: 6.5px;
      font-weight: 800;
      padding: 0.8mm 2mm;
      border-radius: 999px;
      white-space: nowrap;
    }
    .card-body {
      flex: 1;
      padding: 2.2mm 2.8mm;
      display: grid;
      grid-template-columns: 16mm 1fr 18mm;
      gap: 2.2mm;
      align-items: center;
    }
    .avatar-img, .avatar-monogram {
      width: 16mm;
      height: 20mm;
      border-radius: 2mm;
      object-fit: cover;
      border: 1.5px solid #cbd5e1;
    }
    .avatar-monogram {
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 14px;
      font-weight: 800;
    }
    .details-col {
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 1mm;
    }
    .person-name {
      font-size: 10px;
      font-weight: 800;
      color: #0f172a;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .meta-row { display: flex; flex-direction: column; line-height: 1.12; }
    .meta-label { font-size: 5.2px; font-weight: 700; color: #64748b; letter-spacing: 0.04em; }
    .meta-value {
      font-size: 7.4px;
      font-weight: 700;
      color: #1e293b;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    .qr-col {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 0.8mm;
      min-width: 0;
    }
    .qr-box {
      border: 1px solid #cbd5e1;
      border-radius: 1.5mm;
      padding: 0.6mm;
      background: #ffffff;
      line-height: 0;
    }
    .qr-regno {
      font-size: 5.5px;
      font-weight: 800;
      letter-spacing: 0.02em;
      max-width: 18mm;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      text-align: center;
    }
    .card-footer {
      padding: 1.5mm 3mm;
      border-top: 1px solid #e2e8f0;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 2mm;
      font-size: 6.5px;
      color: #1e293b;
    }
    .footer-school {
      font-weight: 800;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .sheet-footer {
      border-top: 1px solid #cbd5e1;
      padding-top: 2.5mm;
      display: flex;
      justify-content: space-between;
      font-size: 8.5px;
      color: #475569;
    }
    .empty-msg { padding: 12mm; color: #64748b; font-size: 12px; }
  </style>
</head>
<body>
  ${sheetsHtml}
  <script>
    setTimeout(function () { window.print(); }, 350);
  </script>
</body>
</html>`;
}

export function buildIdCardsPayload(
  cards: IdCardData[],
  options: IdCardPrintOptions
): Record<string, unknown> {
  const actor = resolveCurrentPrintActor();
  const printedByName = (options.printedByName || '').trim() || actor.name;
  const printedByRole = formatRoleLabel(options.printedByRole || actor.role);
  const printedBy = formatActorLabel(printedByName, printedByRole, actor);
  const validityLabel = (options.validityLabel || '').trim() || DEFAULT_CARD_VALIDITY_LABEL;

  const normalizedCards = cards.map((card) => ({
    ...card,
    validityLabel: (card.validityLabel || '').trim() || validityLabel,
  }));

  return {
    schoolName: options.schoolName || 'BLS School System',
    schoolSubtitle: options.schoolSubtitle || 'Esakhel Campus • Official Identity Card',
    academicYear: options.academicYear || '2026-2027',
    validityLabel,
    printedBy,
    printedByName,
    printedByRole,
    printedAt: new Date().toLocaleString('en-GB'),
    paperSize: 'A4',
    orientation: 'portrait',
    filename: options.filename || 'bls-id-cards-a4.pdf',
    cards: normalizedCards,
  };
}

async function tryDownloadIdCardsPythonPdf(
  cards: IdCardData[],
  options: IdCardPrintOptions
): Promise<boolean> {
  if (typeof fetch !== 'function' || cards.length === 0) return false;

  const payload = buildIdCardsPayload(cards, options);
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), PYTHON_PDF_GENERATION_TIMEOUT_MS);

  try {
    for (const path of ['/api/pdf/id-cards', '/pdf/id-cards']) {
      const response = await fetch(`${PYTHON_PDF_ENGINE_URL}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      if (response.status === 404 || response.status === 405) {
        continue;
      }
      if (!response.ok) {
        return false;
      }
      const contentType = (response.headers.get('content-type') || '').toLowerCase();
      if (contentType.includes('application/json') || contentType.includes('text/html')) {
        return false;
      }
      const blob = await response.blob();
      if (!blob || blob.size === 0) {
        return false;
      }
      triggerPdfBlobDownload(blob, options.filename || 'bls-id-cards-a4.pdf');
      return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Generates and downloads Portrait A4 Photo ID Cards (8 CR80 cards per sheet)
 * via Python when online, or via the built-in client-side A4 PDF engine when offline.
 */
export async function downloadSmartIdCardsPdf(
  users: User[],
  classes: Class[],
  options: IdCardPrintOptions = {}
): Promise<SmartPdfResult> {
  const filename = options.filename || 'bls-id-cards-a4.pdf';
  if (!users || users.length === 0) {
    return { ok: false, mode: 'failed', filename };
  }
  const cards = mapUsersToIdCards(users, classes, options.validityLabel);
  const payload = buildIdCardsPayload(cards, options);
  return downloadSmartA4Pdf('id-cards', payload, filename);
}

/**
 * Generates Portrait A4 Photo ID Cards (8 CR80 cards per sheet) via the local Python
 * PDF engine (`http://127.0.0.1:8787/api/pdf/id-cards`) and falls back seamlessly
 * to safe cross-platform Print Preview (popup, hidden iframe, or `.html` download).
 */
export async function downloadOrPrintA4IdCards(
  users: User[],
  classes: Class[],
  options: IdCardPrintOptions = {}
): Promise<IdCardPrintResult> {
  if (!users || users.length === 0) {
    return { ok: false, mode: 'empty', count: 0 };
  }

  const cards = mapUsersToIdCards(users, classes, options.validityLabel);
  const downloaded = await tryDownloadIdCardsPythonPdf(cards, options);
  if (downloaded) {
    return { ok: true, mode: 'python_pdf', count: cards.length };
  }

  if (typeof window === 'undefined') {
    return { ok: false, mode: 'popup_blocked', count: cards.length };
  }

  const html = buildIdCardPrintHtml(cards, options);
  const fallbackHtmlName = (options.filename || 'bls-id-cards-a4.pdf').replace(/\.pdf$/i, '.html');
  const printResult = printHtmlContentSafely(html, {
    title: 'BLS A4 Photo ID Cards',
    preferPopup: true,
    downloadFallbackFilename: fallbackHtmlName,
  });

  if (!printResult.ok) {
    return { ok: false, mode: 'popup_blocked', count: cards.length };
  }

  return { ok: true, mode: 'print_preview', count: cards.length };
}
