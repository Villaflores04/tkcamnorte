// Corkboard rules shared by every board screen: card color, priority and status.
// Pure functions, so they can be tested without a page.
import { activityStatus, isCurrent, todayKey } from './dates.js';

export const KINDS = {
  red:    { id: 'red',    label: 'Deadline',     short: 'Deadline',     line: 'Red Line',    blurb: 'Documents, requirements, reports and due dates' },
  blue:   { id: 'blue',   label: 'Contribution', short: 'Contribution', line: 'Blue Line',   blurb: 'Collections and payment deadlines' },
  yellow: { id: 'yellow', label: 'Reminder',     short: 'Reminder',     line: 'Yellow Line', blurb: 'Meetings, activities and schedules' },
  green:  { id: 'green',  label: 'Sign-off',     short: 'Sign-off',     line: 'Green Line',  blurb: 'Attendance, acknowledgments and confirmations' },
  cream:  { id: 'cream',  label: 'Announcement', short: 'General',      line: null,          blurb: 'Community updates and general news' }
};
export const KIND_ORDER = ['red', 'blue', 'yellow', 'green', 'cream'];
export const PRIORITIES = { high: 'High', normal: 'Normal', low: 'Low' };

// A coordinator's choice wins. Otherwise the color follows the announcement's category and fields.
export function kindOf(post) {
  if (KINDS[post.board_kind]) return post.board_kind;
  if (post.category === 'deadline') return 'red';
  if (post.category === 'payment') return 'blue';
  if (post.requires_ack) return 'green';
  if (post.starts_at || post.ends_at || post.call_time || post.category === 'song_lineup' || post.category === 'project') return 'yellow';
  return 'cream';
}
export const priorityOf = post => (PRIORITIES[post.priority] ? post.priority : 'normal');

// The date a card is about: the deadline for deadlines and contributions, otherwise the activity date.
export function eventDate(post) {
  const kind = kindOf(post);
  if ((kind === 'red' || kind === 'blue') && post.deadline_date) return post.deadline_date;
  return post.starts_at || post.deadline_date || null;
}
export function dateLine(post) {
  const parts = [];
  if (post.starts_at) parts.push({ label: post.ends_at && post.ends_at !== post.starts_at ? 'Dates' : 'Date', value: post.starts_at, end: post.ends_at && post.ends_at !== post.starts_at ? post.ends_at : null });
  if (post.deadline_date) parts.push({ label: 'Deadline', value: post.deadline_date });
  return parts;
}

// What a note asks of a member. Contributions are expected on payment notes or when an amount is set;
// a blue note without either only accepts optional contributions.
export const takesContributions = post => post.board_kind === 'blue' || (!post.board_kind && post.category === 'payment') || post.amount_due != null;
export const expectsContribution = post => post.amount_due != null || post.category === 'payment';
export const needsOf = post => [post.requires_ack && 'ack', expectsContribution(post) && 'contribution', post.requires_submission && 'submission'].filter(Boolean);

// Where each need stands for one member. mine = that member's own contribution/submission reports for this note.
// Only a coordinator-verified report counts as met; a pending one is "pending".
export function needStates(post, receipt, mine = []) {
  const out = {};
  const verified = kind => mine.filter(r => r.kind === kind && r.status === 'verified');
  const pending = kind => mine.some(r => r.kind === kind && r.status === 'pending');
  for (const need of needsOf(post)) {
    if (need === 'ack') out.ack = isCurrent(receipt?.acknowledged_version, post) ? 'done' : 'missing';
    else if (need === 'contribution') {
      const paid = verified('contribution').reduce((n, r) => n + Number(r.amount || 0), 0);
      const met = post.amount_due != null ? paid >= Number(post.amount_due) : paid > 0;
      out.contribution = met ? 'done' : pending('contribution') ? 'pending' : 'missing';
    } else out.submission = verified('submission').length ? 'done' : pending('submission') ? 'pending' : 'missing';
  }
  return out;
}

// What the corkboard can honestly say today. "Done" only comes from a recorded response (an acknowledgment,
// or a report a coordinator verified); a passed date alone never means completed.
//   done      every request on the note is met
//   review    something was reported and is waiting for a coordinator
//   overdue   a response is required, the date has passed and nothing was recorded
//   ongoing   an activity happening now
//   upcoming  the date is still ahead
//   past      the date has passed (no recorded response is needed or known)
//   cancelled the coordinator cancelled it
//   ''        no date
export function cardStatus(post, receipt, today = todayKey(), mine = []) {
  if (post.board_status === 'cancelled') return { code: 'cancelled', label: 'Cancelled' };
  const states = Object.values(needStates(post, receipt, mine));
  if (states.length && states.every(v => v === 'done')) return { code: 'done', label: 'Done' };
  const date = eventDate(post);
  const last = post.ends_at || post.starts_at || post.deadline_date || null;
  const ended = last && last < today && (!post.deadline_date || post.deadline_date < today);
  const missing = states.includes('missing'), waiting = states.includes('pending');
  if (ended && missing) return { code: 'overdue', label: 'Overdue' };
  if (waiting && !missing) return { code: 'review', label: 'Waiting for review' };
  if (post.starts_at && activityStatus(post, today) === 'Ongoing') return { code: 'ongoing', label: 'In progress' };
  if (!date) return { code: '', label: '' };
  if (ended) return { code: 'past', label: 'Date passed' };
  return { code: 'upcoming', label: 'Upcoming' };
}
export function readState(post, receipt, mine = []) {
  const read = isCurrent(receipt?.read_version, post);
  const needsResponse = post.board_status !== 'cancelled' && Object.values(needStates(post, receipt, mine)).some(v => v === 'missing');
  return { read, needsResponse };
}

// Order on the board: pinned first, then notes with the nearest coming date, then everything else newest first.
export function sortForBoard(posts, today = todayKey()) {
  const rank = p => {
    if (p.is_pinned) return 0;
    const d = eventDate(p);
    if (d && d >= today) return 1;
    return d ? 3 : 2;
  };
  return [...posts].sort((a, b) => {
    const ra = rank(a), rb = rank(b);
    if (ra !== rb) return ra - rb;
    if (ra === 1) return eventDate(a).localeCompare(eventDate(b)) || b.created_at.localeCompare(a.created_at);
    if (ra === 3) return eventDate(b).localeCompare(eventDate(a));
    return b.created_at.localeCompare(a.created_at);
  });
}

export function matchesSearch(post, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return true;
  return [post.title, post.content, post.venue, post.created_by_user?.full_name].some(v => String(v || '').toLowerCase().includes(q));
}

// A stable tilt for each note, so the board looks hand-pinned but does not shuffle on every redraw.
export function tiltOf(id) {
  let h = 0;
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) | 0;
  return ((Math.abs(h) % 41) - 20) / 10;   // -2.0 to +2.0 degrees
}
