// Gives a plain imported masterlist (PDF, CSV, pasted cells) the same green look it has in Google Sheets:
// dark green title, green zone bands, light green header rows, bordered rows and a STATUS dropdown.
// Pure functions, no page code, so they can be tested on their own.
import { fromGrid, styleIndex, key } from './grid.js';

export const LOOK = { title: '#274e13', band: '#38761d', head: '#b6d7a8', white: '#ffffff' };
const WIDTHS = {
  '#': 50, 'POSITION': 190, 'FULL NAME': 210, 'DATE OF BAPTISM': 160, 'CHURCH ID NUMBER': 185, 'DATE OF BIRTH': 160,
  'COMPLETE ADDRESS': 360, 'PHONE NUMBER': 150, 'EMAIL ADDRESS': 250, 'STATUS': 205
};
const isStatus = t => /^status$/i.test(String(t).trim());
const isHeaderRow = row => row.filter(Boolean).length >= 3 && row.some(t => /^(full name|position)$/i.test(String(t).trim()));
const filled = row => row.filter(Boolean);

// Fixes what reading a PDF breaks: titles and labels cut into pieces, a header split over two cells.
export function repairGrid(grid) {
  const rows = grid.map(r => r.map(x => String(x ?? '').trim()));
  const first = rows.findIndex(isHeaderRow);
  if (first < 0 || !rows.some(r => r.some(isStatus))) return rows;
  rows.forEach((row, i) => {
    const parts = filled(row);
    if (/^zone$/i.test(parts[0] || '') && parts.length <= 3) { row.fill(''); row[0] = parts.join(' ').toUpperCase(); return; }
    if (i >= first) return;
    if (i === 0 && parts.length > 1 && !parts.some(p => p.includes(':'))) { row.fill(''); row[0] = parts.join(' '); return; }
    if (row[0] && row[1].endsWith(':') && !row[0].endsWith(':') && row[2]) { row[0] = `${row[0]} ${row[1]}`; row[1] = ''; }
    if (/^NUMBER OF ACTIVE NUMBER$/i.test(row[8] || '') && /^OF INACTIVE$/i.test(row[9] || '')) { row[8] = 'NUMBER OF ACTIVE'; row[9] = 'NUMBER OF INACTIVE'; }
  });
  return rows;
}

// state (one sheet of text) -> the same sheet with colors, borders, merged bands, widths and the STATUS dropdown.
export function applyLook(state0) {
  let state = state0;
  const sheet = { ...state.sheets[0], cells: { ...state.sheets[0].cells }, merges: [...state.sheets[0].merges], colW: { ...state.sheets[0].colW }, rowH: { ...state.sheets[0].rowH }, valid: [...state.sheets[0].valid] };
  const text = (r, c) => sheet.cells[key(r, c)]?.v || '';
  let maxRow = -1, maxCol = 0;
  for (const k of Object.keys(sheet.cells)) { const [r, c] = k.split(',').map(Number); maxRow = Math.max(maxRow, r); maxCol = Math.max(maxCol, c); }
  const rowText = r => Array.from({ length: maxCol + 1 }, (_, c) => text(r, c));
  const headers = [];
  for (let r = 0; r <= maxRow; r++) if (isHeaderRow(rowText(r))) headers.push(r);
  if (!headers.length) return state0;

  const paint = (r, c, style) => {
    const res = styleIndex(state, style); state = res.state;
    const cell = sheet.cells[key(r, c)] || (sheet.cells[key(r, c)] = {});
    if (res.index) cell.s = res.index;
  };
  const band = (r, bg, fg, height, size) => {
    for (let c = 0; c <= maxCol; c++) paint(r, c, { bg, c: fg, b: true, al: 'c', va: 'm', bd: true, sz: size });
    sheet.merges.push([r, 0, r, maxCol]); sheet.rowH[r] = height;
  };

  const firstHeader = headers[0];
  for (let r = 0; r < firstHeader; r++) {
    const parts = rowText(r).filter(Boolean);
    if (!parts.length) continue;
    if (r === 0 && parts.length === 1 && !parts[0].includes(':')) { band(r, LOOK.title, LOOK.white, 44, 16); continue; }
    if (text(r, 0).endsWith(':') && text(r, 2)) {   // "REGIONAL PRESIDENT:  BRO. NAME"
      for (const c of [0, 1]) paint(r, c, { bg: LOOK.head, b: true, va: 'm' });
      paint(r, 2, { bg: LOOK.head, va: 'm' });
      sheet.merges.push([r, 0, r, 1]);
    }
    const lead = rowText(r).findIndex((t, c) => c >= 7 && t);   // the Total / Active / Inactive table
    if (lead >= 7) {
      const head = /^NUMBER OF/i.test(text(r, 8)) || /^TOTAL:/i.test(text(r, lead));
      for (let c = 7; c <= Math.min(maxCol, 9); c++) paint(r, c, head ? { bg: LOOK.head, b: true, al: c === 7 ? '' : 'c', va: 'm', bd: true } : { al: c === 7 ? '' : 'c', va: 'm', bd: true });
    }
  }

  headers.forEach((h, i) => {
    let end = h;
    const limit = i + 1 < headers.length ? headers[i + 1] : maxRow + 1;
    for (let r = h + 1; r < limit; r++) {
      const parts = rowText(r).filter(Boolean);
      if (!parts.length) break;
      if (parts.length === 1 && /^zone\b/i.test(parts[0])) break;
      end = r;
    }
    if (h > 0 && parts0(h - 1) === 1 && /^zone\b/i.test(rowText(h - 1).find(Boolean) || '')) band(h - 1, LOOK.band, LOOK.white, 30, 12);
    for (let c = 0; c <= maxCol; c++) paint(h, c, { bg: LOOK.head, b: true, al: 'c', va: 'm', bd: true });
    sheet.rowH[h] = 32;
    for (let r = h + 1; r <= end; r++) for (let c = 0; c <= maxCol; c++) paint(r, c, { al: 'c', va: 'm', bd: true });
    rowText(h).forEach((t, c) => {
      if (isStatus(t) && end > h) {
        const values = new Set(); for (let r = h + 1; r <= end; r++) values.add(text(r, c).toUpperCase());
        const ok = [...values].every(v => !v || v === 'ACTIVE' || v === 'INACTIVE');
        if (ok) sheet.valid.push({ range: [h + 1, c, end, c], list: ['ACTIVE', 'INACTIVE'] });
      }
    });
  });
  function parts0(r) { return rowText(r).filter(Boolean).length; }

  // column widths from the header names of the first table
  rowText(firstHeader).forEach((t, c) => { const w = WIDTHS[t.toUpperCase()]; if (w) sheet.colW[c] = w; });
  if (!text(firstHeader, 0)) sheet.colW[0] = WIDTHS['#'];
  return { ...state, sheets: [sheet, ...state.sheets.slice(1)] };
}

// Plain text grid -> a styled one-sheet spreadsheet.
export const lookFromGrid = grid => applyLook(fromGrid(repairGrid(grid)));
