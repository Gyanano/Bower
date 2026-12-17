-- Bower Next Stage 5A: real Supabase Auth profile, atomic quota ledger & community publishing
-- 100% idempotent: safe to execute repeatedly in the Supabase SQL Editor (Postgres 17.x).
-- Never store service_role keys, JWT secrets, or user codes/tokens/nonces here.

-- ---------------------------------------------------------------------------
-- Shared helpers
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.set_updated_at() FROM PUBLIC, anon, authenticated;

-- ---------------------------------------------------------------------------
-- 1. public.profiles
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text,
  display_name text,
  tier text NOT NULL DEFAULT 'free' CHECK (tier IN ('free', 'pro')),
  free_copy_quota int NOT NULL DEFAULT 2 CHECK (free_copy_quota >= 0),
  bonus_quota int NOT NULL DEFAULT 0 CHECK (bonus_quota >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS profiles_set_updated_at ON public.profiles;
CREATE TRIGGER profiles_set_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.profiles (
    id,
    email,
    display_name,
    tier,
    free_copy_quota,
    bonus_quota
  )
  VALUES (
    NEW.id,
    NEW.email,
    coalesce(
      nullif(NEW.raw_user_meta_data ->> 'full_name', ''),
      nullif(NEW.raw_user_meta_data ->> 'name', ''),
      nullif(NEW.raw_user_meta_data ->> 'user_name', ''),
      nullif(split_part(coalesce(NEW.email, ''), '@', 1), '')
    ),
    'free',
    2,
    0
  )
  ON CONFLICT (id) DO NOTHING;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW
  EXECUTE FUNCTION public.handle_new_user();

-- Backfill profiles for auth users that existed before this migration was applied.
INSERT INTO public.profiles (
  id,
  email,
  display_name,
  tier,
  free_copy_quota,
  bonus_quota
)
SELECT
  u.id,
  u.email,
  coalesce(
    nullif(u.raw_user_meta_data ->> 'full_name', ''),
    nullif(u.raw_user_meta_data ->> 'name', ''),
    nullif(u.raw_user_meta_data ->> 'user_name', ''),
    nullif(split_part(coalesce(u.email, ''), '@', 1), '')
  ),
  'free',
  2,
  0
FROM auth.users AS u
ON CONFLICT (id) DO NOTHING;

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS profiles_select_own ON public.profiles;
CREATE POLICY profiles_select_own
  ON public.profiles
  FOR SELECT
  TO authenticated
  USING ((select auth.uid()) = id);

REVOKE ALL ON public.profiles FROM anon, authenticated;
GRANT SELECT ON public.profiles TO authenticated;

-- ---------------------------------------------------------------------------
-- 2. public.copy_events
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.copy_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  effect_slug text NOT NULL CHECK (length(trim(effect_slug)) > 0 AND length(effect_slug) <= 120),
  copy_kind text NOT NULL CHECK (copy_kind IN ('react', 'prompt')),
  source_app text NOT NULL CHECK (source_app IN ('web', 'desktop')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS copy_events_user_created_idx
  ON public.copy_events (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS copy_events_effect_created_idx
  ON public.copy_events (effect_slug, created_at DESC);

ALTER TABLE public.copy_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS copy_events_select_own ON public.copy_events;
CREATE POLICY copy_events_select_own
  ON public.copy_events
  FOR SELECT
  TO authenticated
  USING ((select auth.uid()) = user_id);

REVOKE ALL ON public.copy_events FROM anon, authenticated;
GRANT SELECT ON public.copy_events TO authenticated;

-- ---------------------------------------------------------------------------
-- 3. public.consume_copy_quota (atomic row-locked quota ledger)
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

  IF v_profile.tier = 'pro' THEN
    INSERT INTO public.copy_events (user_id, effect_slug, copy_kind, source_app)
    VALUES (v_uid, v_slug, p_copy_kind, p_source_app);

    RETURN jsonb_build_object(
      'allowed', true,
      'remaining', -1,
      'free_remaining', v_profile.free_copy_quota,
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
      'bonus_remaining', 0,
      'tier', v_profile.tier,
      'reason', 'quota_exhausted'
    );
  END IF;

  IF v_profile.free_copy_quota > 0 THEN
    v_new_free := v_profile.free_copy_quota - 1;
    v_new_bonus := v_profile.bonus_quota;
  ELSE
    v_new_free := 0;
    v_new_bonus := v_profile.bonus_quota - 1;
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
    'reason', 'consumed'
  );
END;
$$;

REVOKE ALL ON FUNCTION public.consume_copy_quota(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.consume_copy_quota(text, text, text) TO authenticated;

-- ---------------------------------------------------------------------------
-- 4. public.community_effects
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.community_effects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug text NOT NULL UNIQUE CHECK (length(trim(slug)) > 0 AND length(slug) <= 120),
  author_user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  title text NOT NULL CHECK (length(trim(title)) > 0 AND length(title) <= 120),
  category text NOT NULL DEFAULT 'micro-interaction',
  summary text NOT NULL DEFAULT '',
  code_tsx text NOT NULL CHECK (length(trim(code_tsx)) > 0),
  prompt_template text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('draft', 'pending', 'published', 'rejected')),
  editors_pick boolean NOT NULL DEFAULT false,
  qualified_use_count int NOT NULL DEFAULT 0 CHECK (qualified_use_count >= 0),
  rewarded_credits int NOT NULL DEFAULT 0 CHECK (rewarded_credits >= 0 AND rewarded_credits <= 10),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS community_effects_set_updated_at ON public.community_effects;
CREATE TRIGGER community_effects_set_updated_at
  BEFORE UPDATE ON public.community_effects
  FOR EACH ROW
  EXECUTE FUNCTION public.set_updated_at();

CREATE OR REPLACE FUNCTION public.guard_community_effects_update()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- Service role / dashboard moderation sessions may update protected columns.
  IF current_user NOT IN ('authenticated', 'anon') THEN
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.slug IS DISTINCT FROM OLD.slug
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.author_user_id IS DISTINCT FROM OLD.author_user_id
     OR NEW.editors_pick IS DISTINCT FROM OLD.editors_pick
     OR NEW.qualified_use_count IS DISTINCT FROM OLD.qualified_use_count
     OR NEW.rewarded_credits IS DISTINCT FROM OLD.rewarded_credits
     OR NEW.status IN ('published', 'rejected') THEN
    RAISE EXCEPTION 'community_effects protected moderation fields cannot be changed by client sessions'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.guard_community_effects_update() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS community_effects_guard_update ON public.community_effects;
CREATE TRIGGER community_effects_guard_update
  BEFORE UPDATE ON public.community_effects
  FOR EACH ROW
  EXECUTE FUNCTION public.guard_community_effects_update();

ALTER TABLE public.community_effects ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS community_effects_select_public_or_own ON public.community_effects;
CREATE POLICY community_effects_select_public_or_own
  ON public.community_effects
  FOR SELECT
  TO anon, authenticated
  USING (status = 'published' OR (select auth.uid()) = author_user_id);

DROP POLICY IF EXISTS community_effects_insert_own ON public.community_effects;
CREATE POLICY community_effects_insert_own
  ON public.community_effects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    (select auth.uid()) = author_user_id
    AND status IN ('draft', 'pending')
    AND editors_pick = false
    AND qualified_use_count = 0
    AND rewarded_credits = 0
  );

DROP POLICY IF EXISTS community_effects_update_own ON public.community_effects;
CREATE POLICY community_effects_update_own
  ON public.community_effects
  FOR UPDATE
  TO authenticated
  USING (
    (select auth.uid()) = author_user_id
    AND status IN ('draft', 'pending')
  )
  WITH CHECK (
    (select auth.uid()) = author_user_id
    AND status IN ('draft', 'pending')
    AND editors_pick = false
    AND qualified_use_count = 0
    AND rewarded_credits = 0
  );

DROP POLICY IF EXISTS community_effects_delete_own ON public.community_effects;
CREATE POLICY community_effects_delete_own
  ON public.community_effects
  FOR DELETE
  TO authenticated
  USING ((select auth.uid()) = author_user_id AND status IN ('draft', 'pending'));

REVOKE ALL ON public.community_effects FROM anon, authenticated;
GRANT SELECT ON public.community_effects TO anon, authenticated;
GRANT INSERT, UPDATE, DELETE ON public.community_effects TO authenticated;

-- ---------------------------------------------------------------------------
-- 5. public.qualified_uses
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS public.qualified_uses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  effect_id uuid NOT NULL REFERENCES public.community_effects(id) ON DELETE CASCADE,
  author_user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  consumer_user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  copy_event_id uuid REFERENCES public.copy_events(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT qualified_uses_unique_effect_consumer UNIQUE (effect_id, consumer_user_id),
  CONSTRAINT qualified_uses_no_self_use CHECK (author_user_id <> consumer_user_id)
);

ALTER TABLE public.qualified_uses ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS qualified_uses_select_involved ON public.qualified_uses;
CREATE POLICY qualified_uses_select_involved
  ON public.qualified_uses
  FOR SELECT
  TO authenticated
  USING (
    (select auth.uid()) = author_user_id
    OR (select auth.uid()) = consumer_user_id
  );

REVOKE ALL ON public.qualified_uses FROM anon, authenticated;
GRANT SELECT ON public.qualified_uses TO authenticated;
