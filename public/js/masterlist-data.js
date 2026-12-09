// Masterlist data helpers: parsing pasted/imported sheets, merging, searching, sorting, exporting.
// No DOM here, so everything can be tested on its own.
//
// Shape used everywhere:
//   columns: [{ id, name }]
//   rows:    [{ id, cells: { [columnId]: 'text' } }]

export const LIMITS = { rows: 5000, columns: 40, cell: 500, name: 80 };

let counter = 0;
export function newId() {
  counter += 1;
  return Date.now().toString(36).slice(-5) + counter.toString(36) + Math.random().toString(36).slice(2, 5);
}

// Splits text into a grid. Handles quoted cells, doubled quotes and line breaks inside quotes.
export function parseDelimited(text, delimiter) {
  const source = String(text ?? '').replace(/^﻿/, '');
  const sep = delimiter || detectDelimiter(source);
  const grid = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (quoted) {
      if (ch === '"') { if (source[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && source[i + 1] === '\n') i++;
      row.push(cell); grid.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); grid.push(row); }
  return grid;
}

// Google Sheets copies as tab-separated text; downloaded CSV uses commas (sometimes semicolons).
export function detectDelimiter(text) {
  const firstLine = String(text).split(/\r?\n/, 1)[0] || '';
  const counts = { '\t': 0, ',': 0, ';': 0 };
  let quoted = false;
  for (const ch of firstLine) { if (ch === '"') quoted = !quoted; else if (!quoted && ch in counts) counts[ch]++; }
  return Object.entries(counts).sort((a, b) => b[1] - a[1])[0][1] > 0 ? Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0] : ',';
}

const clean = value => String(value ?? '').replace(/ /g, ' ').trim().slice(0, LIMITS.cell);

// Grid of text -> columns and rows. Drops empty rows and empty columns, makes header names unique.
export function tableFromGrid(grid, { header = true } = {}) {
  const cells = (grid || []).map(r => r.map(clean));
  const width = Math.max(0, ...cells.map(r => r.length));
  const used = [];
  for (let c = 0; c < width; c++) if (cells.some((r, i) => (header && i === 0 ? false : true) && r[c])) used.push(c);
  const headerRow = header && cells.length ? cells[0] : [];
  // A column with a header name but no data is still kept.
  if (header) for (let c = 0; c < width; c++) if (headerRow[c] && !used.includes(c)) used.push(c);
  used.sort((a, b) => a - b);
  const seen = new Map();
  const columns = used.slice(0, LIMITS.columns).map((c, i) => {
    let name = (header && headerRow[c]) || `Column ${i + 1}`;
    const key = name.toLowerCase();
    const count = (seen.get(key) || 0) + 1; seen.set(key, count);
    if (count > 1) name = `${name} ${count}`;
    return { id: newId(), name: name.slice(0, LIMITS.name), source: c };
  });
  const body = header ? cells.slice(1) : cells;
  const rows = body.filter(r => r.some(Boolean)).slice(0, LIMITS.rows).map(r => {
    const out = {};
    for (const col of columns) out[col.id] = r[col.source] || '';
    return { id: newId(), cells: out };
  });
  return { columns: columns.map(({ id, name }) => ({ id, name })), rows };
}

// Replace everything, or add the imported rows under the existing columns (matched by name).
export function mergeImport(current, imported, mode) {
  if (mode !== 'append' || !current.columns.length) return { columns: imported.columns, rows: imported.rows };
  const byName = new Map(current.columns.map(c => [c.name.toLowerCase(), c]));
  const columns = [...current.columns];
  const map = new Map();
  for (const col of imported.columns) {
    let target = byName.get(col.name.toLowerCase());
    if (!target && columns.length < LIMITS.columns) { target = { id: newId(), name: col.name }; columns.push(target); byName.set(col.name.toLowerCase(), target); }
    if (target) map.set(col.id, target.id);
  }
  const added = imported.rows.map(r => {
    const cells = {};
    for (const [from, to] of map) cells[to] = r.cells[from] || '';
    return { id: newId(), cells };
  });
  return { columns, rows: [...current.rows, ...added].slice(0, LIMITS.rows) };
}

export function filterRows(rows, columns, query) {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return rows;
  return rows.filter(r => columns.some(c => (r.cells[c.id] || '').toLowerCase().includes(q)));
}

// Numbers sort as numbers, text sorts naturally (Item 2 before Item 10). Empty cells go last.
export function sortRows(rows, columnId, direction = 'asc') {
  if (!columnId) return rows;
  const factor = direction === 'desc' ? -1 : 1;
  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  return [...rows].sort((a, b) => {
    const x = a.cells[columnId] || '', y = b.cells[columnId] || '';
    if (!x && !y) return 0;
    if (!x) return 1;
    if (!y) return -1;
    return collator.compare(x, y) * factor;
  });
}

export function toGrid(columns, rows) {
  return [columns.map(c => c.name), ...rows.map(r => columns.map(c => r.cells[c.id] || ''))];
}

// UTF-8 with a byte-order mark so Excel and Google Sheets read names with accents correctly.
export function toCsv(columns, rows) {
  const quote = v => /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
  return '﻿' + toGrid(columns, rows).map(r => r.map(quote).join(',')).join('\r\n') + '\r\n';
}

export function exportName(extension, now = new Date()) {
  const day = new Date(now.getTime() + 8 * 3600 * 1000).toISOString().slice(0, 10);
  return `masterlist-${day}.${extension}`;
}
