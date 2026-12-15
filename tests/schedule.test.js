import test from 'node:test';
import assert from 'node:assert/strict';
import { spanOf, dayOfLabel, happeningNow, nextUp, monthLayout, isActivityOn, isDeadlineOn, relativeDays } from '../public/js/schedule-logic.js';

const A = (id, o = {}) => ({ id, title: id, category: 'general', created_at: '2026-12-01T00:00:00Z', ...o });
const camp = A('camp', { starts_at: '2026-12-13', ends_at: '2026-12-19', category: 'project' });

test('an activity spans start to end; a missing end means one day; no start means no activity', () => {
  assert.deepEqual(spanOf(camp), { start: '2026-12-13', end: '2026-12-19', days: 7 });
  assert.equal(spanOf(A('x', { starts_at: '2026-12-13' })).days, 1);
  assert.equal(spanOf(A('x', { starts_at: '2026-12-13', ends_at: '2026-12-01' })).days, 1);
  assert.equal(spanOf(A('x', { deadline_date: '2026-12-13' })), null);
  assert.equal(isActivityOn(camp, '2026-12-19'), true); assert.equal(isActivityOn(camp, '2026-12-20'), false);
  assert.equal(isDeadlineOn(A('d', { deadline_date: '2026-12-20' }), '2026-12-20'), true);
});
test('day labels count from the first day, only for multi-day events', () => {
  assert.equal(dayOfLabel(camp, '2026-12-15'), 'Day 3 of 7');
  assert.equal(dayOfLabel(camp, '2026-12-20'), '');
  assert.equal(dayOfLabel(A('x', { starts_at: '2026-12-13' }), '2026-12-13'), '');
});
test('happening now lists activities running today with progress, soonest finish first', () => {
  const short = A('short', { starts_at: '2026-12-15', ends_at: '2026-12-16' });
  const now = happeningNow([camp, short, A('later', { starts_at: '2026-12-20' }), A('dl', { deadline_date: '2026-12-15' })], '2026-12-15');
  assert.deepEqual(now.map(n => n.post.id), ['short', 'camp']);
  assert.deepEqual([now[1].day, now[1].days, now[1].left, now[1].progress], [3, 7, 4, 43]);
  assert.equal(happeningNow([camp], '2026-12-12').length, 0);
  assert.equal(happeningNow([camp], '2026-12-19').length, 1);
});
test('next up is the nearest later activity or deadline', () => {
  const n = nextUp([camp, A('dl', { deadline_date: '2026-12-22' }), A('act', { starts_at: '2026-12-21' })], '2026-12-19');
  assert.equal(n.post.id, 'act'); assert.equal(n.inDays, 2); assert.equal(n.type, 'Activity');
  assert.equal(nextUp([camp], '2026-12-20'), null);
  assert.equal(relativeDays(0), 'today'); assert.equal(relativeDays(1), 'tomorrow'); assert.equal(relativeDays(5), 'in 5 days');
});
test('a Sunday-to-Saturday event is one band; one crossing a week edge continues in the next', () => {
  // December 2026: Dec 13 is a Sunday, so Dec 13-19 is exactly one calendar row.
  const one = monthLayout([camp], 2026, 11).flatMap(w => w.bands);
  assert.deepEqual(one.map(b => [b.col, b.span, b.left, b.right]), [[1, 7, false, false]]);
  const cross = monthLayout([A('x', { starts_at: '2026-12-11', ends_at: '2026-12-15' })], 2026, 11).flatMap(w => w.bands);
  assert.deepEqual(cross.map(b => [b.col, b.span, b.left, b.right]), [[6, 2, false, true], [1, 3, true, false]]);
});
test('overlapping events take separate lanes; extra ones are counted, not drawn', () => {
  const posts = ['a', 'b', 'c', 'd'].map(id => A(id, { starts_at: '2026-12-08', ends_at: '2026-12-09' }));
  const [week] = monthLayout(posts, 2026, 11).filter(w => w.bands.length || w.hidden.some(Boolean));
  assert.deepEqual(week.bands.map(b => b.lane).sort(), [0, 1, 2]);
  assert.deepEqual(week.hidden.filter(Boolean), [1, 1]);
  assert.equal(monthLayout([A('far', { starts_at: '2027-02-01' })], 2026, 11).flatMap(w => w.bands).length, 0);
});
