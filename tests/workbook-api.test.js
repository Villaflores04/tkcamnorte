import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanWorkbook, summarizeWorkbook } from '../api/_lib/workbook.js';

const good = () => ({
  styles: [{}, { b: true, bg: '#A9D08E', al: 'c', sz: 12, evil: 'x' }],
  sheets: [{ id: 's1', name: 'MASTERLIST', rows: 100, cols: 12, cells: { '0,0': { v: 'Name', s: 1 }, '1,0': { v: 'Ana' }, '2,0': { f: '=COUNTA(A2:A2)', v: '1' } }, merges: [[0, 0, 0, 3]], colW: { 0: 200, 99: 5 }, rowH: { 0: 40 }, valid: [{ range: [1, 3, 5, 3], list: ['ACTIVE', 'INACTIVE', ''] }] }]
});

test('a good workbook is kept, unknown style fields dropped', () => {
  const { value, error } = cleanWorkbook(good());
  assert.equal(error, undefined);
  assert.deepEqual(value.styles[1], { b: true, bg: '#a9d08e', al: 'c', sz: 12 });
  assert.deepEqual(value.sheets[0].valid[0].list, ['ACTIVE', 'INACTIVE']);
  assert.deepEqual(value.sheets[0].colW, { 0: 200 });
});

test('bad input is refused with a clear message', () => {
  const bad = fn => { const w = good(); fn(w); return cleanWorkbook(w).error; };
  assert.match(cleanWorkbook(null).error, /expected format/);
  assert.match(bad(w => { w.sheets[0].cells['500,0'] = { v: 'x' }; }), /outside/);
  assert.match(bad(w => { w.sheets[0].cells['0,0'].s = 9; }), /unknown format/);
  assert.match(bad(w => { w.sheets[0].merges = [[0, 0, 500, 0]]; }), /merged/);
  assert.match(bad(w => { w.sheets.push({ ...w.sheets[0], id: 's2' }); }), /own name/);
  assert.match(bad(w => { w.sheets[0].rows = 99999; }), /up to/);
  assert.match(bad(w => { w.sheets = []; }), /between 1 and/);
});

test('summary counts used rows and columns and previews the top-left corner', () => {
  const { value } = cleanWorkbook(good());
  assert.deepEqual(summarizeWorkbook(value), { row_count: 3, column_count: 1, preview: [['Name'], ['Ana'], ['1']] });
});
