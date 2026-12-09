// Spreadsheet formulas: =SUM(A1:A9), =COUNTIF(J15:J36,"ACTIVE"), =IF(A1>5,"yes","no") and so on.
// Also rewrites references when rows or columns are inserted or deleted.
//
// makeEvaluator(state) gives display(sheetIndex, r, c): the text a cell shows. Results are cached
// for that one state, so build a new evaluator after every change.

const REF_BODY = String.raw`(?:'(?:[^']|'')+'|[A-Za-z_][A-Za-z0-9_.]*)!`;
const CELL = String.raw`\$?[A-Z]{1,3}\$?[0-9]{1,5}`;
const COLS = String.raw`\$?[A-Z]{1,3}:\$?[A-Z]{1,3}`;
const REF_RE = new RegExp(String.raw`(?<![A-Za-z0-9_.!'])(${REF_BODY})?(${CELL}(?::${CELL})?|${COLS})(?![A-Za-z0-9_(])`, 'g');

export function colIndex(letters) {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
const letters = index => { let n = index + 1, out = ''; while (n > 0) { const m = (n - 1) % 26; out = String.fromCharCode(65 + m) + out; n = Math.floor((n - 1) / 26); } return out; };
const sheetFromPrefix = p => (p ? p.slice(0, -1).replace(/^'|'$/g, '').replace(/''/g, "'") : null);

function parseCell(text) {
  const m = /^(\$?)([A-Z]{1,3})(\$?)([0-9]{1,5})$/.exec(text);
  return m ? { absC: m[1], c: colIndex(m[2]), absR: m[3], r: +m[4] - 1 } : null;
}

// ---------- rewriting references ----------
// opts = { target: sheet name, axis: 'row' | 'col', at, delta }  (delta > 0 inserted, < 0 deleted)
// own = name of the sheet that holds the formula (references without a sheet name point to it).
export function adjustFormula(formula, opts, own) {
  const span = (a, b) => {
    const { at, delta } = opts;
    if (delta > 0) return [a >= at ? a + delta : a, b >= at ? b + delta : b];
    const end = at - delta - 1;
    const na = a > end ? a + delta : a >= at ? at : a;
    const nb = b > end ? b + delta : b >= at ? at - 1 : b;
    return nb < na ? null : [na, nb];
  };
  return mapOutsideStrings(formula, part => part.replace(REF_RE, (whole, prefix, body) => {
    const sheet = sheetFromPrefix(prefix) ?? own;
    if (String(sheet).toLowerCase() !== String(opts.target).toLowerCase()) return whole;
    const pre = prefix || '';
    if (body.includes(':') && !/\d/.test(body)) {          // whole columns (A:C)
      if (opts.axis === 'row') return whole;
      const [x, y] = body.split(':').map(s => s.replace('$', ''));
      const s = span(colIndex(x), colIndex(y));
      return s ? `${pre}${letters(s[0])}:${letters(s[1])}` : '#REF!';
    }
    const parts = body.split(':').map(parseCell);
    if (parts.some(p => !p)) return whole;
    const a = parts[0], b = parts[1] || parts[0];
    const key = opts.axis === 'row' ? 'r' : 'c';
    const s = span(a[key], b[key]);
    if (!s) return '#REF!';
    const na = { ...a, [key]: s[0] }, nb = { ...b, [key]: s[1] };
    const text = p => `${p.absC}${letters(p.c)}${p.absR}${p.r + 1}`;
    return `${pre}${parts[1] ? `${text(na)}:${text(nb)}` : text(na)}`;
  }));
}
function mapOutsideStrings(text, fn) {
  return text.split(/("(?:[^"]|"")*")/).map((part, i) => (i % 2 ? part : fn(part))).join('');
}

// ---------- reading a formula ----------
function tokenize(src) {
  const tokens = [];
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (/\s/.test(ch)) { i++; continue; }
    if (ch === '"') {
      let j = i + 1, text = '';
      while (j < src.length) { if (src[j] === '"') { if (src[j + 1] === '"') { text += '"'; j += 2; continue; } break; } text += src[j++]; }
      if (j >= src.length) throw new Error('#ERROR!');
      tokens.push({ t: 'str', v: text }); i = j + 1; continue;
    }
    const num = /^(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/.exec(src.slice(i));
    if (num && !/^[A-Za-z_]/.test(src.slice(i))) { tokens.push({ t: 'num', v: parseFloat(num[0]) }); i += num[0].length; continue; }
    REF_RE.lastIndex = 0;
    const slice = src.slice(i);
    const ref = new RegExp('^' + REF_RE.source.replace('(?<![A-Za-z0-9_.!\'])', '')).exec(slice);
    if (ref && (i === 0 || !/[A-Za-z0-9_.]/.test(src[i - 1]))) { tokens.push({ t: 'ref', sheet: sheetFromPrefix(ref[1]), body: ref[2] }); i += ref[0].length; continue; }
    const id = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(slice);
    if (id) { tokens.push({ t: 'id', v: id[0] }); i += id[0].length; continue; }
    const op = /^(<=|>=|<>|[-+*\/^&=<>(),%])/.exec(slice);
    if (op) { tokens.push({ t: 'op', v: op[0] }); i += op[0].length; continue; }
    throw new Error('#ERROR!');
  }
  return tokens;
}

function parse(tokens) {
  let p = 0;
  const peek = () => tokens[p], next = () => tokens[p++];
  const isOp = v => peek() && peek().t === 'op' && peek().v === v;
  function comparison() {
    let left = concat();
    while (peek() && peek().t === 'op' && ['=', '<>', '<', '>', '<=', '>='].includes(peek().v)) left = { k: 'bin', op: next().v, a: left, b: concat() };
    return left;
  }
  function concat() { let left = additive(); while (isOp('&')) { next(); left = { k: 'bin', op: '&', a: left, b: additive() }; } return left; }
  function additive() { let left = term(); while (isOp('+') || isOp('-')) { const op = next().v; left = { k: 'bin', op, a: left, b: term() }; } return left; }
  function term() { let left = power(); while (isOp('*') || isOp('/')) { const op = next().v; left = { k: 'bin', op, a: left, b: power() }; } return left; }
  function power() { let left = unary(); while (isOp('^')) { next(); left = { k: 'bin', op: '^', a: left, b: unary() }; } return left; }
  function unary() {
    if (isOp('-')) { next(); return { k: 'neg', a: unary() }; }
    if (isOp('+')) { next(); return unary(); }
    let e = primary();
    while (isOp('%')) { next(); e = { k: 'bin', op: '/', a: e, b: { k: 'num', v: 100 } }; }
    return e;
  }
  function primary() {
    const tok = next();
    if (!tok) throw new Error('#ERROR!');
    if (tok.t === 'num') return { k: 'num', v: tok.v };
    if (tok.t === 'str') return { k: 'str', v: tok.v };
    if (tok.t === 'ref') return { k: 'ref', sheet: tok.sheet, body: tok.body };
    if (tok.t === 'op' && tok.v === '(') { const e = comparison(); if (!isOp(')')) throw new Error('#ERROR!'); next(); return e; }
    if (tok.t === 'id') {
      if (isOp('(')) {
        next();
        const args = [];
        if (isOp(')')) { next(); return { k: 'fn', name: tok.v.toUpperCase(), args }; }
        for (;;) {
          if (isOp(',') || isOp(')')) args.push({ k: 'blank' }); else args.push(comparison());
          if (isOp(',')) { next(); continue; }
          if (isOp(')')) { next(); break; }
          throw new Error('#ERROR!');
        }
        return { k: 'fn', name: tok.v.toUpperCase(), args };
      }
      const u = tok.v.toUpperCase();
      if (u === 'TRUE') return { k: 'bool', v: true };
      if (u === 'FALSE') return { k: 'bool', v: false };
      throw new Error('#NAME?');
    }
    throw new Error('#ERROR!');
  }
  const tree = comparison();
  if (p < tokens.length) throw new Error('#ERROR!');
  return tree;
}

// ---------- calculating ----------
class FormulaError { constructor(code) { this.code = code; } toString() { return this.code; } }
const err = code => new FormulaError(code);
const isErr = v => v instanceof FormulaError;
const NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

export function formatNumber(n) {
  if (!Number.isFinite(n)) return '#NUM!';
  const rounded = Math.round(n * 1e10) / 1e10;
  return String(rounded);
}
function toNumber(v) {
  if (isErr(v)) return v;
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v === '' || v == null) return 0;
  if (typeof v === 'string' && NUMBER.test(v.trim())) return parseFloat(v);
  return err('#VALUE!');
}
const toText = v => (typeof v === 'number' ? formatNumber(v) : typeof v === 'boolean' ? (v ? 'TRUE' : 'FALSE') : v == null ? '' : String(v));

function criterion(raw) {
  if (typeof raw === 'number') return v => typeof v === 'number' ? v === raw : NUMBER.test(String(v)) && parseFloat(v) === raw;
  let text = toText(raw), op = '=';
  const m = /^(<=|>=|<>|<|>|=)(.*)$/s.exec(text);
  if (m) { op = m[1]; text = m[2]; }
  const numeric = NUMBER.test(text.trim()) ? parseFloat(text) : null;
  const re = /[*?]/.test(text) ? new RegExp('^' + text.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i') : null;
  return v => {
    const s = toText(v);
    const n = typeof v === 'number' ? v : NUMBER.test(s.trim()) ? parseFloat(s) : null;
    let eq;
    if (numeric !== null && n !== null) { const d = n - numeric; if (op === '>') return d > 0; if (op === '<') return d < 0; if (op === '>=') return d >= 0; if (op === '<=') return d <= 0; eq = d === 0; }
    else if (['<', '>', '<=', '>='].includes(op)) { const c = s.localeCompare(text, undefined, { sensitivity: 'base' }); return op === '<' ? c < 0 : op === '>' ? c > 0 : op === '<=' ? c <= 0 : c >= 0; }
    else eq = text === '' ? s === '' : re ? re.test(s) : s.toLowerCase() === text.toLowerCase();
    return op === '<>' ? !eq : eq;
  };
}

export function makeEvaluator(state) {
  const sheets = state.sheets, cache = new Map(), busy = new Set(), parsed = new Map();
  const indexOf = name => (name == null ? -1 : sheets.findIndex(s => s.name.toLowerCase() === String(name).toLowerCase()));

  function cellValue(si, r, c) {
    const id = `${si}:${r},${c}`;
    if (cache.has(id)) return cache.get(id);
    const cell = sheets[si]?.cells[`${r},${c}`];
    let value;
    if (!cell) value = '';
    else if (cell.f) {
      if (busy.has(id)) return err('#REF!');
      busy.add(id);
      try {
        let tree = parsed.get(cell.f);
        if (!tree) { tree = parse(tokenize(cell.f.slice(1))); parsed.set(cell.f, tree); }
        value = scalar(run(tree, si));
      } catch (e) {
        // functions this editor does not know keep the result that came with the imported file
        value = e.message === '#NAME?' && cell.v ? (NUMBER.test(cell.v) ? parseFloat(cell.v) : cell.v) : err(/^#/.test(e.message) ? e.message : '#ERROR!');
      }
      busy.delete(id);
    } else value = cell.v && NUMBER.test(cell.v.trim()) && !/^[-+]?0\d/.test(cell.v.trim()) ? parseFloat(cell.v) : (cell.v || '');
    cache.set(id, value);
    return value;
  }

  function rangeOf(node, si) {
    const target = node.sheet != null ? indexOf(node.sheet) : si;
    if (target < 0) return err('#REF!');
    let r1, c1, r2, c2;
    if (!/\d/.test(node.body)) { const [a, b] = node.body.split(':').map(s => colIndex(s.replace('$', ''))); r1 = 0; r2 = sheets[target].rows - 1; c1 = Math.min(a, b); c2 = Math.max(a, b); }
    else {
      const [a, b] = node.body.split(':').map(parseCell);
      if (!a) return err('#REF!');
      const z = b || a; r1 = Math.min(a.r, z.r); r2 = Math.max(a.r, z.r); c1 = Math.min(a.c, z.c); c2 = Math.max(a.c, z.c);
    }
    return { range: true, si: target, r1, c1, r2, c2, single: !node.body.includes(':') };
  }
  function cellsIn(rg) {
    const out = [];
    for (const k of Object.keys(sheets[rg.si].cells)) {
      const [r, c] = k.split(',').map(Number);
      if (r >= rg.r1 && r <= rg.r2 && c >= rg.c1 && c <= rg.c2) out.push([r, c]);
    }
    return out;
  }
  // every value inside a range (blank cells are skipped), or the value itself
  function flat(arg) {
    if (!arg || !arg.range) return [arg];
    return cellsIn(arg).map(([r, c]) => cellValue(arg.si, r, c));
  }
  function scalar(v) { return v && v.range ? (v.single ? cellValue(v.si, v.r1, v.c1) : err('#VALUE!')) : v; }

  function numbersOf(args, { count = false } = {}) {
    const out = [];
    for (const a of args) {
      if (a && a.range) { for (const v of flat(a)) { if (isErr(v)) return v; if (typeof v === 'number') out.push(v); } }
      else if (isErr(a)) return a;
      else if (count) { if (typeof a === 'number') out.push(a); }
      else { const n = toNumber(a); if (isErr(n)) return n; out.push(n); }
    }
    return out;
  }

  const FUNCS = {
    SUM: a => { const n = numbersOf(a); return isErr(n) ? n : n.reduce((x, y) => x + y, 0); },
    AVERAGE: a => { const n = numbersOf(a); return isErr(n) ? n : n.length ? n.reduce((x, y) => x + y, 0) / n.length : err('#DIV/0!'); },
    MIN: a => { const n = numbersOf(a); return isErr(n) ? n : n.length ? Math.min(...n) : 0; },
    MAX: a => { const n = numbersOf(a); return isErr(n) ? n : n.length ? Math.max(...n) : 0; },
    COUNT: a => { const n = numbersOf(a, { count: true }); return isErr(n) ? n : n.length; },
    COUNTA: a => a.reduce((t, x) => t + (x && x.range ? flat(x).filter(v => v !== '').length : (x === '' || x?.blank ? 0 : 1)), 0),
    COUNTBLANK: a => { const x = a[0]; if (!x || !x.range) return x === '' ? 1 : 0; const area = (x.r2 - x.r1 + 1) * (x.c2 - x.c1 + 1); return area - flat(x).filter(v => v !== '').length; },
    COUNTIF: a => { const [rg, crit] = a; if (!rg?.range) return err('#VALUE!'); const test = criterion(scalar(crit)); const vals = flat(rg); const area = (rg.r2 - rg.r1 + 1) * (rg.c2 - rg.c1 + 1); const blanks = area - vals.length; return vals.filter(test).length + (test('') ? blanks : 0); },
    COUNTIFS: a => {
      if (a.length < 2 || a.length % 2) return err('#VALUE!');
      const first = a[0]; if (!first?.range) return err('#VALUE!');
      let total = 0;
      for (let r = first.r1; r <= first.r2; r++) for (let c = first.c1; c <= first.c2; c++) {
        let ok = true;
        for (let k = 0; k < a.length && ok; k += 2) { const rg = a[k]; if (!rg?.range) return err('#VALUE!'); ok = criterion(scalar(a[k + 1]))(cellValue(rg.si, rg.r1 + (r - first.r1), rg.c1 + (c - first.c1))); }
        if (ok) total++;
      }
      return total;
    },
    SUMIF: a => {
      const [rg, crit, sumRg] = a; if (!rg?.range) return err('#VALUE!');
      const test = criterion(scalar(crit)), target = sumRg?.range ? sumRg : rg;
      let total = 0;
      for (let r = rg.r1; r <= rg.r2; r++) for (let c = rg.c1; c <= rg.c2; c++) {
        if (!test(cellValue(rg.si, r, c))) continue;
        const v = cellValue(target.si, target.r1 + (r - rg.r1), target.c1 + (c - rg.c1));
        if (typeof v === 'number') total += v;
      }
      return total;
    },
    ROUND: a => { const n = toNumber(scalar(a[0])), d = a[1] === undefined ? 0 : toNumber(scalar(a[1])); if (isErr(n)) return n; if (isErr(d)) return d; const f = 10 ** d; return Math.round(n * f) / f; },
    ABS: a => { const n = toNumber(scalar(a[0])); return isErr(n) ? n : Math.abs(n); },
    LEN: a => toText(scalar(a[0])).length,
    UPPER: a => toText(scalar(a[0])).toUpperCase(),
    LOWER: a => toText(scalar(a[0])).toLowerCase(),
    TRIM: a => toText(scalar(a[0])).trim().replace(/\s+/g, ' '),
    LEFT: a => toText(scalar(a[0])).slice(0, a[1] === undefined ? 1 : Math.max(0, toNumber(scalar(a[1])))),
    RIGHT: a => { const t = toText(scalar(a[0])), n = a[1] === undefined ? 1 : Math.max(0, toNumber(scalar(a[1]))); return n ? t.slice(-n) : ''; },
    CONCAT: a => a.flatMap(flat).map(toText).join(''),
    CONCATENATE: a => a.flatMap(flat).map(toText).join(''),
    AND: a => { const v = a.flatMap(flat); for (const x of v) if (isErr(x)) return x; return v.every(x => (typeof x === 'string' ? x.toUpperCase() !== 'FALSE' && x !== '' : !!x)); },
    OR: a => { const v = a.flatMap(flat); for (const x of v) if (isErr(x)) return x; return v.some(x => (typeof x === 'string' ? x.toUpperCase() === 'TRUE' : !!x)); },
    NOT: a => !truthy(scalar(a[0])),
    TODAY: () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; },
    ROWS: a => (a[0]?.range ? a[0].r2 - a[0].r1 + 1 : 1),
    COLUMNS: a => (a[0]?.range ? a[0].c2 - a[0].c1 + 1 : 1)
  };
  const truthy = v => (typeof v === 'string' ? v.toUpperCase() === 'TRUE' : !!v);

  function run(node, si) {
    switch (node.k) {
      case 'num': case 'str': case 'bool': return node.v;
      case 'blank': return { blank: true };
      case 'ref': { const rg = rangeOf(node, si); return rg; }
      case 'neg': { const n = toNumber(scalar(run(node.a, si))); return isErr(n) ? n : -n; }
      case 'bin': {
        const a = scalar(run(node.a, si)), b = scalar(run(node.b, si));
        if (isErr(a)) return a; if (isErr(b)) return b;
        if (node.op === '&') return toText(a) + toText(b);
        if (['=', '<>', '<', '>', '<=', '>='].includes(node.op)) {
          const both = typeof a === 'number' && typeof b === 'number';
          const x = both ? a : toText(a).toLowerCase(), y = both ? b : toText(b).toLowerCase();
          switch (node.op) { case '=': return x === y; case '<>': return x !== y; case '<': return x < y; case '>': return x > y; case '<=': return x <= y; default: return x >= y; }
        }
        const x = toNumber(a), y = toNumber(b);
        if (isErr(x)) return x; if (isErr(y)) return y;
        if (node.op === '+') return x + y; if (node.op === '-') return x - y; if (node.op === '*') return x * y;
        if (node.op === '^') return x ** y;
        return y === 0 ? err('#DIV/0!') : x / y;
      }
      case 'fn': {
        if (node.name === 'IF') { const c = scalar(run(node.args[0], si)); if (isErr(c)) return c; const pick = truthy(c) ? node.args[1] : node.args[2]; return pick ? scalar(run(pick, si)) : (truthy(c) ? true : false); }
        if (node.name === 'IFERROR') { const v = scalar(run(node.args[0], si)); return isErr(v) ? (node.args[1] ? scalar(run(node.args[1], si)) : '') : v; }
        const fn = FUNCS[node.name];
        if (!fn) throw new Error('#NAME?');
        const args = node.args.map(x => { const v = run(x, si); return v; });
        const bad = args.find(isErr); if (bad && !['COUNTA', 'COUNTBLANK'].includes(node.name)) return bad;
        return fn(args);
      }
      default: throw new Error('#ERROR!');
    }
  }

  const show = v => (isErr(v) ? v.code : toText(v));
  return {
    value: cellValue,
    display(si, r, c) {
      const cell = sheets[si]?.cells[`${r},${c}`];
      if (!cell) return '';
      if (!cell.f) return cell.v || '';
      return show(cellValue(si, r, c));
    }
  };
}
