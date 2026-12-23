// VEXA Forge: a desktop-style app for running local models (Kilo + Ollama) on your projects.
//   node app/server.js            starts the server and opens the app window
//   node app/server.js --no-open  server only (tests)
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const C = require('./core');
const E = require('./engine');
const IMG = require('./images');
const T = require('./tools');
const H = require('./handoff');
const { db, save, uid, getProject, getChat } = C;

const PORT = Number(process.env.STUDIO_PORT || 4777);
const HOST = '127.0.0.1';
const URL_BASE = 'http://' + HOST + ':' + PORT;
const PUB = path.join(__dirname, 'public');
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };
const MEMORY_FILES = ['PROGRESS.md', 'QUEUE.md', 'LESSONS.md', 'DECISIONS.md', 'COMMANDS.md', 'AGENTS.md', 'CODEMAP.md', 'BIGFILES-INDEX.md', 'LAST-ERROR.txt', 'local-ai.env'];
const NO_WRITE = new Set(['CODEMAP.md', 'BIGFILES-INDEX.md', 'LAST-ERROR.txt']);
let lastClientAt = Date.now();
const pulls = {};   // model name -> { status, pct, error }

function send(res, code, body, type) {
  res.writeHead(code, { 'Content-Type': type || 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function readBody(req, cb, max) {
  let b = '';
  req.on('data', (c) => { b += c; if (b.length > (max || 1000000)) req.destroy(); });
  req.on('end', () => { try { cb(JSON.parse(b || '{}')); } catch (e) { cb({}); } });
}

// a fresh Kilo install has no config file: start one that only knows the local Ollama
function readKiloText() {
  const t = C.readText(C.KILO_CONFIG);
  if (t !== null) return t;
  const fresh = JSON.stringify({ provider: { ollama: { npm: '@ai-sdk/openai-compatible', name: 'Ollama (local)', options: { baseURL: C.OLLAMA + '/v1' }, models: {} } } }, null, 2);
  fs.mkdirSync(path.dirname(C.KILO_CONFIG), { recursive: true }); fs.writeFileSync(C.KILO_CONFIG, fresh);
  return fresh;
}

async function canSee(model) {
  try { return ((await (await fetch(C.OLLAMA + '/api/show', { method: 'POST', body: JSON.stringify({ model }), signal: AbortSignal.timeout(5000) })).json()).capabilities || []).includes('vision'); } catch (e) { return false; }
}

// ---------- project helpers ----------
const SKIP_DIRS = /^(node_modules|target|dist|build|bin|obj|\.git|\.kilo-logs|__pycache__|\.venv|venv|\.next)$/;
const fileCache = {};
async function projectFiles(proj) {
  const c = fileCache[proj.id];
  if (c && Date.now() - c.at < 30000) return c.list;
  let list = [];
  if (C.isGit(proj.path)) {
    const r = await C.git(proj.path, ['ls-files', '--cached', '--others', '--exclude-standard']);
    if (r.ok) list = r.out.split(/\r?\n/).filter(Boolean);
  }
  if (!list.length) {
    const walk = (dir, rel, depth) => {
      if (list.length > 4000 || depth > 6) return;
      let ents = []; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
      for (const e of ents) {
        if (e.isDirectory()) { if (!SKIP_DIRS.test(e.name)) walk(path.join(dir, e.name), rel + e.name + '/', depth + 1); }
        else list.push(rel + e.name);
      }
    };
    walk(proj.path, '', 0);
  }
  list = list.slice(0, 6000);
  fileCache[proj.id] = { at: Date.now(), list };
  return list;
}

async function projectInfo(proj) {
  const o = { id: proj.id, path: proj.path, exists: fs.existsSync(proj.path), git: false, branch: '', commits: [], changes: [], env: C.readEnv(proj.path), status: '', files: {} };
  for (const f of MEMORY_FILES) o.files[f] = fs.existsSync(path.join(proj.path, f));
  const pt = C.readText(path.join(proj.path, 'PROGRESS.md'));
  if (pt) { const m = pt.match(/^STATUS:\s*(.*)$/m); o.status = m ? m[1].trim() : ''; }
  if (o.exists && C.isGit(proj.path)) {
    o.git = true;
    o.branch = (await C.git(proj.path, ['branch', '--show-current'])).out.trim();
    o.commits = (await C.git(proj.path, ['log', '--oneline', '-20'])).out.split(/\r?\n/).filter(Boolean);
    o.changes = (await C.git(proj.path, ['status', '--porcelain', '-uall'])).out.split(/\r?\n/).filter(Boolean).slice(0, 300).map((l) => ({ st: l.slice(0, 2).trim() || '?', file: l.slice(3).replace(/^"|"$/g, '') }));
  }
  return o;
}

function pickFolder() {
  return new Promise((resolve) => {
    const ps = "Add-Type -AssemblyName System.Windows.Forms; $f=New-Object System.Windows.Forms.Form; $f.TopMost=$true; $f.ShowInTaskbar=$false; $f.StartPosition='CenterScreen'; $f.Size=New-Object System.Drawing.Size(1,1); $d=New-Object System.Windows.Forms.FolderBrowserDialog; $d.Description='Choose a project folder for the local AI'; $d.ShowNewFolderButton=$true; if($d.ShowDialog($f) -eq 'OK'){[Console]::Out.Write($d.SelectedPath)}";
    execFile('powershell.exe', ['-NoProfile', '-STA', '-Command', ps], { timeout: 300000, windowsHide: false }, (err, out) => resolve(err ? '' : out.trim()));
  });
}

function addProject(p) {
  p = path.resolve(String(p || '').trim().replace(/^"|"$/g, ''));
  if (!p || !fs.existsSync(p) || !fs.statSync(p).isDirectory()) return { ok: false, error: 'That folder does not exist.' };
  if (path.parse(p).root === p) return { ok: false, error: 'Pick a project folder, not a whole drive.' };
  const have = db.projects.find((x) => x.path.toLowerCase() === p.toLowerCase());
  if (have) return { ok: true, project: have, existing: true, created: [] };
  const proj = { id: uid(), path: p, name: path.basename(p), added: Date.now() };
  db.projects.push(proj);
  const created = E.ensureKit(p);
  save();
  return { ok: true, project: proj, created };
}

const pulling = (n) => pulls[n] && !['done', 'error'].includes(pulls[n].status);
async function pullModel(name) {
  pulls[name] = { status: 'starting', pct: 0 }; let last = '';
  try {
    const r = await fetch(C.OLLAMA + '/api/pull', { method: 'POST', body: JSON.stringify({ name, stream: true }), headers: { 'Content-Type': 'application/json' } });
    const reader = r.body.getReader(); const dec = new TextDecoder(); let buf = '';
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      buf += dec.decode(value, { stream: true }); let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const ln = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!ln) continue;
        try { const j = JSON.parse(ln); if (j.error) throw new Error(j.error); last = j.status || last; pulls[name] = { status: j.status || '', pct: j.total ? Math.round((j.completed || 0) * 100 / j.total) : (pulls[name].pct || 0) }; } catch (e) { if (e.message && !/JSON/.test(e.message)) throw e; }
      }
    }
    if (last !== 'success') throw new Error('The download stopped before it was complete. Start it again; it continues where it was.');
    pulls[name] = { status: 'done', pct: 100 };
  } catch (e) { pulls[name] = { status: 'error', pct: 0, error: String(e.message || e) }; }
}

async function registerModel(name, label, ctx) {
  if (!/^[\w.\-:\/]+$/.test(name)) return { ok: false, error: 'Invalid model name.' };
  const sees = await canSee(name);
  ctx = Math.max(4096, Math.min(1048576, Number(ctx) || 32768));
  return kiloEdit((cfg) => {
    cfg.provider = cfg.provider || {}; const prov = cfg.provider.ollama = cfg.provider.ollama || {}; prov.models = prov.models || {};
    const m = prov.models[name] = prov.models[name] || { name: String(label || name).slice(0, 100), reasoning: true, tool_call: true, limit: { context: ctx, output: Math.min(16384, Math.floor(ctx / 3)) } };
    if (sees) { m.attachment = true; m.modalities = { input: ['text', 'image'], output: ['text'] }; }   // without this Kilo drops pictures
  });
}

// Edits kilo.jsonc safely: parse, change, keep a rolling backup next to it, write. Comments in the file are not kept.
function kiloEdit(fn) {
  const text = readKiloText();
  let cfg; try { cfg = JSON.parse(C.stripJsonc(text)); } catch (e) { return { ok: false, error: 'Could not read kilo.jsonc safely; no change made.' }; }
  try { fn(cfg); } catch (e) { return { ok: false, error: String(e.message || e) }; }
  try { fs.writeFileSync(C.KILO_CONFIG + '.studio-backup-latest', text); fs.writeFileSync(C.KILO_CONFIG, JSON.stringify(cfg, null, 2), 'utf8'); } catch (e) { return { ok: false, error: 'Could not write kilo.jsonc: ' + e.message }; }
  return { ok: true };
}

// Makes a model usable by Kilo: Ollama variant with the chosen memory window (num_ctx), then registers it in kilo.jsonc.
async function setupModel(base, label, ctx) {
  if (!/^[\w.\-:\/]+$/.test(base)) return { ok: false, error: 'Invalid model name.' };
  ctx = Math.max(4096, Math.min(1048576, Math.round(ctx) || 32768));
  const safe = 'studio-' + base.replace(/^hf\.co\//, '').replace(/[^\w.-]+/g, '-').replace(/-+/g, '-').toLowerCase().slice(0, 48) + '-' + Math.round(ctx / 1024) + 'k';
  const post = (body) => fetch(C.OLLAMA + '/api/create', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } });
  let r = await post({ model: safe, from: base, parameters: { num_ctx: ctx }, stream: false });
  if (!r.ok) r = await post({ name: safe, modelfile: 'FROM ' + base + '\nPARAMETER num_ctx ' + ctx + '\n', stream: false });
  if (!r.ok) return { ok: false, error: 'Ollama could not create the variant: ' + (await r.text()).slice(0, 200) };
  const reg = await registerModel(safe, (label || base) + ' (' + Math.round(ctx / 1024) + 'k)', ctx);
  if (!reg.ok) return reg;
  await C.loadModels(true);
  return { ok: true, id: 'ollama/' + safe };
}

function chatToMarkdown(chat) {
  const lines = ['# ' + chat.title, ''];
  for (const e of E.log(chat.id).events) {
    if (e.t === 'user') lines.push('**You:** ' + e.text, '');
    else if (e.t === 'text') lines.push(e.text, '');
    else if (e.t === 'tool') lines.push('- `' + e.tool + '` ' + (e.summary || ''));
    else if (e.t === 'session') lines.push('', '## ' + e.text, '');
    else if (e.t === 'tests') lines.push('Tests: ' + (e.ok ? 'passed' : 'FAILED'), '');
    else if (e.t === 'checkpoint') lines.push('Checkpoint: ' + e.text, '');
  }
  return lines.join('\n');
}

// Turns a rough request into a detailed one, using the local model. The user reads and edits it before sending.
const IMPROVE = 'You rewrite a rough request for an AI coding agent into a clear, detailed task. Keep every point and the intent of the user. Add what a careful expert would not leave out: the goal, concrete requirements, edge cases, error handling, look and usability when there is an interface, and a checkable definition of done. Do not invent features the user would not want; put real guesses under "Assumptions". Do not carry out the task. Reply with the improved request only, in the language of the user, plain text with short headings and lists, under 450 words.';
async function improve(b) {
  const text = String(b.text || '').trim().slice(0, 4000);
  if (!text) return { ok: false, error: 'Write your idea first.' };
  if (E.isBusy()) return { ok: false, error: 'The model is busy with a chat. Try again when it is finished.' };
  const id = [b.model, db.settings.defaultModel].find((x) => String(x || '').startsWith('ollama/'));
  if (!id) return { ok: false, error: 'This needs a local model. Pick one in the model menu.' };
  const model = id.slice(7), proj = getProject(b.projectId);
  const files = proj ? (await projectFiles(proj)).slice(0, 150).join('\n') : '';
  const user = (files ? 'Files already in the project (for context only):\n' + files + '\n\n' : '') + 'Rough request:\n' + text;
  const r = await fetch(C.OLLAMA + '/api/chat', { method: 'POST', body: JSON.stringify({ model, stream: false, think: false, messages: [{ role: 'system', content: IMPROVE }, { role: 'user', content: user }], options: { num_predict: 1500 } }), signal: AbortSignal.timeout(240000) });
  const j = await r.json();
  if (j.error) return { ok: false, error: C.tooBig(j.error) || String(j.error).slice(0, 200) };
  const out = String((j.message || {}).content || '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  E.holdVram(model);
  return out ? { ok: true, text: out } : { ok: false, error: 'The model gave no answer. Try again.' };
}

// ---------- setup check ----------
async function health(quick) {
  const out = [], add = (name, ok, detail) => out.push({ name, ok: !!ok, detail });
  const hw = await C.hardware(); add('Graphics cards', hw.gpus.length, hw.gpus.map((g) => g.name.replace('NVIDIA GeForce ', '')).join(' + ') || 'none found');
  add('Kilo (the coding agent)', C.findKilo(), C.findKilo() ? 'found' : 'not found: set its path in Settings');
  await C.pollOllama(); add('Ollama (runs the models)', C.getOllama().up, C.getOllama().up ? 'running' : 'not running');
  const model = db.settings.defaultModel.replace(/^ollama\//, '');
  if (quick) { const n = (await C.loadModels()).filter((x) => x.installed).length; add('A model to run', n, n ? n + ' ready' : 'none yet'); return out; }
  if (!db.settings.defaultModel.startsWith('ollama/') || !C.getOllama().up) return out;
  if (E.isBusy()) { add('Default model answers', true, 'skipped: a chat is using it right now'); return out; }
  try {
    const j = await (await fetch(C.OLLAMA + '/api/generate', { method: 'POST', body: JSON.stringify({ model, prompt: 'Count from 1 to 30.', stream: false, options: { num_predict: 80 } }), signal: AbortSignal.timeout(180000) })).json();
    if (j.error) throw new Error(j.error);
    await C.pollOllama(); const lm = C.getOllama().models.find((x) => x.name === model || x.name === model + ':latest');
    add('Default model answers', true, model + ': ' + Math.round(j.eval_count / (j.eval_duration / 1e9)) + ' tokens/sec' + (lm && lm.size ? ', ' + Math.round(lm.vram * 100 / lm.size) + '% on GPU' : ''));
  } catch (e) { add('Default model answers', false, model + ': ' + (C.tooBig(e.message) || String(e.message).slice(0, 160))); }
  return out;
}

// ---------- routes ----------
function state() {
  return { now: Date.now(), settings: db.settings, projects: db.projects, chats: db.chats.map(E.chatMeta), ollama: C.getOllama(), active: E.getActive(), pulls, kilo: !!C.findKilo() };
}
async function route(req, res, url) {
  const p = url.pathname, q = url.searchParams, m = req.method;
  const proj = () => getProject(q.get('project') || '');
  const POST = (fn, max) => readBody(req, async (b) => { try { send(res, 200, await fn(b)); } catch (e) { send(res, 500, { ok: false, error: String(e.message || e) }); } }, max);

  if (m === 'GET' && p === '/api/ping') return send(res, 200, { app: 'local-ai-studio' });
  if (m === 'GET' && p === '/api/state') { lastClientAt = Date.now(); return send(res, 200, state()); }
  if (m === 'GET' && p === '/api/models') { const list = await C.loadModels(q.get('refresh') === '1'); return send(res, 200, { models: list, default: db.settings.defaultModel }); }
  if (m === 'GET' && p === '/api/ollama/installed') {
    try {
      const j = await (await fetch(C.OLLAMA + '/api/tags', { signal: AbortSignal.timeout(3000) })).json();
      return send(res, 200, { models: await Promise.all((j.models || []).map(async (x) => ({ name: x.name, size: x.size, facts: await C.getFacts(x.name) }))) });
    } catch (e) { return send(res, 200, { models: [] }); }
  }
  if (m === 'GET' && p === '/api/hardware') return send(res, 200, await C.hardware());
  if (m === 'GET' && p === '/api/image') return send(res, 200, IMG.info());
  if (m === 'GET' && p === '/api/image/status') return send(res, 200, await IMG.status(q.get('id') || ''));
  if (m === 'GET' && p === '/api/image/file') {
    const d = IMG.file(q.get('name') || ''); if (!d) return send(res, 404, { error: 'no image' });
    const type = q.get('name').endsWith('.mp4') ? 'video/mp4' : 'image/png', r = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (!r || (!r[1] && !r[2])) return send(res, 200, d, type);
    // the video player asks for byte ranges; without them it cannot seek
    const a = r[1] ? +r[1] : Math.max(0, d.length - +r[2]), b = r[1] && r[2] ? Math.min(+r[2], d.length - 1) : d.length - 1;
    if (a > b) { res.writeHead(416, { 'Content-Range': 'bytes */' + d.length }); return res.end(); }
    res.writeHead(206, { 'Content-Type': type, 'Content-Range': 'bytes ' + a + '-' + b + '/' + d.length, 'Accept-Ranges': 'bytes', 'Content-Length': b - a + 1 });
    return res.end(d.subarray(a, b + 1));
  }
  if (m === 'POST' && p === '/api/image') return POST((b) => IMG.generate(b), 12e6);
  if (m === 'GET' && p === '/api/health') return send(res, 200, { checks: await health(q.get('quick') === '1') });
  if (m === 'GET' && p === '/api/versions') return send(res, 200, await T.versions());
  if (m === 'POST' && p === '/api/ollama/start') return POST(() => T.startOllama());
  if (m === 'POST' && p === '/api/update') return POST((b) => T.update(String(b.what || '')));
  if (m === 'GET' && p === '/api/catalog') return send(res, 200, { models: require('./catalog') });
  if (m === 'GET' && p === '/api/hf/search') {
    const qs = (q.get('q') || '').trim().slice(0, 80); if (!qs) return send(res, 200, { models: [] });
    try {
      const r = await fetch('https://huggingface.co/api/models?search=' + encodeURIComponent(qs) + '&filter=gguf&sort=downloads&direction=-1&limit=25', { signal: AbortSignal.timeout(15000) });
      const j = await r.json();
      return send(res, 200, { models: (Array.isArray(j) ? j : []).map((x) => ({ id: x.id, downloads: x.downloads || 0, likes: x.likes || 0 })) });
    } catch (e) { return send(res, 200, { models: [], error: 'Could not reach huggingface.co: ' + e.message }); }
  }
  if (m === 'GET' && p === '/api/hf/files') {
    const repo = q.get('repo') || ''; if (!/^[\w.\-]+\/[\w.\-]+$/.test(repo)) return send(res, 400, { error: 'bad repo' });
    try {
      const r = await fetch('https://huggingface.co/api/models/' + repo + '/tree/main', { signal: AbortSignal.timeout(15000) });
      const j = await r.json(); const groups = {};
      for (const f of Array.isArray(j) ? j : []) {
        if (f.type !== 'file' || !/\.gguf$/i.test(f.path) || /mmproj/i.test(f.path)) continue;
        const qm = f.path.match(/((?:i1-)?(?:IQ\d_[A-Z]+|Q\d_K_[A-Z]+|Q\d_K|Q\d_\d|Q\d_[A-Z]+|BF16|F16|F32))(?=[.\-]|$)/i);
        const quant = qm ? qm[1] : f.path.replace(/\.gguf$/i, '');
        const key = quant.toLowerCase(); const size = (f.lfs && f.lfs.size) || f.size || 0;
        if (size < 200e6 && !/-of-/.test(f.path)) continue;   // skip tiny helper files (imatrix etc.)
        if (!groups[key]) groups[key] = { quant, size: 0, parts: 0 };
        groups[key].size += size; groups[key].parts++;
      }
      return send(res, 200, { files: Object.values(groups).sort((a, b) => a.size - b.size) });
    } catch (e) { return send(res, 200, { files: [], error: 'Could not reach huggingface.co: ' + e.message }); }
  }
  if (m === 'GET' && p === '/events') {
    const id = q.get('chat') || ''; if (!getChat(id)) return send(res, 404, { error: 'no chat' });
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive' });
    res.write('retry: 2000\n\n');
    E.subscribe(id, res, Number(q.get('since') || 0));
    const ka = setInterval(() => res.write(': ping\n\n'), 20000);
    req.on('close', () => clearInterval(ka));
    return;
  }
  if (m === 'GET' && p === '/api/project/info') { const pr = proj(); return pr ? send(res, 200, await projectInfo(pr)) : send(res, 404, { error: 'no project' }); }
  if (m === 'GET' && p === '/api/project/files') { const pr = proj(); return pr ? send(res, 200, { files: await projectFiles(pr) }) : send(res, 404, { error: 'no project' }); }
  if (m === 'GET' && p === '/api/project/file') {
    const pr = proj(), name = q.get('name') || '';
    if (!pr || !MEMORY_FILES.includes(name)) return send(res, 404, { error: 'not allowed' });
    const t = C.readText(path.join(pr.path, name)); return send(res, 200, t === null ? '' : t, 'text/plain; charset=utf-8');
  }
  if (m === 'GET' && p === '/api/project/diff') {
    const pr = proj(), file = q.get('file') || '';
    if (!pr || !C.isGit(pr.path)) return send(res, 404, { error: 'not a git project' });
    const st = (await C.git(pr.path, ['status', '--porcelain', '-uall'])).out.split(/\r?\n/).filter(Boolean).map((l) => l.slice(3).replace(/^"|"$/g, ''));
    if (!st.includes(file)) return send(res, 404, { error: 'unknown file' });
    let r = await C.git(pr.path, ['diff', 'HEAD', '--', file]);
    if (!r.out) { const t = C.readText(path.join(pr.path, file), 60000); r = { out: t === null ? '' : '(new file)\n' + t }; }
    return send(res, 200, r.out.slice(0, 120000), 'text/plain; charset=utf-8');
  }
  if (m === 'GET' && p === '/api/chat/export') { const c = getChat(q.get('chat') || ''); return c ? send(res, 200, chatToMarkdown(c), 'text/markdown; charset=utf-8') : send(res, 404, { error: 'no chat' }); }

  if (m === 'POST' && p === '/api/pick-folder') return POST(async () => { const f = await pickFolder(); return f ? addProject(f) : { ok: false, cancelled: true }; });
  if (m === 'POST' && p === '/api/project/add') return POST((b) => addProject(b.path));
  if (m === 'POST' && p === '/api/project/remove') return POST((b) => {
    const pr = getProject(b.id); if (!pr) return { ok: false };
    for (const c of db.chats.filter((x) => x.projectId === pr.id)) E.deleteChat(c.id);
    db.projects = db.projects.filter((x) => x.id !== pr.id); save(); return { ok: true };
  });
  if (m === 'POST' && p === '/api/project/setup') return POST((b) => { const pr = getProject(b.id); return pr ? { ok: true, created: E.ensureKit(pr.path) } : { ok: false }; });
  if (m === 'POST' && p === '/api/project/env') return POST((b) => { const pr = getProject(b.id); if (!pr) return { ok: false }; E.ensureKit(pr.path); C.updateEnv(pr.path, b.env || {}); return { ok: true }; });
  if (m === 'POST' && p === '/api/project/file') return POST((b) => {
    const pr = getProject(b.id); if (!pr || !MEMORY_FILES.includes(b.name) || NO_WRITE.has(b.name)) return { ok: false, error: 'not allowed' };
    fs.writeFileSync(path.join(pr.path, b.name), String(b.text || ''), 'utf8'); return { ok: true };
  });
  if (m === 'POST' && p === '/api/project/open') return POST((b) => {
    const pr = getProject(b.id); if (!pr || !fs.existsSync(pr.path)) return { ok: false };
    if (b.target === 'vscode') { if (/[&|<>^"%]/.test(pr.path)) return { ok: false, error: 'Odd characters in the path.' }; spawn('cmd.exe', ['/c', 'code', pr.path], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); }
    else spawn('explorer.exe', [pr.path], { detached: true, stdio: 'ignore' }).unref();
    return { ok: true };
  });
  if (m === 'POST' && p === '/api/chat/new') return POST((b) => { const c = E.newChat(b.projectId, b.title); return c ? { ok: true, chat: E.chatMeta(c) } : { ok: false, error: 'Project not found.' }; });
  if (m === 'POST' && p === '/api/chat/rename') return POST((b) => { const c = getChat(b.id); if (!c) return { ok: false }; c.title = String(b.title || '').trim().slice(0, 80) || c.title; save(); return { ok: true }; });
  if (m === 'POST' && p === '/api/chat/delete') return POST((b) => E.deleteChat(b.id));
  if (m === 'POST' && p === '/api/improve') return POST(improve);
  if (m === 'POST' && p === '/api/chat/send') return POST((b) => E.send(b.chatId, b), 45e6);
  if (m === 'POST' && p === '/api/chat/handoff') return POST((b) => { const c = getChat(b.id), pr = c && getProject(c.projectId); return pr ? H.write(c, pr) : { ok: false, error: 'Chat not found.' }; });
  if (m === 'POST' && p === '/api/chat/stop') return POST((b) => E.stop(b.chatId, !!b.after));
  // ---- API providers: any OpenAI-compatible endpoint (cloud services, FreeLLMAPI, other gateways, LM Studio, vLLM...) ----
  if (m === 'GET' && p === '/api/providers') return send(res, 200, { providers: db.providers.map((x) => ({ id: x.id, name: x.name, baseURL: x.baseURL, hasKey: !!x.apiKey, models: Object.keys((((C.readKiloConfig() || {}).provider || {})[x.id] || {}).models || {}).length })) });
  if (m === 'GET' && p === '/api/providers/models') {
    const pr = db.providers.find((x) => x.id === q.get('id')); if (!pr) return send(res, 404, { error: 'no provider' });
    try {
      const r = await fetch(pr.baseURL + '/models', { headers: pr.apiKey ? { Authorization: 'Bearer ' + pr.apiKey } : {}, signal: AbortSignal.timeout(20000) });
      if (!r.ok) return send(res, 200, { models: [], error: 'The provider answered ' + r.status + ' ' + (await r.text()).slice(0, 160) });
      const j = await r.json(); const arr = Array.isArray(j) ? j : (j.data || []);
      return send(res, 200, { models: arr.slice(0, 800).map((x) => ({ id: String(x.id || x.name || ''), ctx: Number(x.context_length || x.context_window || x.max_context_length || 0) || 0 })).filter((x) => x.id) });
    } catch (e) { return send(res, 200, { models: [], error: 'Could not reach ' + pr.baseURL + ': ' + e.message }); }
  }
  if (m === 'POST' && p === '/api/providers/add') return POST(async (b) => {
    const name = String(b.name || '').trim().slice(0, 40), url = String(b.baseURL || '').trim().replace(/\/+$/, '');
    if (!name) return { ok: false, error: 'Give it a name.' };
    if (!/^https?:\/\/[^\s]+$/i.test(url)) return { ok: false, error: 'The address must start with http:// or https://, for example http://localhost:3001/v1' };
    let id = (name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 20) || 'provider'); if (id === 'ollama' || db.providers.some((x) => x.id === id)) id += '-' + uid().slice(0, 4);
    const pr = { id, name, baseURL: url, apiKey: String(b.apiKey || '').trim().slice(0, 500) };
    const r = kiloEdit((cfg) => { cfg.provider = cfg.provider || {}; cfg.provider[id] = { npm: '@ai-sdk/openai-compatible', name, options: { baseURL: url, apiKey: pr.apiKey ? '{env:' + C.keyEnvName(id) + '}' : 'not-needed' }, models: {} }; });
    if (!r.ok) return r;
    db.providers.push(pr); save(); await C.loadModels(true); return { ok: true, id };
  });
  if (m === 'POST' && p === '/api/providers/remove') return POST(async (b) => {
    const pr = db.providers.find((x) => x.id === b.id); if (!pr) return { ok: false, error: 'Not found.' };
    if (db.chats.some((c) => c.model.startsWith(pr.id + '/') && (c.status === 'running' || c.status === 'waiting'))) return { ok: false, error: 'A running chat uses this provider.' };
    const r = kiloEdit((cfg) => { if (cfg.provider) delete cfg.provider[pr.id]; }); if (!r.ok) return r;
    if (db.settings.defaultModel.startsWith(pr.id + '/')) db.settings.defaultModel = C.DEFAULT_MODEL;
    db.providers = db.providers.filter((x) => x.id !== pr.id); save(); await C.loadModels(true); return { ok: true };
  });
  if (m === 'POST' && p === '/api/providers/addmodel') return POST(async (b) => {
    const pr = db.providers.find((x) => x.id === b.id); const model = String(b.model || ''); if (!pr || !/^[\w.\-:\/@+]+$/.test(model)) return { ok: false, error: 'Invalid model.' };
    const ctx = Math.max(4096, Math.min(2000000, Math.round(Number(b.ctx)) || 32768));
    const r = kiloEdit((cfg) => { const prov = (cfg.provider || {})[pr.id]; if (!prov) throw new Error('Provider block missing in kilo.jsonc'); prov.models = prov.models || {}; prov.models[model] = { name: String(b.label || model).slice(0, 80), reasoning: false, tool_call: true, limit: { context: ctx, output: Math.min(16384, Math.floor(ctx / 3)) } }; });
    if (!r.ok) return r; await C.loadModels(true); return { ok: true, id: pr.id + '/' + model };
  });
  if (m === 'POST' && p === '/api/providers/removemodel') return POST(async (b) => {
    const pr = db.providers.find((x) => x.id === b.id); if (!pr) return { ok: false, error: 'Not found.' };
    if (db.chats.some((c) => c.model === pr.id + '/' + b.model && (c.status === 'running' || c.status === 'waiting'))) return { ok: false, error: 'A running chat uses this model.' };
    const r = kiloEdit((cfg) => { const prov = (cfg.provider || {})[pr.id]; if (prov && prov.models) delete prov.models[b.model]; }); if (!r.ok) return r;
    await C.loadModels(true); return { ok: true };
  });
  if (m === 'POST' && p === '/api/chat/undo') return POST((b) => E.undoRun(b.chatId));
  if (m === 'POST' && p === '/api/gpu/free') return POST(async () => {
    const stopped = E.stopAll();
    await new Promise((r) => setTimeout(r, 1500));
    await C.pollOllama();
    for (const x of C.getOllama().models) await fetch(C.OLLAMA + '/api/generate', { method: 'POST', body: JSON.stringify({ model: x.name, keep_alive: 0 }), headers: { 'Content-Type': 'application/json' } }).catch(() => {});
    await IMG.free();
    await C.pollOllama();
    return { ok: true, stopped };
  });
  if (m === 'POST' && p === '/api/ollama/bench') return POST(async (b) => {
    const name = String(b.name || ''); if (!/^[\w.\-:\/]+$/.test(name)) return { ok: false, error: 'Invalid model name.' };
    if (E.isBusy()) return { ok: false, error: 'A chat is running. The speed test would disturb it; try again when it is idle.' };
    const r = await fetch(C.OLLAMA + '/api/generate', { method: 'POST', body: JSON.stringify({ model: name, prompt: 'Count from 1 to 60, separated by commas.', stream: false, options: { num_predict: 120, temperature: 0 } }), headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(300000) });
    const j = await r.json(); if (j.error) return { ok: false, error: C.tooBig(j.error) || String(j.error).slice(0, 200) };
    await C.pollOllama();
    const lm = C.getOllama().models.find((x) => x.name === name || x.name === name + ':latest');
    // Ollama can say 100% on GPU while a card is so full that Windows quietly moves part of the model to slow normal memory
    const full = (await C.hardware()).gpus.some((g) => g.usedMB / g.totalMB > 0.96);
    // reading pictures needs extra graphics memory: a window that is fine for text can still stall on the first picture
    let picture = '';
    if (await canSee(name)) {
      const t0 = Date.now(), images = [fs.readFileSync(path.join(PUB, 'icon.png')).toString('base64')];
      picture = await fetch(C.OLLAMA + '/api/chat', { method: 'POST', body: JSON.stringify({ model: name, stream: false, think: false, options: { num_predict: 20 }, messages: [{ role: 'user', content: 'What is this?', images }] }), signal: AbortSignal.timeout(30000) })
        .then(async (x) => (await x.json()).error ? 'fail' : Date.now() - t0 > 12000 ? 'slow' : 'ok').catch(() => 'fail');
      if (picture === 'fail') fetch(C.OLLAMA + '/api/generate', { method: 'POST', body: JSON.stringify({ model: name, keep_alive: 0 }) }).catch(() => {});
    }
    return { ok: true, full, picture, tps: j.eval_count && j.eval_duration ? j.eval_count / (j.eval_duration / 1e9) : 0, gpuPct: lm && lm.size ? Math.round(lm.vram * 100 / lm.size) : null, loadSec: (j.load_duration || 0) / 1e9 };
  });
  if (m === 'POST' && p === '/api/chat/sendnow') return POST((b) => E.sendNow(b.chatId, b.msgId));
  if (m === 'POST' && p === '/api/chat/unqueue') return POST((b) => E.removeQueued(b.chatId, b.msgId));
  if (m === 'POST' && p === '/api/settings') return POST((b) => {
    const s = db.settings, i = b.settings || {};
    if (typeof i.defaultModel === 'string' && /^[\w.\-]+\/[\w.\-:\/]+$/.test(i.defaultModel)) s.defaultModel = i.defaultModel;
    if (i.vramMinutes !== undefined) { s.vramMinutes = Math.max(-1, Math.min(1440, Math.round(Number(i.vramMinutes)) || 0)); if (!E.isBusy()) E.holdVram(); }
    if (i.maxSessions !== undefined) s.maxSessions = Math.max(0, Math.min(100000, Number(i.maxSessions) || 0));
    for (const k of ['autoCommit', 'notify', 'sound', 'autoResume', 'liveStream']) if (typeof i[k] === 'boolean') s[k] = i[k];
    if (typeof i.startWithWindows === 'boolean') { s.startWithWindows = i.startWithWindows; setStartup(i.startWithWindows); }
    if (['auto', 'light', 'dark'].includes(i.theme)) s.theme = i.theme;
    if (typeof i.kiloPath === 'string') s.kiloPath = i.kiloPath.trim().slice(0, 400);
    save(); return { ok: true };
  });
  // loads a model into graphics memory now, so the first answer is not slow; it stays for the "keep in memory" time from Settings
  if (m === 'POST' && p === '/api/ollama/load') return POST(async (b) => {
    const name = String(b.name || '').replace(/^ollama\//, ''); if (!/^[\w.\-:\/]+$/.test(name)) return { ok: false, error: 'Invalid model name.' };
    if (E.isBusy()) return { ok: false, error: 'A chat is running. Load a model when it is finished.' };
    const mins = db.settings.vramMinutes;
    const r = await fetch(C.OLLAMA + '/api/generate', { method: 'POST', body: JSON.stringify({ model: name, keep_alive: mins < 0 ? -1 : Math.max(mins, 1) * 60 }), signal: AbortSignal.timeout(300000) });
    const j = await r.json(); if (j.error) return { ok: false, error: C.tooBig(j.error) || String(j.error).slice(0, 200) };
    await C.pollOllama(); return { ok: true };
  });
  if (m === 'POST' && p === '/api/ollama/unload') return POST(async (b) => {
    if (!/^[\w.\-:\/]+$/.test(b.name || '')) return { ok: false };
    await fetch(C.OLLAMA + '/api/generate', { method: 'POST', body: JSON.stringify({ model: b.name, keep_alive: 0 }), headers: { 'Content-Type': 'application/json' } });
    await C.pollOllama(); return { ok: true };
  });
  if (m === 'POST' && p === '/api/ollama/pull') return POST((b) => {
    if (!/^[\w.\-:\/]+$/.test(b.name || '')) return { ok: false, error: 'Invalid model name.' };
    if (pulling(b.name)) return { ok: false, error: 'Already downloading.' };
    pullModel(b.name); return { ok: true };
  });
  if (m === 'POST' && p === '/api/models/register') return POST((b) => registerModel(String(b.name || ''), b.label, b.ctx));
  if (m === 'POST' && p === '/api/models/setup') return POST((b) => setupModel(String(b.name || ''), b.label, Number(b.ctx)));
  if (m === 'POST' && p === '/api/ollama/delete') return POST(async (b) => {
    const name = String(b.name || ''); if (!/^[\w.\-:\/]+$/.test(name)) return { ok: false, error: 'Invalid model name.' };
    if (C.getOllama().models.some((x) => x.name === name || x.name === name + ':latest')) return { ok: false, error: 'Unload the model first.' };
    if (('ollama/' + name) === db.settings.defaultModel) return { ok: false, error: 'This is your default model. Pick another default first.' };
    if (db.chats.some((c) => c.model === 'ollama/' + name && (c.status === 'running' || c.status === 'waiting'))) return { ok: false, error: 'A running chat uses this model.' };
    const r = await fetch(C.OLLAMA + '/api/delete', { method: 'DELETE', body: JSON.stringify({ model: name }), headers: { 'Content-Type': 'application/json' } });
    if (!r.ok) return { ok: false, error: 'Ollama refused: ' + (await r.text()).slice(0, 200) };
    await C.loadModels(true); return { ok: true };
  });
  send(res, 404, { error: 'not found' });
}

const server = http.createServer((req, res) => {
  const host = (req.headers.host || '').toLowerCase();
  if (host !== HOST + ':' + PORT && host !== 'localhost:' + PORT) return send(res, 403, { error: 'forbidden host' });
  const origin = req.headers.origin;
  if (req.method === 'POST' && origin && origin !== 'http://' + host) return send(res, 403, { error: 'forbidden origin' });
  if (req.method === 'POST' && !/application\/json/.test(req.headers['content-type'] || '')) return send(res, 415, { error: 'json only' });
  const url = new URL(req.url, 'http://' + host);
  if (req.method === 'GET' && !url.pathname.startsWith('/api/') && url.pathname !== '/events') {
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const f = path.resolve(PUB, rel);
    if (!f.startsWith(PUB + path.sep)) return send(res, 403, 'no', 'text/plain');
    return fs.readFile(f, (e, d) => e ? send(res, 404, 'not found', 'text/plain') : send(res, 200, d, MIME[path.extname(f)] || 'application/octet-stream'));
  }
  route(req, res, url).catch((e) => { if (!res.headersSent) send(res, 500, { error: String(e.message || e) }); });
});

// "Start with Windows": a hidden background start (no window) so runs cut off by a restart continue on their own
function setStartup(on) {
  try {
    const dir = path.join(process.env.APPDATA || '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup'), f = path.join(dir, 'VEXA Forge (background).vbs');
    const old = path.join(dir, 'Local AI Studio (background).vbs'); if (fs.existsSync(old)) fs.unlinkSync(old);
    if (on) fs.writeFileSync(f, 'Set sh = CreateObject("WScript.Shell")\r\nsh.Run """' + process.execPath + '"" ""' + path.join(C.APP, 'app', 'server.js') + '"" --no-open", 0, False\r\n', 'ascii');
    else if (fs.existsSync(f)) fs.unlinkSync(f);
  } catch (e) { console.log('startup setting failed: ' + e.message); }
}

function openWindow() {
  const cands = [
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    path.join(process.env.LOCALAPPDATA || '', 'Google', 'Chrome', 'Application', 'chrome.exe')
  ];
  const exe = cands.find((c) => fs.existsSync(c));
  if (!exe) { spawn('cmd.exe', ['/c', 'start', '', URL_BASE], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); return; }
  spawn(exe, ['--app=' + URL_BASE, '--user-data-dir=' + path.join(C.DATA, 'window'), '--no-first-run', '--no-default-browser-check', '--window-size=1440,900'], { detached: true, stdio: 'ignore' }).unref();
}
const wantOpen = !process.argv.includes('--no-open');
const noWindow = process.argv.includes('--no-window');   // started by the desktop app, which shows its own window

server.on('error', async (e) => {
  if (e.code === 'EADDRINUSE') {
    try { const j = await (await fetch(URL_BASE + '/api/ping', { signal: AbortSignal.timeout(2000) })).json(); if (j.app === 'local-ai-studio') { if (wantOpen && !noWindow) openWindow(); return process.exit(0); } } catch (x) { /* not ours */ }
    console.log('Port ' + PORT + ' is used by another program. Set STUDIO_PORT to another number.');
  } else console.log('Server error: ' + e.message);
  process.exit(1);
});
server.listen(PORT, HOST, () => {
  console.log('VEXA Forge running at ' + URL_BASE);
  C.loadModels(true);
  if (wantOpen && !noWindow) openWindow();
  if (db.settings.autoResume) setTimeout(() => { const n = E.resumeInterrupted(); if (n) console.log('Resuming ' + n + ' run(s) that were cut off.'); }, 4000);
});

// close by itself when the window is gone and nothing is running or downloading
setInterval(() => { if (wantOpen && Date.now() - lastClientAt > 120000 && !E.isBusy() && !Object.keys(pulls).some(pulling)) { C.flush(); process.exit(0); } }, 15000);
function shutdown() { E.shutdownAll(); C.flush(); setTimeout(() => process.exit(0), 600); }
process.on('SIGINT', shutdown); process.on('SIGTERM', shutdown);
