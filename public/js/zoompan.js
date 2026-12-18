// Shared pan and zoom gestures for the Corkboard.
// One finger scrolls natively (the viewport must be overflow:auto with touch-action: pan-x pan-y);
// two fingers pinch; double-tap / double-click zooms; Ctrl/Cmd + wheel zooms; a mouse can drag to pan.
//   api.getZoom()          current zoom
//   api.zoomAt(z, cx, cy)  set zoom keeping viewport point (cx, cy) fixed
//   api.zooming(on)        optional: called while a pinch or wheel zoom runs, so the board can be promoted to its own layer
//   api.fit()              reset to fit
//   api.ignore             selector of elements that keep their own taps (notes, controls)
export function attachZoomPan(vp, api) {
  const { getZoom, zoomAt, fit, ignore } = api;
  const zooming = api.zooming || (() => {});
  const dist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  const mid = t => { const r = vp.getBoundingClientRect(); return [(t[0].clientX + t[1].clientX) / 2 - r.left, (t[0].clientY + t[1].clientY) / 2 - r.top]; };
  let pinch = null;
  vp.addEventListener('touchstart', e => { if (e.touches.length === 2) { pinch = { d: dist(e.touches), z: getZoom() }; zooming(true); } }, { passive: true });
  vp.addEventListener('touchmove', e => {
    if (e.touches.length !== 2 || !pinch) return;
    e.preventDefault();
    const [cx, cy] = mid(e.touches);
    zoomAt(pinch.z * dist(e.touches) / pinch.d, cx, cy, true);
  }, { passive: false });
  vp.addEventListener('touchend', e => { if (e.touches.length < 2 && pinch) { pinch = null; zooming(false); } }, { passive: true });
  vp.addEventListener('touchcancel', () => { pinch = null; zooming(false); }, { passive: true });

  vp.addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.metaKey) return;
    e.preventDefault();
    const r = vp.getBoundingClientRect();
    zooming(true);
    zoomAt(getZoom() * Math.exp(-e.deltaY * 0.01), e.clientX - r.left, e.clientY - r.top, true);
    zooming(false);
  }, { passive: false });

  const toggleZoomAt = (cx, cy) => { if (getZoom() > 1.2) fit(); else zoomAt(1.6, cx, cy); };
  let lastTap = { t: 0, x: 0, y: 0 }, touchToggledAt = 0;
  vp.addEventListener('touchend', e => {
    if (e.touches.length || e.changedTouches.length !== 1 || e.target.closest(ignore)) return;
    const t = e.changedTouches[0], now = Date.now();
    if (now - lastTap.t < 320 && Math.hypot(t.clientX - lastTap.x, t.clientY - lastTap.y) < 30) {
      const r = vp.getBoundingClientRect(); toggleZoomAt(t.clientX - r.left, t.clientY - r.top); touchToggledAt = now; lastTap = { t: 0, x: 0, y: 0 };
    } else lastTap = { t: now, x: t.clientX, y: t.clientY };
  }, { passive: true });
  vp.addEventListener('dblclick', e => {
    if (e.target.closest(ignore) || Date.now() - touchToggledAt < 600) return; // touch already handled
    const r = vp.getBoundingClientRect(); toggleZoomAt(e.clientX - r.left, e.clientY - r.top);
  });

  // Mouse drag to pan (touch scrolls natively); a drag never opens whatever is under the pointer.
  let drag = null, dragged = false;
  vp.addEventListener('pointerdown', e => {
    if (e.pointerType !== 'mouse' || e.button !== 0 || e.target.closest('.cb-zoom')) return;
    drag = { x: e.clientX, y: e.clientY, sl: vp.scrollLeft, st: vp.scrollTop }; dragged = false;
  });
  addEventListener('pointermove', e => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (!dragged && Math.hypot(dx, dy) > 5) { dragged = true; vp.classList.add('is-panning'); }
    if (dragged) { vp.scrollLeft = drag.sl - dx; vp.scrollTop = drag.st - dy; }
  });
  addEventListener('pointerup', () => { drag = null; vp.classList.remove('is-panning'); setTimeout(() => { dragged = false; }, 0); });
  vp.addEventListener('click', e => { if (dragged) { e.stopPropagation(); e.preventDefault(); } }, true);
}
