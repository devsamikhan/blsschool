import { Capacitor } from '@capacitor/core';
import { Homework } from '@/types';
import { deliverPdfOnWeb, detectNativePdfPlatform, saveOrSharePdfNative } from './nativePdfShare';

export interface DiaryPdfInput {
  schoolName?: string;
  className: string;
  studentName: string;
  studentRegNo: string;
  diaryDate: string;
  entries: Homework[];
}

function normalizeTextForPdf(text: string): string {
  return (text || '')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2013\u2014\u2015]/g, '-')
    .replace(/[\u2022\u2023\u25E6\u2043\u2219]/g, '*')
    .replace(/\u2026/g, '...')
    .replace(/\u00A0/g, ' ')
    .replace(/[^\x20-\x7E\n]/g, ' ');
}

function escapePdfText(text: string): string {
  // Strip unsupported non-ASCII glyphs safely so Helvetica Type1 renders reliably
  const ascii = normalizeTextForPdf(text).replace(/[^\x20-\x7E]/g, ' ');
  return ascii.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

function wrapText(text: string, maxChars: number): string[] {
  const safeMax = Math.max(1, maxChars);
  const rawWords = normalizeTextForPdf(text)
    .replace(/\r/g, '')
    .split(/\s+/)
    .filter(Boolean);
  if (rawWords.length === 0) return [''];

  // Split unbroken tokens longer than safeMax so long URLs/words never overflow page margins
  const words: string[] = [];
  for (const w of rawWords) {
    if (w.length <= safeMax) {
      words.push(w);
    } else {
      for (let i = 0; i < w.length; i += safeMax) {
        words.push(w.slice(i, i + safeMax));
      }
    }
  }

  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    if (!current) {
      current = w;
    } else if (current.length + 1 + w.length <= safeMax) {
      current += ` ${w}`;
    } else {
      lines.push(current);
      current = w;
    }
  }
  if (current) lines.push(current);
  return lines;
}

/**
 * Builds a valid multi-page A4 PDF binary organized subject-wise for a student's Daily Home Diary.
 */
export function buildSubjectWiseDiaryPdfBytes(input: DiaryPdfInput): Uint8Array {
  const schoolTitle = input.schoolName || 'BLS School LMS - Daily Home Diary';
  const sortedEntries = [...input.entries].sort((a, b) =>
    (a.subject || '').localeCompare(b.subject || '')
  );

  interface LineSpec {
    text: string;
    bold?: boolean;
    size?: number;
    gapAfter?: number;
  }

  const allLines: LineSpec[] = [];
  const pushWrappedLines = (
    rawText: string,
    maxChars: number,
    options: { bold?: boolean; size?: number; gapAfter?: number; prefix?: string } = {}
  ) => {
    const prefix = options.prefix || '';
    const effectiveMax = Math.max(10, maxChars - prefix.length);
    const wrapped = rawText
      .split('\n')
      .flatMap((para) => wrapText(para, effectiveMax));
    wrapped.forEach((line, idx) => {
      const isLast = idx === wrapped.length - 1;
      allLines.push({
        text: `${prefix}${line}`,
        bold: options.bold,
        size: options.size,
        gapAfter: isLast ? (options.gapAfter ?? 4) : 2,
      });
    });
  };

  pushWrappedLines(schoolTitle, 62, { bold: true, size: 15, gapAfter: 6 });
  pushWrappedLines(
    `Student: ${input.studentName} (${input.studentRegNo})   |   Class: ${input.className}`,
    84,
    { bold: true, size: 10, gapAfter: 4 }
  );
  pushWrappedLines(
    `Diary Date: ${input.diaryDate}   |   Subjects Included: ${sortedEntries.length}`,
    86,
    { size: 9.5, gapAfter: 10 }
  );
  allLines.push({
    text: '------------------------------------------------------------------------------------',
    size: 9,
    gapAfter: 8,
  });

  if (sortedEntries.length === 0) {
    allLines.push({ text: 'No Principal-approved subject homework entries for this view.', size: 10 });
  } else {
    sortedEntries.forEach((hw, idx) => {
      pushWrappedLines(
        `${idx + 1}. SUBJECT: ${(hw.subject || 'GENERAL').toUpperCase()}`,
        76,
        { bold: true, size: 11, gapAfter: 3 }
      );
      pushWrappedLines(`Title: ${hw.title || 'Untitled'}`, 84, {
        bold: true,
        size: 10,
        gapAfter: 2,
        prefix: '   ',
      });

      const bodyText =
        hw.aiSummary?.trim() || hw.description?.trim() || 'See attached teacher instructions.';
      pushWrappedLines(bodyText, 84, {
        size: 9.5,
        gapAfter: 2,
        prefix: '   ',
      });

      const parsedDue = hw.dueDate ? new Date(hw.dueDate) : null;
      const formattedDue =
        parsedDue && !Number.isNaN(parsedDue.getTime())
          ? parsedDue.toLocaleDateString()
          : 'N/A';

      const meta = `Teacher: ${hw.teacherName || 'Faculty'} | Due: ${formattedDue}${
        hw.approvedBy ? ` | Verified by: ${hw.approvedBy}` : ''
      }`;
      pushWrappedLines(meta, 92, {
        size: 8.5,
        gapAfter: 10,
        prefix: '   ',
      });
    });
  }

  // Paginate lines cleanly onto A4 pages (width 595, height 842)
  const pagesContent: string[] = [];
  let cursorY = 795;
  let streamOps: string[] = [];

  const flushPage = () => {
    pagesContent.push(streamOps.join('\n'));
    streamOps = [];
    cursorY = 795;
  };

  for (const spec of allLines) {
    const size = spec.size || 10;
    const step = size + (spec.gapAfter ?? 4);
    if (cursorY - step < 52) {
      flushPage();
    }
    const fontRef = spec.bold ? '/F2' : '/F1';
    streamOps.push(
      `BT ${fontRef} ${size} Tf 45 ${cursorY.toFixed(1)} Td (${escapePdfText(spec.text)}) Tj ET`
    );
    cursorY -= step;
  }
  if (streamOps.length > 0 || pagesContent.length === 0) {
    flushPage();
  }

  // Assemble PDF objects:
  // 1: Catalog, 2: Pages, 3: F1 Helvetica, 4: F2 Helvetica-Bold, then pairs of (Page, ContentStream)
  const objects: string[] = [];
  objects.push('1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj');

  const pageObjNums: number[] = [];
  for (let i = 0; i < pagesContent.length; i++) {
    pageObjNums.push(5 + i * 2);
  }
  objects.push(
    `2 0 obj << /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${pagesContent.length} >> endobj`
  );
  objects.push('3 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj');
  objects.push('4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >> endobj');

  pagesContent.forEach((stream, i) => {
    const pageId = 5 + i * 2;
    const contentId = pageId + 1;
    objects.push(
      `${pageId} 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentId} 0 R >> endobj`
    );
    objects.push(
      `${contentId} 0 obj << /Length ${stream.length} >>\nstream\n${stream}\nendstream\nendobj`
    );
  });

  const encoder = new TextEncoder();
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj + '\n';
  }
  const xrefOffset = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`;
  return encoder.encode(pdf);
}

/**
 * Detects Android Capacitor native shell or Android WebView environments
 * where popup windows or blob downloads may behave differently.
 */
export function isAndroidWebViewEnvironment(): boolean {
  try {
    if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') {
      return true;
    }
  } catch {
    /* ignore non-Capacitor runtime */
  }
  return (
    typeof navigator !== 'undefined' &&
    /\bAndroid\b/i.test(navigator.userAgent) &&
    /\bwv\b/i.test(navigator.userAgent)
  );
}

/**
 * Triggers cross-platform download/save of the generated subject-wise Daily Home Diary PDF.
 */
export function downloadSubjectWiseDiaryPdf(input: DiaryPdfInput): string {
  const bytes = buildSubjectWiseDiaryPdfBytes(input);
  const safeReg = (input.studentRegNo || 'student').replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeDate = (input.diaryDate || new Date().toISOString().split('T')[0]).replace(/[^0-9-]/g, '');
  const filename = `BLS_Home_Diary_${safeReg}_${safeDate}.pdf`;

  const platform = detectNativePdfPlatform();
  if (platform === 'tauri') {
    void saveOrSharePdfNative(bytes, {
      filename,
      title: `BLS Home Diary - ${input.studentName}`,
      openAfterSave: true,
      openInBrowser: true,
      action: 'open',
    });
    return filename;
  }
  if (platform === 'android') {
    void saveOrSharePdfNative(bytes, {
      filename,
      title: `BLS Home Diary - ${input.studentName}`,
      openAfterSave: false,
      action: 'save',
    });
    return filename;
  }

  deliverPdfOnWeb(bytes, filename, 'save');
  return filename;
}

/**
 * Exports subject-wise diary PDF:
 * - Android APK (Capacitor): direct download to Downloads/BLS School with toast confirmation.
 * - Windows Desktop EXE (Tauri): saves and opens directly in external browser (NOT inside WebView).
 * - Web Browser / PWA (including Android WebView): opens in a new `_blank` tab with 60s revoke delay,
 *   falling back to direct download if popup blocked.
 */
export function exportSubjectWiseDiaryPdf(input: DiaryPdfInput): {
  filename: string;
  outcome: 'opened' | 'downloaded' | 'blocked-fallback';
} {
  const safeReg = (input.studentRegNo || 'student').replace(/[^a-zA-Z0-9_-]/g, '_');
  const safeDate = (input.diaryDate || new Date().toISOString().split('T')[0]).replace(/[^0-9-]/g, '');
  const filename = `BLS_Home_Diary_${safeReg}_${safeDate}.pdf`;

  const platform = detectNativePdfPlatform();
  if (platform === 'android') {
    const bytes = buildSubjectWiseDiaryPdfBytes(input);
    void saveOrSharePdfNative(bytes, {
      filename,
      title: `BLS Home Diary - ${input.studentName}`,
      text: `Daily Home Diary for ${input.studentName} (${input.className}) — ${input.diaryDate}`,
      shareToWhatsApp: false,
      openAfterSave: false,
      action: 'save',
    });
    return { filename, outcome: 'downloaded' };
  }

  if (platform === 'tauri') {
    const bytes = buildSubjectWiseDiaryPdfBytes(input);
    void saveOrSharePdfNative(bytes, {
      filename,
      title: `BLS Home Diary - ${input.studentName}`,
      openAfterSave: true,
      openInBrowser: true,
      action: 'open',
    });
    return { filename, outcome: 'opened' };
  }

  const bytes = buildSubjectWiseDiaryPdfBytes(input);
  const webRes = deliverPdfOnWeb(bytes, filename, 'open');
  if (webRes.method === 'web_new_tab') {
    return { filename, outcome: 'opened' };
  }
  if (webRes.method === 'web_download_fallback') {
    return { filename, outcome: 'blocked-fallback' };
  }
  return { filename, outcome: 'downloaded' };
}
