-- Upgrade classes (default fee templates) and fee_records (relational audit columns + monthly duplicate guard)

ALTER TABLE public.classes
  ADD COLUMN IF NOT EXISTS default_monthly_fee numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS default_admission_fee numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS default_annual_charges numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS default_other_charges numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS due_day_of_month integer DEFAULT 8,
  ADD COLUMN IF NOT EXISTS default_late_fine numeric DEFAULT 300;

ALTER TABLE public.fee_records
  ADD COLUMN IF NOT EXISTS year text DEFAULT '',
  ADD COLUMN IF NOT EXISTS due_date text DEFAULT '',
  ADD COLUMN IF NOT EXISTS base_fee numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS concession_amount numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS concession_type text DEFAULT 'None',
  ADD COLUMN IF NOT EXISTS late_fine numeric DEFAULT 0,
  ADD COLUMN IF NOT EXISTS payment_mode text DEFAULT 'cash',
  ADD COLUMN IF NOT EXISTS recorded_by text DEFAULT '',
  ADD COLUMN IF NOT EXISTS is_deleted boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS payments jsonb NOT NULL DEFAULT '[]'::jsonb;

CREATE INDEX IF NOT EXISTS idx_fee_records_active ON public.fee_records (is_deleted, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_fee_records_unique_active_monthly
  ON public.fee_records (tenant_id, student_id, fee_type, month, year)
  WHERE is_deleted = false AND fee_type = 'monthly' AND month <> '' AND year <> '';
