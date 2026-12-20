import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync, spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createServer } from 'node:http';
import { createServer as netServer } from 'node:net';
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, readFileSync, readdirSync, openSync, ftruncateSync, closeSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { tmuxSessionArgs, tmuxWindowArgs } from '../src/takeover.js';
import { createHub } from '../src/hub.js';
import { connect, poller } from '../src/codexapp.js';
import { splitAuth, authEnv, lsRemote, readRemote, claudeProjectDirs } from '../src/cloudgit.js';
import { install, installStatusline, writeConfig } from '../src/install.js';
import { clearDemo, DEMO_ID } from '../src/demo.js';

const BIN = fileURLToPath(new URL('../bin/session-board.js', import.meta.url));
const tmp = (p = 'board round9 ') => mkdtempSync(join(tmpdir(), p));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hasTmux = process.platform !== 'win32' && spawnSync('tmux', ['-V']).status === 0;

const hubFor = async (options = {}) => {
  const hub = createHub({ dbPath: ':memory:', localHost: 'laptop', ...options });
  const { port } = await hub.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const post = (path, body) => fetch(base + path, { method: 'POST', headers: { origin: base, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { hub, base, port, post };
};
const countOf = (hub, key, type) => hub.store.events(key, 10_000).filter((e) => e.type === type).length;

// --- tmux --------------------------------------------------------------------

test('a folder name with a tmux format in it is opened as that folder, not run', { skip: !hasTmux && 'needs tmux' }, () => {
  const args = tmuxWindowArgs({ cwd: '/w/x#(touch p)#S', argv: ['claude', '--resume', 'a#b'] });
  assert.equal(args[args.indexOf('-c') + 1], '/w/x##(touch p)##S');
  assert.match(args[args.indexOf('-n') + 1], /a##b/);

  const base = tmp();
  const mark = join(base, 'ran');
  const folder = join(base, 'x#(touch "$SB_ROUND9_MARK")');
  mkdirSync(folder);
  const sock = join(base, 's');
  const where = join(base, 'where');
  const env = { ...process.env, SB_ROUND9_MARK: mark, SB_ROUND9_WHERE: where };
  delete env.TMUX;
  try {
    execFileSync('tmux', ['-S', sock, ...tmuxSessionArgs({ cwd: folder, argv: ['sh', '-c', 'pwd > "$SB_ROUND9_WHERE"; sleep 30'] })], { env, cwd: base });
    // tmux runs #() commands in the background: give one time to happen.
    for (let i = 0; i < 50 && !existsSync(where); i++) execFileSync('sleep', ['0.1']);
    execFileSync('sleep', ['0.5']);
    assert.equal(readFileSync(where, 'utf8').trim(), folder, 'the window opens in the folder itself');
    assert.equal(existsSync(mark), false, 'the command in the folder name never ran');
  } finally {
    spawnSync('tmux', ['-S', sock, 'kill-server'], { env });
  }
});

// --- Codex and cloud snapshots -------------------------------------------------

test('an archived Codex thread or cloud session is not written to the log again every minute', async (t) => {
  const thread = { id: 't1', title: 'Port the importer', cwd: '/w/api', status: 'active', updated: Date.now() };
  const { hub, post } = await hubFor({ codexApp: { poll: async () => ({ threads: [thread], limits: null, live: true }) } });
  t.after(() => hub.close());
  await hub.scanCodex();
  const cloud = [{ id: 'session_01ROUNDNINE0001', title: 'cloud work', status_bucket: 'COMPLETED' }];
  await post('/ingest/cloud', cloud);
  const cloudKey = hub.store.list().find((x) => x.cloud_id).key;
  for (const key of ['codex:t1', cloudKey]) await post(`/api/sessions/${encodeURIComponent(key)}/archive`, {});
  const before = [countOf(hub, 'codex:t1', 'codex.thread'), countOf(hub, cloudKey, 'cloud.snapshot')];
  for (let i = 0; i < 3; i++) {
    hub.prune();
    await hub.scanCodex();
    await post('/ingest/cloud', cloud);
  }
  assert.deepEqual([countOf(hub, 'codex:t1', 'codex.thread'), countOf(hub, cloudKey, 'cloud.snapshot')], before, 'nothing new while nothing changed');
  assert.equal(hub.store.get('codex:t1').archived, true);
  // A real change still comes through.
  thread.status = 'idle';
  await hub.scanCodex();
  assert.equal(countOf(hub, 'codex:t1', 'codex.thread'), before[0] + 1);
});

test('scans of Codex and of cloud branches never run two at a time', async (t) => {
  let polls = 0, inPoll = 0, most = 0, urls = 0;
  const { hub } = await hubFor({
    codexApp: { poll: async () => { polls += 1; inPoll += 1; most = Math.max(most, inPoll); await sleep(40); inPoll -= 1; return { threads: [], limits: null, live: false }; } },
    cloudGit: { cacheRoot: tmp(), dirs: () => [], urls: async () => { urls += 1; await sleep(40); return []; } },
  });
  t.after(() => hub.close());
  const [a, b] = await Promise.all([hub.scanCodex(), hub.scanCodex()]);
  assert.deepEqual([polls, most, a, b], [1, 1, a, a]);
  const [c, d] = await Promise.all([hub.scanCloudBranches(), hub.scanCloudBranches()]);
  assert.deepEqual([urls, c, d], [1, c, c]);
  await hub.scanCodex();
  assert.equal(polls, 2, 'the next scan after one finished runs again');
});

test('the Codex poller does not start a second connection while one poll waits', async () => {
  let opened = 0;
  let answer;
  const conn = () => ({ daemon: false, closed: false, close() { this.closed = true; }, call: (m) => new Promise((ok) => { if (m === 'thread/list') answer = () => ok({ data: [] }); else ok(null); }) });
  const p = poller({ open: () => { opened += 1; return conn(); }, exists: () => false });
  const first = p.poll();
  const second = p.poll();
  await sleep(10);
  answer();
  await Promise.all([first, second]);
  assert.equal(opened, 1);
  assert.equal(first, second);
});

test('a Codex thread name split across two reads arrives whole', async () => {
  const child = new EventEmitter();
  child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.kill = () => child.emit('close');
  let buf = '';
  child.stdin.on('data', (c) => {
    buf += c;
    for (let i; (i = buf.indexOf('\n')) >= 0;) {
      const msg = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1);
      if (msg.id == null) continue;
      const out = Buffer.from(`${JSON.stringify({ id: msg.id, result: msg.method === 'thread/list' ? { data: [{ id: 'z', name: '把登录改成 passkey 🔑' }] } : {} })}\n`);
      // Cut the reply in the middle of every multi-byte character.
      for (let at = 0; at < out.length; at += 1) child.stdout.write(out.subarray(at, at + 1));
    }
  });
  const c = connect({ launch: () => child });
  const list = await c.call('thread/list', {});
  c.close();
  assert.equal(list.data[0].name, '把登录改成 passkey 🔑');
});

// --- credentials in remote URLs ------------------------------------------------

test('a token in a remote URL is passed to git through the environment, never on its command line', async (t) => {
  assert.deepEqual(splitAuth('https://me:s%40cret@github.com/a/b.git'), { url: 'https://github.com/a/b.git', auth: { user: 'me', pass: 's@cret' } });
  assert.deepEqual(splitAuth('https://only-user@github.com/a/b.git').auth, null, 'a bare user name is not a secret');
  assert.deepEqual(splitAuth('git@github.com:a/b.git').auth, null);
  const env = authEnv({ user: 'u', pass: 'p' }, { GIT_CONFIG_COUNT: '1' });
  assert.deepEqual([env.GIT_CONFIG_COUNT, env.GIT_CONFIG_KEY_1, env.GIT_CONFIG_VALUE_1, env.GIT_CONFIG_KEY_2], ['3', 'credential.helper', '', 'credential.helper'], 'added after the user\'s own');

  // A server that wants the password: git gets it from the helper.
  const sha = 'a'.repeat(40);
  const want = `Basic ${Buffer.from('me:s3cret').toString('base64')}`;
  const srv = createServer((req, res) => {
    if (req.headers.authorization !== want) { res.writeHead(401, { 'www-authenticate': 'Basic realm="x"' }); return res.end(); }
    if (req.url.startsWith('/r.git/info/refs')) { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end(`${sha}\trefs/heads/claude/x\n${sha}\trefs/heads/main\n`); }
    if (req.url === '/r.git/HEAD') { res.writeHead(200); return res.end('ref: refs/heads/main\n'); }
    res.writeHead(404); res.end();
  });
  await new Promise((ok) => srv.listen(0, '127.0.0.1', ok));
  t.after(() => srv.close());
  const at = `127.0.0.1:${srv.address().port}`;
  const seen = await lsRemote(`http://me:s3cret@${at}/r.git`);
  assert.deepEqual([seen?.base, [...(seen?.heads || [])]], ['main', [['claude/x', sha]]]);
  assert.equal(await lsRemote(`http://me:wrong@${at}/r.git`), null);

  // The cache's own config keeps the address without the token.
  const cacheRoot = tmp();
  await readRemote('http://me:s3cret@127.0.0.1:9/gone.git', cacheRoot, { base: 'main', baseSha: sha, heads: new Map() });
  const configs = readdirSync(cacheRoot).map((d) => readFileSync(join(cacheRoot, d, 'config'), 'utf8'));
  assert.equal(configs.length, 1);
  assert.match(configs[0], /url = http:\/\/127\.0\.0\.1:9\/gone\.git/);
  assert.doesNotMatch(configs[0], /s3cret/);
});

test('git\'s command line never carries the token', { skip: process.platform === 'win32' && 'a shell script stands in for git' }, () => {
  const dir = tmp();
  const log = join(dir, 'log');
  writeFileSync(join(dir, 'git'), `#!/bin/sh\necho "ARGS $*" >> "${log}"\n[ -n "$SESSION_BOARD_GIT_PASS" ] && echo "ENV yes" >> "${log}"\nexit 1\n`);
  chmodSync(join(dir, 'git'), 0o755);
  const script = `import { lsRemote } from ${JSON.stringify(new URL('../src/cloudgit.js', import.meta.url).href)}; await lsRemote('https://me:t0ken@example.invalid/a/b.git');`;
  execFileSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, PATH: `${dir}:/usr/bin:/bin`, GIT_SSH_COMMAND: 'ssh' } });
  const out = readFileSync(log, 'utf8');
  assert.match(out, /ARGS ls-remote --symref -- https:\/\/example\.invalid\/a\/b\.git/);
  assert.match(out, /ENV yes/);
  assert.doesNotMatch(out, /t0ken/);
});

test('looking for project folders reads the start of a transcript, however large', { skip: process.platform === 'win32' && 'uses a sparse file' }, () => {
  const root = tmp();
  mkdirSync(join(root, 'p'));
  const file = join(root, 'p', 's.jsonl');
  writeFileSync(file, `${JSON.stringify({ type: 'user', cwd: '/work/huge' })}\n`);
  // 3 GB, sparse: too big to read whole (Node refuses past 2 GB), as a
  // long session's transcript can get.
  const fd = openSync(file, 'r+');
  ftruncateSync(fd, 3 * 1024 ** 3);
  closeSync(fd);
  assert.deepEqual(claudeProjectDirs(root), ['/work/huge']);
});

// --- listening ------------------------------------------------------------------

test('a port already in use is reported in words, for the board and for the drop box', async (t) => {
  const { hub, port } = await hubFor();
  t.after(() => hub.close());
  const other = createHub({ dbPath: ':memory:', localHost: 'laptop' });
  t.after(() => other.close().catch(() => {}));
  await assert.rejects(other.listen(port, '127.0.0.1'), (err) => err.code === 'EADDRINUSE' && /Port \d+ on 127\.0\.0\.1 is already in use/.test(err.message));
  await assert.rejects(other.listenDropBox(port, '127.0.0.1', 'x'.repeat(20)), /already in use/);
});

// --- the command line -------------------------------------------------------------

function cli(args, { home = tmp(), env = {} } = {}) {
  const r = spawnSync(process.execPath, [BIN, ...args], {
    encoding: 'utf8', timeout: 20_000,
    env: { ...process.env, HOME: home, USERPROFILE: home, SESSION_BOARD_HOME: join(home, '.session-board'), CLAUDE_CONFIG_DIR: join(home, '.claude'), CODEX_HOME: join(home, '.codex'),
      SESSION_BOARD_PORT: '', SESSION_BOARD_URL: '', SESSION_BOARD_TOKEN: '', SESSION_BOARD_CLOUD_GIT: 'off', SESSION_BOARD_CODEX_APP: 'off', ...env },
  });
  return { code: r.status, out: r.stdout, err: r.stderr, home };
}
const closedPort = async () => {
  const s = netServer();
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok));
  const { port } = s.address();
  await new Promise((ok) => s.close(ok));
  return port;
};

test('numbers on the command line are checked before anything is written', () => {
  const home = tmp();
  mkdirSync(join(home, '.claude'));
  const r = cli(['up', '--port', 'abc'], { home });
  assert.equal(r.code, 1);
  assert.match(r.err, /--port "abc" is not a port/);
  assert.equal(existsSync(join(home, '.claude', 'settings.json')), false, 'no hooks pointing at a port that cannot exist');
  for (const args of [['backfill', '--days', 'x'], ['demo', '--sessions', '0'], ['triage', '--interval=-3'], ['serve', '--drop-port', '70000']]) {
    const x = cli(args);
    assert.equal(x.code, 1, args.join(' '));
    assert.match(x.err, /is not a/);
  }
});

test('up on a port that is taken stops before writing hooks, with no stack trace', async (t) => {
  const s = netServer();
  await new Promise((ok) => s.listen(0, '127.0.0.1', ok));
  t.after(() => s.close());
  const home = tmp();
  mkdirSync(join(home, '.claude'));
  for (const cmd of ['up', 'serve']) {
    const r = cli([cmd, '--port', String(s.address().port), '--db', join(home, 'b.db')], { home });
    assert.equal(r.code, 1, cmd);
    assert.match(r.err, /already in use/);
    assert.doesNotMatch(r.err, /\n\s+at /, 'no stack trace');
  }
  assert.equal(existsSync(join(home, '.claude', 'settings.json')), false);
});

test('the command line says what is wrong: unknown commands, no hub, an agent that is not installed', async () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.equal(cli(['--version']).out.trim(), pkg.version);
  let r = cli(['frobnicate']);
  assert.equal(r.code, 1);
  assert.match(r.err, /unknown command "frobnicate"/);
  r = cli(['install', 'cursor']);
  assert.equal(r.code, 1);
  assert.match(r.err, /usage: session-board install <claude\|codex> \("cursor" is not one of them\)/);
  r = cli(['install', 'codex']);
  assert.equal(r.code, 1);
  assert.match(r.err, /Codex does not look installed here/);
  assert.equal(existsSync(join(r.home, '.codex')), false, 'no ~/.codex made for an agent that is not there');
  const url = `http://127.0.0.1:${await closedPort()}`;
  for (const args of [['demo'], ['backfill'], ['triage', '--once'], ['demo', '--clear']]) {
    r = cli([...args, '--url', url]);
    assert.equal(r.code, 1, args.join(' '));
    assert.match(r.err, /No session-board hub answers at/, args.join(' '));
    assert.doesNotMatch(r.err, /fetch failed/);
  }
  const help = cli(['--help']).out;
  for (const word of ['unwatch', '--drop-port', '--http-only', '--interval', '--local', 'uninstall <claude|codex>  remove them again (with --statusline', 'demo --clear', '--version']) assert.ok(help.includes(word), word);
});

// --- configs ----------------------------------------------------------------------

test('a broken config is named; a config that did not exist is backed up as empty', () => {
  const dir = tmp();
  const path = join(dir, 'settings.json');
  writeFileSync(path, '{ "hooks": ');
  assert.throws(() => install('claude', { path, url: 'http://127.0.0.1:4590' }), (err) => err.message.startsWith(`${path} is not valid JSON`));
  assert.equal(readFileSync(path, 'utf8'), '{ "hooks": ', 'left as it was');

  const fresh = join(dir, 'new', 'settings.json');
  install('claude', { path: fresh, url: 'http://127.0.0.1:4590' });
  install('claude', { path: fresh, url: 'http://127.0.0.1:4591' });
  assert.deepEqual(JSON.parse(readFileSync(`${fresh}.session-board.bak`, 'utf8')), {}, 'the backup is what there was before: nothing');
  writeConfig(fresh, { again: true });
  assert.deepEqual(JSON.parse(readFileSync(`${fresh}.session-board.bak`, 'utf8')), {});
});

test('a dry run of removing the status line says so and changes nothing', () => {
  const dir = tmp();
  const path = join(dir, 'settings.json');
  let remembered = 'mine';
  const hooks = { remember: (c) => { remembered = c; }, forget: () => { remembered = null; }, original: () => remembered };
  installStatusline({ path, ...hooks });
  const before = readFileSync(path, 'utf8');
  const out = installStatusline({ path, remove: true, dryRun: true, ...hooks });
  assert.equal(out.changed, true);
  assert.equal(readFileSync(path, 'utf8'), before);
  assert.equal(remembered, 'mine', 'the remembered status line is kept');

  const home = tmp();
  mkdirSync(join(home, '.claude'));
  writeFileSync(join(home, '.claude', 'settings.json'), JSON.stringify({ statusLine: { type: 'command', command: `node "${BIN}" statusline # session-board` } }));
  const r = cli(['uninstall', '--dry-run'], { home });
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /claude: would restore the status line/);
});

test('uninstall points at the backups it leaves', () => {
  const home = tmp();
  mkdirSync(join(home, '.claude'));
  writeFileSync(join(home, '.claude', 'settings.json'), '{"mine":true}');
  install('claude', { path: join(home, '.claude', 'settings.json'), url: 'http://127.0.0.1:4590' });
  const r = cli(['uninstall'], { home });
  assert.equal(r.code, 0, r.err);
  assert.ok(r.out.includes(join(home, '.claude', 'settings.json.session-board.bak')), r.out);
});

// --- demo ---------------------------------------------------------------------------

test('demo sessions can be taken off the board again, and nothing else is', async (t) => {
  const { hub, base } = await hubFor();
  t.after(() => hub.close());
  const now = Date.now();
  hub.ingest([
    { agent: 'claude', session_id: 'demo-auth-mj3k2x1a', host: 'macbook', ts: now, type: 'session.started' },
    { agent: 'codex', session_id: 'fleet-mj3k2x1a-12', host: 'devbox', ts: now, type: 'session.started' },
    { agent: 'claude', session_id: 'demo-of-my-own-app', host: 'laptop', ts: now, type: 'session.started' },
    { agent: 'claude', session_id: '0b1c2d3e-real', host: 'laptop', ts: now, type: 'session.started' },
  ]);
  assert.equal(DEMO_ID.test('demo-of-my-own-app'), false);
  assert.equal(await clearDemo(base, { headers: { origin: base, 'content-type': 'application/json' } }), 2);
  const shown = hub.store.list().filter((s) => !s.archived).map((s) => s.session_id).sort();
  assert.deepEqual(shown, ['0b1c2d3e-real', 'demo-of-my-own-app']);
});

// --- small things -------------------------------------------------------------------

test('the board has an icon, and the accounts endpoint answers a GET plainly', async (t) => {
  assert.match(readFileSync(new URL('../public/index.html', import.meta.url), 'utf8'), /<link rel="icon" href="data:image\/svg\+xml,/);
  const { hub, base } = await hubFor();
  t.after(() => hub.close());
  const res = await fetch(`${base}/api/connections`);
  assert.equal(res.status, 405);
  assert.equal(res.headers.get('allow'), 'POST');
});
