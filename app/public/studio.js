// Three extras on top of app.js: the live GPU dashboard, the picture/video studio, and pictures attached to chat messages.
'use strict';

// ---------- files ----------
const readAsData = (file) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(file); });
const pickImage = (then) => { const i = el('input'); i.type = 'file'; i.accept = 'image/png,image/jpeg,image/webp'; i.multiple = true; i.onchange = () => [...i.files].forEach(then); i.click(); };
function dropTarget(node, then) {
  node.addEventListener('dragover', (e) => { e.preventDefault(); node.classList.add('dragging'); });
  node.addEventListener('dragleave', () => node.classList.remove('dragging'));
  node.addEventListener('drop', (e) => { e.preventDefault(); node.classList.remove('dragging'); [...e.dataTransfer.files].filter((f) => f.type.startsWith('image/')).forEach(then); });
}

// ---------- GPU dashboard ----------
function ring(pct) {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'); s.setAttribute('viewBox', '0 0 40 40'); s.classList.add('ring');
  for (const cls of ['track', 'fill']) { const c = document.createElementNS(s.namespaceURI, 'circle'); c.setAttribute('cx', 20); c.setAttribute('cy', 20); c.setAttribute('r', 17); c.setAttribute('pathLength', 100); c.classList.add(cls); if (cls === 'fill') c.setAttribute('stroke-dasharray', pct + ' 100'); s.appendChild(c); }
  return s;
}
function drawDash() {
  const hw = S.hw, box = $('dash'); if (!box) return;
  const loaded = (S.st && S.st.ollama.models) || [];
  box.textContent = '';
  if (!hw || !hw.gpus.length) return;
  for (const g of hw.gpus) {
    const pct = Math.round(g.usedMB / g.totalMB * 100), busy = g.util > 20;
    const card = el('div', 'gpucard' + (busy ? ' busy' : '') + (pct > 92 ? ' full' : ''));
    const gauge = el('div', 'gauge'); gauge.appendChild(ring(pct)); gauge.appendChild(el('b', '', pct + '%')); card.appendChild(gauge);
    const t = el('div', 'gi');
    t.appendChild(el('strong', '', g.name.replace('NVIDIA GeForce ', '')));
    t.appendChild(el('span', '', (g.usedMB / 1024).toFixed(1) + ' of ' + (g.totalMB / 1024).toFixed(0) + ' GB used'));
    t.appendChild(el('span', '', [g.util != null ? g.util + '% busy' : '', g.temp != null ? g.temp + ' °C' : '', g.watts != null ? Math.round(g.watts) + ' W' : ''].filter(Boolean).join(' · ')));
    t.appendChild(el('em', '', pct > 92 ? 'Full' : busy ? 'Working' : pct > 40 ? 'Model loaded' : 'Free'));
    card.appendChild(t); box.appendChild(card);
  }
  const line = el('div', 'dashline');
  line.textContent = loaded.length ? 'Loaded: ' + loaded.map((m) => m.name + ' (' + gb(m.size) + ', ' + Math.round(m.vram / m.size * 100) + '% on GPU)').join(', ') : 'No model in memory. It loads when you send a task.';
  box.appendChild(line);
}
async function tickDash() { if (document.hidden) return; await loadHw(); drawDash(); }
setInterval(tickDash, 2500);

// ---------- picture and video studio ----------
const studio = { tab: 'image', start: null, files: [], info: null, busy: false, text: '' };
const IDEAS = {
  image: [['Portrait', 'studio portrait photo, soft light, 85mm lens, sharp eyes'], ['Landscape', 'mountain lake at sunrise, mist, ultra detailed photo'], ['Game art', 'fantasy game key art of a knight in a forge, dramatic light'], ['Product', 'product photo of a matte black headset on a dark table, rim light']],
  edit: [['Oil painting', 'oil painting, thick brush strokes, warm light'], ['Anime', 'anime style, clean lines, vivid colours'], ['Night', 'at night, neon lights, rain'], ['Cinematic', 'cinematic film still, shallow depth of field']],
  video: [['Drone shot', 'drone flying over a coastline at sunset, smooth motion'], ['City rain', 'rainy neon street, people walking, camera slowly pushes in'], ['Fire forge', 'sparks flying from a blacksmith hammering glowing metal, slow motion']],
};
async function openStudio() {
  $('app').classList.add('studio'); $('studio').classList.remove('hidden');
  try { studio.info = await api('/api/image'); } catch (e) { studio.info = null; }
  drawStudio();
}
function closeStudio() { $('app').classList.remove('studio'); $('studio').classList.add('hidden'); }
function media(f, top, grid) {
  const url = '/api/image/file?name=' + encodeURIComponent(f), box = el('figure');
  const node = el(f.endsWith('.mp4') ? 'video' : 'img'); node.src = url;
  if (node.tagName === 'VIDEO') { node.controls = true; node.loop = true; node.preload = 'metadata'; } else { node.alt = f; node.loading = 'lazy'; node.onclick = () => window.open(url, '_blank'); }
  box.appendChild(node);
  const bar = el('figcaption'), save = el('a', 'chip', 'Save'); save.href = url; save.download = f.replace('video/', ''); bar.appendChild(save);
  if (!f.endsWith('.mp4')) {
    for (const [label, tab] of [['Change', 'edit'], ['Animate', 'video']]) {
      const b = el('button', 'chip', label); b.onclick = async () => { const blob = await (await fetch(url)).blob(); studio.start = await readAsData(blob); studio.tab = tab; drawStudio(); $('studio').scrollTop = 0; }; bar.appendChild(b);
    }
  }
  box.appendChild(bar);
  if (top) grid.prepend(box); else grid.appendChild(box);
}
function drawStudio() {
  const root = $('studio'), i = studio.info; root.textContent = '';
  const head = el('div', 'st-head'); head.appendChild(el('h2', '', 'Studio'));
  const tabs = el('div', 'seg');
  for (const [k, t] of [['image', 'New picture'], ['edit', 'Change a picture'], ['video', 'Video']]) { const b = el('button', studio.tab === k ? 'on' : '', t); b.onclick = () => { studio.tab = k; drawStudio(); }; tabs.appendChild(b); }
  head.appendChild(tabs);
  const back = el('button', 'ghost', 'Back to chat'); back.onclick = closeStudio; head.appendChild(back);
  root.appendChild(head);
  if (!i || !i.installed) { root.appendChild(el('p', 'dim', 'Pictures and videos are optional. To turn them on, unpack the ComfyUI portable build into the ImageGen folder in your user folder. The README has the steps.')); return; }
  const tab = studio.tab, card = el('div', 'st-card');
  if (tab !== 'image') {
    const zone = el('div', 'drop' + (studio.start ? ' has' : ''));
    const add = async (file) => { studio.start = await readAsData(file); drawStudio(); };
    if (studio.start) {
      const img = el('img'); img.src = studio.start; zone.appendChild(img);
      const x = el('button', 'chip', 'Remove'); x.onclick = (e) => { e.stopPropagation(); studio.start = null; drawStudio(); }; zone.appendChild(x);
    } else { zone.appendChild(el('b', '', 'Drop a picture here, or click to choose one')); zone.appendChild(el('span', '', tab === 'video' ? 'Optional: the video starts from this picture.' : 'PNG, JPG or WEBP.')); }
    zone.onclick = () => pickImage(add); dropTarget(zone, add); card.appendChild(zone);
  }
  const prompt = el('textarea'); prompt.rows = 3; prompt.value = studio.text; prompt.oninput = () => { studio.text = prompt.value; };
  prompt.placeholder = tab === 'edit' ? 'How should the picture look?' : tab === 'video' ? 'What happens in the video?' : 'Describe the picture…';
  card.appendChild(prompt);
  const chips = el('div', 'chips');
  for (const [name, text] of IDEAS[tab]) { const c = el('button', 'chip', name); c.onclick = () => { studio.text = prompt.value = text; prompt.focus(); }; chips.appendChild(c); }
  card.appendChild(chips);
  const row = el('div', 'row'), pick = (opts, val) => { const s = el('select'); for (const [v, t] of opts) { const o = el('option', '', t); o.value = v; s.appendChild(o); } if (val) s.value = val; row.appendChild(s); return s; };
  const size = pick([['square', 'Square'], ['wide', 'Wide'], ['tall', 'Tall']], tab === 'video' ? 'wide' : 'square');
  let model, strength, seconds;
  if (tab === 'video') seconds = pick([['2', '2 seconds'], ['3', '3 seconds'], ['5', '5 seconds']], '3');
  else model = pick(i.models.map((m) => [m, m.replace('.safetensors', '')]));
  if (tab === 'edit') strength = pick([['0.4', 'Small change'], ['0.6', 'Medium change'], ['0.8', 'Big change']], '0.6');
  const go = el('button', 'btn big', tab === 'video' ? 'Make video' : 'Generate'); go.disabled = studio.busy; row.appendChild(el('span', 'grow')); row.appendChild(go);
  card.appendChild(row);
  const note = el('div', 'dim', tab === 'video' ? (i.video ? 'A 3 second video takes a few minutes.' : 'The video model is still downloading.') : ''); card.appendChild(note);
  root.appendChild(card);
  const grid = el('div', 'gallery'); i.files.forEach((f) => media(f, false, grid)); root.appendChild(grid);
  go.onclick = async () => {
    if (S.st && S.st.active && !(await ask('A chat is using the graphics cards\n\nMaking this now can run out of graphics memory, and both can fail.\n\nStart anyway?'))) return;
    studio.busy = go.disabled = true; card.classList.add('working'); const t0 = Date.now(); const label = go.textContent, shown = (s) => { go.textContent = 'Working… ' + s + ' s'; }; let made = false; go.classList.add('prog'); shown(0);
    const timer = setInterval(() => { const s = Math.round((Date.now() - t0) / 1000); note.textContent = 'Working… ' + s + ' s. The first one also loads the model.'; shown(s); }, 1000);
    try {
      const r = await api('/api/image', { kind: tab, prompt: prompt.value, size: size.value, model: model && model.value, strength: strength && strength.value, seconds: seconds && seconds.value, image: tab === 'image' ? undefined : studio.start });
      if (!r.ok) throw new Error(r.error);
      let st = { done: false };
      while (!st.done && Date.now() - t0 < 1800000) { await new Promise((s) => setTimeout(s, 2000)); st = await api('/api/image/status?id=' + r.id); }
      if (!st.files) throw new Error(st.error || 'Timed out.');
      st.files.forEach((f) => { i.files.unshift(f); media(f, true, grid); });
      made = true; clearInterval(timer); note.textContent = 'Done in ' + Math.round((Date.now() - t0) / 1000) + ' s.';
    } catch (e) { clearInterval(timer); note.textContent = e.message; toast(e.message, 'bad'); }
    studio.busy = go.disabled = false; card.classList.remove('working'); go.classList.remove('prog');
    if (made) { go.textContent = 'Done'; if (window.pulse) window.pulse(go); setTimeout(() => { go.textContent = label; }, 1100); } else go.textContent = label;
  };
}
$('btnImages').onclick = openStudio;
for (const id of ['newChat', 'tree']) $(id).addEventListener('click', closeStudio);

// ---------- pictures in chat messages ----------
const attach = { list: [] };
function drawAttach() {
  const box = $('attachChips'); box.textContent = '';
  attach.list.forEach((a, k) => {
    const c = el('div', 'att'), img = el('img'); img.src = a.data; img.alt = a.name; c.appendChild(img);
    const x = el('button', '', '✕'); x.title = 'Remove'; x.onclick = () => { attach.list.splice(k, 1); drawAttach(); }; c.appendChild(x);
    box.appendChild(c);
  });
}
async function addAttachment(file) {
  if (attach.list.length >= 4) return toast('Four pictures at most per message.', 'bad');
  if (file.size > 8e6) return toast('That picture is over 8 MB.', 'bad');
  attach.list.push({ name: file.name || 'pasted.png', data: await readAsData(file) }); drawAttach();
}
$('btnAttach').onclick = () => pickImage(addAttachment);
$('input').addEventListener('paste', (e) => { for (const it of e.clipboardData.items) if (it.type.startsWith('image/')) { e.preventDefault(); addAttachment(it.getAsFile()); } });
dropTarget($('composer'), addAttachment);

// ---------- copy the chat / hand the work over ----------
async function toClipboard(text, done) {
  try { await navigator.clipboard.writeText(text); toast(done, 'ok'); } catch (e) { toast('Could not copy. Click inside the app and try again.', 'bad'); }
}
$('btnCopy').onclick = async () => { if (S.chatId) toClipboard(await api('/api/chat/export?chat=' + S.chatId), 'Chat copied.'); };
$('btnHandoff').onclick = async () => {
  if (!S.chatId) return;
  const r = await api('/api/chat/handoff', { id: S.chatId });
  if (!r.ok) return toast(r.error || 'Could not make the handoff.', 'bad');
  toClipboard(r.text, 'Saved ' + r.name + ' in the project folder, and copied it.');
};
