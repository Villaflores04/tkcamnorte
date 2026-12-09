// Checks and cleans a spreadsheet (workbook) sent by the browser before it is stored.
// Shape: see public/js/grid.js.
export const LIMITS = { sheets: 20, rows: 5000, cols: 60, cell: 500, formula: 1000, name: 60, styles: 300, cells: 150000, merges: 3000, valid: 300, listItems: 50, listItem: 100 };
const ID = /^[A-Za-z0-9_-]{1,24}$/;
const HEX = /^#[0-9a-fA-F]{6}$/;
const int = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

function cleanStyle(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const s = {};
  for (const k of ['b', 'i', 'u', 'wrap', 'bd']) if (raw[k] === true) s[k] = true;
  for (const k of ['c', 'bg']) if (typeof raw[k] === 'string' && HEX.test(raw[k])) s[k] = raw[k].toLowerCase();
  if (['c', 'r'].includes(raw.al)) s.al = raw.al;
  if (['t', 'm', 'b'].includes(raw.va)) s.va = raw.va;
  if (int(raw.sz, 6, 72)) s.sz = raw.sz;
  return s;
}
const range = (rg, rows, cols) => (Array.isArray(rg) && rg.length === 4 && int(rg[0], 0, rows - 1) && int(rg[1], 0, cols - 1) && int(rg[2], rg[0], rows - 1) && int(rg[3], rg[1], cols - 1) ? rg.map(Number) : null);

// Returns { value } or { error }.
export function cleanWorkbook(input) {
  if (!input || !Array.isArray(input.sheets) || !Array.isArray(input.styles)) return { error: 'The spreadsheet is not in the expected format.' };
  if (!input.sheets.length || input.sheets.length > LIMITS.sheets) return { error: `Use between 1 and ${LIMITS.sheets} sheets.` };
  if (input.styles.length > LIMITS.styles) return { error: 'The spreadsheet uses too many different formats.' };
  const styles = input.styles.map(cleanStyle);
  if (styles.some(s => !s)) return { error: 'The spreadsheet has an invalid format entry.' };
  if (styles.length === 0 || Object.keys(styles[0]).length) styles.unshift({});

  const ids = new Set(), names = new Set(), sheets = [];
  let totalCells = 0;
  const shift = styles.length - input.styles.length;   // (0 normally)
  for (const raw of input.sheets) {
    const id = String(raw?.id ?? ''), name = String(raw?.name ?? '').replace(/\s+/g, ' ').trim().slice(0, LIMITS.name);
    if (!ID.test(id) || ids.has(id)) return { error: 'A sheet has an invalid or repeated id. Reload the page and try again.' };
    if (!name || names.has(name.toLowerCase())) return { error: 'Every sheet needs its own name.' };
    if (!int(raw.rows, 1, LIMITS.rows) || !int(raw.cols, 1, LIMITS.cols)) return { error: `A sheet can have up to ${LIMITS.rows} rows and ${LIMITS.cols} columns.` };
    ids.add(id); names.add(name.toLowerCase());

    const cells = {};
    for (const [k, cell] of Object.entries(raw.cells && typeof raw.cells === 'object' ? raw.cells : {})) {
      const m = /^(\d{1,4}),(\d{1,2})$/.exec(k);
      if (!m || +m[1] >= raw.rows || +m[2] >= raw.cols) return { error: 'A cell is outside its sheet.' };
      const out = {};
      if (typeof cell?.v === 'string' && cell.v) out.v = cell.v.slice(0, LIMITS.cell);
      if (typeof cell?.f === 'string' && cell.f.startsWith('=') && cell.f.length > 1) out.f = cell.f.slice(0, LIMITS.formula);
      if (cell?.s !== undefined && cell.s !== 0) { if (!int(cell.s, 0, styles.length - 1 - shift)) return { error: 'A cell uses an unknown format.' }; out.s = cell.s + shift; }
      if (Object.keys(out).length) { cells[k] = out; totalCells++; }
    }
    if (totalCells > LIMITS.cells) return { error: 'The spreadsheet is too large. Remove some cells.' };

    if (!Array.isArray(raw.merges ?? []) || (raw.merges ?? []).length > LIMITS.merges) return { error: 'Too many merged cells.' };
    const merges = [];
    for (const rg of raw.merges ?? []) { const ok = range(rg, raw.rows, raw.cols); if (!ok) return { error: 'A merged cell is outside its sheet.' }; merges.push(ok); }

    const sizes = (obj, max, lo, hi) => {
      const out = {};
      for (const [k, v] of Object.entries(obj && typeof obj === 'object' ? obj : {})) { if (!int(+k, 0, max - 1) || !Number.isFinite(v)) continue; out[k] = Math.max(lo, Math.min(hi, Math.round(v))); }
      return out;
    };
    if (!Array.isArray(raw.valid ?? []) || (raw.valid ?? []).length > LIMITS.valid) return { error: 'Too many dropdown lists.' };
    const valid = [];
    for (const v of raw.valid ?? []) {
      const rg = range(v?.range, raw.rows, raw.cols);
      const list = Array.isArray(v?.list) ? v.list.map(x => String(x).trim().slice(0, LIMITS.listItem)).filter(Boolean).slice(0, LIMITS.listItems) : [];
      if (!rg) return { error: 'A dropdown list is outside its sheet.' };
      if (list.length) valid.push({ range: rg, list });
    }
    sheets.push({ id, name, rows: raw.rows, cols: raw.cols, cells, merges, colW: sizes(raw.colW, raw.cols, 30, 600), rowH: sizes(raw.rowH, raw.rows, 16, 400), valid });
  }
  return { value: { sheets, styles } };
}

// What the file cards show without loading the whole file: size and the top-left corner of the first sheet.
export function summarizeWorkbook({ sheets }) {
  const first = sheets[0];
  let rows = 0, cols = 0;
  for (const [k, cell] of Object.entries(first.cells)) {
    if (!cell.v && !cell.f) continue;
    const [r, c] = k.split(',').map(Number);
    rows = Math.max(rows, r + 1); cols = Math.max(cols, c + 1);
  }
  const preview = [];
  for (let r = 0; r < Math.min(rows, 4); r++) { const line = []; for (let c = 0; c < Math.min(cols, 4); c++) line.push(first.cells[`${r},${c}`]?.v || ''); preview.push(line); }
  return { row_count: rows, column_count: cols, preview };
}
