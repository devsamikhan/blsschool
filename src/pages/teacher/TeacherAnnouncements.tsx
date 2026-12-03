import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { Announcement, Class } from '../../types';
import { 
  getAllAnnouncements, createAnnouncement, deleteAnnouncement, 
  getTeacherClasses, getAllClasses 
} from '../../lib/api';
import { EVENTS, useEventListener } from '../../lib/events';
import { Button } from '../../components/ui/button';
import { 
  Megaphone, Plus, Trash2, Calendar, AlertTriangle, 
  Users, Search, Filter, Sparkles, Send, BellRing, CheckCircle2 
} from 'lucide-react';
import { toast } from 'sonner';
import { cn } from '../../lib/utils';
import { AppModal } from '@/components/common/AppModal';
import { Skeleton } from '../../components/ui/SkeletonLoader';
import { EmptyState } from '@/components/ui/EmptyState';
import { ModuleSpotSvg } from '@/components/ui/RoleIllustration';

const TYPE_CONFIG = {
  general: { label: 'General Notice', color: 'bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300 border-blue-200 dark:border-blue-800' },
  event: { label: 'Campus Event', color: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800' },
  exam: { label: 'Examination Info', color: 'bg-purple-50 text-purple-700 dark:bg-purple-950/40 dark:text-purple-300 border-purple-200 dark:border-purple-800' },
  urgent: { label: 'Urgent Alert', color: 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 border-rose-200 dark:border-rose-800' },
};

export function TeacherAnnouncements() {
  const { user } = useAuth();
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [assignedClasses, setAssignedClasses] = useState<Class[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  // Search & Filter State
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedType, setSelectedType] = useState<string>('ALL');

  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [message, setMessage] = useState('');
  const [type, setType] = useState<'general' | 'event' | 'exam' | 'urgent'>('general');
  const [targetClasses, setTargetClasses] = useState<string[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);

  const fetchData = useCallback(async () => {
    if (!user) return;
    setIsLoading(true);
    try {
      const [allAnnouncements, tClasses, allC] = await Promise.all([
        getAllAnnouncements(),
        getTeacherClasses(user.id),
        getAllClasses(),
      ]);
      
      const myClassIds = Array.from(new Set(tClasses.map((t) => t.classId)));
      setAssignedClasses(allC.filter((c) => myClassIds.includes(c.id)));

      const relevant = allAnnouncements
        .filter(
          (a) =>
            a.createdBy === user.id ||
            (a.targetRoles || []).includes('all') ||
            (a.targetRoles || []).includes('teacher') ||
            (a.targetClasses || []).some((id) => myClassIds.includes(id))
        )
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
      
      setAnnouncements(relevant);
    } catch {
      toast.error('Failed to load announcements.');
    } finally {
      setIsLoading(false);
    }
  }, [user]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEventListener(EVENTS.ANNOUNCEMENT_CHANGE, fetchData);

  const handleOpenModal = () => {
    setTitle('');
    setMessage('');
    setType('general');
    setTargetClasses(assignedClasses.map((c) => c.id));
    setIsModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;
    if (targetClasses.length === 0) {
      toast.error('Please select at least one target classroom.');
      return;
    }

    try {
      setIsSubmitting(true);
      const newAnnouncement: Omit<Announcement, 'id'> = {
        title: title.trim(),
        message: message.trim(),
        type,
        priority: type === 'urgent' ? 'high' : 'normal',
        targetRoles: ['student', 'parent'],
        targetClasses: targetClasses,
        createdBy: user.id,
        createdByName: user.name,
        createdByRole: user.role,
        isActive: true,
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      };

      await createAnnouncement(newAnnouncement);
      toast.success('Announcement broadcasted to student portals.');
      setIsModalOpen(false);
      fetchData();
    } catch {
      toast.error('Failed to post announcement.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDelete = async (id: string, annTitle: string) => {
    if (!confirm(`Delete announcement "${annTitle}"?`)) return;
    try {
      await deleteAnnouncement(id);
      toast.success('Announcement deleted.');
      fetchData();
    } catch {
      toast.error('Failed to delete announcement.');
    }
  };

  // Metrics
  const myPostsCount = useMemo(() => announcements.filter((a) => a.createdBy === user?.id).length, [announcements, user]);
  const urgentCount = useMemo(() => announcements.filter((a) => a.type === 'urgent').length, [announcements]);
  const eventsCount = useMemo(() => announcements.filter((a) => a.type === 'event').length, [announcements]);

  // Filtered List
  const filteredAnnouncements = useMemo(() => {
    return announcements.filter((a) => {
      const matchesSearch =
        a.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
        a.message.toLowerCase().includes(searchQuery.toLowerCase()) ||
        a.createdByName.toLowerCase().includes(searchQuery.toLowerCase());
      const matchesType = selectedType === 'ALL' || a.type === selectedType;
      return matchesSearch && matchesType;
    });
  }, [announcements, searchQuery, selectedType]);

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse pb-24 lg:pb-8">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-24 rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-24 lg:pb-8">
      {/* Clean Page Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div className="flex items-center gap-4 min-w-0">
          <ModuleSpotSvg topic="announcements" className="hidden sm:block shrink-0" />
          <div className="min-w-0">
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight break-words">
              Faculty Circulars & Announcements
            </h1>
            <p className="text-slate-500 font-medium text-xs sm:text-sm mt-1">
              Broadcast class notices, test reminders, and review official school bulletins.
            </p>
          </div>
        </div>

        <Button
          onClick={handleOpenModal}
          className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-sm flex items-center justify-center gap-2 shrink-0"
        >
          <Plus className="h-4 w-4 shrink-0" /> Broadcast Notice
        </Button>
      </div>

      {/* Metrics Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
        <div className="p-3 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 uppercase tracking-wider truncate">Total Notices</p>
          <h3 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white mt-1">{announcements.length}</h3>
          <p className="text-[11px] text-slate-400 mt-0.5">Active bulletin notices</p>
        </div>

        <div className="p-3 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 uppercase tracking-wider truncate">My Broadcasts</p>
          <h3 className="text-xl sm:text-2xl font-bold text-indigo-600 dark:text-indigo-400 mt-1">{myPostsCount}</h3>
          <p className="text-[11px] text-slate-400 mt-0.5">Posted by you</p>
        </div>

        <div className="p-3 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 uppercase tracking-wider truncate">Urgent Alerts</p>
          <h3 className="text-xl sm:text-2xl font-bold text-rose-600 dark:text-rose-400 mt-1">{urgentCount}</h3>
          <p className="text-[11px] text-slate-400 mt-0.5">High priority notices</p>
        </div>

        <div className="p-3 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 uppercase tracking-wider truncate">Campus Events</p>
          <h3 className="text-xl sm:text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">{eventsCount}</h3>
          <p className="text-[11px] text-slate-400 mt-0.5">Scheduled activities</p>
        </div>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col sm:flex-row flex-wrap gap-3">
        <div className="relative flex-1 min-w-0">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <input
            type="text"
            placeholder="Search circulars by headline, keywords, or author..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full min-h-[44px] pl-9 pr-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm sm:text-xs font-medium text-slate-900 dark:text-white"
          />
        </div>

        <select
          value={selectedType}
          onChange={(e) => setSelectedType(e.target.value)}
          className="min-h-[44px] px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-sm sm:text-xs font-semibold text-slate-900 dark:text-white w-full sm:w-48"
        >
          <option value="ALL">All Categories</option>
          <option value="general">General Notice</option>
          <option value="event">Campus Event</option>
          <option value="exam">Examination Info</option>
          <option value="urgent">Urgent Alert</option>
        </select>
      </div>

      {/* Bulletin Feed */}
      <div className="space-y-4">
        {filteredAnnouncements.length === 0 ? (
          <EmptyState
            topic="announcements"
            icon={Megaphone}
            title="No Circulars Found"
            description="There are no announcements matching your current search or category filter."
            className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800"
            action={
              searchQuery || selectedType !== 'ALL' ? (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    setSearchQuery('');
                    setSelectedType('ALL');
                  }}
                  className="min-h-[44px] px-4 rounded-xl text-xs font-semibold"
                >
                  Clear Filters
                </Button>
              ) : (
                <Button
                  onClick={handleOpenModal}
                  className="min-h-[44px] px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-sm flex items-center gap-2"
                >
                  <Plus className="h-4 w-4" /> Broadcast Notice
                </Button>
              )
            }
          />
        ) : (
          filteredAnnouncements.map((ann) => {
            const isMine = ann.createdBy === user?.id;
            const isUrgent = ann.type === 'urgent';
            const typeConfig = TYPE_CONFIG[ann.type] || TYPE_CONFIG.general;

            return (
              <div
                key={ann.id}
                className={cn(
                  'bg-white dark:bg-slate-900 rounded-2xl border p-4 sm:p-5 shadow-sm transition-all relative overflow-hidden',
                  isUrgent
                    ? 'border-rose-200 dark:border-rose-900/40 bg-rose-50/10'
                    : 'border-slate-200 dark:border-slate-800 hover:border-indigo-500/40'
                )}
              >
                {isUrgent && <div className="absolute top-0 left-0 bottom-0 w-1.5 bg-rose-500" />}

                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0 flex-1">
                    <div
                      className={cn(
                        'h-10 w-10 rounded-xl flex items-center justify-center shrink-0 border font-bold',
                        isUrgent
                          ? 'bg-rose-50 dark:bg-rose-950/40 text-rose-600 border-rose-200 dark:border-rose-800'
                          : 'bg-indigo-50 dark:bg-indigo-900/30 text-indigo-600 border-indigo-200 dark:border-indigo-800'
                      )}
                    >
                      {isUrgent ? <AlertTriangle className="h-5 w-5" /> : <Megaphone className="h-5 w-5" />}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2 mb-1">
                        <span className={cn('px-2 py-0.5 rounded text-[10px] font-bold uppercase border', typeConfig.color)}>
                          {typeConfig.label}
                        </span>
                        {isMine && (
                          <span className="px-2 py-0.5 rounded text-[10px] font-bold uppercase bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700">
                            Author: You
                          </span>
                        )}
                      </div>

                      <h3 className="text-sm font-bold text-slate-900 dark:text-white leading-snug break-words">
                        {ann.title}
                      </h3>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-slate-400 mt-1 font-mono">
                        <span className="font-semibold text-slate-700 dark:text-slate-300 break-words">
                          {ann.createdByName}
                        </span>
                        <span>&bull;</span>
                        <span className="flex items-center gap-1 shrink-0">
                          <Calendar className="h-3 w-3" /> {new Date(ann.createdAt).toLocaleDateString()}
                        </span>
                      </div>
                    </div>
                  </div>

                  {isMine && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => handleDelete(ann.id, ann.title)}
                      className="min-h-[44px] min-w-[44px] p-0 rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 shrink-0 -mr-1 -mt-1"
                      title="Delete Notice"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </div>

                <div className="mt-3 text-xs text-slate-600 dark:text-slate-300 whitespace-pre-wrap leading-relaxed break-words">
                  {ann.message}
                </div>

                <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-2">
                  <span className="text-[10px] font-bold uppercase text-slate-400">Target:</span>
                  {(ann.targetRoles || []).map((r) => (
                    <span
                      key={r}
                      className="px-2 py-0.5 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[10px] rounded-md font-semibold capitalize border border-slate-200 dark:border-slate-700"
                    >
                      {r}s
                    </span>
                  ))}
                  {ann.targetClasses && ann.targetClasses.length > 0 && (
                    <span className="px-2 py-0.5 bg-indigo-50 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 text-[10px] rounded-md font-semibold flex items-center gap-1 border border-indigo-200 dark:border-indigo-800">
                      <Users className="h-3 w-3" /> {ann.targetClasses.length} Section(s)
                    </span>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Broadcast Announcement AppModal */}
      <AppModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title="Broadcast Class Announcement"
        subtitle="Publish a formal notice or reminder to your enrolled students."
        maxWidth="lg"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
              Notice Title *
            </label>
            <input
              required
              type="text"
              placeholder="e.g. Science Fair Project Submission Deadline"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-medium text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
            />
          </div>

          <div>
            <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
              Notice Classification *
            </label>
            <select
              value={type}
              onChange={(e) => setType(e.target.value as 'general' | 'event' | 'exam' | 'urgent')}
              className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
            >
              <option value="general">General Notice</option>
              <option value="event">Campus Event</option>
              <option value="exam">Examination Info</option>
              <option value="urgent">Urgent / Alert</option>
            </select>
          </div>

          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300 mb-0">
                Target Classrooms *
              </label>
              {assignedClasses.length > 0 && (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setTargetClasses(assignedClasses.map((c) => c.id))}
                    className="min-h-[44px] px-2.5 rounded-lg text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:bg-indigo-50 dark:hover:bg-indigo-950/40"
                  >
                    Select All
                  </button>
                  <span className="text-slate-300 dark:text-slate-600">/</span>
                  <button
                    type="button"
                    onClick={() => setTargetClasses([])}
                    className="min-h-[44px] px-2.5 rounded-lg text-xs font-semibold text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                  >
                    None
                  </button>
                </div>
              )}
            </div>
            <div className="border border-slate-200 dark:border-slate-700 rounded-xl p-2 space-y-1 max-h-40 overflow-y-auto bg-slate-50 dark:bg-slate-800/50">
              {assignedClasses.length === 0 ? (
                <p className="text-xs text-slate-400 italic p-2">No assigned classes found.</p>
              ) : (
                assignedClasses.map((c) => (
                  <label key={c.id} className="min-h-[44px] px-2 flex items-center gap-2.5 cursor-pointer text-xs font-medium text-slate-800 dark:text-slate-200 rounded-lg hover:bg-slate-100/70 dark:hover:bg-slate-800">
                    <input
                      type="checkbox"
                      checked={targetClasses.includes(c.id)}
                      onChange={(e) => {
                        if (e.target.checked) setTargetClasses([...targetClasses, c.id]);
                        else setTargetClasses(targetClasses.filter((id) => id !== c.id));
                      }}
                      className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500"
                    />
                    <span>Grade {c.name}{c.section ? ` (${c.section})` : ''}</span>
                  </label>
                ))
              )}
            </div>
          </div>

          <div>
            <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
              Notice Details & Message *
            </label>
            <textarea
              required
              rows={5}
              placeholder="Write the full announcement message, dates, and instructions..."
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              className="w-full rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-3 text-sm sm:text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 resize-none leading-relaxed"
            />
          </div>

          <div className="pt-4 flex flex-col-reverse sm:flex-row justify-end gap-2.5 border-t border-slate-100 dark:border-slate-800">
            <Button
              type="button"
              variant="outline"
              onClick={() => setIsModalOpen(false)}
              className="min-h-[44px] w-full sm:w-auto px-4 rounded-xl text-xs font-semibold"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={isSubmitting || targetClasses.length === 0}
              className="min-h-[44px] w-full sm:w-auto px-5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-sm flex items-center justify-center gap-1.5 disabled:opacity-50"
            >
              <Send className="h-4 w-4 shrink-0" />
              {isSubmitting ? 'Posting...' : 'Broadcast Notice'}
            </Button>
          </div>
        </form>
      </AppModal>
    </div>
  );
}
