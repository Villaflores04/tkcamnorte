-- TK Cam Norte: Digital Corkboard (phase A). Run once in the Supabase SQL editor. Safe to run again.
-- Adds two optional fields to announcements. Existing announcements are not changed; their card colour
-- is worked out from their category until a coordinator picks one.

alter table public.announcements add column if not exists board_kind text;
alter table public.announcements add column if not exists priority text not null default 'normal';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'announcements_board_kind_check') then
    alter table public.announcements add constraint announcements_board_kind_check
      check (board_kind is null or board_kind in ('red','blue','yellow','green','cream'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'announcements_priority_check') then
    alter table public.announcements add constraint announcements_priority_check
      check (priority in ('low','normal','high'));
  end if;
end $$;

notify pgrst, 'reload schema';
