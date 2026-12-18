// Spreadsheet model, the same shape as a Google Sheets / Excel workbook. No page code in here.
//
// state  = { sheets: [sheet], styles: [style] }                 (never changed in place)
// sheet  = { id, name, rows, cols, cells, merges, colW, rowH, valid }
//   cells  : { "r,c": { v: 'text shown', f: '=FORMULA', s: styleIndex } }   (0-based r and c)
//   merges : [[r1, c1, r2, c2]]            colW: { c: px }      rowH: { r: px }
//   valid  : [{ range: [r1,c1,r2,c2], list: ['ACTIVE','INACTIVE'] }]   (dropdown cells)
// style  = { b, i, u, c (text color), bg (fill), al ('l'|'c'|'r'), va ('t'|'m'|'b'), sz (pt), wrap, bd (borders) }
import { adjustFormula } from './formula.js';

export const LIMITS = { sheets: 20, rows: 5000, cols: 60, cell: 500, name: 60 };
export const DEFAULTS = { colW: 120, rowH: 28, rows: 100, cols: 12 };

let counter = 0;
export function newId() { counter += 1; return Date.now().toString(36).slice(-5) + counter.toString(36) + Math.random().toString(36).slice(2, 5); }

export function colLetter(index) {
  let n = index + 1, out = '';
  while (n > 0) { const m = (n - 1) % 26; out = String.fromCharCode(65 + m) + out; n = Math.floor((n - 1) / 26); }
  return out;
}
export const cellRef = (r, c) => `${colLetter(c)}${r + 1}`;
export const key = (r, c) => `${r},${c}`;
export const unkey = k => k.split(',').map(Number);
export const normalize = ([r1, c1, r2, c2]) => [Math.min(r1, r2), Math.min(c1, c2), Math.max(r1, r2), Math.max(c1, c2)];
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const clip = text => String(text ?? '').replace(/\r?\n/g, ' ').slice(0, LIMITS.cell);

// ---------- creating ----------
export function newSheet(name = 'Sheet1', rows = DEFAULTS.rows, cols = DEFAULTS.cols) {
  return { id: newId(), name, rows, cols, cells: {}, merges: [], colW: {}, rowH: {}, valid: [] };
}
export const newState = () => ({ sheets: [newSheet()], styles: [{}] });

// Turns an older "header names + rows" file into a sheet: names become the first row.
export function fromLegacy({ columns = [], rows = [] }) {
  const sheet = newSheet('Sheet1', Math.max(DEFAULTS.rows, rows.length + 21), Math.max(DEFAULTS.cols, columns.length + 2));
  const styles = [{}, { b: true, bg: '#e6eefc', c: '#0f47a8' }];
  columns.forEach((col, c) => { sheet.cells[key(0, c)] = { v: String(col.name || ''), s: 1 }; sheet.colW[c] = 160; });
  rows.forEach((row, i) => columns.forEach((col, c) => { const v = row.cells?.[col.id]; if (v) sheet.cells[key(i + 1, c)] = { v: String(v) }; }));
  return { sheets: [sheet], styles };
}

// A plain grid of text (from a PDF, CSV or pasted cells) as a one-sheet spreadsheet.
export function fromGrid(grid, name = 'Sheet1') {
  const rows = grid.slice(0, LIMITS.rows), width = Math.min(LIMITS.cols, Math.max(0, ...rows.map(r => r.length)));
  const sheet = newSheet(name, Math.min(LIMITS.rows, Math.max(DEFAULTS.rows, rows.length + 20)), Math.min(LIMITS.cols, Math.max(DEFAULTS.cols, width + 2)));
  rows.forEach((row, r) => row.slice(0, LIMITS.cols).forEach((value, c) => {
    const t = clip(value).trim();
    if (t) sheet.cells[key(r, c)] = { v: t };   // imported text is never run as a formula
  }));
  return { sheets: [sheet], styles: [{}] };
}

// ---------- reading ----------
export const getCell = (sheet, r, c) => sheet.cells[key(r, c)] || null;
export const rawText = (sheet, r, c) => { const cell = sheet.cells[key(r, c)]; return cell ? (cell.f || cell.v || '') : ''; };
export const styleOf = (state, cell) => (cell && cell.s ? state.styles[cell.s] || {} : {});

const mergeCache = new WeakMap();
// Map of "r,c" -> merge for every cell covered by a merge.
export function mergeMap(sheet) {
  let map = mergeCache.get(sheet.merges);
  if (!map) {
    map = new Map();
    for (const m of sheet.merges) for (let r = m[0]; r <= m[2]; r++) for (let c = m[1]; c <= m[3]; c++) map.set(key(r, c), m);
    mergeCache.set(sheet.merges, map);
  }
  return map;
}
export const mergeAt = (sheet, r, c) => mergeMap(sheet).get(key(r, c)) || null;
// Grows a range so it never cuts a merged cell in half.
export function expandToMerges(sheet, range) {
  let [r1, c1, r2, c2] = normalize(range), changed = true;
  while (changed) {
    changed = false;
    for (const m of sheet.merges) {
      if (m[2] < r1 || m[0] > r2 || m[3] < c1 || m[1] > c2) continue;
      if (m[0] < r1) { r1 = m[0]; changed = true; } if (m[2] > r2) { r2 = m[2]; changed = true; }
      if (m[1] < c1) { c1 = m[1]; changed = true; } if (m[3] > c2) { c2 = m[3]; changed = true; }
    }
  }
  return [r1, c1, r2, c2];
}
export function validationAt(sheet, r, c) {
  for (let i = sheet.valid.length - 1; i >= 0; i--) { const [r1, c1, r2, c2] = sheet.valid[i].range; if (r >= r1 && r <= r2 && c >= c1 && c <= c2) return sheet.valid[i]; }
  return null;
}
// Last row and column that hold anything (cells or merges), 0-based, or -1.
export function usedExtent(sheet) {
  let r = -1, c = -1;
  for (const k of Object.keys(sheet.cells)) { const [rr, cc] = unkey(k); if (sheet.cells[k].v || sheet.cells[k].f) { r = Math.max(r, rr); c = Math.max(c, cc); } }
  return { rows: r + 1, cols: c + 1 };
}

// ---------- changing ----------
const withSheet = (state, i, change) => {
  const sheet = state.sheets[i];
  const next = change(sheet);
  if (next === sheet) return state;
  return { ...state, sheets: state.sheets.map((s, j) => (j === i ? next : s)) };
};
function grow(sheet, r, c) {
  const rows = Math.min(LIMITS.rows, Math.max(sheet.rows, r + 1)), cols = Math.min(LIMITS.cols, Math.max(sheet.cols, c + 1));
  return rows === sheet.rows && cols === sheet.cols ? sheet : { ...sheet, rows, cols };
}
function putCell(sheet, r, c, patch) {
  const k = key(r, c), old = sheet.cells[k];
  const cell = { ...(old || {}), ...patch };
  for (const f of ['v', 'f', 's']) if (cell[f] === undefined || cell[f] === '' || cell[f] === 0 || cell[f] === null) delete cell[f];
  const cells = { ...sheet.cells };
  if (Object.keys(cell).length) cells[k] = cell; else delete cells[k];
  return { ...sheet, cells };
}

// What the person typed: text starting with "=" is a formula.
export function setValue(state, i, r, c, text) {
  return withSheet(state, i, sheet => {
    if (r < 0 || c < 0 || r >= LIMITS.rows || c >= LIMITS.cols) return sheet;
    const m = mergeAt(sheet, r, c);
    if (m && (m[0] !== r || m[1] !== c)) { r = m[0]; c = m[1]; }
    const t = clip(text);
    const old = sheet.cells[key(r, c)];
    const same = t.startsWith('=') && t.length > 1 ? old?.f === t : !old?.f && (old?.v || '') === t;
    if (same) return sheet;
    return putCell(grow(sheet, r, c), r, c, t.startsWith('=') && t.length > 1 ? { f: t, v: '' } : { v: t, f: '' });
  });
}

// Empties the content of cells in a range; formatting stays, like Delete in Google Sheets.
export function clearRange(state, i, range) {
  return withSheet(state, i, sheet => {
    const [r1, c1, r2, c2] = normalize(range);
    let cells = sheet.cells, changed = false;
    for (const k of Object.keys(sheet.cells)) {
      const [r, c] = unkey(k);
      if (r < r1 || r > r2 || c < c1 || c > c2) continue;
      const cell = sheet.cells[k];
      if (!cell.v && !cell.f) continue;
      if (!changed) { cells = { ...cells }; changed = true; }
      const { v, f, ...rest } = cell;
      if (Object.keys(rest).length) cells[k] = rest; else delete cells[k];
    }
    return changed ? { ...sheet, cells } : sheet;
  });
}

const styleKey = s => JSON.stringify(Object.keys(s).sort().map(k => [k, s[k]]));
function cleanStyle(s) {
  const out = {};
  for (const [k, v] of Object.entries(s)) if (v && v !== 'l' && !(k === 'sz' && v === 10)) out[k] = v;
  if (out.al === 'l') delete out.al;
  return out;
}
// Finds (or adds) a style in the shared list.
export function styleIndex(state, style) {
  const clean = cleanStyle(style), k = styleKey(clean);
  if (!Object.keys(clean).length) return { state, index: 0 };
  const found = state.styles.findIndex(s => styleKey(s) === k);
  if (found >= 0) return { state, index: found };
  return { state: { ...state, styles: [...state.styles, clean] }, index: state.styles.length };
}
// patch values: set a field, or null/false to remove it. Applies to every cell in the range.
export function applyStyle(state, i, range, patch) {
  const sheet0 = state.sheets[i];
  const [r1, c1, r2, c2] = expandToMerges(sheet0, range);
  const cache = new Map();
  let st = state, sheet = sheet0;
  for (let r = r1; r <= Math.min(r2, LIMITS.rows - 1); r++) {
    for (let c = c1; c <= Math.min(c2, LIMITS.cols - 1); c++) {
      const cell = sheet.cells[key(r, c)];
      const base = st.styles[cell?.s || 0] || {};
      const ck = `${cell?.s || 0}`;
      let index = cache.get(ck);
      if (index === undefined) {
        const merged = { ...base };
        for (const [k, v] of Object.entries(patch)) { if (v === null || v === false || v === undefined) delete merged[k]; else merged[k] = v; }
        const res = styleIndex(st, merged); st = res.state; index = res.index; cache.set(ck, index);
      }
      if ((cell?.s || 0) !== index) sheet = putCell(grow(sheet, r, c), r, c, { s: index });
    }
  }
  return sheet === sheet0 ? st : { ...st, sheets: st.sheets.map((s, j) => (j === i ? sheet : s)) };
}

export function mergeCells(state, i, range) {
  return withSheet(state, i, sheet => {
    const rg = expandToMerges(sheet, range);
    if (rg[0] === rg[2] && rg[1] === rg[3]) return sheet;
    const inside = m => m[0] >= rg[0] && m[2] <= rg[2] && m[1] >= rg[1] && m[3] <= rg[3];
    let cells = { ...sheet.cells };
    for (const k of Object.keys(cells)) {
      const [r, c] = unkey(k);
      if (r >= rg[0] && r <= rg[2] && c >= rg[1] && c <= rg[3] && !(r === rg[0] && c === rg[1])) { const { v, f, ...rest } = cells[k]; if (Object.keys(rest).length) cells[k] = rest; else delete cells[k]; }
    }
    return { ...sheet, cells, merges: [...sheet.merges.filter(m => !inside(m)), rg] };
  });
}
export function unmergeCells(state, i, range) {
  return withSheet(state, i, sheet => {
    const [r1, c1, r2, c2] = normalize(range);
    const keep = sheet.merges.filter(m => m[2] < r1 || m[0] > r2 || m[3] < c1 || m[1] > c2);
    return keep.length === sheet.merges.length ? sheet : { ...sheet, merges: keep };
  });
}

export function setColWidth(state, i, c, px) { return withSheet(state, i, s => ({ ...s, colW: { ...s.colW, [c]: clamp(Math.round(px), 30, 600) } })); }
export function setRowHeight(state, i, r, px) { return withSheet(state, i, s => ({ ...s, rowH: { ...s.rowH, [r]: clamp(Math.round(px), 16, 400) } })); }

export function setValidation(state, i, range, list) {
  return withSheet(state, i, sheet => {
    const rg = normalize(range);
    // remove the part of older rules that overlap (simple: drop rules fully covered)
    const keep = sheet.valid.filter(v => !(v.range[0] >= rg[0] && v.range[2] <= rg[2] && v.range[1] >= rg[1] && v.range[3] <= rg[3]));
    const items = (list || []).map(x => String(x).trim()).filter(Boolean).slice(0, 50);
    return { ...sheet, valid: items.length ? [...keep, { range: rg, list: items }] : keep };
  });
}

// Colors for dropdown choices drawn as chips. Worked out from the words, so nothing extra is saved and
// the same choice always gets the same color (green for ACTIVE, red for INACTIVE, like Google Sheets).
const GOOD = /^(active|yes|done|paid|present|complete|completed|approved|open|ok|confirmed)$/i;
const BAD = /^(inactive|no|unpaid|absent|incomplete|rejected|closed|cancelled|canceled)$/i;
export const CHIP_TONES = [
  { c: '#11734b', bg: '#d3ecdd' }, { c: '#b10202', bg: '#f6d2d0' }, { c: '#1a56c4', bg: '#d6e4fb' },
  { c: '#9a6700', bg: '#fbe9b7' }, { c: '#7a2fb5', bg: '#e8d9f6' }, { c: '#c2410c', bg: '#fcdcc8' }, { c: '#0e7490', bg: '#cdeff6' }
];
export function chipTone(item, index = 0) {
  const t = String(item).trim();
  if (GOOD.test(t)) return CHIP_TONES[0];
  if (BAD.test(t)) return CHIP_TONES[1];
  return CHIP_TONES[2 + (index % (CHIP_TONES.length - 2))];
}

// ---------- rows and columns ----------
const shiftMap = (obj, at, delta) => {
  const out = {};
  for (const [k, v] of Object.entries(obj)) { const n = +k; if (n < at) out[n] = v; else if (delta < 0 && n < at - delta) continue; else out[n + delta] = v; }
  return out;
};
function reshape(state, i, axis, at, delta) {
  const sheetName = state.sheets[i].name;
  const rewrite = (f, own) => adjustFormula(f, { target: sheetName, axis, at, delta }, own);
  const sheets = state.sheets.map((sheet, j) => {
    let cells = sheet.cells;
    const needFormulas = Object.values(cells).some(cell => cell.f);
    if (j !== i && !needFormulas) return sheet;
    const next = {};
    for (const [k, cell] of Object.entries(cells)) {
      let [r, c] = unkey(k);
      let out = cell;
      if (cell.f) { const f = rewrite(cell.f, sheet.name); if (f !== cell.f) out = { ...cell, f }; }
      if (j === i) {
        const n = axis === 'row' ? r : c;
        if (n >= at) { if (delta < 0 && n < at - delta) continue; if (axis === 'row') r += delta; else c += delta; }
      }
      next[key(r, c)] = out;
    }
    if (j !== i) return { ...sheet, cells: next };
    const fixMerge = m => {
      const [a, b] = axis === 'row' ? [m[0], m[2]] : [m[1], m[3]];
      let na = a, nb = b;
      if (delta > 0) { if (a >= at) na += delta; if (b >= at) nb += delta; }
      else { const end = at - delta - 1; if (a > end) na += delta; else if (a >= at) na = at; if (b > end) nb += delta; else if (b >= at) nb = at - 1; if (nb < na) return null; }
      return axis === 'row' ? [na, m[1], nb, m[3]] : [m[0], na, m[2], nb];
    };
    const merges = sheet.merges.map(fixMerge).filter(m => m && (m[0] !== m[2] || m[1] !== m[3]));
    const valid = sheet.valid.map(v => ({ ...v, range: fixMerge(v.range) })).filter(v => v.range);
    const total = axis === 'row' ? sheet.rows : sheet.cols;
    const newTotal = clamp(total + delta, 1, axis === 'row' ? LIMITS.rows : LIMITS.cols);
    return {
      ...sheet, cells: next, merges, valid,
      rows: axis === 'row' ? newTotal : sheet.rows, cols: axis === 'col' ? newTotal : sheet.cols,
      rowH: axis === 'row' ? shiftMap(sheet.rowH, at, delta) : sheet.rowH,
      colW: axis === 'col' ? shiftMap(sheet.colW, at, delta) : sheet.colW
    };
  });
  return { ...state, sheets };
}
export function insertRows(state, i, at, count = 1) {
  const sheet = state.sheets[i];
  if (sheet.rows + count > LIMITS.rows) return state;
  return reshape(state, i, 'row', clamp(at, 0, sheet.rows), count);
}
export function deleteRows(state, i, r1, r2) {
  const sheet = state.sheets[i], a = Math.max(0, Math.min(r1, r2)), b = Math.min(sheet.rows - 1, Math.max(r1, r2));
  if (b < a || b - a + 1 >= sheet.rows) return state;
  return reshape(state, i, 'row', a, -(b - a + 1));
}
export function insertCols(state, i, at, count = 1) {
  const sheet = state.sheets[i];
  if (sheet.cols + count > LIMITS.cols) return state;
  return reshape(state, i, 'col', clamp(at, 0, sheet.cols), count);
}
export function deleteCols(state, i, c1, c2) {
  const sheet = state.sheets[i], a = Math.max(0, Math.min(c1, c2)), b = Math.min(sheet.cols - 1, Math.max(c1, c2));
  if (b < a || b - a + 1 >= sheet.cols) return state;
  return reshape(state, i, 'col', a, -(b - a + 1));
}
export function addRows(state, i, count) {
  return withSheet(state, i, sheet => (sheet.rows >= LIMITS.rows ? sheet : { ...sheet, rows: Math.min(LIMITS.rows, sheet.rows + count) }));
}

// ---------- sorting ----------
// Sorts the rows inside a range by one column of it. Numbers sort as numbers; blanks go last.
// Merged cells inside the range are left alone (the sort is skipped), as Google Sheets does.
export function sortRange(state, i, range, column, direction = 'asc') {
  return withSheet(state, i, sheet => {
    const [r1, c1, r2, c2] = normalize(range);
    if (r2 <= r1 || column < c1 || column > c2) return sheet;
    if (sheet.merges.some(m => !(m[2] < r1 || m[0] > r2 || m[3] < c1 || m[1] > c2))) return sheet;
    const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
    const factor = direction === 'desc' ? -1 : 1;
    const order = [];
    for (let r = r1; r <= r2; r++) order.push(r);
    const text = r => { const cell = sheet.cells[key(r, column)]; return cell ? (cell.v || '') : ''; };
    order.sort((a, b) => { const x = text(a), y = text(b); if (!x && !y) return a - b; if (!x) return 1; if (!y) return -1; return collator.compare(x, y) * factor || a - b; });
    const cells = { ...sheet.cells };
    for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) delete cells[key(r, c)];
    order.forEach((from, n) => { for (let c = c1; c <= c2; c++) { const cell = sheet.cells[key(from, c)]; if (cell) cells[key(r1 + n, c)] = cell; } });
    return { ...sheet, cells };
  });
}

// ---------- copy and paste ----------
export function rangeToTsv(sheet, range, valueOf = (r, c) => rawText(sheet, r, c)) {
  const [r1, c1, r2, c2] = normalize(range), lines = [];
  for (let r = r1; r <= r2; r++) { const line = []; for (let c = c1; c <= c2; c++) line.push(valueOf(r, c)); lines.push(line.join('\t')); }
  return lines.join('\n');
}
// Cells (with their formatting) of a range, for pasting inside the editor.
export function copyBlock(state, i, range) {
  const sheet = state.sheets[i], [r1, c1, r2, c2] = normalize(range), rows = [];
  for (let r = r1; r <= r2; r++) { const row = []; for (let c = c1; c <= c2; c++) { const cell = sheet.cells[key(r, c)]; row.push(cell ? { v: cell.v, f: cell.f, style: cell.s ? state.styles[cell.s] : null } : null); } rows.push(row); }
  return rows;
}
export function pasteBlock(state, i, r, c, block) {
  let st = state;
  const cache = new Map();
  const apply = (rr, cc, cell) => {
    if (rr >= LIMITS.rows || cc >= LIMITS.cols) return;
    let s = 0;
    if (cell?.style) { const k = styleKey(cell.style); if (!cache.has(k)) { const res = styleIndex(st, cell.style); st = res.state; cache.set(k, res.index); } s = cache.get(k); }
    st = { ...st, sheets: st.sheets.map((sh, j) => (j !== i ? sh : putCell(grow(sh, rr, cc), rr, cc, { v: cell?.v || '', f: cell?.f || '', s }))) };
  };
  block.forEach((row, dr) => row.forEach((cell, dc) => apply(r + dr, c + dc, cell)));
  const height = block.length, width = Math.max(...block.map(x => x.length), 0);
  return { state: st, range: [r, c, r + height - 1, c + width - 1] };
}
export function pasteText(state, i, r, c, grid) {
  const block = grid.map(row => row.map(text => { const t = clip(text); return t === '' ? null : (t.startsWith('=') && t.length > 1 ? { f: t } : { v: t }); }));
  return pasteBlock(state, i, r, c, block);
}

// ---------- finding ----------
export function findMatches(sheet, query, display) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  const hits = [];
  for (const k of Object.keys(sheet.cells)) {
    const [r, c] = unkey(k);
    if (String(display(r, c) || '').toLowerCase().includes(q)) hits.push({ r, c });
  }
  return hits.sort((a, b) => a.r - b.r || a.c - b.c);
}

// ---------- sheets (tabs) ----------
export function addSheet(state) {
  if (state.sheets.length >= LIMITS.sheets) return state;
  let n = state.sheets.length + 1, name = `Sheet${n}`;
  while (state.sheets.some(s => s.name === name)) name = `Sheet${++n}`;
  return { ...state, sheets: [...state.sheets, newSheet(name)] };
}
export function renameSheet(state, i, name) {
  const clean = String(name || '').replace(/\s+/g, ' ').trim().slice(0, LIMITS.name);
  if (!clean || state.sheets.some((s, j) => j !== i && s.name.toLowerCase() === clean.toLowerCase())) return state;
  return withSheet(state, i, s => (s.name === clean ? s : { ...s, name: clean }));
}
export function deleteSheet(state, i) {
  if (state.sheets.length <= 1) return state;
  return { ...state, sheets: state.sheets.filter((_, j) => j !== i) };
}
export function duplicateSheet(state, i) {
  if (state.sheets.length >= LIMITS.sheets) return state;
  const src = state.sheets[i];
  let n = 2, name = `Copy of ${src.name}`.slice(0, LIMITS.name);
  while (state.sheets.some(s => s.name === name)) name = `Copy ${n++} of ${src.name}`.slice(0, LIMITS.name);
  const copy = { ...src, id: newId(), name, merges: src.merges.map(m => [...m]), valid: src.valid.map(v => ({ ...v, range: [...v.range], list: [...v.list] })) };
  const sheets = [...state.sheets]; sheets.splice(i + 1, 0, copy);
  return { ...state, sheets };
}
