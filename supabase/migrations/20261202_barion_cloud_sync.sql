-- Optional Barion Cross-Device Cloud Sync Schema & Row-Level Security
-- Run once in the Supabase SQL Editor (Dashboard -> SQL Editor -> New Query).

CREATE TABLE IF NOT EXISTS public.barion_library_snapshots (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  backup_version integer NOT NULL CHECK (backup_version >= 1),
  checksum_sha256 text NOT NULL CHECK (length(checksum_sha256) >= 32),
  payload_json jsonb NOT NULL,
  device_label text,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.barion_library_snapshots ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Users can read own cloud sync snapshot" ON public.barion_library_snapshots;
CREATE POLICY "Users can read own cloud sync snapshot"
  ON public.barion_library_snapshots
  FOR SELECT
  TO authenticated
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can insert own cloud sync snapshot" ON public.barion_library_snapshots;
CREATE POLICY "Users can insert own cloud sync snapshot"
  ON public.barion_library_snapshots
  FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can update own cloud sync snapshot" ON public.barion_library_snapshots;
CREATE POLICY "Users can update own cloud sync snapshot"
  ON public.barion_library_snapshots
  FOR UPDATE
  TO authenticated
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS "Users can delete own cloud sync snapshot" ON public.barion_library_snapshots;
CREATE POLICY "Users can delete own cloud sync snapshot"
  ON public.barion_library_snapshots
  FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id);
