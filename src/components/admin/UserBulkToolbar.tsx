import React, { useMemo } from 'react';
import { Class, User, UserRole } from '@/types';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Archive,
  CameraOff,
  ChevronDown,
  Download,
  FileWarning,
  FolderInput,
  IdCard,
  KeyRound,
  Link2Off,
  MessageCircle,
  MessageSquareOff,
  PowerOff,
  RotateCcw,
  Search,
  UserCheck,
  X,
} from 'lucide-react';
import { cn } from '@/lib/utils';

export type DirectoryStatusFilter = 'all' | 'active' | 'inactive' | 'archived';

export type DirectoryQuickFlag =
  | 'all'
  | 'missing_docs'
  | 'missing_photo'
  | 'unlinked_parent'
  | 'missing_whatsapp';

export interface DirectoryFilters {
  searchQuery: string;
  roleFilter: 'all' | UserRole;
  statusFilter: DirectoryStatusFilter;
  quickFlag: DirectoryQuickFlag;
  classFilter: 'all' | string;
}

export const DEFAULT_DIRECTORY_FILTERS: DirectoryFilters = {
  searchQuery: '',
  roleFilter: 'all',
  statusFilter: 'all',
  quickFlag: 'all',
  classFilter: 'all',
};

export interface DirectoryCounts {
  total: number;
  active: number;
  inactive: number;
  archived: number;
  missing_docs: number;
  missing_photo: number;
  unlinked_parent: number;
  missing_whatsapp: number;
}

function buildLinkedStudentIdSet(users: User[]): Set<string> {
  const linked = new Set<string>();
  for (const user of users) {
    if (user.role === 'parent' && !user.isArchived && Array.isArray(user.studentIds)) {
      for (const sid of user.studentIds) {
        if (sid) linked.add(sid);
      }
    }
  }
  return linked;
}

export function matchesQuickFlag(
  user: User,
  flag: DirectoryQuickFlag,
  linkedStudentIds: Set<string>
): boolean {
  if (flag === 'all') return true;
  if (flag === 'missing_photo') {
    return !user.profilePic || !user.profilePic.trim();
  }
  if (flag === 'missing_whatsapp') {
    return !user.whatsappPhone || !user.whatsappPhone.trim();
  }
  if (flag === 'missing_docs') {
    if (user.role !== 'student') return false;
    const docs = user.documents;
    return (
      !docs ||
      !docs.schoolCertAttached ||
      !docs.formBAttached ||
      !docs.fatherCnicAttached ||
      !docs.picsAttached
    );
  }
  if (flag === 'unlinked_parent') {
    if (user.role === 'parent') {
      return !user.studentIds || user.studentIds.length === 0;
    }
    if (user.role === 'student') {
      return !linkedStudentIds.has(user.id);
    }
    return false;
  }
  return true;
}

export function matchesStatusFilter(user: User, statusFilter: DirectoryStatusFilter): boolean {
  if (statusFilter === 'all') return true;
  if (statusFilter === 'archived') return Boolean(user.isArchived);
  if (statusFilter === 'active') return !user.isArchived && user.status === 'active';
  if (statusFilter === 'inactive') return !user.isArchived && user.status === 'inactive';
  return true;
}

/**
 * Pure filter helper for the Admin User Directory supporting text search, role,
 * lifecycle status (including archived), class assignment, and smart audit flags.
 */
export function filterDirectoryUsers(users: User[], filters: DirectoryFilters): User[] {
  const query = (filters.searchQuery || '').trim().toLowerCase();
  const linkedStudentIds = buildLinkedStudentIdSet(users);

  return users.filter((user) => {
    if (filters.roleFilter !== 'all' && user.role !== filters.roleFilter) {
      return false;
    }

    if (!matchesStatusFilter(user, filters.statusFilter)) {
      return false;
    }

    if (filters.classFilter !== 'all') {
      if (filters.classFilter === 'unassigned') {
        if (user.classId) return false;
      } else if (user.classId !== filters.classFilter) {
        return false;
      }
    }

    if (!matchesQuickFlag(user, filters.quickFlag, linkedStudentIds)) {
      return false;
    }

    if (query) {
      const searchableValues = [
        user.name,
        user.regNo,
        user.schoolId,
        user.phone,
        user.whatsappPhone,
        user.email,
        user.fatherName,
        user.fatherCnic,
      ];
      const matchesQuery = searchableValues.some(
        (val) => typeof val === 'string' && val.toLowerCase().includes(query)
      );
      if (!matchesQuery) return false;
    }

    return true;
  });
}

export function computeDirectoryCounts(users: User[], linkSourceUsers: User[] = users): DirectoryCounts {
  const linkedStudentIds = buildLinkedStudentIdSet(linkSourceUsers);
  let active = 0;
  let inactive = 0;
  let archived = 0;
  let missing_docs = 0;
  let missing_photo = 0;
  let unlinked_parent = 0;
  let missing_whatsapp = 0;

  for (const u of users) {
    if (u.isArchived) archived += 1;
    else if (u.status === 'active') active += 1;
    else inactive += 1;

    if (matchesQuickFlag(u, 'missing_docs', linkedStudentIds)) missing_docs += 1;
    if (matchesQuickFlag(u, 'missing_photo', linkedStudentIds)) missing_photo += 1;
    if (matchesQuickFlag(u, 'unlinked_parent', linkedStudentIds)) unlinked_parent += 1;
    if (matchesQuickFlag(u, 'missing_whatsapp', linkedStudentIds)) missing_whatsapp += 1;
  }

  return {
    total: users.length,
    active,
    inactive,
    archived,
    missing_docs,
    missing_photo,
    unlinked_parent,
    missing_whatsapp,
  };
}

export interface UserBulkToolbarProps {
  users: User[];
  scopedUsers?: User[];
  classes: Class[];
  filters: DirectoryFilters;
  onFiltersChange: (next: DirectoryFilters) => void;
  selectedUserIds: string[];
  hideRoleFilter?: boolean;
  hideClassFilter?: boolean;
  hideArchivedChip?: boolean;
  hideStatusChips?: boolean;
  visibleSelectableIds?: string[];
  onToggleSelectAllVisible?: () => void;
  onPrintIdCards?: (userIds: string[]) => void;
  onBulkActivate?: (userIds: string[]) => void;
  onBulkDeactivate?: (userIds: string[]) => void;
  onBulkArchive?: (userIds: string[]) => void;
  onBulkWhatsAppPass?: (userIds: string[]) => void;
  onBulkResetPass?: (userIds: string[]) => void;
  onBulkAssignClass?: (userIds: string[]) => void;
  onExportCsv?: (userIds: string[]) => void;
  onExportFilteredCsv?: () => void;
  onClearSelection?: () => void;
}

const ROLE_OPTIONS: Array<{ value: 'all' | UserRole; label: string }> = [
  { value: 'all', label: 'All Roles' },
  { value: 'student', label: 'Students' },
  { value: 'teacher', label: 'Teachers' },
  { value: 'parent', label: 'Parents' },
  { value: 'principal', label: 'Principal' },
  { value: 'accountant', label: 'Accountant' },
  { value: 'admin', label: 'Admin' },
];

export function UserBulkToolbar({
  users,
  scopedUsers,
  classes,
  filters,
  onFiltersChange,
  selectedUserIds,
  hideRoleFilter = false,
  hideClassFilter = false,
  hideArchivedChip = false,
  hideStatusChips = false,
  visibleSelectableIds = [],
  onToggleSelectAllVisible,
  onPrintIdCards,
  onBulkActivate,
  onBulkDeactivate,
  onBulkArchive,
  onBulkWhatsAppPass,
  onBulkResetPass,
  onBulkAssignClass,
  onExportCsv,
  onExportFilteredCsv,
  onClearSelection,
}: UserBulkToolbarProps) {
  const counts = useMemo(
    () => computeDirectoryCounts(scopedUsers ?? users, users),
    [scopedUsers, users]
  );

  const updateFilter = <K extends keyof DirectoryFilters>(key: K, value: DirectoryFilters[K]) => {
    onFiltersChange({ ...filters, [key]: value });
  };

  const hasActiveFilters =
    filters.searchQuery.trim() !== '' ||
    (!hideRoleFilter && filters.roleFilter !== 'all') ||
    (!hideStatusChips && filters.statusFilter !== 'all') ||
    filters.quickFlag !== 'all' ||
    (!hideClassFilter && filters.classFilter !== 'all');

  const allVisibleSelected =
    visibleSelectableIds.length > 0 &&
    visibleSelectableIds.every((id) => selectedUserIds.includes(id));

  const statusChips = (
    [
      { key: 'all', label: 'All', count: counts.total },
      { key: 'active', label: 'Active', count: counts.active },
      { key: 'inactive', label: 'Inactive', count: counts.inactive },
      { key: 'archived', label: 'Archived', count: counts.archived },
    ] as const
  ).filter((chip) => !(hideArchivedChip && chip.key === 'archived'));

  const hasExport = Boolean(onExportFilteredCsv);
  const searchColClass =
    hideRoleFilter && hideClassFilter
      ? hasExport
        ? 'sm:col-span-2 lg:col-span-7 xl:col-span-8'
        : 'sm:col-span-2 lg:col-span-10'
      : hideRoleFilter || hideClassFilter
        ? hasExport
          ? 'sm:col-span-2 lg:col-span-4 xl:col-span-5'
          : 'sm:col-span-2 lg:col-span-7'
        : hasExport
          ? 'sm:col-span-2 lg:col-span-12 xl:col-span-4'
          : 'sm:col-span-2 lg:col-span-4';

  const dropdownColClass = hasExport
    ? 'sm:col-span-1 lg:col-span-3 xl:col-span-2'
    : 'sm:col-span-1 lg:col-span-3';

  const controlsColClass =
    !hideRoleFilter && !hideClassFilter
      ? hasExport
        ? 'sm:col-span-2 lg:col-span-6 xl:col-span-4'
        : 'sm:col-span-2 lg:col-span-2'
      : !hideRoleFilter || !hideClassFilter
        ? hasExport
          ? 'sm:col-span-1 lg:col-span-5 xl:col-span-4'
          : 'sm:col-span-1 lg:col-span-2'
        : hasExport
          ? 'sm:col-span-2 lg:col-span-5 xl:col-span-4'
          : 'sm:col-span-2 lg:col-span-2';

  return (
    <div className="space-y-3">
      {/* Search & Dropdown Filters */}
      <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-3.5 shadow-sm space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5">
          {/* Search Box */}
          <div className={cn(searchColClass, 'relative')}>
            <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={filters.searchQuery}
              onChange={(e) => updateFilter('searchQuery', e.target.value)}
              placeholder="Search name, Reg No, School ID, +923..., CNIC..."
              aria-label="Search directory users"
              className="w-full min-h-[44px] pl-9 pr-12 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 text-base sm:text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            {filters.searchQuery && (
              <button
                type="button"
                onClick={() => updateFilter('searchQuery', '')}
                aria-label="Clear search query"
                className="absolute right-0.5 top-1/2 -translate-y-1/2 h-11 w-11 min-h-[44px] min-w-[44px] rounded-xl flex items-center justify-center text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-500"
              >
                <X className="h-4 w-4" />
              </button>
            )}
          </div>

          {/* Role Filter (hidden on role-scoped tabs) */}
          {!hideRoleFilter && (
            <div className={dropdownColClass}>
              <select
                value={filters.roleFilter}
                onChange={(e) => updateFilter('roleFilter', e.target.value as DirectoryFilters['roleFilter'])}
                aria-label="Filter by role"
                className="w-full min-h-[44px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                {ROLE_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Class Filter (hidden on non-student tabs) */}
          {!hideClassFilter && (
            <div className={dropdownColClass}>
              <select
                value={filters.classFilter}
                onChange={(e) => updateFilter('classFilter', e.target.value)}
                aria-label="Filter by class"
                className="w-full min-h-[44px] px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-950 text-sm text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              >
                <option value="all">All Classes</option>
                <option value="unassigned">Unassigned Class</option>
                {classes.map((cls) => (
                  <option key={cls.id} value={cls.id}>
                    {cls.section ? `${cls.name} (${cls.section})` : cls.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          {/* Reset & Optional Export Filtered CSV */}
          <div className={cn(controlsColClass, 'flex flex-wrap items-center justify-end gap-2')}>
            {onExportFilteredCsv && (
              <Button
                type="button"
                variant="outline"
                onClick={onExportFilteredCsv}
                className="flex-1 sm:flex-initial min-h-[44px] px-3 rounded-xl text-xs font-semibold gap-1.5 whitespace-nowrap"
              >
                <Download className="h-4 w-4 shrink-0 text-slate-500 dark:text-slate-400" />
                <span>Export Filtered CSV</span>
              </Button>
            )}
            <Button
              type="button"
              variant="outline"
              disabled={!hasActiveFilters}
              onClick={() => onFiltersChange(DEFAULT_DIRECTORY_FILTERS)}
              className={cn(
                'min-h-[44px] px-3 rounded-xl gap-1.5 whitespace-nowrap',
                !onExportFilteredCsv && 'w-full lg:w-auto'
              )}
              title="Reset all filters"
            >
              <RotateCcw className="h-4 w-4 shrink-0" />
              <span>Reset</span>
            </Button>
          </div>
        </div>

        {/* Status, Select-All & Smart Audit Filter Chips */}
        <div className="flex flex-nowrap overflow-x-auto no-scrollbar sm:flex-wrap items-center gap-2 pb-0.5 sm:pb-0">
          {onToggleSelectAllVisible && visibleSelectableIds.length > 0 && (
            <label className="min-h-[44px] sm:min-h-[38px] shrink-0 whitespace-nowrap px-3 py-1 rounded-full text-xs font-semibold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-700 dark:text-slate-200 inline-flex items-center gap-2 cursor-pointer hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors">
              <input
                type="checkbox"
                checked={allVisibleSelected}
                onChange={onToggleSelectAllVisible}
                className="h-4 w-4 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
              />
              <span>Select All ({visibleSelectableIds.length})</span>
            </label>
          )}

          {/* Status Chips */}
          {!hideStatusChips &&
            statusChips.map((chip) => (
              <button
                key={chip.key}
                type="button"
                onClick={() => updateFilter('statusFilter', chip.key)}
                className={cn(
                  'min-h-[44px] sm:min-h-[38px] shrink-0 whitespace-nowrap px-3 py-1 rounded-full text-xs font-semibold border inline-flex items-center gap-1.5 transition-colors',
                  filters.statusFilter === chip.key
                    ? 'bg-indigo-600 text-white border-indigo-600 shadow-sm'
                    : 'bg-slate-50 dark:bg-slate-800/70 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800'
                )}
              >
                <span>{chip.label}</span>
                <span
                  className={cn(
                    'px-1.5 py-0.5 rounded-full text-[10px] font-bold',
                    filters.statusFilter === chip.key
                      ? 'bg-white/20 text-white'
                      : 'bg-slate-200/80 dark:bg-slate-700 text-slate-700 dark:text-slate-200'
                  )}
                >
                  {chip.count}
                </span>
              </button>
            ))}

          {!hideStatusChips && (
            <span className="h-5 w-px bg-slate-200 dark:bg-slate-700 mx-0.5 shrink-0 hidden sm:inline-block" />
          )}

          {/* Smart Audit Quick-Flag Chips */}
          {(
            [
              {
                key: 'missing_docs',
                label: 'Missing Docs',
                count: counts.missing_docs,
                icon: FileWarning,
              },
              {
                key: 'missing_photo',
                label: 'Missing Photo',
                count: counts.missing_photo,
                icon: CameraOff,
              },
              {
                key: 'unlinked_parent',
                label: 'Unlinked Parent',
                count: counts.unlinked_parent,
                icon: Link2Off,
              },
              {
                key: 'missing_whatsapp',
                label: 'Missing WhatsApp',
                count: counts.missing_whatsapp,
                icon: MessageSquareOff,
              },
            ] as const
          ).map((flag) => {
            const Icon = flag.icon;
            const isSelected = filters.quickFlag === flag.key;
            return (
              <button
                key={flag.key}
                type="button"
                onClick={() =>
                  updateFilter('quickFlag', isSelected ? 'all' : flag.key)
                }
                className={cn(
                  'min-h-[44px] sm:min-h-[38px] shrink-0 whitespace-nowrap px-3 py-1 rounded-full text-xs font-semibold border inline-flex items-center gap-1.5 transition-colors',
                  isSelected
                    ? 'bg-amber-600 text-white border-amber-600 shadow-sm'
                    : 'bg-amber-50/70 dark:bg-amber-950/30 text-amber-800 dark:text-amber-300 border-amber-200 dark:border-amber-800/70 hover:bg-amber-100 dark:hover:bg-amber-950/60',
                  flag.count === 0 && !isSelected && 'opacity-60'
                )}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{flag.label}</span>
                <span
                  className={cn(
                    'px-1.5 py-0.5 rounded-full text-[10px] font-bold',
                    isSelected
                      ? 'bg-white/20 text-white'
                      : 'bg-amber-200/70 dark:bg-amber-900/80 text-amber-900 dark:text-amber-200'
                  )}
                >
                  {flag.count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Floating Fixed Multi-Select Bulk Actions Bar */}
      {selectedUserIds.length > 0 && (
        <div
          role="region"
          aria-label="Bulk user actions"
          className="fixed bottom-[calc(4.75rem+env(safe-area-inset-bottom,0px))] lg:bottom-4 left-1/2 -translate-x-1/2 w-[calc(100%-1.5rem)] max-w-5xl z-40 rounded-2xl border border-slate-700/80 bg-slate-900/95 dark:bg-slate-950/95 text-white px-4 py-3 shadow-2xl backdrop-blur-md flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-7 px-2.5 items-center justify-center rounded-full bg-indigo-500 text-xs font-bold tabular-nums whitespace-nowrap">
              {selectedUserIds.length} selected
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              className="min-h-[44px] bg-indigo-600 hover:bg-indigo-500 text-white gap-1.5 rounded-xl"
              onClick={() => onPrintIdCards?.(selectedUserIds)}
            >
              <IdCard className="h-4 w-4" />
              Print ID Cards ({selectedUserIds.length})
            </Button>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="min-h-[44px] border-slate-600 bg-slate-800 text-slate-100 hover:bg-slate-700 gap-1.5 rounded-xl"
                >
                  <UserCheck className="h-4 w-4" />
                  <span>Status</span>
                  <ChevronDown className="h-3.5 w-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-44">
                <DropdownMenuItem
                  onClick={() => onBulkActivate?.(selectedUserIds)}
                  className="gap-2 cursor-pointer text-emerald-600 dark:text-emerald-400 font-medium"
                >
                  <UserCheck className="h-4 w-4" />
                  <span>Activate Selected</span>
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => onBulkDeactivate?.(selectedUserIds)}
                  className="gap-2 cursor-pointer text-amber-600 dark:text-amber-400 font-medium"
                >
                  <PowerOff className="h-4 w-4" />
                  <span>Deactivate Selected</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="min-h-[44px] border-slate-600 bg-slate-800 text-slate-100 hover:bg-slate-700 gap-1.5 rounded-xl"
                >
                  <span>More</span>
                  <ChevronDown className="h-3.5 w-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                {onBulkResetPass && (
                  <DropdownMenuItem
                    onClick={() => onBulkResetPass(selectedUserIds)}
                    className="gap-2 cursor-pointer"
                  >
                    <KeyRound className="h-4 w-4 shrink-0" />
                    <span>
                      Reset Password
                      {selectedUserIds.length > 1 && (
                        <span className="ml-1 text-[10px] font-medium text-slate-400">
                          (1st selected)
                        </span>
                      )}
                    </span>
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  onClick={() => onBulkWhatsAppPass?.(selectedUserIds)}
                  className="gap-2 cursor-pointer"
                >
                  <MessageCircle className="h-4 w-4 shrink-0 text-teal-600 dark:text-teal-400" />
                  <span>
                    WhatsApp Pass
                    {selectedUserIds.length > 1 && (
                      <span className="ml-1 text-[10px] font-medium text-slate-400">
                        (1st selected)
                      </span>
                    )}
                  </span>
                </DropdownMenuItem>
                {onBulkAssignClass && (
                  <DropdownMenuItem
                    onClick={() => onBulkAssignClass(selectedUserIds)}
                    className="gap-2 cursor-pointer"
                  >
                    <FolderInput className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
                    <span>Assign Class</span>
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem
                  onClick={() => onExportCsv?.(selectedUserIds)}
                  className="gap-2 cursor-pointer"
                >
                  <Download className="h-4 w-4 shrink-0" />
                  <span>Export CSV</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={() => onBulkArchive?.(selectedUserIds)}
                  className="gap-2 cursor-pointer text-rose-600 dark:text-rose-400 font-medium"
                >
                  <Archive className="h-4 w-4 shrink-0" />
                  <span>Archive</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>

            <Button
              type="button"
              size="sm"
              variant="ghost"
              aria-label="Clear selection"
              className="min-h-[44px] text-slate-300 hover:text-white hover:bg-slate-800 gap-1 rounded-xl"
              onClick={() => onClearSelection?.()}
            >
              <X className="h-4 w-4" />
              <span className="hidden min-[420px]:inline">Clear</span>
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
