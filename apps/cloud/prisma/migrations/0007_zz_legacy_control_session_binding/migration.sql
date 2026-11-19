-- Preserve the legacy TEXT reference created by an older, already-applied
-- 0013_video_authority migration before 0008 creates the canonical UUID field.
-- Fresh databases have no legacy column and therefore take the no-op path.
-- Any non-null legacy IDs require a proven mapping and must stop this migration.
DO $m2c_legacy_binding_compat$
DECLARE
  binding_id_type text;
BEGIN
  SELECT udt_name
    INTO binding_id_type
    FROM information_schema.columns
   WHERE table_schema = 'public'
     AND table_name = 'ControlSession'
     AND column_name = 'currentGoalRepoBindingId';

  IF binding_id_type IS NULL THEN
    IF to_regclass('public."ControlSession_currentGoalRepoBindingId_idx"') IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'legacy ControlSession binding index exists without its column; manual reconciliation required';
    END IF;
    -- Fresh schema: 0008 will create the canonical UUID column and index.
    NULL;
  ELSIF binding_id_type = 'uuid' THEN
    -- A database which already has the complete canonical 0008 shape needs no
    -- rename. Reject partial UUID shapes rather than guessing their history.
    IF NOT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'ControlSession'
         AND column_name = 'currentGoalRepoBindingOrganizationId'
         AND udt_name = 'uuid'
    ) OR NOT EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'ControlSession'
         AND column_name = 'currentGoalRepoBindingWorkspaceId'
         AND udt_name = 'uuid'
    ) OR to_regclass('public."ControlSession_currentGoalRepoBindingId_idx"') IS NULL THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'partial canonical ControlSession binding shape; manual reconciliation required';
    END IF;
  ELSIF binding_id_type = 'text' THEN
    IF EXISTS (
      SELECT 1
        FROM public."ControlSession"
       WHERE "currentGoalRepoBindingId" IS NOT NULL
    ) THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'non-null legacy ControlSession binding references require explicit mapping; no data was changed';
    END IF;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name = 'ControlSession'
         AND column_name = 'currentGoalRepoBindingId_legacy_text'
    ) OR to_regclass('public."ControlSession_currentGoalRepoBindingId_legacy_text_idx"') IS NOT NULL THEN
      RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'legacy binding preservation target already exists; manual reconciliation required';
    END IF;

    ALTER TABLE public."ControlSession"
      RENAME COLUMN "currentGoalRepoBindingId" TO "currentGoalRepoBindingId_legacy_text";

    IF to_regclass('public."ControlSession_currentGoalRepoBindingId_idx"') IS NOT NULL THEN
      ALTER INDEX public."ControlSession_currentGoalRepoBindingId_idx"
        RENAME TO "ControlSession_currentGoalRepoBindingId_legacy_text_idx";
    END IF;
  ELSE
    RAISE EXCEPTION USING ERRCODE = '55000', MESSAGE = 'unexpected type for ControlSession.currentGoalRepoBindingId; manual reconciliation required';
  END IF;
END;
$m2c_legacy_binding_compat$;
