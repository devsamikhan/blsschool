import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import { FeeRecord, User } from '@/types';
import { getFeeRecordsByStudent } from '@/lib/api';
import { EVENTS, useEventListener } from '@/lib/events';
import { isAdvanceFeeRecord } from '@/lib/financeEngine';
import { 
  Receipt, Printer, Calendar, CheckCircle2, 
  Clock, AlertTriangle, LayoutGrid, Table as TableIcon, 
  ShieldCheck, ArrowRight, DollarSign 
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { FeeVoucherModal } from '@/components/FeeVoucherModal';
import { DataTable, Column } from '@/components/common/DataTable';
import { SearchBar } from '@/components/common/SearchBar';
import { smartSearchFilter } from '@/lib/search/smartSearch';
import { Skeleton } from '@/components/ui/SkeletonLoader';
import { EmptyState } from '@/components/ui/EmptyState';
import { ModuleSpotSvg } from '@/components/ui/RoleIllustration';

interface FeeTableRow extends FeeRecord {
  isOverdue: boolean;
}

export function StudentFees() {
  const { user } = useAuth();
  const [feeRecords, setFeeRecords] = useState<FeeRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  const [searchQuery, setSearchQuery] = useState('');

  // Voucher Modal State
  const [voucherModalOpen, setVoucherModalOpen] = useState(false);
  const [selectedFee, setSelectedFee] = useState<FeeRecord | null>(null);

  const fetchData = useCallback(async () => {
    if (!user || user.role !== 'student') {
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    try {
      const records = await getFeeRecordsByStudent(user.id);
      setFeeRecords(records.sort((a, b) => new Date(b.dueDate).getTime() - new Date(a.dueDate).getTime()));
    } catch {
      // Ignore
    } finally {
      setIsLoading(false);
    }
  }, [user]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEventListener(EVENTS.FEE_CHANGE, fetchData);

  const handleOpenVoucher = (fee: FeeRecord) => {
    setSelectedFee(fee);
    setVoucherModalOpen(true);
  };

  // Metrics (exclude synthetic Advance Wallet holding records so totals aren't double-counted)
  const billableFeeRecords = useMemo(() => feeRecords.filter((f) => !isAdvanceFeeRecord(f)), [feeRecords]);
  const totalAssessed = useMemo(() => billableFeeRecords.reduce((sum, f) => sum + (f.totalFee || 0), 0), [billableFeeRecords]);
  const totalPaid = useMemo(() => billableFeeRecords.reduce((sum, f) => sum + (f.paid || 0), 0), [billableFeeRecords]);
  const totalPending = useMemo(() => billableFeeRecords.reduce((sum, f) => sum + (f.balance || 0), 0), [billableFeeRecords]);
  const paidCount = useMemo(() => billableFeeRecords.filter((f) => f.status === 'paid').length, [billableFeeRecords]);

  // Table Data Mapping
  const tableData: FeeTableRow[] = useMemo(() => {
    return feeRecords.map((f) => {
      const isOverdue = f.status !== 'paid' && new Date(f.dueDate).getTime() < new Date().setHours(0, 0, 0, 0);
      return {
        ...f,
        isOverdue,
      };
    });
  }, [feeRecords]);

  const filteredTableData: FeeTableRow[] = useMemo(() => {
    if (!searchQuery.trim()) return tableData;
    return smartSearchFilter(tableData, searchQuery, (f) => [
      { value: f.voucherNo, weight: 1.5, isId: true },
      { value: f.month, weight: 1.3 },
      { value: f.year, weight: 1.1 },
      { value: `${f.month} ${f.year}`, weight: 1.4 },
      { value: f.feeType, weight: 1.1 },
      { value: f.isOverdue && f.status !== 'paid' ? 'overdue' : f.status, weight: 1.2 },
    ]);
  }, [tableData, searchQuery]);

  const columns: Column<FeeTableRow>[] = [
    {
      header: 'Billing Month & Type',
      accessorKey: 'feeType',
      sortable: true,
      cell: (row) => (
        <div>
          <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 inline-block mb-1">
            {row.feeType}
          </span>
          <div className="font-bold text-slate-900 dark:text-white text-xs">
            {row.month} {row.year}
          </div>
        </div>
      ),
    },
    {
      header: 'Due Date',
      accessorKey: 'dueDate',
      sortable: true,
      cell: (row) => (
        <div className={cn('text-xs font-medium', row.isOverdue ? 'text-rose-600 font-bold' : 'text-slate-600 dark:text-slate-300')}>
          <div className="flex items-center gap-1 font-mono">
            <Calendar className="h-3 w-3" /> {new Date(row.dueDate).toLocaleDateString()}
          </div>
          {row.isOverdue && <span className="text-[10px] uppercase font-bold text-rose-600">Overdue</span>}
        </div>
      ),
    },
    {
      header: 'Assessed / Paid',
      accessorKey: 'totalFee',
      sortable: true,
      cell: (row) => (
        <div>
          <div className="text-xs font-bold text-slate-900 dark:text-white font-mono">
            Rs {(row.totalFee || 0).toLocaleString()}
          </div>
          <div className="text-[11px] text-emerald-600 font-mono">Paid: Rs {(row.paid || 0).toLocaleString()}</div>
        </div>
      ),
    },
    {
      header: 'Outstanding Balance',
      accessorKey: 'balance',
      sortable: true,
      cell: (row) => (
        <span className={cn('text-xs font-bold font-mono', (row.balance || 0) > 0 ? 'text-rose-600' : 'text-emerald-600')}>
          {(row.balance || 0) > 0 ? `Rs ${(row.balance || 0).toLocaleString()}` : 'Rs 0 (Cleared)'}
        </span>
      ),
    },
    {
      header: 'Status',
      accessorKey: 'status',
      cell: (row) => (
        <span
          className={cn(
            'px-2 py-0.5 text-[10px] font-bold uppercase rounded-md border inline-block',
            row.status === 'paid'
              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
              : row.status === 'partial'
              ? 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
              : row.isOverdue
              ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800'
              : 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800'
          )}
        >
          {row.isOverdue && row.status !== 'paid' ? 'Overdue' : row.status}
        </span>
      ),
    },
    {
      header: 'Actions',
      className: 'text-right',
      cell: (row) => (
        <Button
          size="sm"
          onClick={() => handleOpenVoucher(row)}
          className="h-8 px-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-xs flex items-center gap-1.5 ml-auto"
        >
          <Printer className="h-3.5 w-3.5" /> View Voucher
        </Button>
      ),
    },
  ];

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse pb-16">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-24 rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-16">
      {/* Clean Page Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div className="flex items-center gap-4">
          <ModuleSpotSvg topic="fees" className="hidden sm:block" />
          <div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              Fee Vouchers & Payment History
            </h1>
            <p className="text-slate-500 font-medium text-xs sm:text-sm mt-1">
              Review tuition fee charges, track outstanding balances, and print official payment receipts.
            </p>
          </div>
        </div>

        {/* View Mode Switcher */}
        <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700">
          <button
            onClick={() => setViewMode('grid')}
            className={cn(
              'p-1.5 rounded-lg transition-all',
              viewMode === 'grid'
                ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                : 'text-slate-400 hover:text-slate-600'
            )}
            title="Grid View"
          >
            <LayoutGrid className="h-4 w-4" />
          </button>
          <button
            onClick={() => setViewMode('table')}
            className={cn(
              'p-1.5 rounded-lg transition-all',
              viewMode === 'table'
                ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                : 'text-slate-400 hover:text-slate-600'
            )}
            title="Table View"
          >
            <TableIcon className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* 4 Financial KPI Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Total Assessed</p>
          <h3 className="text-2xl font-bold text-slate-900 dark:text-white mt-1 font-mono">
            Rs {(totalAssessed || 0).toLocaleString()}
          </h3>
          <p className="text-[11px] text-slate-400 mt-0.5">Total tuition fees</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 uppercase tracking-wider">Total Cleared</p>
          <h3 className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1 font-mono">
            Rs {(totalPaid || 0).toLocaleString()}
          </h3>
          <p className="text-[11px] text-slate-400 mt-0.5">Verified payments</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-rose-600 dark:text-rose-400 uppercase tracking-wider">Outstanding Due</p>
          <h3 className="text-2xl font-bold text-rose-600 dark:text-rose-400 mt-1 font-mono">
            Rs {(totalPending || 0).toLocaleString()}
          </h3>
          <p className="text-[11px] text-slate-400 mt-0.5">
            {totalPending === 0 ? 'All vouchers paid' : 'Pending voucher amount'}
          </p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-indigo-600 dark:text-indigo-400 uppercase tracking-wider">Voucher Status</p>
          <h3 className="text-2xl font-bold text-indigo-600 dark:text-indigo-400 mt-1 font-mono">
            {paidCount} / {billableFeeRecords.length}
          </h3>
          <p className="text-[11px] text-slate-400 mt-0.5">Paid installments</p>
        </div>
      </div>

      {/* Search Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 sm:p-4 shadow-sm">
        <SearchBar
          value={searchQuery}
          onChange={setSearchQuery}
          placeholder="Search challans by voucher no, month, year, fee type, or status..."
          ariaLabel="Search fee vouchers"
          showResultCount
          resultCount={filteredTableData.length}
          totalCount={tableData.length}
        />
      </div>

      {/* Grid View */}
      {viewMode === 'grid' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {filteredTableData.length === 0 ? (
            <EmptyState
              topic="fees"
              icon={Receipt}
              title={searchQuery.trim() ? 'No Matching Fee Challans' : 'No Fee Records Found'}
              description={
                searchQuery.trim()
                  ? `No fee vouchers match "${searchQuery.trim()}".`
                  : 'There are no fee vouchers generated for your account.'
              }
              className="col-span-full bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800"
              action={
                searchQuery.trim() ? (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setSearchQuery('')}
                    className="min-h-[44px] px-4 rounded-xl text-xs font-semibold"
                  >
                    Clear Search
                  </Button>
                ) : undefined
              }
            />
          ) : (
            filteredTableData.map((fee) => {
              return (
                <div
                  key={fee.id}
                  className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-5 shadow-sm hover:border-indigo-500/40 transition-all flex flex-col justify-between"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2 mb-3">
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                        {fee.feeType}
                      </span>

                      <span
                        className={cn(
                          'px-2 py-0.5 text-[10px] font-bold uppercase rounded-md border',
                          fee.status === 'paid'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                            : fee.status === 'partial'
                            ? 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                            : fee.isOverdue
                            ? 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800'
                            : 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800'
                        )}
                      >
                        {fee.isOverdue && fee.status !== 'paid' ? 'Overdue' : fee.status}
                      </span>
                    </div>

                    <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                      {fee.month} {fee.year} Voucher
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5 font-mono">
                      Due: {new Date(fee.dueDate).toLocaleDateString()}
                    </p>

                    <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 space-y-1.5 text-xs font-mono">
                      <div className="flex justify-between items-center text-slate-500">
                        <span>Total Charge:</span>
                        <span className="font-bold text-slate-900 dark:text-white">Rs {(fee.totalFee || 0).toLocaleString()}</span>
                      </div>
                      <div className="flex justify-between items-center text-emerald-600">
                        <span>Paid Amount:</span>
                        <span className="font-bold">Rs {(fee.paid || 0).toLocaleString()}</span>
                      </div>
                      <div className="flex justify-between items-center text-rose-600">
                        <span>Balance Due:</span>
                        <span className="font-bold">Rs {(fee.balance || 0).toLocaleString()}</span>
                      </div>
                    </div>
                  </div>

                  <div className="pt-4 mt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
                    <Button
                      size="sm"
                      onClick={() => handleOpenVoucher(fee)}
                      className="w-full h-9 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-xs flex items-center justify-center gap-1.5"
                    >
                      <Printer className="h-3.5 w-3.5" /> View / Print Voucher
                    </Button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Table View */}
      {viewMode === 'table' && (
        <DataTable
          data={filteredTableData}
          columns={columns}
          searchPlaceholder="Search fee vouchers by voucher no, month, year, status, or fee type..."
          searchKeys={['voucherNo', 'feeType', 'month', 'year', 'status']}
          exportFilename="student_fee_vouchers"
          pageSize={10}
        />
      )}

      {/* Institutional Fee Note Banner */}
      <div className="p-5 bg-slate-50 dark:bg-slate-800/40 rounded-2xl border border-slate-200 dark:border-slate-800 flex items-start gap-3">
        <ShieldCheck className="h-5 w-5 text-emerald-600 shrink-0 mt-0.5" />
        <div className="text-xs text-slate-600 dark:text-slate-300 leading-relaxed">
          <span className="font-bold text-slate-900 dark:text-white">Notice:</span> All tuition fees are payable at designated partner bank branches or the institutional accounts office. Once paid, please retain your stamped receipt copy for audit verification.
        </div>
      </div>

      {/* Fee Voucher / Receipt Modal */}
      {selectedFee && (
        <FeeVoucherModal
          isOpen={voucherModalOpen}
          onClose={() => setVoucherModalOpen(false)}
          fee={selectedFee}
          student={user}
        />
      )}
    </div>
  );
}
