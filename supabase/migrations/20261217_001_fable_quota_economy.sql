-- Bower Fable 5.2 quota/economy migration (Stage 2)
-- Board-approved policy, 2026-12-17:
--   1. Early-bird Pro never consumes copy quota while the Pro tier is active.
--   2. Creator/component earnings (stored in profiles.bonus_quota) never expire and are
--      never reset, including after Pro expires and the account returns to the free tier.
--   3. The free tier's 2 copies are one-time credits: as soon as any paid entitlement
--      (Pro subscription or top-up) is applied, any remaining free_copy_quota is cleared
--      to 0 and never carries over.
-- 100% idempotent: safe to execute repeatedly in the Supabase SQL Editor (Postgres 17.x).
-- Apply after 20261216_001_bower_auth_and_quota.sql.
-- Never store service_role keys, JWT secrets, or payment provider secrets in this file.

-- ---------------------------------------------------------------------------
-- 1. profiles: optional Pro expiry metadata + explicit column semantics
-- ---------------------------------------------------------------------------

ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS pro_expires_at timestamptz;

COMMENT ON COLUMN public.profiles.free_copy_quota IS
  'One-time free copy credits (default 2). Cleared to 0 when any paid entitlement (Pro or top-up) is applied; never carried over.';
COMMENT ON COLUMN public.profiles.bonus_quota IS
  'Creator-earned / granted copy credits. Never expire, never reset, and remain available after Pro expires.';
COMMENT ON COLUMN public.profiles.pro_expires_at IS
  'Optional informational expiry timestamp for the Pro entitlement; expiry keeps bonus_quota intact and leaves free_copy_quota at 0.';

-- Defense in depth: a Pro profile can never hold carried-over one-time free credits.
-- Downgrading from Pro keeps free_copy_quota at 0 while preserving bonus_quota.
CREATE OR REPLACE FUNCTION public.enforce_quota_economy()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.tier = 'pro' THEN
    NEW.free_copy_quota := 0;
  ELSIF TG_OP = 'UPDATE' THEN
    IF OLD.tier = 'pro' AND NEW.tier <> 'pro' THEN
      NEW.free_copy_quota := 0;
    END IF;
  END IF;
  -- bonus_quota is deliberately never touched here: creator earnings are perpetual.
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.enforce_quota_economy() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS profiles_enforce_quota_economy ON public.profiles;
CREATE TRIGGER profiles_enforce_quota_economy
  BEFORE INSERT OR UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_quota_economy();

-- Existing Pro accounts that still have legacy carried-over free credits: clear once.
UPDATE public.profiles
SET free_copy_quota = 0, updated_at = now()
WHERE tier = 'pro' AND free_copy_quota <> 0;

-- ---------------------------------------------------------------------------
-- 2. Atomic copy ledger RPC (new policy semantics)
--    - Pro: unlimited, never decrements any quota, returns free_remaining = 0 and
--      preserves bonus_remaining (creator credits).
--    - Free: consumes one-time free_copy_quota first, then perpetual bonus_quota.
--      Creator credits are never reset on exhaustion or on tier changes.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.consume_copy_quota(
  p_effect_slug text,
  p_copy_kind text,
  p_source_app text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid;
  v_slug text;
  v_profile public.profiles%ROWTYPE;
  v_new_free int;
  v_new_bonus int;
  v_reason text;
BEGIN
  v_uid := auth.uid();

  IF v_uid IS NULL THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'remaining', 0,
      'free_remaining', 0,
      'bonus_remaining', 0,
      'tier', 'anonymous',
      'reason', 'unauthenticated'
    );
  END IF;

  v_slug := nullif(trim(coalesce(p_effect_slug, '')), '');

  IF v_slug IS NULL
     OR length(v_slug) > 120
     OR p_copy_kind IS NULL
     OR p_copy_kind NOT IN ('react', 'prompt')
     OR p_source_app IS NULL
     OR p_source_app NOT IN ('web', 'desktop') THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'remaining', 0,
      'free_remaining', 0,
      'bonus_remaining', 0,
      'tier', 'anonymous',
      'reason', 'invalid_input'
    );
  END IF;

  SELECT * INTO v_profile
  FROM public.profiles
  WHERE id = v_uid
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'remaining', 0,
      'free_remaining', 0,
      'bonus_remaining', 0,
      'tier', 'free',
      'reason', 'profile_not_found'
    );
  END IF;

  -- Early-bird Pro: unlimited copies; no quota is decremented. Creator credits are kept.
  IF v_profile.tier = 'pro' THEN
    IF v_profile.free_copy_quota <> 0 THEN
      UPDATE public.profiles
      SET free_copy_quota = 0, updated_at = now()
      WHERE id = v_uid;
    END IF;

    INSERT INTO public.copy_events (user_id, effect_slug, copy_kind, source_app)
    VALUES (v_uid, v_slug, p_copy_kind, p_source_app);

    RETURN jsonb_build_object(
      'allowed', true,
      'remaining', -1,
      'free_remaining', 0,
      'bonus_remaining', v_profile.bonus_quota,
      'tier', 'pro',
      'reason', 'pro_unlimited'
    );
  END IF;

  IF v_profile.free_copy_quota + v_profile.bonus_quota <= 0 THEN
    RETURN jsonb_build_object(
      'allowed', false,
      'remaining', 0,
      'free_remaining', 0,
      'bonus_remaining', v_profile.bonus_quota,
      'tier', v_profile.tier,
      'reason', 'quota_exhausted'
    );
  END IF;

  IF v_profile.free_copy_quota > 0 THEN
    v_new_free := v_profile.free_copy_quota - 1;
    v_new_bonus := v_profile.bonus_quota;
    v_reason := 'consumed';
  ELSE
    v_new_free := 0;
    v_new_bonus := v_profile.bonus_quota - 1;
    v_reason := 'consumed';
  END IF;

  UPDATE public.profiles
  SET
    free_copy_quota = v_new_free,
    bonus_quota = v_new_bonus,
    updated_at = now()
  WHERE id = v_uid;

  INSERT INTO public.copy_events (user_id, effect_slug, copy_kind, source_app)
  VALUES (v_uid, v_slug, p_copy_kind, p_source_app);

  RETURN jsonb_build_object(
    'allowed', true,
    'remaining', v_new_free + v_new_bonus,
    'free_remaining', v_new_free,
    'bonus_remaining', v_new_bonus,
    'tier', v_profile.tier,
    'reason', v_reason
  );
END;
$$;

REVOKE ALL ON FUNCTION public.consume_copy_quota(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.consume_copy_quota(text, text, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- 3. Service-role entitlement RPCs (payment backend / moderation / studio webhooks)
--    These are NOT callable by anon/authenticated clients.
-- ---------------------------------------------------------------------------

-- Apply a paid entitlement. Any paid action clears the carried-over one-time free credits.
--   p_kind = 'pro'   -> tier becomes pro, pro_expires_at set if provided, bonus_quota += p_credits
--   p_kind = 'topup' -> tier unchanged, free_copy_quota cleared, bonus_quota += p_credits
CREATE OR REPLACE FUNCTION public.apply_paid_entitlement(
  p_user_id uuid,
  p_kind text,
  p_credits int DEFAULT 0,
  p_pro_expires_at timestamptz DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id is required' USING ERRCODE = '22023';
  END IF;
  IF p_kind IS NULL OR p_kind NOT IN ('pro', 'topup') THEN
    RAISE EXCEPTION 'p_kind must be pro or topup' USING ERRCODE = '22023';
  END IF;
  IF p_credits IS NULL OR p_credits < 0 THEN
    RAISE EXCEPTION 'p_credits must be >= 0' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_profile
  FROM public.profiles
  WHERE id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROFILE_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  IF p_kind = 'pro' THEN
    UPDATE public.profiles
    SET
      tier = 'pro',
      free_copy_quota = 0,
      bonus_quota = bonus_quota + p_credits,
      pro_expires_at = COALESCE(p_pro_expires_at, pro_expires_at),
      updated_at = now()
    WHERE id = p_user_id
    RETURNING * INTO v_profile;
  ELSE
    UPDATE public.profiles
    SET
      free_copy_quota = 0,
      bonus_quota = bonus_quota + p_credits,
      updated_at = now()
    WHERE id = p_user_id
    RETURNING * INTO v_profile;
  END IF;

  RETURN jsonb_build_object(
    'profile_id', v_profile.id,
    'tier', v_profile.tier,
    'free_remaining', v_profile.free_copy_quota,
    'bonus_remaining', v_profile.bonus_quota,
    'pro_expires_at', v_profile.pro_expires_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.apply_paid_entitlement(uuid, text, int, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.apply_paid_entitlement(uuid, text, int, timestamptz) TO service_role;

-- Expire Pro (called by billing worker). One-time free quota stays 0; creator credits remain.
CREATE OR REPLACE FUNCTION public.expire_pro_entitlement(
  p_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
BEGIN
  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'p_user_id is required' USING ERRCODE = '22023';
  END IF;

  UPDATE public.profiles
  SET
    tier = 'free',
    free_copy_quota = 0,
    pro_expires_at = NULL,
    updated_at = now()
  WHERE id = p_user_id
  RETURNING * INTO v_profile;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROFILE_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object(
    'profile_id', v_profile.id,
    'tier', v_profile.tier,
    'free_remaining', v_profile.free_copy_quota,
    'bonus_remaining', v_profile.bonus_quota
  );
END;
$$;

REVOKE ALL ON FUNCTION public.expire_pro_entitlement(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.expire_pro_entitlement(uuid) TO service_role;

-- Credit creator earnings from qualified uses; never touches free quota or expiry.
CREATE OR REPLACE FUNCTION public.credit_creator_credits(
  p_user_id uuid,
  p_credits int
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_profile public.profiles%ROWTYPE;
BEGIN
  IF p_user_id IS NULL OR p_credits IS NULL OR p_credits <= 0 THEN
    RAISE EXCEPTION 'p_user_id and positive p_credits are required' USING ERRCODE = '22023';
  END IF;

  UPDATE public.profiles
  SET bonus_quota = bonus_quota + p_credits, updated_at = now()
  WHERE id = p_user_id
  RETURNING * INTO v_profile;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'PROFILE_NOT_FOUND' USING ERRCODE = 'P0002';
  END IF;

  RETURN jsonb_build_object(
    'profile_id', v_profile.id,
    'tier', v_profile.tier,
    'free_remaining', v_profile.free_copy_quota,
    'bonus_remaining', v_profile.bonus_quota
  );
END;
$$;

REVOKE ALL ON FUNCTION public.credit_creator_credits(uuid, int) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.credit_creator_credits(uuid, int) TO service_role;
