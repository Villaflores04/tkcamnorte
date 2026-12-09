-- TK Cam Norte: the shared Masterlist (coordinators import, edit and export it).
-- Run this once in the Supabase SQL editor (Dashboard > SQL Editor > New query > paste > Run).
-- Safe to run more than once.

-- One row holds the whole list, so saving is all-or-nothing.
create table if not exists public.masterlist (
  id integer primary key default 1 check (id = 1),
  columns jsonb not null default '[]'::jsonb,
  rows jsonb not null default '[]'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.users(id) on delete set null
);

-- Only the server (service role) reads and writes this table.
alter table public.masterlist enable row level security;

notify pgrst, 'reload schema';
