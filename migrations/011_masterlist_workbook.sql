-- TK Cam Norte: masterlist files become real spreadsheets (formatting, merged cells, dropdowns,
-- formulas and several sheets per file). Run once in the Supabase SQL editor. Safe to run again.
-- Files saved before this update keep working: they open as a sheet and are converted when saved.

alter table public.masterlist_files add column if not exists workbook jsonb;

notify pgrst, 'reload schema';
