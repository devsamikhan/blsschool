import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { 
  Package, Plus, Edit2, Trash2, MapPin, 
  Tag, AlertTriangle, CheckCircle2, DollarSign, Archive
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import { cn } from '@/lib/utils';
import { InventoryItem } from '@/types';
import { getAllInventory, createInventoryItem, updateInventoryItem, deleteInventoryItem } from '@/lib/api';
import { EVENTS, useEventListener } from '@/lib/events';
import { DataTable, Column } from '@/components/common/DataTable';
import { AppModal } from '@/components/common/AppModal';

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

  const fetchData = useCallback(async () => {
    try {
      setIsLoading(true);
      const data = await getAllInventory();
      setItems(Array.isArray(data) ? data : []);
    } catch {
      toast.error('Failed to load asset registry.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEventListener(EVENTS.INVENTORY_CHANGE, fetchData);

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
    }
    setIsModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSubmitting(true);
    try {
      if (editingItem) {
        await updateInventoryItem(editingItem.id, formData);
        toast.success('Asset record updated successfully.');
      } else {
        await createInventoryItem(formData);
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

  const handleDelete = async (id: string, name: string) => {
    if (!confirm(`Are you sure you want to delete asset "${name}"?`)) return;
    try {
      await deleteInventoryItem(id);
      toast.success('Asset removed from registry.');
      fetchData();
    } catch {
      toast.error('Failed to remove asset.');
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
      cell: (item) => (
        <div className="flex items-center gap-3">
          <div className="h-8 w-8 rounded-lg bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-400 flex items-center justify-center font-bold text-xs border border-indigo-100 dark:border-indigo-800">
            <Package className="h-4 w-4" />
          </div>
          <div>
            <div className="font-semibold text-slate-900 dark:text-white text-xs">{item.name || 'Unnamed Asset'}</div>
            <div className="text-[11px] text-slate-400 font-mono mt-0.5">ID: {item.id?.substring(0, 8)?.toUpperCase()}</div>
          </div>
        </div>
      ),
    },
    {
      header: 'Category',
      accessorKey: 'category',
      sortable: true,
      cell: (item) => (
        <span className="inline-flex items-center px-2 py-0.5 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-xs font-semibold rounded-md border border-slate-200 dark:border-slate-700 capitalize">
          <Tag className="h-3 w-3 mr-1 text-slate-400" />
          {item.category || 'general'}
        </span>
      ),
    },
    {
      header: 'Qty & Location',
      accessorKey: 'location',
      sortable: true,
      cell: (item) => (
        <div>
          <div className="text-xs font-medium text-slate-800 dark:text-slate-200">
            Qty: <span className="font-bold">{item.quantity || 1} units</span>
          </div>
          <div className="text-[11px] text-slate-400 flex items-center gap-1 mt-0.5">
            <MapPin className="h-3 w-3" /> {item.location || 'Campus'}
          </div>
        </div>
      ),
    },
    {
      header: 'Condition / Status',
      accessorKey: 'status',
      sortable: true,
      cell: (item) => (
        <div className="space-y-1">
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
          <p className="text-[10px] text-slate-400 font-medium capitalize">
            Condition: {item.condition || 'good'}
          </p>
        </div>
      ),
    },
    {
      header: 'Unit Cost',
      accessorKey: 'cost',
      sortable: true,
      cell: (item) => (
        <span className="font-semibold text-xs text-slate-900 dark:text-white">
          Rs {Number(item.cost || 0).toLocaleString()}
        </span>
      ),
    },
    {
      header: 'Actions',
      className: 'text-right',
      cell: (item) => (
        <div className="flex items-center justify-end gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => openModal(item)}
            className="h-8 w-8 p-0 rounded-lg text-slate-500 hover:text-indigo-600 hover:bg-slate-100 dark:hover:bg-slate-800"
            title="Edit Asset"
          >
            <Edit2 className="h-3.5 w-3.5" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => handleDelete(item.id, item.name)}
            className="h-8 w-8 p-0 rounded-lg text-slate-500 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
            title="Delete Asset"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6 pb-12">
      {/* Clean Page Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            Asset & Inventory Management
          </h1>
          <p className="text-slate-500 font-medium text-xs sm:text-sm mt-1">
            Track school assets, furniture, laboratory tools, and campus equipment.
          </p>
        </div>

        <Button
          onClick={() => openModal()}
          className="h-10 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm flex items-center gap-2"
        >
          <Plus className="h-4 w-4" /> Add Asset Item
        </Button>
      </div>

      {/* Metrics Summary Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Registered Items</p>
          <h3 className="text-2xl font-bold text-slate-900 dark:text-white mt-1">{items.length}</h3>
          <p className="text-[11px] text-slate-400 mt-1">Distinct asset entries</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Total Quantity</p>
          <h3 className="text-2xl font-bold text-indigo-600 dark:text-indigo-400 mt-1">{totalQuantity}</h3>
          <p className="text-[11px] text-slate-400 mt-1">Physical units tracked</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">In-Use Assets</p>
          <h3 className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">
            {items.filter((i) => i.status === 'in-use').length}
          </h3>
          <p className="text-[11px] text-slate-400 mt-1">Active on campus</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Total Valuation</p>
          <h3 className="text-2xl font-bold text-slate-900 dark:text-white mt-1">Rs {totalValuation.toLocaleString()}</h3>
          <p className="text-[11px] text-slate-400 mt-1">Estimated asset worth</p>
        </div>
      </div>

      {/* Master Data Table */}
      <DataTable
        data={items}
        columns={columns}
        searchPlaceholder="Search by asset name, location, or tag..."
        searchKeys={['name', 'location', 'category', 'assignedTo']}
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
                className="w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Category *
              </label>
              <select
                value={formData.category}
                onChange={(e) => setFormData({ ...formData, category: e.target.value as any })}
                className="w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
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
                value={formData.quantity || 1}
                onChange={(e) => setFormData({ ...formData, quantity: parseInt(e.target.value) || 1 })}
                className="w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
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
                className="w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Unit Cost (Rs)
              </label>
              <input
                type="number"
                min="0"
                value={formData.cost || 0}
                onChange={(e) => setFormData({ ...formData, cost: parseFloat(e.target.value) || 0 })}
                className="w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Physical Condition
              </label>
              <select
                value={formData.condition}
                onChange={(e) => setFormData({ ...formData, condition: e.target.value as any })}
                className="w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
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
                className="w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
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
                className="w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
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
                className="w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              />
            </div>
          </div>

          <div className="pt-4 flex justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsModalOpen(false)}
              className="h-10 px-4 rounded-xl text-xs font-semibold"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isSubmitting}
              className="h-10 px-5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm"
            >
              {isSubmitting ? 'Saving...' : editingItem ? 'Update Asset' : 'Register Asset'}
            </Button>
          </div>
        </form>
      </AppModal>
    </div>
  );
}
