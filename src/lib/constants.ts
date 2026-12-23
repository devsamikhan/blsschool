import { UserRole } from "../types";

export const ROLES: Record<string, UserRole> = {
  ADMIN: 'admin',
  TEACHER: 'teacher',
  STUDENT: 'student',
  PRINCIPAL: 'principal',
  VICE_PRINCIPAL: 'vice_principal',
  ACCOUNTANT: 'accountant',
};

export const API_BASE = 'http://localhost:3001';

export const BLS_OFFICIAL_SUBJECTS: readonly string[] = [
  'Al-Quran',
  'English',
  'Urdu',
  'Mathematics',
  'Science',
  'Computer',
  'Islamiat',
  'Social Studies',
  'History',
];
