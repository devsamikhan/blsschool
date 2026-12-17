import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { Announcement } from '../../types';
import { getAllAnnouncements } from '../../lib/api';
import { 
  Megaphone, AlertTriangle, Calendar, FileText, 
  Users, Bell, Sparkles, BookOpen 
} from 'lucide-react';
import { EVENTS, useEventListener } from '../../lib/events';
import { cn } from '../../lib/utils';
import { Skeleton } from '../../components/ui/SkeletonLoader';
import { Button } from '@/components/ui/button';
import { EmptyState } from '@/components/ui/EmptyState';
import { ModuleSpotSvg } from '@/components/ui/RoleIllustration';
import { SearchBar } from '@/components/common/SearchBar';
import { matchesSmartSearch } from '@/lib/search/smartSearch';

const TYPE_CONFIG = {
  general: { label: 'General Notice', color: 'bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300 border-blue-200 dark:border-blue-800' },
  event: { label: 'Campus Event', color: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800' },
  exam: { label: 'Examination Info', color: 'bg-purple-50 text-purple-700 dark:bg-purple-950/40 dark:text-purple-300 border-purple-200 dark:border-purple-800' },
  urgent: { label: 'Urgent Alert', color: 'bg-rose-50 text-rose-700 dark:bg-rose-950/40 dark:text-rose-300 border-rose-200 dark:border-rose-800' },
};

export function StudentAnnouncements() {
  const { user } = useAuth();
  const [announcements, setAnnouncements] = useState<Announcement[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedType, setSelectedType] = useState('ALL');

  const fetchData = useCallback(async () => {
    if (!user || user.role !== 'student') {
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    try {
      const allAnnouncements = await getAllAnnouncements();
      const now = Date.now();
      const relevant = allAnnouncements
        .filter((ann) => {
          if (ann.isActive === false) return false;
          if (ann.expiresAt) {
            const expTime = new Date(ann.expiresAt).getTime();
            if (!Number.isNaN(expTime) && expTime < now) return false;
          }
          const roles = ann.targetRoles || [];
          const classes = ann.targetClasses || [];
          const roleAllowed =
            roles.length === 0 || roles.includes('all') || roles.includes('student');
          if (classes.length > 0 && !classes.includes('all')) {
            return Boolean(user.classId) && classes.includes(user.classId!) && roleAllowed;
          }
          return roles.includes('all') || roles.includes('student') || classes.includes('all');
        })
        .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

      setAnnouncements(relevant);
    } catch {
      // Ignore
    } finally {
      setIsLoading(false);
    }
  }, [user]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEventListener(EVENTS.ANNOUNCEMENT_CHANGE, fetchData);

  // Metrics
  const eventsCount = useMemo(() => announcements.filter((a) => a.type === 'event').length, [announcements]);
  const examCount = useMemo(() => announcements.filter((a) => a.type === 'exam').length, [announcements]);
  const urgentCount = useMemo(() => announcements.filter((a) => a.type === 'urgent').length, [announcements]);

  const filteredAnnouncements = useMemo(() => {
    return announcements.filter((a) => {
      const matchesType = selectedType === 'ALL' || a.type === selectedType;
      if (!matchesType) return false;
      if (!searchQuery.trim()) return true;
      return matchesSmartSearch(
        [
          { value: a.title, weight: 1.4 },
          { value: a.message, weight: 1.0 },
          { value: a.createdByName, weight: 1.1 },
          { value: a.type, weight: 0.8 },
        ],
        searchQuery
      );
    });
  }, [announcements, searchQuery, selectedType]);

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse pb-16">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-24 rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-16">
      {/* Clean Page Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm flex flex-col sm:flex-row justify-between items-start sm:items-center gap-4">
        <div className="flex items-center gap-4">
          <ModuleSpotSvg topic="announcements" className="hidden sm:block" />
          <div>
            <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
              School Notices & Circulars
            </h1>
            <p className="text-slate-500 font-medium text-xs sm:text-sm mt-1">
              Important circulars, exam schedules, campus activities, and official notices.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span className="px-3 py-1 bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300 text-xs font-semibold rounded-xl border border-indigo-200 dark:border-indigo-800 flex items-center gap-1.5">
            <Bell className="h-3.5 w-3.5" /> Official Bulletin
          </span>
        </div>
      </div>

      {/* Metrics Row */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider">Total Notices</p>
          <h3 className="text-2xl font-bold text-slate-900 dark:text-white mt-1">{announcements.length}</h3>
          <p className="text-[11px] text-slate-400 mt-0.5">Active circulars</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-emerald-600 dark:text-emerald-400 uppercase tracking-wider">Campus Events</p>
          <h3 className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">{eventsCount}</h3>
          <p className="text-[11px] text-slate-400 mt-0.5">Upcoming activities</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-purple-600 dark:text-purple-400 uppercase tracking-wider">Exam Schedules</p>
          <h3 className="text-2xl font-bold text-purple-600 dark:text-purple-400 mt-1">{examCount}</h3>
          <p className="text-[11px] text-slate-400 mt-0.5">Assessment schedules</p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm">
          <p className="text-xs font-semibold text-rose-600 dark:text-rose-400 uppercase tracking-wider">Urgent Alerts</p>
          <h3 className="text-2xl font-bold text-rose-600 dark:text-rose-400 mt-1">{urgentCount}</h3>
          <p className="text-[11px] text-slate-400 mt-0.5">High priority notices</p>
        </div>
      </div>

      {/* Filter & Search Toolbar */}
      <div className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm flex flex-col sm:flex-row gap-3">
        <div className="flex-1 min-w-0">
          <SearchBar
            value={searchQuery}
            onChange={setSearchQuery}
            placeholder="Search circulars by headline, keywords, or author..."
            ariaLabel="Search school circulars"
            showResultCount
            resultCount={filteredAnnouncements.length}
            totalCount={announcements.length}
          />
        </div>

        <select
          value={selectedType}
          onChange={(e) => setSelectedType(e.target.value)}
          aria-label="Filter circulars by category"
          className="min-h-[44px] h-11 px-3 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-base sm:text-xs font-semibold text-slate-900 dark:text-white sm:w-48"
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
            title="No Notices Found"
            description="There are currently no active circulars matching your search or category filter."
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
                  className="rounded-xl text-xs font-semibold"
                >
                  Clear Filters
                </Button>
              ) : undefined
            }
          />
        ) : (
          filteredAnnouncements.map((ann) => {
            const isUrgent = ann.type === 'urgent';
            const typeConfig = TYPE_CONFIG[ann.type] || TYPE_CONFIG.general;

            return (
              <div
                key={ann.id}
                className={cn(
                  'bg-white dark:bg-slate-900 rounded-2xl border p-5 shadow-sm transition-all relative overflow-hidden',
                  isUrgent
                    ? 'border-rose-200 dark:border-rose-900/40 bg-rose-50/10'
                    : 'border-slate-200 dark:border-slate-800 hover:border-indigo-500/40'
                )}
              >
                {isUrgent && <div className="absolute top-0 left-0 bottom-0 w-1.5 bg-rose-500" />}

                <div className="flex items-start gap-3">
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

                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2 mb-1">
                      <span className={cn('px-2 py-0.5 rounded text-[10px] font-bold uppercase border', typeConfig.color)}>
                        {typeConfig.label}
                      </span>
                    </div>

                    <h3 className="text-sm font-bold text-slate-900 dark:text-white leading-snug">
                      {ann.title}
                    </h3>
                    <div className="flex items-center gap-2 text-[11px] text-slate-400 mt-1 font-mono">
                      <span className="font-semibold text-slate-700 dark:text-slate-300">
                        {ann.createdByName || 'School Office'}
                      </span>
                      <span>&bull;</span>
                      <span className="flex items-center gap-1">
                        <Calendar className="h-3 w-3" /> {new Date(ann.createdAt).toLocaleDateString()}
                      </span>
                    </div>

                    <div className="mt-3 text-xs text-slate-600 dark:text-slate-300 whitespace-pre-wrap leading-relaxed">
                      {ann.message}
                    </div>

                    <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center gap-2">
                      <span className="text-[10px] font-bold uppercase text-slate-400">Target Audience:</span>
                      {(ann.targetRoles || []).map((r) => (
                        <span
                          key={r}
                          className="px-2 py-0.5 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[10px] rounded-md font-semibold capitalize border border-slate-200 dark:border-slate-700"
                        >
                          {r}s
                        </span>
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
