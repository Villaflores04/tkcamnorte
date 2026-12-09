// Masterlist page: import from Google Sheets/Excel/CSV, edit in a table, export.
// Edits stay in the browser until "Save changes"; the whole list is saved in one request.
import { requireAuth, initShell, apiJson, escapeHtml, showToast, bottomNav, icon, hydrateIcons } from '/js/common.js';
import { gridFromPdfPages } from '/js/pdf-table.js';
import { LIMITS, newId, parseDelimited, tableFromGrid, mergeImport, filterRows, sortRows, toCsv, toGrid, exportName } from '/js/masterlist-data.js';

const ENDPOINT = '/users/all?resource=masterlist';
const PAGE_SIZE = 50;
const MAX_PAYLOAD = 4_000_000;

const user = await requireAuth('admin');
if (!user) throw new Error('auth');
initShell(user);
document.getElementById('bottomNavHost').innerHTML = bottomNav('masterlist');

const $ = id => document.getElementById(id);
const state = { columns: [], rows: [], version: null, loaded: false };
const view = { search: '', sortId: null, sortDir: 'asc', page: 1 };
let dirty = false;

// ---------- status ----------
function setDirty(value) {
  dirty = value;
  renderStatus();
}
function renderStatus() {
  const people = state.rows.length;
  $('mlCount').textContent = state.loaded ? `${people} ${people === 1 ? 'person' : 'people'}, ${state.columns.length} ${state.columns.length === 1 ? 'column' : 'columns'}` : 'Loading…';
  const badge = $('mlSaveState');
  badge.textContent = dirty ? 'Unsaved changes' : 'All changes saved';
  badge.className = 'badge ' + (dirty ? 'badge-pin' : 'badge-muted');
  $('mlSave').disabled = !dirty;
  $('mlDiscard').disabled = !dirty;
  const hasData = state.columns.length > 0;
  $('mlExportCsv').disabled = $('mlExportXlsx').disabled = !hasData;
  $('mlAddRow').disabled = !hasData;
}
function banner(message, withReload = false) {
  const el = $('mlBanner');
  el.hidden = !message;
  el.innerHTML = message ? `<span>${escapeHtml(message)}</span>${withReload ? ' <button class="btn btn-ghost" id="mlReload" type="button">Reload</button>' : ''}` : '';
  if (withReload) $('mlReload').onclick = () => load();
}

// ---------- table ----------
function currentView() {
  return sortRows(filterRows(state.rows, state.columns, view.search), view.sortId, view.sortDir);
}

function render() {
  renderStatus();
  const empty = state.loaded && state.columns.length === 0;
  $('mlCard').hidden = !state.loaded || empty;
  $('mlEmpty').hidden = !empty;
  if (!state.loaded || empty) return;

  const rows = currentView();
  const pages = Math.max(1, Math.ceil(rows.length / PAGE_SIZE));
  view.page = Math.min(view.page, pages);
  const start = (view.page - 1) * PAGE_SIZE;
  const slice = rows.slice(start, start + PAGE_SIZE);

  const head = state.columns.map(c => {
    const sorted = view.sortId === c.id;
    const arrow = sorted ? (view.sortDir === 'asc' ? '▲' : '▼') : '';
    return `<th scope="col" aria-sort="${sorted ? (view.sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}">
      <div class="ml-th"><button type="button" class="ml-sort" data-sort="${c.id}" title="Sort by ${escapeHtml(c.name)}">${escapeHtml(c.name)}<span class="ml-arrow" aria-hidden="true">${arrow}</span></button>
      <button type="button" class="ml-colmenu" data-col="${c.id}" aria-label="Edit column ${escapeHtml(c.name)}">${icon('edit')}</button></div></th>`;
  }).join('');
  const body = slice.map((r, i) => `<tr data-row="${r.id}">
    <th scope="row" class="ml-num">${start + i + 1}</th>
    ${state.columns.map(c => `<td><input class="ml-cell" data-row="${r.id}" data-col="${c.id}" value="${escapeHtml(r.cells[c.id] || '')}" maxlength="${LIMITS.cell}" aria-label="${escapeHtml(c.name)}, row ${start + i + 1}" autocomplete="off"></td>`).join('')}
    <td class="ml-end"><button type="button" class="ml-del" data-del="${r.id}" aria-label="Delete row ${start + i + 1}">${icon('trash')}</button></td></tr>`).join('');
  $('mlTable').innerHTML = `<thead><tr><th class="ml-num" scope="col">#</th>${head}<th class="ml-end" scope="col"><span class="sr-only">Delete</span></th></tr></thead><tbody>${body || `<tr><td class="ml-none" colspan="${state.columns.length + 2}">No matches for “${escapeHtml(view.search)}”.</td></tr>`}</tbody>`;

  $('mlPager').innerHTML = pages > 1
    ? `<button class="btn btn-ghost" id="mlPrev" ${view.page === 1 ? 'disabled' : ''}>Previous</button><span class="meta">Page ${view.page} of ${pages}</span><button class="btn btn-ghost" id="mlNext" ${view.page === pages ? 'disabled' : ''}>Next</button>`
    : (rows.length !== state.rows.length ? `<span class="meta">${rows.length} of ${state.rows.length} shown</span>` : '');
  if (pages > 1) { $('mlPrev').onclick = () => { view.page--; render(); }; $('mlNext').onclick = () => { view.page++; render(); }; }
}

$('mlTable').addEventListener('input', e => {
  const cell = e.target.closest('.ml-cell');
  if (!cell) return;
  const row = state.rows.find(r => r.id === cell.dataset.row);
  if (!row) return;
  row.cells[cell.dataset.col] = cell.value;
  if (!dirty) setDirty(true);
});
$('mlTable').addEventListener('click', e => {
  const sort = e.target.closest('[data-sort]');
  const menu = e.target.closest('[data-col]');
  const del = e.target.closest('[data-del]');
  if (sort) {
    const id = sort.dataset.sort;
    if (view.sortId !== id) { view.sortId = id; view.sortDir = 'asc'; }
    else if (view.sortDir === 'asc') view.sortDir = 'desc';
    else view.sortId = null;
    view.page = 1; render();
  } else if (menu) openColumnDialog(menu.dataset.col);
  else if (del) {
    state.rows = state.rows.filter(r => r.id !== del.dataset.del);
    setDirty(true); render();
    showToast('Row removed. Press Discard changes to undo before saving.', 'success');
  }
});
$('mlSearch').addEventListener('input', e => { view.search = e.target.value; view.page = 1; render(); });

// ---------- add row / column ----------
function addRow() {
  if (state.rows.length >= LIMITS.rows) return showToast(`The list can have up to ${LIMITS.rows} rows.`, 'error');
  const row = { id: newId(), cells: {} };
  state.rows.push(row);
  view.search = ''; view.sortId = null; $('mlSearch').value = '';
  view.page = Math.ceil(state.rows.length / PAGE_SIZE);
  setDirty(true); render();
  document.querySelector(`.ml-cell[data-row="${row.id}"]`)?.focus();
}
function startFromScratch() {
  state.columns = [{ id: newId(), name: 'Name' }, { id: newId(), name: 'Role' }, { id: newId(), name: 'Contact' }];
  state.rows = [];
  setDirty(true); addRow();
}
$('mlAddRow').onclick = addRow;
$('mlEmptyAdd').onclick = startFromScratch;

const columnDialog = $('mlColumnDialog');
let editingColumn = null;
function openColumnDialog(columnId = null) {
  editingColumn = columnId;
  const column = state.columns.find(c => c.id === columnId);
  $('mlColumnTitle').textContent = column ? 'Edit column' : 'Add column';
  $('mlColumnName').value = column?.name || '';
  $('mlColumnDelete').hidden = !column;
  $('mlColumnError').hidden = true;
  columnDialog.showModal();
  $('mlColumnName').focus();
}
function saveColumn() {
  const name = $('mlColumnName').value.trim().slice(0, LIMITS.name);
  const error = $('mlColumnError');
  if (!name) { error.textContent = 'Give the column a name.'; error.hidden = false; return; }
  if (state.columns.some(c => c.id !== editingColumn && c.name.toLowerCase() === name.toLowerCase())) { error.textContent = 'Another column already uses that name.'; error.hidden = false; return; }
  if (editingColumn) state.columns.find(c => c.id === editingColumn).name = name;
  else {
    if (state.columns.length >= LIMITS.columns) { error.textContent = `The list can have up to ${LIMITS.columns} columns.`; error.hidden = false; return; }
    state.columns.push({ id: newId(), name });
  }
  columnDialog.close(); setDirty(true); render();
}
$('mlAddColumn').onclick = () => openColumnDialog();
$('mlColumnSave').onclick = saveColumn;
$('mlColumnName').onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); saveColumn(); } };
$('mlColumnCancel').onclick = () => columnDialog.close();
$('mlColumnDelete').onclick = () => {
  const column = state.columns.find(c => c.id === editingColumn);
  if (!column || !confirm(`Delete the “${column.name}” column and everything in it?`)) return;
  state.columns = state.columns.filter(c => c.id !== editingColumn);
  for (const row of state.rows) delete row.cells[editingColumn];
  if (view.sortId === editingColumn) view.sortId = null;
  columnDialog.close(); setDirty(true); render();
};

// ---------- import ----------
const importDialog = $('mlImportDialog');
let importGrid = null;
let pdfPages = null;   // text read from a PDF, kept so the column spacing can be changed

let xlsxLoading = null;
function loadXlsx() {
  if (window.XLSX) return Promise.resolve(window.XLSX);
  if (!xlsxLoading) {
    xlsxLoading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
      script.onload = () => resolve(window.XLSX);
      script.onerror = () => { xlsxLoading = null; reject(new Error('Excel support could not be loaded. Check your connection, or use a .csv file instead.')); };
      document.head.appendChild(script);
    });
  }
  return xlsxLoading;
}

let pdfLoading = null;
function loadPdfJs() {
  if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
  if (!pdfLoading) {
    const base = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/';
    pdfLoading = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = base + 'pdf.min.js';
      script.onload = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = base + 'pdf.worker.min.js'; resolve(window.pdfjsLib); };
      script.onerror = () => { pdfLoading = null; reject(new Error('PDF support could not be loaded. Check your connection, or use an Excel or CSV file instead.')); };
      document.head.appendChild(script);
    });
  }
  return pdfLoading;
}

// Reads the text pieces (with positions) from every page of a PDF.
async function readPdf(file) {
  const pdfjs = await loadPdfJs();
  let doc;
  try { doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise; }
  catch (error) { throw new Error(error?.name === 'PasswordException' ? 'This PDF is password protected. Remove the password and try again.' : 'That PDF could not be read.'); }
  const pages = [];
  for (let n = 1; n <= Math.min(doc.numPages, 60); n++) {
    const content = await (await doc.getPage(n)).getTextContent();
    pages.push({ items: content.items.map(i => ({ str: i.str, x: i.transform[4], y: i.transform[5], w: i.width, h: Math.abs(i.height) || Math.abs(i.transform[3]) })) });
  }
  return pages;
}
function gridFromPdf() { return gridFromPdfPages(pdfPages, { gap: $('mlGap').value }); }

function importOptions() { return { header: $('mlHeader').checked }; }
function mode() { return importDialog.querySelector('input[name=mlMode]:checked')?.value || 'replace'; }

function renderPreview() {
  const preview = $('mlPreview'), go = $('mlImportGo');
  $('mlPdfField').hidden = !pdfPages;
  if (!importGrid) { preview.innerHTML = ''; go.disabled = true; return; }
  const table = tableFromGrid(importGrid, importOptions());
  go.disabled = !table.columns.length;
  if (!table.columns.length) { preview.innerHTML = `<p class="meta">${pdfPages ? 'No table text was found in that PDF. Scanned pages and photos cannot be read; export a PDF straight from Google Sheets instead.' : 'No data found in that file.'}</p>`; return; }
  const sample = table.rows.slice(0, 4);
  preview.innerHTML = `<p><strong>${table.rows.length} ${table.rows.length === 1 ? 'row' : 'rows'}</strong> and <strong>${table.columns.length} ${table.columns.length === 1 ? 'column' : 'columns'}</strong> found.</p>
    <div class="ml-scroll"><table class="ml-table ml-sample"><thead><tr>${table.columns.map(c => `<th>${escapeHtml(c.name)}</th>`).join('')}</tr></thead><tbody>${sample.map(r => `<tr>${table.columns.map(c => `<td>${escapeHtml(r.cells[c.id] || '')}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
}
function showImportError(message) { const el = $('mlImportError'); el.hidden = !message; el.textContent = message || ''; }

function openImport() {
  importGrid = null; pdfPages = null;
  $('mlFile').value = ''; $('mlPaste').value = ''; $('mlHeader').checked = true; $('mlGap').value = 'normal';
  importDialog.querySelector(`input[name=mlMode][value=${state.rows.length ? 'append' : 'replace'}]`).checked = true;
  $('mlMode').hidden = !state.columns.length;
  showImportError(''); renderPreview();
  importDialog.showModal();
}
$('mlImport').onclick = openImport;
$('mlEmptyImport').onclick = openImport;
$('mlImportCancel').onclick = () => importDialog.close();
$('mlHeader').onchange = renderPreview;
$('mlGap').onchange = () => { if (pdfPages) { importGrid = gridFromPdf(); renderPreview(); } };

$('mlPaste').addEventListener('input', e => {
  $('mlFile').value = ''; showImportError(''); pdfPages = null;
  importGrid = e.target.value.trim() ? parseDelimited(e.target.value) : null;
  renderPreview();
});
$('mlFile').addEventListener('change', async e => {
  const file = e.target.files[0];
  $('mlPaste').value = ''; showImportError(''); importGrid = null; pdfPages = null; renderPreview();
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) return showImportError('That file is larger than 5 MB.');
  try {
    if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
      $('mlPreview').innerHTML = '<p class="meta">Reading the PDF…</p>';
      pdfPages = await readPdf(file);
      importGrid = gridFromPdf();
    } else if (/\.(xlsx|xls)$/i.test(file.name)) {
      const XLSX = await loadXlsx();
      const book = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      const sheet = book.Sheets[book.SheetNames[0]];
      importGrid = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: false, defval: '' });
    } else {
      importGrid = parseDelimited(await file.text());
    }
  } catch (error) {
    showImportError(error.message || 'That file could not be read.');
  }
  renderPreview();
});
$('mlImportGo').onclick = () => {
  if (!importGrid) return;
  const imported = tableFromGrid(importGrid, importOptions());
  const merged = mergeImport({ columns: state.columns, rows: state.rows }, imported, mode());
  state.columns = merged.columns; state.rows = merged.rows;
  view.search = ''; view.sortId = null; view.page = 1; $('mlSearch').value = '';
  importDialog.close(); setDirty(true); render();
  showToast(`Imported ${imported.rows.length} rows. Press Save changes to keep them.`, 'success');
};

// ---------- export ----------
function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const link = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
$('mlExportCsv').onclick = () => download(new Blob([toCsv(state.columns, currentView())], { type: 'text/csv;charset=utf-8' }), exportName('csv'));
$('mlExportXlsx').onclick = async () => {
  try {
    const XLSX = await loadXlsx();
    const sheet = XLSX.utils.aoa_to_sheet(toGrid(state.columns, currentView()));
    sheet['!cols'] = state.columns.map(c => ({ wch: Math.min(40, Math.max(10, c.name.length + 2)) }));
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book, sheet, 'Masterlist');
    XLSX.writeFile(book, exportName('xlsx'));
  } catch (error) { showToast(error.message, 'error'); }
};

// ---------- load / save ----------
async function load() {
  banner('');
  const { ok, data, error } = await apiJson(ENDPOINT);
  if (!ok) { state.loaded = false; renderStatus(); $('mlCount').textContent = 'Not available'; banner(error || 'The masterlist could not be loaded.'); return; }
  state.columns = data.columns || []; state.rows = data.rows || []; state.version = data.version || null; state.loaded = true;
  dirty = false; render();
}

$('mlSave').onclick = async () => {
  const payload = { columns: state.columns, rows: state.rows, baseVersion: state.version };
  if (JSON.stringify(payload).length > MAX_PAYLOAD) return showToast('The list is too large to save. Remove some rows or columns.', 'error');
  const button = $('mlSave'); button.disabled = true; button.textContent = 'Saving…';
  const { ok, data, error, status } = await apiJson(ENDPOINT, { method: 'PUT', body: JSON.stringify(payload) });
  button.textContent = 'Save changes';
  if (!ok) { button.disabled = false; if (status === 409) banner(error, true); else showToast(error || 'Could not save. Please try again.', 'error'); return; }
  state.version = data.version; banner(''); setDirty(false);
  showToast('Masterlist saved.', 'success');
};
$('mlDiscard').onclick = () => { if (confirm('Throw away your unsaved changes?')) load(); };
window.addEventListener('beforeunload', e => { if (dirty) { e.preventDefault(); e.returnValue = ''; } });

hydrateIcons(document);
await load();
