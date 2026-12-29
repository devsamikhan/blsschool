import React, { useState, useMemo, useEffect, useCallback } from 'react';
import { Download, ChevronLeft, ChevronRight, ArrowUpDown, ArrowUp, ArrowDown } from 'lucide-react';
import { Button } from '../ui/button';
import { SearchBar } from './SearchBar';
import {
  smartSearchFilter,
  useDebouncedValue,
  type SmartSearchField,
} from '@/lib/search/smartSearch';
import { toast } from 'sonner';
import { escapeCsvCell } from '../../lib/rustReports';
import { cn } from '../../lib/utils';

export interface Column<T> {
  header: string;
  accessorKey?: keyof T;
  cell?: (row: T) => React.ReactNode;
  sortable?: boolean;
  className?: string;
}

interface DataTableProps<T> {
  data: T[];
  columns: Column<T>[];
  searchPlaceholder?: string;
  searchKeys?: (keyof T)[];
  filters?: {
    key: keyof T;
    label: string;
    options: { label: string; value: string }[];
  }[];
  exportFilename?: string;
  onExportCSV?: (rows: T[]) => void;
  pageSize?: number;
  onRowClick?: (row: T) => void;
  actionButton?: React.ReactNode;
  emptyState?: React.ReactNode;
  mobileCardRender?: (row: T) => React.ReactNode;
  hideToolbar?: boolean;
  enableSearchShortcut?: boolean;
}

export function DataTable<T extends object>({
  data,
  columns,
  searchPlaceholder = 'Search records...',
  searchKeys = [],
  filters = [],
  exportFilename = 'records_export',
  onExportCSV,
  pageSize = 10,
  onRowClick,
  actionButton,
  emptyState,
  mobileCardRender,
  hideToolbar = false,
  enableSearchShortcut = false,
}: DataTableProps<T>) {
  const [searchTerm, setSearchTerm] = useState('');
  const debouncedSearchTerm = useDebouncedValue(searchTerm, 150);
  const [activeFilters, setActiveFilters] = useState<Record<string, string>>({});
  const [sortKey, setSortKey] = useState<keyof T | null>(null);
  const [sortOrder, setSortOrder] = useState<'asc' | 'desc'>('asc');
  const [currentPage, setCurrentPage] = useState(1);
  const [currentPageSize, setCurrentPageSize] = useState(pageSize);

  useEffect(() => {
    setCurrentPageSize(pageSize);
  }, [pageSize]);

  const pageSizeOptions = useMemo(
    () => Array.from(new Set([pageSize, 25, 50])).sort((a, b) => a - b),
    [pageSize]
  );

  // Filter & Smart Search Logic
  const dropdownFilteredData = useMemo(() => {
    const activeEntries = Object.entries(activeFilters).filter(
      ([, filterVal]) => Boolean(filterVal && filterVal !== 'all')
    );
    if (activeEntries.length === 0) return data;
    return data.filter((item) => {
      for (const [key, filterVal] of activeEntries) {
        const rawVal = (item as Record<string, unknown>)[key];
        if (String(rawVal) !== filterVal) {
          return false;
        }
      }
      return true;
    });
  }, [data, activeFilters]);

  const extractRowSearchFields = useCallback(
    (item: T): SmartSearchField[] => {
      if (searchKeys.length > 0) {
        return searchKeys.map((key) => {
          const val = item[key];
          if (val === null || val === undefined || typeof val === 'object') {
            return null;
          }
          return String(val);
        });
      }
      const fields: SmartSearchField[] = [];
      for (const val of Object.values(item as Record<string, unknown>)) {
        if (val === null || val === undefined || typeof val === 'object') {
          continue;
        }
        fields.push(String(val));
      }
      return fields;
    },
    [searchKeys]
  );

  const filteredData = useMemo(
    () => smartSearchFilter(dropdownFilteredData, debouncedSearchTerm, extractRowSearchFields),
    [dropdownFilteredData, debouncedSearchTerm, extractRowSearchFields]
  );

  // Sort Logic
  const sortedData = useMemo(() => {
    if (!sortKey) return filteredData;
    return [...filteredData].sort((a, b) => {
      const valA = a[sortKey];
      const valB = b[sortKey];
      if (valA === valB) return 0;
      if (valA === undefined || valA === null) return 1;
      if (valB === undefined || valB === null) return -1;

      const comparison = String(valA).localeCompare(String(valB), undefined, { numeric: true });
      return sortOrder === 'asc' ? comparison : -comparison;
    });
  }, [filteredData, sortKey, sortOrder]);

  // Sync currentPage when external filtering shrinks data below the current page's first item
  useEffect(() => {
    if (currentPage > 1 && sortedData.length < (currentPage - 1) * currentPageSize + 1) {
      setCurrentPage(1);
    }
  }, [sortedData.length, currentPage, currentPageSize]);

  // Pagination Logic
  const totalPages = Math.max(1, Math.ceil(sortedData.length / currentPageSize));
  const safePage = Math.min(currentPage, totalPages);

  const paginatedData = useMemo(() => {
    const start = (safePage - 1) * currentPageSize;
    return sortedData.slice(start, start + currentPageSize);
  }, [sortedData, safePage, currentPageSize]);

  const handleSort = (key?: keyof T) => {
    if (!key) return;
    if (sortKey === key) {
      setSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortOrder('asc');
    }
  };

  const handleExportCSV = () => {
    if (sortedData.length === 0) {
      toast.error('No records to export');
      return;
    }
    if (onExportCSV) {
      onExportCSV(sortedData);
      return;
    }
    const headers = columns.map((c) => escapeCsvCell(String(c.header))).join(',');
    const rows = sortedData
      .map((row) =>
        columns
          .map((c) => {
            const val = c.accessorKey ? row[c.accessorKey] : '';
            const serialized =
              val !== null && typeof val === 'object'
                ? JSON.stringify(val)
                : String(val ?? '');
            return escapeCsvCell(serialized);
          })
          .join(',')
      )
      .join('\n');

    const csvString = `${headers}\n${rows}`;
    const blob = new Blob(['\uFEFF' + csvString], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', `${exportFilename}_${Date.now()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    toast.success(`${exportFilename}.csv downloaded`);
  };

  const renderCellContent = (col: Column<T>, row: T) =>
    col.cell ? col.cell(row) : col.accessorKey ? String(row[col.accessorKey] ?? '') : null;

  const isSelectColumn = (col: Column<T>) =>
    col.header.trim().toLowerCase() === 'select' ||
    (!col.accessorKey && !col.header.trim());

  const lastColumn = columns.length > 1 ? columns[columns.length - 1] : undefined;
  const hasActionColumn = Boolean(
    lastColumn &&
      (lastColumn.header.toLowerCase().includes('action') ||
        (lastColumn.className?.includes('text-right') && !lastColumn.accessorKey))
  );
  const actionColumn = hasActionColumn ? lastColumn : undefined;
  const selectColumn = columns.find((col) => col !== actionColumn && isSelectColumn(col));
  const primaryColumn = columns.find((col) => col !== actionColumn && !isSelectColumn(col));
  const detailColumns = columns.filter(
    (col) => col !== primaryColumn && col !== actionColumn && col !== selectColumn
  );

  return (
    <div className="w-full min-w-0 space-y-4">
      {/* Search, Filters, and Export Toolbar */}
      {!hideToolbar && (
      <div className="flex flex-col md:flex-row md:flex-wrap justify-between items-stretch md:items-center gap-3 bg-white dark:bg-slate-900 p-3.5 sm:p-4 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
        <div className="flex flex-col sm:flex-row sm:flex-wrap flex-1 items-stretch sm:items-center gap-2.5 sm:gap-3 min-w-0">
          {/* Search Input */}
          <div className="relative flex-1 min-w-0 sm:min-w-[220px]">
            <SearchBar
              value={searchTerm}
              onChange={(val) => {
                setSearchTerm(val);
                setCurrentPage(1);
              }}
              placeholder={searchPlaceholder}
              ariaLabel={searchPlaceholder}
              resultCount={filteredData.length}
              totalCount={dropdownFilteredData.length}
              showResultCount
              clearOnEscape
              enableShortcut={enableSearchShortcut}
              inputClassName="bg-slate-50 dark:bg-slate-800/50 text-base sm:text-sm"
            />
          </div>

          {/* Filter Dropdowns */}
          {filters.map((f) => (
            <div key={String(f.key)} className="w-full min-w-0 max-w-full sm:w-auto sm:min-w-[140px]">
              <select
                aria-label={f.label}
                value={activeFilters[String(f.key)] || 'all'}
                onChange={(e) => {
                  setActiveFilters((prev) => ({ ...prev, [String(f.key)]: e.target.value }));
                  setCurrentPage(1);
                }}
                className="w-full min-w-0 max-w-full h-11 min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-700 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500 transition-all"
              >
                <option value="all">{f.label}: All</option>
                {f.options.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          ))}
        </div>

        {/* Export and Action Buttons */}
        <div className="flex flex-col sm:flex-row sm:flex-wrap items-stretch sm:items-center gap-2 shrink-0 min-w-0">
          <Button
            type="button"
            variant="outline"
            onClick={handleExportCSV}
            className="min-h-[44px] h-11 px-3.5 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700 justify-center"
          >
            <Download className="h-4 w-4 text-slate-500 dark:text-slate-400 shrink-0" /> Export CSV
          </Button>
          {actionButton && (
            <div className="flex flex-col sm:flex-row flex-wrap items-stretch sm:items-center gap-2 min-w-0 [&>*]:min-h-[44px] [&>*]:max-w-full">
              {actionButton}
            </div>
          )}
        </div>
      </div>
      )}

      {/* Table / Responsive Mobile Cards Container */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-sm overflow-hidden min-w-0">
        {/* Mobile Stacked Card View (< md) */}
        <div className="md:hidden divide-y divide-slate-100 dark:divide-slate-800 min-w-0">
          {paginatedData.length === 0 ? (
            <div className="px-4 py-10 text-center text-xs text-slate-500 dark:text-slate-400">
              {emptyState ?? 'No matching records found.'}
            </div>
          ) : (
            paginatedData.map((row, rIdx) => {
              const rowKey = (row as { id?: string }).id ?? rIdx;
              return mobileCardRender ? (
                <div
                  key={rowKey}
                  onClick={() => onRowClick && onRowClick(row)}
                  className={cn(
                    'p-3.5 min-w-0 transition-colors',
                    onRowClick && 'cursor-pointer hover:bg-slate-50/70 dark:hover:bg-slate-800/40'
                  )}
                >
                  {mobileCardRender(row)}
                </div>
              ) : (
                <div
                  key={rowKey}
                  onClick={() => onRowClick && onRowClick(row)}
                  className={cn(
                    'p-3.5 space-y-2.5 min-w-0 transition-colors',
                    onRowClick && 'cursor-pointer hover:bg-slate-50/70 dark:hover:bg-slate-800/40'
                  )}
                >
                  {(primaryColumn || selectColumn) && (
                    <div className="flex items-start justify-between gap-2.5 pb-2 border-b border-slate-100 dark:border-slate-800/80 min-w-0">
                      {selectColumn && (
                        <div
                          onClick={(e) => e.stopPropagation()}
                          className="shrink-0 pt-0.5 flex items-center"
                        >
                          {renderCellContent(selectColumn, row)}
                        </div>
                      )}
                      {primaryColumn && (
                        <div className="min-w-0 flex-1 text-slate-900 dark:text-white font-semibold text-sm [overflow-wrap:anywhere]">
                          {renderCellContent(primaryColumn, row)}
                        </div>
                      )}
                    </div>
                  )}

                  {detailColumns.length > 0 && (
                    <div className="space-y-2 min-w-0">
                      {detailColumns.map((col, cIdx) => (
                        <div key={cIdx} className="flex items-start justify-between gap-3 text-xs min-w-0">
                          <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 w-[42%] max-w-[140px] shrink-0 break-words leading-snug pt-0.5">
                            {col.header}
                          </span>
                          <div className="flex-1 min-w-0 text-right text-slate-700 dark:text-slate-200 [overflow-wrap:anywhere] [&>*]:max-w-full">
                            {renderCellContent(col, row)}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}

                  {actionColumn && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="pt-2 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center justify-end gap-1.5 min-w-0 [&>*]:flex-wrap [&>*]:justify-end [&>*]:gap-2 [&>*]:max-w-full [&>*]:min-w-0"
                    >
                      {renderCellContent(actionColumn, row)}
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>

        {/* Desktop Table View (md+) */}
        <div className="hidden md:block overflow-x-auto overscroll-x-contain scroll-touch">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 dark:bg-slate-800/50 border-b border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 uppercase tracking-wider font-semibold">
              <tr>
                {columns.map((col, index) => {
                  const isSortable = Boolean(col.sortable && col.accessorKey);
                  const isSorted = isSortable && sortKey === col.accessorKey;
                  const isRightAligned = Boolean(col.className?.includes('text-right'));
                  const ariaSort: React.AriaAttributes['aria-sort'] = isSortable
                    ? isSorted
                      ? sortOrder === 'asc'
                        ? 'ascending'
                        : 'descending'
                      : 'none'
                    : undefined;

                  return (
                    <th
                      key={index}
                      scope="col"
                      aria-sort={ariaSort}
                      className={cn('px-3 py-3 lg:px-4 select-none whitespace-nowrap', col.className)}
                    >
                      {isSortable ? (
                        <button
                          type="button"
                          onClick={() => handleSort(col.accessorKey)}
                          className={cn(
                            'inline-flex items-center gap-1.5 uppercase tracking-wider font-semibold hover:text-slate-900 dark:hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500 rounded px-1 -mx-1 py-1 min-h-[40px] transition-colors whitespace-nowrap',
                            isRightAligned ? 'justify-end text-right ml-auto' : 'text-left'
                          )}
                        >
                          <span>{col.header}</span>
                          {isSorted ? (
                            sortOrder === 'asc' ? (
                              <ArrowUp className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                            ) : (
                              <ArrowDown className="h-3.5 w-3.5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                            )
                          ) : (
                            <ArrowUpDown className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                          )}
                        </button>
                      ) : (
                        <div className={cn('flex items-center gap-1.5 whitespace-nowrap', isRightAligned && 'justify-end')}>
                          <span>{col.header}</span>
                        </div>
                      )}
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800/60">
              {paginatedData.length === 0 ? (
                <tr>
                  <td colSpan={columns.length} className="px-5 py-12 text-center text-slate-500 dark:text-slate-400">
                    {emptyState ?? 'No matching records found.'}
                  </td>
                </tr>
              ) : (
                paginatedData.map((row, rIdx) => (
                  <tr
                    key={(row as { id?: string }).id ?? rIdx}
                    onClick={() => onRowClick && onRowClick(row)}
                    className={cn(
                      'transition-colors',
                      onRowClick ? 'cursor-pointer hover:bg-slate-50/70 dark:hover:bg-slate-800/40' : 'hover:bg-slate-50/40 dark:hover:bg-slate-800/20'
                    )}
                  >
                    {columns.map((col, cIdx) => (
                      <td key={cIdx} className={cn('px-3 py-3 lg:px-4 text-slate-700 dark:text-slate-200', col.className)}>
                        {col.cell ? col.cell(row) : col.accessorKey ? String(row[col.accessorKey] ?? '') : null}
                      </td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination Bar */}
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3 px-4 sm:px-5 py-3 bg-slate-50/50 dark:bg-slate-800/30 border-t border-slate-200 dark:border-slate-800">
          <div className="flex flex-wrap items-center justify-center sm:justify-start gap-2.5 text-xs text-slate-600 dark:text-slate-400">
            <span className="text-center sm:text-left tabular-nums">
              <span className="hidden sm:inline">Showing </span>
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                {sortedData.length === 0 ? 0 : (safePage - 1) * currentPageSize + 1}
              </span>
              –
              <span className="font-semibold text-slate-800 dark:text-slate-200">
                {Math.min(safePage * currentPageSize, sortedData.length)}
              </span>{' '}
              of{' '}
              <span className="font-semibold text-slate-800 dark:text-slate-200">{sortedData.length}</span>
              <span className="hidden sm:inline"> entries</span>
            </span>
            <label className="inline-flex items-center gap-1.5">
              <span className="sr-only">Rows per page</span>
              <select
                aria-label="Rows per page"
                value={currentPageSize}
                onChange={(e) => {
                  setCurrentPageSize(Number(e.target.value));
                  setCurrentPage(1);
                }}
                className="h-10 sm:h-9 min-h-[40px] sm:min-h-[36px] rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 text-xs font-semibold text-slate-700 dark:text-slate-200 tabular-nums focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                {pageSizeOptions.map((opt) => (
                  <option key={opt} value={opt}>
                    {opt} / page
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={safePage <= 1}
              aria-label="Previous page"
              onClick={() => setCurrentPage(Math.max(1, safePage - 1))}
              className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl border-slate-200 dark:border-slate-700"
            >
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <span className="text-xs font-semibold px-2 text-slate-700 dark:text-slate-300 whitespace-nowrap tabular-nums">
              Page {safePage} of {totalPages}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={safePage >= totalPages}
              aria-label="Next page"
              onClick={() => setCurrentPage(Math.min(totalPages, safePage + 1))}
              className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl border-slate-200 dark:border-slate-700"
            >
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
