// Import dialog for the Masterlist: a file from Google Sheets (PDF, Excel, CSV) or pasted cells.
// It only reads and previews; the page that opened it decides what to do with the result.
import { gridFromPdfPages } from '/js/pdf-table.js';
import { parseDelimited } from '/js/masterlist-data.js';
import { escapeHtml } from '/js/common.js';
import { loadXlsx } from '/js/xlsx-loader.js';
import { loadExcelJS, importXlsx } from '/js/xlsx-io.js';
import { usedExtent } from '/js/grid.js';
import { lookFromGrid } from '/js/masterlist-look.js';

const $ = id => document.getElementById(id);
let onImported = null;
let importedName = '';
// ---------- import ----------
const importDialog = document.getElementById('mlImportDialog');
let imported = null;   // { state, notes } ready to become a file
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


function renderPreview() {
  const preview = $('mlPreview'), go = $('mlImportGo');
  $('mlPdfField').hidden = !pdfPages;
  if (!imported) { preview.innerHTML = ''; go.disabled = true; return; }
  const { state, notes } = imported, sheet = state.sheets[0], used = usedExtent(sheet);
  if (!used.rows) { go.disabled = true; preview.innerHTML = `<p class="meta">${pdfPages ? 'No table text was found in that PDF. Scanned pages and photos cannot be read; download the Excel (.xlsx) version from Google Sheets instead.' : 'No data found in that file.'}</p>`; return; }
  go.disabled = false;
  const shown = Math.min(used.rows, 6), cols = Math.min(used.cols, 8);
  let body = '';
  for (let r = 0; r < shown; r++) { body += '<tr>'; for (let c = 0; c < cols; c++) body += `<td>${escapeHtml(sheet.cells[`${r},${c}`]?.v || '')}</td>`; body += '</tr>'; }
  preview.innerHTML = `<p><strong>${state.sheets.length} ${state.sheets.length === 1 ? 'sheet' : 'sheets'}</strong>${state.sheets.length > 1 ? ` (${escapeHtml(state.sheets.map(x => x.name).join(', '))})` : ''}. First sheet: <strong>${used.rows} rows</strong> and <strong>${used.cols} columns</strong>.</p>
    ${notes.map(n => `<p class="meta">${escapeHtml(n)}</p>`).join('')}
    <div class="ml-scroll"><table class="ml-table ml-sample"><tbody>${body}</tbody></table></div>`;
}
function showImportError(message) { const el = $('mlImportError'); el.hidden = !message; el.textContent = message || ''; }

export function openImport(callback) {
  onImported = callback; importedName = '';
  imported = null; pdfPages = null;
  $('mlFile').value = ''; $('mlPaste').value = ''; $('mlGap').value = 'normal';
  showImportError(''); renderPreview();
  importDialog.showModal();
}
$('mlImportCancel').onclick = () => importDialog.close();
$('mlGap').onchange = () => { if (pdfPages) { imported = { state: lookFromGrid(gridFromPdf()), notes: [] }; renderPreview(); } };

$('mlPaste').addEventListener('input', e => {
  $('mlFile').value = ''; showImportError(''); pdfPages = null;
  imported = e.target.value.trim() ? { state: lookFromGrid(parseDelimited(e.target.value)), notes: [] } : null;
  renderPreview();
});
$('mlFile').addEventListener('change', async e => {
  const file = e.target.files[0];
  importedName = file?.name || '';
  $('mlPaste').value = ''; showImportError(''); imported = null; pdfPages = null; renderPreview();
  if (!file) return;
  if (file.size > 5 * 1024 * 1024) return showImportError('That file is larger than 5 MB.');
  try {
    if (/\.pdf$/i.test(file.name) || file.type === 'application/pdf') {
      $('mlPreview').innerHTML = '<p class="meta">Reading the PDF…</p>';
      pdfPages = await readPdf(file);
      imported = { state: lookFromGrid(gridFromPdf()), notes: ['A PDF has no colors or formulas, so the text was imported and the green Masterlist style was rebuilt around it. For an exact copy, download the Excel (.xlsx) file from Google Sheets.'] };
    } else if (/\.xlsx$/i.test(file.name)) {
      $('mlPreview').innerHTML = '<p class="meta">Reading the Excel file…</p>';
      imported = await importXlsx(await loadExcelJS(), await file.arrayBuffer());
    } else if (/\.xls$/i.test(file.name)) {
      const XLSX = await loadXlsx();
      const book = XLSX.read(await file.arrayBuffer(), { type: 'array' });
      imported = { state: lookFromGrid(XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { header: 1, raw: false, defval: '' })), notes: ['This older .xls format keeps text only. Save it as .xlsx first to keep colors and merged cells.'] };
    } else {
      imported = { state: lookFromGrid(parseDelimited(await file.text())), notes: [] };
    }
  } catch (error) {
    showImportError(error.message || 'That file could not be read.');
  }
  renderPreview();
});
$('mlImportGo').onclick = () => {
  if (!imported) return;
  const name = importedName.replace(/\.[^.]+$/, '').trim() || 'Imported list';
  importDialog.close();
  onImported?.(imported.state, name);
};
