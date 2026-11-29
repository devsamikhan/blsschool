-- BLS School LMS Unified PostgreSQL Schema (Applied to Supabase project: fudwnaokrqdjjuaiarjb)

CREATE TABLE IF NOT EXISTS public.users (
  id text PRIMARY KEY,
  school_id text,
  reg_no text,
  name text NOT NULL DEFAULT '',
  email text DEFAULT '',
  role text NOT NULL DEFAULT 'student',
  phone text DEFAULT '',
  whatsapp_phone text DEFAULT '',
  parent_access_password text DEFAULT '',
  pin text DEFAULT '',
  password text DEFAULT '',
  class_id text DEFAULT '',
  student_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  status text NOT NULL DEFAULT 'active',
  student_lifecycle_status text DEFAULT 'active',
  tenant_id text NOT NULL DEFAULT 'bls-esakhel-main',
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_users_school_id ON public.users (school_id);
CREATE INDEX IF NOT EXISTS idx_users_reg_no ON public.users (reg_no);
CREATE INDEX IF NOT EXISTS idx_users_role ON public.users (role);
CREATE INDEX IF NOT EXISTS idx_users_class_id ON public.users (class_id);

CREATE TABLE IF NOT EXISTS public.classes (
  id text PRIMARY KEY,
  name text NOT NULL DEFAULT '',
  section text DEFAULT '',
  teacher_id text DEFAULT '',
  student_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
  tenant_id text NOT NULL DEFAULT 'bls-esakhel-main',
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_classes_teacher_id ON public.classes (teacher_id);

CREATE TABLE IF NOT EXISTS public.teacher_classes (
  id text PRIMARY KEY,
  teacher_id text NOT NULL DEFAULT '',
  class_id text NOT NULL DEFAULT '',
  subject text DEFAULT '',
  tenant_id text NOT NULL DEFAULT 'bls-esakhel-main',
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_teacher_classes_teacher_id ON public.teacher_classes (teacher_id);
CREATE INDEX IF NOT EXISTS idx_teacher_classes_class_id ON public.teacher_classes (class_id);

CREATE TABLE IF NOT EXISTS public.homework (
  id text PRIMARY KEY,
  title text NOT NULL DEFAULT '',
  subject text DEFAULT '',
  class_id text NOT NULL DEFAULT '',
  due_date text DEFAULT '',
  created_by text DEFAULT '',
  status text NOT NULL DEFAULT 'active',
  tenant_id text NOT NULL DEFAULT 'bls-esakhel-main',
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_homework_class_id ON public.homework (class_id);

CREATE TABLE IF NOT EXISTS public.submissions (
  id text PRIMARY KEY,
  homework_id text NOT NULL DEFAULT '',
  student_id text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending',
  marks numeric,
  submitted_at text DEFAULT '',
  tenant_id text NOT NULL DEFAULT 'bls-esakhel-main',
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_submissions_homework_id ON public.submissions (homework_id);
CREATE INDEX IF NOT EXISTS idx_submissions_student_id ON public.submissions (student_id);

CREATE TABLE IF NOT EXISTS public.attendance_records (
  id text PRIMARY KEY,
  class_id text NOT NULL DEFAULT '',
  class_name text DEFAULT '',
  date text NOT NULL DEFAULT '',
  marked_by text DEFAULT '',
  marked_by_name text DEFAULT '',
  is_locked boolean NOT NULL DEFAULT true,
  submitted_at timestamptz,
  records jsonb NOT NULL DEFAULT '[]'::jsonb,
  tenant_id text NOT NULL DEFAULT 'bls-esakhel-main',
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_attendance_class_date ON public.attendance_records (class_id, date);

CREATE OR REPLACE FUNCTION public.prevent_locked_attendance_update()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF OLD.is_locked IS TRUE THEN
    RAISE EXCEPTION 'Attendance record % is permanently locked after submission and cannot be edited.', OLD.id;
  END IF;
  RETURN NEW;
END;
$$;

DO $$
BEGIN
  CREATE TRIGGER trg_prevent_locked_attendance_update
  BEFORE UPDATE ON public.attendance_records
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_locked_attendance_update();
EXCEPTION WHEN duplicate_object THEN
  NULL;
END $$;

CREATE TABLE IF NOT EXISTS public.fee_records (
  id text PRIMARY KEY,
  student_id text NOT NULL DEFAULT '',
  student_name text DEFAULT '',
  class_id text DEFAULT '',
  fee_type text DEFAULT 'monthly',
  month text DEFAULT '',
  total_fee numeric NOT NULL DEFAULT 0,
  paid numeric NOT NULL DEFAULT 0,
  balance numeric NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending',
  voucher_no text DEFAULT '',
  tenant_id text NOT NULL DEFAULT 'bls-esakhel-main',
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fee_records_student_id ON public.fee_records (student_id);
CREATE INDEX IF NOT EXISTS idx_fee_records_class_id ON public.fee_records (class_id);
CREATE INDEX IF NOT EXISTS idx_fee_records_status ON public.fee_records (status);

CREATE TABLE IF NOT EXISTS public.expenses (
  id text PRIMARY KEY,
  title text NOT NULL DEFAULT '',
  category text DEFAULT 'other',
  amount numeric NOT NULL DEFAULT 0,
  payment_method text DEFAULT 'cash',
  receipt_no text DEFAULT '',
  is_deleted boolean NOT NULL DEFAULT false,
  tenant_id text NOT NULL DEFAULT 'bls-esakhel-main',
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_expenses_created_at ON public.expenses (created_at);

CREATE TABLE IF NOT EXISTS public.daily_closings (
  id text PRIMARY KEY,
  date_string text NOT NULL DEFAULT '',
  opening_cash numeric NOT NULL DEFAULT 0,
  opening_bank numeric NOT NULL DEFAULT 0,
  closing_cash numeric NOT NULL DEFAULT 0,
  closing_bank numeric NOT NULL DEFAULT 0,
  is_closed boolean NOT NULL DEFAULT false,
  closed_by text DEFAULT '',
  closed_at text DEFAULT '',
  tenant_id text NOT NULL DEFAULT 'bls-esakhel-main',
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_daily_closings_date ON public.daily_closings (date_string);

CREATE TABLE IF NOT EXISTS public.announcements (
  id text PRIMARY KEY,
  title text NOT NULL DEFAULT '',
  type text DEFAULT 'general',
  priority text DEFAULT 'normal',
  is_active boolean NOT NULL DEFAULT true,
  created_by text DEFAULT '',
  tenant_id text NOT NULL DEFAULT 'bls-esakhel-main',
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.parent_notifications (
  id text PRIMARY KEY,
  student_id text NOT NULL DEFAULT '',
  student_name text DEFAULT '',
  student_reg_no text DEFAULT '',
  class_id text DEFAULT '',
  title text NOT NULL DEFAULT '',
  message text NOT NULL DEFAULT '',
  type text NOT NULL DEFAULT 'general',
  sender_name text DEFAULT '',
  sender_role text DEFAULT '',
  channel text DEFAULT 'push',
  is_read boolean NOT NULL DEFAULT false,
  tenant_id text NOT NULL DEFAULT 'bls-esakhel-main',
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_parent_notifications_student ON public.parent_notifications (student_id, is_read);

CREATE TABLE IF NOT EXISTS public.exam_results (
  id text PRIMARY KEY,
  student_id text NOT NULL DEFAULT '',
  class_id text DEFAULT '',
  session text DEFAULT '',
  standing text DEFAULT 'PROMOTED',
  rank text DEFAULT '',
  tenant_id text NOT NULL DEFAULT 'bls-esakhel-main',
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_exam_results_student_id ON public.exam_results (student_id);

CREATE TABLE IF NOT EXISTS public.admissions (
  id text PRIMARY KEY,
  student_name text NOT NULL DEFAULT '',
  father_name text DEFAULT '',
  grade_applied_for text DEFAULT '',
  parent_phone text DEFAULT '',
  status text NOT NULL DEFAULT 'pending',
  submitted_at text DEFAULT '',
  tenant_id text NOT NULL DEFAULT 'bls-esakhel-main',
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.contact_inquiries (
  id text PRIMARY KEY,
  name text NOT NULL DEFAULT '',
  email text DEFAULT '',
  status text NOT NULL DEFAULT 'unread',
  submitted_at text DEFAULT '',
  tenant_id text NOT NULL DEFAULT 'bls-esakhel-main',
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.news_items (
  id text PRIMARY KEY,
  title text NOT NULL DEFAULT '',
  category text DEFAULT 'academic',
  is_active boolean NOT NULL DEFAULT true,
  published_at text DEFAULT '',
  tenant_id text NOT NULL DEFAULT 'bls-esakhel-main',
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.inventory_items (
  id text PRIMARY KEY,
  name text NOT NULL DEFAULT '',
  category text DEFAULT 'other',
  quantity integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'in-use',
  tenant_id text NOT NULL DEFAULT 'bls-esakhel-main',
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.activity_logs (
  id text PRIMARY KEY,
  action text NOT NULL DEFAULT '',
  user_name text DEFAULT '',
  role text DEFAULT '',
  log_type text DEFAULT 'system',
  timestamp text DEFAULT '',
  tenant_id text NOT NULL DEFAULT 'bls-esakhel-main',
  data jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_activity_logs_timestamp ON public.activity_logs (timestamp);
