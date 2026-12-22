import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.SESSION_BOARD_HOME = mkdtempSync(join(tmpdir(), 'sb-receipt-home-'));
const { makeReceipt, commandProblem, isTestPath, outcomeOf, suggest, testFlags } = await import('../src/receipt.js');
const { receiptLines, receiptMarkdown } = await import('../public/receipt.js');
const { createHub } = await import('../src/hub.js');
const { reduce } = await import('../src/reduce.js');

const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { encoding: 'utf8' }).trim();
const write = (dir, files) => { for (const [f, body] of Object.entries(files)) { mkdirSync(dirname(join(dir, f)), { recursive: true }); writeFileSync(join(dir, f), body); } };
const suite = (body) => `import test from 'node:test';\nimport assert from 'node:assert/strict';\nimport { add } from '../sum.js';\n${body}\n`;
const ADDS = "test('adds', () => { assert.equal(add(1, 2), 3); });";
const TWICE = "test('adds strings as numbers', () => { assert.equal(add('1', 2), 3); });";
function project() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'sb-receipt-')));
  git(dir, 'init', '-q', '-b', 'main');
  write(dir, {
    'package.json': JSON.stringify({ type: 'module', scripts: { test: 'node --test' } }),
    '.gitignore': 'node_modules\nlocal.js\n',
    'sum.js': 'export const add = (a, b) => a + b;\n', 'test/sum.test.js': suite(ADDS),
  });
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'init');
  return { dir, base: git(dir, 'rev-parse', 'HEAD') };
}
const FIX = 'export const add = (a, b) => Number(a) + Number(b);\n';
const make = (p, opts) => makeReceipt({ cwd: p.dir, base: p.base, command: 'npm test', ...opts });
const SLEEP = 'node -e "setTimeout(Object, 30000)"'; // cmd.exe has no sleep
const kinds = (r) => r.flags.map((f) => f.kind);

test('a real fix with a test for it: passes, and the test fails on the old code', async () => {
  const p = project();
  write(p.dir, { 'sum.js': FIX, 'test/strings.test.js': suite(TWICE) }); // the new file is not even added to git
  const before = { status: git(p.dir, 'status', '--porcelain'), objects: git(p.dir, 'count-objects') };
  const r = await make(p);
  assert.deepEqual([r.verdict, r.after.result, r.before.result, r.proof?.result, kinds(r)], ['passed', 'passed', 'passed', 'failed', []], JSON.stringify(r));
  assert.deepEqual({ status: git(p.dir, 'status', '--porcelain'), objects: git(p.dir, 'count-objects') }, before, 'the repository is as it was');
  assert.deepEqual(readdirSync(join(process.env.SESSION_BOARD_HOME, 'tmp')), [], 'no copies left behind');
});

test('tests that pass on the old code too prove nothing', async () => {
  const p = project();
  write(p.dir, { 'sum.js': FIX, 'test/more.test.js': suite("test('adds more', () => { assert.equal(add(2, 2), 4); });") });
  const r = await make(p);
  assert.deepEqual([r.verdict, kinds(r)], ['caution', ['proves_nothing']]);
});

test('breaking it, and having found it broken, are told apart', async () => {
  const p = project();
  write(p.dir, { 'sum.js': 'export const add = (a, b) => a - b;\n' });
  assert.equal((await make(p)).verdict, 'broke');
  git(p.dir, 'commit', '-qam', 'broken');
  write(p.dir, { 'other.js': '\n' });
  assert.equal((await make({ dir: p.dir, base: git(p.dir, 'rev-parse', 'HEAD') })).verdict, 'failed_before');
});

test('files git ignores cannot make it pass; installed packages are there', async () => {
  const p = project();
  write(p.dir, { 'node_modules/dep/package.json': '{"type":"module","main":"i.js"}', 'node_modules/dep/i.js': 'export default 1;\n',
    'sum.js': "import 'dep';\nexport const add = (a, b) => a + b;\n" });
  assert.equal((await make(p)).after.result, 'passed');
  write(p.dir, { 'local.js': 'export default 1;\n', 'sum.js': "import './local.js';\nexport const add = (a, b) => a + b;\n" });
  assert.equal((await make(p)).verdict, 'broke');
});

test('green by weakening the tests is called out', async () => {
  const p = project();
  write(p.dir, { 'test/b.test.js': suite("test('b', () => { assert.ok(1); assert.ok(2); });"), 'test/c.test.js': suite("test('c', () => { assert.ok(1); });") });
  git(p.dir, 'add', '-A'); git(p.dir, 'commit', '-qm', 'more');
  const base = git(p.dir, 'rev-parse', 'HEAD');
  write(p.dir, { 'sum.js': FIX, 'test/sum.test.js': suite(ADDS.replace('test(', 'test.skip(')), 'test/b.test.js': suite("test('b', () => { assert.ok(1); });"),
    'package.json': JSON.stringify({ type: 'module', scripts: { test: 'node --test || true' } }) });
  rmSync(join(p.dir, 'test/c.test.js'));
  const r = await make({ dir: p.dir, base });
  assert.equal(r.verdict, 'caution');
  for (const k of ['skipped', 'fewer_asserts', 'deleted', 'script', 'lenient']) assert.ok(kinds(r).includes(k), `${k} in ${kinds(r)}`);
});

test('no result is not a pass: no tests, a missing command, a run that never ends', async () => {
  const p = project();
  assert.equal((await make(p, { command: 'node --test nothing-here/*.none' })).verdict === 'passed', false);
  assert.equal((await make(p, { command: 'no-such-runner-xyz' })).after.result, 'error');
  const slow = await make(p, { command: SLEEP, timeout: 300 });
  assert.deepEqual([slow.verdict, slow.after.result], ['unknown', 'timeout']);
  assert.equal(outcomeOf({ code: 0, signal: null, output: '# tests 0\n# pass 0' }), 'empty');
  assert.equal(outcomeOf({ code: 0, signal: null, output: '?  \tx [no test files]' }), 'empty');
  assert.equal(outcomeOf({ code: 0, signal: null, output: 'ok  \tx 0.1s\n?  \ty [no test files]' }), 'passed');
});

test('no tests left is not a pass, in each language', () => {
  const of = (code, output) => outcomeOf({ code, signal: null, output });
  const rust = (...n) => n.map((x) => `running ${x} tests\n\ntest result: ok. ${x} passed; 0 failed`).join('\n\n');
  assert.equal(of(0, rust(0, 0)), 'empty');
  assert.equal(of(0, rust(0, 3, 0)), 'passed', 'a crate prints a zero for each target without tests');
  assert.equal(of(5, 'collected 0 items\n\n=== no tests ran in 0.01s ==='), 'empty');
  assert.equal(of(5, 'boom'), 'failed');
  assert.equal(of(1, 'collected 3 items\n1 failed'), 'failed');
});

test('session-board verify: from the command line, with no hub, against the main branch', async () => {
  const BIN = fileURLToPath(new URL('../bin/session-board.js', import.meta.url));
  const cli = (cwd, ...args) => new Promise((ok) => execFile(process.execPath, [BIN, 'verify', ...args], { cwd }, (err, stdout, stderr) => ok({ code: err ? err.code : 0, stdout, stderr })));
  const p = project();
  git(p.dir, 'checkout', '-qb', 'work');
  write(p.dir, { 'sum.js': FIX }); git(p.dir, 'commit', '-qam', 'fix'); // committed work counts,
  write(p.dir, { 'test/strings.test.js': suite(TWICE) }); // and so does what is not
  let r = await cli(join(p.dir, 'test'), '--json');
  assert.equal(r.code, 0, r.stderr);
  const receipt = JSON.parse(r.stdout);
  assert.deepEqual([receipt.verdict, receipt.command, receipt.dir, receipt.proof.result, receipt.files], ['passed', 'npm test', '', 'failed', 2]);
  assert.match((await cli(p.dir, '--markdown')).stdout, /^\*\*Acceptance receipt: Tests pass\*\*/);
  assert.equal((await cli(p.dir, 'npm test | tail')).code, 2);
  r = await cli(p.dir, '--base', 'nope');
  assert.deepEqual([r.code, /not a commit here/.test(r.stderr)], [2, true]);
  assert.equal((await cli(p.dir, '--base', '--output=x')).code !== 0, true, 'an option is not a branch');
  write(p.dir, { 'test/sum.test.js': suite(ADDS.replace('test(', 'test.skip(')) });
  assert.equal((await cli(p.dir)).code, 3);
  write(p.dir, { 'sum.js': 'export const add = () => 0;\n' });
  r = await cli(p.dir);
  assert.deepEqual([r.code, /This change broke the tests/.test(r.stdout)], [1, true], r.stdout + r.stderr);
  assert.equal((await cli(mkdtempSync(join(tmpdir(), 'sb-nogit-')))).code, 2);
});

test('the command must be one whose success means something', () => {
  assert.equal(commandProblem('npm run build && npm test'), null);
  assert.equal(commandProblem('./scripts/verify.sh'), null);
  for (const c of ['npm test | tail', 'npm test || true', 'npm test; true', '', 'npm test\ntrue', null]) assert.ok(commandProblem(c), String(c));
});

test('which files are tests, and what counts as weakening them', () => {
  for (const f of ['test/a.js', 'src/a.test.ts', 'pkg/a_test.go', 'tests/test_x.py', 'src/FooTest.java', '__snapshots__/a.snap']) assert.ok(isTestPath(f), f);
  for (const f of ['src/latest.js', 'src/contest.py', 'attestation/a.go', 'src/inspect.ts']) assert.ok(!isTestPath(f), f);
  const diff = (minus, plus) => `diff --git a/test/a.test.js b/test/a.test.js\n--- a/test/a.test.js\n+++ b/test/a.test.js\n@@ -1 +1 @@\n${minus.map((l) => `-${l}`).join('\n')}\n${plus.map((l) => `+${l}`).join('\n')}\n`;
  const of = (...a) => testFlags(diff(...a)).map((f) => f.kind);
  assert.deepEqual(of(['  assert.equal(a, 1);'], ['    assert.equal(a, 1);']), [], 're-indented');
  assert.deepEqual(of(['  expect(a).toBe(1);'], ['  // expect(a).toBe(1);']), ['fewer_asserts'], 'commented out');
  assert.deepEqual(of(["it.skip('x')"], ["it.skip('y')"]), [], 'was skipped already');
  assert.deepEqual(of([], ['@pytest.mark.skip(reason="flaky")']), ['skipped']);
  assert.deepEqual(of([], ["it.only('x')"]), ['only']);
  assert.deepEqual(of([], ['  const text = "it.skip(1)";', "  check('test.only(1)');", "  of('@pytest.mark.skip()');"]), [], 'only mentioned in a string');
});

test('the test command is worked out from the project', async () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'sb-suggest-')));
  assert.equal(await suggest(dir, dir), null);
  write(dir, { 'go.mod': 'module x', 'web/package.json': '{"scripts":{"test":"vitest run"}}', 'web/pnpm-lock.yaml': '', 'web/src/x.ts': '' });
  assert.deepEqual(await suggest(join(dir, 'web/src'), dir), { command: 'pnpm test', dir: 'web' });
  assert.deepEqual(await suggest(dir, dir), { command: 'go test ./...', dir: '' });
});

test('the Markdown copy cannot be bent by file names or mention anyone', () => {
  const t = (s, v = {}) => s.replace(/\{(\w+)\}/g, (m, k) => v[k] ?? m);
  const r = { verdict: 'caution', after: { result: 'passed', ms: 5 }, flags: [{ kind: 'deleted', file: 'test/[x](http://evil)\n# @someone' }], command: 'npm test', dir: '', tree: 'a'.repeat(40), at: 0 };
  const md = receiptMarkdown(r, t);
  assert.ok(!/[^\\]\]\(http/.test(md) && !/^#/m.test(md) && !/@someone/.test(md), md);
  assert.equal(receiptLines(r, t)[1].tone, 'bad');
});

test('the board\'s own snapshot after a turn is not work by the agent', () => {
  let s;
  const ev = (ts, type, data = {}) => { s = reduce(s, { agent: 'claude', session_id: 'x', ts, type, data }); };
  ev(1, 'prompt.submitted', { prompt: 'go' });
  ev(2, 'turn.completed', {});
  ev(3, 'session.ended', {});
  // On a slow machine it lands after the turn, even after the session, has ended.
  ev(4, 'tree.snapshot', { at: 'end', turn: 1, tree: 'a'.repeat(40) });
  assert.deepEqual([s.last_work_ts, s.exited], [2, true]);
  assert.ok(s.turn_trees[1].end, 'and it is still kept');
});

test('on the board: only the page may start one, it is filed, goes stale, and nobody can forge one', async () => {
  const p = project();
  const hub = createHub({ localHost: 'laptop', github: { findPr: async () => undefined } });
  const { port } = await hub.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const post = (path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const hook = (name, extra = {}) => post('/ingest/claude?host=laptop', { session_id: 'r', cwd: p.dir, hook_event_name: name, ...extra });
  const at = '/api/sessions/claude%3Ar/receipt';
  const look = async () => (await fetch(base + at)).json();
  const until = async (fn) => { for (let i = 0; i < 600; i++) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 50)); } assert.fail('timed out'); };
  try {
    await hook('UserPromptSubmit', { prompt: 'fix add' });
    await until(() => hub.store.get('claude:r').baseline);
    write(p.dir, { 'sum.js': FIX, 'test/strings.test.js': suite(TWICE) });
    const page = { origin: base };
    assert.equal((await post(at, { command: 'npm test' }, page)).status, 409, 'not while it works');
    await hook('Stop', { last_assistant_message: 'done' });
    assert.deepEqual((await look()).suggested, { command: 'npm test', dir: '' });
    assert.equal((await post(at, { command: 'npm test' })).status, 403, 'a bare local request cannot run a command');
    assert.equal((await post(at, { command: 'npm test | tail' }, page)).status, 400);
    assert.equal((await post(at, { command: 'npm test', dir: '../..' }, page)).status, 202);
    await until(() => hub.store.get('claude:r').receipt);
    assert.match(hub.store.get('claude:r').receipt.error, /Unknown folder/);
    assert.equal((await post(at, { command: 'npm test' }, page)).status, 202);
    assert.equal((await post(at, { command: 'npm test' }, page)).status, 409, 'one at a time');
    await until(() => hub.store.get('claude:r').receipt.tree);
    let v = await look();
    assert.deepEqual([v.receipt.verdict, v.current, v.running], ['passed', true, null]);
    const row = () => hub.snapshot().sessions.find((s) => s.key === 'claude:r');
    assert.deepEqual([row().receipt.verdict, row().receipt.stale, row().state], ['passed', false, 'review']);
    assert.ok(JSON.stringify(row()).length < 2500);

    await post('/ingest/event', { agent: 'claude', session_id: 'r', type: 'receipt.filed', data: { verdict: 'passed', flags: [], forged: true } });
    assert.equal(hub.store.get('claude:r').receipt.forged, undefined);

    write(p.dir, { 'sum.js': `${FIX}// touched\n` });
    v = await look();
    assert.equal(v.current, false, 'the files moved on');
    await hook('UserPromptSubmit', { prompt: 'more' });
    assert.equal(row().receipt.stale, true);
    await hook('Stop', {});

    assert.equal((await post(at, { command: SLEEP }, page)).status, 202);
    await post(at, { stop: true }, page);
    await until(async () => !(await look()).running);
    assert.equal(hub.store.get('claude:r').receipt.command, 'npm test', 'a stopped run files nothing');
    await post(at, { command: SLEEP }, page);
  } finally {
    await hub.close(); // with one still running: stopped, and cleaned up
  }
  assert.deepEqual(readdirSync(join(process.env.SESSION_BOARD_HOME, 'tmp')), []);
  assert.ok(existsSync(p.dir));
});
