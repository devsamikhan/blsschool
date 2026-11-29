import { useEffect, useState } from 'react';
import { Class, User } from '../../types';
import { getAllClasses, createClass, updateClass, deleteClass, getAllUsers, bulkPromoteClassWithRollover } from '../../lib/api';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { EVENTS, useEventListener } from '../../lib/events';
import { Button } from '../../components/ui/button';
import { AppModal } from '../../components/common/AppModal';
import { Search, Plus, Edit2, Trash2, Users, ArrowUpRight } from 'lucide-react';
import { toast } from 'sonner';

const CLASS_NAMES = ['PG', 'Nursery', 'KG', 'Prep', '1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th', '9th', '10th'];
const SECTIONS = ['A', 'B', 'C', 'D'];

export function ClassManagement() {
  const { user } = useAuth();
  const [classes, setClasses] = useState<Class[]>([]);
  const [users, setUsers] = useState<User[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [search, setSearch] = useState('');

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingClass, setEditingClass] = useState<Class | null>(null);

  // Bulk Class Promotion & Session Rollover State
  const [isPromoteOpen, setIsPromoteOpen] = useState(false);
  const [sourceClassId, setSourceClassId] = useState('');
  const [targetClassId, setTargetClassId] = useState('');
  const [applyAnnualCharges, setApplyAnnualCharges] = useState(false);
  const [annualChargeAmount, setAnnualChargeAmount] = useState('3000');
  const [isPromoting, setIsPromoting] = useState(false);

  const [formData, setFormData] = useState({
    name: '1st',
    section: 'A',
    maxStudents: 30,
    defaultMonthlyFee: 2500,
    defaultAdmissionFee: 3000,
    defaultAnnualCharges: 2000,
    defaultOtherCharges: 0,
    dueDayOfMonth: 8,
    defaultLateFine: 300,
  });

  const fetchData = async () => {
    setIsLoading(true);
    try {
      const [c, u] = await Promise.all([getAllClasses(), getAllUsers()]);
      setClasses(c);
      setUsers(u);
    } catch (error) {
      toast.error('Failed to load classes');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    fetchData();
  }, []);

  useEventListener(EVENTS.CLASS_CHANGE, fetchData);
  useEventListener(EVENTS.USER_CHANGE, fetchData); // since class detail view shows student assigned to the class

  const handleOpenModal = (cls?: Class) => {
    if (cls) {
      setEditingClass(cls);
      setFormData({
        name: cls.name,
        section: cls.section,
        maxStudents: cls.maxStudents,
        defaultMonthlyFee: cls.defaultMonthlyFee ?? 2500,
        defaultAdmissionFee: cls.defaultAdmissionFee ?? 3000,
        defaultAnnualCharges: cls.defaultAnnualCharges ?? 2000,
        defaultOtherCharges: cls.defaultOtherCharges ?? 0,
        dueDayOfMonth: cls.dueDayOfMonth ?? 8,
        defaultLateFine: cls.defaultLateFine ?? 300,
      });
    } else {
      setEditingClass(null);
      setFormData({
        name: '1st',
        section: 'A',
        maxStudents: 30,
        defaultMonthlyFee: 2500,
        defaultAdmissionFee: 3000,
        defaultAnnualCharges: 2000,
        defaultOtherCharges: 0,
        dueDayOfMonth: 8,
        defaultLateFine: 300,
      });
    }
    setIsModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingClass) {
        await updateClass(editingClass.id, formData);
        toast.success(`Class updated successfully.`);
      } else {
        const newClass = {
          ...formData,
          createdAt: new Date().toISOString()
        } as Omit<Class, 'id'>;
        await createClass(newClass);
        toast.success(`Class created successfully.`);
      }
      setIsModalOpen(false);
    } catch (error) {
      toast.error('Failed to save class');
    }
  };

  const handleDelete = async (cls: Class) => {
    const studentCount = users.filter(u => u.role === 'student' && u.classId === cls.id).length;
    if (studentCount > 0) {
      toast.error(`Cannot delete class because it has ${studentCount} students enrolled.`);
      return;
    }
    if (window.confirm('Are you sure you want to delete this class?')) {
      try {
        await deleteClass(cls.id);
        toast.success('Class deleted');
      } catch (error) {
        toast.error('Failed to delete class');
      }
    }
  };

  const filteredClasses = classes.filter(c => 
    c.name.toLowerCase().includes(search.toLowerCase()) || 
    c.section.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">Class Management</h1>
          <p className="text-slate-500 font-medium text-xs sm:text-sm mt-1">Manage school classes, capacities, and annual session promotions.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => setIsPromoteOpen(true)} className="flex items-center gap-2 rounded-xl h-11 px-4 border-emerald-200 text-emerald-700 dark:border-emerald-800 dark:text-emerald-300">
            <ArrowUpRight className="h-4 w-4" /> Bulk Promote &amp; Rollover
          </Button>
          <Button onClick={() => handleOpenModal()} className="flex items-center gap-2 rounded-xl h-11 px-6 shadow-lg shadow-blue-500/10">
            <Plus className="h-4 w-4" /> Add Class
          </Button>
        </div>
      </div>

      <div className="bg-white p-4 rounded-xl shadow-sm border border-gray-100 flex gap-4 mb-6 dark:bg-slate-900 dark:border-slate-800">
        <div className="relative flex-1 max-w-md group">
          <Search className="absolute left-4 top-1/2 -translate-y-1/2 h-5 w-5 text-gray-400 group-focus-within:text-blue-500 transition-colors" />
          <input
            type="text"
            placeholder="Search classes..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="form-input w-full pl-12"
          />
        </div>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center py-24">
          <div className="w-8 h-8 border-4 border-blue-500 border-t-transparent rounded-full animate-spin" />
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
          {filteredClasses.map((cls) => {
            const studentCount = users.filter(u => u.role === 'student' && u.classId === cls.id).length;
            const progressPercentage = Math.min(100, Math.round((studentCount / (cls.maxStudents || 30)) * 100));
            return (
              <div key={cls.id} className="bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden hover:shadow-md transition-shadow dark:bg-slate-900 dark:border-slate-800">
                <div className="p-6">
                  <div className="flex justify-between items-start mb-4">
                    <div>
                      <h3 className="text-xl font-bold text-gray-900 dark:text-white">{cls.name} <span className="lms-badge">{cls.section}</span></h3>
                      <p className="text-xs text-gray-500 mt-1 dark:text-slate-400">
                        Created: {cls.createdAt && !Number.isNaN(new Date(cls.createdAt).getTime()) ? new Date(cls.createdAt).toLocaleDateString() : '—'}
                      </p>
                    </div>
                    <div className="flex bg-gray-50 rounded-lg border border-gray-100 p-1 dark:bg-slate-800/50 dark:border-slate-800">
                      <button onClick={() => handleOpenModal(cls)} className="p-1.5 text-gray-500 hover:text-blue-600 hover:bg-white rounded dark:text-slate-400">
                        <Edit2 className="h-4 w-4" />
                      </button>
                      <button onClick={() => handleDelete(cls)} className="p-1.5 text-gray-500 hover:text-red-600 hover:bg-white rounded dark:text-slate-400">
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  <div className="space-y-3">
                    <div className="flex justify-between items-center text-sm">
                      <div className="flex items-center text-gray-600 dark:text-slate-300">
                        <Users className="h-4 w-4 mr-2" /> Students
                      </div>
                      <span className="font-medium">{studentCount} / {cls.maxStudents}</span>
                    </div>
                    
                    <div className="w-full bg-gray-100 rounded-full h-2">
                       <div 
                         className={`h-2 rounded-full ${progressPercentage >= 90 ? 'bg-red-500' : progressPercentage >= 75 ? 'bg-yellow-500' : 'bg-green-500'}`} 
                         style={{ width: `${progressPercentage}%` }}
                       ></div>
                    </div>

                    <div className="pt-2 border-t border-gray-100 dark:border-slate-800 flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400">
                      <span>Default Monthly:</span>
                      <span className="font-bold text-emerald-600 dark:text-emerald-400">
                        Rs {(cls.defaultMonthlyFee ?? 2500).toLocaleString()}
                      </span>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
          {filteredClasses.length === 0 && (
            <div className="col-span-full text-center py-12 text-gray-500 bg-white rounded-xl border border-dashed border-gray-300 dark:text-slate-400 dark:bg-slate-900">
              No classes found.
            </div>
          )}
        </div>
      )}

      {/* Executive Form Modal */}
      <AppModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={editingClass ? 'Edit Class Structure' : 'Add New Academic Class'}
        subtitle="Classroom Management"
        maxWidth="md"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="form-label">Class Name</label>
              <select required value={formData.name} onChange={e => setFormData({...formData, name: e.target.value})} className="form-select">
                {editingClass?.name && !CLASS_NAMES.includes(editingClass.name) && (
                  <option value={editingClass.name}>{editingClass.name}</option>
                )}
                {CLASS_NAMES.map(n => <option key={n} value={n}>{n}</option>)}
              </select>
            </div>
            <div>
              <label className="form-label">Academic Section</label>
              <select required value={formData.section} onChange={e => setFormData({...formData, section: e.target.value})} className="form-select">
                {SECTIONS.map(s => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
          </div>

          <div>
            <label className="form-label">Maximum Enrollment Capacity</label>
            <input required type="number" min="1" max="100" value={formData.maxStudents} onChange={e => setFormData({...formData, maxStudents: parseInt(e.target.value) || 30})} className="form-input" placeholder="e.g. 30" />
          </div>

          <div className="p-3.5 rounded-2xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200/80 dark:border-slate-700 space-y-3">
            <p className="text-[11px] font-bold uppercase tracking-wider text-indigo-600 dark:text-indigo-400">
              Class Fee Structure Template (Auto-fills Admissions &amp; Challans)
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 block mb-1">Monthly Tuition (Rs)</label>
                <input type="number" min="0" value={formData.defaultMonthlyFee} onChange={e => setFormData({...formData, defaultMonthlyFee: parseInt(e.target.value, 10) || 0})} className="form-input h-9 text-xs" />
              </div>
              <div>
                <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 block mb-1">Admission Fee (Rs)</label>
                <input type="number" min="0" value={formData.defaultAdmissionFee} onChange={e => setFormData({...formData, defaultAdmissionFee: parseInt(e.target.value, 10) || 0})} className="form-input h-9 text-xs" />
              </div>
              <div>
                <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 block mb-1">Annual Charges (Rs)</label>
                <input type="number" min="0" value={formData.defaultAnnualCharges} onChange={e => setFormData({...formData, defaultAnnualCharges: parseInt(e.target.value, 10) || 0})} className="form-input h-9 text-xs" />
              </div>
              <div>
                <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 block mb-1">Other Charges (Rs)</label>
                <input type="number" min="0" value={formData.defaultOtherCharges} onChange={e => setFormData({...formData, defaultOtherCharges: parseInt(e.target.value, 10) || 0})} className="form-input h-9 text-xs" />
              </div>
              <div>
                <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 block mb-1">Fee Due Day (1-28)</label>
                <input type="number" min="1" max="28" value={formData.dueDayOfMonth} onChange={e => setFormData({...formData, dueDayOfMonth: Math.min(28, Math.max(1, parseInt(e.target.value, 10) || 8))})} className="form-input h-9 text-xs" />
              </div>
              <div>
                <label className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 block mb-1">Late Fine After Day {formData.dueDayOfMonth}</label>
                <input type="number" min="0" value={formData.defaultLateFine} onChange={e => setFormData({...formData, defaultLateFine: parseInt(e.target.value, 10) || 0})} className="form-input h-9 text-xs" />
              </div>
            </div>
          </div>

          <div className="flex justify-end gap-3 pt-3 border-t border-slate-100 dark:border-slate-800">
            <Button type="button" variant="outline" onClick={() => setIsModalOpen(false)} className="rounded-xl h-10 px-5 font-semibold">Cancel</Button>
            <Button type="submit" className="rounded-xl h-10 px-6 bg-indigo-600 hover:bg-indigo-500 text-white font-bold shadow-lg shadow-indigo-600/20">Save Class</Button>
          </div>
        </form>
      </AppModal>

      {/* Bulk Class Promotion & Annual Session Rollover Modal */}
      <AppModal
        isOpen={isPromoteOpen}
        onClose={() => setIsPromoteOpen(false)}
        title="Bulk Class Promotion & Session Rollover"
        subtitle="Promote active students to next class"
        maxWidth="md"
      >
        <div className="space-y-4">
          <p className="text-xs text-slate-500">
            Promote all active students from one class to the next and optionally bill Annual Session Charges.
          </p>
          <div className="space-y-3">
            <div>
              <label className="form-label">From Current Class</label>
              <select value={sourceClassId} onChange={(e) => setSourceClassId(e.target.value)} className="form-select">
                <option value="">-- Select Source Class --</option>
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>{c.name} ({c.section})</option>
                ))}
              </select>
            </div>
            <div>
              <label className="form-label">Promote To Class</label>
              <select value={targetClassId} onChange={(e) => setTargetClassId(e.target.value)} className="form-select">
                <option value="">-- Select Target Class --</option>
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>{c.name} ({c.section})</option>
                ))}
              </select>
            </div>
            <label className="flex items-center gap-2 text-xs font-semibold cursor-pointer pt-1">
              <input type="checkbox" checked={applyAnnualCharges} onChange={(e) => setApplyAnnualCharges(e.target.checked)} />
              Apply Annual Session Charges Challan on Rollover
            </label>
            {applyAnnualCharges && (
              <div>
                <label className="form-label">Annual Charge Amount (Rs)</label>
                <input type="number" value={annualChargeAmount} onChange={(e) => setAnnualChargeAmount(e.target.value)} className="form-input" />
              </div>
            )}
          </div>
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100 dark:border-slate-800">
            <Button type="button" variant="outline" onClick={() => setIsPromoteOpen(false)} className="rounded-xl">Cancel</Button>
            <Button
              type="button"
              disabled={isPromoting}
              onClick={async () => {
                if (!sourceClassId || !targetClassId || sourceClassId === targetClassId) {
                  toast.error('Please select distinct source and target classes.');
                  return;
                }
                try {
                  setIsPromoting(true);
                  const count = await bulkPromoteClassWithRollover({
                    sourceClassId,
                    targetClassId,
                    applyAnnualCharges,
                    annualChargeAmount: Number(annualChargeAmount) || 0,
                    recordedBy: user?.name || 'Admin',
                  });
                  toast.success(`Promoted ${count} students successfully!`);
                  setIsPromoteOpen(false);
                  fetchData();
                } catch {
                  toast.error('Bulk promotion failed.');
                } finally {
                  setIsPromoting(false);
                }
              }}
              className="rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white"
            >
              {isPromoting ? 'Promoting...' : 'Confirm Promotion'}
            </Button>
          </div>
        </div>
      </AppModal>
    </div>
  );
}
