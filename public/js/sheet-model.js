// Spreadsheet editing logic, free of the page, so it can be tested.
//
// State is { columns: [{id,name}], rows: [{id, cells:{[columnId]:text}}] } and is never changed in
// place: every function returns a new state (sharing what did not change), which makes undo cheap.
//
// Positions use grid coordinates: row 0 is the header row (the column names), row 1 is the first
// data row, and so on. Columns are 0-based. Like Google Sheets, columns are lettered A, B, C...
import { LIMITS, newId } from './masterlist-data.js';

export function colLetter(index) {
  let n = index + 1, out = '';
  while (n > 0) { const m = (n - 1) % 26; out = String.fromCharCode(65 + m) + out; n = Math.floor((n - 1) / 26); }
  return out;
}
export const cellRef = (r, c) => `${colLetter(c)}${r + 1}`;

const clip = text => String(text ?? '').replace(/\r?\n/g, ' ').slice(0, LIMITS.cell);
export const cellText = (state, r, c) => {
  const col = state.columns[c];
  if (!col) return '';
  return r === 0 ? col.name : (state.rows[r - 1]?.cells[col.id] || '');
};

function withCell(state, r, c, value) {
  const col = state.columns[c];
  if (r === 0) {
    const name = clip(value).trim() || `Column ${c + 1}`;
    if (name === col.name) return state;
    return { ...state, columns: state.columns.map((x, i) => i === c ? { ...x, name: name.slice(0, LIMITS.name) } : x) };
  }
  const row = state.rows[r - 1];
  const text = clip(value);
  if ((row.cells[col.id] || '') === text) return state;
  const cells = { ...row.cells };
  if (text) cells[col.id] = text; else delete cells[col.id];
  return { ...state, rows: state.rows.map((x, i) => i === r - 1 ? { ...row, cells } : x) };
}

export function setCell(state, r, c, value) {
  if (!state.columns[c] || r < 0 || r > state.rows.length) return state;
  return withCell(state, r, c, value);
}

// range = { r1, c1, r2, c2 } in any order.
export const normalize = ({ r1, c1, r2, c2 }) => ({ r1: Math.min(r1, r2), c1: Math.min(c1, c2), r2: Math.max(r1, r2), c2: Math.max(c1, c2) });

// Empties data cells in the range. The header row is kept, because a column needs a name.
export function clearRange(state, range) {
  const { r1, c1, r2, c2 } = normalize(range);
  let next = state;
  for (let r = Math.max(1, r1); r <= Math.min(r2, state.rows.length); r++) {
    for (let c = c1; c <= Math.min(c2, state.columns.length - 1); c++) next = withCell(next, r, c, '');
  }
  return next;
}

export function rangeToTsv(state, range) {
  const { r1, c1, r2, c2 } = normalize(range);
  const lines = [];
  for (let r = r1; r <= Math.min(r2, state.rows.length); r++) {
    const line = [];
    for (let c = c1; c <= Math.min(c2, state.columns.length - 1); c++) line.push(cellText(state, r, c));
    lines.push(line.join('\t'));
  }
  return lines.join('\n');
}

// Pastes a grid of text with its top-left corner at (r, c), adding rows and columns as needed
// (up to the limits). Returns { state, range } where range covers what was pasted.
export function pasteGrid(state, r, c, grid) {
  if (!grid.length) return { state, range: { r1: r, c1: c, r2: r, c2: c } };
  let next = state;
  const width = Math.max(...grid.map(row => row.length));
  while (next.columns.length < Math.min(LIMITS.columns, c + width)) next = { ...next, columns: [...next.columns, { id: newId(), name: `Column ${next.columns.length + 1}` }] };
  const needRows = Math.min(LIMITS.rows, r - 1 + grid.length);
  if (next.rows.length < needRows) next = { ...next, rows: [...next.rows, ...Array.from({ length: needRows - next.rows.length }, () => ({ id: newId(), cells: {} }))] };
  let lastR = r, lastC = c;
  grid.forEach((line, i) => line.forEach((value, j) => {
    const rr = r + i, cc = c + j;
    if (rr > next.rows.length || cc >= next.columns.length) return;
    next = withCell(next, rr, cc, value);
    lastR = Math.max(lastR, rr); lastC = Math.max(lastC, cc);
  }));
  return { state: next, range: { r1: r, c1: c, r2: lastR, c2: lastC } };
}

// ---------- rows ----------
// Insert a blank data row so that it becomes grid row `at` (at >= 1).
export function insertRow(state, at) {
  if (state.rows.length >= LIMITS.rows) return state;
  const index = Math.max(0, Math.min(state.rows.length, at - 1));
  const rows = [...state.rows];
  rows.splice(index, 0, { id: newId(), cells: {} });
  return { ...state, rows };
}
// Delete grid rows r1..r2 (the header row cannot be deleted).
export function deleteRows(state, r1, r2) {
  const from = Math.max(1, Math.min(r1, r2)), to = Math.max(r1, r2);
  if (to < from) return state;
  return { ...state, rows: state.rows.filter((_, i) => i + 1 < from || i + 1 > to) };
}

// ---------- columns ----------
export function insertColumn(state, at) {
  if (state.columns.length >= LIMITS.columns) return state;
  const index = Math.max(0, Math.min(state.columns.length, at));
  const columns = [...state.columns];
  columns.splice(index, 0, { id: newId(), name: `Column ${state.columns.length + 1}` });
  return { ...state, columns };
}
// Delete columns c1..c2. At least one column always remains.
export function deleteColumns(state, c1, c2) {
  const from = Math.max(0, Math.min(c1, c2)), to = Math.min(state.columns.length - 1, Math.max(c1, c2));
  if (to - from + 1 >= state.columns.length) return state;
  const gone = new Set(state.columns.slice(from, to + 1).map(c => c.id));
  return {
    columns: state.columns.filter(c => !gone.has(c.id)),
    rows: state.rows.map(row => {
      if (!Object.keys(row.cells).some(id => gone.has(id))) return row;
      const cells = { ...row.cells };
      for (const id of gone) delete cells[id];
      return { ...row, cells };
    })
  };
}

// ---------- sorting ----------
// Sorts the data rows by one column; numbers as numbers, text naturally, empty cells last.
export function sortByColumn(state, c, direction = 'asc') {
  const col = state.columns[c];
  if (!col) return state;
  const factor = direction === 'desc' ? -1 : 1;
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  const rows = [...state.rows].sort((a, b) => {
    const x = a.cells[col.id] || '', y = b.cells[col.id] || '';
    if (!x && !y) return 0;
    if (!x) return 1;
    if (!y) return -1;
    return collator.compare(x, y) * factor;
  });
  return { ...state, rows };
}

// ---------- finding ----------
export function findMatches(state, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [];
  const hits = [];
  for (let r = 0; r <= state.rows.length; r++) {
    for (let c = 0; c < state.columns.length; c++) if (cellText(state, r, c).toLowerCase().includes(q)) hits.push({ r, c });
  }
  return hits;
}

// ---------- history ----------
export function createHistory(limit = 100) {
  const past = [], future = [];
  return {
    push(state) { past.push(state); if (past.length > limit) past.shift(); future.length = 0; },
    undo(current) { if (!past.length) return null; future.push(current); return past.pop(); },
    redo(current) { if (!future.length) return null; past.push(current); return future.pop(); },
    get canUndo() { return past.length > 0; },
    get canRedo() { return future.length > 0; },
    clear() { past.length = 0; future.length = 0; }
  };
}
