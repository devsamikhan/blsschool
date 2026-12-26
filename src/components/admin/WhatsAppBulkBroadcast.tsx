import React, { useMemo, useState, useEffect, useRef, useCallback } from 'react';
import { Button } from '@/components/ui/button';
import {
  MessageSquare,
  Send,
  Copy,
  CheckCircle2,
  Play,
  Pause,
  RotateCcw,
  Users,
  Info,
  AlertTriangle,
  Search,
  ChevronRight,
} from 'lucide-react';
import { toast } from 'sonner';
import { Class, User } from '@/types';
import { useAuth } from '@/contexts/AuthContext/AuthContext';
import { formatPkPhone } from '@/lib/phoneUtils';
import {
  getWhatsAppActionLabel,
  isDesktopWhatsAppPlatform,
  normalizeWhatsAppPhone,
  openWhatsApp,
} from '@/lib/whatsapp';

interface WhatsAppRecipient {
  key: string;
  phoneDisplay: string;
  waDigits: string;
  parentName: string;
  studentNames: string[];
  classNames: string[];
}

const UNEDITED_PLACEHOLDER_RE = /\[write your event or notice details here\]/i;
const QUEUE_INTERVAL_MS = 3500;

function pickFirstValidPhone(candidates: Array<string | undefined | null>): {
  raw: string;
  waDigits: string;
} | null {
  for (const candidate of candidates) {
    if (!candidate) continue;
    const waDigits = normalizeWhatsAppPhone(candidate);
    if (waDigits) {
      return { raw: candidate, waDigits };
    }
  }
  return null;
}

function buildTemplates(schoolName: string) {
  return [
    {
      label: 'School Event',
      text: `Assalam-o-Alaikum {parentName},\n\nYou are cordially invited to our School Event tomorrow at ${schoolName}.\nStudent: {studentName} ({className})\nTiming: 9:00 AM\n\nRegards,\n${schoolName} Administration`,
    },
    {
      label: 'PTM Notice',
      text: `Assalam-o-Alaikum {parentName},\n\nParent-Teacher Meeting (PTM) is scheduled for {studentName} ({className}). Your presence is requested.\n\nRegards,\n${schoolName} Administration`,
    },
    {
      label: 'Holiday Notice',
      text: `Assalam-o-Alaikum {parentName},\n\nPlease note that ${schoolName} will remain closed tomorrow. Regular classes will resume as scheduled.\n\nRegards,\n${schoolName} Administration`,
    },
  ];
}

interface WhatsAppBulkBroadcastProps {
  students: User[];
  allUsers: User[];
  classes: Class[];
}

export function WhatsAppBulkBroadcast({
  students,
  allUsers,
  classes,
}: WhatsAppBulkBroadcastProps) {
  const { activeTenant } = useAuth();
  const schoolName = activeTenant?.schoolName?.trim() || 'BLS School';
  const templates = useMemo(() => buildTemplates(schoolName), [schoolName]);

  const [selectedClassId, setSelectedClassId] = useState<string>('all');
  const [recipientQuery, setRecipientQuery] = useState('');
  const [messageText, setMessageText] = useState(
    `Assalam-o-Alaikum {parentName},\n\nImportant announcement from ${schoolName} regarding {studentName} ({className}):\n\n[Write your event or notice details here]\n\nRegards,\n${schoolName} Administration`
  );
  const [sentKeys, setSentKeys] = useState<Record<string, boolean>>({});
  const [failedKeys, setFailedKeys] = useState<Record<string, string>>({});
  const [isAutoQueueRunning, setIsAutoQueueRunning] = useState(false);
  const [currentIndex, setCurrentIndex] = useState(0);

  const timerRef = useRef<number | null>(null);
  const queueRunningRef = useRef(false);
  const consecutiveFailuresRef = useRef(0);
  const sentKeysRef = useRef<Record<string, boolean>>({});
  const messageRef = useRef(messageText);
  const recipientsRef = useRef<WhatsAppRecipient[]>([]);
  const schoolNameRef = useRef(schoolName);

  sentKeysRef.current = sentKeys;
  messageRef.current = messageText;
  schoolNameRef.current = schoolName;

  const classMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of classes) {
      map.set(c.id, `${c.name}${c.section ? ` (${c.section})` : ''}`);
    }
    return map;
  }, [classes]);

  const { recipients, skippedInvalidCount } = useMemo(() => {
    const byPhone = new Map<string, WhatsAppRecipient>();
    // Always deduplicate by user id keeping the latest entry so stale copies can never shadow updates.
    const latestUsersById = new Map<string, User>();
    for (const u of allUsers) {
      if (!u?.id) continue;
      latestUsersById.set(u.id, u);
    }
    const currentUsers = Array.from(latestUsersById.values());

    // Map every studentId to ALL currently active linked parent records (not just the first).
    const activeParentsByStudentId = new Map<string, User[]>();
    for (const u of currentUsers) {
      if (u.role !== 'parent' || u.status !== 'active' || u.isArchived) continue;
      if (Array.isArray(u.studentIds)) {
        for (const sid of u.studentIds) {
          if (!sid) continue;
          const list = activeParentsByStudentId.get(sid);
          if (list) {
            list.push(u);
          } else {
            activeParentsByStudentId.set(sid, [u]);
          }
        }
      }
    }

    // Resolve each student strictly from their latest user record when present in allUsers.
    const seenStudentIds = new Set<string>();
    const filteredStudents: User[] = [];
    for (const rawStu of students) {
      if (!rawStu?.id || seenStudentIds.has(rawStu.id)) continue;
      seenStudentIds.add(rawStu.id);
      const stu = latestUsersById.get(rawStu.id) || rawStu;
      if (stu.isArchived || stu.status === 'inactive') continue;
      if (selectedClassId !== 'all' && stu.classId !== selectedClassId) continue;
      filteredStudents.push(stu);
    }

    let invalidCount = 0;
    const skippedStudentIds = new Set<string>();
    const skippedLinkedParentIds = new Set<string>();

    for (const stu of filteredStudents) {
      const linkedParents = activeParentsByStudentId.get(stu.id) || [];
      const phoneCandidates: Array<string | undefined | null> = [
        stu.whatsappPhone,
        stu.phone,
        ...linkedParents.flatMap((p) => [p.whatsappPhone, p.phone]),
      ];
      const validPhone = pickFirstValidPhone(phoneCandidates);
      if (!validPhone) {
        if (!skippedStudentIds.has(stu.id)) {
          skippedStudentIds.add(stu.id);
          invalidCount += 1;
        }
        for (const lp of linkedParents) {
          if (lp.id) skippedLinkedParentIds.add(lp.id);
        }
        continue;
      }

      const clsName = (stu.classId && classMap.get(stu.classId)) || schoolName;
      const preferredParentName =
        stu.fatherName?.trim() ||
        linkedParents.find((p) => p.name?.trim())?.name?.trim() ||
        'Respected Parent';
      const existing = byPhone.get(validPhone.waDigits);
      if (existing) {
        if (!existing.studentNames.includes(stu.name)) {
          existing.studentNames.push(stu.name);
        }
        if (!existing.classNames.includes(clsName)) {
          existing.classNames.push(clsName);
        }
        if (existing.parentName === 'Respected Parent' && preferredParentName !== 'Respected Parent') {
          existing.parentName = preferredParentName;
        }
      } else {
        byPhone.set(validPhone.waDigits, {
          key: validPhone.waDigits,
          phoneDisplay: formatPkPhone(validPhone.raw),
          waDigits: validPhone.waDigits,
          parentName: preferredParentName,
          studentNames: [stu.name],
          classNames: [clsName],
        });
      }
    }

    if (selectedClassId === 'all') {
      for (const u of currentUsers) {
        if (u.role !== 'parent' || u.status !== 'active' || u.isArchived) continue;
        const validPhone = pickFirstValidPhone([u.whatsappPhone, u.phone]);
        if (!validPhone) {
          const isLinkedToSkippedStudent =
            skippedLinkedParentIds.has(u.id) ||
            (Array.isArray(u.studentIds) &&
              u.studentIds.some((sid) => skippedStudentIds.has(sid)));
          if (!isLinkedToSkippedStudent) {
            skippedLinkedParentIds.add(u.id);
            invalidCount += 1;
          }
          continue;
        }
        if (byPhone.has(validPhone.waDigits)) continue;
        byPhone.set(validPhone.waDigits, {
          key: validPhone.waDigits,
          phoneDisplay: formatPkPhone(validPhone.raw),
          waDigits: validPhone.waDigits,
          parentName: u.name?.trim() || 'Respected Parent',
          studentNames: ['Your Child'],
          classNames: [schoolName],
        });
      }
    }

    return {
      recipients: Array.from(byPhone.values()),
      skippedInvalidCount: invalidCount,
    };
  }, [students, allUsers, selectedClassId, classMap, schoolName]);

  recipientsRef.current = recipients;

  const visibleRecipients = useMemo(() => {
    const q = recipientQuery.trim().toLowerCase();
    if (!q) return recipients;
    return recipients.filter(
      (r) =>
        r.parentName.toLowerCase().includes(q) ||
        r.waDigits.includes(q.replace(/\D/g, '') || '__nomatch__') ||
        r.phoneDisplay.toLowerCase().includes(q) ||
        r.studentNames.some((n) => n.toLowerCase().includes(q)) ||
        r.classNames.some((c) => c.toLowerCase().includes(q))
    );
  }, [recipients, recipientQuery]);

  const buildPersonalizedMessage = useCallback(
    (rec: WhatsAppRecipient, template: string = messageRef.current): string => {
      return template
        .replace(/\{parentName\}/gi, rec.parentName)
        .replace(/\{studentName\}/gi, rec.studentNames.join(', '))
        .replace(/\{className\}/gi, rec.classNames.join(', '));
    },
    []
  );

  const validateMessageBeforeSend = useCallback((): boolean => {
    const text = messageRef.current.trim();
    if (!text) {
      toast.error('Please write a message first.');
      return false;
    }
    if (UNEDITED_PLACEHOLDER_RE.test(text)) {
      toast.warning(
        'Please replace "[Write your event or notice details here]" with your actual notice before sending.'
      );
      return false;
    }
    return true;
  }, []);

  const stopQueue = useCallback(() => {
    queueRunningRef.current = false;
    setIsAutoQueueRunning(false);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => {
      stopQueue();
    };
  }, [stopQueue]);

  useEffect(() => {
    if (recipients.length === 0) {
      if (queueRunningRef.current) stopQueue();
      setCurrentIndex(0);
    } else if (currentIndex > recipients.length) {
      setCurrentIndex(0);
    }
  }, [recipients.length, currentIndex, stopQueue]);

  const launchRecipientWhatsApp = useCallback(
    async (rec: WhatsAppRecipient, opts?: { silent?: boolean }) => {
      const personalized = buildPersonalizedMessage(rec, messageRef.current);
      const res = await openWhatsApp({
        phone: rec.waDigits,
        message: personalized,
        recipientName: rec.parentName,
        requirePhone: true,
        silent: opts?.silent,
      });

      if (res.opened) {
        setSentKeys((prev) => (prev[rec.key] ? prev : { ...prev, [rec.key]: true }));
        setFailedKeys((prev) => {
          if (!(rec.key in prev)) return prev;
          const next = { ...prev };
          delete next[rec.key];
          return next;
        });
      } else {
        setFailedKeys((prev) => ({
          ...prev,
          [rec.key]: res.reason || 'open_failed',
        }));
      }
      return res;
    },
    [buildPersonalizedMessage]
  );

  const findNextUnsentIndex = useCallback((startIdx: number): number => {
    const list = recipientsRef.current;
    const sent = sentKeysRef.current;
    for (let i = Math.max(0, startIdx); i < list.length; i += 1) {
      if (!sent[list[i].key]) return i;
    }
    return list.length;
  }, []);

  const scheduleQueueStep = useCallback(
    (idx: number) => {
      if (!queueRunningRef.current) return;
      const list = recipientsRef.current;
      const nextIdx = findNextUnsentIndex(idx);

      if (nextIdx >= list.length) {
        stopQueue();
        setCurrentIndex(list.length);
        toast.success(`All ${list.length} parent WhatsApp chats launched!`);
        return;
      }

      const rec = list[nextIdx];
      setCurrentIndex(nextIdx + 1);

      void (async () => {
        const res = await launchRecipientWhatsApp(rec);
        if (!queueRunningRef.current) return;

        if (!res.opened) {
          consecutiveFailuresRef.current += 1;
          if (res.reason === 'popup_blocked') {
            stopQueue();
            setCurrentIndex(nextIdx);
            toast.warning(
              'Queue paused because the browser blocked pop-ups. Allow pop-ups or use "Open Next" (1-click per parent).'
            );
            return;
          }
          if (consecutiveFailuresRef.current >= 2) {
            stopQueue();
            setCurrentIndex(nextIdx);
            toast.error(
              'Queue paused after repeated launch failures. Check your WhatsApp app/browser and resume.'
            );
            return;
          }
        } else {
          consecutiveFailuresRef.current = 0;
        }

        if (nextIdx + 1 >= list.length) {
          stopQueue();
          toast.success(`Finished launching ${list.length} parent WhatsApp chats!`);
          return;
        }

        timerRef.current = window.setTimeout(() => {
          scheduleQueueStep(nextIdx + 1);
        }, QUEUE_INTERVAL_MS);
      })();
    },
    [findNextUnsentIndex, launchRecipientWhatsApp, stopQueue]
  );

  const handleStartQueue = () => {
    if (!validateMessageBeforeSend()) return;
    if (recipients.length === 0) {
      toast.error('No valid WhatsApp numbers found.');
      return;
    }
    const startIdx = findNextUnsentIndex(currentIndex >= recipients.length ? 0 : currentIndex);
    if (startIdx >= recipients.length) {
      toast.info('All parents in this list are already marked opened. Click Reset to send again.');
      return;
    }
    consecutiveFailuresRef.current = 0;
    queueRunningRef.current = true;
    setIsAutoQueueRunning(true);
    scheduleQueueStep(startIdx);
  };

  const handleOpenNextSingle = async () => {
    if (!validateMessageBeforeSend()) return;
    const nextIdx = findNextUnsentIndex(currentIndex >= recipients.length ? 0 : currentIndex);
    if (nextIdx >= recipients.length) {
      toast.info('All parents in this list have been opened.');
      return;
    }
    const rec = recipients[nextIdx];
    const res = await launchRecipientWhatsApp(rec);
    if (res.opened) {
      setCurrentIndex(nextIdx + 1);
    }
  };

  const handleSingleSend = async (rec: WhatsAppRecipient) => {
    if (!validateMessageBeforeSend()) return;
    await launchRecipientWhatsApp(rec);
  };

  const handleCopyAllNumbers = async () => {
    if (recipients.length === 0) {
      toast.error('No valid WhatsApp numbers found.');
      return;
    }
    const text = recipients.map((r) => `+${r.waDigits}`).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`Copied ${recipients.length} valid WhatsApp numbers.`);
    } catch {
      toast.error('Clipboard permission denied.');
    }
  };

  const handleCopyMessage = async () => {
    const sample = recipients[0];
    const preview = sample ? buildPersonalizedMessage(sample, messageText) : messageText;
    try {
      await navigator.clipboard.writeText(preview);
      toast.success('Message text copied to clipboard.');
    } catch {
      toast.error('Clipboard permission denied.');
    }
  };

  const sentCount = recipients.filter((r) => sentKeys[r.key]).length;
  const failedCount = recipients.filter((r) => Boolean(failedKeys[r.key]) && !sentKeys[r.key]).length;
  const nextUnsentIdx = findNextUnsentIndex(currentIndex >= recipients.length ? 0 : currentIndex);
  const nextRecipient = nextUnsentIdx < recipients.length ? recipients[nextUnsentIdx] : null;
  const previewRecipient = recipients[0];

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm space-y-4 min-w-0">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="h-9 w-9 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 flex items-center justify-center shrink-0">
            <MessageSquare className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h2 className="text-base font-bold text-slate-900 dark:text-white truncate">
              Parent WhatsApp Broadcast
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Deduplicated per family &middot; Opens in {isDesktopWhatsAppPlatform() ? 'WhatsApp Web' : 'WhatsApp App'}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <div className="flex items-center gap-1.5 text-xs font-bold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 px-3 py-1.5 rounded-xl border border-emerald-200/80 dark:border-emerald-800 tabular-nums">
            <Users className="h-3.5 w-3.5 shrink-0" />
            <span>
              {recipients.length} Ready &middot; {sentCount} Opened
            </span>
          </div>
          {failedCount > 0 && (
            <div className="flex items-center gap-1 text-xs font-bold bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300 px-2.5 py-1.5 rounded-xl border border-rose-200 dark:border-rose-800 tabular-nums">
              <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
              <span>{failedCount} Blocked</span>
            </div>
          )}
        </div>
      </div>

      {skippedInvalidCount > 0 && (
        <div className="flex items-start gap-2 rounded-xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 p-3 text-xs text-amber-900 dark:text-amber-200">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
          <span>
            <strong>{skippedInvalidCount}</strong> unique family/record{skippedInvalidCount === 1 ? '' : 's'} skipped because no valid 10–15 digit WhatsApp/mobile number was found. Update their phone numbers in Users to include them.
          </span>
        </div>
      )}

      <div className="flex items-start gap-2 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 p-3 text-xs text-slate-600 dark:text-slate-300">
        <Info className="h-4 w-4 shrink-0 mt-0.5 text-slate-400" />
        <span>
          Use <strong>Open Next</strong> for popup-blocker-proof 1-click sending (recommended in browsers), <strong>Auto Queue</strong> (3.5s gap — best in Desktop EXE / Android), or <strong>Copy Numbers</strong> for a WhatsApp Broadcast List.
        </span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 space-y-3 min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Message ({'{parentName}'}, {'{studentName}'}, {'{className}'})
            </label>
            <div className="flex flex-wrap gap-1.5">
              {templates.map((tpl) => (
                <button
                  key={tpl.label}
                  type="button"
                  onClick={() => setMessageText(tpl.text)}
                  className="min-h-[44px] sm:min-h-[34px] px-3 py-1 rounded-lg text-[11px] font-semibold bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors"
                >
                  {tpl.label}
                </button>
              ))}
            </div>
          </div>

          <textarea
            rows={5}
            value={messageText}
            onChange={(e) => setMessageText(e.target.value)}
            placeholder="Write your custom WhatsApp announcement here..."
            className="w-full rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-3 text-sm text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 outline-none"
          />

          {previewRecipient && (
            <div className="rounded-xl bg-emerald-50/60 dark:bg-emerald-950/20 border border-emerald-200/70 dark:border-emerald-800/60 p-3 space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                  Preview &middot; {previewRecipient.parentName} (+{previewRecipient.waDigits})
                </span>
                <button
                  type="button"
                  onClick={() => void handleCopyMessage()}
                  className="text-[11px] font-semibold text-emerald-700 dark:text-emerald-300 hover:underline inline-flex items-center gap-1"
                >
                  <Copy className="h-3 w-3" /> Copy text
                </button>
              </div>
              <p className="text-xs text-slate-700 dark:text-slate-200 whitespace-pre-wrap break-words max-h-24 overflow-y-auto">
                {buildPersonalizedMessage(previewRecipient, messageText)}
              </p>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={selectedClassId}
              onChange={(e) => {
                setSelectedClassId(e.target.value);
                setCurrentIndex(0);
                setSentKeys({});
                setFailedKeys({});
                stopQueue();
              }}
              className="min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white"
            >
              <option value="all">All Classes &amp; Parents ({students.length} students)</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  Class {c.name}{c.section ? ` (${c.section})` : ''}
                </option>
              ))}
            </select>

            <Button
              type="button"
              disabled={!nextRecipient || !messageText.trim() || isAutoQueueRunning}
              onClick={() => void handleOpenNextSingle()}
              className="min-h-[44px] rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold gap-1.5"
            >
              <ChevronRight className="h-4 w-4" />
              <span>
                {nextRecipient
                  ? `Open Next (${sentCount + 1}/${recipients.length})`
                  : 'All Opened'}
              </span>
            </Button>

            {!isAutoQueueRunning ? (
              <Button
                type="button"
                variant="outline"
                disabled={!nextRecipient || !messageText.trim()}
                onClick={handleStartQueue}
                className="min-h-[44px] rounded-xl text-xs font-bold gap-1.5"
              >
                <Play className="h-3.5 w-3.5" />
                <span>
                  {sentCount > 0 && nextRecipient
                    ? `Resume Queue (${recipients.length - sentCount} left)`
                    : `Auto Queue (${recipients.length})`}
                </span>
              </Button>
            ) : (
              <Button
                type="button"
                variant="destructive"
                onClick={stopQueue}
                className="min-h-[44px] rounded-xl text-xs font-bold gap-1.5"
              >
                <Pause className="h-4 w-4" />
                <span>Pause ({sentCount}/{recipients.length})</span>
              </Button>
            )}

            <Button
              type="button"
              variant="outline"
              onClick={() => void handleCopyAllNumbers()}
              disabled={recipients.length === 0}
              className="min-h-[44px] rounded-xl text-xs font-semibold gap-1.5"
            >
              <Copy className="h-3.5 w-3.5" /> <span>Copy Numbers</span>
            </Button>

            {(sentCount > 0 || failedCount > 0) && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  stopQueue();
                  setSentKeys({});
                  setFailedKeys({});
                  setCurrentIndex(0);
                }}
                className="min-h-[44px] rounded-xl text-xs font-semibold gap-1"
              >
                <RotateCcw className="h-3.5 w-3.5" /> Reset
              </Button>
            )}
          </div>
        </div>

        <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden flex flex-col max-h-96 min-w-0">
          <div className="p-2.5 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 space-y-2">
            <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500">
              Target Parents ({visibleRecipients.length}
              {recipientQuery.trim() ? ` / ${recipients.length}` : ''})
            </div>
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={recipientQuery}
                onChange={(e) => setRecipientQuery(e.target.value)}
                placeholder="Search parent, child, phone..."
                className="w-full min-h-[44px] sm:min-h-0 sm:h-9 pl-8 pr-2.5 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs text-slate-900 dark:text-white outline-none focus:ring-2 focus:ring-emerald-500"
              />
            </div>
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 overflow-y-auto flex-1 min-h-0">
            {visibleRecipients.length === 0 ? (
              <p className="p-4 text-xs text-slate-500 text-center">
                {recipients.length === 0
                  ? 'No active parents/students with valid WhatsApp numbers.'
                  : 'No recipients match your search.'}
              </p>
            ) : (
              visibleRecipients.map((rec) => {
                const isSent = Boolean(sentKeys[rec.key]);
                const isFailed = Boolean(failedKeys[rec.key]) && !isSent;
                return (
                  <div
                    key={rec.key}
                    className="px-3 py-2 flex items-center justify-between gap-2 text-xs hover:bg-slate-50 dark:hover:bg-slate-800/40"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-slate-900 dark:text-white truncate">
                        {rec.parentName}
                      </div>
                      <div className="text-[11px] text-slate-500 truncate">
                        +{rec.waDigits} &bull; {rec.studentNames.join(', ')}
                      </div>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant={isSent ? 'secondary' : isFailed ? 'destructive' : 'outline'}
                      onClick={() => void handleSingleSend(rec)}
                      title={getWhatsAppActionLabel('Send via')}
                      className="min-h-[44px] sm:min-h-[38px] h-auto py-1.5 px-3 text-[11px] font-semibold shrink-0 gap-1"
                    >
                      {isSent ? (
                        <>
                          <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" /> Opened
                        </>
                      ) : isFailed ? (
                        <>
                          <AlertTriangle className="h-3.5 w-3.5" /> Retry
                        </>
                      ) : (
                        <>
                          <Send className="h-3 w-3" /> Send
                        </>
                      )}
                    </Button>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
