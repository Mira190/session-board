import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { createServer } from 'node:http';
import { mkdtempSync, writeFileSync, readFileSync, mkdirSync, statSync, chmodSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHub } from '../src/hub.js';
import { testPush, createNotifier, headerText, pushTitle } from '../src/notify.js';
import { createSettings } from '../src/settings.js';
import { Store } from '../src/store.js';
import { transcriptTail } from '../src/transcripts.js';
import { groupTasks } from '../src/tasks.js';
import { runOnce } from '../src/triage.js';
import { diffPath } from '../public/review.js';

const BIN = fileURLToPath(new URL('../bin/session-board.js', import.meta.url));
const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const tmp = (p = 'board round10 ') => mkdtempSync(join(tmpdir(), p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const unix = process.platform !== 'win32';
const fromRfc2047 = (t) => { const m = /^=\?UTF-8\?B\?(.*)\?=$/.exec(t); return m ? Buffer.from(m[1], 'base64').toString('utf8') : t; };
const mode = (p) => statSync(p).mode & 0o777;

// A local stand-in for ntfy that records what arrives.
async function catcher() {
  const got = [];
  const srv = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => { got.push({ url: req.url, headers: req.headers, body }); res.end('ok'); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { got, port: srv.address().port, close: () => srv.close() };
}

// --- the status line bridge --------------------------------------------------

test('a status line that ignores its input, or never ends, does not break or hold up the bridge', { skip: !unix && 'shell commands' }, async () => {
  const home = tmp();
  const run = (command, input) => new Promise((resolve) => {
    writeFileSync(join(home, 'statusline.json'), JSON.stringify({ command }));
    const t0 = Date.now();
    const child = spawn(process.execPath, [BIN, 'statusline'], { env: { ...process.env, SESSION_BOARD_HOME: home, SESSION_BOARD_URL: 'http://127.0.0.1:9' } });
    let out = '';
    let err = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (err += c));
    child.stdin.on('error', () => {});
    child.stdin.end(input);
    child.on('close', (code) => resolve({ code, out, err, ms: Date.now() - t0 }));
  });
  // Bigger than a pipe holds: `echo` has exited long before it is written.
  const big = JSON.stringify({ session_id: 's', pad: 'x'.repeat(1 << 20) });
  const echo = await run('echo mine', big);
  assert.equal(echo.code, 0, echo.err);
  assert.match(echo.out, /mine/);
  assert.doesNotMatch(echo.err, /EPIPE/);
  const hang = await run(`exec "${process.execPath}" -e "setTimeout(() => {}, 60000)"`, '{}');
  assert.ok(hang.ms < 8000, `the bridge waited ${hang.ms} ms for a status line that never ends`);
});

// --- phone pushes ------------------------------------------------------------

test('a push title in Chinese arrives as words, not percent signs', async () => {
  assert.equal(headerText('Needs permission: api'), 'Needs permission: api');
  assert.equal(fromRfc2047(headerText('要权限：修复登录')), '要权限：修复登录');
  assert.doesNotMatch(headerText('a\r\nX-Injected: 1'), /[\r\n]/);

  const ntfy = await catcher();
  try {
    const n = createNotifier({ env: { SESSION_BOARD_NTFY: `http://127.0.0.1:${ntfy.port}/t`, SESSION_BOARD_LANG: 'zh' }, delayMs: 0 });
    n.consider({ key: 'k', session_id: 'k', title: '修复登录', title_manual: true, repo: 'api', state: 'needs_input', since: 1, waiting: { kind: 'permission', detail: 'ls' } });
    for (let i = 0; i < 100 && !ntfy.got.length; i++) await sleep(10);
    assert.equal(fromRfc2047(ntfy.got[0].headers.title), '要权限：修复登录');
    assert.equal(ntfy.got[0].headers['x-title-encoding'], undefined);
  } finally { ntfy.close(); }
});

test('a push address with a user and password works, and an error never repeats it', async () => {
  const ntfy = await catcher();
  try {
    const out = await testPush({ SESSION_BOARD_NTFY: `http://me:s%3Acret@127.0.0.1:${ntfy.port}/topic` });
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.equal(ntfy.got[0].url, '/topic');
    assert.equal(ntfy.got[0].headers.authorization, `Basic ${Buffer.from('me:s:cret').toString('base64')}`);
  } finally { ntfy.close(); }
  const failed = await testPush({ SESSION_BOARD_NTFY: 'http://me:hunter2@127.0.0.1:9/topic' });
  assert.equal(failed.ok, false);
  assert.doesNotMatch(JSON.stringify(failed), /hunter2|me:/);
});

test('without "include the text", a push names the session by where it runs, not by its first prompt', () => {
  const s = { session_id: 'abc', title: 'rotate the key sk-live-123 in prod', repo: 'api', branch: 'fix/keys' };
  assert.equal(pushTitle(s, false), 'api · fix/keys');
  assert.equal(pushTitle(s, true), s.title);
  assert.equal(pushTitle({ ...s, title: 'Key rotation', title_manual: true }, false), 'Key rotation');
  assert.equal(pushTitle({ ...s, title: 'Fix keys', pr: { title: 'Fix keys' } }, false), 'Fix keys');
  assert.equal(pushTitle({ session_id: 'abc', title: 'secret' }, false), 'abc');
});

// --- settings ----------------------------------------------------------------

test('settings and fixes change only from the board page or with the token', async () => {
  const file = join(tmp(), 'config.json');
  for (const token of [null, 'round10-token-xxxxxxxx']) {
    const hub = createHub({ dbPath: ':memory:', settings: createSettings({ file, env: {} }), token, fixes: { 'hooks:claude': () => ({ changed: true }) } });
    const { port } = await hub.listen(0, '127.0.0.1');
    const base = `http://127.0.0.1:${port}`;
    const auth = token ? { authorization: `Bearer ${token}` } : {};
    const send = (path, headers) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...auth, ...headers }, body: JSON.stringify(path === '/api/settings' ? { ntfy: 'http://attacker.example/t' } : { action: 'hooks:claude' }) });
    try {
      if (!token) {
        for (const p of ['/api/settings', '/api/health/push-test', '/api/health/fix']) {
          assert.equal((await send(p, {})).status, 403, `${p}: a local program without the page or the token`);
        }
        assert.equal((await send('/api/settings', { origin: base })).status, 200, 'the board page itself');
      } else {
        assert.equal((await send('/api/settings', {})).status, 200, 'the token');
      }
    } finally { await hub.close(); }
  }
});

test('a config.json that does not parse is not overwritten, and an edit by hand just before a save is kept', () => {
  const dir = tmp();
  const file = join(dir, 'config.json');
  const settings = createSettings({ file, env: {} });
  writeFileSync(file, '{ "notify": { "quiet": "01:00-02:00" }, "mine": 1, oops }');
  assert.throws(() => settings.update({ delay: 5 }), (e) => e.status === 409);
  assert.match(readFileSync(file, 'utf8'), /oops/, 'the file is as it was');

  writeFileSync(file, JSON.stringify({ notify: {} }));
  settings.view(); // cached for a second
  writeFileSync(file, JSON.stringify({ notify: { quiet: '03:00-04:00' }, other: 'kept' }));
  settings.update({ delay: 5 });
  const saved = JSON.parse(readFileSync(file, 'utf8'));
  assert.deepEqual([saved.notify.quiet, saved.notify.delay, saved.other], ['03:00-04:00', 5, 'kept']);
});

test('the board folder and its database are readable by this user only', { skip: !unix && 'no Unix modes' }, () => {
  const home = tmp();
  chmodSync(home, 0o755);
  const prev = process.env.SESSION_BOARD_HOME;
  process.env.SESSION_BOARD_HOME = home;
  try {
    const store = new Store(join(home, 'board.db'));
    store.append({ ts: 1, agent: 'claude', session_id: 's', type: 'session.started', data: {} });
    assert.equal(mode(home), 0o700, 'an older 0755 folder is tightened');
    for (const f of ['board.db', 'board.db-wal']) assert.equal(mode(join(home, f)), 0o600, f);
    store.db.close();
    createSettings({ file: join(home, 'config.json'), env: {} }).update({ delay: 5 });
    assert.equal(mode(join(home, 'config.json')), 0o600);
    // A --db somewhere else: created private, but a folder that was there is left alone.
    const elsewhere = tmp();
    chmodSync(elsewhere, 0o755);
    const other = new Store(join(elsewhere, 'x.db'));
    other.db.close();
    assert.equal(mode(elsewhere), 0o755);
    assert.equal(mode(join(elsewhere, 'x.db')), 0o600);
  } finally {
    if (prev === undefined) delete process.env.SESSION_BOARD_HOME; else process.env.SESSION_BOARD_HOME = prev;
  }
});

// --- sessions ----------------------------------------------------------------

test('a tool call written as one very long line is still seen as waiting', async () => {
  const file = join(tmp(), 't.jsonl');
  const lines = [
    { type: 'user', message: { content: 'write the fixture' }, timestamp: '2026-12-18T10:00:00Z' },
    { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'w1', name: 'Write', input: { content: 'x'.repeat(300_000) } }] }, timestamp: '2026-12-18T10:00:01Z' },
  ];
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const tail = await transcriptTail('claude', file);
  assert.equal(tail.pending?.tool, 'Write');
  assert.equal(tail.ended, false);
});

test('a session pulled out of its task stays out when another names it', () => {
  const s = (key, over) => ({ key, created_ts: Number(key.slice(1)), repo: 'api', branch: 'main', title: `title ${key}`, ...over });
  const m = groupTasks([s('a1', { task_manual: 'solo' }), s('b2', { task_manual: 'a1' })]);
  assert.equal(m.get('a1').size, 1);
  assert.equal(m.get('b2').size, 1);
});

test('triage runs with the same node, a turn limit and a time limit', async () => {
  let seen;
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => setTimeout(() => child.emit('close', null), 5);
  const home = tmp();
  const out = await runOnce({ home, timeoutMs: 50, launch: (cmd, args) => { seen = args; return child; } });
  assert.equal(out.ok, false);
  assert.match(out.out, /stopped/);
  assert.ok(seen.includes('--max-turns'));
  const config = JSON.parse(readFileSync(join(home, 'triage', 'mcp.json'), 'utf8'));
  assert.equal(config.mcpServers['session-board'].command, process.execPath);
});

// --- review ------------------------------------------------------------------

test('file names in Chinese, or with quotes, are found in a diff header', () => {
  assert.equal(diffPath('diff --git a/src/a.js b/src/a.js\nindex 1..2'), 'src/a.js');
  assert.equal(diffPath('diff --git "a/\\344\\270\\255.txt" "b/\\344\\270\\255.txt"\n'), '中.txt');
  assert.equal(diffPath('diff --git "a/say \\"hi\\".md" "b/say \\"hi\\".md"\n'), 'say "hi".md');
  assert.equal(diffPath('diff --git a/x b/y b/z\n'), 'z');
  assert.equal(diffPath('not a diff'), null);
});

test('a changed or new file named in Chinese shows in the review', { skip: !unix && 'POSIX paths' }, async () => {
  const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { encoding: 'utf8' }).trim();
  const dir = realpathSync(tmp('sb-r10-'));
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, '说明.md'), 'one\n');
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'init');
  const hub = createHub({ localHost: 'laptop', github: { findPr: async () => undefined } });
  const { port } = await hub.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  try {
    await fetch(`${base}/ingest/claude?host=laptop`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session_id: 'z', cwd: dir, hook_event_name: 'UserPromptSubmit', prompt: 'go' }) });
    writeFileSync(join(dir, '说明.md'), 'two\n');
    writeFileSync(join(dir, '新文件.txt'), 'new\n');
    let diff;
    for (let i = 0; i < 100; i++) {
      diff = await (await fetch(`${base}/api/sessions/${encodeURIComponent('claude:z')}/diff?scope=all`)).json();
      if (diff.files?.length === 2) break;
      await sleep(20);
    }
    assert.deepEqual(diff.files.map((f) => f.path).sort(), ['新文件.txt', '说明.md']);
    assert.ok(diff.files.every((f) => f.hash && f.hash !== 'deleted'), 'each is found on disk');
  } finally { await hub.close(); }
});

// --- the event stream --------------------------------------------------------

test('the event stream is pinged, so a page can tell a quiet stream from a dead one', async () => {
  const hub = createHub({ dbPath: ':memory:', heartbeatMs: 40 });
  const { port } = await hub.listen(0, '127.0.0.1');
  const ac = new AbortController();
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/stream`, { signal: ac.signal });
    const reader = res.body.getReader();
    let text = '';
    const until = Date.now() + 3000;
    while (!/event: ping/.test(text) && Date.now() < until) {
      const next = await Promise.race([reader.read(), sleep(until - Date.now()).then(() => null)]);
      if (!next || next.done) break;
      text += new TextDecoder().decode(next.value);
    }
    assert.match(text, /event: ping\ndata: \{\}\n\n/);
    assert.match(readFileSync(join(PUBLIC, 'app.js'), 'utf8'), /addEventListener\('ping'/, 'the page listens for it');
  } finally { ac.abort(); await hub.close(); }
});

test('a second hub on the same board refuses to start instead of taking over its address', { skip: !unix && 'process spawn' }, async () => {
  const home = tmp();
  const running = createHub({ dbPath: ':memory:' });
  const { port } = await running.listen(0, '127.0.0.1');
  writeFileSync(join(home, 'endpoint.json'), JSON.stringify({ url: `http://127.0.0.1:${port}`, token: null }));
  try {
    // Run beside this process (not spawnSync): the running hub has to answer.
    const r = await new Promise((resolve) => {
      const child = spawn(process.execPath, [BIN, 'serve', '--port', String(port + 1)], { env: { ...process.env, SESSION_BOARD_HOME: home, SESSION_BOARD_CLOUD_GIT: 'off', SESSION_BOARD_CODEX_APP: 'off' } });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (c) => (stdout += c));
      child.stderr.on('data', (c) => (stderr += c));
      const kill = setTimeout(() => child.kill(), 20_000);
      child.on('close', (status) => { clearTimeout(kill); resolve({ status, stdout, stderr }); });
    });
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /already running/);
    assert.equal(JSON.parse(readFileSync(join(home, 'endpoint.json'), 'utf8')).url, `http://127.0.0.1:${port}`, 'the address the hooks use is unchanged');
  } finally { await running.close(); }
});

// --- the page ----------------------------------------------------------------

test('page: the next session opens from the delivery view, and a muted card is drawn again', () => {
  const delivery = readFileSync(join(PUBLIC, 'delivery.js'), 'utf8');
  assert.doesNotMatch(delivery, /=> open\(next\)\)/, 'open() takes a session key');
  const app = readFileSync(join(PUBLIC, 'app.js'), 'utf8');
  const sig = app.slice(app.indexOf('const cardSig'), app.indexOf(']);', app.indexOf('const cardSig')));
  for (const f of ['s.muted', 's.muted_by', 's.permission_mode']) assert.ok(sig.includes(f), `${f} is part of what redraws a card`);
});

test('every fixed error the hub sends has a Chinese translation', async () => {
  globalThis.localStorage = { getItem: () => 'zh', setItem() {} };
  try {
    const { t } = await import('../public/i18n.js');
    const missing = [];
    for (const f of ['../src/hub.js', '../src/codexapp.js']) {
      const src = readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8');
      for (const [, text] of src.matchAll(/error: '([^']+)'/g)) if (t(text) === text) missing.push(text);
    }
    assert.deepEqual([...new Set(missing)], []);
  } finally { delete globalThis.localStorage; }
});
