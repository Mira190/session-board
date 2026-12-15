// Round-6 review: the hub's clients (doctor, push, remote machines, git, Codex)
// and the parts that grow with a long-lived board. Each test fails without its fix.
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { createServer } from 'node:net';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHub } from '../src/hub.js';
import { Store } from '../src/store.js';
import { createNotifier } from '../src/notify.js';
import { fromHook } from '../src/adapters/hooks.js';
import { doctor } from '../src/doctor.js';
import * as cloudgit from '../src/cloudgit.js';
import * as codexapp from '../src/codexapp.js';
import * as codexcloud from '../src/codexcloud.js';
import * as install from '../src/install.js';
import * as transcripts from '../src/transcripts.js';

const temp = (p) => mkdtempSync(join(tmpdir(), p));
const BIN = fileURLToPath(new URL('../bin/session-board.js', import.meta.url));

test('git keeps the ssh program the person chose, and still never stops to ask', () => {
  const { sshCommand } = cloudgit;
  assert.equal(typeof sshCommand, 'function');
  assert.equal(sshCommand({}), 'ssh -o BatchMode=yes');
  assert.equal(sshCommand({}, 'ssh -i ~/.ssh/work'), 'ssh -i ~/.ssh/work -o BatchMode=yes', 'core.sshCommand is kept');
  assert.equal(sshCommand({ GIT_SSH_COMMAND: 'ssh -p 2222' }, 'ssh -i x'), 'ssh -p 2222 -o BatchMode=yes', 'the variable wins, as in git');
  assert.equal(sshCommand({ GIT_SSH_COMMAND: 'C:/PuTTY/plink.exe' }), 'C:/PuTTY/plink.exe -batch', 'plink has its own switch');
  assert.equal(sshCommand({ GIT_SSH: '/usr/bin/my-ssh' }), null, 'GIT_SSH is left to git');
});

test('a scan through ssh runs the program from core.sshCommand', { skip: process.platform === 'win32' && 'a shell script stands in for ssh' }, () => {
  const dir = temp('sb-ssh-');
  const log = join(dir, 'args');
  const fake = join(dir, 'fake-ssh');
  writeFileSync(fake, `#!/bin/sh\necho "$@" >> '${log}'\nexit 1\n`);
  chmodSync(fake, 0o755);
  const config = join(dir, 'gitconfig');
  writeFileSync(config, `[core]\n\tsshCommand = ${fake}\n`);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1' };
  delete env.GIT_SSH_COMMAND;
  delete env.GIT_SSH;
  const url = new URL('../src/cloudgit.js', import.meta.url).href;
  const out = spawnSync(process.execPath, ['--input-type=module', '-e', `const { lsRemote } = await import(${JSON.stringify(url)}); console.log(JSON.stringify(await lsRemote('ssh://git@example.invalid/team/repo.git')));`], { env, encoding: 'utf8', timeout: 60_000 });
  assert.equal(out.stdout.trim(), 'null', 'the fake ssh fails, so the scan finds nothing');
  assert.ok(existsSync(log), 'git ran the configured program, not plain ssh');
  assert.match(readFileSync(log, 'utf8'), /-o BatchMode=yes/, 'with prompts turned off');
});

function fakeChild() {
  const child = new EventEmitter();
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.kill = () => child.emit('close');
  return child;
}

test('on Windows the Codex shim is started through a shell; a full path is started as it is', () => {
  const seen = [];
  const launch = (command, args, opts) => { seen.push({ command, shell: opts.shell, hide: opts.windowsHide }); return fakeChild(); };
  for (const [platform, command] of [['win32', 'codex'], ['win32', 'C:\\tools\\codex.exe'], ['linux', 'codex']]) {
    codexapp.connect({ launch, platform, command }).close();
  }
  assert.deepEqual(seen.map((s) => s.shell), [true, false, false]);
  assert.ok(seen.every((s) => s.hide), 'no console window flashes up');
  assert.equal(typeof codexcloud.runOptions, 'function');
  assert.equal(codexcloud.runOptions('win32').shell, true);
  assert.equal(codexcloud.runOptions('darwin').shell, false);
});

test('a machine reached through ssh gets hooks that carry the hub\'s token when it has one', () => {
  const { remoteHooks } = install;
  assert.equal(typeof remoteHooks, 'function');
  const http = (hooks) => Object.values(hooks).flat().flatMap((g) => g.hooks).filter((h) => h.type === 'http');
  const withToken = http(remoteHooks({ port: '4590', host: 'devbox', token: 'secret' }));
  assert.ok(withToken.length > 3);
  for (const h of withToken) {
    assert.equal(h.headers.Authorization, 'Bearer $SESSION_BOARD_TOKEN', 'the value comes from that machine, not this one');
    assert.ok(h.allowedEnvVars.includes('SESSION_BOARD_TOKEN'));
    assert.ok(h.url.startsWith('http://127.0.0.1:4590/'));
  }
  assert.ok(!JSON.stringify(remoteHooks({ port: '4590', host: 'devbox', token: 'secret' })).includes('secret'), 'the token itself is never printed');
  assert.ok(http(remoteHooks({ port: '4590', host: 'devbox' })).every((h) => !h.headers.Authorization));
});

test('doctor names a refused token instead of calling the hub unreachable, and notices the hooks would be refused', async (t) => {
  const hub = createHub({ localHost: 'laptop', token: 'right-token' });
  const { port } = await hub.listen(0, '127.0.0.1');
  t.after(() => hub.close());
  const url = `http://127.0.0.1:${port}`;
  const run = async (opts) => {
    const lines = [];
    const out = await doctor({ url, agents: async () => [], log: (l) => lines.push(l), ...opts });
    return { ...out, text: lines.join('\n') };
  };
  const wrong = await run({ token: 'wrong-token', env: {} });
  assert.match(wrong.text, /FAIL {2}the hub at .* refused the token/);
  assert.doesNotMatch(wrong.text, /not reachable/);
  assert.match(wrong.text, /not the one the hub was started with/);
  const none = await run({ token: null, env: {} });
  assert.match(none.text, /the hub was started with a token; set SESSION_BOARD_TOKEN/);

  const unset = await run({ token: 'right-token', env: { PATH: process.env.PATH } });
  assert.match(unset.text, /reachable at/);
  assert.match(unset.text, /note {2}SESSION_BOARD_TOKEN is not set in this shell/);
  const same = await run({ token: 'right-token', env: { PATH: process.env.PATH, SESSION_BOARD_TOKEN: 'right-token' } });
  assert.doesNotMatch(same.text, /SESSION_BOARD_TOKEN is/);
});

test('doctor gives up on a hub that accepts the connection and never answers', { timeout: 20_000 }, async (t) => {
  const sockets = [];
  const server = createServer((s) => sockets.push(s)); // never replies
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { for (const s of sockets) s.destroy(); server.close(); });
  const lines = [];
  const started = Date.now();
  const { failed } = await doctor({ url: `http://127.0.0.1:${server.address().port}`, agents: async () => [], log: (l) => lines.push(l), env: {}, timeoutMs: 300 });
  assert.ok(Date.now() - started < 5000);
  assert.ok(failed >= 1);
  assert.match(lines.join('\n'), /FAIL {2}not reachable/);
});

test('phone pushes give up on a push service that does not answer', async () => {
  const signals = [];
  const env = { SESSION_BOARD_NTFY: 'https://ntfy.example/t', SESSION_BOARD_WEBHOOK: 'https://hooks.example/x', SESSION_BOARD_LANG: 'en' };
  const fetcher = async (url, init) => { signals.push([url, init.signal]); return { ok: true }; };
  const n = createNotifier({ env, fetcher, delayMs: 10 });
  n.consider({ key: 'a', session_id: 'a', title: 'a', state: 'needs_input', since: 1, waiting: { kind: 'question' }, terminal_ts: 0 });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(signals.length, 2, 'ntfy and the webhook');
  for (const [url, signal] of signals) assert.ok(signal instanceof AbortSignal, `${url} has a time limit`);
});

test('a hook with an option this version does not know still exits quietly', () => {
  const home = temp('sb-args-');
  const env = { ...process.env, SESSION_BOARD_HOME: home, HOME: home, USERPROFILE: home };
  const hook = spawnSync(process.execPath, [BIN, 'hook', 'claude', '--host', 'x', '--from-a-newer-version', 'y'], { input: '{}', env, encoding: 'utf8', timeout: 30_000 });
  assert.equal(hook.status, 0);
  assert.equal(hook.stderr.trim(), '');
  const status = spawnSync(process.execPath, [BIN, 'statusline', '--from-a-newer-version'], { input: '{}', env, encoding: 'utf8', timeout: 30_000 });
  assert.equal(status.status, 0);
  // Any other command still refuses an unknown option, in one line.
  const other = spawnSync(process.execPath, [BIN, 'doctor', '--bogus'], { env, encoding: 'utf8', timeout: 30_000 });
  assert.equal(other.status, 1);
  assert.match(other.stderr, /Unknown option '--bogus'/);
  assert.doesNotMatch(other.stderr, /at parseArgs|node:internal/, 'no stack trace');
});

test('output tokens count the whole session, however long its file', async () => {
  const dir = temp('sb-usage-');
  const path = join(dir, 's.jsonl');
  const reply = (id, out) => JSON.stringify({ type: 'assistant', requestId: id, message: { model: 'claude-x', usage: { input_tokens: 10, output_tokens: out } } }) + '\n';
  const filler = JSON.stringify({ type: 'user', message: { content: 'x'.repeat(4000) } }) + '\n';
  let text = reply('r1', 50) + reply('r1', 100); // one request, reported twice: the last counts
  for (let i = 0; i < 2000; i++) text += filler; // about 8 MB in between
  text += reply('r2', 7);
  writeFileSync(path, text);
  const first = await transcripts.usageFor('claude', path);
  assert.equal(first.output_tokens, 107, 'the start of a long file counts too');
  // Only what was added is read next time, and half a line waits for the rest.
  const tail = reply('r3', 30);
  appendFileSync(path, tail.slice(0, 20));
  assert.equal((await transcripts.usageFor('claude', path)).output_tokens, 107);
  appendFileSync(path, tail.slice(20));
  assert.equal((await transcripts.usageFor('claude', path)).output_tokens, 137);
  // Two looks at once do not count the same lines twice.
  appendFileSync(path, reply('r4', 3));
  const both = await Promise.all([transcripts.usageFor('claude', path), transcripts.usageFor('claude', path)]);
  assert.deepEqual(both.map((u) => u.output_tokens), [140, 140]);
  // A file that was replaced is read again from the start.
  writeFileSync(path, reply('n1', 5));
  assert.equal((await transcripts.usageFor('claude', path)).output_tokens, 5);
});

test('a snapshot rewrites only the sessions that changed since the last one', () => {
  const path = join(temp('sb-snap-'), 'db.sqlite');
  const prompt = (session_id, prompt_id) => fromHook('claude', { session_id, hook_event_name: 'UserPromptSubmit', prompt: 'go', prompt_id }, { now: 1 })[0];
  let store = new Store(path, { snapshotEvery: Infinity });
  for (let i = 0; i < 20; i++) store.append(prompt(`s${i}`, 'p1'));
  assert.ok(store.saveSnapshot());
  const rows = () => new Map(store.db.prepare('SELECT key, body FROM snapshot_sessions').all().map((r) => [r.key, r.body]));
  assert.equal(rows().size, 20);
  // Write one untouched session's row in another (equivalent) form: a full
  // rewrite would put it back the way JSON.stringify writes it.
  const kept = JSON.stringify(store.get('claude:s5'), null, 1);
  store.db.prepare('UPDATE snapshot_sessions SET body = ? WHERE key = ?').run(kept, 'claude:s5');
  store.append(prompt('s1', 'p2'));
  store.saveSnapshot();
  assert.equal(rows().get('claude:s5'), kept, 'an unchanged session is not written again');
  assert.equal(JSON.parse(rows().get('claude:s1')).turns, 2, 'the changed one is');
  const expected = store.list();
  store.close();
  store = new Store(path);
  assert.equal(store.replayed, 0);
  assert.deepEqual(store.list(), expected);
  // Rows from a snapshot made by other code are all replaced on the next save.
  store.db.prepare('INSERT INTO snapshot_sessions (key, pos, body) VALUES (?, 99, ?)').run('claude:ghost', JSON.stringify({ key: 'claude:ghost', state: 'working' }));
  store.db.close();
  store = new Store(path, { version: 'from-other-code' });
  store.close();
  store = new Store(path, { version: 'from-other-code' });
  assert.equal(store.get('claude:ghost'), undefined);
  assert.deepEqual(store.list(), expected);
  store.close();
});
