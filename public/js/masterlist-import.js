// Import dialog for the Masterlist: a file from Google Sheets (PDF, Excel, CSV) or pasted cells.
// It only reads and previews; the page that opened it decides what to do with the result.
import { gridFromPdfPages } from '/js/pdf-table.js';
import { parseDelimited, tableFromGrid } from '/js/masterlist-data.js';
import { escapeHtml } from '/js/common.js';
import { loadXlsx } from '/js/xlsx-loader.js';

const $ = id => document.getElementById(id);
let onImported = null;
let importedName = '';
// ---------- import ----------
const importDialog = document.getElementById('mlImportDialog');
let importGrid = null;
let pdfPages = null;   // text read from a PDF, kept so the column spacing can be changed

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

export function openImport(callback) {
  onImported = callback; importedName = '';
  importGrid = null; pdfPages = null;
  $('mlFile').value = ''; $('mlPaste').value = ''; $('mlHeader').checked = true; $('mlGap').value = 'normal';
  showImportError(''); renderPreview();
  importDialog.showModal();
}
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
  importedName = file?.name || '';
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
  const table = tableFromGrid(importGrid, importOptions());
  const name = importedName.replace(/\.[^.]+$/, '').trim() || 'Imported list';
  importDialog.close();
  onImported?.(table, name);
};
