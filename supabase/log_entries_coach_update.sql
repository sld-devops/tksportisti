-- Lets the coach save a comment on an athlete's execution (stored inside
-- log_entries.log_data as a "_coach" entry). Without this policy the comment box
-- on the execution shows "Neizdevās saglabāt komentāru".
-- Run once in Supabase: SQL Editor -> New query -> paste -> Run. Safe to run twice.
--
-- It follows the same idea as the coach policies already on other tables (for
-- example lab_tests_update_coach): a signed-in user whose profile role is 'coach'.

alter table public.log_entries enable row level security;

drop policy if exists log_entries_update_coach on public.log_entries;
create policy log_entries_update_coach
  on public.log_entries
  for update
  to authenticated
  using (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'coach'))
  with check (exists (select 1 from public.profiles p where p.id = auth.uid() and p.role = 'coach'));
