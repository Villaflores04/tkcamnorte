// Schedule rules: which activities are happening now, how a multi-day event draws across a month,
// and what to say about a date. Pure functions (no DOM) so they can be tested.
import { kindOf } from './board.js';

const DAY = 86400000;
export const dayNum = key => Math.floor(Date.UTC(+key.slice(0, 4), +key.slice(5, 7) - 1, +key.slice(8, 10)) / DAY);
export const dayKey = n => new Date(n * DAY).toISOString().slice(0, 10);
const d10 = v => (v ? String(v).slice(0, 10) : '');

// An activity runs from starts_at to ends_at (or just the one day). Posts with no start date are not activities.
export function spanOf(post) {
  const start = d10(post.starts_at);
  if (!start) return null;
  const end = d10(post.ends_at) >= start ? d10(post.ends_at) : start;
  return { start, end, days: dayNum(end) - dayNum(start) + 1 };
}
export const isActivityOn = (post, key) => { const s = spanOf(post); return Boolean(s && key >= s.start && key <= s.end); };
export const isDeadlineOn = (post, key) => d10(post.deadline_date) === key;

// "Day 3 of 7" for an activity on a given day; '' for a single-day event or a day outside it.
export function dayOfLabel(post, key) {
  const s = spanOf(post);
  if (!s || s.days < 2 || key < s.start || key > s.end) return '';
  return `Day ${dayNum(key) - dayNum(s.start) + 1} of ${s.days}`;
}

// Activities happening today, with how far along they are. Soonest to finish first.
export function happeningNow(posts, today) {
  return posts.flatMap(post => {
    const s = spanOf(post);
    if (!s || today < s.start || today > s.end) return [];
    const day = dayNum(today) - dayNum(s.start) + 1;
    return [{ post, kind: kindOf(post), start: s.start, end: s.end, day, days: s.days, left: s.days - day, progress: s.days > 1 ? Math.round(day / s.days * 100) : 100 }];
  }).sort((a, b) => a.end.localeCompare(b.end) || (a.post.call_time || '').localeCompare(b.post.call_time || ''));
}

// The nearest thing still ahead (an activity starting later, or a deadline), for when nothing is on today.
export function nextUp(posts, today) {
  const ahead = posts.flatMap(post => {
    const out = [], s = spanOf(post);
    if (s && s.start > today) out.push({ post, date: s.start, type: 'Activity' });
    if (d10(post.deadline_date) > today) out.push({ post, date: d10(post.deadline_date), type: 'Deadline' });
    return out;
  }).sort((a, b) => a.date.localeCompare(b.date) || (a.post.call_time || '').localeCompare(b.post.call_time || ''));
  if (!ahead.length) return null;
  const first = ahead[0];
  return { ...first, kind: kindOf(first.post), inDays: dayNum(first.date) - dayNum(today) };
}

// Lays multi-day and single-day activities across the weeks of a month as horizontal bands.
// Returns weeks: [{ cells:[key|null x7], bands:[{id, post, kind, col, span, lane, left, right}], hidden:[n per column] }]
// col is 1-based; left/right say the event continues from the previous / into the next week.
export function monthLayout(posts, year, month, maxLanes = 3) {
  const first = new Date(Date.UTC(year, month, 1)), lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const lead = first.getUTCDay();                       // Sunday first, like the existing grid
  const weeks = [];
  for (let w = 0; w < Math.ceil((lead + lastDay) / 7); w++) {
    const cells = Array.from({ length: 7 }, (_, c) => { const d = w * 7 + c - lead + 1; return d >= 1 && d <= lastDay ? `${year}-${String(month + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}` : null; });
    const real = cells.filter(Boolean), from = real[0], to = real[real.length - 1];
    const segs = [];
    for (const post of posts) {
      const s = spanOf(post); if (!s || s.end < from || s.start > to) continue;
      const a = s.start < from ? from : s.start, b = s.end > to ? to : s.end;
      segs.push({ id: post.id, post, kind: kindOf(post), col: cells.indexOf(a) + 1, span: dayNum(b) - dayNum(a) + 1, left: s.start < from, right: s.end > to, days: s.days, startKey: s.start });
    }
    // Longer events first so they keep a steady lane; then earlier starts.
    segs.sort((x, y) => y.days - x.days || x.startKey.localeCompare(y.startKey) || String(x.id).localeCompare(String(y.id)));
    const lanes = [], bands = [], hidden = Array(7).fill(0);
    for (const seg of segs) {
      let lane = lanes.findIndex(used => !used.some(([c0, c1]) => seg.col <= c1 && seg.col + seg.span - 1 >= c0));
      if (lane === -1) lane = lanes.length;
      (lanes[lane] ||= []).push([seg.col, seg.col + seg.span - 1]);
      if (lane < maxLanes) bands.push({ ...seg, lane });
      else for (let c = seg.col; c < seg.col + seg.span; c++) hidden[c - 1]++;
    }
    weeks.push({ cells, bands, hidden });
  }
  return weeks;
}

export const relativeDays = n => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`);
