import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, statSync, realpathSync, openSync, writeSync, closeSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { resolveBin } from '../src/connections.js';
import { notNodeTest, newWorkspace, inspect, publication, scratch, startAgent, UNTRACKED_MAX } from '../src/workspaces.js';
import { install, status } from '../src/install.js';
import { doctor } from '../src/doctor.js';

const tmp = (p = 'board round12 ') => realpathSync(mkdtempSync(join(tmpdir(), p)));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const unix = process.platform !== 'win32';
const repo = (files) => {
  const cwd = tmp('sb-r12-');
  const git = (...args) => execFileSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@t', ...args], { cwd, encoding: 'utf8' }).trim();
  git('init', '-q', '-b', 'main');
  for (const [name, value] of Object.entries(files)) { mkdirSync(join(cwd, name, '..'), { recursive: true }); writeFileSync(join(cwd, name), value); }
  git('add', '-A'); git('commit', '-qm', 'start');
  return { cwd, git };
};

// --- Windows: replies start the agent without a shell ----------------------------

test('on Windows an agent is found as an .exe, or through the script its npm shim starts, never through cmd.exe', () => {
  const files = {
    'C:\\npm\\codex.cmd': '@ECHO off\r\nGOTO start\r\n:start\r\n"%_prog%"  "%dp0%\\node_modules\\@openai\\codex\\bin\\codex.js" %*\r\n',
    'C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js': '',
    'C:\\Tools\\claude.exe': '',
    'C:\\odd\\other.cmd': 'echo hi',
  };
  const fake = { platform: 'win32', env: { PATH: 'C:\\odd;C:\\npm;C:\\Tools' }, exists: (p) => p in files, read: (p) => files[p], node: 'C:\\node\\node.exe' };
  assert.deepEqual(resolveBin('codex', fake), ['C:\\node\\node.exe', ['C:\\npm\\node_modules\\@openai\\codex\\bin\\codex.js']]);
  assert.deepEqual(resolveBin('claude', fake), ['C:\\Tools\\claude.exe', []]);
  assert.equal(resolveBin('other', fake), null, 'a .cmd that starts no script is not run');
  assert.equal(resolveBin('missing', fake), null);
  assert.deepEqual(resolveBin('codex', { platform: 'linux' }), ['codex', []]);
});

// --- history import ------------------------------------------------------------

test('importing history reads a long session file line by line, not whole', { skip: !unix && 'RSS sampling' }, async () => {
  const dir = tmp();
  const id = 'aaaaaaaa-1111-2222-3333-444444444444';
  mkdirSync(join(dir, 'claude', '-w'), { recursive: true });
  const f = openSync(join(dir, 'claude', '-w', `${id}.jsonl`), 'w');
  writeSync(f, JSON.stringify({ type: 'user', sessionId: id, cwd: '/w', message: { content: 'hello' } }) + '\n');
  const pad = 'x'.repeat(2000);
  for (let i = 0; i < 60_000; i++) writeSync(f, JSON.stringify({ type: 'assistant', sessionId: id, requestId: `r${i}`, message: { model: 'm', content: [{ type: 'text', text: pad }], usage: { input_tokens: 1, output_tokens: 2 } } }) + '\n');
  closeSync(f);
  const script = `
    import { scanHistory } from ${JSON.stringify(fileURLToPath(new URL('../src/transcripts.js', import.meta.url)))};
    const before = process.memoryUsage().rss; let peak = before;
    const t = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 2);
    const r = await scanHistory({ days: 1, dirs: { claude: ${JSON.stringify(join(dir, 'claude'))}, codex: '/nonexistent' } });
    const skipped = await scanHistory({ days: 1, dirs: { claude: ${JSON.stringify(join(dir, 'claude'))}, codex: '/nonexistent' }, known: () => true });
    clearInterval(t);
    console.log(JSON.stringify({ n: r.length, turns: r[0]?.summary.turns, out: r[0]?.usage?.output_tokens, mb: (peak - before) / 1e6, skipped: skipped.length }));`;
  const out = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' }).trim().split('\n').pop());
  assert.deepEqual([out.n, out.turns, out.out, out.skipped], [1, 1, 120_000, 0]);
  assert.ok(out.mb < 100, `a 120 MB file took ${Math.round(out.mb)} MB more memory to import`);
});

// --- delivery: tests -----------------------------------------------------------

test('a project whose tests are not node:test gets no "passed" from the board', async () => {
  const jest = repo({ 'package.json': JSON.stringify({ scripts: { test: 'jest' } }), '__tests__/sum.spec.js': 'expect(1+1).toBe(3)', 'test/fixtures/data.js': 'export default 1' });
  assert.match(await notNodeTest(jest.cwd, jest.git('rev-parse', 'HEAD^{tree}')), /jest/);
  const none = repo({ 'test/fixtures/data.js': 'export default 1' });
  assert.match(await notNodeTest(none.cwd, none.git('rev-parse', 'HEAD^{tree}')), /node:test/);
  const ok = repo({ 'package.json': JSON.stringify({ scripts: { test: 'node --test' } }), 'test/a.test.js': "import test from 'node:test';\ntest('a', () => {});\n" });
  assert.equal(await notNodeTest(ok.cwd, ok.git('rev-parse', 'HEAD^{tree}')), null);
});

test('test copies are made in a folder of this user, not the shared temp folder', { skip: !unix && 'Unix modes' }, () => {
  const home = tmp();
  const prev = process.env.SESSION_BOARD_HOME;
  process.env.SESSION_BOARD_HOME = home;
  try {
    const dir = scratch();
    assert.ok(dir.startsWith(home));
    assert.equal(statSync(dir).mode & 0o777, 0o700);
  } finally {
    if (prev === undefined) delete process.env.SESSION_BOARD_HOME; else process.env.SESSION_BOARD_HOME = prev;
  }
});

test('what an agent leaves running in the background is stopped when the agent finishes', { skip: !unix && 'process groups' }, async () => {
  const cwd = tmp();
  const mark = `sb-r12-${process.pid}-${Date.now()}`;
  const launch = (bin, args, opts) => spawn('sh', ['-c', `"${process.execPath}" -e "setTimeout(() => {}, 300000)" ${mark} & sleep 0.3; echo done`], opts);
  let resolveDone;
  const done = new Promise((r) => { resolveDone = r; });
  startAgent('claude', 'go', cwd, (ok, text) => resolveDone({ ok, text }), {}, null, launch);
  await done;
  await sleep(300);
  const left = spawnSync('pgrep', ['-f', mark], { encoding: 'utf8' }).stdout.trim();
  assert.equal(left, '', 'the background process is gone');
});

test('a worktree with thousands of new files is reviewed in one pass, and too many is said plainly', { skip: !unix && 'speed' }, async () => {
  const { cwd } = repo({ 'a.txt': 'a\n' });
  const ws = await newWorkspace(cwd, 'main', (await inspect(cwd)).tips.main);
  mkdirSync(join(ws.folder, 'gen'));
  for (let i = 0; i < 3000; i++) writeFileSync(join(ws.folder, 'gen', `f${i}.txt`), String(i));
  const t0 = Date.now();
  const view = await publication(ws, {});
  assert.equal(view.untracked.length, 3000);
  assert.ok(Date.now() - t0 < 8000, `${Date.now() - t0} ms`);
  for (let i = 3000; i <= UNTRACKED_MAX; i++) writeFileSync(join(ws.folder, 'gen', `f${i}.txt`), String(i));
  await assert.rejects(publication(ws, {}), /new files that Git does not ignore/);
});

// --- install and doctor --------------------------------------------------------

test('hooks installed before the hub had a token are repaired, and an --http-only install stays that way', () => {
  const path = join(tmp(), 'settings.json');
  install('claude', { path, url: 'http://127.0.0.1:4590', host: 'h', token: null });
  assert.equal(status('claude', path).auth, false, 'the hooks say they send no token');
  install('claude', { path, url: 'http://127.0.0.1:4590', host: 'h', token: 'x'.repeat(20) });
  assert.equal(status('claude', path).auth, true);
  const only = join(tmp(), 'settings.json');
  install('claude', { path: only, url: 'http://127.0.0.1:4590', host: 'h', httpOnly: true });
  const st = status('claude', only);
  assert.deepEqual([st.httpOnly, st.missing], [true, []], 'the bridge left out on purpose is not missing');
  const bin = readFileSync(fileURLToPath(new URL('../bin/session-board.js', import.meta.url)), 'utf8');
  assert.match(bin, /httpOnly: claude\.httpOnly/, 'the repair at start keeps it http-only');
});

test('doctor says something else answers on the port instead of crashing', async () => {
  const srv = createServer((req, res) => { res.setHeader('content-type', 'text/html'); res.end('<html>other app</html>'); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const lines = [];
  try {
    const out = await doctor({ url: `http://127.0.0.1:${srv.address().port}`, log: (l) => lines.push(l), agents: async () => [], env: {}, timeoutMs: 2000 });
    assert.ok(out.failed >= 1);
    assert.match(lines.join('\n'), /something else answers/);
  } finally { srv.close(); }
});
