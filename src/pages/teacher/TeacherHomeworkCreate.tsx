import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { Class, Homework, TeacherClass } from '../../types';
import {
  getTeacherClasses,
  getAllClasses,
  createHomework,
  updateHomework,
  deleteHomework,
  getAllUsers,
  getAllHomework,
} from '../../lib/api';
import {
  AssignedTeacherClass,
  compressImageFileToDataUrl,
  resolveTeacherClassesAndActiveStudents,
  todayLocalYmd,
} from '../../lib/teacher/teacherScope';
import { EVENTS, useEventListener } from '../../lib/events';
import {
  getConfiguredGeminiApiKey,
  summarizeHomeworkImageWithGemini,
} from '../../lib/ai/geminiHomeworkSummarizer';
import { incrementTenantAiUsage } from '../../lib/saas/tenantManager';
import { Button } from '../../components/ui/button';
import { AppModal } from '../../components/common/AppModal';
import { toast } from 'sonner';
import {
  ArrowLeft,
  BookOpen,
  Calendar,
  FileText,
  Upload,
  CheckCircle2,
  X,
  Send,
  Award,
  FileUp,
  Image as ImageIcon,
  Sparkles,
  Users,
  Clock,
  ChevronRight,
  Plus,
  LayoutDashboard,
  AlertCircle,
  Camera,
  Pencil,
  Trash2,
  Copy,
  RotateCcw,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { Skeleton } from '../../components/ui/SkeletonLoader';
import { BLS_OFFICIAL_SUBJECTS } from '../../lib/constants';

const FALLBACK_SUBJECTS = [...BLS_OFFICIAL_SUBJECTS];
const MAX_UPLOAD_BYTES = 8 * 1024 * 1024; // 8 MB raw file input ceiling before compression
const MAX_INLINE_DATA_URL_CHARS = 400_000; // ~400 KB base64 safe cap for offline localStorage sync

function getHomeworkEntryDate(hw: Homework): string {
  if (hw.diaryDate?.trim()) return hw.diaryDate.trim();
  if (hw.createdAt) {
    const parsed = new Date(hw.createdAt);
    if (!Number.isNaN(parsed.getTime())) {
      return todayLocalYmd(parsed);
    }
  }
  return '';
}

const DIARY_QUICK_TEMPLATES: { label: string; text: string }[] = [
  {
    label: 'Reading + Written CW/HW',
    text: 'Read Chapter/Page ___ carefully. Complete Q___–Q___ neatly in homework notebook.',
  },
  {
    label: 'Revision & Test Prep',
    text: 'Revise Chapter/Unit ___ thoroughly for upcoming class test.',
  },
  {
    label: 'Worksheet Practice',
    text: 'Complete the attached worksheet and submit it in the next class.',
  },
  {
    label: 'Memorization / Recitation',
    text: 'Learn and memorize ___ by heart for oral recitation tomorrow.',
  },
];

const getLocalDateString = () => todayLocalYmd();
const getLocalTomorrowString = () => todayLocalYmd(new Date(Date.now() + 86400000));

export function TeacherHomeworkCreate() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const urlClassId = searchParams.get('classId') || '';
  const urlEditId = searchParams.get('editId') || '';

  const [assignedClasses, setAssignedClasses] = useState<AssignedTeacherClass[]>([]);
  const [todayHomeworks, setTodayHomeworks] = useState<Homework[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Step 1 (Class Picker) -> Step 2 (Form for selected Class)
  const [classId, setClassId] = useState(urlClassId);
  const [diaryDate, setDiaryDate] = useState(getLocalDateString);
  const [subject, setSubject] = useState('');
  const [customSubject, setCustomSubject] = useState('');
  const [showAllSchoolSubjects, setShowAllSchoolSubjects] = useState(false);
  const [title, setTitle] = useState('');
  const [dueDate, setDueDate] = useState(getLocalTomorrowString);
  const [description, setDescription] = useState('');
  const [totalMarksInput, setTotalMarksInput] = useState('10');

  // Edit / Resubmit & Delete states
  const [editingHomeworkId, setEditingHomeworkId] = useState<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [isDeletingId, setIsDeletingId] = useState<string | null>(null);
  const [isScheduleExpanded, setIsScheduleExpanded] = useState(false);
  const [isKeyboardOpen, setIsKeyboardOpen] = useState(false);

  const hasAutoSkippedRef = useRef(false);
  const cameraInputRef = useRef<HTMLInputElement>(null);
  const picInputRef = useRef<HTMLInputElement>(null);
  const docInputRef = useRef<HTMLInputElement>(null);

  // Dual Upload: File attachment + Picture (with Gemini AI summary)
  const [fileAttachment, setFileAttachment] = useState('');
  const [imageDataUrl, setImageDataUrl] = useState('');
  const [imageFileName, setImageFileName] = useState('');
  const [aiSummary, setAiSummary] = useState('');
  const [isSummarizing, setIsSummarizing] = useState(false);

  const hasGeminiKey = Boolean(getConfiguredGeminiApiKey());

  // Post-submit choice modal
  const [postSubmitInfo, setPostSubmitInfo] = useState<{
    subject: string;
    className: string;
    wasResubmitted?: boolean;
  } | null>(null);

  const loadData = useCallback(async () => {
    if (!user) return;
    try {
      const [tClasses, allClasses, allUsers, allHw] = await Promise.all([
        getTeacherClasses(user.id),
        getAllClasses(),
        getAllUsers(),
        getAllHomework(),
      ]);

      const { assignedClasses: mapped } = resolveTeacherClassesAndActiveStudents(
        user,
        allClasses,
        tClasses,
        allUsers
      );

      setAssignedClasses(mapped);
      setTodayHomeworks(allHw);
    } catch {
      toast.error('Failed to load classrooms.');
    } finally {
      setIsLoading(false);
    }
  }, [user]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEventListener(EVENTS.USER_CHANGE, loadData);
  useEventListener(EVENTS.CLASS_CHANGE, loadData);
  useEventListener(EVENTS.HOMEWORK_CHANGE, loadData);

  const uniqueClasses = useMemo(() => {
    const seen = new Set<string>();
    return assignedClasses.filter((c) => {
      const cid = c.classId || c.id;
      if (!cid || seen.has(cid)) return false;
      seen.add(cid);
      return true;
    });
  }, [assignedClasses]);

  const selectedClass = useMemo(
    () => uniqueClasses.find((c) => (c.classId || c.id) === classId),
    [uniqueClasses, classId]
  );

  const { prioritySubjects, allSchoolSubjects } = useMemo(() => {
    const configured = selectedClass?.subjects || [];
    const fromAssigned = selectedClass?.assignedSubjects || [];
    const fromUser = user?.subjects?.filter((s) => s && s !== 'All Subjects') || [];

    const dedupe = (list: string[]) => {
      const seenLower = new Set<string>();
      const out: string[] = [];
      list.forEach((raw) => {
        const clean = raw.trim();
        if (!clean) return;
        const lower = clean.toLowerCase();
        if (!seenLower.has(lower)) {
          seenLower.add(lower);
          out.push(clean);
        }
      });
      return out;
    };

    const prioritized = dedupe([...fromAssigned, ...configured, ...fromUser]);
    const full = dedupe([...prioritized, ...FALLBACK_SUBJECTS]);
    return { prioritySubjects: prioritized, allSchoolSubjects: full };
  }, [selectedClass, user]);

  const classSubjects = useMemo(() => {
    if (prioritySubjects.length === 0 || showAllSchoolSubjects) {
      return allSchoolSubjects;
    }
    return prioritySubjects;
  }, [prioritySubjects, allSchoolSubjects, showAllSchoolSubjects]);

  const editingEntry = useMemo(
    () => (editingHomeworkId ? todayHomeworks.find((h) => h.id === editingHomeworkId) || null : null),
    [editingHomeworkId, todayHomeworks]
  );
  const editingRejectionNote = useMemo(() => {
    if (!editingEntry || editingEntry.approvalStatus !== 'rejected') return '';
    const extra = editingEntry as Homework & { rejectionReason?: string; reviewNote?: string };
    return (extra.rejectionReason || extra.reviewNote || '').trim();
  }, [editingEntry]);

  const loggedSubjectsToday = useMemo(() => {
    const logged = new Set<string>();
    if (!classId || !diaryDate) return logged;
    todayHomeworks.forEach((h) => {
      if (h.approvalStatus === 'rejected') return;
      const entryDate = getHomeworkEntryDate(h);
      if (h.classId === classId && entryDate === diaryDate && h.subject) {
        logged.add(h.subject.trim().toLowerCase());
      }
    });
    return logged;
  }, [todayHomeworks, classId, diaryDate]);

  const classEntriesForDate = useMemo(() => {
    if (!classId || !diaryDate) return [];
    return todayHomeworks
      .filter((h) => {
        const entryDate = getHomeworkEntryDate(h);
        return h.classId === classId && entryDate === diaryDate;
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }, [todayHomeworks, classId, diaryDate]);

  useEffect(() => {
    if (urlClassId) {
      setClassId(urlClassId);
    }
  }, [urlClassId]);

  useEffect(() => {
    if (
      !isLoading &&
      !urlClassId &&
      !urlEditId &&
      !classId &&
      !hasAutoSkippedRef.current &&
      uniqueClasses.length === 1
    ) {
      hasAutoSkippedRef.current = true;
      const onlyId = uniqueClasses[0].classId || uniqueClasses[0].id;
      setClassId(onlyId);
      setSearchParams({ classId: onlyId }, { replace: true });
    }
  }, [isLoading, urlClassId, urlEditId, classId, uniqueClasses, setSearchParams]);

  const resetDiaryComposerFields = useCallback(() => {
    setEditingHomeworkId(null);
    setSubject('');
    setCustomSubject('');
    setTitle('');
    setDescription('');
    setTotalMarksInput('10');
    setFileAttachment('');
    setImageDataUrl('');
    setImageFileName('');
    setAiSummary('');
  }, []);

  useEffect(() => {
    if (
      !isLoading &&
      classId &&
      !uniqueClasses.some((c) => (c.classId || c.id) === classId)
    ) {
      setClassId('');
      resetDiaryComposerFields();
      setSearchParams({}, { replace: true });
      toast.error('You are not assigned to that classroom.');
    }
  }, [isLoading, classId, uniqueClasses, resetDiaryComposerFields, setSearchParams]);

  // Match MobileBottomNav soft-keyboard visibility so sticky submit bar has zero floating gap
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const isTextInputElement = (el: Element | null): boolean => {
      if (!el || !(el instanceof HTMLElement)) return false;
      if (el.isContentEditable) return true;
      const tag = el.tagName;
      if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
      if (tag === 'INPUT') {
        const type = (el as HTMLInputElement).type?.toLowerCase() || 'text';
        return !['checkbox', 'radio', 'button', 'submit', 'reset', 'file', 'range', 'color', 'hidden'].includes(type);
      }
      return false;
    };
    let blurTimer: number | undefined;
    const evaluateKeyboard = () => {
      if (window.innerWidth >= 1024) {
        setIsKeyboardOpen(false);
        return;
      }
      const isCoarse = window.matchMedia?.('(pointer: coarse)').matches ?? false;
      const vv = window.visualViewport;
      const viewportShrunk = vv ? window.innerHeight - vv.height > 140 : false;
      setIsKeyboardOpen(viewportShrunk || (isCoarse && isTextInputElement(document.activeElement)));
    };
    const onFocusIn = () => {
      if (blurTimer) window.clearTimeout(blurTimer);
      evaluateKeyboard();
    };
    const onFocusOut = () => {
      if (blurTimer) window.clearTimeout(blurTimer);
      blurTimer = window.setTimeout(evaluateKeyboard, 100);
    };
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    window.addEventListener('resize', evaluateKeyboard);
    window.visualViewport?.addEventListener('resize', evaluateKeyboard);
    return () => {
      if (blurTimer) window.clearTimeout(blurTimer);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      window.removeEventListener('resize', evaluateKeyboard);
      window.visualViewport?.removeEventListener('resize', evaluateKeyboard);
    };
  }, []);

  const startEditHomework = useCallback(
    (hw: Homework) => {
      setEditingHomeworkId(hw.id);
      if (hw.classId) setClassId(hw.classId);
      const entryDate = getHomeworkEntryDate(hw) || getLocalDateString();
      setDiaryDate(entryDate);

      if (hw.dueDate) {
        const ymdMatch = /^(\d{4}-\d{2}-\d{2})/.exec(hw.dueDate);
        if (ymdMatch) {
          setDueDate(ymdMatch[1]);
        } else {
          const parsed = new Date(hw.dueDate);
          setDueDate(Number.isNaN(parsed.getTime()) ? getLocalTomorrowString() : todayLocalYmd(parsed));
        }
      }

      const trimmedSub = (hw.subject || '').trim();
      const matchedInList = allSchoolSubjects.find(
        (s) => s.toLowerCase() === trimmedSub.toLowerCase()
      );
      if (matchedInList) {
        setSubject(matchedInList);
        setCustomSubject('');
        if (!prioritySubjects.some((p) => p.toLowerCase() === trimmedSub.toLowerCase())) {
          setShowAllSchoolSubjects(true);
        }
      } else if (trimmedSub) {
        setSubject('__custom__');
        setCustomSubject(trimmedSub);
      }

      setTitle(hw.title || '');
      setDescription(hw.description || '');
      setTotalMarksInput(String(hw.totalMarks || 10));
      setAiSummary(hw.aiSummary || '');

      const existingImg = hw.imageAttachments?.[0] || '';
      setImageDataUrl(existingImg);
      setImageFileName(existingImg ? 'Attached Photo' : '');

      const nonImgDoc = (hw.attachments || []).find(
        (att) => !existingImg || !att.includes(existingImg)
      );
      setFileAttachment(nonImgDoc || '');

      if (typeof window !== 'undefined') {
        window.scrollTo({ top: 0, behavior: 'smooth' });
      }
    },
    [allSchoolSubjects, prioritySubjects]
  );

  useEffect(() => {
    if (!isLoading && urlEditId && editingHomeworkId !== urlEditId) {
      const target = todayHomeworks.find((h) => h.id === urlEditId);
      const isOwnedByTeacher = Boolean(target && user && target.createdBy === user.id);
      const isAssignedClass = Boolean(
        target && uniqueClasses.some((c) => (c.classId || c.id) === target.classId)
      );
      const isEditableStatus = Boolean(
        target && target.approvalStatus !== 'approved' && !target.publishedToParents
      );

      if (target && isOwnedByTeacher && isAssignedClass && isEditableStatus) {
        startEditHomework(target);
      } else {
        const nextParams = new URLSearchParams(searchParams);
        nextParams.delete('editId');
        if (urlClassId && !uniqueClasses.some((c) => (c.classId || c.id) === urlClassId)) {
          nextParams.delete('classId');
        }
        setSearchParams(nextParams, { replace: true });
        toast.error('Cannot edit this diary entry: unauthorized or already approved.');
      }
    }
  }, [
    isLoading,
    urlEditId,
    urlClassId,
    todayHomeworks,
    editingHomeworkId,
    user,
    uniqueClasses,
    searchParams,
    setSearchParams,
    startEditHomework,
  ]);

  const handleSelectClassCard = (targetClassId: string) => {
    setClassId(targetClassId);
    resetDiaryComposerFields();
    setShowAllSchoolSubjects(false);
    setSearchParams({ classId: targetClassId }, { replace: true });
  };

  const handleBackToClasses = () => {
    setClassId('');
    resetDiaryComposerFields();
    setShowAllSchoolSubjects(false);
    setSearchParams({}, { replace: true });
  };

  const handleDocFile = async (file: File) => {
    if (file.size > MAX_UPLOAD_BYTES) {
      toast.error('File exceeds the 8 MB size limit. Please choose a smaller file.');
      return;
    }

    if (
      (file.type || '').toLowerCase() === 'image/svg+xml' ||
      /\.svgz?$/i.test(file.name || '')
    ) {
      toast.error('SVG files are not allowed for security reasons. Please upload PNG, JPEG, or WebP.');
      return;
    }

    if (file.type.startsWith('image/')) {
      try {
        let compressed = await compressImageFileToDataUrl(file, 1280, 0.72);
        if (compressed.length > MAX_INLINE_DATA_URL_CHARS) {
          compressed = await compressImageFileToDataUrl(file, 960, 0.55);
        }
        if (compressed.length > MAX_INLINE_DATA_URL_CHARS) {
          toast.error(
            'Compressed image still exceeds the ~400 KB offline storage limit. Please choose a smaller image.'
          );
          return;
        }
        setFileAttachment(`${file.name}::${compressed}`);
        toast.success(`Compressed & attached image: ${file.name}`);
      } catch {
        toast.error('Failed to process image attachment.');
      }
      return;
    }

    const ALLOWED_DOC_MIMES = new Set([
      'application/pdf',
      'text/plain',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'application/vnd.ms-powerpoint',
      'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    ]);
    const ALLOWED_DOC_EXT_RE = /\.(pdf|txt|doc|docx|xls|xlsx|ppt|pptx)$/i;
    const BLOCKED_DOC_EXT_RE = /\.(html?|xhtml|mht|mhtml|js|mjs|cjs|svg|svgz|xml)$/i;
    const lowerFileName = (file.name || '').toLowerCase();
    const mimeLower = (file.type || '').toLowerCase();

    if (
      BLOCKED_DOC_EXT_RE.test(lowerFileName) ||
      mimeLower.includes('html') ||
      mimeLower.includes('javascript') ||
      mimeLower.includes('svg') ||
      (!ALLOWED_DOC_MIMES.has(mimeLower) && !ALLOWED_DOC_EXT_RE.test(lowerFileName))
    ) {
      toast.error('Unsupported file type. Allowed: PDF, TXT, Word, Excel, PowerPoint, or raster images.');
      return;
    }

    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || '');
      if (result.length > MAX_INLINE_DATA_URL_CHARS) {
        toast.error(
          'Document exceeds the ~400 KB offline storage limit (approx. 300 KB file). Please compress the PDF/file before attaching.'
        );
        return;
      }
      setFileAttachment(`${file.name}::${result}`);
      toast.success(`Attached file: ${file.name}`);
    };
    reader.onerror = () => {
      toast.error('Failed to read attached file.');
    };
    reader.readAsDataURL(file);
  };

  const runGeminiImageSummary = async (dataUrl: string, chosenSubject: string) => {
    const apiKey = getConfiguredGeminiApiKey();
    if (!apiKey) {
      return;
    }

    if (!/^data:([^;]+);base64,(.+)$/.test(dataUrl)) {
      toast.info('Unsupported image format. Please upload a PNG, JPG, or WEBP picture.');
      return;
    }

    const quota = incrementTenantAiUsage();
    if (!quota.allowed) {
      toast.info(
        `Monthly SaaS AI quota reached (${quota.used}/${quota.quota}). You can still write the Class Diary text summary manually.`
      );
      return;
    }

    setIsSummarizing(true);
    try {
      const clsLabel = selectedClass
        ? `${selectedClass.name}${selectedClass.section ? ` (${selectedClass.section})` : ''}`
        : 'Class';
      const result = await summarizeHomeworkImageWithGemini({
        imageDataUrl: dataUrl,
        subject: chosenSubject,
        className: clsLabel,
        title,
        teacherNotes: description,
      });

      if (result.usedGemini && result.summary) {
        setAiSummary(result.summary);
        if (!description.trim()) {
          setDescription(result.summary);
        }
        toast.success('Gemini AI generated a text summary from your Class Diary photo!');
      } else if (result.reason) {
        toast.info(result.reason);
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Gemini AI image summarization failed.';
      toast.error(msg);
    } finally {
      setIsSummarizing(false);
    }
  };

  const handlePictureUpload = async (file: File) => {
    if (!file.type.startsWith('image/')) {
      toast.error('Please upload an image file (PNG, JPG, WEBP) for picture summary.');
      return;
    }
    if (file.size > MAX_UPLOAD_BYTES) {
      toast.error('Image exceeds the 8 MB size limit. Please choose a smaller photo.');
      return;
    }
    try {
      let compressedDataUrl = await compressImageFileToDataUrl(file, 1280, 0.72);
      if (compressedDataUrl.length > MAX_INLINE_DATA_URL_CHARS) {
        compressedDataUrl = await compressImageFileToDataUrl(file, 960, 0.55);
      }
      if (compressedDataUrl.length > MAX_INLINE_DATA_URL_CHARS) {
        toast.error(
          'Photo still exceeds the ~400 KB offline storage limit after compression. Please choose a smaller photo.'
        );
        return;
      }
      setImageDataUrl(compressedDataUrl);
      setImageFileName(file.name);
      const effectiveSubject =
        subject === '__custom__' ? customSubject.trim() || 'General' : subject || 'General';
      if (hasGeminiKey) {
        await runGeminiImageSummary(compressedDataUrl, effectiveSubject);
      } else {
        toast.success('Photo compressed & attached to Class Diary.');
      }
    } catch {
      toast.error('Failed to process uploaded image.');
    }
  };

  const handleDeleteEntry = async (id: string) => {
    setIsDeletingId(id);
    try {
      await deleteHomework(id);
      if (editingHomeworkId === id) {
        resetDiaryComposerFields();
      }
      setConfirmDeleteId(null);
      await loadData();
      toast.success('Diary entry deleted.');
    } catch {
      toast.error('Failed to delete diary entry.');
    } finally {
      setIsDeletingId(null);
    }
  };

  const handleCopyWhatsAppSummary = async () => {
    if (classEntriesForDate.length === 0) return;
    const classLabel = selectedClass
      ? `Class ${selectedClass.name}${selectedClass.section ? ` (${selectedClass.section})` : ''}`
      : 'Class';
    const lines = [
      `*BLS Daily Class Diary — ${classLabel}*`,
      `Date: ${diaryDate}`,
      '',
      ...classEntriesForDate.map((entry, idx) => {
        const body = (entry.aiSummary || entry.description || '').trim();
        return `${idx + 1}. *${entry.subject}*: ${entry.title}${body ? `\n   ${body}` : ''}`;
      }),
    ];
    const summaryText = lines.join('\n');
    try {
      await navigator.clipboard.writeText(summaryText);
      toast.success('WhatsApp-ready diary summary copied!');
    } catch {
      toast.error('Could not copy automatically. Please copy from your browser.');
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user) return;

    const effectiveSubject =
      subject === '__custom__' ? customSubject.trim() : subject.trim();
    if (!classId || !effectiveSubject) {
      toast.error('Please select a target class and subject.');
      return;
    }
    if (!title.trim()) {
      toast.error('Please enter a Class Diary title.');
      return;
    }
    if (!diaryDate || !dueDate) {
      toast.error('Please select both a diary date and a due date.');
      return;
    }
    if (dueDate < diaryDate) {
      toast.error('Due date cannot be earlier than the diary date.');
      return;
    }

    const parsedMarks = Math.min(200, Math.max(1, parseInt(totalMarksInput, 10) || 10));

    const combinedTextSummary =
      aiSummary.trim() || description.trim() || 'See attached worksheet/photo instructions.';

    // Store worksheet/doc in attachments and compressed photo in imageAttachments (no duplication)
    const docAttachments = fileAttachment ? [fileAttachment] : [];

    const classLabel = selectedClass
      ? `${selectedClass.name}${selectedClass.section ? ` (${selectedClass.section})` : ''}`
      : classId;

    const wasEditing = Boolean(editingHomeworkId);

    try {
      setIsSubmitting(true);
      if (editingHomeworkId) {
        await updateHomework(editingHomeworkId, {
          title: title.trim(),
          subject: effectiveSubject,
          description: description.trim() || combinedTextSummary,
          classId,
          className: classLabel,
          dueDate: new Date(`${dueDate}T12:00:00`).toISOString(),
          diaryDate,
          attachments: docAttachments,
          imageAttachments: imageDataUrl ? [imageDataUrl] : [],
          aiSummary: combinedTextSummary,
          approvalStatus: 'pending_principal',
          publishedToParents: false,
          totalMarks: parsedMarks,
          rejectionReason: '',
          reviewNote: '',
        } as Partial<Homework>);
      } else {
        await createHomework({
          title: title.trim(),
          subject: effectiveSubject,
          description: description.trim() || combinedTextSummary,
          classId,
          className: classLabel,
          dueDate: new Date(`${dueDate}T12:00:00`).toISOString(),
          diaryDate,
          createdBy: user.id,
          teacherName: user.name,
          attachments: docAttachments,
          imageAttachments: imageDataUrl ? [imageDataUrl] : [],
          aiSummary: combinedTextSummary,
          approvalStatus: 'pending_principal',
          publishedToParents: false,
          totalMarks: parsedMarks,
          status: 'active',
          createdAt: new Date().toISOString(),
        });
      }

      if (urlEditId) {
        setSearchParams({ classId }, { replace: true });
      }
      await loadData();
      toast.success(
        wasEditing
          ? 'Class Diary revised and resubmitted to Principal!'
          : 'Class Diary submitted to Principal! Parents will receive it once the Principal approves all subjects for today.'
      );
      resetDiaryComposerFields();
      setPostSubmitInfo({
        subject: effectiveSubject,
        className: `Class ${classLabel}`,
        wasResubmitted: wasEditing,
      });
    } catch (err) {
      const isQuota =
        err instanceof DOMException &&
        (err.name === 'QuotaExceededError' || err.code === 22);
      toast.error(
        isQuota
          ? 'Offline storage quota exceeded. Please remove or shrink large attachments.'
          : 'Failed to submit Class Diary.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isLoading) {
    return (
      <div className="max-w-4xl mx-auto space-y-6 animate-pulse pb-16 lg:pb-8">
        <Skeleton className="h-24 w-full rounded-2xl" />
        <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-4">
          {[1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-36 rounded-2xl" />
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6 pb-16 lg:pb-8">
      {/* Header */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start sm:items-center gap-3 sm:gap-4 min-w-0">
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={() => (classId ? handleBackToClasses() : navigate('/teacher/dashboard'))}
            className="min-h-[44px] min-w-[44px] rounded-xl border-slate-200 dark:border-slate-700 shrink-0"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase tracking-wider bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-300 border border-indigo-200/80 dark:border-indigo-800">
                Principal Approval Pipeline
              </span>
              {selectedClass && (
                <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-800">
                  Class {selectedClass.name}
                  {selectedClass.section ? ` (${selectedClass.section})` : ''}
                </span>
              )}
            </div>
            <h1 className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight mt-1 break-words">
              {classId ? 'Create Class Diary' : 'Select Class for Class Diary'}
            </h1>
            <p className="text-slate-500 dark:text-slate-400 text-xs sm:text-sm mt-0.5 break-words">
              {classId
                ? 'Choose a subject, enter Class Diary details, and attach an optional worksheet or photo (Gemini AI auto-summarizes images).'
                : 'Choose the class you want to log a Class Diary entry for. Submissions go to the Principal before reaching Parents.'}
            </p>
          </div>
        </div>
      </div>

      {/* STEP 1: Class Cards */}
      {!classId ? (
        <div className="space-y-4">
          {uniqueClasses.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-8 sm:p-10 text-center">
              <BookOpen className="h-10 w-10 text-slate-300 dark:text-slate-600 mx-auto mb-3" />
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                No Classes Available
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-1">
                Ask Admin/Principal to add classes or assign classrooms to your faculty account.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {uniqueClasses.map((cls) => {
                const cid = cls.classId || cls.id;
                const submittedForClassToday = todayHomeworks.filter(
                  (h) =>
                    h.classId === cid &&
                    h.approvalStatus !== 'rejected' &&
                    getHomeworkEntryDate(h) === diaryDate
                );
                const rejectedForClassToday = todayHomeworks.filter(
                  (h) =>
                    h.classId === cid &&
                    h.approvalStatus === 'rejected' &&
                    getHomeworkEntryDate(h) === diaryDate
                );

                return (
                  <button
                    key={cid}
                    type="button"
                    onClick={() => handleSelectClassCard(cid)}
                    className="min-h-[44px] group text-left bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-emerald-400 dark:hover:border-emerald-600 rounded-2xl p-4 sm:p-5 shadow-sm hover:shadow-md transition-all flex flex-col justify-between gap-4"
                  >
                    <div className="space-y-2 w-full min-w-0">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="h-10 w-10 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 flex items-center justify-center font-bold border border-emerald-200/80 dark:border-emerald-800/60 shrink-0">
                          <BookOpen className="h-5 w-5" />
                        </span>
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                          <Users className="h-3 w-3 shrink-0" /> {cls.studentCount || 0} Students
                        </span>
                      </div>

                      <div className="min-w-0">
                        <h3 className="text-base font-extrabold text-slate-900 dark:text-white group-hover:text-emerald-600 dark:group-hover:text-emerald-400 transition-colors break-words">
                          Class {cls.name}
                          {cls.section ? ` (${cls.section})` : ''}
                        </h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          {submittedForClassToday.length} subject {submittedForClassToday.length === 1 ? 'entry' : 'entries'} logged today
                        </p>
                        {rejectedForClassToday.length > 0 && (
                          <span className="inline-flex items-center gap-1 mt-1.5 px-2 py-0.5 rounded-md text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800">
                            <RotateCcw className="h-3 w-3" /> {rejectedForClassToday.length} Needs Revision
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between w-full text-xs font-bold text-emerald-600 dark:text-emerald-400">
                      <span>Open Class Diary Form</span>
                      <ChevronRight className="h-4 w-4 group-hover:translate-x-1 transition-transform shrink-0" />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        /* STEP 2: Selected Class Diary Composer */
        <div className="space-y-6">
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-800">
          <div className="px-4 sm:px-6 py-4 rounded-t-2xl border-b border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-3 bg-slate-50/70 dark:bg-slate-800/40">
            <div className="flex items-center gap-3 min-w-0">
              <BookOpen className="w-5 h-5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="font-bold text-slate-900 dark:text-white text-sm break-words">
                    {editingHomeworkId ? 'Revise & Resubmit Diary' : 'Class Diary'} for Class {selectedClass?.name}{' '}
                    {selectedClass?.section ? `(${selectedClass.section})` : ''}
                  </h2>
                  {editingHomeworkId && (
                    <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                      Editing Entry
                    </span>
                  )}
                </div>
                <p className="text-slate-500 dark:text-slate-400 text-xs">
                  Submitted entries go to Principal for daily school-wide subject compilation.
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {editingHomeworkId && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={resetDiaryComposerFields}
                  className="min-h-[44px] px-3 rounded-xl text-xs font-semibold text-amber-700 dark:text-amber-300 border-amber-300 dark:border-amber-700"
                >
                  Cancel Edit
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleBackToClasses}
                className="min-h-[44px] px-3 rounded-xl text-xs font-semibold text-indigo-600 dark:text-indigo-400 shrink-0"
              >
                Change Class
              </Button>
            </div>
          </div>

          <form onSubmit={handleSubmit} className="p-4 sm:p-6 md:p-8 space-y-6">
            {editingEntry?.approvalStatus === 'rejected' && (
              <div
                role="alert"
                className="p-3.5 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-800/80 text-xs text-rose-800 dark:text-rose-200 flex items-start gap-2.5"
              >
                <AlertCircle className="h-4 w-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                <div className="min-w-0">
                  <p className="font-bold">Returned by Principal for Revision</p>
                  <p className="mt-0.5 break-words">
                    {editingRejectionNote || 'Please review the instructions below and resubmit.'}
                  </p>
                </div>
              </div>
            )}
            {/* 1-Tap Subject Selector */}
            <div className="space-y-2.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Subject *{' '}
                  <span className="font-normal text-slate-500 dark:text-slate-400">
                    (Tap one subject to log for {diaryDate})
                  </span>
                </label>
                <div className="flex items-center gap-2 flex-wrap">
                  {prioritySubjects.length > 0 && allSchoolSubjects.length > prioritySubjects.length && (
                    <button
                      type="button"
                      onClick={() => setShowAllSchoolSubjects((v) => !v)}
                      className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline px-1.5 py-1"
                    >
                      {showAllSchoolSubjects ? 'Show assigned subjects only' : 'Show all school subjects'}
                    </button>
                  )}
                  {!subject && (
                    <span className="text-[11px] font-semibold text-amber-600 dark:text-amber-400">
                      Selection required
                    </span>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 min-[360px]:grid-cols-2 sm:grid-cols-3 gap-2 sm:gap-2.5">
                {classSubjects.map((sub) => {
                  const isSelected = subject === sub;
                  const isLoggedToday = loggedSubjectsToday.has(sub.toLowerCase());

                  return (
                    <button
                      key={sub}
                      type="button"
                      onClick={() => {
                        setSubject(sub);
                        setCustomSubject('');
                      }}
                      className={cn(
                        'min-h-[44px] px-3 py-2 rounded-xl border text-left transition-all flex items-center justify-between gap-1.5 min-w-0',
                        isSelected
                          ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-950/50 text-emerald-900 dark:text-emerald-200 ring-2 ring-emerald-500/25 shadow-xs'
                          : 'border-slate-200 dark:border-slate-700 bg-slate-50/80 dark:bg-slate-800/60 text-slate-800 dark:text-slate-200 hover:border-emerald-400 dark:hover:border-emerald-600'
                      )}
                    >
                      <span className="text-xs font-bold truncate min-w-0">{sub}</span>
                      {isLoggedToday && (
                        <span
                          title="Logged today"
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-900/60 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800 shrink-0"
                        >
                          <CheckCircle2 className="h-3 w-3 shrink-0" />
                          <span className="sm:hidden">✓</span>
                          <span className="hidden sm:inline">Logged</span>
                        </span>
                      )}
                    </button>
                  );
                })}

                <button
                  type="button"
                  onClick={() => setSubject('__custom__')}
                  className={cn(
                    'min-h-[44px] px-3 py-2 rounded-xl border text-left transition-all flex items-center justify-between gap-2 min-w-0',
                    subject === '__custom__'
                      ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-950/50 text-indigo-900 dark:text-indigo-200 ring-2 ring-indigo-500/25 shadow-xs'
                      : 'border-dashed border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 hover:border-indigo-400 dark:hover:border-indigo-500'
                  )}
                >
                  <span className="text-xs font-semibold flex items-center gap-1.5 truncate">
                    <Plus className="h-3.5 w-3.5 shrink-0" /> Custom Subject
                  </span>
                </button>
              </div>

              {subject === '__custom__' && (
                <input
                  required
                  type="text"
                  value={customSubject}
                  onChange={(e) => setCustomSubject(e.target.value)}
                  placeholder="Enter custom subject name (e.g. Pak Studies)"
                  className="mt-2 w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-medium text-slate-900 dark:text-white placeholder:text-slate-400 focus:ring-2 focus:ring-emerald-500"
                />
              )}
            </div>

            {/* Diary Title */}
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                Diary Title *
              </label>
              <input
                required
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g. Exercise 4.2 Q1-Q6 + Reading Page 34"
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs text-slate-900 dark:text-white placeholder:text-slate-400 focus:ring-2 focus:ring-emerald-500 font-medium"
              />
            </div>

            {/* Diary Date + Collapsible Due Date & Marks */}
            <div className="space-y-3">
              {!isScheduleExpanded ? (
                <div className="grid grid-cols-1 min-[420px]:grid-cols-2 gap-2.5 sm:gap-4 items-end">
                  <div className="min-w-0">
                    <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5 flex items-center gap-1.5">
                      <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" /> Diary Date *
                    </label>
                    <input
                      required
                      type="date"
                      value={diaryDate}
                      onChange={(e) => setDiaryDate(e.target.value)}
                      className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-2.5 sm:px-3 text-sm sm:text-xs font-medium text-slate-900 dark:text-white dark:[color-scheme:dark] focus:ring-2 focus:ring-emerald-500"
                    />
                  </div>
                  <div className="min-w-0">
                    <span className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                      Schedule &amp; Marks
                    </span>
                    <button
                      type="button"
                      aria-expanded={false}
                      onClick={() => setIsScheduleExpanded(true)}
                      className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800/80 hover:bg-indigo-50/70 dark:hover:bg-indigo-950/30 border border-slate-200 dark:border-slate-700 hover:border-indigo-300 dark:hover:border-indigo-700 px-3 py-2 flex items-center justify-between gap-2 text-left transition-all active:scale-[0.99]"
                    >
                      <span className="text-xs font-semibold text-slate-700 dark:text-slate-200 truncate">
                        Due: <span className="font-mono">{dueDate}</span> &bull; {totalMarksInput || '10'} Marks
                      </span>
                      <span className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 shrink-0">
                        Edit Schedule
                      </span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="p-3.5 rounded-2xl bg-slate-50/70 dark:bg-slate-800/40 border border-slate-200 dark:border-slate-800 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-slate-700 dark:text-slate-200 flex items-center gap-1.5">
                      <Clock className="w-3.5 h-3.5 text-indigo-500" /> Diary Schedule &amp; Marks
                    </span>
                    <button
                      type="button"
                      aria-expanded={true}
                      onClick={() => setIsScheduleExpanded(false)}
                      className="text-[11px] font-bold text-indigo-600 dark:text-indigo-400 hover:underline px-2 py-1"
                    >
                      Collapse
                    </button>
                  </div>
                  <div className="grid grid-cols-1 min-[420px]:grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-4">
                    <div className="min-w-0">
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5 flex items-center gap-1.5">
                        <Calendar className="w-3.5 h-3.5 text-slate-400 shrink-0" /> Diary Date *
                      </label>
                      <input
                        required
                        type="date"
                        value={diaryDate}
                        onChange={(e) => setDiaryDate(e.target.value)}
                        className="w-full min-h-[44px] rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2.5 sm:px-3 text-sm sm:text-xs font-medium text-slate-900 dark:text-white dark:[color-scheme:dark] focus:ring-2 focus:ring-emerald-500"
                      />
                    </div>
                    <div className="min-w-0">
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5 flex items-center gap-1.5">
                        <Clock className="w-3.5 h-3.5 text-slate-400 shrink-0" /> Due Date *
                      </label>
                      <input
                        required
                        type="date"
                        value={dueDate}
                        min={diaryDate}
                        onChange={(e) => setDueDate(e.target.value)}
                        className="w-full min-h-[44px] rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-2.5 sm:px-3 text-sm sm:text-xs font-medium text-slate-900 dark:text-white dark:[color-scheme:dark] focus:ring-2 focus:ring-emerald-500"
                      />
                    </div>
                    <div className="min-[420px]:col-span-2 sm:col-span-1 min-w-0">
                      <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5 flex items-center gap-1.5">
                        <Award className="w-3.5 h-3.5 text-slate-400 shrink-0" /> Total Marks
                      </label>
                      <input
                        type="number"
                        inputMode="numeric"
                        min={1}
                        max={200}
                        value={totalMarksInput}
                        onChange={(e) => setTotalMarksInput(e.target.value)}
                        onBlur={() => {
                          const parsed = parseInt(totalMarksInput, 10);
                          if (!Number.isFinite(parsed) || parsed < 1) {
                            setTotalMarksInput('10');
                          } else if (parsed > 200) {
                            setTotalMarksInput('200');
                          } else {
                            setTotalMarksInput(String(parsed));
                          }
                        }}
                        placeholder="10"
                        className="w-full min-h-[44px] rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-bold text-slate-900 dark:text-white placeholder:text-slate-400 focus:ring-2 focus:ring-emerald-500"
                      />
                    </div>
                  </div>
                </div>
              )}
            </div>

            {/* Details + Quick Diary Templates */}
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5 text-slate-400" /> Class Diary Details *
                </label>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  1-tap starter templates
                </span>
              </div>
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1 scroll-touch">
                {DIARY_QUICK_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.label}
                    type="button"
                    onClick={() => {
                      setDescription((prev) =>
                        prev.trim() ? `${prev.trim()}\n${tpl.text}` : tpl.text
                      );
                    }}
                    className="min-h-[36px] shrink-0 px-3 py-1.5 rounded-full bg-indigo-50/80 hover:bg-indigo-100 dark:bg-indigo-950/40 dark:hover:bg-indigo-900/50 border border-indigo-200 dark:border-indigo-800 text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 transition-all active:scale-[0.98]"
                  >
                    + {tpl.label}
                  </button>
                ))}
              </div>
              <textarea
                required={!aiSummary.trim()}
                rows={4}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Write clear Class Diary instructions, page numbers, or questions..."
                className="w-full rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-3 text-sm sm:text-xs leading-relaxed text-slate-900 dark:text-white placeholder:text-slate-400 focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            {/* File + Picture Upload Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Picture Upload with Gemini AI Summary */}
              <div className="p-4 rounded-2xl border border-indigo-200/80 dark:border-indigo-900/50 bg-indigo-50/40 dark:bg-indigo-950/20 space-y-3 min-w-0">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-indigo-800 dark:text-indigo-300 flex items-center gap-1.5 min-w-0">
                    <ImageIcon className="h-4 w-4 shrink-0" />
                    <span className="truncate">Picture Upload (Auto-Compressed)</span>
                  </span>
                  {imageDataUrl && (
                    <button
                      type="button"
                      onClick={() => {
                        setImageDataUrl('');
                        setImageFileName('');
                        setAiSummary('');
                      }}
                      title="Remove photo & summary"
                      aria-label="Remove photo & summary"
                      className="text-rose-500 hover:text-rose-600 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-rose-50 dark:hover:bg-rose-950/40 shrink-0"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>

                {!hasGeminiKey && (
                  <div className="p-2.5 rounded-xl bg-slate-100/80 dark:bg-slate-900/60 border border-slate-200 dark:border-slate-700/70 flex items-center gap-2">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0 text-slate-500 dark:text-slate-400" />
                    <span className="text-[11px] font-medium text-slate-600 dark:text-slate-300 break-words">
                      AI photo summary unavailable — contact Admin. Photos still attach cleanly.
                    </span>
                  </div>
                )}

                <input
                  ref={cameraInputRef}
                  id="hw-camera-input"
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) handlePictureUpload(file);
                  }}
                />
                <input
                  ref={picInputRef}
                  id="hw-pic-input"
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) handlePictureUpload(file);
                  }}
                />

                {imageDataUrl ? (
                  <div className="space-y-2.5">
                    <img
                      src={imageDataUrl}
                      alt="Class diary upload preview"
                      className="w-full h-40 sm:h-44 object-cover rounded-xl border border-indigo-200 dark:border-indigo-800"
                    />
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <span className="text-[11px] text-slate-500 dark:text-slate-400 truncate min-w-0">
                        {imageFileName}
                      </span>
                      {hasGeminiKey && (
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          disabled={isSummarizing}
                          onClick={() => {
                            const effSub =
                              subject === '__custom__' ? customSubject || 'General' : subject || 'General';
                            runGeminiImageSummary(imageDataUrl, effSub);
                          }}
                          className="min-h-[44px] sm:min-h-[36px] w-full sm:w-auto px-3 rounded-xl text-[11px] font-bold gap-1.5 shrink-0"
                        >
                          <Sparkles className="h-3.5 w-3.5 text-indigo-500 shrink-0" />
                          {isSummarizing ? 'Summarizing...' : 'Re-Summarize with Gemini'}
                        </Button>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="grid grid-cols-2 gap-2.5">
                      <button
                        type="button"
                        onClick={() => cameraInputRef.current?.click()}
                        className="min-h-[88px] py-4 px-2.5 border-2 border-dashed border-indigo-300 dark:border-indigo-700 bg-white/70 dark:bg-slate-900/50 rounded-xl text-center hover:border-indigo-500 transition-colors flex flex-col items-center justify-center gap-1.5"
                      >
                        <Camera className="h-5 w-5 text-indigo-600 dark:text-indigo-400 shrink-0" />
                        <span className="text-xs font-bold text-indigo-700 dark:text-indigo-300">
                          Take Photo
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => picInputRef.current?.click()}
                        className="min-h-[88px] py-4 px-2.5 border-2 border-dashed border-indigo-200 dark:border-indigo-800 bg-white/70 dark:bg-slate-900/50 rounded-xl text-center hover:border-indigo-400 transition-colors flex flex-col items-center justify-center gap-1.5"
                      >
                        <ImageIcon className="h-5 w-5 text-indigo-500 shrink-0" />
                        <span className="text-xs font-bold text-indigo-700 dark:text-indigo-300">
                          Upload Image
                        </span>
                      </button>
                    </div>
                    <p className="text-[11px] text-center text-slate-500 dark:text-slate-400">
                      Max 8 MB &bull; Gemini reads photo for Principal summary
                    </p>
                  </div>
                )}
              </div>

              {/* Document / File Upload */}
              <div className="p-4 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 space-y-3 min-w-0">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5 min-w-0">
                    <Upload className="h-4 w-4 shrink-0" />
                    <span className="truncate">Worksheet / Document Upload</span>
                  </span>
                  {fileAttachment && (
                    <button
                      type="button"
                      onClick={() => setFileAttachment('')}
                      title="Remove attachment"
                      aria-label="Remove attachment"
                      className="text-rose-500 hover:text-rose-600 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl hover:bg-rose-50 dark:hover:bg-rose-950/40 shrink-0"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  )}
                </div>

                <input
                  ref={docInputRef}
                  id="hw-doc-input"
                  type="file"
                  accept=".pdf,.doc,.docx,.txt,image/*"
                  className="hidden"
                  onChange={(e) => {
                    const file = e.target.files?.[0];
                    e.target.value = '';
                    if (file) handleDocFile(file);
                  }}
                />

                <button
                  type="button"
                  onClick={() => docInputRef.current?.click()}
                  className="w-full min-h-[112px] py-6 px-3 border-2 border-dashed border-slate-200 dark:border-slate-700 rounded-xl text-center hover:border-emerald-400 transition-colors"
                >
                  <FileUp className="h-6 w-6 mx-auto text-slate-400 mb-1" />
                  {fileAttachment ? (
                    <p className="text-xs font-bold text-emerald-600 dark:text-emerald-400 px-3 truncate">
                      Attached: {fileAttachment.split('::')[0]}
                    </p>
                  ) : (
                    <>
                      <p className="text-xs font-bold text-slate-700 dark:text-slate-300">
                        Attach Worksheet or File
                      </p>
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                        PDF, DOC, TXT, or Image (Images auto-compressed; Docs max ~300 KB offline)
                      </p>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Text Summary Sent to Principal */}
            {(imageDataUrl || aiSummary || isSummarizing) && (
              <div className="p-4 rounded-2xl bg-emerald-50/60 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="text-xs font-bold text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                    <Sparkles className="h-3.5 w-3.5" /> Text Summary Sent to Principal
                  </label>
                  {isSummarizing && (
                    <span className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 animate-pulse">
                      Reading picture with Gemini...
                    </span>
                  )}
                </div>

                {isSummarizing ? (
                  <div className="space-y-2 p-3 rounded-xl bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800">
                    <div className="h-1.5 w-full rounded-full bg-indigo-100 dark:bg-indigo-950 overflow-hidden">
                      <div className="h-full w-2/3 rounded-full bg-indigo-600 dark:bg-indigo-400 animate-pulse" />
                    </div>
                    <Skeleton className="h-3.5 w-full rounded" />
                    <Skeleton className="h-3.5 w-4/5 rounded" />
                  </div>
                ) : (
                  <textarea
                    rows={3}
                    value={aiSummary}
                    onChange={(e) => setAiSummary(e.target.value)}
                    placeholder="Gemini AI summary from picture appears here (or edit manually in text format)..."
                    className="w-full rounded-xl bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800 p-3 text-sm sm:text-xs leading-relaxed text-slate-900 dark:text-white placeholder:text-slate-400"
                  />
                )}
              </div>
            )}

            <div
              className={cn(
                'sticky lg:static z-20 -mx-4 sm:-mx-6 md:mx-0 px-4 sm:px-6 md:px-0 py-3 md:py-0 md:pt-4 bg-white/95 dark:bg-slate-900/95 md:bg-transparent backdrop-blur-md md:backdrop-blur-none border-t border-slate-200 dark:border-slate-800 shadow-[0_-4px_20px_rgba(15,23,42,0.06)] md:shadow-none flex flex-col-reverse sm:flex-row sm:justify-end gap-2.5 rounded-b-2xl',
                isKeyboardOpen
                  ? 'bottom-2'
                  : 'bottom-[calc(3.5625rem+env(safe-area-inset-bottom,0px))]'
              )}
            >
              <Button
                type="button"
                variant="outline"
                onClick={editingHomeworkId ? resetDiaryComposerFields : handleBackToClasses}
                className={cn(
                  'min-h-[44px] sm:h-10 px-4 rounded-xl text-xs font-semibold w-full sm:w-auto',
                  editingHomeworkId ? 'inline-flex' : 'hidden sm:inline-flex'
                )}
              >
                {editingHomeworkId ? 'Cancel Edit' : 'Back to Classes'}
              </Button>
              <Button
                type="submit"
                disabled={isSubmitting || isSummarizing}
                className="min-h-[44px] sm:h-10 px-6 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs shadow-sm flex items-center justify-center gap-1.5 disabled:opacity-50 w-full sm:w-auto"
              >
                <Send className="h-4 w-4 shrink-0" />
                {isSubmitting
                  ? 'Sending to Principal...'
                  : editingHomeworkId
                  ? 'Resubmit Diary to Principal'
                  : 'Submit Class Diary to Principal'}
              </Button>
            </div>
          </form>
        </div>

          {/* Today's Submitted Diary Entries Panel */}
          <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-800 p-4 sm:p-6 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  Today&apos;s Submitted Diary Entries ({classEntriesForDate.length})
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Entries for Class {selectedClass?.name} on {diaryDate}. Pending or returned entries can be edited or deleted.
                </p>
              </div>
              {classEntriesForDate.length > 0 && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleCopyWhatsAppSummary}
                  className="min-h-[44px] px-3.5 rounded-xl text-xs font-semibold gap-1.5 border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 shrink-0"
                >
                  <Copy className="h-3.5 w-3.5 shrink-0" />
                  Copy WhatsApp Summary
                </Button>
              )}
            </div>

            {classEntriesForDate.length === 0 ? (
              <div className="p-6 text-center rounded-xl border border-dashed border-slate-200 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400">
                No diary entries logged yet for {diaryDate}. Select a subject above to submit your first entry.
              </div>
            ) : (
              <div className="space-y-3">
                {classEntriesForDate.map((entry) => {
                  const isApproved = entry.approvalStatus === 'approved' || entry.publishedToParents;
                  const isRejected = entry.approvalStatus === 'rejected';
                  const entryExtra = entry as Homework & { rejectionReason?: string; reviewNote?: string };
                  const rejectionNote = (entryExtra.rejectionReason || entryExtra.reviewNote || '').trim();
                  const isBeingEdited = editingHomeworkId === entry.id;
                  const isConfirmingDelete = confirmDeleteId === entry.id;

                  return (
                    <div
                      key={entry.id}
                      className={cn(
                        'p-4 rounded-xl border space-y-2.5 min-w-0',
                        isRejected
                          ? 'bg-rose-50/60 dark:bg-rose-950/20 border-rose-200 dark:border-rose-800/80'
                          : isBeingEdited
                          ? 'bg-amber-50/50 dark:bg-amber-950/20 border-amber-300 dark:border-amber-700'
                          : 'bg-slate-50/70 dark:bg-slate-800/40 border-slate-200/80 dark:border-slate-800'
                      )}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2 min-w-0">
                          <span className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase bg-indigo-50 text-indigo-700 dark:bg-indigo-950/50 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                            {entry.subject}
                          </span>
                          <span
                            className={cn(
                              'px-2 py-0.5 rounded-md text-[10px] font-bold border',
                              isApproved
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                                : isRejected
                                ? 'bg-rose-100 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800'
                                : 'bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800'
                            )}
                          >
                            {isApproved
                              ? 'Approved'
                              : isRejected
                              ? 'Needs Revision'
                              : 'Pending Principal'}
                          </span>
                        </div>

                        {!isApproved && entry.createdBy === user?.id && (
                          <div className="flex items-center gap-1.5 shrink-0">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => startEditHomework(entry)}
                              className="min-h-[44px] sm:min-h-[36px] px-3 rounded-xl text-xs font-semibold gap-1"
                            >
                              <Pencil className="h-3.5 w-3.5 shrink-0" />
                              {isRejected ? 'Edit & Resubmit' : 'Edit'}
                            </Button>
                            {isConfirmingDelete ? (
                              <div className="flex items-center gap-1">
                                <Button
                                  type="button"
                                  size="sm"
                                  disabled={isDeletingId === entry.id}
                                  onClick={() => handleDeleteEntry(entry.id)}
                                  className="min-h-[44px] sm:min-h-[36px] px-3 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-bold"
                                >
                                  {isDeletingId === entry.id ? 'Deleting...' : 'Confirm'}
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="min-h-[44px] sm:min-h-[36px] px-2.5 rounded-xl text-xs"
                                >
                                  Cancel
                                </Button>
                              </div>
                            ) : (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => setConfirmDeleteId(entry.id)}
                                aria-label={`Delete ${entry.subject} diary entry`}
                                className="min-h-[44px] min-w-[44px] sm:min-h-[36px] sm:min-w-[36px] p-0 rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="min-w-0">
                        <p className="text-xs font-bold text-slate-900 dark:text-white break-words">
                          {entry.title}
                        </p>
                        <p className="text-xs text-slate-600 dark:text-slate-300 mt-1 whitespace-pre-line break-words">
                          {entry.aiSummary || entry.description}
                        </p>
                      </div>

                      {isRejected && (
                        <div className="p-2.5 rounded-lg bg-rose-100/70 dark:bg-rose-950/50 border border-rose-200 dark:border-rose-800 text-[11px] font-medium text-rose-800 dark:text-rose-200 break-words">
                          {rejectionNote
                            ? `Principal Revision Note: ${rejectionNote}`
                            : 'Returned by Principal for revision. Update the details above and click Resubmit.'}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Post-Submit Option Modal */}
      <AppModal
        isOpen={Boolean(postSubmitInfo)}
        onClose={() => setPostSubmitInfo(null)}
        title="Class Diary Submitted"
        subtitle="Your entry has been sent to the Principal for approval"
        maxWidth="md"
      >
        <div className="space-y-4">
          <div className="p-4 rounded-xl bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800 flex items-start gap-3">
            <CheckCircle2 className="h-5 w-5 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
            <div className="text-xs space-y-1">
              <p className="font-bold text-emerald-900 dark:text-emerald-200">
                {postSubmitInfo?.subject} logged for {postSubmitInfo?.className}
              </p>
              <p className="text-emerald-700 dark:text-emerald-300">
                Parents will receive the compiled daily Class Diary once approved by the Principal.
              </p>
            </div>
          </div>

          <div className="flex flex-col-reverse sm:flex-row gap-2.5 pt-2">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setPostSubmitInfo(null);
                navigate('/teacher/dashboard');
              }}
              className="flex-1 min-h-[44px] sm:h-10 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5"
            >
              <LayoutDashboard className="h-4 w-4" />
              Return to Dashboard
            </Button>
            <Button
              type="button"
              onClick={() => setPostSubmitInfo(null)}
              className="flex-1 min-h-[44px] sm:h-10 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold flex items-center justify-center gap-1.5"
            >
              <Plus className="h-4 w-4" />
              Add Another Subject
            </Button>
          </div>
        </div>
      </AppModal>
    </div>
  );
}
