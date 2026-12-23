'use strict';
// data safety, undo, the task list and permissions, without a model or Kilo installed
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'forge-engine-'));
process.env.STUDIO_DATA = path.join(tmp, 'data');
process.env.STUDIO_KILO_CONFIG = path.join(tmp, 'kilo.jsonc');
process.env.USERPROFILE = tmp;   // no Kilo to be found here
const C = require('../core'), E = require('../engine');
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function project(name) {
  const dir = path.join(tmp, name); fs.mkdirSync(dir, { recursive: true });
  const p = { id: name, path: dir, name }; C.db.projects.push(p); return p;
}
const ended = async (c) => { for (let i = 0; i < 100 && (E.isBusy() || c.status === 'running'); i++) await new Promise((r) => setTimeout(r, 200)); };
const runs = (c) => E.log(c.id).events.filter((e) => e.t === 'proc' && e.state === 'started').length;
const loadIn = (dir) => JSON.parse(spawnSync(process.execPath, ['-e', 'console.log=()=>{};const C=require("./core");C.flush();process.stdout.write(JSON.stringify(C.db.projects.map(p=>p.id)));process.exit(0)'], { cwd: path.join(__dirname, '..'), env: { ...process.env, STUDIO_DATA: dir }, encoding: 'utf8' }).stdout);

test('a message sent in task-list mode becomes a list item and runs once', async () => {
  const p = project('list'), c = E.newChat(p.id, 't');
  E.send(c.id, { text: 'add a\nbutton', mode: 'queue' }); await ended(c);
  assert.strictEqual(runs(c), 1);
  assert.strictEqual(c.queue.length, 0);
  assert.match(fs.readFileSync(path.join(p.path, 'QUEUE.md'), 'utf8'), /^- \[ \] add a button$/m);
});

test('a missing project folder stops instead of retrying forever', async () => {
  const p = project('gone'), c = E.newChat(p.id, 't'); fs.rmSync(p.path, { recursive: true });
  E.send(c.id, { text: 'hello' }); await ended(c);
  assert.strictEqual(runs(c), 1); assert.strictEqual(c.status, 'error');
});

test('undo keeps later edits on a side branch', async () => {
  const p = project('repo'), git = (...a) => execFileSync('git', ['-C', p.path, ...a], { encoding: 'utf8' }).trim(), file = path.join(p.path, 'a.txt');
  git('init', '-q', '-b', 'work'); git('config', 'user.name', 't'); git('config', 'user.email', 't@t'); git('config', 'core.autocrlf', 'false');
  fs.writeFileSync(file, 'before'); git('add', '.'); git('commit', '-qm', 'a');
  const c = E.newChat(p.id, 't'); c.lastRun = { base: git('rev-parse', 'HEAD'), branch: 'work' };
  fs.writeFileSync(file, 'my later edit');
  assert.deepStrictEqual(await E.undoRun(c.id), { ok: true });
  assert.strictEqual(fs.readFileSync(file, 'utf8'), 'before');
  assert.strictEqual(git('show', git('branch', '--list', 'vexa-undone/*') + ':a.txt'), 'my later edit');
});

test('chats survive a byte-order mark and a damaged data file', () => {
  const dir = path.join(tmp, 'd'), f = path.join(dir, 'data.json'); fs.mkdirSync(dir);
  fs.writeFileSync(f, '\uFEFF{"projects":[{"id":"mine"}],"chats":[]}');
  assert.deepStrictEqual(loadIn(dir), ['mine']);
  fs.writeFileSync(f, '{"projects":[{"id":"mi');
  assert.deepStrictEqual(loadIn(dir), ['mine']);
  assert.ok(fs.readdirSync(dir).some((x) => x.startsWith('data.json.damaged-')));
});

test('unattended runs never leave Kilo asking, and secrets stay closed', () => {
  const p = C.kiloPermission();
  assert.strictEqual(p.bash['*'], 'allow'); assert.strictEqual(p.bash['git push*'], 'deny');
  assert.strictEqual(p.read['*.env'], 'deny'); assert.strictEqual(p.read['*local-ai.env'], 'allow'); assert.strictEqual(p.external_directory, 'deny');
  fs.writeFileSync(process.env.STUDIO_KILO_CONFIG, '{"permission":{"bash":{"*":"deny"},"external_directory":"allow"}}');
  const own = C.kiloPermission(); assert.strictEqual(own.bash, undefined); assert.strictEqual(own.external_directory, undefined);
});
