import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { Class, Homework, TeacherClass } from '../../types';
import {
  getTeacherClasses,
  getAllClasses,
  createHomework,
  getAllUsers,
  getAllHomework,
} from '../../lib/api';
import { EVENTS, useEventListener } from '../../lib/events';
import {
  getConfiguredGeminiApiKey,
  setConfiguredGeminiApiKey,
  summarizeHomeworkImageWithGemini,
} from '../../lib/ai/geminiHomeworkSummarizer';
import { Button } from '../../components/ui/button';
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
  KeyRound,
  ChevronRight,
} from 'lucide-react';
import { cn } from '../../lib/utils';
import { Skeleton } from '../../components/ui/SkeletonLoader';
import { BLS_OFFICIAL_SUBJECTS } from '../../lib/constants';

const FALLBACK_SUBJECTS = [...BLS_OFFICIAL_SUBJECTS];

export function TeacherHomeworkCreate() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const initialClassId = searchParams.get('classId') || '';

  const [assignedClasses, setAssignedClasses] = useState<
    (Class & Partial<TeacherClass> & { studentCount?: number })[]
  >([]);
  const [todayHomeworks, setTodayHomeworks] = useState<Homework[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Step 1 (Class Picker) -> Step 2 (Form for selected Class)
  const [classId, setClassId] = useState(initialClassId);
  const [diaryDate, setDiaryDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [subject, setSubject] = useState('');
  const [customSubject, setCustomSubject] = useState('');
  const [title, setTitle] = useState('');
  const [dueDate, setDueDate] = useState(() => {
    const tomorrow = new Date(Date.now() + 86400000);
    return tomorrow.toISOString().split('T')[0];
  });
  const [description, setDescription] = useState('');
  const [totalMarks, setTotalMarks] = useState(10);

  // Dual Upload: File attachment + Picture (with Gemini AI summary)
  const [fileAttachment, setFileAttachment] = useState('');
  const [imageDataUrl, setImageDataUrl] = useState('');
  const [imageFileName, setImageFileName] = useState('');
  const [aiSummary, setAiSummary] = useState('');
  const [isSummarizing, setIsSummarizing] = useState(false);

  // Optional runtime Gemini key configuration
  const [showKeyInput, setShowKeyInput] = useState(false);
  const [geminiKeyDraft, setGeminiKeyDraft] = useState(() => getConfiguredGeminiApiKey());

  const loadData = useCallback(async () => {
    if (!user) return;
    try {
      const [tClasses, allClasses, allUsers, allHw] = await Promise.all([
        getTeacherClasses(user.id),
        getAllClasses(),
        getAllUsers(),
        getAllHomework(),
      ]);

      let mapped = tClasses
        .map((tc) => {
          const cls = allClasses.find((c) => c.id === tc.classId);
          const studentCount = allUsers.filter(
            (u) => u.role === 'student' && u.classId === tc.classId
          ).length;
          return { ...cls, ...tc, studentCount } as Class &
            Partial<TeacherClass> & { studentCount: number };
        })
        .filter((c) => c.name);

      if (mapped.length === 0) {
        if (user.classId) {
          const cls = allClasses.find((c) => c.id === user.classId);
          if (cls) {
            const studentCount = allUsers.filter(
              (u) => u.role === 'student' && u.classId === user.classId
            ).length;
            mapped = [
              {
                ...cls,
                classId: cls.id,
                subject: user.subjects?.[0] || 'General',
                studentCount,
              },
            ];
          }
        } else {
          mapped = allClasses.map((cls) => {
            const studentCount = allUsers.filter(
              (u) => u.role === 'student' && u.classId === cls.id
            ).length;
            return {
              ...cls,
              classId: cls.id,
              subject: user.subjects?.[0] || 'General',
              studentCount,
            };
          });
        }
      }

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

  const classSubjects = useMemo(() => {
    const configured = selectedClass?.subjects || [];
    const fromAssigned = assignedClasses
      .filter((c) => (c.classId || c.id) === classId && c.subject && c.subject !== 'All Subjects')
      .map((c) => c.subject!);
    const fromUser = user?.subjects?.filter((s) => s && s !== 'All Subjects') || [];
    const merged = Array.from(
      new Set([...configured, ...fromAssigned, ...fromUser, ...FALLBACK_SUBJECTS])
    );
    return merged;
  }, [assignedClasses, classId, selectedClass, user]);

  useEffect(() => {
    if (classId && !subject && classSubjects.length > 0) {
      setSubject(classSubjects[0]);
    }
  }, [classId, classSubjects, subject]);

  const handleSelectClassCard = (targetClassId: string) => {
    setClassId(targetClassId);
    setSubject('');
  };

  const handleDocFile = (file: File) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      setFileAttachment(`${file.name}::${reader.result}`);
      toast.success(`Attached file: ${file.name}`);
    };
    reader.readAsDataURL(file);
  };

  const runGeminiImageSummary = async (dataUrl: string, chosenSubject: string) => {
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
        toast.success('Gemini AI generated a text summary from your homework photo!');
      } else if (result.reason) {
        toast.info(result.reason);
      }
    } catch (err: any) {
      toast.error(err?.message || 'Gemini AI image summarization failed.');
    } finally {
      setIsSummarizing(false);
    }
  };

  const handlePictureUpload = (file: File) => {
    if (!file.type.startsWith('image/')) {
      toast.error('Please upload an image file (PNG, JPG, WEBP) for picture summary.');
      return;
    }
    const reader = new FileReader();
    reader.onloadend = async () => {
      const dataUrl = String(reader.result || '');
      setImageDataUrl(dataUrl);
      setImageFileName(file.name);
      const effectiveSubject =
        subject === '__custom__' ? customSubject.trim() || 'General' : subject || 'General';
      await runGeminiImageSummary(dataUrl, effectiveSubject);
    };
    reader.readAsDataURL(file);
  };

  const handleSaveGeminiKey = () => {
    setConfiguredGeminiApiKey(geminiKeyDraft);
    setShowKeyInput(false);
    toast.success('Gemini API Key saved.');
    if (imageDataUrl) {
      const effectiveSubject =
        subject === '__custom__' ? customSubject.trim() || 'General' : subject || 'General';
      runGeminiImageSummary(imageDataUrl, effectiveSubject);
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
      toast.error('Please enter a homework title.');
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

    const combinedTextSummary =
      aiSummary.trim() || description.trim() || 'See attached worksheet/photo instructions.';

    const allAttachments = [
      ...(fileAttachment ? [fileAttachment] : []),
      ...(imageDataUrl ? [`${imageFileName || 'homework-photo.jpg'}::${imageDataUrl}`] : []),
    ];

    try {
      setIsSubmitting(true);
      await createHomework({
        title: title.trim(),
        subject: effectiveSubject,
        description: description.trim() || combinedTextSummary,
        classId,
        className: selectedClass
          ? `${selectedClass.name}${selectedClass.section ? ` (${selectedClass.section})` : ''}`
          : classId,
        dueDate: new Date(dueDate).toISOString(),
        diaryDate,
        createdBy: user.id,
        teacherName: user.name,
        attachments: allAttachments,
        imageAttachments: imageDataUrl ? [imageDataUrl] : [],
        aiSummary: combinedTextSummary,
        approvalStatus: 'pending_principal',
        publishedToParents: false,
        totalMarks,
        status: 'active',
        createdAt: new Date().toISOString(),
      });
      toast.success(
        'Class Diary submitted to Principal! Parents will receive it once the Principal approves all subjects for today.'
      );
      setClassId('');
      setSubject('');
      setTitle('');
      setDescription('');
      setFileAttachment('');
      setImageDataUrl('');
      setImageFileName('');
      setAiSummary('');
      navigate('/teacher/diary');
    } catch {
      toast.error('Failed to submit homework.');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (isLoading) {
    return (
      <div className="max-w-4xl mx-auto space-y-6 animate-pulse pb-16">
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
    <div className="max-w-4xl mx-auto space-y-6 pb-16">
      {/* Header */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-6 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-center gap-4">
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={() => (classId ? setClassId('') : navigate(-1))}
            className="h-10 w-10 rounded-xl border-slate-200 dark:border-slate-700 shrink-0"
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div>
            <div className="flex items-center gap-2">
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
            <h1 className="text-2xl font-extrabold text-slate-900 dark:text-white tracking-tight mt-1">
              {classId ? 'Create Class Diary & Homework' : 'Select Class for Class Diary'}
            </h1>
            <p className="text-slate-500 text-xs sm:text-sm mt-0.5">
              {classId
                ? 'Add subject, title, details, and optional worksheet/picture (Gemini AI auto-summarizes images).'
                : 'Choose the class you want to send homework to. Submissions go to the Principal before reaching Parents.'}
            </p>
          </div>
        </div>

        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setShowKeyInput((v) => !v)}
          className="h-9 px-3 rounded-xl text-xs font-semibold gap-1.5 shrink-0"
        >
          <KeyRound className="h-3.5 w-3.5 text-amber-500" />
          Gemini Key {getConfiguredGeminiApiKey() ? 'Configured' : 'Setup'}
        </Button>
      </div>

      {/* Inline Gemini API Key Drawer */}
      {showKeyInput && (
        <div className="bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-2xl p-4 flex flex-col sm:flex-row gap-3 items-stretch sm:items-center">
          <div className="flex-1">
            <p className="text-xs font-bold text-amber-900 dark:text-amber-200">
              Google Gemini API Key (For Photo-to-Text Homework Summary)
            </p>
            <input
              type="password"
              value={geminiKeyDraft}
              onChange={(e) => setGeminiKeyDraft(e.target.value)}
              placeholder="Paste AIza... Gemini API key"
              className="mt-1.5 w-full h-9 rounded-xl bg-white dark:bg-slate-900 border border-amber-300 dark:border-amber-700 px-3 text-xs font-mono"
            />
          </div>
          <Button
            type="button"
            onClick={handleSaveGeminiKey}
            className="h-9 px-4 rounded-xl bg-amber-600 hover:bg-amber-500 text-white text-xs font-bold shrink-0"
          >
            Save Gemini Key
          </Button>
        </div>
      )}

      {/* STEP 1: Class Cards */}
      {!classId ? (
        <div className="space-y-4">
          {uniqueClasses.length === 0 ? (
            <div className="bg-white dark:bg-slate-900 rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-10 text-center">
              <BookOpen className="h-10 w-10 text-slate-300 mx-auto mb-3" />
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                No Classes Available
              </h3>
              <p className="text-xs text-slate-500 mt-1">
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
                    (h.diaryDate || h.createdAt?.split('T')[0]) === diaryDate
                );

                return (
                  <button
                    key={cid}
                    type="button"
                    onClick={() => handleSelectClassCard(cid)}
                    className="group text-left bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 hover:border-emerald-400 dark:hover:border-emerald-600 rounded-2xl p-5 shadow-sm hover:shadow-md transition-all flex flex-col justify-between gap-4"
                  >
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="h-10 w-10 rounded-xl bg-emerald-50 dark:bg-emerald-950/50 text-emerald-600 dark:text-emerald-400 flex items-center justify-center font-bold border border-emerald-200/80 dark:border-emerald-800/60">
                          <BookOpen className="h-5 w-5" />
                        </span>
                        <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                          <Users className="h-3 w-3" /> {cls.studentCount || 0} Students
                        </span>
                      </div>

                      <div>
                        <h3 className="text-base font-extrabold text-slate-900 dark:text-white group-hover:text-emerald-600 transition-colors">
                          Class {cls.name}
                          {cls.section ? ` (${cls.section})` : ''}
                        </h3>
                        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                          {submittedForClassToday.length} subject entries logged today
                        </p>
                      </div>
                    </div>

                    <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs font-bold text-emerald-600 dark:text-emerald-400">
                      <span>Open Homework Form</span>
                      <ChevronRight className="h-4 w-4 group-hover:translate-x-1 transition-transform" />
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        /* STEP 2: Selected Class Homework Composer */
        <div className="bg-white dark:bg-slate-900 rounded-2xl shadow-sm border border-slate-200 dark:border-slate-800 overflow-hidden">
          <div className="px-6 py-4 border-b border-slate-100 dark:border-slate-800 flex items-center justify-between bg-slate-50/70 dark:bg-slate-800/40">
            <div className="flex items-center gap-3">
              <BookOpen className="w-5 h-5 text-emerald-600 dark:text-emerald-400" />
              <div>
                <h2 className="font-bold text-slate-900 dark:text-white text-sm">
                  Assign Homework for Class {selectedClass?.name}{' '}
                  {selectedClass?.section ? `(${selectedClass.section})` : ''}
                </h2>
                <p className="text-slate-500 text-xs">
                  Submitted entries go to Principal for daily school-wide subject compilation.
                </p>
              </div>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setClassId('')}
              className="text-xs font-semibold text-indigo-600 dark:text-indigo-400"
            >
              Change Class
            </Button>
          </div>

          <form onSubmit={handleSubmit} className="p-6 md:p-8 space-y-6">
            {/* Subject + Title */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Subject *
                </label>
                <select
                  required
                  value={subject}
                  onChange={(e) => setSubject(e.target.value)}
                  className="w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500"
                >
                  <option value="">— Select Subject —</option>
                  {classSubjects.map((sub) => (
                    <option key={sub} value={sub}>
                      {sub}
                    </option>
                  ))}
                  <option value="__custom__">+ Other Custom Subject...</option>
                </select>
                {subject === '__custom__' && (
                  <input
                    required
                    type="text"
                    value={customSubject}
                    onChange={(e) => setCustomSubject(e.target.value)}
                    placeholder="Enter subject name (e.g. Pak Studies)"
                    className="mt-2 w-full h-9 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs"
                  />
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
                  Homework Title *
                </label>
                <input
                  required
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Exercise 4.2 Q1-Q6 + Reading Page 34"
                  className="w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-emerald-500 font-medium"
                />
              </div>
            </div>

            {/* Diary Date + Due Date + Marks */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5 flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-slate-400" /> Diary Date *
                </label>
                <input
                  required
                  type="date"
                  value={diaryDate}
                  onChange={(e) => setDiaryDate(e.target.value)}
                  className="w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-medium"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5 flex items-center gap-1.5">
                  <Clock className="w-3.5 h-3.5 text-slate-400" /> Due Date *
                </label>
                <input
                  required
                  type="date"
                  value={dueDate}
                  min={diaryDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-medium"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5 flex items-center gap-1.5">
                  <Award className="w-3.5 h-3.5 text-slate-400" /> Total Marks
                </label>
                <input
                  type="number"
                  min="1"
                  max="200"
                  value={totalMarks}
                  onChange={(e) => setTotalMarks(parseInt(e.target.value, 10) || 10)}
                  className="w-full h-10 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-xs font-bold"
                />
              </div>
            </div>

            {/* Details */}
            <div>
              <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5 flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5 text-slate-400" /> Homework Details *
              </label>
              <textarea
                required={!aiSummary.trim()}
                rows={4}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Write clear homework instructions, page numbers, or questions..."
                className="w-full rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 p-3 text-xs leading-relaxed focus:ring-2 focus:ring-emerald-500"
              />
            </div>

            {/* File + Picture Upload Grid */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Picture Upload with Gemini AI Summary */}
              <div className="p-4 rounded-2xl border border-indigo-200/80 dark:border-indigo-900/50 bg-indigo-50/40 dark:bg-indigo-950/20 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-indigo-800 dark:text-indigo-300 flex items-center gap-1.5">
                    <ImageIcon className="h-4 w-4" /> Picture Upload (Gemini AI Summary)
                  </span>
                  {imageDataUrl && (
                    <button
                      type="button"
                      onClick={() => {
                        setImageDataUrl('');
                        setImageFileName('');
                      }}
                      className="text-rose-500 hover:text-rose-600 p-1 rounded"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <input
                  id="hw-pic-input"
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.[0]) handlePictureUpload(e.target.files[0]);
                  }}
                />

                {imageDataUrl ? (
                  <div className="space-y-2">
                    <img
                      src={imageDataUrl}
                      alt="Homework upload preview"
                      className="w-full h-36 object-cover rounded-xl border border-indigo-200 dark:border-indigo-800"
                    />
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] text-slate-500 truncate">{imageFileName}</span>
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
                        className="h-7 px-2.5 rounded-lg text-[11px] font-bold gap-1"
                      >
                        <Sparkles className="h-3 w-3 text-indigo-500" />
                        {isSummarizing ? 'Summarizing...' : 'Re-Summarize with Gemini'}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => document.getElementById('hw-pic-input')?.click()}
                    className="w-full py-6 border-2 border-dashed border-indigo-200 dark:border-indigo-800 rounded-xl text-center hover:border-indigo-400 transition-colors"
                  >
                    <ImageIcon className="h-6 w-6 mx-auto text-indigo-500 mb-1" />
                    <p className="text-xs font-bold text-indigo-700 dark:text-indigo-300">
                      Upload Homework Photo
                    </p>
                    <p className="text-[11px] text-slate-500 mt-0.5">
                      Gemini reads the photo and builds a text summary for Principal
                    </p>
                  </button>
                )}
              </div>

              {/* Document / File Upload */}
              <div className="p-4 rounded-2xl border border-slate-200/80 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-800/30 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                    <Upload className="h-4 w-4" /> Worksheet / Document Upload
                  </span>
                  {fileAttachment && (
                    <button
                      type="button"
                      onClick={() => setFileAttachment('')}
                      className="text-rose-500 hover:text-rose-600 p-1 rounded"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>

                <input
                  id="hw-doc-input"
                  type="file"
                  accept=".pdf,.doc,.docx,.txt,image/*"
                  className="hidden"
                  onChange={(e) => {
                    if (e.target.files?.[0]) handleDocFile(e.target.files[0]);
                  }}
                />

                <button
                  type="button"
                  onClick={() => document.getElementById('hw-doc-input')?.click()}
                  className="w-full py-6 border-2 border-dashed border-slate-200 dark:border-slate-700 rounded-xl text-center hover:border-emerald-400 transition-colors"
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
                      <p className="text-[11px] text-slate-400 mt-0.5">PDF, DOC, TXT, or Image</p>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Text Summary Sent to Principal */}
            {(imageDataUrl || aiSummary) && (
              <div className="p-4 rounded-2xl bg-emerald-50/60 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-800 space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs font-bold text-emerald-800 dark:text-emerald-300 flex items-center gap-1.5">
                    <Sparkles className="h-3.5 w-3.5" /> Text Summary Sent to Principal
                  </label>
                  {isSummarizing && (
                    <span className="text-[11px] font-semibold text-indigo-600 animate-pulse">
                      Reading picture with Gemini...
                    </span>
                  )}
                </div>
                <textarea
                  rows={3}
                  value={aiSummary}
                  onChange={(e) => setAiSummary(e.target.value)}
                  placeholder="Gemini AI summary from picture appears here (or edit manually in text format)..."
                  className="w-full rounded-xl bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-800 p-3 text-xs leading-relaxed"
                />
              </div>
            )}

            <div className="pt-4 flex justify-end gap-2 border-t border-slate-100 dark:border-slate-800">
              <Button
                type="button"
                variant="outline"
                onClick={() => setClassId('')}
                className="h-10 px-4 rounded-xl text-xs font-semibold"
              >
                Back to Classes
              </Button>
              <Button
                type="submit"
                disabled={isSubmitting || isSummarizing}
                className="h-10 px-6 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white font-semibold text-xs shadow-sm flex items-center gap-1.5 disabled:opacity-50"
              >
                <Send className="h-4 w-4" />
                {isSubmitting ? 'Sending to Principal...' : 'Submit Homework to Principal'}
              </Button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
