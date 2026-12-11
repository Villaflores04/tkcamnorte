// Who may do what with contributions and submissions. Pure functions (no database), so the permission
// rules can be tested on their own. The endpoint calls these before it touches any table.
const clean = (v, max) => { const s = String(v ?? '').trim(); return s ? s.slice(0, max) : null; };
export const MAX_AMOUNT = 10_000_000;
export const MAX_OPEN_PER_POST = 20;

export const isContributionPost = post => post.board_kind === 'blue' || (!post.board_kind && post.category === 'payment') || post.amount_due != null;

// Checks and trims what a member typed. Never trusts status, user or reviewer fields from the client.
export function cleanResponseInput(kind, body = {}) {
  if (!['contribution', 'submission'].includes(kind)) return { error: 'Choose contribution or submission.' };
  const out = { kind, method: clean(body.method, 40), reference: clean(body.reference, 80), note: clean(body.note, 500), link_url: clean(body.linkUrl, 500), amount: null };
  if (out.link_url && !/^https?:\/\/[^\s]+$/i.test(out.link_url)) return { error: 'The link must start with http:// or https://.' };
  if (kind === 'contribution') {
    const amount = Number(body.amount);
    if (!Number.isFinite(amount) || amount <= 0) return { error: 'Enter the amount you paid.' };
    if (amount > MAX_AMOUNT) return { error: 'That amount is too large.' };
    out.amount = Math.round(amount * 100) / 100;
  } else if (!out.note && !out.link_url) return { error: 'Add a note or a link to submit.' };
  return { value: out };
}

// action: submit | edit | withdraw | verify | reject | reopen
// session: { userId, role }; existing: the response row (or null for submit); post: the announcement row.
export function decideResponseAction({ action, session, existing, post, openCount = 0 }) {
  if (!post) return { status: 404, error: 'Announcement not found.' };
  const admin = session.role === 'admin';
  if (action === 'submit') {
    if (post.board_status === 'cancelled') return { status: 409, error: 'This item was cancelled.' };
    if (openCount >= MAX_OPEN_PER_POST) return { status: 429, error: 'Too many open reports. Wait for the coordinator to review them.' };
    return { ok: true, patch: { user_id: session.userId, status: 'pending' }, event: 'reported' };
  }
  if (!existing) return { status: 404, error: 'Report not found.' };
  if (existing.announcement_id !== post.id) return { status: 400, error: 'Report does not belong to this announcement.' };
  const owner = existing.user_id === session.userId;
  if (action === 'edit' || action === 'withdraw') {
    if (!owner) return { status: 403, error: 'You can only change your own reports.' };
    if (existing.status === 'verified') return { status: 409, error: 'A verified report is locked. Ask a coordinator to reopen it.' };
    if (post.board_status === 'cancelled') return { status: 409, error: 'This item was cancelled.' };
    return action === 'edit'
      ? { ok: true, patch: { status: 'pending', review_note: null, reviewed_by: null, reviewed_at: null }, event: 'edited' }
      : { ok: true, remove: true, event: 'withdrawn' };
  }
  if (['verify', 'reject', 'reopen'].includes(action)) {
    // Members can never verify. A coordinator cannot verify their own report either: another coordinator must.
    if (!admin) return { status: 403, error: 'Only coordinators can verify reports.' };
    if (owner) return { status: 403, error: 'Another coordinator must review your own report.' };
    if (action === 'reopen') {
      if (existing.status === 'pending') return { status: 409, error: 'This report is already waiting for review.' };
      return { ok: true, patch: { status: 'pending', reviewed_by: null, reviewed_at: null, review_note: null }, event: 'reopened' };
    }
    if (existing.status !== 'pending') return { status: 409, error: 'This report was already reviewed. Reopen it first.' };
    return { ok: true, patch: action === 'verify' ? { status: 'verified' } : { status: 'rejected' }, event: action === 'verify' ? 'verified' : 'rejected', reviewer: true };
  }
  return { status: 400, error: 'Unknown action.' };
}

// Group and individual progress. Members only ever receive these totals, never other people's reports.
// Counts a response as confirmed only once a coordinator verified it (or, for plain confirmations, when it was acknowledged).
export function buildProgress({ posts, receipts, responses, memberCount }) {
  const out = {};
  const ackBy = new Map();
  for (const r of receipts) {
    const post = posts.find(p => p.id === r.announcement_id);
    if (!post || !r.acknowledged_version) continue;
    const version = Date.parse(post.updated_at || post.created_at);
    if (Date.parse(r.acknowledged_version) >= version) ackBy.set(r.announcement_id, (ackBy.get(r.announcement_id) || 0) + 1);
  }
  for (const p of posts) {
    const rs = responses.filter(r => r.announcement_id === p.id);
    const verified = rs.filter(r => r.status === 'verified');
    const people = (list, kind) => new Set(list.filter(r => r.kind === kind).map(r => r.user_id)).size;
    out[p.id] = {
      members: memberCount,
      acknowledged: ackBy.get(p.id) || 0,
      contributors: people(verified, 'contribution'),
      contributionPending: rs.filter(r => r.kind === 'contribution' && r.status === 'pending').length,
      contributionTotal: Math.round(verified.filter(r => r.kind === 'contribution').reduce((n, r) => n + Number(r.amount || 0), 0) * 100) / 100,
      submitted: people(verified, 'submission'),
      submissionPending: rs.filter(r => r.kind === 'submission' && r.status === 'pending').length
    };
  }
  return out;
}
