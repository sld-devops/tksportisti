-- Adds the athlete's feeling (1-8 scale, stored as the label text, same as
-- log_entries.feeling) to a race result. Run once in Supabase: SQL Editor ->
-- New query -> paste -> Run. Safe to run twice. Until it is run, race results
-- still save; only the feeling is not stored (the portal says so).

alter table public.races add column if not exists result_feeling text;
