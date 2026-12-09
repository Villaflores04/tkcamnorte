import { requireAdmin } from './auth.js';
import { supabase } from './supabase.js';
import { isOutOfDateDatabase } from './db-errors.js';
import { cleanFileName, cleanMasterlist, summarize, MAX_FILES } from './masterlist.js';
import { cleanWorkbook, summarizeWorkbook } from './workbook.js';

// Served from /api/users/all?resource=masterlist (kept in an existing function file so the
// project stays within Vercel's function limit).
//   GET            -> list of files (name, counts, small preview)
//   GET  &id=      -> one whole file
//   POST           -> create a file { name, workbook }   (older clients: { name, columns, rows })
//   PUT  &id=      -> save a file { name?, workbook, baseVersion }
//   DELETE &id=    -> delete a file
const TABLE = 'masterlist_files';
const LIST_FIELDS = 'id, name, row_count, column_count, preview, updated_at';
const fail = (res, status, error) => res.status(status).json({ error });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function databaseProblem(res, error) {
  if (isOutOfDateDatabase(error)) return fail(res, 503, 'The masterlist files table is missing or out of date. Run migrations/010_masterlist_files.sql and migrations/011_masterlist_workbook.sql in the Supabase SQL editor, then reload.');
  console.error('masterlist:', error.code, error.message);
  return fail(res, 503, 'Could not reach the masterlist. Please try again.');
}

// The part of the request that holds the content: a workbook (new) or columns+rows (older pages).
function content(body) {
  if (body?.workbook !== undefined) {
    const checked = cleanWorkbook(body.workbook);
    return checked.error ? checked : { columns: { workbook: checked.value, columns: [], rows: [], ...summarizeWorkbook(checked.value) } };
  }
  const checked = cleanMasterlist(body);
  return checked.error ? checked : { columns: { ...checked.value, workbook: null, ...summarize(checked.value) } };
}

async function list(res) {
  const { data, error } = await supabase.from(TABLE).select(LIST_FIELDS).order('updated_at', { ascending: false }).limit(MAX_FILES);
  if (error) return databaseProblem(res, error);
  res.status(200).json({ files: data });
}

async function readOne(res, id) {
  const { data, error } = await supabase.from(TABLE).select('id, name, columns, rows, workbook, updated_at').eq('id', id).maybeSingle();
  if (error) return databaseProblem(res, error);
  if (!data) return fail(res, 404, 'That file no longer exists.');
  // Files made before spreadsheets existed have no workbook yet; the page converts those on open.
  res.status(200).json({ id: data.id, name: data.name, workbook: data.workbook || null, columns: data.workbook ? undefined : data.columns, rows: data.workbook ? undefined : data.rows, version: data.updated_at });
}

async function create(req, res, session) {
  const name = cleanFileName(req.body?.name);
  if (name.error) return fail(res, 400, name.error);
  const checked = content(req.body);
  if (checked.error) return fail(res, 400, checked.error);
  const { count, error: countError } = await supabase.from(TABLE).select('id', { count: 'exact', head: true });
  if (countError) return databaseProblem(res, countError);
  if ((count || 0) >= MAX_FILES) return fail(res, 400, `You can keep up to ${MAX_FILES} files. Delete one first.`);
  const row = { name: name.name, ...checked.columns, updated_by: session.userId };
  const { data, error } = await supabase.from(TABLE).insert([row]).select('id, updated_at').single();
  if (error) return databaseProblem(res, error);
  res.status(201).json({ id: data.id, version: data.updated_at });
}

async function save(req, res, session, id) {
  const checked = content(req.body);
  if (checked.error) return fail(res, 400, checked.error);
  const row = { ...checked.columns, updated_at: new Date().toISOString(), updated_by: session.userId };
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
