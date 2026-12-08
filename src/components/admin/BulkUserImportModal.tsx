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

  return (
    <AppModal
      isOpen={isOpen}
      onClose={onClose}
      title="Bulk User Import (CSV / Excel)"
      subtitle="Upload a CSV/TSV file or paste directly from Excel. Pakistani phones auto-normalize to +923..."
      maxWidth="2xl"
    >
      <div className="space-y-4">
        {/* Template Mode Switcher & Template Download */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-800/40 p-3">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => setTemplateMode('student')}
              className={cn(
                'min-h-[44px] px-3.5 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-2 transition-colors',
                templateMode === 'student'
                  ? 'bg-indigo-600 text-white shadow-sm'
                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
              )}
            >
              <GraduationCap className="h-4 w-4 shrink-0" />
              Student Roster Import
            </button>
            <button
              type="button"
              onClick={() => setTemplateMode('staff')}
              className={cn(
                'min-h-[44px] px-3.5 py-2 rounded-lg text-xs font-semibold inline-flex items-center gap-2 transition-colors',
                templateMode === 'staff'
                  ? 'bg-emerald-600 text-white shadow-sm'
                  : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
              )}
            >
              <Users className="h-4 w-4 shrink-0" />
              Staff / Teacher Import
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
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 inline-flex items-center gap-1.5">
              <ClipboardPaste className="h-4 w-4 text-indigo-500" />
              Upload CSV/TSV File or Paste Excel Rows
              {selectedFileName && (
                <span className="ml-1 px-2 py-0.5 rounded-md bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 text-[11px] font-medium">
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
            className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-xs font-mono text-slate-800 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
        </div>

        {/* Summary Chips */}
        {validated.summary.total > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setStatusFilter('all')}
                className={cn(
                  'min-h-[44px] sm:min-h-[36px] px-3 py-1 rounded-full text-xs font-semibold border transition-colors',
                  statusFilter === 'all'
                    ? 'bg-slate-900 text-white border-slate-900 dark:bg-slate-100 dark:text-slate-900'
                    : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700'
                )}
              >
                Total Rows: {validated.summary.total}
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter('valid')}
                className={cn(
                  'min-h-[44px] sm:min-h-[36px] px-3 py-1 rounded-full text-xs font-semibold border inline-flex items-center gap-1.5 transition-colors',
                  statusFilter === 'valid'
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800'
                )}
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                Valid: {validated.summary.valid}
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter('warning')}
                className={cn(
                  'min-h-[44px] sm:min-h-[36px] px-3 py-1 rounded-full text-xs font-semibold border inline-flex items-center gap-1.5 transition-colors',
                  statusFilter === 'warning'
                    ? 'bg-amber-600 text-white border-amber-600'
                    : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                )}
              >
                <AlertTriangle className="h-3.5 w-3.5" />
                Warnings: {validated.summary.warning}
              </button>
              <button
                type="button"
                onClick={() => setStatusFilter('error')}
                className={cn(
                  'min-h-[44px] sm:min-h-[36px] px-3 py-1 rounded-full text-xs font-semibold border inline-flex items-center gap-1.5 transition-colors',
                  statusFilter === 'error'
                    ? 'bg-rose-600 text-white border-rose-600'
                    : 'bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 border-rose-200 dark:border-rose-800'
                )}
              >
                <XCircle className="h-3.5 w-3.5" />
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
          <div className="rounded-xl border border-slate-200 dark:border-slate-800 overflow-hidden">
            {/* Mobile Stacked Preview Cards */}
            <div className="md:hidden max-h-72 overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800 bg-white dark:bg-slate-900">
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
                        <span className="font-mono text-[10px] font-bold text-slate-400">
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
                      <span className="text-[10px] font-bold uppercase text-slate-400 block">Role / Class</span>
                      <span className="capitalize text-slate-700 dark:text-slate-300 font-medium break-words">
                        {row.normalized.role}
                        {row.normalized.classLabel ? ` • ${row.normalized.classLabel}` : ''}
                      </span>
                    </div>
                    <div className="min-w-0 text-right">
                      <span className="text-[10px] font-bold uppercase text-slate-400 block">Phone / WA</span>
                      <span className="font-mono text-slate-700 dark:text-slate-300 break-all block">
                        {row.normalized.phone || '—'}
                      </span>
                      {row.normalized.whatsappPhone &&
                        row.normalized.whatsappPhone !== row.normalized.phone && (
                          <span className="font-mono text-emerald-600 dark:text-emerald-400 break-all block">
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
            <div className="hidden md:block max-h-64 overflow-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="sticky top-0 z-10 bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 uppercase text-[10px] tracking-wider">
                  <tr>
                    <th className="py-2.5 px-3 font-bold">#</th>
                    <th className="py-2.5 px-3 font-bold">Name</th>
                    <th className="py-2.5 px-3 font-bold">Role</th>
                    <th className="py-2.5 px-3 font-bold">Class</th>
                    <th className="py-2.5 px-3 font-bold">Phone / WhatsApp</th>
                    <th className="py-2.5 px-3 font-bold">Status & Notes</th>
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
                      <td className="py-2 px-3 font-mono text-slate-500">{row.rowNumber}</td>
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
                      <td className="py-2 px-3 font-mono text-[11px] text-slate-700 dark:text-slate-300">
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
          <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/60 p-3.5 space-y-2">
            <div className="flex flex-wrap items-center gap-3 text-xs font-semibold">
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
            {importResult.failed.length > 0 && (
              <ul className="text-xs text-rose-600 dark:text-rose-400 space-y-1 max-h-28 overflow-auto">
                {importResult.failed.map((f) => (
                  <li key={`${f.rowNumber}-${f.name}`}>
                    Row {f.rowNumber} ({f.name}): {f.error}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {/* Footer Actions */}
        <div className="flex flex-col-reverse sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
          <div className="text-xs text-slate-500 dark:text-slate-400">
            {importProgress ||
              (validated.summary.total > 0
                ? `${validated.summary.importable} of ${validated.summary.total} row(s) ready to import (error rows are skipped).`
                : 'Upload a CSV/TSV file or paste Excel data to preview rows.')}
          </div>

          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              className="min-h-[44px]"
              onClick={onClose}
              disabled={isImporting}
            >
              Close
            </Button>
            <Button
              type="button"
              className="min-h-[44px] gap-2"
              disabled={validated.summary.importable === 0 || isImporting}
              onClick={handleExecuteImport}
            >
              {isImporting ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Importing...
                </>
              ) : (
                <>
                  <Upload className="h-4 w-4" />
                  Import Valid Users ({validated.summary.importable})
                </>
              )}
            </Button>
          </div>
        </div>
      </div>
    </AppModal>
  );
}
