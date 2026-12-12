import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub, STALE_MS } from '../src/hub.js';
import { createMcp } from '../src/mcp.js';

async function start(opts) {
  const hub = createHub(opts);
  const { port } = await hub.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const post = (path, body) =>
    fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const get = async (path) => (await fetch(base + path)).json();
  return { hub, base, post, get };
}
const until = async (fn) => {
  for (let i = 0; i < 200; i++) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 10)); }
  assert.fail('timed out');
};
const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { encoding: 'utf8' }).trim();

test('an event that names itself is applied once, even across a restart', async () => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'sb-')), 'board.db');
  let { hub, post, get } = await start({ dbPath });
  const prompt = { session_id: 'd', hook_event_name: 'UserPromptSubmit', prompt: 'go', prompt_id: 'p1' };
  const tool = { session_id: 'd', hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_use_id: 't1', tool_input: { file_path: '/w/a.js' } };
  for (const body of [prompt, prompt, tool, tool]) await post('/ingest/claude', body);
  await post('/ingest/event', [{ id: 'x1', agent: 'claude', session_id: 'd', type: 'subagent.started' }, { id: 'x1', agent: 'claude', session_id: 'd', type: 'subagent.started' }]);
  let s = (await get('/api/sessions')).sessions[0];
  assert.equal(s.turns, 1, 'a re-delivered prompt is not a second turn');
  assert.equal(s.subagents, 1);
  assert.equal(s.files_count, 1);
  assert.deepEqual(hub.store.get('claude:d').files, ['/w/a.js']);
  assert.equal((await get(`/api/sessions/${encodeURIComponent('claude:d')}/events`)).length, 3);
  await hub.close();
  ({ hub, post, get } = await start({ dbPath }));
  await post('/ingest/claude', prompt);
  assert.equal((await get('/api/sessions')).sessions[0].turns, 1, 'receipts survive a restart');
  // The post-tool event shares the tool_use_id but is its own event.
  await post('/ingest/claude', { ...tool, hook_event_name: 'PostToolUse' });
  assert.equal((await get(`/api/sessions/${encodeURIComponent('claude:d')}/events`)).at(-1).type, 'tool.finished');
  await hub.close();
});

test('a multiple-choice question is one request, answered from the board with the answers filled in', async () => {
  const { hub, post, get } = await start({ localHost: 'laptop' });
  const input = { questions: [
    { question: 'Which fruit?', header: 'Fruit', multiSelect: false, options: [{ label: 'Apple', description: 'red' }, { label: 'Banana' }] },
    { question: 'Toppings?', multiSelect: true, options: [{ label: 'Nuts' }, { label: 'Honey' }] },
  ] };
  const hook = (name, extra = {}) => post('/ingest/claude?host=laptop', { session_id: 'q', hook_event_name: name, tool_name: 'AskUserQuestion', tool_input: input, ...extra });
  await hook('PreToolUse', { tool_use_id: 'u1' });
  const asked = hook('PermissionRequest');
  const s = await until(async () => { const x = (await get('/api/sessions')).sessions[0]; return x.waiting?.decidable && x; });
  await post('/ingest/claude?host=laptop', { session_id: 'q', hook_event_name: 'Notification', notification_type: 'permission_prompt' });
  const now = (await get('/api/sessions')).sessions[0];
  assert.equal(now.requests.length, 1, 'tool call, permission channel and notification are one request');
  assert.equal(now.waiting.kind, 'question');
  assert.deepEqual(now.waiting.questions[0].options[0], { label: 'Apple', description: 'red' });

  assert.equal((await post(`/api/requests/${s.waiting.id}`, { decision: 'answer', answers: {} })).status, 410, 'an empty answer is not sent');
  await post(`/api/requests/${s.waiting.id}`, { decision: 'answer', answers: { 'Which fruit?': 'Banana', 'Toppings?': ['Nuts', 'Honey'] } });
  const out = (await (await asked).json()).hookSpecificOutput.decision;
  assert.equal(out.behavior, 'allow');
  assert.deepEqual(out.updatedInput.answers, { 'Which fruit?': 'Banana', 'Toppings?': 'Nuts, Honey' });
  assert.deepEqual(out.updatedInput.questions, input.questions, 'the original input is passed back intact');
  assert.equal((await get('/api/sessions')).sessions[0].state, 'working');
  await hub.close();
});

test('review shows the session\'s own files; a merged branch settles itself; old sessions are filed away', async () => {
  const repo = mkdtempSync(join(tmpdir(), 'sb-repo-'));
  git(repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'a.txt'), 'one\n');
  writeFileSync(join(repo, 'other.txt'), 'theirs\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'init');
  git(repo, 'checkout', '-qb', 'feature');

  let t = Date.now();
  const { hub, post, get } = await start({ localHost: 'laptop', now: () => t, github: { findPr: async () => undefined } });
  const hook = (id, name, extra = {}) => post('/ingest/claude?host=laptop', { session_id: id, cwd: repo, hook_event_name: name, ...extra });
  await hook('m', 'UserPromptSubmit', { prompt: 'change a' });
  await until(() => hub.store.get('claude:m').start_head);
  await hook('m', 'PreToolUse', { tool_name: 'Edit', tool_use_id: 'e1', tool_input: { file_path: join(repo, 'a.txt') } });
  writeFileSync(join(repo, 'a.txt'), 'two\n');
  writeFileSync(join(repo, 'other.txt'), 'someone else changed this\n');
  await hook('m', 'Stop', { last_assistant_message: 'done' });

  const key = encodeURIComponent('claude:m');
  const mine = await get(`/api/sessions/${key}/diff?scope=session`);
  assert.equal(mine.scope, 'session');
  assert.match(mine.diff, /a\.txt/);
  assert.doesNotMatch(mine.diff, /other\.txt/, 'another session\'s change is left out');
  assert.match((await get(`/api/sessions/${key}/diff`)).diff, /other\.txt/, 'the whole tree is still available');

  assert.equal(await hub.settle(), 0, 'nothing merged yet');
  git(repo, 'commit', '-qam', 'work');
  assert.equal(await hub.settle(), 0, 'committed on its branch is not merged');
  git(repo, 'checkout', '-q', 'main'); git(repo, 'merge', '-q', '--no-ff', '-m', 'merge', 'feature'); git(repo, 'checkout', '-q', 'feature');
  assert.equal(await hub.settle(), 1);
  const s = hub.store.get('claude:m');
  assert.equal(s.state, 'idle');
  assert.equal(s.settled, 'merged');

  await hook('old', 'UserPromptSubmit', { prompt: 'x' });
  await hook('old', 'SessionEnd', {});
  t += STALE_MS + 1;
  assert.equal(await hub.settle(), 1);
  assert.equal(hub.store.get('claude:old').archived, true);
  assert.equal(hub.store.get('claude:m').archived, false, 'only finished sessions are filed away');
  await hub.close();
});

test('the MCP server reads the board and cannot change it', async () => {
  const { hub, base, post } = await start({});
  await post('/ingest/claude', { session_id: 'a', cwd: '/w/api', hook_event_name: 'UserPromptSubmit', prompt: 'build it' });
  await post('/ingest/codex', { session_id: 'b', cwd: '/w/web', hook_event_name: 'Stop', last_assistant_message: 'shipped' });
  const mcp = createMcp({ call: async (path) => (await fetch(base + path)).json() });
  const rpc = async (method, params) => mcp({ jsonrpc: '2.0', id: 1, method, params });
  const tool = async (name, args) => JSON.parse((await rpc('tools/call', { name, arguments: args })).result.content[0].text);

  const init = await rpc('initialize', { protocolVersion: '2025-06-18' });
  assert.equal(init.result.serverInfo.name, 'session-board');
  assert.equal(await mcp({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  const names = (await rpc('tools/list')).result.tools.map((x) => x.name);
  assert.deepEqual(names, ['delivery_status', 'whats_waiting', 'list_sessions', 'get_session', 'wait_for_session']);
  await fetch(base+'/api/delivery',{method:'POST',headers:{origin:base,'content-type':'application/json'},
    body:JSON.stringify({ action:'edit', title:'contract', criteria:'private', cwd:'', keys:[], deps:[] })});
  const delivery = await tool('delivery_status', {});
  assert.equal(delivery.tasks[0].title, 'contract');
  assert.equal(delivery.tasks[0].criteria, undefined);
  assert.ok(!names.some((n) => /approve|allow|answer|ack|send|decide/.test(n)), 'no tool can act for the human');

  assert.deepEqual((await tool('whats_waiting', {})).waiting.map((s) => s.key), ['codex:b']);
  assert.deepEqual((await tool('list_sessions', { state: 'working' })).sessions.map((s) => s.key), ['claude:a']);
  assert.deepEqual((await tool('list_sessions', { repo: 'web' })).sessions.map((s) => s.key), ['codex:b']);
  assert.equal((await tool('get_session', { session: 'b' })).last_message, 'shipped');

  const waiting = tool('wait_for_session', { session: 'claude:a', timeout_seconds: 5 });
  await post('/ingest/claude', { session_id: 'a', hook_event_name: 'Stop', last_assistant_message: 'built' });
  const done = await waiting;
  assert.equal(done.reached, true);
  assert.equal(done.last_message, 'built');
  assert.equal((await tool('wait_for_session', { session: 'a', until: ['failed'], timeout_seconds: 1 })).reached, false);
  assert.equal((await rpc('tools/call', { name: 'get_session', arguments: { session: 'nope' } })).result.isError, true);
  assert.equal((await rpc('nope')).error.code, -32601);
  await hub.close();
});

test('live updates are deltas: the full picture once, then only what changed', async () => {
  const { hub, base, post } = await start({});
  for (const id of ['a', 'b', 'c']) await post('/ingest/claude', { session_id: id, hook_event_name: 'UserPromptSubmit', prompt: id });
  await new Promise((r) => setTimeout(r, 200)); // let the tick for those three pass
  const res = await fetch(base + '/api/stream');
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  const next = async () => {
    for (;;) {
      const i = buf.indexOf('\n\n');
      if (i >= 0) { const msg = JSON.parse(buf.slice(6, i)); buf = buf.slice(i + 2); return msg; }
      const { value } = await reader.read();
      buf += decoder.decode(value);
    }
  };
  const first = await next();
  assert.equal(first.sessions.length, 3, 'a new client gets everything');
  await post('/ingest/claude', { session_id: 'b', hook_event_name: 'Stop', last_assistant_message: 'done' });
  const delta = await next();
  assert.equal(delta.sessions, undefined);
  assert.deepEqual(delta.changed.map((s) => [s.key, s.state]), [['claude:b', 'review']], 'only the session that changed');
  assert.deepEqual(delta.queue, ['claude:b']);
  await post(`/api/sessions/${encodeURIComponent('claude:a')}/archive`, {});
  const gone = await next();
  assert.deepEqual([gone.changed.length, gone.removed], [0, ['claude:a']]);
  await reader.cancel();
  await hub.close();
});

test('one decision for the same request in many sessions; standing rules; drastic commands are kept out of both', async () => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'sb-')), 'board.db');
  let { hub, base, post, get } = await start({ dbPath, localHost: 'laptop' });
  const ask = (id, command) => post('/ingest/claude?host=laptop', { session_id: id, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command } });
  const held = async (n) => until(async () => {
    const ids = (await get('/api/sessions')).sessions.flatMap((s) => s.requests.filter((r) => r.decidable).map((r) => r.id));
    return ids.length === n && ids;
  });
  const pending = ['s1', 's2', 's3'].map((id) => ask(id, 'npm install'));
  const danger = ask('s4', 'rm -rf build');
  const ids = await held(4);
  const s4 = (await get('/api/sessions')).sessions.find((s) => s.session_id === 's4');
  assert.equal(s4.waiting.risky, true);

  const out = await (await post('/api/requests/batch', { ids: ids.filter((id) => id !== s4.waiting.id), decision: 'allow', remember: true })).json();
  assert.deepEqual(out, { decided: 3, rule: { tool: 'Bash', detail: 'npm install', mode: 'exact' } });
  for (const p of pending) assert.equal((await (await p).json()).hookSpecificOutput.decision.behavior, 'allow');

  // The rule answers the next identical request anywhere, with no human involved.
  assert.equal((await (await ask('s9', 'npm install')).json()).hookSpecificOutput.decision.behavior, 'allow');
  const events = await get(`/api/sessions/${encodeURIComponent('claude:s9')}/events`);
  assert.equal(events.at(-1).data.by, 'standing rule');

  // Drastic commands cannot become rules, by either route.
  assert.equal((await post('/api/rules', { tool: 'Bash', detail: 'git push --force' })).status, 400);
  const tried = await (await post('/api/requests/batch', { ids: [s4.waiting.id], decision: 'allow', remember: true })).json();
  assert.deepEqual(tried, { decided: 1, rule: null }, 'allowed this once, not forever');
  await danger;
  assert.equal((await get('/api/rules')).length, 1);
  await hub.close();

  // Rules outlive the hub; deleting one makes the request wait for a human again.
  ({ hub, base, post, get } = await start({ dbPath, localHost: 'laptop' }));
  assert.equal((await (await ask('s10', 'npm install')).json()).hookSpecificOutput.decision.behavior, 'allow');
  await fetch(base + '/api/rules', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tool: 'Bash', detail: 'npm install' }) });
  const waits = ask('s11', 'npm install');
  const [id] = await held(1);
  await post(`/api/requests/${id}`, { decision: 'deny' });
  assert.equal((await (await waits).json()).hookSpecificOutput.decision.behavior, 'deny');
  await hub.close();
});

test('filing is separate from state: seen, snooze that wakes early, and undo', async () => {
  let t = 1_000_000;
  const { hub, post, get } = await start({ now: () => t });
  const hook = (name, extra = {}) => post('/ingest/claude', { session_id: 'f', hook_event_name: name, ...extra });
  const key = encodeURIComponent('claude:f');
  const row = async () => (await get('/api/sessions')).sessions.find((s) => s.session_id === 'f');
  const queue = async () => (await get('/api/sessions')).queue;

  await hook('UserPromptSubmit', { prompt: 'go' });
  t += 1000; await hook('Stop', { last_assistant_message: 'done' });
  assert.equal((await row()).unseen, true);
  t += 1000; await post(`/api/sessions/${key}/seen`, {});
  assert.deepEqual([(await row()).unseen, (await row()).state], [false, 'review'], 'looking at it is not accepting it');
  await post(`/api/sessions/${key}/unseen`, {});
  assert.equal((await row()).unseen, true, 'mark unread');

  // Snooze takes it out of the queue until the time, or until it needs you sooner.
  await post(`/api/sessions/${key}/snooze`, { minutes: 60 });
  assert.deepEqual([await queue(), (await row()).snoozed, (await row()).state], [[], true, 'review']);
  t += 61 * 60_000;
  assert.deepEqual([await queue(), (await row()).snoozed], [['claude:f'], false], 'back when the time is up');
  await post(`/api/sessions/${key}/snooze`, { minutes: 60 });
  t += 1000; await hook('StopFailure', { error: 'server_error' });
  assert.deepEqual([await queue(), (await row()).snoozed], [['claude:f'], false], 'a failure wakes it early');
  await post(`/api/sessions/${key}/snooze`, { minutes: 60 });
  await post(`/api/sessions/${key}/unsnooze`, {});
  assert.equal((await row()).snoozed, false);

  // Every filing action has its reverse.
  await post(`/api/sessions/${key}/ack`, {});
  assert.equal((await row()).state, 'idle');
  await post(`/api/sessions/${key}/unack`, {});
  assert.deepEqual([(await row()).state, (await row()).error], ['failed', 'server_error'], 'undo restores what was acknowledged');
  await post(`/api/sessions/${key}/archive`, {});
  assert.equal(await row(), undefined);
  await post(`/api/sessions/${key}/unarchive`, {});
  assert.equal((await row()).state, 'failed');
  await hub.close();
});

test('a board row stays small; the open session gets the full detail; requests say how they can be answered', async () => {
  const { hub, post, get } = await start({ localHost: 'laptop' });
  const long = 'x'.repeat(5000);
  const hook = (name, extra = {}) => post('/ingest/claude?host=laptop', { session_id: 'r', cwd: '/nowhere', hook_event_name: name, ...extra });
  await hook('UserPromptSubmit', { prompt: long });
  for (let i = 0; i < 300; i++) await hook('PreToolUse', { tool_name: 'Edit', tool_use_id: `e${i}`, tool_input: { file_path: `/nowhere/src/deeply/nested/module-${i}/index.ts` } });
  await hook('Stop', { last_assistant_message: long });
  const row = (await get('/api/sessions')).sessions[0];
  assert.ok(JSON.stringify(row).length < 2500, `row is ${JSON.stringify(row).length} bytes`);
  assert.equal(row.files_count, 300);
  assert.equal(row.files, undefined);
  const detail = await get(`/api/sessions/${encodeURIComponent('claude:r')}/detail`);
  assert.equal(detail.files.length, 300);
  assert.equal(detail.last_message.length, 1200);

  // Not held by us and no way to message it: only its own terminal can answer.
  await post('/ingest/claude?host=laptop', { session_id: 'r', hook_event_name: 'Notification', notification_type: 'permission_prompt' });
  assert.equal((await get('/api/sessions')).sessions[0].waiting.capability, 'terminal');
  const asked = hook('PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'ls' } });
  const live = await until(async () => { const s = (await get('/api/sessions')).sessions[0]; return s.requests.find((r) => r.capability === 'live'); });
  await post(`/api/requests/${live.id}`, { decision: 'allow' });
  await asked;
  await hub.close();
});

test('replay of a real recorded hook sequence (Claude Code 2.1.330, a question answered through the permission channel)', async () => {
  const { readFileSync } = await import('node:fs');
  const lines = readFileSync(new URL('./fixtures/claude-2.1.330-askuserquestion.jsonl', import.meta.url), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const { hub, post, get } = await start({});
  const row = async () => (await get('/api/sessions')).sessions[0];
  const seen = [];
  let asked;
  for (const payload of lines) {
    const sent = post('/ingest/claude', payload);
    if (payload.hook_event_name === 'PermissionRequest') {
      asked = sent; // held open, exactly as it was for the real session
      await until(async () => (await row()).waiting?.decidable);
    } else await sent;
    const s = await row();
    seen.push(`${payload.hook_event_name}:${s.state}${s.waiting ? `(${s.waiting.kind})` : ''}`);
  }
  assert.deepEqual(seen, [
    'UserPromptSubmit:working',
    'PreToolUse:needs_input(question)',
    'PermissionRequest:needs_input(question)',
    'Notification:needs_input(question)',
    'PostToolUse:working',
    'Stop:review',
  ]);
  assert.deepEqual(await (await asked).json(), {}, 'answered in the terminal: the board\'s hold is released with no opinion');
  const s = await row();
  assert.equal(s.turns, 1);
  assert.equal(hub.store.get(s.key).requests.length, 0);
  await hub.close();
});

test('the board will not type into a terminal that is showing a permission or question prompt', async () => {
  const typed = [];
  const { hub, post, get } = await start({ localHost: 'laptop' });
  const hook = (name, extra = {}, q = '') => post(`/ingest/claude?host=laptop${q}`, { session_id: 't', cwd: '/nowhere', hook_event_name: name, ...extra });
  await hook('SessionStart', { source: 'startup' }, '&tmux_socket=/tmp/sock&tmux_pane=%251');
  const row = async () => (await get('/api/sessions')).sessions[0];
  assert.equal((await row()).reply, 'tmux');
  await hook('Notification', { notification_type: 'permission_prompt' });
  assert.deepEqual([(await row()).reply, (await row()).reply_blocked], [null, true]);
  const res = await post(`/api/sessions/${encodeURIComponent('claude:t')}/message`, { text: 'hello' });
  assert.equal(res.status, 409);
  assert.match((await res.json()).error, /would answer it/);
  assert.equal(hub.store.get('claude:t').outgoing, null, 'nothing was recorded as sent');
  await hook('PostToolUse', { tool_name: 'Bash' });
  assert.deepEqual([(await row()).reply, (await row()).reply_blocked], ['tmux', false], 'typing is allowed again once the prompt is gone');
  await hub.close();
});

test('a request held before the hub restarted says so, instead of looking answerable or like any other', async () => {
  const dbPath = join(mkdtempSync(join(tmpdir(), 'sb-')), 'board.db');
  let { hub, post, get } = await start({ dbPath });
  const ask = (command) => post('/ingest/claude', { session_id: 'h', cwd: '/nowhere', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command } });
  await post('/ingest/claude', { session_id: 'h', cwd: '/nowhere', hook_event_name: 'UserPromptSubmit', prompt: 'go' });
  const before = ask('ls');
  await until(async () => (await get('/api/sessions')).sessions[0].waiting?.decidable);
  await hub.close(); // the old process hands its hook back on the way out
  assert.deepEqual(await (await before).json(), {});

  await new Promise((r) => setTimeout(r, 5)); // the new process starts strictly later
  ({ hub, post, get } = await start({ dbPath }));
  let s = (await get('/api/sessions')).sessions[0];
  assert.equal(s.state, 'needs_input', 'still waiting in its terminal');
  assert.equal(s.waiting.decidable, false);
  assert.equal(s.waiting.capability, 'restarted');

  // One asked of this process and handed back is just "terminal".
  const again = ask('pwd');
  const id = await until(async () => (await get('/api/sessions')).sessions[0].requests.find((r) => r.capability === 'live')?.id);
  await post(`/api/requests/${id}`, { decision: 'terminal' });
  await again;
  s = (await get('/api/sessions')).sessions[0];
  assert.deepEqual(s.requests.map((r) => r.capability), ['restarted', 'terminal']);
  await hub.close();
});
