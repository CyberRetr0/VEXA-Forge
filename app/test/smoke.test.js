// Starts the real server on a spare port with a throwaway data folder. Run: node --test app/test/
'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const PORT = 4899, URL_ = 'http://127.0.0.1:' + PORT;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-test-'));
let srv;

const status = (pathname, headers, method, body) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port: PORT, path: pathname, method: method || 'GET', headers }, (res) => { res.resume(); resolve(res.statusCode); });
  req.on('error', reject); req.end(body);
});

test.before(async () => {
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js'), '--no-window'], { env: { ...process.env, STUDIO_PORT: String(PORT), STUDIO_DATA: data, STUDIO_KILO_CONFIG: path.join(data, 'kilo.jsonc') }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { await status('/api/ping'); return; } catch (e) { await new Promise((r) => setTimeout(r, 100)); } }
  throw new Error('server did not start');
});
test.after(() => { srv.kill(); });

test('serves the app and its state', async () => {
  assert.strictEqual(await status('/'), 200);
  const s = await (await fetch(URL_ + '/api/state')).json();
  assert.deepStrictEqual(s.projects, []);
});

test('refuses requests from other sites', async () => {
  assert.strictEqual(await status('/api/state', { Host: 'evil.example' }), 403);
  assert.strictEqual(await status('/api/settings', { Origin: 'http://evil.example', 'Content-Type': 'application/json' }, 'POST', '{}'), 403);
});

test('picture names cannot leave the output folder', () => {
  const { NAME } = require('../images');
  for (const ok of ['forge_00001_.png', 'video/forge_00001_.mp4']) assert.ok(NAME.test(ok), ok);
  for (const bad of ['../data.json', '..\\x.png', 'video/../../x.mp4', 'C:/x.png', '.png']) assert.ok(!NAME.test(bad), bad);
});

test('video clips are whole seconds at 24 fps', () => {
  const { videoFlow } = require('../images');
  assert.strictEqual(videoFlow({ text: 'x', negative: '', seconds: 3 }).latent.inputs.length, 73);
  assert.strictEqual(videoFlow({ text: 'x', negative: '', seconds: 99 }).latent.inputs.length, 121);
});

test('a newer Ollama version is recognised', () => {
  const { newer } = require('../tools');
  assert.ok(newer('0.41.0', '0.40.21'));
  assert.ok(newer('0.40.100', '0.40.21'));
  assert.ok(!newer('0.40.21', '0.40.21'));
});

test('a model too big for the GPUs gets a plain explanation', () => {
  const { tooBig } = require('../core');
  assert.match(tooBig('llama-server process has terminated: exit status 0xc0000409 ... CUDA error: shared object initialization failed'), /too big/);
  assert.match(tooBig('CUDA error: out of memory'), /too big/);
  assert.strictEqual(tooBig('connection refused'), '');
});

test('the fit check matches what was measured on a 16 + 12 GB pair', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'app.js'), 'utf8');
  const { reserveGB } = require('../core'), old = process.env.LLAMA_ARG_FIT_TARGET;
  const reserve = (v) => { if (v) process.env.LLAMA_ARG_FIT_TARGET = v; else delete process.env.LLAMA_ARG_FIT_TARGET; return reserveGB(2); };
  const S = { hw: { gpus: [{}, {}], reserveGB: reserve(), vramGB: (16303 + 12282) * 1048576 / 1e9, ramFreeGB: 20 } };
  const fit = new Function('S', src.match(/function fitCheck[\s\S]*?\r?\n}\r?\n/)[0] + 'return fitCheck')(S);
  const lvl = (ctx) => fit(18.56e9, ctx, { kvPerTok: 52224 }).lvl;   // qwen3-coder 30b, q8_0 cache
  assert.strictEqual(lvl(98304), 'ok');      // 73 tokens/s, 99% on the GPUs
  assert.strictEqual(lvl(114688), 'warn');   // spilled: reads long prompts at about half the speed
  S.hw.reserveGB = reserve('1536,256');
  assert.strictEqual(lvl(114688), 'ok');     // 72 tokens/s with the smaller reserve
  assert.strictEqual(lvl(131072), 'warn');
  reserve(old);
});
