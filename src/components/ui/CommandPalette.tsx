import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { 
  Search, LayoutDashboard, Users, BookOpen, UserPlus, Upload, 
  Package, Settings, Calendar, 
  CreditCard, DollarSign, PieChart, 
  FileCheck, X 
} from 'lucide-react';
import { useAuth } from '../../contexts/AuthContext/AuthContext';

interface CommandItem {
  name: string;
  href: string;
  category: string;
  icon: any;
}

export const CommandPalette: React.FC<{ isOpen: boolean; onClose: () => void }> = ({ isOpen, onClose }) => {
  const [query, setQuery] = useState('');
  const navigate = useNavigate();
  const { user } = useAuth();

  const allItems: CommandItem[] = [
    // Admin
    { name: 'Admin Dashboard', href: '/admin/dashboard', category: 'Admin', icon: LayoutDashboard },
    { name: 'User Management', href: '/admin/users', category: 'Admin', icon: Users },
    { name: 'Class Allocation', href: '/admin/classes', category: 'Admin', icon: BookOpen },
    { name: 'Teacher Assignment', href: '/admin/teacher-assignment', category: 'Admin', icon: UserPlus },
    { name: 'Bulk Import/Export', href: '/admin/bulk', category: 'Admin', icon: Upload },
    { name: 'Inventory Registry', href: '/admin/inventory', category: 'Admin', icon: Package },
    { name: 'School & DB Settings', href: '/admin/settings', category: 'Admin', icon: Settings },

    // Teacher (Attendance & Class Diary)
    { name: 'Teacher Dashboard', href: '/teacher/dashboard', category: 'Teacher', icon: LayoutDashboard },
    { name: 'Mark Attendance', href: '/teacher/attendance', category: 'Teacher', icon: Calendar },
    { name: 'Class Diary', href: '/teacher/diary', category: 'Teacher', icon: BookOpen },

    // Principal
    { name: 'Principal Overview', href: '/principal/dashboard', category: 'Principal', icon: LayoutDashboard },
    { name: 'Attendance Monitor', href: '/principal/attendance', category: 'Principal', icon: Calendar },
    { name: 'Academic Classes', href: '/principal/classes', category: 'Principal', icon: BookOpen },
    { name: 'Faculty List', href: '/principal/teachers', category: 'Principal', icon: Users },
    { name: 'Academic Diaries', href: '/principal/diaries', category: 'Principal', icon: BookOpen },
    { name: 'School Reports', href: '/principal/reports', category: 'Principal', icon: PieChart },
    { name: 'Exam Performance', href: '/principal/exam-results', category: 'Principal', icon: FileCheck },

    // Accountant
    { name: 'Financial Dashboard', href: '/accountant/dashboard', category: 'Accountant', icon: LayoutDashboard },
    { name: 'Fee Voucher Collection', href: '/accountant/fees', category: 'Accountant', icon: CreditCard },
    { name: 'Expense Registry', href: '/accountant/expenses', category: 'Accountant', icon: DollarSign },
    { name: 'Revenue Reports', href: '/accountant/reports', category: 'Accountant', icon: PieChart },

    // Parent
    { name: 'Parent Dashboard', href: '/parent/dashboard', category: 'Parent', icon: LayoutDashboard },
    { name: 'Class Diary & Progress', href: '/parent/diary', category: 'Parent', icon: BookOpen },
    { name: 'Profile Settings', href: '/settings', category: 'General', icon: Settings },
  ];

  const userRole = user?.role || 'admin';
  const roleFiltered = allItems.filter(item => 
    item.category.toLowerCase() === userRole.toLowerCase() || item.category === 'General'
  );

  const searchResults = (query.trim() === '' ? roleFiltered : allItems).filter(item =>
    item.name.toLowerCase().includes(query.toLowerCase()) ||
    item.category.toLowerCase().includes(query.toLowerCase())
  );

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault();
        if (isOpen) onClose();
        else {
          // Open triggered by parent state
        }
      }
      if (e.key === 'Escape' && isOpen) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleSelect = (href: string) => {
    navigate(href);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center pt-20 bg-slate-950/70 backdrop-blur-sm animate-in fade-in duration-200">
      <div className="w-full max-w-2xl bg-slate-900 border border-slate-800 rounded-2xl shadow-2xl overflow-hidden text-slate-100">
        
        {/* Search Header */}
        <div className="p-4 border-b border-slate-800 flex items-center gap-3 bg-slate-900/90">
          <Search className="w-5 h-5 text-emerald-400" />
          <input
            type="text"
            placeholder="Type a command or search page... (Press Esc to exit)"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            autoFocus
            className="flex-1 bg-transparent text-slate-100 placeholder-slate-500 text-base focus:outline-none"
          />
          <span className="text-xs bg-slate-800 text-slate-400 px-2 py-1 rounded font-mono border border-slate-700">ESC</span>
          <button onClick={onClose} className="text-slate-400 hover:text-white p-1">
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Results List */}
        <div className="max-h-96 overflow-y-auto p-2 divide-y divide-slate-800/40">
          {searchResults.length > 0 ? (
            searchResults.map((item, idx) => {
              const Icon = item.icon;
              return (
                <div
                  key={idx}
                  onClick={() => handleSelect(item.href)}
                  className="flex items-center justify-between p-3 rounded-xl hover:bg-slate-800/80 cursor-pointer transition-colors group"
                >
                  <div className="flex items-center gap-3">
                    <div className="p-2 rounded-lg bg-slate-800 group-hover:bg-emerald-500/20 text-slate-400 group-hover:text-emerald-400 transition-colors">
                      <Icon className="w-5 h-5" />
                    </div>
                    <div>
                      <h4 className="text-sm font-medium text-slate-200 group-hover:text-white">{item.name}</h4>
                      <p className="text-xs text-slate-500">{item.href}</p>
                    </div>
                  </div>

                  <span className="text-[11px] font-medium bg-slate-800 text-slate-400 group-hover:bg-emerald-500/20 group-hover:text-emerald-300 px-2.5 py-1 rounded-full transition-colors">
                    {item.category}
                  </span>
                </div>
              );
            })
          ) : (
            <div className="p-8 text-center text-slate-500 text-sm">
              No matching pages or commands found for "{query}".
            </div>
          )}
        </div>

        {/* Footer info */}
        <div className="px-4 py-2.5 border-t border-slate-800 bg-slate-950/60 flex items-center justify-between text-xs text-slate-500 font-mono">
          <span>BLS School Navigation Palette</span>
          <span>Role: <strong className="text-emerald-400 capitalize">{userRole}</strong></span>
        </div>

      </div>
    </div>
  );
};
