// Start and update the programs VEXA Forge depends on (Ollama, Kilo).
'use strict';
const fs = require('fs');
const path = require('path');
const { spawn, execFile } = require('child_process');
const C = require('./core');
const E = require('./engine');

const OLLAMA_APP = path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama app.exe');

async function startOllama() {
  await C.pollOllama();
  if (C.getOllama().up) return { ok: true };
  const [exe, args] = fs.existsSync(OLLAMA_APP) ? [OLLAMA_APP, []] : ['ollama', ['serve']];
  let failed = '';
  spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: true }).on('error', (e) => { failed = e.message; }).unref();
  for (let i = 0; i < 30 && !failed; i++) { await new Promise((r) => setTimeout(r, 1000)); await C.pollOllama(); if (C.getOllama().up) return { ok: true }; }
  return { ok: false, error: failed ? 'Ollama is not installed. Get it from ollama.com/download.' : 'Ollama did not answer. It may be updating; try again in a minute.' };
}

const newer = (a, b) => a.localeCompare(b, undefined, { numeric: true }) > 0;
async function versions() {
  const get = async (u) => (await fetch(u, { signal: AbortSignal.timeout(6000) })).json();
  const current = await get(C.OLLAMA + '/api/version').then((j) => j.version || '', () => '');
  const latest = await get('https://api.github.com/repos/ollama/ollama/releases/latest').then((j) => String(j.tag_name || '').replace(/^v/, ''), () => '');
  return { ollama: { current, latest, update: !!(current && latest && newer(latest, current)) } };
}

// shortcut: winget and the VS Code CLI do the downloading and checking; a PC without them gets an error message
function update(what) {
  if (E.isBusy()) return { ok: false, error: 'A chat is running. Update when it is finished.' };
  const [cmd, args] = what === 'ollama' ? ['winget', ['upgrade', '--id', 'Ollama.Ollama', '-e', '--silent', '--accept-source-agreements', '--accept-package-agreements']]
    : what === 'kilo' ? ['cmd', ['/c', 'code', '--install-extension', 'kilocode.kilo-code', '--force']] : [];
  if (!cmd) return { ok: false, error: 'Unknown program.' };
  return new Promise((resolve) => execFile(cmd, args, { timeout: 900000, windowsHide: true }, (e, out, err) => {
    const last = String(out || err || (e && e.message) || '').split(/\r?\n/).map((s) => s.trim()).filter((s) => /[a-z]{3}/i.test(s)).pop() || '';
    resolve(e ? { ok: false, error: last || 'The update did not run.' } : { ok: true, message: last || 'Done.' });
  }));
}

module.exports = { startOllama, versions, update, newer };
