// Shared helpers: data store, env files, git, kilo lookup, models, ollama. No dependencies (Node 18+).
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile, spawn } = require('child_process');

const APP = path.resolve(__dirname, '..');
const DATA = process.env.STUDIO_DATA || path.join(APP, 'data');
fs.mkdirSync(path.join(DATA, 'chats'), { recursive: true });
const DB_FILE = path.join(DATA, 'data.json');
// one-time import of projects and chats from an older data folder (path in import-from.txt)
try {
  const mk = path.join(DATA, 'import-from.txt');
  if (!fs.existsSync(DB_FILE) && fs.existsSync(mk)) {
    const from = fs.readFileSync(mk, 'utf8').trim();
    if (from && fs.existsSync(path.join(from, 'data.json'))) {
      fs.copyFileSync(path.join(from, 'data.json'), DB_FILE);
      const cd = path.join(from, 'chats');
      if (fs.existsSync(cd)) for (const f of fs.readdirSync(cd)) fs.copyFileSync(path.join(cd, f), path.join(DATA, 'chats', f));
    }
    fs.renameSync(mk, mk + '.done');
  }
} catch (e) { console.log('import skipped: ' + e.message); }
const KILO_CONFIG = process.env.STUDIO_KILO_CONFIG || path.join(process.env.USERPROFILE || '', '.config', 'kilo', 'kilo.jsonc');
const DEFAULT_MODEL = '';   // filled with the first installed model by loadModels()

// ---------- store ----------
const db = {
  settings: { defaultModel: DEFAULT_MODEL, maxSessions: 0, autoCommit: true, theme: 'auto', notify: true, sound: true, kiloPath: '', autoResume: true, vramMinutes: 5, startWithWindows: false, liveStream: false },
  projects: [], chats: [], providers: []
};
function loadDb(file) {
  const j = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  Object.assign(db, { projects: j.projects || [], chats: j.chats || [], providers: j.providers || [] });
  Object.assign(db.settings, j.settings || {});
}
// an unreadable data file must never look like a first run: the next save would wipe every chat. Keep it aside and use the last good copy.
if (fs.existsSync(DB_FILE)) {
  try { loadDb(DB_FILE); fs.copyFileSync(DB_FILE, DB_FILE + '.bak'); }
  catch (e) {
    console.log('data file unreadable, using the last good copy: ' + e.message);
    try { fs.copyFileSync(DB_FILE, DB_FILE + '.damaged-' + Date.now()); loadDb(DB_FILE + '.bak'); } catch (x) { console.log('no usable copy: ' + x.message); }
  }
}
// a restart kills running jobs: mark them so the user can resume
for (const c of db.chats) if (c.status === 'running' || c.status === 'waiting') { c.status = 'stopped'; c.interrupted = true; }

let saveTimer = null;
function save() { clearTimeout(saveTimer); saveTimer = setTimeout(flush, 250); }
function flush() {
  clearTimeout(saveTimer);
  try { const tmp = DB_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(db, null, 1)); fs.renameSync(tmp, DB_FILE); } catch (e) { console.log('save failed: ' + e.message); }
}
const uid = () => crypto.randomBytes(6).toString('hex');
const getProject = (id) => db.projects.find((p) => p.id === id);
const getChat = (id) => db.chats.find((c) => c.id === id);

// ---------- helpers ----------
const ANSI = /\u001b\[[0-9;?]*[ -\/]*[@-~]/g;
// Ollama's crash text when a model does not fit on the graphics cards, turned into words a person can act on
const TOO_BIG = /shared object initialization failed|llama-server process has terminated|out of memory|cudaMalloc failed|requires more (system )?memory|unable to allocate/i;
const tooBig = (txt) => TOO_BIG.test(String(txt || '')) ? 'This model is too big for your graphics cards with this memory window, so it crashed while loading. Fix: pick a smaller model, or in Models set this one up again with a smaller memory window (for example 64k instead of 96k). Also close games and other GPU-heavy apps.' : '';
function trim(s, n) { s = String(s == null ? '' : s); return s.length > n ? s.slice(0, n) + '\n... (' + (s.length - n) + ' more characters)' : s; }
function readText(p, max) { try { const b = fs.readFileSync(p); return b.slice(0, max || 2000000).toString('utf8'); } catch (e) { return null; } }

function readEnv(root) {
  const out = {};
  const t = readText(path.join(root, 'local-ai.env'));
  if (t) for (const l of t.split(/\r?\n/)) { const m = l.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/); if (m) out[m[1]] = m[2].trim(); }
  return out;
}
// set/remove keys while keeping comments and unknown lines
function updateEnv(root, kv) {
  const file = path.join(root, 'local-ai.env');
  let lines = (readText(file) || '').split(/\r?\n/);
  for (const [k, v] of Object.entries(kv)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) continue;
    const re = new RegExp('^\\s*' + k + '\\s*=');
    const val = String(v == null ? '' : v).replace(/[\r\n]/g, ' ').trim();
    const i = lines.findIndex((l) => re.test(l));
    if (!val) { if (i >= 0) lines.splice(i, 1); }
    else if (i >= 0) lines[i] = k + '=' + val;
    else lines.push(k + '=' + val);
  }
  fs.writeFileSync(file, lines.join('\r\n').replace(/\s+$/, '') + '\r\n', 'utf8');
}

function git(root, args, timeout) {
  return new Promise((resolve) => {
    execFile('git', ['-C', root, ...args], { timeout: timeout || 60000, windowsHide: true, maxBuffer: 20 * 1024 * 1024 }, (e, o, se) =>
      resolve({ ok: !e, code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, out: o || '', err: se || '' }));
  });
}
const isGit = (root) => fs.existsSync(path.join(root, '.git'));

function findKilo() {
  const custom = db.settings.kiloPath;
  if (custom && fs.existsSync(custom)) return custom;
  try {
    const ext = path.join(process.env.USERPROFILE || '', '.vscode', 'extensions');
    const dirs = fs.readdirSync(ext).filter((d) => /^kilocode\.kilo-code-.*-win32-x64$/.test(d)).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const d of dirs) { const p = path.join(ext, d, 'bin', 'kilo.exe'); if (fs.existsSync(p)) return p; }
  } catch (e) { /* no extensions folder */ }
  return '';
}

// ---------- ollama ----------
const OLLAMA = 'http://127.0.0.1:11434';
let ollama = { up: false, models: [] };
async function pollOllama() {
  try {
    const j = await (await fetch(OLLAMA + '/api/ps', { signal: AbortSignal.timeout(2500) })).json();
    ollama = { up: true, models: (j.models || []).map((m) => ({ name: m.name, size: m.size, vram: m.size_vram, ctx: m.context_length })) };
  } catch (e) { ollama = { up: false, models: [] }; }
}
setInterval(pollOllama, 5000).unref(); pollOllama();
const getOllama = () => ollama;

// ---------- hardware (GPU, memory, disk) ----------
const os = require('os');
const OLLAMA_MODELS_DIR = process.env.OLLAMA_MODELS || path.join(process.env.USERPROFILE || os.homedir(), '.ollama', 'models');
let hwCache = { at: 0, val: null };
function smiPath() {
  for (const p of ['nvidia-smi', 'C:\\Windows\\System32\\nvidia-smi.exe', 'C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe']) { if (p === 'nvidia-smi' || fs.existsSync(p)) return p; }
  return 'nvidia-smi';
}
// graphics memory Ollama keeps empty on each card (LLAMA_ARG_FIT_TARGET: one number for all, or one per card), added up
function reserveGB(cards) {
  const v = String(process.env.LLAMA_ARG_FIT_TARGET || '1024').split(',').map(Number);
  let mb = 0; for (let i = 0; i < cards; i++) mb += (v.length === 1 ? v[0] : v[i]) || 0;
  return mb * 1048576 / 1e9;
}
function hardware() {
  return new Promise((resolve) => {
    if (hwCache.val && Date.now() - hwCache.at < 2000) return resolve(hwCache.val);
    execFile(smiPath(), ['--query-gpu=name,memory.total,memory.used,memory.free,utilization.gpu,temperature.gpu,power.draw', '--format=csv,noheader,nounits'], { timeout: 8000, windowsHide: true }, (err, out) => {
      const gpus = err ? [] : out.split(/\r?\n/).filter(Boolean).map((l) => { const [n, t, u, f, load, temp, watts] = l.split(',').map((s) => s.trim()), num = (v) => Number.isFinite(+v) ? +v : null; return { name: n, totalMB: +t, usedMB: +u, freeMB: +f, util: num(load), temp: num(temp), watts: num(watts) }; }).filter((g) => g.totalMB > 0);
      let disk = null;
      try { let d = OLLAMA_MODELS_DIR; while (!fs.existsSync(d) && path.dirname(d) !== d) d = path.dirname(d); const s = fs.statfsSync(d); disk = s.bavail * s.bsize / 1e9; } catch (e) { /* no statfs */ }
      const val = { gpus, reserveGB: reserveGB(gpus.length), vramGB: gpus.reduce((a, g) => a + g.totalMB, 0) * 1048576 / 1e9, vramFreeGB: gpus.reduce((a, g) => a + g.freeMB, 0) * 1048576 / 1e9,
        ramGB: os.totalmem() / 1e9, ramFreeGB: os.freemem() / 1e9, diskFreeGB: disk, kvType: process.env.OLLAMA_KV_CACHE_TYPE || 'f16' };
      hwCache = { at: Date.now(), val }; resolve(val);
    });
  });
}

// facts about an installed model (for memory estimates): bytes of KV cache per token, max context
const factsCache = {};
async function getFacts(name) {
  const c = factsCache[name]; if (c && Date.now() - c.at < 300000) return c.val;
  let val = null;
  try {
    const j = await (await fetch(OLLAMA + '/api/show', { method: 'POST', body: JSON.stringify({ model: name }), headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(5000) })).json();
    const mi = j.model_info || {}, arch = mi['general.architecture'], g = (k) => mi[arch + '.' + k];
    const num = (v) => Array.isArray(v) ? Math.max(...v.filter((x) => typeof x === 'number'), 0) : v;
    const layers = num(g('block_count')), kvh = num(g('attention.head_count_kv')) || num(g('attention.head_count')), heads = num(g('attention.head_count')), emb = num(g('embedding_length'));
    const hd = num(g('attention.key_length')) || (emb && heads ? emb / heads : 0);
    const iv = Object.entries(mi).find(([k]) => /full_attention_interval$/.test(k));
    const bytes = { f16: 2, q8_0: 1.0625, q4_0: 0.5625 }[process.env.OLLAMA_KV_CACHE_TYPE || 'f16'] || 2;
    val = { kvPerTok: layers && kvh && hd ? 2 * (layers / (iv && iv[1] > 1 ? iv[1] : 1)) * kvh * hd * bytes : null, maxCtx: num(g('context_length')) || 0, params: (j.details || {}).parameter_size || '', quant: (j.details || {}).quantization_level || '' };
  } catch (e) { val = null; }
  factsCache[name] = { at: Date.now(), val }; return val;
}

let modelCache = { at: 0, list: [] };
function stripJsonc(s) { return s.replace(/^﻿/, '').replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, str) => str || '').replace(/,(\s*[}\]])/g, '$1'); }
function readKiloConfig() { const t = readText(KILO_CONFIG); if (!t) return null; try { return JSON.parse(stripJsonc(t)); } catch (e) { return null; } }

async function loadModels(force) {
  if (!force && modelCache.list.length && Date.now() - modelCache.at < 30000) return modelCache.list;
  const kilo = findKilo();
  const kcfg = readKiloConfig() || {};
  const cfgModels = (((kcfg.provider || {}).ollama) || {}).models || {};
  let ids = [];
  if (kilo) ids = await new Promise((resolve) => execFile(kilo, ['models', 'ollama'], { timeout: 20000, windowsHide: true }, (err, out) =>
    resolve(err ? [] : out.split(/\r?\n/).map((s) => s.trim()).filter((s) => /^ollama\/\S+$/.test(s)))));
  if (!ids.length) ids = Object.keys(cfgModels).map((n) => 'ollama/' + n);
  const sizes = {};
  try {
    const j = await (await fetch(OLLAMA + '/api/tags', { signal: AbortSignal.timeout(2500) })).json();
    for (const m of j.models || []) { sizes[m.name] = m.size; sizes[m.name.replace(/:latest$/, '')] = m.size; }
  } catch (e) { /* ollama down */ }
  const list = await Promise.all(ids.map(async (id) => {
    const name = id.slice('ollama/'.length), c = cfgModels[name] || {}, installed = name in sizes;
    return { id, name, label: c.name || name, ctx: (c.limit && c.limit.context) || 0, size: sizes[name] || 0, installed, facts: installed ? await getFacts(name) : null };
  }));
  // models from API providers (gateways such as FreeLLMAPI or any OpenAI-compatible endpoint) that the user added
  for (const pr of db.providers) {
    const pm = (((kcfg.provider || {})[pr.id]) || {}).models || {};
    let host = ''; try { host = new URL(pr.baseURL).host; } catch (e) { /* bad url */ }
    for (const [name, c] of Object.entries(pm)) list.push({ id: pr.id + '/' + name, name, label: (c.name || name) + ' · ' + pr.name, ctx: (c.limit && c.limit.context) || 0, size: 0, installed: true, remote: true, provider: pr.name, host, facts: null });
  }
  if (list.length) modelCache = { at: Date.now(), list };
  const first = list.find((m) => m.installed && !m.remote);
  if (first && !list.some((m) => m.id === db.settings.defaultModel)) { db.settings.defaultModel = first.id; save(); }
  return list;
}

// API keys are handed to Kilo through environment variables, never written into kilo.jsonc
const keyEnvName = (id) => 'STUDIO_KEY_' + String(id).toUpperCase().replace(/[^A-Z0-9]/g, '_');
// Runs are unattended: a permission Kilo would ask about is refused and ends the session. So answer up front, for our own runs only
// (kilo.jsonc and Kilo in VS Code are untouched). What the user already set for commands and outside folders is respected.
function kiloPermission() {
  const own = (readKiloConfig() || {}).permission || {};
  const p = { read: { '*': 'allow', '*.env': 'deny', '*.env.*': 'deny', '*.env.example': 'allow', '*local-ai.env': 'allow' } };
  if (!own.bash) p.bash = { '*': 'allow', 'git push*': 'deny' };
  for (const k of ['external_directory', 'doom_loop', 'recall', 'kilo_memory_recall', 'kilo_memory_save']) if (!own[k]) p[k] = 'deny';   // refused politely: the AI is told and carries on
  return p;
}
function providerEnv() { const e = { KILO_PERMISSION: JSON.stringify(kiloPermission()) }; for (const p of db.providers) if (p.apiKey) e[keyEnvName(p.id)] = p.apiKey; return e; }
module.exports = { kiloPermission, reserveGB, tooBig, keyEnvName, providerEnv, APP, DATA, DB_FILE, KILO_CONFIG, DEFAULT_MODEL, OLLAMA, db, save, flush, uid, getProject, getChat, ANSI, trim, readText, readEnv, updateEnv, git, isGit, findKilo,
  hardware, getFacts, getOllama, pollOllama, loadModels, readKiloConfig, stripJsonc, get modelCache() { return modelCache; } };
