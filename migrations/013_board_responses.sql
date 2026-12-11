-- TK Cam Norte: Digital Corkboard (phase D). Run once in the Supabase SQL editor. Safe to run again.
-- Adds contributions and submissions that members report and coordinators verify, plus an audit log.
-- Existing announcements, comments, reactions, receipts and attachments are not changed.

alter table public.announcements add column if not exists amount_due numeric(12,2);
alter table public.announcements add column if not exists requires_submission boolean not null default false;
alter table public.announcements add column if not exists board_status text not null default 'active';

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'announcements_board_status_check') then
    alter table public.announcements add constraint announcements_board_status_check
      check (board_status in ('active','cancelled'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'announcements_amount_due_check') then
    alter table public.announcements add constraint announcements_amount_due_check
      check (amount_due is null or amount_due > 0);
  end if;
end $$;

create table if not exists public.board_responses (
  id uuid primary key default gen_random_uuid(),
  announcement_id uuid not null references public.announcements(id) on delete cascade,
  user_id uuid not null references public.users(id) on delete cascade,
  kind text not null check (kind in ('contribution','submission')),
  amount numeric(12,2) check (amount is null or amount > 0),
  method text,
  reference text,
  note text,
  link_url text,
  status text not null default 'pending' check (status in ('pending','verified','rejected')),
  review_note text,
  reviewed_by uuid references public.users(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_board_responses_post on public.board_responses (announcement_id);
create index if not exists idx_board_responses_user on public.board_responses (user_id);

create table if not exists public.board_events (
  id uuid primary key default gen_random_uuid(),
  announcement_id uuid references public.announcements(id) on delete cascade,
  response_id uuid,
  actor_id uuid references public.users(id) on delete set null,
  subject_user_id uuid references public.users(id) on delete set null,
  action text not null,
  detail jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists idx_board_events_post on public.board_events (announcement_id, created_at desc);

-- Only the serverless endpoints (service role) touch these tables, and they check permissions first.
alter table public.board_responses enable row level security;
alter table public.board_events enable row level security;
revoke all on public.board_responses from anon, authenticated;
revoke all on public.board_events from anon, authenticated;

notify pgrst, 'reload schema';
