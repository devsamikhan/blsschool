import React, { useEffect, useState, useCallback, useMemo } from 'react';
import { useAuth } from '../../contexts/AuthContext/AuthContext';
import { User, Class, Homework, Submission, AttendanceRecord, ExamResult } from '../../types';
import { 
  getAllUsers, getAllClasses, getTeacherClasses, 
  getAllHomework, getAllSubmissions, getAllAttendance, 
  getExamResultsByStudent, updateUser 
} from '../../lib/api';
import { createUserWithRelations, updateUserWithRelations } from '../../lib/DataManager';
import { archiveUserRecord } from '../../lib/users/userLifecycleEngine';
import { 
  Plus, Trash2, Edit2, Users, 
  BarChart2, BookOpen, CheckCircle2, Clock, 
  TrendingUp, Phone, Mail, LayoutGrid, Table as TableIcon, 
  GraduationCap, Award 
} from 'lucide-react';
import { Button } from '../../components/ui/button';
import { toast } from 'sonner';
import { EVENTS, useEventListener } from '../../lib/events';
import { cn } from '../../lib/utils';
import { DataTable, Column } from '@/components/common/DataTable';
import { SearchBar } from '@/components/common/SearchBar';
import { smartSearchFilter, buildUserSearchFields } from '@/lib/search/smartSearch';
import { AppModal } from '@/components/common/AppModal';
import { Skeleton } from '../../components/ui/SkeletonLoader';
import { formatPkPhone, formatPkPhoneInput } from '@/lib/phoneUtils';

interface StudentTableRow extends User {
  className: string;
  guardianName: string;
  guardianPhone: string;
}

export function TeacherStudentManagement() {
  const { user } = useAuth();
  const [students, setStudents] = useState<User[]>([]);
  const [assignedClasses, setAssignedClasses] = useState<Class[]>([]);
  const [allUsers, setAllUsers] = useState<User[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  const [searchQuery, setSearchQuery] = useState('');
  const [classFilter, setClassFilter] = useState('ALL');

  // Modals
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isInsightsOpen, setIsInsightsOpen] = useState(false);
  const [editingStudent, setEditingStudent] = useState<User | null>(null);
  const [selectedStudent, setSelectedStudent] = useState<User | null>(null);

  // Form State
  const [formData, setFormData] = useState({
    name: '',
    classId: '',
    phone: '',
    email: '',
    address: '',
    status: 'active' as User['status'],
    password: '',
  });
  const [parentData, setParentData] = useState({
    name: '',
    phone: '',
    email: '',
  });
  const [isSubmitting, setIsSubmitting] = useState(false);

  // Insights State
  const [turnInAverage, setTurnInAverage] = useState<string>('N/A');
  const [insights, setInsights] = useState({
    homeworkCompletion: 0,
    attendanceRate: 0,
    avgGrade: 'N/A',
    totalHomework: 0,
    submittedHomework: 0,
    totalAttendanceDays: 0,
    participationStatus: 'No Records Yet',
  });

  const fetchData = useCallback(async (silent = false) => {
    if (!user) return;
    if (!silent) setIsLoading(true);
    try {
      const [allU, allC, tClasses, allHw, allSubs] = await Promise.all([
        getAllUsers(),
        getAllClasses(),
        getTeacherClasses(user.id),
        getAllHomework(),
        getAllSubmissions(),
      ]);

      const teacherClassIds = tClasses.map((tc) => tc.classId);
      const myClasses = allC.filter((c) => teacherClassIds.includes(c.id));
      const myStudents = allU.filter(
        (u) => u.role === 'student' && teacherClassIds.includes(u.classId || '')
      );
      const myClassSet = new Set(teacherClassIds);
      const myStudentIds = new Set(myStudents.map((s) => s.id));
      const myHomework = allHw.filter((h) => myClassSet.has(h.classId));
      const myHomeworkIds = new Set(myHomework.map((h) => h.id));

      const totalExpected = myHomework.reduce(
        (sum, h) => sum + myStudents.filter((s) => s.classId === h.classId).length,
        0
      );
      const totalSubmitted = allSubs.filter(
        (sub) => myHomeworkIds.has(sub.homeworkId) && myStudentIds.has(sub.studentId)
      ).length;

      setTurnInAverage(
        totalExpected > 0
          ? `${Math.min(100, Math.round((totalSubmitted / totalExpected) * 100))}%`
          : 'N/A'
      );

      setAllUsers(allU);
      setAssignedClasses(myClasses);
      setStudents(myStudents);
    } catch {
      toast.error('Failed to load enrolled student roster.');
    } finally {
      setIsLoading(false);
    }
  }, [user]);

  const handleLiveRefresh = useCallback(() => {
    void fetchData(true);
  }, [fetchData]);

  useEffect(() => {
    void fetchData(false);
  }, [fetchData]);

  useEventListener(EVENTS.USER_CHANGE, handleLiveRefresh);
  useEventListener(EVENTS.CLASS_CHANGE, handleLiveRefresh);
  useEventListener(EVENTS.HOMEWORK_CHANGE, handleLiveRefresh);
  useEventListener(EVENTS.SUBMISSION_CHANGE, handleLiveRefresh);

  const handleOpenInsights = async (student: User) => {
    setSelectedStudent(student);
    setIsInsightsOpen(true);
    try {
      const [homework, submissions, attendance, results] = await Promise.all([
        getAllHomework(),
        getAllSubmissions(),
        getAllAttendance(),
        getExamResultsByStudent(student.id),
      ]);

      const classHomework = homework.filter((h) => h.classId === student.classId);
      const classHomeworkIds = new Set(classHomework.map((h) => h.id));
      const studentSubmissions = submissions.filter(
        (s) => s.studentId === student.id && classHomeworkIds.has(s.homeworkId)
      );
      const studentAttendance = attendance.filter((a) => a.classId === student.classId);

      let markedAttendanceDays = 0;
      let presentCount = 0;
      for (const curr of studentAttendance) {
        const record = curr.records.find((r) => r.studentId === student.id);
        if (record) {
          markedAttendanceDays += 1;
          if (record.status === 'present' || record.status === 'late') {
            presentCount += 1;
          }
        }
      }

      const validResults = results.filter(
        (r) => Array.isArray(r.exams) && r.exams.some((e) => (Number(e.totalMarks) || 0) > 0)
      );
      const avgMarks =
        validResults.length > 0
          ? validResults.reduce((acc, curr) => {
              const validExams = curr.exams.filter((e) => (Number(e.totalMarks) || 0) > 0);
              const ratioSum = validExams.reduce(
                (s, e) => s + (Number(e.obtainedMarks) || 0) / Number(e.totalMarks),
                0
              );
              return acc + (validExams.length > 0 ? ratioSum / validExams.length : 0);
            }, 0) / validResults.length
          : null;

      const hwCompletion =
        classHomework.length > 0
          ? Math.min(100, Math.round((studentSubmissions.length / classHomework.length) * 100))
          : 0;
      const attRate =
        markedAttendanceDays > 0 ? Math.round((presentCount / markedAttendanceDays) * 100) : 0;

      let participationStatus = 'No Records Yet';
      if (markedAttendanceDays > 0 || classHomework.length > 0) {
        if (
          (markedAttendanceDays === 0 || attRate >= 85) &&
          (classHomework.length === 0 || hwCompletion >= 75)
        ) {
          participationStatus = 'Regular & Good Standing';
        } else if (attRate >= 70 || hwCompletion >= 50) {
          participationStatus = 'Satisfactory';
        } else {
          participationStatus = 'Needs Attention';
        }
      }

      setInsights({
        homeworkCompletion: hwCompletion,
        attendanceRate: attRate,
        avgGrade: avgMarks !== null ? `${(avgMarks * 100).toFixed(1)}%` : 'N/A',
        totalHomework: classHomework.length,
        submittedHomework: studentSubmissions.length,
        totalAttendanceDays: markedAttendanceDays,
        participationStatus,
      });
    } catch {
      toast.error('Failed to analyze student academic performance.');
    }
  };

  const handleOpenModal = (student?: User) => {
    if (student) {
      setEditingStudent(student);
      setFormData({
        name: student.name,
        classId: student.classId || assignedClasses[0]?.id || '',
        phone: formatPkPhone(student.phone),
        email: student.email || '',
        address: student.address || '',
        status: student.status || 'active',
        password: '',
      });
      const parent = allUsers.find((u) => u.role === 'parent' && u.studentIds?.includes(student.id));
      setParentData({
        name: parent?.name || '',
        phone: formatPkPhone(parent?.phone),
        email: parent?.email || '',
      });
    } else {
      setEditingStudent(null);
      setFormData({
        name: '',
        classId: assignedClasses[0]?.id || '',
        phone: '',
        email: '',
        address: '',
        status: 'active',
        password: '',
      });
      setParentData({ name: '', phone: '', email: '' });
    }
    setIsModalOpen(true);
  };

  const generateTempPassword = (): string => {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
    const bytes = new Uint32Array(10);
    crypto.getRandomValues(bytes);
    let out = 'BLS@';
    for (let i = 0; i < bytes.length; i += 1) {
      out += chars[bytes[i] % chars.length];
    }
    return out;
  };

  const handleSubmitStudent = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.name.trim() || !formData.classId) {
      toast.error('Student name and classroom are required.');
      return;
    }
    if (!assignedClasses.some((c) => c.id === formData.classId)) {
      toast.error('Please select one of your assigned classrooms.');
      return;
    }

    try {
      setIsSubmitting(true);
      const normalizedStudentPhone = formatPkPhone(formData.phone);
      const normalizedParentPhone = formatPkPhone(parentData.phone);
      if (editingStudent) {
        await updateUserWithRelations(editingStudent.id, {
          name: formData.name.trim(),
          email: formData.email.trim(),
          phone: normalizedStudentPhone,
          address: formData.address.trim(),
          status: formData.status,
          password: formData.password || undefined,
          newClassId: formData.classId,
          oldClassId: editingStudent.classId,
        });

        const linkedParent = allUsers.find(
          (u) => u.role === 'parent' && u.studentIds?.includes(editingStudent.id)
        );
        if (linkedParent) {
          if (parentData.name.trim() || normalizedParentPhone || parentData.email.trim()) {
            await updateUser(linkedParent.id, {
              name: parentData.name.trim() || linkedParent.name,
              phone: normalizedParentPhone,
              email: parentData.email.trim() || linkedParent.email,
            });
          }
        } else if (parentData.name.trim() && (normalizedParentPhone || parentData.email.trim())) {
          await createUserWithRelations({
            name: parentData.name.trim(),
            role: 'parent',
            password: generateTempPassword(),
            phone: normalizedParentPhone,
            email: parentData.email.trim(),
            studentIds: [editingStudent.id],
          });
        }

        toast.success('Student profile updated successfully.');
      } else {
        const saved = await createUserWithRelations({
          name: formData.name.trim(),
          role: 'student',
          password: formData.password || generateTempPassword(),
          classId: formData.classId,
          email: formData.email.trim(),
          phone: normalizedStudentPhone,
          address: formData.address.trim(),
        });

        if (parentData.name.trim() && (normalizedParentPhone || parentData.email.trim())) {
          await createUserWithRelations({
            name: parentData.name.trim(),
            role: 'parent',
            password: generateTempPassword(),
            phone: normalizedParentPhone,
            email: parentData.email.trim(),
            studentIds: [saved.id],
          });
        }
        toast.success('Student and guardian registered successfully.');
      }

      setIsModalOpen(false);
      fetchData();
    } catch {
      toast.error('Failed to process student registration.');
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleDeleteStudent = async (id: string, name: string) => {
    if (!confirm(`Are you sure you want to archive student record "${name}"?`)) return;
    try {
      await archiveUserRecord(id, {
        archivedBy: user?.name || 'Teacher',
        archivedByRole: user?.role || 'teacher',
        reason: 'Archived via Teacher Student Management',
      });
      toast.success('Student record archived safely (historical records preserved).');
      fetchData();
    } catch {
      toast.error('Failed to archive student record.');
    }
  };

  // Table Data Mapping
  const tableData: StudentTableRow[] = useMemo(() => {
    return students.map((s) => {
      const cls = assignedClasses.find((c) => c.id === s.classId);
      const parent = allUsers.find((u) => u.role === 'parent' && u.studentIds?.includes(s.id));
      return {
        ...s,
        className: cls
          ? `Grade ${cls.name}${cls.section ? ` (${cls.section})` : ''}`
          : 'Class Section',
        guardianName: parent?.name || s.fatherName || 'Not Registered',
        guardianPhone: formatPkPhone(parent?.whatsappPhone || parent?.phone || s.whatsappPhone || s.phone) || 'N/A',
      };
    });
  }, [students, assignedClasses, allUsers]);

  const filteredGridStudents: StudentTableRow[] = useMemo(() => {
    const byClass =
      classFilter === 'ALL'
        ? tableData
        : tableData.filter((s) => s.classId === classFilter);
    if (!searchQuery.trim()) return byClass;
    return smartSearchFilter(byClass, searchQuery, (row) => [
      ...buildUserSearchFields(row, row.className),
      { value: row.guardianName, weight: 1.15 },
      { value: row.guardianPhone, weight: 1.25, isPhone: true },
    ]);
  }, [tableData, classFilter, searchQuery]);

  const classOptions = useMemo(() => {
    return assignedClasses.map((c) => ({
      label: `Grade ${c.name}${c.section ? ` (${c.section})` : ''}`,
      value: c.id,
    }));
  }, [assignedClasses]);

  const columns: Column<StudentTableRow>[] = [
    {
      header: 'Student Name & UID',
      accessorKey: 'name',
      sortable: true,
      cell: (row) => (
        <div className="flex items-center gap-3">
          <div className="h-8 w-8 rounded-lg bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-400 flex items-center justify-center font-bold text-xs border border-indigo-100 dark:border-indigo-800">
            {row.name.charAt(0)}
          </div>
          <div>
            <div className="font-semibold text-slate-900 dark:text-white text-xs">{row.name}</div>
            <div className="text-[11px] text-slate-400 font-mono mt-0.5">{row.schoolId || 'STU-ID'}</div>
          </div>
        </div>
      ),
    },
    {
      header: 'Classroom',
      accessorKey: 'className',
      sortable: true,
      cell: (row) => (
        <span className="text-xs font-semibold text-slate-800 dark:text-slate-200">
          {row.className}
        </span>
      ),
    },
    {
      header: 'Linked Guardian',
      accessorKey: 'guardianName',
      sortable: true,
      cell: (row) => (
        <div>
          <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">{row.guardianName}</div>
          <div className="text-[11px] text-slate-400 font-mono mt-0.5">{row.guardianPhone}</div>
        </div>
      ),
    },
    {
      header: 'Status',
      accessorKey: 'status',
      cell: (row) => (
        <span
          className={cn(
            'px-2 py-0.5 text-[10px] font-bold uppercase rounded-md border inline-block',
            row.status === 'active'
              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
              : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-400'
          )}
        >
          {row.status}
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
            onClick={() => handleOpenInsights(row)}
            className="min-h-[44px] px-3 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-xs flex items-center gap-1"
          >
            <BarChart2 className="h-3.5 w-3.5" /> Insights
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => handleOpenModal(row)}
            className="min-h-[44px] min-w-[44px] p-0 rounded-lg text-slate-400 hover:text-indigo-600 hover:bg-slate-100 dark:hover:bg-slate-800"
            title="Edit Student"
          >
            <Edit2 className="h-4 w-4" />
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => handleDeleteStudent(row.id, row.name)}
            className="min-h-[44px] min-w-[44px] p-0 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
            title="Archive Record"
          >
            <Trash2 className="h-4 w-4" />
          </Button>
        </div>
      ),
    },
  ];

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
        <div className="min-w-0">
          <h1 className="text-2xl sm:text-3xl font-extrabold text-slate-900 dark:text-white tracking-tight break-words">
            Enrolled Students Directory
          </h1>
          <p className="text-slate-500 font-medium text-xs sm:text-sm mt-1">
            Browse students in your assigned classroom sections, review performance, and manage guardian records.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          {/* View Mode Switcher */}
          <div className="flex items-center bg-slate-100 dark:bg-slate-800 p-1 rounded-xl border border-slate-200 dark:border-slate-700 shrink-0">
            <button
              type="button"
              onClick={() => setViewMode('grid')}
              className={cn(
                'min-h-[44px] min-w-[44px] p-2 rounded-lg transition-all flex items-center justify-center',
                viewMode === 'grid'
                  ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                  : 'text-slate-400 hover:text-slate-600'
              )}
              title="Grid View"
            >
              <LayoutGrid className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode('table')}
              className={cn(
                'min-h-[44px] min-w-[44px] p-2 rounded-lg transition-all flex items-center justify-center',
                viewMode === 'table'
                  ? 'bg-white dark:bg-slate-900 text-indigo-600 dark:text-indigo-400 shadow-xs'
                  : 'text-slate-400 hover:text-slate-600'
              )}
              title="Table View"
            >
              <TableIcon className="h-4 w-4" />
            </button>
          </div>

          <Button
            onClick={() => handleOpenModal()}
            className="min-h-[44px] flex-1 sm:flex-initial px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-sm flex items-center justify-center gap-2"
          >
            <Plus className="h-4 w-4 shrink-0" /> Enroll Student
          </Button>
        </div>
      </div>

      {/* Metrics Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-4">
        <div className="p-3 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 uppercase tracking-wider truncate">Total Enrolled</p>
          <h3 className="text-xl sm:text-2xl font-bold text-slate-900 dark:text-white mt-1">{students.length}</h3>
          <p className="text-[11px] text-slate-400 mt-0.5">Enrolled candidates</p>
        </div>

        <div className="p-3 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 uppercase tracking-wider truncate">Active Pupils</p>
          <h3 className="text-xl sm:text-2xl font-bold text-emerald-600 dark:text-emerald-400 mt-1">
            {students.filter((s) => s.status === 'active').length}
          </h3>
          <p className="text-[11px] text-slate-400 mt-0.5">Active standing</p>
        </div>

        <div className="p-3 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 uppercase tracking-wider truncate">Assigned Classes</p>
          <h3 className="text-xl sm:text-2xl font-bold text-indigo-600 dark:text-indigo-400 mt-1">
            {assignedClasses.length}
          </h3>
          <p className="text-[11px] text-slate-400 mt-0.5">Teaching sections</p>
        </div>

        <div className="p-3 sm:p-5 rounded-2xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-sm min-w-0">
          <p className="text-[11px] sm:text-xs font-semibold text-slate-500 uppercase tracking-wider truncate">Turn-in Average</p>
          <h3 className="text-xl sm:text-2xl font-bold text-blue-600 dark:text-blue-400 mt-1">{turnInAverage}</h3>
          <p className="text-[11px] text-slate-400 mt-0.5">Homework completion</p>
        </div>
      </div>

      {/* Grid View Search & Class Filter Bar */}
      {viewMode === 'grid' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-3.5 sm:p-4 shadow-sm flex flex-col sm:flex-row gap-2.5">
          <div className="flex-1 min-w-0">
            <SearchBar
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder="Search students by name, RegNo, school ID, phone, guardian, or class..."
              ariaLabel="Search enrolled students"
              enableShortcut
              showResultCount
              resultCount={filteredGridStudents.length}
              totalCount={tableData.length}
            />
          </div>
          {assignedClasses.length > 0 && (
            <select
              aria-label="Filter by Classroom"
              value={classFilter}
              onChange={(e) => setClassFilter(e.target.value)}
              className="min-h-[44px] h-11 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-base sm:text-xs font-semibold text-slate-800 dark:text-slate-200 w-full sm:w-56 shrink-0"
            >
              <option value="ALL">All Assigned Classes ({tableData.length})</option>
              {assignedClasses.map((c) => (
                <option key={c.id} value={c.id}>
                  Grade {c.name}{c.section ? ` (${c.section})` : ''}
                </option>
              ))}
            </select>
          )}
        </div>
      )}

      {/* Grid View */}
      {viewMode === 'grid' && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 sm:gap-5">
          {tableData.length === 0 ? (
            <div className="col-span-full py-16 text-center bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800">
              <Users className="h-10 w-10 text-slate-300 mx-auto mb-3" />
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">No Students Enrolled Yet</h3>
              <p className="text-xs text-slate-400 max-w-sm mx-auto mt-1">
                Click "Enroll Student" to register student profiles in your classes.
              </p>
            </div>
          ) : filteredGridStudents.length === 0 ? (
            <div className="col-span-full py-12 px-4 text-center bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-3">
              <Users className="h-10 w-10 text-slate-300 mx-auto" />
              <div>
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">No Matching Students</h3>
                <p className="text-xs text-slate-400 max-w-sm mx-auto mt-1">
                  No enrolled students match your current search or classroom filter.
                </p>
              </div>
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setSearchQuery('');
                  setClassFilter('ALL');
                }}
                className="min-h-[44px] px-4 rounded-xl text-xs font-semibold"
              >
                Clear Filters
              </Button>
            </div>
          ) : (
            filteredGridStudents.map((student) => {
              return (
                <div
                  key={student.id}
                  className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 sm:p-5 shadow-sm hover:border-indigo-500/40 transition-all flex flex-col justify-between min-w-0"
                >
                  <div className="min-w-0">
                    <div className="flex items-start justify-between gap-2.5 mb-3">
                      <div className="flex items-center gap-3 min-w-0 flex-1">
                        <div className="h-10 w-10 rounded-xl bg-indigo-50 dark:bg-indigo-900/30 text-indigo-700 dark:text-indigo-400 flex items-center justify-center font-bold text-sm border border-indigo-100 dark:border-indigo-800 shrink-0">
                          {student.name.charAt(0)}
                        </div>
                        <div className="min-w-0">
                          <h3 className="text-sm font-bold text-slate-900 dark:text-white break-words">{student.name}</h3>
                          <p className="text-[11px] text-slate-400 font-mono break-all">{student.schoolId || 'STU-ID'}</p>
                        </div>
                      </div>

                      <span
                        className={cn(
                          'px-2 py-0.5 text-[10px] font-bold uppercase rounded-md border shrink-0',
                          student.status === 'active'
                            ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800'
                            : 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-400'
                        )}
                      >
                        {student.status}
                      </span>
                    </div>

                    <div className="space-y-1.5 pt-3 border-t border-slate-100 dark:border-slate-800 text-xs">
                      <div className="flex justify-between items-center gap-2">
                        <span className="text-slate-400 shrink-0">Classroom:</span>
                        <span className="font-semibold text-slate-800 dark:text-slate-200 text-right break-words min-w-0">
                          {student.className}
                        </span>
                      </div>
                      <div className="flex justify-between items-center gap-2">
                        <span className="text-slate-400 shrink-0">Guardian:</span>
                        <span className="font-medium text-slate-700 dark:text-slate-300 text-right break-words min-w-0">
                          {student.guardianName}
                        </span>
                      </div>
                      <div className="flex justify-between items-center gap-2 font-mono text-[11px]">
                        <span className="text-slate-400 shrink-0">Contact:</span>
                        <span className="text-slate-600 dark:text-slate-400 text-right break-all min-w-0">{student.guardianPhone}</span>
                      </div>
                    </div>
                  </div>

                  <div className="pt-4 mt-4 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                    <Button
                      size="sm"
                      onClick={() => handleOpenInsights(student)}
                      className="min-h-[44px] flex-1 sm:flex-initial px-3.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white font-semibold text-xs shadow-xs flex items-center justify-center gap-1.5"
                    >
                      <BarChart2 className="h-3.5 w-3.5 shrink-0" />
                      <span className="sm:hidden">Insights</span>
                      <span className="hidden sm:inline">Performance Insights</span>
                    </Button>

                    <div className="flex items-center gap-1 shrink-0">
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => handleOpenModal(student)}
                        className="min-h-[44px] min-w-[44px] p-0 rounded-xl text-slate-400 hover:text-indigo-600 hover:bg-slate-100 dark:hover:bg-slate-800"
                        title="Edit Student"
                      >
                        <Edit2 className="h-4 w-4" />
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => handleDeleteStudent(student.id, student.name)}
                        className="min-h-[44px] min-w-[44px] p-0 rounded-xl text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40"
                        title="Archive Record"
                      >
                        <Trash2 className="h-4 w-4" />
                      </Button>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* Table View */}
      {viewMode === 'table' && (
        <DataTable
          data={tableData}
          columns={columns}
          searchPlaceholder="Search students by name, RegNo, school ID, phone, or guardian..."
          searchKeys={['name', 'regNo', 'schoolId', 'phone', 'whatsappPhone', 'className', 'guardianName', 'guardianPhone']}
          exportFilename="teacher_students_roster"
          pageSize={10}
          filters={[
            {
              key: 'classId',
              label: 'Class Filter',
              options: classOptions,
            },
          ]}
        />
      )}

      {/* Student Academic Insights Modal */}
      <AppModal
        isOpen={isInsightsOpen}
        onClose={() => setIsInsightsOpen(false)}
        title="Student Academic Performance Insights"
        subtitle={selectedStudent ? `Analytics for ${selectedStudent.name} (${selectedStudent.schoolId || 'ID'})` : ''}
        maxWidth="md"
      >
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-2 sm:gap-3">
            <div className="p-2.5 sm:p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-center min-w-0">
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider truncate">Attendance</p>
              <h4 className="text-base sm:text-xl font-extrabold text-emerald-600 dark:text-emerald-400 mt-1">
                {insights.totalAttendanceDays > 0 ? `${insights.attendanceRate}%` : 'N/A'}
              </h4>
            </div>

            <div className="p-2.5 sm:p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-center min-w-0">
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider truncate">Homework</p>
              <h4 className="text-base sm:text-xl font-extrabold text-indigo-600 dark:text-indigo-400 mt-1">
                {insights.totalHomework > 0 ? `${insights.homeworkCompletion}%` : 'N/A'}
              </h4>
            </div>

            <div className="p-2.5 sm:p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-center min-w-0">
              <p className="text-[10px] font-bold text-slate-400 uppercase tracking-wider truncate">Exam Avg</p>
              <h4 className="text-base sm:text-xl font-extrabold text-blue-600 dark:text-blue-400 mt-1">
                {insights.avgGrade}
              </h4>
            </div>
          </div>

          <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700 space-y-2 text-xs">
            <div className="flex flex-wrap justify-between items-center gap-2">
              <span className="text-slate-500">Submitted Homework:</span>
              <span className="font-bold text-slate-900 dark:text-white min-w-0">
                {insights.submittedHomework} of {insights.totalHomework} tasks
              </span>
            </div>
            <div className="flex flex-wrap justify-between items-center gap-2">
              <span className="text-slate-500">Class Participation Status:</span>
              <span
                className={cn(
                  'font-bold min-w-0',
                  insights.participationStatus === 'Regular & Good Standing'
                    ? 'text-emerald-600 dark:text-emerald-400'
                    : insights.participationStatus === 'Satisfactory'
                    ? 'text-amber-600 dark:text-amber-400'
                    : insights.participationStatus === 'Needs Attention'
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-slate-500 dark:text-slate-400'
                )}
              >
                {insights.participationStatus}
              </span>
            </div>
          </div>

          <div className="pt-2 flex justify-end">
            <Button
              type="button"
              onClick={() => setIsInsightsOpen(false)}
              className="min-h-[44px] w-full sm:w-auto px-5 rounded-xl text-xs font-semibold"
            >
              Close Insights
            </Button>
          </div>
        </div>
      </AppModal>

      {/* Enroll / Edit Student AppModal */}
      <AppModal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        title={editingStudent ? 'Edit Student Profile' : 'Enroll New Student'}
        subtitle="Register student credentials and linked parent contact details."
        maxWidth="lg"
      >
        <form onSubmit={handleSubmitStudent} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Student Full Name *
              </label>
              <input
                required
                type="text"
                placeholder="e.g. Bilal Ahmed"
                value={formData.name}
                onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Enrolled Classroom *
              </label>
              <select
                required
                value={formData.classId}
                onChange={(e) => setFormData({ ...formData, classId: e.target.value })}
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-semibold text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              >
                <option value="">Select Classroom</option>
                {assignedClasses.map((c) => (
                  <option key={c.id} value={c.id}>
                    Grade {c.name}{c.section ? ` (${c.section})` : ''}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Parent / Guardian Name
              </label>
              <input
                type="text"
                placeholder="e.g. Tariq Ahmed"
                value={parentData.name}
                onChange={(e) => setParentData({ ...parentData, name: e.target.value })}
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <div>
              <label className="form-label text-xs font-semibold text-slate-700 dark:text-slate-300">
                Guardian Phone / Contact
              </label>
              <input
                type="tel"
                inputMode="tel"
                placeholder="+923001234567"
                value={parentData.phone}
                onChange={(e) => setParentData({ ...parentData, phone: formatPkPhoneInput(e.target.value) })}
                onBlur={() => setParentData((prev) => ({ ...prev, phone: formatPkPhone(prev.phone) }))}
                className="w-full min-h-[44px] rounded-xl bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 px-3 text-sm sm:text-xs font-mono text-slate-900 dark:text-white focus:ring-2 focus:ring-indigo-500"
              />
            </div>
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
              disabled={isSubmitting}
              className="min-h-[44px] w-full sm:w-auto px-5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold shadow-sm flex items-center justify-center gap-1.5"
            >
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              {isSubmitting ? 'Saving...' : editingStudent ? 'Update Profile' : 'Save Student'}
            </Button>
          </div>
        </form>
      </AppModal>
    </div>
  );
}
