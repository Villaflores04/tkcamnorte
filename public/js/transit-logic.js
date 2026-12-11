// Transit map rules: which stations exist, where they sit on the calendar, and what state they are in.
// Pure functions (no DOM), so they can be tested. Stations come from the same announcements the
// Corkboard shows; nothing is copied or invented.
import { KIND_ORDER, kindOf, eventDate, cardStatus, matchesSearch, readState, needsOf } from './board.js';

export const VIEWS = { week: 'Week', month: 'Month', year: 'Year' };
export const STATES = {
  completed: 'Completed', progress: 'In progress', upcoming: 'Upcoming', overdue: 'Overdue', passed: 'Date passed', cancelled: 'Cancelled'
};
const DAY = 86400000;

// A day is a whole number (days since 1970-01-01, UTC), so calendar maths never meets time zones.
export const dayNum = key => Math.floor(Date.UTC(+key.slice(0, 4), +key.slice(5, 7) - 1, +key.slice(8, 10)) / DAY);
export const dayKey = n => new Date(n * DAY).toISOString().slice(0, 10);
const weekday = n => (new Date(n * DAY).getUTCDay() + 6) % 7;           // Monday = 0

export function rangeFor(view, anchorKey) {
  const a = dayNum(anchorKey);
  let start, end;
  if (view === 'week') { start = a - weekday(a); end = start + 6; }
  else if (view === 'year') { const y = +anchorKey.slice(0, 4); start = dayNum(`${y}-01-01`); end = dayNum(`${y}-12-31`); }
  else { const y = +anchorKey.slice(0, 4), m = +anchorKey.slice(5, 7); start = dayNum(`${y}-${String(m).padStart(2, '0')}-01`); end = Date.UTC(y, m, 0) / DAY; }
  return { view, start, end, days: end - start + 1 };
}
// Move the anchor one week, month or year.
export function shiftAnchor(view, anchorKey, dir) {
  const y = +anchorKey.slice(0, 4), m = +anchorKey.slice(5, 7), d = +anchorKey.slice(8, 10);
  if (view === 'week') return dayKey(dayNum(anchorKey) + 7 * dir);
  if (view === 'year') return `${y + dir}-${String(Math.min(m, 12)).padStart(2, '0')}-01`;
  const t = new Date(Date.UTC(y, m - 1 + dir, 1));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(Math.min(d, 28)).padStart(2, '0')}`;
}

// Station state. "Completed" only ever comes from a recorded response (cardStatus says done);
// a date passing never completes anything. A post with no response needed just shows as passed.
export function stationState(post, receipt, today, mine = []) {
  const s = cardStatus(post, receipt, today, mine).code;
  return { done: 'completed', ongoing: 'progress', review: 'progress', upcoming: 'upcoming', overdue: 'overdue', past: 'passed', cancelled: 'cancelled' }[s] || 'upcoming';
}

// One line per color. Each line lists its stations in date order, and how far it has progressed.
export function buildLines(posts, receipts, { range, today, kind = 'all', query = '', mine = false, responses = new Map() }) {
  const lines = new Map(KIND_ORDER.map(k => [k, { kind: k, stations: [], undated: 0 }]));
  for (const p of posts) {
    const k = kindOf(p);
    if (kind !== 'all' && kind !== k) continue;
    if (!matchesSearch(p, query)) continue;
    const r = receipts.get(p.id);
    const mineRs = responses.get(p.id) || [];
    if (mine && !readState(p, r, mineRs).needsResponse) continue;
    const date = eventDate(p);
    if (!date) { lines.get(k).undated++; continue; }
    const day = dayNum(date);
    if (day < range.start || day > range.end) continue;
    lines.get(k).stations.push({ id: p.id, post: p, kind: k, date: date.slice(0, 10), day, state: stationState(p, r, today, mineRs) });
  }
  for (const line of lines.values()) {
    line.stations.sort((a, b) => a.day - b.day || String(a.post.created_at).localeCompare(String(b.post.created_at)));
    line.progress = lineProgress(line.stations);
  }
  return [...lines.values()];
}

// Progress follows recorded completion: the marker sits on the last completed station, whatever the clock says.
export function lineProgress(stations) {
  let last = -1;
  stations.forEach((s, i) => { if (s.state === 'completed') last = i; });
  const done = stations.filter(s => s.state === 'completed').length;
  // Only stations that ask for a confirmation count toward progress; plain notices have nothing to confirm.
  const total = stations.filter(s => s.state !== 'cancelled' && (s.state === 'completed' || needsOf(s.post || {}).length)).length;
  return { done, total, lastDone: last };
}

// Choose a label slot (above/below, two rows each) for every station on a line so labels do not overlap.
// positions: x pixel of each station. Returns an array of slot numbers, or -1 when no slot is free.
export function placeLabels(xs, labelW) {
  const slots = [[], [], [], []];     // above1, below1, above2, below2
  return xs.map(x => {
    for (let i = 0; i < slots.length; i++) {
      if (slots[i].every(px => Math.abs(px - x) >= labelW)) { slots[i].push(x); return i; }
    }
    return -1;
  });
}

// Group progress for a line: how far the whole group has got on its stations, from the server's totals
// (verified reports and current acknowledgments only). A station's share is its weakest request;
// the line shows the average. Returns null when nothing on the line asks for a response.
export function groupProgress(stations, progress) {
  const shares = [];
  for (const st of stations) {
    if (st.state === 'cancelled') continue;
    const g = progress?.[st.id], needs = needsOf(st.post);
    if (!g || !needs.length || !g.members) continue;
    const part = { ack: g.acknowledged, contribution: g.contributors, submission: g.submitted };
    shares.push(Math.min(...needs.map(n => Math.min(1, part[n] / g.members))));
  }
  if (!shares.length) return null;
  return { pct: Math.round(shares.reduce((a, b) => a + b, 0) / shares.length * 100), count: shares.length };
}
