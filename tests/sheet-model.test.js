import test from 'node:test';
import assert from 'node:assert/strict';
import { tableFromGrid } from '../public/js/masterlist-data.js';
import * as m from '../public/js/sheet-model.js';

const base = () => tableFromGrid([['Name', 'Role', 'Qty'], ['Ana', 'Alto', '10'], ['Ben', 'Bass', '2'], ['Cy', '', '33']]);
const grid = state => [state.columns.map(c => c.name), ...state.rows.map(r => state.columns.map(c => r.cells[c.id] || ''))];

test('columns are lettered like a spreadsheet', () => {
  assert.deepEqual([0, 1, 25, 26, 27, 701, 702].map(m.colLetter), ['A', 'B', 'Z', 'AA', 'AB', 'ZZ', 'AAA']);
  assert.equal(m.cellRef(0, 0), 'A1');
  assert.equal(m.cellRef(4, 2), 'C5');
});

test('editing a cell changes only that cell and never the original state', () => {
  const s = base(), t = m.setCell(s, 2, 1, 'Tenor');
  assert.equal(grid(t)[2][1], 'Tenor');
  assert.equal(grid(s)[2][1], 'Bass');
  assert.equal(t.rows[0], s.rows[0]);                  // untouched rows are shared
  assert.equal(m.setCell(s, 1, 0, 'Ana'), s);          // no change, same state
});

test('editing the header renames the column; an empty name falls back to Column n', () => {
  assert.equal(grid(m.setCell(base(), 0, 1, 'Part'))[0][1], 'Part');
  assert.equal(grid(m.setCell(base(), 0, 1, '  '))[0][1], 'Column 2');
});

test('clearing a range keeps the header', () => {
  const t = m.clearRange(base(), { r1: 0, c1: 0, r2: 2, c2: 1 });
  assert.deepEqual(grid(t), [['Name', 'Role', 'Qty'], ['', '', '10'], ['', '', '2'], ['Cy', '', '33']]);
});

test('copy gives tab separated text, paste writes it and grows the sheet', () => {
  const s = base();
  assert.equal(m.rangeToTsv(s, { r1: 1, c1: 0, r2: 2, c2: 1 }), 'Ana\tAlto\nBen\tBass');
  const { state, range } = m.pasteGrid(s, 3, 1, [['x', 'y', 'z'], ['1', '2', '3']]);
  assert.equal(state.columns.length, 4);
  assert.equal(state.rows.length, 4);
  assert.deepEqual(grid(state)[3], ['Cy', 'x', 'y', 'z']);
  assert.deepEqual(grid(state)[4], ['', '1', '2', '3']);
  assert.deepEqual(range, { r1: 3, c1: 1, r2: 4, c2: 3 });
});

test('rows: insert above, delete several, header protected', () => {
  let s = m.insertRow(base(), 2);
  assert.deepEqual(grid(s).map(r => r[0]), ['Name', 'Ana', '', 'Ben', 'Cy']);
  s = m.deleteRows(s, 2, 3);
  assert.deepEqual(grid(s).map(r => r[0]), ['Name', 'Ana', 'Cy']);
  assert.equal(m.deleteRows(base(), 0, 0).rows.length, 3);
});

test('columns: insert, delete, and the last column is kept', () => {
  let s = m.insertColumn(base(), 1);
  assert.equal(s.columns.length, 4);
  assert.deepEqual(grid(s)[1], ['Ana', '', 'Alto', '10']);
  s = m.deleteColumns(s, 1, 2);
  assert.deepEqual(grid(s)[1], ['Ana', '10']);
  assert.equal(m.deleteColumns(s, 0, 1), s);
});

test('sort by a column: numbers as numbers, blanks last, header stays', () => {
  const s = base();
  assert.deepEqual(grid(m.sortByColumn(s, 2, 'asc')).map(r => r[2]), ['Qty', '2', '10', '33']);
  assert.deepEqual(grid(m.sortByColumn(s, 2, 'desc')).map(r => r[2]), ['Qty', '33', '10', '2']);
  assert.deepEqual(grid(m.sortByColumn(s, 1, 'asc')).map(r => r[0]), ['Name', 'Ana', 'Ben', 'Cy']);
});

test('find lists matching cells, header included', () => {
  assert.deepEqual(m.findMatches(base(), 'a'), [{ r: 0, c: 0 }, { r: 1, c: 0 }, { r: 1, c: 1 }, { r: 2, c: 1 }]);
  assert.deepEqual(m.findMatches(base(), ''), []);
});

test('undo and redo walk through earlier states', () => {
  const h = m.createHistory();
  const a = base(), b = m.setCell(a, 1, 0, 'Z');
  h.push(a);
  assert.equal(h.canUndo, true);
  assert.equal(h.undo(b), a);
  assert.equal(h.canRedo, true);
  assert.equal(h.redo(a), b);
  h.push(a); h.undo(b);
  h.push(b);                       // a new edit clears redo
  assert.equal(h.canRedo, false);
});
