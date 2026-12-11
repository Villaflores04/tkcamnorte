import test from 'node:test';
import assert from 'node:assert/strict';
import { dayNum, dayKey, rangeFor, shiftAnchor, stationState, buildLines, lineProgress, placeLabels } from '../public/js/transit-logic.js';

const P = (id, o = {}) => ({ id, title: id, content: '', category: 'general', created_at: `2026-12-0${id.length}T00:00:00Z`, updated_at: '2026-12-01T00:00:00Z', ...o });
const TODAY = '2026-12-10';

test('day numbers round-trip and weeks start on Monday', () => {
  assert.equal(dayKey(dayNum('2026-12-10')), '2026-12-10');
  const r = rangeFor('week', '2026-12-10');            // Thursday
  assert.equal(dayKey(r.start), '2026-12-07'); assert.equal(dayKey(r.end), '2026-12-13'); assert.equal(r.days, 7);
});
test('month and year ranges, including leap February', () => {
  assert.equal(rangeFor('month', '2026-12-10').days, 31);
  assert.equal(rangeFor('month', '2028-02-10').days, 29);
  assert.equal(rangeFor('year', '2026-06-01').days, 365);
  assert.equal(shiftAnchor('month', '2026-12-31', 1).slice(0, 7), '2027-01');
  assert.equal(shiftAnchor('week', '2026-12-10', -1), '2026-12-03');
  assert.equal(shiftAnchor('year', '2026-12-10', 1).slice(0, 4), '2027');
});
test('a passed date alone never makes a station completed', () => {
  const p = P('a', { deadline_date: '2026-12-01', category: 'deadline' });
  assert.equal(stationState(p, undefined, TODAY), 'passed');
  const ack = P('b', { deadline_date: '2026-12-01', category: 'deadline', requires_ack: true });
  assert.equal(stationState(ack, undefined, TODAY), 'overdue');
  assert.equal(stationState(ack, { acknowledged_version: '2026-12-02T00:00:00Z', read_version: '2026-12-02T00:00:00Z' }, TODAY), 'completed');
  assert.equal(stationState(P('c', { status: 'cancelled', starts_at: '2026-12-20' }), undefined, TODAY), 'cancelled');
  assert.equal(stationState(P('d', { starts_at: '2026-12-09', ends_at: '2026-12-11' }), undefined, TODAY), 'progress');
});
test('stations land on the right line, in date order, inside the range only', () => {
  const posts = [
    P('aa', { category: 'deadline', deadline_date: '2026-12-15' }),
    P('b', { category: 'deadline', deadline_date: '2026-12-05' }),
    P('cc', { category: 'payment', deadline_date: '2027-01-02' }),
    P('d', { }),
  ];
  const lines = buildLines(posts, new Map(), { range: rangeFor('month', TODAY), today: TODAY });
  const red = lines.find(l => l.kind === 'red');
  assert.deepEqual(red.stations.map(s => s.id), ['b', 'aa']);
  assert.equal(lines.find(l => l.kind === 'blue').stations.length, 0);
  assert.equal(lines.find(l => l.kind === 'cream').undated, 1);
});
test('filters: kind, search and needs-my-response', () => {
  const posts = [P('aa', { category: 'deadline', deadline_date: '2026-12-15', requires_ack: true, title: 'Baptism' }), P('b', { category: 'payment', deadline_date: '2026-12-16' })];
  const base = { range: rangeFor('month', TODAY), today: TODAY };
  const n = o => buildLines(posts, new Map(), { ...base, ...o }).reduce((t, l) => t + l.stations.length, 0);
  assert.equal(n({}), 2); assert.equal(n({ kind: 'blue' }), 1); assert.equal(n({ query: 'bapt' }), 1); assert.equal(n({ mine: true }), 1);
});
test('progress follows recorded completion, not the calendar', () => {
  const st = s => ({ state: s, post: { requires_ack: true } });
  assert.deepEqual(lineProgress([st('passed'), st('passed')]), { done: 0, total: 2, lastDone: -1 });
  assert.deepEqual(lineProgress([st('completed'), st('upcoming'), st('completed'), st('overdue')]), { done: 2, total: 4, lastDone: 2 });
  assert.equal(lineProgress([st('cancelled'), st('upcoming')]).total, 1);
  assert.equal(lineProgress([{ state: 'upcoming', post: {} }]).total, 0);
});
test('labels dodge each other and give up when there is no room', () => {
  assert.deepEqual(placeLabels([0, 10, 20, 30, 40], 100), [0, 1, 2, 3, -1]);
  assert.deepEqual(placeLabels([0, 200], 100), [0, 0]);
});
