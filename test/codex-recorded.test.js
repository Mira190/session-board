// Codex behaviour recorded from the real CLI (0.172.0) and replayed here, so
// what was verified stays verified. The recordings and how they were made are
// in test/fixtures/codex-0.172/.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { readFileSync, mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { connect, snapshot, readThread, poller, hookTrust, READ_ONLY } from '../src/codexapp.js';
import { plan, configPath } from '../src/install.js';
import { reviewHooks } from '../src/codexapp.js';
import { CODEX_EVENTS } from '../src/adapters/hooks.js';
import { createHub } from '../src/hub.js';

const FIX = fileURLToPath(new URL('./fixtures/codex-0.172/', import.meta.url));
test('trust is bound to the reviewed hooks and ignores unrelated commands', async () => {
  const path = configPath('codex');
  const hooks = Object.entries(plan('codex', {}, { host:'local' }).hooks).map(([name, groups]) => ({
    source:'user', sourcePath:path, enabled:true, handlerType:'command', eventName:name[0].toLowerCase()+name.slice(1),
    command:groups[0].hooks[0].command, timeoutSec:groups[0].hooks[0].timeout, key:path+':'+name,
    currentHash:'sha256:'+'a'.repeat(64), trustStatus:'untrusted',
  }));
  const other = { ...hooks[0], command:'other', key:path+':other' };
  let writes = 0;
  const options = { launch: () => fakeServer({
    'hooks/list': () => ({data:[{hooks:[...hooks,other]}]}),
    'config/batchWrite': ({edits}) => {
      writes++;
      assert.equal(edits[0].keyPath,'hooks.state');
      assert.deepEqual(Object.keys(edits[0].value),hooks.map(h => h.key));
      hooks.forEach(h => { h.trustStatus = 'trusted'; });
    },
  }) };
  const read = digest => reviewHooks('local', digest, options);
  const first = await read();
  hooks[0].currentHash = 'sha256:'+'b'.repeat(64);
  await assert.rejects(read(first.digest), /changed/);
  assert.equal(writes,0);
  assert.equal((await read((await read()).digest)).pending,0);
  assert.equal(writes,1);
});
const app = JSON.parse(readFileSync(join(FIX, 'app-server.json'), 'utf8'));
const hookLines = readFileSync(join(FIX, 'hooks.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

// A stand-in for `codex app-server`: one JSON message per line.
function fakeServer(handlers, seen = []) {
  const child = new EventEmitter();
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.kill = () => child.emit('close');
  let buf = '';
  child.stdin.on('data', (c) => {
    buf += c;
    for (let i; (i = buf.indexOf('\n')) >= 0;) {
      const msg = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
      seen.push(msg.method);
      if (msg.id == null) continue;
      const out = handlers[msg.method]?.(msg.params);
      child.stdout.write(`${JSON.stringify(out?.error ? { id: msg.id, error: out.error } : { id: msg.id, result: out ?? {} })}\n`);
    }
  });
  return child;
}

// A stand-in for `codex app-server proxy`: the daemon's WebSocket, byte for
// byte, on stdio. Unmasks the client's frames and answers with unmasked ones.
function fakeDaemon(handlers, seen = []) {
  const child = new EventEmitter();
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.kill = () => child.emit('close');
  let buf = Buffer.alloc(0);
  let open = false;
  const send = (obj) => {
    const p = Buffer.from(JSON.stringify(obj));
    const all = Buffer.concat([p.length < 126 ? Buffer.from([0x81, p.length]) : Buffer.from([0x81, 126, p.length >> 8, p.length & 255]), p]);
    // Split across writes, as a pipe may deliver it.
    child.stdout.write(all.subarray(0, 3)); child.stdout.write(all.subarray(3));
  };
  child.stdin.on('data', (c) => {
    buf = Buffer.concat([buf, c]);
    if (!open) {
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      assert.match(buf.subarray(0, end).toString(), /^GET \/ HTTP\/1\.1\r\n[\s\S]*Upgrade: websocket[\s\S]*Sec-WebSocket-Key: /);
      buf = buf.subarray(end + 4); open = true;
      child.stdout.write('HTTP/1.1 101 Switching Protocols\r\nconnection: Upgrade\r\nupgrade: websocket\r\n\r\n');
    }
    while (buf.length >= 6) {
      let n = buf[1] & 127; let at = 2;
      if (n === 126) { n = buf.readUInt16BE(2); at = 4; }
      assert.ok(buf[1] & 0x80, 'client frames are masked');
      if (buf.length < at + 4 + n) return;
      const mask = buf.subarray(at, at + 4);
      const data = Buffer.from(buf.subarray(at + 4, at + 4 + n));
      for (let i = 0; i < n; i++) data[i] ^= mask[i & 3];
      buf = buf.subarray(at + 4 + n);
      const msg = JSON.parse(data.toString());
      seen.push(msg.method);
      if (msg.id == null) continue;
      const out = handlers[msg.method]?.(msg.params);
      send(out?.error ? { id: msg.id, error: out.error } : { id: msg.id, result: out ?? {} });
    }
  });
  return child;
}

const replay = (prefix, extra = {}) => ({
  initialize: () => app[`${prefix}_initialize`],
  'thread/list': () => app[`${prefix}_thread_list`],
  'account/rateLimits/read': () => app[`${prefix}_rate_limits`],
  ...extra,
});

test('only the daemon knows which Codex threads are running; a separate app-server sees them all as not loaded', () => {
  const live = app.daemon_thread_list.data.map((t) => readThread(t, app.daemon_thread_list.readStates));
  const saved = app.private_thread_list.data.map((t) => readThread(t, app.private_thread_list.readStates));
  assert.deepEqual(live.map((t) => [t.status, t.waiting]), [['active', 'permission'], ['idle', null], ['notLoaded', null], ['notLoaded', null]]);
  assert.ok(saved.every((t) => t.status === 'notLoaded'), 'the same threads, read at the same moment by a separate app-server');
  // The terminal UI registers its threads under source "vscode"; it is still the terminal.
  assert.deepEqual([...new Set(live.map((t) => t.client))], ['cli']);
  assert.ok(live.every((t) => t.unread === false), 'firstUnread: null means read');
  assert.equal(readThread({ id: 'e', source: 'exec', originator: 'codex_exec' }, { e: { firstUnread: { type: 'turn', turnId: 'x' }, revision: 'r' } }).unread, true);
  assert.equal(app.daemon_rate_limits.error.message, 'codex account authentication required to read rate limits');
});

test('the board reads the Codex daemon through `codex app-server proxy` and shows its live waiting state', async () => {
  const seen = [];
  let launched;
  const conn = connect({ daemon: true, launch: (cmd, args) => { launched = [cmd, ...args]; return fakeDaemon(replay('daemon'), seen); } });
  assert.deepEqual(launched, ['codex', 'app-server', 'proxy']);
  const hub = createHub({ localHost: 'laptop', codexApp: { poll: () => snapshot(conn) } });
  await hub.listen(0, '127.0.0.1');
  assert.deepEqual(await hub.scanCodex(), { threads: 4, limits: false, live: true });
  const s = hub.store.get('codex:01a22a43-e6ed-7030-8030-b266db6c73a7');
  assert.deepEqual([s.requests[0]?.kind, s.client, s.cwd], ['permission', 'cli', '/home/dev/src/web']);
  assert.deepEqual(seen, ['initialize', 'initialized', 'thread/list', 'account/rateLimits/read']);
  conn.close();
  await hub.close();
});

test('polling never sends anything that could load, resume or lock a thread', async () => {
  assert.deepEqual([...READ_ONLY].sort(), ['account/rateLimits/read', 'hooks/list', 'initialize', 'thread/list']);
  const seen = [];
  const conn = connect({ launch: () => fakeServer({ ...replay('private'), 'thread/resume': () => ({}) }, seen) });
  await assert.rejects(conn.call('thread/resume', { threadId: 'x' }), /not a read-only method/);
  await assert.rejects(conn.call('thread/read', { threadId: 'x' }), /not a read-only method/);
  for (let i = 0; i < 3; i++) assert.ok(await snapshot(conn));
  assert.deepEqual([...new Set(seen)], ['initialize', 'initialized', 'thread/list', 'account/rateLimits/read']);
  conn.close();
});

test('the poller prefers the daemon, falls back to a private server, and moves over when a daemon appears', async () => {
  let socket = false; let daemonWorks = true; let clock = 0;
  const opened = [];
  const open = ({ daemon }) => {
    opened.push(daemon ? 'daemon' : 'private');
    if (daemon && !daemonWorks) {
      // `codex app-server proxy` with no daemon behind its socket: it exits.
      const c = new EventEmitter();
      c.stdin = new PassThrough(); c.stdout = new PassThrough(); c.kill = () => {};
      setImmediate(() => c.emit('close'));
      return connect({ daemon, launch: () => c });
    }
    return connect({ daemon, launch: () => (daemon ? fakeDaemon(replay('daemon')) : fakeServer(replay('private'))) });
  };
  const p = poller({ open, socket: '/x.sock', exists: () => socket, now: () => clock, retryMs: 60_000 });
  assert.equal((await p.poll()).live, false, 'no daemon: a private server');
  assert.equal((await p.poll()).live, false);
  socket = true;
  assert.equal((await p.poll()).live, true, 'a daemon started (someone opened Codex): read it from now on');
  assert.equal((await p.poll()).live, true);
  assert.deepEqual(opened, ['private', 'daemon']);
  // The daemon died and left its socket behind: fall back, retry once a minute.
  p.close(); daemonWorks = false; opened.length = 0;
  assert.equal((await p.poll()).live, false);
  clock += 30_000;
  assert.equal((await p.poll()).live, false);
  assert.deepEqual(opened, ['daemon', 'private'], 'not retried within the minute');
  clock += 31_000; daemonWorks = true;
  assert.equal((await p.poll()).live, true);
  p.close();
});

test('session-board\'s Codex hooks as Codex lists them: every event accepted, no timeout clamped, untrusted until /hooks', async () => {
  const listed = app.hooks_list.data[0];
  assert.deepEqual([listed.warnings, listed.errors], [[], []]);
  const conn = connect({ launch: () => fakeServer({ initialize: () => ({}), 'hooks/list': () => app.hooks_list }) });
  const trust = await hookTrust(conn, '/home/dev/src/api');
  conn.close();
  const camel = (e) => e[0].toLowerCase() + e.slice(1);
  assert.deepEqual(trust.map((h) => h.event).sort(), CODEX_EVENTS.map(camel).sort());
  assert.ok(trust.every((h) => h.trust === 'untrusted'));
  // What the installer writes today is still what was verified.
  const planned = plan('codex', {}, { url: 'http://127.0.0.1:4590', host: 'laptop' }).hooks;
  for (const h of trust) {
    const event = CODEX_EVENTS.find((e) => camel(e) === h.event);
    assert.equal(planned[event][0].hooks[0].type, 'command');
    assert.equal(planned[event][0].hooks[0].timeout, h.timeout, `${event} timeout`);
  }
});

test('recorded Codex hook payloads map to board events; the daemon\'s terminal is never taken as the session\'s', async () => {
  // Recorded from a terminal UI in tmux pane %2. Codex ran every hook from its
  // shared daemon, whose environment named pane %1.
  const ui = hookLines.filter((l) => l.how.startsWith('terminal UI'));
  assert.ok(ui.length >= 8 && ui.every((l) => l.env.TMUX_PANE === '%1'));
  const hub = createHub({ localHost: 'laptop' });
  const { port } = await hub.listen(0, '127.0.0.1');
  for (const { payload, env } of hookLines) {
    // Sent as a bridge that still forwarded its environment would send it.
    const q = new URLSearchParams({ host: 'laptop', tmux_socket: env.TMUX.split(',')[0], tmux_pane: env.TMUX_PANE });
    const r = await fetch(`http://127.0.0.1:${port}/ingest/codex?${q}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) });
    assert.equal(r.status, 200);
  }
  assert.deepEqual([...new Set(hookLines.map((l) => l.payload.hook_event_name))].sort(),
    ['Interrupt', 'PermissionRequest', 'PostToolUse', 'PreToolUse', 'SessionEnd', 'SessionStart', 'Stop', 'UserPromptSubmit']);
  const key = `codex:${ui[0].payload.session_id}`;
  const s = hub.store.get(key);
  assert.equal(s.tmux, null, 'no terminal recorded for a Codex session');
  assert.equal(s.cwd, '/home/dev/src/web');
  // A failed command carries no exit status in Codex's payload: the outcome is unknown, not "ok".
  const failed = hub.store.events(key, 500).find((e) => e.type === 'tool.finished' && /nonexistent/.test(JSON.stringify(e.data.input)));
  assert.ok(failed);
  assert.equal(failed.data.ok, undefined);
  await hub.close();
});

test('the hook bridge reports tmux for Claude Code only', async () => {
  const got = [];
  const srv = createServer((req, res) => { got.push(new URL(req.url, 'http://x')); req.resume(); req.on('end', () => res.end('{}')); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${srv.address().port}`;
  const BIN = fileURLToPath(new URL('../bin/session-board.js', import.meta.url));
  const run = (agent) => new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, 'hook', agent, '--url', url, '--host', 'laptop'],
      { env: { ...process.env, TMUX: '/tmp/tmux-1000/default,1,0', TMUX_PANE: '%1', CLAUDE_CODE_REMOTE_SESSION_ID: '' }, stdio: ['pipe', 'ignore', 'ignore'] });
    child.on('close', resolve);
    child.stdin.end(JSON.stringify({ session_id: 's', hook_event_name: 'Stop' }));
  });
  await run('codex');
  await run('claude');
  srv.close();
  assert.deepEqual(got.map((u) => [u.pathname, u.searchParams.get('tmux_pane')]), [['/ingest/codex', null], ['/ingest/claude', '%1']]);
});

// Runs only where a real Codex is installed: the commands and flags the board
// relies on are still there.
test('the installed Codex CLI still has every command and flag the board uses', { skip: spawnSync('codex', ['--version']).status !== 0 }, () => {
  const help = (...args) => spawnSync('codex', [...args, '--help'], { encoding: 'utf8' }).stdout;
  assert.match(help('queue'), /--thread <THREAD>[\s\S]*--message <TEXT>[\s\S]*--resume/);
  assert.match(help('exec', 'resume'), /\[SESSION_ID\] \[PROMPT\]/);
  assert.match(help('app-server', 'proxy'), /Proxy stdio bytes to the running app-server control socket/);
  assert.match(help('app-server'), /generate-json-schema/);
});

test('a reply Codex queued but could not start is shown as held, not as sent', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-codex-'));
  let output;
  const hub = createHub({ localHost: 'laptop', queueCodex(cmd, args, opts, cb) {
    assert.equal(cmd, 'codex');
    assert.deepEqual(args.slice(0,4), ['queue','--thread','q1','--message']);
    cb(null, output, '');
  } });
  const { port } = await hub.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  try {
    await fetch(`${base}/ingest/codex?host=laptop`, { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ session_id: 'q1', cwd: dir, hook_event_name: 'Stop', last_assistant_message: 'done' }) });
    const send = async (text, out) => {
      output = out;
      return (await fetch(`${base}/api/sessions/codex:q1/message`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text }) })).json();
    };
    // Codex 0.172 with a daemon running, and without one.
    assert.equal((await send('one', 'Queued message 01a2 for thread q1.\n')).via, 'queue');
    assert.equal((await send('two', 'Warning: message was queued, but could not resume thread q1: start a local daemon or specify a server with --remote\nQueued message 01a3 for thread q1.\n')).via, 'queue-held');
    assert.equal(hub.store.get('codex:q1').outgoing.via, 'queue-held');
    assert.equal(hub.snapshot().sessions.find(s=>s.key==='codex:q1').delivery_issue,true);
    await fetch(base+'/ingest/codex?host=laptop', { method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify({ session_id:'gone', cwd:join(dir,'gone'), hook_event_name:'Stop' }) });
    const missing = await fetch(base+'/api/sessions/codex:gone/message', { method:'POST',
      headers:{'content-type':'application/json'}, body:JSON.stringify({ text:'must not run here' }) });
    assert.equal(missing.status,409);
    assert.match((await missing.json()).error,/directory unavailable/);
  } finally {
    await hub.close();
  }
});

test('doctor reports whether Codex has trusted the installed hooks', async () => {
  const { checkAgents } = await import('../src/doctor.js');
  const run = async (bin) => ({ ok: true, out: `${bin} 1.0.0` });
  const hooks = () => ({ installed: true, url: 'http://127.0.0.1:4590', path: '/x/hooks.json' });
  const codexRow = async (trust) => (await checkAgents({ url: 'http://127.0.0.1:4590', run, hooks, trust })).find((r) => r.id === 'hooks:codex');
  assert.equal((await codexRow(async () => [{ trust: 'trusted' }, { trust: 'trusted' }])).status, 'ok');
  const untrusted = await codexRow(async () => [{ trust: 'trusted' }, { trust: 'untrusted' }]);
  assert.equal(untrusted.status, 'fail');
  assert.equal(untrusted.vars.n, 1);
  assert.equal((await codexRow(async () => [])).status, 'fail');
  assert.equal((await codexRow(async () => null)).status, 'ok'); // could not ask: not a failure
});
