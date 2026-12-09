// Checks and cleans a masterlist sent by the browser before it is stored.
export const MAX_ROWS = 5000;
export const MAX_COLUMNS = 40;
export const MAX_CELL = 500;
export const MAX_NAME = 80;
const ID = /^[A-Za-z0-9_-]{1,24}$/;

// Returns { value: { columns, rows } } or { error }.
export function cleanMasterlist(input) {
  if (!input || !Array.isArray(input.columns) || !Array.isArray(input.rows)) return { error: 'The masterlist is not in the expected format.' };
  if (input.columns.length > MAX_COLUMNS) return { error: `Use at most ${MAX_COLUMNS} columns.` };
  if (input.rows.length > MAX_ROWS) return { error: `Use at most ${MAX_ROWS} rows.` };

  const columnIds = new Set();
  const columns = [];
  for (const column of input.columns) {
    const id = String(column?.id ?? '');
    const name = String(column?.name ?? '').trim().slice(0, MAX_NAME);
    if (!ID.test(id) || columnIds.has(id)) return { error: 'A column has an invalid or repeated id. Reload the page and try again.' };
    if (!name) return { error: 'Every column needs a name.' };
    columnIds.add(id);
    columns.push({ id, name });
  }

  const rowIds = new Set();
  const rows = [];
  for (const row of input.rows) {
    const id = String(row?.id ?? '');
    if (!ID.test(id) || rowIds.has(id)) return { error: 'A row has an invalid or repeated id. Reload the page and try again.' };
    rowIds.add(id);
    const cells = {};
    for (const column of columns) {
      const value = String(row?.cells?.[column.id] ?? '').trim().slice(0, MAX_CELL);
      if (value) cells[column.id] = value;
    }
    rows.push({ id, cells });
  }
  return { value: { columns, rows } };
}

export const MAX_FILE_NAME = 80;
export const MAX_FILES = 100;

// Returns { name } or { error }.
export function cleanFileName(raw) {
  const name = String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, MAX_FILE_NAME);
  return name ? { name } : { error: 'Give the file a name.' };
}

// What the file cards show without loading the whole file: counts and the top-left corner.
export function summarize({ columns, rows }) {
  return {
    row_count: rows.length,
    column_count: columns.length,
    preview: rows.slice(0, 4).map(row => columns.slice(0, 4).map(c => row.cells[c.id] || ''))
  };
}
