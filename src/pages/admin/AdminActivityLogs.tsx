import { useState, useEffect, useCallback } from 'react';
import { Activity, Search, Filter, ShieldAlert, UserPlus, FileEdit, RotateCcw, DollarSign, Bot } from 'lucide-react';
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
import { toast } from 'sonner';

export function AdminActivityLogs() {
  const [searchTerm, setSearchTerm] = useState('');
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
          (a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime()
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
      action: `Admin restored soft-deleted Fee Voucher ${fee.voucherNo || fee.id} (${fee.studentName})`,
      user: 'Root Administrator',
      role: 'admin',
      type: 'security',
    });
    toast.success(`Restored fee record for ${fee.studentName}`);
    loadData();
  };

  const handleRestoreExpense = async (exp: Expense) => {
    await restoreExpense(exp.id);
    await recordActivityLog({
      action: `Admin restored soft-deleted Expense ${exp.receiptNo || exp.id} (${exp.description})`,
      user: 'Root Administrator',
      role: 'admin',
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

  const filteredLogs = logs.filter((log) => {
    const matchesSearch =
      log.action.toLowerCase().includes(searchTerm.toLowerCase()) ||
      log.user.toLowerCase().includes(searchTerm.toLowerCase());
    const matchesFilter = filterType === 'all' || log.type === filterType;
    return matchesSearch && matchesFilter;
  });

  return (
    <div className="space-y-6 pb-16">
      <div>
        <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
          System Audit Logs &amp; Financial Restore Center
        </h1>
        <p className="text-slate-500 font-medium text-xs sm:text-sm mt-1">
          Append-only security trail, financial actions, and Admin soft-delete recovery.
        </p>
      </div>

      {(deletedFees.length > 0 || deletedExpenses.length > 0) && (
        <div className="bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-800 rounded-2xl p-5 space-y-3">
          <h2 className="text-sm font-bold text-amber-900 dark:text-amber-300 flex items-center gap-2">
            <RotateCcw className="h-4 w-4" /> Soft-Deleted Financial Records (Admin Restore)
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {deletedFees.map((f) => (
              <div key={f.id} className="p-3 rounded-xl bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <div className="min-w-0">
                  <p className="font-bold truncate">{f.studentName} — Rs {f.totalFee.toLocaleString()}</p>
                  <p className="text-[11px] text-slate-500">Fee ({f.month} {f.year})</p>
                </div>
                <Button size="sm" variant="outline" onClick={() => handleRestoreFee(f)} className="min-h-[44px] h-11 px-4 text-xs rounded-lg shrink-0 w-full sm:w-auto">
                  Restore
                </Button>
              </div>
            ))}
            {deletedExpenses.map((e) => (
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
        </div>
      )}

      <div className="bg-white p-4 sm:p-6 rounded-2xl border border-slate-200 shadow-sm dark:bg-slate-900 dark:border-slate-800">
        <div className="flex flex-col sm:flex-row gap-3 sm:gap-4 justify-between mb-6">
          <div className="relative flex-1 max-w-md group">
            <Search className="absolute left-4 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 group-focus-within:text-blue-500 transition-colors" />
            <input
              type="text"
              placeholder="Search actions or users..."
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="form-input pl-12 h-11 min-h-[44px]"
            />
          </div>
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
                    <span className="text-[10px] text-slate-400 font-mono italic">{log.role}</span>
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
                <div className="text-[11px] text-slate-400 font-mono">
                  {new Date(log.timestamp).toLocaleString()}
                </div>
              </div>
            ))
          )}
        </div>

        {/* Desktop Table (>= md) */}
        <div className="hidden md:block overflow-hidden border border-slate-100 dark:border-slate-800 rounded-xl">
          <div className="overflow-x-auto">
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
                          <span className="text-[10px] text-slate-400 font-mono italic">{log.role}</span>
                        </div>
                      </td>
                      <td className="px-6 py-4">
                        <span
                          className={cn(
                            'px-2.5 py-1 rounded-full text-[10px] font-black uppercase tracking-widest border',
                            log.type === 'security' ? 'bg-red-50 text-red-700 border-red-100' :
                            log.type === 'finance' ? 'bg-emerald-50 text-emerald-700 border-emerald-100' :
                            log.type === 'user_management' ? 'bg-blue-50 text-blue-700 border-blue-100' :
                            'bg-purple-50 text-purple-700 border-purple-100'
                          )}
                        >
                          {log.type.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="px-6 py-4 text-right text-slate-400 text-xs font-mono">
                        {new Date(log.timestamp).toLocaleString()}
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
