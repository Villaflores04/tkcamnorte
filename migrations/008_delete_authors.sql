-- TK Cam Norte: allow deleting an account that has posted announcements.
-- Run this once in the Supabase SQL editor (Dashboard > SQL Editor > New query > paste > Run).
-- Safe to run more than once. Announcements are kept; they simply show no author name afterwards.

do $$
declare c record;
begin
  -- Drop the existing author links (names differ between projects), then add them back as "set null".
  for c in
    select conname from pg_constraint
    where conrelid = 'public.announcements'::regclass and contype = 'f'
      and confrelid = 'public.users'::regclass
  loop
    execute format('alter table public.announcements drop constraint %I', c.conname);
  end loop;
end $$;

alter table public.announcements
  add constraint announcements_created_by_fkey foreign key (created_by) references public.users(id) on delete set null;
alter table public.announcements
  add constraint announcements_updated_by_fkey foreign key (updated_by) references public.users(id) on delete set null;

notify pgrst, 'reload schema';
