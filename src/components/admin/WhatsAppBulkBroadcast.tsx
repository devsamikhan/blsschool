import React, { useMemo, useState, useEffect, useRef } from 'react';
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
} from 'lucide-react';
import { toast } from 'sonner';
import { Class, User } from '@/types';
import { formatPkPhone, normalizeWaDigits } from '@/lib/phoneUtils';
import {
  getWhatsAppActionLabel,
  isDesktopWhatsAppPlatform,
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

const EVENT_TEMPLATES = [
  {
    label: 'School Event',
    text: 'Assalam-o-Alaikum {parentName},\n\nYou are cordially invited to our School Event tomorrow at BLS School.\nStudent: {studentName} ({className})\nTiming: 9:00 AM\n\nRegards,\nBLS Administration',
  },
  {
    label: 'PTM Notice',
    text: 'Assalam-o-Alaikum {parentName},\n\nParent-Teacher Meeting (PTM) is scheduled for {studentName} ({className}). Your presence is requested.\n\nRegards,\nBLS Administration',
  },
  {
    label: 'Holiday Notice',
    text: 'Assalam-o-Alaikum {parentName},\n\nPlease note that BLS School will remain closed tomorrow. Regular classes will resume as scheduled.\n\nRegards,\nBLS Administration',
  },
];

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
  const [selectedClassId, setSelectedClassId] = useState<string>('all');
  const [messageText, setMessageText] = useState(
    'Assalam-o-Alaikum {parentName},\n\nImportant announcement from BLS School regarding {studentName} ({className}):\n\n[Write your event or notice details here]\n\nRegards,\nBLS Administration'
  );
  const [sentKeys, setSentKeys] = useState<Record<string, boolean>>({});
  const [isAutoQueueRunning, setIsAutoQueueRunning] = useState(false);
  const [currentIndex, setCurrentIndex] = useState(0);
  const timerRef = useRef<number | null>(null);

  const classMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of classes) {
      map.set(c.id, `${c.name}${c.section ? ` (${c.section})` : ''}`);
    }
    return map;
  }, [classes]);

  const recipients = useMemo<WhatsAppRecipient[]>(() => {
    const byPhone = new Map<string, WhatsAppRecipient>();

    const filteredStudents =
      selectedClassId === 'all'
        ? students
        : students.filter((s) => s.classId === selectedClassId);

    for (const stu of filteredStudents) {
      const rawPhone = stu.whatsappPhone || stu.phone || '';
      const waDigits = normalizeWaDigits(rawPhone);
      if (!waDigits) continue;

      const clsName = (stu.classId && classMap.get(stu.classId)) || 'School';
      const existing = byPhone.get(waDigits);
      if (existing) {
        if (!existing.studentNames.includes(stu.name)) {
          existing.studentNames.push(stu.name);
        }
        if (!existing.classNames.includes(clsName)) {
          existing.classNames.push(clsName);
        }
      } else {
        byPhone.set(waDigits, {
          key: waDigits,
          phoneDisplay: formatPkPhone(rawPhone),
          waDigits,
          parentName: stu.fatherName || 'Respected Parent',
          studentNames: [stu.name],
          classNames: [clsName],
        });
      }
    }

    if (selectedClassId === 'all') {
      for (const u of allUsers) {
        if (u.role !== 'parent' || u.status !== 'active') continue;
        const rawPhone = u.whatsappPhone || u.phone || '';
        const waDigits = normalizeWaDigits(rawPhone);
        if (!waDigits || byPhone.has(waDigits)) continue;
        byPhone.set(waDigits, {
          key: waDigits,
          phoneDisplay: formatPkPhone(rawPhone),
          waDigits,
          parentName: u.name || 'Respected Parent',
          studentNames: ['Your Child'],
          classNames: ['BLS School'],
        });
      }
    }

    return Array.from(byPhone.values());
  }, [students, allUsers, selectedClassId, classMap]);

  const buildPersonalizedMessage = (rec: WhatsAppRecipient): string => {
    return messageText
      .replace(/\{parentName\}/gi, rec.parentName)
      .replace(/\{studentName\}/gi, rec.studentNames.join(', '))
      .replace(/\{className\}/gi, rec.classNames.join(', '));
  };

  const openRecipientWhatsApp = (rec: WhatsAppRecipient) => {
    if (!messageText.trim()) {
      toast.error('Please write a message first.');
      return;
    }
    const personalized = buildPersonalizedMessage(rec);
    void openWhatsApp({
      phone: rec.waDigits,
      message: personalized,
      recipientName: rec.parentName,
      requirePhone: true,
    });
    setSentKeys((prev) => ({ ...prev, [rec.key]: true }));
  };

  useEffect(() => {
    if (!isAutoQueueRunning) {
      if (timerRef.current) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
      return;
    }

    if (recipients.length === 0) {
      setIsAutoQueueRunning(false);
      return;
    }

    const launchAt = (idx: number) => {
      if (idx >= recipients.length) {
        setIsAutoQueueRunning(false);
        toast.success(`All ${recipients.length} parent WhatsApp links launched!`);
        return;
      }
      openRecipientWhatsApp(recipients[idx]);
      setCurrentIndex(idx + 1);
    };

    // Launch first immediately, then every 3.5 seconds so popup blockers & WhatsApp Web stay smooth
    launchAt(currentIndex);
    timerRef.current = window.setInterval(() => {
      setCurrentIndex((prevIdx) => {
        if (prevIdx >= recipients.length) {
          setIsAutoQueueRunning(false);
          toast.success(`All ${recipients.length} parent WhatsApp links launched!`);
          return prevIdx;
        }
        openRecipientWhatsApp(recipients[prevIdx]);
        return prevIdx + 1;
      });
    }, 3500);

    return () => {
      if (timerRef.current) {
        window.clearInterval(timerRef.current);
        timerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAutoQueueRunning]);

  const handleCopyAllNumbers = async () => {
    if (recipients.length === 0) {
      toast.error('No valid WhatsApp numbers found.');
      return;
    }
    const text = recipients.map((r) => `+${r.waDigits}`).join('\n');
    try {
      await navigator.clipboard.writeText(text);
      toast.success(`Copied ${recipients.length} WhatsApp numbers to clipboard.`);
    } catch {
      toast.error('Clipboard permission denied.');
    }
  };

  const sentCount = recipients.filter((r) => sentKeys[r.key]).length;

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="h-9 w-9 rounded-xl bg-emerald-100 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 flex items-center justify-center shrink-0">
            <MessageSquare className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-extrabold text-slate-900 dark:text-white">
              Parent WhatsApp Event &amp; Notice Broadcast
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Write any custom message and send to all parents with WhatsApp numbers (deduplicated per family).
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 text-xs font-bold bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300 px-3 py-1.5 rounded-xl border border-emerald-200/80 dark:border-emerald-800 shrink-0">
          <Users className="h-3.5 w-3.5" />
          <span>
            {recipients.length} Parents Ready ({sentCount} Launched)
          </span>
        </div>
      </div>

      <div className="flex items-start gap-2 rounded-xl bg-amber-50/80 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/60 p-3 text-xs text-amber-900 dark:text-amber-200">
        <Info className="h-4 w-4 shrink-0 mt-0.5 text-amber-600" />
        <span>
          Per WhatsApp policy, silent background bulk messaging is only available through the paid Meta WhatsApp Business API. Here, the <strong>1-Click Broadcast Queue</strong> opens each parent&apos;s personalized chat at 3.5-second intervals ({isDesktopWhatsAppPlatform() ? 'directly in WhatsApp Web in your default browser' : 'in your WhatsApp app / browser'}), or click <strong>Copy Numbers</strong> to paste into a WhatsApp Broadcast List on your phone.
        </span>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <div className="lg:col-span-2 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Custom Message ({'{parentName}'}, {'{studentName}'}, {'{className}'})
            </label>
            <div className="flex flex-wrap gap-1.5">
              {EVENT_TEMPLATES.map((tpl) => (
                <button
                  key={tpl.label}
                  type="button"
                  onClick={() => setMessageText(tpl.text)}
                  className="min-h-[44px] sm:min-h-[32px] px-3 py-1.5 rounded-lg text-[11px] font-semibold bg-slate-100 hover:bg-slate-200 dark:bg-slate-800 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 transition-colors"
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

          <div className="flex flex-wrap items-center gap-2.5">
            <select
              value={selectedClassId}
              onChange={(e) => {
                setSelectedClassId(e.target.value);
                setCurrentIndex(0);
                setIsAutoQueueRunning(false);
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

            {!isAutoQueueRunning ? (
              <Button
                type="button"
                disabled={recipients.length === 0 || !messageText.trim()}
                onClick={() => {
                  if (currentIndex >= recipients.length) setCurrentIndex(0);
                  setIsAutoQueueRunning(true);
                }}
                className="min-h-[44px] rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-bold gap-2"
              >
                <Play className="h-4 w-4" />
                <span>
                  {currentIndex > 0 && currentIndex < recipients.length
                    ? `Resume Queue (${currentIndex}/${recipients.length})`
                    : `Start 1-Click Broadcast (${recipients.length})`}
                </span>
              </Button>
            ) : (
              <Button
                type="button"
                variant="destructive"
                onClick={() => setIsAutoQueueRunning(false)}
                className="min-h-[44px] rounded-xl text-xs font-bold gap-2"
              >
                <Pause className="h-4 w-4" />
                <span>Pause Queue ({currentIndex}/{recipients.length})</span>
              </Button>
            )}

            <Button
              type="button"
              variant="outline"
              onClick={handleCopyAllNumbers}
              disabled={recipients.length === 0}
              className="min-h-[44px] rounded-xl text-xs font-semibold gap-1.5"
            >
              <Copy className="h-3.5 w-3.5" /> <span>Copy Numbers</span>
            </Button>

            {sentCount > 0 && (
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setSentKeys({});
                  setCurrentIndex(0);
                  setIsAutoQueueRunning(false);
                }}
                className="min-h-[44px] rounded-xl text-xs font-semibold gap-1"
              >
                <RotateCcw className="h-3.5 w-3.5" /> Reset
              </Button>
            )}
          </div>
        </div>

        <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden flex flex-col max-h-72">
          <div className="px-3 py-2 bg-slate-50 dark:bg-slate-800/60 border-b border-slate-200 dark:border-slate-800 text-[11px] font-bold uppercase tracking-wider text-slate-500">
            Target Parents ({recipients.length})
          </div>
          <div className="divide-y divide-slate-100 dark:divide-slate-800 overflow-y-auto flex-1 min-h-0">
            {recipients.length === 0 ? (
              <p className="p-4 text-xs text-slate-500 text-center">
                No active parents/students with valid WhatsApp numbers in this selection.
              </p>
            ) : (
              recipients.map((rec) => (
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
                    variant={sentKeys[rec.key] ? 'secondary' : 'outline'}
                    onClick={() => openRecipientWhatsApp(rec)}
                    title={getWhatsAppActionLabel('Send via')}
                    className="min-h-[44px] h-auto py-2 px-3 text-[11px] font-semibold shrink-0 gap-1"
                  >
                    {sentKeys[rec.key] ? (
                      <>
                        <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600" /> Opened
                      </>
                    ) : (
                      <>
                        <Send className="h-3 w-3" /> Send
                      </>
                    )}
                  </Button>
                </div>
              ))
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
