import { useState, useEffect, useCallback, useMemo } from 'react';
import { Activity, Filter, ShieldAlert, UserPlus, FileEdit, RotateCcw, DollarSign, Bot } from 'lucide-react';
import { cn } from '../../lib/utils';
import { ActivityLogEntry, Expense, FeeRecord } from '../../types';
import {
  getAllActivityLogs,
  getAllFeeRecordsWithDeleted,
  getAllExpensesWithDeleted,
  restoreFeeRecord,
  restoreExpense,
  recordActivityLog,
} from '../../lib/api';
import { EVENTS, useEventListener } from '../../lib/events';
import { Button } from '../../components/ui/button';
import { SearchBar } from '../../components/common/SearchBar';
import { matchesSmartSearch } from '../../lib/search/smartSearch';
import { formatRoleLabel } from '../../lib/pdf/pythonPrintClient';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { toast } from 'sonner';

export function AdminActivityLogs() {
  const { user } = useAuth();
  const [searchTerm, setSearchTerm] = useState('');
  const [recycleSearch, setRecycleSearch] = useState('');
  const [filterType, setFilterType] = useState<string>('all');
  const [logs, setLogs] = useState<ActivityLogEntry[]>([]);
  const [deletedFees, setDeletedFees] = useState<FeeRecord[]>([]);
  const [deletedExpenses, setDeletedExpenses] = useState<Expense[]>([]);

  const loadData = useCallback(async () => {
    try {
      const [activity, allFees, allExpenses] = await Promise.all([
        getAllActivityLogs(),
        getAllFeeRecordsWithDeleted(),
        getAllExpensesWithDeleted(),
      ]);
      setLogs(
        [...activity].sort(
          (a, b) => (new Date(b.timestamp || 0).getTime() || 0) - (new Date(a.timestamp || 0).getTime() || 0)
        )
      );
      setDeletedFees(allFees.filter((f) => f.isDeleted));
      setDeletedExpenses(allExpenses.filter((e) => e.isDeleted));
    } catch {
      setLogs([]);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEventListener(EVENTS.ACTIVITY_LOG_CHANGE, loadData);
  useEventListener(EVENTS.FEE_CHANGE, loadData);
  useEventListener(EVENTS.EXPENSE_CHANGE, loadData);

  const handleRestoreFee = async (fee: FeeRecord) => {
    await restoreFeeRecord(fee.id);
    await recordActivityLog({
      action: `Restored soft-deleted Fee Voucher ${fee.voucherNo || fee.id} (${fee.studentName})`,
      user: user?.name || 'Admin',
      role: user?.role || 'admin',
      type: 'security',
    });
    toast.success(`Restored fee record for ${fee.studentName}`);
    loadData();
  };

  const handleRestoreExpense = async (exp: Expense) => {
    await restoreExpense(exp.id);
    await recordActivityLog({
      action: `Restored soft-deleted Expense ${exp.receiptNo || exp.id} (${exp.description})`,
      user: user?.name || 'Admin',
      role: user?.role || 'admin',
      type: 'security',
    });
    toast.success(`Restored expense voucher ${exp.receiptNo}`);
    loadData();
  };

  const getIconForType = (type: string) => {
    switch (type) {
      case 'security': return <ShieldAlert className="h-4 w-4 text-red-500" />;
      case 'user_management': return <UserPlus className="h-4 w-4 text-blue-500" />;
      case 'finance': return <DollarSign className="h-4 w-4 text-emerald-500" />;
      case 'agent': return <Bot className="h-4 w-4 text-indigo-500" />;
      case 'content': return <FileEdit className="h-4 w-4 text-orange-500" />;
      case 'system': return <Activity className="h-4 w-4 text-purple-500" />;
      default: return <Activity className="h-4 w-4 text-slate-400" />;
    }
  };

  const filteredLogs = useMemo(() => {
    return logs.filter((log) => {
      if (filterType !== 'all' && log.type !== filterType) return false;
      if (!searchTerm.trim()) return true;
      return matchesSmartSearch(
        [
          { value: log.action, weight: 1.35 },
          { value: log.user, weight: 1.3 },
          log.role,
          log.type,
          log.type.replace('_', ' '),
        ],
        searchTerm
      );
    });
  }, [logs, filterType, searchTerm]);

  const filteredDeletedFees = useMemo(() => {
    if (!recycleSearch.trim()) return deletedFees;
    return deletedFees.filter((f) =>
      matchesSmartSearch(
        [
          { value: f.studentName, weight: 1.35 },
          { value: f.voucherNo, weight: 1.4, isId: true },
          f.className,
          f.month,
          String(f.year),
          f.feeType,
        ],
        recycleSearch
      )
    );
  }, [deletedFees, recycleSearch]);

  const filteredDeletedExpenses = useMemo(() => {
    if (!recycleSearch.trim()) return deletedExpenses;
    return deletedExpenses.filter((e) =>
      matchesSmartSearch(
        [
          { value: e.description, weight: 1.3 },
          { value: e.receiptNo, weight: 1.4, isId: true },
          { value: e.invoiceNo, weight: 1.3, isId: true },
          e.paidTo,
          e.category,
        ],
        recycleSearch
      )
    );
  }, [deletedExpenses, recycleSearch]);

  const totalDeletedCount = deletedFees.length + deletedExpenses.length;
  const filteredDeletedCount = filteredDeletedFees.length + filteredDeletedExpenses.length;

  return (
    <div className="space-y-6 pb-16">
      <div>
        <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
          Activity Logs
        </h1>
        <p className="text-slate-500 dark:text-slate-400 font-medium text-xs sm:text-sm mt-1">
          Audit trail and deleted record recovery.
        </p>
      </div>

      {(deletedFees.length > 0 || deletedExpenses.length > 0) && (
        <div className="bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 rounded-2xl p-5 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <h2 className="text-sm font-bold text-amber-900 dark:text-amber-300 flex items-center gap-2">
              <RotateCcw className="h-4 w-4 shrink-0" /> Deleted Financial Records
            </h2>
            <SearchBar
              value={recycleSearch}
              onChange={setRecycleSearch}
              placeholder="Filter deleted fees or expenses..."
              ariaLabel="Filter soft-deleted financial records"
              clearOnEscape
              showResultCount
              resultCount={filteredDeletedCount}
              totalCount={totalDeletedCount}
              className="w-full sm:w-72"
            />
          </div>
          {filteredDeletedCount === 0 ? (
            <div className="py-6 text-center text-xs text-amber-800/80 dark:text-amber-300/80 border border-dashed border-amber-300/70 dark:border-amber-800 rounded-xl">
              No deleted records match &ldquo;{recycleSearch}&rdquo;.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {filteredDeletedFees.map((f) => (
                <div key={f.id} className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <p className="font-bold truncate">{f.studentName} — Rs {f.totalFee.toLocaleString()}</p>
                    <p className="text-[11px] text-slate-500">
                      Fee ({f.month} {f.year}){f.voucherNo ? ` • ${f.voucherNo}` : ''}
                    </p>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => handleRestoreFee(f)} className="min-h-[44px] h-11 px-4 text-xs rounded-lg shrink-0 w-full sm:w-auto">
                    Restore
                  </Button>
                </div>
              ))}
              {filteredDeletedExpenses.map((e) => (
                <div key={e.id} className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <p className="font-bold truncate">{e.description} — Rs {e.amount.toLocaleString()}</p>
                    <p className="text-[11px] text-slate-500">Expense ({e.receiptNo})</p>
                  </div>
                  <Button size="sm" variant="outline" onClick={() => handleRestoreExpense(e)} className="min-h-[44px] h-11 px-4 text-xs rounded-lg shrink-0 w-full sm:w-auto">
                    Restore
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="bg-white p-4 sm:p-6 rounded-2xl border border-slate-200 shadow-sm dark:bg-slate-900 dark:border-slate-800">
        <div className="flex flex-col sm:flex-row gap-3 sm:gap-4 justify-between mb-6">
          <SearchBar
            value={searchTerm}
            onChange={setSearchTerm}
            placeholder="Search actions, users, roles, or event types..."
            ariaLabel="Search system audit logs"
            enableShortcut
            showResultCount
            resultCount={filteredLogs.length}
            totalCount={logs.length}
            className="flex-1 max-w-md"
          />
          <div className="flex items-center gap-2 w-full sm:w-auto">
            <Filter className="h-4 w-4 text-slate-400 shrink-0" />
            <select value={filterType} onChange={(e) => setFilterType(e.target.value)} className="form-select h-11 min-h-[44px] flex-1 sm:flex-initial">
              <option value="all">All Event Types</option>
              <option value="finance">Finance &amp; Closing</option>
              <option value="security">Security &amp; Auth</option>
              <option value="user_management">User Management</option>
              <option value="agent">AI Agent Audit</option>
              <option value="system">System Settings</option>
            </select>
          </div>
        </div>

        {/* Mobile Stacked Audit Cards (< md) */}
        <div className="md:hidden space-y-3">
          {filteredLogs.length === 0 ? (
            <div className="py-10 text-center text-xs text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">
              No audit logs recorded yet in this session.
            </div>
          ) : (
            filteredLogs.map((log) => (
              <div
                key={log.id}
                className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 space-y-2.5"
              >
                <div className="flex items-start gap-3">
                  <div className="p-2 bg-white dark:bg-slate-800 rounded-lg border border-slate-200/80 dark:border-slate-700 shrink-0">
                    {getIconForType(log.type)}
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="font-bold text-slate-900 dark:text-white text-xs leading-snug break-words">
                      {log.action}
                    </p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200/70 dark:border-slate-800">
                  <div className="flex flex-col min-w-0">
                    <span className="font-bold text-slate-700 dark:text-slate-300 uppercase text-[10px] tracking-wider truncate">
                      {log.user}
                    </span>
                    <span className="text-[10px] text-slate-500 dark:text-slate-400">{formatRoleLabel(log.role)}</span>
                  </div>
                  <span
                    className={cn(
                      'px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-wider border shrink-0',
                      log.type === 'security' ? 'bg-red-50 text-red-700 border-red-100 dark:bg-red-950/40 dark:text-red-300 dark:border-red-900/50' :
                      log.type === 'finance' ? 'bg-emerald-50 text-emerald-700 border-emerald-100 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900/50' :
                      log.type === 'user_management' ? 'bg-blue-50 text-blue-700 border-blue-100 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-900/50' :
                      'bg-purple-50 text-purple-700 border-purple-100 dark:bg-purple-950/40 dark:text-purple-300 dark:border-purple-900/50'
                    )}
                  >
                    {log.type.replace('_', ' ')}
                  </span>
                </div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                  {log.timestamp && !Number.isNaN(new Date(log.timestamp).getTime())
                    ? new Date(log.timestamp).toLocaleString()
                    : '—'}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Desktop Table (>= md) */}
        <div className="hidden md:block overflow-hidden border border-slate-100 dark:border-slate-800 rounded-xl">
          <div className="overflow-x-auto overscroll-x-contain">
            <table className="min-w-full divide-y divide-slate-100 dark:divide-slate-800">
              <thead className="bg-slate-50 dark:bg-slate-800/50">
                <tr>
                  <th className="px-6 py-4 lms-table-header uppercase text-[10px]">Action Recorded</th>
                  <th className="px-6 py-4 lms-table-header uppercase text-[10px]">Authorized Entity</th>
                  <th className="px-6 py-4 lms-table-header uppercase text-[10px]">Classification</th>
                  <th className="px-6 py-4 lms-table-header text-right uppercase text-[10px]">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50 dark:divide-slate-800 text-sm">
                {filteredLogs.length === 0 ? (
                  <tr>
                    <td colSpan={4} className="px-6 py-12 text-center text-xs text-slate-400">
                      No audit logs recorded yet in this session.
                    </td>
                  </tr>
                ) : (
                  filteredLogs.map((log) => (
                    <tr key={log.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/50 transition-colors">
                      <td className="px-6 py-4">
                        <div className="flex items-center gap-3">
                          <div className="p-2 bg-slate-50 dark:bg-slate-800 rounded-lg">{getIconForType(log.type)}</div>
                          <span className="font-bold text-slate-900 dark:text-white tracking-tight text-xs">{log.action}</span>
                        </div>
                      </td>
                      <td className="px-6 py-4">
                        <div className="flex flex-col">
                          <span className="font-bold text-slate-700 dark:text-slate-300 uppercase text-[10px] tracking-widest">{log.user}</span>
                          <span className="text-[10px] text-slate-500 dark:text-slate-400">{formatRoleLabel(log.role)}</span>
                        </div>
                      </td>
                      <td className="px-6 py-4">
                        <span
                          className={cn(
                            'px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-widest border',
                            log.type === 'security' ? 'bg-red-50 text-red-700 border-red-100 dark:bg-red-950/40 dark:text-red-300 dark:border-red-900/50' :
                            log.type === 'finance' ? 'bg-emerald-50 text-emerald-700 border-emerald-100 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-900/50' :
                            log.type === 'user_management' ? 'bg-blue-50 text-blue-700 border-blue-100 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-900/50' :
                            'bg-purple-50 text-purple-700 border-purple-100 dark:bg-purple-950/40 dark:text-purple-300 dark:border-purple-900/50'
                          )}
                        >
                          {log.type.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="px-6 py-4 text-right text-slate-500 dark:text-slate-400 text-xs font-mono tabular-nums">
                        {log.timestamp && !Number.isNaN(new Date(log.timestamp).getTime())
                          ? new Date(log.timestamp).toLocaleString()
                          : '—'}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </div>
  );
}
