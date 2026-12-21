import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Package, Plus, Edit2, Trash2, MapPin, Tag, AlertTriangle
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { InventoryItem } from '@/types';
import { getAllInventory, createInventoryItem, updateInventoryItem, deleteInventoryItem } from '@/lib/api';
import { EVENTS, useEventListener } from '@/lib/events';
import { DataTable, Column } from '@/components/common/DataTable';
import { AppModal } from '@/components/common/AppModal';
import { Skeleton, TableSkeleton } from '@/components/ui/SkeletonLoader';

const CATEGORIES = [
  { label: 'Furniture', value: 'furniture' },
  { label: 'IT / Electronics', value: 'electronics' },
  { label: 'Library & Books', value: 'books' },
  { label: 'Sports & Athletics', value: 'sports' },
  { label: 'Stationary & Supplies', value: 'stationary' },
  { label: 'Other Equipment', value: 'other' },
];

export function InventoryDashboard() {
  const [items, setItems] = useState<InventoryItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState<InventoryItem | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Delete Confirmation Modal State
  const [deleteTarget, setDeleteTarget] = useState<InventoryItem | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // Form State
  const [formData, setFormData] = useState<Omit<InventoryItem, 'id'>>({
    name: '',
    category: 'furniture',
    quantity: 1,
    condition: 'new',
    location: '',
    purchaseDate: new Date().toISOString().split('T')[0],
    cost: 0,
    lastChecked: new Date().toISOString().split('T')[0],
    status: 'in-use',
    assignedTo: ''
  });
  const [quantityInput, setQuantityInput] = useState('1');
  const [costInput, setCostInput] = useState('0');

  const fetchData = useCallback(async (silent = false) => {
    try {
      if (!silent) setIsLoading(true);
      const data = await getAllInventory();
      setItems(Array.isArray(data) ? data : []);
    } catch {
      if (!silent) toast.error('Failed to load asset registry.');
    } finally {
      if (!silent) setIsLoading(false);
    }
  }, []);

  const handleSilentRefresh = useCallback(() => {
    void fetchData(true);
  }, [fetchData]);

  useEffect(() => {
    void fetchData(false);
  }, [fetchData]);

  useEventListener(EVENTS.INVENTORY_CHANGE, handleSilentRefresh);

  const openModal = (item?: InventoryItem) => {
    if (item) {
      setEditingItem(item);
      setFormData({
        name: item.name || '',
        category: item.category || 'furniture',
        quantity: item.quantity || 1,
        condition: item.condition || 'good',
        location: item.location || '',
        purchaseDate: item.purchaseDate || new Date().toISOString().split('T')[0],
        cost: item.cost || 0,
        lastChecked: item.lastChecked || new Date().toISOString().split('T')[0],
        status: item.status || 'in-use',
        assignedTo: item.assignedTo || ''
      });
      setQuantityInput(String(item.quantity ?? 1));
      setCostInput(String(item.cost ?? 0));
    } else {
      setEditingItem(null);
      setFormData({
        name: '',
        category: 'furniture',
        quantity: 1,
        condition: 'new',
        location: '',
        purchaseDate: new Date().toISOString().split('T')[0],
        cost: 0,
        lastChecked: new Date().toISOString().split('T')[0],
        status: 'in-use',
        assignedTo: ''
      });
      setQuantityInput('1');
      setCostInput('0');
    }
    setIsModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = formData.name.trim();
    const cleanLocation = formData.location.trim();
    const parsedQuantity = parseInt(quantityInput, 10);
    const parsedCost = parseFloat(costInput);

    if (!cleanName) {
      toast.error('Asset name is required.');
      return;
    }
    if (!cleanLocation) {
      toast.error('Physical location is required.');
      return;
    }
    if (Number.isNaN(parsedQuantity) || parsedQuantity < 1) {
      toast.error('Quantity must be at least 1 unit.');
      return;
    }

    const payload: Omit<InventoryItem, 'id'> = {
      ...formData,
      name: cleanName,
      location: cleanLocation,
      assignedTo: formData.assignedTo?.trim() || '',
      quantity: parsedQuantity,
      cost: Number.isNaN(parsedCost) ? 0 : Math.max(0, parsedCost),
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
      fetchData();
    } catch {
      toast.error('Failed to save asset record.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    try {
      setIsDeleting(true);
      await deleteInventoryItem(deleteTarget.id);
      toast.success('Asset removed from registry.');
      setDeleteTarget(null);
      fetchData();
    } catch {
      toast.error('Failed to remove asset.');
    } finally {
      setIsDeleting(false);
    }
  };

  // Metrics
  const totalValuation = useMemo(() => {
    return items.reduce((sum, item) => sum + (Number(item.cost) || 0) * (Number(item.quantity) || 1), 0);
  }, [items]);

  const totalQuantity = useMemo(() => {
    return items.reduce((sum, item) => sum + (Number(item.quantity) || 1), 0);
  }, [items]);

  const columns: Column<InventoryItem>[] = [
    {
      header: 'Asset Name & ID',
      accessorKey: 'name',
      sortable: true,
      className: 'min-w-[180px]',
      cell: (item) => (
        <div className="flex items-center gap-3">
          <div className="h-9 w-9 rounded-lg bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-400 flex items-center justify-center font-bold text-xs border border-indigo-100 dark:border-indigo-800 shrink-0">
            <Package className="h-4 w-4" />
          </div>
          <div className="min-w-0">
            <div className="font-semibold text-slate-900 dark:text-white text-xs truncate">{item.name || 'Unnamed Asset'}</div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 font-mono mt-0.5">ID: {item.id?.substring(0, 8)?.toUpperCase()}</div>
          </div>
        </div>
      ),
    },
    {
      header: 'Category',
      accessorKey: 'category',
      sortable: true,
      className: 'min-w-[120px] md:whitespace-nowrap',
      cell: (item) => (
        <span className="inline-flex items-center px-2.5 py-1 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-semibold rounded-md border border-slate-200 dark:border-slate-700 capitalize md:whitespace-nowrap max-w-full break-words">
          <Tag className="h-3 w-3 mr-1 text-slate-400 shrink-0" />
          {item.category || 'general'}
        </span>
      ),
    },
    {
      header: 'Qty & Location',
      accessorKey: 'location',
      sortable: true,
      className: 'min-w-[150px]',
      cell: (item) => (
        <div className="min-w-0">
          <div className="text-xs font-medium text-slate-800 dark:text-slate-200 md:whitespace-nowrap">
            Qty: <span className="font-bold">{item.quantity || 1} units</span>
          </div>
          <div className="text-[11px] text-slate-500 dark:text-slate-400 flex items-center justify-end md:justify-start gap-1 mt-0.5 min-w-0">
            <MapPin className="h-3 w-3 shrink-0" /> <span className="truncate">{item.location || 'Campus'}</span>
          </div>
        </div>
      ),
    },
    {
      header: 'Condition / Status',
      accessorKey: 'status',
      sortable: true,
      className: 'min-w-[130px] md:whitespace-nowrap',
      cell: (item) => (
        <div className="space-y-1 flex flex-col items-end md:items-start">
          <span
            className={cn(
              'px-2 py-0.5 text-[10px] font-bold uppercase rounded-md border inline-block',
              item.status === 'in-use' && 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800',
              item.status === 'stored' && 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/40 dark:text-blue-300 dark:border-blue-800',
              item.status === 'repair' && 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800',
              item.status === 'retired' && 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800'
            )}
          >
            {item.status || 'in-use'}
          </span>
          <p className="text-[10px] text-slate-500 dark:text-slate-400 font-medium capitalize">
            Condition: {item.condition || 'good'}
          </p>
        </div>
      ),
    },
    {
      header: 'Unit Cost',
      accessorKey: 'cost',
      sortable: true,
      className: 'min-w-[100px] md:whitespace-nowrap',
      cell: (item) => (
        <span className="font-semibold text-xs text-slate-900 dark:text-white md:whitespace-nowrap">
          Rs {Number(item.cost || 0).toLocaleString()}
        </span>
      ),
    },
    {
      header: 'Actions',
      className: 'text-right md:whitespace-nowrap',
      cell: (item) => (
        <div className="flex items-center justify-end gap-1">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => openModal(item)}
            className="h-11 w-11 min-h-[44px] min-w-[44px] p-0 rounded-lg text-slate-500 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-400 hover:bg-slate-100 dark:hover:bg-slate-800"
            title="Edit Asset"
          >
            <Edit2 className="h-4 w-4" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setDeleteTarget(item)}
            className="h-11 w-11 min-h-[44px] min-w-[44px] p-0 rounded-lg text-slate-500 dark:text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40"
            title="Delete Asset"
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      ),
    },
  ];

  if (isLoading) {
    return (
      <div className="space-y-6 pb-12">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-24 rounded-2xl" />
          ))}
        </div>
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6">
          <TableSkeleton />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-12">
      {/* Clean Page Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            Asset &amp; Inventory Management
          </h1>
          <p className="text-slate-500 dark:text-slate-400 font-medium text-xs sm:text-sm mt-1">
            Track school assets, furniture, laboratory tools, and campus equipment.
          </p>
        </div>

        <Button
          onClick={() => openModal()}
          className="min-h-[44px] h-11 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm flex items-center justify-center gap-2 shrink-0 w-full sm:w-auto"
        >
          <Plus className="h-4 w-4 shrink-0" /> Add Asset Item
        </Button>
      </div>

      {/* Metrics Summary Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Registered Items</p>
          <h3 className="text-2xl font-bold text-slate-900 dark:text-white mt-1">{items.length}</h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">Distinct asset entries</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Total Quantity</p>
          <h3 className="text-2xl font-bold text-indigo-600 dark:text-indigo-400 mt-1">{totalQuantity}</h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">Physical units tracked</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">In-Use Assets</p>
          <h3 className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">
            {items.filter((i) => i.status === 'in-use').length}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">Active on campus</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 dark:text-slate-400 uppercase tracking-wider">Total Valuation</p>
          <h3 className="text-2xl font-bold text-slate-900 dark:text-white mt-1">Rs {totalValuation.toLocaleString()}</h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-1">Estimated asset worth</p>
        </div>
      </div>

      {/* Master Data Table */}
      <DataTable
        data={items}
        columns={columns}
        searchPlaceholder="Search by asset name, location, ID tag..."
        searchKeys={['id', 'name', 'location', 'category', 'assignedTo']}
        exportFilename="school_inventory_registry"
        pageSize={10}
        filters={[
          {
            key: 'category',
            label: 'Category',
            options: CATEGORIES,
          },
          {
            key: 'status',
            label: 'Status',
            options: [
              { label: 'In Use', value: 'in-use' },
              { label: 'In Storage', value: 'stored' },
              { label: 'Needs Repair', value: 'repair' },
              { label: 'Retired', value: 'retired' },
            ],
          },
        ]}
      />

      {/* Add / Edit Asset Modal */}
      <AppModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={editingItem ? 'Edit Asset Item' : 'Register New Asset Item'}
        subtitle="Fill in the asset parameters and storage location below."
        maxWidth="lg"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Asset Name *
              </label>
              <input
                required
                type="text"
                placeholder="e.g. Student Wooden Desks Set (20 pcs)"
                value={formData.name || ''}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Category *
              </label>
              <select
                value={formData.category}
                onChange={(e) => setFormData({ ...formData, category: e.target.value as any })}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              >
                {CATEGORIES.map((cat) => (
                  <option key={cat.value} value={cat.value}>
                    {cat.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Quantity (Units) *
              </label>
              <input
                required
                type="number"
                min="1"
                value={quantityInput}
                onChange={(e) => setQuantityInput(e.target.value)}
                placeholder="1"
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Physical Location *
              </label>
              <input
                required
                type="text"
                placeholder="e.g. Room 104, 1st Floor"
                value={formData.location || ''}
                onChange={(e) => setFormData({ ...formData, location: e.target.value })}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Unit Cost (Rs)
              </label>
              <input
                type="number"
                min="0"
                step="any"
                value={costInput}
                onChange={(e) => setCostInput(e.target.value)}
                placeholder="0"
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Physical Condition
              </label>
              <select
                value={formData.condition}
                onChange={(e) => setFormData({ ...formData, condition: e.target.value as any })}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              >
                <option value="new">New</option>
                <option value="good">Good</option>
                <option value="fair">Fair</option>
                <option value="poor">Poor</option>
                <option value="broken">Broken / Damaged</option>
              </select>
            </div>

            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Operating Status
              </label>
              <select
                value={formData.status}
                onChange={(e) => setFormData({ ...formData, status: e.target.value as any })}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              >
                <option value="in-use">In Use</option>
                <option value="stored">In Storage</option>
                <option value="repair">Needs Repair</option>
                <option value="retired">Retired / Disposed</option>
              </select>
            </div>

            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Assigned To (Staff / Room)
              </label>
              <input
                type="text"
                placeholder="e.g. Science Lab / Sir Tariq"
                value={formData.assignedTo || ''}
                onChange={(e) => setFormData({ ...formData, assignedTo: e.target.value })}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Purchase Date
              </label>
              <input
                type="date"
                value={formData.purchaseDate || ''}
                onChange={(e) => setFormData({ ...formData, purchaseDate: e.target.value })}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              />
            </div>
          </div>

          <div className="pt-4 flex flex-wrap justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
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
            <div className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800 flex items-start gap-2.5 text-xs text-rose-800 dark:text-rose-300">
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <p>
                Are you sure you want to delete asset <span className="font-bold">{deleteTarget.name}</span>?
              </p>
            </div>
            <div className="text-xs text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/60 p-3 rounded-xl border border-slate-200 dark:border-slate-700 space-y-1">
              <div className="flex justify-between gap-2">
                <span>Category:</span>
                <span className="font-bold capitalize text-slate-900 dark:text-white text-right break-words">{deleteTarget.category}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span>Quantity:</span>
                <span className="font-bold text-slate-900 dark:text-white text-right break-words">{deleteTarget.quantity || 1} units</span>
              </div>
              <div className="flex justify-between gap-2">
                <span>Location:</span>
                <span className="font-bold text-slate-900 dark:text-white text-right break-words">{deleteTarget.location || 'Campus'}</span>
              </div>
            </div>
            <div className="flex flex-wrap justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
              <Button type="button" variant="outline" disabled={isDeleting} onClick={() => setDeleteTarget(null)} className="min-h-[44px] h-11 rounded-xl px-4 text-xs font-semibold">
                Cancel
              </Button>
              <Button type="button" disabled={isDeleting} onClick={confirmDelete} className="min-h-[44px] h-11 rounded-xl px-5 bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold">
                {isDeleting ? 'Deleting...' : 'Delete Asset'}
              </Button>
            </div>
          </div>
        )}
      </AppModal>
    </div>
  );
}
