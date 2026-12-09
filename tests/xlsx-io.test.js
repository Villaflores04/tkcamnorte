import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../public/js/grid.js';
import { makeEvaluator } from '../public/js/formula.js';
import { importXlsx, exportXlsx } from '../public/js/xlsx-io.js';

let ExcelJS = null;
try { ExcelJS = (await import('exceljs')).default; } catch { /* the library is optional for the test run */ }
const skip = ExcelJS ? false : 'exceljs is not installed (run: npm i --no-save exceljs@4.4.0)';

function sample() {
  let s = G.newState();
  const set = (r, c, v) => { s = G.setValue(s, 0, r, c, v); };
  set(0, 0, 'CAMARINES NORTE (JULY 2025)'); s = G.applyStyle(s, 0, [0, 0, 0, 3], { b: true, bg: '#a9d08e', al: 'c', sz: 20 }); s = G.mergeCells(s, 0, [0, 0, 0, 3]);
  set(2, 0, 'POSITION'); set(2, 1, 'FULL NAME'); set(2, 2, 'PHONE'); set(2, 3, 'STATUS');
  s = G.applyStyle(s, 0, [2, 0, 2, 3], { b: true, bg: '#274e13', c: '#ffffff', bd: true });
  [['Locale', 'Denieli Aserado', '09850822329', 'ACTIVE'], ['Teen', 'Kean Pantua', '09614647114', 'INACTIVE']].forEach((row, i) => row.forEach((v, c) => set(3 + i, c, v)));
  set(6, 0, '=COUNTIF(D4:D5,"ACTIVE")'); set(6, 1, '=COUNTA(B4:B5)');
  s = G.setValidation(s, 0, [3, 3, 4, 3], ['ACTIVE', 'INACTIVE']);
  s = G.setColWidth(s, 0, 1, 220); s = G.setRowHeight(s, 0, 0, 50);
  s = G.addSheet(s); s = G.setValue(s, 1, 0, 0, '42');
  return s;
}

test('export then import keeps values, formulas, formats, merges, sizes, dropdowns and sheets', { skip }, async () => {
  const state = sample();
  const buffer = await exportXlsx(ExcelJS, state, makeEvaluator(state));
  const { state: back } = await importXlsx(ExcelJS, buffer);
  const a = back.sheets[0];
  assert.equal(back.sheets.length, 2); assert.equal(back.sheets[1].name, 'Sheet2');
  assert.equal(G.rawText(a, 0, 0), 'CAMARINES NORTE (JULY 2025)');
  assert.deepEqual(a.merges, [[0, 0, 0, 3]]);
  assert.deepEqual(G.styleOf(back, G.getCell(a, 0, 0)), { b: true, bg: '#a9d08e', al: 'c', sz: 20 });
  const head = G.styleOf(back, G.getCell(a, 2, 1));
  assert.equal(head.bg, '#274e13'); assert.equal(head.c, '#ffffff'); assert.equal(head.bd, true);
  assert.equal(G.rawText(a, 3, 2), '09850822329');                      // leading zero kept
  assert.equal(G.getCell(a, 6, 0).f, '=COUNTIF(D4:D5,"ACTIVE")');
  assert.equal(G.getCell(a, 6, 0).v, '1');                              // the result travels with the formula
  assert.deepEqual(G.validationAt(a, 4, 3).list, ['ACTIVE', 'INACTIVE']);
  assert.equal(G.validationAt(a, 5, 3), null);
  assert.ok(Math.abs(a.colW[1] - 220) <= 8); assert.ok(Math.abs(a.rowH[0] - 50) <= 2);
  assert.equal(G.rawText(back.sheets[1], 0, 0), '42');
  assert.equal(makeEvaluator(back).display(0, 6, 1), '2');
});

test('a file written by Excel or Google Sheets (theme colors, dates, percent, shared formulas)', { skip }, async () => {
  const wb = new ExcelJS.Workbook(), ws = wb.addWorksheet('MASTERLIST (Updated)');
  ws.getCell('A1').value = new Date(Date.UTC(2023, 0, 20)); ws.getCell('A1').numFmt = 'mmmm d, yyyy';
  ws.getCell('B1').value = 0.25; ws.getCell('B1').numFmt = '0%';
  ws.getCell('C1').value = 5; ws.getCell('C1').numFmt = '0000';
  ws.getCell('D1').value = { text: 'x@gmail.com', hyperlink: 'mailto:x@gmail.com' };
  ws.getCell('E1').value = { richText: [{ text: 'Rich ' }, { text: 'text' }] };
  ws.getCell('A2').fill = { type: 'pattern', pattern: 'solid', fgColor: { theme: 5 } };
  ws.getCell('A2').value = 'themed';
  const { state } = await importXlsx(ExcelJS, await wb.xlsx.writeBuffer());
  const sh = state.sheets[0];
  assert.equal(sh.name, 'MASTERLIST (Updated)');
  assert.deepEqual([0, 1, 2, 3, 4].map(c => G.rawText(sh, 0, c)), ['January 20, 2023', '25%', '0005', 'x@gmail.com', 'Rich text']);
  assert.equal(G.styleOf(state, G.getCell(sh, 1, 0)).bg, '#ed7d31');
});
