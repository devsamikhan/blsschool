// src/data/users.ts
import { User, Class } from '@/types';

export const dummyUsers: User[] = [
  {
    id: 'user-root-admin',
    name: 'Institutional Root Admin',
    role: 'admin',
    schoolId: 'ADM001',
    password: 'welcome123',
    email: 'admin@blsschool.edu.pk',
    phone: '+92 300 0000000',
    address: 'BLS Esakhel Campus Master Node',
    status: 'active',
    classId: '',
    studentId: '',
    subjects: [],
    profilePic: '',
    createdAt: '2026-01-01T00:00:00.000Z',
  }
];

export const dummyClasses: Class[] = [];