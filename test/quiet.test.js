// Interruptions the human can turn down, and states that should not claim
// "done" too early: muting, permission modes, and subagents outliving a turn.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reduce } from '../src/reduce.js';
import { fromHook } from '../src/adapters/hooks.js';
import { createNotifier } from '../src/notify.js';
import { createHub } from '../src/hub.js';

let clock = 1000;
const run = (id, steps, start) =>
  steps.reduce((s, [hook_event_name, extra]) => {
    clock += 1000;
    return fromHook('claude', { session_id: id, cwd: '/w/api', hook_event_name, ...extra }, { now: clock }).reduce(reduce, s);
  }, start);

test('the permission mode the hooks report is kept, and the latest one wins', () => {
  let s = run('m', [['SessionStart', { source: 'startup', permission_mode: 'default' }]]);
  assert.equal(s.permission_mode, 'default');
  s = run('m', [['UserPromptSubmit', { prompt: 'go', permission_mode: 'bypassPermissions' }]], s);
  assert.equal(s.permission_mode, 'bypassPermissions');
  s = run('m', [['PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } }]], s);
  assert.equal(s.permission_mode, 'bypassPermissions', 'an event without a mode does not erase it');
});

test('a turn that ends while subagents still run is not done until they finish', () => {
  let s = run('h', [
    ['UserPromptSubmit', { prompt: 'research' }],
    ['SubagentStart', { agent_type: 'Explore' }],
    ['SubagentStart', { agent_type: 'Explore' }],
    ['Stop', { last_assistant_message: 'waiting on helpers' }],
  ]);
  assert.equal(s.state, 'working');
  assert.equal(s.helpers_pending, true);
  s = run('h', [['SubagentStop', { agent_type: 'Explore' }]], s);
  assert.equal(s.state, 'working', 'one helper is still going');
  s = run('h', [['SubagentStop', { agent_type: 'Explore' }]], s);
  assert.equal(s.state, 'review');
  assert.equal(s.helpers_pending, false);

  // Helpers that finish inside the turn change nothing about the usual flow.
  s = run('h2', [
    ['UserPromptSubmit', { prompt: 'x' }],
    ['SubagentStart', {}], ['SubagentStop', {}],
    ['Stop', {}],
  ]);
  assert.equal(s.state, 'review');
  // A new prompt clears a pending "done when helpers finish".
  s = run('h3', [['UserPromptSubmit', { prompt: 'x' }], ['SubagentStart', {}], ['Stop', {}], ['UserPromptSubmit', { prompt: 'more' }], ['SubagentStop', {}]]);
  assert.equal(s.state, 'working');
  assert.equal(s.helpers_pending, false);
});

test('a muted session is never pushed, and unmuting does not replay what was missed', async () => {
  const sent = [];
  const n = createNotifier({ env: { SESSION_BOARD_NTFY: 'https://ntfy.example/t' }, fetcher: async (url, o) => sent.push(o), isPresent: () => false, delayMs: 0 });
  const s = (over) => ({ key: 'a', session_id: 'a', title: 'a', state: 'needs_input', since: 1, waiting: { kind: 'permission' }, ...over });
  n.consider(s({ muted: true }));
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(sent.length, 0);
  n.consider(s({ muted: false }));
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(sent.length, 0, 'the same request is not pushed late');
  n.consider(s({ muted: false, since: 2 }));
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(sent.length, 1, 'something new after unmuting is pushed');
});

test('muting a session or a whole project through the API, kept across restarts', async () => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'sb-')), 'board.db');
  const pushed = [];
  const notifier = { consider: (s) => pushed.push(s) };
  let hub = createHub({ dbPath, notifier });
  let { port } = await hub.listen(0, '127.0.0.1');
  let base = `http://127.0.0.1:${port}`;
  const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const hook = (id, cwd, name, extra) => post('/ingest/claude', { session_id: id, cwd, hook_event_name: name, permission_mode: 'acceptEdits', ...extra });
  const row = async (key) => (await (await fetch(base + '/api/sessions')).json()).sessions.find((s) => s.key === key);

  await hook('a', '/w/api', 'UserPromptSubmit', { prompt: 'one' });
  await hook('b', '/w/web', 'UserPromptSubmit', { prompt: 'two' });
  assert.equal((await row('claude:a')).permission_mode, 'acceptEdits');
  assert.equal((await row('claude:a')).project, 'api');

  await post(`/api/sessions/${encodeURIComponent('claude:a')}/mute`, {});
  assert.equal((await row('claude:a')).muted_by, 'session');
  assert.equal((await row('claude:b')).muted, false);

  assert.deepEqual(await (await post('/api/mutes', { project: 'web', muted: true })).json(), { projects: ['web'] });
  assert.equal((await row('claude:b')).muted_by, 'project');
  // New sessions in a muted project are muted from their first event, for the notifier too.
  await hook('c', '/w/web', 'UserPromptSubmit', { prompt: 'three' });
  assert.equal((await row('claude:c')).muted, true);
  assert.equal(pushed.filter((s) => s.key === 'claude:c').every((s) => s.muted), true);
  assert.equal(pushed.filter((s) => s.key === 'claude:a').at(-1).muted, true);

  // Muted sessions still queue: they need the human, just not loudly.
  await hook('c', '/w/web', 'Stop', {});
  assert.ok((await (await fetch(base + '/api/sessions')).json()).queue.includes('claude:c'));

  await hub.close();
  hub = createHub({ dbPath, notifier });
  ({ port } = await hub.listen(0, '127.0.0.1'));
  base = `http://127.0.0.1:${port}`;
  assert.equal((await row('claude:a')).muted_by, 'session');
  assert.equal((await row('claude:b')).muted_by, 'project');
  await post('/api/mutes', { project: 'web', muted: false });
  await post(`/api/sessions/${encodeURIComponent('claude:a')}/unmute`, {});
  assert.equal((await row('claude:b')).muted, false);
  assert.equal((await row('claude:a')).muted, false);
  assert.equal((await post('/api/mutes', {})).status, 400);
  await hub.close();
});
