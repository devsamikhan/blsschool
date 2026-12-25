import React, { useMemo, useRef, useState } from 'react';
import { Class, User } from '@/types';
import { AppModal } from '@/components/common/AppModal';
import { Button } from '@/components/ui/button';
import {
  BulkImportTemplateMode,
  ExecuteBulkUserImportResult,
  buildCsvTemplate,
  executeBulkUserImport,
  parseUsersCsvText,
  validateBulkUserRows,
} from '@/lib/users/bulkUserImport';
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardPaste,
  Download,
  FileSpreadsheet,
  GraduationCap,
  Loader2,
  Trash2,
  Upload,
  Users,
  XCircle,
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';

export interface BulkUserImportModalProps {
  isOpen: boolean;
  onClose: () => void;
  existingUsers: User[];
  classes: Class[];
  actorName?: string;
  actorRole?: string;
  tenantId?: string;
  onImportComplete?: (createdUsers: User[]) => void;
}

export function BulkUserImportModal({
  isOpen,
  onClose,
  existingUsers,
  classes,
  actorName = 'System Admin',
  actorRole = 'admin',
  tenantId,
  onImportComplete,
}: BulkUserImportModalProps) {
  const [templateMode, setTemplateMode] = useState<BulkImportTemplateMode>('student');
  const [rawText, setRawText] = useState('');
  const [selectedFileName, setSelectedFileName] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'valid' | 'warning' | 'error'>('all');
  const [isImporting, setIsImporting] = useState(false);
  const [importProgress, setImportProgress] = useState<string>('');
  const [importResult, setImportResult] = useState<ExecuteBulkUserImportResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const parsed = useMemo(() => parseUsersCsvText(rawText), [rawText]);

  const validated = useMemo(() => {
    return validateBulkUserRows({
      rows: parsed.rows,
      existingUsers,
      classes,
      defaultRole: templateMode === 'student' ? 'student' : 'teacher',
    });
  }, [parsed.rows, existingUsers, classes, templateMode]);

  const visibleRows = useMemo(() => {
    if (statusFilter === 'all') return validated.rows;
    return validated.rows.filter((r) => r.status === statusFilter);
  }, [validated.rows, statusFilter]);

  const handleDownloadTemplate = (mode: BulkImportTemplateMode) => {
    const csv = buildCsvTemplate(mode);
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download =
      mode === 'student' ? 'BLS_Student_Import_Template.csv' : 'BLS_Staff_Import_Template.csv';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast.success(
      `Downloaded ${mode === 'student' ? 'Student Roster' : 'Staff / Teacher'} CSV template`
    );
  };

  const handleLoadSampleIntoEditor = () => {
    setRawText(buildCsvTemplate(templateMode));
    setSelectedFileName(
      templateMode === 'student' ? 'Sample_Student_Roster.csv' : 'Sample_Staff_Roster.csv'
    );
    setImportResult(null);
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const content = await file.text();
      setRawText(content);
      setSelectedFileName(file.name);
      setImportResult(null);
      toast.success(`Loaded ${file.name}`);
    } catch {
      toast.error('Unable to read the selected file.');
    } finally {
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  const handleClear = () => {
    setRawText('');
    setSelectedFileName('');
    setStatusFilter('all');
    setImportResult(null);
    setImportProgress('');
  };

  const handleExecuteImport = async () => {
    if (validated.summary.importable === 0 || isImporting) return;

    setIsImporting(true);
    setImportResult(null);
    setImportProgress(`Importing ${validated.summary.importable} user(s)...`);

    try {
      const result = await executeBulkUserImport({
        validRows: validated.rows,
        existingUsers,
        classes,
        actorName,
        actorRole,
        tenantId,
      });

      setImportResult(result);
      setImportProgress('');

      if (result.created.length > 0) {
        toast.success(`Successfully imported ${result.created.length} user(s).`);
        onImportComplete?.(result.created);
      }
      if (result.failed.length > 0) {
        toast.error(`${result.failed.length} row(s) failed during import.`);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Bulk import failed unexpectedly.';
      toast.error(msg);
    } finally {
      setIsImporting(false);
      setImportProgress('');
    }
  };

  const handleDownloadIssuedCredentials = () => {
    const creds = importResult?.issuedCredentials;
    if (!creds || creds.length === 0) return;

    const escapeCell = (val: string) => {
      const safe = val ?? '';
      return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
    };

    const headers = [
      'Name',
      'Role',
      'School_ID',
      'Reg_No',
      'Phone',
      'Password',
      'PIN_4Digit',
    ];
    const rows = creds.map((c) =>
      [
        c.name || '',
        c.role || '',
        c.schoolId || '',
        c.regNo || '',
        c.phone || '',
        c.issuedPassword || '',
        c.issuedPin || '',
      ]
        .map(escapeCell)
        .join(',')
    );

    const csv = [headers.join(','), ...rows].join('\r\n');
    const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `BLS_Issued_Credentials_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 5000);
    toast.success(`Downloaded credentials CSV for ${creds.length} imported user(s).`);
  };

  const modalFooter = (
    <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2.5">
      <div className="text-xs text-slate-500 dark:text-slate-400 tabular-nums min-w-0 break-words">
        {importProgress ||
          (validated.summary.total > 0
            ? `${validated.summary.importable} of ${validated.summary.total} ready (errors skipped).`
            : 'Upload CSV/TSV or paste rows to preview.')}
      </div>

      <div className="flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-2 w-full sm:w-auto shrink-0">
        <Button
          type="button"
          variant="outline"
          className="w-full sm:w-auto min-h-[44px] h-auto py-2.5 px-4 whitespace-normal text-center leading-tight"
          onClick={onClose}
          disabled={isImporting}
        >
          Close
        </Button>
        <Button
          type="button"
          className="w-full sm:w-auto min-h-[44px] h-auto py-2.5 px-4 gap-2 whitespace-normal text-center leading-tight"
          disabled={validated.summary.importable === 0 || isImporting}
          onClick={handleExecuteImport}
        >
          {isImporting ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin shrink-0" />
              <span>Importing...</span>
            </>
          ) : (
            <>
              <Upload className="h-4 w-4 shrink-0" />
              <span>Import Valid Users ({validated.summary.importable})</span>
            </>
          )}
        </Button>
      </div>
    </div>
  );

  return (
    <AppModal
      isOpen={isOpen}
      onClose={() => {
        if (!isImporting) onClose();
      }}
      title="Bulk User Import (CSV / Excel)"
      subtitle="Upload CSV/TSV or paste Excel rows. PK phones auto-format to +923."
      maxWidth="5xl"
      footer={modalFooter}
    >
      <div className="space-y-4">
        {/* Template Mode Switcher & Template Download */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/40 p-3 shadow-sm">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              aria-pressed={templateMode === 'student'}
              onClick={() => setTemplateMode('student')}
              className={cn(
                'min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-2 transition-colors',
                templateMode === 'student'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
              )}
            >
              <GraduationCap className="h-4 w-4 shrink-0" />
              Student Roster
            </button>
            <button
              type="button"
              aria-pressed={templateMode === 'staff'}
              onClick={() => setTemplateMode('staff')}
              className={cn(
                'min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold inline-flex items-center gap-2 transition-colors',
                templateMode === 'staff'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
              )}
            >
              <Users className="h-4 w-4 shrink-0" />
              Staff / Teacher
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="min-h-[44px] gap-1.5"
              onClick={() => handleDownloadTemplate(templateMode)}
            >
              <Download className="h-4 w-4" />
              Download {templateMode === 'student' ? 'Student' : 'Staff'} CSV
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-[44px] gap-1.5 text-indigo-600 dark:text-indigo-400"
              onClick={handleLoadSampleIntoEditor}
            >
              <FileSpreadsheet className="h-4 w-4" />
              Load Sample
            </Button>
          </div>
        </div>

        {/* File Upload & Excel Paste Area */}
        <div className="grid grid-cols-1 gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2 min-w-0">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 inline-flex flex-wrap items-center gap-1.5 min-w-0 max-w-full">
              <ClipboardPaste className="h-4 w-4 text-indigo-500 shrink-0" />
              <span>CSV / TSV File or Paste Rows</span>
              {selectedFileName && (
                <span className="inline-block max-w-full truncate px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 text-[11px] font-medium">
                  {selectedFileName}
                </span>
              )}
            </label>

            <div className="flex items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept=".csv,.tsv,.txt"
                onChange={handleFileChange}
                className="hidden"
                aria-label="Upload CSV or TSV file"
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-[44px] gap-1.5"
                onClick={() => fileInputRef.current?.click()}
              >
                <Upload className="h-4 w-4" />
                Choose .csv / .tsv
              </Button>
              {rawText && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="min-h-[44px] gap-1 text-rose-600 dark:text-rose-400"
                  onClick={handleClear}
                >
                  <Trash2 className="h-4 w-4" />
                  Clear
                </Button>
              )}
            </div>
          </div>

          <textarea
            value={rawText}
            onChange={(e) => {
              setRawText(e.target.value);
              setImportResult(null);
            }}
            rows={5}
            placeholder={
              templateMode === 'student'
                ? 'Paste from Excel or CSV here...\nname,role,class,father_name,phone,whatsapp,discount_type,monthly_fee\nMuhammad Bilal,student,Class 5 (A),Haji Abdul Rehman,03001234567,0300-1234567,None,3000'
                : 'Paste from Excel or CSV here...\nname,role,designation,class,phone,email,monthly_salary\nUstad Tariq Mahmood,teacher,Senior Math Teacher,Class 5 (A),03001122334,tariq@blsschool.edu.pk,38000'
            }
            className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-base sm:text-xs font-mono text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
        </div>

        {/* Summary Chips */}
        {validated.summary.total > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                aria-pressed={statusFilter === 'all'}
                onClick={() => setStatusFilter('all')}
                className={cn(
                  'min-h-[40px] px-3 py-1.5 rounded-full text-xs font-semibold tabular-nums border transition-colors',
                  statusFilter === 'all'
                    ? 'bg-slate-900 text-white border-slate-900 dark:bg-slate-100 dark:text-slate-900'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                )}
              >
                Total: {validated.summary.total}
              </button>
              <button
                type="button"
                aria-pressed={statusFilter === 'valid'}
                onClick={() => setStatusFilter('valid')}
                className={cn(
                  'min-h-[40px] px-3 py-1.5 rounded-full text-xs font-semibold tabular-nums border inline-flex items-center gap-1.5 transition-colors',
                  statusFilter === 'valid'
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                )}
              >
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
                Valid: {validated.summary.valid}
              </button>
              <button
                type="button"
                aria-pressed={statusFilter === 'warning'}
                onClick={() => setStatusFilter('warning')}
                className={cn(
                  'min-h-[40px] px-3 py-1.5 rounded-full text-xs font-semibold tabular-nums border inline-flex items-center gap-1.5 transition-colors',
                  statusFilter === 'warning'
                    ? 'bg-amber-600 text-white border-amber-600'
                    : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                )}
              >
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                Warnings: {validated.summary.warning}
              </button>
              <button
                type="button"
                aria-pressed={statusFilter === 'error'}
                onClick={() => setStatusFilter('error')}
                className={cn(
                  'min-h-[40px] px-3 py-1.5 rounded-full text-xs font-semibold tabular-nums border inline-flex items-center gap-1.5 transition-colors',
                  statusFilter === 'error'
                    ? 'bg-rose-600 text-white border-rose-600'
                    : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                )}
              >
                <XCircle className="h-3.5 w-3.5 shrink-0" />
                Errors: {validated.summary.error}
              </button>
            </div>

            <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
              Format: {parsed.delimiter === '\t' ? 'Tab-Separated (Excel TSV)' : 'Comma-Separated (CSV)'}
            </span>
          </div>
        )}

        {/* Interactive Preview Cards (Mobile < md) & Table (Desktop md+) */}
        {validated.summary.total > 0 && (
          <div className="rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
            {/* Mobile Stacked Preview Cards */}
            <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-slate-900">
              {visibleRows.map((row) => (
                <div
                  key={row.rowNumber}
                  className={cn(
                    'p-3 space-y-2 text-xs min-w-0',
                    row.status === 'error' && 'bg-rose-50/40 dark:bg-rose-950/20',
                    row.status === 'warning' && 'bg-amber-50/30 dark:bg-amber-950/10'
                  )}
                >
                  <div className="flex items-start justify-between gap-2 min-w-0">
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-mono tabular-nums text-[10px] font-bold text-slate-500 dark:text-slate-400">
                          #{row.rowNumber}
                        </span>
                        <span className="font-bold text-slate-900 dark:text-slate-100 break-words">
                          {row.normalized.name || <span className="text-rose-500 italic">Missing</span>}
                        </span>
                      </div>
                      {(row.normalized.fatherName || row.normalized.designation) && (
                        <div className="text-[11px] text-slate-500 dark:text-slate-400 break-words">
                          {row.normalized.fatherName || row.normalized.designation}
                        </div>
                      )}
                    </div>
                    <span
                      className={cn(
                        'inline-flex shrink-0 items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase',
                        row.status === 'valid' &&
                          'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
                        row.status === 'warning' &&
                          'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
                        row.status === 'error' &&
                          'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300'
                      )}
                    >
                      {row.status === 'valid' && <CheckCircle2 className="h-3 w-3" />}
                      {row.status === 'warning' && <AlertTriangle className="h-3 w-3" />}
                      {row.status === 'error' && <XCircle className="h-3 w-3" />}
                      {row.status}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-2 text-[11px] pt-1 border-t border-slate-100 dark:border-slate-800/70">
                    <div className="min-w-0">
                      <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 block">Role / Class</span>
                      <span className="capitalize text-slate-700 dark:text-slate-300 font-medium break-words">
                        {row.normalized.role}
                        {row.normalized.classLabel ? ` • ${row.normalized.classLabel}` : ''}
                      </span>
                    </div>
                    <div className="min-w-0 text-right">
                      <span className="text-[10px] font-bold uppercase text-slate-500 dark:text-slate-400 block">Phone / WA</span>
                      <span className="font-mono tabular-nums text-slate-700 dark:text-slate-300 break-all block">
                        {row.normalized.phone || '—'}
                      </span>
                      {row.normalized.whatsappPhone &&
                        row.normalized.whatsappPhone !== row.normalized.phone && (
                          <span className="font-mono tabular-nums text-emerald-600 dark:text-emerald-400 break-all block">
                            WA: {row.normalized.whatsappPhone}
                          </span>
                        )}
                    </div>
                  </div>

                  {row.messages.length > 0 && (
                    <ul className="text-[11px] text-slate-600 dark:text-slate-400 space-y-0.5 pt-1 border-t border-slate-100 dark:border-slate-800/70">
                      {row.messages.map((msg, idx) => (
                        <li key={idx} className="break-words">• {msg}</li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </div>

            {/* Desktop Preview Table */}
            <div className="hidden md:block overflow-x-auto overscroll-x-contain">
              <table className="w-full min-w-[720px] text-left border-collapse text-xs">
                <thead className="bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 uppercase text-[10px] tracking-wider">
                  <tr>
                    <th className="py-2.5 px-3 font-bold whitespace-nowrap">#</th>
                    <th className="py-2.5 px-3 font-bold whitespace-nowrap">Name</th>
                    <th className="py-2.5 px-3 font-bold whitespace-nowrap">Role</th>
                    <th className="py-2.5 px-3 font-bold whitespace-nowrap">Class</th>
                    <th className="py-2.5 px-3 font-bold whitespace-nowrap">Phone / WhatsApp</th>
                    <th className="py-2.5 px-3 font-bold whitespace-nowrap">Status &amp; Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-slate-900">
                  {visibleRows.map((row) => (
                    <tr
                      key={row.rowNumber}
                      className={cn(
                        'align-top',
                        row.status === 'error' && 'bg-rose-50/40 dark:bg-rose-950/20',
                        row.status === 'warning' && 'bg-amber-50/30 dark:bg-amber-950/10'
                      )}
                    >
                      <td className="py-2 px-3 font-mono tabular-nums text-slate-500">{row.rowNumber}</td>
                      <td className="py-2 px-3">
                        <div className="font-semibold text-slate-900 dark:text-slate-100">
                          {row.normalized.name || <span className="text-rose-500 italic">Missing</span>}
                        </div>
                        {(row.normalized.fatherName || row.normalized.designation) && (
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            {row.normalized.fatherName || row.normalized.designation}
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-3 capitalize text-slate-700 dark:text-slate-300">
                        {row.normalized.role}
                      </td>
                      <td className="py-2 px-3">
                        {row.normalized.classId ? (
                          <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300 font-medium">
                            {row.normalized.classLabel}
                          </span>
                        ) : (
                          <span className="text-slate-400">{row.normalized.classLabel || '—'}</span>
                        )}
                      </td>
                      <td className="py-2 px-3 font-mono tabular-nums text-[11px] text-slate-700 dark:text-slate-300">
                        <div>{row.normalized.phone || '—'}</div>
                        {row.normalized.whatsappPhone &&
                          row.normalized.whatsappPhone !== row.normalized.phone && (
                            <div className="text-emerald-600 dark:text-emerald-400">
                              WA: {row.normalized.whatsappPhone}
                            </div>
                          )}
                      </td>
                      <td className="py-2 px-3">
                        <div className="flex flex-col gap-1">
                          <span
                            className={cn(
                              'inline-flex w-fit items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold uppercase',
                              row.status === 'valid' &&
                                'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
                              row.status === 'warning' &&
                                'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300',
                              row.status === 'error' &&
                                'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300'
                            )}
                          >
                            {row.status === 'valid' && <CheckCircle2 className="h-3 w-3" />}
                            {row.status === 'warning' && <AlertTriangle className="h-3 w-3" />}
                            {row.status === 'error' && <XCircle className="h-3 w-3" />}
                            {row.status}
                          </span>
                          {row.messages.length > 0 && (
                            <ul className="text-[11px] text-slate-600 dark:text-slate-400 space-y-0.5">
                              {row.messages.map((msg, idx) => (
                                <li key={idx}>• {msg}</li>
                              ))}
                            </ul>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Import Result Banner */}
        {importResult && (
          <div className="rounded-2xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 p-3.5 space-y-2.5 shadow-sm">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-3 text-xs font-semibold tabular-nums">
                <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="h-4 w-4" />
                  Created: {importResult.created.length}
                </span>
                {importResult.failed.length > 0 && (
                  <span className="inline-flex items-center gap-1.5 text-rose-600 dark:text-rose-400">
                    <XCircle className="h-4 w-4" />
                    Failed: {importResult.failed.length}
                  </span>
                )}
              </div>

              {(importResult.issuedCredentials?.length ?? 0) > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleDownloadIssuedCredentials}
                  className="min-h-[44px] h-auto py-2 px-3.5 gap-1.5 rounded-xl border-indigo-300 dark:border-indigo-700 bg-white dark:bg-slate-900 text-indigo-700 dark:text-indigo-300 text-xs font-bold shrink-0"
                >
                  <Download className="h-4 w-4 shrink-0" />
                  <span>Download Issued Credentials CSV</span>
                </Button>
              )}
            </div>

            {(importResult.issuedCredentials?.length ?? 0) > 0 && (
              <p className="text-[11px] text-slate-600 dark:text-slate-300">
                Save auto-generated PINs and passwords now — shown only in this session.
              </p>
            )}

            {importResult.failed.length > 0 && (
              <ul className="text-xs text-rose-600 dark:text-rose-400 space-y-1">
                {importResult.failed.map((f) => (
                  <li key={`${f.rowNumber}-${f.name}`} className="break-words">
                    Row {f.rowNumber} ({f.name}): {f.error}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </AppModal>
  );
}
