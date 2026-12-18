import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../public/js/grid.js';
import { repairGrid, lookFromGrid, LOOK } from '../public/js/masterlist-look.js';
import { exportXlsx, importXlsx } from '../public/js/xlsx-io.js';

let ExcelJS = null;
try { ExcelJS = (await import('exceljs')).default; } catch { /* optional */ }
const skip = ExcelJS ? false : 'exceljs is not installed';

// What reading the Google Sheets PDF gives: titles and labels cut into pieces.
const HEAD = ['', 'POSITION', 'FULL NAME', 'DATE OF BAPTISM', 'CHURCH ID NUMBER', 'DATE OF BIRTH', 'COMPLETE ADDRESS', 'PHONE NUMBER', 'EMAIL ADDRESS', 'STATUS'];
const pdfGrid = () => [
  ['', '', '', 'CAMARINES', '', 'NORTE PROVINCE', '- MASTERLIST', '', '', ''],
  ['REGIONAL', 'PRESIDENT:', 'BRO. NIÑO MEDRANO', '', '', '', '', 'TOTAL: 54', 'NUMBER OF ACTIVE NUMBER', 'OF INACTIVE'],
  ['', '', '', '', '', '', '', 'CITY: 3', '3', '0'],
  ['', '', '', '', '', 'ZONE', '1', '', '', ''],
  HEAD,
  ['1', 'CITY', 'Rochelyn Simbajon', '/', '/', 'July 1, 1999', 'Daet', '9102378824', '/', 'ACTIVE'],
  ['2', 'LOCALE', 'Melojean Salgan', '/', '/', 'July 2, 1999', 'Daet', '9386521942', '/', 'INACTIVE'],
  [],
  ['', '', '', '', '', 'ZONE', '2', '', '', ''],
  HEAD,
  ['1', 'CITY', 'Klyde Asis', '/', '/', 'July 3, 1999', 'Labo', '9079201828', '/', 'ACTIVE']
];

test('repairGrid joins the pieces of the title, labels, zone names and the split header', () => {
  const g = repairGrid(pdfGrid());
  assert.equal(g[0][0], 'CAMARINES NORTE PROVINCE - MASTERLIST');
  assert.equal(g[1][0], 'REGIONAL PRESIDENT:'); assert.equal(g[1][1], '');
  assert.equal(g[1][8], 'NUMBER OF ACTIVE'); assert.equal(g[1][9], 'NUMBER OF INACTIVE');
  assert.equal(g[3][0], 'ZONE 1'); assert.equal(g[8][0], 'ZONE 2');
});

test('plain grids that are not masterlists are left alone', () => {
  const grid = [['Item', 'Qty'], ['Chairs', '4']];
  assert.deepEqual(repairGrid(grid), grid);
  const st = lookFromGrid(grid);
  assert.equal(st.sheets[0].valid.length, 0); assert.equal(st.styles.length, 1);
});

test('lookFromGrid paints the green masterlist and adds a STATUS dropdown per zone', () => {
  const st = lookFromGrid(pdfGrid()), sh = st.sheets[0];
  const s = (r, c) => G.styleOf(st, G.getCell(sh, r, c));
  assert.equal(s(0, 0).bg, LOOK.title); assert.equal(s(0, 0).c, '#ffffff');
  assert.equal(s(3, 0).bg, LOOK.band);
  assert.equal(s(4, 2).bg, LOOK.head); assert.equal(s(4, 2).b, true);
  assert.equal(s(5, 2).bd, true); assert.equal(s(5, 2).bg, undefined);
  assert.equal(s(1, 0).bg, LOOK.head);
  assert.deepEqual(sh.merges.filter(m => m[1] === 0 && m[3] === 9).map(m => m[0]), [0, 3, 8]);
  assert.deepEqual(sh.valid.map(v => v.range), [[5, 9, 6, 9], [10, 9, 10, 9]]);
  assert.deepEqual(sh.valid[0].list, ['ACTIVE', 'INACTIVE']);
  assert.equal(sh.colW[6], 360);
});

test('a STATUS column with other words does not become a dropdown', () => {
  const g = pdfGrid(); g[5][9] = 'On leave';
  assert.equal(lookFromGrid(g).sheets[0].valid.length, 1);
});

test('chip colors come from the words', () => {
  assert.equal(G.chipTone('ACTIVE').c, '#11734b'); assert.equal(G.chipTone('Inactive').c, '#b10202');
  assert.notEqual(G.chipTone('Maybe', 0).c, G.chipTone('ACTIVE').c);
});

test('export writes colored chip rules and the dropdown, and import reads the dropdown back', { skip }, async () => {
  const st = lookFromGrid(pdfGrid());
  const buffer = await exportXlsx(ExcelJS, st, null);
  const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buffer);
  const ws = wb.worksheets[0];
  const cf = ws.conditionalFormattings.flatMap(c => c.rules.map(r => ({ ref: c.ref, f: r.formulae[0], fg: r.style.font.color.argb })));
  assert.ok(cf.some(x => x.ref === 'J6:J7' && x.f === '"ACTIVE"' && x.fg === 'FF11734B'));
  assert.ok(cf.some(x => x.ref === 'J6:J7' && x.f === '"INACTIVE"' && x.fg === 'FFB10202'));
  const { state: back } = await importXlsx(ExcelJS, buffer);
  const a = back.sheets[0];
  assert.deepEqual(G.validationAt(a, 5, 9).list, ['ACTIVE', 'INACTIVE']);
  assert.equal(G.styleOf(back, G.getCell(a, 0, 0)).bg, LOOK.title);
  assert.equal(G.styleOf(back, G.getCell(a, 4, 2)).bg, LOOK.head);
  assert.equal(G.rawText(a, 6, 9), 'INACTIVE');
});
