import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Edit2,
  FileText,
  Layers,
  Plus,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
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
import {
  postJournalEntry,
  reverseJournalEntry,
  upsertChartOfAccount,
} from '@/lib/accounting/erpService';
import type {
  AccountType,
  ChartOfAccount,
  JournalEntry,
  JournalLine,
  NormalBalance,
} from '@/lib/accounting/erpTypes';
import {
  computeAccountLedger,
  computeFinancialStatementsFromLedger,
  type JournalLineInput,
  validateJournalLines,
} from '@/lib/accounting/ledgerEngine';
import { useAccountingErp, type UseAccountingErpResult } from './useAccountingErp';
import { SearchBar } from '@/components/common/SearchBar';
import { matchesSmartSearch, smartSearchFilter } from '@/lib/search/smartSearch';

const ACCOUNT_TYPE_ORDER: readonly AccountType[] = [
  'asset',
  'liability',
  'equity',
  'income',
  'expense',
];

const ACCOUNT_TYPE_META: Record<AccountType, { label: string; badgeClass: string }> = {
  asset: {
    label: 'Assets',
    badgeClass: 'bg-sky-100 text-sky-800 border-sky-200 dark:bg-sky-500/20 dark:text-sky-300 dark:border-sky-800',
  },
  liability: {
    label: 'Liabilities',
    badgeClass: 'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-500/20 dark:text-amber-300 dark:border-amber-800',
  },
  equity: {
    label: 'Equity & Surplus',
    badgeClass: 'bg-purple-100 text-purple-800 border-purple-200 dark:bg-purple-500/20 dark:text-purple-300 dark:border-purple-800',
  },
  income: {
    label: 'Income',
    badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-500/20 dark:text-emerald-300 dark:border-emerald-800',
  },
  expense: {
    label: 'Expenses',
    badgeClass: 'bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-500/20 dark:text-rose-300 dark:border-rose-800',
  },
};

export type GeneralLedgerSubTab = 'coa' | 'ledger' | 'journals';

function defaultNormalBalance(type: AccountType): NormalBalance {
  return type === 'asset' || type === 'expense' ? 'debit' : 'credit';
}

function parseSignedMoney(val: unknown): number {
  if (val === null || val === undefined || val === '') return 0;
  const n = typeof val === 'number' ? val : Number(String(val).replace(/,/g, '').trim());
  if (!Number.isFinite(n)) return 0;
  return roundMoney(Math.max(-1e12, Math.min(1e12, n)));
}

function formatMoney(amount: number, currency: string = 'PKR'): string {
  const safe = parseSignedMoney(amount);
  if (!currency || currency.toUpperCase() === 'PKR') {
    return formatRs(safe);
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

function todayIso(): string {
  return todayLocalYmd();
}

interface CoaFormState {
  id?: string;
  code: string;
  name: string;
  account_type: AccountType;
  normal_balance: NormalBalance;
  description: string;
  is_active: boolean;
  is_system: boolean;
}

interface ManualJournalLineDraft {
  key: string;
  account_id: string;
  description: string;
  debit: string;
  credit: string;
}

function createEmptyLineDraft(idx: number): ManualJournalLineDraft {
  return {
    key: `line-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
    account_id: '',
    description: '',
    debit: '',
    credit: '',
  };
}

export interface GeneralLedgerPanelProps {
  erp?: UseAccountingErpResult;
  activeSubTab?: GeneralLedgerSubTab;
  onSubTabChange?: (tab: GeneralLedgerSubTab) => void;
}

export const GeneralLedgerPanel: React.FC<GeneralLedgerPanelProps> = ({
  erp: externalErp,
  activeSubTab,
  onSubTabChange,
}) => {
  const internalErp = useAccountingErp();
  const erp = externalErp ?? internalErp;
  const { tenantId, user, bundle, statements, isLoading, error, refresh, fromDate, toDate } = erp;

  const [internalSubTab, setInternalSubTab] = useState<GeneralLedgerSubTab>('coa');
  const currentSubTab = activeSubTab ?? internalSubTab;
  const handleSubTabChange = (next: GeneralLedgerSubTab) => {
    if (onSubTabChange) {
      onSubTabChange(next);
    } else {
      setInternalSubTab(next);
    }
  };

  const currency = bundle?.settings?.base_currency || 'PKR';
  const accounts = useMemo(
    () =>
      (bundle?.accounts ?? [])
        .filter((a) => Boolean(a?.id))
        .slice()
        .sort((a, b) => (a.code ?? '').localeCompare(b.code ?? '')),
    [bundle?.accounts]
  );

  const accountMap = useMemo(() => {
    const map = new Map<string, ChartOfAccount>();
    for (const acc of accounts) {
      map.set(acc.id, acc);
    }
    return map;
  }, [accounts]);

  // --------------------------------------------------------------------------
  // Chart of Accounts State
  // --------------------------------------------------------------------------
  const [coaSearch, setCoaSearch] = useState('');
  const [coaModalOpen, setCoaModalOpen] = useState(false);
  const [isSavingCoa, setIsSavingCoa] = useState(false);
  const [coaForm, setCoaForm] = useState<CoaFormState>({
    code: '',
    name: '',
    account_type: 'expense',
    normal_balance: 'debit',
    description: '',
    is_active: true,
    is_system: false,
  });

  const balanceByAccountId = useMemo(() => {
    const map = new Map<string, number>();
    if (statements?.accounts) {
      for (const row of statements.accounts) {
        map.set(row.id, row.net_balance);
      }
      return map;
    }
    if (bundle) {
      const computed = computeFinancialStatementsFromLedger(
        bundle.accounts ?? [],
        bundle.journalEntries ?? [],
        bundle.journalLines ?? [],
        fromDate,
        toDate
      );
      for (const row of computed.accounts) {
        map.set(row.id, row.net_balance);
      }
    }
    return map;
  }, [statements, bundle, fromDate, toDate]);

  const { groupedAccounts, coaFilteredCount } = useMemo(() => {
    const filtered = coaSearch.trim()
      ? accounts.filter((a) =>
          matchesSmartSearch(
            [
              { value: a.code, weight: 1.5, isId: true },
              { value: a.name, weight: 1.35 },
              a.account_type,
              a.description,
            ],
            coaSearch
          )
        )
      : accounts;

    return {
      coaFilteredCount: filtered.length,
      groupedAccounts: ACCOUNT_TYPE_ORDER.map((type) => ({
        type,
        items: filtered.filter((a) => a.account_type === type),
      })),
    };
  }, [accounts, coaSearch]);

  const openCreateCoaModal = () => {
    setCoaForm({
      code: '',
      name: '',
      account_type: 'expense',
      normal_balance: 'debit',
      description: '',
      is_active: true,
      is_system: false,
    });
    setCoaModalOpen(true);
  };

  const openEditCoaModal = (acc: ChartOfAccount) => {
    setCoaForm({
      id: acc.id,
      code: acc.code,
      name: acc.name,
      account_type: acc.account_type,
      normal_balance: acc.normal_balance,
      description: acc.description || '',
      is_active: acc.is_active,
      is_system: acc.is_system,
    });
    setCoaModalOpen(true);
  };

  const handleSaveCoa = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!coaForm.code.trim() || !coaForm.name.trim()) {
      toast.error('Account code and name are required.');
      return;
    }
    setIsSavingCoa(true);
    try {
      await upsertChartOfAccount(tenantId, {
        id: coaForm.id,
        code: coaForm.code.trim(),
        name: coaForm.name.trim(),
        account_type: coaForm.account_type,
        normal_balance: coaForm.normal_balance,
        description: coaForm.description.trim(),
        is_active: coaForm.is_active,
        is_system: coaForm.is_system,
      });
      toast.success(coaForm.id ? 'Account head updated.' : 'New account head created.');
      setCoaModalOpen(false);
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to save account head.');
    } finally {
      setIsSavingCoa(false);
    }
  };

  // --------------------------------------------------------------------------
  // Per-Head General Ledger State
  // --------------------------------------------------------------------------
  const [selectedAccountId, setSelectedAccountId] = useState<string>('');
  const [ledgerAccountSearch, setLedgerAccountSearch] = useState('');
  const [ledgerFromDate, setLedgerFromDate] = useState<string>(fromDate);
  const [ledgerToDate, setLedgerToDate] = useState<string>(toDate);

  useEffect(() => {
    setLedgerFromDate(fromDate);
  }, [fromDate]);

  useEffect(() => {
    setLedgerToDate(toDate);
  }, [toDate]);

  const filteredLedgerAccounts = useMemo(
    () =>
      smartSearchFilter(accounts, ledgerAccountSearch, (acc) => [
        { value: acc.code, weight: 1.5, isId: true },
        { value: acc.name, weight: 1.35 },
        acc.account_type,
        acc.description,
      ]),
    [accounts, ledgerAccountSearch]
  );

  const effectiveAccountId = useMemo(() => {
    if (selectedAccountId && accountMap.has(selectedAccountId)) return selectedAccountId;
    const cash = accounts.find((a) => a.code === '1110');
    return cash?.id ?? accounts[0]?.id ?? '';
  }, [selectedAccountId, accountMap, accounts]);

  const accountLedger = useMemo(() => {
    if (!bundle || !effectiveAccountId) return null;
    return computeAccountLedger(
      effectiveAccountId,
      bundle.accounts ?? [],
      bundle.journalEntries ?? [],
      bundle.journalLines ?? [],
      ledgerFromDate || undefined,
      ledgerToDate || undefined
    );
  }, [bundle, effectiveAccountId, ledgerFromDate, ledgerToDate]);

  // --------------------------------------------------------------------------
  // Double-Entry Journal Entries State
  // --------------------------------------------------------------------------
  const [journalSearch, setJournalSearch] = useState('');
  const [expandedJournalIds, setExpandedJournalIds] = useState<Record<string, boolean>>({});
  const [reversingId, setReversingId] = useState<string | null>(null);
  const [reverseTarget, setReverseTarget] = useState<JournalEntry | null>(null);
  const [reverseReason, setReverseReason] = useState('Correction reversal');

  const [newJournalOpen, setNewJournalOpen] = useState(false);
  const [isPostingJournal, setIsPostingJournal] = useState(false);
  const [journalDate, setJournalDate] = useState<string>(todayIso());
  const [journalDesc, setJournalDesc] = useState('');
  const [journalRef, setJournalRef] = useState('');
  const [journalLinesDraft, setJournalLinesDraft] = useState<ManualJournalLineDraft[]>([
    createEmptyLineDraft(1),
    createEmptyLineDraft(2),
  ]);

  const linesByEntryId = useMemo(() => {
    const map = new Map<string, JournalLine[]>();
    for (const line of bundle?.journalLines ?? []) {
      const existing = map.get(line.journal_entry_id);
      if (existing) {
        existing.push(line);
      } else {
        map.set(line.journal_entry_id, [line]);
      }
    }
    return map;
  }, [bundle?.journalLines]);

  const sortedJournalEntries = useMemo(() => {
    const list = (bundle?.journalEntries ?? []).slice().sort((a, b) => {
      if (a.entry_date !== b.entry_date) return (a.entry_date ?? '') > (b.entry_date ?? '') ? -1 : 1;
      return (b.created_at ?? '').localeCompare(a.created_at ?? '');
    });
    if (!journalSearch.trim()) return list;
    return list.filter((je) => {
      const entryLines = linesByEntryId.get(je.id) ?? [];
      const lineFields = entryLines.flatMap((line) => {
        const acc = accountMap.get(line.account_id);
        return [
          line.description,
          { value: acc?.code, weight: 1.3, isId: true },
          acc?.name,
        ];
      });
      return matchesSmartSearch(
        [
          { value: je.entry_no, weight: 1.5, isId: true },
          { value: je.description, weight: 1.35 },
          { value: je.reference, weight: 1.3, isId: true },
          je.source_type,
          ...lineFields,
        ],
        journalSearch
      );
    });
  }, [bundle?.journalEntries, journalSearch, linesByEntryId, accountMap]);

  const normalizedDraftLines: JournalLineInput[] = useMemo(
    () =>
      journalLinesDraft.map((line) => ({
        account_id: line.account_id,
        description: line.description.trim(),
        debit: parseSignedMoney(line.debit),
        credit: parseSignedMoney(line.credit),
      })),
    [journalLinesDraft]
  );

  const journalValidation = useMemo(
    () => validateJournalLines(normalizedDraftLines),
    [normalizedDraftLines]
  );

  const openAccountLedger = (accountId: string) => {
    setSelectedAccountId(accountId);
    handleSubTabChange('ledger');
  };

  const toggleExpandJournal = (id: string) => {
    setExpandedJournalIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleConfirmReverse = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reverseTarget) return;
    setReversingId(reverseTarget.id);
    try {
      const actor = user?.id || user?.name || 'system';
      const result = await reverseJournalEntry(
        tenantId,
        reverseTarget.id,
        actor,
        reverseReason.trim() || 'Correction reversal'
      );
      toast.success(`Entry reversed via contra-journal ${result.entry_no}.`);
      setReverseTarget(null);
      setReverseReason('Correction reversal');
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to reverse journal entry.');
    } finally {
      setReversingId(null);
    }
  };

  const updateDraftLine = (key: string, patch: Partial<ManualJournalLineDraft>) => {
    setJournalLinesDraft((prev) => prev.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  };

  const addDraftLine = () => {
    setJournalLinesDraft((prev) => [...prev, createEmptyLineDraft(prev.length + 1)]);
  };

  const removeDraftLine = (key: string) => {
    setJournalLinesDraft((prev) => (prev.length <= 2 ? prev : prev.filter((l) => l.key !== key)));
  };

  const handlePostManualJournal = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!journalValidation.valid) {
      toast.error(journalValidation.errors[0] || 'Journal entry is not balanced.');
      return;
    }
    if (!journalDesc.trim()) {
      toast.error('Journal description is required.');
      return;
    }
    setIsPostingJournal(true);
    try {
      const actor = user?.id || user?.name || 'system';
      const res = await postJournalEntry(tenantId, {
        entryDate: journalDate || todayIso(),
        sourceType: 'manual_journal',
        description: journalDesc.trim(),
        reference: journalRef.trim(),
        createdBy: actor,
        lines: normalizedDraftLines,
      });
      toast.success(`Posted double-entry journal ${res.entry_no}.`);
      setNewJournalOpen(false);
      setJournalDesc('');
      setJournalRef('');
      setJournalDate(todayIso());
      setJournalLinesDraft([createEmptyLineDraft(1), createEmptyLineDraft(2)]);
      await refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to post manual journal.');
    } finally {
      setIsPostingJournal(false);
    }
  };

  const balanceDiff = roundMoney(
    journalValidation.totalDebit - journalValidation.totalCredit
  );
  const imbalanceDiff = Math.abs(balanceDiff);
  const hasJournalTotals =
    journalValidation.totalDebit > 0 || journalValidation.totalCredit > 0;
  const canSubmitJournal =
    !isPostingJournal &&
    journalValidation.valid &&
    journalValidation.totalDebit > 0 &&
    Boolean(journalDesc.trim());

  const ledgerNetMovement = useMemo(() => {
    if (!accountLedger?.account) return 0;
    return roundMoney(
      parseSignedMoney(accountLedger.closingBalance) -
        parseSignedMoney(accountLedger.openingBalance)
    );
  }, [accountLedger]);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg sm:text-xl font-semibold tracking-tight flex items-center gap-2">
            <BookOpen className="h-5 w-5 text-primary shrink-0" />
            <span className="truncate">Accounts &amp; Ledger</span>
          </h2>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="min-h-[44px] md:min-h-[32px] shrink-0"
          onClick={() => void refresh()}
          disabled={isLoading}
        >
          <RefreshCw className={`h-4 w-4 mr-1.5 ${isLoading ? 'animate-spin' : ''}`} />
          Refresh
        </Button>
      </div>

      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs sm:text-sm text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200"
        >
          <div className="flex items-center gap-2 min-w-0">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span className="break-words">{error}</span>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="min-h-[44px] md:min-h-[32px] border-rose-300 dark:border-rose-700"
            onClick={() => void refresh()}
          >
            Retry
          </Button>
        </div>
      )}

      <Tabs
        value={currentSubTab}
        onValueChange={(val) => handleSubTabChange(val as GeneralLedgerSubTab)}
        className="w-full"
      >
        <TabsList className="grid w-full grid-cols-3 h-auto max-w-2xl p-1">
          <TabsTrigger value="coa" className="flex items-center justify-center gap-1.5 px-2 py-2 min-h-[44px] md:min-h-[36px] text-xs sm:text-sm">
            <Layers className="h-4 w-4 shrink-0" />
            <span className="truncate">Accounts</span>
          </TabsTrigger>
          <TabsTrigger value="ledger" className="flex items-center justify-center gap-1.5 px-2 py-2 min-h-[44px] md:min-h-[36px] text-xs sm:text-sm">
            <BookOpen className="h-4 w-4 shrink-0" />
            <span className="sm:hidden truncate">Ledger</span>
            <span className="hidden sm:inline truncate">Account Ledger</span>
          </TabsTrigger>
          <TabsTrigger value="journals" className="flex items-center justify-center gap-1.5 px-2 py-2 min-h-[44px] md:min-h-[36px] text-xs sm:text-sm">
            <FileText className="h-4 w-4 shrink-0" />
            <span className="sm:hidden truncate">Journals</span>
            <span className="hidden sm:inline truncate">Journal Entries</span>
          </TabsTrigger>
        </TabsList>

        {/* ================================================================ */}
        {/* TAB 1: CHART OF ACCOUNTS                                         */}
        {/* ================================================================ */}
        <TabsContent value="coa" className="space-y-4 mt-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SearchBar
              value={coaSearch}
              onChange={setCoaSearch}
              placeholder="Search code, account name, type..."
              ariaLabel="Search chart of accounts"
              accentColor="slate"
              clearOnEscape
              showResultCount
              resultCount={coaFilteredCount}
              totalCount={accounts.length}
              className="w-full sm:w-80"
            />
            <Button onClick={openCreateCoaModal} size="sm" className="min-h-[44px] md:min-h-[32px]">
              <Plus className="h-4 w-4 mr-1.5" />
              Add Account
            </Button>
          </div>

          {isLoading && accounts.length === 0 ? (
            <div className="space-y-3">
              {[1, 2, 3].map((i) => (
                <div
                  key={i}
                  className="h-28 rounded-xl border border-border bg-muted/40 animate-pulse"
                />
              ))}
            </div>
          ) : accounts.length === 0 ? (
            <Card>
              <CardContent className="py-10 px-4 text-center space-y-3">
                <Layers className="h-8 w-8 text-muted-foreground/60 mx-auto" />
                <div className="space-y-1">
                  <p className="text-sm font-semibold">No accounts yet</p>
                  <p className="text-xs text-muted-foreground">
                    Create your first account head to organize assets, liabilities, income, and expenses.
                  </p>
                </div>
                <Button onClick={openCreateCoaModal} size="sm" className="min-h-[44px] md:min-h-[34px]">
                  <Plus className="h-4 w-4 mr-1.5" />
                  Add Account
                </Button>
              </CardContent>
            </Card>
          ) : coaFilteredCount === 0 ? (
            <Card>
              <CardContent className="py-10 px-4 text-center space-y-3">
                <Layers className="h-8 w-8 text-muted-foreground/60 mx-auto" />
                <div className="space-y-1">
                  <p className="text-sm font-semibold">No accounts match &ldquo;{coaSearch}&rdquo;</p>
                  <p className="text-xs text-muted-foreground">
                    Try searching by account code, name, or type.
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    className="min-h-[44px] md:min-h-[34px]"
                    onClick={() => setCoaSearch('')}
                  >
                    Clear Search
                  </Button>
                  <Button onClick={openCreateCoaModal} size="sm" className="min-h-[44px] md:min-h-[34px]">
                    <Plus className="h-4 w-4 mr-1.5" />
                    Add Account
                  </Button>
                </div>
              </CardContent>
            </Card>
          ) : (
            <div className="space-y-4">
              {groupedAccounts
                .filter(({ items }) => items.length > 0)
                .map(({ type, items }) => {
                  const meta = ACCOUNT_TYPE_META[type];
                  const groupTotal = roundMoney(
                    items.reduce((sum, acc) => sum + parseSignedMoney(balanceByAccountId.get(acc.id) ?? 0), 0)
                  );
                  return (
                    <Card key={type}>
                      <CardHeader className="py-3 px-4 border-b bg-muted/30">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2 min-w-0">
                            <CardTitle className="text-sm font-semibold">{meta.label}</CardTitle>
                            <Badge variant="outline" className={meta.badgeClass}>
                              {items.length} {items.length === 1 ? 'account' : 'accounts'}
                            </Badge>
                          </div>
                          <span
                            className={`font-mono text-xs sm:text-sm font-semibold tabular-nums whitespace-nowrap ${
                              groupTotal < 0 ? 'text-rose-600 dark:text-rose-400' : 'text-foreground'
                            }`}
                          >
                            {formatMoney(groupTotal, currency)}
                          </span>
                        </div>
                      </CardHeader>
                      <CardContent className="p-0">
                        {/* Mobile Cards */}
                        <div className="md:hidden divide-y">
                          {items.map((acc) => {
                            const balance = parseSignedMoney(balanceByAccountId.get(acc.id) ?? 0);
                            return (
                              <div key={acc.id} className="p-3 space-y-2 text-xs">
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <button
                                      type="button"
                                      onClick={() => openAccountLedger(acc.id)}
                                      className="font-semibold text-left hover:text-primary transition-colors break-words"
                                    >
                                      <span className="font-mono text-muted-foreground mr-1.5">{acc.code}</span>
                                      {acc.name}
                                    </button>
                                    {acc.description && (
                                      <div className="text-[11px] text-muted-foreground mt-0.5 break-words">
                                        {acc.description}
                                      </div>
                                    )}
                                  </div>
                                  <span
                                    className={`font-mono font-bold tabular-nums whitespace-nowrap shrink-0 ${
                                      balance < 0 ? 'text-rose-600 dark:text-rose-400' : ''
                                    }`}
                                  >
                                    {formatMoney(balance, currency)}
                                  </span>
                                </div>
                                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <Badge variant="secondary" className="capitalize text-[10px]">
                                      {acc.normal_balance}
                                    </Badge>
                                    <Badge variant={acc.is_active ? 'default' : 'outline'} className="text-[10px]">
                                      {acc.is_active ? 'Active' : 'Inactive'}
                                    </Badge>
                                    {acc.is_system && (
                                      <Badge variant="outline" className="text-[10px] text-muted-foreground">
                                        System
                                      </Badge>
                                    )}
                                  </div>
                                  <div className="flex items-center gap-1.5">
                                    <Button
                                      variant="ghost"
                                      size="sm"
                                      className="min-h-[44px] px-2.5 text-xs"
                                      onClick={() => openAccountLedger(acc.id)}
                                    >
                                      Ledger
                                    </Button>
                                    <Button
                                      variant="outline"
                                      size="sm"
                                      className="min-h-[44px] px-3 text-xs"
                                      onClick={() => openEditCoaModal(acc)}
                                    >
                                      <Edit2 className="h-3.5 w-3.5 mr-1" /> Edit
                                    </Button>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>

                        <div className="hidden md:block overflow-x-auto overscroll-x-contain">
                          <Table>
                            <TableHeader>
                              <TableRow>
                                <TableHead className="w-24">Code</TableHead>
                                <TableHead>Account Head</TableHead>
                                <TableHead className="w-28">Normal</TableHead>
                                <TableHead className="w-32">Status</TableHead>
                                <TableHead className="text-right w-44">Current Balance</TableHead>
                                <TableHead className="text-right w-36">Actions</TableHead>
                              </TableRow>
                            </TableHeader>
                            <TableBody>
                              {items.map((acc) => {
                                const balance = parseSignedMoney(balanceByAccountId.get(acc.id) ?? 0);
                                return (
                                  <TableRow key={acc.id}>
                                    <TableCell className="font-mono text-xs font-semibold">
                                      {acc.code}
                                    </TableCell>
                                    <TableCell className="min-w-0">
                                      <button
                                        type="button"
                                        onClick={() => openAccountLedger(acc.id)}
                                        className="font-medium text-sm text-left hover:text-primary hover:underline transition-colors"
                                      >
                                        {acc.name}
                                      </button>
                                      {acc.description && (
                                        <div className="text-xs text-muted-foreground">
                                          {acc.description}
                                        </div>
                                      )}
                                    </TableCell>
                                    <TableCell>
                                      <Badge variant="secondary" className="capitalize text-xs">
                                        {acc.normal_balance}
                                      </Badge>
                                    </TableCell>
                                    <TableCell>
                                      <div className="flex flex-wrap items-center gap-1">
                                        <Badge
                                          variant={acc.is_active ? 'default' : 'outline'}
                                          className="text-xs"
                                        >
                                          {acc.is_active ? 'Active' : 'Inactive'}
                                        </Badge>
                                        {acc.is_system && (
                                          <Badge variant="outline" className="text-[10px] text-muted-foreground">
                                            System
                                          </Badge>
                                        )}
                                      </div>
                                    </TableCell>
                                    <TableCell
                                      className={`text-right font-mono text-sm font-medium tabular-nums whitespace-nowrap ${
                                        balance < 0 ? 'text-rose-600 dark:text-rose-400' : ''
                                      }`}
                                    >
                                      {formatMoney(balance, currency)}
                                    </TableCell>
                                    <TableCell className="text-right whitespace-nowrap">
                                      <div className="inline-flex items-center gap-1">
                                        <Button
                                          variant="ghost"
                                          size="sm"
                                          className="min-h-[32px] h-8 text-xs px-2"
                                          onClick={() => openAccountLedger(acc.id)}
                                          title="View Account Ledger"
                                        >
                                          Ledger
                                        </Button>
                                        <Button
                                          variant="ghost"
                                          size="sm"
                                          className="min-h-[32px] h-8 px-2"
                                          onClick={() => openEditCoaModal(acc)}
                                          title="Edit Account Head"
                                          aria-label={`Edit ${acc.name}`}
                                        >
                                          <Edit2 className="h-3.5 w-3.5" />
                                        </Button>
                                      </div>
                                    </TableCell>
                                  </TableRow>
                                );
                              })}
                            </TableBody>
                          </Table>
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}
            </div>
          )}
        </TabsContent>

        {/* ================================================================ */}
        {/* TAB 2: PER-HEAD GENERAL LEDGER                                   */}
        {/* ================================================================ */}
        <TabsContent value="ledger" className="space-y-4 mt-4">
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base">Filter Account Ledger</CardTitle>
            </CardHeader>
            <CardContent className="grid grid-cols-1 md:grid-cols-4 gap-3">
              <div className="md:col-span-2 space-y-2">
                <Label htmlFor="ledger-account-select">Account Head</Label>
                <SearchBar
                  value={ledgerAccountSearch}
                  onChange={setLedgerAccountSearch}
                  placeholder="Filter account head by code or name..."
                  ariaLabel="Filter account head"
                  accentColor="slate"
                  clearOnEscape
                  showResultCount
                  resultCount={filteredLedgerAccounts.length}
                  totalCount={accounts.length}
                />
                {(() => {
                  const activeInFiltered = filteredLedgerAccounts.some(
                    (a) => a.id === effectiveAccountId
                  );
                  const currentAcc = effectiveAccountId
                    ? accountMap.get(effectiveAccountId)
                    : undefined;
                  return (
                    <Select
                      value={activeInFiltered ? effectiveAccountId || undefined : undefined}
                      onValueChange={setSelectedAccountId}
                      disabled={accounts.length === 0}
                    >
                      <SelectTrigger id="ledger-account-select" className="min-h-[44px]">
                        <SelectValue
                          placeholder={
                            currentAcc
                              ? `${currentAcc.code} — ${currentAcc.name} (${currentAcc.account_type})`
                              : 'Select an account head...'
                          }
                        />
                      </SelectTrigger>
                      <SelectContent>
                        {filteredLedgerAccounts.length === 0 ? (
                          <div className="px-3 py-2 text-xs text-muted-foreground">
                            No account heads match &ldquo;{ledgerAccountSearch}&rdquo;.
                          </div>
                        ) : (
                          filteredLedgerAccounts.map((acc) => (
                            <SelectItem key={acc.id} value={acc.id}>
                              {acc.code} — {acc.name} ({acc.account_type})
                            </SelectItem>
                          ))
                        )}
                      </SelectContent>
                    </Select>
                  );
                })()}
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ledger-from">From Date</Label>
                <Input
                  id="ledger-from"
                  type="date"
                  value={ledgerFromDate}
                  onChange={(e) => setLedgerFromDate(e.target.value)}
                  className="min-h-[44px] md:min-h-[36px]"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="ledger-to">To Date</Label>
                <Input
                  id="ledger-to"
                  type="date"
                  value={ledgerToDate}
                  onChange={(e) => setLedgerToDate(e.target.value)}
                  className="min-h-[44px] md:min-h-[36px]"
                />
              </div>
            </CardContent>
          </Card>

          {!accountLedger?.account && (
            <Card>
              <CardContent className="py-10 px-4 text-center space-y-3">
                <BookOpen className="h-8 w-8 text-muted-foreground/60 mx-auto" />
                <p className="text-sm text-muted-foreground">
                  No account heads available yet.
                </p>
                <Button onClick={openCreateCoaModal} size="sm" className="min-h-[44px] md:min-h-[34px]">
                  <Plus className="h-4 w-4 mr-1.5" />
                  Add Account
                </Button>
              </CardContent>
            </Card>
          )}

          {accountLedger?.account && (
            <>
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
                <Card className="min-w-0">
                  <CardContent className="p-3 sm:p-5 pt-3 sm:pt-4 min-w-0">
                    <div className="text-xs text-muted-foreground">Opening Balance</div>
                    <div
                      className={`text-xs min-[380px]:text-sm sm:text-lg font-bold font-mono mt-1 tabular-nums break-words ${
                        accountLedger.openingBalance < 0 ? 'text-rose-600 dark:text-rose-400' : ''
                      }`}
                    >
                      {formatMoney(accountLedger.openingBalance, currency)}
                    </div>
                    <div className="text-xs text-muted-foreground mt-0.5 capitalize">
                      Normal: {accountLedger.account.normal_balance}
                    </div>
                  </CardContent>
                </Card>
                <Card className="min-w-0">
                  <CardContent className="p-3 sm:p-5 pt-3 sm:pt-4 min-w-0">
                    <div className="text-xs text-muted-foreground">Period Debits</div>
                    <div className="text-xs min-[380px]:text-sm sm:text-lg font-bold font-mono mt-1 text-sky-700 dark:text-sky-400 tabular-nums break-words">
                      {formatMoney(accountLedger.totalDebit, currency)}
                    </div>
                    <div className="text-xs text-muted-foreground mt-0.5 tabular-nums">
                      {accountLedger.entries.length} {accountLedger.entries.length === 1 ? 'row' : 'rows'}
                    </div>
                  </CardContent>
                </Card>
                <Card className="min-w-0">
                  <CardContent className="p-3 sm:p-5 pt-3 sm:pt-4 min-w-0">
                    <div className="text-xs text-muted-foreground">Period Credits</div>
                    <div className="text-xs min-[380px]:text-sm sm:text-lg font-bold font-mono mt-1 text-emerald-700 dark:text-emerald-400 tabular-nums break-words">
                      {formatMoney(accountLedger.totalCredit, currency)}
                    </div>
                    <div className="text-xs text-muted-foreground mt-0.5 truncate">
                      {accountLedger.account.code} {accountLedger.account.name}
                    </div>
                  </CardContent>
                </Card>
                <Card className="min-w-0">
                  <CardContent className="p-3 sm:p-5 pt-3 sm:pt-4 min-w-0">
                    <div className="text-xs text-muted-foreground">Closing Balance</div>
                    <div
                      className={`text-xs min-[380px]:text-sm sm:text-lg font-bold font-mono mt-1 tabular-nums break-words ${
                        accountLedger.closingBalance < 0 ? 'text-rose-600 dark:text-rose-400' : ''
                      }`}
                    >
                      {formatMoney(accountLedger.closingBalance, currency)}
                    </div>
                    <div
                      className={`text-xs mt-0.5 font-mono tabular-nums truncate ${
                        ledgerNetMovement < 0
                          ? 'text-rose-600 dark:text-rose-400'
                          : ledgerNetMovement > 0
                            ? 'text-emerald-700 dark:text-emerald-400'
                            : 'text-muted-foreground'
                      }`}
                    >
                      Net: {ledgerNetMovement > 0 ? '+' : ''}
                      {formatMoney(ledgerNetMovement, currency)}
                    </div>
                  </CardContent>
                </Card>
              </div>

              <Card>
                <CardContent className="p-0">
                  {/* Mobile Cards */}
                  <div className="md:hidden divide-y text-xs">
                    <div className="p-3 bg-muted/30 flex items-center justify-between gap-2">
                      <span className="text-muted-foreground font-medium">
                        Opening ({ledgerFromDate || 'Inception'})
                      </span>
                      <span
                        className={`font-mono font-semibold tabular-nums whitespace-nowrap ${
                          accountLedger.openingBalance < 0 ? 'text-rose-600 dark:text-rose-400' : ''
                        }`}
                      >
                        {formatMoney(accountLedger.openingBalance, currency)}
                      </span>
                    </div>
                    {accountLedger.entries.length === 0 ? (
                      <div className="p-6 text-center text-muted-foreground space-y-3">
                        <p>No posted transactions for this account in the selected date range.</p>
                        <Button
                          onClick={() => setNewJournalOpen(true)}
                          size="sm"
                          variant="outline"
                          className="min-h-[44px]"
                        >
                          <Plus className="h-4 w-4 mr-1.5" />
                          New Journal Entry
                        </Button>
                      </div>
                    ) : (
                      accountLedger.entries.map((row, index) => (
                        <div key={`${row.entry_id}-${index}`} className="p-3 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono font-semibold">
                              {row.entry_no} &bull; {row.entry_date}
                            </span>
                            {row.status === 'reversed' && (
                              <Badge
                                variant="outline"
                                className="text-[10px] bg-rose-50 text-rose-700 border-rose-200 dark:text-rose-300 dark:bg-rose-950/40 dark:border-rose-800"
                              >
                                Reversed
                              </Badge>
                            )}
                          </div>
                          <div className="font-medium break-words">{row.description}</div>
                          <div className="grid grid-cols-1 min-[440px]:grid-cols-3 gap-1.5 min-[440px]:gap-2 pt-1 border-t border-border/50 text-[11px] tabular-nums">
                            <div className="flex items-center justify-between gap-2 min-[440px]:block">
                              <span className="text-muted-foreground min-[440px]:block">Debit</span>
                              <span className="font-mono">
                                {row.debit > 0 ? formatMoney(row.debit, currency) : '—'}
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-2 min-[440px]:block min-[440px]:text-center">
                              <span className="text-muted-foreground min-[440px]:block">Credit</span>
                              <span className="font-mono">
                                {row.credit > 0 ? formatMoney(row.credit, currency) : '—'}
                              </span>
                            </div>
                            <div className="flex items-center justify-between gap-2 min-[440px]:block min-[440px]:text-right">
                              <span className="text-muted-foreground min-[440px]:block">Balance</span>
                              <span
                                className={`font-mono font-semibold ${
                                  row.running_balance < 0 ? 'text-rose-600 dark:text-rose-400' : ''
                                }`}
                              >
                                {formatMoney(row.running_balance, currency)}
                              </span>
                            </div>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                  <div className="hidden md:block overflow-x-auto overscroll-x-contain">
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead className="w-28">Date</TableHead>
                        <TableHead className="w-28">Entry #</TableHead>
                        <TableHead>Description</TableHead>
                        <TableHead className="w-32">Source / Ref</TableHead>
                        <TableHead className="text-right w-32">Debit</TableHead>
                        <TableHead className="text-right w-32">Credit</TableHead>
                        <TableHead className="text-right w-36">Running Bal.</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      <TableRow className="bg-muted/30">
                        <TableCell colSpan={6} className="text-xs font-medium text-muted-foreground">
                          Opening Balance brought forward ({ledgerFromDate || 'Inception'})
                        </TableCell>
                        <TableCell
                          className={`text-right font-mono text-sm font-semibold tabular-nums whitespace-nowrap ${
                            accountLedger.openingBalance < 0 ? 'text-rose-600 dark:text-rose-400' : ''
                          }`}
                        >
                          {formatMoney(accountLedger.openingBalance, currency)}
                        </TableCell>
                      </TableRow>
                      {accountLedger.entries.length === 0 ? (
                        <TableRow>
                          <TableCell
                            colSpan={7}
                            className="text-center py-8 text-sm text-muted-foreground"
                          >
                            <div className="space-y-3">
                              <p>No posted transactions for this account in the selected date range.</p>
                              <Button
                                onClick={() => setNewJournalOpen(true)}
                                size="sm"
                                variant="outline"
                                className="min-h-[34px]"
                              >
                                <Plus className="h-4 w-4 mr-1.5" />
                                New Journal Entry
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                      ) : (
                        accountLedger.entries.map((row, index) => (
                          <TableRow key={`${row.entry_id}-${index}`}>
                            <TableCell className="text-xs font-mono whitespace-nowrap">{row.entry_date}</TableCell>
                            <TableCell className="text-xs font-mono font-medium whitespace-nowrap">
                              {row.entry_no}
                            </TableCell>
                            <TableCell className="text-sm">
                              <div>{row.description}</div>
                              {row.status === 'reversed' && (
                                <Badge
                                  variant="outline"
                                  className="mt-1 text-[10px] bg-rose-50 text-rose-700 border-rose-200 dark:text-rose-300 dark:bg-rose-950/40 dark:border-rose-800"
                                >
                                  Reversed
                                </Badge>
                              )}
                            </TableCell>
                            <TableCell className="text-xs text-muted-foreground">
                              <div className="capitalize">{(row.source_type ?? '').replace(/_/g, ' ')}</div>
                              {row.reference && <div>Ref: {row.reference}</div>}
                            </TableCell>
                            <TableCell className="text-right font-mono text-sm tabular-nums whitespace-nowrap">
                              {row.debit > 0 ? formatMoney(row.debit, currency) : '—'}
                            </TableCell>
                            <TableCell className="text-right font-mono text-sm tabular-nums whitespace-nowrap">
                              {row.credit > 0 ? formatMoney(row.credit, currency) : '—'}
                            </TableCell>
                            <TableCell
                              className={`text-right font-mono text-sm font-semibold tabular-nums whitespace-nowrap ${
                                row.running_balance < 0 ? 'text-rose-600 dark:text-rose-400' : ''
                              }`}
                            >
                              {formatMoney(row.running_balance, currency)}
                            </TableCell>
                          </TableRow>
                        ))
                      )}
                    </TableBody>
                  </Table>
                  </div>
                </CardContent>
              </Card>
            </>
          )}
        </TabsContent>

        {/* ================================================================ */}
        {/* TAB 3: DOUBLE-ENTRY JOURNAL ENTRIES                              */}
        {/* ================================================================ */}
        <TabsContent value="journals" className="space-y-4 mt-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <SearchBar
              value={journalSearch}
              onChange={setJournalSearch}
              placeholder="Search entry #, memo, ref, account..."
              ariaLabel="Search journal entries"
              accentColor="slate"
              clearOnEscape
              showResultCount
              resultCount={sortedJournalEntries.length}
              totalCount={(bundle?.journalEntries ?? []).length}
              className="w-full sm:w-80"
            />
            <Button onClick={() => setNewJournalOpen(true)} size="sm" className="min-h-[44px] md:min-h-[32px]">
              <Plus className="h-4 w-4 mr-1.5" />
              New Journal Entry
            </Button>
          </div>

          <Card>
            <CardContent className="p-0">
              {/* Mobile Cards */}
              <div className="md:hidden divide-y">
                {sortedJournalEntries.length === 0 ? (
                  <div className="p-8 text-center text-xs text-muted-foreground space-y-3">
                    <FileText className="h-7 w-7 text-muted-foreground/60 mx-auto" />
                    <p>
                      {journalSearch.trim()
                        ? `No journal entries match "${journalSearch}".`
                        : 'No journal entries recorded yet.'}
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                      {journalSearch.trim() && (
                        <Button
                          variant="outline"
                          size="sm"
                          className="min-h-[44px]"
                          onClick={() => setJournalSearch('')}
                        >
                          Clear Search
                        </Button>
                      )}
                      <Button onClick={() => setNewJournalOpen(true)} size="sm" className="min-h-[44px]">
                        <Plus className="h-4 w-4 mr-1.5" />
                        New Journal Entry
                      </Button>
                    </div>
                  </div>
                ) : (
                  sortedJournalEntries.map((je) => {
                    const entryLines = linesByEntryId.get(je.id) ?? [];
                    const totalAmount = roundMoney(
                      entryLines.reduce((sum, l) => sum + parseSignedMoney(l.debit), 0)
                    );
                    const isExpanded = Boolean(expandedJournalIds[je.id]);
                    return (
                      <div key={je.id} className="p-3 space-y-2 text-xs">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-mono font-semibold">
                              {je.entry_no} &bull; {je.entry_date}
                            </div>
                            <div className="font-medium text-sm mt-0.5 break-words">{je.description}</div>
                            <div className="text-[11px] text-muted-foreground capitalize">
                              {(je.source_type ?? '').replace(/_/g, ' ')}
                              {je.reference ? ` • Ref: ${je.reference}` : ''}
                            </div>
                          </div>
                          <div className="text-right shrink-0 space-y-1">
                            <div className="font-mono font-bold tabular-nums whitespace-nowrap">
                              {formatMoney(totalAmount, currency)}
                            </div>
                            <Badge
                              variant={je.status === 'posted' ? 'default' : 'outline'}
                              className={
                                je.status === 'posted'
                                  ? 'bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-500/20 dark:text-emerald-300 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-500/20'
                                  : je.status === 'reversed'
                                    ? 'bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-500/20 dark:text-rose-300 dark:border-rose-800'
                                    : ''
                              }
                            >
                              {je.status}
                            </Badge>
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2 pt-1">
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="min-h-[44px] text-xs"
                            onClick={() => toggleExpandJournal(je.id)}
                          >
                            {isExpanded ? (
                              <ChevronDown className="h-3.5 w-3.5 mr-1" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5 mr-1" />
                            )}
                            {isExpanded ? 'Hide Lines' : `Lines (${entryLines.length})`}
                          </Button>
                          {je.status === 'posted' && (
                            <Button
                              variant="outline"
                              size="sm"
                              className="min-h-[44px] text-xs"
                              disabled={reversingId === je.id}
                              onClick={() => {
                                setReverseTarget(je);
                                setReverseReason('Correction reversal');
                              }}
                            >
                              <RotateCcw className="h-3.5 w-3.5 mr-1" />
                              Reverse
                            </Button>
                          )}
                        </div>
                        {isExpanded && (
                          <div className="rounded-lg border bg-muted/20 p-2.5 space-y-1.5">
                            {entryLines.map((line) => {
                              const acc = accountMap.get(line.account_id);
                              return (
                                <div key={line.id} className="flex items-center justify-between gap-2 text-[11px] border-b last:border-b-0 pb-1 last:pb-0">
                                  <div className="min-w-0">
                                    <div className="font-medium truncate">
                                      {acc ? `${acc.code} — ${acc.name}` : line.account_id}
                                    </div>
                                    {line.description && (
                                      <div className="text-muted-foreground truncate">{line.description}</div>
                                    )}
                                  </div>
                                  <div className="font-mono text-right shrink-0 tabular-nums whitespace-nowrap">
                                    {line.debit > 0 ? (
                                      <span className="text-sky-700 dark:text-sky-400">Dr {formatMoney(line.debit, currency)}</span>
                                    ) : (
                                      <span className="text-emerald-700 dark:text-emerald-400">Cr {formatMoney(line.credit, currency)}</span>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>

              <div className="hidden md:block overflow-x-auto overscroll-x-contain">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="w-10" />
                    <TableHead className="w-32">Entry #</TableHead>
                    <TableHead className="w-28">Date</TableHead>
                    <TableHead>Description &amp; Source</TableHead>
                    <TableHead className="w-28">Status</TableHead>
                    <TableHead className="text-right w-36">Total Amount</TableHead>
                    <TableHead className="text-right w-32">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sortedJournalEntries.length === 0 ? (
                    <TableRow>
                      <TableCell
                        colSpan={7}
                        className="text-center py-10 text-sm text-muted-foreground"
                      >
                        <div className="space-y-3">
                          <FileText className="h-7 w-7 text-muted-foreground/60 mx-auto" />
                          <p>
                            {journalSearch.trim()
                              ? `No journal entries match "${journalSearch}".`
                              : 'No journal entries recorded yet.'}
                          </p>
                          <div className="flex flex-wrap items-center justify-center gap-2">
                            {journalSearch.trim() && (
                              <Button
                                variant="outline"
                                size="sm"
                                className="min-h-[34px]"
                                onClick={() => setJournalSearch('')}
                              >
                                Clear Search
                              </Button>
                            )}
                            <Button onClick={() => setNewJournalOpen(true)} size="sm" className="min-h-[34px]">
                              <Plus className="h-4 w-4 mr-1.5" />
                              New Journal Entry
                            </Button>
                          </div>
                        </div>
                      </TableCell>
                    </TableRow>
                  ) : (
                    sortedJournalEntries.map((je) => {
                      const entryLines = linesByEntryId.get(je.id) ?? [];
                      const totalAmount = roundMoney(
                        entryLines.reduce((sum, l) => sum + parseSignedMoney(l.debit), 0)
                      );
                      const isExpanded = Boolean(expandedJournalIds[je.id]);

                      return (
                        <React.Fragment key={je.id}>
                          <TableRow
                            className="cursor-pointer hover:bg-muted/40"
                            onClick={() => toggleExpandJournal(je.id)}
                          >
                            <TableCell>
                              {isExpanded ? (
                                <ChevronDown className="h-4 w-4 text-muted-foreground" />
                              ) : (
                                <ChevronRight className="h-4 w-4 text-muted-foreground" />
                              )}
                            </TableCell>
                            <TableCell className="font-mono text-xs font-semibold">
                              {je.entry_no}
                            </TableCell>
                            <TableCell className="font-mono text-xs">{je.entry_date}</TableCell>
                            <TableCell>
                              <div className="font-medium text-sm">{je.description}</div>
                              <div className="text-xs text-muted-foreground">
                                {(je.source_type ?? '').replace(/_/g, ' ')}
                                {je.reference ? ` • Ref: ${je.reference}` : ''}
                              </div>
                            </TableCell>
                            <TableCell>
                              <Badge
                                variant={je.status === 'posted' ? 'default' : 'outline'}
                                className={
                                  je.status === 'posted'
                                    ? 'bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-500/20 dark:text-emerald-300 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-500/20'
                                    : je.status === 'reversed'
                                      ? 'bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-500/20 dark:text-rose-300 dark:border-rose-800'
                                      : ''
                                }
                              >
                                {je.status}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-right font-mono text-sm font-medium tabular-nums whitespace-nowrap">
                              {formatMoney(totalAmount, currency)}
                            </TableCell>
                            <TableCell
                              className="text-right"
                              onClick={(e) => e.stopPropagation()}
                            >
                              {je.status === 'posted' && (
                                <Button
                                  variant="outline"
                                  size="sm"
                                  className="min-h-[44px] md:min-h-[32px] md:h-8"
                                  disabled={reversingId === je.id}
                                  onClick={() => {
                                    setReverseTarget(je);
                                    setReverseReason('Correction reversal');
                                  }}
                                >
                                  <RotateCcw className="h-3.5 w-3.5 mr-1" />
                                  Reverse
                                </Button>
                              )}
                            </TableCell>
                          </TableRow>
                          {isExpanded && (
                            <TableRow className="bg-muted/20 hover:bg-muted/20">
                              <TableCell colSpan={7} className="p-3 pl-3 sm:pl-8">
                                <div className="rounded-md border bg-background overflow-x-auto overscroll-x-contain">
                                  <Table>
                                    <TableHeader>
                                      <TableRow>
                                        <TableHead className="text-xs">Account Head</TableHead>
                                        <TableHead className="text-xs">Line Description</TableHead>
                                        <TableHead className="text-right text-xs w-32">
                                          Debit
                                        </TableHead>
                                        <TableHead className="text-right text-xs w-32">
                                          Credit
                                        </TableHead>
                                      </TableRow>
                                    </TableHeader>
                                    <TableBody>
                                      {entryLines.map((line) => {
                                        const acc = accountMap.get(line.account_id);
                                        return (
                                          <TableRow key={line.id}>
                                            <TableCell className="text-xs font-medium">
                                              {acc ? `${acc.code} — ${acc.name}` : line.account_id}
                                            </TableCell>
                                            <TableCell className="text-xs text-muted-foreground">
                                              {line.description || '—'}
                                            </TableCell>
                                            <TableCell className="text-right font-mono text-xs tabular-nums whitespace-nowrap">
                                              {line.debit > 0
                                                ? formatMoney(line.debit, currency)
                                                : '—'}
                                            </TableCell>
                                            <TableCell className="text-right font-mono text-xs tabular-nums whitespace-nowrap">
                                              {line.credit > 0
                                                ? formatMoney(line.credit, currency)
                                                : '—'}
                                            </TableCell>
                                          </TableRow>
                                        );
                                      })}
                                    </TableBody>
                                  </Table>
                                </div>
                              </TableCell>
                            </TableRow>
                          )}
                        </React.Fragment>
                      );
                    })
                  )}
                </TableBody>
              </Table>
              </div>
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>

      {/* ================================================================== */}
      {/* MODAL: ADD / EDIT ACCOUNT HEAD                                     */}
      {/* ================================================================== */}
      <Dialog open={coaModalOpen} onOpenChange={setCoaModalOpen}>
        <DialogContent aria-describedby={undefined} className="sm:max-w-md max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {coaForm.id ? 'Edit Account' : 'Add Account'}
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSaveCoa} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="coa-code">Account Code</Label>
                <Input
                  id="coa-code"
                  value={coaForm.code}
                  onChange={(e) => setCoaForm((p) => ({ ...p, code: e.target.value }))}
                  placeholder="e.g. 5900"
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="coa-type">Account Type</Label>
                <Select
                  value={coaForm.account_type}
                  onValueChange={(val) => {
                    const nextType = val as AccountType;
                    setCoaForm((p) => ({
                      ...p,
                      account_type: nextType,
                      normal_balance: p.id ? p.normal_balance : defaultNormalBalance(nextType),
                    }));
                  }}
                >
                  <SelectTrigger id="coa-type">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="asset">Asset</SelectItem>
                    <SelectItem value="liability">Liability</SelectItem>
                    <SelectItem value="equity">Equity</SelectItem>
                    <SelectItem value="income">Income</SelectItem>
                    <SelectItem value="expense">Expense</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="coa-name">Account Name</Label>
              <Input
                id="coa-name"
                value={coaForm.name}
                onChange={(e) => setCoaForm((p) => ({ ...p, name: e.target.value }))}
                placeholder="e.g. Science Lab Supplies"
                required
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="coa-normal">Normal Balance</Label>
                <Select
                  value={coaForm.normal_balance}
                  onValueChange={(val) =>
                    setCoaForm((p) => ({ ...p, normal_balance: val as NormalBalance }))
                  }
                >
                  <SelectTrigger id="coa-normal">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="debit">Debit</SelectItem>
                    <SelectItem value="credit">Credit</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="coa-status">Status</Label>
                <Select
                  value={coaForm.is_active ? 'active' : 'inactive'}
                  onValueChange={(val) =>
                    setCoaForm((p) => ({ ...p, is_active: val === 'active' }))
                  }
                >
                  <SelectTrigger id="coa-status">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="active">Active</SelectItem>
                    <SelectItem value="inactive">Inactive</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="coa-desc">Description</Label>
              <Input
                id="coa-desc"
                value={coaForm.description}
                onChange={(e) => setCoaForm((p) => ({ ...p, description: e.target.value }))}
                placeholder="Optional description..."
              />
            </div>

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setCoaModalOpen(false)}
                disabled={isSavingCoa}
              >
                Cancel
              </Button>
              <Button type="submit" disabled={isSavingCoa}>
                {isSavingCoa ? 'Saving...' : coaForm.id ? 'Update Account' : 'Create Account'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ================================================================== */}
      {/* MODAL: NEW MANUAL JOURNAL ENTRY                                    */}
      {/* ================================================================== */}
      <Dialog open={newJournalOpen} onOpenChange={setNewJournalOpen}>
        <DialogContent className="sm:max-w-3xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>New Journal Entry</DialogTitle>
            <DialogDescription>
              Add at least 2 lines where total debit equals total credit.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handlePostManualJournal} className="space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="je-date">Entry Date</Label>
                <Input
                  id="je-date"
                  type="date"
                  value={journalDate}
                  onChange={(e) => setJournalDate(e.target.value)}
                  required
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="je-ref">Reference</Label>
                <Input
                  id="je-ref"
                  value={journalRef}
                  onChange={(e) => setJournalRef(e.target.value)}
                  placeholder="Voucher / Memo #"
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="je-desc">Description</Label>
                <Input
                  id="je-desc"
                  value={journalDesc}
                  onChange={(e) => setJournalDesc(e.target.value)}
                  placeholder="Adjustment / Opening / Transfer..."
                  required
                />
              </div>
            </div>

            {/* Mobile stacked line cards */}
            <div className="md:hidden space-y-2.5">
              {journalLinesDraft.map((line, idx) => (
                <div key={line.key} className="rounded-lg border p-3 space-y-2.5 bg-muted/20">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-muted-foreground">
                      Line {idx + 1}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="min-h-[44px] min-w-[44px] px-2 text-muted-foreground hover:text-destructive"
                      disabled={journalLinesDraft.length <= 2}
                      onClick={() => removeDraftLine(line.key)}
                      aria-label={`Remove line ${idx + 1}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Account</Label>
                    <Select
                      value={line.account_id || undefined}
                      onValueChange={(val) => updateDraftLine(line.key, { account_id: val })}
                    >
                      <SelectTrigger className="min-h-[44px]">
                        <SelectValue placeholder="Select account..." />
                      </SelectTrigger>
                      <SelectContent>
                        {accounts
                          .filter((a) => a.is_active)
                          .map((acc) => (
                            <SelectItem key={acc.id} value={acc.id}>
                              {acc.code} — {acc.name}
                            </SelectItem>
                          ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-1">
                    <Label className="text-xs">Note</Label>
                    <Input
                      value={line.description}
                      onChange={(e) =>
                        updateDraftLine(line.key, { description: e.target.value })
                      }
                      placeholder="Optional note"
                      className="min-h-[44px]"
                    />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div className="space-y-1">
                      <Label className="text-xs">Debit</Label>
                      <Input
                        type="number"
                        min="0"
                        step="0.01"
                        className="text-right font-mono tabular-nums min-h-[44px]"
                        value={line.debit}
                        onChange={(e) =>
                          updateDraftLine(line.key, {
                            debit: e.target.value,
                            credit: parseSignedMoney(e.target.value) > 0 ? '' : line.credit,
                          })
                        }
                        placeholder="0.00"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label className="text-xs">Credit</Label>
                      <Input
                        type="number"
                        min="0"
                        step="0.01"
                        className="text-right font-mono tabular-nums min-h-[44px]"
                        value={line.credit}
                        onChange={(e) =>
                          updateDraftLine(line.key, {
                            credit: e.target.value,
                            debit: parseSignedMoney(e.target.value) > 0 ? '' : line.debit,
                          })
                        }
                        placeholder="0.00"
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {/* Desktop table */}
            <div className="hidden md:block rounded-md border overflow-x-auto overscroll-x-contain">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Account Head</TableHead>
                    <TableHead>Line Note</TableHead>
                    <TableHead className="w-32 text-right">Debit</TableHead>
                    <TableHead className="w-32 text-right">Credit</TableHead>
                    <TableHead className="w-12" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {journalLinesDraft.map((line, idx) => (
                    <TableRow key={line.key}>
                      <TableCell className="min-w-[220px]">
                        <Select
                          value={line.account_id || undefined}
                          onValueChange={(val) => updateDraftLine(line.key, { account_id: val })}
                        >
                          <SelectTrigger>
                            <SelectValue placeholder="Select account..." />
                          </SelectTrigger>
                          <SelectContent>
                            {accounts
                              .filter((a) => a.is_active)
                              .map((acc) => (
                                <SelectItem key={acc.id} value={acc.id}>
                                  {acc.code} — {acc.name}
                                </SelectItem>
                              ))}
                          </SelectContent>
                        </Select>
                      </TableCell>
                      <TableCell>
                        <Input
                          value={line.description}
                          onChange={(e) =>
                            updateDraftLine(line.key, { description: e.target.value })
                          }
                          placeholder="Optional note"
                        />
                      </TableCell>
                      <TableCell>
                        <Input
                          type="number"
                          min="0"
                          step="0.01"
                          className="text-right font-mono tabular-nums"
                          value={line.debit}
                          onChange={(e) =>
                            updateDraftLine(line.key, {
                              debit: e.target.value,
                              credit: parseSignedMoney(e.target.value) > 0 ? '' : line.credit,
                            })
                          }
                          placeholder="0.00"
                        />
                      </TableCell>
                      <TableCell>
                        <Input
                          type="number"
                          min="0"
                          step="0.01"
                          className="text-right font-mono tabular-nums"
                          value={line.credit}
                          onChange={(e) =>
                            updateDraftLine(line.key, {
                              credit: e.target.value,
                              debit: parseSignedMoney(e.target.value) > 0 ? '' : line.debit,
                            })
                          }
                          placeholder="0.00"
                        />
                      </TableCell>
                      <TableCell>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="min-h-[32px] min-w-[32px]"
                          disabled={journalLinesDraft.length <= 2}
                          onClick={() => removeDraftLine(line.key)}
                          title="Remove line"
                          aria-label={`Remove line ${idx + 1}`}
                        >
                          <Trash2 className="h-4 w-4 text-muted-foreground" />
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border bg-muted/30 p-3">
              <Button type="button" variant="outline" size="sm" className="min-h-[44px] md:min-h-[32px]" onClick={addDraftLine}>
                <Plus className="h-4 w-4 mr-1" />
                Add Line
              </Button>

              <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs sm:text-sm">
                <div>
                  <span className="text-muted-foreground mr-1.5">Total Debit:</span>
                  <span className="font-mono font-semibold tabular-nums">
                    {formatMoney(journalValidation.totalDebit, currency)}
                  </span>
                </div>
                <div>
                  <span className="text-muted-foreground mr-1.5">Total Credit:</span>
                  <span className="font-mono font-semibold tabular-nums">
                    {formatMoney(journalValidation.totalCredit, currency)}
                  </span>
                </div>
                <div>
                  <span className="text-muted-foreground mr-1.5">Diff:</span>
                  <span
                    className={`font-mono font-semibold tabular-nums ${
                      imbalanceDiff === 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-rose-600 dark:text-rose-400'
                    }`}
                  >
                    {balanceDiff > 0 ? '+' : ''}
                    {formatMoney(balanceDiff, currency)}
                  </span>
                </div>
                {journalValidation.valid ? (
                  <Badge className="bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-500/20 dark:text-emerald-300 dark:border-emerald-800 hover:bg-emerald-100 dark:hover:bg-emerald-500/20">
                    <CheckCircle2 className="h-3.5 w-3.5 mr-1" />
                    Balanced
                  </Badge>
                ) : (
                  <Badge variant="outline" className="bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-500/20 dark:text-rose-300 dark:border-rose-800">
                    <AlertTriangle className="h-3.5 w-3.5 mr-1 shrink-0" />
                    {imbalanceDiff > 0
                      ? balanceDiff > 0
                        ? `Add ${formatMoney(imbalanceDiff, currency)} Credit`
                        : `Add ${formatMoney(imbalanceDiff, currency)} Debit`
                      : hasJournalTotals
                        ? 'Fix line errors'
                        : 'Enter amounts > 0'}
                  </Badge>
                )}
              </div>
            </div>

            {!journalValidation.valid && journalValidation.errors.length > 0 && (
              <div className="text-xs text-rose-600 dark:text-rose-400 space-y-0.5">
                {journalValidation.errors.slice(0, 3).map((err, idx) => (
                  <div key={idx}>• {err}</div>
                ))}
              </div>
            )}

            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                className="min-h-[44px] md:min-h-[36px]"
                onClick={() => setNewJournalOpen(false)}
                disabled={isPostingJournal}
              >
                Cancel
              </Button>
              <Button
                type="submit"
                className="min-h-[44px] md:min-h-[36px]"
                disabled={!canSubmitJournal}
              >
                {isPostingJournal ? 'Posting...' : 'Post Journal Entry'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      {/* ================================================================== */}
      {/* MODAL: REVERSE JOURNAL ENTRY                                       */}
      {/* ================================================================== */}
      <Dialog open={Boolean(reverseTarget)} onOpenChange={(open) => !open && setReverseTarget(null)}>
        <DialogContent className="sm:max-w-md max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Reverse Journal Entry</DialogTitle>
            <DialogDescription>
              This will generate an equal and opposite contra-journal for{' '}
              <span className="font-mono font-semibold">{reverseTarget?.entry_no}</span>.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleConfirmReverse} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="reverse-reason">Reversal Reason</Label>
              <Input
                id="reverse-reason"
                value={reverseReason}
                onChange={(e) => setReverseReason(e.target.value)}
                placeholder="Reason for reversal..."
                required
              />
            </div>
            <DialogFooter>
              <Button
                type="button"
                variant="outline"
                onClick={() => setReverseTarget(null)}
                disabled={Boolean(reversingId)}
              >
                Cancel
              </Button>
              <Button type="submit" variant="destructive" disabled={Boolean(reversingId)}>
                {reversingId ? 'Reversing...' : 'Confirm Reversal'}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
};
