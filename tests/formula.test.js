import test from 'node:test';
import assert from 'node:assert/strict';
import { makeEvaluator, adjustFormula } from '../public/js/formula.js';
import * as G from '../public/js/grid.js';

function sheetWith(cells, name = 'Sheet1') {
  const s = G.newSheet(name);
  for (const [ref, v] of Object.entries(cells)) {
    const m = /^([A-Z]+)(\d+)$/.exec(ref);
    const c = [...m[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1, r = +m[2] - 1;
    s.cells[G.key(r, c)] = typeof v === 'string' && v.startsWith('=') ? { f: v } : { v: String(v) };
  }
  return s;
}
const show = (cells, ref, extra = []) => {
  const state = { sheets: [sheetWith(cells), ...extra], styles: [{}] };
  const m = /^([A-Z]+)(\d+)$/.exec(ref);
  return makeEvaluator(state).display(0, +m[2] - 1, [...m[1]].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1);
};

test('arithmetic, precedence, text and percent', () => {
  assert.equal(show({ A1: '=1+2*3' }, 'A1'), '7');
  assert.equal(show({ A1: '=(1+2)*3' }, 'A1'), '9');
  assert.equal(show({ A1: '=2^3' }, 'A1'), '8');
  assert.equal(show({ A1: '=50%' }, 'A1'), '0.5');
  assert.equal(show({ A1: '="a"&"b"&1' }, 'A1'), 'ab1');
  assert.equal(show({ A1: '=1/0' }, 'A1'), '#DIV/0!');
  assert.equal(show({ A1: '=0.1+0.2' }, 'A1'), '0.3');
});

test('references and ranges', () => {
  const data = { A1: 5, A2: 7, A3: 'x', B1: '=A1+A2' };
  assert.equal(show(data, 'B1'), '12');
  assert.equal(show({ ...data, C1: '=SUM(A1:A3)' }, 'C1'), '12');
  assert.equal(show({ ...data, C1: '=AVERAGE(A1:A2)' }, 'C1'), '6');
  assert.equal(show({ ...data, C1: '=MAX(A1:A2)+MIN(A1:A2)' }, 'C1'), '12');
  assert.equal(show({ ...data, C1: '=COUNT(A1:A3)' }, 'C1'), '2');
  assert.equal(show({ ...data, C1: '=COUNTA(A1:A5)' }, 'C1'), '3');
  assert.equal(show({ ...data, C1: '=SUM(A:A)' }, 'C1'), '12');
});

test('COUNTIF, COUNTIFS, SUMIF with text, comparison and wildcard criteria', () => {
  const d = { A1: 'ACTIVE', A2: 'INACTIVE', A3: 'ACTIVE', B1: 10, B2: 20, B3: 30 };
  assert.equal(show({ ...d, C1: '=COUNTIF(A1:A3,"ACTIVE")' }, 'C1'), '2');
  assert.equal(show({ ...d, C1: '=COUNTIF(A1:A3,"active")' }, 'C1'), '2');
  assert.equal(show({ ...d, C1: '=COUNTIF(B1:B3,">15")' }, 'C1'), '2');
  assert.equal(show({ ...d, C1: '=COUNTIF(A1:A3,"IN*")' }, 'C1'), '1');
  assert.equal(show({ ...d, C1: '=COUNTIF(A1:A3,"<>ACTIVE")' }, 'C1'), '1');
  assert.equal(show({ ...d, C1: '=COUNTIFS(A1:A3,"ACTIVE",B1:B3,">15")' }, 'C1'), '1');
  assert.equal(show({ ...d, C1: '=SUMIF(A1:A3,"ACTIVE",B1:B3)' }, 'C1'), '40');
});

test('IF, IFERROR, text functions', () => {
  assert.equal(show({ A1: 3, B1: '=IF(A1>2,"big","small")' }, 'B1'), 'big');
  assert.equal(show({ B1: '=IFERROR(1/0,"none")' }, 'B1'), 'none');
  assert.equal(show({ A1: ' hi  there ', B1: '=UPPER(TRIM(A1))' }, 'B1'), 'HI THERE');
  assert.equal(show({ B1: '=LEN("abc")+ROUND(2.567,1)' }, 'B1'), '5.6');
});

test('another sheet, unknown functions, circular references', () => {
  const other = sheetWith({ A1: 41 }, 'Sheet 2');
  assert.equal(show({ A1: "='Sheet 2'!A1+1" }, 'A1', [other]), '42');
  assert.equal(show({ A1: '=NOPE(1)' }, 'A1'), '#NAME?');
  assert.equal(show({ A1: '=B1', B1: '=A1' }, 'A1'), '#REF!');
});

test('imported formulas we cannot run keep the result that came with the file', () => {
  const s = G.newSheet();
  s.cells['0,0'] = { f: '=SOMETHINGELSE(1)', v: '73' };
  assert.equal(makeEvaluator({ sheets: [s], styles: [{}] }).display(0, 0, 0), '73');
});

test('phone numbers and ids with a leading zero stay text', () => {
  assert.equal(show({ A1: '09850822329', B1: '=A1' }, 'B1'), '09850822329');
});

test('references move when rows or columns are inserted or deleted', () => {
  const ins = { target: 'Sheet1', axis: 'row', at: 2, delta: 1 };
  assert.equal(adjustFormula('=SUM(A1:A5)+B3+$C$2', ins, 'Sheet1'), '=SUM(A1:A6)+B4+$C$2');
  assert.equal(adjustFormula('=Sheet1!A5+A5', ins, 'Sheet2'), '=Sheet1!A6+A5');
  assert.equal(adjustFormula('="A5"&A5', ins, 'Sheet1'), '="A5"&A6');
  const del = { target: 'Sheet1', axis: 'row', at: 1, delta: -2 };
  assert.equal(adjustFormula('=A2+A5+SUM(A1:A9)', del, 'Sheet1'), '=#REF!+A3+SUM(A1:A7)');
  const col = { target: 'Sheet1', axis: 'col', at: 0, delta: 1 };
  assert.equal(adjustFormula('=A1+B1', col, 'Sheet1'), '=B1+C1');
});

test('inserting a row through the model keeps totals correct', () => {
  let state = { sheets: [sheetWith({ A1: 1, A2: 2, A3: '=SUM(A1:A2)' })], styles: [{}] };
  state = G.insertRows(state, 0, 1, 1);
  state = G.setValue(state, 0, 1, 0, '10');
  assert.equal(makeEvaluator(state).display(0, 3, 0), '13');
});
