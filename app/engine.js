// The engine: runs Kilo for a chat, session after session, until the work is truly done. One run at a time (one GPU).
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFile } = require('child_process');
const C = require('./core');
const { db, save, uid, getProject, getChat, trim, ANSI } = C;

const BASE = 'Read AGENTS.md, PROGRESS.md and LESSONS.md in this folder and follow them exactly. If PROGRESS.md says STATUS: NOT INITIALIZED, do the onboarding first. Then continue from the NEXT section of PROGRESS.md and keep working through NEXT until it is empty or you are blocked. Update PROGRESS.md after every finished step and before you stop. When NEXT is empty and the definition of done is met, change the STATUS line to: STATUS: ALL DONE.';
const QUEUE_PROMPT = 'Read AGENTS.md, PROGRESS.md and LESSONS.md. Open QUEUE.md. Do ONLY the first line that starts with "- [ ]": make the real change it describes with the edit tool. Do not tick the line yourself; a script checks your work. If the file LAST-ERROR.txt exists, read it first: it is the error from your previous try, fix exactly that. Then stop.';
const KIT_FILES = ['AGENTS.md', 'PROGRESS.md', 'LESSONS.md', 'COMMANDS.md', 'CODEMAP.md', 'DECISIONS.md', 'QUEUE.md', 'local-ai.env'];
const IDLE_KILL_MS = 20 * 60 * 1000;   // a session with no output at all for 20 minutes is treated as hung

// ---------- per-chat event log ----------
const logs = new Map();       // chatId -> { events, seq }
const subs = new Map();       // chatId -> Set(res)
const live = new Map();       // chatId -> live run info
const waiting = [];           // chat ids waiting for the GPU
let active = null;

function chatFile(id) { return path.join(C.DATA, 'chats', id + '.jsonl'); }
function log(id) {
  let l = logs.get(id);
  if (l) return l;
  l = { events: [], seq: 0 };
  try {
    const lines = fs.readFileSync(chatFile(id), 'utf8').split('\n').filter(Boolean).slice(-4000);
    for (const ln of lines) { try { const e = JSON.parse(ln); l.events.push(e); l.seq = Math.max(l.seq, e.id || 0); } catch (e) { /* skip bad line */ } }
  } catch (e) { /* new chat */ }
  logs.set(id, l);
  return l;
}
function emit(chat, ev) {
  const l = log(chat.id);
  ev.id = ++l.seq; ev.ts = Date.now();
  l.events.push(ev);
  if (l.events.length > 5000) l.events.splice(0, l.events.length - 5000);
  if (getChat(chat.id)) try { fs.appendFileSync(chatFile(chat.id), JSON.stringify(ev) + '\n'); } catch (e) { /* disk problem: keep going */ }
  const L = live.get(chat.id); if (L) L.lastEventAt = ev.ts;
  const data = 'data: ' + JSON.stringify(ev) + '\n\n';
  for (const res of subs.get(chat.id) || []) res.write(data);
  return ev;
}
const sys = (chat, text, kind) => emit(chat, { t: 'script', text, kind: kind || '' });
function history(id, since) { return log(id).events.filter((e) => e.id > (since || 0)); }
function subscribe(id, res, since) {
  if (!subs.has(id)) subs.set(id, new Set());
  subs.get(id).add(res);
  for (const e of history(id, since)) res.write('data: ' + JSON.stringify(e) + '\n\n');
  res.on('close', () => subs.get(id) && subs.get(id).delete(res));
}

// ---------- project files / git ----------
function ensureKit(root) {
  const created = [];
  for (const f of KIT_FILES) {
    const src = path.join(C.APP, 'kit', f), dest = path.join(root, f);
    if (!fs.existsSync(src)) continue;
    if (!fs.existsSync(dest)) { fs.copyFileSync(src, dest); created.push(f); }
    else if (f === 'AGENTS.md') {
      const cur = C.readText(dest) || '';
      if (!/Rules for the local AI/.test(cur)) { fs.appendFileSync(dest, '\r\n\r\n---\r\n' + C.readText(src), 'utf8'); created.push('AGENTS.md (rules added at the end)'); }
    }
  }
  return created;
}

async function initCheckpoints(chat, root, env) {
  if (env.AUTO_COMMIT === '0' || !db.settings.autoCommit) return false;
  if (!C.isGit(root)) { sys(chat, 'Checkpoints: not a git repo, skipping.'); return false; }
  const ex = (await C.git(root, ['rev-parse', '--git-path', 'info/exclude'])).out.trim();
  if (ex) {
    const f = path.isAbsolute(ex) ? ex : path.join(root, ex);
    const have = (C.readText(f) || '').split(/\r?\n/);
    for (const p of ['LAST-ERROR.txt', '.kilo-logs/']) if (!have.includes(p)) { try { fs.appendFileSync(f, (have.length && have[have.length - 1] !== '' ? '\n' : '') + p + '\n'); } catch (e) { /* ignore */ } }
  }
  const br = (await C.git(root, ['branch', '--show-current'])).out.trim();
  if (!br || /^(main|master|trunk|develop)$/.test(br)) {
    const name = 'local-ai/' + new Date().toISOString().slice(0, 10).replace(/-/g, '');
    let r = await C.git(root, ['switch', '-c', name]);
    if (!r.ok) r = await C.git(root, ['switch', name]);
    if (!r.ok) { sys(chat, 'Checkpoints: could not switch to a work branch (' + trim(r.err, 160) + '). Checkpoints off for this run.', 'warn'); return false; }
    sys(chat, 'Checkpoints: working on branch ' + name + ' (never pushed).');
  } else sys(chat, 'Checkpoints: committing on branch ' + br + ' (never pushed).');
  return true;
}
async function gitCommit(root, msg) {
  let r = await C.git(root, ['commit', '-q', '-m', msg]);
  if (!r.ok && /identity|tell me who you are|user\.(name|email)/i.test(r.err)) r = await C.git(root, ['-c', 'user.name=VEXA Forge', '-c', 'user.email=studio@localhost', 'commit', '-q', '-m', msg]);
  return r;
}
// Restore point: remember the commit the project was at when the run began (your own uncommitted work is saved first),
// so "Undo this run" can put everything back exactly.
async function markBase(chat, root, ckpt) {
  chat.lastRun = null;
  if (!ckpt) return;
  if ((await C.git(root, ['status', '--porcelain'])).out.trim()) {
    await C.git(root, ['add', '-A']);
    const r = await gitCommit(root, 'checkpoint: before run (your changes so far)');
    if (r.ok) sys(chat, 'Saved your uncommitted changes as a checkpoint, so this run can be undone.');
  }
  const h = (await C.git(root, ['rev-parse', 'HEAD'])).out.trim();
  if (h) chat.lastRun = { base: h, branch: (await C.git(root, ['branch', '--show-current'])).out.trim(), at: Date.now() };
  save();
}
async function undoRun(chatId) {
  const chat = getChat(chatId); if (!chat) return { ok: false, error: 'Chat not found.' };
  if (chat.status === 'running' || chat.status === 'waiting') return { ok: false, error: 'Stop the run first.' };
  const proj = getProject(chat.projectId), lr = chat.lastRun;
  if (!proj || !lr || !lr.base) return { ok: false, error: 'There is no restore point for this chat.' };
  const br = (await C.git(proj.path, ['branch', '--show-current'])).out.trim();
  if (br !== lr.branch) return { ok: false, error: 'The project is on a different branch now (' + br + '). Switch back to ' + lr.branch + ' first.' };
  // edits made after the run would be lost too, so everything is kept on a side branch first
  const keep = 'vexa-undone/' + new Date().toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
  await C.git(proj.path, ['add', '-A']);
  if ((await C.git(proj.path, ['diff', '--cached', '--quiet'])).code !== 0) { const c = await gitCommit(proj.path, 'before undo'); if (!c.ok) return { ok: false, error: 'Could not save the current files first, so nothing was undone: ' + trim(c.err || c.out, 160) }; }
  const b = await C.git(proj.path, ['branch', keep]); if (!b.ok) return { ok: false, error: trim(b.err, 200) };
  const r = await C.git(proj.path, ['reset', '--hard', lr.base]);
  if (!r.ok) return { ok: false, error: trim(r.err, 200) };
  chat.lastRun = null; save();
  emit(chat, { t: 'script', text: 'Undone: the project is back to how it was before this run. What was there is kept on the git branch ' + keep + '.', kind: 'ok' });
  return { ok: true };
}
async function saveCheckpoint(chat, root, label, testState) {
  await C.git(root, ['add', '-A']);
  if ((await C.git(root, ['diff', '--cached', '--quiet'])).code === 0) { sys(chat, 'Checkpoint: nothing changed, no commit.'); return; }
  const msg = (testState === 'failing' ? 'WIP (tests failing)' : 'checkpoint') + ': ' + label + ' [tests ' + testState + ']';
  const r = await gitCommit(root, msg);
  if (r.ok) emit(chat, { t: 'checkpoint', text: msg }); else sys(chat, 'Checkpoint commit failed: ' + trim((r.err || r.out).trim(), 200) + ' Continuing.', 'warn');
}
function runCodemap(root) {
  return new Promise((resolve) => {
    const script = path.join(C.APP, 'tools', 'make-codemap.ps1');
    if (!fs.existsSync(script)) return resolve();
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Root', root], { timeout: 120000, windowsHide: true }, () => resolve());
  });
}
function runTests(chat, root, env, L) {
  return new Promise((resolve) => {
    if (!env.TEST_COMMAND) return resolve({ ran: false, ok: true, out: [] });
    let dir = root;
    if (env.TEST_DIR) { const d = path.resolve(root, env.TEST_DIR); if (d.startsWith(path.resolve(root)) && fs.existsSync(d)) dir = d; }
    sys(chat, 'Running tests: ' + env.TEST_COMMAND);
    let out = '';
    const p = spawn('powershell.exe', ['-NoProfile', '-Command', env.TEST_COMMAND], { cwd: dir, env: Object.assign({}, process.env, env), windowsHide: true });
    L.proc = p;
    const add = (b) => { out += b.toString('utf8'); if (out.length > 300000) out = out.slice(-200000); };
    p.stdout.on('data', add); p.stderr.on('data', add);
    const timer = setTimeout(() => killTree(p), 30 * 60 * 1000);
    p.on('error', (e) => { clearTimeout(timer); L.proc = null; resolve({ ran: true, ok: false, out: ['Could not run the test command: ' + e.message] }); });
    p.on('exit', (code) => { clearTimeout(timer); L.proc = null; const lines = out.replace(ANSI, '').split(/\r?\n/).filter(Boolean); resolve({ ran: true, ok: code === 0, out: lines }); });
  });
}
const errorLines = (out) => out.filter((l) => /error|FAIL|panicked|-->|Exception/.test(l)).slice(0, 25);
function killTree(p) { if (p && p.pid) execFile('taskkill', ['/PID', String(p.pid), '/T', '/F'], () => {}); }

const progressPath = (root) => path.join(root, 'PROGRESS.md');
const progressText = (root) => C.readText(progressPath(root)) || '';
const progressHash = (root) => crypto.createHash('md5').update(progressText(root)).digest('hex');
const isDone = (root) => /^STATUS:\s*ALL DONE/m.test(progressText(root));
function setStatus(root, line) {
  const t = progressText(root);
  if (/^STATUS:.*$/m.test(t)) fs.writeFileSync(progressPath(root), t.replace(/^STATUS:.*$/m, line), 'utf8');
}

// ---------- running Kilo ----------
function toolEvent(p, root) {
  const s = p.state || {}, i = s.input || {};
  const rel = (f) => { if (!f || !root) return f || ''; const r = path.relative(root, f); return r && !r.startsWith('..') && !path.isAbsolute(r) ? r : f; };
  let summary = rel(i.filePath) || i.command || rel(i.pattern) || rel(i.path) || i.url || i.query || '';
  const ev = { t: 'tool', tool: p.tool || 'tool', status: s.status || '', error: s.status === 'error', output: trim(String(s.output || s.error || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&'), 1500) };
  if (i.oldString !== undefined && i.newString !== undefined) {
    summary += '  (replace ' + String(i.oldString).length + ' chars with ' + String(i.newString).length + ')';
    ev.diff = { old: trim(i.oldString, 2500), new: trim(i.newString, 2500) };
  } else if (i.content !== undefined) { summary += '  (' + String(i.content).length + ' chars)'; ev.diff = { old: '', new: trim(i.content, 2500) }; }
  ev.summary = trim(summary, 300);
  return ev;
}
const JUNK = /^(At line:|\+\s|\s*\+ |CategoryInfo|FullyQualifiedErrorId|\s*$)|NativeCommandError|RemoteException/;
const RX_FULL = /ompaction exhausted|context.{0,20}(full|exceed)|maximum context/i;
const RX_LIMIT = /output limit/i;

// ---- live word-by-word view: Kilo's own event stream (run with --port) is forwarded to open windows, never saved ----
const net = require('net');
function freePort() { return new Promise((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', () => res(4960 + Math.floor(Math.random() * 40))); }); }
function liveEmit(chat, o) { const data = 'data: ' + JSON.stringify(Object.assign({ t: 'live' }, o)) + '\n\n'; for (const res of subs.get(chat.id) || []) res.write(data); }
function startLive(chat, port) {
  const ac = new AbortController(); const types = {};
  (async () => {
    for (let attempt = 0; attempt < 40 && !ac.signal.aborted; attempt++) {
      try {
        const r = await fetch('http://127.0.0.1:' + port + '/global/event', { signal: ac.signal });
        const dec = new TextDecoder(); let buf = '';
        for await (const chunk of r.body) {
          buf += dec.decode(chunk, { stream: true }); let i;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const block = buf.slice(0, i); buf = buf.slice(i + 2);
            const line = block.split('\n').find((x) => x.startsWith('data:')); if (!line) continue;
            let ev; try { ev = JSON.parse(line.slice(5)); } catch (e) { continue; }
            if (ev.payload) ev = ev.payload;
            const pr = ev.properties || {};
            if (ev.type === 'message.part.updated' && pr.part && (pr.part.type === 'text' || pr.part.type === 'reasoning')) types[pr.part.id] = pr.part.type;
            else if (ev.type === 'message.part.delta' && pr.field === 'text' && pr.delta && types[pr.partID]) liveEmit(chat, { kind: types[pr.partID], pid: pr.partID, delta: pr.delta });
          }
        }
        return;
      } catch (e) { if (ac.signal.aborted) return; await new Promise((r) => setTimeout(r, 500)); }
    }
  })();
  return () => ac.abort();
}
async function startKiloServer(proj, env, L) {
  const exe = C.findKilo(); if (!exe) return null;
  const port = await freePort();
  const srv = spawn(exe, ['serve', '--port', String(port)], { cwd: proj.path, env: Object.assign({}, process.env, env, C.providerEnv()), windowsHide: true, stdio: 'ignore' });
  srv.on('error', () => {});
  for (let i = 0; i < 80; i++) { try { const r = await fetch('http://127.0.0.1:' + port + '/global/health', { signal: AbortSignal.timeout(1500) }); if (r.ok) return { port, stop: () => killTree(srv) }; } catch (e) { /* not up yet */ } if (L.stopReq) break; await new Promise((r) => setTimeout(r, 500)); }
  killTree(srv); return null;
}
async function runKilo(chat, proj, prompt, model, env, L, n) {
  let live = null;
  if (db.settings.liveStream) { live = await startKiloServer(proj, env, L); if (!live) sys(chat, 'Word-by-word mode could not start its helper server; running normally this session.', 'warn'); }
  try { return await runKiloOn(chat, proj, prompt, model, env, L, n, live ? live.port : 0); } finally { if (live) live.stop(); }
}
function runKiloOn(chat, proj, prompt, model, env, L, n, port) {
  return new Promise((resolve) => {
    const exe = C.findKilo();
    if (!exe) { emit(chat, { t: 'error', text: 'Kilo was not found. Install the Kilo Code extension in VS Code, or set the Kilo path in Settings.' }); return resolve({ code: -1, fatal: true }); }
    const args = ['run', '--dir', proj.path, '--title', 'studio-' + chat.id.slice(0, 6) + '-' + n, '-m', model, '--thinking', '--format', 'json', prompt, ...(chat.files || []).filter((f) => fs.existsSync(path.join(proj.path, f))).map((f) => '--file=' + path.join(proj.path, f))];
    if (port) args.splice(1, 0, '--attach', 'http://127.0.0.1:' + port);
    const flags = { full: false, limit: false, code: 0 };
    let child;
    try { child = spawn(exe, args, { cwd: proj.path, env: Object.assign({}, process.env, env, C.providerEnv()), windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }); }
    catch (e) { emit(chat, { t: 'error', text: 'Could not start Kilo: ' + e.message }); return resolve({ code: -1, fatal: true }); }
    L.proc = child; L.lastEventAt = Date.now();
    const handleJson = (o) => {
      const p = o.part || {};
      switch (o.type) {
        case 'step_start': emit(chat, { t: 'step_start' }); break;
        case 'reasoning': if (p.text) emit(chat, { t: 'reasoning', text: p.text, pid: p.id }); break;
        case 'text': if (p.text) { if (RX_LIMIT.test(p.text)) flags.limit = true; emit(chat, { t: 'text', text: p.text, pid: p.id }); } break;
        case 'tool_use': emit(chat, toolEvent(p, proj.path)); break;
        case 'step_finish': {
          const tk = p.tokens || {};
          if (tk.total) L.ctx = tk.total;
          const lm = !L.warnedBig && C.getOllama().models.find((x) => 'ollama/' + x.name.replace(/:latest$/, '') === model.replace(/:latest$/, ''));
          if (lm && lm.size && lm.vram < lm.size * 0.95) { L.warnedBig = true; sys(chat, 'This model is too big for your graphics cards: only ' + Math.round(lm.vram * 100 / lm.size) + '% is on the GPU, the rest runs on the slow CPU. For full speed, pick a smaller model or set this one up with a smaller memory window.', 'warn'); }
          if (p.metrics && p.metrics.generation) L.gen = p.metrics.generation;
          emit(chat, { t: 'step', ctx: tk.total || 0, out: tk.output || 0, gen: L.gen, ms: (p.time && p.time.elapsed) || 0 });
          break;
        }
        default: if (/err/i.test(o.type || '')) { const txt = trim(JSON.stringify(o.error || o.part || o), 600); if (RX_FULL.test(txt)) flags.full = true; if (C.tooBig(txt)) flags.tooBig = true; if (RX_LIMIT.test(txt)) flags.limit = true; emit(chat, { t: 'error', text: txt }); }
      }
    };
    const splitter = () => { let buf = ''; return (chunk) => {
      buf += chunk.toString('utf8'); let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).replace(ANSI, '').replace(/\r/g, '').trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        if (line[0] === '{') { try { handleJson(JSON.parse(line)); continue; } catch (e) { /* plain text */ } }
        if (JUNK.test(line)) continue;
        if (RX_FULL.test(line)) flags.full = true;
        if (RX_LIMIT.test(line)) flags.limit = true;
        if (C.tooBig(line)) flags.tooBig = true;
        const dm = line.match(/permission requested: (\w+) \(([^)]+)\); auto-rejecting/);
        if (dm) L.denied.add(dm[1] + ' ' + dm[2]);
        emit(chat, { t: 'script', text: trim(line, 400) });
      }
      if (buf.length > 2000000) buf = '';
    }; };
    const stopLive = port ? startLive(chat, port) : () => {};
    child.stdout.on('data', splitter()); child.stderr.on('data', splitter());
    const watchdog = setInterval(() => {
      if (Date.now() - L.lastEventAt > IDLE_KILL_MS) { sys(chat, 'No output for 20 minutes: the session looks hung. Restarting it.', 'warn'); L.hung = true; killTree(child); }
    }, 30000);
    const finish = (code) => { clearInterval(watchdog); stopLive(); if (L.proc === child) L.proc = null; flags.code = code; resolve(flags); };
    child.on('error', (e) => { emit(chat, { t: 'error', text: 'Could not start Kilo: ' + e.message }); finish(-1); });
    child.on('exit', (code) => finish(code));
  });
}

async function waitOllama(chat, L) {
  if (!/^ollama\//.test(chat.model)) return true;   // cloud/API models do not need Ollama
  for (let i = 0; i < 60; i++) {
    await C.pollOllama();
    if (C.getOllama().up) return true;
    if (i === 0) sys(chat, 'Ollama is not answering. Waiting for it to come back (up to 10 minutes)...', 'warn');
    if (L.stopReq) return false;
    await new Promise((r) => setTimeout(r, 10000));
  }
  return false;
}

// ---------- the two run modes ----------
async function runAuto(chat, proj, L) {
  const root = proj.path;
  const kit = ensureKit(root); if (kit.length) sys(chat, 'Set up project memory files: ' + kit.join(', '));
  let env = C.readEnv(root);
  const ckpt = await initCheckpoints(chat, root, env);
  await markBase(chat, root, ckpt);
  let stalled = 0, n = 0, quick = 0;
  while (true) {
    if (L.stopReq) return 'stopped';
    env = C.readEnv(root);
    const msgs = chat.queue.splice(0); save();
    if (msgs.length) { for (const m of msgs) emit(chat, { t: 'user', text: m.text }); stalled = 0; if (isDone(root)) setStatus(root, 'STATUS: READY'); }
    if (chat.maxSessions > 0 && n >= chat.maxSessions) { sys(chat, 'STOPPED: reached the limit of ' + chat.maxSessions + ' sessions for this run. Send a message or press Continue to keep going.', 'warn'); return 'stopped'; }
    n++; chat.sessions = (chat.sessions || 0) + 1; L.session = n; L.ctx = 0; L.hung = false; save();
    emit(chat, { t: 'session', n, total: chat.sessions, text: 'Session ' + n });
    await runCodemap(root);
    const before = progressHash(root);
    let prompt = BASE;
    if (msgs.length) prompt += '\n\nNew message' + (msgs.length > 1 ? 's' : '') + ' from the user (this is your task now; write it into NOW in PROGRESS.md first):\n' + msgs.map((m, i) => (msgs.length > 1 ? (i + 1) + '. ' : '') + m.text).join('\n');
    else prompt += ' (This is a fresh session continuing earlier work: PROGRESS.md is the only memory you have. If LAST-ERROR.txt exists, read it first.)' + (chat.task ? '\n\nThe user\'s task, still not finished:\n' + chat.task : '');
    // kept until the run is done: a session can die before writing the task into PROGRESS.md
    if (msgs.length) { chat.task = [chat.task, ...msgs.map((m) => m.text)].filter(Boolean).join('\n').slice(-6000); chat.files = [...(chat.files || []), ...msgs.flatMap((m) => m.files || [])].slice(-4); save(); }
    if (L.denied.size) prompt += '\n\nIMPORTANT: this tool refuses these actions and ends the session when you try them: ' + [...L.denied].join('; ') + '. Do not try them again. Record what you needed in PROGRESS.md instead and carry on with the rest.';
    if (!(await waitOllama(chat, L))) { if (L.stopReq) return 'stopped'; emit(chat, { t: 'error', text: 'Ollama did not come back. Start it, then press Continue.' }); return 'blocked'; }
    L.sessionStart = Date.now();
    const k = await runKilo(chat, proj, prompt, chat.model, env, L, n);
    if (k.fatal) return 'error';
    if (L.stopReq) return 'stopped';
    if (k.tooBig) { emit(chat, { t: 'error', text: C.tooBig('out of memory') }); return 'blocked'; }
    if (k.code !== 0 && Date.now() - L.sessionStart < 20000 && !L.skip) { quick++; const wait = Math.min(300, 20 * quick); sys(chat, 'The model or provider failed straight away (rate limit or error). Waiting ' + wait + ' seconds before the next try.', 'warn'); for (let i = 0; i < wait && !L.stopReq && !L.skip; i++) await new Promise((r) => setTimeout(r, 1000)); } else quick = 0;
    if (L.skip) { L.skip = false; sys(chat, 'Session cut short to deliver your message.'); continue; }
    if (k.limit) sys(chat, 'The model hit its output limit while thinking. Starting a fresh session from PROGRESS.md.', 'warn');
    else if (k.full) sys(chat, 'Context was full. Starting a fresh session from PROGRESS.md.');
    else if (L.hung) sys(chat, 'Session was hung and was restarted.');
    else if (k.code !== 0) sys(chat, 'Kilo exited with code ' + k.code + '. Starting a fresh session from PROGRESS.md.');
    else sys(chat, 'Session ended. Checking progress.');

    let done = isDone(root);
    const t = await runTests(chat, root, env, L);
    if (L.stopReq) return 'stopped';
    if (t.ran) {
      emit(chat, { t: 'tests', ok: t.ok, text: t.out.slice(-8).join('\n') });
      if (t.ok) { try { fs.unlinkSync(path.join(root, 'LAST-ERROR.txt')); } catch (e) { /* none */ } }
      else fs.writeFileSync(path.join(root, 'LAST-ERROR.txt'), ['The test command failed. Fix these errors first:'].concat(errorLines(t.out)).join('\r\n'), 'utf8');
    }
    if (done && !t.ok) { sys(chat, 'The AI said ALL DONE but the tests FAIL. Not accepted; continuing.', 'warn'); setStatus(root, 'STATUS: READY (tests failed, see LAST-ERROR.txt)'); done = false; }
    if (ckpt) await saveCheckpoint(chat, root, 'session ' + chat.sessions, !t.ran ? 'not run' : t.ok ? 'passed' : 'failing');
    if (done) {
      if (chat.queue.length) { setStatus(root, 'STATUS: READY'); continue; }
      chat.task = ''; chat.files = []; save();
      return 'done';
    }
    if (L.stopAfter) return 'stopped';
    if (!msgs.length && progressHash(root) === before) {
      stalled++; sys(chat, 'PROGRESS.md did not change this session (stalled ' + stalled + ' of 2).', 'warn');
      if (stalled >= 2 && !chat.queue.length) { sys(chat, 'STOPPED: the AI is stuck. Read PROGRESS.md and the last error, then send it a hint.', 'warn'); return 'blocked'; }
    } else if (progressHash(root) !== before) stalled = 0;
  }
}

async function runQueue(chat, proj, L) {
  const root = proj.path, queueFile = path.join(root, 'QUEUE.md'), errFile = path.join(root, 'LAST-ERROR.txt');
  const kit = ensureKit(root); if (kit.length) sys(chat, 'Set up project memory files: ' + kit.join(', '));
  let env = C.readEnv(root);
  const ckpt = await initCheckpoints(chat, root, env);
  await markBase(chat, root, ckpt);
  let fails = 0, n = 0;
  while (true) {
    if (L.stopReq) return 'stopped';
    env = C.readEnv(root);
    // a message sent in this mode becomes the next line of the list
    const msgs = chat.queue.splice(0);
    if (msgs.length) {
      for (const m of msgs) emit(chat, { t: 'user', text: m.text });
      chat.files = [...(chat.files || []), ...msgs.flatMap((m) => m.files || [])].slice(-4); save();
      const cur = C.readText(queueFile) || '';
      fs.writeFileSync(queueFile, cur.replace(/\s*$/, '\n') + msgs.map((m) => '- [ ] ' + m.text.replace(/\s+/g, ' ')).join('\n') + '\n', 'utf8');
    }
    const lines = (C.readText(queueFile) || '').split(/\r?\n/);
    const open = lines.filter((l) => /^- \[ \]/.test(l));
    if (!open.length) { sys(chat, 'QUEUE DONE: nothing left unchecked.'); return 'done'; }
    const item = open[0];
    n++; chat.sessions = (chat.sessions || 0) + 1; L.session = n; L.ctx = 0; save();
    emit(chat, { t: 'session', n, total: chat.sessions, text: open.length + ' item(s) left: ' + item.replace(/^- \[ \]\s*/, '').replace(/\s*\|\|.*$/, '') });
    await runCodemap(root);
    if (!(await waitOllama(chat, L))) return L.stopReq ? 'stopped' : 'blocked';
    const k = await runKilo(chat, proj, QUEUE_PROMPT, chat.model, env, L, n);
    if (k.fatal) return 'error';
    if (L.stopReq) return 'stopped';
    if (k.tooBig) { emit(chat, { t: 'error', text: C.tooBig('out of memory') }); return 'blocked'; }
    let ok = true; const why = [];
    const m = item.match(/\|\|\s*(.+?)\s*::\s*(.+)$/);
    if (m) {
      const f = path.resolve(root, m[1]); let found = false;
      if (f.startsWith(path.resolve(root))) { const txt = C.readText(f); try { found = txt !== null && new RegExp(m[2]).test(txt); } catch (e) { found = txt !== null && txt.includes(m[2]); } }
      sys(chat, "Check '" + m[2] + "' in " + m[1] + ': ' + (found ? 'found' : 'MISSING'), found ? '' : 'warn');
      if (!found) { ok = false; why.push("The text '" + m[2] + "' is not in " + m[1] + '. The task is not done.'); }
    }
    let t = { ran: false, ok: true, out: [] };
    if (ok) {
      t = await runTests(chat, root, env, L);
      if (L.stopReq) return 'stopped';
      if (t.ran) { emit(chat, { t: 'tests', ok: t.ok, text: t.out.slice(-8).join('\n') }); if (!t.ok) { ok = false; why.push('The test command failed. Errors:', ...errorLines(t.out)); } }
    }
    if (ok) {
      try { fs.unlinkSync(errFile); } catch (e) { /* none */ }
      const cur = C.readText(queueFile) || '';
      fs.writeFileSync(queueFile, cur.replace(item, item.replace('- [ ]', '- [x]')), 'utf8');
      sys(chat, 'Item ticked by the app.', 'ok');
      if (ckpt) { let label = item.replace(/^- \[ \]\s*/, '').replace(/\s*\|\|.*$/, ''); if (label.length > 70) label = label.slice(0, 70) + '...'; await saveCheckpoint(chat, root, 'queue item: ' + label, t.ran ? 'passed' : 'not run'); }
      fails = 0;
    } else {
      fs.writeFileSync(errFile, why.join('\r\n'), 'utf8'); fails++;
      sys(chat, 'Item NOT done (try ' + fails + ' of 3)', 'warn');
      if (fails >= 3) { sys(chat, 'STOPPED: the same item failed 3 times. Check it by hand (see LAST-ERROR.txt).', 'warn'); return 'blocked'; }
    }
    if (L.stopAfter) return 'stopped';
  }
}

// ---------- scheduling ----------
function pump() {
  if (active || !waiting.length) return;
  const id = waiting.shift(), chat = getChat(id);
  if (!chat || chat.status !== 'waiting') return pump();
  runChat(chat);
}
async function runChat(chat) {
  active = chat.id;
  const proj = getProject(chat.projectId);
  const L = { denied: new Set(), proc: null, stopReq: false, stopAfter: false, skip: false, hung: false, session: 0, ctx: 0, gen: 0, lastEventAt: Date.now(), startedAt: Date.now() };
  const meta = C.modelCache.list.find((m) => m.id === chat.model);
  L.ctxLimit = (meta && meta.ctx) || 49152;
  live.set(chat.id, L);
  const s0 = chat.sessions || 0;
  chat.status = 'running'; chat.runStartedAt = Date.now(); save();
  emit(chat, { t: 'proc', state: 'started', text: 'Run started' });
  let result = 'error';
  try {
    if (!proj || !fs.existsSync(proj.path)) { emit(chat, { t: 'error', text: 'The project folder is missing.' }); }
    else result = chat.mode === 'queue' ? await runQueue(chat, proj, L) : await runAuto(chat, proj, L);
  } catch (e) { emit(chat, { t: 'error', text: 'Internal error: ' + (e && e.stack || e) }); }
  chat.status = result; chat.updated = Date.now();
  try {
    let stat = '';
    if (chat.lastRun && proj) { await C.git(proj.path, ['add', '-A']); stat = (await C.git(proj.path, ['diff', '--cached', '--shortstat', chat.lastRun.base])).out.trim(); }
    emit(chat, { t: 'summary', result, ms: Date.now() - L.startedAt, sessions: (chat.sessions || 0) - s0, stat: stat || 'no file changes', canUndo: !!(chat.lastRun && stat) });
  } catch (e) { /* summary is optional */ }
  emit(chat, { t: 'proc', state: 'ended', result, text: { done: 'Finished. Everything asked is done.', stopped: 'Stopped.', blocked: 'Stopped: needs your attention.', error: 'Stopped because of an error.' }[result] || 'Ended.' });
  live.delete(chat.id); active = null; save();
  // messages that arrived right at the end start a new run (not after an error: it would only fail again, forever)
  if (chat.queue.length && (result === 'done' || result === 'blocked')) { chat.status = 'waiting'; waiting.push(chat.id); }
  pump();
  if (!isBusy() && chat.model.startsWith('ollama/')) holdVram(chat.model);
}
// how long Ollama keeps a model in graphics memory after use (0 = free right away, -1 = never free); Ollama runs the timer
async function holdVram(model) {
  const m = db.settings.vramMinutes, names = model ? [model.replace(/^ollama\//, '')] : C.getOllama().models.map((x) => x.name);
  await C.pollOllama();
  const loaded = C.getOllama().models.map((x) => x.name);   // never load a model just to set its timer
  for (const n of names) if (loaded.includes(n) || loaded.includes(n + ':latest')) await fetch(C.OLLAMA + '/api/generate', { method: 'POST', body: JSON.stringify({ model: n, keep_alive: m < 0 ? -1 : m * 60 }) }).catch(() => {});
}

// ---------- public API ----------
function chatMeta(c) {
  const L = live.get(c.id);
  return { id: c.id, projectId: c.projectId, title: c.title, status: c.status, model: c.model, mode: c.mode, maxSessions: c.maxSessions || 0, sessions: c.sessions || 0,
    queue: c.queue, canUndo: !!c.lastRun, updated: c.updated, created: c.created, waitingBehind: c.status === 'waiting' && !!active,
    live: L ? { session: L.session, ctx: L.ctx, ctxLimit: L.ctxLimit, gen: L.gen, lastEventAt: L.lastEventAt, startedAt: L.startedAt, stopping: L.stopReq || L.stopAfter } : null };
}
function newChat(projectId, title) {
  if (!getProject(projectId)) return null;
  const c = { id: uid(), projectId, title: title || 'New chat', model: db.settings.defaultModel, mode: 'auto', maxSessions: db.settings.maxSessions || 0, sessions: 0, queue: [], status: 'idle', created: Date.now(), updated: Date.now() };
  db.chats.push(c); save(); return c;
}
function schedule(chat) {
  if (active && active !== chat.id) { const a = getChat(active); sys(chat, 'Waiting for the GPU: "' + (a ? a.title : 'another chat') + '" is running right now. This chat starts by itself when that one ends.', 'warn'); }
  chat.interrupted = false; chat.status = 'waiting'; waiting.push(chat.id); save(); pump(); }

// pictures go in a folder that git ignores
function savePictures(root, pictures) {
  const dir = path.join(root, '.vexa-attachments'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, '.gitignore'), '*\n');
  return pictures.flatMap((data, i) => {
    const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(data));
    if (!m) return [];
    const name = Date.now() + '-' + i + '.' + m[1].replace('jpeg', 'jpg');
    fs.writeFileSync(path.join(dir, name), Buffer.from(m[2], 'base64'));
    return ['.vexa-attachments/' + name];
  });
}

function send(chatId, o) {
  const chat = getChat(chatId); if (!chat) return { ok: false, error: 'Chat not found.' };
  const running = chat.status === 'running' || chat.status === 'waiting';
  let text = String(o.text || '').trim().slice(0, 8000);
  const pictures = Array.isArray(o.pictures) ? o.pictures.slice(0, 4) : [];
  let files = [];
  if (pictures.length) {
    const proj = C.getProject(chat.projectId); if (!proj) return { ok: false, error: 'Project not found.' };
    files = savePictures(proj.path, pictures);
    if (!files.length) return { ok: false, error: 'Use PNG, JPG or WEBP pictures.' };
    text = (text || 'Look at the attached picture.') + '\n(Attached: ' + files.join(', ') + ')';
  }
  if (!running) {
    if (o.model) { if (!/^[\w.\-]+\/[\w.\-:\/]+$/.test(o.model)) return { ok: false, error: 'Invalid model name.' }; const known = C.modelCache.list; if (known.length && !known.some((m) => m.id === o.model)) return { ok: false, error: 'Kilo does not list that model: ' + o.model }; chat.model = o.model; }
    if (o.mode === 'queue' || o.mode === 'auto') chat.mode = o.mode;
    if (o.maxSessions !== undefined) chat.maxSessions = Math.max(0, Math.min(100000, Number(o.maxSessions) || 0));
  }
  if (!text && !(o.resume || chat.mode === 'queue')) return { ok: false, error: 'Write a message first.' };
  if (text) {
    chat.queue.push({ id: uid(), text, at: Date.now(), files });
    if (chat.title === 'New chat') chat.title = text.replace(/\s+/g, ' ').slice(0, 50);
  }
  chat.updated = Date.now();
  if (!running) schedule(chat); else save();
  return { ok: true, queued: running };
}
function stop(chatId, after) {
  const chat = getChat(chatId); if (!chat) return { ok: false, error: 'Chat not found.' };
  const L = live.get(chatId);
  chat.interrupted = false;
  if (chat.status === 'waiting') { const i = waiting.indexOf(chatId); if (i >= 0) waiting.splice(i, 1); chat.status = 'stopped'; save(); return { ok: true }; }
  if (!L) return { ok: false, error: 'Not running.' };
  if (after) { L.stopAfter = true; sys(chat, 'Will stop after this session finishes.'); }
  else { L.stopReq = true; emit(chat, { t: 'proc', state: 'stopping', text: 'Stopping (this run and its Kilo process only)...' }); killTree(L.proc); }
  return { ok: true };
}
function sendNow(chatId, msgId) {
  const chat = getChat(chatId), L = live.get(chatId);
  if (!chat) return { ok: false, error: 'Chat not found.' };
  const i = chat.queue.findIndex((m) => m.id === msgId); if (i < 0) return { ok: false, error: 'Message not found.' };
  const [m] = chat.queue.splice(i, 1); chat.queue.unshift(m); save();
  if (L && L.proc) { L.skip = true; sys(chat, 'Cutting the current session short to deliver your message...'); killTree(L.proc); }
  return { ok: true };
}
function removeQueued(chatId, msgId) {
  const chat = getChat(chatId); if (!chat) return { ok: false };
  chat.queue = chat.queue.filter((m) => m.id !== msgId); save(); return { ok: true };
}
function deleteChat(chatId) {
  const chat = getChat(chatId); if (!chat) return { ok: false };
  if (chat.status === 'running' || chat.status === 'waiting') stop(chatId, false);
  db.chats = db.chats.filter((c) => c.id !== chatId); logs.delete(chatId);
  try { fs.unlinkSync(chatFile(chatId)); } catch (e) { /* none */ }
  save(); return { ok: true };
}
const isBusy = () => !!active || waiting.length > 0;
function stopAll() { let n = 0; for (const c of db.chats) if (c.status === 'running' || c.status === 'waiting') { stop(c.id, false); n++; } return n; }
// after a crash or restart: runs that were cut off continue by themselves
function resumeInterrupted() { let n = 0; for (const c of db.chats) if (c.interrupted && c.status === 'stopped') { send(c.id, { resume: true }); n++; } return n; }
function shutdownAll() { for (const L of live.values()) { L.stopReq = true; killTree(L.proc); } }

module.exports = { holdVram, undoRun, stopAll, resumeInterrupted, ensureKit, emit, sys, history, subscribe, chatMeta, newChat, send, stop, sendNow, removeQueued, deleteChat, isBusy, shutdownAll, getActive: () => active, log, KIT_FILES };
