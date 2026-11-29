import { useState, useEffect, useCallback, useMemo } from 'react';
import { EVENTS, useEventListener } from '../../lib/events';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { User, Class, ExamResult } from '../../types';
import {
  getTeacherClasses,
  getAllClasses,
  getAllUsers,
  getAllExamResults,
  createExamResult,
  updateExamResult,
  createParentNotification,
} from '../../lib/api';
import { BLS_OFFICIAL_SUBJECTS } from '../../lib/constants';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { Save, ArrowLeft, Trophy } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

export default function TeacherResultsEntry() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [assignedClasses, setAssignedClasses] = useState<(Class & { subject: string })[]>([]);
  const [selectedClass, setSelectedClass] = useState<string>('');
  const [assignedSubject, setAssignedSubject] = useState<string>('');
  const [selectedSubject, setSelectedSubject] = useState<string>('');
  const [session, setSession] = useState<string>('Final Term 2026');
  const [students, setStudents] = useState<User[]>([]);
  const [existingResults, setExistingResults] = useState<ExamResult[]>([]);
  const [isLoading, setIsLoading] = useState(true);

  // Marks state: { studentId: { obtained, total, grade, remarks } }
  const [marksData, setMarksData] = useState<Record<string, { obtained: string, total: string, grade: string, remarks: string }>>({});

  const fetchData = useCallback(async () => {
    if (!user) return;
    try {
      const [tClasses, allClasses, allResults] = await Promise.all([
        getTeacherClasses(user.id),
        getAllClasses(),
        getAllExamResults(),
      ]);

      const mapped = tClasses.map(tc => {
        const c = allClasses.find(cls => cls.id === tc.classId);
        return { ...c, subject: tc.subject } as Class & { subject: string };
      }).filter(c => c.name);

      setAssignedClasses(mapped);
      setExistingResults(allResults);
    } catch {
      toast.error('Failed to load data');
    } finally {
      setIsLoading(false);
    }
  }, [user]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  useEventListener(EVENTS.USER_CHANGE, fetchData);
  useEventListener(EVENTS.CLASS_CHANGE, fetchData);

  const availableSubjects = useMemo(() => {
    const cls = assignedClasses.find((c) => c.id === selectedClass);
    const fromClass = cls?.subjects?.filter((s) => s && s !== 'All Subjects') || [];
    const fromUser = user?.subjects?.filter((s) => s && s !== 'All Subjects') || [];
    return Array.from(new Set([...fromClass, ...fromUser, ...BLS_OFFICIAL_SUBJECTS]));
  }, [assignedClasses, selectedClass, user]);

  const buildInitialMarks = useCallback(
    (studentList: User[], subjectName: string, sessionName: string, resultsList: ExamResult[]) => {
      const normalizedSession = sessionName.trim().toLowerCase();
      const normalizedSubject = subjectName.trim().toLowerCase();
      const initial: Record<string, { obtained: string; total: string; grade: string; remarks: string }> = {};

      studentList.forEach((s) => {
        const existing = resultsList.find(
          (r) => r.studentId === s.id && r.session.trim().toLowerCase() === normalizedSession
        );
        const existingExam = existing?.exams?.find(
          (ex) => ex.subject.trim().toLowerCase() === normalizedSubject
        );

        if (existingExam) {
          initial[s.id] = {
            obtained: String(existingExam.obtainedMarks),
            total: String(existingExam.totalMarks),
            grade: existingExam.grade,
            remarks: existing?.remarks || '',
          };
        } else {
          initial[s.id] = {
            obtained: '',
            total: '100',
            grade: '-',
            remarks: existing?.remarks || '',
          };
        }
      });

      return initial;
    },
    []
  );

  const handleClassSelect = async (classId: string, subject: string) => {
    setSelectedClass(classId);
    setAssignedSubject(subject);

    const cls = assignedClasses.find((c) => c.id === classId);
    const fromClass = cls?.subjects?.filter((s) => s && s !== 'All Subjects') || [];
    const fromUser = user?.subjects?.filter((s) => s && s !== 'All Subjects') || [];
    const subjectChoices = Array.from(new Set([...fromClass, ...fromUser, ...BLS_OFFICIAL_SUBJECTS]));
    const resolvedSubject =
      !subject || subject === 'All Subjects' ? subjectChoices[0] || 'English' : subject;
    setSelectedSubject(resolvedSubject);

    setIsLoading(true);
    try {
      const [allUsers, allResults] = await Promise.all([
        getAllUsers(),
        getAllExamResults(),
      ]);
      setExistingResults(allResults);
      const filtered = allUsers.filter(
        (u) => u.role === 'student' && u.status === 'active' && u.classId === classId
      );
      setStudents(filtered);
      setMarksData(buildInitialMarks(filtered, resolvedSubject, session, allResults));
    } catch {
      toast.error('Failed to load students');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (!selectedClass || !selectedSubject || students.length === 0) return;
    setMarksData(buildInitialMarks(students, selectedSubject, session, existingResults));
  }, [selectedClass, selectedSubject, session, students, existingResults, buildInitialMarks]);

  const calculateGrade = (obtained: number, total: number) => {
    if (total <= 0) return 'F';
    const p = (obtained / total) * 100;
    if (p >= 90) return 'A+';
    if (p >= 80) return 'A';
    if (p >= 70) return 'B';
    if (p >= 60) return 'C';
    if (p >= 50) return 'D';
    return 'F';
  };

  const handleMarkChange = (studentId: string, field: string, value: string) => {
    setMarksData(prev => {
      const current = prev[studentId] || { obtained: '', total: '100', grade: '-', remarks: '' };
      const updated = { ...current, [field]: value };
      if (field === 'obtained' || field === 'total') {
        if (updated.obtained.trim() === '') {
          updated.grade = '-';
        } else {
          const obs = parseFloat(updated.obtained) || 0;
          const tot = parseFloat(updated.total) || 100;
          updated.grade = calculateGrade(obs, tot);
        }
      }
      return { ...prev, [studentId]: updated };
    });
  };

  const handleSaveResults = async () => {
    if (!selectedClass || !selectedSubject || students.length === 0) return;
    const cleanSession = session.trim();
    if (!cleanSession) {
      toast.error('Please enter an exam term / session name.');
      return;
    }

    const enteredStudents = students.filter((s) => {
      const val = marksData[s.id]?.obtained;
      return val !== undefined && val.trim() !== '' && !isNaN(Number(val));
    });

    if (enteredStudents.length === 0) {
      toast.error('Please enter marks for at least one student before submitting.');
      return;
    }

    for (const student of enteredStudents) {
      const data = marksData[student.id];
      const obt = Number(data.obtained);
      const tot = Number(data.total);
      if (isNaN(tot) || tot <= 0) {
        toast.error(`Invalid total marks for ${student.name}.`);
        return;
      }
      if (obt < 0 || obt > tot) {
        toast.error(`Obtained marks for ${student.name} must be between 0 and ${tot}.`);
        return;
      }
    }

    setIsLoading(true);
    try {
      const clsObj = assignedClasses.find((c) => c.id === selectedClass);
      const clsLabel = clsObj
        ? `${clsObj.name}${clsObj.section ? ` (${clsObj.section})` : ''}`
        : undefined;
      const normalizedSession = cleanSession.toLowerCase();
      const normalizedSubject = selectedSubject.trim().toLowerCase();

      const promises = enteredStudents.map(async (student) => {
        const data = marksData[student.id];
        const obt = parseFloat(data.obtained);
        const tot = parseFloat(data.total) || 100;
        const grade = calculateGrade(obt, tot);

        const subjectExam = {
          subject: selectedSubject,
          totalMarks: tot,
          obtainedMarks: obt,
          grade,
        };

        const existing = existingResults.find(
          (r) => r.studentId === student.id && r.session.trim().toLowerCase() === normalizedSession
        );

        if (existing) {
          const existingExams = Array.isArray(existing.exams) ? existing.exams : [];
          const hasSubject = existingExams.some(
            (ex) => ex.subject.trim().toLowerCase() === normalizedSubject
          );
          const mergedExams = hasSubject
            ? existingExams.map((ex) =>
                ex.subject.trim().toLowerCase() === normalizedSubject ? subjectExam : ex
              )
            : [...existingExams, subjectExam];

          const aggObt = mergedExams.reduce((sum, ex) => sum + (Number(ex.obtainedMarks) || 0), 0);
          const aggTot = mergedExams.reduce((sum, ex) => sum + (Number(ex.totalMarks) || 0), 0);
          const standing: ExamResult['standing'] =
            aggTot > 0 && aggObt / aggTot >= 0.4 ? 'PROMOTED' : 'HELD';

          await updateExamResult(existing.id, {
            classId: selectedClass,
            session: cleanSession,
            exams: mergedExams,
            standing,
            remarks: data.remarks?.trim() || existing.remarks || 'Performance recorded.',
          });
        } else {
          const payload: Omit<ExamResult, 'id'> = {
            studentId: student.id,
            classId: selectedClass,
            session: cleanSession,
            exams: [subjectExam],
            attendance: 95,
            rank: 'N/A',
            standing: tot > 0 && obt / tot >= 0.4 ? 'PROMOTED' : 'HELD',
            remarks: data.remarks?.trim() || 'Performance recorded.',
            createdAt: new Date().toISOString(),
          };
          await createExamResult(payload);
        }

        await createParentNotification({
          studentId: student.id,
          studentName: student.name,
          studentRegNo: student.regNo,
          classId: selectedClass,
          className: clsLabel,
          title: `Exam Result Updated: ${selectedSubject}`,
          message: `${cleanSession} — ${selectedSubject}: ${obt}/${tot} (${grade}).${
            data.remarks?.trim() ? ` Remarks: ${data.remarks.trim()}` : ''
          }`,
          type: 'result',
          senderName: user?.name || 'Teacher',
          senderRole: 'teacher',
          channel: 'push',
          isRead: false,
          createdAt: new Date().toISOString(),
        });
      });

      await Promise.all(promises);
      toast.success(`Saved ${enteredStudents.length} student result(s) for ${selectedSubject}!`);
      navigate('/teacher/dashboard');
    } catch {
      toast.error('Failed to submit results');
    } finally {
      setIsLoading(false);
    }
  };

  if (isLoading && assignedClasses.length === 0) return (
    <div className="flex items-center justify-center py-24">
      <div className="w-8 h-8 border-4 border-emerald-500 border-t-transparent rounded-full animate-spin" />
    </div>
  );

  return (
    <div className="space-y-6 max-w-6xl mx-auto">
      <div className="flex items-center gap-4 mb-4">
        <Button variant="ghost" onClick={() => navigate('/teacher/dashboard')} className="h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-800">
          <ArrowLeft className="h-4 w-4 mr-1.5" /> Back
        </Button>
        <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight">Exam Results Entry</h1>
      </div>

      {!selectedClass ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
          {assignedClasses.map((cls, idx) => (
            <div key={idx} className="bg-white p-6 rounded-2xl border border-slate-100 shadow-sm hover:shadow-md transition-all cursor-pointer group dark:bg-slate-900 dark:border-slate-800" onClick={() => handleClassSelect(cls.id, cls.subject)}>
              <div className="w-12 h-12 rounded-xl bg-primary/10 flex items-center justify-center text-primary mb-5 group-hover:bg-primary group-hover:text-white transition-colors">
                 <Trophy className="h-6 w-6" />
              </div>
              <h3 className="lms-card-title">{cls.name} <span className="text-sm font-normal text-slate-400">({cls.section})</span></h3>
              <p className="lms-meta mt-1.5">Subject: {cls.subject}</p>
              <div className="mt-5 flex items-center gap-2 text-primary font-semibold text-sm">
                Enter Marks <ArrowLeft className="h-4 w-4 rotate-180" />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-slate-100 shadow-sm overflow-hidden dark:bg-slate-900 dark:border-slate-800">
          <div className="p-6 border-b border-slate-100 flex flex-col lg:flex-row justify-between lg:items-center gap-4 bg-slate-50/50 dark:border-slate-800 dark:bg-slate-800/30">
            <div>
              <h2 className="lms-section-title">Class {assignedClasses.find(c => c.id === selectedClass)?.name} — {selectedSubject}</h2>
              <p className="lms-meta mt-0.5">Enter marks for students in this class. Blank rows are skipped.</p>
            </div>
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <Label className="text-[11px] font-semibold text-slate-500 block mb-1">Term / Session</Label>
                <Input
                  type="text"
                  value={session}
                  onChange={(e) => setSession(e.target.value)}
                  placeholder="e.g. Final Term 2026"
                  className="h-10 w-44 text-xs font-semibold rounded-xl"
                />
              </div>
              {(!assignedSubject || assignedSubject === 'All Subjects') && (
                <div>
                  <Label className="text-[11px] font-semibold text-slate-500 block mb-1">Subject</Label>
                  <select
                    value={selectedSubject}
                    onChange={(e) => setSelectedSubject(e.target.value)}
                    className="h-10 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 px-3 text-xs font-semibold text-slate-900 dark:text-white"
                  >
                    {availableSubjects.map((subj) => (
                      <option key={subj} value={subj}>
                        {subj}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              <Button onClick={handleSaveResults} disabled={isLoading || students.length === 0} className="font-semibold text-sm px-7 h-10">
                 <Save className="h-4 w-4 mr-2" /> Submit to Principal
              </Button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="min-w-full divide-y divide-slate-100 dark:divide-slate-800">
              <thead className="bg-slate-50/50 dark:bg-slate-800/30">
                <tr>
                   <th className="px-6 py-4 text-left lms-table-header">Student Name</th>
                   <th className="px-6 py-4 text-center lms-table-header">Obtained Marks</th>
                   <th className="px-6 py-4 text-center lms-table-header">Total Marks</th>
                   <th className="px-6 py-4 text-center lms-table-header">Grade</th>
                   <th className="px-6 py-4 text-left lms-table-header">Remarks</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-50 bg-white dark:divide-slate-800 dark:bg-slate-900">
                {students.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="px-6 py-12 text-center text-sm text-slate-400">
                      No active students enrolled in this class yet.
                    </td>
                  </tr>
                ) : (
                  students.map(s => (
                    <tr key={s.id} className="hover:bg-slate-50/50 dark:hover:bg-slate-800/30 transition-colors">
                      <td className="px-6 py-5">
                        <div className="text-sm font-semibold text-slate-900 dark:text-white">{s.name}</div>
                        <div className="lms-meta">ID: {s.schoolId}</div>
                      </td>
                      <td className="px-8 py-6 text-center">
                        <Input 
                          type="number" 
                          min={0}
                          value={marksData[s.id]?.obtained ?? ''} 
                          onChange={(e) => handleMarkChange(s.id, 'obtained', e.target.value)}
                          className="w-24 mx-auto text-center"
                          placeholder="--"
                        />
                      </td>
                      <td className="px-8 py-6 text-center">
                        <Input 
                          type="number" 
                          min={1}
                          value={marksData[s.id]?.total ?? '100'} 
                          onChange={(e) => handleMarkChange(s.id, 'total', e.target.value)}
                          className="w-24 mx-auto text-center opacity-70"
                          placeholder="100"
                        />
                      </td>
                      <td className="px-8 py-6 text-center">
                         <span className={`inline-flex items-center justify-center w-10 h-10 rounded-full font-black text-xs border-2 ${
                           marksData[s.id]?.grade === 'F' ? 'bg-rose-50 text-rose-500 border-rose-100' : 'bg-emerald-50 text-emerald-500 border-emerald-100'
                         }`}>
                           {marksData[s.id]?.grade || '-'}
                         </span>
                      </td>
                      <td className="px-8 py-6">
                        <Input 
                          value={marksData[s.id]?.remarks ?? ''} 
                          onChange={(e) => handleMarkChange(s.id, 'remarks', e.target.value)}
                          className="min-w-[200px]"
                          placeholder="e.g. Excellent progress..."
                        />
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
