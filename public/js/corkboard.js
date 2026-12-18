// Digital Corkboard: every announcement as a pinned note, color-coded by kind.
// The notes are the existing announcements (nothing is copied); reading and Got it! use the existing receipts.
import { requireAuth, initShell, apiJson, escapeHtml as esc, formatDate, bottomNav, getCommunityData, peekCommunityData, invalidateCommunityData, getToken, hydrateIcons, showToast, relativeTime, icon } from '/js/common.js';
import { todayKey, versionOf } from '/js/dates.js';
import { attachZoomPan } from '/js/zoompan.js';
import { KINDS, KIND_ORDER, PRIORITIES, kindOf, priorityOf, eventDate, cardStatus, readState, sortForBoard, matchesSearch, tiltOf } from '/js/board.js';

const NOTE_W = 250, GAP = 28, PAD = 40;
const ZOOM_MIN = 0.4, ZOOM_MAX = 2;
let initial = getToken() ? getCommunityData() : null;
const user = await requireAuth();
if (!user) throw new Error('auth');
initShell(user);
document.getElementById('bottomNavHost').innerHTML = bottomNav('corkboard');
const $ = id => document.getElementById(id);
const isAdmin = user.role === 'admin';
if (isAdmin) $('cbNew').hidden = false;

let posts = [], receipts = new Map(), tracking = false, loadFailed = false;
let kind = 'all', query = '', mine = false;
let view = 'board';
try { view = localStorage.getItem('tk-board-view') === 'list' ? 'list' : 'board'; } catch { /* optional */ }
let zoom = 1, userZoomed = false, openId = null, boardCols = 4, boardW = 1120;

const receiptOf = p => receipts.get(p.id);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// ---------- notes ----------
function dateRows(p) {
  const rows = [];
  if (p.starts_at) rows.push(`<span>${icon('clock')}<b class="cb-hand">${esc(p.ends_at && p.ends_at !== p.starts_at ? `${short(p.starts_at)} to ${short(p.ends_at)}` : short(p.starts_at))}</b>${p.call_time ? `<small>${esc(p.call_time.slice(0, 5))} PHT</small>` : ''}</span>`);
  if (p.deadline_date) rows.push(`<span>${icon('doc')}Due <b class="cb-hand">${esc(short(p.deadline_date))}</b></span>`);
  return rows.join('');
}
// How each note is fixed to the board: pins, washi tape or a paperclip. Stable per note, so it never shuffles on refresh.
const hashOf = id => [...String(id)].reduce((n, c) => (n * 31 + c.charCodeAt(0)) >>> 0, 7);
const fixOf = (k, id) => k === 'cream' ? 'clip' : k === 'yellow' ? 'tape' : (k === 'blue' || k === 'green') && hashOf(id) % 4 === 0 ? 'tape' : 'pin';
const short = d => formatDate(d).replace(/, (\d{4})$/, ', $1');
function noteHtml(p, { tilt = true } = {}) {
  const k = kindOf(p), meta = KINDS[k], status = cardStatus(p, receiptOf(p)), rs = readState(p, receiptOf(p));
  const prio = priorityOf(p), files = (p.attachments || []).length;
  const stamped = status.code === 'done' || status.code === 'overdue';
  const author = p.created_by_user?.full_name || 'Coordinator';
  const tags = [
    prio === 'high' ? '<span class="cb-tag p-high">High priority</span>' : prio === 'low' ? '<span class="cb-tag">Low priority</span>' : '',
    status.label && !stamped ? `<span class="cb-tag s-${status.code}">${esc(status.label)}</span>` : '',
    tracking && !rs.read ? '<span class="cb-tag new">New</span>' : '',
    tracking && rs.needsResponse ? '<span class="cb-tag">Got it! needed</span>' : '',
    files ? `<span class="cb-tag">${files} ${files === 1 ? 'file' : 'files'}</span>` : '',
    p.voice_url ? '<span class="cb-tag">Voice</span>' : ''
  ].join('');
  return `<button type="button" class="cb-note" data-id="${esc(p.id)}" data-kind="${k}" data-fix="${fixOf(k, p.id)}" style="${tilt ? `--tilt:${tiltOf(p.id)}deg` : ''}" aria-label="${esc(meta.label)}: ${esc(p.title)}">
    <i class="cb-pin" aria-hidden="true"></i>
    <span class="cb-kind">${esc(meta.short)}${p.is_pinned ? '<span class="cb-flag">Pinned</span>' : ''}</span>
    <span class="cb-title">${esc(p.title)}</span>
    <span class="cb-text">${esc(p.content)}</span>
    <span class="cb-dates">${dateRows(p)}</span>
    ${tags ? `<span class="cb-chiprow">${tags}</span>` : ''}
    ${stamped ? `<span class="cb-stamp s-${status.code}" aria-hidden="true">${esc(status.code === 'done' ? 'Done' : 'Overdue')}</span>` : ''}
    <span class="cb-foot"><span class="cb-av" aria-hidden="true">${esc(author.trim().split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase())}</span><span class="grow">${esc(author)}</span><span>${esc(formatDate(p.created_at).replace(/, \d{4}$/, ''))}</span>${k === 'green' ? `<i class="cb-box${status.code === 'done' ? ' on' : ''}" aria-hidden="true"></i>` : ''}</span>
  </button>`;
}

// ---------- filtering and drawing ----------
function visible() {
  return sortForBoard(posts.filter(p => (kind === 'all' || kindOf(p) === kind) && matchesSearch(p, query) && (!mine || (tracking && (!readState(p, receiptOf(p)).read || readState(p, receiptOf(p)).needsResponse)))));
}
function renderChips() {
  const counts = Object.fromEntries(KIND_ORDER.map(k => [k, 0]));
  for (const p of posts) counts[kindOf(p)]++;
  $('cbChips').innerHTML = [`<button type="button" class="cb-chip" data-kind="all" aria-pressed="${kind === 'all'}">All <b>${posts.length}</b></button>`,
    ...KIND_ORDER.map(k => `<button type="button" class="cb-chip" data-kind="${k}" style="--dot:var(--pin-${k})" aria-pressed="${kind === k}"><i></i>${esc(KINDS[k].label)} <b>${counts[k]}</b></button>`)].join('');
}
function emptyHtml() {
  if (loadFailed) return `<div class="cb-empty"><h3>The corkboard could not load</h3><p>Check your connection and try again.</p><button class="btn" type="button" id="cbRetry">Try again</button></div>`;
  if (!posts.length) return `<div class="cb-empty"><h3>A clean board</h3><p>Notes from your coordinators will be pinned here.</p>${isAdmin ? '<a class="btn" href="/admin.html">Pin the first note</a>' : ''}</div>`;
  return `<div class="cb-empty"><h3>No matching notes</h3><p>Try another color or search term.</p></div>`;
}
function render() {
  renderChips();
  queueMicrotask(sizeStage);
  const list = visible();
  $('cbSummary').textContent = loadFailed ? 'Could not load' : `${list.length} of ${posts.length} ${posts.length === 1 ? 'note' : 'notes'}${tracking ? `, ${posts.filter(p => !readState(p, receiptOf(p)).read).length} unread` : ''}`;
  const board = view === 'board';
  $('cbViewport').parentElement.hidden = !board;
  $('cbList').hidden = board;
  $('viewBoard').setAttribute('aria-pressed', board); $('viewList').setAttribute('aria-pressed', !board);
  if (board) { $('cbCanvas').innerHTML = list.length ? list.map(p => noteHtml(p)).join('') : emptyHtml(); applyScale(); }
  else $('cbList').innerHTML = list.length ? list.map(p => noteHtml(p, { tilt: false })).join('') : emptyHtml();
  hydrateIcons(document);
  if (openId) { const p = posts.find(x => x.id === openId); if (p) fillSheet(p); }
}

// ---------- zoom (buttons and fit; gestures arrive in the next phase) ----------
// How many columns of notes fit: four on a desktop, one on a small phone, so notes stay readable.
function pickColumns() {
  const width = $('cbViewport').clientWidth || innerWidth;
  const cols = clamp(Math.floor((width - 2 * PAD + GAP) / (NOTE_W + GAP + 20)), 1, 4);
  const changed = cols !== boardCols;
  boardCols = cols; boardW = cols * NOTE_W + (cols - 1) * GAP + 2 * PAD;
  return changed;
}
// Zoom is applied in two ways. A full apply (buttons, fit, re-render) measures the board and lays it out.
// A live apply (pinch, Ctrl+wheel) only changes the transform and the scroll size, once per frame, from a cached
// height, so a pinch never forces layout and stays smooth on slow phones.
let canvasH = 0, liveTarget = null, liveFrame = 0;
function paintZoom() {
  const canvas = $('cbCanvas'), sizer = $('cbSizer');
  canvas.style.transform = `scale(${zoom})`;
  sizer.style.width = `${boardW * zoom}px`;
  sizer.style.height = `${canvasH * zoom}px`;
  $('zoomLabel').textContent = `${Math.round(zoom * 100)}%`;
}
function applyScale() {
  const canvas = $('cbCanvas');
  canvas.style.width = `${boardW}px`;
  canvas.style.gridTemplateColumns = `repeat(${boardCols}, 1fr)`;
  canvasH = canvas.offsetHeight;
  paintZoom();
}
function fit() { const width = $('cbViewport').clientWidth; zoom = clamp(width / boardW, ZOOM_MIN, 1); userZoomed = false; applyScale(); }
function setZoomAt(next, cx, cy) {
  const vp = $('cbViewport'), before = zoom;
  const px = (vp.scrollLeft + cx) / before, py = (vp.scrollTop + cy) / before;
  zoom = clamp(Math.round(next * 1000) / 1000, ZOOM_MIN, ZOOM_MAX); userZoomed = true;
  if (canvasH) paintZoom(); else applyScale();
  vp.scrollLeft = px * zoom - cx; vp.scrollTop = py * zoom - cy;
}
function flushLive() { liveFrame = 0; if (!liveTarget) return; const t = liveTarget; liveTarget = null; setZoomAt(t.next, t.cx, t.cy); }
// Zoom while keeping the point under (cx, cy), in viewport coordinates, where it is. live = a gesture in progress.
function zoomAt(next, cx, cy, live) {
  if (!live) { liveTarget = null; setZoomAt(next, cx, cy); return; }
  liveTarget = { next, cx, cy };
  if (!liveFrame) liveFrame = requestAnimationFrame(flushLive);
}
// While a gesture runs the board gets its own compositor layer (class is-zooming), so it is scaled on the GPU
// instead of repainted every frame; it is repainted sharp once the gesture ends.
let zoomingTimer = 0;
function zooming(on) {
  const vp = $('cbViewport');
  clearTimeout(zoomingTimer);
  if (on) { vp.classList.add('is-zooming'); return; }
  zoomingTimer = setTimeout(() => { if (liveTarget) flushLive(); vp.classList.remove('is-zooming'); }, 160);
}
const centre = () => { const vp = $('cbViewport'); return [vp.clientWidth / 2, vp.clientHeight / 2]; };
$('zoomIn').onclick = () => zoomAt(zoom + 0.1, ...centre());
$('zoomOut').onclick = () => zoomAt(zoom - 0.1, ...centre());

const vpEl = $('cbViewport');
attachZoomPan(vpEl, { getZoom: () => zoom, zoomAt, fit, zooming, ignore: '.cb-note, .cb-zoom' });
$('zoomLabel').onclick = fit;
new ResizeObserver(() => { if (view !== 'board') return; if (pickColumns()) render(); if (!userZoomed) fit(); }).observe($('cbViewport'));

// ---------- board size and full screen ----------
// The board fills the screen below the page header (and above the phone navigation bar).
const root = document.documentElement;
const isFull = () => root.classList.contains('cb-full');
function sizeStage() {
  const vp = $('cbViewport');
  if (isFull()) { vp.style.height = ''; return; }
  const nav = document.querySelector('.mobile-bottom-nav');
  const reserve = (nav && getComputedStyle(nav).display !== 'none' ? nav.offsetHeight : 0) + 16;
  const top = vp.getBoundingClientRect().top + scrollY;
  vp.style.height = `${Math.max(280, Math.round(innerHeight - top - reserve))}px`;
}
function setFull(on) {
  if (on === isFull()) return;
  root.classList.toggle('cb-full', on);
  $('cbFull').setAttribute('aria-pressed', String(on)); $('cbFullLabel').textContent = on ? (matchMedia('(max-width:640px)').matches ? 'Exit' : 'Exit full screen') : 'Full screen';
  // Real full screen where the browser allows it (desktop, Android). iPhone Safari does not, so the page fills the window instead.
  try {
    if (on && root.requestFullscreen && !document.fullscreenElement) root.requestFullscreen().catch(() => {});
    if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  } catch { /* the in-page full screen still works */ }
  if (on) scrollTo(0, 0);
  sizeStage(); userZoomed = false; if (pickColumns()) render(); if (view === 'board') fit();
}
$('cbFull').onclick = () => setFull(!isFull());
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && isFull()) setFull(false); });
addEventListener('keydown', e => { if (e.key === 'Escape' && isFull() && $('cbSheet').hidden) setFull(false); });
addEventListener('resize', sizeStage);
addEventListener('orientationchange', () => setTimeout(sizeStage, 200));

// ---------- controls ----------
$('cbChips').addEventListener('click', e => { const b = e.target.closest('[data-kind]'); if (b) { kind = b.dataset.kind; render(); } });
$('cbSearch').addEventListener('input', e => { query = e.target.value; render(); });
$('cbMine').addEventListener('change', e => { mine = e.target.checked; render(); });
const setView = v => { view = v; try { localStorage.setItem('tk-board-view', v); } catch { /* optional */ } render(); if (v === 'board' && !userZoomed) fit(); };
$('viewBoard').onclick = () => setView('board'); $('viewList').onclick = () => setView('list');
document.addEventListener('click', e => { if (e.target.id === 'cbRetry') load(true); });
for (const host of [$('cbCanvas'), $('cbList')]) host.addEventListener('click', e => { const note = e.target.closest('.cb-note'); if (note) openSheet(note.dataset.id); });

// ---------- detail sheet ----------
let lastFocus = null;
function openSheet(id) {
  const p = posts.find(x => x.id === id); if (!p) return;
  lastFocus = document.activeElement; openId = id; fillSheet(p);
  const panel = $('cbSheet').querySelector('.cb-sheet-panel');
  panel.dataset.kind = kindOf(p); panel.dataset.fix = fixOf(kindOf(p), p.id);
  $('cbSheet').hidden = false; document.body.style.overflow = 'hidden';
  panel.focus();
}
function closeSheet() {
  openId = null; $('cbSheet').hidden = true; document.body.style.overflow = '';
  lastFocus?.focus?.();
}
$('cbSheet').addEventListener('click', e => { if (e.target.closest('[data-close]')) closeSheet(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && openId) closeSheet(); });

function fillSheet(p) {
  const k = kindOf(p), meta = KINDS[k], status = cardStatus(p, receiptOf(p)), rs = readState(p, receiptOf(p));
  const author = p.created_by_user?.full_name || 'Coordinator';
  const facts = [
    ['Published', formatDate(p.created_at)],
    p.starts_at ? [p.ends_at && p.ends_at !== p.starts_at ? 'Activity dates' : 'Activity date', p.ends_at && p.ends_at !== p.starts_at ? `${formatDate(p.starts_at)} to ${formatDate(p.ends_at)}` : formatDate(p.starts_at)] : null,
    p.call_time ? ['Call time', `${p.call_time.slice(0, 5)} PHT`] : null,
    p.venue ? ['Venue', p.venue] : null,
    p.deadline_date ? ['Deadline', formatDate(p.deadline_date)] : null,
    ['Priority', PRIORITIES[priorityOf(p)]],
    status.label ? ['Status', status.label] : null
  ].filter(Boolean);
  let state = '';
  if (tracking && p.requires_ack) state = rs.needsResponse ? `<p class="cb-d-state ${status.code === 'overdue' ? 'warn' : ''}">${status.code === 'overdue' ? 'Overdue: ' : ''}Your Got it! is needed on this note.</p>` : '<p class="cb-d-state good">You confirmed Got it! on this version.</p>';
  else if (tracking) state = rs.read ? '<p class="cb-d-state good">You have read this note.</p>' : '<p class="cb-d-state">You have not marked this note as read.</p>';
  const cover = p.cover_image_url;
  const files = p.attachments || [];
  $('cbSheetBody').innerHTML = `
    <header class="cb-d-paper">
    <span class="cb-d-kind" style="--paper:var(--paper-${k});--pin:var(--pin-${k})">${esc(meta.label)}${p.is_pinned ? ' · Pinned' : ''}</span>
    <h2 id="cbSheetTitle" class="cb-d-title">${esc(p.title)}</h2>
    <div class="cb-d-meta"><span>By ${esc(author)}</span><span>${esc(relativeTime(p.created_at))}</span>${p.updated_at && p.updated_at !== p.created_at ? '<span>Edited</span>' : ''}</div>
    </header>
    ${cover ? `<img class="cb-d-cover" src="${esc(cover)}" alt="" loading="lazy">` : ''}
    ${state}
    <div class="cb-d-body">${esc(p.content)}</div>
    <dl class="cb-d-facts">${facts.map(([a, b]) => `<div><dt>${esc(a)}</dt><dd>${esc(b)}</dd></div>`).join('')}</dl>
    ${files.length ? `<ul class="cb-d-files">${files.map(f => `<li><a href="${esc(f.file_url)}" target="_blank" rel="noopener">${icon('doc')}<span>${esc(f.file_name || 'Attachment')}</span></a></li>`).join('')}</ul>` : ''}
    <div class="cb-d-actions">
      ${tracking && !rs.read ? '<button class="btn btn-ghost" type="button" data-act="read">Mark as read</button>' : ''}
      ${tracking && p.requires_ack && rs.needsResponse ? '<button class="btn" type="button" data-act="acknowledge">Got it!</button>' : ''}
      <a class="btn ${tracking && p.requires_ack && rs.needsResponse ? 'btn-ghost' : ''}" href="/announcement.html?id=${encodeURIComponent(p.id)}">Open with comments</a>
      ${isAdmin ? `<a class="btn btn-ghost" href="/admin.html?edit=${encodeURIComponent(p.id)}">Edit</a>` : ''}
    </div>`;
}
$('cbSheetBody').addEventListener('click', async e => {
  const button = e.target.closest('[data-act]');
  if (!button) return;
  const p = posts.find(x => x.id === openId); if (!p) return;
  button.disabled = true;
  const { ok, error } = await apiJson('/announcements?resource=receipts', { method: 'POST', body: JSON.stringify({ announcementId: p.id, action: button.dataset.act, version: versionOf(p) }) });
  if (!ok) { button.disabled = false; return showToast(error || 'Could not save your response.', 'error'); }
  const old = receipts.get(p.id) || { announcement_id: p.id };
  const now = versionOf(p);
  receipts.set(p.id, { ...old, read_version: now, ...(button.dataset.act === 'acknowledge' ? { acknowledged_version: now } : {}) });
  invalidateCommunityData(); render();
  showToast(button.dataset.act === 'acknowledge' ? 'Got it! recorded.' : 'Marked as read.', 'success');
});

// ---------- loading ----------
function take(data) {
  posts = data.announcements || []; tracking = data.trackingAvailable !== false;
  receipts = new Map((data.receipts || []).map(r => [r.announcement_id, r]));
  loadFailed = false;
}
async function load(force = false) {
  const { ok, data } = force ? await getCommunityData({ force: true }) : await (initial || getCommunityData());
  initial = null;
  if (!ok) { if (!posts.length) loadFailed = true; } else take(data);
  render(); if (!userZoomed && view === 'board') fit();
}
const cached = peekCommunityData();
if (cached) { take(cached); render(); fit(); }
hydrateIcons(document);
pickColumns();
sizeStage();
await load();
// A link with ?open=<id> opens that note straight away.
{ const wanted = new URLSearchParams(location.search).get('open'); if (wanted && posts.some(x => x.id === wanted)) openSheet(wanted); }
