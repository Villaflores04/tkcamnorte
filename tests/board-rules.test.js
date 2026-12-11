import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanResponseInput, decideResponseAction, buildProgress, isContributionPost } from '../api/_lib/board-rules.js';

const member = { userId: 'u1', role: 'user' }, other = { userId: 'u2', role: 'user' };
const coord = { userId: 'c1', role: 'admin' }, coord2 = { userId: 'c2', role: 'admin' };
const post = { id: 'p1', category: 'payment', board_status: 'active' };
const row = (o = {}) => ({ id: 'r1', announcement_id: 'p1', user_id: 'u1', kind: 'contribution', status: 'pending', ...o });
const run = (action, session, existing, extra = {}) => decideResponseAction({ action, session, existing, post, ...extra });

test('a member can report their own payment, always as pending', () => {
  const d = run('submit', member, null);
  assert.equal(d.ok, true); assert.deepEqual(d.patch, { user_id: 'u1', status: 'pending' });
});
test('members can never verify, reject or reopen, not even their own', () => {
  for (const a of ['verify', 'reject', 'reopen']) {
    assert.equal(run(a, member, row()).status, 403);
    assert.equal(run(a, other, row()).status, 403);
  }
});
test('a coordinator verifies someone else, but not their own report', () => {
  assert.equal(run('verify', coord, row()).ok, true);
  assert.equal(run('verify', coord, row({ user_id: 'c1' })).status, 403);
  assert.equal(run('verify', coord2, row({ user_id: 'c1' })).ok, true);
});
test('review only applies to pending reports; verified ones need reopening', () => {
  assert.equal(run('verify', coord, row({ status: 'verified' })).status, 409);
  assert.equal(run('reject', coord, row({ status: 'rejected' })).status, 409);
  assert.equal(run('reopen', coord, row({ status: 'verified' })).patch.status, 'pending');
  assert.equal(run('reopen', coord, row()).status, 409);
});
test('members change only their own, and never once verified', () => {
  assert.equal(run('edit', other, row()).status, 403);
  assert.equal(run('withdraw', other, row()).status, 403);
  assert.equal(run('edit', member, row({ status: 'verified' })).status, 409);
  assert.equal(run('withdraw', member, row({ status: 'verified' })).status, 409);
  assert.equal(run('withdraw', member, row()).remove, true);
  const edit = run('edit', member, row({ status: 'rejected' }));
  assert.equal(edit.patch.status, 'pending'); assert.equal(edit.patch.reviewed_by, null);
});
test('a coordinator cannot edit or withdraw a member\'s report for them', () => {
  assert.equal(run('edit', coord, row()).status, 403);
});
test('cancelled posts take no new reports; wrong post and unknown actions are refused', () => {
  const cancelled = { ...post, board_status: 'cancelled' };
  assert.equal(decideResponseAction({ action: 'submit', session: member, post: cancelled }).status, 409);
  assert.equal(decideResponseAction({ action: 'submit', session: member, post: null }).status, 404);
  assert.equal(run('verify', coord, row({ announcement_id: 'other' })).status, 400);
  assert.equal(run('hack', coord, row()).status, 400);
  assert.equal(run('submit', member, null, { openCount: 20 }).status, 429);
});
test('input is trimmed and checked; status and user fields are not accepted', () => {
  const ok = cleanResponseInput('contribution', { amount: '150.555', method: ' GCash ', status: 'verified', user_id: 'x', reviewed_by: 'y' });
  assert.equal(ok.value.amount, 150.56); assert.equal(ok.value.method, 'GCash');
  assert.equal(ok.value.status, undefined); assert.equal(ok.value.user_id, undefined);
  for (const bad of [{}, { amount: 0 }, { amount: -5 }, { amount: 'abc' }, { amount: 99999999999 }]) assert.ok(cleanResponseInput('contribution', bad).error);
  assert.ok(cleanResponseInput('submission', {}).error);
  assert.ok(cleanResponseInput('submission', { linkUrl: 'javascript:alert(1)' }).error);
  assert.equal(cleanResponseInput('submission', { linkUrl: 'https://example.com/a' }).value.link_url, 'https://example.com/a');
  assert.ok(cleanResponseInput('other', {}).error);
});
test('contribution posts are blue, payment-category, or have an amount due', () => {
  assert.equal(isContributionPost({ category: 'payment' }), true);
  assert.equal(isContributionPost({ category: 'general', board_kind: 'blue' }), true);
  assert.equal(isContributionPost({ category: 'payment', board_kind: 'red' }), false);
  assert.equal(isContributionPost({ category: 'general', amount_due: 100 }), true);
});
test('group progress counts verified reports and current acknowledgments, never pending ones', () => {
  const posts = [{ id: 'p1', updated_at: '2026-12-01T00:00:00Z', created_at: '2026-12-01T00:00:00Z' }];
  const receipts = [{ announcement_id: 'p1', acknowledged_version: '2026-12-02T00:00:00Z' }, { announcement_id: 'p1', acknowledged_version: '2026-11-01T00:00:00Z' }, { announcement_id: 'p1', acknowledged_version: null }];
  const responses = [
    { announcement_id: 'p1', user_id: 'a', kind: 'contribution', status: 'verified', amount: 100 },
    { announcement_id: 'p1', user_id: 'a', kind: 'contribution', status: 'verified', amount: 50.5 },
    { announcement_id: 'p1', user_id: 'b', kind: 'contribution', status: 'pending', amount: 999 },
    { announcement_id: 'p1', user_id: 'c', kind: 'submission', status: 'rejected' },
    { announcement_id: 'p1', user_id: 'd', kind: 'submission', status: 'verified' }
  ];
  assert.deepEqual(buildProgress({ posts, receipts, responses, memberCount: 30 }).p1, { members: 30, acknowledged: 1, contributors: 1, contributionPending: 1, contributionTotal: 150.5, submitted: 1, submissionPending: 0 });
});
