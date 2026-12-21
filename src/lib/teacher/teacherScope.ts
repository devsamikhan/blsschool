import { Class, Homework, TeacherClass, User } from '@/types';
import { assertTenantIsolation } from '@/lib/saas/tenantManager';

export interface HomeworkMediaBundle {
  images: string[];
  files: { name: string; url: string }[];
}

/**
 * Safely extracts deduplicated photo thumbnails and downloadable worksheet/file links
 * from Homework.imageAttachments and Homework.attachments.
 */
export function extractHomeworkMedia(hw: Pick<Homework, 'attachments' | 'imageAttachments'>): HomeworkMediaBundle {
  const images: string[] = [];
  const seenImages = new Set<string>();

  const pushImage = (raw?: string) => {
    const val = (raw || '').trim();
    if (!val) return;
    if (!/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(val) && !/^https?:\/\//i.test(val)) {
      return;
    }
    if (!seenImages.has(val)) {
      seenImages.add(val);
      images.push(val);
    }
  };

  (hw.imageAttachments || []).forEach(pushImage);

  const files: { name: string; url: string }[] = [];
  (hw.attachments || []).forEach((raw) => {
    const entry = (raw || '').trim();
    if (!entry) return;
    const sepIdx = entry.indexOf('::');
    if (sepIdx !== -1) {
      const name = entry.slice(0, sepIdx).trim() || 'Worksheet';
      const url = entry.slice(sepIdx + 2).trim();
      if (!url) return;
      if (/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(url)) {
        pushImage(url);
        return;
      }
      if (
        /^data:(application\/pdf|text\/plain|image\/(png|jpe?g|webp|gif))(?:;[^,]+)?,/i.test(url) ||
        /^https?:\/\//i.test(url)
      ) {
        files.push({ name, url });
      }
    } else if (/^data:image\/(png|jpe?g|webp|gif);base64,/i.test(entry)) {
      pushImage(entry);
    } else if (/^https?:\/\//i.test(entry)) {
      files.push({ name: 'Download Attachment', url: entry });
    }
  });

  return { images, files };
}

export interface AssignedTeacherClass extends Class {
  classId: string;
  subject: string;
  assignedSubjects: string[];
  studentCount: number;
}

export interface TeacherScopeResult {
  assignedClasses: AssignedTeacherClass[];
  activeStudentsByClass: Map<string, User[]>;
  allActiveStudents: User[];
  usingAllClassesFallback: boolean;
}

/**
 * Returns local calendar date formatted as YYYY-MM-DD (equivalent to en-CA without locale quirks).
 */
export function todayLocalYmd(date: Date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

/**
 * Returns true if a user is an active enrolled student (excludes inactive, archived, Left, Alumni, Struck Off).
 */
export function isActiveEnrolledStudent(user: User): boolean {
  if (user.role !== 'student') return false;
  if (user.status === 'inactive') return false;
  if (user.isArchived) return false;
  if (user.studentLifecycleStatus && user.studentLifecycleStatus !== 'Active') {
    return false;
  }
  return true;
}

function unwrapTeacherScopeId(
  value: unknown,
  nestedKey: 'teacherId' | 'classId'
): string {
  if (typeof value === 'string') return value.trim();
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const nested = obj[nestedKey] ?? obj.id;
    if (typeof nested === 'string') return nested.trim();
  }
  return '';
}

/**
 * Unifies teacher class assignment resolution across:
 * 1) teacherClasses junction entries
 * 2) Class.teacherId class-teacher assignment
 * 3) user.classId fallback assignment
 * And cleanly excludes inactive / Left / Alumni / Struck Off / archived students.
 */
export function resolveTeacherClassesAndStudents(
  user: User | null | undefined,
  allClasses: Class[],
  allTeacherClasses: TeacherClass[],
  allUsers: User[]
): TeacherScopeResult {
  if (!user) {
    return {
      assignedClasses: [],
      activeStudentsByClass: new Map<string, User[]>(),
      allActiveStudents: [],
      usingAllClassesFallback: false,
    };
  }

  const scopedTenantId = typeof user.tenantId === 'string' ? user.tenantId.trim() : '';
  const inTenant = (recordTenantId?: string): boolean =>
    !scopedTenantId || assertTenantIsolation(recordTenantId, scopedTenantId);

  const scopedClasses = allClasses.filter((cls) => inTenant(cls?.tenantId));
  const scopedTeacherClasses = allTeacherClasses.filter((tc) => inTenant(tc?.tenantId));
  const scopedUsers = allUsers.filter((u) => inTenant(u?.tenantId));

  const allActiveStudents = scopedUsers.filter(isActiveEnrolledStudent);
  const activeStudentsByClass = new Map<string, User[]>();

  allActiveStudents.forEach((student) => {
    if (!student.classId) return;
    const list = activeStudentsByClass.get(student.classId);
    if (list) {
      list.push(student);
    } else {
      activeStudentsByClass.set(student.classId, [student]);
    }
  });

  const teacherIds = new Set(
    [user.id, user.schoolId].filter((v): v is string => typeof v === 'string' && v.trim() !== '')
  );

  const teacherEntries = scopedTeacherClasses.filter((tc) => {
    const rawTId = unwrapTeacherScopeId(tc?.teacherId, 'teacherId');
    return Boolean(rawTId) && teacherIds.has(rawTId);
  });

  const subjectsByClassId = new Map<string, string[]>();
  const assignedClassIds = new Set<string>();

  teacherEntries.forEach((tc) => {
    const rawCId = unwrapTeacherScopeId(tc?.classId, 'classId');
    if (!rawCId) return;
    assignedClassIds.add(rawCId);
    const cleanSub = (tc.subject || '').trim();
    if (cleanSub && cleanSub !== 'All Subjects') {
      const existing = subjectsByClassId.get(rawCId) || [];
      if (!existing.some((s) => s.toLowerCase() === cleanSub.toLowerCase())) {
        existing.push(cleanSub);
      }
      subjectsByClassId.set(rawCId, existing);
    }
  });

  scopedClasses.forEach((cls) => {
    const clsTeacherId = typeof cls.teacherId === 'string' ? cls.teacherId.trim() : '';
    if (clsTeacherId && teacherIds.has(clsTeacherId)) {
      assignedClassIds.add(cls.id);
    }
  });

  if (user.classId && scopedClasses.some((cls) => cls.id === user.classId)) {
    assignedClassIds.add(user.classId);
  }

  const userFallbackSubject =
    user.subjects?.find((s) => s && s !== 'All Subjects')?.trim() || 'General';

  const buildMappedClass = (cls: Class): AssignedTeacherClass => {
    const classAssignedSubjects = subjectsByClassId.get(cls.id) || [];
    const activeCount = activeStudentsByClass.get(cls.id)?.length || 0;
    return {
      ...cls,
      classId: cls.id,
      subject: classAssignedSubjects[0] || userFallbackSubject,
      assignedSubjects: classAssignedSubjects,
      studentCount: activeCount,
    };
  };

  const matchedClasses = scopedClasses
    .filter((cls) => assignedClassIds.has(cls.id))
    .map(buildMappedClass);

  if (matchedClasses.length > 0) {
    const scopedStudentsByClass = new Map<string, User[]>();
    const scopedAllActiveStudents: User[] = [];
    for (const cls of matchedClasses) {
      const classStudents = activeStudentsByClass.get(cls.id) || [];
      if (classStudents.length > 0) {
        scopedStudentsByClass.set(cls.id, classStudents);
        scopedAllActiveStudents.push(...classStudents);
      }
    }

    return {
      assignedClasses: matchedClasses,
      activeStudentsByClass: scopedStudentsByClass,
      allActiveStudents: scopedAllActiveStudents,
      usingAllClassesFallback: false,
    };
  }

  // Fail closed: unassigned teachers receive zero classes and zero student rosters
  return {
    assignedClasses: [],
    activeStudentsByClass: new Map<string, User[]>(),
    allActiveStudents: [],
    usingAllClassesFallback: scopedClasses.length > 0,
  };
}

export const resolveTeacherClassesAndActiveStudents = resolveTeacherClassesAndStudents;

/**
 * Compresses an uploaded/camera image file on an HTML <canvas> so mobile diary photos
 * stay ~120-250KB and never blow up localStorage quotas.
 */
export async function compressImageFileToDataUrl(
  file: File,
  maxDim = 1280,
  quality = 0.72
): Promise<string> {
  const readAsRawDataUrl = (): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Failed to read image file.'));
      reader.readAsDataURL(file);
    });

  if (
    typeof document === 'undefined' ||
    typeof Image === 'undefined' ||
    !file.type.startsWith('image/')
  ) {
    return readAsRawDataUrl();
  }

  const rawDataUrl = await readAsRawDataUrl();

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      try {
        const origW = img.naturalWidth || img.width;
        const origH = img.naturalHeight || img.height;
        if (!origW || !origH) {
          resolve(rawDataUrl);
          return;
        }

        const scale = Math.min(1, maxDim / Math.max(origW, origH));
        const targetW = Math.max(1, Math.round(origW * scale));
        const targetH = Math.max(1, Math.round(origH * scale));

        const canvas = document.createElement('canvas');
        canvas.width = targetW;
        canvas.height = targetH;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          resolve(rawDataUrl);
          return;
        }

        // Fill white background so transparent PNGs convert cleanly to JPEG
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, targetW, targetH);
        ctx.drawImage(img, 0, 0, targetW, targetH);

        let compressed = canvas.toDataURL('image/jpeg', quality);

        // Adaptive second pass if still > ~260KB binary (~350KB base64 chars)
        if (compressed.length > 350_000) {
          const secondPass = canvas.toDataURL('image/jpeg', Math.max(0.45, quality * 0.72));
          if (secondPass.length < compressed.length) {
            compressed = secondPass;
          }
        }

        resolve(compressed.length < rawDataUrl.length ? compressed : rawDataUrl);
      } catch {
        resolve(rawDataUrl);
      }
    };
    img.onerror = () => resolve(rawDataUrl);
    img.src = rawDataUrl;
  });
}
