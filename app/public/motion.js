// Small, quick animations. Everything here is skipped when Windows says "reduce motion", and nothing runs while idle.
'use strict';
(() => {
  const RM = matchMedia('(prefers-reduced-motion: reduce)');
  const NS = 'http://www.w3.org/2000/svg';

  // ---- pulse a button when what it did worked ----
  window.pulse = (b) => { if (!b) return; b.classList.remove('pulse'); void b.offsetWidth; b.classList.add('pulse'); b.addEventListener('animationend', () => b.classList.remove('pulse'), { once: true }); };

  // ---- icon crossfade (scale + blur): the button's icon turns into a tick, then back ----
  function swapIcon(b) {
    const old = b.querySelector('svg'); if (!old || b._swapping) return; b._swapping = true;
    const tick = document.createElementNS(NS, 'svg'); tick.setAttribute('viewBox', '0 0 24 24'); tick.setAttribute('class', 'i swap-in');
    const p = document.createElementNS(NS, 'path'); p.setAttribute('d', 'M5 12.5l4.5 4.5L19 7.5'); tick.appendChild(p);
    old.classList.add('swap-out'); b.appendChild(tick);
    setTimeout(() => {
      tick.setAttribute('class', 'i swap-out'); old.classList.replace('swap-out', 'swap-in');
      setTimeout(() => { tick.remove(); old.classList.remove('swap-in'); b._swapping = false; }, 240);
    }, 1400);
  }

  // remember the last button the user pressed, so a "done" toast can pulse it
  let lastBtn = null, lastAt = 0, lastPoint = { x: 0, y: 0, at: 0 };
  document.addEventListener('pointerdown', (e) => { const b = e.target.closest && e.target.closest('button'); if (b) { lastBtn = b; lastAt = Date.now(); } lastPoint = { x: e.clientX, y: e.clientY, at: Date.now() }; }, true);
  const toast0 = window.toast;
  if (toast0) window.toast = (text, kind) => {
    toast0(text, kind);
    if (kind === 'ok' && lastBtn && document.contains(lastBtn) && Date.now() - lastAt < 8000) { window.pulse(lastBtn); if (lastBtn.matches('#btnCopy, #btnHandoff')) swapIcon(lastBtn); }
  };

  // ---- primary buttons lean toward the cursor (the icon or label leans a bit more) ----
  const MAG = '.btn:not(.sec):not(:disabled), .side-btn.accent, .send:not(:disabled)';
  let magEl = null;
  const unlean = (b) => { if (!b) return; b.style.transform = ''; b.style.setProperty('--lx', '0px'); b.style.setProperty('--ly', '0px'); };
  document.addEventListener('pointermove', (e) => {
    if (RM.matches || e.pointerType === 'touch') return;
    const b = e.target.closest ? e.target.closest(MAG) : null;
    if (b !== magEl) { unlean(magEl); magEl = b; if (b) b.classList.add('mag'); }
    if (!b) return;
    const r = b.getBoundingClientRect(), c = (v) => Math.max(-1, Math.min(1, v));
    const dx = c((e.clientX - r.left - r.width / 2) / (r.width / 2)), dy = c((e.clientY - r.top - r.height / 2) / (r.height / 2));
    b.style.transform = `translate(${(dx * 3).toFixed(1)}px, ${(dy * 2.5).toFixed(1)}px)`;
    b.style.setProperty('--lx', (dx * 2.5).toFixed(1) + 'px'); b.style.setProperty('--ly', (dy * 2).toFixed(1) + 'px');
  }, { passive: true });
  document.documentElement.addEventListener('pointerleave', () => { unlean(magEl); magEl = null; });

  // ---- tab indicator glides: its front edge moves first, the back edge catches up ----
  function moveInk(ink, to, instant) {
    const L = to.offsetLeft, W = to.offsetWidth; if (!W) return;
    if (instant || RM.matches || !ink.style.width) { ink.style.left = L + 'px'; ink.style.width = W + 'px'; return; }
    const oL = ink.offsetLeft, oW = ink.offsetWidth; clearTimeout(ink._t);
    if (L >= oL) ink.style.width = (L + W - oL) + 'px'; else { ink.style.left = L + 'px'; ink.style.width = (oL + oW - L) + 'px'; }
    ink._t = setTimeout(() => { ink.style.left = L + 'px'; ink.style.width = W + 'px'; }, 110);
  }
  const tabs = document.getElementById('tabs');
  if (tabs) {
    const ink = document.createElement('i'); ink.id = 'tabInk'; tabs.appendChild(ink);
    const sync = (instant) => { const on = tabs.querySelector('button.on'); if (on) moveInk(ink, on, instant); };
    new MutationObserver(() => sync(false)).observe(tabs, { attributes: true, attributeFilter: ['class'], subtree: true });
    new ResizeObserver(() => sync(true)).observe(tabs);   // also fires when the panel is shown
    sync(true);
  }
  // the studio's New picture / Change / Video switch is rebuilt on every click, so its pill starts where the old one ended
  let segPrev = null;
  function seg(el) {
    const on = el.querySelector('button.on'); if (!on) return; el.dataset.ink = '1';
    const ink = document.createElement('i'); ink.className = 'segInk'; el.prepend(ink);
    if (segPrev) { ink.style.left = segPrev.L + 'px'; ink.style.width = segPrev.W + 'px'; void ink.offsetWidth; moveInk(ink, on, false); } else moveInk(ink, on, true);
    segPrev = { L: on.offsetLeft, W: on.offsetWidth };
  }

  // ---- studio pictures are revealed with a wipe, one after another ----
  const studio = document.getElementById('studio');
  if (studio) new MutationObserver((list) => {
    for (const m of list) for (const n of m.addedNodes) {
      if (n.nodeType !== 1) continue;
      if (n.matches('.seg:not([data-ink])')) seg(n); else n.querySelectorAll && n.querySelectorAll('.seg:not([data-ink])').forEach(seg);
      const figs = n.tagName === 'FIGURE' ? [n] : n.querySelectorAll ? [...n.querySelectorAll('figure')] : [];
      figs.forEach((f, i) => { f.style.setProperty('--d', Math.min(i, 8) * 45 + 'ms'); f.classList.add('wipe'); });
    }
  }).observe(studio, { childList: true, subtree: true });

  // ---- dialogs grow out of the button that opened them ----
  const bg = document.getElementById('modalBg'), modal = document.getElementById('modal');
  if (bg && modal) new MutationObserver(() => {
    if (bg.classList.contains('hidden')) return;
    const r = modal.getBoundingClientRect(), fresh = Date.now() - lastPoint.at < 800;
    modal.style.transformOrigin = fresh ? `${Math.round(lastPoint.x - r.left)}px ${Math.round(lastPoint.y - r.top)}px` : '50% 40%';
    modal.classList.remove('popin'); void modal.offsetWidth; modal.classList.add('popin');
  }).observe(bg, { attributes: true, attributeFilter: ['class'] });
})();
