// The "Responses" part of a note's detail sheet: group progress, my reports, forms, and the coordinator queue.
import { escapeHtml as esc, formatDate, relativeTime, showToast } from '/js/common.js';
import { boardState, mineFor, sendBoardAction, loadBoard } from '/js/board-data.js';
import { takesContributions, needStates } from '/js/board.js';

const peso = n => `₱${Number(n || 0).toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const TAG = { pending: 'Waiting for review', verified: 'Verified', rejected: 'Not accepted' };
const METHODS = ['GCash', 'Bank transfer', 'Cash', 'Other'];
const EVENT = { reported: 'reported', edited: 'edited a report', withdrawn: 'withdrew a report', verified: 'verified', rejected: 'did not accept', reopened: 'reopened' };
const bar = (n, total) => `<span class="rp-bar" aria-hidden="true"><i style="width:${total ? Math.min(100, Math.round(n / total * 100)) : 0}%"></i></span>`;

export function panelHtml(post, { userId, isAdmin, receipt }) {
  if (!boardState.available) return '';
  const wantsPay = takesContributions(post), wantsSub = Boolean(post.requires_submission);
  const group = boardState.progress[post.id];
  if (!wantsPay && !wantsSub && !(post.requires_ack && group)) return post.board_status === 'cancelled' ? '<p class="cb-d-state warn">This item was cancelled.</p>' : '';
  const mine = mineFor(post.id), needs = needStates(post, receipt, mine);
  const cancelled = post.board_status === 'cancelled';
  let html = '<section class="rp" aria-label="Responses">';
  if (cancelled) html += '<p class="cb-d-state warn">This item was cancelled. No more reports are accepted.</p>';
  if (group) {
    const rows = [];
    if (post.requires_ack) rows.push(`<div class="rp-row"><span>Confirmed Got it!</span><b>${group.acknowledged} of ${group.members}</b>${bar(group.acknowledged, group.members)}</div>`);
    if (wantsPay) rows.push(`<div class="rp-row"><span>Payments verified</span><b>${group.contributors} of ${group.members} · ${peso(group.contributionTotal)}</b>${bar(group.contributors, group.members)}</div>${group.contributionPending ? `<p class="rp-note">${group.contributionPending} more waiting for review.</p>` : ''}`);
    if (wantsSub) rows.push(`<div class="rp-row"><span>Submissions accepted</span><b>${group.submitted} of ${group.members}</b>${bar(group.submitted, group.members)}</div>${group.submissionPending ? `<p class="rp-note">${group.submissionPending} more waiting for review.</p>` : ''}`);
    html += `<h3>Group progress</h3>${rows.join('')}`;
  }
  if (wantsPay || wantsSub) {
    const paid = mine.filter(r => r.kind === 'contribution' && r.status === 'verified').reduce((n, r) => n + Number(r.amount), 0);
    html += `<h3>Your progress</h3><p class="rp-note">${[
      post.amount_due != null ? `Amount due: ${peso(post.amount_due)}` : '',
      wantsPay ? `Verified so far: ${peso(paid)}` : '',
      needs.contribution === 'done' ? 'Your payment is complete.' : '',
      needs.submission === 'done' ? 'Your submission was accepted.' : ''
    ].filter(Boolean).join(' · ')}</p>`;
    html += `<ul class="rp-list">${mine.map(r => reportItem(r)).join('') || '<li class="rp-note">You have not reported anything yet.</li>'}</ul>`;
    if (!cancelled) {
      if (wantsPay) html += form('contribution', post);
      if (wantsSub) html += form('submission', post);
    }
  }
  if (isAdmin) html += queue(post, userId);
  return html + '</section>';
}
const reportItem = r => `<li class="rp-item s-${r.status}" data-rid="${esc(r.id)}"><div><b>${r.kind === 'contribution' ? peso(r.amount) : 'Submission'}</b> <span class="tr-tag rp-${r.status}">${TAG[r.status]}</span><small>${esc([r.method, r.reference, r.note].filter(Boolean).join(' · '))}${r.link_url ? ` · <a href="${esc(r.link_url)}" target="_blank" rel="noopener">link</a>` : ''}</small>${r.review_note ? `<small>Coordinator: ${esc(r.review_note)}</small>` : ''}<small>${esc(relativeTime(r.created_at))}</small></div>${r.status === 'verified' ? '' : `<div class="rp-btns"><button type="button" class="btn btn-ghost" data-rp="edit" data-id="${esc(r.id)}">Edit</button><button type="button" class="btn btn-ghost" data-rp="withdraw" data-id="${esc(r.id)}">Withdraw</button></div>`}</li>`;
function form(kind, post) {
  if (kind === 'contribution') {
    const left = post.amount_due != null ? Math.max(0, Number(post.amount_due) - mineFor(post.id).filter(r => r.kind === 'contribution' && r.status === 'verified').reduce((n, r) => n + Number(r.amount), 0)) : '';
    return `<form class="rp-form" data-kind="contribution" novalidate><h3>Report my payment</h3><p class="rp-note">A coordinator checks your report before it counts.</p>
      <label>Amount paid (₱)<input name="amount" type="number" inputmode="decimal" min="0.01" step="0.01" value="${left || ''}" required></label>
      <label>How did you pay?<select name="method">${METHODS.map(m => `<option>${m}</option>`).join('')}</select></label>
      <label>Reference number<input name="reference" maxlength="80" autocomplete="off"></label>
      <label>Note<input name="note" maxlength="500" autocomplete="off"></label>
      <div class="rp-btns"><button class="btn" type="submit">Report payment</button><button class="btn btn-ghost" type="button" data-rp="cancel-edit" hidden>Cancel</button></div></form>`;
  }
  return `<form class="rp-form" data-kind="submission" novalidate><h3>Submit</h3><p class="rp-note">A coordinator reviews what you send.</p>
    <label>Note<textarea name="note" rows="3" maxlength="500"></textarea></label>
    <label>Link (optional)<input name="linkUrl" type="url" placeholder="https://" maxlength="500"></label>
    <div class="rp-btns"><button class="btn" type="submit">Submit</button><button class="btn btn-ghost" type="button" data-rp="cancel-edit" hidden>Cancel</button></div></form>`;
}
function queue(post, userId) {
  const items = boardState.responses.filter(r => r.announcement_id === post.id);
  const log = boardState.events.filter(e => e.announcement_id === post.id).slice(0, 8);
  const names = new Map(boardState.responses.map(r => [r.id, r.member_name]));
  return `<h3>Coordinator review</h3><ul class="rp-list">${items.map(r => `<li class="rp-item s-${r.status}"><div><b>${esc(r.member_name || 'Member')}</b> · ${r.kind === 'contribution' ? peso(r.amount) : 'Submission'} <span class="tr-tag rp-${r.status}">${TAG[r.status]}</span><small>${esc([r.method, r.reference, r.note].filter(Boolean).join(' · '))}${r.link_url ? ` · <a href="${esc(r.link_url)}" target="_blank" rel="noopener">link</a>` : ''}</small><small>${esc(relativeTime(r.created_at))}</small></div>${
    r.user_id === userId ? '<small class="rp-note">Another coordinator must review your own report.</small>'
    : r.status === 'pending' ? `<div class="rp-btns"><input class="rp-reason" placeholder="Note (optional)" maxlength="300" aria-label="Review note"><button class="btn" type="button" data-rp="verify" data-id="${esc(r.id)}">Verify</button><button class="btn btn-ghost" type="button" data-rp="reject" data-id="${esc(r.id)}">Not accepted</button></div>`
    : `<div class="rp-btns"><button class="btn btn-ghost" type="button" data-rp="reopen" data-id="${esc(r.id)}">Reopen</button></div>`}</li>`).join('') || '<li class="rp-note">No reports yet.</li>'}</ul>
    ${log.length ? `<details class="rp-log"><summary>Activity</summary><ul>${log.map(e => `<li>${esc(names.get(e.response_id) || 'Someone')} · ${esc(EVENT[e.action] || e.action)}${e.detail?.amount ? ` ${peso(e.detail.amount)}` : ''} · ${esc(relativeTime(e.created_at))}</li>`).join('')}</ul></details>` : ''}`;
}

// Attach behaviour once to the sheet body. getPost() returns the open note; done() redraws after a change.
export function bindPanel(host, getPost, done) {
  let editing = null;
  host.addEventListener('submit', async e => {
    const f = e.target.closest('.rp-form'); if (!f) return;
    e.preventDefault();
    const p = getPost(); if (!p) return;
    const fd = Object.fromEntries(new FormData(f));
    const btn = f.querySelector('[type=submit]'); btn.disabled = true;
    const body = editing && editing.kind === f.dataset.kind ? { action: 'edit', id: editing.id, ...fd } : { action: 'submit', announcementId: p.id, kind: f.dataset.kind, ...fd };
    const { ok, error } = await sendBoardAction(body);
    btn.disabled = false;
    if (!ok) return showToast(error || 'Could not save. Please try again.', 'error');
    editing = null; await loadBoard(); done();
    showToast(f.dataset.kind === 'contribution' ? 'Payment reported. A coordinator will verify it.' : 'Submitted for review.', 'success');
  });
  host.addEventListener('click', async e => {
    const b = e.target.closest('[data-rp]'); if (!b) return;
    const act = b.dataset.rp, id = b.dataset.id;
    if (act === 'cancel-edit') { editing = null; return done(); }
    if (act === 'edit') {
      const r = Object.values([...boardState.mine.values()].flat()).find(x => x.id === id); if (!r) return;
      editing = r;
      const f = host.querySelector(`.rp-form[data-kind="${r.kind}"]`); if (!f) return;
      for (const [k, v] of [['amount', r.amount], ['method', r.method], ['reference', r.reference], ['note', r.note], ['linkUrl', r.link_url]]) if (f.elements[k]) f.elements[k].value = v ?? '';
      f.querySelector('[type=submit]').textContent = 'Save changes'; f.querySelector('[data-rp=cancel-edit]').hidden = false;
      return f.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    if (act === 'withdraw' && !confirm('Withdraw this report?')) return;
    b.disabled = true;
    const reviewNote = b.closest('li')?.querySelector('.rp-reason')?.value || '';
    const { ok, error } = await sendBoardAction({ action: act, id, reviewNote });
    if (!ok) { b.disabled = false; return showToast(error || 'Could not save. Please try again.', 'error'); }
    await loadBoard(); done();
    showToast({ verify: 'Verified.', reject: 'Marked as not accepted.', reopen: 'Reopened for review.', withdraw: 'Report withdrawn.' }[act] || 'Saved.', 'success');
  });
}
