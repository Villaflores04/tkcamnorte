// Masterlist home: the files as cards. Open one to edit it, import a new one, or delete one.
import { requireAuth, initShell, apiJson, escapeHtml, showToast, bottomNav, hydrateIcons, relativeTime } from '/js/common.js';
import { openImport } from '/js/masterlist-import.js';
import { newId } from '/js/masterlist-data.js';

const ENDPOINT = '/users/all?resource=masterlist';
const user = await requireAuth('admin');
if (!user) throw new Error('auth');
initShell(user);
document.getElementById('bottomNavHost').innerHTML = bottomNav('masterlist');
const $ = id => document.getElementById(id);

function banner(message) { const el = $('mlBanner'); el.hidden = !message; el.textContent = message || ''; }
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function previewTable(rows) {
  if (!rows?.length) return '<div class="ml-thumb-empty">Empty</div>';
  return `<table class="ml-thumb" aria-hidden="true"><tbody>${rows.map((r, i) => `<tr>${r.map(c => `<${i ? 'td' : 'th'}>${escapeHtml(c)}</${i ? 'td' : 'th'}>`).join('')}</tr>`).join('')}</tbody></table>`;
}

function card(file) {
  return `<article class="ml-file">
    <a class="ml-file-open" href="/masterlist-editor.html?id=${encodeURIComponent(file.id)}" aria-label="Open ${escapeHtml(file.name)}">
      <div class="ml-thumb-wrap">${previewTable(file.preview)}</div>
      <div class="ml-file-info"><strong>${escapeHtml(file.name)}</strong>
        <span class="meta">${plural(file.row_count, 'row')}, ${plural(file.column_count, 'column')}</span>
        <span class="meta">Edited ${relativeTime(file.updated_at)}</span></div>
    </a>
    <button class="ml-file-delete" type="button" data-delete="${escapeHtml(file.id)}" data-name="${escapeHtml(file.name)}" aria-label="Delete ${escapeHtml(file.name)}">Delete</button>
  </article>`;
}

async function load() {
  banner('');
  const { ok, data, error } = await apiJson(ENDPOINT);
  if (!ok) { $('mlFiles').innerHTML = ''; $('mlEmpty').hidden = true; banner(error || 'The masterlist could not be loaded.'); return; }
  $('mlFiles').innerHTML = data.files.map(card).join('');
  $('mlEmpty').hidden = data.files.length > 0;
}

async function createFile(name, columns, rows) {
  const { ok, data, error } = await apiJson(ENDPOINT, { method: 'POST', body: JSON.stringify({ name, columns, rows }) });
  if (!ok) return showToast(error || 'Could not create the file.', 'error');
  location.href = `/masterlist-editor.html?id=${encodeURIComponent(data.id)}`;
}

$('mlFiles').addEventListener('click', async e => {
  const button = e.target.closest('[data-delete]');
  if (!button || !confirm(`Delete “${button.dataset.name}”? This cannot be undone.`)) return;
  const { ok, error } = await apiJson(`${ENDPOINT}&id=${encodeURIComponent(button.dataset.delete)}`, { method: 'DELETE' });
  if (!ok) return showToast(error || 'Could not delete the file.', 'error');
  showToast('File deleted.', 'success');
  load();
});

const importFile = () => openImport((table, name) => createFile(name, table.columns, table.rows));
$('mlImport').onclick = importFile;
$('mlEmptyImport').onclick = importFile;
$('mlNew').onclick = () => {
  const name = prompt('Name the new file', 'New list');
  if (!name?.trim()) return;
  createFile(name.trim(), [{ id: newId(), name: 'Name' }, { id: newId(), name: 'Role' }, { id: newId(), name: 'Contact' }], []);
};

hydrateIcons(document);
await load();
