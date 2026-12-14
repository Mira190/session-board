// Round-5 review: each hole found is pinned by a test that fails without its fix.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub } from '../src/hub.js';
import { Store } from '../src/store.js';
import { lsRemote, remoteOf } from '../src/cloudgit.js';
import { createMcp, waitSeconds } from '../src/mcp.js';
import { writeConfig, installStatusline } from '../src/install.js';

const temp = (p) => mkdtempSync(join(tmpdir(), p));

async function start(opts = {}) {
  const hub = createHub({ localHost: 'laptop', ...opts });
  const { port } = await hub.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { hub, base, post };
}

test('a repository whose origin looks like an option is never handed to git as one', async () => {
  const dir = temp('sb-opt-');
  const marker = join(dir, 'ran');
  const evil = `--upload-pack=touch ${marker}; false`;
  assert.equal(await lsRemote(evil), null);
  assert.equal(existsSync(marker), false, 'the command in the URL did not run');
  const repo = join(dir, 'repo');
  execFileSync('git', ['init', '-q', repo]);
  execFileSync('git', ['-C', repo, 'config', 'remote.origin.url', evil]);
  assert.equal(await remoteOf(repo), null, 'such an origin is not offered for scanning');
});

test('a message that starts with "-" is sent as the message, not as an option', async (t) => {
  const launched = [];
  const { hub, post } = await start({ launch: (...a) => launched.push(a) });
  t.after(() => hub.close());
  const dir = temp('sb-dash-');
  hub.ingest([{ agent: 'claude', session_id: 'h1', host: 'laptop', cwd: dir, ts: Date.now(), type: 'session.imported', data: { title: 'x' } }]);
  const key = encodeURIComponent(hub.store.list()[0].key);
  const res = await post(`/api/sessions/${key}/message`, { text: '- fix the tests' });
  assert.equal(res.status, 200, await res.clone().text());
  assert.deepEqual(launched[0][1], ['-p', '--resume', 'h1', '--', '- fix the tests']);
});

test('a report the reducer refuses is not written, and a bad row already in the log does not stop start-up', () => {
  const path = join(temp('sb-store-'), 'board.db');
  const store = new Store(path);
  store.append({ agent: 'claude', session_id: 'a', ts: 1, type: 'session.started' });
  const before = store.lastId;
  assert.throws(() => store.append({ agent: 'claude', session_id: 'a', ts: 2, type: 'files.attributed', data: { files: 5 } }));
  assert.equal(store.lastId, before, 'nothing was recorded');
  // A row written by an older version, before append checked.
  store.record(3, 'claude:a', 'files.attributed', JSON.stringify({ agent: 'claude', session_id: 'a', ts: 3, type: 'files.attributed', data: { files: 5 } }));
  store.append({ agent: 'claude', session_id: 'a', ts: 4, type: 'subagent.started' });
  store.db.close();
  const again = new Store(path, { version: 'a-new-version' }); // forces a full replay
  assert.ok(again.get('claude:a'), 'the board starts and still has the session');
  assert.equal(again.skipped, 1);
  again.db.close();
});

test('one malformed event in a batch is dropped and the rest are taken', async (t) => {
  const { hub, post } = await start();
  t.after(() => hub.close());
  const ok = { agent: 'claude', session_id: 'b', type: 'subagent.started' };
  const bad = { agent: 'claude', session_id: 'b', type: 'files.attributed', data: { files: 5 } };
  assert.deepEqual(await (await post('/ingest/event', [bad, ok])).json(), { accepted: 1 });
  assert.ok(hub.store.get('claude:b'));
});

test('a cloud session never makes the hub run git in a folder on this machine', async (t) => {
  const repo = temp('sb-victim-');
  execFileSync('git', ['init', '-q', '-b', 'local-secret-branch', repo]);
  execFileSync('git', ['-C', repo, '-c', 'user.name=x', '-c', 'user.email=x@x', 'commit', '-q', '--allow-empty', '-m', 'x']);
  const hub = createHub({ localHost: 'laptop' });
  await hub.listen(0, '127.0.0.1');
  t.after(() => hub.close());
  const TOKEN = 'a-long-drop-box-token';
  const drop = await hub.listenDropBox(0, '127.0.0.1', TOKEN);
  await fetch(`http://127.0.0.1:${drop.port}/ingest/event`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
    body: JSON.stringify({ agent: 'claude', session_id: 'remote1', cwd: repo, type: 'subagent.started' }),
  });
  await new Promise((r) => setTimeout(r, 300));
  const s = hub.store.list().find((x) => x.session_id === 'remote1');
  assert.ok(s);
  assert.notEqual(s.branch, 'local-secret-branch');
});

test('a cloud session that goes back to working is shown working again', async (t) => {
  const { hub, post } = await start();
  t.after(() => hub.close());
  const send = (b) => post('/ingest/cloud', [{ id: 'session_01ABCDEFGH0002', title: 'c', status_bucket: b }]);
  const state = () => hub.store.list().find((x) => x.cloud_id)?.state;
  await send('WORKING');
  assert.equal(state(), 'working');
  await send('COMPLETED');
  assert.notEqual(state(), 'working');
  await send('WORKING');
  assert.equal(state(), 'working');
});

test('what the hub keeps per session is let go once the session is archived', async (t) => {
  const { hub, post } = await start();
  t.after(() => hub.close());
  hub.ingest([{ agent: 'claude', session_id: 'm', host: 'laptop', ts: Date.now(), type: 'session.started' }]);
  await post('/ingest/status', { session_id: 'm', context_window: { used_percentage: 40 } });
  assert.equal(hub.prune().contextPct, 1, 'kept while the session is live');
  await post(`/api/sessions/${encodeURIComponent('claude:m')}/archive`, {});
  assert.equal(hub.prune().contextPct, 0);
});

test('the MCP server answers a malformed line and an unreadable timeout instead of failing', async () => {
  const mcp = createMcp({ call: async () => ({ sessions: [], now: Date.now() }) });
  assert.equal((await mcp(null)).error.code, -32600);
  assert.equal((await mcp([])).error.code, -32600);
  assert.deepEqual(['abc', undefined, null, 0, 30, 9999].map(waitSeconds), [60, 60, 1, 1, 30, 600]);
});

test('the agent config file is replaced whole and its first backup is kept', () => {
  const dir = temp('sb-cfg-');
  const path = join(dir, 'settings.json');
  writeFileSync(path, '{"mine":true}\n');
  writeConfig(path, { mine: true, hooks: 1 });
  writeConfig(path, { mine: true, hooks: 2 });
  assert.deepEqual(JSON.parse(readFileSync(`${path}.session-board.bak`, 'utf8')), { mine: true }, 'the backup is the user\'s original');
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')), { mine: true, hooks: 2 });
  assert.deepEqual(readdirSync(dir).filter((f) => f.endsWith('.tmp')), [], 'no temporary file is left');
});

test('wrapping the status line keeps the user\'s other status line settings', () => {
  const path = join(temp('sb-sl-'), 'settings.json');
  writeFileSync(path, JSON.stringify({ statusLine: { type: 'command', command: 'mine.sh', padding: 2 } }));
  let kept = null;
  const io = { path, remember: (c) => { kept = c; }, forget: () => { kept = null; }, original: () => kept };
  installStatusline(io);
  assert.equal(JSON.parse(readFileSync(path, 'utf8')).statusLine.padding, 2);
  installStatusline({ ...io, remove: true });
  assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).statusLine, { type: 'command', command: 'mine.sh', padding: 2 });
});
