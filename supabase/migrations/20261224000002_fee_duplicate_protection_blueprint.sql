-- ============================================================================
-- BLS School LMS — Safe Additive Fee Duplicate-Protection Blueprint
-- Bug 1 (Fee Collection & Balance Bugs Report, 24 Dec 2026)
--
-- IMPORTANT: DO NOT RUN BLINDLY ON LIVE DATABASE WITHOUT RUNNING PRE-CHECK!
-- This prevents creating duplicate active billable invoices for the same
-- (tenant_id, student_id, month, year, fee_type) while still permitting:
--   • Soft-deleted records (is_deleted = true)
--   • Explicit Advance Wallet Credits (month = 'Advance Credit' or voucher BLS-ADV-*)
--   • Multiple miscellaneous charges (fee_type = 'other')
-- ============================================================================

-- Step 1: Pre-check for any existing duplicates (must return 0 rows first!)
-- SELECT tenant_id, student_id, LOWER(TRIM(month)) AS m, TRIM(year::text) AS y, LOWER(TRIM(fee_type)) AS ft, COUNT(*)
-- FROM public.fee_records
-- WHERE COALESCE(is_deleted, false) = false
--   AND LOWER(TRIM(COALESCE(fee_type, 'monthly'))) <> 'other'
--   AND LOWER(TRIM(COALESCE(month, ''))) NOT LIKE '%advance%'
--   AND UPPER(TRIM(COALESCE(voucher_no, ''))) NOT LIKE 'BLS-ADV%'
-- GROUP BY 1, 2, 3, 4, 5
-- HAVING COUNT(*) > 1;

-- Step 2: Once Step 1 returns 0 rows, apply this partial unique index:
CREATE UNIQUE INDEX IF NOT EXISTS uq_fee_records_active_student_period_head
  ON public.fee_records (
    tenant_id,
    student_id,
    LOWER(TRIM(month)),
    TRIM(year::text),
    LOWER(TRIM(COALESCE(fee_type, 'monthly')))
  )
  WHERE COALESCE(is_deleted, false) = false
    AND LOWER(TRIM(COALESCE(fee_type, 'monthly'))) <> 'other'
    AND LOWER(TRIM(COALESCE(month, ''))) NOT LIKE '%advance%'
    AND UPPER(TRIM(COALESCE(voucher_no, ''))) NOT LIKE 'BLS-ADV%';
