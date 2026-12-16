// One file that lets another AI, folder or person carry on: the task, where things stand, and what to do next.
'use strict';
const fs = require('fs');
const path = require('path');
const C = require('./core');
const E = require('./engine');

const MARK = '<!-- made by VEXA Forge -->';

async function build(chat, proj) {
  const root = proj.path, events = E.log(chat.id).events;
  const out = [MARK, '# Handoff: ' + chat.title, '', 'You are taking over unfinished or finished work. Read this whole file, check it against the files, then continue from "Where it stands". Do not redo what is listed as done.', '',
    '- Project: ' + proj.name, '- Model used: ' + chat.model, '- Status: ' + chat.status + ', ' + (chat.sessions || 0) + ' session(s)', ''];
  const section = (title, body) => { if (body && body.trim()) out.push('## ' + title, '', body.trim(), ''); };
  section('What was asked (oldest first)', events.filter((e) => e.t === 'user').map((e, i) => (i + 1) + '. ' + e.text).join('\n'));
  section('Where it stands (PROGRESS.md)', C.readText(path.join(root, 'PROGRESS.md'), 20000));
  section('Decisions already made', C.readText(path.join(root, 'DECISIONS.md'), 8000));
  section('Mistakes not to repeat', C.readText(path.join(root, 'LESSONS.md'), 8000));
  section('Last error', C.readText(path.join(root, 'LAST-ERROR.txt'), 4000));
  const touched = [...new Set(events.filter((e) => e.t === 'tool' && /^(edit|write|patch)/.test(e.tool)).map((e) => String(e.summary || '').replace(/\s+\([^()]*\)$/, '')))].filter(Boolean);
  section('Files the AI changed', touched.map((f) => '- ' + f).join('\n'));
  if (C.isGit(root)) section('Not committed yet (git status)', (await C.git(root, ['status', '--short'])).out.split('\n').slice(0, 60).join('\n'));
  section('The last things the AI said', events.filter((e) => e.t === 'text').slice(-4).map((e) => e.text).join('\n\n').slice(-6000));
  const tests = events.filter((e) => e.t === 'tests').pop();
  section('Last test run', tests && (tests.ok ? 'Passed' : 'FAILED') + '\n\n' + (tests.text || ''));
  return out.join('\n');
}

async function write(chat, proj) {
  const text = await build(chat, proj);
  // never overwrite a HANDOFF.md that somebody else wrote
  const old = C.readText(path.join(proj.path, 'HANDOFF.md'));
  const name = old !== null && !old.startsWith(MARK) ? 'HANDOFF-VEXA.md' : 'HANDOFF.md';
  fs.writeFileSync(path.join(proj.path, name), text);
  return { ok: true, name, text };
}

module.exports = { build, write };
