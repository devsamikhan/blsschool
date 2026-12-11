// src/data/users.ts
import { User, Class } from '@/types';

const IS_DEV_OR_TEST =
  typeof import.meta !== 'undefined' &&
  Boolean(import.meta.env?.DEV || import.meta.env?.MODE === 'test');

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
    studentIds: [],
    subjects: [],
    profilePic: '',
    tenantId: 'bls-esakhel-main',
    createdAt: '2026-01-01T00:00:00.000Z',
  },
  {
    id: 'user-superadmin',
    name: 'Platform Super Admin',
    role: 'superadmin',
    schoolId: 'SUP001',
    password: IS_DEV_OR_TEST ? 'superadmin123' : '',
    email: 'superadmin@blsschool.edu.pk',
    phone: '+92 300 0000001',
    address: 'SaaS Platform Control Plane',
    status: 'active',
    classId: '',
    studentIds: [],
    subjects: [],
    profilePic: '',
    pin: IS_DEV_OR_TEST ? '0001' : '',
    tenantId: 'platform-superadmin',
    createdAt: '2026-01-01T00:00:00.000Z',
  },
];

export const dummyClasses: Class[] = [];
