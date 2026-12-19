import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync, realpathSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHub, DROP_HELD_MAX } from '../src/hub.js';
import { reduce } from '../src/reduce.js';
import { decisions } from '../src/learn.js';
import { createMcp } from '../src/mcp.js';
import { createGitHub } from '../src/github.js';

const BIN = fileURLToPath(new URL('../bin/session-board.js', import.meta.url));
const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const tmp = (p = 'board round11 ') => mkdtempSync(join(tmpdir(), p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const unix = process.platform !== 'win32';

const hubFor = async (options = {}) => {
  const hub = createHub({ dbPath: ':memory:', localHost: 'laptop', github: { findPr: async () => undefined }, ...options });
  const { port } = await hub.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const post = (path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { hub, base, port, post };
};

// --- replies -----------------------------------------------------------------

test('a reply queued for a turn end is not handed to the session when it is resumed a day later', async (t) => {
  const { hub, post } = await hubFor();
  t.after(() => hub.close());
  const hook = (name, extra = {}) => post('/ingest/claude?host=laptop', { session_id: 'q', cwd: '/w/api', hook_event_name: name, ...extra }).then((r) => r.json());
  await hook('UserPromptSubmit', { prompt: 'migrate the schema' });
  const s = hub.store.get('claude:q');
  hub.store.append({ ts: Date.now(), agent: 'claude', session_id: 'q', type: 'human.dispatch', data: { id: 'd1', text: 'also delete the old migrations' } });
  hub.store.append({ ts: Date.now(), agent: 'claude', session_id: 'q', type: 'reply.sent', data: { via: 'hook', text: 'also delete the old migrations' } });
  hub.store.append({ ts: Date.now(), agent: 'claude', session_id: 'q', type: 'reply.queued', data: { text: 'also delete the old migrations' } });
  assert.equal(hub.store.get(s.key).queued.length, 1);
  await hook('SessionEnd', { reason: 'exit' });
  const ended = hub.store.get(s.key);
  assert.deepEqual(ended.queued, []);
  assert.equal(ended.dispatch.state, 'failed', 'the board says it was not handed over');
  await hook('SessionStart', { source: 'resume' });
  await hook('UserPromptSubmit', { prompt: 'something else entirely' });
  const answer = await hook('Stop', { last_assistant_message: 'done' });
  assert.notEqual(answer.decision, 'block');
  assert.doesNotMatch(JSON.stringify(answer), /old migrations/);
});

test('the reducer drops a queued reply when the session ends, is lost or starts again', () => {
  for (const end of [{ type: 'session.ended' }, { type: 'session.lost', data: { reason: 'gone' } }, { type: 'session.started', data: { source: 'resume' } }]) {
    let s = null;
    const ev = (type, data = {}, ts = 1) => { s = reduce(s, { ts, agent: 'claude', session_id: 'x', type, data }); };
    ev('session.started', { source: 'startup' });
    ev('prompt.submitted', { prompt: 'go' });
    ev('human.dispatch', { id: 'd', text: 'then this' });
    ev('reply.sent', { via: 'hook', text: 'then this' });
    ev('reply.queued', { text: 'then this' });
    ev(end.type, end.data || {}, 2);
    assert.deepEqual(s.queued, [], end.type);
    assert.equal(s.dispatch.state, 'failed', end.type);
  }
});

// --- git -----------------------------------------------------------------------

test('the board takes its snapshot without the index lock, so an agent holding it is not in the way', { skip: !unix && 'POSIX' }, async (t) => {
  const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { encoding: 'utf8' }).trim();
  const dir = realpathSync(tmp('sb-r11-'));
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'init');
  writeFileSync(join(dir, 'a.txt'), 'two\n');
  const head = git(dir, 'rev-parse', 'HEAD');
  // The agent's own `git add` is running: it holds the lock. `git stash create`
  // needed the same lock, so either the snapshot or the agent's command failed.
  writeFileSync(join(dir, '.git', 'index.lock'), '');
  const { hub, post } = await hubFor();
  t.after(() => hub.close());
  await post('/ingest/claude?host=laptop', { session_id: 'g', cwd: dir, hook_event_name: 'UserPromptSubmit', prompt: 'go' });
  let baseline = null;
  for (let i = 0; i < 500 && !baseline; i++) { baseline = hub.store.get('claude:g')?.baseline; if (!baseline) await sleep(20); }
  assert.ok(baseline && baseline !== head, 'a snapshot of the uncommitted change was taken');
  assert.equal(git(dir, 'show', `${baseline}:a.txt`), 'two');
  const copies = () => readdirSync(join(dir, '.git')).filter((f) => f.includes('session-board'));
  for (let i = 0; i < 200 && copies().length; i++) await sleep(10); // the turn's own snapshot may still be running
  assert.deepEqual(copies(), [], 'no index copies are left behind');
  assert.equal(readFileSync(join(dir, '.git', 'index.lock'), 'utf8'), '', 'the agent\'s lock is untouched');
});

// --- Codex ---------------------------------------------------------------------

test('a Codex thread known only from Codex itself is not marked lost while Codex runs it', async (t) => {
  let clock = 1_000_000;
  const thread = { id: 'cx1', title: 'Port the importer', cwd: '/w/api', status: 'active', updated: clock };
  const { hub } = await hubFor({ now: () => clock, agents: async () => [{ agent: 'codex', pid: 9, cwd: '/somewhere/else' }],
    codexApp: { poll: async () => ({ threads: [thread], limits: null, live: true }) } });
  t.after(() => hub.close());
  await hub.scanCodex();
  assert.equal(hub.store.get('codex:cx1').state, 'working');
  clock += 10 * 60_000;
  await hub.reconcile();
  await hub.scanCodex();
  assert.equal(hub.store.get('codex:cx1').state, 'working');
});

// --- stopping ------------------------------------------------------------------

test('stopping a session does not teach the board to deny the command it was asking about', async (t) => {
  const { hub, base, post } = await hubFor();
  t.after(() => hub.close());
  const asking = [];
  for (const id of ['s1', 's2', 's3']) {
    await post('/ingest/claude?host=laptop', { session_id: id, cwd: '/w/api', hook_event_name: 'UserPromptSubmit', prompt: 'test it' });
    asking.push(post('/ingest/claude?host=laptop', { session_id: id, cwd: '/w/api', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'npm test' } }));
  }
  for (let i = 0; i < 100 && hub.store.list().filter((s) => s.state === 'needs_input').length < 3; i++) await sleep(10);
  for (const id of ['s1', 's2', 's3']) await post(`/api/sessions/claude%3A${id}/stop`, {}, { origin: base });
  await Promise.all(asking);
  const all = hub.store.list().flatMap((s) => hub.store.events(s.key, 1000));
  assert.equal(decisions(all).records.filter((d) => d.decision === 'deny').length, 0);
  assert.ok(all.some((e) => e.type === 'request.resolved' && e.data.by === 'stop'), 'the stop itself is recorded');
});

// --- MCP -----------------------------------------------------------------------

test('MCP get_session gives the files and the whole last message, and a wait polls one session', async (t) => {
  const { hub, base, post } = await hubFor();
  t.after(() => hub.close());
  const long = 'x'.repeat(500);
  await post('/ingest/claude?host=laptop', { session_id: 'm', cwd: '/w/api', hook_event_name: 'UserPromptSubmit', prompt: long });
  await post('/ingest/claude?host=laptop', { session_id: 'm', cwd: '/w/api', hook_event_name: 'PreToolUse', tool_name: 'Edit', tool_use_id: 'e1', tool_input: { file_path: '/w/api/a.js' } });
  const paths = [];
  const mcp = createMcp({ call: async (path) => { paths.push(path); return (await fetch(base + path)).json(); } });
  const tool = async (name, args) => JSON.parse((await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).result.content[0].text);
  const got = await tool('get_session', { session: 'm' });
  assert.deepEqual(got.files_edited, ['/w/api/a.js']);
  assert.equal(got.last_prompt.length, 500);
  paths.length = 0;
  const waiting = tool('wait_for_session', { session: 'm', timeout_seconds: 3 });
  await sleep(1200);
  await post('/ingest/claude?host=laptop', { session_id: 'm', cwd: '/w/api', hook_event_name: 'Stop', last_assistant_message: 'done' });
  assert.equal((await waiting).reached, true);
  assert.equal(paths.filter((p) => p === '/api/sessions').length, 1, 'the whole board is read once, to find the session');
});

// --- the drop box --------------------------------------------------------------

test('the drop box holds a limited number of requests open', async (t) => {
  const { hub } = await hubFor({ token: 'board-token-0123456789' });
  const dropToken = 'drop-token-0123456789abcd';
  const { port } = await hub.listenDropBox(0, '127.0.0.1', dropToken);
  t.after(() => hub.close());
  const ask = (i) => fetch(`http://127.0.0.1:${port}/ingest/claude?host=box`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${dropToken}` },
    body: JSON.stringify({ session_id: `d${i}`, cwd: '/w', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: `echo ${i}` } }),
  });
  const ac = [];
  for (let i = 0; i < DROP_HELD_MAX; i++) ac.push(ask(i).catch(() => null));
  for (let i = 0; i < 200 && hub.store.list().filter((s) => s.state === 'needs_input').length < DROP_HELD_MAX; i++) await sleep(10);
  const extra = await Promise.race([ask('over').then((r) => r.json()), sleep(3000).then(() => 'held')]);
  assert.deepEqual(extra, {}, 'past the cap the agent is told to ask in its own UI');
});

// --- GitHub --------------------------------------------------------------------

test('GitHub: "no pull request" is remembered for a while, and a rate limit pauses the lookups', async () => {
  let calls = 0;
  let limited = false;
  const fetcher = async (url) => {
    calls += 1;
    if (limited) return { ok: false, status: 403, headers: new Map([['retry-after', '60']]), json: async () => ({}) };
    return { ok: true, status: 200, headers: new Map(), json: async () => [] };
  };
  const gh = createGitHub({ fetcher, exec: async () => null, env: {} });
  for (let i = 0; i < 5; i++) assert.equal(await gh.findPr({ slug: { owner: 'o', repo: 'r' }, branch: 'feat/x' }), null);
  assert.equal(calls, 2, 'one list, one lookup of the branch, then remembered');
  const other = createGitHub({ fetcher, exec: async () => null, env: {} });
  limited = true;
  calls = 0;
  for (let i = 0; i < 5; i++) assert.equal(await other.findPr({ slug: { owner: 'o', repo: 'r' }, branch: 'feat/y' }), undefined);
  assert.ok(calls <= 2, `${calls} requests while rate limited`);
});

// --- the CLI -------------------------------------------------------------------

test('remote refuses to open the board on another machine without a token', async () => {
  const home = tmp();
  writeFileSync(join(home, 'endpoint.json'), JSON.stringify({ url: 'http://127.0.0.1:4590', token: null }));
  const env = { ...process.env, SESSION_BOARD_HOME: home, PATH: '/nonexistent' };
  delete env.SESSION_BOARD_TOKEN;
  const r = await new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, 'remote', 'devbox'], { env });
    let out = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (out += c));
    const kill = setTimeout(() => child.kill(), 10_000);
    child.on('close', (code) => { clearTimeout(kill); resolve({ code, out }); });
  });
  assert.notEqual(r.code, 0);
  assert.match(r.out, /SESSION_BOARD_TOKEN/);
  assert.doesNotMatch(r.out, /Opening the tunnel/);
});

// --- the page ------------------------------------------------------------------

test('page: a second request in the same session, a multi-line command and a hidden drawer are not decided by a quick key', () => {
  const app = readFileSync(join(PUBLIC, 'app.js'), 'utf8');
  assert.match(app, /JSON\.stringify\(\[s\.key, s\.waiting\?\.id/, 'the settle time restarts when the request changes, not only the session');
  assert.match(app, /w\.detail\.includes\('\\n'\)\) continue;/, 'a command over several lines is not batched');
  assert.match(app, /!benchInView\(\)/, 'keys do nothing while the drawer is hidden');
  assert.match(app, /dataset: \{ fold: 'events' \}/, 'folds keep their state by a stable name');
  assert.match(app, /keptUnread/, 'Mark unread stays unread');
});

test('page: the event log and the review verdicts are shown in Chinese', async () => {
  globalThis.localStorage = { getItem: () => 'zh', setItem() {} };
  try {
    const { t } = await import('../public/i18n.js');
    for (const k of ['request.resolved', 'session.started', 'allow', 'deny', 'fail', 'pass', 'The session ended before the reply was handed over']) assert.notEqual(t(k), k, k);
  } finally { delete globalThis.localStorage; }
});
