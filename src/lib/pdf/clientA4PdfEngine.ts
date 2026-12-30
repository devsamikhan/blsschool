import { convertNumberToWords } from '@/lib/financeEngine';
import { formatPkPhone } from '@/lib/phoneUtils';
import { cleanFatherName } from '@/lib/studentIdentity';
import { getQrBooleanMatrix } from '@/lib/pdf/qrMatrix';
import {
  CARD_DIMENSIONS_MM,
  CardPrintLayoutMode,
  DEFAULT_CARD_VALIDITY_LABEL,
  DEFAULT_CLASS_FALLBACK,
  DEFAULT_SCHOOL_NAME,
  DEFAULT_SCHOOL_SUBTITLE,
  MM_TO_PT,
  getCardInitials,
  getTenantInitials,
  resolveCanonicalCardRegNo,
  resolveCardPrintLayoutMode,
  resolveCardRoleTheme,
} from '@/lib/pdf/idCardSpec';

export type PdfFontId = 'F1' | 'F2' | 'F3' | 'F4';

export interface PdfEmbeddedImage {
  key: string;
  width: number;
  height: number;
  colorSpace: 'DeviceRGB' | 'DeviceGray' | 'DeviceCMYK';
  bitsPerComponent: number;
  filter?: 'DCTDecode';
  data: Uint8Array;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const MAX_EMBEDDED_IMAGE_PIXELS = 4_000_000;
const MAX_BASE64_IMAGE_LENGTH = 5_000_000;
const MAX_ZLIB_INFLATE_ITERATIONS = 16_000_000;

const LEN_BASE = [
  3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
  35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258,
];
const LEN_EXTRA = [
  0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2,
  3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0,
];
const DIST_BASE = [
  1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193,
  257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577,
];
const DIST_EXTRA = [
  0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6,
  7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13,
];
const CL_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

interface HuffmanTable {
  maxBits: number;
  counts: Int32Array;
  symbols: Int32Array;
}

function buildHuffmanTable(lengths: number[]): HuffmanTable | null {
  let maxBits = 0;
  for (let i = 0; i < lengths.length; i += 1) {
    if (lengths[i] > maxBits) maxBits = lengths[i];
  }
  if (maxBits === 0) {
    return { maxBits: 0, counts: new Int32Array(1), symbols: new Int32Array(0) };
  }
  const counts = new Int32Array(maxBits + 1);
  for (let i = 0; i < lengths.length; i += 1) {
    if (lengths[i] > 0) counts[lengths[i]] += 1;
  }
  const offsets = new Int32Array(maxBits + 1);
  let total = 0;
  for (let b = 1; b <= maxBits; b += 1) {
    offsets[b] = total;
    total += counts[b];
  }
  const symbols = new Int32Array(total);
  for (let i = 0; i < lengths.length; i += 1) {
    const len = lengths[i];
    if (len > 0) {
      symbols[offsets[len]] = i;
      offsets[len] += 1;
    }
  }
  return { maxBits, counts, symbols };
}

function inflateZlibSync(zlibData: Uint8Array, expectedSize: number): Uint8Array | null {
  if (zlibData.length < 6) return null;
  const cmf = zlibData[0];
  const flg = zlibData[1];
  if ((cmf & 0x0f) !== 8 || ((cmf << 8) | flg) % 31 !== 0 || (flg & 0x20) !== 0) {
    return null;
  }

  let bytePos = 2;
  let bitBuf = 0;
  let bitCount = 0;

  const ensureBits = (n: number): boolean => {
    while (bitCount < n) {
      if (bytePos >= zlibData.length) return false;
      bitBuf |= zlibData[bytePos] << bitCount;
      bytePos += 1;
      bitCount += 8;
    }
    return true;
  };

  const readBits = (n: number): number => {
    if (n === 0) return 0;
    if (!ensureBits(n)) return -1;
    const val = bitBuf & ((1 << n) - 1);
    bitBuf >>>= n;
    bitCount -= n;
    return val;
  };

  const decodeSym = (table: HuffmanTable): number => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len <= table.maxBits; len += 1) {
      if (!ensureBits(1)) return -1;
      code |= bitBuf & 1;
      bitBuf >>>= 1;
      bitCount -= 1;
      const count = table.counts[len];
      if (code - count < first) {
        return table.symbols[index + (code - first)];
      }
      index += count;
      first += count;
      first <<= 1;
      code <<= 1;
    }
    return -1;
  };

  const out = new Uint8Array(expectedSize);
  let outPos = 0;
  let bfinal = 0;
  let inflateIterations = 0;

  const fixedLitLengths = new Array<number>(288);
  for (let i = 0; i <= 143; i += 1) fixedLitLengths[i] = 8;
  for (let i = 144; i <= 255; i += 1) fixedLitLengths[i] = 9;
  for (let i = 256; i <= 279; i += 1) fixedLitLengths[i] = 7;
  for (let i = 280; i <= 287; i += 1) fixedLitLengths[i] = 8;
  const fixedDistLengths = new Array<number>(32).fill(5);
  const fixedLitTable = buildHuffmanTable(fixedLitLengths);
  const fixedDistTable = buildHuffmanTable(fixedDistLengths);
  if (!fixedLitTable || !fixedDistTable) return null;

  while (bfinal === 0) {
    inflateIterations += 1;
    if (inflateIterations > MAX_ZLIB_INFLATE_ITERATIONS) return null;
    bfinal = readBits(1);
    const btype = readBits(2);
    if (bfinal < 0 || btype < 0 || btype === 3) return null;

    if (btype === 0) {
      bitBuf = 0;
      bitCount = 0;
      if (bytePos + 4 > zlibData.length) return null;
      const len = zlibData[bytePos] | (zlibData[bytePos + 1] << 8);
      const nlen = zlibData[bytePos + 2] | (zlibData[bytePos + 3] << 8);
      bytePos += 4;
      if ((len ^ 0xffff) !== nlen || bytePos + len > zlibData.length || outPos + len > out.length) {
        return null;
      }
      out.set(zlibData.subarray(bytePos, bytePos + len), outPos);
      bytePos += len;
      outPos += len;
      continue;
    }

    let litTable: HuffmanTable | null = fixedLitTable;
    let distTable: HuffmanTable | null = fixedDistTable;

    if (btype === 2) {
      const hlit = readBits(5) + 257;
      const hdist = readBits(5) + 1;
      const hclen = readBits(4) + 4;
      if (hlit < 257 || hdist < 1 || hclen < 4) return null;

      const clLengths = new Array<number>(19).fill(0);
      for (let i = 0; i < hclen; i += 1) {
        const v = readBits(3);
        if (v < 0) return null;
        clLengths[CL_ORDER[i]] = v;
      }
      const clTable = buildHuffmanTable(clLengths);
      if (!clTable) return null;

      const totalLens = hlit + hdist;
      const combined: number[] = [];
      while (combined.length < totalLens) {
        const sym = decodeSym(clTable);
        if (sym < 0) return null;
        if (sym < 16) {
          combined.push(sym);
        } else {
          let repeat = 0;
          let fill = 0;
          if (sym === 16) {
            if (combined.length === 0) return null;
            fill = combined[combined.length - 1];
            const ex = readBits(2);
            if (ex < 0) return null;
            repeat = 3 + ex;
          } else if (sym === 17) {
            const ex = readBits(3);
            if (ex < 0) return null;
            repeat = 3 + ex;
          } else {
            const ex = readBits(7);
            if (ex < 0) return null;
            repeat = 11 + ex;
          }
          for (let r = 0; r < repeat && combined.length < totalLens; r += 1) {
            combined.push(fill);
          }
        }
      }
      litTable = buildHuffmanTable(combined.slice(0, hlit));
      distTable = buildHuffmanTable(combined.slice(hlit));
      if (!litTable || !distTable) return null;
    }

    while (true) {
      inflateIterations += 1;
      if (inflateIterations > MAX_ZLIB_INFLATE_ITERATIONS) return null;
      const sym = decodeSym(litTable);
      if (sym < 0) return null;
      if (sym < 256) {
        if (outPos >= out.length) return null;
        out[outPos] = sym;
        outPos += 1;
      } else if (sym === 256) {
        break;
      } else {
        const lenIdx = sym - 257;
        if (lenIdx < 0 || lenIdx >= LEN_BASE.length) return null;
        const extraLen = readBits(LEN_EXTRA[lenIdx]);
        if (extraLen < 0) return null;
        const matchLen = LEN_BASE[lenIdx] + extraLen;

        const distSym = decodeSym(distTable);
        if (distSym < 0 || distSym >= DIST_BASE.length) return null;
        const extraDist = readBits(DIST_EXTRA[distSym]);
        if (extraDist < 0) return null;
        const matchDist = DIST_BASE[distSym] + extraDist;

        if (matchDist <= 0 || matchDist > outPos || outPos + matchLen > out.length) {
          return null;
        }
        for (let k = 0; k < matchLen; k += 1) {
          out[outPos] = out[outPos - matchDist];
          outPos += 1;
        }
      }
    }
  }

  return outPos === expectedSize ? out : null;
}

function decodeBase64Bytes(b64: string): Uint8Array | null {
  try {
    const clean = b64.replace(/\s+/g, '');
    if (!clean) return null;
    if (typeof atob === 'function') {
      const bin = atob(clean);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i += 1) {
        bytes[i] = bin.charCodeAt(i);
      }
      return bytes;
    }
    if (typeof Buffer !== 'undefined') {
      return new Uint8Array(Buffer.from(clean, 'base64'));
    }
    return null;
  } catch {
    return null;
  }
}

function parseJpegImageSpec(key: string, bytes: Uint8Array): PdfEmbeddedImage | null {
  if (bytes.length < 12 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let pos = 2;
  while (pos < bytes.length - 1) {
    if (bytes[pos] !== 0xff) {
      pos += 1;
      continue;
    }
    while (pos < bytes.length && bytes[pos] === 0xff) pos += 1;
    if (pos >= bytes.length) break;
    const marker = bytes[pos];
    pos += 1;
    if (marker === 0xd9 || marker === 0xda) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (pos + 2 > bytes.length) return null;
    const segLen = (bytes[pos] << 8) | bytes[pos + 1];
    if (segLen < 2 || pos + segLen > bytes.length) return null;
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof && segLen >= 8) {
      const bitsPerComponent = bytes[pos + 2] || 8;
      const height = (bytes[pos + 3] << 8) | bytes[pos + 4];
      const width = (bytes[pos + 5] << 8) | bytes[pos + 6];
      const components = bytes[pos + 7];
      if (
        width > 0 &&
        height > 0 &&
        width * height <= MAX_EMBEDDED_IMAGE_PIXELS &&
        (components === 1 || components === 3 || components === 4)
      ) {
        return {
          key,
          width,
          height,
          colorSpace:
            components === 1 ? 'DeviceGray' : components === 4 ? 'DeviceCMYK' : 'DeviceRGB',
          bitsPerComponent,
          filter: 'DCTDecode',
          data: bytes,
        };
      }
      return null;
    }
    pos += segLen;
  }
  return null;
}

function readU32Be(bytes: Uint8Array, offset: number): number {
  return (
    ((bytes[offset] << 24) >>> 0) +
    (bytes[offset + 1] << 16) +
    (bytes[offset + 2] << 8) +
    bytes[offset + 3]
  );
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function parsePngImageSpec(key: string, bytes: Uint8Array): PdfEmbeddedImage | null {
  if (bytes.length < 33) return null;
  for (let i = 0; i < PNG_SIGNATURE.length; i += 1) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return null;
  }

  let pos = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  let palette: Uint8Array | null = null;
  let trns: Uint8Array | null = null;
  const idatChunks: Uint8Array[] = [];

  while (pos + 12 <= bytes.length) {
    const length = readU32Be(bytes, pos);
    const type = String.fromCharCode(
      bytes[pos + 4],
      bytes[pos + 5],
      bytes[pos + 6],
      bytes[pos + 7]
    );
    const dataStart = pos + 8;
    const dataEnd = dataStart + length;
    if (dataEnd + 4 > bytes.length) return null;

    if (type === 'IHDR') {
      if (length < 13) return null;
      width = readU32Be(bytes, dataStart);
      height = readU32Be(bytes, dataStart + 4);
      bitDepth = bytes[dataStart + 8];
      colorType = bytes[dataStart + 9];
      const compression = bytes[dataStart + 10];
      const filterMethod = bytes[dataStart + 11];
      const interlace = bytes[dataStart + 12];
      if (
        width <= 0 ||
        height <= 0 ||
        width * height > MAX_EMBEDDED_IMAGE_PIXELS ||
        bitDepth !== 8 ||
        compression !== 0 ||
        filterMethod !== 0 ||
        interlace !== 0
      ) {
        return null;
      }
    } else if (type === 'PLTE') {
      palette = bytes.subarray(dataStart, dataEnd);
    } else if (type === 'tRNS') {
      trns = bytes.subarray(dataStart, dataEnd);
    } else if (type === 'IDAT') {
      idatChunks.push(bytes.subarray(dataStart, dataEnd));
    } else if (type === 'IEND') {
      break;
    }
    pos = dataEnd + 4;
  }

  if (!width || !height || idatChunks.length === 0) return null;
  const channels =
    colorType === 0
      ? 1
      : colorType === 2
        ? 3
        : colorType === 3
          ? 1
          : colorType === 4
            ? 2
            : colorType === 6
              ? 4
              : 0;
  if (channels === 0) return null;
  if (colorType === 3 && !palette) return null;

  const totalIdatLen = idatChunks.reduce((sum, c) => sum + c.length, 0);
  const compressed = new Uint8Array(totalIdatLen);
  let offset = 0;
  for (const chunk of idatChunks) {
    compressed.set(chunk, offset);
    offset += chunk.length;
  }

  const stride = width * channels;
  const raw = inflateZlibSync(compressed, height * (1 + stride));
  if (!raw) return null;

  const unfiltered = new Uint8Array(height * stride);
  for (let y = 0; y < height; y += 1) {
    const rowInStart = y * (1 + stride);
    const filterType = raw[rowInStart];
    const rowOutStart = y * stride;
    const prevRowOutStart = (y - 1) * stride;

    for (let x = 0; x < stride; x += 1) {
      const val = raw[rowInStart + 1 + x];
      const a = x >= channels ? unfiltered[rowOutStart + x - channels] : 0;
      const b = y > 0 ? unfiltered[prevRowOutStart + x] : 0;
      const c = y > 0 && x >= channels ? unfiltered[prevRowOutStart + x - channels] : 0;

      let recon = val;
      if (filterType === 1) recon = (val + a) & 0xff;
      else if (filterType === 2) recon = (val + b) & 0xff;
      else if (filterType === 3) recon = (val + ((a + b) >> 1)) & 0xff;
      else if (filterType === 4) recon = (val + paethPredictor(a, b, c)) & 0xff;
      else if (filterType !== 0) return null;

      unfiltered[rowOutStart + x] = recon;
    }
  }

  const rgb = new Uint8Array(width * height * 3);
  const blendWhite = (fg: number, alpha: number) =>
    Math.round((fg * alpha + 255 * (255 - alpha)) / 255);

  for (let p = 0; p < width * height; p += 1) {
    const dst = p * 3;
    const src = p * channels;
    if (colorType === 0) {
      const g = unfiltered[src];
      rgb[dst] = g;
      rgb[dst + 1] = g;
      rgb[dst + 2] = g;
    } else if (colorType === 2) {
      rgb[dst] = unfiltered[src];
      rgb[dst + 1] = unfiltered[src + 1];
      rgb[dst + 2] = unfiltered[src + 2];
    } else if (colorType === 3 && palette) {
      const idx = unfiltered[src];
      const pIdx = idx * 3;
      const r = pIdx + 2 < palette.length ? palette[pIdx] : 255;
      const g = pIdx + 2 < palette.length ? palette[pIdx + 1] : 255;
      const b = pIdx + 2 < palette.length ? palette[pIdx + 2] : 255;
      const alpha = trns && idx < trns.length ? trns[idx] : 255;
      rgb[dst] = blendWhite(r, alpha);
      rgb[dst + 1] = blendWhite(g, alpha);
      rgb[dst + 2] = blendWhite(b, alpha);
    } else if (colorType === 4) {
      const g = blendWhite(unfiltered[src], unfiltered[src + 1]);
      rgb[dst] = g;
      rgb[dst + 1] = g;
      rgb[dst + 2] = g;
    } else if (colorType === 6) {
      const alpha = unfiltered[src + 3];
      rgb[dst] = blendWhite(unfiltered[src], alpha);
      rgb[dst + 1] = blendWhite(unfiltered[src + 1], alpha);
      rgb[dst + 2] = blendWhite(unfiltered[src + 2], alpha);
    }
  }

  return {
    key,
    width,
    height,
    colorSpace: 'DeviceRGB',
    bitsPerComponent: 8,
    data: rgb,
  };
}

function decodeDataUrlToPdfImage(rawUrl: unknown): PdfEmbeddedImage | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.length > MAX_BASE64_IMAGE_LENGTH) return null;
  const match = /^data:image\/(jpeg|jpg|png);base64,([A-Za-z0-9+/=\s]+)$/i.exec(trimmed);
  if (!match) return null;
  const mime = match[1].toLowerCase();
  const bytes = decodeBase64Bytes(match[2]);
  if (!bytes || bytes.length === 0) return null;
  if (mime === 'png') {
    return parsePngImageSpec(trimmed, bytes);
  }
  return parseJpegImageSpec(trimmed, bytes);
}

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

const TWO_PART_A5_COPIES: ChallanCopyTheme[] = [
  { label: 'SCHOOL COPY (A5)', accent: GREEN_DARK, soft: GREEN_SOFT },
  { label: 'STUDENT / PARENT COPY (A5)', accent: RED_DARK, soft: RED_SOFT },
];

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
  readonly images: Array<{ name: string; spec: PdfEmbeddedImage }> = [];
  private imageNameByKey = new Map<string, string>();

  constructor(size: PdfPageSize) {
    this.width = size.width;
    this.height = size.height;
  }

  private toPdfY(yTop: number): number {
    return this.height - yTop;
  }

  private buildRoundedRectPathOps(
    x: number,
    yBottom: number,
    w: number,
    h: number,
    radius: number
  ): string {
    const r = Math.max(0, Math.min(radius, w / 2, h / 2));
    if (r <= 0.01) {
      return `${x.toFixed(2)} ${yBottom.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re`;
    }
    const k = 0.55228475;
    const rk = r * k;
    const x0 = x;
    const x1 = x + w;
    const y0 = yBottom;
    const y1 = yBottom + h;
    return [
      `${(x0 + r).toFixed(2)} ${y0.toFixed(2)} m`,
      `${(x1 - r).toFixed(2)} ${y0.toFixed(2)} l`,
      `${(x1 - r + rk).toFixed(2)} ${y0.toFixed(2)} ${x1.toFixed(2)} ${(y0 + r - rk).toFixed(2)} ${x1.toFixed(2)} ${(y0 + r).toFixed(2)} c`,
      `${x1.toFixed(2)} ${(y1 - r).toFixed(2)} l`,
      `${x1.toFixed(2)} ${(y1 - r + rk).toFixed(2)} ${(x1 - r + rk).toFixed(2)} ${y1.toFixed(2)} ${(x1 - r).toFixed(2)} ${y1.toFixed(2)} c`,
      `${(x0 + r).toFixed(2)} ${y1.toFixed(2)} l`,
      `${(x0 + r - rk).toFixed(2)} ${y1.toFixed(2)} ${x0.toFixed(2)} ${(y1 - r + rk).toFixed(2)} ${x0.toFixed(2)} ${(y1 - r).toFixed(2)} c`,
      `${x0.toFixed(2)} ${(y0 + r).toFixed(2)} l`,
      `${x0.toFixed(2)} ${(y0 + r - rk).toFixed(2)} ${(x0 + r - rk).toFixed(2)} ${y0.toFixed(2)} ${(x0 + r).toFixed(2)} ${y0.toFixed(2)} c`,
      'h',
    ].join(' ');
  }

  withClippedRoundedRect(
    x: number,
    yTop: number,
    w: number,
    h: number,
    radius: number,
    drawFn: () => void
  ): void {
    const yBottom = this.height - yTop - h;
    const path = this.buildRoundedRectPathOps(x, yBottom, w, h, radius);
    this.ops.push(`q ${path} W n`);
    drawFn();
    this.ops.push('Q');
  }

  drawImage(
    spec: PdfEmbeddedImage,
    x: number,
    yTop: number,
    w: number,
    h: number,
    opts: { cover?: boolean; contain?: boolean; radius?: number } = {}
  ): void {
    let name = this.imageNameByKey.get(spec.key);
    if (!name) {
      name = `Im${this.images.length + 1}`;
      this.imageNameByKey.set(spec.key, name);
      this.images.push({ name, spec });
    }

    const boxBottom = this.height - yTop - h;
    let drawW = w;
    let drawH = h;
    let drawX = x;
    let drawBottom = boxBottom;

    if (spec.width > 0 && spec.height > 0 && w > 0 && h > 0) {
      const boxRatio = w / h;
      const imgRatio = spec.width / spec.height;
      if (opts.cover) {
        if (imgRatio > boxRatio) {
          drawH = h;
          drawW = h * imgRatio;
          drawX = x - (drawW - w) / 2;
        } else {
          drawW = w;
          drawH = w / imgRatio;
          drawBottom = boxBottom - (drawH - h) / 2;
        }
      } else if (opts.contain) {
        if (imgRatio > boxRatio) {
          drawW = w;
          drawH = w / imgRatio;
          drawBottom = boxBottom + (h - drawH) / 2;
        } else {
          drawH = h;
          drawW = h * imgRatio;
          drawX = x + (w - drawW) / 2;
        }
      }
    }

    const clipPath =
      opts.radius && opts.radius > 0
        ? this.buildRoundedRectPathOps(x, boxBottom, w, h, opts.radius)
        : `${x.toFixed(2)} ${boxBottom.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re`;

    this.ops.push(
      `q ${clipPath} W n ${drawW.toFixed(2)} 0 0 ${drawH.toFixed(2)} ${drawX.toFixed(2)} ${drawBottom.toFixed(2)} cm /${name} Do Q`
    );
  }

  drawRoundedRect(
    x: number,
    yTop: number,
    w: number,
    h: number,
    opts: { radius?: number; fillHex?: string; strokeHex?: string; lineWidth?: number; dash?: string } = {}
  ): void {
    const r = opts.radius ?? 0;
    if (r <= 0.01) {
      this.drawRect(x, yTop, w, h, opts);
      return;
    }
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
    parts.push(this.buildRoundedRectPathOps(x, yBottom, w, h, r));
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

  drawDiagonalWatermark(
    text: string,
    cx: number,
    cyTop: number,
    opts: { font?: PdfFontId; size?: number; colorHex?: string; angleDeg?: number } = {}
  ): void {
    const clean = normalizeAsciiForPdf(text).trim();
    if (!clean) return;
    const font = opts.font ?? 'F2';
    const size = opts.size ?? 44;
    const angleRad = ((opts.angleDeg ?? 30) * Math.PI) / 180;
    const cos = Math.cos(angleRad);
    const sin = Math.sin(angleRad);
    const pdfCy = this.toPdfY(cyTop);
    const textW = estimateTextWidthPt(clean, size, font);
    const rgb = hexToRgb01(opts.colorHex ?? '#E2F4EC');
    this.ops.push(
      `q ${rgb} rg ${cos.toFixed(4)} ${sin.toFixed(4)} ${(-sin).toFixed(4)} ${cos.toFixed(4)} ${cx.toFixed(2)} ${pdfCy.toFixed(2)} cm BT /${font} ${size.toFixed(1)} Tf ${(-textW / 2).toFixed(2)} ${(-size * 0.34).toFixed(2)} Td (${escapePdfLiteral(clean)}) Tj ET Q`
    );
  }
}

function assemblePdfDocument(pages: PdfPageCanvas[]): Uint8Array {
  const safePages = pages.length > 0 ? pages : [new PdfPageCanvas(A4_PORTRAIT)];
  const encoder = new TextEncoder();

  // Deduplicate embedded images across pages and assign object IDs starting at 7
  const imageObjIdByKey = new Map<string, number>();
  const uniqueImages: PdfEmbeddedImage[] = [];
  for (const page of safePages) {
    for (const img of page.images) {
      if (!imageObjIdByKey.has(img.spec.key)) {
        imageObjIdByKey.set(img.spec.key, 7 + uniqueImages.length);
        uniqueImages.push(img.spec);
      }
    }
  }

  const firstPageObjId = 7 + uniqueImages.length;
  const pageObjectIds: number[] = safePages.map((_, idx) => firstPageObjId + idx * 2);

  type PdfObjChunk = Uint8Array[];
  const objectEntries: PdfObjChunk[] = [];
  const pushTextObj = (text: string) => {
    objectEntries.push([encoder.encode(`${text}\n`)]);
  };

  pushTextObj('1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj');
  pushTextObj(
    `2 0 obj << /Type /Pages /Kids [${pageObjectIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${safePages.length} >> endobj`
  );
  pushTextObj('3 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj');
  pushTextObj('4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >> endobj');
  pushTextObj('5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Oblique >> endobj');
  pushTextObj('6 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Courier >> endobj');

  uniqueImages.forEach((img, idx) => {
    const objId = 7 + idx;
    const filterPart = img.filter ? ` /Filter /${img.filter}` : '';
    const header = `${objId} 0 obj << /Type /XObject /Subtype /Image /Width ${img.width} /Height ${img.height} /ColorSpace /${img.colorSpace} /BitsPerComponent ${img.bitsPerComponent}${filterPart} /Length ${img.data.length} >>\nstream\n`;
    const footer = '\nendstream\nendobj\n';
    objectEntries.push([encoder.encode(header), img.data, encoder.encode(footer)]);
  });

  safePages.forEach((page, idx) => {
    const pageObjId = firstPageObjId + idx * 2;
    const contentObjId = pageObjId + 1;
    const stream = page.ops.join('\n');
    const xObjectDict =
      page.images.length > 0
        ? ` /XObject << ${page.images
            .map((img) => `/${img.name} ${imageObjIdByKey.get(img.spec.key)} 0 R`)
            .join(' ')} >>`
        : '';
    pushTextObj(
      `${pageObjId} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.width.toFixed(2)} ${page.height.toFixed(2)}] /Resources << /Font << /F1 3 0 R /F2 4 0 R /F3 5 0 R /F4 6 0 R >>${xObjectDict} >> /Contents ${contentObjId} 0 R >> endobj`
    );
    pushTextObj(
      `${contentObjId} 0 obj << /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj`
    );
  });

  const chunks: Uint8Array[] = [];
  const headerBytes = encoder.encode('%PDF-1.4\n');
  chunks.push(headerBytes);

  let byteCursor = headerBytes.length;
  const offsets: number[] = [0];

  for (const objParts of objectEntries) {
    offsets.push(byteCursor);
    for (const part of objParts) {
      chunks.push(part);
      byteCursor += part.length;
    }
  }

  const xrefStart = byteCursor;
  let xrefStr = `xref\n0 ${objectEntries.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objectEntries.length; i += 1) {
    xrefStr += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  xrefStr += `trailer << /Size ${objectEntries.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;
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

interface NormalizedChallanPaymentItem {
  date: string;
  method: string;
  receiptNo: string;
  amount: number;
}

interface NormalizedChallanEntry {
  schoolName: string;
  schoolPhone: string;
  logoImage: PdfEmbeddedImage | null;
  challanNo: string;
  issueDate: string;
  monthYear: string;
  dueLabel: string;
  status: string;
  studentName: string;
  fatherName: string;
  regNo: string;
  className: string;
  contact: string;
  grossMonthly: number;
  tuitionFee: number;
  discountPolicy: string;
  discountAmount: number;
  annualCharges: number;
  otherCharges: number;
  annualAndOther: number;
  arrearsAmount: number;
  unpaidMonths: string[];
  unpaidMonthsCount: number;
  prevArrearsAmount: number;
  prevUnpaidMonths: string[];
  combinedWithArrears: number;
  appliedLateFine: number;
  paidAmount: number;
  receivedAmount: number;
  balance: number;
  signedBalance: number;
  lateFine: number;
  totalPayable: number;
  totalWithinDue: number;
  totalAfterDue: number;
  daysOverdue: number;
  paidMethodLabel: string;
  paidDateLabel: string;
  statusNote: string;
  bankInfo: string;
  paymentHistory: NormalizedChallanPaymentItem[];
  printedBy: string;
  printedAt: string;
}

function pdfPaymentMethodBadge(rawMethod: unknown): string {
  const norm = safeStr(rawMethod, '').toLowerCase();
  if (!norm) return '';
  if (norm === 'cash') return 'CASH';
  if (norm === 'bank') return 'BANK DEPOSIT';
  if (norm === 'online') return 'ONLINE PAY';
  if (norm === 'cheque') return 'CHEQUE';
  return norm.toUpperCase();
}

function pdfStatusNote(statusLower: string, explicit?: unknown): string {
  const exp = safeStr(explicit, '');
  if (exp) return normalizeAsciiForPdf(exp);
  if (statusLower === 'paid') return 'Official payment proof - please keep this copy.';
  if (statusLower === 'overdue') return 'Please clear dues immediately at school office or bank.';
  if (statusLower === 'partial') return 'Please clear the remaining balance before the due date.';
  return 'Please deposit fees by the due date to avoid late fine.';
}

function pdfComputeDaysOverdue(dueDateRaw: unknown): number {
  const trimmed = safeStr(dueDateRaw, '');
  if (!trimmed) return 0;
  const ymd = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  const dueLocal = ymd
    ? new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]))
    : new Date(trimmed);
  if (Number.isNaN(dueLocal.getTime())) return 0;
  const dueDay = new Date(dueLocal.getFullYear(), dueLocal.getMonth(), dueLocal.getDate());
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const diffDays = Math.floor((today.getTime() - dueDay.getTime()) / 86_400_000);
  return diffDays > 0 ? diffDays : 0;
}

function pdfFormatShortDate(rawDate: unknown): string {
  const trimmed = safeStr(rawDate, '');
  if (!trimmed) return '';
  const ymd = /^(\d{4})-(\d{2})-(\d{2})/.exec(trimmed);
  const parsed = ymd
    ? new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]))
    : new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return trimmed.slice(0, 12);
  return parsed.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

function getPdfChallanStatusStyle(statusLower: string): {
  pillBg: string;
  noteColor: string;
  wmText: string;
  wmHex: string;
} {
  if (statusLower === 'paid') {
    return { pillBg: '#047857', noteColor: '#047857', wmText: 'PAID', wmHex: '#E5F5EE' };
  }
  if (statusLower === 'overdue') {
    return { pillBg: '#BE123C', noteColor: '#BE123C', wmText: 'OVERDUE', wmHex: '#FCE6EB' };
  }
  if (statusLower === 'partial') {
    return { pillBg: '#B45309', noteColor: '#B45309', wmText: 'PARTIAL', wmHex: '#FBF0DC' };
  }
  return { pillBg: SLATE_900, noteColor: SLATE_700, wmText: '', wmHex: '' };
}

function normalizePdfMonthList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((item) => safeStr(item, ''))
    .filter(Boolean);
}

function formatPdfUnpaidMonthsSummary(months: string[]): string {
  if (months.length === 0) return '';
  if (months.length <= 3) return months.join(', ');
  return `${months.slice(0, 2).join(', ')} +${months.length - 2} more`;
}

function pdfFormatDueDateLabel(rawDate: string): string {
  const ymd = /^(\d{4})-(\d{2})-(\d{2})/.exec(rawDate.trim());
  if (ymd) {
    const dt = new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]));
    if (!Number.isNaN(dt.getTime())) {
      return dt.toLocaleDateString('en-GB');
    }
  }
  return rawDate.slice(0, 16);
}

function normalizeChallanPaymentHistory(rawList: unknown): NormalizedChallanPaymentItem[] {
  if (!Array.isArray(rawList) || rawList.length === 0) return [];
  const seen = new Set<string>();
  const collected: Array<NormalizedChallanPaymentItem & { ts: number; order: number }> = [];
  let order = 0;

  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const amount = safeNum(rec.amount, 0);
    const dateRaw = safeStr(rec.date, '');
    const receiptNo = safeStr(rec.receiptNo, 'REC');
    const idStr = safeStr(rec.id, '');
    const method = safeStr(rec.method, 'CASH').toUpperCase();
    const dedupeKey = `${idStr}|${receiptNo}|${dateRaw}|${Math.round(amount * 100) / 100}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    let displayDate = '-';
    let ts = 0;
    if (dateRaw) {
      const parsed = Date.parse(dateRaw);
      if (Number.isFinite(parsed)) {
        ts = parsed;
        displayDate = new Date(parsed).toLocaleDateString('en-GB');
      } else {
        displayDate = dateRaw.slice(0, 10);
      }
    }
    collected.push({ date: displayDate, method, receiptNo, amount, ts, order });
    order += 1;
  }

  collected.sort((a, b) => {
    if (b.ts !== a.ts) return b.ts - a.ts;
    return b.order - a.order;
  });

  return collected.slice(0, 5).map(({ date, method, receiptNo, amount }) => ({
    date,
    method,
    receiptNo,
    amount,
  }));
}

function normalizeChallanEntry(
  raw: Record<string, unknown>,
  parentPayload: Record<string, unknown>
): NormalizedChallanEntry {
  const schoolName = safeStr(raw.schoolName || parentPayload.schoolName, 'BLS School System');
  const rawSchoolPhone = safeStr(
    raw.schoolPhone || parentPayload.schoolPhone || raw.helpline || parentPayload.helpline,
    ''
  );
  const schoolPhone = rawSchoolPhone ? normalizePhoneDisplay(rawSchoolPhone) : 'N/A';
  const logoImage =
    decodeDataUrlToPdfImage(raw.schoolLogoDataUrl) ||
    decodeDataUrlToPdfImage(raw.logoDataUrl) ||
    decodeDataUrlToPdfImage(parentPayload.schoolLogoDataUrl) ||
    decodeDataUrlToPdfImage(parentPayload.logoDataUrl);

  const regNo = safeStr(raw.regNo || raw.schoolId || raw.studentId, 'BLS-STU');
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
  const dueLabel = dueDateRaw && /^\d{4}-\d{2}-\d{2}/.test(dueDateRaw)
    ? pdfFormatDueDateLabel(dueDateRaw)
    : dueOrdinal
      ? `${dueOrdinal} ${monthYear}`
      : dueDateRaw
        ? pdfFormatDueDateLabel(dueDateRaw)
        : `08th ${monthYear}`;
  const status = safeStr(raw.status).toUpperCase();

  const grossMonthly = safeNum(raw.grossMonthly ?? raw.baseFee ?? raw.totalFee, 0);
  const discountAmount = Math.max(0, safeNum(raw.discountAmount ?? raw.concessionAmount, 0));
  const discountPolicy = safeStr(raw.discountPolicy ?? raw.concessionType, 'Discount');
  const netBase = Math.max(0, grossMonthly - discountAmount);

  const hasExplicitAnnual = raw.annualCharges !== undefined && raw.annualCharges !== null;
  const hasExplicitOther = raw.otherCharges !== undefined && raw.otherCharges !== null;
  let annualCharges = 0;
  let otherCharges = 0;
  if (hasExplicitAnnual || hasExplicitOther) {
    annualCharges = hasExplicitAnnual ? Math.max(0, safeNum(raw.annualCharges, 0)) : 0;
    otherCharges = hasExplicitOther ? Math.max(0, safeNum(raw.otherCharges, 0)) : 0;
  } else {
    otherCharges = Math.max(0, safeNum(raw.annualAndOther, 0));
  }
  const annualAndOther = annualCharges + otherCharges;

  const arrearsAmount = Math.max(0, safeNum(raw.arrearsAmount, 0));
  const unpaidMonths = normalizePdfMonthList(raw.unpaidMonths ?? raw.unpaid_months);
  const unpaidMonthsCount = Math.max(
    unpaidMonths.length,
    Math.floor(safeNum(raw.unpaidMonthsCount ?? raw.unpaid_months_count, 0))
  );
  const prevArrearsAmount = Math.max(
    0,
    safeNum(raw.prevArrearsAmount ?? raw.prev_arrears_amount, 0)
  );
  const prevUnpaidMonths = normalizePdfMonthList(
    raw.prevUnpaidMonths ?? raw.prev_unpaid_months
  );
  const appliedLateFine = Math.max(0, safeNum(raw.appliedLateFine, 0));
  const lateFine = Math.max(0, safeNum(raw.standardLateFine ?? raw.lateFine, 0));

  const tuitionFee =
    raw.tuitionFee !== undefined && raw.tuitionFee !== null
      ? Math.max(0, safeNum(raw.tuitionFee, 0))
      : netBase;

  const receivedAmount = Math.max(0, safeNum(raw.receivedAmount ?? raw.paid, 0));
  const computedTotal = tuitionFee + annualCharges + otherCharges + arrearsAmount + appliedLateFine;
  const totalPayable = safeNum(
    raw.totalPayable ?? raw.totalWithinDue ?? raw.totalFee ?? raw.primaryPayableAmount,
    computedTotal
  );
  const balance = Math.max(
    0,
    raw.balance !== undefined && raw.balance !== null
      ? safeNum(raw.balance, 0)
      : totalPayable - receivedAmount
  );
  const rawSignedBalance = raw.signedBalance;
  const signedBalance =
    rawSignedBalance !== undefined &&
    rawSignedBalance !== null &&
    Number.isFinite(Number(rawSignedBalance))
      ? Math.round(Number(rawSignedBalance) * 100) / 100
      : Math.round((receivedAmount - totalPayable) * 100) / 100;

  const totalAfterDue = safeNum(
    raw.totalAfterDue ?? raw.payableAfterDueDate,
    balance > 0 && appliedLateFine === 0 ? totalPayable + lateFine : totalPayable
  );

  const contact = normalizePhoneDisplay(
    raw.contact ?? raw.whatsappPhone ?? raw.phone ?? parentPayload.contact
  );

  const paymentHistory = normalizeChallanPaymentHistory(
    Array.isArray(raw.paymentHistory) && raw.paymentHistory.length > 0
      ? raw.paymentHistory
      : Array.isArray(raw.payments) && raw.payments.length > 0
        ? raw.payments
        : parentPayload.paymentHistory || parentPayload.payments
  );

  const statusLower = status.toLowerCase();
  const currentDueForCombo =
    balance > 0 ? balance : statusLower === 'paid' ? 0 : totalPayable;
  const combinedWithArrears = safeNum(
    raw.combinedWithArrears ?? raw.combined_with_arrears,
    prevArrearsAmount > 0 ? currentDueForCombo + prevArrearsAmount : currentDueForCombo
  );
  const explicitDaysOverdue = raw.daysOverdue;
  const daysOverdue =
    statusLower === 'paid'
      ? 0
      : explicitDaysOverdue !== undefined && explicitDaysOverdue !== null
        ? Math.max(0, Math.floor(safeNum(explicitDaysOverdue, 0)))
        : pdfComputeDaysOverdue(dueDateRaw);
  const latestHist = paymentHistory[0];
  const paidMethodLabel =
    statusLower === 'paid'
      ? safeStr(raw.paidMethodLabel) ||
        pdfPaymentMethodBadge(raw.paymentMode || latestHist?.method || '')
      : '';
  const paidDateLabel =
    statusLower === 'paid'
      ? safeStr(raw.paidDateLabel) ||
        pdfFormatShortDate(raw.paidAt || latestHist?.date || '')
      : '';
  const statusNote = pdfStatusNote(statusLower, raw.statusNote ?? parentPayload.statusNote);
  const bankInfo = normalizeAsciiForPdf(
    safeStr(raw.bankInfo || parentPayload.bankInfo, '')
  );

  return {
    schoolName,
    schoolPhone,
    logoImage,
    challanNo,
    issueDate,
    monthYear,
    dueLabel,
    status,
    studentName: safeStr(raw.studentName, 'Student'),
    fatherName:
      cleanFatherName(raw.fatherName ?? raw.father_name ?? raw.guardianName ?? raw.parentName) ||
      '-',
    regNo,
    className: safeStr(raw.className, 'Assigned Class'),
    contact,
    grossMonthly,
    tuitionFee,
    discountPolicy,
    discountAmount,
    annualCharges,
    otherCharges,
    annualAndOther,
    arrearsAmount,
    unpaidMonths,
    unpaidMonthsCount,
    prevArrearsAmount,
    prevUnpaidMonths,
    combinedWithArrears,
    appliedLateFine,
    paidAmount: receivedAmount,
    receivedAmount,
    balance,
    signedBalance,
    lateFine,
    totalPayable,
    totalWithinDue: totalPayable,
    totalAfterDue,
    daysOverdue,
    paidMethodLabel,
    paidDateLabel,
    statusNote,
    bankInfo,
    paymentHistory,
    printedBy: safeStr(raw.printedBy) || resolvePrintedByStamp(parentPayload),
    printedAt: safeStr(raw.printedAt || parentPayload.printedAt, new Date().toLocaleString('en-GB')),
  };
}

function formatSignedBalancePdf(signedBalance: number): {
  text: string;
  tag: string;
  color: string;
  bg: string;
} {
  const rounded = Math.round(signedBalance * 100) / 100;
  const absVal = Math.abs(rounded);
  if (rounded > 0) {
    return {
      text: `+ ${fmtMoney(absVal)}`,
      tag: 'CREDIT',
      color: '#047857',
      bg: '#ECFDF5',
    };
  }
  if (rounded < 0) {
    return {
      text: `- ${fmtMoney(absVal)}`,
      tag: 'DUE',
      color: '#BE123C',
      bg: '#FFF1F2',
    };
  }
  return {
    text: fmtMoney(0),
    tag: 'SETTLED',
    color: '#047857',
    bg: '#F1F5F9',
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
  // Crisp outer card frame
  page.drawRoundedRect(x, y, w, h, {
    radius: 6,
    fillHex: WHITE,
    strokeHex: SLATE_300,
    lineWidth: 1.0,
  });

  const pad = 9;
  const innerX = x + pad;
  const innerW = w - pad * 2;
  let cy = y + pad;

  // Top colored banner with crisp white-framed BLS Logo + HUGE bold school name
  const bannerH = 50;
  page.drawRoundedRect(innerX, cy, innerW, bannerH, { radius: 6, fillHex: copy.accent });

  const logoBoxSize = 38;
  const logoBoxX = innerX + 7;
  const logoBoxY = cy + (bannerH - logoBoxSize) / 2;
  page.drawRoundedRect(logoBoxX, logoBoxY, logoBoxSize, logoBoxSize, {
    radius: 6,
    fillHex: WHITE,
    strokeHex: SLATE_200,
    lineWidth: 0.6,
  });
  if (entry.logoImage) {
    page.drawImage(entry.logoImage, logoBoxX + 2.5, logoBoxY + 2.5, logoBoxSize - 5, logoBoxSize - 5, {
      contain: true,
      radius: 4,
    });
  } else {
    const initials = getTenantInitials(entry.schoolName) || 'BLS';
    page.drawText(initials, logoBoxX + logoBoxSize / 2, logoBoxY + logoBoxSize / 2 + 4, {
      font: 'F2',
      size: 11.5,
      colorHex: copy.accent,
      align: 'center',
      maxWidthPt: logoBoxSize - 4,
    });
  }

  const titleX = logoBoxX + logoBoxSize + 10;
  const titleMaxW = innerX + innerW - titleX - 8;
  let schoolFontSize = 16.0;
  while (
    schoolFontSize > 11.0 &&
    estimateTextWidthPt(entry.schoolName, schoolFontSize, 'F2') > titleMaxW
  ) {
    schoolFontSize -= 0.5;
  }
  page.drawText(entry.schoolName, titleX, cy + 23.5, {
    font: 'F2',
    size: schoolFontSize,
    colorHex: WHITE,
    align: 'left',
    maxWidthPt: titleMaxW,
  });
  page.drawText(`FEE CHALLAN  |  ${entry.monthYear.toUpperCase()}`, titleX, cy + 37.5, {
    font: 'F2',
    size: 7.4,
    colorHex: WHITE,
    align: 'left',
    maxWidthPt: titleMaxW,
  });
  cy += bannerH + 6;

  // Copy badge (+ optional color-coded status pill)
  const statusLower = (entry.status || '').toLowerCase();
  const statusStyle = getPdfChallanStatusStyle(statusLower);
  const badgeH = 17;
  const hasStatus = Boolean(entry.status);
  const badgeW = hasStatus ? innerW - 60 : innerW;
  page.drawRoundedRect(innerX, cy, badgeW, badgeH, {
    radius: 4,
    fillHex: copy.soft,
    strokeHex: copy.accent,
    lineWidth: 0.6,
  });
  page.drawText(copy.label, innerX + badgeW / 2, cy + 11.6, {
    font: 'F2',
    size: 8.4,
    colorHex: copy.accent,
    align: 'center',
    maxWidthPt: badgeW - 6,
  });
  if (hasStatus) {
    page.drawRoundedRect(innerX + badgeW + 4, cy, 56, badgeH, {
      radius: 4,
      fillHex: statusStyle.pillBg,
    });
    page.drawText(entry.status, innerX + badgeW + 32, cy + 11.4, {
      font: 'F2',
      size: 7.0,
      colorHex: WHITE,
      align: 'center',
      maxWidthPt: 52,
    });
  }
  cy += badgeH + 10;

  // Sub-metadata strip (Challan #, Due Date, and status-specific pill)
  const isStatusPaid = statusLower === 'paid';
  const showOverduePill = statusLower === 'overdue' && entry.daysOverdue > 0;
  const paidBadgeText = [entry.paidMethodLabel, entry.paidDateLabel].filter(Boolean).join(' | ');
  const showPaidPill = isStatusPaid && Boolean(paidBadgeText);
  const metaRightPillText = showOverduePill
    ? `${entry.daysOverdue}d OVERDUE`
    : showPaidPill
      ? paidBadgeText
      : '';
  const metaRightPillW = metaRightPillText
    ? Math.min(130, estimateTextWidthPt(metaRightPillText, 6.0, 'F2') + 9)
    : 0;
  const dueAnchorX = metaRightPillW > 0 ? innerX + innerW - metaRightPillW - 4 : innerX + innerW;

  page.drawText(`Challan #: ${entry.challanNo}`, innerX, cy, {
    font: 'F2',
    size: 7.2,
    colorHex: SLATE_700,
    maxWidthPt: innerW * 0.42,
  });
  page.drawText(`DUE: ${entry.dueLabel}`, dueAnchorX, cy, {
    font: 'F2',
    size: 7.2,
    colorHex: RED_DARK,
    align: 'right',
    maxWidthPt: Math.max(60, dueAnchorX - (innerX + innerW * 0.36)),
  });
  if (metaRightPillW > 0) {
    const pillX = innerX + innerW - metaRightPillW;
    const pillFill = showOverduePill ? '#FFF1F2' : '#ECFDF5';
    const pillStroke = showOverduePill ? '#FECDD3' : '#A7F3D0';
    const pillTextHex = showOverduePill ? '#BE123C' : '#047857';
    page.drawRoundedRect(pillX, cy - 8.2, metaRightPillW, 11.2, {
      radius: 2.5,
      fillHex: pillFill,
      strokeHex: pillStroke,
      lineWidth: 0.6,
    });
    page.drawText(metaRightPillText, pillX + metaRightPillW / 2, cy - 0.6, {
      font: 'F2',
      size: 6.0,
      colorHex: pillTextHex,
      align: 'center',
      maxWidthPt: metaRightPillW - 4,
    });
  }
  cy += 6;

  // Exact 11-Field Table (Row 11 = signed Balance with + / -)
  const isPaid = entry.receivedAmount > 0;
  const hasDiscount = entry.discountAmount > 0 && entry.tuitionFee > 0;
  const hasTotalHelper = entry.arrearsAmount > 0 || entry.appliedLateFine > 0;
  const unpaidMonthsSummary =
    entry.unpaidMonths.length > 0
      ? formatPdfUnpaidMonthsSummary(entry.unpaidMonths)
      : `${entry.unpaidMonthsCount || 1}m`;
  const prevUnpaidMonthsSummary = formatPdfUnpaidMonthsSummary(entry.prevUnpaidMonths);
  const totalHelperParts: string[] = [];
  if (entry.arrearsAmount > 0) {
    totalHelperParts.push(`Prev. Arrears (${unpaidMonthsSummary}): ${fmtMoney(entry.arrearsAmount)}`);
  }
  if (entry.appliedLateFine > 0) {
    totalHelperParts.push(`Incl. Late Fine: ${fmtMoney(entry.appliedLateFine)}`);
  }
  const sb = formatSignedBalancePdf(entry.signedBalance);
  const showAfterDue =
    !isStatusPaid && entry.balance > 0 && entry.appliedLateFine === 0 && entry.lateFine > 0;

  interface FieldRowSpec {
    idx: string;
    label: string;
    subNote?: string;
    value: string;
    rowH: number;
    bg?: string;
    borderTop?: string;
    borderBottom?: string;
    labelColor?: string;
    labelFont?: PdfFontId;
    labelSize?: number;
    valColor?: string;
    valFont?: PdfFontId;
    valSize?: number;
    valAlign?: 'left' | 'right';
    subNoteColor?: string;
    inlineTag?: string;
    isBalanceRow?: boolean;
  }

  const rows: FieldRowSpec[] = [
    {
      idx: '1.',
      label: 'Reg No',
      value: entry.regNo,
      rowH: 20,
      bg: copy.soft,
      valColor: copy.accent,
      valFont: 'F4',
      valSize: 9.2,
      valAlign: 'left',
    },
    {
      idx: '2.',
      label: 'Date',
      value: entry.issueDate,
      rowH: 19,
      valFont: 'F4',
      valSize: 8.5,
      valAlign: 'left',
    },
    {
      idx: '3.',
      label: 'Name',
      value: entry.studentName.toUpperCase(),
      rowH: 20,
      valFont: 'F2',
      valSize: 9.0,
      valAlign: 'left',
    },
    {
      idx: '4.',
      label: 'Father Name',
      value: entry.fatherName,
      rowH: 19,
      valFont: 'F1',
      valSize: 8.5,
      valAlign: 'left',
    },
    {
      idx: '5.',
      label: 'Class',
      value: entry.className,
      rowH: 20,
      borderBottom: SLATE_400,
      valFont: 'F2',
      valSize: 8.5,
      valAlign: 'left',
    },
    {
      idx: '6.',
      label: 'Tuition Fee',
      subNote: hasDiscount ? `(- ${fmtMoney(entry.discountAmount)} Discount)` : undefined,
      subNoteColor: '#047857',
      value: fmtMoney(entry.tuitionFee),
      rowH: hasDiscount ? 25 : 19.5,
      valFont: 'F4',
      valSize: 8.6,
      valAlign: 'right',
    },
    {
      idx: '7.',
      label: 'Annual Charges',
      value: fmtMoney(entry.annualCharges),
      rowH: 19.5,
      valFont: 'F4',
      valSize: 8.6,
      valAlign: 'right',
    },
    {
      idx: '8.',
      label: 'Other',
      value: fmtMoney(entry.otherCharges),
      rowH: 19.5,
      valFont: 'F4',
      valSize: 8.6,
      valAlign: 'right',
    },
    {
      idx: '9.',
      label: 'TOTAL',
      subNote: hasTotalHelper ? totalHelperParts.join(' * ') : undefined,
      subNoteColor: SLATE_700,
      value: fmtMoney(entry.totalPayable),
      rowH: hasTotalHelper ? 29 : 23.5,
      bg: copy.soft,
      borderTop: copy.accent,
      borderBottom: copy.accent,
      labelColor: copy.accent,
      labelFont: 'F2',
      labelSize: 9.2,
      valColor: copy.accent,
      valFont: 'F2',
      valSize: 10.6,
      valAlign: 'right',
    },
    {
      idx: '10.',
      label: 'Received',
      value: fmtMoney(entry.receivedAmount),
      rowH: 20,
      bg: isPaid ? '#ECFDF5' : undefined,
      valColor: isPaid ? '#047857' : SLATE_500,
      valFont: isPaid ? 'F2' : 'F4',
      valSize: 8.8,
      valAlign: 'right',
    },
    {
      idx: '11.',
      label: 'Balance',
      inlineTag: sb.tag,
      value: sb.text,
      rowH: showAfterDue ? 41 : 33,
      bg: sb.bg,
      labelColor: sb.color,
      labelFont: 'F2',
      labelSize: 9.0,
      valColor: sb.color,
      valFont: 'F2',
      valSize: 10.2,
      valAlign: 'right',
      isBalanceRow: true,
    },
  ];

  const tableTop = cy;
  const totalTableH = rows.reduce((sum, r) => sum + r.rowH, 0);

  // Draw row background tints FIRST, then subtle diagonal watermark, then borders & text
  // so every line of text stays 100% sharp and legible.
  let bgY = tableTop;
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    if (r.bg) {
      page.drawRect(innerX + 0.5, bgY + 0.5, innerW - 1, r.rowH - 1, { fillHex: r.bg });
    }
    bgY += r.rowH;
  }

  if (statusStyle.wmText) {
    page.withClippedRoundedRect(innerX, tableTop, innerW, totalTableH, 0, () => {
      page.drawDiagonalWatermark(
        statusStyle.wmText,
        innerX + innerW / 2,
        tableTop + totalTableH / 2,
        {
          font: 'F2',
          size: statusStyle.wmText.length >= 7 ? 50 : 62,
          colorHex: statusStyle.wmHex,
          angleDeg: 30,
        }
      );
    });
  }

  const idxColW = 21;
  const labelColX = innerX + idxColW;
  const labelColW = Math.round(innerW * 0.43);
  const valColX = labelColX + labelColW + 4;
  const valColW = innerX + innerW - valColX - 7;

  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    if (r.borderTop) {
      page.drawLine(innerX, cy, innerX + innerW, cy, { strokeHex: r.borderTop, lineWidth: 1.2 });
    }

    if (r.isBalanceRow) {
      const topBaselineY = cy + 12.2;
      page.drawText(r.idx, innerX + idxColW - 4, topBaselineY, {
        font: 'F2',
        size: 7.4,
        colorHex: r.labelColor ?? SLATE_500,
        align: 'right',
      });
      page.drawText(r.label, labelColX, topBaselineY, {
        font: r.labelFont ?? 'F2',
        size: r.labelSize ?? 9.0,
        colorHex: r.labelColor ?? SLATE_700,
        maxWidthPt: labelColW,
      });
      if (r.inlineTag) {
        const lblW = estimateTextWidthPt(r.label, r.labelSize ?? 9.0, r.labelFont ?? 'F2');
        const tagX = labelColX + lblW + 5;
        const tagW = estimateTextWidthPt(r.inlineTag, 5.8, 'F2') + 7;
        page.drawRoundedRect(tagX, cy + 4.0, tagW, 10, {
          radius: 2.5,
          fillHex: WHITE,
          strokeHex: r.labelColor ?? SLATE_400,
          lineWidth: 0.5,
        });
        page.drawText(r.inlineTag, tagX + tagW / 2, cy + 11.1, {
          font: 'F2',
          size: 5.8,
          colorHex: r.labelColor ?? SLATE_700,
          align: 'center',
        });
      }
      page.drawText(r.value, innerX + innerW - 7, topBaselineY + 0.3, {
        font: r.valFont ?? 'F2',
        size: r.valSize ?? 10.2,
        colorHex: r.valColor ?? SLATE_900,
        align: 'right',
        maxWidthPt: valColW,
      });

      const metaDivY = cy + 17.5;
      page.drawLine(labelColX, metaDivY, innerX + innerW - 7, metaDivY, {
        strokeHex: SLATE_300,
        lineWidth: 0.5,
        dash: '[2 2] 0',
      });
      const metaMaxW = innerX + innerW - 7 - labelColX;
      if (showAfterDue) {
        page.drawText(`After Due (+${fmtMoney(entry.lateFine)} Fine):`, labelColX, cy + 26.8, {
          font: 'F2',
          size: 6.7,
          colorHex: '#BE123C',
          maxWidthPt: metaMaxW - 70,
        });
        page.drawText(fmtMoney(entry.totalAfterDue), innerX + innerW - 7, cy + 26.8, {
          font: 'F2',
          size: 7.0,
          colorHex: '#BE123C',
          align: 'right',
        });
        page.drawText(entry.statusNote, labelColX, cy + 36.2, {
          font: 'F2',
          size: 6.3,
          colorHex: statusStyle.noteColor,
          maxWidthPt: metaMaxW,
        });
      } else {
        page.drawText(entry.statusNote, labelColX, cy + 27.6, {
          font: 'F2',
          size: 6.4,
          colorHex: statusStyle.noteColor,
          maxWidthPt: metaMaxW,
        });
      }
    } else {
      const baseLineY = r.subNote ? cy + 10.2 : cy + r.rowH / 2 + 2.8;
      page.drawText(r.idx, innerX + idxColW - 4, baseLineY, {
        font: 'F2',
        size: 7.4,
        colorHex: r.labelColor ?? SLATE_500,
        align: 'right',
      });
      page.drawText(r.label, labelColX, baseLineY, {
        font: r.labelFont ?? 'F2',
        size: r.labelSize ?? 8.2,
        colorHex: r.labelColor ?? SLATE_700,
        maxWidthPt: labelColW,
      });
      if (r.inlineTag) {
        const lblW = estimateTextWidthPt(r.label, r.labelSize ?? 8.2, r.labelFont ?? 'F2');
        const tagX = labelColX + lblW + 5;
        const tagW = estimateTextWidthPt(r.inlineTag, 5.8, 'F2') + 7;
        page.drawRoundedRect(tagX, cy + (r.rowH - 10) / 2, tagW, 10, {
          radius: 2.5,
          fillHex: WHITE,
          strokeHex: r.labelColor ?? SLATE_400,
          lineWidth: 0.5,
        });
        page.drawText(r.inlineTag, tagX + tagW / 2, cy + r.rowH / 2 + 2.1, {
          font: 'F2',
          size: 5.8,
          colorHex: r.labelColor ?? SLATE_700,
          align: 'center',
        });
      }
      if (r.subNote) {
        page.drawText(r.subNote, labelColX, cy + r.rowH - 4.8, {
          font: 'F1',
          size: 6.1,
          colorHex: r.subNoteColor ?? SLATE_500,
          maxWidthPt: labelColW + valColW * 0.25,
        });
      }
      if (r.valAlign === 'right') {
        page.drawText(r.value, innerX + innerW - 7, cy + r.rowH / 2 + 3.0, {
          font: r.valFont ?? 'F1',
          size: r.valSize ?? 8.5,
          colorHex: r.valColor ?? SLATE_900,
          align: 'right',
          maxWidthPt: valColW,
        });
      } else {
        page.drawText(r.value, valColX, cy + r.rowH / 2 + 3.0, {
          font: r.valFont ?? 'F1',
          size: r.valSize ?? 8.5,
          colorHex: r.valColor ?? SLATE_900,
          align: 'left',
          maxWidthPt: valColW,
        });
      }
    }

    cy += r.rowH;
    if (i < rows.length - 1) {
      page.drawLine(innerX, cy, innerX + innerW, cy, {
        strokeHex: r.borderBottom ?? SLATE_200,
        lineWidth: r.borderBottom ? 1.2 : 0.6,
      });
    }
  }

  page.drawRect(innerX, tableTop, innerW, totalTableH, {
    strokeHex: SLATE_300,
    lineWidth: 0.9,
  });

  cy += 7;

  // Explicit unpaid previous month notice / single-voucher memo strip
  if (entry.arrearsAmount > 0 || entry.prevArrearsAmount > 0) {
    const isBulkNotice = entry.arrearsAmount > 0;
    const noticeText = isBulkNotice
      ? `Previous Fee Unpaid: ${unpaidMonthsSummary} (${fmtMoney(entry.arrearsAmount)}) - please clear with this challan.`
      : `Previous Unpaid Fee: ${prevUnpaidMonthsSummary || 'Prior Month(s)'} (${fmtMoney(entry.prevArrearsAmount)}) * Total w/ Arrears: ${fmtMoney(entry.combinedWithArrears)}`;
    const wrappedNotice = wrapTextToWidth(noticeText, innerW - 16, 6.2, 'F2').slice(0, 2);
    const noticeH = wrappedNotice.length > 1 ? 21 : 14.5;
    page.drawRoundedRect(innerX, cy, innerW, noticeH, {
      radius: 3.5,
      fillHex: isBulkNotice ? '#FFF1F2' : '#FFFBEB',
      strokeHex: isBulkNotice ? '#FECDD3' : '#FCD34D',
      lineWidth: 0.6,
    });
    page.drawRect(innerX, cy, 3, noticeH, {
      fillHex: isBulkNotice ? '#BE123C' : '#D97706',
    });
    wrappedNotice.forEach((line, idx) => {
      page.drawText(line, innerX + 8, cy + 9.6 + idx * 8.2, {
        font: 'F2',
        size: 6.2,
        colorHex: isBulkNotice ? '#9F1239' : '#92400E',
        maxWidthPt: innerW - 14,
      });
    });
    cy += noticeH + 5;
  }

  // Compact Left-Aligned BLS Helpline strip + optional bankInfo
  const hasBankInfo = Boolean(entry.bankInfo);
  const hlLbl = 'BLS HELPLINE:';
  const hlLblW = estimateTextWidthPt(hlLbl, 6.9, 'F2');
  const phoneX = innerX + 9 + hlLblW + 4;
  const phoneText = entry.schoolPhone || 'N/A';
  const phoneW = estimateTextWidthPt(phoneText, 8.8, 'F2');
  const rightAvail = innerX + innerW - 8 - (phoneX + phoneW + 10);
  const bankInline =
    hasBankInfo &&
    rightAvail >= 70 &&
    estimateTextWidthPt(entry.bankInfo, 6.1, 'F1') <= rightAvail;
  const helplineH = !hasBankInfo || bankInline ? 20 : 28;

  page.drawRoundedRect(innerX, cy, innerW, helplineH, {
    radius: 4,
    fillHex: SLATE_50,
    strokeHex: SLATE_300,
    lineWidth: 0.7,
  });
  page.drawRect(innerX, cy, 3.5, helplineH, { fillHex: copy.accent });
  page.drawText(hlLbl, innerX + 9, cy + 12.8, {
    font: 'F2',
    size: 6.9,
    colorHex: SLATE_500,
  });
  page.drawText(phoneText, phoneX, cy + 13.0, {
    font: 'F2',
    size: 8.8,
    colorHex: SLATE_900,
    maxWidthPt: innerW * 0.48,
  });
  if (hasBankInfo) {
    if (bankInline) {
      page.drawText(entry.bankInfo, innerX + innerW - 8, cy + 12.6, {
        font: 'F1',
        size: 6.1,
        colorHex: SLATE_700,
        align: 'right',
        maxWidthPt: rightAvail,
      });
    } else {
      page.drawText(entry.bankInfo, innerX + 9, cy + 22.8, {
        font: 'F1',
        size: 6.1,
        colorHex: SLATE_700,
        maxWidthPt: innerW - 18,
      });
    }
  }
  cy += helplineH + 7;

  // Compact Payment History (Last 5) mini-table
  const phTitleH = 14;
  const phColH = 12;
  const phRowH = 13.5;
  const hasPayments = entry.paymentHistory.length > 0;
  const phBodyH = hasPayments ? entry.paymentHistory.length * phRowH : 18;
  const phTotalH = phTitleH + phColH + phBodyH;
  const auditTopY = y + h - pad - 18;
  const sigBlockY = auditTopY - 22;

  // Ensure table never collides with signature strip
  const maxPhH = Math.max(40, sigBlockY - cy - 10);
  const effectivePhH = Math.min(phTotalH, maxPhH);

  page.drawRoundedRect(innerX, cy, innerW, effectivePhH, {
    radius: 4,
    fillHex: WHITE,
    strokeHex: SLATE_300,
    lineWidth: 0.7,
  });
  page.drawRect(innerX + 0.5, cy + 0.5, innerW - 1, phTitleH, { fillHex: SLATE_100 });
  page.drawLine(innerX, cy + phTitleH, innerX + innerW, cy + phTitleH, {
    strokeHex: SLATE_300,
    lineWidth: 0.6,
  });
  page.drawText('PAYMENT HISTORY (LAST 5)', innerX + 7, cy + 10, {
    font: 'F2',
    size: 6.8,
    colorHex: SLATE_700,
  });

  let py = cy + phTitleH;
  page.drawRect(innerX + 0.5, py, innerW - 1, phColH, { fillHex: SLATE_50 });
  page.drawLine(innerX, py + phColH, innerX + innerW, py + phColH, {
    strokeHex: SLATE_200,
    lineWidth: 0.5,
  });
  const dateColX = innerX + 7;
  const methodColX = innerX + 64;
  page.drawText('DATE', dateColX, py + 8.6, { font: 'F2', size: 6.0, colorHex: SLATE_500 });
  page.drawText('METHOD / RECEIPT', methodColX, py + 8.6, {
    font: 'F2',
    size: 6.0,
    colorHex: SLATE_500,
  });
  page.drawText('AMOUNT', innerX + innerW - 7, py + 8.6, {
    font: 'F2',
    size: 6.0,
    colorHex: SLATE_500,
    align: 'right',
  });
  py += phColH;

  if (!hasPayments) {
    page.drawText('No previous payments', innerX + innerW / 2, py + 11.5, {
      font: 'F3',
      size: 6.8,
      colorHex: SLATE_400,
      align: 'center',
    });
  } else {
    entry.paymentHistory.forEach((p, idx) => {
      if (py + phRowH > cy + effectivePhH + 1) return;
      page.drawText(p.date, dateColX, py + 9.4, {
        font: 'F4',
        size: 6.8,
        colorHex: SLATE_700,
        maxWidthPt: 54,
      });
      page.drawText(`${p.method}  ${p.receiptNo}`, methodColX, py + 9.4, {
        font: 'F1',
        size: 6.8,
        colorHex: SLATE_700,
        maxWidthPt: innerW - 140,
      });
      page.drawText(fmtMoney(p.amount), innerX + innerW - 7, py + 9.4, {
        font: 'F2',
        size: 7.0,
        colorHex: '#047857',
        align: 'right',
        maxWidthPt: 70,
      });
      py += phRowH;
      if (idx < entry.paymentHistory.length - 1) {
        page.drawLine(innerX + 4, py, innerX + innerW - 4, py, {
          strokeHex: SLATE_100,
          lineWidth: 0.5,
        });
      }
    });
  }

  // Signatures & Audit Footer pinned neatly at bottom
  const sigHalf = (innerW - 14) / 2;
  page.drawLine(innerX, sigBlockY, innerX + sigHalf, sigBlockY, {
    strokeHex: SLATE_400,
    lineWidth: 0.7,
  });
  page.drawText('ACCOUNTS / OFFICE SIGNATURE', innerX + sigHalf / 2, sigBlockY + 9, {
    font: 'F1',
    size: 6.2,
    colorHex: SLATE_500,
    align: 'center',
  });

  const rightSigX = innerX + sigHalf + 14;
  page.drawLine(rightSigX, sigBlockY, rightSigX + sigHalf, sigBlockY, {
    strokeHex: SLATE_400,
    lineWidth: 0.7,
  });
  page.drawText('CASHIER STAMP', rightSigX + sigHalf / 2, sigBlockY + 9, {
    font: 'F1',
    size: 6.2,
    colorHex: SLATE_500,
    align: 'center',
  });

  page.drawLine(innerX, auditTopY, innerX + innerW, auditTopY, {
    strokeHex: SLATE_300,
    lineWidth: 0.6,
    dash: '[2 2] 0',
  });
  page.drawText(`Printed By: ${entry.printedBy}`, innerX, auditTopY + 11, {
    font: 'F2',
    size: 6.6,
    colorHex: SLATE_700,
    maxWidthPt: innerW * 0.64,
  });
  page.drawText(`Printed: ${entry.printedAt}`, innerX + innerW, auditTopY + 11, {
    font: 'F4',
    size: 6.1,
    colorHex: SLATE_500,
    align: 'right',
    maxWidthPt: innerW * 0.36,
  });
}

/**
 * Generates a Landscape A4 2-Part (2 × A5 Portrait) Challan PDF (`SCHOOL COPY | STUDENT / PARENT COPY`).
 * Splitting the Landscape A4 sheet down the center produces two exact A5 Portrait fee challans.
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
  const colGap = 24;
  const colW = (A4_LANDSCAPE.width - margin * 2 - colGap) / 2;
  const colH = A4_LANDSCAPE.height - margin * 2;

  const pages = entries.map((entry) => {
    const page = new PdfPageCanvas(A4_LANDSCAPE);
    TWO_PART_A5_COPIES.forEach((copy, colIdx) => {
      const colX = margin + colIdx * (colW + colGap);
      renderChallanColumn(page, entry, copy, colX, margin, colW, colH);
      if (colIdx < TWO_PART_A5_COPIES.length - 1) {
        const cutX = colX + colW + colGap / 2;
        page.drawLine(cutX, margin, cutX, margin + colH, {
          strokeHex: SLATE_400,
          lineWidth: 0.8,
          dash: '[4 3] 0',
        });
        page.drawRoundedRect(cutX - 11, margin + 74, 22, 11, {
          radius: 2,
          fillHex: WHITE,
          strokeHex: SLATE_300,
          lineWidth: 0.5,
        });
        page.drawText('CUT A5', cutX, margin + 81.5, {
          font: 'F2',
          size: 4.9,
          colorHex: SLATE_500,
          align: 'center',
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
  const fatherName =
    cleanFatherName(
      payload.fatherName ?? payload.father_name ?? payload.guardianName ?? payload.parentName
    ) || '-';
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
  cy += highlightH + 14;

  // Optional single-voucher memo strip for prior unpaid monthly invoices
  const receiptPrevArrears = Math.max(
    0,
    safeNum(payload.prevArrearsAmount ?? payload.prev_arrears_amount, 0)
  );
  if (receiptPrevArrears > 0) {
    const receiptPrevMonths = normalizePdfMonthList(
      payload.prevUnpaidMonths ?? payload.prev_unpaid_months
    );
    const receiptPrevLabel = formatPdfUnpaidMonthsSummary(receiptPrevMonths) || 'Prior Month(s)';
    const receiptCombined = safeNum(
      payload.combinedWithArrears ?? payload.combined_with_arrears,
      (balance > 0 ? balance : status === 'PAID' ? 0 : totalFee) + receiptPrevArrears
    );
    const memoText = `Previous Unpaid Fee: ${receiptPrevLabel} (${fmtMoney(receiptPrevArrears)}) * Total w/ Arrears: ${fmtMoney(receiptCombined)}`;
    const memoH = 24;
    page.drawRoundedRect(margin, cy, contentW, memoH, {
      radius: 4,
      fillHex: '#FFFBEB',
      strokeHex: '#FCD34D',
      lineWidth: 0.8,
    });
    page.drawRect(margin, cy, 4, memoH, { fillHex: '#D97706' });
    page.drawText(memoText, margin + 12, cy + 15.2, {
      font: 'F2',
      size: 8.2,
      colorHex: '#92400E',
      maxWidthPt: contentW - 22,
    });
    cy += memoH + 12;
  } else {
    cy += 8;
  }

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
  _accentHex: string,
  opts: { quiet?: number; darkHex?: string; drawBorder?: boolean } = {}
): void {
  if (opts.drawBorder) {
    page.drawRect(x, y, sizePt, sizePt, {
      fillHex: WHITE,
      strokeHex: SLATE_300,
      lineWidth: 0.5,
    });
  } else {
    page.drawRect(x, y, sizePt, sizePt, { fillHex: WHITE });
  }

  const matrix = getQrBooleanMatrix(seedText);
  const grid = matrix.length;
  if (grid === 0) return;

  const quiet = opts.quiet ?? 4;
  const totalModules = grid + quiet * 2;
  const cell = sizePt / totalModules;
  const darkHex = opts.darkHex ?? SLATE_900;
  const bleed = 0.03;

  for (let r = 0; r < grid; r += 1) {
    const row = matrix[r];
    let c = 0;
    while (c < grid) {
      if (!row[c]) {
        c += 1;
        continue;
      }
      const runStart = c;
      while (c < grid && row[c]) {
        c += 1;
      }
      const runLen = c - runStart;
      page.drawRect(
        x + (runStart + quiet) * cell,
        y + (r + quiet) * cell,
        runLen * cell + bleed,
        cell + bleed,
        { fillHex: darkHex }
      );
    }
  }
}

function drawIdCardFront(
  page: PdfPageCanvas,
  card: Record<string, unknown>,
  cx: number,
  cy: number,
  cardW: number,
  cardH: number,
  cardR: number,
  opts: {
    schoolName: string;
    defaultValidity: string;
    logoImage: PdfEmbeddedImage | null;
    drawRoundedOuterBorder: boolean;
    dashedBorder?: boolean;
  }
): void {
  const roleKey = safeStr(card.role, 'student').toLowerCase();
  const theme = resolveCardRoleTheme(roleKey);
  const tenantInitials = getTenantInitials(opts.schoolName);
  const classOrDesigVal = safeStr(
    card.classLabel || card.className || card.designation,
    roleKey === 'student' ? DEFAULT_CLASS_FALLBACK : theme.label
  );

  page.withClippedRoundedRect(cx, cy, cardW, cardH, opts.drawRoundedOuterBorder ? cardR : 0, () => {
    page.drawRect(cx, cy, cardW, cardH, { fillHex: WHITE });

    // Slim top header band (9.0mm = 25.51pt)
    const hdrH = 9.0 * MM_TO_PT;
    page.drawRect(cx, cy, cardW, hdrH, { fillHex: theme.accent });
    page.drawText(classOrDesigVal, cx + 9, cy + 16.2, {
      font: 'F2',
      size: 8.2,
      colorHex: WHITE,
      maxWidthPt: cardW - 76,
    });
    const pillW = 54;
    const pillH = 14;
    page.drawRoundedRect(cx + cardW - pillW - 8, cy + (hdrH - pillH) / 2, pillW, pillH, {
      radius: 7,
      fillHex: WHITE,
    });
    page.drawText(theme.label, cx + cardW - 8 - pillW / 2, cy + 15.2, {
      font: 'F2',
      size: 6.2,
      colorHex: theme.accent,
      align: 'center',
      maxWidthPt: pillW - 6,
    });

    // Center body (ZERO QR on Front)
    const ftrH = 12.5 * MM_TO_PT;
    const ftrY = cy + cardH - ftrH;
    const bodyTop = cy + hdrH;
    const bodyH = ftrY - bodyTop;

    const avW = 17.0 * MM_TO_PT; // 48.19pt
    const avH = 21.0 * MM_TO_PT; // 59.53pt
    const avX = cx + 9;
    const avY = bodyTop + (bodyH - avH) / 2;

    const fullName = safeStr(card.name, 'Campus Member');
    const embeddedPhoto = decodeDataUrlToPdfImage(card.profilePic);
    if (embeddedPhoto) {
      page.drawImage(embeddedPhoto, avX, avY, avW, avH, { cover: true, radius: 4.5 });
      page.drawRoundedRect(avX, avY, avW, avH, {
        radius: 4.5,
        strokeHex: theme.accent,
        lineWidth: 1.1,
      });
    } else {
      page.drawRoundedRect(avX, avY, avW, avH, {
        radius: 4.5,
        fillHex: theme.soft,
        strokeHex: theme.accent,
        lineWidth: 1.1,
      });
      page.drawText(getCardInitials(fullName), avX + avW / 2, avY + avH * 0.58, {
        font: 'F2',
        size: 13.5,
        colorHex: theme.accent,
        align: 'center',
      });
    }

    // Spacious details on right
    const detX = avX + avW + 9;
    const detMaxW = cx + cardW - 9 - detX;
    const primaryRegNo = resolveCanonicalCardRegNo(
      {
        regNo: safeStr(card.regNo),
        schoolId: safeStr(card.schoolId),
        id: safeStr(card.id),
      },
      'N/A'
    );
    const fatherRaw = safeStr(card.fatherName, '');
    const showFatherField = roleKey === 'student' || fatherRaw.length > 0;
    const fatherOrDesigLabel = showFatherField ? 'FATHER NAME' : 'DESIGNATION';
    const fatherOrDesigVal = showFatherField ? fatherRaw || '-' : classOrDesigVal || '-';
    const emergencyPhone = normalizePhoneDisplay(
      card.emergencyPhone ?? card.whatsappPhone ?? card.phone
    );
    const validityLabel = safeStr(card.validityLabel, opts.defaultValidity);

    let ty = bodyTop + 14;
    page.drawText(fullName, detX, ty, {
      font: 'F2',
      size: 9.5,
      colorHex: SLATE_900,
      maxWidthPt: detMaxW,
    });

    ty += 4;
    const regChipW = Math.min(detMaxW, Math.max(54, estimateTextWidthPt(primaryRegNo, 7.0, 'F4') + 10));
    page.drawRoundedRect(detX, ty, regChipW, 11.5, { radius: 2.5, fillHex: theme.soft });
    page.drawText(primaryRegNo, detX + 5, ty + 8.2, {
      font: 'F4',
      size: 7.0,
      colorHex: theme.accent,
      maxWidthPt: regChipW - 8,
    });

    ty += 19;
    page.drawText(fatherOrDesigLabel, detX, ty, {
      font: 'F2',
      size: 5.2,
      colorHex: SLATE_500,
    });
    page.drawText(fatherOrDesigVal, detX, ty + 8.5, {
      font: 'F2',
      size: 7.6,
      colorHex: SLATE_700,
      maxWidthPt: detMaxW,
    });

    ty += 18;
    page.drawText('CONTACT', detX, ty, {
      font: 'F2',
      size: 5.2,
      colorHex: SLATE_500,
    });
    page.drawText(emergencyPhone, detX, ty + 8.5, {
      font: 'F4',
      size: 7.6,
      colorHex: SLATE_900,
      maxWidthPt: detMaxW,
    });

    ty += 13;
    const valChipW = Math.min(detMaxW, Math.max(76, estimateTextWidthPt(validityLabel, 6.6, 'F2') + 12));
    page.drawRoundedRect(detX, ty, valChipW, 12.2, { radius: 2.8, fillHex: theme.soft });
    page.drawText(validityLabel, detX + 6, ty + 8.6, {
      font: 'F2',
      size: 6.6,
      colorHex: theme.accent,
      maxWidthPt: valChipW - 10,
    });

    // Prominent Bottom Brand Footer (12.5mm = 35.43pt)
    page.drawRect(cx, ftrY, cardW, ftrH, { fillHex: theme.soft });
    page.drawLine(cx, ftrY, cx + cardW, ftrY, { strokeHex: SLATE_300, lineWidth: 0.6 });

    const logoBoxSize = 8.5 * MM_TO_PT; // 24.09pt
    const logoX = cx + 8;
    const logoY = ftrY + (ftrH - logoBoxSize) / 2;
    page.drawRoundedRect(logoX, logoY, logoBoxSize, logoBoxSize, {
      radius: 4,
      fillHex: WHITE,
      strokeHex: SLATE_200,
      lineWidth: 0.6,
    });
    if (opts.logoImage) {
      page.drawImage(opts.logoImage, logoX + 1.5, logoY + 1.5, logoBoxSize - 3, logoBoxSize - 3, {
        contain: true,
        radius: 3,
      });
    } else {
      page.drawText(tenantInitials, logoX + logoBoxSize / 2, logoY + logoBoxSize * 0.63, {
        font: 'F2',
        size: 6.5,
        colorHex: theme.accent,
        align: 'center',
      });
    }

    const schoolX = logoX + logoBoxSize + 6;
    const officialTagW = 36;
    page.drawText(opts.schoolName.toUpperCase(), schoolX, ftrY + ftrH * 0.6, {
      font: 'F2',
      size: 8.0,
      colorHex: SLATE_900,
      maxWidthPt: cx + cardW - officialTagW - 10 - schoolX,
    });
    page.drawText('Official ID', cx + cardW - 8, ftrY + ftrH * 0.6, {
      font: 'F2',
      size: 6.4,
      colorHex: theme.accent,
      align: 'right',
    });
  });

  if (opts.drawRoundedOuterBorder) {
    page.drawRoundedRect(cx, cy, cardW, cardH, {
      radius: cardR,
      strokeHex: opts.dashedBorder ? SLATE_400 : SLATE_300,
      lineWidth: 0.75,
      dash: opts.dashedBorder ? '[3 2] 0' : undefined,
    });
  }
}

function drawIdCardBack(
  page: PdfPageCanvas,
  card: Record<string, unknown>,
  cx: number,
  cy: number,
  cardW: number,
  cardH: number,
  cardR: number,
  opts: { drawRoundedOuterBorder: boolean; fallbackInitials?: string }
): void {
  if (opts.drawRoundedOuterBorder) {
    page.drawRoundedRect(cx, cy, cardW, cardH, {
      radius: cardR,
      fillHex: WHITE,
      strokeHex: SLATE_200,
      lineWidth: 0.75,
    });
  } else {
    page.drawRect(cx, cy, cardW, cardH, { fillHex: WHITE });
  }

  const qrSeed = resolveCanonicalCardRegNo(
    {
      regNo: safeStr(card.regNo),
      schoolId: safeStr(card.schoolId),
      id: safeStr(card.id),
    },
    opts.fallbackInitials || 'ID'
  );
  const qrSize = 40.0 * MM_TO_PT; // 113.39pt
  const qx = cx + (cardW - qrSize) / 2;
  const qy = cy + (cardH - qrSize) / 2;
  drawQrMatrixBlock(page, qrSeed, qx, qy, qrSize, SLATE_900, {
    quiet: 4,
    darkHex: SLATE_900,
    drawBorder: false,
  });
}

/**
 * Generates a Portrait A4 both-sided CR80 (`85.60mm x 53.98mm`) Photo ID Cards PDF:
 * - `'fold_pair'` (default): 4 students/page, Front (left) + dashed FOLD guide + Pure White Big-QR Back (right)
 * - `'duplex_sheet'`: 8 students per 2-page cycle (Fronts page + horizontally mirrored Backs page)
 */
export function generateClientA4IdCardsPdfBytes(payload: Record<string, unknown>): Uint8Array {
  const cards = Array.isArray(payload.cards)
    ? (payload.cards as Array<Record<string, unknown>>)
    : [];
  const schoolName = safeStr(payload.schoolName, DEFAULT_SCHOOL_NAME);
  const schoolSubtitle = safeStr(payload.schoolSubtitle, DEFAULT_SCHOOL_SUBTITLE);
  const academicYear = safeStr(payload.academicYear, '2026-2027');
  const defaultValidity = safeStr(payload.validityLabel, DEFAULT_CARD_VALIDITY_LABEL);
  const layoutMode: CardPrintLayoutMode = resolveCardPrintLayoutMode(payload.printLayoutMode);
  const printedBy = resolvePrintedByStamp(payload);
  const printedAt = safeStr(payload.printedAt, new Date().toLocaleString('en-GB'));
  const logoImage = decodeDataUrlToPdfImage(payload.logoDataUrl);

  const cardW = CARD_DIMENSIONS_MM.width * MM_TO_PT; // 242.65pt
  const cardH = CARD_DIMENSIONS_MM.height * MM_TO_PT; // 153.01pt
  const cardR = CARD_DIMENSIONS_MM.radius * MM_TO_PT; // 7.09pt

  interface PdfSheetPlan {
    kind: 'fold_pair' | 'duplex_front' | 'duplex_back';
    cards: Array<Record<string, unknown>>;
  }

  const sheetPlans: PdfSheetPlan[] = [];
  if (layoutMode === 'duplex_sheet') {
    if (cards.length === 0) {
      sheetPlans.push({ kind: 'duplex_front', cards: [] });
    } else {
      for (let i = 0; i < cards.length; i += 8) {
        const chunk = cards.slice(i, i + 8);
        sheetPlans.push({ kind: 'duplex_front', cards: chunk });
        sheetPlans.push({ kind: 'duplex_back', cards: chunk });
      }
    }
  } else {
    if (cards.length === 0) {
      sheetPlans.push({ kind: 'fold_pair', cards: [] });
    } else {
      for (let i = 0; i < cards.length; i += 4) {
        sheetPlans.push({ kind: 'fold_pair', cards: cards.slice(i, i + 4) });
      }
    }
  }

  const margin = 26;
  const contentW = A4_PORTRAIT.width - margin * 2;
  const totalPages = sheetPlans.length;
  const tenantInitials = getTenantInitials(schoolName);
  const sheetFtrY = A4_PORTRAIT.height - 24;

  const pages = sheetPlans.map((plan, pageIdx) => {
    const page = new PdfPageCanvas(A4_PORTRAIT);

    const headerLabel =
      plan.kind === 'duplex_front'
        ? `${schoolName} - CR80 Duplex Fronts (8/Page) | Flip on Long Edge`
        : plan.kind === 'duplex_back'
          ? `${schoolName} - CR80 Duplex Mirrored Backs (8/Page) | Flip on Long Edge`
          : `${schoolName} - CR80 Both-Sided Fold Pairs (4/Page)`;

    // Sheet Header
    page.drawText(headerLabel, margin, 32, {
      font: 'F2',
      size: 10,
      colorHex: SLATE_900,
      maxWidthPt: contentW * 0.76,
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

    if (plan.cards.length === 0) {
      page.drawText('No ID cards selected for printing.', margin, 80, {
        font: 'F1',
        size: 11,
        colorHex: SLATE_500,
      });
    } else if (plan.kind === 'fold_pair') {
      const pairX = (A4_PORTRAIT.width - cardW * 2) / 2;
      const rowGap = 13;
      const gridTop = 58;

      plan.cards.forEach((card, rowIdx) => {
        const ry = gridTop + rowIdx * (cardH + rowGap);
        const frontX = pairX;
        const backX = pairX + cardW;

        page.withClippedRoundedRect(pairX, ry, cardW * 2, cardH, cardR, () => {
          drawIdCardFront(page, card, frontX, ry, cardW, cardH, cardR, {
            schoolName,
            defaultValidity,
            logoImage,
            drawRoundedOuterBorder: false,
          });
          drawIdCardBack(page, card, backX, ry, cardW, cardH, cardR, {
            drawRoundedOuterBorder: false,
            fallbackInitials: tenantInitials,
          });
        });

        // Center dashed FOLD guide
        page.drawLine(backX, ry + 2, backX, ry + cardH - 2, {
          strokeHex: SLATE_500,
          lineWidth: 0.7,
          dash: '[4 3] 0',
        });
        page.drawRect(backX - 11, ry + cardH / 2 - 5, 22, 10, { fillHex: WHITE });
        page.drawText('FOLD', backX, ry + cardH / 2 + 2.2, {
          font: 'F2',
          size: 5.2,
          colorHex: SLATE_500,
          align: 'center',
        });

        // Outer dashed cut border
        page.drawRoundedRect(pairX, ry, cardW * 2, cardH, {
          radius: cardR,
          strokeHex: SLATE_400,
          lineWidth: 0.8,
          dash: '[3 2] 0',
        });
      });
    } else {
      const colGap = 12 * MM_TO_PT;
      const rowGap = 10 * MM_TO_PT;
      const startX = (A4_PORTRAIT.width - (cardW * 2 + colGap)) / 2;
      const gridHeight = 4 * cardH + 3 * rowGap;
      const startY = 38 + (sheetFtrY - 10 - 38 - gridHeight) / 2;

      if (plan.kind === 'duplex_front') {
        const centerCutX = startX + cardW + colGap / 2;
        const gridBottom = startY + gridHeight;
        page.drawLine(centerCutX, startY - 8, centerCutX, gridBottom + 8, {
          strokeHex: SLATE_300,
          lineWidth: 0.6,
          dash: '[4 3] 0',
        });
        for (let rSep = 1; rSep <= 3; rSep += 1) {
          const cutY = startY + rSep * cardH + (rSep - 1) * rowGap + rowGap / 2;
          page.drawLine(startX - 10, cutY, A4_PORTRAIT.width - startX + 10, cutY, {
            strokeHex: SLATE_300,
            lineWidth: 0.6,
            dash: '[4 3] 0',
          });
        }
      }

      plan.cards.forEach((card, idx) => {
        const rawCol = idx % 2;
        const col = plan.kind === 'duplex_back' ? 1 - rawCol : rawCol;
        const row = Math.floor(idx / 2);
        const cx = startX + col * (cardW + colGap);
        const cy = startY + row * (cardH + rowGap);

        if (plan.kind === 'duplex_front') {
          drawIdCardFront(page, card, cx, cy, cardW, cardH, cardR, {
            schoolName,
            defaultValidity,
            logoImage,
            drawRoundedOuterBorder: true,
            dashedBorder: true,
          });
        } else {
          drawIdCardBack(page, card, cx, cy, cardW, cardH, cardR, {
            drawRoundedOuterBorder: true,
            fallbackInitials: tenantInitials,
          });
        }
      });
    }

    // Sheet Footer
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

  // Keep schoolSubtitle referenced cleanly for any downstream metadata needs
  void schoolSubtitle;

  return assemblePdfDocument(pages);
}
