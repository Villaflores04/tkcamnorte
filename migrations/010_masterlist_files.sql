-- TK Cam Norte: Masterlist becomes a set of files (each opens in its own editor page).
-- Run this once in the Supabase SQL editor (Dashboard > SQL Editor > New query > paste > Run).
-- Safe to run more than once. If you already saved a masterlist, it becomes the first file.

create table if not exists public.masterlist_files (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  columns jsonb not null default '[]'::jsonb,
  rows jsonb not null default '[]'::jsonb,
  row_count integer not null default 0,
  column_count integer not null default 0,
  preview jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.users(id) on delete set null
);

create index if not exists idx_masterlist_files_updated on public.masterlist_files (updated_at desc);

-- Only the server (service role) reads and writes this table.
alter table public.masterlist_files enable row level security;

-- Keep what was already saved in the single masterlist, as a file called "Masterlist".
do $$
begin
  if to_regclass('public.masterlist') is not null
     and not exists (select 1 from public.masterlist_files) then
    insert into public.masterlist_files (name, columns, rows, row_count, column_count, preview, updated_at, updated_by)
    select 'Masterlist', m.columns, m.rows,
           jsonb_array_length(m.rows), jsonb_array_length(m.columns),
           (select coalesce(jsonb_agg(
               (select coalesce(jsonb_agg(coalesce(r.value -> 'cells' ->> (c.value ->> 'id'), '')), '[]'::jsonb)
                from (select value from jsonb_array_elements(m.columns) with ordinality as x(value, n) where n <= 4) c)
             ), '[]'::jsonb)
            from (select value from jsonb_array_elements(m.rows) with ordinality as y(value, n) where n <= 4) r),
           m.updated_at, m.updated_by
    from public.masterlist m
    where jsonb_array_length(m.columns) > 0;
  end if;
end $$;

notify pgrst, 'reload schema';
