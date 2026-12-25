import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  BarChart3,
  CheckCircle2,
  Download,
  FileDown,
  FileSpreadsheet,
  Loader2,
  Printer,
  RefreshCw,
  Scale,
  TrendingUp,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatRs, roundMoney, todayLocalYmd } from '@/lib/financeEngine';
import { escapeCsvCell } from '@/lib/rustReports';
import {
  type A4ReportPayload,
  downloadA4ReportViaPythonOrPrint,
  formatActorLabel,
  formatRoleLabel,
  resolveCurrentPrintActor,
} from '@/lib/pdf/pythonPrintClient';
import type { AgingBucketLabel, FinancialStatementsResponse } from '@/lib/accounting/erpTypes';
import {
  computeCashFlowStatement,
  computeFinancialStatementsFromLedger,
  computePayablesAging,
  computeReceivablesAging,
} from '@/lib/accounting/ledgerEngine';
import { useAccountingErp, type UseAccountingErpResult } from './useAccountingErp';

export type StatementTab = 'income' | 'balance' | 'trial' | 'cashflow';

/**
 * Finite signed monetary parser.
 * Rejects NaN, Infinity, null, undefined, and malformed strings (returning 0),
 * while preserving negative financial values (deficits, outflows, negative equity/variance).
 */
function parseSignedMoney(value: unknown): number {
  if (value === null || value === undefined || value === '') return 0;
  const num =
    typeof value === 'number'
      ? value
      : Number(String(value).replace(/,/g, '').trim());
  if (!Number.isFinite(num)) return 0;
  return roundMoney(num);
}

function fmtFixed(value: unknown): string {
  return parseSignedMoney(value).toFixed(2);
}

function formatMoney(amount: unknown, currency: string = 'PKR'): string {
  const safe = parseSignedMoney(amount);
  if (!currency || currency.toUpperCase() === 'PKR') {
    // Delegate to canonical formatRs while preserving 'Rs.' prefix required by financial statement tests
    return formatRs(safe).replace(/^(-?)Rs /, '$1Rs. ');
  }
  const isNeg = safe < 0;
  const abs = Math.abs(safe);
  const isWhole = Math.abs(abs - Math.round(abs)) < 0.005;
  const formatted = abs.toLocaleString('en-US', {
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: isWhole ? 0 : 2,
  });
  return isNeg ? `-${currency} ${formatted}` : `${currency} ${formatted}`;
}

/**
 * Safe percentage calculator guarded against divide-by-zero and non-finite outputs.
 * Returns null when denominator is <= 0 or result is not finite.
 */
function formatSafePercent(numerator: unknown, denominator: unknown): string | null {
  const num = parseSignedMoney(numerator);
  const den = parseSignedMoney(denominator);
  if (den <= 0) return null;
  const pct = (num / den) * 100;
  if (!Number.isFinite(pct)) return null;
  return `${pct.toFixed(1)}%`;
}

function signedFlowTone(value: number): string {
  if (value > 0) return 'text-emerald-700 dark:text-emerald-400';
  if (value < 0) return 'text-rose-700 dark:text-rose-400';
  return 'text-foreground';
}

function downloadCsv(
  filename: string,
  headers: string[],
  rows: Array<Array<string | number>>
): boolean {
  try {
    const csvContent = [
      headers.map(escapeCsvCell).join(','),
      ...rows.map((row) => row.map(escapeCsvCell).join(',')),
    ].join('\n');

    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return true;
  } catch {
    return false;
  }
}

function agingBucketCardClass(bucket: AgingBucketLabel, amount: number): string {
  if (amount > 0 && bucket === '90+') {
    return 'border-rose-200 bg-rose-50/60 dark:border-rose-800 dark:bg-rose-950/30';
  }
  if (amount > 0 && bucket === '61-90') {
    return 'border-amber-200 bg-amber-50/60 dark:border-amber-800 dark:bg-amber-950/30';
  }
  return 'border-border bg-muted/20';
}

const AGING_BUCKETS: readonly AgingBucketLabel[] = ['0-30', '31-60', '61-90', '90+'];

export interface FinancialStatementsPanelProps {
  erp?: UseAccountingErpResult;
  activeSubTab?: StatementTab;
  onSubTabChange?: (tab: StatementTab) => void;
}

export const FinancialStatementsPanel: React.FC<FinancialStatementsPanelProps> = ({
  erp: externalErp,
  activeSubTab,
  onSubTabChange,
}) => {
  const internalErp = useAccountingErp();
  const erp = externalErp ?? internalErp;
  const { bundle, statements, isLoading, refresh, fromDate, toDate, setDateRange } = erp;

  const [internalTab, setInternalTab] = useState<StatementTab>('income');
  const activeTab = activeSubTab ?? internalTab;
  const handleSubTabChange = (next: StatementTab) => {
    if (onSubTabChange) {
      onSubTabChange(next);
    } else {
      setInternalTab(next);
    }
  };
  const [isExportingPdf, setIsExportingPdf] = useState(false);
  const currency = bundle?.settings?.base_currency || 'PKR';

  const isDateRangeInvalid = Boolean(fromDate && toDate && fromDate > toDate);
  const isAllTimeRange = Boolean(fromDate && fromDate <= '2000-01-01');

  const todayYmd = todayLocalYmd(new Date());
  const thisMonthStart = useMemo(() => {
    const now = new Date();
    return todayLocalYmd(new Date(now.getFullYear(), now.getMonth(), 1));
  }, []);
  const thisQuarterStart = useMemo(() => {
    const now = new Date();
    return todayLocalYmd(new Date(now.getFullYear(), Math.floor(now.getMonth() / 3) * 3, 1));
  }, []);

  const printActor = useMemo(() => {
    const fallback = resolveCurrentPrintActor();
    if (erp.user?.name) {
      const roleLabel = formatRoleLabel(erp.user.role || fallback.role);
      return {
        name: erp.user.name,
        role: erp.user.role || fallback.role,
        roleLabel,
        label: formatActorLabel(erp.user.name, roleLabel, fallback),
      };
    }
    return fallback;
  }, [erp.user?.name, erp.user?.role]);

  const schoolName = useMemo(() => {
    if (typeof localStorage !== 'undefined') {
      const saved = localStorage.getItem('bls_school_name');
      if (saved && saved.trim()) return saved.trim();
    }
    return 'BLS School System';
  }, []);

  const activeStatementTitle = useMemo(() => {
    switch (activeTab) {
      case 'income':
        return 'Income Statement (Profit & Loss)';
      case 'balance':
        return 'Balance Sheet';
      case 'trial':
        return 'Trial Balance';
      case 'cashflow':
        return 'Cash Flow & Aging Statement';
    }
  }, [activeTab]);

  const effectiveStatements: FinancialStatementsResponse | null = useMemo(() => {
    if (statements) return statements;
    if (!bundle) return null;
    return computeFinancialStatementsFromLedger(
      bundle.accounts ?? [],
      bundle.journalEntries ?? [],
      bundle.journalLines ?? [],
      fromDate,
      toDate
    );
  }, [statements, bundle, fromDate, toDate]);

  const incomeRows = useMemo(
    () =>
      (effectiveStatements?.accounts ?? [])
        .filter((a) => a.account_type === 'income')
        .map((a) => ({
          ...a,
          amount: roundMoney(parseSignedMoney(a.period_credit) - parseSignedMoney(a.period_debit)),
        })),
    [effectiveStatements]
  );

  const expenseRows = useMemo(
    () =>
      (effectiveStatements?.accounts ?? [])
        .filter((a) => a.account_type === 'expense')
        .map((a) => ({
          ...a,
          amount: roundMoney(parseSignedMoney(a.period_debit) - parseSignedMoney(a.period_credit)),
        })),
    [effectiveStatements]
  );

  const assetRows = useMemo(
    () =>
      (effectiveStatements?.accounts ?? [])
        .filter((a) => a.account_type === 'asset')
        .map((a) => ({
          ...a,
          amount: roundMoney(parseSignedMoney(a.cum_debit) - parseSignedMoney(a.cum_credit)),
        })),
    [effectiveStatements]
  );

  const liabilityRows = useMemo(
    () =>
      (effectiveStatements?.accounts ?? [])
        .filter((a) => a.account_type === 'liability')
        .map((a) => ({
          ...a,
          amount: roundMoney(parseSignedMoney(a.cum_credit) - parseSignedMoney(a.cum_debit)),
        })),
    [effectiveStatements]
  );

  const equityRows = useMemo(
    () =>
      (effectiveStatements?.accounts ?? [])
        .filter((a) => a.account_type === 'equity')
        .map((a) => ({
          ...a,
          amount: roundMoney(parseSignedMoney(a.cum_credit) - parseSignedMoney(a.cum_debit)),
        })),
    [effectiveStatements]
  );

  const equityBaseTotal = useMemo(
    () => equityRows.reduce((sum, r) => roundMoney(sum + parseSignedMoney(r.amount)), 0),
    [equityRows]
  );

  // Executive KPI figures — strictly parsed with parseSignedMoney so negative values are never clamped to 0
  const totalIncome = parseSignedMoney(effectiveStatements?.income_statement?.total_income);
  const totalExpense = parseSignedMoney(effectiveStatements?.income_statement?.total_expense);
  const netSurplus = parseSignedMoney(effectiveStatements?.income_statement?.net_surplus);
  const surplusMarginPct = formatSafePercent(netSurplus, totalIncome);
  const expenseRatioPct = formatSafePercent(totalExpense, totalIncome);

  const totalAssets = parseSignedMoney(effectiveStatements?.balance_sheet?.total_assets);
  const totalLiabilities = parseSignedMoney(effectiveStatements?.balance_sheet?.total_liabilities);
  const totalEquityAndSurplus = parseSignedMoney(
    effectiveStatements?.balance_sheet?.total_equity_and_surplus
  );
  const accumulatedAndCurrentSurplus = useMemo(
    () => roundMoney(totalEquityAndSurplus - equityBaseTotal),
    [totalEquityAndSurplus, equityBaseTotal]
  );
  const totalLiabAndEquity = roundMoney(totalLiabilities + totalEquityAndSurplus);
  const balanceSheetVariance = roundMoney(totalAssets - totalLiabAndEquity);
  const isBalanceSheetBalanced = Boolean(
    effectiveStatements?.balance_sheet?.is_balanced && Math.abs(balanceSheetVariance) < 0.005
  );

  const trialAccounts = useMemo(
    () => effectiveStatements?.accounts ?? [],
    [effectiveStatements]
  );
  const trialTotalDebit = parseSignedMoney(effectiveStatements?.trial_balance?.total_debit);
  const trialTotalCredit = parseSignedMoney(effectiveStatements?.trial_balance?.total_credit);
  const trialVariance = roundMoney(trialTotalDebit - trialTotalCredit);
  const isTrialBalanced = Boolean(
    effectiveStatements?.trial_balance?.is_balanced && Math.abs(trialVariance) < 0.005
  );

  const cashFlow = useMemo(() => {
    if (!bundle) return null;
    return computeCashFlowStatement(
      bundle.accounts ?? [],
      bundle.journalEntries ?? [],
      bundle.journalLines ?? [],
      fromDate,
      toDate
    );
  }, [bundle, fromDate, toDate]);

  const cfOperatingIn = parseSignedMoney(cashFlow?.operating_inflows);
  const cfOperatingOut = parseSignedMoney(cashFlow?.operating_outflows);
  const cfNetOperating = parseSignedMoney(cashFlow?.net_operating);
  const cfInvestingIn = parseSignedMoney(cashFlow?.investing_inflows);
  const cfInvestingOut = parseSignedMoney(cashFlow?.investing_outflows);
  const cfNetInvesting = parseSignedMoney(cashFlow?.net_investing);
  const cfFinancingIn = parseSignedMoney(cashFlow?.financing_inflows);
  const cfFinancingOut = parseSignedMoney(cashFlow?.financing_outflows);
  const cfNetFinancing = parseSignedMoney(cashFlow?.net_financing);
  const cfOpeningCash = parseSignedMoney(cashFlow?.opening_cash_balance);
  const cfNetChange = parseSignedMoney(cashFlow?.net_cash_change);
  const cfClosingCash = parseSignedMoney(cashFlow?.closing_cash_balance);

  const receivablesAging = useMemo(() => {
    if (!bundle) return null;
    return computeReceivablesAging(bundle.feeInvoices ?? [], toDate);
  }, [bundle, toDate]);

  const payablesAging = useMemo(() => {
    if (!bundle) return null;
    const summary = computePayablesAging(bundle.vendorBills ?? [], toDate);
    const vendorMap = new Map((bundle.vendors ?? []).map((v) => [v.id, v.name]));
    return {
      ...summary,
      rows: (summary.rows ?? []).map((r) => ({
        ...r,
        entity_name: vendorMap.get(r.entity_id) ?? r.entity_name,
      })),
    };
  }, [bundle, toDate]);

  const hasIncomeActivity =
    totalIncome !== 0 ||
    totalExpense !== 0 ||
    incomeRows.some((r) => r.amount !== 0) ||
    expenseRows.some((r) => r.amount !== 0);

  const hasTrialActivity =
    trialTotalDebit !== 0 ||
    trialTotalCredit !== 0 ||
    trialAccounts.some(
      (r) =>
        parseSignedMoney(r.cum_debit) !== 0 ||
        parseSignedMoney(r.cum_credit) !== 0 ||
        parseSignedMoney(r.period_debit) !== 0 ||
        parseSignedMoney(r.period_credit) !== 0
    );

  const hasCashFlowActivity =
    cfOpeningCash !== 0 ||
    cfOperatingIn !== 0 ||
    cfOperatingOut !== 0 ||
    cfInvestingIn !== 0 ||
    cfInvestingOut !== 0 ||
    cfFinancingIn !== 0 ||
    cfFinancingOut !== 0;

  const applyPreset = (preset: 'month' | 'quarter' | 'all') => {
    const now = new Date();
    const today = todayLocalYmd(now);

    if (preset === 'month') {
      const start = new Date(now.getFullYear(), now.getMonth(), 1);
      setDateRange(todayLocalYmd(start), today);
      return;
    }
    if (preset === 'quarter') {
      const qStartMonth = Math.floor(now.getMonth() / 3) * 3;
      const start = new Date(now.getFullYear(), qStartMonth, 1);
      setDateRange(todayLocalYmd(start), today);
      return;
    }
    setDateRange('2000-01-01', today);
  };

  const fiscalYearPresets = useMemo(
    () =>
      (bundle?.fiscalYears ?? [])
        .filter((fy) => Boolean(fy?.id && fy.start_date && fy.end_date))
        .slice(0, 3),
    [bundle?.fiscalYears]
  );

  const handleExportCsv = () => {
    if (activeTab === 'cashflow') {
      if (!cashFlow) {
        toast.error('No cash flow data available to export.');
        return;
      }
      const rows: Array<Array<string | number>> = [
        ['Cash Flow', 'Operating Inflows', fmtFixed(cfOperatingIn)],
        ['Cash Flow', 'Operating Outflows', fmtFixed(cfOperatingOut)],
        ['Cash Flow', 'Net Operating Cash Flow', fmtFixed(cfNetOperating)],
        ['Cash Flow', 'Investing Inflows', fmtFixed(cfInvestingIn)],
        ['Cash Flow', 'Investing Outflows', fmtFixed(cfInvestingOut)],
        ['Cash Flow', 'Net Investing Cash Flow', fmtFixed(cfNetInvesting)],
        ['Cash Flow', 'Financing Inflows', fmtFixed(cfFinancingIn)],
        ['Cash Flow', 'Financing Outflows', fmtFixed(cfFinancingOut)],
        ['Cash Flow', 'Net Financing Cash Flow', fmtFixed(cfNetFinancing)],
        ['Cash Flow', 'Opening Cash Balance', fmtFixed(cfOpeningCash)],
        ['Cash Flow', 'Net Cash Change', fmtFixed(cfNetChange)],
        ['Cash Flow', 'Closing Cash Balance', fmtFixed(cfClosingCash)],
        ['Receivables Aging Total', `As of ${toDate}`, fmtFixed(receivablesAging?.total)],
        ['Payables Aging Total', `As of ${toDate}`, fmtFixed(payablesAging?.total)],
      ];
      if (
        downloadCsv(
          `cashflow-aging_${fromDate}_to_${toDate}.csv`,
          ['Report', 'Item', `Amount (${currency})`],
          rows
        )
      ) {
        toast.success('Cash Flow & Aging exported to CSV.');
      } else {
        toast.error('Failed to export Cash Flow CSV.');
      }
      return;
    }

    if (!effectiveStatements) {
      toast.error('No financial statement data available to export.');
      return;
    }

    if (activeTab === 'income') {
      const rows: Array<Array<string | number>> = [
        ...incomeRows.map((r) => ['Income', r.code, r.name, fmtFixed(r.amount)]),
        ['Total Income', '', '', fmtFixed(totalIncome)],
        ...expenseRows.map((r) => ['Expense', r.code, r.name, fmtFixed(r.amount)]),
        ['Total Expenses', '', '', fmtFixed(totalExpense)],
        ['Net Surplus / (Deficit)', '', '', fmtFixed(netSurplus)],
      ];
      if (
        downloadCsv(
          `income-statement_${fromDate}_to_${toDate}.csv`,
          ['Category', 'Code', 'Account Head', `Amount (${currency})`],
          rows
        )
      ) {
        toast.success('Income Statement exported to CSV.');
      } else {
        toast.error('Failed to export Income Statement CSV.');
      }
      return;
    }

    if (activeTab === 'balance') {
      const rows: Array<Array<string | number>> = [
        ...assetRows.map((r) => ['Asset', r.code, r.name, fmtFixed(r.amount)]),
        ['Total Assets', '', '', fmtFixed(totalAssets)],
        ...liabilityRows.map((r) => ['Liability', r.code, r.name, fmtFixed(r.amount)]),
        ['Total Liabilities', '', '', fmtFixed(totalLiabilities)],
        ...equityRows.map((r) => ['Equity', r.code, r.name, fmtFixed(r.amount)]),
        [
          'Equity & Surplus',
          'SURP',
          'Retained & Current Period Surplus',
          fmtFixed(accumulatedAndCurrentSurplus),
        ],
        ['Total Equity & Surplus', '', '', fmtFixed(totalEquityAndSurplus)],
        ['Total Liabilities + Equity', '', '', fmtFixed(totalLiabAndEquity)],
        ['Balance Variance (Assets - L&E)', '', '', fmtFixed(balanceSheetVariance)],
      ];
      if (
        downloadCsv(
          `balance-sheet_as-of_${toDate}.csv`,
          ['Section', 'Code', 'Account Head', `Balance (${currency})`],
          rows
        )
      ) {
        toast.success('Balance Sheet exported to CSV.');
      } else {
        toast.error('Failed to export Balance Sheet CSV.');
      }
      return;
    }

    const rows: Array<Array<string | number>> = [
      ...trialAccounts.map((r) => [
        r.code,
        r.name,
        r.account_type,
        fmtFixed(r.period_debit),
        fmtFixed(r.period_credit),
        fmtFixed(r.cum_debit),
        fmtFixed(r.cum_credit),
        fmtFixed(r.net_balance),
      ]),
      [
        'TOTAL',
        '',
        '',
        '',
        '',
        fmtFixed(trialTotalDebit),
        fmtFixed(trialTotalCredit),
        fmtFixed(trialVariance),
      ],
    ];
    if (
      downloadCsv(
        `trial-balance_${fromDate}_to_${toDate}.csv`,
        [
          'Code',
          'Account Name',
          'Type',
          'Period Debit',
          'Period Credit',
          'Cumulative Debit',
          'Cumulative Credit',
          'Net Balance',
        ],
        rows
      )
    ) {
      toast.success('Trial Balance exported to CSV.');
    } else {
      toast.error('Failed to export Trial Balance CSV.');
    }
  };

  const handlePrint = () => {
    try {
      if (typeof window === 'undefined' || typeof window.print !== 'function') {
        toast.error('Print preview is unavailable in this environment.');
        return;
      }
      window.print();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to open print preview.');
    }
  };

  const handleDownloadPythonA4Pdf = async () => {
    if (activeTab === 'cashflow' && !cashFlow) {
      toast.error('No cash flow data available to export.');
      return;
    }
    if (activeTab !== 'cashflow' && !effectiveStatements) {
      toast.error('No financial statement data available to export.');
      return;
    }

    setIsExportingPdf(true);
    try {
      const printedAt = new Date().toLocaleString('en-GB');
      let payload: A4ReportPayload;

      if (activeTab === 'income') {
        payload = {
          title: 'Income Statement (Profit & Loss)',
          subtitle: `Period: ${fromDate} to ${toDate} (${currency})`,
          schoolName,
          filename: `income-statement_${fromDate}_to_${toDate}.pdf`,
          printedBy: printActor.label,
          printedByName: printActor.name,
          printedByRole: printActor.roleLabel,
          printedAt,
          headers: ['Category', 'Code', 'Account Head', `Amount (${currency})`],
          rows: [
            ...incomeRows.map((r) => ['Income', r.code, r.name, fmtFixed(r.amount)]),
            ['Total Income', '', '', fmtFixed(totalIncome)],
            ...expenseRows.map((r) => ['Expense', r.code, r.name, fmtFixed(r.amount)]),
            ['Total Expenses', '', '', fmtFixed(totalExpense)],
            ['Net Surplus / (Deficit)', '', '', fmtFixed(netSurplus)],
          ],
          summary: [
            { label: 'Total Income', value: formatMoney(totalIncome, currency) },
            { label: 'Total Expenses', value: formatMoney(totalExpense, currency) },
            { label: 'Net Surplus / (Deficit)', value: formatMoney(netSurplus, currency) },
          ],
        };
      } else if (activeTab === 'balance') {
        payload = {
          title: 'Balance Sheet',
          subtitle: `As of ${toDate} (${currency})`,
          schoolName,
          filename: `balance-sheet_as-of_${toDate}.pdf`,
          printedBy: printActor.label,
          printedByName: printActor.name,
          printedByRole: printActor.roleLabel,
          printedAt,
          headers: ['Section', 'Code', 'Account Head', `Balance (${currency})`],
          rows: [
            ...assetRows.map((r) => ['Asset', r.code, r.name, fmtFixed(r.amount)]),
            ['Total Assets', '', '', fmtFixed(totalAssets)],
            ...liabilityRows.map((r) => ['Liability', r.code, r.name, fmtFixed(r.amount)]),
            ['Total Liabilities', '', '', fmtFixed(totalLiabilities)],
            ...equityRows.map((r) => ['Equity', r.code, r.name, fmtFixed(r.amount)]),
            [
              'Equity & Surplus',
              'SURP',
              'Retained & Current Period Surplus',
              fmtFixed(accumulatedAndCurrentSurplus),
            ],
            ['Total Equity & Surplus', '', '', fmtFixed(totalEquityAndSurplus)],
            ['Total Liabilities + Equity', '', '', fmtFixed(totalLiabAndEquity)],
            ['Balance Variance', '', '', fmtFixed(balanceSheetVariance)],
          ],
          summary: [
            { label: 'Total Assets', value: formatMoney(totalAssets, currency) },
            { label: 'Total Liabilities', value: formatMoney(totalLiabilities, currency) },
            {
              label: 'Total Equity & Surplus',
              value: formatMoney(totalEquityAndSurplus, currency),
            },
          ],
        };
      } else if (activeTab === 'trial') {
        payload = {
          title: 'Trial Balance',
          subtitle: `Period: ${fromDate} to ${toDate} (${currency})`,
          schoolName,
          filename: `trial-balance_${fromDate}_to_${toDate}.pdf`,
          printedBy: printActor.label,
          printedByName: printActor.name,
          printedByRole: printActor.roleLabel,
          printedAt,
          headers: [
            'Code',
            'Account Name',
            'Type',
            'Period Dr',
            'Period Cr',
            'Total Debit',
            'Total Credit',
            'Net Balance',
          ],
          rows: [
            ...trialAccounts.map((r) => [
              r.code,
              r.name,
              r.account_type,
              fmtFixed(r.period_debit),
              fmtFixed(r.period_credit),
              fmtFixed(r.cum_debit),
              fmtFixed(r.cum_credit),
              fmtFixed(r.net_balance),
            ]),
            [
              'TOTAL',
              '',
              '',
              '',
              '',
              fmtFixed(trialTotalDebit),
              fmtFixed(trialTotalCredit),
              fmtFixed(trialVariance),
            ],
          ],
          summary: [
            { label: 'Total Debit', value: formatMoney(trialTotalDebit, currency) },
            { label: 'Total Credit', value: formatMoney(trialTotalCredit, currency) },
            { label: 'Variance (Dr - Cr)', value: formatMoney(trialVariance, currency) },
          ],
        };
      } else {
        payload = {
          title: 'Cash Flow & Aging Statement',
          subtitle: `Period: ${fromDate} to ${toDate} (${currency})`,
          schoolName,
          filename: `cashflow-aging_${fromDate}_to_${toDate}.pdf`,
          printedBy: printActor.label,
          printedByName: printActor.name,
          printedByRole: printActor.roleLabel,
          printedAt,
          headers: ['Report', 'Item', `Amount (${currency})`],
          rows: [
            ['Cash Flow', 'Operating Inflows', fmtFixed(cfOperatingIn)],
            ['Cash Flow', 'Operating Outflows', fmtFixed(cfOperatingOut)],
            ['Cash Flow', 'Net Operating Cash Flow', fmtFixed(cfNetOperating)],
            ['Cash Flow', 'Investing Inflows', fmtFixed(cfInvestingIn)],
            ['Cash Flow', 'Investing Outflows', fmtFixed(cfInvestingOut)],
            ['Cash Flow', 'Net Investing Cash Flow', fmtFixed(cfNetInvesting)],
            ['Cash Flow', 'Financing Inflows', fmtFixed(cfFinancingIn)],
            ['Cash Flow', 'Financing Outflows', fmtFixed(cfFinancingOut)],
            ['Cash Flow', 'Net Financing Cash Flow', fmtFixed(cfNetFinancing)],
            ['Cash Flow', 'Opening Cash Balance', fmtFixed(cfOpeningCash)],
            ['Cash Flow', 'Net Cash Change', fmtFixed(cfNetChange)],
            ['Cash Flow', 'Closing Cash Balance', fmtFixed(cfClosingCash)],
            ['Receivables Aging Total', `As of ${toDate}`, fmtFixed(receivablesAging?.total)],
            ['Payables Aging Total', `As of ${toDate}`, fmtFixed(payablesAging?.total)],
          ],
          summary: [
            { label: 'Opening Cash', value: formatMoney(cfOpeningCash, currency) },
            { label: 'Net Change', value: formatMoney(cfNetChange, currency) },
            { label: 'Closing Cash', value: formatMoney(cfClosingCash, currency) },
          ],
        };
      }

      const generated = await downloadA4ReportViaPythonOrPrint(payload, () => {
        toast.info('Python A4 PDF engine offline — opening browser A4 Print Preview.');
        handlePrint();
      });

      if (generated) {
        toast.success(`${activeStatementTitle} A4 PDF downloaded via Python PDF Engine.`);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to generate A4 PDF.');
    } finally {
      setIsExportingPdf(false);
    }
  };

  const printedTimestamp = new Date().toLocaleString('en-GB');
  const exportDisabled =
    isLoading || (activeTab === 'cashflow' ? !cashFlow : !effectiveStatements);

  const renderEmptyPeriodCta = (message: string) => (
    <div className="print:hidden flex flex-col sm:flex-row sm:items-center justify-between gap-2 rounded-lg border border-dashed border-border bg-muted/20 px-3.5 py-2.5 text-xs text-muted-foreground">
      <span className="min-w-0">{message}</span>
      {!isAllTimeRange ? (
        <Button
          variant="secondary"
          size="sm"
          className="shrink-0 min-h-[44px] md:min-h-[28px] text-xs"
          onClick={() => applyPreset('all')}
        >
          View All Time
        </Button>
      ) : (
        <Button
          variant="secondary"
          size="sm"
          className="shrink-0 min-h-[44px] md:min-h-[28px] text-xs"
          onClick={() => void refresh()}
          disabled={isLoading}
        >
          Refresh Ledger
        </Button>
      )}
    </div>
  );

  return (
    <div className="space-y-4 min-w-0 fs-a4-printable">
      <style>
        {`
          @media print {
            @page {
              size: A4 portrait;
              margin: 12mm;
            }
            .fs-a4-printable {
              width: 100% !important;
              max-width: 186mm !important;
              margin: 0 auto !important;
              color: #0f172a !important;
              background: #ffffff !important;
              -webkit-print-color-adjust: exact;
              print-color-adjust: exact;
            }
            .fs-a4-printable table {
              font-size: 11px !important;
              page-break-inside: auto;
            }
            .fs-a4-printable tr {
              page-break-inside: avoid;
              break-inside: avoid;
            }
          }
        `}
      </style>

      {/* Print-only A4 Statement Header */}
      <div className="hidden print:block border-b-2 border-slate-900 pb-3 mb-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-bold uppercase tracking-widest text-slate-600">{schoolName}</p>
            <h1 className="text-xl font-bold text-slate-900 uppercase mt-0.5">
              {activeStatementTitle}
            </h1>
            <p className="text-xs text-slate-600 mt-0.5">
              {activeTab === 'balance' ? `As of ${toDate}` : `Period: ${fromDate} to ${toDate}`}{' '}
              &bull; Currency: {currency}
            </p>
          </div>
          <div className="text-right text-[11px] text-slate-700 font-mono">
            <div>
              <strong>Printed By:</strong> {printActor.label}
            </div>
            <div>Printed: {printedTimestamp}</div>
          </div>
        </div>
      </div>

      {/* Executive Header & Export Actions */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 print:hidden">
        <div className="min-w-0">
          <h2 className="text-lg sm:text-xl font-semibold tracking-tight flex items-center gap-2">
            <BarChart3 className="h-5 w-5 text-primary shrink-0" />
            <span className="truncate">Financial Statements</span>
          </h2>
          <p className="text-xs text-muted-foreground mt-0.5 tabular-nums">
            {activeTab === 'balance' ? `As of ${toDate}` : `${fromDate} to ${toDate}`} &bull;{' '}
            {currency}
          </p>
        </div>

        <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2 w-full sm:w-auto print:hidden">
          <Button
            variant="outline"
            size="sm"
            className="min-h-[44px] md:min-h-[32px] justify-center"
            onClick={() => void refresh()}
            disabled={isLoading}
          >
            <RefreshCw className={`h-4 w-4 mr-1.5 shrink-0 ${isLoading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="min-h-[44px] md:min-h-[32px] justify-center"
            onClick={handleExportCsv}
            disabled={exportDisabled}
          >
            <Download className="h-4 w-4 mr-1.5 shrink-0" />
            Export CSV
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="min-h-[44px] md:min-h-[32px] justify-center"
            onClick={() => void handleDownloadPythonA4Pdf()}
            disabled={isExportingPdf || exportDisabled}
            aria-busy={isExportingPdf}
          >
            {isExportingPdf ? (
              <Loader2 className="h-4 w-4 mr-1.5 shrink-0 animate-spin" />
            ) : (
              <FileDown className="h-4 w-4 mr-1.5 shrink-0" />
            )}
            {isExportingPdf ? 'Generating...' : 'A4 PDF'}
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="min-h-[44px] md:min-h-[32px] justify-center"
            onClick={handlePrint}
          >
            <Printer className="h-4 w-4 mr-1.5 shrink-0" />
            Print A4
          </Button>
        </div>
      </div>

      {/* Date Range & Presets */}
      <Card className="print:hidden">
        <CardContent className="p-3 sm:p-4 space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="grid grid-cols-1 min-[360px]:grid-cols-2 sm:flex sm:items-end gap-2.5 w-full sm:w-auto">
              <div className="space-y-1 min-w-0">
                <Label htmlFor="fs-from-date" className="text-xs">
                  From Date
                </Label>
                <Input
                  id="fs-from-date"
                  type="date"
                  value={fromDate}
                  onChange={(e) => setDateRange(e.target.value, toDate)}
                  className="w-full sm:w-40 min-h-[44px] md:min-h-[36px] tabular-nums"
                />
              </div>
              <div className="space-y-1 min-w-0">
                <Label htmlFor="fs-to-date" className="text-xs">
                  To Date
                </Label>
                <Input
                  id="fs-to-date"
                  type="date"
                  value={toDate}
                  onChange={(e) => setDateRange(fromDate, e.target.value)}
                  className="w-full sm:w-40 min-h-[44px] md:min-h-[36px] tabular-nums"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                variant={fromDate === thisMonthStart && toDate === todayYmd ? 'default' : 'secondary'}
                size="sm"
                className="min-h-[44px] md:min-h-[32px] text-xs"
                onClick={() => applyPreset('month')}
              >
                This Month
              </Button>
              <Button
                variant={
                  fromDate === thisQuarterStart && toDate === todayYmd ? 'default' : 'secondary'
                }
                size="sm"
                className="min-h-[44px] md:min-h-[32px] text-xs"
                onClick={() => applyPreset('quarter')}
              >
                This Quarter
              </Button>
              {fiscalYearPresets.map((fy) => {
                const active = fromDate === fy.start_date && toDate === fy.end_date;
                return (
                  <Button
                    key={fy.id}
                    variant={active ? 'default' : 'secondary'}
                    size="sm"
                    className="min-h-[44px] md:min-h-[32px] text-xs"
                    onClick={() => setDateRange(fy.start_date, fy.end_date)}
                  >
                    {fy.name}
                  </Button>
                );
              })}
              <Button
                variant={isAllTimeRange ? 'default' : 'secondary'}
                size="sm"
                className="min-h-[44px] md:min-h-[32px] text-xs"
                onClick={() => applyPreset('all')}
              >
                All Time
              </Button>
            </div>
          </div>

          {isDateRangeInvalid && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200">
              <span className="flex items-center gap-1.5">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                From Date is after To Date — statements may be empty.
              </span>
              <Button
                variant="outline"
                size="sm"
                className="min-h-[44px] md:min-h-[28px] text-xs border-amber-300 dark:border-amber-700"
                onClick={() => setDateRange(toDate, fromDate)}
              >
                <ArrowLeftRight className="h-3 w-3 mr-1" />
                Swap Dates
              </Button>
            </div>
          )}
        </CardContent>
      </Card>

      <Tabs
        value={activeTab}
        onValueChange={(val) => handleSubTabChange(val as StatementTab)}
        className="w-full min-w-0"
      >
        <TabsList className="grid w-full grid-cols-2 lg:grid-cols-4 h-auto print:hidden">
          <TabsTrigger
            value="income"
            className="flex items-center justify-center gap-1.5 py-2 px-2 min-h-[44px] md:min-h-[36px] text-xs sm:text-sm min-w-0"
          >
            <TrendingUp className="h-4 w-4 shrink-0" />
            <span className="truncate">Profit &amp; Loss</span>
          </TabsTrigger>
          <TabsTrigger
            value="balance"
            className="flex items-center justify-center gap-1.5 py-2 px-2 min-h-[44px] md:min-h-[36px] text-xs sm:text-sm min-w-0"
          >
            <Scale className="h-4 w-4 shrink-0" />
            <span className="truncate">Balance Sheet</span>
          </TabsTrigger>
          <TabsTrigger
            value="trial"
            className="flex items-center justify-center gap-1.5 py-2 px-2 min-h-[44px] md:min-h-[36px] text-xs sm:text-sm min-w-0"
          >
            <FileSpreadsheet className="h-4 w-4 shrink-0" />
            <span className="truncate">Trial Balance</span>
          </TabsTrigger>
          <TabsTrigger
            value="cashflow"
            className="flex items-center justify-center gap-1.5 py-2 px-2 min-h-[44px] md:min-h-[36px] text-xs sm:text-sm min-w-0"
          >
            <BarChart3 className="h-4 w-4 shrink-0" />
            <span className="truncate">Cash Flow &amp; Aging</span>
          </TabsTrigger>
        </TabsList>

        {/* ================================================================ */}
        {/* 1. INCOME STATEMENT (P&L)                                        */}
        {/* ================================================================ */}
        <TabsContent value="income" className="space-y-4 mt-4">
          {!effectiveStatements ? (
            <Card>
              <CardContent className="py-10 text-center space-y-3">
                <p className="text-sm text-muted-foreground">
                  {isLoading
                    ? 'Loading income statement...'
                    : 'No income statement data for this period.'}
                </p>
                {!isLoading && !isAllTimeRange && (
                  <Button variant="secondary" size="sm" onClick={() => applyPreset('all')}>
                    View All Time
                  </Button>
                )}
              </CardContent>
            </Card>
          ) : (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <Card className="min-w-0">
                  <CardContent className="p-3 sm:p-4">
                    <div className="text-xs font-medium text-muted-foreground">Total Income</div>
                    <div className="text-base min-[380px]:text-lg sm:text-xl font-bold font-mono text-emerald-700 dark:text-emerald-400 mt-1 tabular-nums break-words">
                      {formatMoney(totalIncome, currency)}
                    </div>
                    <div className="text-[11px] text-muted-foreground mt-1 tabular-nums">
                      {incomeRows.length} income {incomeRows.length === 1 ? 'head' : 'heads'}
                    </div>
                  </CardContent>
                </Card>

                <Card className="min-w-0">
                  <CardContent className="p-3 sm:p-4">
                    <div className="text-xs font-medium text-muted-foreground">Total Expenses</div>
                    <div className="text-base min-[380px]:text-lg sm:text-xl font-bold font-mono text-rose-700 dark:text-rose-400 mt-1 tabular-nums break-words">
                      {formatMoney(totalExpense, currency)}
                    </div>
                    <div className="text-[11px] text-muted-foreground mt-1 tabular-nums">
                      {expenseRatioPct ? `${expenseRatioPct} of income` : `${expenseRows.length} expense ${expenseRows.length === 1 ? 'head' : 'heads'}`}
                    </div>
                  </CardContent>
                </Card>

                <Card
                  className={`min-w-0 ${
                    netSurplus >= 0
                      ? 'border-emerald-200 bg-emerald-50/40 dark:bg-emerald-950/30 dark:border-emerald-800'
                      : 'border-rose-200 bg-rose-50/40 dark:bg-rose-950/30 dark:border-rose-800'
                  }`}
                >
                  <CardContent className="p-3 sm:p-4">
                    <div className="text-xs font-medium text-muted-foreground">
                      {netSurplus >= 0 ? 'Net Surplus' : 'Net Deficit'}
                    </div>
                    <div
                      className={`text-base min-[380px]:text-lg sm:text-xl font-bold font-mono mt-1 tabular-nums break-words ${
                        netSurplus >= 0
                          ? 'text-emerald-800 dark:text-emerald-300'
                          : 'text-rose-800 dark:text-rose-300'
                      }`}
                    >
                      {formatMoney(netSurplus, currency)}
                    </div>
                    <div className="text-[11px] text-muted-foreground mt-1 tabular-nums">
                      {surplusMarginPct ? `${surplusMarginPct} margin` : 'Margin —'}
                    </div>
                  </CardContent>
                </Card>
              </div>

              {!hasIncomeActivity &&
                renderEmptyPeriodCta(
                  'No income or expense entries recorded for this period.'
                )}

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <Card className="min-w-0">
                  <CardHeader className="py-3 px-4 border-b flex-row flex-wrap items-center justify-between gap-2 space-y-0">
                    <CardTitle className="text-sm sm:text-base text-emerald-800 dark:text-emerald-300 min-w-0">
                      Income
                    </CardTitle>
                    <span className="text-xs font-mono font-semibold text-emerald-700 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                      {formatMoney(totalIncome, currency)}
                    </span>
                  </CardHeader>
                  <CardContent className="p-0">
                    <div className="md:hidden print:hidden divide-y">
                      {incomeRows.length === 0 ? (
                        <div className="p-4 text-center text-xs text-muted-foreground">
                          No income accounts in this period.
                        </div>
                      ) : (
                        incomeRows.map((row) => (
                          <div
                            key={row.id}
                            className="p-3 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <span className="font-mono text-[11px] text-muted-foreground mr-1.5">
                                {row.code}
                              </span>
                              <span className="font-medium break-words">{row.name}</span>
                            </div>
                            <span
                              className={`font-mono font-semibold tabular-nums shrink-0 whitespace-nowrap ${
                                row.amount < 0 ? 'text-rose-700 dark:text-rose-400' : ''
                              }`}
                            >
                              {formatMoney(row.amount, currency)}
                            </span>
                          </div>
                        ))
                      )}
                      <div className="p-3 bg-muted/40 flex items-center justify-between gap-2 text-xs font-bold">
                        <span>Total Income</span>
                        <span className="font-mono tabular-nums whitespace-nowrap">
                          {formatMoney(totalIncome, currency)}
                        </span>
                      </div>
                    </div>
                    <div className="hidden md:block print:block overflow-x-auto overscroll-x-contain">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead className="w-20">Code</TableHead>
                            <TableHead>Account Head</TableHead>
                            <TableHead className="text-right">Amount</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {incomeRows.length === 0 ? (
                            <TableRow>
                              <TableCell
                                colSpan={3}
                                className="py-6 text-center text-xs text-muted-foreground"
                              >
                                No income accounts in this period.
                              </TableCell>
                            </TableRow>
                          ) : (
                            incomeRows.map((row) => (
                              <TableRow key={row.id}>
                                <TableCell className="font-mono text-xs">{row.code}</TableCell>
                                <TableCell className="text-sm">{row.name}</TableCell>
                                <TableCell
                                  className={`text-right font-mono text-sm tabular-nums whitespace-nowrap ${
                                    row.amount < 0 ? 'text-rose-700 dark:text-rose-400' : ''
                                  }`}
                                >
                                  {formatMoney(row.amount, currency)}
                                </TableCell>
                              </TableRow>
                            ))
                          )}
                          <TableRow className="bg-muted/40 font-semibold">
                            <TableCell colSpan={2}>Total Income</TableCell>
                            <TableCell className="text-right font-mono tabular-nums whitespace-nowrap">
                              {formatMoney(totalIncome, currency)}
                            </TableCell>
                          </TableRow>
                        </TableBody>
                      </Table>
                    </div>
                  </CardContent>
                </Card>

                <Card className="min-w-0">
                  <CardHeader className="py-3 px-4 border-b flex-row flex-wrap items-center justify-between gap-2 space-y-0">
                    <CardTitle className="text-sm sm:text-base text-rose-800 dark:text-rose-300 min-w-0">
                      Expenses
                    </CardTitle>
                    <span className="text-xs font-mono font-semibold text-rose-700 dark:text-rose-400 tabular-nums whitespace-nowrap">
                      {formatMoney(totalExpense, currency)}
                    </span>
                  </CardHeader>
                  <CardContent className="p-0">
                    <div className="md:hidden print:hidden divide-y">
                      {expenseRows.length === 0 ? (
                        <div className="p-4 text-center text-xs text-muted-foreground">
                          No expense accounts in this period.
                        </div>
                      ) : (
                        expenseRows.map((row) => (
                          <div
                            key={row.id}
                            className="p-3 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <span className="font-mono text-[11px] text-muted-foreground mr-1.5">
                                {row.code}
                              </span>
                              <span className="font-medium break-words">{row.name}</span>
                            </div>
                            <span
                              className={`font-mono font-semibold tabular-nums shrink-0 whitespace-nowrap ${
                                row.amount < 0 ? 'text-emerald-700 dark:text-emerald-400' : ''
                              }`}
                            >
                              {formatMoney(row.amount, currency)}
                            </span>
                          </div>
                        ))
                      )}
                      <div className="p-3 bg-muted/40 flex items-center justify-between gap-2 text-xs font-bold">
                        <span>Total Expenses</span>
                        <span className="font-mono tabular-nums whitespace-nowrap">
                          {formatMoney(totalExpense, currency)}
                        </span>
                      </div>
                    </div>
                    <div className="hidden md:block print:block overflow-x-auto overscroll-x-contain">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead className="w-20">Code</TableHead>
                            <TableHead>Account Head</TableHead>
                            <TableHead className="text-right">Amount</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {expenseRows.length === 0 ? (
                            <TableRow>
                              <TableCell
                                colSpan={3}
                                className="py-6 text-center text-xs text-muted-foreground"
                              >
                                No expense accounts in this period.
                              </TableCell>
                            </TableRow>
                          ) : (
                            expenseRows.map((row) => (
                              <TableRow key={row.id}>
                                <TableCell className="font-mono text-xs">{row.code}</TableCell>
                                <TableCell className="text-sm">{row.name}</TableCell>
                                <TableCell
                                  className={`text-right font-mono text-sm tabular-nums whitespace-nowrap ${
                                    row.amount < 0 ? 'text-emerald-700 dark:text-emerald-400' : ''
                                  }`}
                                >
                                  {formatMoney(row.amount, currency)}
                                </TableCell>
                              </TableRow>
                            ))
                          )}
                          <TableRow className="bg-muted/40 font-semibold">
                            <TableCell colSpan={2}>Total Expenses</TableCell>
                            <TableCell className="text-right font-mono tabular-nums whitespace-nowrap">
                              {formatMoney(totalExpense, currency)}
                            </TableCell>
                          </TableRow>
                        </TableBody>
                      </Table>
                    </div>
                  </CardContent>
                </Card>
              </div>
            </>
          )}
        </TabsContent>

        {/* ================================================================ */}
        {/* 2. BALANCE SHEET                                                 */}
        {/* ================================================================ */}
        <TabsContent value="balance" className="space-y-4 mt-4">
          {!effectiveStatements ? (
            <Card>
              <CardContent className="py-10 text-center space-y-3">
                <p className="text-sm text-muted-foreground">
                  {isLoading
                    ? 'Loading balance sheet...'
                    : 'No balance sheet data for this date.'}
                </p>
                {!isLoading && !isAllTimeRange && (
                  <Button variant="secondary" size="sm" onClick={() => applyPreset('all')}>
                    View All Time
                  </Button>
                )}
              </CardContent>
            </Card>
          ) : (
            <>
              <div className="grid grid-cols-1 min-[440px]:grid-cols-2 lg:grid-cols-4 gap-3">
                <Card className="min-w-0">
                  <CardContent className="p-3 sm:p-4">
                    <div className="text-xs font-medium text-muted-foreground">Total Assets</div>
                    <div
                      className={`text-base sm:text-lg font-bold font-mono mt-1 tabular-nums break-words ${
                        totalAssets < 0
                          ? 'text-rose-700 dark:text-rose-400'
                          : 'text-sky-700 dark:text-sky-400'
                      }`}
                    >
                      {formatMoney(totalAssets, currency)}
                    </div>
                  </CardContent>
                </Card>
                <Card className="min-w-0">
                  <CardContent className="p-3 sm:p-4">
                    <div className="text-xs font-medium text-muted-foreground">
                      Total Liabilities
                    </div>
                    <div className="text-base sm:text-lg font-bold font-mono text-amber-700 dark:text-amber-400 mt-1 tabular-nums break-words">
                      {formatMoney(totalLiabilities, currency)}
                    </div>
                  </CardContent>
                </Card>
                <Card className="min-w-0">
                  <CardContent className="p-3 sm:p-4">
                    <div className="text-xs font-medium text-muted-foreground">
                      Equity &amp; Surplus
                    </div>
                    <div
                      className={`text-base sm:text-lg font-bold font-mono mt-1 tabular-nums break-words ${
                        totalEquityAndSurplus < 0
                          ? 'text-rose-700 dark:text-rose-400'
                          : 'text-purple-700 dark:text-purple-400'
                      }`}
                    >
                      {formatMoney(totalEquityAndSurplus, currency)}
                    </div>
                  </CardContent>
                </Card>
                <Card
                  className={`min-w-0 ${
                    isBalanceSheetBalanced
                      ? 'border-emerald-200 bg-emerald-50/40 dark:border-emerald-800 dark:bg-emerald-950/30'
                      : 'border-rose-200 bg-rose-50/40 dark:border-rose-800 dark:bg-rose-950/30'
                  }`}
                >
                  <CardContent className="p-3 sm:p-4 flex flex-col justify-between gap-1.5">
                    <div className="text-xs font-medium text-muted-foreground">
                      Check (As of {toDate})
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      {isBalanceSheetBalanced ? (
                        <Badge className="bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-500/20 dark:text-emerald-300 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-500/20">
                          <CheckCircle2 className="h-3.5 w-3.5 mr-1 shrink-0" />
                          Balanced
                        </Badge>
                      ) : (
                        <Badge
                          variant="outline"
                          className="bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/20 dark:text-rose-300 dark:border-rose-800"
                        >
                          <AlertTriangle className="h-3.5 w-3.5 mr-1 shrink-0" />
                          Out of Balance
                        </Badge>
                      )}
                      {!isBalanceSheetBalanced && (
                        <span className="text-xs font-mono font-semibold text-rose-700 dark:text-rose-300 tabular-nums">
                          {formatMoney(balanceSheetVariance, currency)}
                        </span>
                      )}
                    </div>
                  </CardContent>
                </Card>
              </div>

              {!hasTrialActivity &&
                renderEmptyPeriodCta('No posted balances found as of this date.')}

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <Card className="min-w-0">
                  <CardHeader className="py-3 px-4 border-b flex-row flex-wrap items-center justify-between gap-2 space-y-0">
                    <CardTitle className="text-sm sm:text-base text-sky-800 dark:text-sky-300 min-w-0">
                      Assets
                    </CardTitle>
                    <span className="text-xs font-mono font-semibold tabular-nums whitespace-nowrap">
                      {formatMoney(totalAssets, currency)}
                    </span>
                  </CardHeader>
                  <CardContent className="p-0">
                    <div className="md:hidden print:hidden divide-y">
                      {assetRows.length === 0 ? (
                        <div className="p-4 text-center text-xs text-muted-foreground">
                          No asset accounts found.
                        </div>
                      ) : (
                        assetRows.map((row) => (
                          <div
                            key={row.id}
                            className="p-3 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <span className="font-mono text-[11px] text-muted-foreground mr-1.5">
                                {row.code}
                              </span>
                              <span className="font-medium break-words">{row.name}</span>
                            </div>
                            <span
                              className={`font-mono font-semibold tabular-nums shrink-0 whitespace-nowrap ${
                                row.amount < 0 ? 'text-rose-700 dark:text-rose-400' : ''
                              }`}
                            >
                              {formatMoney(row.amount, currency)}
                            </span>
                          </div>
                        ))
                      )}
                      <div className="p-3 bg-muted/40 flex items-center justify-between gap-2 text-xs font-bold">
                        <span>Total Assets</span>
                        <span className="font-mono tabular-nums whitespace-nowrap">
                          {formatMoney(totalAssets, currency)}
                        </span>
                      </div>
                    </div>
                    <div className="hidden md:block print:block overflow-x-auto overscroll-x-contain">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead className="w-20">Code</TableHead>
                            <TableHead>Asset Account</TableHead>
                            <TableHead className="text-right">Balance</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {assetRows.length === 0 ? (
                            <TableRow>
                              <TableCell
                                colSpan={3}
                                className="py-6 text-center text-xs text-muted-foreground"
                              >
                                No asset accounts found.
                              </TableCell>
                            </TableRow>
                          ) : (
                            assetRows.map((row) => (
                              <TableRow key={row.id}>
                                <TableCell className="font-mono text-xs">{row.code}</TableCell>
                                <TableCell className="text-sm">{row.name}</TableCell>
                                <TableCell
                                  className={`text-right font-mono text-sm tabular-nums whitespace-nowrap ${
                                    row.amount < 0 ? 'text-rose-700 dark:text-rose-400' : ''
                                  }`}
                                >
                                  {formatMoney(row.amount, currency)}
                                </TableCell>
                              </TableRow>
                            ))
                          )}
                          <TableRow className="bg-muted/40 font-semibold">
                            <TableCell colSpan={2}>Total Assets</TableCell>
                            <TableCell className="text-right font-mono tabular-nums whitespace-nowrap">
                              {formatMoney(totalAssets, currency)}
                            </TableCell>
                          </TableRow>
                        </TableBody>
                      </Table>
                    </div>
                  </CardContent>
                </Card>

                <div className="space-y-4 min-w-0">
                  <Card className="min-w-0">
                    <CardHeader className="py-3 px-4 border-b flex-row flex-wrap items-center justify-between gap-2 space-y-0">
                      <CardTitle className="text-sm sm:text-base text-amber-800 dark:text-amber-300 min-w-0">
                        Liabilities
                      </CardTitle>
                      <span className="text-xs font-mono font-semibold tabular-nums whitespace-nowrap">
                        {formatMoney(totalLiabilities, currency)}
                      </span>
                    </CardHeader>
                    <CardContent className="p-0">
                      <div className="md:hidden print:hidden divide-y">
                        {liabilityRows.length === 0 ? (
                          <div className="p-4 text-center text-xs text-muted-foreground">
                            No liability accounts found.
                          </div>
                        ) : (
                          liabilityRows.map((row) => (
                            <div
                              key={row.id}
                              className="p-3 flex items-center justify-between gap-2 text-xs"
                            >
                              <div className="min-w-0">
                                <span className="font-mono text-[11px] text-muted-foreground mr-1.5">
                                  {row.code}
                                </span>
                                <span className="font-medium break-words">{row.name}</span>
                              </div>
                              <span
                                className={`font-mono font-semibold tabular-nums shrink-0 whitespace-nowrap ${
                                  row.amount < 0 ? 'text-rose-700 dark:text-rose-400' : ''
                                }`}
                              >
                                {formatMoney(row.amount, currency)}
                              </span>
                            </div>
                          ))
                        )}
                        <div className="p-3 bg-muted/40 flex items-center justify-between gap-2 text-xs font-bold">
                          <span>Total Liabilities</span>
                          <span className="font-mono tabular-nums whitespace-nowrap">
                            {formatMoney(totalLiabilities, currency)}
                          </span>
                        </div>
                      </div>
                      <div className="hidden md:block print:block overflow-x-auto overscroll-x-contain">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead className="w-20">Code</TableHead>
                              <TableHead>Liability Account</TableHead>
                              <TableHead className="text-right">Balance</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {liabilityRows.length === 0 ? (
                              <TableRow>
                                <TableCell
                                  colSpan={3}
                                  className="py-6 text-center text-xs text-muted-foreground"
                                >
                                  No liability accounts found.
                                </TableCell>
                              </TableRow>
                            ) : (
                              liabilityRows.map((row) => (
                                <TableRow key={row.id}>
                                  <TableCell className="font-mono text-xs">{row.code}</TableCell>
                                  <TableCell className="text-sm">{row.name}</TableCell>
                                  <TableCell
                                    className={`text-right font-mono text-sm tabular-nums whitespace-nowrap ${
                                      row.amount < 0 ? 'text-rose-700 dark:text-rose-400' : ''
                                    }`}
                                  >
                                    {formatMoney(row.amount, currency)}
                                  </TableCell>
                                </TableRow>
                              ))
                            )}
                            <TableRow className="bg-muted/40 font-semibold">
                              <TableCell colSpan={2}>Total Liabilities</TableCell>
                              <TableCell className="text-right font-mono tabular-nums whitespace-nowrap">
                                {formatMoney(totalLiabilities, currency)}
                              </TableCell>
                            </TableRow>
                          </TableBody>
                        </Table>
                      </div>
                    </CardContent>
                  </Card>

                  <Card className="min-w-0">
                    <CardHeader className="py-3 px-4 border-b flex-row flex-wrap items-center justify-between gap-2 space-y-0">
                      <CardTitle className="text-sm sm:text-base text-purple-800 dark:text-purple-300 min-w-0">
                        Equity &amp; Surplus
                      </CardTitle>
                      <span
                        className={`text-xs font-mono font-semibold tabular-nums whitespace-nowrap ${
                          totalEquityAndSurplus < 0 ? 'text-rose-700 dark:text-rose-400' : ''
                        }`}
                      >
                        {formatMoney(totalEquityAndSurplus, currency)}
                      </span>
                    </CardHeader>
                    <CardContent className="p-0">
                      <div className="md:hidden print:hidden divide-y">
                        {equityRows.map((row) => (
                          <div
                            key={row.id}
                            className="p-3 flex items-center justify-between gap-2 text-xs"
                          >
                            <div className="min-w-0">
                              <span className="font-mono text-[11px] text-muted-foreground mr-1.5">
                                {row.code}
                              </span>
                              <span className="font-medium break-words">{row.name}</span>
                            </div>
                            <span
                              className={`font-mono font-semibold tabular-nums shrink-0 whitespace-nowrap ${
                                row.amount < 0 ? 'text-rose-700 dark:text-rose-400' : ''
                              }`}
                            >
                              {formatMoney(row.amount, currency)}
                            </span>
                          </div>
                        ))}
                        <div className="p-3 flex items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <span className="font-mono text-[11px] text-muted-foreground mr-1.5">
                              SURP
                            </span>
                            <span className="font-medium">
                              {accumulatedAndCurrentSurplus < 0
                                ? 'Retained & Current Deficit'
                                : 'Retained & Current Period Surplus'}
                            </span>
                          </div>
                          <span
                            className={`font-mono font-semibold tabular-nums shrink-0 whitespace-nowrap ${
                              accumulatedAndCurrentSurplus < 0
                                ? 'text-rose-700 dark:text-rose-400'
                                : ''
                            }`}
                          >
                            {formatMoney(accumulatedAndCurrentSurplus, currency)}
                          </span>
                        </div>
                        <div className="p-3 bg-muted/40 flex items-center justify-between gap-2 text-xs font-semibold">
                          <span>Total Equity &amp; Surplus</span>
                          <span
                            className={`font-mono tabular-nums whitespace-nowrap ${
                              totalEquityAndSurplus < 0 ? 'text-rose-700 dark:text-rose-400' : ''
                            }`}
                          >
                            {formatMoney(totalEquityAndSurplus, currency)}
                          </span>
                        </div>
                        <div className="p-3 bg-primary/5 flex items-center justify-between gap-2 text-xs font-bold">
                          <span>Total Liabilities + Equity</span>
                          <span className="font-mono tabular-nums whitespace-nowrap">
                            {formatMoney(totalLiabAndEquity, currency)}
                          </span>
                        </div>
                      </div>
                      <div className="hidden md:block print:block overflow-x-auto overscroll-x-contain">
                        <Table>
                          <TableHeader>
                            <TableRow>
                              <TableHead className="w-20">Code</TableHead>
                              <TableHead>Equity / Surplus</TableHead>
                              <TableHead className="text-right">Balance</TableHead>
                            </TableRow>
                          </TableHeader>
                          <TableBody>
                            {equityRows.map((row) => (
                              <TableRow key={row.id}>
                                <TableCell className="font-mono text-xs">{row.code}</TableCell>
                                <TableCell className="text-sm">{row.name}</TableCell>
                                <TableCell
                                  className={`text-right font-mono text-sm tabular-nums whitespace-nowrap ${
                                    row.amount < 0 ? 'text-rose-700 dark:text-rose-400' : ''
                                  }`}
                                >
                                  {formatMoney(row.amount, currency)}
                                </TableCell>
                              </TableRow>
                            ))}
                            <TableRow>
                              <TableCell className="font-mono text-xs">SURP</TableCell>
                              <TableCell className="text-sm">
                                {accumulatedAndCurrentSurplus < 0
                                  ? 'Retained & Current Deficit'
                                  : 'Retained & Current Period Surplus'}
                              </TableCell>
                              <TableCell
                                className={`text-right font-mono text-sm tabular-nums whitespace-nowrap ${
                                  accumulatedAndCurrentSurplus < 0
                                    ? 'text-rose-700 dark:text-rose-400'
                                    : ''
                                }`}
                              >
                                {formatMoney(accumulatedAndCurrentSurplus, currency)}
                              </TableCell>
                            </TableRow>
                            <TableRow className="bg-muted/40 font-semibold">
                              <TableCell colSpan={2}>Total Equity &amp; Surplus</TableCell>
                              <TableCell
                                className={`text-right font-mono tabular-nums whitespace-nowrap ${
                                  totalEquityAndSurplus < 0
                                    ? 'text-rose-700 dark:text-rose-400'
                                    : ''
                                }`}
                              >
                                {formatMoney(totalEquityAndSurplus, currency)}
                              </TableCell>
                            </TableRow>
                            <TableRow className="bg-primary/5 font-bold">
                              <TableCell colSpan={2}>Total Liabilities + Equity</TableCell>
                              <TableCell className="text-right font-mono tabular-nums whitespace-nowrap">
                                {formatMoney(totalLiabAndEquity, currency)}
                              </TableCell>
                            </TableRow>
                          </TableBody>
                        </Table>
                      </div>
                    </CardContent>
                  </Card>
                </div>
              </div>
            </>
          )}
        </TabsContent>

        {/* ================================================================ */}
        {/* 3. TRIAL BALANCE                                                 */}
        {/* ================================================================ */}
        <TabsContent value="trial" className="space-y-4 mt-4">
          {!effectiveStatements ? (
            <Card>
              <CardContent className="py-10 text-center space-y-3">
                <p className="text-sm text-muted-foreground">
                  {isLoading
                    ? 'Loading trial balance...'
                    : 'No trial balance data for this period.'}
                </p>
                {!isLoading && !isAllTimeRange && (
                  <Button variant="secondary" size="sm" onClick={() => applyPreset('all')}>
                    View All Time
                  </Button>
                )}
              </CardContent>
            </Card>
          ) : (
            <>
              <div className="grid grid-cols-1 min-[440px]:grid-cols-3 gap-3">
                <Card className="min-w-0">
                  <CardContent className="p-3 sm:p-4">
                    <div className="text-xs font-medium text-muted-foreground">
                      Total Debit (Cumulative)
                    </div>
                    <div className="text-base sm:text-lg font-bold font-mono mt-1 tabular-nums break-words">
                      {formatMoney(trialTotalDebit, currency)}
                    </div>
                  </CardContent>
                </Card>
                <Card className="min-w-0">
                  <CardContent className="p-3 sm:p-4">
                    <div className="text-xs font-medium text-muted-foreground">
                      Total Credit (Cumulative)
                    </div>
                    <div className="text-base sm:text-lg font-bold font-mono mt-1 tabular-nums break-words">
                      {formatMoney(trialTotalCredit, currency)}
                    </div>
                  </CardContent>
                </Card>
                <Card
                  className={`min-w-0 ${
                    isTrialBalanced
                      ? 'border-emerald-200 bg-emerald-50/40 dark:border-emerald-800 dark:bg-emerald-950/30'
                      : 'border-rose-200 bg-rose-50/40 dark:border-rose-800 dark:bg-rose-950/30'
                  }`}
                >
                  <CardContent className="p-3 sm:p-4 flex flex-col justify-between gap-1.5">
                    <div className="text-xs font-medium text-muted-foreground">
                      Difference ({trialAccounts.length} accounts)
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      {isTrialBalanced ? (
                        <Badge className="bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-500/20 dark:text-emerald-300 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-500/20">
                          <CheckCircle2 className="h-3.5 w-3.5 mr-1 shrink-0" />
                          Balanced
                        </Badge>
                      ) : (
                        <Badge
                          variant="outline"
                          className="bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/20 dark:text-rose-300 dark:border-rose-800"
                        >
                          <AlertTriangle className="h-3.5 w-3.5 mr-1 shrink-0" />
                          Unbalanced
                        </Badge>
                      )}
                      {!isTrialBalanced && (
                        <span className="text-xs font-mono font-semibold text-rose-700 dark:text-rose-300 tabular-nums">
                          {formatMoney(trialVariance, currency)}
                        </span>
                      )}
                    </div>
                  </CardContent>
                </Card>
              </div>

              {!hasTrialActivity &&
                renderEmptyPeriodCta('No posted journal entries in this period.')}

              <Card className="min-w-0">
                <CardContent className="p-0">
                  <div className="md:hidden print:hidden divide-y">
                    {trialAccounts.length === 0 ? (
                      <div className="p-6 text-center text-xs text-muted-foreground">
                        No ledger accounts found for this period.
                      </div>
                    ) : (
                      trialAccounts.map((row) => (
                        <div key={row.id} className="p-3 space-y-1.5 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <span className="font-mono font-semibold mr-1.5">{row.code}</span>
                              <span className="font-medium break-words">{row.name}</span>
                            </div>
                            <Badge variant="outline" className="text-[10px] capitalize shrink-0">
                              {row.account_type}
                            </Badge>
                          </div>
                          <div className="grid grid-cols-1 min-[440px]:grid-cols-3 gap-1.5 min-[440px]:gap-2 text-[11px] pt-1 border-t border-border/50 tabular-nums">
                            <div className="flex items-center justify-between gap-2 min-[440px]:block">
                              <span className="text-muted-foreground">Debit</span>
                              <span className="font-mono font-medium">
                                {formatMoney(row.cum_debit, currency)}
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-2 min-[440px]:block min-[440px]:text-center">
                              <span className="text-muted-foreground">Credit</span>
                              <span className="font-mono font-medium">
                                {formatMoney(row.cum_credit, currency)}
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-2 min-[440px]:block min-[440px]:text-right">
                              <span className="text-muted-foreground">Net</span>
                              <span
                                className={`font-mono font-bold ${
                                  parseSignedMoney(row.net_balance) < 0
                                    ? 'text-rose-700 dark:text-rose-400'
                                    : ''
                                }`}
                              >
                                {formatMoney(row.net_balance, currency)}
                              </span>
                            </div>
                          </div>
                        </div>
                      ))
                    )}
                    <div className="p-3 bg-muted/50 flex flex-col min-[440px]:flex-row min-[440px]:items-center justify-between gap-1 text-xs font-bold tabular-nums">
                      <span>Totals</span>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 font-mono">
                        <span>Dr {formatMoney(trialTotalDebit, currency)}</span>
                        <span className="text-muted-foreground font-normal">/</span>
                        <span>Cr {formatMoney(trialTotalCredit, currency)}</span>
                      </div>
                    </div>
                  </div>
                  <div className="hidden md:block print:block overflow-x-auto overscroll-x-contain">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead className="w-20">Code</TableHead>
                          <TableHead>Account Head</TableHead>
                          <TableHead className="w-24">Type</TableHead>
                          <TableHead className="text-right">Period Dr</TableHead>
                          <TableHead className="text-right">Period Cr</TableHead>
                          <TableHead className="text-right">Total Debit</TableHead>
                          <TableHead className="text-right">Total Credit</TableHead>
                          <TableHead className="text-right">Net Balance</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {trialAccounts.length === 0 ? (
                          <TableRow>
                            <TableCell
                              colSpan={8}
                              className="py-8 text-center text-xs text-muted-foreground"
                            >
                              No ledger accounts found for this period.
                            </TableCell>
                          </TableRow>
                        ) : (
                          trialAccounts.map((row) => (
                            <TableRow key={row.id}>
                              <TableCell className="font-mono text-xs font-semibold">
                                {row.code}
                              </TableCell>
                              <TableCell className="text-sm">{row.name}</TableCell>
                              <TableCell className="text-xs capitalize text-muted-foreground">
                                {row.account_type}
                              </TableCell>
                              <TableCell className="text-right font-mono text-xs tabular-nums whitespace-nowrap">
                                {formatMoney(row.period_debit, currency)}
                              </TableCell>
                              <TableCell className="text-right font-mono text-xs tabular-nums whitespace-nowrap">
                                {formatMoney(row.period_credit, currency)}
                              </TableCell>
                              <TableCell className="text-right font-mono text-sm tabular-nums whitespace-nowrap">
                                {formatMoney(row.cum_debit, currency)}
                              </TableCell>
                              <TableCell className="text-right font-mono text-sm tabular-nums whitespace-nowrap">
                                {formatMoney(row.cum_credit, currency)}
                              </TableCell>
                              <TableCell
                                className={`text-right font-mono text-sm font-semibold tabular-nums whitespace-nowrap ${
                                  parseSignedMoney(row.net_balance) < 0
                                    ? 'text-rose-700 dark:text-rose-400'
                                    : ''
                                }`}
                              >
                                {formatMoney(row.net_balance, currency)}
                              </TableCell>
                            </TableRow>
                          ))
                        )}
                        <TableRow className="bg-muted/50 font-bold">
                          <TableCell colSpan={5}>Grand Totals (Cumulative)</TableCell>
                          <TableCell className="text-right font-mono tabular-nums whitespace-nowrap">
                            {formatMoney(trialTotalDebit, currency)}
                          </TableCell>
                          <TableCell className="text-right font-mono tabular-nums whitespace-nowrap">
                            {formatMoney(trialTotalCredit, currency)}
                          </TableCell>
                          <TableCell
                            className={`text-right font-mono text-xs tabular-nums whitespace-nowrap ${
                              !isTrialBalanced ? 'text-rose-700 dark:text-rose-400' : 'text-muted-foreground'
                            }`}
                          >
                            {isTrialBalanced ? '—' : formatMoney(trialVariance, currency)}
                          </TableCell>
                        </TableRow>
                      </TableBody>
                    </Table>
                  </div>
                </CardContent>
              </Card>
            </>
          )}
        </TabsContent>

        {/* ================================================================ */}
        {/* 4. CASH FLOW & AGING                                             */}
        {/* ================================================================ */}
        <TabsContent value="cashflow" className="space-y-4 mt-4">
          {!cashFlow ? (
            <Card>
              <CardContent className="py-10 text-center space-y-3">
                <p className="text-sm text-muted-foreground">
                  {isLoading
                    ? 'Loading cash flow statement...'
                    : 'No cash flow data for this period.'}
                </p>
                {!isLoading && !isAllTimeRange && (
                  <Button variant="secondary" size="sm" onClick={() => applyPreset('all')}>
                    View All Time
                  </Button>
                )}
              </CardContent>
            </Card>
          ) : (
            <>
              <div className="grid grid-cols-1 min-[440px]:grid-cols-2 lg:grid-cols-4 gap-3">
                <Card className="min-w-0">
                  <CardContent className="p-3 sm:p-4">
                    <div className="text-xs font-medium text-muted-foreground">Opening Cash</div>
                    <div
                      className={`text-base sm:text-lg font-bold font-mono mt-1 tabular-nums break-words ${
                        cfOpeningCash < 0 ? 'text-rose-700 dark:text-rose-400' : ''
                      }`}
                    >
                      {formatMoney(cfOpeningCash, currency)}
                    </div>
                  </CardContent>
                </Card>
                <Card className="min-w-0">
                  <CardContent className="p-3 sm:p-4">
                    <div className="text-xs font-medium text-muted-foreground">Net Operating</div>
                    <div
                      className={`text-base sm:text-lg font-bold font-mono mt-1 tabular-nums break-words ${signedFlowTone(cfNetOperating)}`}
                    >
                      {formatMoney(cfNetOperating, currency)}
                    </div>
                  </CardContent>
                </Card>
                <Card className="min-w-0">
                  <CardContent className="p-3 sm:p-4">
                    <div className="text-xs font-medium text-muted-foreground">Net Cash Change</div>
                    <div
                      className={`text-base sm:text-lg font-bold font-mono mt-1 tabular-nums break-words ${signedFlowTone(cfNetChange)}`}
                    >
                      {formatMoney(cfNetChange, currency)}
                    </div>
                  </CardContent>
                </Card>
                <Card
                  className={`min-w-0 ${
                    cfClosingCash < 0
                      ? 'border-rose-200 bg-rose-50/40 dark:border-rose-800 dark:bg-rose-950/30'
                      : 'border-primary/20 bg-primary/5'
                  }`}
                >
                  <CardContent className="p-3 sm:p-4">
                    <div className="text-xs font-medium text-muted-foreground">Closing Cash</div>
                    <div
                      className={`text-base sm:text-lg font-bold font-mono mt-1 tabular-nums break-words ${
                        cfClosingCash < 0 ? 'text-rose-700 dark:text-rose-400' : ''
                      }`}
                    >
                      {formatMoney(cfClosingCash, currency)}
                    </div>
                  </CardContent>
                </Card>
              </div>

              {!hasCashFlowActivity &&
                renderEmptyPeriodCta('No cash or bank movements recorded for this period.')}

              <Card className="min-w-0">
                <CardHeader className="py-3 px-4 border-b">
                  <CardTitle className="text-sm sm:text-base">Cash Flow Summary</CardTitle>
                </CardHeader>
                <CardContent className="p-0">
                  <div className="md:hidden print:hidden divide-y text-xs">
                    {[
                      {
                        label: 'Operating Activities',
                        inflow: cfOperatingIn,
                        outflow: cfOperatingOut,
                        net: cfNetOperating,
                      },
                      {
                        label: 'Investing (Fixed Assets)',
                        inflow: cfInvestingIn,
                        outflow: cfInvestingOut,
                        net: cfNetInvesting,
                      },
                      {
                        label: 'Financing (Equity / Capital)',
                        inflow: cfFinancingIn,
                        outflow: cfFinancingOut,
                        net: cfNetFinancing,
                      },
                    ].map((act) => (
                      <div key={act.label} className="p-3 space-y-1.5">
                        <div className="font-semibold">{act.label}</div>
                        <div className="grid grid-cols-1 min-[440px]:grid-cols-3 gap-1.5 min-[440px]:gap-2 text-[11px] tabular-nums">
                          <div className="flex items-center justify-between gap-2 min-[440px]:block">
                            <span className="text-muted-foreground">Inflows</span>
                            <span className="font-mono text-emerald-700 dark:text-emerald-400">
                              {formatMoney(act.inflow, currency)}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2 min-[440px]:block min-[440px]:text-center">
                            <span className="text-muted-foreground">Outflows</span>
                            <span className="font-mono text-rose-700 dark:text-rose-400">
                              {formatMoney(act.outflow, currency)}
                            </span>
                          </div>
                          <div className="flex items-center justify-between gap-2 min-[440px]:block min-[440px]:text-right">
                            <span className="text-muted-foreground">Net</span>
                            <span className={`font-mono font-semibold ${signedFlowTone(act.net)}`}>
                              {formatMoney(act.net, currency)}
                            </span>
                          </div>
                        </div>
                      </div>
                    ))}
                    <div className="p-3 bg-muted/30 flex justify-between gap-2 tabular-nums">
                      <span className="font-medium">Opening Cash &amp; Bank</span>
                      <span
                        className={`font-mono font-semibold whitespace-nowrap ${
                          cfOpeningCash < 0 ? 'text-rose-700 dark:text-rose-400' : ''
                        }`}
                      >
                        {formatMoney(cfOpeningCash, currency)}
                      </span>
                    </div>
                    <div className="p-3 bg-muted/30 flex justify-between gap-2 tabular-nums">
                      <span className="font-medium">Net Change in Cash</span>
                      <span
                        className={`font-mono font-semibold whitespace-nowrap ${signedFlowTone(cfNetChange)}`}
                      >
                        {formatMoney(cfNetChange, currency)}
                      </span>
                    </div>
                    <div className="p-3 bg-primary/5 flex justify-between gap-2 font-bold tabular-nums">
                      <span>Closing Cash &amp; Bank</span>
                      <span
                        className={`font-mono whitespace-nowrap ${
                          cfClosingCash < 0 ? 'text-rose-700 dark:text-rose-400' : ''
                        }`}
                      >
                        {formatMoney(cfClosingCash, currency)}
                      </span>
                    </div>
                  </div>
                  <div className="hidden md:block print:block overflow-x-auto overscroll-x-contain">
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>Activity / Line Item</TableHead>
                          <TableHead className="text-right w-44">Inflows</TableHead>
                          <TableHead className="text-right w-44">Outflows</TableHead>
                          <TableHead className="text-right w-44">Net Cash Flow</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        <TableRow>
                          <TableCell className="font-medium">Operating Activities</TableCell>
                          <TableCell className="text-right font-mono text-emerald-700 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                            {formatMoney(cfOperatingIn, currency)}
                          </TableCell>
                          <TableCell className="text-right font-mono text-rose-700 dark:text-rose-400 tabular-nums whitespace-nowrap">
                            {formatMoney(cfOperatingOut, currency)}
                          </TableCell>
                          <TableCell
                            className={`text-right font-mono font-semibold tabular-nums whitespace-nowrap ${signedFlowTone(cfNetOperating)}`}
                          >
                            {formatMoney(cfNetOperating, currency)}
                          </TableCell>
                        </TableRow>
                        <TableRow>
                          <TableCell className="font-medium">Investing (Fixed Assets)</TableCell>
                          <TableCell className="text-right font-mono text-emerald-700 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                            {formatMoney(cfInvestingIn, currency)}
                          </TableCell>
                          <TableCell className="text-right font-mono text-rose-700 dark:text-rose-400 tabular-nums whitespace-nowrap">
                            {formatMoney(cfInvestingOut, currency)}
                          </TableCell>
                          <TableCell
                            className={`text-right font-mono font-semibold tabular-nums whitespace-nowrap ${signedFlowTone(cfNetInvesting)}`}
                          >
                            {formatMoney(cfNetInvesting, currency)}
                          </TableCell>
                        </TableRow>
                        <TableRow>
                          <TableCell className="font-medium">
                            Financing (Equity / Capital)
                          </TableCell>
                          <TableCell className="text-right font-mono text-emerald-700 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                            {formatMoney(cfFinancingIn, currency)}
                          </TableCell>
                          <TableCell className="text-right font-mono text-rose-700 dark:text-rose-400 tabular-nums whitespace-nowrap">
                            {formatMoney(cfFinancingOut, currency)}
                          </TableCell>
                          <TableCell
                            className={`text-right font-mono font-semibold tabular-nums whitespace-nowrap ${signedFlowTone(cfNetFinancing)}`}
                          >
                            {formatMoney(cfNetFinancing, currency)}
                          </TableCell>
                        </TableRow>
                        <TableRow className="bg-muted/30">
                          <TableCell colSpan={3} className="font-medium">
                            Opening Cash &amp; Bank Balance
                          </TableCell>
                          <TableCell
                            className={`text-right font-mono font-semibold tabular-nums whitespace-nowrap ${
                              cfOpeningCash < 0 ? 'text-rose-700 dark:text-rose-400' : ''
                            }`}
                          >
                            {formatMoney(cfOpeningCash, currency)}
                          </TableCell>
                        </TableRow>
                        <TableRow className="bg-muted/30">
                          <TableCell colSpan={3} className="font-medium">
                            Net Change in Cash
                          </TableCell>
                          <TableCell
                            className={`text-right font-mono font-semibold tabular-nums whitespace-nowrap ${signedFlowTone(cfNetChange)}`}
                          >
                            {formatMoney(cfNetChange, currency)}
                          </TableCell>
                        </TableRow>
                        <TableRow className="bg-primary/5 font-bold">
                          <TableCell colSpan={3}>Closing Cash &amp; Bank Balance</TableCell>
                          <TableCell
                            className={`text-right font-mono tabular-nums whitespace-nowrap ${
                              cfClosingCash < 0 ? 'text-rose-700 dark:text-rose-400' : ''
                            }`}
                          >
                            {formatMoney(cfClosingCash, currency)}
                          </TableCell>
                        </TableRow>
                      </TableBody>
                    </Table>
                  </div>
                </CardContent>
              </Card>
            </>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Receivables Aging */}
            <Card className="min-w-0">
              <CardHeader className="py-3 px-4 border-b">
                <CardTitle className="text-sm sm:text-base">
                  Student Fee Receivables Aging
                </CardTitle>
                <CardDescription className="tabular-nums text-xs">
                  Outstanding as of {toDate}:{' '}
                  <span className="font-mono font-semibold text-foreground">
                    {formatMoney(receivablesAging?.total ?? 0, currency)}
                  </span>
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 p-3 sm:p-4">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {AGING_BUCKETS.map((bucket) => {
                    const bucketAmt = parseSignedMoney(receivablesAging?.buckets?.[bucket]);
                    return (
                      <div
                        key={bucket}
                        className={`rounded-md border p-2 min-w-0 ${agingBucketCardClass(bucket, bucketAmt)}`}
                      >
                        <div className="text-[11px] text-muted-foreground">{bucket} Days</div>
                        <div className="text-xs font-mono font-semibold mt-0.5 tabular-nums break-words">
                          {formatMoney(bucketAmt, currency)}
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="md:hidden print:hidden space-y-2">
                  {(receivablesAging?.rows ?? []).length === 0 ? (
                    <p className="text-center text-xs text-muted-foreground py-4">
                      No outstanding fee receivables.
                    </p>
                  ) : (
                    (receivablesAging?.rows ?? []).slice(0, 15).map((row) => (
                      <div
                        key={`${row.reference_no}-${row.entity_id}`}
                        className="rounded-lg border p-2.5 flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-medium truncate">{row.entity_name}</div>
                          <div className="text-[11px] text-muted-foreground font-mono">
                            {row.reference_no} &bull; {row.bucket}d ({row.days_past_due}d)
                          </div>
                        </div>
                        <span className="font-mono font-semibold tabular-nums shrink-0 whitespace-nowrap">
                          {formatMoney(row.balance_amount, currency)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
                <div className="hidden md:block print:block overflow-x-auto overscroll-x-contain">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Student</TableHead>
                        <TableHead>Invoice #</TableHead>
                        <TableHead>Bucket</TableHead>
                        <TableHead className="text-right">Balance</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(receivablesAging?.rows ?? []).length === 0 ? (
                        <TableRow>
                          <TableCell
                            colSpan={4}
                            className="text-center text-xs text-muted-foreground py-4"
                          >
                            No outstanding fee receivables.
                          </TableCell>
                        </TableRow>
                      ) : (
                        (receivablesAging?.rows ?? []).slice(0, 15).map((row) => (
                          <TableRow key={`${row.reference_no}-${row.entity_id}`}>
                            <TableCell className="text-xs font-medium">{row.entity_name}</TableCell>
                            <TableCell className="font-mono text-xs">{row.reference_no}</TableCell>
                            <TableCell>
                              <Badge
                                variant="outline"
                                className={`text-[10px] ${
                                  row.bucket === '90+'
                                    ? 'border-rose-300 text-rose-700 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-300'
                                    : row.bucket === '61-90'
                                      ? 'border-amber-300 text-amber-700 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300'
                                      : ''
                                }`}
                              >
                                {row.bucket}d ({row.days_past_due}d)
                              </Badge>
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs tabular-nums whitespace-nowrap">
                              {formatMoney(row.balance_amount, currency)}
                            </TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                </div>
              </CardContent>
            </Card>

            {/* Payables Aging */}
            <Card className="min-w-0">
              <CardHeader className="py-3 px-4 border-b">
                <CardTitle className="text-sm sm:text-base">Vendor Payables Aging</CardTitle>
                <CardDescription className="tabular-nums text-xs">
                  Unpaid as of {toDate}:{' '}
                  <span className="font-mono font-semibold text-foreground">
                    {formatMoney(payablesAging?.total ?? 0, currency)}
                  </span>
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 p-3 sm:p-4">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {AGING_BUCKETS.map((bucket) => {
                    const bucketAmt = parseSignedMoney(payablesAging?.buckets?.[bucket]);
                    return (
                      <div
                        key={bucket}
                        className={`rounded-md border p-2 min-w-0 ${agingBucketCardClass(bucket, bucketAmt)}`}
                      >
                        <div className="text-[11px] text-muted-foreground">{bucket} Days</div>
                        <div className="text-xs font-mono font-semibold mt-0.5 tabular-nums break-words">
                          {formatMoney(bucketAmt, currency)}
                        </div>
                      </div>
                    );
                  })}
                </div>
                <div className="md:hidden print:hidden space-y-2">
                  {(payablesAging?.rows ?? []).length === 0 ? (
                    <p className="text-center text-xs text-muted-foreground py-4">
                      No unpaid vendor bills.
                    </p>
                  ) : (
                    (payablesAging?.rows ?? []).slice(0, 15).map((row) => (
                      <div
                        key={`${row.reference_no}-${row.entity_id}`}
                        className="rounded-lg border p-2.5 flex items-center justify-between gap-2 text-xs"
                      >
                        <div className="min-w-0">
                          <div className="font-medium truncate">{row.entity_name}</div>
                          <div className="text-[11px] text-muted-foreground font-mono">
                            {row.reference_no} &bull; {row.bucket}d ({row.days_past_due}d)
                          </div>
                        </div>
                        <span className="font-mono font-semibold tabular-nums shrink-0 whitespace-nowrap">
                          {formatMoney(row.balance_amount, currency)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
                <div className="hidden md:block print:block overflow-x-auto overscroll-x-contain">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Vendor</TableHead>
                        <TableHead>Bill #</TableHead>
                        <TableHead>Bucket</TableHead>
                        <TableHead className="text-right">Balance</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {(payablesAging?.rows ?? []).length === 0 ? (
                        <TableRow>
                          <TableCell
                            colSpan={4}
                            className="text-center text-xs text-muted-foreground py-4"
                          >
                            No unpaid vendor bills.
                          </TableCell>
                        </TableRow>
                      ) : (
                        (payablesAging?.rows ?? []).slice(0, 15).map((row) => (
                          <TableRow key={`${row.reference_no}-${row.entity_id}`}>
                            <TableCell className="text-xs font-medium">{row.entity_name}</TableCell>
                            <TableCell className="font-mono text-xs">{row.reference_no}</TableCell>
                            <TableCell>
                              <Badge
                                variant="outline"
                                className={`text-[10px] ${
                                  row.bucket === '90+'
                                    ? 'border-rose-300 text-rose-700 dark:border-rose-800 dark:bg-rose-950/30 dark:text-rose-300'
                                    : row.bucket === '61-90'
                                      ? 'border-amber-300 text-amber-700 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300'
                                      : ''
                                }`}
                              >
                                {row.bucket}d ({row.days_past_due}d)
                              </Badge>
                            </TableCell>
                            <TableCell className="text-right font-mono text-xs tabular-nums whitespace-nowrap">
                              {formatMoney(row.balance_amount, currency)}
                            </TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                </div>
              </CardContent>
            </Card>
          </div>
        </TabsContent>
      </Tabs>

      {/* Print-only A4 Statement Footer */}
      <div className="hidden print:flex items-center justify-between gap-4 border-t border-slate-300 pt-3 mt-6 text-[10px] text-slate-600">
        <span>
          <strong>Printed By:</strong> {printActor.label}
        </span>
        <span className="font-mono">Printed: {printedTimestamp}</span>
        <span>{schoolName} &bull; Official ERP Financial Statement</span>
      </div>
    </div>
  );
};
