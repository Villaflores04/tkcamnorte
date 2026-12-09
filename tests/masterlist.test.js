import test from 'node:test';
import assert from 'node:assert/strict';
import { parseDelimited, tableFromGrid, mergeImport, filterRows, sortRows, toCsv, exportName } from '../public/js/masterlist-data.js';
import { cleanMasterlist } from '../api/_lib/masterlist.js';

test('pasted Google Sheets text (tabs) and CSV (commas, quotes) both parse', () => {
  assert.deepEqual(parseDelimited('Name\tAge\nAna\t20'), [['Name', 'Age'], ['Ana', '20']]);
  assert.deepEqual(parseDelimited('Name,Note\r\n"Cruz, Juan","He said ""hi""\nthere"\r\n'), [['Name', 'Note'], ['Cruz, Juan', 'He said "hi"\nthere']]);
  assert.deepEqual(parseDelimited('﻿a;b\n1;2'), [['a', 'b'], ['1', '2']]);
});

test('a sheet becomes columns and rows; blanks are dropped and headers made unique', () => {
  const t = tableFromGrid([['Name', 'Name', '', 'Role'], ['Ana', 'A.', '', 'Alto'], ['', '', '', ''], ['Ben', '', '', '']]);
  assert.deepEqual(t.columns.map(c => c.name), ['Name', 'Name 2', 'Role']);
  assert.equal(t.rows.length, 2);
  assert.equal(t.rows[0].cells[t.columns[2].id], 'Alto');
});

test('without a header row, columns are numbered', () => {
  const t = tableFromGrid([['Ana', 'Alto']], { header: false });
  assert.deepEqual(t.columns.map(c => c.name), ['Column 1', 'Column 2']);
  assert.equal(t.rows.length, 1);
});

test('append matches columns by name and adds new ones', () => {
  const current = tableFromGrid([['Name', 'Role'], ['Ana', 'Alto']]);
  const incoming = tableFromGrid([['role', 'Phone', 'Name'], ['Bass', '0917', 'Ben']]);
  const merged = mergeImport(current, incoming, 'append');
  assert.deepEqual(merged.columns.map(c => c.name), ['Name', 'Role', 'Phone']);
  assert.equal(merged.rows.length, 2);
  const [name, role, phone] = merged.columns.map(c => c.id);
  assert.deepEqual([merged.rows[1].cells[name], merged.rows[1].cells[role], merged.rows[1].cells[phone]], ['Ben', 'Bass', '0917']);
  assert.equal(mergeImport(current, incoming, 'replace').rows.length, 1);
});

test('search and natural sorting', () => {
  const t = tableFromGrid([['Name'], ['Item 10'], ['Item 2'], [''], ['Zed']].map(r => r.length ? r : ['']));
  const id = t.columns[0].id;
  assert.deepEqual(sortRows(t.rows, id).map(r => r.cells[id]), ['Item 2', 'Item 10', 'Zed']);
  assert.deepEqual(sortRows(t.rows, id, 'desc').map(r => r.cells[id]), ['Zed', 'Item 10', 'Item 2']);
  assert.equal(filterRows(t.rows, t.columns, 'zed').length, 1);
});

test('CSV export quotes cells and starts with a byte-order mark', () => {
  const t = tableFromGrid([['Name', 'Note'], ['Cruz, Juan', 'say "hi"']]);
  assert.equal(toCsv(t.columns, t.rows), '﻿Name,Note\r\n"Cruz, Juan","say ""hi"""\r\n');
  assert.equal(exportName('csv', new Date('2026-12-09T20:00:00Z')), 'masterlist-2026-12-10.csv');
});

test('the server rejects bad masterlists and trims good ones', () => {
  assert.ok(cleanMasterlist(null).error);
  assert.ok(cleanMasterlist({ columns: [{ id: 'a', name: ' ' }], rows: [] }).error);
  assert.ok(cleanMasterlist({ columns: [{ id: 'a', name: 'A' }, { id: 'a', name: 'B' }], rows: [] }).error);
  assert.ok(cleanMasterlist({ columns: [], rows: Array.from({ length: 5001 }, (_, i) => ({ id: 'r' + i, cells: {} })) }).error);
  const ok = cleanMasterlist({ columns: [{ id: 'a', name: ' Name ' }], rows: [{ id: 'r1', cells: { a: '  Ana ', zzz: 'ignored' } }] });
  assert.deepEqual(ok.value, { columns: [{ id: 'a', name: 'Name' }], rows: [{ id: 'r1', cells: { a: 'Ana' } }] });
});

test('file names are trimmed and required; cards summarize the top-left corner', async () => {
  const { cleanFileName, summarize } = await import('../api/_lib/masterlist.js');
  assert.deepEqual(cleanFileName('  Choir   2026 '), { name: 'Choir 2026' });
  assert.ok(cleanFileName('   ').error);
  const columns = ['a', 'b', 'c', 'd', 'e'].map(id => ({ id, name: id.toUpperCase() }));
  const rows = Array.from({ length: 6 }, (_, i) => ({ id: 'r' + i, cells: { a: 'x' + i, e: 'hidden' } }));
  const s = summarize({ columns, rows });
  assert.equal(s.row_count, 6);
  assert.equal(s.column_count, 5);
  assert.equal(s.preview.length, 4);
  assert.deepEqual(s.preview[0], ['x0', '', '', '']);
});
