import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Package,
  Plus,
  Edit2,
  Trash2,
  MapPin,
  Tag,
  AlertTriangle,
  RefreshCw,
  Boxes,
  CheckCircle2,
  Wrench,
  Wallet,
  User as UserIcon,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { formatRs, roundMoney, sanitizeMoney, todayLocalYmd } from '@/lib/financeEngine';
import type { InventoryItem } from '@/types';
import {
  getAllInventory,
  createInventoryItem,
  updateInventoryItem,
  deleteInventoryItem,
} from '@/lib/api';
import { EVENTS, useEventListener } from '@/lib/events';
import { DataTable, Column } from '@/components/common/DataTable';
import { AppModal } from '@/components/common/AppModal';
import { Skeleton, TableSkeleton } from '@/components/ui/SkeletonLoader';

const LOW_STOCK_THRESHOLD = 5;

const CATEGORIES: { label: string; value: InventoryItem['category'] }[] = [
  { label: 'Furniture', value: 'furniture' },
  { label: 'IT / Electronics', value: 'electronics' },
  { label: 'Library & Books', value: 'books' },
  { label: 'Sports & Athletics', value: 'sports' },
  { label: 'Stationary & Supplies', value: 'stationary' },
  { label: 'Other Equipment', value: 'other' },
];

const CATEGORY_LABEL_MAP = new Map<string, string>(
  CATEGORIES.map((cat) => [cat.value, cat.label])
);

const STATUS_OPTIONS: { label: string; value: InventoryItem['status'] }[] = [
  { label: 'In Use', value: 'in-use' },
  { label: 'In Storage', value: 'stored' },
  { label: 'Needs Repair', value: 'repair' },
  { label: 'Retired', value: 'retired' },
];

const CONDITION_OPTIONS: { label: string; value: InventoryItem['condition'] }[] = [
  { label: 'New', value: 'new' },
  { label: 'Good', value: 'good' },
  { label: 'Fair', value: 'fair' },
  { label: 'Poor', value: 'poor' },
  { label: 'Broken / Damaged', value: 'broken' },
];

type StockFilterKey = 'all' | 'out_of_stock' | 'low_stock' | 'attention';

function getSafeQuantity(item: Pick<InventoryItem, 'quantity'>): number {
  const n = Number(item.quantity);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

function getSafeUnitCost(item: Pick<InventoryItem, 'cost'>): number {
  return roundMoney(sanitizeMoney(item.cost));
}

function getItemTotalValue(item: Pick<InventoryItem, 'quantity' | 'cost'>): number {
  return roundMoney(getSafeQuantity(item) * getSafeUnitCost(item));
}

function isAttentionItem(item: InventoryItem): boolean {
  return item.status === 'repair' || item.condition === 'broken' || item.condition === 'poor';
}

function getStatusBadgeClasses(status: InventoryItem['status']): string {
  switch (status) {
    case 'in-use':
      return 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800';
    case 'stored':
      return 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800';
    case 'repair':
      return 'bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800';
    case 'retired':
      return 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800';
    default:
      return 'bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';
  }
}

export interface InventoryDashboardProps {
  /** Render compact header tailored for embedding inside the ERP Hub. Defaults to true. */
  embedded?: boolean;
}

export function InventoryDashboard({ embedded = true }: InventoryDashboardProps = {}) {
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [stockFilter, setStockFilter] = useState<StockFilterKey>('all');

  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<InventoryItem | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Delete Confirmation Modal State
  const [deleteTarget, setDeleteTarget] = useState<InventoryItem | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // Form State
  const [formData, setFormData] = useState<Omit<InventoryItem, 'id'>>(() => {
    const today = todayLocalYmd();
    return {
      name: '',
      category: 'furniture',
      quantity: 1,
      condition: 'new',
      location: '',
      purchaseDate: today,
      cost: 0,
      lastChecked: today,
      status: 'in-use',
      assignedTo: '',
    };
  });
  const [quantityInput, setQuantityInput] = useState('1');
  const [costInput, setCostInput] = useState('0');

  const fetchData = useCallback(async (silent = false) => {
    try {
      if (!silent) {
        setIsLoading(true);
        setFetchError(null);
      } else {
        setIsRefreshing(true);
      }
      const data = await getAllInventory();
      setItems(Array.isArray(data) ? data : []);
      setFetchError(null);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to load asset registry.';
      console.error('[InventoryDashboard] Failed to load inventory:', err);
      if (!silent) {
        setFetchError(message);
        toast.error(message);
      } else {
        toast.warning('Could not refresh inventory list. Showing last loaded data.');
      }
    } finally {
      if (!silent) setIsLoading(false);
      setIsRefreshing(false);
    }
  }, []);

  const handleSilentRefresh = useCallback(() => {
    void fetchData(true);
  }, [fetchData]);

  useEffect(() => {
    void fetchData(false);
  }, [fetchData]);

  useEventListener(EVENTS.INVENTORY_CHANGE, handleSilentRefresh);

  const openModal = useCallback((item?: InventoryItem) => {
    const today = todayLocalYmd();
    if (item) {
      const safeQty = getSafeQuantity(item);
      const safeCost = getSafeUnitCost(item);
      setEditingItem(item);
      setFormData({
        name: item.name || '',
        category: item.category || 'furniture',
        quantity: safeQty,
        condition: item.condition || 'good',
        location: item.location || '',
        purchaseDate: item.purchaseDate || today,
        cost: safeCost,
        lastChecked: item.lastChecked || today,
        status: item.status || 'in-use',
        assignedTo: item.assignedTo || '',
      });
      setQuantityInput(String(safeQty));
      setCostInput(String(safeCost));
    } else {
      setEditingItem(null);
      setFormData({
        name: '',
        category: 'furniture',
        quantity: 1,
        condition: 'new',
        location: '',
        purchaseDate: today,
        cost: 0,
        lastChecked: today,
        status: 'in-use',
        assignedTo: '',
      });
      setQuantityInput('1');
      setCostInput('0');
    }
    setIsModalOpen(true);
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isSubmitting) return;

    const cleanName = formData.name.trim();
    const cleanLocation = formData.location.trim();
    const trimmedQty = quantityInput.trim();
    const trimmedCost = costInput.trim();
    const parsedQuantity = trimmedQty === '' ? NaN : Number(trimmedQty);
    const parsedCost = trimmedCost === '' ? 0 : Number(trimmedCost);

    if (!cleanName) {
      toast.error('Asset name is required.');
      return;
    }
    if (!cleanLocation) {
      toast.error('Physical location is required.');
      return;
    }
    if (!Number.isFinite(parsedQuantity) || !Number.isInteger(parsedQuantity) || parsedQuantity < 0) {
      toast.error('Quantity must be a whole number of 0 or greater.');
      return;
    }
    if (!Number.isFinite(parsedCost) || parsedCost < 0) {
      toast.error('Unit cost must be a valid amount of 0 or greater.');
      return;
    }

    const payload: Omit<InventoryItem, 'id'> = {
      ...formData,
      name: cleanName,
      location: cleanLocation,
      assignedTo: formData.assignedTo?.trim() || '',
      quantity: parsedQuantity,
      cost: roundMoney(sanitizeMoney(parsedCost)),
      lastChecked: todayLocalYmd(),
    };

    setIsSubmitting(true);
    try {
      if (editingItem) {
        await updateInventoryItem(editingItem.id, payload);
        toast.success('Asset record updated successfully.');
      } else {
        await createInventoryItem(payload);
        toast.success('New asset registered successfully.');
      }
      setIsModalOpen(false);
      void fetchData(true);
    } catch (err) {
      console.error('[InventoryDashboard] Save failed:', err);
      toast.error(err instanceof Error ? err.message : 'Failed to save asset record.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget || isDeleting) return;
    try {
      setIsDeleting(true);
      await deleteInventoryItem(deleteTarget.id);
      toast.success(`"${deleteTarget.name}" removed from registry.`);
      setDeleteTarget(null);
      void fetchData(true);
    } catch (err) {
      console.error('[InventoryDashboard] Delete failed:', err);
      toast.error(err instanceof Error ? err.message : 'Failed to remove asset.');
    } finally {
      setIsDeleting(false);
    }
  };

  // Metrics & Stock Alert Counts
  const metrics = useMemo(() => {
    let totalValuation = 0;
    let totalQuantity = 0;
    let inUseCount = 0;
    let outOfStockCount = 0;
    let lowStockCount = 0;
    let attentionCount = 0;

    for (const item of items) {
      const qty = getSafeQuantity(item);
      totalQuantity += qty;
      totalValuation = roundMoney(totalValuation + getItemTotalValue(item));
      if (item.status === 'in-use') inUseCount += 1;
      if (item.status !== 'retired') {
        if (qty === 0) outOfStockCount += 1;
        else if (qty <= LOW_STOCK_THRESHOLD) lowStockCount += 1;
      }
      if (isAttentionItem(item)) attentionCount += 1;
    }

    return {
      itemCount: items.length,
      totalQuantity,
      inUseCount,
      totalValuation,
      outOfStockCount,
      lowStockCount,
      attentionCount,
    };
  }, [items]);

  const filteredItems = useMemo(() => {
    if (stockFilter === 'all') return items;
    if (stockFilter === 'out_of_stock') {
      return items.filter((item) => item.status !== 'retired' && getSafeQuantity(item) === 0);
    }
    if (stockFilter === 'low_stock') {
      return items.filter((item) => {
        if (item.status === 'retired') return false;
        const qty = getSafeQuantity(item);
        return qty > 0 && qty <= LOW_STOCK_THRESHOLD;
      });
    }
    return items.filter(isAttentionItem);
  }, [items, stockFilter]);

  const previewLineTotal = useMemo(() => {
    const qty = Number(quantityInput);
    const cost = Number(costInput);
    if (!Number.isFinite(qty) || qty < 0 || !Number.isFinite(cost) || cost < 0) return null;
    return roundMoney(Math.floor(qty) * sanitizeMoney(cost));
  }, [quantityInput, costInput]);

  const renderStockPill = (item: InventoryItem) => {
    if (item.status === 'retired') return null;
    const qty = getSafeQuantity(item);
    if (qty === 0) {
      return (
        <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800 whitespace-nowrap">
          Out of Stock
        </span>
      );
    }
    if (qty <= LOW_STOCK_THRESHOLD) {
      return (
        <span className="inline-flex items-center px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800 whitespace-nowrap">
          Low Stock
        </span>
      );
    }
    return null;
  };

  const columns: Column<InventoryItem>[] = [
    {
      header: 'Asset Name & ID',
      accessorKey: 'name',
      sortable: true,
      className: 'min-w-[190px]',
      cell: (item) => (
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-9 w-9 rounded-lg bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 flex items-center justify-center border border-indigo-100 dark:border-indigo-800 shrink-0">
            <Package className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="font-semibold text-slate-900 dark:text-white text-xs truncate">
              {item.name || 'Unnamed Asset'}
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono mt-0.5 flex items-center gap-2">
              <span>#{item.id?.substring(0, 8)?.toUpperCase() || 'NEW'}</span>
              {item.assignedTo && (
                <span className="font-sans text-slate-600 dark:text-slate-400 truncate max-w-[140px]">
                  &bull; {item.assignedTo}
                </span>
              )}
            </div>
          </div>
        </div>
      ),
    },
    {
      header: 'Category',
      accessorKey: 'category',
      sortable: true,
      className: 'min-w-[125px] whitespace-nowrap',
      cell: (item) => (
        <span className="inline-flex items-center px-2.5 py-1 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-xs font-semibold rounded-md border border-slate-200 dark:border-slate-700 whitespace-nowrap">
          <Tag className="h-3 w-3 mr-1.5 text-slate-500 dark:text-slate-400 shrink-0" />
          {CATEGORY_LABEL_MAP.get(item.category) || item.category || 'Other'}
        </span>
      ),
    },
    {
      header: 'Qty & Location',
      accessorKey: 'location',
      sortable: true,
      className: 'min-w-[160px]',
      cell: (item) => {
        const qty = getSafeQuantity(item);
        return (
          <div className="min-w-0 space-y-0.5">
            <div className="flex items-center gap-1.5 flex-wrap">
              <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 tabular-nums whitespace-nowrap">
                {qty.toLocaleString()} {qty === 1 ? 'unit' : 'units'}
              </span>
              {renderStockPill(item)}
            </div>
            <div className="text-[11px] text-slate-600 dark:text-slate-400 flex items-center gap-1 min-w-0">
              <MapPin className="h-3 w-3 shrink-0" />
              <span className="truncate">{item.location || 'Campus'}</span>
            </div>
          </div>
        );
      },
    },
    {
      header: 'Status & Condition',
      accessorKey: 'status',
      sortable: true,
      className: 'min-w-[130px] whitespace-nowrap',
      cell: (item) => (
        <div className="space-y-1">
          <span
            className={cn(
              'px-2 py-0.5 text-[10px] font-bold uppercase rounded-md border inline-block',
              getStatusBadgeClasses(item.status)
            )}
          >
            {item.status || 'in-use'}
          </span>
          <p className="text-[11px] text-slate-600 dark:text-slate-400 font-medium capitalize">
            {item.condition || 'good'}
          </p>
        </div>
      ),
    },
    {
      header: 'Unit Cost',
      accessorKey: 'cost',
      sortable: true,
      className: 'min-w-[105px] text-right whitespace-nowrap',
      cell: (item) => (
        <span className="font-medium text-xs text-slate-700 dark:text-slate-300 tabular-nums whitespace-nowrap">
          {formatRs(getSafeUnitCost(item))}
        </span>
      ),
    },
    {
      header: 'Total Value',
      className: 'min-w-[115px] text-right whitespace-nowrap',
      cell: (item) => (
        <span className="font-bold text-xs text-slate-900 dark:text-white tabular-nums whitespace-nowrap">
          {formatRs(getItemTotalValue(item))}
        </span>
      ),
    },
    {
      header: 'Actions',
      className: 'text-right whitespace-nowrap',
      cell: (item) => (
        <div className="flex items-center justify-end gap-1">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => openModal(item)}
            className="h-9 w-9 min-h-[36px] min-w-[36px] p-0 rounded-lg text-slate-500 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40"
            title="Edit Asset"
            aria-label={`Edit ${item.name}`}
          >
            <Edit2 className="h-4 w-4" />
          </Button>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setDeleteTarget(item)}
            className="h-9 w-9 min-h-[36px] min-w-[36px] p-0 rounded-lg text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
            title="Delete Asset"
            aria-label={`Delete ${item.name}`}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      ),
    },
  ];

  const renderMobileCard = (item: InventoryItem) => {
    const qty = getSafeQuantity(item);
    const unitCost = getSafeUnitCost(item);
    const lineTotal = getItemTotalValue(item);

    return (
      <div className="space-y-3 min-w-0">
        <div className="flex items-start justify-between gap-2.5 min-w-0">
          <div className="flex items-start gap-2.5 min-w-0">
            <div className="h-9 w-9 rounded-lg bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-300 flex items-center justify-center border border-indigo-100 dark:border-indigo-800 shrink-0 mt-0.5">
              <Package className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <p className="font-semibold text-sm text-slate-900 dark:text-white leading-snug break-words [overflow-wrap:anywhere]">
                {item.name || 'Unnamed Asset'}
              </p>
              <div className="flex flex-wrap items-center gap-1.5 mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                <span className="font-mono">#{item.id?.substring(0, 8)?.toUpperCase() || 'NEW'}</span>
                <span>&bull;</span>
                <span>{CATEGORY_LABEL_MAP.get(item.category) || item.category || 'Other'}</span>
              </div>
            </div>
          </div>
          <span
            className={cn(
              'px-2 py-0.5 text-[10px] font-bold uppercase rounded-md border shrink-0',
              getStatusBadgeClasses(item.status)
            )}
          >
            {item.status || 'in-use'}
          </span>
        </div>

        <div className="grid grid-cols-2 gap-2 text-xs rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-100 dark:border-slate-800 p-2.5 tabular-nums">
          <div className="min-w-0">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
              Quantity
            </span>
            <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
              <span className="font-bold text-slate-900 dark:text-white">
                {qty.toLocaleString()} {qty === 1 ? 'unit' : 'units'}
              </span>
              {renderStockPill(item)}
            </div>
          </div>
          <div className="min-w-0 text-right">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
              Total Value
            </span>
            <span className="font-bold text-emerald-700 dark:text-emerald-400 block mt-0.5">
              {formatRs(lineTotal)}
            </span>
          </div>
          <div className="min-w-0">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
              Unit Cost
            </span>
            <span className="font-medium text-slate-700 dark:text-slate-200 block mt-0.5">
              {formatRs(unitCost)}
            </span>
          </div>
          <div className="min-w-0 text-right">
            <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
              Condition
            </span>
            <span className="font-medium text-slate-700 dark:text-slate-200 capitalize block mt-0.5">
              {item.condition || 'good'}
            </span>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 dark:text-slate-400">
          <span className="inline-flex items-center gap-1 min-w-0 truncate">
            <MapPin className="h-3 w-3 shrink-0" />
            <span className="truncate">{item.location || 'Campus'}</span>
          </span>
          {item.assignedTo && (
            <span className="inline-flex items-center gap-1 min-w-0 truncate">
              <UserIcon className="h-3 w-3 shrink-0" />
              <span className="truncate">{item.assignedTo}</span>
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 gap-2 pt-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => openModal(item)}
            className="min-h-[44px] rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
          >
            <Edit2 className="h-3.5 w-3.5 mr-1.5" /> Edit
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setDeleteTarget(item)}
            className="min-h-[44px] rounded-xl text-xs font-semibold border-rose-200 text-rose-700 hover:bg-rose-50 dark:border-rose-900 dark:text-rose-300 dark:hover:bg-rose-950/40"
          >
            <Trash2 className="h-3.5 w-3.5 mr-1.5" /> Delete
          </Button>
        </div>
      </div>
    );
  };

  if (isLoading) {
    return (
      <div className={cn('space-y-4', !embedded && 'pb-10')}>
        <Skeleton className={cn('w-full rounded-2xl', embedded ? 'h-16' : 'h-24')} />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-20 rounded-2xl" />
          ))}
        </div>
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-6">
          <TableSkeleton />
        </div>
      </div>
    );
  }

  const hasAlerts =
    metrics.outOfStockCount > 0 || metrics.lowStockCount > 0 || metrics.attentionCount > 0;

  return (
    <div className={cn('space-y-4', !embedded && 'pb-10')}>
      {/* Header: compact toolbar when embedded in ERP Hub, full card when standalone */}
      <div
        className={cn(
          'flex flex-col sm:flex-row justify-between items-start sm:items-center gap-3',
          embedded
            ? 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl px-4 py-3.5 shadow-sm'
            : 'bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm'
        )}
      >
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-10 w-10 rounded-xl bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-100 dark:border-indigo-900 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
            <Boxes className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            {embedded ? (
              <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white tracking-tight truncate">
                Asset &amp; Inventory Registry
              </h2>
            ) : (
              <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
                Inventory
              </h1>
            )}
            <p className="text-xs text-slate-600 dark:text-slate-400 mt-0.5">
              Track campus assets, stock quantities, and replacement value.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto shrink-0">
          <Button
            type="button"
            variant="outline"
            onClick={() => void fetchData(true)}
            disabled={isRefreshing}
            className="min-h-[44px] sm:min-h-[38px] sm:h-9 px-3 rounded-xl text-xs font-semibold border-slate-200 dark:border-slate-700"
            aria-label="Refresh inventory"
          >
            <RefreshCw className={cn('h-3.5 w-3.5', isRefreshing && 'animate-spin')} />
            <span className="sm:hidden ml-1.5">Refresh</span>
          </Button>
          <Button
            type="button"
            onClick={() => openModal()}
            className="flex-1 sm:flex-initial min-h-[44px] sm:min-h-[38px] sm:h-9 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm flex items-center justify-center gap-1.5"
          >
            <Plus className="h-4 w-4 shrink-0" /> Add Asset
          </Button>
        </div>
      </div>

      {/* Load Failure Banner */}
      {fetchError && (
        <div className="p-3.5 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-rose-800 dark:text-rose-200">
          <div className="flex items-start gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
            <span>
              <strong>Could not load inventory:</strong> {fetchError}
            </span>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void fetchData(false)}
            className="min-h-[44px] sm:min-h-[32px] border-rose-300 dark:border-rose-700 text-rose-800 dark:text-rose-200 hover:bg-rose-100 dark:hover:bg-rose-900/40 shrink-0"
          >
            <RefreshCw className="h-3.5 w-3.5 mr-1.5" /> Retry
          </Button>
        </div>
      )}

      {/* Metrics Summary Row (2x2 on 360px mobile, 4-col on desktop) */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 tabular-nums">
        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider">
              Items
            </p>
            <Package className="h-4 w-4 text-slate-400 dark:text-slate-500 shrink-0" />
          </div>
          <h3 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white mt-1">
            {metrics.itemCount.toLocaleString()}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            Distinct asset entries
          </p>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider">
              Total Units
            </p>
            <Boxes className="h-4 w-4 text-indigo-500 shrink-0" />
          </div>
          <h3 className="text-xl sm:text-2xl font-bold text-indigo-600 dark:text-indigo-400 mt-1">
            {metrics.totalQuantity.toLocaleString()}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            {metrics.lowStockCount + metrics.outOfStockCount > 0
              ? `${metrics.outOfStockCount} out, ${metrics.lowStockCount} low (≤${LOW_STOCK_THRESHOLD})`
              : 'All stock healthy'}
          </p>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider">
              In Use
            </p>
            <CheckCircle2 className="h-4 w-4 text-emerald-500 shrink-0" />
          </div>
          <h3 className="text-xl sm:text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">
            {metrics.inUseCount.toLocaleString()}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            {metrics.attentionCount > 0 ? (
              <span className="text-amber-700 dark:text-amber-400 font-medium">
                {metrics.attentionCount} need repair/review
              </span>
            ) : (
              'Active deployment'
            )}
          </p>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 uppercase tracking-wider">
              Total Value
            </p>
            <Wallet className="h-4 w-4 text-slate-400 dark:text-slate-500 shrink-0" />
          </div>
          <h3 className="text-lg sm:text-2xl font-bold text-slate-900 dark:text-white mt-1 break-words">
            {formatRs(metrics.totalValuation)}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
            Unit cost &times; quantity
          </p>
        </div>
      </div>

      {/* Stock & Condition Alert Bar + Quick Filters */}
      {hasAlerts && (
        <div className="p-3 rounded-2xl bg-amber-50/80 dark:bg-amber-950/25 border border-amber-200/90 dark:border-amber-800/70 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-center gap-2 text-xs text-amber-900 dark:text-amber-200">
            <AlertTriangle className="h-4 w-4 text-amber-600 dark:text-amber-400 shrink-0" />
            <span className="font-semibold">Attention needed:</span>
            <span className="text-amber-800 dark:text-amber-300">
              {[
                metrics.outOfStockCount > 0 ? `${metrics.outOfStockCount} out of stock` : null,
                metrics.lowStockCount > 0
                  ? `${metrics.lowStockCount} low stock (≤${LOW_STOCK_THRESHOLD})`
                  : null,
                metrics.attentionCount > 0 ? `${metrics.attentionCount} repair / poor condition` : null,
              ]
                .filter(Boolean)
                .join(' • ')}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="Quick stock alerts filter">
            {(
              [
                { key: 'all', label: 'All', count: metrics.itemCount },
                { key: 'out_of_stock', label: 'Out of Stock', count: metrics.outOfStockCount },
                { key: 'low_stock', label: `Low (≤${LOW_STOCK_THRESHOLD})`, count: metrics.lowStockCount },
                { key: 'attention', label: 'Repair / Broken', count: metrics.attentionCount },
              ] as const
            )
              .filter((pill) => pill.key === 'all' || pill.count > 0)
              .map((pill) => {
                const active = stockFilter === pill.key;
                return (
                  <button
                    key={pill.key}
                    type="button"
                    onClick={() => setStockFilter(pill.key)}
                    className={cn(
                      'inline-flex items-center gap-1.5 px-2.5 py-1.5 min-h-[36px] sm:min-h-[30px] rounded-lg text-[11px] font-semibold border transition-colors whitespace-nowrap tabular-nums',
                      active
                        ? 'bg-slate-900 text-white border-slate-900 dark:bg-white dark:text-slate-900 dark:border-white'
                        : 'bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 border-amber-200 dark:border-amber-800 hover:bg-amber-100/70 dark:hover:bg-amber-900/30'
                    )}
                  >
                    {pill.key === 'attention' && <Wrench className="h-3 w-3 shrink-0" />}
                    <span>{pill.label}</span>
                    <span className={cn('opacity-75', active ? 'text-white dark:text-slate-900' : 'text-slate-500 dark:text-slate-400')}>
                      ({pill.count})
                    </span>
                  </button>
                );
              })}
          </div>
        </div>
      )}

      {/* Master Data Table */}
      <DataTable
        data={filteredItems}
        columns={columns}
        searchPlaceholder="Search asset name, location, assignee, ID..."
        searchKeys={['id', 'name', 'location', 'category', 'assignedTo']}
        exportFilename="school_inventory_registry"
        pageSize={10}
        mobileCardRender={renderMobileCard}
        filters={[
          {
            key: 'category',
            label: 'Category',
            options: CATEGORIES,
          },
          {
            key: 'status',
            label: 'Status',
            options: STATUS_OPTIONS,
          },
          {
            key: 'condition',
            label: 'Condition',
            options: CONDITION_OPTIONS,
          },
        ]}
        emptyState={
          <div className="py-6 flex flex-col items-center justify-center gap-3 text-center">
            <div className="h-12 w-12 rounded-2xl bg-slate-100 dark:bg-slate-800 text-slate-400 flex items-center justify-center">
              <Package className="h-6 w-6" />
            </div>
            <div className="space-y-1 max-w-sm">
              <p className="text-sm font-semibold text-slate-900 dark:text-white">
                {stockFilter !== 'all'
                  ? 'No assets match this alert filter'
                  : items.length === 0
                    ? 'No assets registered yet'
                    : 'No matching assets found'}
              </p>
              <p className="text-xs text-slate-600 dark:text-slate-400">
                {stockFilter !== 'all'
                  ? 'Switch back to view all registered campus assets.'
                  : 'Register furniture, IT equipment, books, or supplies to track campus value.'}
              </p>
            </div>
            {stockFilter !== 'all' ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => setStockFilter('all')}
                className="min-h-[40px] rounded-xl text-xs font-semibold"
              >
                Show All Assets
              </Button>
            ) : items.length === 0 ? (
              <Button
                type="button"
                size="sm"
                onClick={() => openModal()}
                className="min-h-[40px] rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold"
              >
                <Plus className="h-4 w-4 mr-1.5" /> Register First Asset
              </Button>
            ) : null}
          </div>
        }
      />

      {/* Add / Edit Asset Modal */}
      <AppModal
        isOpen={isModalOpen}
        onClose={() => !isSubmitting && setIsModalOpen(false)}
        title={editingItem ? 'Edit Asset Item' : 'Register New Asset Item'}
        subtitle="Enter asset details, stock quantity, unit cost, and storage location."
        maxWidth="lg"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Asset Name *
              </label>
              <input
                required
                type="text"
                placeholder="e.g. Student Wooden Desks Set (20 pcs)"
                value={formData.name || ''}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Category *
              </label>
              <select
                value={formData.category}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    category: e.target.value as InventoryItem['category'],
                  })
                }
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                {CATEGORIES.map((cat) => (
                  <option key={cat.value} value={cat.value}>
                    {cat.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Quantity (Units) *
              </label>
              <input
                required
                type="number"
                min="0"
                step="1"
                value={quantityInput}
                onChange={(e) => setQuantityInput(e.target.value)}
                placeholder="0"
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs text-slate-900 dark:text-white tabular-nums focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Physical Location *
              </label>
              <input
                required
                type="text"
                placeholder="e.g. Room 104, 1st Floor"
                value={formData.location || ''}
                onChange={(e) => setFormData({ ...formData, location: e.target.value })}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Unit Cost (PKR)
              </label>
              <input
                type="number"
                min="0"
                step="0.01"
                value={costInput}
                onChange={(e) => setCostInput(e.target.value)}
                placeholder="0"
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs text-slate-900 dark:text-white tabular-nums focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              {previewLineTotal !== null && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1 tabular-nums">
                  Total stock value: <strong className="text-slate-800 dark:text-slate-200">{formatRs(previewLineTotal)}</strong>
                </p>
              )}
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Physical Condition
              </label>
              <select
                value={formData.condition}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    condition: e.target.value as InventoryItem['condition'],
                  })
                }
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                {CONDITION_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Operating Status
              </label>
              <select
                value={formData.status}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    status: e.target.value as InventoryItem['status'],
                  })
                }
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-semibold text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                {STATUS_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Assigned To (Staff / Room)
              </label>
              <input
                type="text"
                placeholder="e.g. Science Lab / Sir Tariq"
                value={formData.assignedTo || ''}
                onChange={(e) => setFormData({ ...formData, assignedTo: e.target.value })}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Purchase Date
              </label>
              <input
                type="date"
                value={formData.purchaseDate || ''}
                onChange={(e) => setFormData({ ...formData, purchaseDate: e.target.value })}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
          </div>

          <div className="pt-4 flex flex-wrap justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              disabled={isSubmitting}
              onClick={() => setIsModalOpen(false)}
              className="min-h-[44px] h-11 px-4 rounded-xl text-xs font-semibold"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isSubmitting}
              className="min-h-[44px] h-11 px-5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm"
            >
              {isSubmitting ? 'Saving...' : editingItem ? 'Update Asset' : 'Register Asset'}
            </Button>
          </div>
        </form>
      </AppModal>

      {/* Delete Asset Confirmation Modal */}
      <AppModal
        isOpen={!!deleteTarget}
        onClose={() => !isDeleting && setDeleteTarget(null)}
        title="Delete Asset Item"
        subtitle="Confirm permanent removal from campus inventory"
        maxWidth="sm"
      >
        {deleteTarget && (
          <div className="space-y-4">
            <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 flex items-start gap-2.5 text-xs text-rose-800 dark:text-rose-200">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
              <p>
                Are you sure you want to permanently remove{' '}
                <span className="font-bold">{deleteTarget.name}</span>? This cannot be undone.
              </p>
            </div>
            <div className="text-xs text-slate-600 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/60 p-3 rounded-xl border border-slate-200 dark:border-slate-700 space-y-1.5 tabular-nums">
              <div className="flex justify-between gap-2">
                <span>Category:</span>
                <span className="font-bold text-slate-900 dark:text-white text-right break-words">
                  {CATEGORY_LABEL_MAP.get(deleteTarget.category) || deleteTarget.category}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span>Quantity:</span>
                <span className="font-bold text-slate-900 dark:text-white text-right">
                  {getSafeQuantity(deleteTarget).toLocaleString()}{' '}
                  {getSafeQuantity(deleteTarget) === 1 ? 'unit' : 'units'}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span>Total Value:</span>
                <span className="font-bold text-slate-900 dark:text-white text-right">
                  {formatRs(getItemTotalValue(deleteTarget))}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span>Location:</span>
                <span className="font-bold text-slate-900 dark:text-white text-right break-words">
                  {deleteTarget.location || 'Campus'}
                </span>
              </div>
            </div>
            <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <Button
                type="button"
                variant="outline"
                disabled={isDeleting}
                onClick={() => setDeleteTarget(null)}
                className="min-h-[44px] h-11 rounded-xl px-4 text-xs font-semibold"
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={isDeleting}
                onClick={confirmDelete}
                className="min-h-[44px] h-11 rounded-xl px-5 bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold"
              >
                {isDeleting ? 'Deleting...' : 'Delete Asset'}
              </Button>
            </div>
          </div>
        )}
      </AppModal>
    </div>
  );
}
