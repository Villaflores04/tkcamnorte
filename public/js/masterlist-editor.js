// Masterlist editor: a full-page, spreadsheet-style editor for one file.
// Click a cell and type, use the arrow keys, paste from Google Sheets, undo, sort, export, save.
// The sheet draws only the rows on screen, so thousands of rows stay fast.
import { requireAuth, apiJson, escapeHtml, showToast } from '/js/common.js';
import { loadXlsx } from '/js/xlsx-loader.js';
import { LIMITS, newId, parseDelimited, toCsv, toGrid } from '/js/masterlist-data.js';
import * as M from '/js/sheet-model.js';

const fileId = new URLSearchParams(location.search).get('id');
if (!fileId) { location.replace('/masterlist.html'); throw new Error('no file'); }
const ENDPOINT = `/users/all?resource=masterlist&id=${encodeURIComponent(fileId)}`;
const MAX_PAYLOAD = 4_000_000;
const OVERSCAN = 8;

const user = await requireAuth('admin');
if (!user) throw new Error('auth');

const $ = id => document.getElementById(id);
const scroller = $('sheet'), inner = $('shInner');
let ROW_H = 36, LETTER_H = 24, NUM_W = 52, COL_W = 164;
let zoom = 1;
try { zoom = clampZoom(parseFloat(localStorage.getItem('tk-sheet-zoom')) || 1); } catch { zoom = 1; }
function clampZoom(v) { return Math.round(Math.max(0.5, Math.min(2, v)) * 100) / 100; }
// Sizes are set here (base size x zoom) and used by both the drawing code and the stylesheet.
function readSizes() {
  const phone = matchMedia('(max-width: 720px)').matches;
  const base = phone ? { row: 40, col: 140, num: 44 } : { row: 36, col: 164, num: 52 };
  ROW_H = Math.round(base.row * zoom); COL_W = Math.round(base.col * zoom); NUM_W = Math.round(base.num * zoom); LETTER_H = Math.round(24 * Math.max(zoom, .75));
  const style = document.documentElement.style;
  style.setProperty('--sh-row', ROW_H + 'px'); style.setProperty('--sh-col', COL_W + 'px'); style.setProperty('--sh-num', NUM_W + 'px');
  style.setProperty('--sh-letter', LETTER_H + 'px'); style.setProperty('--z', zoom);
  const label = $('shZoomLabel'); if (label) label.textContent = Math.round(zoom * 100) + '%';
}
function setZoom(value) {
  const next = clampZoom(value);
  if (next === zoom) return;
  // keep the top-left of what you are looking at in place
  const cx = scroller.scrollLeft / COL_W, cy = scroller.scrollTop / ROW_H;
  zoom = next;
  try { localStorage.setItem('tk-sheet-zoom', String(zoom)); } catch { /* optional */ }
  readSizes();
  scroller.scrollLeft = cx * COL_W;
  scroller.scrollTop = cy * ROW_H;
  render();
}
readSizes();

let st = { columns: [], rows: [] };          // the sheet being edited (never changed in place)
let saved = st, savedName = '', version = null, loaded = false;
const history = M.createHistory();
let anchor = { r: 1, c: 0 }, focus = { r: 1, c: 0 };
let editing = null;                           // { r, c } while a cell is open for typing
let drag = false, lastPointer = 'mouse';
let findQuery = '', findHits = [], findIndex = -1, findFor = null;

const range = () => M.normalize({ r1: anchor.r, c1: anchor.c, r2: focus.r, c2: focus.c });
const maxRow = () => st.rows.length;
const maxCol = () => st.columns.length - 1;
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// ---------- status ----------
const nameDirty = () => $('mlName').value.trim() !== savedName;
const isDirty = () => st !== saved || nameDirty();
function renderStatus() {
  const dirty = isDirty();
  const people = st.rows.length;
  $('mlCount').textContent = loaded ? `${people} ${people === 1 ? 'row' : 'rows'} · ${st.columns.length} ${st.columns.length === 1 ? 'column' : 'columns'}` : 'Loading…';
  const state = $('mlSaveState');
  state.textContent = !loaded ? 'Loading…' : dirty ? 'Unsaved changes' : 'All changes saved';
  state.classList.toggle('is-dirty', dirty);
  $('mlSave').disabled = !dirty; $('mlDiscard').disabled = !dirty;
  $('shUndo').disabled = !history.canUndo; $('shRedo').disabled = !history.canRedo;
  const r = range();
  const rows = Math.min(r.r2, maxRow()) - Math.max(r.r1, 0) + 1, cols = r.c2 - r.c1 + 1;
  $('shSelInfo').textContent = rows * cols > 1 ? `${rows} × ${cols} selected` : '';
  $('shRef').textContent = M.cellRef(focus.r, focus.c);
  if (document.activeElement !== $('shFx')) $('shFx').value = M.cellText(st, focus.r, focus.c);
  const none = !loaded || !st.columns.length;
  for (const id of ['mlExportCsv', 'mlExportXlsx']) $(id).disabled = none;
}
function banner(message, withReload = false) {
  const el = $('mlBanner');
  el.hidden = !message;
  el.innerHTML = message ? `<span>${escapeHtml(message)}</span>${withReload ? ' <button class="btn btn-ghost" id="mlReload" type="button">Reload</button>' : ''}` : '';
  if (withReload) $('mlReload').onclick = () => load();
}

// ---------- drawing ----------
function matchSet() {
  if (!findQuery) return null;
  if (findFor !== st) { findHits = M.findMatches(st, findQuery); findFor = st; if (findIndex >= findHits.length) findIndex = findHits.length - 1; }
  return new Set(findHits.map(h => `${h.r},${h.c}`));
}
function cellHtml(r, c, ctx) {
  const rg = ctx.range, active = r === focus.r && c === focus.c;
  const cls = ['sh-cell'];
  if (r >= rg.r1 && r <= rg.r2 && c >= rg.c1 && c <= rg.c2 && (rg.r1 !== rg.r2 || rg.c1 !== rg.c2)) cls.push('in-range');
  if (ctx.matches?.has(`${r},${c}`)) { cls.push('is-match'); if (findHits[findIndex]?.r === r && findHits[findIndex]?.c === c) cls.push('is-current-match'); }
  if (active) cls.push('is-active');
  if (editing && editing.r === r && editing.c === c) return `<div class="${cls.join(' ')} is-editing" data-r="${r}" data-c="${c}" role="gridcell"><input id="shEditor" value="${escapeHtml(editing.value)}" maxlength="${LIMITS.cell}" autocomplete="off" aria-label="Editing ${M.cellRef(r, c)}"></div>`;
  return `<div class="${cls.join(' ')}" data-r="${r}" data-c="${c}" role="gridcell" aria-selected="${active}">${escapeHtml(M.cellText(st, r, c))}</div>`;
}
function render() {
  readSizes();
  renderStatus();
  const cols = st.columns.length;
  const width = NUM_W + cols * COL_W;
  const ctx = { range: range(), matches: matchSet() };
  const rg = ctx.range;

  const letters = `<div class="sh-rowline sh-letters"><div class="sh-cell sh-num" aria-hidden="true" style="height:${LETTER_H}px"></div>${st.columns.map((_, c) => `<div class="sh-cell${c >= rg.c1 && c <= rg.c2 && rg.r1 === 0 && rg.r2 === maxRow() ? ' is-col' : ''}" data-letter="${c}" style="height:${LETTER_H}px">${M.colLetter(c)}</div>`).join('')}</div>`;
  const names = `<div class="sh-rowline sh-names"><div class="sh-cell sh-num" data-rownum="0">1</div>${st.columns.map((_, c) => cellHtml(0, c, ctx)).join('')}</div>`;

  const viewH = scroller.clientHeight || 600;
  const bodyTop = scroller.scrollTop - (LETTER_H + ROW_H);
  const first = clamp(Math.floor(bodyTop / ROW_H) + 1 - OVERSCAN, 1, Math.max(1, maxRow()));
  const last = clamp(Math.ceil((bodyTop + viewH) / ROW_H) + 1 + OVERSCAN, 0, maxRow());
  let rows = '';
  for (let r = first; r <= last; r++) {
    const selectedRow = r >= rg.r1 && r <= rg.r2 && rg.c1 === 0 && rg.c2 === maxCol() && (rg.c1 !== rg.c2 || cols === 1);
    rows += `<div class="sh-row" style="top:${(r - 1) * ROW_H}px;width:${width}px"><div class="sh-cell sh-num${selectedRow ? ' is-row' : ''}" data-rownum="${r}">${r + 1}</div>${st.columns.map((_, c) => cellHtml(r, c, ctx)).join('')}</div>`;
  }
  inner.style.width = `${width}px`;
  inner.innerHTML = `<div class="sh-head" style="width:${width}px">${letters}${names}</div><div class="sh-body" style="height:${maxRow() * ROW_H}px;width:${width}px">${rows}</div>`;
  const editor = $('shEditor');
  if (editor) { editor.focus({ preventScroll: true }); editor.setSelectionRange(editor.value.length, editor.value.length); }
  renderFind();
}
function renderFind() {
  $('shFindCount').textContent = !findQuery ? '' : findHits.length ? `${Math.max(findIndex, 0) + 1} of ${findHits.length}` : 'No matches';
}

let frame = 0;
const schedule = () => { if (!frame) frame = requestAnimationFrame(() => { frame = 0; render(); }); };
scroller.addEventListener('scroll', () => { if (!editing) schedule(); }, { passive: true });
new ResizeObserver(() => { if (!editing) schedule(); }).observe(scroller);

function ensureVisible(r, c) {
  const headH = LETTER_H + ROW_H;
  const top = headH + (r - 1) * ROW_H, bottom = top + ROW_H;
  if (r >= 1) {
    if (top < scroller.scrollTop + headH) scroller.scrollTop = top - headH;
    else if (bottom > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = bottom - scroller.clientHeight;
  }
  const left = NUM_W + c * COL_W, right = left + COL_W;
  if (left < scroller.scrollLeft + NUM_W) scroller.scrollLeft = left - NUM_W;
  else if (right > scroller.scrollLeft + scroller.clientWidth) scroller.scrollLeft = right - scroller.clientWidth;
}

// ---------- selection ----------
function select(r, c, extend = false, reveal = true) {
  r = clamp(r, 0, maxRow()); c = clamp(c, 0, Math.max(0, maxCol()));
  focus = { r, c };
  if (!extend) anchor = { r, c };
  if (reveal) ensureVisible(r, c);
  render();
}
function selectRange(r1, c1, r2, c2) { anchor = { r: r1, c: c1 }; focus = { r: r2, c: c2 }; render(); }

// ---------- changing the sheet ----------
function commit(next) {
  if (next === st) return false;
  history.push(st); st = next; render();
  return true;
}
function undo() { const prev = history.undo(st); if (prev) { st = prev; fixSelection(); render(); } }
function redo() { const next = history.redo(st); if (next) { st = next; fixSelection(); render(); } }
function fixSelection() {
  anchor = { r: clamp(anchor.r, 0, maxRow()), c: clamp(anchor.c, 0, maxCol()) };
  focus = { r: clamp(focus.r, 0, maxRow()), c: clamp(focus.c, 0, maxCol()) };
}

// ---------- editing a cell ----------
function startEdit(r, c, initial) {
  if (!loaded || !st.columns[c] || (editing && editing.r === r && editing.c === c)) return;
  ensureVisible(r, c);
  focus = { r, c }; anchor = { r, c };
  editing = { r, c, value: initial ?? M.cellText(st, r, c), original: M.cellText(st, r, c) };
  render();
}
function finishEdit(save = true) {
  if (!editing) return;
  const { r, c } = editing, input = $('shEditor');
  const value = input ? input.value : editing.value;
  editing = null;
  if (save) commit(M.setCell(st, r, c, value)); else render();
  scroller.focus({ preventScroll: true });
}
scroller.addEventListener('focusout', e => { if (editing && e.target.id === 'shEditor' && !scroller.contains(e.relatedTarget)) finishEdit(true); });
scroller.addEventListener('keydown', e => {
  if (e.target.id !== 'shEditor') return;
  if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); finishEdit(true); select(focus.r + (e.shiftKey ? -1 : 1), focus.c); }
  else if (e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); finishEdit(true); select(focus.r, focus.c + (e.shiftKey ? -1 : 1)); }
  else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finishEdit(false); }
  else e.stopPropagation();
});

// ---------- mouse and touch ----------
scroller.addEventListener('pointerdown', e => { lastPointer = e.pointerType || 'mouse'; });
scroller.addEventListener('mousedown', e => {
  if (e.button !== 0 || e.target.id === 'shEditor') return;
  const cell = e.target.closest('[data-r]');
  if (editing && !(cell && +cell.dataset.r === editing.r && +cell.dataset.c === editing.c)) finishEdit(true);
  if (cell && lastPointer === 'mouse') {
    e.preventDefault();
    if (e.detail === 2) { startEdit(+cell.dataset.r, +cell.dataset.c); return; }   // double click opens the cell
    drag = true;
    select(+cell.dataset.r, +cell.dataset.c, e.shiftKey, false);
    scroller.focus({ preventScroll: true });
  }
});
scroller.addEventListener('mouseover', e => {
  if (!drag) return;
  const cell = e.target.closest('[data-r]');
  if (cell && (+cell.dataset.r !== focus.r || +cell.dataset.c !== focus.c)) select(+cell.dataset.r, +cell.dataset.c, true, false);
});
window.addEventListener('mouseup', () => { drag = false; });
scroller.addEventListener('click', e => {
  if (e.target.id === 'shEditor') return;
  const letter = e.target.closest('[data-letter]'), num = e.target.closest('[data-rownum]'), cell = e.target.closest('[data-r]');
  if (letter) { const c = +letter.dataset.letter; selectRange(0, e.shiftKey ? anchor.c : c, maxRow(), c); scroller.focus({ preventScroll: true }); }
  else if (num) { const r = +num.dataset.rownum; selectRange(e.shiftKey ? anchor.r : r, 0, r, maxCol()); scroller.focus({ preventScroll: true }); }
  else if (cell && lastPointer !== 'mouse') {
    const r = +cell.dataset.r, c = +cell.dataset.c;
    const single = range().r1 === range().r2 && range().c1 === range().c2;
    if (single && focus.r === r && focus.c === c) { startEdit(r, c); return; }   // second tap on the selected cell opens it
    select(r, c, e.shiftKey, false);
    scroller.focus({ preventScroll: true });
  }
});
scroller.addEventListener('dblclick', e => {
  const cell = e.target.closest('[data-r]');
  if (cell && e.target.id !== 'shEditor') startEdit(+cell.dataset.r, +cell.dataset.c);
});

// ---------- keyboard ----------
const PRINTABLE = e => e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
scroller.addEventListener('keydown', e => {
  if (editing || e.target.id === 'shEditor' || !loaded || !st.columns.length) return;
  const mod = e.ctrlKey || e.metaKey;
  const move = (dr, dc) => { e.preventDefault(); select(focus.r + dr, focus.c + dc, e.shiftKey); };
  const page = Math.max(1, Math.floor(scroller.clientHeight / ROW_H) - 2);
  switch (e.key) {
    case 'ArrowDown': return mod ? (e.preventDefault(), select(maxRow(), focus.c, e.shiftKey)) : move(1, 0);
    case 'ArrowUp': return mod ? (e.preventDefault(), select(0, focus.c, e.shiftKey)) : move(-1, 0);
    case 'ArrowRight': return mod ? (e.preventDefault(), select(focus.r, maxCol(), e.shiftKey)) : move(0, 1);
    case 'ArrowLeft': return mod ? (e.preventDefault(), select(focus.r, 0, e.shiftKey)) : move(0, -1);
    case 'PageDown': return move(page, 0);
    case 'PageUp': return move(-page, 0);
    case 'Home': e.preventDefault(); return select(mod ? 0 : focus.r, 0, e.shiftKey);
    case 'End': e.preventDefault(); return select(mod ? maxRow() : focus.r, maxCol(), e.shiftKey);
    case 'Tab': return move(0, e.shiftKey ? -1 : 1);
    case 'Enter': return e.shiftKey ? move(-1, 0) : (e.preventDefault(), startEdit(focus.r, focus.c));
    case 'F2': e.preventDefault(); return startEdit(focus.r, focus.c);
    case 'Delete': case 'Backspace': e.preventDefault(); return void commit(M.clearRange(st, range()));
    case 'Escape': return select(focus.r, focus.c);
  }
  if (mod && !e.altKey) {
    const key = e.key.toLowerCase();
    if (key === 'z') { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
    if (key === 'y') { e.preventDefault(); return redo(); }
    if (key === 'a') { e.preventDefault(); return selectRange(0, 0, maxRow(), maxCol()); }
    if (key === 'f') { e.preventDefault(); return $('shFind').focus(); }
  }
  if (PRINTABLE(e)) { e.preventDefault(); startEdit(focus.r, focus.c, e.key); }
});
document.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (isDirty()) save(); }
});

// ---------- copy, cut, paste ----------
scroller.addEventListener('copy', e => {
  if (editing) return;
  e.preventDefault(); e.clipboardData.setData('text/plain', M.rangeToTsv(st, range()));
});
scroller.addEventListener('cut', e => {
  if (editing) return;
  e.preventDefault(); e.clipboardData.setData('text/plain', M.rangeToTsv(st, range()));
  commit(M.clearRange(st, range()));
});
scroller.addEventListener('paste', e => {
  if (editing || !loaded) return;
  const text = e.clipboardData.getData('text/plain');
  if (!text) return;
  e.preventDefault();
  const grid = parseDelimited(text.replace(/\r?\n$/, ''), '\t');
  const r = range();
  const { state, range: pasted } = M.pasteGrid(st, r.r1, r.c1, grid);
  if (commit(state)) { selectRange(pasted.r1, pasted.c1, pasted.r2, pasted.c2); showToast(`Pasted ${grid.length} ${grid.length === 1 ? 'row' : 'rows'}.`, 'success'); }
});

// ---------- cell bar (also the easy way to type on a phone) ----------
let fxTarget = null;
$('shFx').addEventListener('focus', () => { fxTarget = { ...focus }; });
const commitFx = () => { if (fxTarget) { commit(M.setCell(st, fxTarget.r, fxTarget.c, $('shFx').value)); fxTarget = null; } };
$('shFx').addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); const next = { ...fxTarget || focus }; commitFx(); select(next.r + 1, next.c); scroller.focus({ preventScroll: true }); }
  else if (e.key === 'Escape') { fxTarget = null; $('shFx').value = M.cellText(st, focus.r, focus.c); scroller.focus({ preventScroll: true }); }
});
$('shFx').addEventListener('blur', commitFx);

// ---------- toolbar ----------
const limitMsg = text => showToast(text, 'error');
$('shUndo').onclick = () => { undo(); scroller.focus({ preventScroll: true }); };
$('shRedo').onclick = () => { redo(); scroller.focus({ preventScroll: true }); };
function addRow(where) {
  if (st.rows.length >= LIMITS.rows) return limitMsg(`A file can have up to ${LIMITS.rows} rows.`);
  const r = range(), at = where === 'above' ? Math.max(1, r.r1) : Math.max(1, r.r2 + 1);
  commit(M.insertRow(st, at)); select(at, focus.c);
}
$('shRowAbove').onclick = () => addRow('above');
$('shRowBelow').onclick = () => addRow('below');
$('shRowDel').onclick = () => {
  const r = range();
  if (r.r2 < 1) return showToast('Select one or more data rows to delete. The names row stays.', 'info');
  const from = Math.max(1, r.r1), count = r.r2 - from + 1;
  commit(M.deleteRows(st, from, r.r2)); select(Math.min(from, maxRow()) || 0, focus.c);
  showToast(`Deleted ${count} ${count === 1 ? 'row' : 'rows'}. Undo brings ${count === 1 ? 'it' : 'them'} back.`, 'success');
};
function addColumn(where) {
  if (st.columns.length >= LIMITS.columns) return limitMsg(`A file can have up to ${LIMITS.columns} columns.`);
  const r = range(), at = where === 'left' ? r.c1 : r.c2 + 1;
  commit(M.insertColumn(st, at)); select(focus.r, at);
}
$('shColLeft').onclick = () => addColumn('left');
$('shColRight').onclick = () => addColumn('right');
$('shColDel').onclick = () => {
  const r = range();
  if (r.c2 - r.c1 + 1 >= st.columns.length) return showToast('A file needs at least one column.', 'info');
  const count = r.c2 - r.c1 + 1;
  commit(M.deleteColumns(st, r.c1, r.c2)); select(focus.r, Math.min(r.c1, maxCol()));
  showToast(`Deleted ${count} ${count === 1 ? 'column' : 'columns'}. Undo brings ${count === 1 ? 'it' : 'them'} back.`, 'success');
};
const sortBy = dir => { commit(M.sortByColumn(st, focus.c, dir)); scroller.focus({ preventScroll: true }); };
$('shSortAsc').onclick = () => sortBy('asc');
$('shSortDesc').onclick = () => sortBy('desc');

// ---------- zoom ----------
$('shZoomIn').onclick = () => setZoom(zoom + 0.1);
$('shZoomOut').onclick = () => setZoom(zoom - 0.1);
$('shZoomLabel').onclick = () => setZoom(1);
scroller.addEventListener('wheel', e => { if (e.ctrlKey || e.metaKey) { e.preventDefault(); setZoom(zoom * (e.deltaY < 0 ? 1.08 : 1 / 1.08)); } }, { passive: false });
document.addEventListener('keydown', e => {
  if (!(e.ctrlKey || e.metaKey) || e.target.id === 'mlName') return;
  if (e.key === '=' || e.key === '+') { e.preventDefault(); setZoom(zoom + 0.1); }
  else if (e.key === '-') { e.preventDefault(); setZoom(zoom - 0.1); }
  else if (e.key === '0') { e.preventDefault(); setZoom(1); }
});
// Two fingers: spread to zoom in, pinch to zoom out. The sheet is redrawn while zooming, which
// removes the cells the fingers started on, so the listeners sit on those very elements.
const gap = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
let pinch = null;
function endPinch() {
  if (!pinch) return;
  for (const el of pinch.targets) { el.removeEventListener('touchmove', onPinchMove); el.removeEventListener('touchend', onPinchEnd); el.removeEventListener('touchcancel', onPinchEnd); }
  pinch = null;
}
function onPinchMove(e) {
  if (!pinch || e.touches.length < 2) return;
  e.preventDefault();
  setZoom(pinch.zoom * gap(e.touches) / pinch.start);
}
function onPinchEnd(e) { if (e.touches.length < 2) endPinch(); }
scroller.addEventListener('touchstart', e => {
  if (e.touches.length !== 2) return;
  endPinch();
  if (editing) finishEdit(true);
  const targets = [...new Set([e.touches[0].target, e.touches[1].target])];
  pinch = { start: gap(e.touches), zoom, targets };
  for (const el of targets) { el.addEventListener('touchmove', onPinchMove, { passive: false }); el.addEventListener('touchend', onPinchEnd); el.addEventListener('touchcancel', onPinchEnd); }
}, { passive: true });

// ---------- find ----------
function jumpToMatch(step) {
  if (!findHits.length) return renderFind();
  findIndex = (findIndex + step + findHits.length) % findHits.length;
  const hit = findHits[findIndex];
  select(hit.r, hit.c);
}
$('shFind').addEventListener('input', e => {
  findQuery = e.target.value; findFor = null; findIndex = -1;
  matchSet();
  if (findHits.length) { findIndex = 0; select(findHits[0].r, findHits[0].c); } else render();
});
$('shFind').addEventListener('keydown', e => {
  if (e.key === 'Enter') { e.preventDefault(); jumpToMatch(e.shiftKey ? -1 : 1); }
  else if (e.key === 'Escape') { e.target.value = ''; findQuery = ''; findHits = []; findIndex = -1; render(); scroller.focus({ preventScroll: true }); }
});

// ---------- export ----------
const fileName = extension => `${($('mlName').value || 'masterlist').replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').toLowerCase() || 'masterlist'}.${extension}`;
function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$('mlExportCsv').onclick = () => download(new Blob([toCsv(st.columns, st.rows)], { type: 'text/csv;charset=utf-8' }), fileName('csv'));
$('mlExportXlsx').onclick = async () => {
  try {
    const XLSX = await loadXlsx();
    const sheet = XLSX.utils.aoa_to_sheet(toGrid(st.columns, st.rows));
    sheet['!cols'] = st.columns.map(c => ({ wch: Math.min(40, Math.max(10, c.name.length + 2)) }));
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'Masterlist');
    XLSX.writeFile(book, fileName('xlsx'));
  } catch (error) { showToast(error.message, 'error'); }
};

// ---------- load / save ----------
function blankSheet() {
  const columns = ['Name', 'Role', 'Contact', 'Notes'].map(name => ({ id: newId(), name }));
  return { columns, rows: Array.from({ length: 30 }, () => ({ id: newId(), cells: {} })) };
}
async function load() {
  banner('');
  const { ok, data, error } = await apiJson(ENDPOINT);
  if (!ok) { loaded = false; $('mlCount').textContent = 'Not available'; banner(error || 'The masterlist could not be loaded.'); render(); return; }
  savedName = data.name || 'Untitled'; $('mlName').value = savedName; document.title = `${savedName} · TK Cam Norte`;
  st = data.columns?.length ? { columns: data.columns, rows: data.rows || [] } : blankSheet();
  saved = data.columns?.length ? st : { columns: [], rows: [] };   // a brand new blank sheet counts as unsaved until edited
  version = data.version || null; loaded = true;
  history.clear(); editing = null; anchor = focus = { r: 1, c: 0 }; findFor = null;
  scroller.scrollTop = scroller.scrollLeft = 0;
  render();
  scroller.focus({ preventScroll: true });
}
async function save() {
  if (editing) finishEdit(true);
  const payload = { name: $('mlName').value.trim() || savedName, columns: st.columns, rows: st.rows, baseVersion: version };
  if (JSON.stringify(payload).length > MAX_PAYLOAD) return showToast('This file is too large to save. Remove some rows or columns.', 'error');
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

await load();
