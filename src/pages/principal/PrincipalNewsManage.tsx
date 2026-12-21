import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import { NewsItem } from '@/types';
import { getAllNews, createNews, updateNews, deleteNews } from '@/lib/api';
import { EVENTS, useEventListener } from '@/lib/events';
import { toast } from 'sonner';
import {
  Newspaper, Plus, Trash2, Edit2, Image as ImageIcon,
  EyeOff, Eye, Send, Calendar, LayoutGrid, Table as TableIcon,
  AlertTriangle, Upload, X, Megaphone,
} from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { DataTable, Column } from '@/components/common/DataTable';
import { AppModal } from '@/components/common/AppModal';
import { Skeleton } from '@/components/ui/SkeletonLoader';
import { EmptyState } from '@/components/ui/EmptyState';

const ALLOWED_NEWS_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/webp', 'image/gif']);

function isValidNewsImageUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return true;
  if (/^\/(?!\/)/.test(trimmed)) return true;
  if (/^https:\/\//i.test(trimmed)) return true;
  if (/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(trimmed)) return true;
  return false;
}

function SafeNewsImage({
  src,
  alt,
  className,
  fallback,
}: {
  src?: string;
  alt: string;
  className?: string;
  fallback: React.ReactNode;
}) {
  const [hasError, setHasError] = useState(false);

  useEffect(() => {
    setHasError(false);
  }, [src]);

  if (!src || !src.trim() || hasError) {
    return <>{fallback}</>;
  }

  return (
    <img
      src={src}
      alt={alt}
      onError={() => setHasError(true)}
      className={className}
    />
  );
}

const CATEGORIES: { label: string; value: NewsItem['category']; color: string }[] = [
  { label: 'Announcement', value: 'announcement', color: 'bg-blue-50 text-blue-700 dark:bg-blue-950/40 dark:text-blue-300 border-blue-200 dark:border-blue-800' },
  { label: 'Academic News', value: 'academic', color: 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800' },
  { label: 'Campus Event', value: 'event', color: 'bg-indigo-50 text-indigo-700 dark:bg-indigo-950/40 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800' },
  { label: 'Sports & Games', value: 'sports', color: 'bg-amber-50 text-amber-700 dark:bg-amber-950/40 dark:text-amber-300 border-amber-200 dark:border-amber-800' },
];

export function PrincipalNewsManage() {
  const { user } = useAuth();
  const [news, setNews] = useState<NewsItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  
  // Modal State
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [category, setCategory] = useState<NewsItem['category']>('announcement');
  const [imageUrl, setImageUrl] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isCompressingImage, setIsCompressingImage] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; title: string } | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  const handleLocalImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const mimeLower = (file.type || '').toLowerCase();
    const nameLower = (file.name || '').toLowerCase();
    if (
      mimeLower === 'image/svg+xml' ||
      nameLower.endsWith('.svg') ||
      nameLower.endsWith('.svgz') ||
      !ALLOWED_NEWS_IMAGE_MIMES.has(mimeLower)
    ) {
      toast.error('Please select a valid raster image file (PNG, JPEG, WebP, or GIF). SVG is not allowed.');
      e.target.value = '';
      return;
    }
    setIsCompressingImage(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onerror = () => reject(new Error('File read error'));
        reader.onload = () => {
          const img = new Image();
          img.onerror = () => reject(new Error('Image decode error'));
          img.onload = () => {
            const maxDim = 960;
            const scale = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
            const canvas = document.createElement('canvas');
            canvas.width = Math.max(1, Math.round(img.width * scale));
            canvas.height = Math.max(1, Math.round(img.height * scale));
            const ctx = canvas.getContext('2d');
            if (!ctx) {
              resolve(String(reader.result || ''));
              return;
            }
            ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
            resolve(canvas.toDataURL('image/jpeg', 0.8));
          };
          img.src = String(reader.result || '');
        };
        reader.readAsDataURL(file);
      });
      setImageUrl(dataUrl);
      toast.success('Photo compressed and attached.');
    } catch {
      toast.error('Failed to process selected image.');
    } finally {
      setIsCompressingImage(false);
      e.target.value = '';
    }
  };

  const fetchData = useCallback(async () => {
    setIsLoading(true);
    try {
      const data = await getAllNews();
      setNews(data.sort((a, b) => new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime()));
    } catch {
      toast.error('Failed to load news articles.');
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => { 
    fetchData(); 
  }, [fetchData]);

  useEventListener(EVENTS.NEWS_CHANGE, fetchData);

  const handleOpenModal = (item?: NewsItem) => {
    if (item) {
      setEditingId(item.id);
      setTitle(item.title);
      setContent(item.content);
      setCategory(item.category);
      setImageUrl(item.imageUrl || '');
      setIsActive(item.isActive);
    } else {
      setEditingId(null);
      setTitle('');
      setContent('');
      setCategory('announcement');
      setImageUrl('');
      setIsActive(true);
    }
    setIsModalOpen(true);
  };

  const handleToggleVisibility = async (item: NewsItem) => {
    try {
      await updateNews(item.id, { isActive: !item.isActive });
      toast.success(item.isActive ? 'Article hidden from public view' : 'Article published live');
      fetchData();
    } catch {
      toast.error('Failed to update article visibility.');
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    setIsDeleting(true);
    try {
      await deleteNews(deleteTarget.id);
      toast.success('News article deleted.');
      setDeleteTarget(null);
      fetchData();
    } catch {
      toast.error('Failed to delete news.');
    } finally {
      setIsDeleting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || !content.trim()) {
      toast.error('Title and content are required.');
      return;
    }
    if (!isValidNewsImageUrl(imageUrl)) {
      toast.error('Featured image URL must start with https://, /, or be a raster data:image/ URI.');
      return;
    }

    setIsSubmitting(true);
    try {
      const payload: Partial<NewsItem> = {
        title: title.trim(),
        content: content.trim(),
        category,
        imageUrl: imageUrl.trim(),
        isActive,
      };

      if (editingId) {
        await updateNews(editingId, payload);
        toast.success('Article updated successfully.');
      } else {
        await createNews({
          ...payload as Omit<NewsItem, 'id' | 'publishedAt' | 'author'>,
          author: user?.name || 'Principal Office',
          publishedAt: new Date().toISOString(),
        });
        toast.success('Article published live to school portal.');
      }
      setIsModalOpen(false);
      fetchData();
    } catch {
      toast.error('Failed to save news article.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const columns: Column<NewsItem>[] = [
    {
      header: 'Headline & Content',
      accessorKey: 'title',
      sortable: true,
      cell: (row) => (
        <div className="flex items-start gap-3 min-w-0 w-full md:max-w-md">
          <div className="h-10 w-10 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0 border border-slate-200 dark:border-slate-700 text-slate-500 overflow-hidden">
            <SafeNewsImage
              src={row.imageUrl}
              alt="Thumb"
              className="w-full h-full object-cover"
              fallback={<Newspaper className="h-4 w-4" />}
            />
          </div>
          <div className="min-w-0 flex-1">
            <div className="font-bold text-slate-900 dark:text-white text-xs line-clamp-1 [overflow-wrap:anywhere]">
              {row.title}
            </div>
            <div className="text-[11px] text-slate-500 line-clamp-1 mt-0.5 [overflow-wrap:anywhere]">
              {row.content}
            </div>
          </div>
        </div>
      ),
    },
    {
      header: 'Category',
      accessorKey: 'category',
      sortable: true,
      cell: (row) => {
        const catConfig = CATEGORIES.find((c) => c.value === row.category) || CATEGORIES[0];
        return (
          <span
            className={cn(
              'inline-block max-w-full truncate px-2 py-0.5 rounded text-[10px] font-bold uppercase border',
              catConfig.color
            )}
          >
            {catConfig.label}
          </span>
        );
      },
    },
    {
      header: 'Published Date',
      accessorKey: 'publishedAt',
      sortable: true,
      cell: (row) => (
        <span className="text-xs text-slate-600 dark:text-slate-300 font-mono">
          {new Date(row.publishedAt).toLocaleDateString()}
        </span>
      ),
    },
    {
      header: 'Public Status',
      accessorKey: 'isActive',
      cell: (row) => (
        <span
          className={cn(
            'px-2 py-0.5 text-[10px] font-bold uppercase rounded-md border inline-block',
            row.isActive
              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
              : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-400 dark:border-slate-700'
          )}
        >
          {row.isActive ? 'Live' : 'Draft'}
        </span>
      ),
    },
    {
      header: 'Actions',
      className: 'text-right',
      cell: (row) => (
        <div className="flex items-center justify-end gap-1.5">
          <Button
            size="sm"
            variant="ghost"
            onClick={() => handleToggleVisibility(row)}
            className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 dark:text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
            title={row.isActive ? 'Hide from public' : 'Publish live'}
            aria-label={row.isActive ? `Hide ${row.title} from public` : `Publish ${row.title} live`}
            aria-pressed={row.isActive}
          >
            {row.isActive ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => handleOpenModal(row)}
            className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 dark:text-slate-400 hover:text-indigo-600 hover:bg-slate-100 dark:hover:bg-slate-800"
            title="Edit Article"
            aria-label={`Edit ${row.title}`}
          >
            <Edit2 className="h-4 w-4" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setDeleteTarget({ id: row.id, title: row.title })}
            className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 dark:text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
            title="Delete Article"
            aria-label={`Delete ${row.title}`}
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      ),
    },
  ];

  if (isLoading) {
    return (
      <div className="space-y-6 animate-pulse pb-16">
        <Skeleton className="h-28 w-full rounded-2xl" />
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          {[1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-28 rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6 pb-16 min-w-0">
      {/* Clean Page Header Card */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm flex flex-col xl:flex-row justify-between items-start xl:items-center gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 mb-1.5">
            <span className="px-2.5 py-0.5 bg-emerald-50 text-emerald-700 dark:bg-emerald-500/10 dark:text-emerald-400 text-xs font-semibold rounded-md border border-emerald-200 dark:border-emerald-800">
              Academic Leadership
            </span>
            <span className="text-xs font-semibold text-slate-500 dark:text-slate-400">
              Public Relations &amp; Media
            </span>
          </div>
          <h1 className="text-xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">
            Institutional News &amp; Media
          </h1>
          <p className="text-slate-500 font-medium text-xs sm:text-sm mt-1">
            Publish official school press releases, academic achievements, and campus activities.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full xl:w-auto">
          <div className="inline-flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700 w-full sm:w-auto">
            <Link
              to="/principal/announcements"
              className="flex-1 sm:flex-initial min-h-[38px] px-3 py-1.5 rounded-lg text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white text-xs font-semibold inline-flex items-center justify-center gap-1.5 whitespace-nowrap transition-colors"
            >
              <Megaphone className="h-3.5 w-3.5 shrink-0" /> Notices &amp; Circulars
            </Link>
            <span className="flex-1 sm:flex-initial min-h-[38px] px-3 py-1.5 rounded-lg bg-white dark:bg-slate-900 text-emerald-700 dark:text-emerald-400 text-xs font-bold shadow-xs inline-flex items-center justify-center gap-1.5 whitespace-nowrap">
              <Newspaper className="h-3.5 w-3.5 shrink-0" /> Public News &amp; Media
            </span>
          </div>

          {/* View Mode Toggle */}
          <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700">
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              aria-label="Grid View"
              aria-pressed={viewMode === 'grid'}
              className={cn(
                'min-h-[44px] min-w-[44px] h-11 w-11 flex items-center justify-center rounded-lg transition-all',
                viewMode === 'grid'
                  ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-700'
              )}
              title="Grid View"
            >
              <LayoutGrid className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              aria-label="Table View"
              aria-pressed={viewMode === 'table'}
              className={cn(
                'min-h-[44px] min-w-[44px] h-11 w-11 flex items-center justify-center rounded-lg transition-all',
                viewMode === 'table'
                  ? 'bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-700'
              )}
              title="Table View"
            >
              <TableIcon className="h-4 w-4" />
            </button>
          </div>

          <Button
            onClick={() => handleOpenModal()}
            className="min-h-[44px] h-auto py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold shadow-sm flex items-center justify-center gap-2 flex-1 sm:flex-initial"
          >
            <Plus className="h-4 w-4 shrink-0" /> Compose Article
          </Button>
        </div>
      </div>

      {/* Metrics Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[10px] sm:text-xs font-semibold text-slate-500 uppercase tracking-normal sm:tracking-wider">Total Articles</p>
          <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-slate-900 dark:text-white mt-1">{news.length}</h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">Published stories</p>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[10px] sm:text-xs font-semibold text-slate-500 uppercase tracking-normal sm:tracking-wider">Live on Portal</p>
          <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-emerald-600 dark:text-emerald-400 mt-1">
            {news.filter((n) => n.isActive).length}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">Publicly visible</p>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[10px] sm:text-xs font-semibold text-slate-500 uppercase tracking-normal sm:tracking-wider">Campus Events</p>
          <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-indigo-600 dark:text-indigo-400 mt-1">
            {news.filter((n) => n.category === 'event').length}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">Events coverage</p>
        </div>

        <div className="p-3.5 sm:p-4 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[10px] sm:text-xs font-semibold text-slate-500 uppercase tracking-normal sm:tracking-wider">Academic News</p>
          <h3 className="text-xl sm:text-2xl font-bold tabular-nums text-amber-600 dark:text-amber-400 mt-1">
            {news.filter((n) => n.category === 'academic').length}
          </h3>
          <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 truncate">Achievements &amp; updates</p>
        </div>
      </div>

      {/* Grid View */}
      {viewMode === 'grid' && (
        news.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-6">
            <EmptyState
              topic="news"
              icon={Newspaper}
              title="No News Articles Published"
              description="Compose your first school press release or campus highlight to feature it here."
              action={
                <Button
                  onClick={() => handleOpenModal()}
                  className="min-h-[44px] h-auto py-2 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center gap-2"
                >
                  <Plus className="h-4 w-4" /> Compose Article
                </Button>
              }
            />
          </div>
        ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
          {news.map((item) => {
            const catConfig = CATEGORIES.find((c) => c.value === item.category) || CATEGORIES[0];

            return (
              <div
                key={item.id}
                className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 overflow-hidden shadow-sm hover:border-emerald-500/40 transition-all flex flex-col justify-between min-w-0"
              >
                <div>
                  {item.imageUrl ? (
                    <div className="aspect-video w-full bg-slate-100 dark:bg-slate-800 overflow-hidden border-b border-slate-100 dark:border-slate-800">
                      <SafeNewsImage
                        src={item.imageUrl}
                        alt={item.title}
                        className="w-full h-full object-cover"
                        fallback={
                          <div className="w-full h-full flex flex-col items-center justify-center text-slate-500 dark:text-slate-400 gap-1.5">
                            <ImageIcon className="h-6 w-6 opacity-60" />
                            <span className="text-[11px] font-medium">Image unavailable</span>
                          </div>
                        }
                      />
                    </div>
                  ) : null}

                  <div className="p-4 sm:p-5 min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                      <span
                        className={cn(
                          'inline-block max-w-full truncate px-2 py-0.5 rounded text-[10px] font-bold uppercase border',
                          catConfig.color
                        )}
                      >
                        {catConfig.label}
                      </span>
                      <span
                        className={cn(
                          'px-2 py-0.5 text-[10px] font-bold uppercase rounded-md border shrink-0',
                          item.isActive
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                            : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-400'
                        )}
                      >
                        {item.isActive ? 'Live' : 'Hidden'}
                      </span>
                    </div>

                    <h3 className="text-sm font-bold text-slate-900 dark:text-white line-clamp-2 leading-snug min-w-0 [overflow-wrap:anywhere]">
                      {item.title}
                    </h3>
                    <p className="text-xs text-slate-500 dark:text-slate-400 line-clamp-3 leading-relaxed mt-2 min-w-0 [overflow-wrap:anywhere]">
                      {item.content}
                    </p>
                  </div>
                </div>

                <div className="p-4 sm:p-5 pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center text-[11px] text-slate-500 dark:text-slate-400 font-mono">
                    <Calendar className="h-3 w-3 mr-1 shrink-0" />
                    {new Date(item.publishedAt).toLocaleDateString()}
                  </div>

                  <div className="flex items-center gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => handleToggleVisibility(item)}
                      className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 dark:text-slate-400 hover:text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/40"
                      title={item.isActive ? 'Hide from public' : 'Publish live'}
                      aria-label={item.isActive ? `Hide ${item.title} from public` : `Publish ${item.title} live`}
                      aria-pressed={item.isActive}
                    >
                      {item.isActive ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => handleOpenModal(item)}
                      className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 dark:text-slate-400 hover:text-indigo-600 hover:bg-slate-100 dark:hover:bg-slate-800"
                      title="Edit Article"
                      aria-label={`Edit ${item.title}`}
                    >
                      <Edit2 className="h-4 w-4" />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setDeleteTarget({ id: item.id, title: item.title })}
                      className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 dark:text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                      title="Delete Article"
                      aria-label={`Delete ${item.title}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
        )
      )}

      {/* Table View */}
      {viewMode === 'table' && (
        <DataTable
          data={news}
          columns={columns}
          searchPlaceholder="Search news by headline, author, or keyword..."
          searchKeys={['title', 'content', 'author']}
          exportFilename="principal_school_news"
          pageSize={10}
          mobileCardRender={(row) => {
            const catConfig = CATEGORIES.find((c) => c.value === row.category) || CATEGORIES[0];
            return (
              <div className="space-y-3 min-w-0">
                <div className="flex items-start gap-3 min-w-0">
                  <div className="h-12 w-12 rounded-xl bg-slate-100 dark:bg-slate-800 flex items-center justify-center shrink-0 border border-slate-200 dark:border-slate-700 text-slate-500 overflow-hidden">
                    <SafeNewsImage
                      src={row.imageUrl}
                      alt={row.title}
                      className="w-full h-full object-cover"
                      fallback={<Newspaper className="h-5 w-5" />}
                    />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5 mb-1">
                      <span className={cn('px-2 py-0.5 rounded text-[10px] font-bold uppercase border', catConfig.color)}>
                        {catConfig.label}
                      </span>
                      <span
                        className={cn(
                          'px-2 py-0.5 text-[10px] font-bold uppercase rounded-md border',
                          row.isActive
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                            : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-400'
                        )}
                      >
                        {row.isActive ? 'Live' : 'Draft'}
                      </span>
                    </div>
                    <h4 className="text-sm font-bold text-slate-900 dark:text-white line-clamp-2 [overflow-wrap:anywhere]">
                      {row.title}
                    </h4>
                  </div>
                </div>

                <p className="text-xs text-slate-500 dark:text-slate-400 line-clamp-2 [overflow-wrap:anywhere]">
                  {row.content}
                </p>

                <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
                  <span className="text-[11px] font-mono text-slate-500 dark:text-slate-400">
                    {new Date(row.publishedAt).toLocaleDateString()}
                  </span>
                  <div className="flex items-center gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => handleToggleVisibility(row)}
                      className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 hover:text-emerald-600"
                      aria-label={row.isActive ? `Hide ${row.title}` : `Publish ${row.title}`}
                    >
                      {row.isActive ? <Eye className="h-4 w-4" /> : <EyeOff className="h-4 w-4" />}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => handleOpenModal(row)}
                      className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 hover:text-indigo-600"
                      aria-label={`Edit ${row.title}`}
                    >
                      <Edit2 className="h-4 w-4" />
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => setDeleteTarget({ id: row.id, title: row.title })}
                      className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-slate-500 hover:text-rose-600"
                      aria-label={`Delete ${row.title}`}
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  </div>
                </div>
              </div>
            );
          }}
        />
      )}

      {/* Compose Article AppModal */}
      <AppModal
        isOpen={isModalOpen}
        onClose={() => !isSubmitting && setIsModalOpen(false)}
        title={editingId ? 'Edit News Article' : 'Publish Portal News'}
        subtitle="Compose an official press release or academic update."
        maxWidth="lg"
      >
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
              Article Headline *
            </label>
            <input
              required
              type="text"
              placeholder="e.g. BLS Students Secure Top 3 Positions in District Science Olympiad"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 font-medium"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                News Classification *
              </label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as NewsItem['category'])}
                className="w-full min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
              >
                <option value="announcement">Announcement</option>
                <option value="academic">Academic News</option>
                <option value="event">Campus Event</option>
                <option value="sports">Sports &amp; Athletics</option>
              </select>
            </div>

            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Featured Image URL or Upload Photo
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  placeholder="https://images.unsplash.com/... or upload local photo"
                  value={imageUrl}
                  onChange={(e) => setImageUrl(e.target.value)}
                  className="flex-1 min-w-0 min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                />
                <label className="min-h-[44px] h-11 px-3 rounded-xl bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 text-xs font-semibold flex items-center gap-1.5 cursor-pointer hover:bg-emerald-100 dark:hover:bg-emerald-900/50 shrink-0">
                  <Upload className="h-3.5 w-3.5 shrink-0" />
                  <span>{isCompressingImage ? '...' : 'Upload'}</span>
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp,image/gif"
                    disabled={isCompressingImage}
                    onChange={handleLocalImageUpload}
                    className="hidden"
                  />
                </label>
                {imageUrl.trim() && (
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => setImageUrl('')}
                    className="min-h-[44px] min-w-[44px] h-11 w-11 p-0 rounded-xl text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/40 shrink-0"
                    title="Remove Image"
                    aria-label="Remove featured image"
                  >
                    <X className="h-4 w-4" />
                  </Button>
                )}
              </div>
            </div>
          </div>

          {imageUrl.trim() && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/50 p-2.5 space-y-1.5">
              <p className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Featured Image Preview
              </p>
              <div className="aspect-video max-h-40 w-full rounded-lg overflow-hidden bg-slate-100 dark:bg-slate-800">
                <SafeNewsImage
                  src={imageUrl.trim()}
                  alt="Preview"
                  className="w-full h-full object-cover"
                  fallback={
                    <div className="w-full h-full flex flex-col items-center justify-center text-rose-600 dark:text-rose-400 gap-1 p-4 text-center">
                      <ImageIcon className="h-6 w-6 opacity-70" />
                      <span className="text-xs font-semibold">Unable to load image from this URL</span>
                    </div>
                  }
                />
              </div>
            </div>
          )}

          <div>
            <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
              Story Body &amp; Content *
            </label>
            <textarea
              required
              rows={5}
              placeholder="Write the full press release, event details, or achievement description..."
              value={content}
              onChange={(e) => setContent(e.target.value)}
              className="w-full rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 resize-none leading-relaxed"
            />
          </div>

          <div className="pt-1">
            <label htmlFor="isActiveCheck" className="inline-flex items-center gap-2.5 min-h-[44px] text-xs font-semibold text-slate-700 dark:text-slate-300 cursor-pointer">
              <input
                type="checkbox"
                id="isActiveCheck"
                checked={isActive}
                onChange={(e) => setIsActive(e.target.checked)}
                className="h-4 w-4 rounded border-slate-300 text-emerald-600 focus:ring-emerald-500 shrink-0"
              />
              <span>Publish immediately to public portal</span>
            </label>
          </div>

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
              <Send className="h-4 w-4 shrink-0" />
              {isSubmitting ? 'Publishing...' : editingId ? 'Update Article' : 'Publish Article'}
            </Button>
          </div>
        </form>
      </AppModal>

      {/* Delete News Confirmation Modal */}
      <AppModal
        isOpen={Boolean(deleteTarget)}
        onClose={() => !isDeleting && setDeleteTarget(null)}
        title="Delete News Article"
        subtitle="Confirm permanent removal from the school news portal."
        maxWidth="sm"
      >
        <div className="space-y-4">
          <div className="flex items-start gap-3 p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60">
            <AlertTriangle className="h-5 w-5 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
            <p className="text-xs text-rose-800 dark:text-rose-200 leading-relaxed min-w-0 [overflow-wrap:anywhere]">
              Are you sure you want to delete article <strong className="font-bold">{deleteTarget?.title}</strong>? This action cannot be undone.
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
              {isDeleting ? 'Deleting...' : 'Delete Article'}
            </Button>
          </div>
        </div>
      </AppModal>
    </div>
  );
}
