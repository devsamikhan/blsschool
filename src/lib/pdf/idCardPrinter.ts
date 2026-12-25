import { Class, User, UserRole } from '@/types';
import { formatPkPhone } from '@/lib/phoneUtils';
import { printHtmlContentSafely } from '@/lib/pdf/printBridge';
import { buildRealQrSvg } from '@/lib/pdf/qrMatrix';
import { generateClientA4IdCardsPdfBytes } from '@/lib/pdf/clientA4PdfEngine';
import {
  BUNDLED_DEFAULT_LOGO_PATH,
  CARD_DIMENSIONS_MM,
  CardPrintLayoutMode,
  DEFAULT_CARD_PRINT_LAYOUT_MODE,
  DEFAULT_CARD_VALIDITY_LABEL,
  DEFAULT_CLASS_FALLBACK,
  DEFAULT_SCHOOL_NAME,
  DEFAULT_SCHOOL_SUBTITLE,
  getCardInitials,
  getTenantInitials,
  rasterizeImageToDataUrlAsync,
  resolveCanonicalCardContact,
  resolveCanonicalCardRegNo,
  resolveCardPrintLayoutMode,
  resolveCardRoleTheme,
  sanitizeCardAssetUri,
} from '@/lib/pdf/idCardSpec';
import {
  SmartPdfResult,
  fetchPythonA4PdfBlobOnly,
  formatActorLabel,
  formatRoleLabel,
  resolveCurrentPrintActor,
  sanitizePdfFilename,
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
  assetsResolved?: boolean;
}

export interface IdCardPrintResult {
  ok: boolean;
  mode: 'python_pdf' | 'client_pdf' | 'print_preview' | 'empty' | 'popup_blocked';
  count: number;
}

export const MAX_PYTHON_ID_CARDS_BATCH = 250;

/**
 * Splits a large ID card batch into Python-safe chunks (aligned to 8 cards/chunk
 * so both 4-per-page fold_pair and 8-per-page duplex_sheet layouts stay balanced).
 */
export function chunkCardsForPdf<T>(
  cards: T[],
  maxPerBatch: number = MAX_PYTHON_ID_CARDS_BATCH
): T[][] {
  if (!cards || cards.length === 0) return [];
  const safeLimit = Math.max(8, Math.floor(maxPerBatch / 8) * 8);
  const chunks: T[][] = [];
  for (let i = 0; i < cards.length; i += safeLimit) {
    chunks.push(cards.slice(i, i + safeLimit));
  }
  return chunks;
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
  const normalized: IdCardData[] = [];
  for (const item of cardsInput) {
    if (isUserRecord(item)) {
      const mapped = mapUsersToIdCards([item], classes, defaultValidity);
      if (mapped.length > 0) normalized.push(mapped[0]);
    } else {
      normalized.push({
        ...item,
        emergencyPhone: formatPkPhone(item.emergencyPhone) || item.emergencyPhone || 'N/A',
        profilePic: sanitizeCardAssetUri(item.profilePic),
        validityLabel: (item.validityLabel || '').trim() || defaultValidity,
      });
    }
  }
  return normalized;
}

/**
 * Converts `User[]` and `Class[]` into normalized ID Card payloads with `+923...` emergency phones.
 * By default filters out archived, inactive, and non-Active lifecycle students (`Left`, `Struck Off`, `Alumni`).
 */
export function mapUsersToIdCards(
  users: User[],
  classes: Class[] = [],
  validityLabel?: string,
  options: { includeInactive?: boolean } = {}
): IdCardData[] {
  const classMap = new Map<string, Class>();
  for (const cls of classes) {
    classMap.set(cls.id, cls);
  }
  const resolvedValidity = (validityLabel || '').trim() || DEFAULT_CARD_VALIDITY_LABEL;
  const includeInactive = Boolean(options.includeInactive);

  const eligibleUsers = includeInactive
    ? users
    : users.filter(
        (u) =>
          !u.isArchived &&
          u.status === 'active' &&
          (!u.studentLifecycleStatus || u.studentLifecycleStatus === 'Active')
      );

  return eligibleUsers.map((u) => {
    const cls = u.classId ? classMap.get(u.classId) : undefined;
    const classLabel = cls
      ? cls.section
        ? `${cls.name} (${cls.section})`
        : cls.name
      : undefined;
    const { formatted: normalizedEmergency } = resolveCanonicalCardContact(
      u.whatsappPhone,
      u.phone
    );

    return {
      id: u.id,
      name: u.name,
      role: u.role,
      schoolId: u.schoolId?.trim() || u.id,
      regNo: u.regNo?.trim() || undefined,
      classLabel,
      designation: u.designation,
      fatherName: u.fatherName,
      emergencyPhone: normalizedEmergency,
      profilePic: sanitizeCardAssetUri(u.profilePic),
      validityLabel: resolvedValidity,
    };
  });
}

/**
 * Preloads and converts the school logo and any non-compact `card.profilePic`
 * into crisp lightweight Data URLs (`136x168` JPEG for CR80 `17:21` portrait avatars,
 * `128x128` PNG/JPEG for logos) using a bounded concurrency pool of 12.
 * Clears unresolvable/unsafe external avatar URIs to `''` for clean monogram fallback.
 */
export async function resolveIdCardAssetsAsync(
  cards: IdCardData[],
  options: IdCardPrintOptions = {}
): Promise<{ cards: IdCardData[]; logoDataUrl?: string }> {
  const logoCandidates = [
    options.logoDataUrl,
    options.schoolLogoUrl,
    BUNDLED_DEFAULT_LOGO_PATH,
  ]
    .map((v) => sanitizeCardAssetUri(v))
    .filter((v): v is string => v.length > 0);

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

  const CONCURRENCY = 12;
  const resolvedCards: IdCardData[] = new Array(cards.length);

  for (let i = 0; i < cards.length; i += CONCURRENCY) {
    const batch = cards.slice(i, i + CONCURRENCY);
    const settled = await Promise.all(
      batch.map(async (card) => {
        const sanitizedPic = sanitizeCardAssetUri(card.profilePic);
        if (!sanitizedPic) {
          return card.profilePic ? { ...card, profilePic: '' } : card;
        }
        const isCompactJpeg =
          /^data:image\/(jpeg|jpg);base64,/i.test(sanitizedPic) &&
          sanitizedPic.length <= 25_000;
        if (isCompactJpeg) {
          return sanitizedPic === card.profilePic
            ? card
            : { ...card, profilePic: sanitizedPic };
        }
        const rasterizedPic = await rasterizeImageToDataUrlAsync(sanitizedPic, {
          width: 136,
          height: 168,
          mime: 'image/jpeg',
          cover: true,
        });
        if (!rasterizedPic) {
          return { ...card, profilePic: '' };
        }
        return {
          ...card,
          profilePic: rasterizedPic,
        };
      })
    );
    for (let j = 0; j < settled.length; j += 1) {
      resolvedCards[i + j] = settled[j];
    }
  }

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
  const tenantInitials = getTenantInitials(schoolName);
  const primaryRegNo = resolveCanonicalCardRegNo(card, 'N/A');
  const classOrDesigVal =
    (card.classLabel || '').trim() ||
    (card.designation || '').trim() ||
    (roleKey === 'student' ? DEFAULT_CLASS_FALLBACK : theme.label);
  const emergency = formatPkPhone(card.emergencyPhone) || card.emergencyPhone || 'N/A';
  const validityText = (card.validityLabel || '').trim() || defaultValidity;
  const fatherTrimmed = (card.fatherName || '').trim();
  const showFatherField = roleKey === 'student' || fatherTrimmed.length > 0;
  const secondaryLineLabel = showFatherField ? 'FATHER NAME' : 'DESIGNATION';
  const secondaryLineVal = showFatherField ? fatherTrimmed || '—' : classOrDesigVal || '—';
  const initials = escapeHtml(getCardInitials(card.name));
  const safeProfilePic = sanitizeCardAssetUri(card.profilePic);

  const avatarHtml = safeProfilePic
    ? `<img src="${escapeHtml(safeProfilePic)}" alt="${escapeHtml(card.name)}" class="avatar-img" style="border-color:${theme.accent};" onerror="this.style.display='none';if(this.nextElementSibling)this.nextElementSibling.style.display='flex';" /><div class="avatar-monogram" style="display:none;background:${theme.soft};color:${theme.accent};border-color:${theme.accent};">${initials}</div>`
    : `<div class="avatar-monogram" style="background:${theme.soft};color:${theme.accent};border-color:${theme.accent};">${initials}</div>`;

  const safeLogoSrc = sanitizeCardAssetUri(logoSrc);
  const logoHtml = safeLogoSrc
    ? `<img src="${escapeHtml(safeLogoSrc)}" alt="${escapeHtml(schoolName)} logo" class="header-logo-img" onerror="this.style.display='none';if(this.nextElementSibling)this.nextElementSibling.style.display='inline-flex';" /><span class="header-logo-fallback" style="display:none;color:${theme.accent};">${escapeHtml(tenantInitials)}</span>`
    : `<span class="header-logo-fallback" style="color:${theme.accent};">${escapeHtml(tenantInitials)}</span>`;

  return `
    <article class="id-card id-card-front ${extraClass}">
      <header class="card-header" style="background:${theme.accent};">
        <div class="header-brand">
          <div class="header-logo-badge">${logoHtml}</div>
          <span class="header-school">${escapeHtml(schoolName)}</span>
        </div>
        <span class="role-badge" style="color:${theme.accent};">${escapeHtml(theme.label)}</span>
      </header>
      <div class="card-body">
        <div class="avatar-col">${avatarHtml}</div>
        <div class="details-col">
          <div class="person-name">${escapeHtml(card.name)}</div>
          <div class="chip-row">
            <span class="reg-chip mono" style="background:${theme.soft};color:${theme.accent};">${escapeHtml(primaryRegNo)}</span>
            <span class="class-chip">${escapeHtml(classOrDesigVal)}</span>
          </div>
          <div class="meta-row">
            <span class="meta-label">${secondaryLineLabel}</span>
            <span class="meta-value">${escapeHtml(secondaryLineVal)}</span>
          </div>
          <div class="meta-row">
            <span class="meta-label">CONTACT</span>
            <span class="meta-value mono">${escapeHtml(emergency)}</span>
          </div>
        </div>
      </div>
      <footer class="card-footer" style="background:${theme.soft};">
        <span class="footer-validity" style="color:${theme.accent};">${escapeHtml(validityText)}</span>
        <span class="footer-tag" style="color:${theme.accent};">Official ID</span>
      </footer>
    </article>
  `;
}

function renderCardBackHtml(card: IdCardData, fallbackTenantInitials: string, extraClass = ''): string {
  const qrValue = resolveCanonicalCardRegNo(card, fallbackTenantInitials);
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
  const tenantInitials = getTenantInitials(schoolName);
  const academicYear = (options.academicYear || '').trim() || '2026-2027';
  const logoSrc =
    sanitizeCardAssetUri(options.logoDataUrl) ||
    sanitizeCardAssetUri(options.schoolLogoUrl) ||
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
              tenantInitials,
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
        const cutLinesHtml = `
          <div class="duplex-cut-v" aria-hidden="true"></div>
          <div class="duplex-cut-h" style="top:calc(1 * ${CARD_DIMENSIONS_MM.height}mm + 5mm);" aria-hidden="true"></div>
          <div class="duplex-cut-h" style="top:calc(2 * ${CARD_DIMENSIONS_MM.height}mm + 15mm);" aria-hidden="true"></div>
          <div class="duplex-cut-h" style="top:calc(3 * ${CARD_DIMENSIONS_MM.height}mm + 25mm);" aria-hidden="true"></div>
        `;
        bodyHtml = `<div class="cards-grid-wrap">${cutLinesHtml}<div class="cards-grid">${cardsHtml}</div></div>`;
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
              ? renderCardBackHtml(rightOrig, tenantInitials, 'id-card-duplex')
              : '<div class="id-card-spacer" aria-hidden="true"></div>'
          );
          mirroredCells.push(
            leftOrig
              ? renderCardBackHtml(leftOrig, tenantInitials, 'id-card-duplex')
              : '<div class="id-card-spacer" aria-hidden="true"></div>'
          );
        }
        bodyHtml = `<div class="cards-grid-wrap"><div class="cards-grid">${mirroredCells.join('')}</div></div>`;
      }

      const duplexBadgeHtml =
        sheet.kind === 'duplex_front' || sheet.kind === 'duplex_back'
          ? '<span class="duplex-badge">Flip on Long Edge (2-Sided A4)</span>'
          : '';

      return `
        <section class="sheet">
          <div class="sheet-header">
            <div class="sheet-header-main">
              <span class="sheet-header-title"><strong>${escapeHtml(schoolName)}</strong> — ${layoutLabel}</span>
              ${duplexBadgeHtml}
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
  <title>${escapeHtml(schoolName)} — A4 Photo ID Cards</title>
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
      height: 6.5mm;
      min-height: 6.5mm;
      max-height: 6.5mm;
      overflow: hidden;
      flex-shrink: 0;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 3mm;
      border-bottom: 1.5px solid #cbd5e1;
      padding-bottom: 1.5mm;
      font-size: 9.5px;
      line-height: 1.2;
      color: #334155;
    }
    .sheet-header-main {
      display: flex;
      align-items: center;
      gap: 2mm;
      min-width: 0;
      flex: 1;
    }
    .sheet-header-title {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      min-width: 0;
    }
    .duplex-badge {
      display: inline-flex;
      align-items: center;
      flex-shrink: 0;
      padding: 0.3mm 1.8mm;
      border-radius: 999px;
      background: #eff6ff;
      color: #1d4ed8;
      border: 1px solid #bfdbfe;
      font-size: 7.5px;
      font-weight: 700;
      white-space: nowrap;
    }
    .sheet-meta {
      color: #64748b;
      flex-shrink: 0;
      white-space: nowrap;
    }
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
    .cards-grid-wrap {
      position: relative;
      width: calc(${CARD_DIMENSIONS_MM.width * 2 + 12}mm);
      margin: 0 auto;
    }
    .duplex-cut-v {
      position: absolute;
      left: 50%;
      top: -3mm;
      bottom: -3mm;
      border-left: 1px dashed #cbd5e1;
      pointer-events: none;
    }
    .duplex-cut-h {
      position: absolute;
      left: -4mm;
      right: -4mm;
      border-top: 1px dashed #cbd5e1;
      pointer-events: none;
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
      min-height: 11.8mm;
      padding: 1.2mm 2.8mm;
      color: #ffffff;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 2mm;
      flex-shrink: 0;
    }
    .header-brand {
      display: flex;
      align-items: center;
      gap: 2mm;
      min-width: 0;
      flex: 1;
    }
    .header-logo-badge {
      width: 8.8mm;
      height: 8.8mm;
      border-radius: 1.6mm;
      background: #ffffff;
      border: 1px solid rgba(255, 255, 255, 0.45);
      padding: 0.5mm;
      display: flex;
      align-items: center;
      justify-content: center;
      flex-shrink: 0;
      overflow: hidden;
    }
    .header-logo-img {
      width: 100%;
      height: 100%;
      object-fit: contain;
      display: block;
    }
    .header-logo-fallback {
      font-size: 6.5pt;
      font-weight: 900;
      letter-spacing: 0.02em;
    }
    .header-school {
      font-size: 7.4pt;
      font-weight: 900;
      line-height: 1.14;
      text-transform: uppercase;
      color: #ffffff;
      letter-spacing: -0.01em;
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
      word-break: break-word;
    }
    .role-badge {
      background: #ffffff;
      font-size: 5.8pt;
      font-weight: 800;
      letter-spacing: 0.05em;
      padding: 0.8mm 2mm;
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
      width: 16.5mm;
      height: 20.5mm;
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
      gap: 0.9mm;
    }
    .person-name {
      font-size: 9.6pt;
      font-weight: 800;
      line-height: 1.15;
      color: #0f172a;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .chip-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 1.1mm;
    }
    .reg-chip {
      display: inline-block;
      padding: 0.45mm 1.5mm;
      border-radius: 1mm;
      font-size: 6.6pt;
      font-weight: 800;
      letter-spacing: 0.02em;
      max-width: 100%;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .class-chip {
      display: inline-block;
      padding: 0.45mm 1.5mm;
      border-radius: 1mm;
      background: #f1f5f9;
      border: 0.6px solid #cbd5e1;
      color: #334155;
      font-size: 6.3pt;
      font-weight: 700;
      max-width: 100%;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .meta-row {
      display: flex;
      flex-direction: column;
      line-height: 1.12;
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
    .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
    .card-footer {
      height: 7.2mm;
      padding: 0 2.8mm;
      border-top: 1px solid #cbd5e1;
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 2mm;
      flex-shrink: 0;
    }
    .footer-validity {
      font-size: 6.5pt;
      font-weight: 800;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      min-width: 0;
    }
    .footer-tag {
      font-size: 6.1pt;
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
      height: 6mm;
      min-height: 6mm;
      overflow: hidden;
      flex-shrink: 0;
      border-top: 1px solid #cbd5e1;
      padding-top: 1.8mm;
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
    (function () {
      var printed = false;
      function triggerPrint() {
        if (printed) return;
        printed = true;
        window.print();
      }
      var fontsReady = (document.fonts && document.fonts.ready)
        ? document.fonts.ready.catch(function () {})
        : Promise.resolve();
      var imgs = Array.prototype.slice.call(document.images || []);
      var imgsReady = Promise.all(imgs.map(function (img) {
        if (img.complete) return Promise.resolve();
        return new Promise(function (resolve) {
          img.addEventListener('load', resolve, { once: true });
          img.addEventListener('error', resolve, { once: true });
        });
      }));
      var safetyTimer = setTimeout(triggerPrint, 2500);
      Promise.all([fontsReady, imgsReady]).then(function () {
        clearTimeout(safetyTimer);
        setTimeout(triggerPrint, 120);
      });
    })();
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

async function tryDownloadIdCardsViaPythonChunks(
  cards: IdCardData[],
  options: IdCardPrintOptions,
  filename: string
): Promise<boolean> {
  if (cards.length === 0) return false;
  const safeName = sanitizePdfFilename(filename);
  const chunks = chunkCardsForPdf(cards, MAX_PYTHON_ID_CARDS_BATCH);
  if (chunks.length === 0) return false;

  if (chunks.length === 1) {
    const payload = buildIdCardsPayload(chunks[0], options);
    const blob = await fetchPythonA4PdfBlobOnly('id-cards', payload);
    if (!blob) return false;
    return triggerPdfBlobDownload(blob, safeName);
  }

  const baseName = safeName.replace(/\.pdf$/i, '');
  const firstPayload = buildIdCardsPayload(chunks[0], {
    ...options,
    filename: `${baseName}_part1.pdf`,
  });
  const firstBlob = await fetchPythonA4PdfBlobOnly('id-cards', firstPayload);
  if (!firstBlob) return false;

  if (!triggerPdfBlobDownload(firstBlob, `${baseName}_part1.pdf`)) {
    return false;
  }

  for (let i = 1; i < chunks.length; i += 1) {
    const partName = `${baseName}_part${i + 1}.pdf`;
    const partPayload = buildIdCardsPayload(chunks[i], {
      ...options,
      filename: partName,
    });
    const partBlob = await fetchPythonA4PdfBlobOnly('id-cards', partPayload);
    if (partBlob) {
      triggerPdfBlobDownload(partBlob, partName);
    }
  }
  return true;
}

/**
 * Generates and downloads Portrait A4 Photo ID Cards (both-sided CR80)
 * via Python when online, or via the built-in client-side A4 PDF engine when offline.
 * Resolves image assets once and cleanly chunks Python requests exceeding 250 cards.
 */
export async function downloadSmartIdCardsPdf(
  users: User[],
  classes: Class[],
  options: IdCardPrintOptions = {}
): Promise<SmartPdfResult> {
  const filename = sanitizePdfFilename(options.filename || 'bls-id-cards-a4.pdf');
  if (!users || users.length === 0) {
    return { ok: false, mode: 'failed', filename };
  }
  const initialCards = mapUsersToIdCards(users, classes, options.validityLabel);
  if (initialCards.length === 0) {
    return { ok: false, mode: 'failed', filename };
  }

  const resolved = options.assetsResolved
    ? { cards: initialCards, logoDataUrl: options.logoDataUrl }
    : await resolveIdCardAssetsAsync(initialCards, options);
  const resolvedOptions: IdCardPrintOptions = {
    ...options,
    assetsResolved: true,
    logoDataUrl: resolved.logoDataUrl ?? options.logoDataUrl,
  };

  const pythonOk = await tryDownloadIdCardsViaPythonChunks(
    resolved.cards,
    resolvedOptions,
    filename
  );
  if (pythonOk) {
    return { ok: true, mode: 'python_pdf', filename };
  }

  try {
    const payload = buildIdCardsPayload(resolved.cards, resolvedOptions);
    const pdfBytes = generateClientA4IdCardsPdfBytes(payload);
    if (pdfBytes && pdfBytes.byteLength > 0 && triggerPdfBlobDownload(pdfBytes, filename)) {
      return { ok: true, mode: 'client_pdf', filename };
    }
  } catch {
    // fall through to failed
  }

  return { ok: false, mode: 'failed', filename };
}

/**
 * Generates Portrait A4 Photo ID Cards via the local Python PDF engine
 * (`fetchPythonA4PdfBlobOnly`, with 800ms `/health` probe), falling back to the
 * built-in client-side A4 PDF engine and then safe HTML Print Preview.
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
  if (initialCards.length === 0) {
    return { ok: false, mode: 'empty', count: 0 };
  }

  const resolved = options.assetsResolved
    ? { cards: initialCards, logoDataUrl: options.logoDataUrl }
    : await resolveIdCardAssetsAsync(initialCards, options);
  const resolvedOptions: IdCardPrintOptions = {
    ...options,
    assetsResolved: true,
    logoDataUrl: resolved.logoDataUrl ?? options.logoDataUrl,
  };
  const filename = sanitizePdfFilename(options.filename || 'bls-id-cards-a4.pdf');

  const downloaded = await tryDownloadIdCardsViaPythonChunks(
    resolved.cards,
    resolvedOptions,
    filename
  );
  if (downloaded) {
    return { ok: true, mode: 'python_pdf', count: resolved.cards.length };
  }

  try {
    const payload = buildIdCardsPayload(resolved.cards, resolvedOptions);
    const pdfBytes = generateClientA4IdCardsPdfBytes(payload);
    if (pdfBytes && pdfBytes.byteLength > 0 && triggerPdfBlobDownload(pdfBytes, filename)) {
      return { ok: true, mode: 'client_pdf', count: resolved.cards.length };
    }
  } catch {
    // Fall back to HTML Print Preview below
  }

  if (typeof window === 'undefined') {
    return { ok: false, mode: 'popup_blocked', count: resolved.cards.length };
  }

  const html = buildIdCardPrintHtml(resolved.cards, resolvedOptions);
  const fallbackHtmlName = filename.replace(/\.pdf$/i, '.html');
  const printResult = printHtmlContentSafely(html, {
    title: `${(options.schoolName || '').trim() || DEFAULT_SCHOOL_NAME} — A4 Photo ID Cards`,
    downloadFallbackFilename: fallbackHtmlName,
  });

  if (!printResult.ok) {
    return { ok: false, mode: 'popup_blocked', count: resolved.cards.length };
  }

  return { ok: true, mode: 'print_preview', count: resolved.cards.length };
}
