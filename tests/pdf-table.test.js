import test from 'node:test';
import assert from 'node:assert/strict';
import { gridFromPdfPages } from '../public/js/pdf-table.js';
import { tableFromGrid } from '../public/js/masterlist-data.js';

// A Google Sheets style page: text 10pt high, columns starting at x=40, 170, 300 and a
// right-aligned number column ending at x=500. y counts down the page.
const run = (str, x, y, w = str.length * 5) => ({ str, x, y, w, h: 10 });
const row = (y, name, role, phone, qty) => [run(name, 40, y), run(role, 170, y), run(phone, 300, y), run(qty, 500 - qty.length * 5, y)];
const header = y => row(y, 'Name', 'Role', 'Contact', 'Qty');

test('rows and columns are rebuilt from positioned text', () => {
  const grid = gridFromPdfPages([{ items: [
    ...header(700), ...row(680, 'Ana Cruz', 'Alto', '0917 111 2222', '12'),
    ...row(660, 'Ben Reyes', 'Bass', '0918 333 4444', '7'), ...row(640, 'Carla Tan', 'Soprano', '', '100')
  ] }]);
  assert.deepEqual(grid[0], ['Name', 'Role', 'Contact', 'Qty']);
  assert.deepEqual(grid[1], ['Ana Cruz', 'Alto', '0917 111 2222', '12']);
  assert.deepEqual(grid[3], ['Carla Tan', 'Soprano', '', '100']);
  assert.equal(grid.length, 4);
});

test('words split into pieces rejoin, and pieces are read left to right', () => {
  const grid = gridFromPdfPages([{ items: [
    ...header(700),
    run('Maria', 40, 680), run('Luisa', 69, 680), run('Santos', 98, 680), run('Alto', 170, 680), run('0917', 300, 680), run('5', 495, 680),
    run('Ben', 40, 660), run('Reyes', 59, 660), run('Bass', 170, 660), run('0918', 300, 660), run('7', 495, 660)
  ] }]);
  assert.equal(grid[1][0], 'Maria Luisa Santos');
  assert.equal(grid[2][0], 'Ben Reyes');
});

test('a title above the table does not merge the columns or become the header', () => {
  const grid = gridFromPdfPages([{ items: [
    run('Choir masterlist 2026', 40, 760, 400),
    ...header(700), ...row(680, 'Ana', 'Alto', '1', '2'), ...row(660, 'Ben', 'Bass', '3', '4'),
    run('Page 1 of 1', 40, 40)
  ] }]);
  assert.deepEqual(grid[0], ['Name', 'Role', 'Contact', 'Qty']);
  assert.equal(grid.length, 3);
});

test('headers repeated on later pages are dropped', () => {
  const page = (rows) => ({ items: [...header(700), ...rows] });
  const grid = gridFromPdfPages([page(row(680, 'Ana', 'Alto', '1', '2')), page(row(680, 'Ben', 'Bass', '3', '4'))]);
  assert.equal(grid.length, 3);
  assert.deepEqual(grid.map(r => r[0]), ['Name', 'Ana', 'Ben']);
});

test('text that spills into a neighbouring cell on one row does not merge the columns', () => {
  const rows = [];
  for (let i = 0; i < 10; i++) rows.push(...row(680 - i * 20, 'Person ' + i, 'Alto', '0917', '1'));
  rows.push(...row(480, 'Overflow', 'x', '0917', '1')); // normal row
  rows[1] = run('A very long role description here', 170, 680, 240);  // crosses the gutter before Contact
  const grid = gridFromPdfPages([{ items: [...header(700), ...rows] }]);
  assert.equal(grid[0].length, 4);
  assert.equal(grid[1][1], 'A very long role description here');
});

test('spacing choice and the result feed the masterlist importer', () => {
  const items = [...header(700), ...row(680, 'Ana Cruz', 'Alto', '0917', '12')];
  const table = tableFromGrid(gridFromPdfPages([{ items }], { gap: 'wide' }));
  assert.deepEqual(table.columns.map(c => c.name), ['Name', 'Role', 'Contact', 'Qty']);
  assert.equal(table.rows.length, 1);
});

test('a page with no text gives an empty result', () => {
  assert.deepEqual(gridFromPdfPages([{ items: [] }]), []);
  assert.deepEqual(gridFromPdfPages([]), []);
});
