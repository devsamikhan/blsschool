import React, { useState } from 'react';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { updateUser } from '../../lib/api';
import { reactiveStore } from '../../lib/reactiveStore';
import { User as UserType } from '../../types';
import { Button } from '../../components/ui/button';
import { User, Lock, Save, Moon, Sun, ShieldCheck } from 'lucide-react';
import { toast } from 'sonner';
import { useTheme } from 'next-themes';
import { cn } from '../../lib/utils';

export function ProfileSettings() {
  const { user } = useAuth();
  const { theme, setTheme } = useTheme();
  const [activeTab, setActiveTab] = useState<'profile' | 'security' | 'preferences'>('profile');
  const isStudentReadOnly = user?.role === 'student';

  // Profile State
  const [profileName, setProfileName] = useState(user?.name || '');
  const [profileEmail, setProfileEmail] = useState(user?.email || '');
  const [profilePhone, setProfilePhone] = useState(user?.phone || '');
  const [profilePic, setProfilePic] = useState(user?.profilePic || '');
  const [isUpdatingProfile, setIsUpdatingProfile] = useState(false);

  // Password State
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [isUpdatingPassword, setIsUpdatingPassword] = useState(false);

  const handleProfileUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || isStudentReadOnly) return;
    try {
      setIsUpdatingProfile(true);
      await updateUser(user.id, { 
        name: profileName.trim(), 
        email: profileEmail.trim(), 
        phone: profilePhone.trim(),
        profilePic: profilePic.trim() 
      });
      toast.success('Profile updated successfully.');
    } catch (error) {
      toast.error('Failed to update profile. Please try again.');
    } finally {
      setIsUpdatingProfile(false);
    }
  };

  const handlePasswordUpdate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;

    const trimmedCurrent = currentPassword.trim();
    const trimmedNew = newPassword.trim();
    const trimmedConfirm = confirmPassword.trim();

    if (!trimmedCurrent) {
      toast.error('Please enter your current password or PIN.');
      return;
    }
    if (trimmedNew !== trimmedConfirm) {
      toast.error('Passwords do not match. Please verify your new password.');
      return;
    }
    if (trimmedNew.length < 6) {
      toast.error('Password must be at least 6 characters long.');
      return;
    }

    const rawUsers = reactiveStore.getCollection<UserType>('users');
    const freshUser = rawUsers.find(
      (u) => u.id === user.id || (user.schoolId && u.schoolId === user.schoolId)
    );

    if (freshUser) {
      const storedPass = freshUser.password ? String(freshUser.password).trim() : '';
      const storedPin = freshUser.pin ? String(freshUser.pin).trim() : '';
      const hasStoredSecret = Boolean(storedPass || storedPin);

      if (hasStoredSecret) {
        const matchesPass = storedPass !== '' && trimmedCurrent === storedPass;
        const matchesPin = storedPin !== '' && trimmedCurrent === storedPin;
        if (!matchesPass && !matchesPin) {
          toast.error('Current password or PIN is incorrect.');
          return;
        }
      }
    } else if (user.schoolId === 'ADM001' && trimmedCurrent !== 'welcome123') {
      toast.error('Current password or PIN is incorrect.');
      return;
    }
    
    try {
      setIsUpdatingPassword(true);
      await updateUser(freshUser?.id || user.id, { password: trimmedNew });
      toast.success('Account password updated successfully.');
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (error) {
      toast.error('Failed to update password.');
    } finally {
      setIsUpdatingPassword(false);
    }
  };

  return (
    <div className="space-y-6 max-w-5xl mx-auto pb-16">
      {/* Clean Page Header Card */}
      <div className="bg-white dark:bg-slate-900 p-6 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            Account Settings
          </h1>
          <p className="text-slate-500 font-medium text-xs sm:text-sm mt-1">
            Manage your personal profile, security credentials, and interface preferences.
          </p>
        </div>

        {/* Quick Theme Switcher */}
        <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700">
          <button 
            type="button"
            onClick={() => setTheme('light')}
            className={cn(
              'px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all',
              theme === 'light'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
            )}
          >
            <Sun className="h-3.5 w-3.5 text-amber-500" /> Light
          </button>
          <button 
            type="button"
            onClick={() => setTheme('dark')}
            className={cn(
              'px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 transition-all',
              theme === 'dark'
                ? 'bg-slate-900 text-white shadow-xs'
                : 'text-slate-500 hover:text-slate-900 dark:hover:text-white'
            )}
          >
            <Moon className="h-3.5 w-3.5 text-indigo-400" /> Dark
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
        {/* Navigation Sidebar */}
        <div className="md:col-span-1 space-y-1">
          {[
            { id: 'profile', label: 'Profile Details', icon: User },
            { id: 'security', label: 'Security & Password', icon: Lock },
          ].map((tab) => (
            <button 
              key={tab.id}
              onClick={() => setActiveTab(tab.id as any)}
              className={cn(
                'w-full flex items-center gap-2.5 px-4 py-3 rounded-xl text-xs font-semibold transition-all text-left border',
                activeTab === tab.id 
                  ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 border-slate-200 dark:border-slate-800 shadow-xs' 
                  : 'text-slate-500 border-transparent hover:bg-slate-50 dark:hover:bg-slate-800/50 hover:text-slate-700'
              )}
            >
              <tab.icon className={cn('h-4 w-4', activeTab === tab.id ? 'text-indigo-600 dark:text-indigo-400' : 'text-slate-400')} /> 
              {tab.label}
            </button>
          ))}
        </div>

        {/* Content Area Card */}
        <div className="md:col-span-3">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-6 sm:p-8">
            {activeTab === 'profile' && (
              <form onSubmit={handleProfileUpdate} className="space-y-6">
                {/* User Summary Card */}
                <div className="flex items-center gap-4 border-b border-slate-100 dark:border-slate-800 pb-6">
                  <div className="h-16 w-16 rounded-2xl bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-400 flex items-center justify-center font-extrabold text-xl border border-indigo-100 dark:border-indigo-800 shadow-xs">
                    {profilePic ? (
                      <img src={profilePic} alt="Avatar" className="w-full h-full object-cover rounded-2xl" />
                    ) : (
                      user?.name?.charAt(0)?.toUpperCase() || 'U'
                    )}
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-slate-900 dark:text-white flex items-center gap-2">
                      {user?.name}
                      <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800">
                        {user?.role?.toUpperCase()}
                      </span>
                    </h3>
                    <p className="text-xs text-slate-400 mt-0.5">School ID: {user?.schoolId || '—'}</p>
                  </div>
                </div>

                {/* Form Fields */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div>
                    <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Full Name *
                    </label>
                    <input 
                      required
                      type="text"
                      value={profileName}
                      onChange={(e) => setProfileName(e.target.value)}
                      readOnly={user?.role === 'student'}
                      className={cn(
                        'w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500',
                        user?.role === 'student' && 'opacity-60 cursor-not-allowed bg-slate-100 dark:bg-slate-900'
                      )}
                    />
                  </div>

                  <div>
                    <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Email Address *
                    </label>
                    <input 
                      required
                      type="email"
                      value={profileEmail}
                      onChange={(e) => setProfileEmail(e.target.value)}
                      readOnly={user?.role === 'student'}
                      className={cn(
                        'w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500',
                        user?.role === 'student' && 'opacity-60 cursor-not-allowed bg-slate-100 dark:bg-slate-900'
                      )}
                    />
                  </div>

                  <div>
                    <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Phone Number
                    </label>
                    <input 
                      type="text"
                      placeholder="e.g. +92 300 1234567"
                      value={profilePhone}
                      onChange={(e) => setProfilePhone(e.target.value)}
                      readOnly={user?.role === 'student'}
                      className={cn(
                        'w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500',
                        user?.role === 'student' && 'opacity-60 cursor-not-allowed bg-slate-100 dark:bg-slate-900'
                      )}
                    />
                  </div>

                  <div>
                    <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Profile Picture URL
                    </label>
                    <input 
                      type="text"
                      placeholder="https://..."
                      value={profilePic}
                      onChange={(e) => setProfilePic(e.target.value)}
                      readOnly={isStudentReadOnly}
                      className={cn(
                        'w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500',
                        isStudentReadOnly && 'opacity-60 cursor-not-allowed bg-slate-100 dark:bg-slate-900'
                      )}
                    />
                  </div>
                </div>

                {!isStudentReadOnly ? (
                  <div className="pt-4 flex justify-end border-t border-slate-100 dark:border-slate-800">
                    <Button 
                      type="submit" 
                      disabled={isUpdatingProfile}
                      className="h-10 px-5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm flex items-center gap-2"
                    >
                      <Save className="h-4 w-4" />
                      {isUpdatingProfile ? 'Saving...' : 'Save Profile Changes'}
                    </Button>
                  </div>
                ) : (
                  <p className="text-xs text-slate-400 pt-2 border-t border-slate-100 dark:border-slate-800">
                    Student profile details are managed by school administration.
                  </p>
                )}
              </form>
            )}

            {activeTab === 'security' && (
              <form onSubmit={handlePasswordUpdate} className="space-y-6">
                <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 flex items-start gap-3">
                  <ShieldCheck className="h-5 w-5 text-indigo-600 dark:text-indigo-400 shrink-0 mt-0.5" />
                  <div>
                    <h4 className="text-xs font-bold text-slate-900 dark:text-white">Password Security</h4>
                    <p className="text-xs text-slate-500 mt-0.5">
                      Choose a secure password of at least 6 characters to protect your account.
                    </p>
                  </div>
                </div>

                <div className="space-y-4 max-w-md">
                  <div>
                    <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Current Password *
                    </label>
                    <input 
                      required
                      type="password"
                      placeholder="Enter current password"
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      className="w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>

                  <div>
                    <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                      New Password *
                    </label>
                    <input 
                      required
                      type="password"
                      minLength={6}
                      placeholder="Enter new password (min. 6 chars)"
                      value={newPassword}
                      onChange={(e) => setNewPassword(e.target.value)}
                      className="w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>

                  <div>
                    <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Confirm New Password *
                    </label>
                    <input 
                      required
                      type="password"
                      minLength={6}
                      placeholder="Re-enter new password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className="w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
                    />
                  </div>
                </div>

                <div className="pt-4 flex justify-end border-t border-slate-100 dark:border-slate-800">
                  <Button 
                    type="submit" 
                    disabled={isUpdatingPassword}
                    className="h-10 px-5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm flex items-center gap-2"
                  >
                    <Lock className="h-4 w-4" />
                    {isUpdatingPassword ? 'Updating...' : 'Update Password'}
                  </Button>
                </div>
              </form>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
