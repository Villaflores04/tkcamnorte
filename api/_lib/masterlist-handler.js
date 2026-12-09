import { requireAdmin } from './auth.js';
import { supabase } from './supabase.js';
import { isOutOfDateDatabase } from './db-errors.js';
import { cleanFileName, cleanMasterlist, summarize, MAX_FILES } from './masterlist.js';

// Served from /api/users/all?resource=masterlist (kept in an existing function file so the
// project stays within Vercel's function limit).
//   GET            -> list of files (name, counts, small preview)
//   GET  &id=      -> one whole file
//   POST           -> create a file { name, columns, rows }
//   PUT  &id=      -> save a file { name?, columns, rows, baseVersion }
//   DELETE &id=    -> delete a file
const TABLE = 'masterlist_files';
const LIST_FIELDS = 'id, name, row_count, column_count, preview, updated_at';
const fail = (res, status, error) => res.status(status).json({ error });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function databaseProblem(res, error) {
  if (isOutOfDateDatabase(error)) return fail(res, 503, 'The masterlist files table is missing. Run migrations/010_masterlist_files.sql in the Supabase SQL editor, then reload.');
  console.error('masterlist:', error.code, error.message);
  return fail(res, 503, 'Could not reach the masterlist. Please try again.');
}

async function list(res) {
  const { data, error } = await supabase.from(TABLE).select(LIST_FIELDS).order('updated_at', { ascending: false }).limit(MAX_FILES);
  if (error) return databaseProblem(res, error);
  res.status(200).json({ files: data });
}

async function readOne(res, id) {
  const { data, error } = await supabase.from(TABLE).select('id, name, columns, rows, updated_at').eq('id', id).maybeSingle();
  if (error) return databaseProblem(res, error);
  if (!data) return fail(res, 404, 'That file no longer exists.');
  res.status(200).json({ id: data.id, name: data.name, columns: data.columns, rows: data.rows, version: data.updated_at });
}

async function create(req, res, session) {
  const name = cleanFileName(req.body?.name);
  if (name.error) return fail(res, 400, name.error);
  const checked = cleanMasterlist(req.body);
  if (checked.error) return fail(res, 400, checked.error);
  const { count, error: countError } = await supabase.from(TABLE).select('id', { count: 'exact', head: true });
  if (countError) return databaseProblem(res, countError);
  if ((count || 0) >= MAX_FILES) return fail(res, 400, `You can keep up to ${MAX_FILES} files. Delete one first.`);
  const row = { name: name.name, ...checked.value, ...summarize(checked.value), updated_by: session.userId };
  const { data, error } = await supabase.from(TABLE).insert([row]).select('id, updated_at').single();
  if (error) return databaseProblem(res, error);
  res.status(201).json({ id: data.id, version: data.updated_at });
}

async function save(req, res, session, id) {
  const checked = cleanMasterlist(req.body);
  if (checked.error) return fail(res, 400, checked.error);
  const row = { ...checked.value, ...summarize(checked.value), updated_at: new Date().toISOString(), updated_by: session.userId };
  if (req.body?.name !== undefined) {
    const name = cleanFileName(req.body.name);
    if (name.error) return fail(res, 400, name.error);
    row.name = name.name;
  }
  let query = supabase.from(TABLE).update(row).eq('id', id);
  // Only replace the version this person was editing, so a newer change is never overwritten.
  if (req.body?.baseVersion) query = query.eq('updated_at', req.body.baseVersion);
  const { data, error } = await query.select('updated_at');
  if (error) return databaseProblem(res, error);
  if (!data?.length) return fail(res, 409, req.body?.baseVersion ? 'Someone else changed this file while you were editing. Reload to see their changes, then redo yours.' : 'That file no longer exists.');
  res.status(200).json({ success: true, version: data[0].updated_at });
}

async function remove(res, id) {
  const { error } = await supabase.from(TABLE).delete().eq('id', id);
  if (error) return databaseProblem(res, error);
  res.status(200).json({ success: true });
}

export default async function masterlistHandler(req, res) {
  const session = await requireAdmin(req, res);
  if (!session) return;
  const id = req.query?.id;
  if (id && !UUID.test(String(id))) return fail(res, 400, 'Invalid file id.');
  if (req.method === 'GET') return id ? readOne(res, id) : list(res);
  if (req.method === 'POST') return create(req, res, session);
  if (req.method === 'PUT') return id ? save(req, res, session, id) : fail(res, 400, 'id required');
  if (req.method === 'DELETE') return id ? remove(res, id) : fail(res, 400, 'id required');
  return fail(res, 405, 'Method not allowed');
}
