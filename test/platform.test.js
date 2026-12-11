// Install and platform behaviour: what runs where, and what the board says
// when it can see less than everything. Kept free of git, tmux and POSIX
// paths so it runs on every platform in CI, Windows included.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { classify, parseWin32Processes, livenessOf, liveAgents } from '../src/reconcile.js';
import { createHub } from '../src/hub.js';
import { doctor } from '../src/doctor.js';
import { nodeTooOld } from '../src/runtime.js';

const BIN = fileURLToPath(new URL('../bin/session-board.js', import.meta.url));
const ROOT = fileURLToPath(new URL('..', import.meta.url));

test('agent processes are recognised from Windows command lines too', () => {
  assert.equal(classify('"C:\\Program Files\\nodejs\\node.exe" C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js'), 'claude',
    'npm starts Claude Code as node + cli.js, under a quoted path with a space');
  assert.equal(classify('"C:\\Users\\me\\.local\\bin\\claude.exe" --resume abc'), 'claude');
  assert.equal(classify('C:\\Users\\me\\AppData\\Roaming\\npm\\node_modules\\@openai\\codex\\vendor\\codex-x86_64-pc-windows-msvc.exe'), 'codex');
  assert.equal(classify('node /usr/lib/node_modules/@anthropic-ai/claude-code/cli.js'), 'claude', 'the same layout elsewhere');
  assert.equal(classify('"C:\\Program Files\\nodejs\\node.exe" C:\\repo\\bin\\session-board.js hook claude'), null, 'our own bridge is not an agent');
  assert.equal(classify('"C:\\Program Files\\nodejs\\node.exe"'), null);
});

test('the Windows process list is read from PowerShell JSON, one row or many', () => {
  const many = JSON.stringify([
    { ProcessId: 4, CommandLine: null }, // other users' processes have no command line
    { ProcessId: 812, CommandLine: '"C:\\Program Files\\nodejs\\node.exe" C:\\npm\\node_modules\\@anthropic-ai\\claude-code\\cli.js' },
    { ProcessId: 900, CommandLine: 'C:\\tools\\codex.exe' },
    { ProcessId: 901, CommandLine: 'C:\\Windows\\explorer.exe' },
  ]);
  assert.deepEqual(parseWin32Processes(many), [
    { agent: 'claude', pid: 812, cwd: null },
    { agent: 'codex', pid: 900, cwd: null },
  ]);
  assert.deepEqual(parseWin32Processes(JSON.stringify({ ProcessId: 7, CommandLine: 'claude.exe' })), [{ agent: 'claude', pid: 7, cwd: null }]);
  assert.equal(parseWin32Processes('not json'), null, 'unreadable output means no list, not an empty one');
  assert.equal(parseWin32Processes(''), null);
});

test('how much the lost-session check can see is named, never silently reduced', async () => {
  assert.equal(livenessOf(null), 'off');
  assert.equal(livenessOf([]), 'full');
  assert.equal(livenessOf(Object.assign([], { cwdUnknown: true })), 'process');

  const list = await liveAgents();
  assert.ok(Array.isArray(list), `the process list works on ${process.platform}`);
  if (process.platform === 'win32') assert.equal(livenessOf(list), 'process', 'Windows gives processes without folders');
  if (process.platform === 'linux') assert.equal(livenessOf(list), 'full');
});

test('the hub reports what its lost-session check can see, from its first look', async () => {
  for (const [procs, mode] of [[null, 'off'], [Object.assign([], { cwdUnknown: true }), 'process'], [[], 'full']]) {
    let calls = 0;
    const hub = createHub({ agents: async () => (calls += 1, procs) });
    assert.equal(hub.snapshot().liveness, null, 'unknown before the first look');
    assert.equal(await hub.reconcile(), 0);
    assert.equal(calls, 1, 'the first run looks even with nothing to judge');
    assert.deepEqual(hub.snapshot().liveness, { mode, platform: process.platform });
    await hub.reconcile();
    assert.equal(calls, 1, 'later runs look only when a session is in question');
    await hub.close();
  }
});

test('doctor says when crashed sessions cannot be detected, and why', async () => {
  const run = async (procs, platform) => {
    const lines = [];
    await doctor({ url: 'http://127.0.0.1:1', agents: async () => procs, platform, log: (l) => lines.push(l) });
    return lines.join('\n');
  };
  assert.match(await run([], 'linux'), /ok {4}the hub can see agent processes and the folder each runs in/);
  assert.match(await run(Object.assign([], { cwdUnknown: true }), 'win32'), /note {2}the hub can see agent processes but not their folders\n.*Windows does not expose that/);
  assert.match(await run(Object.assign([], { cwdUnknown: true }), 'darwin'), /install lsof/);
  const off = await run(null, 'win32');
  assert.match(off, /FAIL {2}the hub cannot list processes/);
  assert.match(off, /powershell\.exe/);
});

test('the minimum Node is the first that has node:sqlite without a flag', () => {
  for (const v of ['18.20.4', '20.11.1', '22.5.0', '22.12.0', '23.3.0']) assert.equal(nodeTooOld(v), true, v);
  for (const v of ['22.13.0', '22.21.1', '23.4.0', '24.0.0', '25.2.1']) assert.equal(nodeTooOld(v), false, v);
});

test('on a Node without node:sqlite the command says what to install instead of crashing on an import', () => {
  // Pretend to be an older Node: the check must run before any import.
  const old = spawnSync(process.execPath, ['--import', "data:text/javascript,Object.defineProperty(process.versions,'node',{value:'20.11.1'})", BIN, 'up'], { encoding: 'utf8' });
  assert.equal(old.status, 1);
  assert.match(old.stderr, /needs Node\.js 22\.13 or newer; this is v20\.11\.1/);
  const bridge = spawnSync(process.execPath, ['--import', "data:text/javascript,Object.defineProperty(process.versions,'node',{value:'20.11.1'})", BIN, 'hook', 'claude', '--url', 'http://127.0.0.1:1'], { input: '{}', encoding: 'utf8' });
  assert.equal(bridge.status, 0, 'the hook bridge needs only fetch and must never fail the agent');
  assert.equal(bridge.stderr, '');
  const ok = spawnSync(process.execPath, [BIN, '--help'], { encoding: 'utf8' });
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /session-board up/);
});

test('the published package contains what runs and nothing else', () => {
  const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(pkg.files, ['bin/', 'src/', 'public/']);
  assert.equal(pkg.bin['session-board'], 'bin/session-board.js');
  assert.equal(pkg.engines.node, '>=22.13');
  assert.ok(pkg.repository?.url, 'a repository link for the registry page');
  assert.ok(!pkg.dependencies, 'no dependencies');
  // Every relative import in shipped code stays inside the shipped folders.
  for (const dir of ['bin', 'src', 'src/adapters', 'public']) {
    for (const file of readdirSync(join(ROOT, dir)).filter((f) => f.endsWith('.js'))) {
      const from = join(ROOT, dir, file);
      for (const [, spec] of readFileSync(from, 'utf8').matchAll(/(?:from |import\()\s*'(\.{1,2}\/[^']+)'/g)) {
        const top = relative(ROOT, fileURLToPath(new URL(spec, pathToFileURL(from)))).split(sep)[0];
        assert.ok(['bin', 'src', 'public'].includes(top), `${dir}/${file} imports ${spec}, outside the package`);
      }
    }
  }
});

test('one uninstall removes everything it added and leaves the rest of the config alone', () => {
  const root = mkdtempSync(join(tmpdir(), 'sb-uninst-'));
  const env = { ...process.env, CLAUDE_CONFIG_DIR: join(root, 'claude'), CODEX_HOME: join(root, 'codex'), SESSION_BOARD_HOME: join(root, 'board') };
  mkdirSync(env.CLAUDE_CONFIG_DIR);
  mkdirSync(env.CODEX_HOME);
  const mine = { hooks: { Stop: [{ hooks: [{ type: 'command', command: 'say done' }] }] }, model: 'x' };
  writeFileSync(join(env.CLAUDE_CONFIG_DIR, 'settings.json'), JSON.stringify(mine));
  const cli = (...args) => spawnSync(process.execPath, [BIN, ...args], { env, encoding: 'utf8' });
  for (const agent of ['claude', 'codex']) assert.equal(cli('install', agent, '--url', 'http://127.0.0.1:4590').status, 0);
  assert.equal(cli('install', 'claude', '--statusline').status, 0);
  const read = (agent) => JSON.parse(readFileSync(agent === 'claude' ? join(env.CLAUDE_CONFIG_DIR, 'settings.json') : join(env.CODEX_HOME, 'hooks.json'), 'utf8'));
  assert.ok(read('claude').hooks.PermissionRequest && read('claude').statusLine);

  const dry = cli('uninstall', '--dry-run');
  assert.match(dry.stdout, /claude: would remove/);
  assert.ok(read('claude').hooks.PermissionRequest, 'a dry run writes nothing');

  const out = cli('uninstall');
  assert.equal(out.status, 0);
  assert.match(out.stdout, /claude: removed the hooks/);
  assert.match(out.stdout, /codex: removed the hooks/);
  assert.ok(out.stdout.includes(env.SESSION_BOARD_HOME), 'says where the board data is');
  assert.deepEqual(read('claude'), mine, 'the user’s own hooks and settings are exactly as before');
  assert.deepEqual(read('codex'), {});
  assert.match(cli('uninstall').stdout, /claude: nothing of ours installed/);
});
