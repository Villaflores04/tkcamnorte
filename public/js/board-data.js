// Contributions, submissions and group progress for the Corkboard and Transit pages.
// The server decides who may do what; this file only asks and shows the answer.
import { apiJson } from '/js/common.js';

export const boardState = { available: false, mine: new Map(), progress: {}, responses: [], events: [] };

export async function loadBoard() {
  const { ok, data } = await apiJson('/announcements?resource=board');
  if (!ok || !data) { boardState.available = false; return boardState; }   // before the database update, features stay hidden
  const mine = new Map();
  for (const r of data.mine || []) { if (!mine.has(r.announcement_id)) mine.set(r.announcement_id, []); mine.get(r.announcement_id).push(r); }
  Object.assign(boardState, { available: true, mine, progress: data.progress || {}, responses: data.responses || [], events: data.events || [] });
  return boardState;
}
export const mineFor = id => boardState.mine.get(id) || [];

export async function sendBoardAction(body) {
  return apiJson('/announcements?resource=board', { method: 'POST', body: JSON.stringify(body) });
}
