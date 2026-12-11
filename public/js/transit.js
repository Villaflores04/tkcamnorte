// Transit map: the same announcements as the Corkboard, laid out on a calendar.
// One line per note color; stations sit on their date. Progress shows recorded completion only.
import { requireAuth, initShell, escapeHtml as esc, formatDate, bottomNav, getCommunityData, peekCommunityData, getToken, hydrateIcons, relativeTime, icon } from '/js/common.js';
import { todayKey } from '/js/dates.js';
import { attachZoomPan } from '/js/zoompan.js';
import { loadBoard, boardState, mineFor } from '/js/board-data.js';
import { panelHtml, bindPanel } from '/js/board-panel.js';
import { KINDS, KIND_ORDER, needStates } from '/js/board.js';
import { VIEWS, STATES, dayNum, dayKey, rangeFor, shiftAnchor, buildLines, placeLabels, groupProgress } from '/js/transit-logic.js';

const ZOOM_MIN = 0.4, ZOOM_MAX = 2;
const PAD_L = 70, PAD_R = 70, AXIS_H = 52, ROW_HEAD = 34, ROW_BODY = 170, TRACK_Y = ROW_BODY / 2;
const PX_PER_DAY = { week: 132, month: 64, year: 14 };
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

let initial = getToken() ? getCommunityData() : null;
const user = await requireAuth();
if (!user) throw new Error('auth');
initShell(user);
const $ = id => document.getElementById(id);
$('bottomNavHost').innerHTML = bottomNav('transit');

let posts = [], receipts = new Map(), loadFailed = false;
let range = 'month', anchor = todayKey(), kind = 'all', query = '', mine = false, mode = 'map';
let zoom = 1, userZoomed = false, canvasW = 800, lastLines = [];
try { const m = localStorage.getItem('tk-transit-mode'), r = localStorage.getItem('tk-transit-range'); if (m === 'list') mode = 'list'; if (VIEWS[r]) range = r; } catch { /* optional */ }
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const lineName = k => KINDS[k].line || 'General Line';
const short = d => formatDate(d);

// ---------- labels ----------
function rangeLabel(r) {
  const s = new Date(r.start * 86400000), e = new Date(r.end * 86400000);
  if (r.view === 'year') return String(s.getUTCFullYear());
  if (r.view === 'month') return `${MONTHS[s.getUTCMonth()]} ${s.getUTCFullYear()}`;
  const same = s.getUTCMonth() === e.getUTCMonth();
  return `${MONTHS[s.getUTCMonth()]} ${s.getUTCDate()} – ${same ? '' : MONTHS[e.getUTCMonth()] + ' '}${e.getUTCDate()}, ${e.getUTCFullYear()}`;
}
const glyph = state => ({ completed: '✓', overdue: '!', cancelled: '✕' }[state] || '');
const stateTag = s => `<span class="tr-tag s-${s}">${esc(STATES[s])}</span>`;

// ---------- map ----------
function compute() {
  const r = rangeFor(range, anchor), today = todayKey();
  const lines = buildLines(posts, receipts, { range: r, today, kind, query, mine, responses: boardState.mine });
  return { r, today, lines };
}
function renderChips(r, today) {
  // Counts ignore the kind filter so the chips always show what each line holds.
  const all = buildLines(posts, receipts, { range: r, today, query, mine, responses: boardState.mine });
  const total = all.reduce((n, l) => n + l.stations.length, 0);
  const chip = (k, label, n, dot) => `<button type="button" class="cb-chip" data-kind="${k}" aria-pressed="${kind === k}" style="--dot:${dot}"><i></i>${esc(label)} <b>${n}</b></button>`;
  $('trChips').innerHTML = chip('all', 'All lines', total, 'var(--muted)') + KIND_ORDER.map(k => chip(k, lineName(k), all.find(l => l.kind === k).stations.length, `var(--pin-${k})`)).join('');
  return all;
}
function axisHtml(r, today, ppd) {
  let html = '';
  for (let d = r.start; d <= r.end; d++) {
    const x = PAD_L + (d - r.start) * ppd, dt = new Date(d * 86400000), wd = (dt.getUTCDay() + 6) % 7, dom = dt.getUTCDate();
    if (r.view === 'year') {
      if (dom === 1) html += `<div class="tr-tick major" style="left:${x}px"><span>${MONTHS[dt.getUTCMonth()]}</span></div>`;
    } else {
      html += `<div class="tr-tick ${wd > 4 ? 'weekend' : ''} ${d === dayNum(today) ? 'is-today' : ''}" style="left:${x}px;width:${ppd}px"><span>${r.view === 'week' ? `${DOW[wd]} ${dom}` : dom}</span>${r.view === 'month' ? `<small>${DOW[wd][0]}</small>` : ''}</div>`;
    }
  }
  return html;
}
function lineHtml(line, r, ppd, rowTop, labelW) {
  const n = line.stations.length;
  const baseX = s => PAD_L + (s.day - r.start) * ppd + ppd / 2;
  // Stations on the same day fan out sideways so none hides another.
  const seen = new Map();
  const xs = line.stations.map(s => { const i = seen.get(s.day) || 0; seen.set(s.day, i + 1); return baseX(s) + i * 20; });
  const slots = placeLabels(xs, labelW);
  const done = line.progress.lastDone >= 0 ? xs[line.progress.lastDone] : null;
  const grp = groupProgress(line.stations, boardState.progress);
  const head = `<div class="tr-rowhead" data-top="${rowTop}"><span class="tr-pill" style="--c:var(--pin-${line.kind})">${esc(lineName(line.kind))}</span><span class="tr-count">${!n ? 'No stations in this range' : line.progress.total ? `You: ${line.progress.done} of ${line.progress.total} done${grp ? ` · Group: ${grp.pct}%` : ''}` : 'Nothing to confirm'}${line.undated ? ` · ${line.undated} undated` : ''}</span></div>`;
  const trackTop = rowTop + ROW_HEAD + TRACK_Y;
  const track = `<div class="tr-track" style="--c:var(--pin-${line.kind});top:${trackTop - 5}px;left:${PAD_L - 30}px;width:${canvasW - PAD_L - PAD_R + 60}px"></div>` +
    (done !== null ? `<div class="tr-track fill" style="--c:var(--pin-${line.kind});top:${trackTop - 5}px;left:${PAD_L - 30}px;width:${done - PAD_L + 30}px"></div><div class="tr-train" role="img" aria-label="${esc(lineName(line.kind))} progress: ${line.progress.done} of ${line.progress.total} done" style="--c:var(--pin-${line.kind});left:${done}px;top:${trackTop}px"></div>` : '');
  const stations = line.stations.map((s, i) => {
    const slot = slots[i], side = slot === 0 || slot === 2 ? 'above' : 'below', row = slot === 0 || slot === 1 ? 1 : 2;
    const label = slot < 0 ? '' : `<span class="tr-lab ${side} r${row}" style="width:${labelW}px"><b>${esc(s.post.title)}</b><small>${esc(short(s.date).replace(/, \d{4}$/, ''))}</small></span>`;
    return `<button type="button" class="tr-st s-${s.state}" data-id="${esc(s.id)}" style="--c:var(--pin-${line.kind});left:${xs[i]}px;top:${trackTop}px" aria-label="${esc(s.post.title)}, ${esc(short(s.date))}, ${esc(STATES[s.state])}"><span class="tr-dot">${glyph(s.state)}</span>${label}</button>`;
  }).join('');
  return { head, body: track + stations };
}
function renderMap(c) {
  const { r, today, lines } = c, ppd = PX_PER_DAY[r.view], labelW = clamp(ppd * 2.4, 96, 150);
  const vp = $('trViewport');
  const shown = lines.filter(l => kind === 'all' ? true : l.kind === kind);
  canvasW = Math.max(PAD_L + r.days * ppd + PAD_R, 0);
  const cv = $('trCanvas');
  const height = AXIS_H + shown.length * (ROW_HEAD + ROW_BODY) + 24;
  const todayN = dayNum(today), todayX = PAD_L + (todayN - r.start) * ppd + ppd / 2;
  const showToday = todayN >= r.start && todayN <= r.end;
  cv.style.width = `${canvasW}px`; cv.style.height = `${height}px`;
  const parts = shown.map((l, i) => lineHtml(l, r, ppd, AXIS_H + i * (ROW_HEAD + ROW_BODY), labelW));
  cv.innerHTML = `<div class="tr-axis">${axisHtml(r, today, ppd)}</div>` +
    (showToday ? `<div class="tr-today" style="left:${todayX}px;top:${AXIS_H - 8}px;height:${height - AXIS_H + 8}px"><span>Today</span></div>` : '') +
    parts.map(x => x.body).join('');
  $('trRails').innerHTML = `<div id="trRailsIn">${parts.map(x => x.head).join('')}</div>`;
  applyScale();
  if (!userZoomed) fit();
  if (showToday && !userZoomed && todayX * zoom > vp.clientWidth - 120) vp.scrollLeft = Math.max(0, todayX * zoom - vp.clientWidth * 0.35);
  placeRails();
}
function applyScale() {
  const cv = $('trCanvas');
  cv.style.transform = `scale(${zoom})`;
  $('trSizer').style.width = `${canvasW * zoom}px`;
  $('trSizer').style.height = `${cv.offsetHeight * zoom}px`;
  $('zoomLabel').textContent = `${Math.round(zoom * 100)}%`;
  placeRails();
}
// Line names stay pinned to the left edge while the map scrolls sideways; they follow vertical scroll and zoom.
function placeRails() {
  const inner = $('trRailsIn'); if (!inner) return;
  inner.style.transform = `translateY(${-$('trViewport').scrollTop}px)`;
  inner.querySelectorAll('.tr-rowhead').forEach(h => { h.style.top = `${Number(h.dataset.top) * zoom}px`; });
}
$('trViewport').addEventListener('scroll', placeRails, { passive: true });
// Fit never shrinks below a readable size; wider ranges scroll sideways instead.
function fit() { zoom = clamp($('trViewport').clientWidth / Math.max(canvasW, 1), range === 'year' ? 0.6 : 0.85, 1); userZoomed = false; applyScale(); }
function zoomAt(next, cx, cy) {
  const vp = $('trViewport'), before = zoom;
  const px = (vp.scrollLeft + cx) / before, py = (vp.scrollTop + cy) / before;
  zoom = clamp(Math.round(next * 1000) / 1000, ZOOM_MIN, ZOOM_MAX); userZoomed = true; applyScale();
  vp.scrollLeft = px * zoom - cx; vp.scrollTop = py * zoom - cy;
}
const centre = () => { const vp = $('trViewport'); return [vp.clientWidth / 2, vp.clientHeight / 2]; };
$('zoomIn').onclick = () => zoomAt(zoom + 0.1, ...centre());
$('zoomOut').onclick = () => zoomAt(zoom - 0.1, ...centre());
$('zoomLabel').onclick = () => { fit(); $('trViewport').scrollLeft = 0; };
attachZoomPan($('trViewport'), { getZoom: () => zoom, zoomAt, fit, ignore: '.tr-st, .cb-zoom' });
new ResizeObserver(() => { if (mode === 'map' && !userZoomed && canvasW > 1) fit(); }).observe($('trViewport'));

// ---------- list alternative ----------
function renderList(c) {
  const rows = c.lines.flatMap(l => l.stations).sort((a, b) => a.day - b.day || a.kind.localeCompare(b.kind));
  if (!rows.length) { $('trList').innerHTML = emptyHtml(); return; }
  let last = '';
  $('trList').innerHTML = rows.map(s => {
    const head = s.date !== last ? `<h2 class="tr-day">${esc(short(s.date))}${s.date === c.today ? ' <span class="tr-tag s-progress">Today</span>' : ''}</h2>` : '';
    last = s.date;
    return `${head}<button type="button" class="tr-item" data-id="${esc(s.id)}" style="--c:var(--pin-${s.kind})"><span class="tr-bar"></span><span class="tr-item-main"><b>${esc(s.post.title)}</b><small>${esc(lineName(s.kind))}${s.post.venue ? ` · ${esc(s.post.venue)}` : ''}</small></span>${stateTag(s.state)}</button>`;
  }).join('');
}
const emptyHtml = () => `<div class="cb-empty"><h2>${query || mine || kind !== 'all' ? 'No stations match' : 'No stations in this range'}</h2><p>${query || mine || kind !== 'all' ? 'Clear the search or filters to see every station.' : 'Notes with a date or deadline appear here. Try another week, month or year.'}</p></div>`;

// ---------- page ----------
function render() {
  const c = compute();
  $('trLabel').textContent = rangeLabel(c.r);
  document.querySelectorAll('[data-range]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.range === range)));
  $('viewMap').setAttribute('aria-pressed', String(mode === 'map')); $('viewList').setAttribute('aria-pressed', String(mode === 'list'));
  renderChips(c.r, c.today);
  lastLines = c.lines;
  const count = c.lines.reduce((n, l) => n + l.stations.length, 0), undated = c.lines.reduce((n, l) => n + l.undated, 0);
  $('trSummary').textContent = loadFailed ? 'Could not load the map.' : `${count} ${count === 1 ? 'station' : 'stations'} in ${rangeLabel(c.r)}${undated ? ` · ${undated} undated ${undated === 1 ? 'note' : 'notes'} not on the map` : ''}`;
  $('trViewport').parentElement.hidden = mode !== 'map'; $('trKey').hidden = mode !== 'map'; $('trList').hidden = mode !== 'list';
  if (loadFailed) { const err = `<div class="cb-empty"><h2>Could not load the map</h2><p>Check your connection and try again.</p><button class="btn" id="trRetry" type="button">Try again</button></div>`; $('trCanvas').innerHTML = err; $('trList').innerHTML = err; return; }
  if (mode === 'map') renderMap(c); else renderList(c);
}
$('trKey').innerHTML = ['upcoming', 'progress', 'completed', 'overdue', 'passed', 'cancelled'].map(s => `<span class="tr-keyitem"><span class="tr-st s-${s} key"><span class="tr-dot">${glyph(s)}</span></span>${esc(STATES[s])}</span>`).join('') + '<span class="tr-keyitem note">Progress only moves when a confirmation is recorded or a coordinator verifies a report.</span>';

document.querySelectorAll('[data-range]').forEach(b => b.onclick = () => { range = b.dataset.range; userZoomed = false; try { localStorage.setItem('tk-transit-range', range); } catch { /* optional */ } render(); });
const step = dir => { anchor = shiftAnchor(range, anchor, dir); userZoomed = false; render(); };
$('trPrev').onclick = () => step(-1); $('trNext').onclick = () => step(1);
$('trToday').onclick = () => { anchor = todayKey(); userZoomed = false; render(); };
$('trChips').addEventListener('click', e => { const b = e.target.closest('[data-kind]'); if (b) { kind = b.dataset.kind; userZoomed = false; render(); } });
$('trSearch').addEventListener('input', e => { query = e.target.value; render(); });
$('trMine').addEventListener('change', e => { mine = e.target.checked; render(); });
const setMode = m => { mode = m; try { localStorage.setItem('tk-transit-mode', m); } catch { /* optional */ } userZoomed = false; render(); };
$('viewMap').onclick = () => setMode('map'); $('viewList').onclick = () => setMode('list');
document.addEventListener('click', async e => { if (e.target.id === 'trRetry') await load(true); });
for (const host of [$('trCanvas'), $('trList')]) host.addEventListener('click', e => { const el = e.target.closest('[data-id]'); if (el) openSheet(el.dataset.id); });

// ---------- station sheet ----------
let lastFocus = null, openId = null;
bindPanel($('trSheetBody'), () => posts.find(x => x.id === openId), () => { render(); if (openId) openSheet(openId, true); });
function openSheet(id, keep = false) {
  const st = lastLines.flatMap(l => l.stations).find(s => s.id === id); if (!st) return;
  const p = st.post, meta = KINDS[st.kind];
  if (!keep) lastFocus = document.activeElement;
  openId = id;
  $('trSheetBody').innerHTML = `
    <span class="cb-d-kind" style="--paper:var(--paper-${st.kind});--pin:var(--pin-${st.kind})">${esc(lineName(st.kind))}</span>
    <h2 id="trSheetTitle" class="cb-d-title">${esc(p.title)}</h2>
    <div class="cb-d-meta"><span>${esc(meta.label)}</span><span>${esc(relativeTime(p.created_at))}</span></div>
    <p class="cb-d-state ${st.state === 'overdue' ? 'warn' : st.state === 'completed' ? 'good' : ''}">${esc(STATES[st.state])}${st.state === 'completed' ? ': everything asked of you is confirmed.' : st.state === 'overdue' ? ': something is still needed from you.' : st.state === 'progress' && p.board_status !== 'cancelled' && Object.values(needStates(p, receipts.get(p.id), mineFor(p.id))).includes('pending') ? ': waiting for a coordinator to review.' : ''}</p>
    <dl class="cb-d-facts">
      <div><dt>Station date</dt><dd>${esc(short(st.date))}</dd></div>
      ${p.call_time ? `<div><dt>Call time</dt><dd>${esc(p.call_time.slice(0, 5))} PHT</dd></div>` : ''}
      ${p.venue ? `<div><dt>Venue</dt><dd>${esc(p.venue)}</dd></div>` : ''}
      ${p.deadline_date && p.deadline_date !== st.date ? `<div><dt>Deadline</dt><dd>${esc(short(p.deadline_date))}</dd></div>` : ''}
    </dl>
    ${panelHtml(p, { userId: user.id, isAdmin: user.role === 'admin', receipt: receipts.get(p.id) })}
    <div class="cb-d-actions">
      <a class="btn" href="/corkboard.html?open=${encodeURIComponent(p.id)}">Open note</a>
      <a class="btn btn-ghost" href="/announcement.html?id=${encodeURIComponent(p.id)}">Open with comments</a>
    </div>`;
  $('cbSheet').hidden = false; document.body.style.overflow = 'hidden';
  $('cbSheet').querySelector('.cb-sheet-panel').focus();
}
function closeSheet() { openId = null; $('cbSheet').hidden = true; document.body.style.overflow = ''; lastFocus?.focus?.(); }
$('cbSheet').addEventListener('click', e => { if (e.target.closest('[data-close]')) closeSheet(); });
addEventListener('keydown', e => { if (e.key === 'Escape' && !$('cbSheet').hidden) closeSheet(); });

// ---------- loading ----------
function take(data) {
  posts = data.announcements || [];
  receipts = new Map((data.receipts || []).map(r => [r.announcement_id, r]));
  loadFailed = false;
}
async function load(force = false) {
  const boardLoad = loadBoard();
  const { ok, data } = force ? await getCommunityData({ force: true }) : await (initial || getCommunityData());
  initial = null;
  await boardLoad;
  if (!ok) { if (!posts.length) loadFailed = true; } else take(data);
  render();
}
hydrateIcons(document);
const cached = peekCommunityData();
if (cached) { take(cached); render(); }
await load();
