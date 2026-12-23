'use strict';
const $ = (id) => document.getElementById(id);
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = text; return e; }
async function api(url, body) {
  const r = await fetch(url, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const ct = r.headers.get('content-type') || '';
  return ct.includes('json') ? r.json() : r.text();
}
const S = { st: null, models: [], projectId: null, chatId: null, es: null, lastId: 0, stick: true, tab: 'progress', collapsed: {}, prev: {}, files: {}, ctlFor: '', sig: {}, modalKind: '', panelKey: '', mention: { open: false, items: [], idx: 0 } };
const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* ignore */ } };
const curChat = () => S.st && S.st.chats.find((c) => c.id === S.chatId);
const curProject = () => S.st && S.st.projects.find((p) => p.id === (curChat() ? curChat().projectId : S.projectId));
const modelInfo = (id) => S.models.find((m) => m.id === id);
const gb = (n) => (n / 1e9).toFixed(1) + ' GB';
const fmtDur = (ms) => { const s = Math.round(ms / 1000); return s < 60 ? s + 's' : s < 3600 ? Math.floor(s / 60) + 'm ' + (s % 60) + 's' : Math.floor(s / 3600) + 'h ' + Math.floor(s % 3600 / 60) + 'm'; };

// A styled question box in place of the plain browser pop-up. The first paragraph is the title, the rest explains.
// A last paragraph like "Start anyway?" becomes the OK button. Escape or a click outside cancels; the safe button has focus when danger is true.
// With a value it also shows a text field, and OK resolves to what was typed.
function ask(message, ok, danger, value) {
  return new Promise((resolve) => {
    const parts = String(message).split('\n\n'), title = parts.shift();
    if (!ok && parts.length && /^[A-Z][\w ]{1,24}\?$/.test(parts[parts.length - 1])) ok = parts.pop().replace('?', '');
    const bg = el('div', 'askbg'), box = el('div', 'ask'), keep = document.activeElement;
    box.setAttribute('role', 'alertdialog'); box.setAttribute('aria-modal', 'true');
    box.appendChild(el('h3', '', title)); if (parts.length) box.appendChild(el('p', '', parts.join('\n\n')));
    const inp = value === undefined ? null : el('input'); if (inp) { inp.type = 'text'; inp.value = value; inp.maxLength = 80; inp.setAttribute('aria-label', title); inp.onkeydown = (e) => { if (e.key === 'Enter') yes.click(); }; box.appendChild(inp); }
    const row = el('div', 'askrow'), no = el('button', 'btn sec', 'Cancel'), yes = el('button', 'btn' + (danger ? ' danger2' : ''), ok || 'OK');
    row.append(no, yes); box.appendChild(row); bg.appendChild(box); document.body.appendChild(bg);
    const done = (v) => { document.removeEventListener('keydown', key, true); bg.remove(); if (keep && keep.focus) keep.focus(); resolve(v); };
    const key = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); done(false); }   // only this box, not the window under it
      else if (e.key === 'Tab') { e.preventDefault(); const f = inp ? [inp, no, yes] : [no, yes]; f[(f.indexOf(document.activeElement) + (e.shiftKey ? f.length - 1 : 1)) % f.length].focus(); }
    };
    document.addEventListener('keydown', key, true);
    yes.onclick = () => done(inp ? inp.value.trim() : true); no.onclick = () => done(false); bg.onclick = (e) => { if (e.target === bg) done(false); };
    (inp || (danger ? no : yes)).focus(); if (inp) inp.select();
  });
}
function toast(text, kind) { const t = el('div', 'toast ' + (kind || ''), text); $('toasts').appendChild(t); setTimeout(() => t.remove(), kind === 'bad' ? 9000 : 5000); }
function beep() { try { const c = new (window.AudioContext || window.webkitAudioContext)(), o = c.createOscillator(), g = c.createGain(); o.frequency.value = 660; g.gain.value = 0.06; o.connect(g); g.connect(c.destination); o.start(); setTimeout(() => { o.frequency.value = 880; }, 140); setTimeout(() => { o.stop(); c.close(); }, 320); } catch (e) { /* no audio */ } }
function menu(x, y, items) {
  document.querySelectorAll('.ctx').forEach((m) => m.remove());
  const m = el('div', 'ctx'); m.style.cssText = 'position:fixed;z-index:70;background:var(--card);border:1px solid var(--line);border-radius:10px;box-shadow:var(--shadow);padding:4px;min-width:150px;left:' + Math.min(x, innerWidth - 170) + 'px;top:' + Math.min(y, innerHeight - items.length * 34 - 10) + 'px';
  for (const it of items) { const b = el('div', '', it.label); b.style.cssText = 'padding:6px 12px;border-radius:6px;cursor:pointer;' + (it.danger ? 'color:var(--red)' : ''); b.onmouseenter = () => { b.style.background = 'var(--accent-soft)'; }; b.onmouseleave = () => { b.style.background = ''; }; b.onclick = () => { m.remove(); it.fn(); }; m.appendChild(b); }
  document.body.appendChild(m); setTimeout(() => document.addEventListener('click', () => m.remove(), { once: true }), 0);
}

// ---------- markdown (safe: everything goes through textContent) ----------
function inline(parent, text) {
  for (const part of text.split(/(`[^`]+`|\*\*[^*]+\*\*)/)) {
    if (!part) continue;
    if (part[0] === '`' && part.length > 2) parent.appendChild(el('code', '', part.slice(1, -1)));
    else if (part.startsWith('**') && part.length > 4) parent.appendChild(el('strong', '', part.slice(2, -2)));
    else parent.appendChild(document.createTextNode(part));
  }
}
function renderMd(text) {
  const box = el('div', 'text');
  text.split('```').forEach((seg, i) => {
    if (i % 2 === 1) {
      const nl = seg.indexOf('\n'); const code = nl >= 0 && /^[\w+#.-]*$/.test(seg.slice(0, nl).trim()) ? seg.slice(nl + 1) : seg;
      const pre = el('pre'); const txt = code.replace(/\n$/, ''); pre.appendChild(el('code', '', txt));
      const cb = el('button', 'copybtn', 'Copy'); cb.onclick = () => { navigator.clipboard.writeText(txt).then(() => { cb.textContent = 'Copied'; setTimeout(() => { cb.textContent = 'Copy'; }, 1200); }); }; pre.appendChild(cb);
      box.appendChild(pre); return;
    }
    let list = null, para = [];
    const flush = () => { if (para.length) { const p = el('p'); para.forEach((l, k) => { if (k) p.appendChild(document.createElement('br')); inline(p, l); }); box.appendChild(p); para = []; } };
    for (const line of seg.split('\n')) {
      let m;
      if ((m = line.match(/^(#{1,3})\s+(.*)/))) { flush(); list = null; const h = el('h' + m[1].length); inline(h, m[2]); box.appendChild(h); }
      else if ((m = line.match(/^\s*([-*]|\d+\.)\s+(.*)/))) { flush(); const ord = /\d/.test(m[1]); if (!list || list.tagName !== (ord ? 'OL' : 'UL')) { list = el(ord ? 'ol' : 'ul'); box.appendChild(list); } const li = el('li'); inline(li, m[2]); list.appendChild(li); }
      else if (!line.trim()) { flush(); list = null; }
      else { list = null; para.push(line); }
    }
    flush();
  });
  return box;
}

// ---------- feed ----------
const TOOL_IC = { read: '📖', edit: '✏️', write: '📝', bash: '⌨️', grep: '🔎', glob: '🔎', list: '📂', todowrite: '☑️', task: '🧩' };
// ---------- live word-by-word view (toggle) ----------
S.liveOn = false; S.liveEls = {};   // follows the server setting liveStream
function clearLive(pid) {
  if (pid) { if (S.liveEls[pid]) { S.liveEls[pid].remove(); delete S.liveEls[pid]; } return; }
  for (const k of Object.keys(S.liveEls)) { S.liveEls[k].remove(); delete S.liveEls[k]; }
}
function handleLive(ev) {
  if (!S.liveOn || !ev.pid || !ev.delta) return;
  const feed = $('feed'); let n = S.liveEls[ev.pid];
  if (!n) {
    n = el('div', 'ev livebox ' + ev.kind); n.appendChild(el('div', 'livelabel', ev.kind === 'reasoning' ? 'Thinking, live' : 'Writing, live'));
    n._t = document.createTextNode(''); const b = el('div', 'livetext'); b.appendChild(n._t); n.appendChild(b); feed.appendChild(n); S.liveEls[ev.pid] = n;
  }
  n._t.nodeValue += ev.delta;
  const tx = n.querySelector('.livetext'); tx.scrollTop = tx.scrollHeight;
  if (S.stick) feed.scrollTop = feed.scrollHeight;
}
function paintLiveBtn() { const b = $('btnLive'); b.classList.toggle('livebtn-on', S.liveOn); b.dataset.tip = S.liveOn ? 'Live typing: on' : 'Live typing: off'; b.setAttribute('aria-pressed', S.liveOn); }
$('btnLive').onclick = async () => { const on = !S.liveOn; S.liveOn = on; if (!on) clearLive(); paintLiveBtn(); await api('/api/settings', { settings: { liveStream: on } }); toast(on ? 'Live typing is on. It starts with the next session (a few seconds of extra start-up each time).' : 'Live typing is off. You see each finished block.', ''); };
paintLiveBtn();

function addEvent(ev) {
  S.lastId = Math.max(S.lastId, ev.id || 0);
  if (ev.pid) clearLive(ev.pid);
  if (ev.t === 'session' || ev.t === 'proc') clearLive();
  const feed = $('feed'); let n = null;
  switch (ev.t) {
    case 'user': n = el('div', 'ev user', ev.text); break;
    case 'text': n = renderMd(ev.text); n.classList.add('ev'); break;
    case 'reasoning': { n = el('details', 'ev think'); n.appendChild(el('summary', '', 'Thinking: ' + ev.text.replace(/\s+/g, ' ').slice(0, 90) + (ev.text.length > 90 ? '…' : ''))); n.appendChild(el('div', '', ev.text)); break; }
    case 'tool': {
      n = el('div', 'ev tool' + (ev.error ? ' err' : ''));
      const h = el('div', 'th'); h.appendChild(el('span', 'ic', TOOL_IC[ev.tool] || '🔧')); h.appendChild(el('span', 'tn', ev.tool)); h.appendChild(el('span', 'ts', ev.summary || ''));
      const b = el('div', 'tb');
      if (ev.diff) { for (const l of (ev.diff.old || '').split('\n')) if (ev.diff.old) b.appendChild(el('span', 'dl d', '- ' + l)); for (const l of (ev.diff.new || '').split('\n')) b.appendChild(el('span', 'dl a', '+ ' + l)); }
      else if (ev.output) b.textContent = ev.output;
      if (ev.diff && ev.output && ev.error) b.appendChild(el('div', '', ev.output));
      h.onclick = () => n.classList.toggle('open');
      n.appendChild(h); if (b.childNodes.length) n.appendChild(b); else h.style.cursor = 'default';
      break;
    }
    case 'session': n = el('div', 'session', ev.text); break;
    case 'script': n = el('div', 'ev sysline ' + (ev.kind || ''), ev.text); break;
    case 'tests': { n = el('div', 'ev tests ' + (ev.ok ? 'ok' : 'bad')); n.appendChild(el('b', '', ev.ok ? '✔ Tests passed' : '✘ Tests failed')); if (ev.text) n.appendChild(el('pre', '', ev.text)); break; }
    case 'checkpoint': n = el('div', 'ev ckpt', '✔ Saved ' + ev.text); break;
    case 'error': n = el('div', 'ev errbox', ev.text); break;
    case 'proc': n = el('div', 'ev procline', '— ' + ev.text + ' —'); break;
    case 'summary': {
      n = el('div', 'ev summary ' + ev.result);
      const title = { done: '✔ Finished', stopped: '■ Stopped', blocked: '⚠ Needs you', error: '✘ Stopped by an error' }[ev.result] || 'Run ended';
      n.appendChild(el('div', 'sh', title + ' in ' + fmtDur(ev.ms)));
      n.appendChild(el('div', 'dim', ev.sessions + ' session' + (ev.sessions === 1 ? '' : 's') + ' · ' + ev.stat));
      const r = el('div', 'row');
      const chg = el('button', 'btn sec', 'View changes'); chg.onclick = () => { if ($('app').classList.contains('nopanel')) $('btnPanel').click(); document.querySelector('#tabs button[data-tab=changes]').click(); }; r.appendChild(chg);
      if (ev.canUndo) { const u = el('button', 'btn sec', '↶ Undo this run'); u.onclick = async () => { if (!(await ask('Put the project back as it was before this run?\n\nEverything the AI changed is taken out of the project. A copy, with any edits you made since, stays on a git branch.', 'Undo the run', true))) return; const x = await api('/api/chat/undo', { chatId: S.chatId }); toast(x.ok ? 'Undone. The project is back to how it was.' : x.error, x.ok ? 'ok' : 'bad'); u.disabled = x.ok; }; r.appendChild(u); }
      n.appendChild(r); break;
    }
    default: return;
  }
  feed.appendChild(n);
  while (feed.childElementCount > 1600) feed.removeChild(feed.firstChild);
  if (S.stick) feed.scrollTop = feed.scrollHeight;
}
const STARTERS = [
  ['🐞', 'Fix a bug', 'Describe it. The AI finds it, fixes it and runs the tests.', 'Fix this bug: '],
  ['✨', 'Add a feature', 'Built in small steps, checked after each one.', 'Add this feature: '],
  ['🧪', 'Write tests', 'Cover the important functions with exact-value tests.', 'Write tests for '],
  ['🧭', 'Explain this project', 'A read-only tour of how it fits together.', 'Read the project and explain how it works, without changing any file.'],
];
function startOllamaButton() {
  const b = el('button', 'btn', 'Start Ollama');
  b.onclick = async () => {
    b.disabled = true; b.textContent = 'Starting…';
    const r = await api('/api/ollama/start', {});
    if (!r.ok) { toast(r.error, 'bad'); b.disabled = false; b.textContent = 'Start Ollama'; return; }
    toast('Ollama is running.', 'ok'); await poll(); if (!S.chatId) showHello();
  };
  return b;
}
function updatesBox() {
  const box = el('div'); box.appendChild(el('div', 'ptitle', 'Programs'));
  const row = (label, what, text) => {
    const r = el('div', 'row'), info = el('span', 'grow', label), b = el('button', 'btn sec', text);
    b.onclick = async () => {
      b.disabled = true; b.textContent = 'Working… this can take a few minutes';
      const x = await api('/api/update', { what }); toast(x.ok ? x.message : x.error, x.ok ? 'ok' : 'bad'); b.disabled = false; b.textContent = text;
    };
    r.append(info, b); box.appendChild(r); return { info, b };
  };
  const o = row('Ollama: checking…', 'ollama', 'Update'), k = row('Kilo (coding agent)', 'kilo', 'Install or update');
  o.b.disabled = true;
  api('/api/versions').then((v) => {
    const q = v.ollama; o.info.textContent = !q.current ? 'Ollama: not running' : 'Ollama ' + q.current + (q.update ? ' · ' + q.latest + ' is out' : q.latest ? ' · up to date' : ''); o.b.disabled = !q.update;
  }).catch(() => { o.info.textContent = 'Ollama: could not check'; });
  return box;
}
function showHello() {
  const feed = $('feed'); feed.textContent = '';
  const h = el('div', 'hello');
  const logo = el('img', 'hero-logo'); logo.src = 'icon.svg'; logo.alt = ''; h.appendChild(logo);
  h.appendChild(el('h1', '', 'What should we build?'));
  h.appendChild(el('p', '', 'Your own AI coder, running on your PC. Nothing leaves your machine with local models.'));
  const hasProj = !!(S.st && S.st.projects.length);
  const steps = el('ol', 'steps');
  [['Add a folder', 'The project you want worked on'], ['Say what you want', 'In normal words'], ['Walk away', 'It works until done or needs you']].forEach(([title, sub], i) => {
    const li = el('li', i === (hasProj ? 1 : 0) ? 'now' : (hasProj && i === 0 ? 'ok' : ''));
    li.appendChild(el('i', '', hasProj && i === 0 ? '✓' : String(i + 1))); li.appendChild(el('b', '', title)); li.appendChild(el('span', '', sub)); steps.appendChild(li);
  });
  h.appendChild(steps);
  const dash = el('div'); dash.id = 'dash'; h.appendChild(dash); setTimeout(drawDash, 0);
  if (hasProj) {
    const g = el('div', 'starters');
    for (const [icon, title, desc, p] of STARTERS) {
      const b = el('button', 'starter'); b.appendChild(el('i', '', icon)); b.appendChild(el('b', '', title)); b.appendChild(el('span', '', desc));
      b.onclick = () => { $('input').value = p; $('input').focus(); autosize(); }; g.appendChild(b);
    }
    h.appendChild(g);
  } else { const b = el('button', 'btn big', 'Choose a project folder'); b.onclick = addFolder; h.appendChild(b); }
  h.appendChild(el('div', 'keys', 'Enter sends · Shift+Enter new line · Ctrl+K finds anything'));
  feed.appendChild(h);
  setupCard(h);
}
const SETUP_HELP = {
  'Graphics cards': ['An NVIDIA card is strongly recommended. Without one, models run very slowly.'],
  'Kilo (the coding agent)': ['Install the Kilo Code extension in VS Code.', 'https://marketplace.visualstudio.com/items?itemName=kilocode.Kilo-Code'],
  'Ollama (runs the models)': ['Install Ollama and start it.', 'https://ollama.com/download'],
  'A model to run': ['Press Models and download one that fits your GPU.'],
};
async function setupCard(host) {
  let r; try { r = await api('/api/health?quick=1'); } catch (e) { return; }
  const bad = (r.checks || []).filter((c) => !c.ok);
  if (!bad.length || !host.isConnected) return;
  const card = el('div', 'setup'); card.appendChild(el('b', '', 'Finish setting up'));
  for (const c of bad) {
    const [text, url] = SETUP_HELP[c.name] || [c.detail];
    const row = el('div', 'setup-row'); row.appendChild(el('span', '', c.name + ': ' + text));
    if (c.name === 'Ollama (runs the models)') row.appendChild(startOllamaButton());
    if (url) { const a = el('a', 'btn sec', 'Get it'); a.href = url; a.target = '_blank'; a.rel = 'noreferrer'; row.appendChild(a); }
    if (c.name === 'A model to run') { const b = el('button', 'btn', 'Models'); b.onclick = () => openModal('models'); row.appendChild(b); }
    card.appendChild(row);
  }
  const again = el('button', 'btn sec', 'Check again'); again.onclick = () => showHello(); card.appendChild(again);
  host.appendChild(card);
}
function openChat(id) {
  if (S.es) { S.es.close(); S.es = null; }
  S.chatId = id; S.lastId = 0; S.stick = true; S.ctlFor = ''; S.panelKey = ''; lsSet('chat', id || '');
  const feed = $('feed'); feed.textContent = ''; S.liveEls = {};
  if (!id) { showHello(); } else {
    const c = curChat(); if (c) S.projectId = c.projectId;
    connect();
  }
  S.sig = {}; renderAll(); loadDraft(); if (!id) $('input').focus();
}
function connect() {
  if (S.es) S.es.close();
  const id = S.chatId; if (!id) return;
  const es = new EventSource('/events?chat=' + id + '&since=' + S.lastId);
  es.onmessage = (m) => { if (S.chatId !== id) return; try { const ev = JSON.parse(m.data); if (ev.t === 'live') handleLive(ev); else addEvent(ev); } catch (e) { /* skip */ } };
  S.es = es;
}
$('feed').addEventListener('scroll', () => { const f = $('feed'); S.stick = f.scrollTop + f.clientHeight >= f.scrollHeight - 80; $('jump').classList.toggle('hidden', S.stick); });
$('jump').onclick = () => { const f = $('feed'); f.scrollTop = f.scrollHeight; };

// ---------- sidebar ----------
function renderSide() {
  const st = S.st, q = $('search').value.trim().toLowerCase();
  const sig = JSON.stringify([st.projects.map((p) => p.id + p.name), st.chats.map((c) => [c.id, c.title, c.status, c.queue.length, c.updated]), S.chatId, S.projectId, q, S.collapsed]);
  if (sig !== S.sig.side) {
    S.sig.side = sig;
    const tree = $('tree'); tree.textContent = '';
    if (!st.projects.length) tree.appendChild(el('div', 'empty-tree', 'No projects yet. Press "Add folder" to pick one.'));
    for (const p of st.projects) {
      const chats = st.chats.filter((c) => c.projectId === p.id && (!q || c.title.toLowerCase().includes(q))).sort((a, b) => b.updated - a.updated);
      if (q && !chats.length) continue;
      const box = el('div', 'proj'), h = el('div', 'proj-h');
      h.appendChild(el('span', '', S.collapsed[p.id] ? '▸' : '▾')); h.appendChild(el('span', 'nm', p.name)); h.title = p.path;
      const add = el('button', 'mini', '＋'); add.title = 'New chat in this folder'; add.onclick = (e) => { e.stopPropagation(); newChat(p.id); };
      const more = el('button', 'mini', '⋯'); more.onclick = (e) => { e.stopPropagation(); menu(e.clientX, e.clientY, [
        { label: 'Open folder', fn: () => api('/api/project/open', { id: p.id }) }, { label: 'Open in VS Code', fn: () => api('/api/project/open', { id: p.id, target: 'vscode' }) },
        { label: 'Remove from list', danger: true, fn: async () => { if (await ask('Remove "' + p.name + '"?\n\nIts chats are removed from VEXA Forge. Your files are not touched.', 'Remove', true)) { await api('/api/project/remove', { id: p.id }); if (curChat() && curChat().projectId === p.id) openChat(null); poll(); } } }]); };
      h.appendChild(add); h.appendChild(more);
      h.onclick = () => { S.collapsed[p.id] = !S.collapsed[p.id]; S.projectId = p.id; S.sig.side = ''; renderSide(); if (!S.chatId) renderAll(); };
      box.appendChild(h);
      if (!S.collapsed[p.id]) for (const c of chats) {
        const row = el('div', 'chat' + (c.id === S.chatId ? ' sel' : ''));
        row.appendChild(el('span', 'dot ' + c.status)); row.appendChild(el('span', 't', c.title));
        if (c.queue.length) row.appendChild(el('span', 'badge', String(c.queue.length)));
        const mb = el('button', 'mini', '⋯'); mb.onclick = (e) => { e.stopPropagation(); menu(e.clientX, e.clientY, [
          { label: 'Rename', fn: async () => { const t = await ask('Rename this chat', 'Rename', false, c.title); if (t) { await api('/api/chat/rename', { id: c.id, title: t }); poll(); } } },
          { label: 'Export as Markdown', fn: () => window.open('/api/chat/export?chat=' + c.id, '_blank') },
          { label: 'Delete chat', danger: true, fn: async () => { if (await ask('Delete this chat?\n\nIts history is removed. Your project files are not touched.', 'Delete', true)) { await api('/api/chat/delete', { id: c.id }); if (S.chatId === c.id) openChat(null); poll(); } } }]); };
        row.appendChild(mb); row.onclick = () => openChat(c.id); box.appendChild(row);
      }
      tree.appendChild(box);
    }
  }
  const o = st.ollama, g = $('gpu');
  const state = !o.up ? 'off' : o.models.length ? 'on' : 'idle';
  const name = !o.up ? 'Ollama is not running' : o.models.length ? o.models.map((m) => m.name.replace(/:latest$/, '')).join(', ') : 'Ready';
  const canLoad = o.up && !o.models.length && st.settings.defaultModel.startsWith('ollama/');
  const sub = !o.up ? 'Start it to run models' : o.models.length ? o.models.map((m) => gb(m.size) + (m.vram < m.size * 0.97 ? ' · part on CPU' : ' · on GPU')).join(', ') : 'No model loaded';
  g.dataset.canload = canLoad ? '1' : '';
  if (g.dataset.sig !== state + name + sub + canLoad) { g.dataset.sig = state + name + sub + canLoad; g.className = 'gpu mstat ' + state; g.textContent = ''; const box = el('div'); box.appendChild(el('b', '', name)); box.appendChild(el('small', '', sub)); g.appendChild(el('i')); g.appendChild(box); if (canLoad) g.appendChild(el('span', 'loadbtn', 'Load')); g.title = canLoad ? 'Load ' + st.settings.defaultModel.replace(/^ollama\//, '') + ' into graphics memory now' : name; }
}

// ---------- top bar, notice, queue chips, composer ----------
function statusPill(c) {
  const map = { running: ['Running', 'run'], waiting: [c.waitingBehind ? 'Waiting for the GPU' : 'Starting', 'run'], done: ['Done', 'ok'], blocked: ['Needs you', 'bad'], error: ['Error', 'bad'], stopped: ['Stopped', ''], idle: ['', ''] };
  return map[c.status] || ['', ''];
}
function renderTop() {
  const c = curChat(), p = curProject(), st = S.st;
  $('title').textContent = c ? c.title : 'New chat';
  const mi = c ? modelInfo(c.model) : null;
  $('subtitle').textContent = p ? p.name + (c ? ' · ' + (mi ? mi.label : c.model) + (c.sessions ? ' · ' + c.sessions + ' session' + (c.sessions > 1 ? 's' : '') + ' so far' : '') : '') : 'No project selected';
  const L = c && c.live, run = c && (c.status === 'running' || c.status === 'waiting');
  const ctx = L ? L.ctx : 0, lim = (L && L.ctxLimit) || (mi && mi.ctx) || 49152, pct = Math.min(100, Math.round(ctx / lim * 100));
  $('ctxBar').style.width = pct + '%'; $('ctxBar').style.background = pct > 85 ? 'var(--red)' : pct > 65 ? 'var(--amber)' : 'var(--green)';
  $('ctxMeter').classList.toggle('hidden', !L);
  $('ctxText').textContent = L ? 'Memory ' + ctx.toLocaleString() + ' / ' + lim.toLocaleString() : 'Memory';
  $('genText').textContent = L && L.gen ? L.gen.toFixed(1) + ' tok/s' : '';
  const [lab, cls] = c ? statusPill(c) : ['', '']; const sp = $('sessText');
  sp.textContent = c && c.status === 'running' && L ? 'Session ' + L.session + ' · ' + fmtDur(st.now - L.startedAt) : lab; sp.className = 'pill ' + cls; sp.classList.toggle('hidden', !sp.textContent);
  $('btnStop').classList.toggle('hidden', !run);
  $('btnStopAfter').classList.toggle('hidden', !(c && c.status === 'running' && L && !L.stopping));
  // notice
  let msg = '';
  if (!st.kilo) msg = 'Kilo was not found. Install the Kilo Code extension in VS Code, or set its path in Settings.';
  else if (!st.ollama.up) msg = 'Ollama is not running. Start Ollama; runs wait for it automatically.';
  else if (c && c.status === 'running' && L && st.now - L.lastEventAt > 150000) msg = 'No output for ' + fmtDur(st.now - L.lastEventAt) + '. The model may be loading or thinking a long time. After 20 minutes of silence the session is restarted automatically.';
  else if (c && c.status === 'blocked') msg = 'The AI stopped because it needs you (stuck, failing tests, or Ollama down). Read the last lines, send it a hint, or press Continue.';
  const n = $('notice');
  if (c && c.status === 'waiting' && c.waitingBehind && st.active) {
    const other = st.chats.find((x) => x.id === st.active);
    const sig = 'wait|' + c.id + '|' + st.active;
    if (n.dataset.sig !== sig) {
      n.dataset.sig = sig; n.textContent = 'Waiting for the GPU: "' + (other ? other.title : 'another chat') + '" is running. This chat starts by itself when that one ends. ';
      const b = el('button', 'btn sec', 'Stop that one and run this now'); b.onclick = async () => { if (await ask('Stop "' + (other ? other.title : 'the other chat') + '"?\n\nThis chat then starts.', 'Stop it')) { await api('/api/chat/stop', { chatId: st.active }); poll(); } }; n.appendChild(b);
    }
    n.classList.remove('hidden'); return;
  }
  if (st.kilo && !st.ollama.up) {
    if (n.dataset.sig !== 'ollama') { n.dataset.sig = 'ollama'; n.textContent = 'Ollama is not running. '; n.appendChild(startOllamaButton()); }
    n.classList.remove('hidden'); return;
  }
  n.dataset.sig = ''; n.textContent = msg; n.classList.toggle('hidden', !msg);
}
function renderQueue() {
  const c = curChat(), box = $('queueChips');
  const sig = JSON.stringify(c ? [c.id, c.status, c.queue] : null);
  if (sig === S.sig.queue) return; S.sig.queue = sig;
  box.textContent = '';
  if (!c) return;
  const run = c.status === 'running';
  for (const m of c.queue) {
    const ch = el('div', 'qchip'); ch.appendChild(el('span', 'qk', 'Queued')); const t = el('span', 'qt', m.text); t.title = m.text; ch.appendChild(t);
    if (run) { const b = el('button', '', '⚡ Now'); b.title = 'Cut the current session short and deliver this message right away'; b.onclick = () => api('/api/chat/sendnow', { chatId: c.id, msgId: m.id }); ch.appendChild(b); }
    const e = el('button', '', '✎'); e.title = 'Edit'; e.onclick = async () => { await api('/api/chat/unqueue', { chatId: c.id, msgId: m.id }); $('input').value = m.text; autosize(); $('input').focus(); poll(); }; ch.appendChild(e);
    const x = el('button', '', '✕'); x.title = 'Remove'; x.onclick = async () => { await api('/api/chat/unqueue', { chatId: c.id, msgId: m.id }); poll(); }; ch.appendChild(x);
    box.appendChild(ch);
  }
}
function fillModels() {
  const sel = $('model'), cur = sel.value; sel.textContent = '';
  for (const m of S.models) { const f = S.hw && m.installed ? modelFit(m) : null; const o = el('option', '', (m.remote ? '☁ ' : '') + m.label + (m.size ? ' · ' + gb(m.size) : '') + (m.ctx ? ' · ' + Math.round(m.ctx / 1024) + 'k' : '') + (m.installed ? '' : ' (NOT installed)') + (f && f.lvl === 'warn' ? '  ⚠ slow on this GPU' : f && f.lvl === 'bad' ? '  ⛔ too big' : '')); o.value = m.id; sel.appendChild(o); }
  if (cur && S.models.some((m) => m.id === cur)) sel.value = cur;
}
function syncControls() {
  const c = curChat(), run = c && (c.status === 'running' || c.status === 'waiting');
  const key = (c ? c.id : 'home') + (run ? 'r' : 'i');
  if (S.ctlFor !== key) {
    S.ctlFor = key;
    const model = c ? c.model : (S.st.settings.defaultModel);
    if (S.models.some((m) => m.id === model)) $('model').value = model;
    $('mode').value = c ? c.mode : 'auto'; $('limit').value = c ? c.maxSessions : S.st.settings.maxSessions;
  }
  for (const id of ['model', 'mode', 'limit']) $(id).disabled = !!run;
  const ps = $('projPill');
  if (ps.tagName !== 'SELECT') return;
  const sig = JSON.stringify(S.st.projects.map((p) => p.id + p.name)) + (c ? c.projectId : S.projectId);
  if (S.sig.proj !== sig) {
    S.sig.proj = sig; ps.textContent = '';
    for (const p of S.st.projects) { const o = el('option', '', '📁 ' + p.name); o.value = p.id; ps.appendChild(o); }
    const pid = c ? c.projectId : (S.projectId && S.st.projects.some((p) => p.id === S.projectId) ? S.projectId : (S.st.projects[0] || {}).id);
    if (pid) { ps.value = pid; S.projectId = pid; }
  }
  ps.disabled = !!c;
  const hint = $('hint');
  const mm = modelInfo($('model').value), ft = !run && mm && mm.installed && S.hw ? modelFit(mm) : null;
  hint.style.color = ft && ft.lvl !== 'ok' ? (ft.lvl === 'bad' ? 'var(--red)' : 'var(--amber)') : '';
  hint.textContent = c && c.status === 'waiting' && c.waitingBehind ? 'Another chat is using the GPU. Your message is queued and this chat starts automatically when it is free.' : ft && ft.lvl !== 'ok' ? (ft.lvl === 'bad' ? '⛔ ' : '⚠ ') + ft.text : run ? 'Messages you send now are queued and delivered when the next session starts. Use ⚡ Now to cut in immediately.' : c && c.status === 'blocked' ? 'It is waiting for you. Send a hint or press Continue.' : '';
  let cont = $('btnContinue');
  const showCont = c && ['stopped', 'blocked', 'error'].includes(c.status);
  if (cont) cont.classList.toggle('hidden', !showCont);
}

// ---------- actions ----------
async function addFolder() {
  const b = $('addFolder'); b.disabled = true; const bl = b.querySelector('span'); bl.textContent = 'Pick a folder in the new window…';
  try {
    const r = await api('/api/pick-folder', {});
    if (r.ok) { toast(r.existing ? 'That folder is already in the list.' : 'Added ' + r.project.name + (r.created.length ? '. Set up memory files: ' + r.created.join(', ') : ''), 'ok'); S.projectId = r.project.id; S.collapsed[r.project.id] = false; await poll(); if (!S.chatId) renderAll(); }
    else if (!r.cancelled) toast(r.error || 'Could not add the folder.', 'bad');
  } catch (e) { toast('Could not open the folder picker.', 'bad'); }
  b.disabled = false; bl.textContent = 'Add folder';
}
async function newChat(projectId) {
  const pid = projectId || S.projectId || (S.st.projects[0] || {}).id;
  if (!pid) return addFolder();
  S.projectId = pid; openChat(null); S.sig.proj = ''; syncControls(); $('input').focus();
}
async function doSend(resume) {
  if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission();
  let c = curChat(); const text = $('input').value.trim(), dk = draftKey();
  const sel = { model: $('model').value, mode: $('mode').value, maxSessions: Number($('limit').value) || 0 };   // read before a new chat resets the controls
  if (!c) {
    const pid = S.projectId || (S.st.projects[0] || {}).id;
    if (!pid) { toast('Add a project folder first.', 'bad'); return addFolder(); }
    if (!text && !attach.list.length && sel.mode !== 'queue') return;
    const r = await api('/api/chat/new', { projectId: pid }); if (!r.ok) return toast(r.error, 'bad');
    await poll(); openChat(r.chat.id); c = curChat();
  }
  if (!text && !attach.list.length && !resume && sel.mode !== 'queue') return;
  const run = c.status === 'running' || c.status === 'waiting';
  {
    const cm = modelInfo(sel.model); S.cloudOk = S.cloudOk || {}; const ck = (c ? c.id : 'new') + sel.model;
    if (!run && cm && cm.remote && !isLocalHost(cm.host) && !S.cloudOk[ck]) {
      if (!await ask('This model runs in the cloud (' + cm.host + ').\n\nYour project files and the whole conversation are sent to that service. Free tiers also have rate limits.\n\nContinue?')) return;
      S.cloudOk[ck] = true;
    }
  }
  if (!run) { const mm = modelInfo(sel.model); const f = mm && mm.installed && S.hw ? modelFit(mm) : null; if (f && f.lvl === 'bad' && !await ask(mm.label + '\n\n' + f.text + '\n\nStart anyway?')) return; }
  const r = await api('/api/chat/send', { chatId: c.id, text, resume: !!resume, model: sel.model, mode: sel.mode, maxSessions: sel.maxSessions, pictures: attach.list.map((p) => p.data) });
  if (!r.ok) return toast(r.error || 'Could not send.', 'bad');
  $('input').value = ''; attach.list = []; drawAttach(); autosize(); S.stick = true; try { localStorage.removeItem(dk); localStorage.removeItem(draftKey()); } catch (e) { /* ignore */ }
  if (run || r.queued) toast('Queued. It will be delivered at the start of the next session.', '');
  S.sig = {}; poll();
}
$('btnSend').onclick = () => doSend(false);
$('btnStop').onclick = async () => { const c = curChat(); if (c) { await api('/api/chat/stop', { chatId: c.id }); poll(); } };
$('btnStopAfter').onclick = async () => { const c = curChat(); if (c) { await api('/api/chat/stop', { chatId: c.id, after: true }); poll(); } };
{ const b = el('button', 'btn hidden', '▶ Continue'); b.id = 'btnContinue'; b.onclick = () => doSend(true); $('topBtns').insertBefore(b, $('btnStopAfter')); }
$('newChat').onclick = () => newChat();
$('addFolder').onclick = addFolder;
$('search').oninput = () => { S.sig.side = ''; if (S.st) renderSide(); };
$('btnPanel').onclick = () => { $('app').classList.toggle('nopanel'); lsSet('nopanel', $('app').classList.contains('nopanel') ? '1' : ''); renderPanel(true); };
if (lsGet('nopanel') || window.innerWidth < 1200) $('app').classList.add('nopanel');
$('projPill').onchange = (e) => { S.projectId = e.target.value; };
$('btnSide').onclick = () => { $('app').classList.toggle('noside'); lsSet('noside', $('app').classList.contains('noside') ? '1' : ''); };
if (lsGet('noside')) $('app').classList.add('noside');
$('gpu').onclick = async () => {
  const g = $('gpu'); if (!g.dataset.canload || g.dataset.busy) return; g.dataset.busy = '1'; g.classList.add('loading');
  const name = S.st.settings.defaultModel; toast('Loading ' + name.replace(/^ollama\//, '') + '…', '');
  const r = await api('/api/ollama/load', { name }); toast(r.ok ? 'Model loaded and ready.' : r.error, r.ok ? 'ok' : 'bad');
  g.dataset.busy = ''; g.classList.remove('loading'); await poll();
};
$('btnImprove').onclick = async () => {
  const b = $('btnImprove'), box = $('input'), text = box.value.trim();
  if (!text) return toast('Write your idea first, then press this.', '');
  b.disabled = box.readOnly = true; b.classList.add('livebtn-on'); toast('Improving your prompt… the first time also loads the model.', '');
  let r; try { r = await api('/api/improve', { text, model: $('model').value, projectId: S.projectId }); } catch (e) { r = { ok: false, error: 'Could not reach the app.' }; }
  b.disabled = box.readOnly = false; b.classList.remove('livebtn-on');
  if (!r.ok) return toast(r.error, 'bad');
  if (box.value.trim() !== text) return;   // the chat was switched meanwhile
  box.focus(); box.select(); document.execCommand('insertText', false, r.text); autosize();   // insertText keeps Ctrl+Z working
  toast('Improved. Check it, edit it, then send. Ctrl+Z brings yours back.', 'ok');
};
// resizable sidebar and side panel: drag the edge, arrow keys, double-click resets
function grip(id, box, prop, key, def, max, fromRight) {
  const g = $(id), app = $('app'), dir = fromRight ? -1 : 1;
  const setW = (w) => { w = Math.round(Math.max(190, Math.min(max, w))); app.style.setProperty(prop, w + 'px'); lsSet(key, String(w)); };
  if (lsGet(key)) setW(Number(lsGet(key)) || def);
  g.onpointerdown = (e) => { e.preventDefault(); g.setPointerCapture(e.pointerId); g.classList.add('drag'); g.onpointermove = (m) => setW(fromRight ? window.innerWidth - m.clientX : m.clientX); };
  g.onpointerup = g.onpointercancel = () => { g.onpointermove = null; g.classList.remove('drag'); };
  g.ondblclick = () => setW(def);
  g.onkeydown = (e) => { const d = { ArrowLeft: -16, ArrowRight: 16 }[e.key]; if (d) { e.preventDefault(); setW($(box).getBoundingClientRect().width + d * dir); } };
}
grip('sideGrip', 'side', '--side-w', 'sideW', 232, 460, false);
grip('panelGrip', 'panel', '--panel-w', 'panelW', 300, 640, true);
$('btnFreeGpu').onclick = async () => {
  if (!(await ask('Free the GPU for gaming?\n\nThis stops any running job and unloads the model from GPU memory. Your work is kept: press Continue on the chat later to resume.', 'Free the GPU'))) return;
  const r = await api('/api/gpu/free', {}); toast(r.ok ? (r.stopped ? 'Stopped ' + r.stopped + ' run(s) and ' : '') + 'freed the GPU. Have fun.' : 'Could not free the GPU.', r.ok ? 'ok' : 'bad'); poll();
};

// ---------- drafts: what you typed is kept per chat ----------
const draftKey = () => 'draft:' + (S.chatId || 'home:' + (S.projectId || ''));
function saveDraft() { const v = $('input').value; if (v) lsSet(draftKey(), v); else try { localStorage.removeItem(draftKey()); } catch (e) { /* ignore */ } }
function loadDraft() { $('input').value = lsGet(draftKey()) || ''; autosize(); }

// ---------- command palette (Ctrl+K) ----------
const pal = { items: [], idx: 0 };
function palItems() {
  const st = S.st, c = curChat(), out = [];
  out.push({ t: 'New chat', k: 'Ctrl+N', fn: () => newChat() }, { t: 'Add folder', fn: addFolder }, { t: 'Models and downloads', fn: () => openModal('models') }, { t: 'Settings', fn: () => openModal('settings') },
    { t: 'Show or hide the side panel', fn: () => $('btnPanel').click() }, { t: 'Show or hide the sidebar', fn: () => $('btnSide').click() }, { t: 'Free the GPU for gaming', fn: () => $('btnFreeGpu').click() });
  if (c && (c.status === 'running' || c.status === 'waiting')) out.push({ t: 'Stop this run', fn: () => $('btnStop').click() }, { t: 'Stop after this session', fn: () => $('btnStopAfter').click() });
  if (c && ['stopped', 'blocked', 'error'].includes(c.status)) out.push({ t: 'Continue this chat', fn: () => doSend(true) });
  for (const t of ['progress', 'queue', 'changes', 'files', 'project']) out.push({ t: 'Panel: ' + t, fn: () => { if ($('app').classList.contains('nopanel')) $('btnPanel').click(); document.querySelector('#tabs button[data-tab=' + t + ']').click(); } });
  for (const ch of st.chats.slice().sort((a, b) => b.updated - a.updated)) { const p = st.projects.find((x) => x.id === ch.projectId); out.push({ t: ch.title, k: (p ? p.name : '') + ' · ' + ch.status, fn: () => openChat(ch.id) }); }
  return out;
}
function drawPalette() {
  const q = $('palInput').value.trim().toLowerCase(), list = $('palList'); list.textContent = '';
  pal.items = palItems().filter((i) => !q || i.t.toLowerCase().includes(q) || (i.k || '').toLowerCase().includes(q)).slice(0, 40);
  pal.idx = Math.min(pal.idx, Math.max(0, pal.items.length - 1));
  pal.items.forEach((i, k) => { const d = el('div', 'pal' + (k === pal.idx ? ' on' : '')); d.appendChild(el('span', '', i.t)); if (i.k) d.appendChild(el('small', '', i.k)); d.onclick = () => runPal(i); list.appendChild(d); });
}
function runPal(i) { closePalette(); setTimeout(i.fn, 30); }
function openPalette() { $('paletteBg').classList.remove('hidden'); $('palInput').value = ''; pal.idx = 0; drawPalette(); $('palInput').focus(); }
function closePalette() { $('paletteBg').classList.add('hidden'); }
$('palInput').oninput = () => { pal.idx = 0; drawPalette(); };
$('palInput').onkeydown = (e) => {
  if (e.key === 'ArrowDown') { e.preventDefault(); pal.idx = Math.min(pal.idx + 1, pal.items.length - 1); drawPalette(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); pal.idx = Math.max(pal.idx - 1, 0); drawPalette(); }
  else if (e.key === 'Enter') { e.preventDefault(); if (pal.items[pal.idx]) runPal(pal.items[pal.idx]); }
  else if (e.key === 'Escape') { e.preventDefault(); closePalette(); }
};
$('paletteBg').onclick = (e) => { if (e.target === $('paletteBg')) closePalette(); };
document.addEventListener('keydown', (e) => { if (e.ctrlKey && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); } });

// ---------- input: auto-size, @ mentions, keys ----------
function autosize() { const i = $('input'); i.style.height = 'auto'; i.style.height = Math.min(i.scrollHeight, 220) + 'px'; }
async function projFiles() {
  const p = curProject(); if (!p) return [];
  if (!S.files[p.id] || Date.now() - S.files[p.id].at > 30000) S.files[p.id] = { at: Date.now(), list: (await api('/api/project/files?project=' + p.id)).files || [] };
  return S.files[p.id].list;
}
async function updateMention() {
  const i = $('input'), before = i.value.slice(0, i.selectionStart), m = before.match(/(^|\s)@([^\s@]*)$/);
  if (!m) return closeMention();
  const files = await projFiles(), q = m[2].toLowerCase();
  const items = files.filter((f) => f.toLowerCase().includes(q)).sort((a, b) => (a.toLowerCase().indexOf(q) - b.toLowerCase().indexOf(q)) || a.length - b.length).slice(0, 8);
  if (!items.length) return closeMention();
  S.mention = { open: true, items, idx: 0, start: before.length - m[2].length - 1 }; drawMention();
}
function drawMention() {
  const box = $('mention'); box.textContent = ''; box.classList.remove('hidden');
  S.mention.items.forEach((f, k) => { const d = el('div', k === S.mention.idx ? 'on' : '', f); d.onmousedown = (e) => { e.preventDefault(); S.mention.idx = k; pickMention(); }; box.appendChild(d); });
}
function closeMention() { S.mention.open = false; $('mention').classList.add('hidden'); }
function pickMention() {
  const i = $('input'), f = S.mention.items[S.mention.idx]; if (!f) return;
  const end = i.selectionStart; i.value = i.value.slice(0, S.mention.start) + '@' + f + ' ' + i.value.slice(end);
  const pos = S.mention.start + f.length + 2; i.setSelectionRange(pos, pos); closeMention(); autosize(); i.focus();
}
$('input').addEventListener('input', () => { autosize(); updateMention(); saveDraft(); });
$('input').addEventListener('keydown', (e) => {
  if (S.mention.open) {
    if (e.key === 'ArrowDown') { e.preventDefault(); S.mention.idx = (S.mention.idx + 1) % S.mention.items.length; return drawMention(); }
    if (e.key === 'ArrowUp') { e.preventDefault(); S.mention.idx = (S.mention.idx + S.mention.items.length - 1) % S.mention.items.length; return drawMention(); }
    if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); return pickMention(); }
    if (e.key === 'Escape') { e.preventDefault(); return closeMention(); }
  }
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); doSend(false); }
});
document.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.key.toLowerCase() === 'n') { e.preventDefault(); newChat(); }
  else if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); $('input').focus(); }
  else if (e.key === 'Escape') { $('modalBg').classList.add('hidden'); S.modalKind = ''; }
});

// ---------- right panel ----------
function parseProgress(t) {
  const out = []; let cur = null;
  for (const line of t.split(/\r?\n/)) {
    const h = line.match(/^##\s+(.*)/);
    if (h) { cur = { name: h[1].trim(), lines: [] }; out.push(cur); } else if (cur && line.trim()) cur.lines.push(line.replace(/^\s*[-*]\s+/, '').trim());
  }
  return out;
}
async function renderPanel(force) {
  const p = curProject(), body = $('panelBody'); if (!p || $('app').classList.contains('nopanel')) return;
  const key = S.tab + '|' + p.id;
  if (S.panelKey === key && !force) return;
  const token = S.panelKey = key;
  if (S.tab === 'progress') {
    const [t, info] = await Promise.all([api('/api/project/file?project=' + p.id + '&name=PROGRESS.md'), api('/api/project/info?project=' + p.id)]);
    if (S.panelKey !== token) return;
    const frag = document.createDocumentFragment();
    const st = info.status || (t ? 'no STATUS line' : 'no PROGRESS.md yet');
    const head = el('div', 'pcard'); head.appendChild(el('b', '', 'Status: ')); head.appendChild(document.createTextNode(st)); frag.appendChild(head);
    for (const s of parseProgress(t || '')) { frag.appendChild(el('div', 'ptitle', s.name)); const c = el('div', 'pcard'); if (!s.lines.length) c.textContent = '—'; else { const ul = el('ul'); s.lines.slice(0, 40).forEach((l) => ul.appendChild(el('li', '', l))); c.appendChild(ul); } frag.appendChild(c); }
    body.textContent = ''; body.appendChild(frag);
  } else if (S.tab === 'queue') {
    const t = await api('/api/project/file?project=' + p.id + '&name=QUEUE.md'); if (S.panelKey !== token) return;
    body.textContent = '';
    body.appendChild(el('div', 'dim', 'One task per line: "- [ ] task || file :: text that must appear". The app checks each one itself and ticks it.'));
    const ta = el('textarea', 'ed'); ta.value = t || ''; ta.spellcheck = false; body.appendChild(ta);
    const row = el('div', 'row'); const sv = el('button', 'btn', 'Save'); sv.onclick = async () => { await api('/api/project/file', { id: p.id, name: 'QUEUE.md', text: ta.value }); toast('Queue saved.', 'ok'); };
    const run = el('button', 'btn sec', '▶ Run this queue'); run.onclick = async () => { await api('/api/project/file', { id: p.id, name: 'QUEUE.md', text: ta.value }); $('mode').value = 'queue'; doSend(false); };
    row.appendChild(sv); row.appendChild(run); body.appendChild(row);
  } else if (S.tab === 'changes') {
    const info = await api('/api/project/info?project=' + p.id); if (S.panelKey !== token) return;
    const sig = JSON.stringify([info.git, info.branch, info.changes, info.commits]);
    if (force === 'refresh' && S.sig.changes === sig) return; S.sig.changes = sig;   // keep an opened diff on screen
    body.textContent = '';
    if (!info.git) { body.appendChild(el('div', 'pcard', 'This folder is not a git repository, so there is no change list or checkpoint history. Run "git init" in it to enable both.')); return; }
    body.appendChild(el('div', 'ptitle', 'Branch: ' + (info.branch || '?')));
    body.appendChild(el('div', 'ptitle', 'Changed files (' + info.changes.length + ')'));
    const dv = el('pre', 'diff hidden');
    if (!info.changes.length) body.appendChild(el('div', 'dim', 'Nothing changed since the last commit.'));
    for (const c of info.changes.slice(0, 80)) { const r = el('div', 'chg'); r.appendChild(el('b', '', c.st)); r.appendChild(el('span', '', c.file)); r.onclick = async () => { const d = await api('/api/project/diff?project=' + p.id + '&file=' + encodeURIComponent(c.file)); dv.textContent = ''; String(d).split('\n').forEach((l) => dv.appendChild(el('span', 'dl' + (l[0] === '+' && l[1] !== '+' ? ' a' : l[0] === '-' && l[1] !== '-' ? ' d' : ''), l || ' '))); dv.classList.remove('hidden'); }; body.appendChild(r); }
    body.appendChild(dv);
    body.appendChild(el('div', 'ptitle', 'Recent commits and checkpoints'));
    for (const l of info.commits) body.appendChild(el('div', 'commit', l));
    body.appendChild(el('div', 'dim', 'To undo a run, press "Undo this run" at the end of the chat. The undone work stays on a vexa-undone branch.'));
  } else if (S.tab === 'files') {
    const info = await api('/api/project/info?project=' + p.id); if (S.panelKey !== token) return;
    body.textContent = '';
    const sel = el('select'); sel.style.cssText = 'width:100%;margin-bottom:8px;padding:6px;border-radius:8px;background:var(--card);color:var(--text);border:1px solid var(--line)';
    for (const [f, ex] of Object.entries(info.files)) if (ex) { const o = el('option', '', f); o.value = f; sel.appendChild(o); }
    if (!sel.options.length) { body.appendChild(el('div', 'pcard', 'No memory files yet. Open the Project tab and press "Set up memory files".')); return; }
    const ta = el('textarea', 'ed'); ta.spellcheck = false; body.appendChild(sel); body.appendChild(ta);
    const row = el('div', 'row'), sv = el('button', 'btn', 'Save'); row.appendChild(sv); body.appendChild(row);
    const load = async () => { ta.value = await api('/api/project/file?project=' + p.id + '&name=' + encodeURIComponent(sel.value)); const ro = ['CODEMAP.md', 'BIGFILES-INDEX.md', 'LAST-ERROR.txt'].includes(sel.value); ta.readOnly = ro; sv.disabled = ro; };
    sel.onchange = load; sv.onclick = async () => { const r = await api('/api/project/file', { id: p.id, name: sel.value, text: ta.value }); toast(r.ok ? 'Saved ' + sel.value : 'Could not save.', r.ok ? 'ok' : 'bad'); };
    load();
  } else if (S.tab === 'project') {
    const info = await api('/api/project/info?project=' + p.id); if (S.panelKey !== token) return;
    body.textContent = '';
    body.appendChild(el('div', 'ptitle', p.name)); body.appendChild(el('div', 'pcard', p.path));
    const r1 = el('div', 'row');
    const b1 = el('button', 'btn sec', 'Open folder'); b1.onclick = () => api('/api/project/open', { id: p.id });
    const b2 = el('button', 'btn sec', 'Open in VS Code'); b2.onclick = () => api('/api/project/open', { id: p.id, target: 'vscode' });
    const b3 = el('button', 'btn sec', 'Set up memory files'); b3.onclick = async () => { const r = await api('/api/project/setup', { id: p.id }); toast(r.created && r.created.length ? 'Added: ' + r.created.join(', ') : 'Everything is already there.', 'ok'); renderPanel(true); };
    r1.append(b1, b2, b3); body.appendChild(r1);
    body.appendChild(el('div', 'ptitle', 'Settings for this project (saved in local-ai.env)'));
    const fields = [['TEST_COMMAND', 'Test command (run after every session; leave empty to skip)'], ['TEST_DIR', 'Run tests in this subfolder (optional)'], ['TEST_DATA_DIR', 'Throwaway data folder, so tests never touch real data (optional)'], ['CTX_LIMIT', 'Memory window for the meter (optional)']];
    const inputs = {};
    for (const [k, lab] of fields) { const f = el('label', 'field'); f.appendChild(el('span', '', lab)); const i = el('input'); i.type = 'text'; i.value = info.env[k] || ''; inputs[k] = i; f.appendChild(i); body.appendChild(f); }
    const ac = el('label', 'field'); ac.appendChild(el('span', '', 'Checkpoint commits')); const asel = el('select'); for (const [v, t] of [['', 'On (default)'], ['0', 'Off']]) { const o = el('option', '', t); o.value = v; asel.appendChild(o); } asel.value = info.env.AUTO_COMMIT === '0' ? '0' : ''; ac.appendChild(asel); body.appendChild(ac);
    const sv = el('button', 'btn', 'Save project settings'); sv.onclick = async () => { const env = { AUTO_COMMIT: asel.value }; for (const k of Object.keys(inputs)) env[k] = inputs[k].value; await api('/api/project/env', { id: p.id, env }); toast('Saved.', 'ok'); }; body.appendChild(sv);
    body.appendChild(el('div', 'dim', info.git ? 'Git: branch ' + info.branch + '. Checkpoints go to a "local-ai/<date>" branch and are never pushed.' : 'Not a git repo: no checkpoint commits.'));
  }
}
$('tabs').onclick = (e) => { const b = e.target.closest('button'); if (!b) return; S.tab = b.dataset.tab; document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('on', x === b)); S.panelKey = ''; renderPanel(true); };

// ---------- modals ----------
function openModal(kind) { S.modalKind = kind; $('modalBg').classList.remove('hidden'); S.modalSub = null; $('modal').style.width = ''; S.sig.modal = ''; renderModal(true); }
$('modalClose').onclick = () => { $('modalBg').classList.add('hidden'); S.modalKind = ''; };
$('modalBg').onclick = (e) => { if (e.target === $('modalBg')) { $('modalBg').classList.add('hidden'); S.modalKind = ''; } };
$('btnSettings').onclick = () => openModal('settings'); $('btnModels').onclick = () => openModal('models');
async function renderModal(first) {
  const body = $('modalBody');
  if (S.modalKind === 'settings') {
    if (!first) return;
    $('modalTitle').textContent = 'Settings'; body.textContent = '';
    const s = S.st.settings; const f = {};
    const field = (lab, node) => { const l = el('label', 'field'); l.appendChild(el('span', '', lab)); l.appendChild(node); body.appendChild(l); return node; };
    f.model = field('Default model for new chats', el('select')); for (const m of S.models) { const o = el('option', '', m.label); o.value = m.id; f.model.appendChild(o); } f.model.value = s.defaultModel;
    f.max = el('input'); f.max.type = 'number'; f.max.min = 0; f.max.value = s.maxSessions; field('Default session limit per run (0 = no limit)', f.max);
    f.theme = field('Look', el('select')); for (const [v, t] of [['auto', 'Follow Windows'], ['light', 'Light'], ['dark', 'Dark']]) { const o = el('option', '', t); o.value = v; f.theme.appendChild(o); } f.theme.value = s.theme;
    f.vram = field('Keep the model in graphics memory after it finishes (longer = faster replies, shorter = free for games)', el('select')); for (const [v, t] of [[0, 'Free right away'], [1, '1 minute'], [5, '5 minutes'], [15, '15 minutes'], [30, '30 minutes'], [60, '1 hour'], [75, '1 hour 15 minutes'], [120, '2 hours'], [-1, 'Always keep it loaded']]) { const o = el('option', '', t); o.value = v; f.vram.appendChild(o); } f.vram.value = String(s.vramMinutes ?? 5);
    const chk = (lab, val) => { const l = el('label', 'field'); const i = el('input'); i.type = 'checkbox'; i.checked = val; i.style.marginRight = '8px'; l.appendChild(i); l.appendChild(document.createTextNode(lab)); body.appendChild(l); return i; };
    f.commit = chk('Save checkpoint commits after each session (git projects, never pushed)', s.autoCommit);
    f.notify = chk('Desktop notification when a run finishes or needs me', s.notify);
    f.sound = chk('Play a sound at the same moments', s.sound);
    f.resume = chk('After a crash or restart, continue runs that were cut off by themselves', s.autoResume);
    f.startup = chk('Start VEXA Forge in the background when Windows starts (so cut-off runs continue even before you open the window)', s.startWithWindows);
    f.kilo = el('input'); f.kilo.type = 'text'; f.kilo.value = s.kiloPath || ''; f.kilo.placeholder = 'Leave empty to find Kilo automatically'; field('Path to kilo.exe (only if it is not found)', f.kilo);
    const sv = el('button', 'btn', 'Save'); sv.onclick = async () => { await api('/api/settings', { settings: { defaultModel: f.model.value, maxSessions: Number(f.max.value) || 0, vramMinutes: Number(f.vram.value), theme: f.theme.value, autoCommit: f.commit.checked, notify: f.notify.checked, sound: f.sound.checked, autoResume: f.resume.checked, startWithWindows: f.startup.checked, kiloPath: f.kilo.value } }); toast('Settings saved.', 'ok'); await poll(); applyTheme(); S.ctlFor = ''; };
    body.appendChild(sv);
    const hc = el('button', 'btn', 'Check my setup'), out = el('div');
    hc.style.marginLeft = '8px';
    hc.onclick = async () => {
      hc.disabled = true; out.textContent = 'Checking… loading the model can take a minute.';
      try {
        const r = await api('/api/health'); out.textContent = '';
        for (const c of r.checks) out.appendChild(el('div', '', (c.ok ? '✅ ' : '❌ ') + c.name + ': ' + c.detail));
      } catch (e) { out.textContent = 'The check failed: ' + e.message; }
      hc.disabled = false;
    };
    body.append(hc, out);
    body.appendChild(updatesBox());
  } else if (S.modalKind === 'models') { return renderModels(first); }
}
async function refreshModels() { const r = await api('/api/models?refresh=1'); S.models = r.models || []; fillModels(); S.ctlFor = ''; }

// ---------- GPU fit check ----------
// Estimate only: weights + KV cache for the chosen memory window + ~0.8 GB overhead, compared with GPU memory. Kept free: driver and desktop (~1.3 GB per card) plus the reserve Ollama is set to. Measured on a 16 + 12 GB pair.
function fitCheck(sizeBytes, ctx, facts) {
  const hw = S.hw, sizeGB = sizeBytes / 1e9;
  const kvPer = (facts && facts.kvPerTok) || sizeGB * 8000;          // bytes per token; rough guess when the model is not installed yet
  const kvGB = kvPer * ctx / 1e9, need = sizeGB + kvGB + 0.8;
  const vram = hw ? hw.vramGB : 0, usable = Math.max(0, vram - (hw ? 1.3 * hw.gpus.length + hw.reserveGB : 0)), ramFree = hw ? hw.ramFreeGB : 0;
  const maxCtx = usable > sizeGB + 0.8 ? Math.floor((usable - sizeGB - 0.8) / (kvPer / 1e9) / 1024) * 1024 : 0;
  let lvl, text;
  if (!hw) { lvl = 'warn'; text = 'Checking your hardware…'; }
  else if (!hw.gpus.length) { lvl = 'bad'; text = 'No NVIDIA GPU found. This would run on the CPU, which is very slow.'; }
  else if (need <= usable) { lvl = 'ok'; text = 'Fits your GPU: needs about ' + need.toFixed(1) + ' GB of ' + vram.toFixed(0) + ' GB (leaves ' + (vram - need).toFixed(1) + ' GB).'; }
  else if (need <= usable * 1.45 && need - usable <= ramFree * 0.8) {
    lvl = 'warn'; text = 'Partly on the CPU (about ' + Math.round((need - usable) / need * 100) + '%): it works but runs several times slower. ' + (maxCtx >= 8192 ? 'A memory window of ' + Math.round(maxCtx / 1024) + 'k fits fully on the GPU.' : 'Even a small window does not fit fully on the GPU.');
  } else { lvl = 'bad'; text = 'Not for this PC: needs about ' + need.toFixed(1) + ' GB but you have ' + vram.toFixed(0) + ' GB of GPU memory' + (ramFree ? ' and about ' + ramFree.toFixed(0) + ' GB free RAM' : '') + '. It would be extremely slow or fail.'; }
  return { lvl, text, need, maxCtx, kvGB };
}
const fitIcon = { ok: '✔ Fits', warn: '⚠ Slow', bad: '⛔ Too big' };
function fitBadge(f) { const b = el('span', 'pill ' + (f.lvl === 'warn' ? 'warn' : f.lvl), fitIcon[f.lvl]); b.title = f.text; return b; }
const modelFit = (m) => m.remote ? { lvl: 'ok', text: 'Runs in the cloud (' + m.host + '): your project files and conversation are sent there.', need: 0, maxCtx: 0, kvGB: 0 } : fitCheck(m.size || 0, m.ctx || 32768, m.facts);
const isLocalHost = (h) => /^(localhost|127\.|\[::1\])/.test(h || '');

// ---------- Models screen ----------
S.mtab = 'installed'; S.modalSub = null; S.catalog = null; S.hfResults = null; S.hfOpen = {}; S.hfFiles = {}; S.pullSeen = {};
async function loadHw() { try { S.hw = await api('/api/hardware'); } catch (e) { /* ignore */ } }
async function drawVram() {
  if (document.hidden) return;
  await loadHw(); if (!S.hw) return;
  const box = $('vram'); box.textContent = '';
  for (const g of S.hw.gpus) {
    const pct = Math.round(g.usedMB / g.totalMB * 100), row = el('div', 'vr' + (pct > 92 ? ' full' : ''));
    row.appendChild(el('span', '', g.name.replace('NVIDIA GeForce ', ''))); row.appendChild(el('em', '', pct + '%'));
    const bar = el('div', 'bar'), fill = el('i'); fill.style.width = pct + '%'; bar.appendChild(fill); row.appendChild(bar);
    row.appendChild(el('small', '', (g.usedMB / 1024).toFixed(1) + ' of ' + (g.totalMB / 1024).toFixed(0) + ' GB' + (g.temp ? ' · ' + Math.round(g.temp) + ' °C' : ''))); box.appendChild(row);
  }
}
drawVram(); setInterval(drawVram, 5000);
function hwCard() {
  const hw = S.hw, c = el('div', 'pcard');
  if (!hw) { c.textContent = 'Reading your hardware…'; return c; }
  const g = hw.gpus.length ? hw.gpus.map((x) => x.name.replace('NVIDIA GeForce ', '') + ' · ' + (x.totalMB * 1048576 / 1e9).toFixed(0) + ' GB').join(' + ') : 'No NVIDIA GPU found';
  c.appendChild(el('b', '', 'Your PC: ')); c.appendChild(document.createTextNode(g + (hw.gpus.length ? ' GPU memory (' + hw.vramFreeGB.toFixed(1) + ' GB free right now)' : '') + ' · RAM ' + hw.ramGB.toFixed(0) + ' GB (' + hw.ramFreeGB.toFixed(0) + ' free)' + (hw.diskFreeGB != null ? ' · disk free for models ' + hw.diskFreeGB.toFixed(0) + ' GB' : '')));
  return c;
}
async function confirmDownload(name, sizeBytes, ctx, facts) {
  if (S.hw && S.hw.diskFreeGB != null && sizeBytes && sizeBytes / 1e9 > S.hw.diskFreeGB - 5) { toast('Not enough disk space: needs about ' + (sizeBytes / 1e9).toFixed(0) + ' GB, ' + S.hw.diskFreeGB.toFixed(0) + ' GB free.', 'bad'); return false; }
  if (sizeBytes) { const f = fitCheck(sizeBytes, ctx || 32768, facts); if (f.lvl === 'bad') return await ask(f.text + '\n\nDownload anyway?'); }
  return true;
}
async function startPull(name, sizeBytes, ctx) {
  if (!(await confirmDownload(name, sizeBytes, ctx))) return;
  const r = await api('/api/ollama/pull', { name }); if (!r.ok) return toast(r.error, 'bad');
  toast('Downloading ' + name + '. You can close this window; it continues.', 'ok'); poll();
}
function row(titleText, sub, f, buttons) {
  const r = el('div', 'mrow'), i = el('div', 'mi'); i.appendChild(el('div', '', titleText)); if (sub) i.appendChild(el('small', '', sub));
  if (f) { const t = el('small', ''); t.style.color = f.lvl === 'ok' ? 'var(--green)' : f.lvl === 'warn' ? 'var(--amber)' : 'var(--red)'; t.textContent = f.text; i.appendChild(t); }
  r.appendChild(i); if (f) r.appendChild(fitBadge(f)); for (const b of buttons || []) r.appendChild(b); return r;
}
const btn = (label, fn, cls) => { const b = el('button', cls || 'btn sec', label); b.onclick = fn; return b; };
// press and hold to confirm (a fill grows while held and drains if let go early); keys work too
function holdBtn(label, fn, tip, ms) {
  ms = ms || 900; const b = el('button', 'btn sec hold'); b.appendChild(el('span', '', label)); b.title = tip || ''; b.style.setProperty('--hold', ms + 'ms'); let t = null;
  const start = () => { if (t || b.disabled) return; b.classList.add('holding'); t = setTimeout(() => { t = null; b.classList.remove('holding'); fn.call(b); }, ms); };
  const stop = () => { clearTimeout(t); t = null; b.classList.remove('holding'); };
  b.onpointerdown = start; b.onpointerup = b.onpointerleave = b.onpointercancel = stop; b.onblur = stop; b.onkeyup = stop;
  b.onkeydown = (e) => { if ((e.key === ' ' || e.key === 'Enter') && !e.repeat) { e.preventDefault(); start(); } };
  return b;
}

function setupView(body) {
  const s = S.modalSub, ctxs = [16384, 24576, 32768, 49152, 65536, 81920, 98304, 114688, 131072, 163840, 196608, 262144].filter((c) => !s.facts || !s.facts.maxCtx || c <= s.facts.maxCtx);
  body.appendChild(btn('← Back', () => { S.modalSub = null; renderModels(true); }));
  body.appendChild(el('div', 'ptitle', 'Set up for Kilo: ' + s.name));
  body.appendChild(el('div', 'dim', 'Kilo needs a memory window (context). A bigger window holds more of the project but uses more GPU memory. VEXA Forge makes a copy of the model with this window and adds it to the model menu. The original is not changed.'));
  const lab = el('label', 'field'); lab.appendChild(el('span', '', 'Name in the menu')); const nm = el('input'); nm.type = 'text'; nm.value = s.label || s.name; lab.appendChild(nm); body.appendChild(lab);
  const l2 = el('label', 'field'); l2.appendChild(el('span', '', 'Memory window')); const sel = el('select');
  const best = ctxs.filter((c) => fitCheck(s.size, c, s.facts).lvl === 'ok').pop() || ctxs[0];
  for (const c of ctxs) { const f = fitCheck(s.size, c, s.facts); const o = el('option', '', Math.round(c / 1024) + 'k tokens  ' + fitIcon[f.lvl]); o.value = c; sel.appendChild(o); }
  sel.value = best; l2.appendChild(sel); body.appendChild(l2);
  const verdict = el('div', 'pcard'); body.appendChild(verdict);
  const upd = () => { const f = fitCheck(s.size, Number(sel.value), s.facts); verdict.textContent = f.text; verdict.style.borderColor = f.lvl === 'ok' ? 'var(--green)' : f.lvl === 'warn' ? 'var(--amber)' : 'var(--red)'; };
  sel.onchange = upd; upd();
  body.appendChild(el('div', 'dim', 'Agents work best with 32k or more. If it says "slow", pick a smaller window or a smaller model.'));
  const go = el('button', 'btn', 'Set up'); go.onclick = async () => {
    go.disabled = true; go.textContent = 'Working…';
    const r = await api('/api/models/setup', { name: s.name, label: nm.value.trim() || s.name, ctx: Number(sel.value) });
    if (r.ok) { toast('Ready: it is now in the model menu.', 'ok'); S.modalSub = null; await refreshModels(); renderModels(true); } else { toast(r.error || 'Failed.', 'bad'); go.disabled = false; go.textContent = 'Set up'; }
  };
  const r = el('div', 'row'); r.appendChild(go); body.appendChild(r);
}

async function renderModels(first) {
  const body = $('modalBody'); $('modalTitle').textContent = 'Models';
  $('modal').style.width = 'min(900px, 96vw)';
  const typing = body.contains(document.activeElement) && document.activeElement.tagName === 'INPUT';
  if (!first && typing) return;
  const sig = JSON.stringify([S.st.ollama, S.st.pulls, S.st.settings.defaultModel, S.mtab, !!S.modalSub, S.hw && S.hw.vramFreeGB > 0 ? Math.round(S.hw.vramFreeGB) : 0, S.models.length]);
  if (!first && S.sig.modal === sig) return; S.sig.modal = sig;
  const inst = (await api('/api/ollama/installed')).models || [];
  body.textContent = '';
  if (S.modalSub) return setupView(body);
  body.appendChild(hwCard());
  const tabs = el('div', 'row');
  for (const [k, t] of [['installed', 'Installed'], ['recommended', 'Recommended'], ['hf', 'Hugging Face'], ['name', 'By name'], ['api', 'Cloud / API']]) tabs.appendChild(btn(t, () => { S.mtab = k; renderModels(true); }, 'btn' + (S.mtab === k ? '' : ' sec')));
  body.appendChild(tabs);
  const isInst = (n) => inst.find((x) => x.name === n || x.name === n + ':latest' || x.name.replace(/:latest$/, '') === n);

  if (S.mtab === 'installed') {
    body.appendChild(el('div', 'dim', 'Models Kilo can use. Only one runs at a time; unload one to free GPU memory for games.'));
    for (const m of S.models) {
      if (m.remote) {
        const bs = [];
        if (S.st.settings.defaultModel !== m.id) bs.push(btn('Make default', async () => { await api('/api/settings', { settings: { defaultModel: m.id } }); await poll(); S.sig.modal = ''; renderModels(true); }));
        const pid = m.id.split('/')[0];
        bs.push(btn('Remove', async () => { const r = await api('/api/providers/removemodel', { id: pid, model: m.name }); toast(r.ok ? 'Removed.' : r.error, r.ok ? 'ok' : 'bad'); await refreshModels(); S.sig.modal = ''; renderModels(true); }));
        body.appendChild(row('☁ ' + m.label, m.id + ' · cloud · ' + m.host + (m.ctx ? ' · ' + Math.round(m.ctx / 1024) + 'k memory' : '') + (S.st.settings.defaultModel === m.id ? ' · default' : ''), null, bs));
        continue;
      }
      const loaded = S.st.ollama.models.find((x) => x.name === m.name || x.name === m.name + ':latest');
      const bs = [];
      if (m.installed && !loaded) bs.push(btn('Load', async function () { this.disabled = true; this.textContent = 'Loading…'; const r = await api('/api/ollama/load', { name: m.name }); toast(r.ok ? m.name + ' is loaded and ready.' : r.error, r.ok ? 'ok' : 'bad'); await poll(); S.sig.modal = ''; renderModels(true); }));
      if (loaded) bs.push(btn('Unload', async () => { await api('/api/ollama/unload', { name: loaded.name }); S.sig.modal = ''; renderModels(true); }));
      if (S.st.settings.defaultModel !== m.id) bs.push(btn('Make default', async () => { await api('/api/settings', { settings: { defaultModel: m.id } }); await poll(); S.sig.modal = ''; renderModels(true); }));
      if (m.installed) bs.push(btn('Speed test', async function () { this.disabled = true; this.textContent = 'Testing…'; const r = await api('/api/ollama/bench', { name: m.name }); S.bench = S.bench || {}; S.bench[m.name] = r.ok ? 'Measured: ' + r.tps.toFixed(1) + ' tokens/second' + (r.gpuPct != null ? ', ' + r.gpuPct + '% on the GPU' : '') + ' (load time ' + r.loadSec.toFixed(1) + 's)' + (r.gpuPct != null && r.gpuPct < 95 ? '. Too big for your graphics cards: part of it runs on the slow CPU. Set it up again with a smaller memory window, or pick a smaller model.' : r.full ? '. A graphics card is completely full, which can make it many times slower. Close other programs (NVIDIA Overlay, browsers, games) or set it up again with a smaller memory window.' : '') + ({ ok: '. Reads pictures fine.', slow: '. Pictures are very slow: set it up again with a smaller memory window.', fail: '. Pictures do not work at this memory window (graphics memory is full): set it up again with a smaller one.' }[r.picture] || '') : r.error; S.sig.modal = ''; renderModels(true); }));
      if (m.installed && !loaded && S.st.settings.defaultModel !== m.id) bs.push(holdBtn('Hold to delete', async () => { const r = await api('/api/ollama/delete', { name: m.name }); toast(r.ok ? 'Deleted.' : r.error, r.ok ? 'ok' : 'bad'); await refreshModels(); S.sig.modal = ''; renderModels(true); }, 'Delete ' + m.name + ' from this PC. You would have to download it again.'));
      const sub = m.id + (m.size ? ' · ' + gb(m.size) : '') + (m.ctx ? ' · ' + Math.round(m.ctx / 1024) + 'k memory' : '') + (S.st.settings.defaultModel === m.id ? ' · default' : '') + (m.installed ? '' : ' · NOT installed in Ollama') + (loaded ? ' · loaded now (' + (loaded.vram >= loaded.size * 0.97 ? 'all on GPU' : 'part on CPU') + ')' : '');
      const rw = row(m.label, sub, m.installed ? modelFit(m) : null, bs);
      if (S.bench && S.bench[m.name]) rw.querySelector('.mi').appendChild(el('small', 'bench', S.bench[m.name]));
      body.appendChild(rw);
    }
    const reg = inst.filter((x) => !S.models.some((m) => m.name === x.name || m.name + ':latest' === x.name || m.name === x.name.replace(/:latest$/, '')) && !/^studio-/.test(x.name));
    if (reg.length) {
      body.appendChild(el('div', 'ptitle', 'Installed in Ollama, not yet usable by Kilo'));
      for (const x of reg) body.appendChild(row(x.name, gb(x.size) + (x.facts && x.facts.params ? ' · ' + x.facts.params + ' ' + x.facts.quant : ''), fitCheck(x.size, 32768, x.facts), [btn('Set up for Kilo', () => { S.modalSub = { name: x.name.replace(/:latest$/, ''), label: x.name.replace(/^hf\.co\//, ''), size: x.size, facts: x.facts }; renderModels(true); }, 'btn')]));
    }
  } else if (S.mtab === 'recommended') {
    if (!S.catalog) S.catalog = (await api('/api/catalog')).models;
    body.appendChild(el('div', 'dim', 'Sizes are approximate. The badge compares each model with your GPU at a 32k memory window.'));
    const sorted = S.catalog.slice().sort((a, b) => ({ ok: 0, warn: 1, bad: 2 })[fitCheck(a.gb * 1e9, 32768).lvl] - ({ ok: 0, warn: 1, bad: 2 })[fitCheck(b.gb * 1e9, 32768).lvl] || b.gb - a.gb);
    for (const c of sorted) {
      const have = isInst(c.name), f = fitCheck(c.gb * 1e9, 32768);
      const bs = have ? [btn('Installed ✓', () => { S.mtab = 'installed'; renderModels(true); })] : [btn('Download', () => startPull(c.name, c.gb * 1e9, 32768), 'btn')];
      body.appendChild(row(c.title, c.name + ' · about ' + c.gb + ' GB · ' + c.tags.join(', ') + ' — ' + c.note, f, bs));
    }
  } else if (S.mtab === 'api') {
    body.appendChild(el('div', 'dim', "Connect any OpenAI-compatible endpoint: a cloud service, a gateway such as FreeLLMAPI, LM Studio, vLLM. Cloud models receive your project files and the conversation. Free tiers are rate limited and are often weaker at long agent tasks. Use your own keys and respect each service's terms."));
    const provs = (await api('/api/providers')).providers || [];
    const inStyle = 'padding:5px 8px;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--text)';
    for (const pv of provs) {
      body.appendChild(row(pv.name, pv.baseURL + ' · key ' + (pv.hasKey ? 'saved' : 'none') + ' · ' + pv.models + ' model(s) added', null, [
        btn('Choose models', () => { S.apiSel = S.apiSel === pv.id ? null : pv.id; S.apiList = null; renderModels(true); }),
        holdBtn('Hold to remove', async () => { const r = await api('/api/providers/remove', { id: pv.id }); toast(r.ok ? 'Removed.' : r.error, r.ok ? 'ok' : 'bad'); S.apiSel = null; await refreshModels(); S.sig.modal = ''; renderModels(true); }, 'Remove ' + pv.name + ' and its models from VEXA Forge and Kilo.')]));
      if (S.apiSel === pv.id) {
        const box = el('div', ''); box.style.margin = '4px 0 10px 22px'; body.appendChild(box);
        const cr = el('div', 'row'); const ci = el('input'); ci.type = 'number'; ci.value = S.apiCtx || 32768; ci.style.cssText = 'width:110px;' + inStyle; ci.onchange = () => { S.apiCtx = Number(ci.value) || 32768; };
        const fi = el('input'); fi.type = 'text'; fi.placeholder = 'filter models…'; fi.style.cssText = 'flex:1;' + inStyle;
        cr.append(el('span', 'dim', 'memory window'), ci, fi); box.appendChild(cr);
        const list = el('div', ''); box.appendChild(list);
        const draw = () => {
          list.textContent = ''; const q = fi.value.toLowerCase(); const have = new Set(S.models.filter((x) => x.id.startsWith(pv.id + '/')).map((x) => x.name));
          for (const mm of (S.apiList || []).filter((x) => !q || x.id.toLowerCase().includes(q)).slice(0, 60)) {
            const add = have.has(mm.id) ? btn('Added ✓', () => {}) : btn('Add', async () => { const r = await api('/api/providers/addmodel', { id: pv.id, model: mm.id, label: mm.id, ctx: mm.ctx || Number(ci.value) || 32768 }); toast(r.ok ? 'Added. It is now in the model menu.' : r.error, r.ok ? 'ok' : 'bad'); await refreshModels(); S.sig.modal = ''; renderModels(true); }, 'btn');
            list.appendChild(row(mm.id, mm.ctx ? Math.round(mm.ctx / 1024) + 'k memory reported' : '', null, [add]));
          }
        };
        fi.oninput = draw;
        if (!S.apiList) {
          list.appendChild(el('div', 'dim', 'Loading the model list…'));
          api('/api/providers/models?id=' + encodeURIComponent(pv.id)).then((j) => { S.apiList = j.models || []; if (j.error) { list.textContent = ''; list.appendChild(el('div', 'errbox', j.error)); } else draw(); });
        } else draw();
      }
    }
    body.appendChild(el('div', 'ptitle', 'Add a provider'));
    const f = {};
    const fld = (lab, type, ph) => { const l = el('label', 'field'); l.appendChild(el('span', '', lab)); const i = el('input'); i.type = type; i.placeholder = ph || ''; l.appendChild(i); body.appendChild(l); return i; };
    const preset = el('div', 'row');
    preset.appendChild(btn('Preset: FreeLLMAPI (local)', () => { f.name.value = 'FreeLLMAPI'; f.url.value = 'http://localhost:3001/v1'; }));
    preset.appendChild(btn('Preset: LM Studio (local)', () => { f.name.value = 'LM Studio'; f.url.value = 'http://localhost:1234/v1'; }));
    body.appendChild(preset);
    f.name = fld('Name', 'text', 'for example: My gateway'); f.url = fld('Address (ends with /v1)', 'text', 'http://localhost:3001/v1'); f.key = fld('API key (stays on this PC; leave empty if the endpoint needs none)', 'password', '');
    body.appendChild(btn('Add provider', async () => {
      const r = await api('/api/providers/add', { name: f.name.value, baseURL: f.url.value, apiKey: f.key.value });
      if (r.ok) { toast('Added. Pick which models to use with "Choose models".', 'ok'); f.key.value = ''; S.apiSel = r.id; S.apiList = null; S.sig.modal = ''; renderModels(true); } else toast(r.error, 'bad');
    }, 'btn'));
  } else if (S.mtab === 'hf') {
    body.appendChild(el('div', 'dim', 'Search Hugging Face for GGUF models (including uncensored and distilled ones). Pick a file size that fits your GPU. Searches go to huggingface.co.'));
    const r = el('div', 'row'), inp = el('input'); inp.type = 'text'; inp.placeholder = 'for example: qwen3 coder, abliterated, opus distilled'; inp.style.cssText = 'flex:1;padding:6px 9px;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--text)'; inp.value = S.hfQuery || '';
    const go = async () => { S.hfQuery = inp.value.trim(); if (!S.hfQuery) return; go2.textContent = 'Searching…'; const j = await api('/api/hf/search?q=' + encodeURIComponent(S.hfQuery)); S.hfResults = j; go2.textContent = 'Search'; if (j.error) toast(j.error, 'bad'); renderModels(true); };
    const go2 = btn('Search', go, 'btn'); inp.onkeydown = (e) => { if (e.key === 'Enter') go(); }; r.append(inp, go2); body.appendChild(r);
    for (const m of (S.hfResults && S.hfResults.models) || []) {
      const open = S.hfOpen[m.id];
      body.appendChild(row(m.id, m.downloads.toLocaleString() + ' downloads · ' + m.likes + ' likes', null, [btn(open ? 'Hide files' : 'Show files', async () => { S.hfOpen[m.id] = !open; if (!open && !S.hfFiles[m.id]) { S.hfFiles[m.id] = await api('/api/hf/files?repo=' + encodeURIComponent(m.id)); } renderModels(true); })]));
      if (open) {
        const j = S.hfFiles[m.id] || { files: [] };
        if (!j.files.length) body.appendChild(el('div', 'dim', j.error || 'No GGUF files found in this repository.'));
        for (const f of j.files) { const name = 'hf.co/' + m.id + ':' + f.quant; const sub = el('div', ''); sub.style.marginLeft = '22px'; sub.appendChild(row(f.quant, gb(f.size) + (f.parts > 1 ? ' · ' + f.parts + ' parts' : ''), fitCheck(f.size, 32768), [isInst(name) ? btn('Installed ✓', () => {}) : btn('Download', () => startPull(name, f.size, 32768), 'btn')])); body.appendChild(sub); }
      }
    }
  } else {
    body.appendChild(el('div', 'dim', 'Type any Ollama model name (qwen3:14b) or a Hugging Face GGUF as hf.co/user/repo:Q4_K_M. The size is checked against your GPU after it downloads.'));
    const r = el('div', 'row'), inp = el('input'); inp.type = 'text'; inp.placeholder = 'qwen3:14b'; inp.style.cssText = 'flex:1;padding:6px 9px;border-radius:8px;border:1px solid var(--line);background:var(--card);color:var(--text)';
    const go = async () => { const n = inp.value.trim(); if (n) { await startPull(n, 0, 0); inp.value = ''; } };
    inp.onkeydown = (e) => { if (e.key === 'Enter') go(); }; r.append(inp, btn('Download', go, 'btn')); body.appendChild(r);
  }
  const pulls = Object.entries(S.st.pulls || {});
  if (pulls.length) {
    body.appendChild(el('div', 'ptitle', 'Downloads'));
    for (const [n, p] of pulls) {
      const r = el('div', 'mrow'), i = el('div', 'mi'); i.appendChild(el('div', '', n)); i.appendChild(el('small', '', p.error ? 'Failed: ' + p.error : p.status === 'done' ? 'Downloaded.' : (p.status || '') + (p.pct ? ' ' + p.pct + '%' : '')));
      if (p.status !== 'done' && !p.error) { const bar = el('div', 'bar'); const fill = el('i'); fill.style.width = (p.pct || 0) + '%'; bar.appendChild(fill); i.appendChild(bar); }
      r.appendChild(i);
      const x = isInst(n);
      if (p.status === 'done' && x && !S.models.some((m) => m.name === x.name.replace(/:latest$/, ''))) r.appendChild(btn('Set up for Kilo', () => { S.modalSub = { name: x.name.replace(/:latest$/, ''), label: n.replace(/^hf\.co\//, ''), size: x.size, facts: x.facts }; renderModels(true); }, 'btn'));
      body.appendChild(r);
    }
  }
}
function applyTheme() { const t = S.st ? S.st.settings.theme : 'auto'; if (t === 'auto') document.documentElement.removeAttribute('data-theme'); else document.documentElement.setAttribute('data-theme', t); if (t === 'auto') document.documentElement.setAttribute('data-theme', matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'); }

// ---------- polling & notifications ----------
function notifyChanges() {
  const st = S.st;
  for (const c of st.chats) {
    const was = S.prev[c.id]; S.prev[c.id] = c.status;
    if (!was || was === c.status) continue;
    if (was === 'running' && ['done', 'blocked', 'error'].includes(c.status)) {
      const text = c.status === 'done' ? 'Finished: ' + c.title : c.status === 'blocked' ? 'Needs you: ' + c.title : 'Error: ' + c.title;
      toast(text, c.status === 'done' ? 'ok' : 'bad');
      if (st.settings.sound) beep();
      if (st.settings.notify && 'Notification' in window && Notification.permission === 'granted' && !document.hasFocus()) { try { new Notification('VEXA Forge', { body: text }); } catch (e) { /* ignore */ } }
    }
  }
}
function renderAll() { if (!S.st) return; $('app').classList.toggle('home', !S.chatId); renderSide(); renderTop(); renderQueue(); syncControls(); renderPanel(false); }
let polling = false;
async function poll() {
  if (polling) return; polling = true;
  try {
    S.st = await api('/api/state'); applyTheme(); notifyChanges();
    if (S.st.settings.liveStream !== S.liveOn && !S.liveBusy) { S.liveOn = !!S.st.settings.liveStream; paintLiveBtn(); }
    if (!S.hw || Date.now() - (S.hwAt || 0) > 8000) { S.hwAt = Date.now(); loadHw().then(() => { fillModels(); S.ctlFor = S.ctlFor; }); }
    if (S.chatId && !curChat()) openChat(null);
    renderAll();
    if (S.modalKind === 'models') renderModal(false);
    if (S.es && S.es.readyState === 2) connect();
  } catch (e) { $('notice').textContent = 'Lost connection to the VEXA Forge server. Reopen the app from its shortcut.'; $('notice').classList.remove('hidden'); }
  polling = false;
}
setInterval(poll, 1500);
setInterval(() => { if (S.st && ['progress', 'changes'].includes(S.tab)) renderPanel('refresh'); }, 5000);
(async function init() {
  await poll();
  api('/api/models').then((r) => { S.models = r.models || []; fillModels(); S.ctlFor = ''; renderAll(); }).catch(() => { /* later */ });
  const last = lsGet('chat');
  const running = S.st.chats.find((c) => c.status === 'running');
  if (last && S.st.chats.some((c) => c.id === last)) openChat(last);
  else if (running) openChat(running.id);
  else { const p = S.st.projects[0]; if (p) S.projectId = p.id; openChat(null); }
  S.ctlFor = ''; renderAll();
})();
