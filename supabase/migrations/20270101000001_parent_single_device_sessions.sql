-- Additive migration: Server-authoritative single-device session locking for parent accounts
-- Staff accounts (admin, superadmin, principal, vice_principal, accountant, teacher) remain multi-device unlimited.
-- Applied live to fudwnaokrqdjjuaiarjb on 2027-01-01.

ALTER TABLE public.user_sessions
  ADD COLUMN IF NOT EXISTS device_id TEXT;

CREATE INDEX IF NOT EXISTS idx_user_sessions_active_lookup
  ON public.user_sessions (tenant_id, user_id, last_seen_at DESC)
  WHERE revoked_at IS NULL;

ALTER TABLE public.user_sessions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.user_sessions FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.user_sessions TO service_role;
