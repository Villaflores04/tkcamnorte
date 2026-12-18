// Masterlist editor: a full-page spreadsheet that works like Google Sheets.
// Formatting, merged cells, dropdown cells, formulas, several sheets, copy/paste, undo, zoom.
// Only the cells on screen are drawn, so large sheets stay fast.
import { requireAuth, apiJson, escapeHtml, showToast } from '/js/common.js';
import { chipTone, LIMITS, DEFAULTS, newState, fromLegacy, colLetter, cellRef, key, normalize, getCell, rawText, styleOf, mergeAt, expandToMerges, validationAt, usedExtent } from '/js/grid.js';
import * as G from '/js/grid.js';
import { makeEvaluator } from '/js/formula.js';
import { parseDelimited } from '/js/masterlist-data.js';
import { loadExcelJS, exportXlsx } from '/js/xlsx-io.js';

const fileId = new URLSearchParams(location.search).get('id');
if (!fileId) { location.replace('/masterlist.html'); throw new Error('no file'); }
const ENDPOINT = `/users/all?resource=masterlist&id=${encodeURIComponent(fileId)}`;
const MAX_PAYLOAD = 4_000_000;
const OVER = 6;

const user = await requireAuth('admin');
if (!user) throw new Error('auth');

const $ = id => document.getElementById(id);
const scroller = $('sheet'), inner = $('shInner'), popup = $('shPopup');

// ---------- state ----------
let st = newState(), saved = st, savedName = '', version = null, loaded = false;
let si = 0;                                   // the sheet being shown
const history = createHistory();
const picks = new Map();                      // remembered selection per sheet id
let anchor = { r: 0, c: 0 }, focus = { r: 0, c: 0 };
let editing = null;                           // { r, c, value }
let drag = false, lastPointer = 'mouse';
let finds = { q: '', hits: [], index: -1, for: null };
let clipboard = null;                         // what Copy last put on the clipboard, with formatting
let zoom = 1;
try { zoom = clampZoom(parseFloat(localStorage.getItem('tk-sheet-zoom')) || 1); } catch { zoom = 1; }

function createHistory(limit = 100) {
  const past = [], future = [];
  return {
    push(s) { past.push(s); if (past.length > limit) past.shift(); future.length = 0; },
    undo(cur) { if (!past.length) return null; future.push(cur); return past.pop(); },
    redo(cur) { if (!future.length) return null; past.push(cur); return future.pop(); },
    get canUndo() { return past.length > 0; }, get canRedo() { return future.length > 0; }, clear() { past.length = 0; future.length = 0; }
  };
}
const sheet = () => st.sheets[si];
let evFor = null, evCache = null;
const ev = () => { if (evFor !== st) { evCache = makeEvaluator(st); evFor = st; } return evCache; };
const shown = (r, c) => ev().display(si, r, c);
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
function clampZoom(v) { return Math.round(clamp(v, 0.5, 2) * 100) / 100; }

// ---------- sizes (zoom applied) ----------
const baseNum = () => (matchMedia('(max-width: 720px)').matches ? 44 : 52);
let NUM_W = 52, LETTER_H = 26;
let layoutFor = null, colX = [0], rowY = [0];
function layout() {
  const sh = sheet();
  const sig = [sh.colW, sh.rowH, sh.rows, sh.cols, zoom];
  if (layoutFor && sig.every((v, i) => v === layoutFor[i])) return;
  layoutFor = sig;
  colX = [0]; rowY = [0];
  for (let c = 0; c < sh.cols; c++) colX.push(colX[c] + Math.round((sh.colW[c] ?? DEFAULTS.colW) * zoom));
  for (let r = 0; r < sh.rows; r++) rowY.push(rowY[r] + Math.round((sh.rowH[r] ?? DEFAULTS.rowH) * zoom));
}
// Largest index whose start is <= v.
function indexAt(arr, v) { let lo = 0, hi = arr.length - 2; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (arr[mid] <= v) lo = mid; else hi = mid - 1; } return lo; }
function setSizes() {
  NUM_W = Math.round(baseNum() * Math.max(zoom, .8)); LETTER_H = Math.round(26 * Math.max(zoom, .8));
  const s = document.documentElement.style;
  s.setProperty('--sh-num', NUM_W + 'px'); s.setProperty('--sh-letter', LETTER_H + 'px'); s.setProperty('--z', zoom);
  $('shZoomLabel').textContent = Math.round(zoom * 100) + '%';
}
const rectOf = rg => {
  const [r1, c1, r2, c2] = rg;
  return { left: colX[c1], top: rowY[r1], width: colX[c2 + 1] - colX[c1], height: rowY[r2 + 1] - rowY[r1] };
};

// ---------- selection helpers ----------
const rangeSel = () => expandToMerges(sheet(), [anchor.r, anchor.c, focus.r, focus.c]);
const activeCell = () => { const m = mergeAt(sheet(), focus.r, focus.c); return m ? { r: m[0], c: m[1] } : { ...focus }; };
const lastRow = () => sheet().rows - 1, lastCol = () => sheet().cols - 1;
function step(r, c, dr, dc) {          // one cell in a direction, jumping over merged cells
  const m = mergeAt(sheet(), r, c);
  if (m) { if (dr > 0) r = m[2]; if (dr < 0) r = m[0]; if (dc > 0) c = m[3]; if (dc < 0) c = m[1]; }
  return { r: clamp(r + dr, 0, lastRow()), c: clamp(c + dc, 0, lastCol()) };
}

// ---------- status ----------
const nameDirty = () => $('mlName').value.trim() !== savedName;
const isDirty = () => st !== saved || nameDirty();
function currentStyle() { const a = activeCell(); return styleOf(st, getCell(sheet(), a.r, a.c)); }
function renderStatus() {
  const dirty = isDirty(), used = usedExtent(sheet());
  $('mlCount').textContent = loaded ? `${used.rows} ${used.rows === 1 ? 'row' : 'rows'} · ${used.cols} ${used.cols === 1 ? 'column' : 'columns'}` : 'Loading…';
  const badge = $('mlSaveState');
  badge.textContent = !loaded ? 'Loading…' : dirty ? 'Unsaved changes' : 'All changes saved';
  badge.classList.toggle('is-dirty', dirty);
  $('mlSave').disabled = !dirty; $('mlDiscard').disabled = !dirty;
  $('shUndo').disabled = !history.canUndo; $('shRedo').disabled = !history.canRedo;
  const rg = rangeSel(), cells = (rg[2] - rg[0] + 1) * (rg[3] - rg[1] + 1);
  $('shSelInfo').textContent = cells > 1 ? `${rg[2] - rg[0] + 1} × ${rg[3] - rg[1] + 1} selected` : '';
  const a = activeCell();
  $('shRef').textContent = cells > 1 ? `${cellRef(rg[0], rg[1])}:${cellRef(rg[2], rg[3])}` : cellRef(a.r, a.c);
  if (document.activeElement !== $('shFx')) $('shFx').value = rawText(sheet(), a.r, a.c);
  const s = currentStyle();
  for (const [id, on] of [['shBold', s.b], ['shItalic', s.i], ['shUnderline', s.u], ['shAlignL', !s.al], ['shAlignC', s.al === 'c'], ['shAlignR', s.al === 'r'], ['shBorders', s.bd], ['shWrap', s.wrap], ['shMerge', !!mergeAt(sheet(), a.r, a.c)]]) $(id).classList.toggle('is-on', !!on);
  $('shTextSwatch').style.setProperty('--sw', s.c || 'var(--ink)'); $('shFillSwatch').style.setProperty('--sw', s.bg || 'transparent');
}
function banner(message, withReload = false) {
  const el = $('mlBanner');
  el.hidden = !message;
  el.innerHTML = message ? `<span>${escapeHtml(message)}</span>${withReload ? ' <button class="btn btn-ghost" id="mlReload" type="button">Reload</button>' : ''}` : '';
  if (withReload) $('mlReload').onclick = () => load();
}

// ---------- drawing ----------
function contrast(bg) {
  const n = parseInt(bg.slice(1), 16), lum = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return lum > 0.58 ? '#111827' : '#ffffff';
}
function matchSet() {
  if (!finds.q) return null;
  if (finds.for !== st || finds.sheet !== si) { finds.hits = G.findMatches(sheet(), finds.q, shown); finds.for = st; finds.sheet = si; if (finds.index >= finds.hits.length) finds.index = finds.hits.length - 1; }
  return new Set(finds.hits.map(h => key(h.r, h.c)));
}
function cellHtml(sh, r, c, m, matches, current) {
  const cell = sh.cells[key(r, c)], s = cell?.s ? st.styles[cell.s] || {} : {};
  const rect = m ? rectOf(m) : { left: colX[c], top: rowY[r], width: colX[c + 1] - colX[c], height: rowY[r + 1] - rowY[r] };
  const list = validationAt(sh, r, c);
  const isEdit = editing && editing.r === r && editing.c === c;
  const text = isEdit ? '' : shown(r, c);
  const cls = ['sh-cell'];
  const style = [`left:${rect.left}px`, `top:${rect.top}px`, `width:${rect.width}px`, `height:${rect.height}px`];
  if (s.bg) { style.push(`background:${s.bg}`); if (!s.c) style.push(`color:${contrast(s.bg)}`); }
  if (s.c) style.push(`color:${s.c}`);
  if (s.b) style.push('font-weight:700'); if (s.i) style.push('font-style:italic'); if (s.u) style.push('text-decoration:underline');
  if (s.sz) style.push(`font-size:${(s.sz * 1.4 * zoom).toFixed(1)}px`);
  const val = cell ? ev().value(si, r, c) : '';
  const al = s.al || (typeof val === 'number' ? 'r' : '');
  if (al === 'c') cls.push('al-c'); else if (al === 'r') cls.push('al-r');
  if (s.va === 't') cls.push('va-t'); else if (s.va === 'b') cls.push('va-b');
  if (s.wrap) cls.push('wrap'); if (s.bd) cls.push('bd');
  if (list) cls.push('has-list');
  if (matches?.has(key(r, c))) { cls.push('is-match'); if (current && current.r === r && current.c === c) cls.push('is-current-match'); }
  if (isEdit) { cls.push('is-editing'); return `<div class="${cls.join(' ')}" style="${style.join(';')}" data-r="${r}" data-c="${c}" role="gridcell"><input id="shEditor" value="${escapeHtml(editing.value)}" maxlength="${LIMITS.cell * 2}" autocomplete="off" aria-label="Editing ${cellRef(r, c)}"></div>`; }
  const at = list && text ? list.list.indexOf(text) : -1;
  if (at >= 0) { const tone = chipTone(text, at); cls.push('has-chip'); style.push(`--chip:${tone.c}`, `--chipbg:${tone.bg}`); }
  return `<div class="${cls.join(' ')}" style="${style.join(';')}" data-r="${r}" data-c="${c}" role="gridcell"><span${at >= 0 ? ' class="sh-chip"' : ''}>${escapeHtml(text)}</span>${list ? '<b class="sh-caret" data-caret="1" aria-hidden="true">▾</b>' : ''}</div>`;
}
function render() {
  if (liveZoom) return;
  setSizes(); layout(); renderStatus();
  const sh = sheet(), W = colX[sh.cols], H = rowY[sh.rows];
  const viewH = scroller.clientHeight || 600, viewW = scroller.clientWidth || 800;
  const y = Math.max(0, scroller.scrollTop - LETTER_H), x = Math.max(0, scroller.scrollLeft - NUM_W);
  const r1 = clamp(indexAt(rowY, y) - OVER, 0, sh.rows - 1), r2 = clamp(indexAt(rowY, y + viewH) + OVER, 0, sh.rows - 1);
  const c1 = clamp(indexAt(colX, x) - 1, 0, sh.cols - 1), c2 = clamp(indexAt(colX, x + viewW) + 1, 0, sh.cols - 1);
  const rg = rangeSel(), matches = matchSet(), current = finds.hits[finds.index];

  let head = `<div class="sh-corner" aria-hidden="true"></div>`;
  for (let c = c1; c <= c2; c++) head += `<div class="sh-hd${c >= rg[1] && c <= rg[3] && rg[0] === 0 && rg[2] === lastRow() ? ' is-sel' : (c >= rg[1] && c <= rg[3] ? ' is-sel' : '')}" data-letter="${c}" style="left:${NUM_W + colX[c]}px;width:${colX[c + 1] - colX[c]}px;height:${LETTER_H}px">${colLetter(c)}<i class="sh-grip sh-grip-c" data-gc="${c}"></i></div>`;
  let gutter = '';
  for (let r = r1; r <= r2; r++) gutter += `<div class="sh-rn${r >= rg[0] && r <= rg[2] ? ' is-sel' : ''}" data-rownum="${r}" style="top:${rowY[r]}px;left:0;height:${rowY[r + 1] - rowY[r]}px;width:${NUM_W}px">${r + 1}<i class="sh-grip sh-grip-r" data-gr="${r}"></i></div>`;

  let cells = '';
  for (const m of sh.merges) {   // merged cells that touch the window, even when their corner is off screen
    if (m[2] < r1 || m[0] > r2 || m[3] < c1 || m[1] > c2) continue;
    cells += cellHtml(sh, m[0], m[1], m, matches, current);
  }
  for (let r = r1; r <= r2; r++) {
    for (let c = c1; c <= c2; c++) {
      if (mergeAt(sh, r, c)) continue;
      const cell = sh.cells[key(r, c)];
      const hasStyle = cell && (cell.s || cell.v || cell.f);
      const flagged = (matches && matches.has(key(r, c))) || validationAt(sh, r, c) || (editing && editing.r === r && editing.c === c);
      cells += (hasStyle || flagged) ? cellHtml(sh, r, c, null, matches, current) : emptyCell(r, c);
    }
  }
  // selection outline and (on touch screens) the handle for stretching it
  const a = activeCell(), am = mergeAt(sh, a.r, a.c), ar = rectOf(am || [a.r, a.c, a.r, a.c]), rr = rectOf(rg);
  const multi = rg[0] !== rg[2] || rg[1] !== rg[3];
  const overlays = `${multi && !(am && am[0] === rg[0] && am[1] === rg[1] && am[2] === rg[2] && am[3] === rg[3]) ? `<div class="sh-range" style="left:${rr.left}px;top:${rr.top}px;width:${rr.width}px;height:${rr.height}px"></div>` : ''}${editing ? '' : `<div class="sh-active" style="left:${ar.left}px;top:${ar.top}px;width:${ar.width}px;height:${ar.height}px"></div><div class="sh-handle" id="shHandle" style="left:${rr.left + rr.width}px;top:${rr.top + rr.height}px"></div>`}`;

  inner.style.width = `${NUM_W + W}px`;
  inner.innerHTML = `<div class="sh-head" style="width:${NUM_W + W}px">${head}</div><div class="sh-main" style="height:${H}px;width:${NUM_W + W}px"><div class="sh-gutter" style="height:${H}px">${gutter}</div><div class="sh-cells">${cells}${overlays}</div></div>`;
  const editor = $('shEditor');
  if (editor) { editor.focus({ preventScroll: true }); editor.setSelectionRange(editor.value.length, editor.value.length); }
  renderFind(); renderTabs();
}
function emptyCell(r, c) { return `<div class="sh-cell" data-r="${r}" data-c="${c}" role="gridcell" style="left:${colX[c]}px;top:${rowY[r]}px;width:${colX[c + 1] - colX[c]}px;height:${rowY[r + 1] - rowY[r]}px"></div>`; }
function renderFind() { $('shFindCount').textContent = !finds.q ? '' : finds.hits.length ? `${Math.max(finds.index, 0) + 1} of ${finds.hits.length}` : 'No matches'; }
function renderTabs() {
  const host = $('shTabs');
  const html = st.sheets.map((s, i) => `<button type="button" class="sh-tab${i === si ? ' is-active' : ''}" role="tab" aria-selected="${i === si}" data-tab="${i}"><span>${escapeHtml(s.name)}</span>${i === si ? '<b class="sh-tab-menu" data-tabmenu="1" aria-label="Sheet options" title="Sheet options">▾</b>' : ''}</button>`).join('');
  if (host.dataset.sig !== html) { host.innerHTML = html; host.dataset.sig = html; }
}

let frame = 0;
const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; render(); }); };
scroller.addEventListener('scroll', () => { if (!editing) schedule(); }, { passive: true });
new ResizeObserver(() => { if (!editing) schedule(); }).observe(scroller);

function ensureVisible(r, c) {
  const m = mergeAt(sheet(), r, c), rg = m || [r, c, r, c];
  const top = LETTER_H + rowY[rg[0]], bottom = LETTER_H + rowY[rg[2] + 1], left = NUM_W + colX[rg[1]], right = NUM_W + colX[rg[3] + 1];
  if (top < scroller.scrollTop + LETTER_H) scroller.scrollTop = top - LETTER_H; else if (bottom > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = bottom - scroller.clientHeight;
  if (left < scroller.scrollLeft + NUM_W) scroller.scrollLeft = left - NUM_W; else if (right > scroller.scrollLeft + scroller.clientWidth) scroller.scrollLeft = right - scroller.clientWidth;
}

// ---------- selecting ----------
function select(r, c, extend = false, reveal = true) {
  r = clamp(r, 0, lastRow()); c = clamp(c, 0, lastCol());
  focus = { r, c }; if (!extend) anchor = { r, c };
  if (reveal) ensureVisible(r, c);
  render();
}
function selectRange(r1, c1, r2, c2) { anchor = { r: r1, c: c1 }; focus = { r: r2, c: c2 }; render(); }
const refocus = () => scroller.focus({ preventScroll: true });

// ---------- changing ----------
function commit(next) {
  if (next === st) return false;
  history.push(st); st = next; closePopup(); render(); return true;
}
function undo() { const prev = history.undo(st); if (prev) { st = prev; si = Math.min(si, st.sheets.length - 1); fixSelection(); render(); } }
function redo() { const next = history.redo(st); if (next) { st = next; si = Math.min(si, st.sheets.length - 1); fixSelection(); render(); } }
function fixSelection() {
  anchor = { r: clamp(anchor.r, 0, lastRow()), c: clamp(anchor.c, 0, lastCol()) };
  focus = { r: clamp(focus.r, 0, lastRow()), c: clamp(focus.c, 0, lastCol()) };
}
const setCell = (r, c, text) => commit(G.setValue(st, si, r, c, text));

// ---------- editing a cell ----------
function startEdit(r, c, initial) {
  if (!loaded) return;
  const m = mergeAt(sheet(), r, c); if (m) { r = m[0]; c = m[1]; }
  if (editing && editing.r === r && editing.c === c) return;
  if (validationAt(sheet(), r, c) && initial === undefined) { focus = anchor = { r, c }; ensureVisible(r, c); render(); return openList(r, c); }
  if (validationAt(sheet(), r, c)) return;
  ensureVisible(r, c);
  focus = { r, c }; anchor = { r, c };
  editing = { r, c, value: initial ?? rawText(sheet(), r, c) };
  render();
}
function finishEdit(save = true) {
  if (!editing) return;
  const { r, c } = editing, input = $('shEditor');
  const value = input ? input.value : editing.value;
  editing = null;
  if (save) { if (!commit(G.setValue(st, si, r, c, value))) render(); } else render();
  refocus();
}
scroller.addEventListener('focusout', e => { if (editing && e.target.id === 'shEditor' && !scroller.contains(e.relatedTarget)) finishEdit(true); });
scroller.addEventListener('keydown', e => {
  if (e.target.id !== 'shEditor') return;
  if (e.key === 'Enter') { e.preventDefault(); const { r, c } = editing; finishEdit(true); const n = step(r, c, e.shiftKey ? -1 : 1, 0); select(n.r, n.c); }
  else if (e.key === 'Tab') { e.preventDefault(); const { r, c } = editing; finishEdit(true); const n = step(r, c, 0, e.shiftKey ? -1 : 1); select(n.r, n.c); }
  else if (e.key === 'Escape') { e.preventDefault(); finishEdit(false); }
});

// ---------- dropdown cells ----------
function openList(r, c) {
  const list = validationAt(sheet(), r, c); if (!list) return;
  const m = mergeAt(sheet(), r, c), rg = m || [r, c, r, c], el = scroller.querySelector(`.sh-cell[data-r="${rg[0]}"][data-c="${rg[1]}"]`);
  const box = el ? el.getBoundingClientRect() : scroller.getBoundingClientRect();
  const current = rawText(sheet(), r, c);
  showPopup(`${list.list.map((item, i) => { const tone = chipTone(item, i); return `<button type="button" class="sh-menu-item${item === current ? ' is-current' : ''}" data-pick="${escapeHtml(item)}">${item === current ? '✓ ' : ''}<span class="sh-chip sh-chip-menu" style="--chip:${tone.c};--chipbg:${tone.bg}">${escapeHtml(item)}</span></button>`; }).join('')}<div class="sh-menu-sep"></div><button type="button" class="sh-menu-item is-danger" data-pick="">Clear</button>`, box.left, box.bottom + 4, v => { if (v !== undefined) setCell(rg[0], rg[1], v); });
}

// ---------- popups ----------
let popupHandler = null;
function showPopup(html, x, y, onPick) {
  popup.innerHTML = html; popup.hidden = false; popupHandler = onPick;
  const w = popup.offsetWidth, h = popup.offsetHeight;
  popup.style.left = `${clamp(x, 8, innerWidth - w - 8)}px`; popup.style.top = `${y + h > innerHeight - 8 ? Math.max(8, y - h - 40) : y}px`;
}
function closePopup() { popup.hidden = true; popupHandler = null; }
popup.addEventListener('click', e => {
  const pick = e.target.closest('[data-pick]');
  if (!pick || !popupHandler) return;
  const handler = popupHandler; closePopup(); handler(pick.dataset.pick); refocus();
});
document.addEventListener('pointerdown', e => { if (!popup.hidden && !popup.contains(e.target) && !e.target.closest('[data-popup-owner]')) closePopup(); }, true);
const anchorBelow = el => { const b = el.getBoundingClientRect(); return [b.left, b.bottom + 4]; };
function menu(el, items, onPick) {
  el.dataset.popupOwner = '1';
  const [x, y] = anchorBelow(el);
  showPopup(items.map(i => i === '-' ? '<div class="sh-menu-sep"></div>' : `<button type="button" class="sh-menu-item${i.danger ? ' is-danger' : ''}" data-pick="${i.id}">${escapeHtml(i.label)}</button>`).join(''), x, y, onPick);
}
const PALETTE = (() => {
  const grays = ['#000000', '#434343', '#666666', '#999999', '#b7b7b7', '#cccccc', '#d9d9d9', '#efefef', '#f3f3f3', '#ffffff'];
  const hues = ['#980000', '#ff0000', '#ff9900', '#ffff00', '#00ff00', '#00ffff', '#4a86e8', '#0000ff', '#9900ff', '#ff00ff'];
  const mix = (hex, t) => { const n = parseInt(hex.slice(1), 16); const f = v => Math.round(t > 0 ? v + (255 - v) * t : v * (1 + t)); return `#${[n >> 16, (n >> 8) & 255, n & 255].map(v => f(v & 255).toString(16).padStart(2, '0')).join('')}`; };
  return [...grays, ...hues, ...[0.8, 0.6, 0.4].flatMap(t => hues.map(h => mix(h, t))), ...[-0.25, -0.5].map(t => hues.map(h => mix(h, t))).flat()];
})();
function colorMenu(el, field, label) {
  el.dataset.popupOwner = '1';
  const [x, y] = anchorBelow(el);
  showPopup(`<div class="sh-swatches">${PALETTE.map(h => `<button type="button" class="sh-swatch" style="background:${h}" data-pick="${h}" aria-label="${h}"></button>`).join('')}</div>
    <button type="button" class="sh-menu-item" data-pick="none">${label}</button>
    <label class="sh-custom">Custom <input type="color" id="shCustomColor" value="#1456c8" aria-label="Custom color"></label>`, x, y, v => { if (v !== undefined) formatSelection({ [field]: v === 'none' ? null : v }); });
  const input = $('shCustomColor');
  input.addEventListener('change', () => { const v = input.value; closePopup(); formatSelection({ [field]: v }); refocus(); });
}

// ---------- formatting ----------
function formatSelection(patch) { commit(G.applyStyle(st, si, rangeSel(), patch)); refocus(); }
const toggle = field => formatSelection({ [field]: currentStyle()[field] ? false : true });
$('shBold').onclick = () => toggle('b'); $('shItalic').onclick = () => toggle('i'); $('shUnderline').onclick = () => toggle('u');
$('shWrap').onclick = () => toggle('wrap'); $('shBorders').onclick = () => toggle('bd');
$('shAlignL').onclick = () => formatSelection({ al: null }); $('shAlignC').onclick = () => formatSelection({ al: 'c' }); $('shAlignR').onclick = () => formatSelection({ al: 'r' });
$('shTextColor').onclick = e => colorMenu(e.currentTarget, 'c', 'Automatic');
$('shFill').onclick = e => colorMenu(e.currentTarget, 'bg', 'No fill');
$('shMerge').onclick = () => {
  const a = activeCell(), rg = rangeSel();
  if (mergeAt(sheet(), a.r, a.c) && rg[0] === rg[2] && rg[1] === rg[3] || (mergeAt(sheet(), a.r, a.c) && mergeAt(sheet(), a.r, a.c).join() === rg.join())) commit(G.unmergeCells(st, si, rg));
  else commit(G.mergeCells(st, si, rg));
  refocus();
};

// ---------- rows, columns, sort ----------
$('shInsert').onclick = e => menu(e.currentTarget, [{ id: 'above', label: 'Row above' }, { id: 'below', label: 'Row below' }, '-', { id: 'left', label: 'Column left' }, { id: 'right', label: 'Column right' }], v => {
  const rg = rangeSel(), n = v === 'above' || v === 'below' ? rg[2] - rg[0] + 1 : rg[3] - rg[1] + 1;
  if (v === 'above') { commit(G.insertRows(st, si, rg[0], n)); select(rg[0], focus.c); }
  else if (v === 'below') { commit(G.insertRows(st, si, rg[2] + 1, n)); select(rg[2] + 1, focus.c); }
  else if (v === 'left') { commit(G.insertCols(st, si, rg[1], n)); select(focus.r, rg[1]); }
  else if (v === 'right') { commit(G.insertCols(st, si, rg[3] + 1, n)); select(focus.r, rg[3] + 1); }
});
$('shDelete').onclick = e => menu(e.currentTarget, [{ id: 'rows', label: 'Delete row(s)', danger: true }, { id: 'cols', label: 'Delete column(s)', danger: true }, '-', { id: 'content', label: 'Clear content' }, { id: 'format', label: 'Clear formatting' }], v => {
  const rg = rangeSel();
  if (v === 'rows') { commit(G.deleteRows(st, si, rg[0], rg[2])); fixSelection(); render(); showToast('Rows deleted. Undo brings them back.', 'success'); }
  else if (v === 'cols') { commit(G.deleteCols(st, si, rg[1], rg[3])); fixSelection(); render(); showToast('Columns deleted. Undo brings them back.', 'success'); }
  else if (v === 'content') commit(G.clearRange(st, si, rg));
  else if (v === 'format') commit(G.applyStyle(st, si, rg, { b: false, i: false, u: false, c: null, bg: null, al: null, va: null, sz: null, wrap: false, bd: false }));
});
$('shSort').onclick = e => menu(e.currentTarget, [{ id: 'asc', label: 'A → Z by this column' }, { id: 'desc', label: 'Z → A by this column' }], v => {
  let rg = rangeSel();
  if (rg[0] === rg[2] && rg[1] === rg[3]) { const used = usedExtent(sheet()); rg = [0, 0, Math.max(0, used.rows - 1), Math.max(0, used.cols - 1)]; }  // a single cell sorts the whole sheet
  const next = G.sortRange(st, si, rg, clamp(focus.c, rg[1], rg[3]), v);
  if (next === st) showToast('Cells that are merged in that range cannot be sorted. Select a block without merged cells.', 'info'); else commit(next);
});
$('shMoreRows').onclick = () => { if (!commit(G.addRows(st, si, 100))) showToast(`A sheet can have up to ${LIMITS.rows} rows.`, 'info'); };

// ---------- dropdown dialog ----------
const listDialog = $('shListDialog');
$('shDropdown').onclick = () => {
  const a = activeCell(), v = validationAt(sheet(), a.r, a.c);
  $('shListItems').value = v ? v.list.join('\n') : ''; $('shListRemove').hidden = !v;
  listDialog.showModal(); $('shListItems').focus();
};
$('shListSave').onclick = () => {
  const items = $('shListItems').value.split(/[\n,]+/).map(x => x.trim()).filter(Boolean);
  if (!items.length) { showToast('Add at least one choice, or press Remove dropdown.', 'info'); return; }
  listDialog.close(); commit(G.setValidation(st, si, rangeSel(), items)); refocus();
};
$('shListRemove').onclick = () => { listDialog.close(); commit(G.setValidation(st, si, rangeSel(), [])); refocus(); };
$('shListCancel').onclick = () => listDialog.close();

// ---------- tabs ----------
$('shAddSheet').onclick = () => { const n = st.sheets.length; if (commit(G.addSheet(st))) switchSheet(n); else showToast(`A file can have up to ${LIMITS.sheets} sheets.`, 'info'); };
function switchSheet(i) {
  if (editing) finishEdit(true);
  picks.set(sheet().id, { anchor, focus });
  si = clamp(i, 0, st.sheets.length - 1);
  const p = picks.get(sheet().id);
  anchor = p ? p.anchor : { r: 0, c: 0 }; focus = p ? p.focus : { r: 0, c: 0 };
  fixSelection(); finds.for = null; scroller.scrollTop = scroller.scrollLeft = 0; layoutFor = null; render(); refocus();
}
$('shTabs').addEventListener('click', e => {
  const menuBtn = e.target.closest('[data-tabmenu]'), tab = e.target.closest('[data-tab]');
  if (!tab) return;
  const i = +tab.dataset.tab;
  if (menuBtn && i === si) {
    menu(menuBtn, [{ id: 'rename', label: 'Rename' }, { id: 'copy', label: 'Duplicate' }, { id: 'left', label: 'Move left' }, { id: 'right', label: 'Move right' }, '-', { id: 'delete', label: 'Delete sheet', danger: true }], v => {
      if (v === 'rename') renameSheet();
      else if (v === 'copy') { if (commit(G.duplicateSheet(st, si))) switchSheet(si + 1); }
      else if (v === 'delete') { if (st.sheets.length < 2) return showToast('A file needs at least one sheet.', 'info'); if (confirm(`Delete the sheet “${sheet().name}”? Undo brings it back.`)) { commit(G.deleteSheet(st, si)); si = Math.min(si, st.sheets.length - 1); layoutFor = null; fixSelection(); render(); } }
      else moveSheet(v === 'left' ? -1 : 1);
    });
  } else if (i !== si) switchSheet(i);
});
$('shTabs').addEventListener('dblclick', e => { if (e.target.closest('[data-tab]')) renameSheet(); });
function renameSheet() {
  const name = prompt('Sheet name', sheet().name);
  if (name == null) return;
  const next = G.renameSheet(st, si, name);
  if (next === st && name.trim() !== sheet().name) showToast('Give the sheet a name that no other sheet uses.', 'error'); else commit(next);
}
function moveSheet(dir) {
  const to = si + dir; if (to < 0 || to >= st.sheets.length) return;
  const sheets = [...st.sheets]; [sheets[si], sheets[to]] = [sheets[to], sheets[si]];
  commit({ ...st, sheets }); si = to; render();
}

// ---------- mouse and touch ----------
scroller.addEventListener('pointerdown', e => { lastPointer = e.pointerType || 'mouse'; });
function startResize(e, axis, index) {
  e.preventDefault(); e.stopPropagation();
  const before = st, startPos = axis === 'col' ? e.clientX : e.clientY;
  const startSize = axis === 'col' ? (sheet().colW[index] ?? DEFAULTS.colW) : (sheet().rowH[index] ?? DEFAULTS.rowH);
  const move = ev2 => {
    const delta = ((axis === 'col' ? ev2.clientX : ev2.clientY) - startPos) / zoom;
    st = axis === 'col' ? G.setColWidth(before, si, index, startSize + delta) : G.setRowHeight(before, si, index, startSize + delta);
    schedule();
  };
  const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); if (st !== before) { history.push(before); render(); } };
  window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
}
scroller.addEventListener('pointerdown', e => {
  const gc = e.target.closest('[data-gc]'), gr = e.target.closest('[data-gr]');
  if (gc) startResize(e, 'col', +gc.dataset.gc); else if (gr) startResize(e, 'row', +gr.dataset.gr);
  const handle = e.target.closest('#shHandle');
  if (handle) {
    e.preventDefault();
    const move = ev2 => { const el = document.elementFromPoint(ev2.clientX, ev2.clientY)?.closest('[data-r]'); if (el && (+el.dataset.r !== focus.r || +el.dataset.c !== focus.c)) select(+el.dataset.r, +el.dataset.c, true, false); };
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', move); window.addEventListener('pointerup', up);
  }
});
scroller.addEventListener('mousedown', e => {
  if (e.button !== 0 || e.target.id === 'shEditor' || e.target.closest('[data-gc],[data-gr],#shHandle')) return;
  const cell = e.target.closest('[data-r]');
  if (editing && !(cell && +cell.dataset.r === editing.r && +cell.dataset.c === editing.c)) finishEdit(true);
  if (cell && lastPointer === 'mouse') {
    e.preventDefault();
    if (e.target.closest('[data-caret]')) { select(+cell.dataset.r, +cell.dataset.c, false, false); return openList(+cell.dataset.r, +cell.dataset.c); }
    if (e.detail === 2) { startEdit(+cell.dataset.r, +cell.dataset.c); return; }
    drag = true; select(+cell.dataset.r, +cell.dataset.c, e.shiftKey, false); refocus();
  }
});
scroller.addEventListener('mouseover', e => {
  if (!drag) return;
  const cell = e.target.closest('[data-r]');
  if (cell && (+cell.dataset.r !== focus.r || +cell.dataset.c !== focus.c)) select(+cell.dataset.r, +cell.dataset.c, true, false);
});
window.addEventListener('mouseup', () => { drag = false; });
scroller.addEventListener('click', e => {
  if (e.target.id === 'shEditor' || e.target.closest('[data-gc],[data-gr],#shHandle')) return;
  const letter = e.target.closest('[data-letter]'), num = e.target.closest('[data-rownum]'), cell = e.target.closest('[data-r]');
  if (letter) { const c = +letter.dataset.letter; selectRange(0, e.shiftKey ? anchor.c : c, lastRow(), c); refocus(); }
  else if (num) { const r = +num.dataset.rownum; selectRange(e.shiftKey ? anchor.r : r, 0, r, lastCol()); refocus(); }
  else if (cell && lastPointer !== 'mouse') {
    const r = +cell.dataset.r, c = +cell.dataset.c;
    if (e.target.closest('[data-caret]')) { select(r, c, false, false); return openList(r, c); }
    const rg = rangeSel(), single = rg[0] === rg[2] && rg[1] === rg[3], a = activeCell();
    const m = mergeAt(sheet(), r, c);
    if ((single || m) && a.r === (m ? m[0] : r) && a.c === (m ? m[1] : c)) { startEdit(r, c); return; }   // second tap opens the cell
    select(r, c, e.shiftKey, false); refocus();
  }
});
scroller.addEventListener('dblclick', e => {
  const cell = e.target.closest('[data-r]');
  if (cell && e.target.id !== 'shEditor' && !e.target.closest('[data-caret]')) startEdit(+cell.dataset.r, +cell.dataset.c);
});

// ---------- keyboard ----------
const PRINTABLE = e => e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
scroller.addEventListener('keydown', e => {
  if (editing || e.target.id === 'shEditor' || !loaded) return;
  const mod = e.ctrlKey || e.metaKey, extend = e.shiftKey;
  const go = (dr, dc) => { e.preventDefault(); const n = step(focus.r, focus.c, dr, dc); select(n.r, n.c, extend); };
  const page = Math.max(1, Math.floor(scroller.clientHeight / DEFAULTS.rowH / zoom) - 2);
  switch (e.key) {
    case 'ArrowDown': return mod ? (e.preventDefault(), select(usedExtent(sheet()).rows - 1 > focus.r ? usedExtent(sheet()).rows - 1 : lastRow(), focus.c, extend)) : go(1, 0);
    case 'ArrowUp': return mod ? (e.preventDefault(), select(0, focus.c, extend)) : go(-1, 0);
    case 'ArrowRight': return mod ? (e.preventDefault(), select(focus.r, lastCol(), extend)) : go(0, 1);
    case 'ArrowLeft': return mod ? (e.preventDefault(), select(focus.r, 0, extend)) : go(0, -1);
    case 'PageDown': e.preventDefault(); return select(focus.r + page, focus.c, extend);
    case 'PageUp': e.preventDefault(); return select(focus.r - page, focus.c, extend);
    case 'Home': e.preventDefault(); return select(mod ? 0 : focus.r, 0, extend);
    case 'End': e.preventDefault(); return select(mod ? lastRow() : focus.r, lastCol(), extend);
    case 'Tab': return go(0, e.shiftKey ? -1 : 1);
    case 'Enter': return e.shiftKey ? go(-1, 0) : (e.preventDefault(), startEdit(focus.r, focus.c));
    case 'F2': e.preventDefault(); return startEdit(focus.r, focus.c);
    case 'Delete': case 'Backspace': e.preventDefault(); return void commit(G.clearRange(st, si, rangeSel()));
    case 'Escape': return select(focus.r, focus.c);
  }
  if (mod && !e.altKey) {
    const k = e.key.toLowerCase();
    if (k === 'z') { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
    if (k === 'y') { e.preventDefault(); return redo(); }
    if (k === 'a') { e.preventDefault(); return selectRange(0, 0, lastRow(), lastCol()); }
    if (k === 'f') { e.preventDefault(); return $('shFind').focus(); }
    if (k === 'b') { e.preventDefault(); return toggle('b'); }
    if (k === 'i') { e.preventDefault(); return toggle('i'); }
    if (k === 'u') { e.preventDefault(); return toggle('u'); }
  }
  if (PRINTABLE(e)) { e.preventDefault(); startEdit(focus.r, focus.c, e.key); }
});
document.addEventListener('keydown', e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (isDirty()) save(); } });

// ---------- copy, cut, paste ----------
const copyText = () => G.rangeToTsv(sheet(), rangeSel(), (r, c) => shown(r, c));
function putOnClipboard(e) {
  const rg = rangeSel(), text = copyText();
  clipboard = { text, block: G.copyBlock(st, si, rg) };
  e.clipboardData.setData('text/plain', text);
}
scroller.addEventListener('copy', e => { if (editing) return; e.preventDefault(); putOnClipboard(e); });
scroller.addEventListener('cut', e => { if (editing) return; e.preventDefault(); putOnClipboard(e); commit(G.clearRange(st, si, rangeSel())); });
scroller.addEventListener('paste', e => {
  if (editing || !loaded) return;
  const text = e.clipboardData.getData('text/plain');
  if (!text) return;
  e.preventDefault();
  const a = activeCell();
  const clean = text.replace(/\r?\n$/, '');
  const result = clipboard && clipboard.text === clean ? G.pasteBlock(st, si, a.r, a.c, clipboard.block) : G.pasteText(st, si, a.r, a.c, parseDelimited(clean, '\t'));
  if (commit(result.state)) { const [r1, c1, r2, c2] = result.range; selectRange(r1, c1, Math.min(r2, lastRow()), Math.min(c2, lastCol())); }
});

// ---------- the cell bar ----------
let fxTarget = null;
$('shFx').addEventListener('focus', () => { fxTarget = activeCell(); });
const commitFx = () => { if (fxTarget) { const t = fxTarget; fxTarget = null; setCell(t.r, t.c, $('shFx').value); } };
$('shFx').addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); const t = fxTarget || activeCell(); commitFx(); const n = step(t.r, t.c, 1, 0); select(n.r, n.c); refocus(); }
  else if (e.key === 'Escape') { fxTarget = null; renderStatus(); refocus(); }
});
$('shFx').addEventListener('blur', commitFx);

// ---------- zoom ----------
function setZoom(value) {
  commitLiveZoom();
  const next = clampZoom(value); if (next === zoom) return;
  const fx = scroller.scrollLeft / zoom, fy = scroller.scrollTop / zoom;
  zoom = next;
  try { localStorage.setItem('tk-sheet-zoom', String(zoom)); } catch { /* optional */ }
  layoutFor = null; setSizes(); layout();
  scroller.scrollLeft = fx * zoom; scroller.scrollTop = fy * zoom;
  render();
}
// Pinch and Ctrl+wheel: while the gesture runs the sheet is only scaled with a transform (one cheap update per
// frame, no redraw of cells). The real redraw at the new zoom happens once, when the gesture ends.
let liveZoom = null, liveFrame = 0, liveTimer = 0;
const zoomSizer = (() => { const d = document.createElement('div'); d.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0;visibility:hidden;pointer-events:none'; scroller.appendChild(d); return d; })();
function previewZoom(value, fx, fy) {
  const next = clampZoom(value);
  if (!liveZoom) {
    if (editing) finishEdit(true);
    liveZoom = { z0: zoom, k: 1, value: zoom, w: inner.offsetWidth, h: inner.offsetHeight, fx, fy, next };
    inner.style.transformOrigin = '0 0'; inner.style.willChange = 'transform'; scroller.classList.add('is-zooming');
  }
  Object.assign(liveZoom, { next, fx, fy });
  clearTimeout(liveTimer); liveTimer = setTimeout(() => { if (!pinch) commitLiveZoom(); }, 600);   // safety net: never stay stuck in the preview
  if (!liveFrame) liveFrame = requestAnimationFrame(paintLiveZoom);
}
function paintLiveZoom() {
  liveFrame = 0; const L = liveZoom; if (!L) return;
  const k = L.next / L.z0, px = (scroller.scrollLeft + L.fx) / L.k, py = (scroller.scrollTop + L.fy) / L.k;
  inner.style.transform = `scale(${k})`;
  zoomSizer.style.width = `${L.w * k}px`; zoomSizer.style.height = `${L.h * k}px`;
  scroller.scrollLeft = px * k - L.fx; scroller.scrollTop = py * k - L.fy;
  L.k = k; L.value = L.next;
  // The letters row and numbers column are sticky, so a plain scale would push them away from the edges.
  // Move them back by the difference and keep their thickness unscaled.
  const s2 = inner.style;
  s2.setProperty('--zty', `${scroller.scrollTop / k - scroller.scrollTop}px`); s2.setProperty('--ztx', `${scroller.scrollLeft / k - scroller.scrollLeft}px`); s2.setProperty('--zik', String(1 / k));
  $('shZoomLabel').textContent = Math.round(L.value * 100) + '%';
}
function commitLiveZoom() {
  clearTimeout(liveTimer);
  const L = liveZoom; if (!L) return;
  if (liveFrame) { cancelAnimationFrame(liveFrame); liveFrame = 0; paintLiveZoom(); }
  const left = scroller.scrollLeft, top = scroller.scrollTop;
  liveZoom = null;
  inner.style.transform = ''; inner.style.willChange = ''; inner.style.transformOrigin = '';
  for (const v of ['--zty', '--ztx', '--zik']) inner.style.removeProperty(v);
  zoom = L.value;
  try { localStorage.setItem('tk-sheet-zoom', String(zoom)); } catch { /* optional */ }
  layoutFor = null; setSizes(); layout();
  const sh = sheet();
  zoomSizer.style.width = `${NUM_W + colX[sh.cols]}px`; zoomSizer.style.height = `${LETTER_H + rowY[sh.rows]}px`;   // keeps the scroll range while the cells are redrawn
  scroller.scrollLeft = left; scroller.scrollTop = top;
  render();
  zoomSizer.style.width = '0'; zoomSizer.style.height = '0';
  scroller.classList.remove('is-zooming');
}
$('shUndo').onclick = () => { undo(); refocus(); }; $('shRedo').onclick = () => { redo(); refocus(); };
$('shZoomIn').onclick = () => setZoom(zoom + 0.1); $('shZoomOut').onclick = () => setZoom(zoom - 0.1); $('shZoomLabel').onclick = () => setZoom(1);
scroller.addEventListener('wheel', e => {
  if (!(e.ctrlKey || e.metaKey)) return;
  e.preventDefault();
  const r = scroller.getBoundingClientRect(), base = liveZoom ? liveZoom.next : zoom;
  previewZoom(base * (e.deltaY < 0 ? 1.08 : 1 / 1.08), e.clientX - r.left, e.clientY - r.top);
  clearTimeout(liveTimer); liveTimer = setTimeout(commitLiveZoom, 160);
}, { passive: false });
document.addEventListener('keydown', e => {
  if (!(e.ctrlKey || e.metaKey) || e.target.id === 'mlName') return;
  if (e.key === '=' || e.key === '+') { e.preventDefault(); setZoom(zoom + 0.1); } else if (e.key === '-') { e.preventDefault(); setZoom(zoom - 0.1); } else if (e.key === '0') { e.preventDefault(); setZoom(1); }
});
// Two fingers: spread to zoom in, pinch to zoom out. The sheet is redrawn while zooming, which removes
// the cells the fingers started on, so the listeners sit on those very elements.
const gap = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
let pinch = null;
function endPinch() {
  if (!pinch) return;
  for (const el of pinch.targets) { el.removeEventListener('touchmove', onPinchMove); el.removeEventListener('touchend', onPinchEnd); el.removeEventListener('touchcancel', onPinchEnd); }
  pinch = null;
  commitLiveZoom();
}
function onPinchMove(e) {
  if (!pinch || e.touches.length < 2) return;
  e.preventDefault();
  const r = scroller.getBoundingClientRect(), t = e.touches;
  previewZoom(pinch.zoom * gap(t) / pinch.start, (t[0].clientX + t[1].clientX) / 2 - r.left, (t[0].clientY + t[1].clientY) / 2 - r.top);
}
function onPinchEnd(e) { if (e.touches.length < 2) endPinch(); }
scroller.addEventListener('touchstart', e => {
  if (e.touches.length !== 2) return;
  endPinch(); if (editing) finishEdit(true);
  const targets = [...new Set([e.touches[0].target, e.touches[1].target])];
  pinch = { start: gap(e.touches), zoom, targets };
  for (const el of targets) { el.addEventListener('touchmove', onPinchMove, { passive: false }); el.addEventListener('touchend', onPinchEnd); el.addEventListener('touchcancel', onPinchEnd); }
}, { passive: true });

// ---------- find ----------
function jumpToMatch(stepBy) {
  if (!finds.hits.length) return renderFind();
  finds.index = (finds.index + stepBy + finds.hits.length) % finds.hits.length;
  select(finds.hits[finds.index].r, finds.hits[finds.index].c);
}
$('shFind').addEventListener('input', e => {
  finds = { q: e.target.value, hits: [], index: -1, for: null }; matchSet();
  if (finds.hits.length) { finds.index = 0; select(finds.hits[0].r, finds.hits[0].c); } else render();
});
$('shFind').addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); jumpToMatch(e.shiftKey ? -1 : 1); }
  else if (e.key === 'Escape') { e.target.value = ''; finds = { q: '', hits: [], index: -1, for: null }; render(); refocus(); }
});

// ---------- download ----------
const baseName = () => ($('mlName').value || 'masterlist').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase() || 'masterlist';
function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function sheetCsv() {
  const used = usedExtent(sheet()), lines = [];
  for (let r = 0; r < used.rows; r++) { const row = []; for (let c = 0; c < used.cols; c++) { const t = shown(r, c); row.push(/[",\n]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t); } lines.push(row.join(',')); }
  return '﻿' + lines.join('\r\n');
}
$('mlExport').onclick = e => menu(e.currentTarget, [{ id: 'xlsx', label: 'Excel (.xlsx), opens in Google Sheets' }, { id: 'csv', label: 'This sheet as CSV' }], async v => {
  try {
    if (v === 'csv') return download(new Blob([sheetCsv()], { type: 'text/csv;charset=utf-8' }), `${baseName()}.csv`);
    showToast('Preparing the Excel file…', 'info');
    const buffer = await exportXlsx(await loadExcelJS(), st, ev());
    download(new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }), `${baseName()}.xlsx`);
  } catch (error) { showToast(error.message || 'Could not make the Excel file.', 'error'); }
});

// ---------- load / save ----------
async function load() {
  banner('');
  const { ok, data, error } = await apiJson(ENDPOINT);
  if (!ok) { loaded = false; banner(error || 'The masterlist could not be loaded.'); render(); return; }
  savedName = data.name || 'Untitled'; $('mlName').value = savedName; document.title = `${savedName} · TK Cam Norte`;
  st = data.workbook?.sheets?.length ? data.workbook : data.columns?.length ? fromLegacy(data) : newState();
  saved = st; version = data.version || null; loaded = true;
  history.clear(); editing = null; si = 0; picks.clear(); anchor = focus = { r: 0, c: 0 }; finds = { q: '', hits: [], index: -1, for: null };
  layoutFor = null; scroller.scrollTop = scroller.scrollLeft = 0;
  render(); refocus();
}
async function save() {
  if (editing) finishEdit(true);
  const payload = { name: $('mlName').value.trim() || savedName, workbook: st, baseVersion: version };
  if (JSON.stringify(payload).length > MAX_PAYLOAD) return showToast('This file is too large to save. Remove some cells or sheets.', 'error');
  const button = $('mlSave'); button.disabled = true; button.textContent = 'Saving…';
  const { ok, data, error, status } = await apiJson(ENDPOINT, { method: 'PUT', body: JSON.stringify(payload) });
  button.textContent = 'Save';
  if (!ok) { button.disabled = false; if (status === 409) banner(error, true); else showToast(error || 'Could not save. Please try again.', 'error'); return; }
  version = data.version; saved = st; savedName = payload.name; $('mlName').value = savedName; document.title = `${savedName} · TK Cam Norte`;
  banner(''); renderStatus(); showToast('Saved.', 'success');
}
$('mlSave').onclick = save;
$('mlDiscard').onclick = () => { if (confirm('Throw away your unsaved changes?')) load(); };
$('mlName').addEventListener('input', renderStatus);
window.addEventListener('beforeunload', e => { if (isDirty()) { e.preventDefault(); e.returnValue = ''; } });

setSizes();
await load();

// ---------- full screen ----------
// Hides the formula bar and footer so the sheet fills the screen. Keeps a slim header (Exit, file name, Save), the tools and the sheet tabs.
// Real full screen where the browser allows it; iPhone Safari does not, so the page fills the window instead.
const root = document.documentElement;
const isFull = () => root.classList.contains('sh-full');
function setFull(on) {
  if (on === isFull()) return;
  closePopup();
  root.classList.toggle('sh-full', on);
  $('shFull').setAttribute('aria-pressed', String(on)); $('shFull').classList.toggle('is-on', on); $('shFullLabel').textContent = on ? 'Exit' : 'Full screen';
  try {
    if (on && root.requestFullscreen && !document.fullscreenElement) root.requestFullscreen().catch(() => {});
    if (!on && document.fullscreenElement) document.exitFullscreen().catch(() => {});
  } catch { /* the in-page full screen still works */ }
  layoutFor = null; render();
  scroller.focus({ preventScroll: true });
}
$('shFull').onclick = () => setFull(!isFull());
$('shFullExit').onclick = () => setFull(false);
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && isFull()) setFull(false); });
// Escape leaves full screen, unless it is already closing a cell edit, a menu or a dialog.
document.addEventListener('keydown', e => {
  if (e.key !== 'Escape' || !isFull() || editing || !popup.hidden || document.querySelector('dialog[open]') || document.activeElement === $('shFind') || document.activeElement === $('shFx')) return;
  setFull(false);
}, true);
