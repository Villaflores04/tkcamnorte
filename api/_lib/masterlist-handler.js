import { requireAdmin } from './auth.js';
import { supabase } from './supabase.js';
import { isOutOfDateDatabase } from './db-errors.js';
import { cleanMasterlist } from './masterlist.js';

// Served from /api/users/all?resource=masterlist (kept in an existing function file so the
// project stays within Vercel's function limit).
const fail = (res, status, error) => res.status(status).json({ error });

function databaseProblem(res, error) {
  if (isOutOfDateDatabase(error)) return fail(res, 503, 'The masterlist table is missing. Run migrations/009_masterlist.sql in the Supabase SQL editor, then reload.');
  console.error('masterlist:', error.code, error.message);
  return fail(res, 503, 'Could not reach the masterlist. Please try again.');
}

const view = row => ({ columns: row?.columns || [], rows: row?.rows || [], version: row?.updated_at || null });

async function read(res) {
  const { data, error } = await supabase.from('masterlist').select('columns, rows, updated_at').eq('id', 1).maybeSingle();
  if (error) return databaseProblem(res, error);
  res.status(200).json(view(data));
}

async function save(req, res, session) {
  const checked = cleanMasterlist(req.body);
  if (checked.error) return fail(res, 400, checked.error);
  const now = new Date().toISOString();
  const row = { columns: checked.value.columns, rows: checked.value.rows, updated_at: now, updated_by: session.userId };
  const baseVersion = req.body?.baseVersion || null;

  let saved;
  if (baseVersion) {
    // Only replace the version this person was editing, so a newer change is never overwritten.
    const { data, error } = await supabase.from('masterlist').update(row).eq('id', 1).eq('updated_at', baseVersion).select('updated_at');
    if (error) return databaseProblem(res, error);
    if (!data?.length) return fail(res, 409, 'Someone else changed the masterlist while you were editing. Reload to see their changes, then redo yours.');
    saved = data[0];
  } else {
    const { data: existing, error: lookup } = await supabase.from('masterlist').select('id').eq('id', 1).maybeSingle();
    if (lookup) return databaseProblem(res, lookup);
    if (existing) return fail(res, 409, 'A masterlist already exists. Reload to see it before saving.');
    const { data, error } = await supabase.from('masterlist').insert([{ id: 1, ...row }]).select('updated_at');
    if (error) return databaseProblem(res, error);
    saved = data[0];
  }
  res.status(200).json({ success: true, version: saved.updated_at });
}

export default async function masterlistHandler(req, res) {
  const session = await requireAdmin(req, res);
  if (!session) return;
  if (req.method === 'GET') return read(res);
  if (req.method === 'PUT') return save(req, res, session);
  return fail(res, 405, 'Method not allowed');
}
