import type { AttendanceRecord, Class, StudentAttendance, User } from '@/types';
import {
  ATTENDANCE_WINDOW_END_LABEL,
  ATTENDANCE_WINDOW_START_LABEL,
} from '@/lib/attendance/qrAttendanceEngine';
import { isTeacherAttendanceRecord } from '@/lib/attendance/teacherAttendanceEngine';
import {
  BUNDLED_DEFAULT_LOGO_PATH,
  DEFAULT_SCHOOL_NAME,
  getTenantInitials,
} from '@/lib/pdf/idCardSpec';
import { printHtmlContentSafely, type PrintBridgeResult } from '@/lib/pdf/printBridge';
import { formatRoleLabel, resolveCurrentPrintActor } from '@/lib/pdf/pythonPrintClient';
import { isActiveEnrolledStudent } from '@/lib/teacher/teacherScope';

export interface WholeSchoolDailyAttendanceParams {
  schoolName?: string;
  schoolLogoUrl?: string;
  date: string;
  classes: Class[];
  students: User[];
  attendanceRecords: AttendanceRecord[];
  printedByName?: string;
  printedByRole?: string;
  approvalLabel?: string;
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

function formatDisplayDate(ymd: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec((ymd || '').trim());
  if (!m) return ymd || '—';
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  if (Number.isNaN(d.getTime())) return ymd;
  return d.toLocaleDateString('en-GB', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });
}

function formatClassTitle(cls: Class): string {
  const section = (cls.section || '').trim();
  return section ? `${cls.name} (${section})` : cls.name;
}

function getStatusBadgeMeta(status?: StudentAttendance['status']): {
  code: string;
  cls: string;
} {
  switch (status) {
    case 'present':
      return { code: 'P', cls: 'st-p' };
    case 'absent':
      return { code: 'A', cls: 'st-a' };
    case 'late':
      return { code: 'L', cls: 'st-l' };
    case 'leave':
      return { code: 'LV', cls: 'st-lv' };
    default:
      return { code: '—', cls: 'st-u' };
  }
}

interface ReportRow {
  regNo: string;
  name: string;
  status?: StudentAttendance['status'];
  time: string;
}

interface ClassBlock {
  classId: string;
  title: string;
  present: number;
  absent: number;
  late: number;
  leave: number;
  rows: ReportRow[];
}

/**
 * Builds a single-A4-page (`@page { size: A4 portrait; margin: 8mm; }`), CSP-safe
 * whole-school daily attendance report HTML document with zero `<script>` tags.
 * Automatically scales grid columns (2 or 3) and typography so the full school fits on one sheet.
 */
export function buildWholeSchoolDailyAttendanceHtml(
  params: WholeSchoolDailyAttendanceParams
): string {
  const actor = resolveCurrentPrintActor();
  const schoolName = (params.schoolName || '').trim() || DEFAULT_SCHOOL_NAME;
  const logoUrl = sanitizeLogoUrl(params.schoolLogoUrl);
  const monogram = getTenantInitials(schoolName) || 'BLS';
  const printedByName = (params.printedByName || '').trim() || actor.name || 'Administrator';
  const printedByRole = formatRoleLabel(params.printedByRole || actor.role || 'staff');
  const printedAt = new Date().toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
  const dateDisplay = formatDisplayDate(params.date);
  const approvalLabel = (params.approvalLabel || '').trim();

  // Strictly exclude teacher attendance records
  const studentRecordsForDate = (params.attendanceRecords || []).filter(
    (rec) => !isTeacherAttendanceRecord(rec) && rec.date === params.date
  );

  const recordByClassId = new Map<string, AttendanceRecord>();
  for (const rec of studentRecordsForDate) {
    if (!rec?.classId) continue;
    recordByClassId.set(rec.classId, rec);
  }

  const activeStudents = (params.students || []).filter(isActiveEnrolledStudent);
  const studentsByClassId = new Map<string, User[]>();
  for (const stu of activeStudents) {
    if (!stu.classId) continue;
    const list = studentsByClassId.get(stu.classId) || [];
    list.push(stu);
    studentsByClassId.set(stu.classId, list);
  }

  const orderedClasses: Class[] = [...(params.classes || [])].filter(
    (c) => c && c.id && c.id !== '__TEACHER_ATTENDANCE__'
  );
  const knownClassIds = new Set(orderedClasses.map((c) => c.id));
  for (const rec of studentRecordsForDate) {
    if (rec.classId && !knownClassIds.has(rec.classId)) {
      orderedClasses.push({
        id: rec.classId,
        name: rec.className || rec.classId,
        section: '',
        maxStudents: 0,
        createdAt: '',
      });
      knownClassIds.add(rec.classId);
    }
  }

  let totalStudents = 0;
  let totalPresent = 0;
  let totalAbsent = 0;
  let totalLate = 0;
  let totalLeave = 0;

  const classBlocks: ClassBlock[] = [];

  for (const cls of orderedClasses) {
    const classStudents = studentsByClassId.get(cls.id) || [];
    const rec = recordByClassId.get(cls.id);
    const entryByStudentId = new Map<string, StudentAttendance>();
    for (const entry of rec?.records || []) {
      if (entry?.studentId) entryByStudentId.set(entry.studentId, entry);
    }

    if (classStudents.length === 0 && entryByStudentId.size === 0) continue;

    const rows: ReportRow[] = [];
    const coveredIds = new Set<string>();

    const sortedStudents = [...classStudents].sort((a, b) => {
      const regA = (a.regNo || a.schoolId || '').trim();
      const regB = (b.regNo || b.schoolId || '').trim();
      return regA.localeCompare(regB, undefined, { numeric: true }) || a.name.localeCompare(b.name);
    });

    for (const stu of sortedStudents) {
      coveredIds.add(stu.id);
      const entry = entryByStudentId.get(stu.id);
      rows.push({
        regNo: (stu.regNo || stu.schoolId || entry?.regNo || '—').trim(),
        name: (stu.name || entry?.studentName || 'Student').trim(),
        status: entry?.status,
        time: (entry?.checkInTime || '').trim() || '—',
      });
    }

    for (const [sid, entry] of entryByStudentId.entries()) {
      if (coveredIds.has(sid)) continue;
      rows.push({
        regNo: (entry.regNo || '—').trim(),
        name: (entry.studentName || 'Student').trim(),
        status: entry.status,
        time: (entry.checkInTime || '').trim() || '—',
      });
    }

    let cP = 0;
    let cA = 0;
    let cL = 0;
    let cLV = 0;
    for (const row of rows) {
      totalStudents += 1;
      if (row.status === 'present') {
        cP += 1;
        totalPresent += 1;
      } else if (row.status === 'absent') {
        cA += 1;
        totalAbsent += 1;
      } else if (row.status === 'late') {
        cL += 1;
        totalLate += 1;
      } else if (row.status === 'leave') {
        cLV += 1;
        totalLeave += 1;
      }
    }

    classBlocks.push({
      classId: cls.id,
      title: formatClassTitle(cls),
      present: cP,
      absent: cA,
      late: cL,
      leave: cLV,
      rows,
    });
  }

  const attendancePct =
    totalStudents > 0
      ? Math.round(((totalPresent + totalLate) / totalStudents) * 100)
      : 0;

  // Dynamic density scaling so whole school fits cleanly on ONE A4 portrait sheet
  const isTripleCol = totalStudents > 160;
  const isCompact = totalStudents > 120 && !isTripleCol;
  const gridCols = isTripleCol ? 3 : 2;
  const bodyFontPx = isTripleCol ? 6.4 : isCompact ? 7.2 : 8.1;
  const rowPadY = isTripleCol ? 1.0 : isCompact ? 1.4 : 2.1;
  const rowPadX = isTripleCol ? 2.5 : 3.5;
  const classGapPx = isTripleCol ? 4 : isCompact ? 5 : 7;
  const headerFontPx = isTripleCol ? 7.0 : isCompact ? 7.8 : 8.6;
  const badgeFontPx = isTripleCol ? 6.0 : isCompact ? 6.6 : 7.2;

  const classBlocksHtml =
    classBlocks.length === 0
      ? `<div class="empty-state">No student attendance records or active students found for ${escapeHtml(dateDisplay)}.</div>`
      : classBlocks
          .map((block) => {
            const rowsHtml = block.rows
              .map((row) => {
                const badge = getStatusBadgeMeta(row.status);
                return `<tr>
  <td class="col-reg">${escapeHtml(row.regNo)}</td>
  <td class="col-name">${escapeHtml(row.name)}</td>
  <td class="col-st"><span class="badge ${badge.cls}">${escapeHtml(badge.code)}</span></td>
  <td class="col-time">${escapeHtml(row.time)}</td>
</tr>`;
              })
              .join('');

            return `<section class="class-block">
  <div class="class-header">
    <span class="class-title">${escapeHtml(block.title)}</span>
    <span class="class-counts">P:${block.present} · A:${block.absent} · L:${block.late} · LV:${block.leave}</span>
  </div>
  <table class="stu-table">
    <thead>
      <tr>
        <th class="col-reg">Reg No</th>
        <th class="col-name">Student Name</th>
        <th class="col-st">St</th>
        <th class="col-time">Time</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
</section>`;
          })
          .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(schoolName)} — Daily Attendance Report (${escapeHtml(params.date)})</title>
  <style>
    @page {
      size: A4 portrait;
      margin: 8mm;
    }
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
    }
    html, body {
      width: 100%;
      background: #ffffff;
      color: #0f172a;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    .sheet {
      width: 100%;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .report-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      border-bottom: 2px solid #0f172a;
      padding-bottom: 5px;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
    }
    .logo-box {
      width: 34px;
      height: 34px;
      border-radius: 6px;
      border: 1px solid #cbd5e1;
      background: #f8fafc;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
      font-weight: 800;
      font-size: 11px;
      color: #0f172a;
      flex-shrink: 0;
    }
    .logo-box img {
      width: 100%;
      height: 100%;
      object-fit: contain;
    }
    .brand-text {
      min-width: 0;
    }
    .school-name {
      font-size: 13px;
      font-weight: 800;
      letter-spacing: -0.01em;
      color: #0f172a;
      line-height: 1.15;
    }
    .report-title {
      font-size: 9px;
      font-weight: 700;
      letter-spacing: 0.08em;
      color: #334155;
      margin-top: 1px;
    }
    .meta-right {
      text-align: right;
      flex-shrink: 0;
    }
    .meta-date {
      font-size: 9.5px;
      font-weight: 700;
      color: #0f172a;
    }
    .meta-badges {
      display: flex;
      justify-content: flex-end;
      gap: 4px;
      margin-top: 2px;
      flex-wrap: wrap;
    }
    .pill {
      font-size: 7.2px;
      font-weight: 700;
      padding: 1.5px 5px;
      border-radius: 999px;
      border: 1px solid #cbd5e1;
      background: #f1f5f9;
      color: #1e293b;
      white-space: nowrap;
    }
    .pill-approval {
      background: #ecfdf5;
      border-color: #6ee7b7;
      color: #065f46;
    }
    .summary-bar {
      display: grid;
      grid-template-columns: repeat(6, 1fr);
      gap: 4px;
    }
    .sum-cell {
      border: 1px solid #cbd5e1;
      border-radius: 4px;
      padding: 3px 4px;
      text-align: center;
      background: #f8fafc;
    }
    .sum-label {
      font-size: 6.5px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      color: #475569;
    }
    .sum-val {
      font-size: 11px;
      font-weight: 800;
      line-height: 1.15;
      font-variant-numeric: tabular-nums;
      color: #0f172a;
    }
    .sum-p .sum-val { color: #047857; }
    .sum-a .sum-val { color: #be123c; }
    .sum-l .sum-val { color: #b45309; }
    .sum-lv .sum-val { color: #1d4ed8; }
    .sum-pct {
      background: #0f172a;
      border-color: #0f172a;
    }
    .sum-pct .sum-label { color: #cbd5e1; }
    .sum-pct .sum-val { color: #ffffff; }
    .classes-grid {
      display: grid;
      grid-template-columns: repeat(${gridCols}, minmax(0, 1fr));
      gap: ${classGapPx}px;
      align-items: start;
    }
    .class-block {
      border: 1px solid #cbd5e1;
      border-radius: 4px;
      overflow: hidden;
      break-inside: avoid;
      page-break-inside: avoid;
      background: #ffffff;
    }
    .class-header {
      background: #1e293b;
      color: #ffffff;
      padding: 2.5px 4px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 4px;
      font-size: ${headerFontPx}px;
      font-weight: 700;
    }
    .class-title {
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .class-counts {
      font-size: ${Math.max(5.8, headerFontPx - 1.1)}px;
      font-weight: 600;
      color: #e2e8f0;
      white-space: nowrap;
      font-variant-numeric: tabular-nums;
    }
    .stu-table {
      width: 100%;
      border-collapse: collapse;
      table-layout: fixed;
      font-size: ${bodyFontPx}px;
      line-height: 1.15;
    }
    .stu-table thead th {
      background: #f1f5f9;
      color: #334155;
      font-weight: 700;
      font-size: ${Math.max(5.6, bodyFontPx - 0.8)}px;
      text-transform: uppercase;
      border-bottom: 1px solid #cbd5e1;
      padding: ${rowPadY}px ${rowPadX}px;
      text-align: left;
    }
    .stu-table tbody tr {
      border-bottom: 0.5px solid #e2e8f0;
    }
    .stu-table tbody tr:last-child {
      border-bottom: none;
    }
    .stu-table tbody tr:nth-child(even) {
      background: #f8fafc;
    }
    .stu-table td {
      padding: ${rowPadY}px ${rowPadX}px;
      vertical-align: middle;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .col-reg { width: ${isTripleCol ? '26%' : '25%'}; font-variant-numeric: tabular-nums; color: #475569; }
    .col-name { width: ${isTripleCol ? '42%' : '45%'}; font-weight: 600; color: #0f172a; }
    .col-st { width: 11%; text-align: center !important; }
    .col-time { width: ${isTripleCol ? '21%' : '19%'}; text-align: right !important; font-variant-numeric: tabular-nums; color: #334155; }
    .badge {
      display: inline-block;
      min-width: 14px;
      padding: 0.5px 2.5px;
      border-radius: 3px;
      font-size: ${badgeFontPx}px;
      font-weight: 800;
      text-align: center;
      line-height: 1.1;
    }
    .st-p { background: #dcfce7; color: #166534; border: 0.5px solid #86efac; }
    .st-a { background: #ffe4e6; color: #9f1239; border: 0.5px solid #fda4af; }
    .st-l { background: #fef3c7; color: #92400e; border: 0.5px solid #fcd34d; }
    .st-lv { background: #dbeafe; color: #1e40af; border: 0.5px solid #93c5fd; }
    .st-u { background: #f1f5f9; color: #64748b; border: 0.5px solid #cbd5e1; }
    .empty-state {
      grid-column: 1 / -1;
      border: 1px dashed #cbd5e1;
      border-radius: 6px;
      padding: 18px;
      text-align: center;
      font-size: 10px;
      color: #64748b;
    }
    .report-footer {
      margin-top: 6px;
      padding-top: 5px;
      border-top: 1px solid #cbd5e1;
      display: flex;
      align-items: flex-end;
      justify-content: space-between;
      font-size: 7.5px;
      color: #475569;
    }
    .sig-box {
      text-align: center;
      min-width: 130px;
    }
    .sig-line {
      border-bottom: 1px solid #0f172a;
      height: 16px;
      margin-bottom: 2px;
    }
    .sig-label {
      font-weight: 700;
      color: #0f172a;
      font-size: 7.5px;
    }
  </style>
</head>
<body>
  <div class="sheet">
    <header class="report-header">
      <div class="brand">
        <div class="logo-box">
          <img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(monogram)}" data-fallback="${escapeHtml(monogram)}" />
        </div>
        <div class="brand-text">
          <div class="school-name">${escapeHtml(schoolName)}</div>
          <div class="report-title">DAILY SCHOOL ATTENDANCE REPORT</div>
        </div>
      </div>
      <div class="meta-right">
        <div class="meta-date">${escapeHtml(dateDisplay)}</div>
        <div class="meta-badges">
          <span class="pill">Window: ${escapeHtml(ATTENDANCE_WINDOW_START_LABEL)} – ${escapeHtml(ATTENDANCE_WINDOW_END_LABEL)}</span>
          ${approvalLabel ? `<span class="pill pill-approval">${escapeHtml(approvalLabel)}</span>` : ''}
        </div>
      </div>
    </header>

    <section class="summary-bar">
      <div class="sum-cell">
        <div class="sum-label">Total</div>
        <div class="sum-val">${totalStudents}</div>
      </div>
      <div class="sum-cell sum-p">
        <div class="sum-label">Present</div>
        <div class="sum-val">${totalPresent}</div>
      </div>
      <div class="sum-cell sum-a">
        <div class="sum-label">Absent</div>
        <div class="sum-val">${totalAbsent}</div>
      </div>
      <div class="sum-cell sum-l">
        <div class="sum-label">Late</div>
        <div class="sum-val">${totalLate}</div>
      </div>
      <div class="sum-cell sum-lv">
        <div class="sum-label">Leave</div>
        <div class="sum-val">${totalLeave}</div>
      </div>
      <div class="sum-cell sum-pct">
        <div class="sum-label">Attendance %</div>
        <div class="sum-val">${attendancePct}%</div>
      </div>
    </section>

    <main class="classes-grid">
      ${classBlocksHtml}
    </main>

    <footer class="report-footer">
      <div>
        <div><strong>Printed By:</strong> ${escapeHtml(printedByName)} (${escapeHtml(printedByRole)}) · ${escapeHtml(printedAt)}</div>
        <div>Key: <strong>P</strong>=Present · <strong>A</strong>=Absent · <strong>L</strong>=Late · <strong>LV</strong>=Leave · <strong>—</strong>=Unmarked</div>
      </div>
      <div class="sig-box">
        <div class="sig-line"></div>
        <div class="sig-label">Principal Signature</div>
      </div>
    </footer>
  </div>
</body>
</html>`;
}

function triggerDirectHtmlDownload(html: string, filename: string): boolean {
  if (
    typeof document === 'undefined' ||
    typeof URL === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return false;
  }
  try {
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    if (typeof URL.revokeObjectURL === 'function') {
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Generates and prints the single-A4-page whole-school daily attendance report
 * using the zero-popup `printHtmlContentSafely` bridge, with guaranteed direct
 * `.html` download fallback when printing is unavailable/blocked.
 */
export function printWholeSchoolDailyAttendanceReport(
  params: WholeSchoolDailyAttendanceParams
): PrintBridgeResult {
  const html = buildWholeSchoolDailyAttendanceHtml(params);
  const safeDate = (params.date || 'today').replace(/[^0-9A-Za-z_-]+/g, '_');
  const fallbackFilename = `whole_school_attendance_${safeDate}.html`;
  const res = printHtmlContentSafely(html, {
    title: `${params.schoolName || DEFAULT_SCHOOL_NAME} Daily Attendance ${safeDate}`,
    downloadFallbackFilename: fallbackFilename,
  });
  if (!res.ok) {
    if (triggerDirectHtmlDownload(html, fallbackFilename)) {
      return { ok: true, method: 'download', reason: res.reason };
    }
  }
  return res;
}
