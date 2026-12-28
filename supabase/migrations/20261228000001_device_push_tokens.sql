-- Device Push Tokens for Background / Sleeping-Phone FCM Notifications (Android + Web/PWA)
-- Strictly additive migration: zero existing tables or rows modified.

CREATE TABLE IF NOT EXISTS public.device_push_tokens (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  user_id text NOT NULL,
  user_role text NOT NULL DEFAULT 'parent',
  platform text NOT NULL CHECK (platform IN ('android', 'web', 'ios')),
  token text NOT NULL,
  device_label text,
  is_active boolean NOT NULL DEFAULT true,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_device_push_tokens_tenant_token
  ON public.device_push_tokens (tenant_id, token);

CREATE INDEX IF NOT EXISTS idx_device_push_tokens_tenant_user_active
  ON public.device_push_tokens (tenant_id, user_id)
  WHERE is_active = true;

ALTER TABLE public.device_push_tokens ENABLE ROW LEVEL SECURITY;

-- Edge Functions (service_role) have full access; authenticated users manage only their own device token inside their tenant.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename = 'device_push_tokens'
      AND policyname = 'device_push_tokens_manage_own'
  ) THEN
    CREATE POLICY device_push_tokens_manage_own
      ON public.device_push_tokens
      FOR ALL
      TO authenticated
      USING (
        tenant_id = COALESCE(current_setting('request.jwt.claims', true)::jsonb->>'tenant_id', tenant_id)
        AND user_id = COALESCE(current_setting('request.jwt.claims', true)::jsonb->>'sub', user_id)
      )
      WITH CHECK (
        tenant_id = COALESCE(current_setting('request.jwt.claims', true)::jsonb->>'tenant_id', tenant_id)
        AND user_id = COALESCE(current_setting('request.jwt.claims', true)::jsonb->>'sub', user_id)
      );
  END IF;
END $$;
