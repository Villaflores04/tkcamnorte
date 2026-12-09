import test from 'node:test';
import assert from 'node:assert/strict';
import * as G from '../public/js/grid.js';

const base = () => { let s = G.newState(); for (const [r, c, v] of [[0, 0, 'Name'], [0, 1, 'Qty'], [1, 0, 'Ben'], [1, 1, '10'], [2, 0, 'Ana'], [2, 1, '2'], [3, 0, 'Cy'], [3, 1, '33']]) s = G.setValue(s, 0, r, c, v); return s; };
const text = (s, r, c) => G.rawText(s.sheets[0], r, c);

test('column letters and refs', () => {
  assert.deepEqual([0, 25, 26, 701, 702].map(G.colLetter), ['A', 'Z', 'AA', 'ZZ', 'AAA']);
  assert.equal(G.cellRef(4, 2), 'C5');
});

test('setValue is immutable, treats = as a formula, ignores no-ops', () => {
  const s = base(), t = G.setValue(s, 0, 1, 0, 'Zed');
  assert.equal(text(s, 1, 0), 'Ben'); assert.equal(text(t, 1, 0), 'Zed');
  assert.equal(G.setValue(s, 0, 1, 0, 'Ben'), s);
  const f = G.setValue(s, 0, 5, 5, '=SUM(B2:B4)');
  assert.equal(f.sheets[0].cells['5,5'].f, '=SUM(B2:B4)');
  assert.equal(G.setValue(f, 0, 5, 5, '').sheets[0].cells['5,5'], undefined);
});

test('clearing keeps the formatting', () => {
  let s = G.applyStyle(base(), 0, [1, 0, 1, 0], { b: true });
  s = G.clearRange(s, 0, [1, 0, 1, 1]);
  assert.equal(text(s, 1, 0), ''); assert.equal(text(s, 1, 1), '');
  assert.equal(G.styleOf(s, G.getCell(s.sheets[0], 1, 0)).b, true);
});

test('styles are shared, merged with earlier formatting, and can be removed', () => {
  let s = G.applyStyle(base(), 0, [0, 0, 0, 1], { b: true, bg: '#ffd966' });
  assert.equal(s.styles.length, 2);
  assert.equal(G.getCell(s.sheets[0], 0, 0).s, G.getCell(s.sheets[0], 0, 1).s);
  s = G.applyStyle(s, 0, [0, 0, 0, 0], { al: 'c' });
  assert.deepEqual(G.styleOf(s, G.getCell(s.sheets[0], 0, 0)), { b: true, bg: '#ffd966', al: 'c' });
  s = G.applyStyle(s, 0, [0, 0, 0, 1], { b: false });
  assert.equal(G.styleOf(s, G.getCell(s.sheets[0], 0, 1)).b, undefined);
});

test('merging keeps the top-left value; typing into a merged cell goes to its corner', () => {
  let s = base();
  s = G.mergeCells(s, 0, [1, 0, 2, 1]);
  assert.deepEqual(s.sheets[0].merges, [[1, 0, 2, 1]]);
  assert.equal(text(s, 1, 0), 'Ben'); assert.equal(text(s, 2, 0), ''); assert.equal(text(s, 1, 1), '');
  assert.deepEqual(G.mergeAt(s.sheets[0], 2, 1), [1, 0, 2, 1]);
  s = G.setValue(s, 0, 2, 1, 'new');
  assert.equal(text(s, 1, 0), 'new');
  assert.deepEqual(G.expandToMerges(s.sheets[0], [2, 1, 3, 1]), [1, 0, 3, 1]);
  s = G.unmergeCells(s, 0, [1, 0, 1, 0]);
  assert.equal(s.sheets[0].merges.length, 0);
});

test('insert and delete rows move cells, merges, heights and dropdowns', () => {
  let s = base();
  s = G.mergeCells(s, 0, [2, 0, 3, 0]); s = G.setRowHeight(s, 0, 3, 50); s = G.setValidation(s, 0, [2, 1, 3, 1], ['A', 'B']);
  s = G.insertRows(s, 0, 1, 2);
  assert.equal(text(s, 3, 0), 'Ben'); assert.deepEqual(s.sheets[0].merges, [[4, 0, 5, 0]]);
  assert.equal(s.sheets[0].rowH[5], 50); assert.deepEqual(s.sheets[0].valid[0].range, [4, 1, 5, 1]);
  s = G.deleteRows(s, 0, 1, 2);
  assert.equal(text(s, 1, 0), 'Ben'); assert.deepEqual(s.sheets[0].merges, [[2, 0, 3, 0]]);
  assert.equal(G.deleteRows(G.newState(), 0, 0, 99).sheets[0].rows, G.DEFAULTS.rows);   // never deletes everything
});

test('insert and delete columns', () => {
  let s = G.insertCols(base(), 0, 1, 1);
  assert.equal(text(s, 0, 2), 'Qty'); assert.equal(text(s, 0, 1), '');
  s = G.deleteCols(s, 0, 1, 1);
  assert.equal(text(s, 0, 1), 'Qty');
});

test('sorting a range by a column: numbers as numbers, blanks last, formatting moves too', () => {
  let s = G.applyStyle(base(), 0, [3, 0, 3, 0], { c: '#ff0000' });
  s = G.sortRange(s, 0, [1, 0, 3, 1], 1, 'asc');
  assert.deepEqual([1, 2, 3].map(r => text(s, r, 1)), ['2', '10', '33']);
  assert.deepEqual([1, 2, 3].map(r => text(s, r, 0)), ['Ana', 'Ben', 'Cy']);
  assert.equal(G.styleOf(s, G.getCell(s.sheets[0], 3, 0)).c, '#ff0000');
  s = G.sortRange(s, 0, [1, 0, 3, 1], 1, 'desc');
  assert.deepEqual([1, 2, 3].map(r => text(s, r, 1)), ['33', '10', '2']);
});

test('copy a block with formatting and paste it elsewhere', () => {
  let s = G.applyStyle(base(), 0, [0, 0, 0, 1], { b: true });
  const block = G.copyBlock(s, 0, [0, 0, 1, 1]);
  const { state, range } = G.pasteBlock(s, 0, 6, 3, block);
  assert.equal(text(state, 6, 3), 'Name'); assert.equal(text(state, 7, 4), '10');
  assert.equal(G.styleOf(state, G.getCell(state.sheets[0], 6, 4)).b, true);
  assert.deepEqual(range, [6, 3, 7, 4]);
});

test('pasting text grows the sheet and understands formulas', () => {
  const { state } = G.pasteText(G.newState(), 0, 98, 0, [['a', '=1+1'], ['b', 'c'], ['d', 'e']]);
  assert.equal(state.sheets[0].rows, 101);
  assert.equal(state.sheets[0].cells['98,1'].f, '=1+1');
});

test('dropdown lookup and sheet tabs', () => {
  let s = G.setValidation(base(), 0, [1, 1, 3, 1], ['ACTIVE', 'INACTIVE']);
  assert.deepEqual(G.validationAt(s.sheets[0], 2, 1).list, ['ACTIVE', 'INACTIVE']);
  assert.equal(G.validationAt(s.sheets[0], 0, 1), null);
  s = G.setValidation(s, 0, [1, 1, 3, 1], []);
  assert.equal(s.sheets[0].valid.length, 0);
  s = G.addSheet(s); assert.equal(s.sheets[1].name, 'Sheet2');
  assert.equal(G.renameSheet(s, 1, 'Sheet1'), s);
  s = G.renameSheet(s, 1, 'Totals'); assert.equal(s.sheets[1].name, 'Totals');
  s = G.duplicateSheet(s, 1); assert.equal(s.sheets[2].name, 'Copy of Totals');
  s = G.deleteSheet(s, 0); assert.equal(s.sheets.length, 2);
  assert.equal(G.deleteSheet(G.newState(), 0).sheets.length, 1);
});

test('older files open as a sheet with the names as the first row', () => {
  const s = G.fromLegacy({ columns: [{ id: 'a', name: 'Name' }, { id: 'b', name: 'Role' }], rows: [{ id: 'r', cells: { a: 'Ana', b: 'Alto' } }] });
  assert.equal(text(s, 0, 1), 'Role'); assert.equal(text(s, 1, 0), 'Ana');
  assert.equal(G.styleOf(s, G.getCell(s.sheets[0], 0, 0)).b, true);
});
