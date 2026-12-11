import test from 'node:test';
import assert from 'node:assert/strict';
import { kindOf, eventDate, cardStatus, readState, sortForBoard, matchesSearch, tiltOf } from '../public/js/board.js';

const post = (extra = {}) => ({ id: 'a', title: 'T', content: 'C', category: 'general', created_at: '2026-12-01T00:00:00Z', ...extra });

test('a coordinator-chosen color wins, otherwise it follows the category and fields', () => {
  assert.equal(kindOf(post({ board_kind: 'blue', category: 'deadline' })), 'blue');
  assert.equal(kindOf(post({ category: 'deadline' })), 'red');
  assert.equal(kindOf(post({ category: 'payment' })), 'blue');
  assert.equal(kindOf(post({ requires_ack: true })), 'green');
  assert.equal(kindOf(post({ starts_at: '2026-12-20' })), 'yellow');
  assert.equal(kindOf(post({ category: 'song_lineup' })), 'yellow');
  assert.equal(kindOf(post()), 'cream');
  assert.equal(kindOf(post({ board_kind: 'nonsense' })), 'cream');
});

test('the card date is the deadline for red/blue and the activity date otherwise', () => {
  assert.equal(eventDate(post({ category: 'deadline', deadline_date: '2026-12-15', starts_at: '2026-12-10' })), '2026-12-15');
  assert.equal(eventDate(post({ category: 'project', starts_at: '2026-12-10', deadline_date: '2026-12-15' })), '2026-12-10');
  assert.equal(eventDate(post()), null);
});

test('a passed date alone never means completed; only a recorded acknowledgment does', () => {
  const today = '2026-12-20';
  const late = post({ category: 'deadline', deadline_date: '2026-12-15' });
  assert.equal(cardStatus(late, null, today).code, 'past');
  const needs = post({ requires_ack: true, deadline_date: '2026-12-15', updated_at: '2026-12-01T00:00:00Z' });
  assert.equal(cardStatus(needs, null, today).code, 'overdue');
  assert.equal(cardStatus(needs, { acknowledged_version: '2026-12-01T00:00:00Z' }, today).code, 'done');
  assert.equal(cardStatus(needs, { acknowledged_version: '2026-11-01T00:00:00Z' }, today).code, 'overdue');   // an older acknowledgment does not count after an edit
  assert.equal(cardStatus(post({ starts_at: '2026-12-25' }), null, today).code, 'upcoming');
  assert.equal(cardStatus(post({ starts_at: '2026-12-19', ends_at: '2026-12-21' }), null, today).code, 'ongoing');
  assert.equal(cardStatus(post(), null, today).code, '');
});

test('read state follows the recorded versions', () => {
  const p = post({ requires_ack: true, updated_at: '2026-12-02T00:00:00Z' });
  assert.deepEqual(readState(p, null), { read: false, needsResponse: true });
  assert.deepEqual(readState(p, { read_version: '2026-12-02T00:00:00Z', acknowledged_version: '2026-12-02T00:00:00Z' }), { read: true, needsResponse: false });
});

test('board order: pinned, soonest upcoming, undated newest first, past last', () => {
  const today = '2026-12-10';
  const list = [
    post({ id: 'past', starts_at: '2026-12-01', created_at: '2026-11-01T00:00:00Z' }),
    post({ id: 'undatedOld', created_at: '2026-11-01T00:00:00Z' }),
    post({ id: 'later', starts_at: '2026-12-30' }),
    post({ id: 'pin', is_pinned: true, created_at: '2026-10-01T00:00:00Z' }),
    post({ id: 'soon', starts_at: '2026-12-12' }),
    post({ id: 'undatedNew', created_at: '2026-12-05T00:00:00Z' })
  ];
  assert.deepEqual(sortForBoard(list, today).map(p => p.id), ['pin', 'soon', 'later', 'undatedNew', 'undatedOld', 'past']);
});

test('search looks in title, text, venue and author; tilt is stable and small', () => {
  const p = post({ title: 'Rehearsal', content: 'Bring music', venue: 'Chapel', created_by_user: { full_name: 'Ana Cruz' } });
  for (const q of ['rehearsal', 'MUSIC', 'chapel', 'cruz', '']) assert.equal(matchesSearch(p, q), true);
  assert.equal(matchesSearch(p, 'zzz'), false);
  assert.equal(tiltOf('abc'), tiltOf('abc'));
  for (const id of ['a', 'b', 'xyz-123']) assert.ok(Math.abs(tiltOf(id)) <= 2);
});

test('needs combine: a note asking for Got it! and a payment is done only when both are met', async () => {
  const { needStates, cardStatus } = await import('../public/js/board.js');
  const post = { id: 'x', category: 'payment', amount_due: 200, requires_ack: true, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', deadline_date: '2026-12-30' };
  const ack = { acknowledged_version: '2026-12-02T00:00:00Z' };
  const paid = [{ kind: 'contribution', status: 'verified', amount: 200 }];
  assert.deepEqual(needStates(post, ack, []), { ack: 'done', contribution: 'missing' });
  assert.equal(cardStatus(post, ack, '2026-12-10', []).code, 'upcoming');
  assert.equal(cardStatus(post, undefined, '2026-12-10', paid).code, 'upcoming');   // paid but no Got it! yet
  assert.equal(cardStatus(post, ack, '2026-12-10', paid).code, 'done');
  assert.equal(cardStatus(post, ack, '2026-12-10', [{ kind: 'contribution', status: 'pending', amount: 200 }]).code, 'review');
  assert.equal(cardStatus({ ...post, board_status: 'cancelled' }, ack, '2026-12-10', paid).code, 'cancelled');
});
