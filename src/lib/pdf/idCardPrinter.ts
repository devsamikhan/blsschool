import { Class, User, UserRole } from '@/types';
import { formatPkPhone } from '@/lib/phoneUtils';
import { printHtmlContentSafely } from '@/lib/pdf/printBridge';
import { buildRealQrSvg } from '@/lib/pdf/qrMatrix';
import {
  BUNDLED_DEFAULT_LOGO_PATH,
  CARD_DIMENSIONS_MM,
  CardPrintLayoutMode,
  DEFAULT_CARD_PRINT_LAYOUT_MODE,
  DEFAULT_CARD_VALIDITY_LABEL,
  DEFAULT_CLASS_FALLBACK,
  DEFAULT_SCHOOL_NAME,
  DEFAULT_SCHOOL_SUBTITLE,
  STANDARD_RASTER_DATA_URI_RE,
  getCardInitials,
  rasterizeImageToDataUrlAsync,
  resolveCardPrintLayoutMode,
  resolveCardRoleTheme,
} from '@/lib/pdf/idCardSpec';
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

export { DEFAULT_CARD_VALIDITY_LABEL };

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
  schoolLogoUrl?: string;
  logoDataUrl?: string;
  printLayoutMode?: CardPrintLayoutMode;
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

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isUserRecord(input: IdCardData | User): input is User {
  return 'createdAt' in input || 'status' in input;
}

function normalizeIdCardsInput(
  cardsInput: Array<IdCardData | User>,
  options: IdCardPrintOptions
): IdCardData[] {
  const classes = options.classes || [];
  const defaultValidity = (options.validityLabel || '').trim() || DEFAULT_CARD_VALIDITY_LABEL;
  return cardsInput.map((item) => {
    if (isUserRecord(item)) {
      return mapUsersToIdCards([item], classes, defaultValidity)[0];
    }
    return {
      ...item,
      emergencyPhone: formatPkPhone(item.emergencyPhone) || item.emergencyPhone || 'N/A',
      validityLabel: (item.validityLabel || '').trim() || defaultValidity,
    };
  });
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
 * Preloads and converts the school logo and any non-JPEG/PNG/Data-URI `card.profilePic`
 * into crisp lightweight 128x128 Data URLs so HTML Print, Client PDF, and Python PDF
 * achieve 100% WYSIWYG parity. Fails gracefully in Node/Vitest environments.
 */
export async function resolveIdCardAssetsAsync(
  cards: IdCardData[],
  options: IdCardPrintOptions = {}
): Promise<{ cards: IdCardData[]; logoDataUrl?: string }> {
  const logoCandidates = [
    options.logoDataUrl,
    options.schoolLogoUrl,
    BUNDLED_DEFAULT_LOGO_PATH,
  ].filter((v): v is string => typeof v === 'string' && v.trim().length > 0);

  let resolvedLogoDataUrl: string | undefined;
  for (const candidate of logoCandidates) {
    const rasterized = await rasterizeImageToDataUrlAsync(candidate, {
      size: 128,
      mime: 'image/png',
      cover: false,
    });
    if (rasterized) {
      resolvedLogoDataUrl = rasterized;
      break;
    }
  }

  const resolvedCards = await Promise.all(
    cards.map(async (card) => {
      const pic = (card.profilePic || '').trim();
      if (!pic) return card;
      if (STANDARD_RASTER_DATA_URI_RE.test(pic) && pic.length <= 350_000) {
        return card;
      }
      const rasterizedPic = await rasterizeImageToDataUrlAsync(pic, {
        size: 128,
        mime: 'image/jpeg',
        cover: true,
      });
      if (!rasterizedPic) return card;
      return {
        ...card,
        profilePic: rasterizedPic,
      };
    })
  );

  return {
    cards: resolvedCards,
    logoDataUrl: resolvedLogoDataUrl,
  };
}

function renderCardFrontHtml(
  card: IdCardData,
  schoolName: string,
  logoSrc: string,
  defaultValidity: string,
  extraClass = ''
): string {
  const roleKey = String(card.role || 'student').toLowerCase();
  const theme = resolveCardRoleTheme(roleKey);
  const primaryRegNo = (card.regNo || card.schoolId || card.id || 'N/A').trim();
  const classOrDesigVal =
    (card.classLabel || '').trim() ||
    (card.designation || '').trim() ||
    (roleKey === 'student' ? DEFAULT_CLASS_FALLBACK : formatRoleLabel(roleKey));
  const emergency = formatPkPhone(card.emergencyPhone) || card.emergencyPhone || 'N/A';
  const validityText = (card.validityLabel || '').trim() || defaultValidity;
  const fatherTrimmed = (card.fatherName || '').trim();
  const showFatherField = roleKey === 'student' || fatherTrimmed.length > 0;
  const secondaryLineLabel = showFatherField ? 'FATHER NAME' : 'DESIGNATION';
  const secondaryLineVal = showFatherField ? fatherTrimmed || '—' : classOrDesigVal || '—';

  const avatarHtml = card.profilePic
    ? `<img src="${escapeHtml(card.profilePic)}" alt="${escapeHtml(card.name)}" class="avatar-img" style="border-color:${theme.accent};" />`
    : `<div class="avatar-monogram" style="background:${theme.soft};color:${theme.accent};border-color:${theme.accent};">${escapeHtml(
        getCardInitials(card.name)
      )}</div>`;

  const logoHtml = logoSrc
    ? `<img src="${escapeHtml(logoSrc)}" alt="${escapeHtml(schoolName)} logo" class="footer-logo-img" />`
    : `<span class="footer-logo-fallback" style="color:${theme.accent};">BLS</span>`;

  return `
    <article class="id-card id-card-front ${extraClass}">
      <header class="card-header" style="background:${theme.accent};">
        <div class="header-class">${escapeHtml(classOrDesigVal)}</div>
        <span class="role-badge" style="color:${theme.accent};">${escapeHtml(theme.label)}</span>
      </header>
      <div class="card-body">
        <div class="avatar-col">${avatarHtml}</div>
        <div class="details-col">
          <div class="person-name">${escapeHtml(card.name)}</div>
          <div class="reg-chip mono" style="background:${theme.soft};color:${theme.accent};">${escapeHtml(primaryRegNo)}</div>
          <div class="meta-row">
            <span class="meta-label">${secondaryLineLabel}</span>
            <span class="meta-value">${escapeHtml(secondaryLineVal)}</span>
          </div>
          <div class="meta-row">
            <span class="meta-label">CONTACT</span>
            <span class="meta-value mono">${escapeHtml(emergency)}</span>
          </div>
          <div class="validity-pill" style="background:${theme.soft};color:${theme.accent};">
            ${escapeHtml(validityText)}
          </div>
        </div>
      </div>
      <footer class="card-footer" style="background:${theme.soft};">
        <div class="footer-brand">
          <div class="footer-logo-badge">${logoHtml}</div>
          <span class="footer-school">${escapeHtml(schoolName)}</span>
        </div>
        <span class="footer-tag" style="color:${theme.accent};">Official ID</span>
      </footer>
    </article>
  `;
}

function renderCardBackHtml(card: IdCardData, extraClass = ''): string {
  const qrValue = (card.regNo || card.schoolId || card.id || '').trim() || 'BLS';
  const qrSvg = buildRealQrSvg(qrValue, '#0F172A', 160, 4, '#FFFFFF');
  return `
    <article class="id-card id-card-back ${extraClass}">
      <div class="back-qr-wrap">${qrSvg}</div>
    </article>
  `;
}

/**
 * Generates Portrait A4 both-sided CR80 (`85.6mm x 53.98mm`) ID Card print HTML.
 * Supports:
 * - `'fold_pair'` (default): 4 students/page with Front (left) + dashed FOLD guide + Pure White Big-QR Back (right)
 * - `'duplex_sheet'`: 8 students per 2-page cycle (Fronts page + horizontally mirrored Backs page)
 */
export function buildIdCardPrintHtml(
  cardsInput: Array<IdCardData | User>,
  options: IdCardPrintOptions = {}
): string {
  const cards = normalizeIdCardsInput(cardsInput, options);
  const layoutMode = resolveCardPrintLayoutMode(options.printLayoutMode);
  const defaultValidity = (options.validityLabel || '').trim() || DEFAULT_CARD_VALIDITY_LABEL;

  const actor = resolveCurrentPrintActor();
  const printedByName = (options.printedByName || '').trim() || actor.name;
  const printedByRole = formatRoleLabel(options.printedByRole || actor.role);
  const printedBy = formatActorLabel(printedByName, printedByRole, actor);
  const printedAt = new Date().toLocaleString('en-GB');
  const schoolName = (options.schoolName || '').trim() || DEFAULT_SCHOOL_NAME;
  const academicYear = (options.academicYear || '').trim() || '2026-2027';
  const logoSrc =
    (options.logoDataUrl || '').trim() ||
    (options.schoolLogoUrl || '').trim() ||
    BUNDLED_DEFAULT_LOGO_PATH;

  interface SheetPageModel {
    kind: 'fold_pair' | 'duplex_front' | 'duplex_back';
    cards: IdCardData[];
  }

  const sheetPages: SheetPageModel[] = [];
  if (layoutMode === 'duplex_sheet') {
    if (cards.length === 0) {
      sheetPages.push({ kind: 'duplex_front', cards: [] });
    } else {
      for (let i = 0; i < cards.length; i += 8) {
        const chunk = cards.slice(i, i + 8);
        sheetPages.push({ kind: 'duplex_front', cards: chunk });
        sheetPages.push({ kind: 'duplex_back', cards: chunk });
      }
    }
  } else {
    if (cards.length === 0) {
      sheetPages.push({ kind: 'fold_pair', cards: [] });
    } else {
      for (let i = 0; i < cards.length; i += 4) {
        sheetPages.push({ kind: 'fold_pair', cards: cards.slice(i, i + 4) });
      }
    }
  }

  const totalPages = sheetPages.length;
  const sheetsHtml = sheetPages
    .map((sheet, pageIdx) => {
      let bodyHtml = '';
      let layoutLabel = 'CR80 Both-Sided Fold Pairs (4/Page)';

      if (sheet.cards.length === 0) {
        bodyHtml = '<div class="empty-msg">No ID cards selected for printing.</div>';
      } else if (sheet.kind === 'fold_pair') {
        const rowsHtml = sheet.cards
          .map((card) => {
            const front = renderCardFrontHtml(
              card,
              schoolName,
              logoSrc,
              defaultValidity,
              'id-card-pair-half id-card-pair-left'
            );
            const back = renderCardBackHtml(
              card,
              'id-card-pair-half id-card-pair-right'
            );
            return `
              <div class="fold-pair-row">
                ${front}
                <div class="fold-guide" aria-hidden="true"><span>FOLD</span></div>
                ${back}
              </div>
            `;
          })
          .join('');
        bodyHtml = `<div class="fold-pairs-stack">${rowsHtml}</div>`;
      } else if (sheet.kind === 'duplex_front') {
        layoutLabel = 'CR80 Duplex Sheet — Fronts (8/Page)';
        const cardsHtml = sheet.cards
          .map((card) =>
            renderCardFrontHtml(card, schoolName, logoSrc, defaultValidity, 'id-card-duplex')
          )
          .join('');
        bodyHtml = `<div class="cards-grid">${cardsHtml}</div>`;
      } else {
        layoutLabel = 'CR80 Duplex Sheet — Mirrored Backs (8/Page)';
        const mirroredCells: string[] = [];
        for (let rowStart = 0; rowStart < sheet.cards.length; rowStart += 2) {
          const leftOrig = sheet.cards[rowStart];
          const rightOrig = sheet.cards[rowStart + 1];
          // Horizontally mirrored for automatic duplex flip on long edge:
          // Left column receives card[rowStart + 1], Right column receives card[rowStart]
          mirroredCells.push(
            rightOrig
              ? renderCardBackHtml(rightOrig, 'id-card-duplex')
              : '<div class="id-card-spacer" aria-hidden="true"></div>'
          );
          mirroredCells.push(
            leftOrig
              ? renderCardBackHtml(leftOrig, 'id-card-duplex')
              : '<div class="id-card-spacer" aria-hidden="true"></div>'
          );
        }
        bodyHtml = `<div class="cards-grid">${mirroredCells.join('')}</div>`;
      }

      return `
        <section class="sheet">
          <div class="sheet-header">
            <div>
              <strong>${escapeHtml(schoolName)}</strong> — ${layoutLabel}
            </div>
            <div class="sheet-meta">Session ${escapeHtml(academicYear)} • Total: ${cards.length}</div>
          </div>
          ${bodyHtml}
          <div class="sheet-footer">
            <span>Printed By: <strong>${escapeHtml(printedBy)}</strong> • ${escapeHtml(printedAt)}</span>
            <span>Page ${pageIdx + 1} of ${totalPages}</span>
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
      gap: 4mm;
    }
    .sheet:last-child { page-break-after: auto; }
    .sheet-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      border-bottom: 1.5px solid #cbd5e1;
      padding-bottom: 2.2mm;
      font-size: 9.5px;
      color: #334155;
    }
    .sheet-meta { color: #64748b; }
    .fold-pairs-stack {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 4.5mm;
    }
    .fold-pair-row {
      display: flex;
      align-items: stretch;
      justify-content: center;
      border: 1px dashed #94a3b8;
      border-radius: ${CARD_DIMENSIONS_MM.radius}mm;
      overflow: hidden;
      background: #ffffff;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .fold-guide {
      width: 0;
      position: relative;
      border-left: 1px dashed #64748b;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .fold-guide span {
      position: relative;
      background: #ffffff;
      color: #64748b;
      font-size: 5px;
      font-weight: 800;
      letter-spacing: 0.08em;
      padding: 0.6mm 0.4mm;
      writing-mode: vertical-rl;
      text-orientation: mixed;
    }
    .cards-grid {
      display: grid;
      grid-template-columns: repeat(2, ${CARD_DIMENSIONS_MM.width}mm);
      gap: 10mm 12mm;
      justify-content: center;
      align-items: start;
    }
    .id-card {
      width: ${CARD_DIMENSIONS_MM.width}mm;
      height: ${CARD_DIMENSIONS_MM.height}mm;
      background: #ffffff;
      overflow: hidden;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      break-inside: avoid;
      page-break-inside: avoid;
    }
    .id-card-duplex {
      border-radius: ${CARD_DIMENSIONS_MM.radius}mm;
      border: 1px dashed #94a3b8;
    }
    .id-card-duplex.id-card-back {
      border: 1px solid #e2e8f0;
    }
    .id-card-pair-half {
      border: none;
      border-radius: 0;
    }
    .id-card-spacer {
      width: ${CARD_DIMENSIONS_MM.width}mm;
      height: ${CARD_DIMENSIONS_MM.height}mm;
    }
    .card-header {
      height: 9.0mm;
      padding: 0 3mm;
      color: #ffffff;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 2mm;
      flex-shrink: 0;
    }
    .header-class {
      font-size: 8.2pt;
      font-weight: 800;
      letter-spacing: 0.02em;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .role-badge {
      background: #ffffff;
      font-size: 6.2pt;
      font-weight: 800;
      letter-spacing: 0.05em;
      padding: 0.8mm 2.2mm;
      border-radius: 999px;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .card-body {
      flex: 1;
      min-height: 0;
      padding: 2mm 3mm;
      display: flex;
      align-items: center;
      gap: 2.8mm;
      background: #ffffff;
    }
    .avatar-col {
      flex-shrink: 0;
    }
    .avatar-img, .avatar-monogram {
      width: 17mm;
      height: 21mm;
      border-radius: 1.8mm;
      object-fit: cover;
      border: 1.5px solid #0d47a1;
      display: block;
    }
    .avatar-monogram {
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 13pt;
      font-weight: 800;
    }
    .details-col {
      flex: 1;
      min-width: 0;
      display: flex;
      flex-direction: column;
      gap: 0.8mm;
    }
    .person-name {
      font-size: 9.5pt;
      font-weight: 800;
      line-height: 1.15;
      color: #0f172a;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .reg-chip {
      display: inline-block;
      align-self: flex-start;
      padding: 0.4mm 1.6mm;
      border-radius: 1mm;
      font-size: 7pt;
      font-weight: 800;
      letter-spacing: 0.03em;
      max-width: 100%;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .meta-row {
      display: flex;
      flex-direction: column;
      line-height: 1.1;
    }
    .meta-label {
      font-size: 5pt;
      font-weight: 700;
      color: #64748b;
      letter-spacing: 0.05em;
    }
    .meta-value {
      font-size: 7.4pt;
      font-weight: 700;
      color: #1e293b;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .validity-pill {
      display: inline-block;
      align-self: flex-start;
      margin-top: 0.4mm;
      padding: 0.45mm 1.8mm;
      border-radius: 1mm;
      font-size: 6.5pt;
      font-weight: 800;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 100%;
    }
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    .card-footer {
      height: 12.5mm;
      padding: 0 2.8mm;
      border-top: 1px solid #cbd5e1;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 2mm;
      flex-shrink: 0;
    }
    .footer-brand {
      display: flex;
      align-items: center;
      gap: 2mm;
      min-width: 0;
      flex: 1;
    }
    .footer-logo-badge {
      width: 8.5mm;
      height: 8.5mm;
      border-radius: 1.6mm;
      background: #ffffff;
      border: 1px solid #e2e8f0;
      padding: 0.6mm;
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      overflow: hidden;
    }
    .footer-logo-img {
      width: 100%;
      height: 100%;
      object-fit: contain;
      display: block;
    }
    .footer-logo-fallback {
      font-size: 6.5pt;
      font-weight: 900;
      letter-spacing: 0.02em;
    }
    .footer-school {
      font-size: 8pt;
      font-weight: 800;
      text-transform: uppercase;
      color: #0f172a;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .footer-tag {
      font-size: 6.2pt;
      font-weight: 800;
      white-space: nowrap;
      flex-shrink: 0;
    }
    .id-card-back {
      background: #ffffff;
      align-items: center;
      justify-content: center;
    }
    .back-qr-wrap {
      width: 40mm;
      height: 40mm;
      display: flex;
      align-items: center;
      justify-content: center;
      background: #ffffff;
    }
    .back-qr-wrap svg {
      width: 40mm;
      height: 40mm;
      display: block;
      image-rendering: pixelated;
    }
    .sheet-footer {
      border-top: 1px solid #cbd5e1;
      padding-top: 2mm;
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

/**
 * Async HTML generator that pre-resolves school logo and student avatar Data URLs
 * before building CR80 both-sided A4 HTML.
 */
export async function prepareIdCardPrintHtml(
  cardsInput: Array<IdCardData | User>,
  options: IdCardPrintOptions = {}
): Promise<string> {
  const normalized = normalizeIdCardsInput(cardsInput, options);
  const resolved = await resolveIdCardAssetsAsync(normalized, options);
  return buildIdCardPrintHtml(resolved.cards, {
    ...options,
    logoDataUrl: resolved.logoDataUrl ?? options.logoDataUrl,
  });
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
  const printLayoutMode = resolveCardPrintLayoutMode(options.printLayoutMode);

  const normalizedCards = cards.map((card) => ({
    ...card,
    validityLabel: (card.validityLabel || '').trim() || validityLabel,
  }));

  return {
    schoolName: (options.schoolName || '').trim() || DEFAULT_SCHOOL_NAME,
    schoolSubtitle: (options.schoolSubtitle || '').trim() || DEFAULT_SCHOOL_SUBTITLE,
    schoolLogoUrl: options.schoolLogoUrl,
    logoDataUrl: options.logoDataUrl,
    printLayoutMode,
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
 * Generates and downloads Portrait A4 Photo ID Cards (both-sided CR80)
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
  const initialCards = mapUsersToIdCards(users, classes, options.validityLabel);
  const resolved = await resolveIdCardAssetsAsync(initialCards, options);
  const payload = buildIdCardsPayload(resolved.cards, {
    ...options,
    logoDataUrl: resolved.logoDataUrl ?? options.logoDataUrl,
  });
  return downloadSmartA4Pdf('id-cards', payload, filename);
}

/**
 * Generates Portrait A4 Photo ID Cards via the local Python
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

  const initialCards = mapUsersToIdCards(users, classes, options.validityLabel);
  const resolved = await resolveIdCardAssetsAsync(initialCards, options);
  const resolvedOptions: IdCardPrintOptions = {
    ...options,
    logoDataUrl: resolved.logoDataUrl ?? options.logoDataUrl,
  };

  const downloaded = await tryDownloadIdCardsPythonPdf(resolved.cards, resolvedOptions);
  if (downloaded) {
    return { ok: true, mode: 'python_pdf', count: resolved.cards.length };
  }

  if (typeof window === 'undefined') {
    return { ok: false, mode: 'popup_blocked', count: resolved.cards.length };
  }

  const html = buildIdCardPrintHtml(resolved.cards, resolvedOptions);
  const fallbackHtmlName = (options.filename || 'bls-id-cards-a4.pdf').replace(/\.pdf$/i, '.html');
  const printResult = printHtmlContentSafely(html, {
    title: 'BLS A4 Photo ID Cards',
    preferPopup: true,
    downloadFallbackFilename: fallbackHtmlName,
  });

  if (!printResult.ok) {
    return { ok: false, mode: 'popup_blocked', count: resolved.cards.length };
  }

  return { ok: true, mode: 'print_preview', count: resolved.cards.length };
}
