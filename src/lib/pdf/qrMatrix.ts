import QRCode from 'qrcode';

/**
 * Synchronous ISO-18004 QR Code boolean matrix generator (`true` = dark module).
 * Encodes the exact input string (e.g., `student.regNo`) using Error Correction Level 'M'.
 */
export function getQrBooleanMatrix(text: string): boolean[][] {
  const safeValue = String(text ?? '').trim() || 'BLS';
  const qr = QRCode.create(safeValue, { errorCorrectionLevel: 'M' });
  const size = qr.modules.size;
  const matrix: boolean[][] = [];

  for (let row = 0; row < size; row += 1) {
    const rowBits: boolean[] = [];
    for (let col = 0; col < size; col += 1) {
      rowBits.push(Boolean(qr.modules.get(row, col)));
    }
    matrix.push(rowBits);
  }

  return matrix;
}

function sanitizeSvgAttr(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/**
 * Renders a genuinely scannable ISO-18004 QR Code as a crisp SVG with a 4-module quiet zone.
 */
export function buildRealQrSvg(
  text: string,
  darkHex = '#0F172A',
  sizePx = 56,
  quiet = 4,
  bgColor = '#FFFFFF'
): string {
  const matrix = getQrBooleanMatrix(text);
  const n = matrix.length;
  const safeQuiet = Number.isFinite(quiet) ? Math.max(0, Math.min(12, Math.round(quiet))) : 4;
  const total = n + safeQuiet * 2;
  const safeFg = /^#[0-9a-fA-F]{3,8}$/.test(darkHex.trim()) ? darkHex.trim() : '#0F172A';
  const safeBg = /^#[0-9a-fA-F]{3,8}$/.test(bgColor.trim()) ? bgColor.trim() : '#FFFFFF';
  const safeSize = Math.max(24, Math.round(sizePx));

  const pathParts: string[] = [];
  for (let r = 0; r < n; r += 1) {
    const row = matrix[r];
    for (let c = 0; c < n; c += 1) {
      if (row[c]) {
        pathParts.push(`M${c + safeQuiet} ${r + safeQuiet}h1v1h-1z`);
      }
    }
  }

  const labelText = sanitizeSvgAttr(String(text ?? '').trim() || 'BLS');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${safeSize}" height="${safeSize}" shape-rendering="crispEdges" style="image-rendering: pixelated; display: block;" role="img" aria-label="QR Code for ${labelText}"><rect width="${total}" height="${total}" fill="${safeBg}"/><path d="${pathParts.join('')}" fill="${safeFg}"/></svg>`;
}
