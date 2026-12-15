import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, existsSync, chmodSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../src/store.js';
import { deliveryCenter } from '../src/delivery.js';
import { inspect, newWorkspace, candidate, localTests, testTree } from '../src/workspaces.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'board round8 '));
function repo(files) {
  const cwd = tmp();
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args],
    { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 << 20 }).trim();
  git('init', '-b', 'main');
  for (const [name, value] of Object.entries(files)) {
    mkdirSync(join(cwd, name, '..'), { recursive: true });
    writeFileSync(join(cwd, name), value);
  }
  git('add', '-A');
  git('commit', '-m', 'start');
  return { cwd, git };
}

test('local tests run on the checked tree, not on ignored files the agent left in the worktree', async () => {
  const { cwd } = repo({
    '.gitignore': 'generated.js\nnode_modules/\n',
    'package.json': '{"type":"module"}\n',
    'test/a.test.js': "import test from 'node:test';\nimport { ok } from '../generated.js';\nimport dep from 'dep';\ntest('x', () => { if (!ok || dep !== 1) throw Error('no'); });\n",
  });
  const ws = await newWorkspace(cwd, 'main', (await inspect(cwd)).tips.main);
  const run = { ...ws };
  // Installed dependencies are still there, the way a real project needs them.
  mkdirSync(join(ws.folder, 'node_modules', 'dep'), { recursive: true });
  writeFileSync(join(ws.folder, 'node_modules', 'dep', 'package.json'), '{"name":"dep","type":"module","main":"index.js"}');
  writeFileSync(join(ws.folder, 'node_modules', 'dep', 'index.js'), 'export default 1;\n');
  // The agent made a file Git ignores, which the published branch would never carry.
  writeFileSync(join(ws.folder, 'generated.js'), 'export const ok = true;\n');
  const { tree } = await candidate(run);
  const result = await localTests(run, tree);
  assert.equal(result.status, 'failed', result.output);
  assert.match(result.output, /generated\.js/);
  // Track it, and the same check passes, with node_modules linked in and left intact afterwards.
  writeFileSync(join(ws.folder, '.gitignore'), 'node_modules/\n');
  const tracked = await candidate(run);
  assert.equal((await localTests(run, tracked.tree)).status, 'passed');
  assert.ok(existsSync(join(ws.folder, 'node_modules', 'dep', 'index.js')));
  // Tests see the tree they were given, even if the files change afterwards.
  writeFileSync(join(ws.folder, 'generated.js'), 'export const ok = false;\n');
  assert.equal((await localTests(run, tracked.tree)).status, 'passed');
});

test('a container test streams the whole tree, even past 64 MB', { skip: process.platform === 'win32' }, async t => {
  const { cwd, git } = repo({ 'big.bin': Buffer.alloc(70 << 20), 'a.txt': 'a\n' });
  const bin = tmp();
  writeFileSync(join(bin, 'docker'), `#!/bin/sh
case "$*" in
  *"context inspect"*) echo "unix:///var/run/docker.sock";;
  *"image inspect"*) printf 'sha256:%064d\\n' 0;;
  *" run "*) n=$(wc -c); echo "# pass 1"; echo "received $n";;
esac
`);
  chmodSync(join(bin, 'docker'), 0o755);
  const path = process.env.PATH;
  process.env.PATH = bin + ':' + path;
  t.after(() => { process.env.PATH = path; });
  const result = await testTree({ cwd, tree: git('rev-parse', 'HEAD^{tree}') });
  assert.equal(result.status, 'passed', result.output);
  assert.ok(Number(/received\s+(\d+)/.exec(result.output)[1]) > 70 << 20);
});

function launcher(hook) {
  const { cwd, git } = repo({ 'a.txt': 'a\n' });
  const store = new Store();
  let started = false;
  const center = deliveryCenter(store, () => {}, () => true, Date.now, {
    checkProvider: async () => {},
    startAgent: () => { started = true; },
    newWorkspace: (...args) => hook(center, newWorkspace, args),
  });
  return { cwd, git, store, center, started: () => started };
}
const launch = async (center, cwd) => {
  const task = await center.action({ action: 'edit', title: 'run', criteria: '', cwd, deps: [], keys: [] });
  return center.action({ ...task, action: 'launch', base: 'main', sha: (await inspect(cwd)).tips.main, agent: 'codex', prompt: 'go', trusted: true });
};

test('shutting down while a worktree is made starts no agent and leaves no worktree or branch', async t => {
  let closing;
  const { cwd, git, store, center, started } = launcher(async (center, make, args) => {
    const ws = await make(...args);
    closing = center.close();
    return ws;
  });
  t.after(() => store.close());
  await assert.rejects(launch(center, cwd), /shut down/);
  await closing;
  assert.equal(started(), false);
  assert.doesNotMatch(git('worktree', 'list'), /-sb-/);
  assert.doesNotMatch(git('branch', '--list', 'session-board/*'), /session-board/);
});

test('a worktree checkout caught by shutdown is stopped and cleaned up', async t => {
  const { cwd, git, store, center, started } = launcher(async (center, make, args) => {
    center.close();
    return make(...args);
  });
  t.after(() => store.close());
  await assert.rejects(launch(center, cwd), /abort/i);
  assert.equal(started(), false);
  assert.doesNotMatch(git('worktree', 'list'), /-sb-/);
  assert.doesNotMatch(git('branch', '--list', 'session-board/*'), /session-board/);
});

test('closing delivery waits for a launch to clean up, but not forever', { timeout: 15000 }, async t => {
  let release;
  const { cwd, store, center } = launcher(() => new Promise((_, fail) => { release = () => fail(Error('stopped')); }));
  t.after(() => store.close());
  const launched = launch(center, cwd).catch(() => {});
  while (!release) await new Promise(ok => setTimeout(ok, 5));
  let done = false;
  const closing = center.close().then(() => { done = true; });
  await new Promise(ok => setTimeout(ok, 50));
  assert.equal(done, false);
  release();
  await closing;
  await launched;
  assert.equal(done, true);
});
