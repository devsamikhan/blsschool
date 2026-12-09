import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { Announcement, Class, UserRole } from '../../types';
import {
  getAllAnnouncements, createAnnouncement, updateAnnouncement, deleteAnnouncement, getAllClasses,
} from '../../lib/api';
import { EVENTS, useEventListener } from '../../lib/events';
import { Button } from '../../components/ui/button';
import {
  Megaphone, Plus, Trash2, Calendar, AlertTriangle,
  Users, Search, X, Edit2, Power, Newspaper,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { cn } from '../../lib/utils';
import { AppModal } from '@/components/common/AppModal';
import { Skeleton } from '@/components/ui/SkeletonLoader';
import { EmptyState } from '@/components/ui/EmptyState';

const TYPE_OPTIONS = [
  { label: 'General Notice', value: 'general', color: 'bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300 border-blue-200 dark:border-blue-800' },
  { label: 'Upcoming Event', value: 'event', color: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800' },
  { label: 'Examination Info', value: 'exam', color: 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 border-amber-200 dark:border-amber-800' },
  { label: 'Urgent Alert', value: 'urgent', color: 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 border-rose-200 dark:border-rose-800' },
];

export function PrincipalAnnouncements() {
  const { user } = useAuth();
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [classes, setClasses] = useState<Class[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [filterType, setFilterType] = useState('all');

  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingAnnouncement, setEditingAnnouncement] = useState<Announcement | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [type, setType] = useState<'general' | 'event' | 'exam' | 'urgent'>('general');
  const [targetRoles, setTargetRoles] = useState<string[]>(['all']);
  const [targetClasses, setTargetClasses] = useState<string[]>([]);
  const [expiresAtDate, setExpiresAtDate] = useState('');
  const [isActiveFlag, setIsActiveFlag] = useState(true);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; title: string } | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const fetchData = useCallback(async () => {
    setIsLoading(true);
    try {
      const [allAnnouncements, allClassRecords] = await Promise.all([
        getAllAnnouncements(),
        getAllClasses(),
      ]);
      setAnnouncements(
        allAnnouncements.sort(
          (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
        )
      );
      setClasses(allClassRecords);
    } catch (error) {
      toast.error('Failed to load announcements');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEventListener(EVENTS.ANNOUNCEMENT_CHANGE, fetchData);

  const defaultExpiryDate = () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

  const openCreateModal = () => {
    setEditingAnnouncement(null);
    setTitle('');
    setMessage('');
    setType('general');
    setTargetRoles(['all']);
    setTargetClasses([]);
    setExpiresAtDate(defaultExpiryDate());
    setIsActiveFlag(true);
    setIsModalOpen(true);
  };

  const openEditModal = (ann: Announcement) => {
    setEditingAnnouncement(ann);
    setTitle(ann.title);
    setMessage(ann.message);
    setType((ann.type === 'holiday' ? 'general' : ann.type) || 'general');
    const cleanRoles = (ann.targetRoles || ['all']).filter((r) => r !== 'student');
    setTargetRoles(cleanRoles.length > 0 ? cleanRoles : ['all']);
    setTargetClasses(ann.targetClasses || []);
    setExpiresAtDate(
      ann.expiresAt && !Number.isNaN(Date.parse(ann.expiresAt))
        ? new Date(ann.expiresAt).toISOString().slice(0, 10)
        : defaultExpiryDate()
    );
    setIsActiveFlag(ann.isActive !== false);
    setIsModalOpen(true);
  };

  const handleToggleActive = async (ann: Announcement) => {
    try {
      await updateAnnouncement(ann.id, { isActive: ann.isActive === false });
      toast.success(ann.isActive === false ? 'Announcement activated.' : 'Announcement deactivated.');
      fetchData();
    } catch {
      toast.error('Failed to update announcement status.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;

    if (targetRoles.length === 0 && targetClasses.length === 0) {
      toast.error('Please select at least one target audience.');
      return;
    }

    const resolvedExpiryIso = expiresAtDate
      ? new Date(`${expiresAtDate}T23:59:59`).toISOString()
      : new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();

    try {
      setIsSubmitting(true);
      if (editingAnnouncement) {
        await updateAnnouncement(editingAnnouncement.id, {
          title: title.trim(),
          message: message.trim(),
          type,
          priority: type === 'urgent' ? 'high' : 'normal',
          targetRoles,
          targetClasses,
          isActive: isActiveFlag,
          expiresAt: resolvedExpiryIso,
        });
        toast.success('Official announcement updated successfully.');
      } else {
        const newAnnouncement: Omit<Announcement, 'id'> = {
          title: title.trim(),
          message: message.trim(),
          type,
          priority: type === 'urgent' ? 'high' : 'normal',
          targetRoles,
          targetClasses,
          createdBy: user.id,
          createdByName: user.name,
          createdByRole: user.role,
          isActive: isActiveFlag,
          createdAt: new Date().toISOString(),
          expiresAt: resolvedExpiryIso,
        };
        await createAnnouncement(newAnnouncement);
        toast.success('Official announcement published successfully.');
      }
      setIsModalOpen(false);
      fetchData();
    } catch (error) {
      toast.error('Failed to save announcement.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setIsDeleting(true);
    try {
      await deleteAnnouncement(deleteTarget.id);
      toast.success('Announcement removed.');
      setDeleteTarget(null);
      fetchData();
    } catch (error) {
      toast.error('Failed to delete announcement.');
    } finally {
      setIsDeleting(false);
    }
  };

  const toggleClassTarget = (classId: string) => {
    setTargetClasses((prev) =>
      prev.includes(classId) ? prev.filter((id) => id !== classId) : [...prev, classId]
    );
  };

  const toggleRole = (role: string) => {
    if (role === 'all') {
      setTargetRoles(['all']);
      return;
    }
    const clean = targetRoles.filter((r) => r !== 'all');
    if (clean.includes(role)) {
      const next = clean.filter((r) => r !== role);
      setTargetRoles(next.length === 0 ? ['all'] : next);
    } else {
      setTargetRoles([...clean, role]);
    }
  };

  const filteredAnnouncements = useMemo(() => {
    return announcements.filter((ann) => {
      const matchesSearch =
        ann.title.toLowerCase().includes(search.toLowerCase()) ||
        ann.message.toLowerCase().includes(search.toLowerCase()) ||
        (ann.createdByName || '').toLowerCase().includes(search.toLowerCase());
      const matchesType = filterType === 'all' || ann.type === filterType;
      return matchesSearch && matchesType;
    });
  }, [announcements, search, filterType]);

  const activeBulletinsCount = useMemo(() => {
    const now = Date.now();
    return announcements.filter((a) => {
      if (a.isActive === false) return false;
      if (!a.expiresAt) return true;
      const exp = Date.parse(a.expiresAt);
      return Number.isNaN(exp) || exp >= now;
    }).length;
  }, [announcements]);

  const urgentCount = useMemo(() => announcements.filter((a) => a.type === 'urgent').length, [announcements]);

  return (
    <div className="space-y-6 pb-12 min-w-0">
      {/* Clean Page Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm flex flex-col lg:flex-row justify-between items-start lg:items-center gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 mb-1.5">
            <span className="px-2.5 py-0.5 bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400 text-xs font-semibold rounded-md border border-emerald-200 dark:border-emerald-800">
              Academic Leadership
            </span>
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              Internal Communications
            </span>
          </div>
          <h1 className="text-xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            Institutional Announcements
          </h1>
          <p className="text-slate-500 font-medium text-xs sm:text-sm mt-1">
            Broadcast official school circulars, examination alerts, and event updates.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto shrink-0">
          <div className="inline-flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700 w-full sm:w-auto">
            <span className="flex-1 sm:flex-initial min-h-[38px] px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-400 text-xs font-bold shadow-xs inline-flex items-center justify-center gap-1.5 whitespace-nowrap">
              <Megaphone className="h-3.5 w-3.5 shrink-0" /> Notices &amp; Circulars
            </span>
            <Link
              to="/principal/news-manage"
              className="flex-1 sm:flex-initial min-h-[38px] px-3 py-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <Newspaper className="h-3.5 w-3.5 shrink-0" /> Public News &amp; Media
            </Link>
          </div>

          <Button
            onClick={openCreateModal}
            className="min-h-[44px] h-auto py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm flex items-center justify-center gap-2 w-full sm:w-auto"
          >
            <Plus className="h-4 w-4 shrink-0" /> Create Announcement
          </Button>
        </div>
      </div>

      {/* Metrics Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[10px] sm:text-xs font-semibold text-slate-500 uppercase tracking-normal sm:tracking-wider">Active Bulletins</p>
          <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-slate-900 dark:text-white mt-1">{activeBulletinsCount}</h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">Live non-expired notices</p>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[10px] sm:text-xs font-semibold text-slate-500 uppercase tracking-normal sm:tracking-wider">Urgent Alerts</p>
          <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-rose-600 dark:text-rose-400 mt-1">{urgentCount}</h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">High priority notices</p>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[10px] sm:text-xs font-semibold text-slate-500 uppercase tracking-normal sm:tracking-wider">Events Scheduled</p>
          <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400 mt-1">
            {announcements.filter((a) => a.type === 'event').length}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">School activities</p>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[10px] sm:text-xs font-semibold text-slate-500 uppercase tracking-normal sm:tracking-wider">Academic Exams</p>
          <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-amber-600 dark:text-amber-400 mt-1">
            {announcements.filter((a) => a.type === 'exam').length}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">Exam schedules</p>
        </div>
      </div>

      {/* Search & Category Filter Toolbar */}
      <div className="flex flex-col lg:flex-row lg:items-center gap-3 bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm">
        <div className="relative flex-1 min-w-0">
          <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400 pointer-events-none" />
          <input
            type="text"
            aria-label="Search announcements"
            placeholder="Search announcements by keyword, title, or publisher..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 pl-10 pr-11 text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:ring-2 focus:ring-emerald-500"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="Clear search"
              className="absolute right-0 top-1/2 -translate-y-1/2 min-h-[44px] min-w-[44px] h-11 w-11 flex items-center justify-center rounded-xl text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 overflow-x-auto sm:flex-wrap sm:overflow-visible scroll-touch pb-1 sm:pb-0">
          {[
            { label: 'All Notices', value: 'all' },
            { label: 'General', value: 'general' },
            { label: 'Events', value: 'event' },
            { label: 'Exams', value: 'exam' },
            { label: 'Urgent', value: 'urgent' },
          ].map((tab) => (
            <button
              key={tab.value}
              type="button"
              aria-pressed={filterType === tab.value}
              onClick={() => setFilterType(tab.value)}
              className={cn(
                'shrink-0 px-3.5 min-h-[44px] h-auto py-2 rounded-full text-xs font-semibold whitespace-nowrap transition-all border',
                filterType === tab.value
                  ? 'bg-emerald-50 text-emerald-700 border-emerald-300 dark:bg-emerald-950/50 dark:border-emerald-800 dark:text-emerald-300 shadow-sm'
                  : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Announcements List */}
      {isLoading ? (
        <div className="space-y-4">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-32 w-full rounded-2xl" />
          ))}
        </div>
      ) : filteredAnnouncements.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6">
          <EmptyState
            topic="announcements"
            icon={Megaphone}
            title="No Announcements Found"
            description="There are no bulletins matching your current filter criteria."
            action={
              <Button
                onClick={openCreateModal}
                className="min-h-[44px] h-auto py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-2"
              >
                <Plus className="h-4 w-4" /> Create Announcement
              </Button>
            }
          />
        </div>
      ) : (
        <div className="space-y-4">
          {filteredAnnouncements.map((ann) => {
            const isMine = ann.createdBy === user?.id || user?.role === 'admin' || user?.role === 'principal';
            const typeConfig = TYPE_OPTIONS.find((t) => t.value === ann.type) || TYPE_OPTIONS[0];

            return (
              <div
                key={ann.id}
                className={cn(
                  'bg-white dark:bg-slate-900 rounded-2xl border p-4 sm:p-6 shadow-sm transition-all',
                  ann.type === 'urgent'
                    ? 'border-rose-200 dark:border-rose-900/50'
                    : 'border-slate-200 dark:border-slate-800'
                )}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3 sm:gap-3.5 min-w-0 flex-1">
                    <div
                      className={cn(
                        'h-10 w-10 rounded-xl flex items-center justify-center shrink-0 border font-bold text-xs shadow-xs',
                        ann.type === 'urgent'
                          ? 'bg-rose-50 text-rose-600 border-rose-200 dark:bg-rose-950/40 dark:border-rose-800'
                          : ann.type === 'event'
                          ? 'bg-emerald-50 text-emerald-600 border-emerald-200 dark:bg-emerald-950/40 dark:border-emerald-800'
                          : ann.type === 'exam'
                          ? 'bg-amber-50 text-amber-600 border-amber-200 dark:bg-amber-950/40 dark:border-amber-800'
                          : 'bg-indigo-50 text-indigo-600 border-indigo-200 dark:bg-indigo-950/40 dark:border-indigo-800'
                      )}
                    >
                      {ann.type === 'urgent' ? (
                        <AlertTriangle className="h-5 w-5" />
                      ) : ann.type === 'event' ? (
                        <Calendar className="h-5 w-5" />
                      ) : (
                        <Megaphone className="h-5 w-5" />
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 min-w-0">
                        <h3 className="text-base font-bold text-slate-900 dark:text-white min-w-0 max-w-full [overflow-wrap:anywhere]">
                          {ann.title}
                        </h3>
                        <span className={cn('px-2 py-0.5 rounded text-[10px] font-bold uppercase border shrink-0', typeConfig.color)}>
                          {typeConfig.label}
                        </span>
                        {ann.isActive === false ? (
                          <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase border bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700 shrink-0">
                            Inactive
                          </span>
                        ) : ann.expiresAt && !Number.isNaN(Date.parse(ann.expiresAt)) && Date.parse(ann.expiresAt) < Date.now() ? (
                          <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase border bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800 shrink-0">
                            Expired
                          </span>
                        ) : null}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500 dark:text-slate-400 mt-1">
                        <span className="font-medium text-slate-600 dark:text-slate-300">
                          {ann.createdByName || 'Principal Office'}
                        </span>
                        <span>•</span>
                        <span className="flex items-center gap-1">
                          <Calendar className="h-3 w-3 shrink-0" />
                          {new Date(ann.createdAt).toLocaleDateString()}
                        </span>
                        {ann.expiresAt && !Number.isNaN(Date.parse(ann.expiresAt)) && (
                          <>
                            <span>•</span>
                            <span>Expires: {new Date(ann.expiresAt).toLocaleDateString()}</span>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {isMine && (
                    <div className="flex items-center gap-1 shrink-0">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => handleToggleActive(ann)}
                        className={cn(
                          'min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl shrink-0',
                          ann.isActive === false
                            ? 'text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/40'
                            : 'text-emerald-600 hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-950/40'
                        )}
                        title={ann.isActive === false ? 'Activate Notice' : 'Deactivate Notice'}
                        aria-label={ann.isActive === false ? `Activate ${ann.title}` : `Deactivate ${ann.title}`}
                      >
                        <Power className="h-4 w-4" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => openEditModal(ann)}
                        className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 dark:text-slate-400 hover:text-indigo-600 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                        title="Edit Announcement"
                        aria-label={`Edit announcement ${ann.title}`}
                      >
                        <Edit2 className="h-4 w-4" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setDeleteTarget({ id: ann.id, title: ann.title })}
                        className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 dark:text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 shrink-0"
                        title="Delete Announcement"
                        aria-label={`Delete announcement ${ann.title}`}
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  )}
                </div>

                {/* Message Body */}
                <p className="mt-4 text-xs sm:text-sm text-slate-600 dark:text-slate-300 whitespace-pre-wrap leading-relaxed min-w-0 max-w-full [overflow-wrap:anywhere]">
                  {ann.message}
                </p>

                {/* Target Audience Badges */}
                <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-2">
                  <span className="text-[11px] font-medium text-slate-500 dark:text-slate-400">Audience:</span>
                  {ann.targetRoles?.map((r) => (
                    <span
                      key={r}
                      className="px-2 py-0.5 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[10px] font-semibold rounded-md border border-slate-200 dark:border-slate-700 capitalize"
                    >
                      {r}
                    </span>
                  ))}
                  {ann.targetClasses && ann.targetClasses.length > 0 && (
                    <span className="px-2 py-0.5 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 text-[10px] font-semibold rounded-md border border-emerald-200 dark:border-emerald-800 flex items-center gap-1">
                      <Users className="h-3 w-3" /> {ann.targetClasses.length} Specific Classes
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Create / Edit Announcement Modal */}
      <AppModal
        isOpen={isModalOpen}
        onClose={() => !isSubmitting && setIsModalOpen(false)}
        title={editingAnnouncement ? 'Edit Official Announcement' : 'Publish Official Announcement'}
        subtitle="Broadcast a school notice, event alert, or urgent message."
        maxWidth="lg"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
              Announcement Title *
            </label>
            <input
              required
              type="text"
              placeholder="e.g. Annual Sports Gala 2026 Schedule"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Notice Category *
              </label>
              <select
                value={type}
                onChange={(e) => setType(e.target.value as 'general' | 'event' | 'exam' | 'urgent')}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
              >
                <option value="general">General Notice</option>
                <option value="event">Upcoming Event</option>
                <option value="exam">Examination Info</option>
                <option value="urgent">Urgent Alert</option>
              </select>
            </div>

            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Expiry Date *
              </label>
              <input
                required
                type="date"
                value={expiresAtDate}
                onChange={(e) => setExpiresAtDate(e.target.value)}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            <div className="sm:col-span-2">
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Target Roles
              </label>
              <div className="flex flex-wrap gap-1.5 pt-1">
                {['all', 'teacher', 'parent', 'admin'].map((role) => {
                  const isSelected = targetRoles.includes(role);
                  return (
                    <button
                      key={role}
                      type="button"
                      aria-pressed={isSelected}
                      onClick={() => toggleRole(role)}
                      className={cn(
                        'px-3 min-h-[44px] h-auto py-2 rounded-lg text-xs font-semibold border capitalize transition-all',
                        isSelected
                          ? 'bg-emerald-50 border-emerald-300 text-emerald-700 dark:bg-emerald-950/40 dark:border-emerald-800 dark:text-emerald-300'
                          : 'bg-slate-50 border-slate-200 text-slate-600 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-400'
                      )}
                    >
                      {role}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {classes.length > 0 && (
            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Target Specific Classes (Optional)
              </label>
              <div className="flex flex-wrap gap-1.5 pt-1.5 max-h-44 overflow-y-auto scroll-touch pb-1">
                {classes.map((cls) => {
                  const selected = targetClasses.includes(cls.id);
                  return (
                    <button
                      key={cls.id}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => toggleClassTarget(cls.id)}
                      className={cn(
                        'px-3 min-h-[44px] h-auto py-2 rounded-lg text-xs font-semibold border transition-all',
                        selected
                          ? 'bg-indigo-50 border-indigo-300 text-indigo-700 dark:bg-indigo-950/40 dark:border-indigo-800 dark:text-indigo-300'
                          : 'bg-slate-50 border-slate-200 text-slate-600 dark:bg-slate-800 dark:border-slate-700 dark:text-slate-400'
                      )}
                    >
                      Grade {cls.name} {cls.section ? `(${cls.section})` : ''}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div>
            <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
              Message Content *
            </label>
            <textarea
              required
              rows={4}
              placeholder="Write the complete announcement details here..."
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="w-full rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 resize-none"
            />
          </div>

          <label className="inline-flex items-center gap-2.5 min-h-[44px] text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={isActiveFlag}
              onChange={(e) => setIsActiveFlag(e.target.checked)}
              className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 shrink-0"
            />
            <span>Active notice (visible to target audience)</span>
          </label>

          <div className="pt-4 flex flex-col-reverse sm:flex-row sm:justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              disabled={isSubmitting}
              onClick={() => setIsModalOpen(false)}
              className="min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold w-full sm:w-auto"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isSubmitting}
              className="min-h-[44px] h-auto py-2 px-5 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm flex items-center justify-center gap-2 w-full sm:w-auto"
            >
              <Megaphone className="h-4 w-4 shrink-0" />
              {isSubmitting ? 'Saving...' : editingAnnouncement ? 'Update Announcement' : 'Publish Announcement'}
            </Button>
          </div>
        </form>
      </AppModal>

      {/* Delete Announcement Confirmation Modal */}
      <AppModal
        isOpen={Boolean(deleteTarget)}
        onClose={() => !isDeleting && setDeleteTarget(null)}
        title="Delete Announcement"
        subtitle="Confirm permanent removal of this notice."
        maxWidth="sm"
      >
        <div className="space-y-4">
          <div className="flex items-start gap-3 p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60">
            <AlertTriangle className="h-5 w-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
            <p className="text-xs text-rose-800 dark:text-rose-200 leading-relaxed min-w-0 [overflow-wrap:anywhere]">
              Are you sure you want to delete <strong className="font-bold">{deleteTarget?.title}</strong>? This action cannot be undone.
            </p>
          </div>
          <div className="flex flex-col-reverse sm:flex-row sm:justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              disabled={isDeleting}
              onClick={() => setDeleteTarget(null)}
              className="min-h-[44px] h-auto py-2 px-4 rounded-xl text-xs font-semibold w-full sm:w-auto"
            >
              Cancel
            </Button>
            <Button
              type="button"
              disabled={isDeleting}
              onClick={handleConfirmDelete}
              className="min-h-[44px] h-auto py-2 px-5 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold shadow-sm w-full sm:w-auto"
            >
              {isDeleting ? 'Deleting...' : 'Delete Announcement'}
            </Button>
          </div>
        </div>
      </AppModal>
    </div>
  );
}
