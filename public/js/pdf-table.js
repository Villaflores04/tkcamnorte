// Rebuilds a table from the text of a PDF (for example a Google Sheets "Download as PDF").
//
// A PDF has no rows or columns, only pieces of text at positions on the page. So rows are found
// by grouping pieces that sit on the same line, and columns by looking for vertical gutters
// that (almost) no row crosses. Works for text PDFs; scanned photos have no text to read.
//
// An item is { str, x, y, w, h }: the text, its left edge, baseline, width and height in points.
// y grows upward, as in PDF pages.

export const GAPS = { tight: 0.3, normal: 0.6, wide: 1.0 };   // gutter width as a multiple of text height

const median = values => { const s = [...values].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 10; };

function usable(items) {
  return items.map(i => ({ ...i, str: String(i.str ?? '').trim() })).filter(i => i.str && Number.isFinite(i.x) && Number.isFinite(i.y));
}

// Items on one page -> lines (top to bottom), each a left-to-right list of items.
export function toLines(items, lineTolerance) {
  const sorted = [...items].sort((a, b) => b.y - a.y || a.x - b.x);
  const lines = [];
  for (const item of sorted) {
    const line = lines[lines.length - 1];
    if (line && Math.abs(line.y - item.y) <= lineTolerance) { line.items.push(item); }
    else lines.push({ y: item.y, items: [item] });
  }
  return lines.map(l => ({ y: l.y, items: l.items.sort((a, b) => a.x - b.x) }));
}

// Column bands from where lines of two or more cells have text. Titles and page footers are one
// piece each, so they do not close gutters; a stray overflow into a neighbouring cell is tolerated.
export function columnBands(allLines, minGutter) {
  const wide = allLines.filter(l => l.items.length >= 2);
  const source = wide.length ? wide : allLines;
  const left = Math.floor(Math.min(...source.flatMap(l => l.items.map(i => i.x))));
  const right = Math.ceil(Math.max(...source.flatMap(l => l.items.map(i => i.x + i.w))));
  const width = Math.max(1, right - left + 1);
  const cover = new Array(width).fill(0);
  for (const line of source) {
    for (const i of line.items) {
      for (let x = Math.floor(i.x) - left; x <= Math.ceil(i.x + i.w) - left && x < width; x++) if (x >= 0) cover[x]++;
    }
  }
  const allowed = source.length >= 8 ? Math.floor(source.length * 0.15) : 0;
  const bands = [];
  let start = null, gap = 0;
  for (let x = 0; x < width; x++) {
    if (cover[x] > allowed) { if (start === null) start = x; gap = 0; }
    else if (start !== null) {
      gap++;
      if (gap >= minGutter) { bands.push({ from: start + left, to: x - gap + left }); start = null; gap = 0; }
    }
  }
  if (start !== null) bands.push({ from: start + left, to: width - 1 - gap + left });
  return bands;
}

function bandIndex(item, bands) {
  let best = 0, bestDistance = Infinity;
  bands.forEach((b, i) => {
    const distance = item.x >= b.from && item.x <= b.to ? 0 : Math.min(Math.abs(item.x - b.from), Math.abs(item.x - b.to));
    if (distance < bestDistance) { best = i; bestDistance = distance; }
  });
  return best;
}

// pages: [{ items: [...] }]  ->  grid: string[][] (header row included if the sheet had one)
export function gridFromPdfPages(pages, { gap = 'normal' } = {}) {
  const cleaned = (pages || []).map(p => usable(p.items || []));
  const heights = cleaned.flat().map(i => i.h).filter(h => h > 0);
  if (!heights.length) return [];
  const textHeight = median(heights);
  const lines = cleaned.flatMap(items => toLines(items, textHeight * 0.5));
  if (!lines.length) return [];
  const bands = columnBands(lines, Math.max(2, Math.round(textHeight * (GAPS[gap] ?? GAPS.normal))));
  if (!bands.length) return [];

  const grid = lines.map(line => {
    const row = bands.map(() => []);
    for (const item of line.items) row[bandIndex(item, bands)].push(item);
    return row.map(parts => parts.sort((a, b) => a.x - b.x).reduce((text, part, i, all) => {
      if (!i) return part.str;
      const previous = all[i - 1];
      const touching = part.x - (previous.x + previous.w) < textHeight * 0.15;
      return text + (touching ? '' : ' ') + part.str;
    }, ''));
  });

  // Page numbers ("Page 2 of 3") and a title above the table are not data.
  const filled = row => row.filter(Boolean).length;
  const pageNumber = row => filled(row) === 1 && /^(page\s*)?\d+(\s*(of|\/)\s*\d+)?$/i.test(row.find(Boolean));
  const body = grid.filter(row => !pageNumber(row));
  while (body.length > 1 && filled(body[0]) === 1 && body.some(row => filled(row) >= 2)) body.shift();

  // A header repeated at the top of every page should not become data rows.
  const header = body[0]?.join('\u0001');
  return body.filter((row, i) => i === 0 || row.join('\u0001') !== header);
}
