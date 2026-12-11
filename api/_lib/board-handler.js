// /api/announcements?resource=board : contributions and submissions that members report and coordinators verify.
import { requireUser } from './auth.js';
import { supabase } from './supabase.js';
import { cleanResponseInput, decideResponseAction, buildProgress, isContributionPost } from './board-rules.js';

const unavailable = res => res.status(503).json({ error: 'The board is unavailable. Ask the coordinator to run the latest database update.' });
const COLS = 'id, announcement_id, user_id, kind, amount, method, reference, note, link_url, status, review_note, reviewed_at, created_at, updated_at';

async function logEvent(row) {
  // The log is an audit trail; a failure to write it must not undo a change the person already made.
  await supabase.from('board_events').insert(row);
}

export default async function handler(req, res) {
  const session = await requireUser(req, res);
  if (!session) return;
  const admin = session.role === 'admin';

  if (req.method === 'GET') {
    const [postsR, receiptsR, responsesR, usersR] = await Promise.all([
      supabase.from('announcements').select('id, created_at, updated_at'),
      supabase.from('announcement_receipts').select('announcement_id, acknowledged_version'),
      supabase.from('board_responses').select(`${COLS}, member:users!board_responses_user_id_fkey(full_name, username)`),
      supabase.from('users').select('id', { count: 'exact', head: true })
    ]);
    if (responsesR.error) return unavailable(res);
    const all = responsesR.data || [];
    const progress = buildProgress({ posts: postsR.data || [], receipts: receiptsR.data || [], responses: all, memberCount: usersR.count || 0 });
    const strip = ({ member, ...r }) => ({ ...r, member_name: member?.full_name || member?.username || null });
    const body = { progress, mine: all.filter(r => r.user_id === session.userId).map(strip) };
    if (admin) {
      body.responses = all.map(strip);
      const events = await supabase.from('board_events').select('id, announcement_id, response_id, actor_id, subject_user_id, action, detail, created_at').order('created_at', { ascending: false }).limit(200);
      body.events = events.error ? [] : events.data;
    }
    return res.status(200).json(body);
  }

  if (!['POST', 'PATCH', 'DELETE'].includes(req.method)) return res.status(405).json({ error: 'Method not allowed' });
  const b = req.body || {};
  const action = req.method === 'DELETE' ? 'withdraw' : b.action;
  const id = b.id || req.query.id;
  const announcementId = b.announcementId || req.query.announcementId;
  if (!['submit', 'edit', 'withdraw', 'verify', 'reject', 'reopen'].includes(action)) return res.status(400).json({ error: 'Unknown action.' });

  let existing = null;
  if (action !== 'submit') {
    const { data, error } = await supabase.from('board_responses').select('*').eq('id', id || '').maybeSingle();
    if (error) return unavailable(res);
    existing = data;
  }
  const postId = existing?.announcement_id || announcementId;
  const { data: post } = await supabase.from('announcements')
    .select('id, category, board_kind, amount_due, requires_submission, board_status').eq('id', postId || '').maybeSingle();

  let openCount = 0;
  if (action === 'submit' && post) {
    const open = await supabase.from('board_responses').select('id', { count: 'exact', head: true })
      .eq('announcement_id', post.id).eq('user_id', session.userId).eq('status', 'pending');
    openCount = open.count || 0;
  }
  const decision = decideResponseAction({ action, session, existing, post, openCount });
  if (!decision.ok) return res.status(decision.status).json({ error: decision.error });

  if (action === 'submit' || action === 'edit') {
    const kind = existing?.kind || b.kind;
    const { value, error } = cleanResponseInput(kind, b);
    if (error) return res.status(400).json({ error });
    if (action === 'submit' && kind === 'contribution' && !isContributionPost(post)) {
      return res.status(400).json({ error: 'This announcement does not take contributions.' });
    }
    if (action === 'submit') {
      const { data, error: dbError } = await supabase.from('board_responses').insert({ ...value, announcement_id: post.id, ...decision.patch }).select(COLS).single();
      if (dbError) return unavailable(res);
      await logEvent({ announcement_id: post.id, response_id: data.id, actor_id: session.userId, subject_user_id: session.userId, action: decision.event, detail: { kind, amount: data.amount } });
      return res.status(201).json(data);
    }
    const { data, error: dbError } = await supabase.from('board_responses').update({ ...value, ...decision.patch, updated_at: new Date().toISOString() }).eq('id', existing.id).select(COLS).single();
    if (dbError) return unavailable(res);
    await logEvent({ announcement_id: post.id, response_id: existing.id, actor_id: session.userId, subject_user_id: existing.user_id, action: decision.event, detail: { kind, amount: data.amount } });
    return res.status(200).json(data);
  }

  if (decision.remove) {
    const { error } = await supabase.from('board_responses').delete().eq('id', existing.id);
    if (error) return unavailable(res);
    await logEvent({ announcement_id: post.id, response_id: existing.id, actor_id: session.userId, subject_user_id: existing.user_id, action: decision.event, detail: { kind: existing.kind, amount: existing.amount } });
    return res.status(200).json({ success: true });
  }

  const patch = { ...decision.patch, updated_at: new Date().toISOString() };
  if (decision.reviewer) { patch.reviewed_by = session.userId; patch.reviewed_at = patch.updated_at; patch.review_note = String(b.reviewNote || '').trim().slice(0, 300) || null; }
  const { data, error } = await supabase.from('board_responses').update(patch).eq('id', existing.id).select(COLS).single();
  if (error) return unavailable(res);
  await logEvent({ announcement_id: post.id, response_id: existing.id, actor_id: session.userId, subject_user_id: existing.user_id, action: decision.event, detail: { kind: existing.kind, amount: existing.amount, note: patch.review_note || null } });
  return res.status(200).json(data);
}
