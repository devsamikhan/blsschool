import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  CheckCircle2,
  Download,
  FileDown,
  FileSpreadsheet,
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
import { roundMoney, todayLocalYmd } from '@/lib/financeEngine';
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

function formatMoney(amount: number, currency: string = 'PKR'): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  const isWhole = Math.abs(safe - Math.round(safe)) < 0.005;
  const displayCurrency = currency === 'PKR' ? 'Rs.' : currency;
  return `${displayCurrency} ${safe.toLocaleString('en-US', {
    minimumFractionDigits: isWhole ? 0 : 2,
    maximumFractionDigits: isWhole ? 0 : 2,
  })}`;
}

function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number>>): void {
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
          amount: roundMoney(a.period_credit - a.period_debit),
        })),
    [effectiveStatements]
  );

  const expenseRows = useMemo(
    () =>
      (effectiveStatements?.accounts ?? [])
        .filter((a) => a.account_type === 'expense')
        .map((a) => ({
          ...a,
          amount: roundMoney(a.period_debit - a.period_credit),
        })),
    [effectiveStatements]
  );

  const assetRows = useMemo(
    () =>
      (effectiveStatements?.accounts ?? [])
        .filter((a) => a.account_type === 'asset')
        .map((a) => ({
          ...a,
          amount: roundMoney(a.cum_debit - a.cum_credit),
        })),
    [effectiveStatements]
  );

  const liabilityRows = useMemo(
    () =>
      (effectiveStatements?.accounts ?? [])
        .filter((a) => a.account_type === 'liability')
        .map((a) => ({
          ...a,
          amount: roundMoney(a.cum_credit - a.cum_debit),
        })),
    [effectiveStatements]
  );

  const equityRows = useMemo(
    () =>
      (effectiveStatements?.accounts ?? [])
        .filter((a) => a.account_type === 'equity')
        .map((a) => ({
          ...a,
          amount: roundMoney(a.cum_credit - a.cum_debit),
        })),
    [effectiveStatements]
  );

  const equityBaseTotal = useMemo(
    () => equityRows.reduce((sum, r) => roundMoney(sum + r.amount), 0),
    [equityRows]
  );

  const accumulatedAndCurrentSurplus = useMemo(() => {
    if (!effectiveStatements?.balance_sheet) return 0;
    return roundMoney(
      (effectiveStatements.balance_sheet.total_equity_and_surplus ?? 0) - equityBaseTotal
    );
  }, [effectiveStatements, equityBaseTotal]);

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
    () => (bundle?.fiscalYears ?? []).filter((fy) => Boolean(fy?.id && fy.start_date && fy.end_date)).slice(0, 3),
    [bundle?.fiscalYears]
  );

  const handleExportCsv = () => {
    if (!effectiveStatements) {
      toast.error('No financial statement data available to export.');
      return;
    }

    if (activeTab === 'income') {
      const inc = effectiveStatements.income_statement;
      const rows: Array<Array<string | number>> = [
        ...incomeRows.map((r) => ['Income', r.code, r.name, (r.amount ?? 0).toFixed(2)]),
        ['Total Income', '', '', (inc?.total_income ?? 0).toFixed(2)],
        ...expenseRows.map((r) => ['Expense', r.code, r.name, (r.amount ?? 0).toFixed(2)]),
        ['Total Expenses', '', '', (inc?.total_expense ?? 0).toFixed(2)],
        ['Net Surplus / (Deficit)', '', '', (inc?.net_surplus ?? 0).toFixed(2)],
      ];
      downloadCsv(
        `income-statement_${fromDate}_to_${toDate}.csv`,
        ['Category', 'Code', 'Account Head', `Amount (${currency})`],
        rows
      );
      toast.success('Income Statement exported to CSV.');
      return;
    }

    if (activeTab === 'balance') {
      const bs = effectiveStatements.balance_sheet;
      const rows: Array<Array<string | number>> = [
        ...assetRows.map((r) => ['Asset', r.code, r.name, (r.amount ?? 0).toFixed(2)]),
        ['Total Assets', '', '', (bs?.total_assets ?? 0).toFixed(2)],
        ...liabilityRows.map((r) => ['Liability', r.code, r.name, (r.amount ?? 0).toFixed(2)]),
        ['Total Liabilities', '', '', (bs?.total_liabilities ?? 0).toFixed(2)],
        ...equityRows.map((r) => ['Equity', r.code, r.name, (r.amount ?? 0).toFixed(2)]),
        ['Equity & Surplus', '', 'Accumulated & Current Period Surplus', accumulatedAndCurrentSurplus.toFixed(2)],
        [
          'Total Equity & Surplus',
          '',
          '',
          (bs?.total_equity_and_surplus ?? 0).toFixed(2),
        ],
      ];
      downloadCsv(
        `balance-sheet_as-of_${toDate}.csv`,
        ['Section', 'Code', 'Account Head', `Balance (${currency})`],
        rows
      );
      toast.success('Balance Sheet exported to CSV.');
      return;
    }

    if (activeTab === 'trial') {
      const tb = effectiveStatements.trial_balance;
      const rows: Array<Array<string | number>> = [
        ...(effectiveStatements.accounts ?? []).map((r) => [
          r.code,
          r.name,
          r.account_type,
          (r.period_debit ?? 0).toFixed(2),
          (r.period_credit ?? 0).toFixed(2),
          (r.cum_debit ?? 0).toFixed(2),
          (r.cum_credit ?? 0).toFixed(2),
          (r.net_balance ?? 0).toFixed(2),
        ]),
        [
          'TOTAL',
          '',
          '',
          '',
          '',
          (tb?.total_debit ?? 0).toFixed(2),
          (tb?.total_credit ?? 0).toFixed(2),
          '',
        ],
      ];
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
      );
      toast.success('Trial Balance exported to CSV.');
      return;
    }

    if (cashFlow) {
      const rows: Array<Array<string | number>> = [
        ['Cash Flow', 'Operating Inflows', cashFlow.operating_inflows.toFixed(2)],
        ['Cash Flow', 'Operating Outflows', cashFlow.operating_outflows.toFixed(2)],
        ['Cash Flow', 'Net Operating Cash Flow', cashFlow.net_operating.toFixed(2)],
        ['Cash Flow', 'Investing Inflows', cashFlow.investing_inflows.toFixed(2)],
        ['Cash Flow', 'Investing Outflows', cashFlow.investing_outflows.toFixed(2)],
        ['Cash Flow', 'Net Investing Cash Flow', cashFlow.net_investing.toFixed(2)],
        ['Cash Flow', 'Financing Inflows', cashFlow.financing_inflows.toFixed(2)],
        ['Cash Flow', 'Financing Outflows', cashFlow.financing_outflows.toFixed(2)],
        ['Cash Flow', 'Net Financing Cash Flow', cashFlow.net_financing.toFixed(2)],
        ['Cash Flow', 'Opening Cash Balance', cashFlow.opening_cash_balance.toFixed(2)],
        ['Cash Flow', 'Net Cash Change', cashFlow.net_cash_change.toFixed(2)],
        ['Cash Flow', 'Closing Cash Balance', cashFlow.closing_cash_balance.toFixed(2)],
        ['Receivables Aging Total', `As of ${toDate}`, (receivablesAging?.total ?? 0).toFixed(2)],
        ['Payables Aging Total', `As of ${toDate}`, (payablesAging?.total ?? 0).toFixed(2)],
      ];
      downloadCsv(
        `cashflow-aging_${fromDate}_to_${toDate}.csv`,
        ['Report', 'Item', `Amount (${currency})`],
        rows
      );
      toast.success('Cash Flow & Aging exported to CSV.');
    }
  };

  const handlePrint = () => {
    window.print();
  };

  const handleDownloadPythonA4Pdf = async () => {
    if (!effectiveStatements) {
      toast.error('No financial statement data available to export.');
      return;
    }

    setIsExportingPdf(true);
    try {
      const printedAt = new Date().toLocaleString('en-GB');
      let payload: A4ReportPayload;

      if (activeTab === 'income') {
        const inc = effectiveStatements.income_statement;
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
            ...incomeRows.map((r) => ['Income', r.code, r.name, (r.amount ?? 0).toFixed(2)]),
            ['Total Income', '', '', (inc?.total_income ?? 0).toFixed(2)],
            ...expenseRows.map((r) => ['Expense', r.code, r.name, (r.amount ?? 0).toFixed(2)]),
            ['Total Expenses', '', '', (inc?.total_expense ?? 0).toFixed(2)],
            ['Net Surplus / (Deficit)', '', '', (inc?.net_surplus ?? 0).toFixed(2)],
          ],
          summary: [
            { label: 'Total Income', value: formatMoney(inc?.total_income ?? 0, currency) },
            { label: 'Total Expenses', value: formatMoney(inc?.total_expense ?? 0, currency) },
            { label: 'Net Surplus / (Deficit)', value: formatMoney(inc?.net_surplus ?? 0, currency) },
          ],
        };
      } else if (activeTab === 'balance') {
        const bs = effectiveStatements.balance_sheet;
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
            ...assetRows.map((r) => ['Asset', r.code, r.name, (r.amount ?? 0).toFixed(2)]),
            ['Total Assets', '', '', (bs?.total_assets ?? 0).toFixed(2)],
            ...liabilityRows.map((r) => ['Liability', r.code, r.name, (r.amount ?? 0).toFixed(2)]),
            ['Total Liabilities', '', '', (bs?.total_liabilities ?? 0).toFixed(2)],
            ...equityRows.map((r) => ['Equity', r.code, r.name, (r.amount ?? 0).toFixed(2)]),
            ['Equity & Surplus', 'SURP', 'Accumulated & Current Period Surplus', accumulatedAndCurrentSurplus.toFixed(2)],
            ['Total Equity & Surplus', '', '', (bs?.total_equity_and_surplus ?? 0).toFixed(2)],
          ],
          summary: [
            { label: 'Total Assets', value: formatMoney(bs?.total_assets ?? 0, currency) },
            { label: 'Total Liabilities', value: formatMoney(bs?.total_liabilities ?? 0, currency) },
            { label: 'Total Equity & Surplus', value: formatMoney(bs?.total_equity_and_surplus ?? 0, currency) },
          ],
        };
      } else if (activeTab === 'trial') {
        const tb = effectiveStatements.trial_balance;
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
            ...(effectiveStatements.accounts ?? []).map((r) => [
              r.code,
              r.name,
              r.account_type,
              (r.period_debit ?? 0).toFixed(2),
              (r.period_credit ?? 0).toFixed(2),
              (r.cum_debit ?? 0).toFixed(2),
              (r.cum_credit ?? 0).toFixed(2),
              (r.net_balance ?? 0).toFixed(2),
            ]),
            [
              'TOTAL',
              '',
              '',
              '',
              '',
              (tb?.total_debit ?? 0).toFixed(2),
              (tb?.total_credit ?? 0).toFixed(2),
              '',
            ],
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
          rows: cashFlow
            ? [
                ['Cash Flow', 'Operating Inflows', cashFlow.operating_inflows.toFixed(2)],
                ['Cash Flow', 'Operating Outflows', cashFlow.operating_outflows.toFixed(2)],
                ['Cash Flow', 'Net Operating Cash Flow', cashFlow.net_operating.toFixed(2)],
                ['Cash Flow', 'Investing Inflows', cashFlow.investing_inflows.toFixed(2)],
                ['Cash Flow', 'Investing Outflows', cashFlow.investing_outflows.toFixed(2)],
                ['Cash Flow', 'Net Investing Cash Flow', cashFlow.net_investing.toFixed(2)],
                ['Cash Flow', 'Financing Inflows', cashFlow.financing_inflows.toFixed(2)],
                ['Cash Flow', 'Financing Outflows', cashFlow.financing_outflows.toFixed(2)],
                ['Cash Flow', 'Net Financing Cash Flow', cashFlow.net_financing.toFixed(2)],
                ['Cash Flow', 'Opening Cash Balance', cashFlow.opening_cash_balance.toFixed(2)],
                ['Cash Flow', 'Net Cash Change', cashFlow.net_cash_change.toFixed(2)],
                ['Cash Flow', 'Closing Cash Balance', cashFlow.closing_cash_balance.toFixed(2)],
                ['Receivables Aging Total', `As of ${toDate}`, (receivablesAging?.total ?? 0).toFixed(2)],
                ['Payables Aging Total', `As of ${toDate}`, (payablesAging?.total ?? 0).toFixed(2)],
              ]
            : [],
        };
      }

      const generated = await downloadA4ReportViaPythonOrPrint(payload, () => {
        toast.info('Python A4 PDF engine offline — opening browser A4 Print Preview.');
        handlePrint();
      });

      if (generated) {
        toast.success(`${activeStatementTitle} A4 PDF downloaded via Python PDF Engine.`);
      }
    } finally {
      setIsExportingPdf(false);
    }
  };

  const printedTimestamp = new Date().toLocaleString('en-GB');

  return (
    <div className="space-y-4 fs-a4-printable">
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
            <h1 className="text-xl font-bold text-slate-900 uppercase mt-0.5">{activeStatementTitle}</h1>
            <p className="text-xs text-slate-600 mt-0.5">
              {activeTab === 'balance' ? `As of ${toDate}` : `Period: ${fromDate} to ${toDate}`} &bull; Currency: {currency}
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

      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <div>
          <h2 className="text-lg sm:text-xl font-semibold tracking-tight flex items-center gap-2">
            <BarChart3 className="h-5 w-5 text-primary" />
            Financial Statements
          </h2>
          <p className="text-xs sm:text-sm text-muted-foreground">
            Profit, Loss &amp; Balance Sheet
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 print:hidden">
          <Button variant="outline" size="sm" className="min-h-[44px] md:min-h-[32px]" onClick={() => void refresh()} disabled={isLoading}>
            <RefreshCw className={`h-4 w-4 mr-1.5 ${isLoading ? 'animate-spin' : ''}`} />
            Refresh
          </Button>
          <Button variant="outline" size="sm" className="min-h-[44px] md:min-h-[32px]" onClick={handleExportCsv}>
            <Download className="h-4 w-4 mr-1.5" />
            Export CSV
          </Button>
          <Button
            variant="outline"
            size="sm"
            className="min-h-[44px] md:min-h-[32px]"
            onClick={() => void handleDownloadPythonA4Pdf()}
            disabled={isExportingPdf}
          >
            <FileDown className="h-4 w-4 mr-1.5" />
            {isExportingPdf ? 'Generating...' : 'A4 PDF'}
          </Button>
          <Button variant="outline" size="sm" className="min-h-[44px] md:min-h-[32px]" onClick={handlePrint}>
            <Printer className="h-4 w-4 mr-1.5" />
            Print A4
          </Button>
        </div>
      </div>

      {/* Date Range & Presets */}
      <Card className="print:hidden">
        <CardContent className="pt-4 flex flex-wrap items-end justify-between gap-4">
          <div className="flex flex-wrap items-end gap-3 w-full sm:w-auto">
            <div className="space-y-1 flex-1 sm:flex-initial">
              <Label htmlFor="fs-from-date" className="text-xs">
                From Date
              </Label>
              <Input
                id="fs-from-date"
                type="date"
                value={fromDate}
                onChange={(e) => setDateRange(e.target.value, toDate)}
                className="w-full sm:w-40"
              />
            </div>
            <div className="space-y-1 flex-1 sm:flex-initial">
              <Label htmlFor="fs-to-date" className="text-xs">
                To Date
              </Label>
              <Input
                id="fs-to-date"
                type="date"
                value={toDate}
                onChange={(e) => setDateRange(fromDate, e.target.value)}
                className="w-full sm:w-40"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button variant="secondary" size="sm" className="min-h-[44px] md:min-h-[32px]" onClick={() => applyPreset('month')}>
              This Month
            </Button>
            <Button variant="secondary" size="sm" className="min-h-[44px] md:min-h-[32px]" onClick={() => applyPreset('quarter')}>
              This Quarter
            </Button>
            {fiscalYearPresets.map((fy) => (
              <Button
                key={fy.id}
                variant="secondary"
                size="sm"
                className="min-h-[44px] md:min-h-[32px]"
                onClick={() => setDateRange(fy.start_date, fy.end_date)}
              >
                {fy.name}
              </Button>
            ))}
            <Button variant="secondary" size="sm" className="min-h-[44px] md:min-h-[32px]" onClick={() => applyPreset('all')}>
              All Time
            </Button>
          </div>
        </CardContent>
      </Card>

      <Tabs
        value={activeTab}
        onValueChange={(val) => handleSubTabChange(val as StatementTab)}
        className="w-full"
      >
        <TabsList className="grid w-full grid-cols-2 lg:grid-cols-4 h-auto print:hidden">
          <TabsTrigger value="income" className="flex items-center gap-1.5 py-2">
            <TrendingUp className="h-4 w-4" />
            Profit &amp; Loss
          </TabsTrigger>
          <TabsTrigger value="balance" className="flex items-center gap-1.5 py-2">
            <Scale className="h-4 w-4" />
            Balance Sheet
          </TabsTrigger>
          <TabsTrigger value="trial" className="flex items-center gap-1.5 py-2">
            <FileSpreadsheet className="h-4 w-4" />
            Trial Balance
          </TabsTrigger>
          <TabsTrigger value="cashflow" className="flex items-center gap-1.5 py-2">
            <BarChart3 className="h-4 w-4" />
            Cash Flow &amp; Aging
          </TabsTrigger>
        </TabsList>

        {/* ================================================================ */}
        {/* 1. INCOME STATEMENT (P&L)                                        */}
        {/* ================================================================ */}
        <TabsContent value="income" className="space-y-4 mt-4">
          {!effectiveStatements ? (
            <Card>
              <CardContent className="py-10 text-center text-sm text-muted-foreground">
                {isLoading ? 'Loading income statement...' : 'No financial statement data available for the selected period.'}
              </CardContent>
            </Card>
          ) : (
            <>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <Card>
                  <CardContent className="p-3 sm:p-5 pt-3 sm:pt-4">
                    <div className="text-xs text-muted-foreground">Total Income</div>
                    <div className="text-base min-[380px]:text-lg sm:text-xl font-bold font-mono text-emerald-700 dark:text-emerald-400 mt-1 tabular-nums whitespace-nowrap">
                      {formatMoney(effectiveStatements.income_statement?.total_income ?? 0, currency)}
                    </div>
                  </CardContent>
                </Card>
                <Card>
                  <CardContent className="p-3 sm:p-5 pt-3 sm:pt-4">
                    <div className="text-xs text-muted-foreground">Total Expenses</div>
                    <div className="text-base min-[380px]:text-lg sm:text-xl font-bold font-mono text-rose-700 dark:text-rose-400 mt-1 tabular-nums whitespace-nowrap">
                      {formatMoney(effectiveStatements.income_statement?.total_expense ?? 0, currency)}
                    </div>
                  </CardContent>
                </Card>
                <Card
                  className={
                    (effectiveStatements.income_statement?.net_surplus ?? 0) >= 0
                      ? 'border-emerald-200 bg-emerald-50/40 dark:bg-emerald-950/30 dark:border-emerald-800'
                      : 'border-rose-200 bg-rose-50/40 dark:bg-rose-950/30 dark:border-rose-800'
                  }
                >
                  <CardContent className="p-3 sm:p-5 pt-3 sm:pt-4">
                    <div className="text-xs text-muted-foreground">
                      {(effectiveStatements.income_statement?.net_surplus ?? 0) >= 0
                        ? 'Net Surplus'
                        : 'Net Deficit'}
                    </div>
                    <div
                      className={`text-base min-[380px]:text-lg sm:text-xl font-bold font-mono mt-1 tabular-nums whitespace-nowrap ${
                        (effectiveStatements.income_statement?.net_surplus ?? 0) >= 0
                          ? 'text-emerald-800 dark:text-emerald-300'
                          : 'text-rose-800 dark:text-rose-300'
                      }`}
                    >
                      {formatMoney(effectiveStatements.income_statement?.net_surplus ?? 0, currency)}
                    </div>
                  </CardContent>
                </Card>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <Card>
                  <CardHeader className="pb-2 border-b">
                    <CardTitle className="text-base text-emerald-800 dark:text-emerald-300">
                      Income
                    </CardTitle>
                    <CardDescription>
                      {fromDate} to {toDate}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="p-0">
                    {/* Mobile Cards */}
                    <div className="md:hidden print:hidden divide-y">
                      {incomeRows.length === 0 ? (
                        <div className="p-4 text-center text-xs text-muted-foreground">
                          No income accounts recorded in this period.
                        </div>
                      ) : (
                        incomeRows.map((row) => (
                          <div key={row.id} className="p-3 flex items-center justify-between gap-2 text-xs">
                            <div className="min-w-0">
                              <span className="font-mono text-[11px] text-muted-foreground mr-1.5">{row.code}</span>
                              <span className="font-medium">{row.name}</span>
                            </div>
                            <span className="font-mono font-semibold tabular-nums whitespace-nowrap">
                              {formatMoney(row.amount, currency)}
                            </span>
                          </div>
                        ))
                      )}
                      <div className="p-3 bg-muted/40 flex items-center justify-between gap-2 text-xs font-bold">
                        <span>Total Income</span>
                        <span className="font-mono tabular-nums whitespace-nowrap">
                          {formatMoney(effectiveStatements.income_statement?.total_income ?? 0, currency)}
                        </span>
                      </div>
                    </div>
                    <div className="hidden md:block print:block overflow-x-auto">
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
                            <TableCell colSpan={3} className="py-6 text-center text-xs text-muted-foreground">
                              No income accounts recorded in this period.
                            </TableCell>
                          </TableRow>
                        ) : (
                          incomeRows.map((row) => (
                            <TableRow key={row.id}>
                              <TableCell className="font-mono text-xs">{row.code}</TableCell>
                              <TableCell className="text-sm">{row.name}</TableCell>
                              <TableCell className="text-right font-mono text-sm tabular-nums whitespace-nowrap">
                                {formatMoney(row.amount, currency)}
                              </TableCell>
                            </TableRow>
                          ))
                        )}
                        <TableRow className="bg-muted/40 font-semibold">
                          <TableCell colSpan={2}>Total Income</TableCell>
                          <TableCell className="text-right font-mono tabular-nums whitespace-nowrap">
                            {formatMoney(effectiveStatements.income_statement?.total_income ?? 0, currency)}
                          </TableCell>
                        </TableRow>
                      </TableBody>
                    </Table>
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader className="pb-2 border-b">
                    <CardTitle className="text-base text-rose-800 dark:text-rose-300">
                      Expenses
                    </CardTitle>
                    <CardDescription>
                      {fromDate} to {toDate}
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="p-0">
                    {/* Mobile Cards */}
                    <div className="md:hidden print:hidden divide-y">
                      {expenseRows.length === 0 ? (
                        <div className="p-4 text-center text-xs text-muted-foreground">
                          No expense accounts recorded in this period.
                        </div>
                      ) : (
                        expenseRows.map((row) => (
                          <div key={row.id} className="p-3 flex items-center justify-between gap-2 text-xs">
                            <div className="min-w-0">
                              <span className="font-mono text-[11px] text-muted-foreground mr-1.5">{row.code}</span>
                              <span className="font-medium">{row.name}</span>
                            </div>
                            <span className="font-mono font-semibold tabular-nums whitespace-nowrap">
                              {formatMoney(row.amount, currency)}
                            </span>
                          </div>
                        ))
                      )}
                      <div className="p-3 bg-muted/40 flex items-center justify-between gap-2 text-xs font-bold">
                        <span>Total Expenses</span>
                        <span className="font-mono tabular-nums whitespace-nowrap">
                          {formatMoney(effectiveStatements.income_statement?.total_expense ?? 0, currency)}
                        </span>
                      </div>
                    </div>
                    <div className="hidden md:block print:block overflow-x-auto">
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
                            <TableCell colSpan={3} className="py-6 text-center text-xs text-muted-foreground">
                              No expense accounts recorded in this period.
                            </TableCell>
                          </TableRow>
                        ) : (
                          expenseRows.map((row) => (
                            <TableRow key={row.id}>
                              <TableCell className="font-mono text-xs">{row.code}</TableCell>
                              <TableCell className="text-sm">{row.name}</TableCell>
                              <TableCell className="text-right font-mono text-sm tabular-nums whitespace-nowrap">
                                {formatMoney(row.amount, currency)}
                              </TableCell>
                            </TableRow>
                          ))
                        )}
                        <TableRow className="bg-muted/40 font-semibold">
                          <TableCell colSpan={2}>Total Expenses</TableCell>
                          <TableCell className="text-right font-mono tabular-nums whitespace-nowrap">
                            {formatMoney(
                              effectiveStatements.income_statement?.total_expense ?? 0,
                              currency
                            )}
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
              <CardContent className="py-10 text-center text-sm text-muted-foreground">
                {isLoading ? 'Loading balance sheet...' : 'No balance sheet data available for the selected date.'}
              </CardContent>
            </Card>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 bg-muted/20">
                <div className="text-sm font-medium">
                  As of <span className="font-mono">{toDate}</span>
                </div>
                {effectiveStatements.balance_sheet?.is_balanced ? (
                  <Badge className="bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-500/20 dark:text-emerald-300 dark:border-emerald-800 hover:bg-emerald-100">
                    <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" />
                    Balanced
                  </Badge>
                ) : (
                  <Badge variant="outline" className="bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/20 dark:text-rose-300 dark:border-rose-800">
                    <AlertTriangle className="h-3.5 w-3.5 mr-1.5" />
                    Out of Balance
                  </Badge>
                )}
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                <Card>
                  <CardHeader className="pb-2 border-b">
                    <CardTitle className="text-base text-sky-800 dark:text-sky-300">Assets</CardTitle>
                    <CardDescription>
                      Cash, bank, receivables &amp; fixed assets
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="p-0">
                    {/* Mobile Cards */}
                    <div className="md:hidden print:hidden divide-y">
                      {assetRows.length === 0 ? (
                        <div className="p-4 text-center text-xs text-muted-foreground">No asset accounts found.</div>
                      ) : (
                        assetRows.map((row) => (
                          <div key={row.id} className="p-3 flex items-center justify-between gap-2 text-xs">
                            <div className="min-w-0">
                              <span className="font-mono text-[11px] text-muted-foreground mr-1.5">{row.code}</span>
                              <span className="font-medium">{row.name}</span>
                            </div>
                            <span className="font-mono font-semibold tabular-nums whitespace-nowrap">
                              {formatMoney(row.amount, currency)}
                            </span>
                          </div>
                        ))
                      )}
                      <div className="p-3 bg-muted/40 flex items-center justify-between gap-2 text-xs font-bold">
                        <span>Total Assets</span>
                        <span className="font-mono tabular-nums whitespace-nowrap">
                          {formatMoney(effectiveStatements.balance_sheet?.total_assets ?? 0, currency)}
                        </span>
                      </div>
                    </div>
                    <div className="hidden md:block print:block overflow-x-auto">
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
                            <TableCell colSpan={3} className="py-6 text-center text-xs text-muted-foreground">
                              No asset accounts found.
                            </TableCell>
                          </TableRow>
                        ) : (
                          assetRows.map((row) => (
                            <TableRow key={row.id}>
                              <TableCell className="font-mono text-xs">{row.code}</TableCell>
                              <TableCell className="text-sm">{row.name}</TableCell>
                              <TableCell className="text-right font-mono text-sm tabular-nums whitespace-nowrap">
                                {formatMoney(row.amount, currency)}
                              </TableCell>
                            </TableRow>
                          ))
                        )}
                        <TableRow className="bg-muted/40 font-semibold">
                          <TableCell colSpan={2}>Total Assets</TableCell>
                          <TableCell className="text-right font-mono tabular-nums whitespace-nowrap">
                            {formatMoney(effectiveStatements.balance_sheet?.total_assets ?? 0, currency)}
                          </TableCell>
                        </TableRow>
                      </TableBody>
                    </Table>
                    </div>
                  </CardContent>
                </Card>

                <div className="space-y-4">
                  <Card>
                    <CardHeader className="pb-2 border-b">
                      <CardTitle className="text-base text-amber-800 dark:text-amber-300">
                        Liabilities
                      </CardTitle>
                      <CardDescription>
                        Vendor payables &amp; student advances
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="p-0">
                      <div className="md:hidden print:hidden divide-y">
                        {liabilityRows.length === 0 ? (
                          <div className="p-4 text-center text-xs text-muted-foreground">No liability accounts found.</div>
                        ) : (
                          liabilityRows.map((row) => (
                            <div key={row.id} className="p-3 flex items-center justify-between gap-2 text-xs">
                              <div className="min-w-0">
                                <span className="font-mono text-[11px] text-muted-foreground mr-1.5">{row.code}</span>
                                <span className="font-medium">{row.name}</span>
                              </div>
                              <span className="font-mono font-semibold tabular-nums whitespace-nowrap">
                                {formatMoney(row.amount, currency)}
                              </span>
                            </div>
                          ))
                        )}
                        <div className="p-3 bg-muted/40 flex items-center justify-between gap-2 text-xs font-bold">
                          <span>Total Liabilities</span>
                          <span className="font-mono tabular-nums whitespace-nowrap">
                            {formatMoney(effectiveStatements.balance_sheet?.total_liabilities ?? 0, currency)}
                          </span>
                        </div>
                      </div>
                      <div className="hidden md:block print:block overflow-x-auto">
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
                              <TableCell colSpan={3} className="py-6 text-center text-xs text-muted-foreground">
                                No liability accounts found.
                              </TableCell>
                            </TableRow>
                          ) : (
                            liabilityRows.map((row) => (
                              <TableRow key={row.id}>
                                <TableCell className="font-mono text-xs">{row.code}</TableCell>
                                <TableCell className="text-sm">{row.name}</TableCell>
                                <TableCell className="text-right font-mono text-sm tabular-nums whitespace-nowrap">
                                  {formatMoney(row.amount, currency)}
                                </TableCell>
                              </TableRow>
                            ))
                          )}
                          <TableRow className="bg-muted/40 font-semibold">
                            <TableCell colSpan={2}>Total Liabilities</TableCell>
                            <TableCell className="text-right font-mono tabular-nums whitespace-nowrap">
                              {formatMoney(
                                effectiveStatements.balance_sheet?.total_liabilities ?? 0,
                                currency
                              )}
                            </TableCell>
                          </TableRow>
                        </TableBody>
                      </Table>
                      </div>
                    </CardContent>
                  </Card>

                  <Card>
                    <CardHeader className="pb-2 border-b">
                      <CardTitle className="text-base text-purple-800 dark:text-purple-300">
                        Equity &amp; Surplus
                      </CardTitle>
                      <CardDescription>
                        Opening capital &amp; retained surplus
                      </CardDescription>
                    </CardHeader>
                    <CardContent className="p-0">
                      <div className="md:hidden print:hidden divide-y">
                        {equityRows.map((row) => (
                          <div key={row.id} className="p-3 flex items-center justify-between gap-2 text-xs">
                            <div className="min-w-0">
                              <span className="font-mono text-[11px] text-muted-foreground mr-1.5">{row.code}</span>
                              <span className="font-medium">{row.name}</span>
                            </div>
                            <span className="font-mono font-semibold tabular-nums whitespace-nowrap">
                              {formatMoney(row.amount, currency)}
                            </span>
                          </div>
                        ))}
                        <div className="p-3 flex items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <span className="font-mono text-[11px] text-muted-foreground mr-1.5">SURP</span>
                            <span className="font-medium">Retained &amp; Current Period Surplus</span>
                          </div>
                          <span className="font-mono font-semibold tabular-nums whitespace-nowrap">
                            {formatMoney(accumulatedAndCurrentSurplus, currency)}
                          </span>
                        </div>
                        <div className="p-3 bg-muted/40 flex items-center justify-between gap-2 text-xs font-semibold">
                          <span>Total Equity &amp; Surplus</span>
                          <span className="font-mono tabular-nums whitespace-nowrap">
                            {formatMoney(effectiveStatements.balance_sheet?.total_equity_and_surplus ?? 0, currency)}
                          </span>
                        </div>
                        <div className="p-3 bg-primary/5 flex items-center justify-between gap-2 text-xs font-bold">
                          <span>Total Liabilities + Equity</span>
                          <span className="font-mono tabular-nums whitespace-nowrap">
                            {formatMoney(
                              roundMoney(
                                (effectiveStatements.balance_sheet?.total_liabilities ?? 0) +
                                  (effectiveStatements.balance_sheet?.total_equity_and_surplus ?? 0)
                              ),
                              currency
                            )}
                          </span>
                        </div>
                      </div>
                      <div className="hidden md:block print:block overflow-x-auto">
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
                              <TableCell className="text-right font-mono text-sm tabular-nums whitespace-nowrap">
                                {formatMoney(row.amount, currency)}
                              </TableCell>
                            </TableRow>
                          ))}
                          <TableRow>
                            <TableCell className="font-mono text-xs">SURP</TableCell>
                            <TableCell className="text-sm">
                              Retained &amp; Current Period Surplus
                            </TableCell>
                            <TableCell className="text-right font-mono text-sm tabular-nums whitespace-nowrap">
                              {formatMoney(accumulatedAndCurrentSurplus, currency)}
                            </TableCell>
                          </TableRow>
                          <TableRow className="bg-muted/40 font-semibold">
                            <TableCell colSpan={2}>Total Equity &amp; Surplus</TableCell>
                            <TableCell className="text-right font-mono tabular-nums whitespace-nowrap">
                              {formatMoney(
                                effectiveStatements.balance_sheet?.total_equity_and_surplus ?? 0,
                                currency
                              )}
                            </TableCell>
                          </TableRow>
                          <TableRow className="bg-primary/5 font-bold">
                            <TableCell colSpan={2}>Total Liabilities + Equity</TableCell>
                            <TableCell className="text-right font-mono tabular-nums whitespace-nowrap">
                              {formatMoney(
                                roundMoney(
                                  (effectiveStatements.balance_sheet?.total_liabilities ?? 0) +
                                    (effectiveStatements.balance_sheet?.total_equity_and_surplus ?? 0)
                                ),
                                currency
                              )}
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
              <CardContent className="py-10 text-center text-sm text-muted-foreground">
                {isLoading ? 'Loading trial balance...' : 'No trial balance data available for the selected period.'}
              </CardContent>
            </Card>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border p-3 bg-muted/20">
                <div>
                  <div className="text-sm font-medium">
                    Trial Balance ({fromDate} to {toDate})
                  </div>
                  <div className="text-xs text-muted-foreground">
                    Debit &amp; credit balances across all accounts
                  </div>
                </div>
                {effectiveStatements.trial_balance?.is_balanced ? (
                  <Badge className="bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-500/20 dark:text-emerald-300 dark:border-emerald-800 hover:bg-emerald-100">
                    <CheckCircle2 className="h-3.5 w-3.5 mr-1.5" />
                    Balanced
                  </Badge>
                ) : (
                  <Badge variant="outline" className="bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/20 dark:text-rose-300 dark:border-rose-800">
                    <AlertTriangle className="h-3.5 w-3.5 mr-1.5" />
                    Unbalanced
                  </Badge>
                )}
              </div>

              <Card>
                <CardContent className="p-0">
                  <div className="md:hidden print:hidden divide-y">
                    {(effectiveStatements.accounts ?? []).length === 0 ? (
                      <div className="p-6 text-center text-xs text-muted-foreground">
                        No ledger accounts found for this period.
                      </div>
                    ) : (
                      (effectiveStatements.accounts ?? []).map((row) => (
                        <div key={row.id} className="p-3 space-y-1.5 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                              <span className="font-mono font-semibold mr-1.5">{row.code}</span>
                              <span className="font-medium">{row.name}</span>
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
                              <span className="font-mono font-bold">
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
                        <span>Dr {formatMoney(effectiveStatements.trial_balance?.total_debit ?? 0, currency)}</span>
                        <span className="text-muted-foreground font-normal">/</span>
                        <span>Cr {formatMoney(effectiveStatements.trial_balance?.total_credit ?? 0, currency)}</span>
                      </div>
                    </div>
                  </div>
                  <div className="hidden md:block print:block overflow-x-auto">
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
                      {(effectiveStatements.accounts ?? []).length === 0 ? (
                        <TableRow>
                          <TableCell colSpan={8} className="py-8 text-center text-xs text-muted-foreground">
                            No ledger accounts found for this period.
                          </TableCell>
                        </TableRow>
                      ) : (
                        (effectiveStatements.accounts ?? []).map((row) => (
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
                            <TableCell className="text-right font-mono text-sm font-semibold tabular-nums whitespace-nowrap">
                              {formatMoney(row.net_balance, currency)}
                            </TableCell>
                          </TableRow>
                        ))
                      )}
                      <TableRow className="bg-muted/50 font-bold">
                        <TableCell colSpan={5}>Grand Totals (Cumulative)</TableCell>
                        <TableCell className="text-right font-mono tabular-nums whitespace-nowrap">
                          {formatMoney(effectiveStatements.trial_balance?.total_debit ?? 0, currency)}
                        </TableCell>
                        <TableCell className="text-right font-mono tabular-nums whitespace-nowrap">
                          {formatMoney(effectiveStatements.trial_balance?.total_credit ?? 0, currency)}
                        </TableCell>
                        <TableCell />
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
              <CardContent className="py-10 text-center text-sm text-muted-foreground">
                {isLoading ? 'Loading cash flow statement...' : 'No cash flow data available for the selected period.'}
              </CardContent>
            </Card>
          ) : (
            <Card>
              <CardHeader className="pb-2 border-b">
                <CardTitle className="text-base">
                  Cash Flow ({fromDate} to {toDate})
                </CardTitle>
                <CardDescription>
                  Cash &amp; bank movements by activity
                </CardDescription>
              </CardHeader>
              <CardContent className="p-0">
                <div className="md:hidden print:hidden divide-y text-xs">
                  {[
                    {
                      label: 'Operating Activities',
                      inflow: cashFlow.operating_inflows,
                      outflow: cashFlow.operating_outflows,
                      net: cashFlow.net_operating,
                    },
                    {
                      label: 'Investing Activities (Fixed Assets)',
                      inflow: cashFlow.investing_inflows,
                      outflow: cashFlow.investing_outflows,
                      net: cashFlow.net_investing,
                    },
                    {
                      label: 'Financing Activities (Equity / Capital)',
                      inflow: cashFlow.financing_inflows,
                      outflow: cashFlow.financing_outflows,
                      net: cashFlow.net_financing,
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
                          <span className="font-mono font-semibold">
                            {formatMoney(act.net, currency)}
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                  <div className="p-3 bg-muted/30 flex justify-between gap-2 tabular-nums">
                    <span className="font-medium">Opening Cash &amp; Bank</span>
                    <span className="font-mono font-semibold whitespace-nowrap">
                      {formatMoney(cashFlow.opening_cash_balance, currency)}
                    </span>
                  </div>
                  <div className="p-3 bg-muted/30 flex justify-between gap-2 tabular-nums">
                    <span className="font-medium">Net Change in Cash</span>
                    <span className="font-mono font-semibold whitespace-nowrap">
                      {formatMoney(cashFlow.net_cash_change, currency)}
                    </span>
                  </div>
                  <div className="p-3 bg-primary/5 flex justify-between gap-2 font-bold tabular-nums">
                    <span>Closing Cash &amp; Bank</span>
                    <span className="font-mono whitespace-nowrap">
                      {formatMoney(cashFlow.closing_cash_balance, currency)}
                    </span>
                  </div>
                </div>
                <div className="hidden md:block print:block overflow-x-auto">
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
                        {formatMoney(cashFlow.operating_inflows, currency)}
                      </TableCell>
                      <TableCell className="text-right font-mono text-rose-700 dark:text-rose-400 tabular-nums whitespace-nowrap">
                        {formatMoney(cashFlow.operating_outflows, currency)}
                      </TableCell>
                      <TableCell className="text-right font-mono font-semibold tabular-nums whitespace-nowrap">
                        {formatMoney(cashFlow.net_operating, currency)}
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell className="font-medium">
                        Investing Activities (Fixed Assets)
                      </TableCell>
                      <TableCell className="text-right font-mono text-emerald-700 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                        {formatMoney(cashFlow.investing_inflows, currency)}
                      </TableCell>
                      <TableCell className="text-right font-mono text-rose-700 dark:text-rose-400 tabular-nums whitespace-nowrap">
                        {formatMoney(cashFlow.investing_outflows, currency)}
                      </TableCell>
                      <TableCell className="text-right font-mono font-semibold tabular-nums whitespace-nowrap">
                        {formatMoney(cashFlow.net_investing, currency)}
                      </TableCell>
                    </TableRow>
                    <TableRow>
                      <TableCell className="font-medium">
                        Financing Activities (Equity / Capital)
                      </TableCell>
                      <TableCell className="text-right font-mono text-emerald-700 dark:text-emerald-400 tabular-nums whitespace-nowrap">
                        {formatMoney(cashFlow.financing_inflows, currency)}
                      </TableCell>
                      <TableCell className="text-right font-mono text-rose-700 dark:text-rose-400 tabular-nums whitespace-nowrap">
                        {formatMoney(cashFlow.financing_outflows, currency)}
                      </TableCell>
                      <TableCell className="text-right font-mono font-semibold tabular-nums whitespace-nowrap">
                        {formatMoney(cashFlow.net_financing, currency)}
                      </TableCell>
                    </TableRow>
                    <TableRow className="bg-muted/30">
                      <TableCell colSpan={3} className="font-medium">
                        Opening Cash &amp; Bank Balance
                      </TableCell>
                      <TableCell className="text-right font-mono font-semibold tabular-nums whitespace-nowrap">
                        {formatMoney(cashFlow.opening_cash_balance, currency)}
                      </TableCell>
                    </TableRow>
                    <TableRow className="bg-muted/30">
                      <TableCell colSpan={3} className="font-medium">
                        Net Change in Cash
                      </TableCell>
                      <TableCell className="text-right font-mono font-semibold tabular-nums whitespace-nowrap">
                        {formatMoney(cashFlow.net_cash_change, currency)}
                      </TableCell>
                    </TableRow>
                    <TableRow className="bg-primary/5 font-bold">
                      <TableCell colSpan={3}>Closing Cash &amp; Bank Balance</TableCell>
                      <TableCell className="text-right font-mono tabular-nums whitespace-nowrap">
                        {formatMoney(cashFlow.closing_cash_balance, currency)}
                      </TableCell>
                    </TableRow>
                  </TableBody>
                </Table>
                </div>
              </CardContent>
            </Card>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Receivables Aging */}
            <Card>
              <CardHeader className="pb-2 border-b">
                <CardTitle className="text-base">
                  Student Fee Receivables Aging (as of {toDate})
                </CardTitle>
                <CardDescription>
                  Total Outstanding: {formatMoney(receivablesAging?.total ?? 0, currency)}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 pt-4">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {AGING_BUCKETS.map((bucket) => (
                    <div key={bucket} className="rounded-md border p-2 bg-muted/20">
                      <div className="text-[11px] text-muted-foreground">{bucket} Days</div>
                      <div className="text-xs font-mono font-semibold mt-0.5">
                        {formatMoney(receivablesAging?.buckets?.[bucket] ?? 0, currency)}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="md:hidden print:hidden space-y-2">
                  {(receivablesAging?.rows ?? []).length === 0 ? (
                    <p className="text-center text-xs text-muted-foreground py-4">No outstanding fee receivables.</p>
                  ) : (
                    (receivablesAging?.rows ?? []).slice(0, 15).map((row) => (
                      <div key={`${row.reference_no}-${row.entity_id}`} className="rounded-lg border p-2.5 flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <div className="font-medium truncate">{row.entity_name}</div>
                          <div className="text-[11px] text-muted-foreground font-mono">
                            {row.reference_no} &bull; {row.bucket}d ({row.days_past_due}d)
                          </div>
                        </div>
                        <span className="font-mono font-semibold tabular-nums whitespace-nowrap">
                          {formatMoney(row.balance_amount, currency)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
                <div className="hidden md:block print:block overflow-x-auto">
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
                        <TableCell colSpan={4} className="text-center text-xs text-muted-foreground py-4">
                          No outstanding fee receivables.
                        </TableCell>
                      </TableRow>
                    ) : (
                      (receivablesAging?.rows ?? []).slice(0, 15).map((row) => (
                        <TableRow key={`${row.reference_no}-${row.entity_id}`}>
                          <TableCell className="text-xs font-medium">{row.entity_name}</TableCell>
                          <TableCell className="font-mono text-xs">{row.reference_no}</TableCell>
                          <TableCell>
                            <Badge variant="outline" className="text-[10px]">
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
            <Card>
              <CardHeader className="pb-2 border-b">
                <CardTitle className="text-base">
                  Vendor Payables Aging (as of {toDate})
                </CardTitle>
                <CardDescription>
                  Total Unpaid Bills: {formatMoney(payablesAging?.total ?? 0, currency)}
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3 pt-4">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {AGING_BUCKETS.map((bucket) => (
                    <div key={bucket} className="rounded-md border p-2 bg-muted/20">
                      <div className="text-[11px] text-muted-foreground">{bucket} Days</div>
                      <div className="text-xs font-mono font-semibold mt-0.5">
                        {formatMoney(payablesAging?.buckets?.[bucket] ?? 0, currency)}
                      </div>
                    </div>
                  ))}
                </div>
                <div className="md:hidden print:hidden space-y-2">
                  {(payablesAging?.rows ?? []).length === 0 ? (
                    <p className="text-center text-xs text-muted-foreground py-4">No unpaid vendor bills.</p>
                  ) : (
                    (payablesAging?.rows ?? []).slice(0, 15).map((row) => (
                      <div key={`${row.reference_no}-${row.entity_id}`} className="rounded-lg border p-2.5 flex items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <div className="font-medium truncate">{row.entity_name}</div>
                          <div className="text-[11px] text-muted-foreground font-mono">
                            {row.reference_no} &bull; {row.bucket}d ({row.days_past_due}d)
                          </div>
                        </div>
                        <span className="font-mono font-semibold tabular-nums whitespace-nowrap">
                          {formatMoney(row.balance_amount, currency)}
                        </span>
                      </div>
                    ))
                  )}
                </div>
                <div className="hidden md:block print:block overflow-x-auto">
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
                        <TableCell colSpan={4} className="text-center text-xs text-muted-foreground py-4">
                          No unpaid vendor bills.
                        </TableCell>
                      </TableRow>
                    ) : (
                      (payablesAging?.rows ?? []).slice(0, 15).map((row) => (
                        <TableRow key={`${row.reference_no}-${row.entity_id}`}>
                          <TableCell className="text-xs font-medium">{row.entity_name}</TableCell>
                          <TableCell className="font-mono text-xs">{row.reference_no}</TableCell>
                          <TableCell>
                            <Badge variant="outline" className="text-[10px]">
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
