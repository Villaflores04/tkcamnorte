// Excel (.xlsx) in and out, so a file from Google Sheets (File > Download > Microsoft Excel) opens here
// looking the same, and a file saved here opens back in Google Sheets or Excel.
// Kept: values, formulas, bold/italic/underline, text and fill colors, alignment, borders, merged cells,
// column widths, row heights, dropdown lists and every sheet. Dropdown choices keep their colors (green ACTIVE, red INACTIVE) through conditional rules. Not kept: images, charts.
import { newId, key, LIMITS, DEFAULTS, colLetter, styleIndex, normalize, chipTone } from './grid.js';
import { colIndex, formatNumber } from './formula.js';

let loading = null;
// The ExcelJS library is loaded only when someone imports or exports, so pages stay light.
export function loadExcelJS() {
  if (globalThis.ExcelJS) return Promise.resolve(globalThis.ExcelJS);
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdnjs.cloudflare.com/ajax/libs/exceljs/4.4.0/exceljs.min.js';
      script.onload = () => (globalThis.ExcelJS ? resolve(globalThis.ExcelJS) : reject(new Error('The Excel library did not start.')));
      script.onerror = () => { loading = null; reject(new Error('Could not load the Excel library. Check your connection and try again.')); };
      document.head.appendChild(script);
    });
  }
  return loading;
}

// ---------- colors ----------
const THEME = ['#ffffff', '#000000', '#e7e6e6', '#44546a', '#4472c4', '#ed7d31', '#a5a5a5', '#ffc000', '#5b9bd5', '#70ad47'];
const hex2 = n => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0');
function tint(color, amount) {
  if (!amount) return color;
  const [r, g, b] = [1, 3, 5].map(i => parseInt(color.slice(i, i + 2), 16));
  const f = amount > 0 ? v => v + (255 - v) * amount : v => v * (1 + amount);
  return `#${hex2(f(r))}${hex2(f(g))}${hex2(f(b))}`;
}
function colorOf(c) {
  if (!c) return null;
  if (typeof c.argb === 'string' && /^[0-9a-f]{6,8}$/i.test(c.argb)) return `#${c.argb.slice(-6).toLowerCase()}`;
  if (Number.isInteger(c.theme) && THEME[c.theme]) return tint(THEME[c.theme], c.tint || 0);
  return null;
}
const hexArgb = hex => `FF${hex.slice(1).toUpperCase()}`;

// ---------- reading ----------
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
function formatDate(d, fmt = '') {
  const y = d.getUTCFullYear(), m = d.getUTCMonth(), day = d.getUTCDate();
  const f = fmt.toLowerCase();
  if (f.includes('mmmm')) return `${MONTHS[m]} ${day}, ${y}`;
  if (f.includes('mmm')) return `${MONTHS[m].slice(0, 3)} ${day}, ${y}`;
  if (/^(\[.*\])?d{1,2}[\/.-]m{1,2}/.test(f)) return `${String(day).padStart(2, '0')}/${String(m + 1).padStart(2, '0')}/${y}`;
  if (f.startsWith('yyyy')) return `${y}-${String(m + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return `${m + 1}/${day}/${y}`;
}
function formatNumberWith(n, fmt = '') {
  const f = fmt.replace(/\[[^\]]*\]/g, '').replace(/_.|\\./g, '').replace(/"/g, '');
  let m;
  if ((m = /^0(?:\.(0+))?%$/.exec(f))) return `${(n * 100).toFixed(m[1] ? m[1].length : 0)}%`;
  if ((m = /^#?,?#*0(?:\.(0+))?$/.exec(f))) {
    const fixed = n.toFixed(m[1] ? m[1].length : 0);
    return f.includes(',') ? Number(fixed).toLocaleString('en-US', { minimumFractionDigits: m[1] ? m[1].length : 0 }) : fixed;
  }
  if ((m = /^(0{2,})$/.exec(f))) return String(Math.round(n)).padStart(m[1].length, '0');
  return formatNumber(n);
}
function textOf(value, fmt) {
  if (value == null) return '';
  if (value instanceof Date) return formatDate(value, fmt);
  if (typeof value === 'number') return formatNumberWith(value, fmt);
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  if (typeof value === 'string') return value;
  if (value.richText) return value.richText.map(p => p.text).join('');
  if (value.error) return value.error;
  if ('result' in value) return textOf(value.result, fmt);
  if (value.text !== undefined) return textOf(value.text, fmt);
  return '';
}
function styleOfCell(cell) {
  const s = {}, font = cell.font || {}, fill = cell.fill, al = cell.alignment || {}, border = cell.border || {};
  if (font.bold) s.b = true;
  if (font.italic) s.i = true;
  if (font.underline) s.u = true;
  const fc = colorOf(font.color);
  if (fc && fc !== '#000000') s.c = fc;
  if (font.size && ![10, 11].includes(Math.round(font.size))) s.sz = Math.max(6, Math.min(72, Math.round(font.size)));
  if (fill && fill.type === 'pattern' && fill.pattern === 'solid') { const bg = colorOf(fill.fgColor); if (bg && bg !== '#ffffff') s.bg = bg; }
  if (['center', 'centerContinuous'].includes(al.horizontal)) s.al = 'c'; else if (al.horizontal === 'right') s.al = 'r';
  if (al.vertical === 'top') s.va = 't'; else if (al.vertical === 'bottom') s.va = 'b'; else if (al.vertical === 'middle' || al.vertical === 'center') s.va = 'm';
  if (al.wrapText) s.wrap = true;
  if (['top', 'left', 'bottom', 'right'].some(side => border[side] && border[side].style)) s.bd = true;
  return s;
}
const A1 = text => { const m = /^\$?([A-Z]{1,3})\$?(\d+)$/.exec(text); return m ? [+m[2] - 1, colIndex(m[1])] : null; };
function areaOf(text) {
  const [a, b] = text.split(':'), p = A1(a), q = A1(b || a);
  return p && q ? normalize([p[0], p[1], q[0], q[1]]) : null;
}

// Returns { state, notes: [text] }.
export async function importXlsx(ExcelJS, buffer) {
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buffer);
  let state = { sheets: [], styles: [{}] };
  const notes = [];
  wb.eachSheet(ws => {
    if (ws.state && ws.state !== 'visible') return;
    if (state.sheets.length >= LIMITS.sheets) { notes.push(`Only the first ${LIMITS.sheets} sheets were imported.`); return; }
    const rowsUsed = Math.min(ws.rowCount || 0, LIMITS.rows), colsUsed = Math.min(ws.columnCount || 0, LIMITS.cols);
    if ((ws.rowCount || 0) > LIMITS.rows || (ws.columnCount || 0) > LIMITS.cols) notes.push(`"${ws.name}" is larger than ${LIMITS.rows} rows or ${LIMITS.cols} columns, so the rest was cut off.`);
    const sheet = { id: newId(), name: String(ws.name).slice(0, LIMITS.name), rows: Math.min(LIMITS.rows, Math.max(DEFAULTS.rows, rowsUsed + 20)), cols: Math.min(LIMITS.cols, Math.max(DEFAULTS.cols, colsUsed + 2)), cells: {}, merges: [], colW: {}, rowH: {}, valid: [] };
    const cache = new Map();
    const styleFor = cell => {
      const st = styleOfCell(cell), k = JSON.stringify(st);
      if (!cache.has(k)) { const res = styleIndex(state, st); state = res.state; cache.set(k, res.index); }
      return cache.get(k);
    };
    const mergeList = Object.values(ws._merges || {}).map(m => m.model).filter(Boolean);
    for (const m of mergeList) { const rg = [m.top - 1, m.left - 1, m.bottom - 1, m.right - 1]; if (rg[2] < sheet.rows && rg[3] < sheet.cols && (rg[0] !== rg[2] || rg[1] !== rg[3])) sheet.merges.push(rg); }
    ws.eachRow({ includeEmpty: true }, (row, r0) => {
      const r = r0 - 1;
      if (r >= sheet.rows) return;
      if (row.height) sheet.rowH[r] = Math.max(16, Math.min(400, Math.round(row.height * 4 / 3)));
      row.eachCell({ includeEmpty: true }, (cell, c0) => {
        const c = c0 - 1;
        if (c >= sheet.cols) return;
        if (cell.isMerged && cell.master && cell.master.address !== cell.address) return;
        const out = {}, raw = cell.value, fmt = cell.numFmt;
        if (raw && typeof raw === 'object' && raw.formula) { out.f = `=${raw.formula}`.slice(0, 1000); out.v = textOf(raw.result, fmt).slice(0, LIMITS.cell); }
        else out.v = textOf(raw, fmt).slice(0, LIMITS.cell);
        const s = styleFor(cell);
        if (s) out.s = s;
        if (!out.v) delete out.v;
        if (Object.keys(out).length) sheet.cells[key(r, c)] = out;
      });
    });
    for (let c = 1; c <= sheet.cols; c++) { const col = ws.getColumn(c); if (col && col.width) sheet.colW[c - 1] = Math.max(30, Math.min(600, Math.round(col.width * 7 + 5))); }
    // dropdown lists
    try {
      const model = ws.dataValidations?.model || {};
      const lists = new Map();
      for (const [address, dv] of Object.entries(model)) {
        if (dv?.type !== 'list' || !dv.formulae?.length) continue;
        const f = String(dv.formulae[0]);
        let items = [];
        if (/^".*"$/.test(f)) items = f.slice(1, -1).split(',').map(x => x.trim());
        else { // a range on this or another sheet
          const m = /^(?:'?([^'!]+)'?!)?(\$?[A-Z]+\$?\d+(?::\$?[A-Z]+\$?\d+)?)$/.exec(f);
          const from = m && (m[1] ? wb.getWorksheet(m[1]) : ws), area = m && areaOf(m[2]);
          if (from && area) for (let r = area[0]; r <= area[2]; r++) for (let c = area[1]; c <= area[3]; c++) { const t = textOf(from.getCell(r + 1, c + 1).value).trim(); if (t) items.push(t); }
        }
        items = items.filter(Boolean).slice(0, 50);
        if (!items.length) continue;
        const k = items.join('\u0001');
        if (!lists.has(k)) lists.set(k, { items, cells: [] });
        for (const part of address.split(/\s+/)) { const area = areaOf(part); if (area) lists.get(k).cells.push(area); }
      }
      for (const { items, cells } of lists.values()) for (const rg of mergeAreas(cells)) if (rg[2] < sheet.rows && rg[3] < sheet.cols && sheet.valid.length < 300) sheet.valid.push({ range: rg, list: items });
    } catch { notes.push(`Dropdown lists in "${ws.name}" could not be read.`); }
    state = { ...state, sheets: [...state.sheets, sheet] };
  });
  if (!state.sheets.length) throw new Error('That Excel file has no sheets.');
  return { state, notes };
}
// Single cells that belong together in one column become one range, so a dropdown on 1,000 cells stays small.
function mergeAreas(areas) {
  const sorted = [...areas].sort((a, b) => a[1] - b[1] || a[3] - b[3] || a[0] - b[0]);
  const out = [];
  for (const a of sorted) {
    const last = out[out.length - 1];
    if (last && last[1] === a[1] && last[3] === a[3] && a[0] <= last[2] + 1) last[2] = Math.max(last[2], a[2]);
    else out.push([...a]);
  }
  return out;
}

// ---------- writing ----------
const PLAIN_NUMBER = /^-?(?:0|[1-9]\d{0,14})(?:\.\d{1,10})?$/;
// state + evaluator (from formula.js) -> an ArrayBuffer holding the .xlsx file
export async function exportXlsx(ExcelJS, state, evaluator) {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'TK Cam Norte';
  state.sheets.forEach((sheet, si) => {
    const ws = wb.addWorksheet(sheet.name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31) || `Sheet${si + 1}`);
    for (let c = 0; c < sheet.cols; c++) ws.getColumn(c + 1).width = ((sheet.colW[c] ?? DEFAULTS.colW) - 5) / 7;
    for (const [r, px] of Object.entries(sheet.rowH)) ws.getRow(+r + 1).height = px * 3 / 4;
    const paint = (cell, style) => {
      if (!style) return;
      const font = {};
      if (style.b) font.bold = true; if (style.i) font.italic = true; if (style.u) font.underline = true;
      if (style.c) font.color = { argb: hexArgb(style.c) };
      if (style.sz) font.size = style.sz;
      if (Object.keys(font).length) cell.font = font;
      if (style.bg) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: hexArgb(style.bg) } };
      const al = {};
      if (style.al) al.horizontal = style.al === 'c' ? 'center' : 'right';
      if (style.va) al.vertical = style.va === 't' ? 'top' : style.va === 'b' ? 'bottom' : 'middle';
      if (style.wrap) al.wrapText = true;
      if (Object.keys(al).length) cell.alignment = al;
      if (style.bd) { const side = { style: 'thin', color: { argb: 'FF000000' } }; cell.border = { top: side, left: side, bottom: side, right: side }; }
    };
    for (const [k, cell] of Object.entries(sheet.cells)) {
      const [r, c] = k.split(',').map(Number), xc = ws.getCell(r + 1, c + 1);
      if (cell.f) { const result = evaluator ? evaluator.value(si, r, c) : cell.v; xc.value = { formula: cell.f.slice(1), result: typeof result === 'object' ? String(result) : result }; }
      else if (cell.v !== undefined) xc.value = PLAIN_NUMBER.test(cell.v) ? Number(cell.v) : cell.v;
      paint(xc, state.styles[cell.s || 0]);
    }
    for (const [r1, c1, r2, c2] of sheet.merges) {
      const anchor = state.styles[sheet.cells[key(r1, c1)]?.s || 0];
      for (let r = r1; r <= r2; r++) for (let c = c1; c <= c2; c++) if (r !== r1 || c !== c1) paint(ws.getCell(r + 1, c + 1), anchor);
      ws.mergeCells(r1 + 1, c1 + 1, r2 + 1, c2 + 1);
    }
    for (const { range: [r1, c1, r2, c2], list } of sheet.valid) {
      const literal = `"${list.join(',').replace(/"/g, '""')}"`;
      if (literal.length > 255) continue;
      for (let r = r1; r <= Math.min(r2, sheet.rows - 1); r++) for (let c = c1; c <= c2; c++) ws.getCell(r + 1, c + 1).dataValidation = { type: 'list', allowBlank: true, formulae: [literal], showErrorMessage: true };
      // the colored chips: one rule per choice, so Google Sheets and Excel color ACTIVE green and INACTIVE red
      const ref = `${colLetter(c1)}${r1 + 1}:${colLetter(c2)}${Math.min(r2, sheet.rows - 1) + 1}`;
      list.forEach((item, i) => {
        const tone = chipTone(item, i);
        ws.addConditionalFormatting({ ref, rules: [{ type: 'cellIs', operator: 'equal', formulae: [`"${item.replace(/"/g, '""')}"`], priority: i + 1, style: { font: { color: { argb: hexArgb(tone.c) }, bold: true }, fill: { type: 'pattern', pattern: 'solid', bgColor: { argb: hexArgb(tone.bg) } } } }] });
      });
    }
  });
  return wb.xlsx.writeBuffer();
}
void colLetter;
