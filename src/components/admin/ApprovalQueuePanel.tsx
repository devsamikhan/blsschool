import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { User, UserApprovalRequest, UserRole } from '@/types';
import { Button } from '@/components/ui/button';
import { EVENTS, useEventListener } from '@/lib/events';
import { reactiveStore } from '@/lib/reactiveStore';
import {
  executeApprovedRequestAction,
  listApprovalRequests,
  reviewApprovalRequest,
  submitApprovalRequest,
} from '@/lib/security/rbacEngine';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';
import {
  Archive,
  BadgeDollarSign,
  CheckCircle2,
  Clock,
  FilePlus2,
  Percent,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  UserX,
  XCircle,
} from 'lucide-react';

export interface ApprovalQueuePanelProps {
  currentUser?: Pick<User, 'id' | 'name' | 'role' | 'tenantId'> | null;
  tenantId?: string;
  onApprovedAction?: (request: UserApprovalRequest) => void;
  className?: string;
}

type QueueFilter = 'pending' | 'history' | 'all';

const ACTION_META: Record<
  UserApprovalRequest['actionType'],
  { label: string; badgeClass: string; Icon: React.ComponentType<{ className?: string }> }
> = {
  fee_concession_change: {
    label: 'Fee Concession Change',
    badgeClass:
      'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border-amber-200 dark:border-amber-800',
    Icon: Percent,
  },
  salary_change: {
    label: 'Salary / Payroll Change',
    badgeClass:
      'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800',
    Icon: BadgeDollarSign,
  },
  student_strike_off: {
    label: 'Student Strike-Off',
    badgeClass:
      'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300 border-rose-200 dark:border-rose-800',
    Icon: UserX,
  },
  user_archive: {
    label: 'User Archive',
    badgeClass:
      'bg-slate-200 text-slate-800 dark:bg-slate-800 dark:text-slate-200 border-slate-300 dark:border-slate-700',
    Icon: Archive,
  },
  permission_escalation: {
    label: 'Permission Escalation',
    badgeClass:
      'bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300 border-indigo-200 dark:border-indigo-800',
    Icon: ShieldAlert,
  },
};

const APPROVER_ROLES = new Set<UserRole>(['admin', 'principal', 'superadmin']);

function formatTimestamp(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function ApprovalQueuePanel({
  currentUser,
  tenantId,
  onApprovedAction,
  className,
}: ApprovalQueuePanelProps) {
  const effectiveTenantId = tenantId ?? currentUser?.tenantId;
  const reviewerRole: UserRole = currentUser?.role ?? 'admin';
  const reviewerName = currentUser?.name || 'Campus Administrator';
  const canReview = APPROVER_ROLES.has(reviewerRole);

  const [requests, setRequests] = useState<UserApprovalRequest[]>([]);
  const [filter, setFilter] = useState<QueueFilter>('pending');
  const [reviewNotes, setReviewNotes] = useState<Record<string, string>>({});
  const [confirmingRequestId, setConfirmingRequestId] = useState<string | null>(null);
  const [processingRequestId, setProcessingRequestId] = useState<string | null>(null);

  const refreshQueue = useCallback(() => {
    setRequests(listApprovalRequests(effectiveTenantId));
  }, [effectiveTenantId]);

  useEffect(() => {
    refreshQueue();
  }, [refreshQueue]);

  useEventListener(EVENTS.ACTIVITY_LOG_CHANGE, refreshQueue);

  const pendingCount = useMemo(
    () => requests.filter((r) => r.status === 'pending').length,
    [requests]
  );
  const historyCount = useMemo(
    () => requests.filter((r) => r.status !== 'pending').length,
    [requests]
  );

  const visibleRequests = useMemo(() => {
    if (filter === 'pending') return requests.filter((r) => r.status === 'pending');
    if (filter === 'history') return requests.filter((r) => r.status !== 'pending');
    return requests;
  }, [requests, filter]);

  const handleDecision = (requestId: string, decision: 'approved' | 'rejected') => {
    if (processingRequestId) return;
    setProcessingRequestId(requestId);
    try {
      const targetRequest = requests.find((r) => r.id === requestId);
      const updated = reviewApprovalRequest({
        requestId,
        decision,
        reviewerName,
        reviewerRole,
        reviewerId: currentUser?.id,
        reviewNote: reviewNotes[requestId],
        tenantId: effectiveTenantId,
      });
      if (decision === 'approved' && targetRequest?.status === 'pending') {
        // Idempotent fallback if reviewApprovalRequest was stubbed in tests; no-op when already executed atomically.
        executeApprovedRequestAction(targetRequest, effectiveTenantId, reviewerName);
      }
      setReviewNotes((prev) => {
        const next = { ...prev };
        delete next[requestId];
        return next;
      });
      setConfirmingRequestId((prev) => (prev === requestId ? null : prev));
      refreshQueue();
      toast.success(
        `Request ${decision === 'approved' ? 'approved' : 'rejected'} for ${updated.targetUserName}.`
      );
      if (decision === 'approved') {
        onApprovedAction?.(updated);
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Unable to process approval decision.');
    } finally {
      setProcessingRequestId(null);
    }
  };

  const handleCreateDemoRequest = () => {
    if (!import.meta.env.DEV) return;
    const tenantUsers = reactiveStore.getCollection<User>('users', effectiveTenantId);
    const activeStudent = tenantUsers.find(
      (u) => u.role === 'student' && !u.isArchived && u.status !== 'inactive'
    );
    if (!activeStudent) {
      toast.info('Add a student/fee first to create a live demo request');
      return;
    }
    submitApprovalRequest({
      actionType: 'fee_concession_change',
      targetUserId: activeStudent.id,
      targetUserName: activeStudent.name,
      requestedBy: 'Accountant Desk (Demo)',
      requestedById: 'demo-accountant-maker',
      requestedByRole: 'accountant',
      reason: 'Sibling 20% discount verification request',
      payload: { requestedDiscount: 'Sibling 20%' },
      tenantId: effectiveTenantId,
    });
    setFilter('pending');
    refreshQueue();
    toast.info('Sample approval request added to pending queue.');
  };

  return (
    <section
      className={cn(
        'rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 shadow-sm overflow-hidden',
        className
      )}
    >
      {/* Header */}
      <div className="px-4 sm:px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-900/80">
        <div className="flex items-start gap-3 min-w-0">
          <div className="h-10 w-10 rounded-xl bg-indigo-100 dark:bg-indigo-950/70 text-indigo-600 dark:text-indigo-400 flex items-center justify-center shrink-0">
            <ShieldCheck className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-white break-words">
              Approval Queue
            </h3>
            <p className="text-xs text-slate-500 dark:text-slate-400 break-words">
              Fee waivers, salaries, strike-offs &amp; role changes.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {import.meta.env.DEV && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={handleCreateDemoRequest}
              className="min-h-[44px] gap-1.5 text-xs"
            >
              <FilePlus2 className="h-4 w-4 shrink-0" />
              Demo Request
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={refreshQueue}
            aria-label="Refresh approval queue"
            className="min-h-[44px] min-w-[44px] w-11 p-0"
          >
            <RefreshCw className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {/* Filter Tabs */}
      <div
        role="tablist"
        aria-label="Approval queue filters"
        className="px-4 sm:px-5 pt-3 pb-2 border-b border-slate-100 dark:border-slate-800/80 flex flex-wrap gap-2"
      >
        {(
          [
            { id: 'pending', label: `Pending (${pendingCount})` },
            { id: 'history', label: `History (${historyCount})` },
            { id: 'all', label: `All (${requests.length})` },
          ] as const
        ).map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={filter === tab.id}
            onClick={() => setFilter(tab.id)}
            className={cn(
              'min-h-[44px] px-3.5 py-2 rounded-xl text-xs font-semibold tabular-nums whitespace-nowrap transition-colors',
              filter === tab.id
                ? 'bg-indigo-600 text-white shadow-sm'
                : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Body */}
      <div className="p-4 sm:p-5">
        {visibleRequests.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 bg-slate-50/40 dark:bg-slate-900/40 p-8 text-center space-y-1.5">
            <Clock className="h-8 w-8 mx-auto text-slate-400" />
            <div className="text-sm font-semibold text-slate-700 dark:text-slate-200">
              {filter === 'pending'
                ? 'No pending approval requests'
                : 'No approval history recorded yet'}
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
              Submitted requests appear here for Admin or Principal sign-off.
            </p>
          </div>
        ) : (
          <div className="space-y-3">
            {visibleRequests.map((req) => {
              const meta = ACTION_META[req.actionType];
              const ActionIcon = meta.Icon;
              const isPending = req.status === 'pending';
              const isDestructive =
                req.actionType === 'student_strike_off' ||
                req.actionType === 'user_archive' ||
                req.actionType === 'permission_escalation';
              const isConfirming = confirmingRequestId === req.id;
              const isProcessing = processingRequestId === req.id;

              return (
                <div
                  key={req.id}
                  className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-800/40 p-3.5 sm:p-4 space-y-3 min-w-0 shadow-sm transition-colors"
                >
                  <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-2 min-w-0">
                    <div className="space-y-1 min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span
                          className={cn(
                            'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold border',
                            meta.badgeClass
                          )}
                        >
                          <ActionIcon className="h-3.5 w-3.5 shrink-0" />
                          {meta.label}
                        </span>
                        <span
                          className={cn(
                            'inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold uppercase',
                            req.status === 'pending' &&
                              'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300',
                            req.status === 'approved' &&
                              'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300',
                            req.status === 'rejected' &&
                              'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300'
                          )}
                        >
                          {req.status}
                        </span>
                      </div>
                      <div className="text-sm font-bold text-slate-900 dark:text-white break-words">
                        {req.targetUserName}
                      </div>
                      <div className="text-xs text-slate-600 dark:text-slate-300 break-words">
                        {req.reason || 'No justification provided.'}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums break-words">
                        By <span className="font-semibold">{req.requestedBy}</span> (
                        {req.requestedByRole}) &bull; {formatTimestamp(req.requestedAt)}
                      </div>
                    </div>

                    {!isPending && req.reviewedBy && (
                      <div className="text-xs text-slate-500 dark:text-slate-400 sm:text-right sm:max-w-[260px] min-w-0 break-words shrink-0">
                        <div className="break-words">
                          Reviewed by <span className="font-semibold">{req.reviewedBy}</span>
                        </div>
                        <div className="tabular-nums">{formatTimestamp(req.reviewedAt)}</div>
                        {req.reviewNote && (
                          <div className="italic text-slate-600 dark:text-slate-300 mt-0.5 break-words">
                            “{req.reviewNote}”
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {isPending && !canReview && (
                    <div className="pt-2 border-t border-slate-200/70 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-400 flex items-start sm:items-center gap-2 min-w-0">
                      <ShieldAlert className="h-4 w-4 text-amber-500 shrink-0 mt-0.5 sm:mt-0" />
                      <span className="min-w-0 break-words">
                        Awaiting Admin or Principal sign-off.
                      </span>
                    </div>
                  )}

                  {isPending && canReview && (
                    <div className="space-y-2 pt-2 border-t border-slate-200/70 dark:border-slate-800">
                      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                        <input
                          type="text"
                          value={reviewNotes[req.id] || ''}
                          disabled={isProcessing}
                          onChange={(e) =>
                            setReviewNotes((prev) => ({ ...prev, [req.id]: e.target.value }))
                          }
                          placeholder="Review note (optional)"
                          aria-label={`Review note for ${req.targetUserName}`}
                          className="flex-1 min-w-0 min-h-[44px] rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-3 text-base sm:text-sm text-slate-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                        />
                        <div className="flex gap-2">
                          <Button
                            type="button"
                            disabled={isProcessing || isConfirming}
                            onClick={() => {
                              if (isDestructive) {
                                setConfirmingRequestId(req.id);
                              } else {
                                handleDecision(req.id, 'approved');
                              }
                            }}
                            className="min-h-[44px] flex-1 sm:flex-none gap-1.5 bg-emerald-600 hover:bg-emerald-700 text-white whitespace-normal text-center leading-tight"
                          >
                            <CheckCircle2 className="h-4 w-4 shrink-0" />
                            Approve
                          </Button>
                          <Button
                            type="button"
                            variant="destructive"
                            disabled={isProcessing || isConfirming}
                            onClick={() => handleDecision(req.id, 'rejected')}
                            className="min-h-[44px] flex-1 sm:flex-none gap-1.5 whitespace-normal text-center leading-tight"
                          >
                            <XCircle className="h-4 w-4 shrink-0" />
                            Reject
                          </Button>
                        </div>
                      </div>

                      {isDestructive && isConfirming && (
                        <div className="rounded-xl border border-rose-300 dark:border-rose-800 bg-rose-50/80 dark:bg-rose-950/40 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                          <div className="flex items-start gap-2 text-rose-800 dark:text-rose-200 min-w-0">
                            <ShieldAlert className="h-4 w-4 shrink-0 mt-0.5" />
                            <span className="min-w-0 break-words font-semibold">
                              Confirm {meta.label} for {req.targetUserName}?
                            </span>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <Button
                              type="button"
                              variant="outline"
                              disabled={isProcessing}
                              onClick={() => setConfirmingRequestId(null)}
                              className="min-h-[44px] flex-1 sm:flex-none text-xs"
                            >
                              Cancel
                            </Button>
                            <Button
                              type="button"
                              variant="destructive"
                              disabled={isProcessing}
                              onClick={() => handleDecision(req.id, 'approved')}
                              className="min-h-[44px] flex-1 sm:flex-none text-xs whitespace-normal text-center leading-tight"
                            >
                              Confirm Approval
                            </Button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
