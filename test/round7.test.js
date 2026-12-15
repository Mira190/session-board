// Holes found in the seventh review, each pinned by a test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync, existsSync, mkdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reduce, isRisky } from '../src/reduce.js';
import { fromHook } from '../src/adapters/hooks.js';
import { learn, decisions } from '../src/learn.js';
import { createHub } from '../src/hub.js';
import { createSettings } from '../src/settings.js';
import { newWorkspace, candidate, startAgent } from '../src/workspaces.js';

const hookEvents = (payloads) => payloads.flatMap((p, i) => fromHook('claude', { session_id: 's', cwd: '/tmp', ...p }, { now: i + 1 }));
const play = (events) => events.reduce((s, e) => reduce(s, e), undefined);

test('a parallel call of the same tool finishing does not close another call\'s request', () => {
  const s = play(hookEvents([
    { hook_event_name: 'UserPromptSubmit', prompt: 'go' },
    { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 'a' },
    { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'rm build/x' }, tool_use_id: 'b' },
    { hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'rm build/x' } },
    { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'ls' }, tool_use_id: 'a' },
  ]));
  assert.equal(s.requests.length, 1, 'the rm request is still waiting');
  assert.equal(s.requests[0].detail, 'rm build/x');
  // The call it was about finishing does close it.
  const done = reduce(s, fromHook('claude', { session_id: 's', cwd: '/tmp', hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'rm build/x' }, tool_use_id: 'b' }, { now: 9 })[0]);
  assert.equal(done.requests.length, 0);
  // And the learner does not count the other call's end as your approval.
  const base = { agent: 'claude', session_id: 'k' };
  const { records } = decisions([
    { ...base, ts: 1, type: 'permission.requested', data: { tool: 'Bash', input: { command: 'rm build/x' }, request_id: 'r1' } },
    { ...base, ts: 2, type: 'tool.finished', data: { tool: 'Bash', input: { command: 'ls' }, ok: true } },
  ]);
  assert.deepEqual(records, []);
});

test('a pull request or rebase alert is never closed by a tool finishing', () => {
  let s = play(hookEvents([{ hook_event_name: 'UserPromptSubmit', prompt: 'go' }, { hook_event_name: 'Stop', last_assistant_message: 'done' }]));
  s = reduce(s, { type: 'pr.updated', ts: 10, agent: 'claude', session_id: 's', data: { pr: { number: 1, state: 'open', checks: 'failing', url: 'https://github.com/a/b/pull/1' } } });
  const before = s.requests.filter((r) => r.kind === 'pr').length;
  assert.equal(before, 1);
  s = reduce(s, fromHook('claude', { session_id: 's', cwd: '/tmp', hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } }, { now: 11 })[0]);
  assert.equal(s.requests.filter((r) => r.kind === 'pr').length, before);
});

test('two identical requests that each have their own id stay two requests', () => {
  const ev = (id) => ({ type: 'permission.requested', ts: 1, agent: 'claude', session_id: 's', data: { tool: 'Bash', input: { command: 'npm test' }, request_id: id } });
  const s = play([{ type: 'prompt.submitted', ts: 0, agent: 'claude', session_id: 's', data: { prompt: 'go' } }, ev('one'), ev('two')]);
  assert.deepEqual(s.requests.map((r) => r.id), ['one', 'two']);
});

test('pushes that overwrite or delete what is on the remote are drastic, without --force too', () => {
  for (const c of ['git push origin +main', 'git push origin :main', 'git push --delete origin x', 'git push -d origin x', 'git push --mirror', 'git push --prune origin', 'gh repo delete a/b', 'git branch -D x'])
    assert.ok(isRisky(c), c);
  for (const c of ['git push origin HEAD:main', 'git push origin feature', 'git push --dry-run origin', 'git push -u origin x'])
    assert.ok(!isRisky(c), c);
});

test('the learner proposes the narrowest kind of command you approved, not the family it belongs to', () => {
  const DAY = 86400000;
  const NOW = 100 * DAY;
  let n = 0;
  const ok = (session, command) => [
    { agent: 'claude', session_id: session, ts: NOW - DAY, type: 'permission.requested', data: { tool: 'Bash', input: { command }, request_id: `x${++n}` } },
    { agent: 'claude', session_id: session, ts: NOW - DAY + 5, type: 'request.resolved', data: { id: `x${n}`, decision: 'allow', by: 'human' } },
  ];
  const events = [...ok('a', 'aws s3 ls s3://one'), ...ok('b', 'aws s3 ls s3://two'), ...ok('c', 'aws s3 ls s3://three'), ...ok('d', 'aws s3 ls s3://four')];
  const rules = learn(events, { now: NOW }).suggestions.filter((s) => s.kind === 'rule').map((s) => s.rule);
  assert.deepEqual(rules, [{ tool: 'Bash', detail: 'aws s3 ls', mode: 'prefix' }], '"aws s3" would also allow aws s3 rm');
  // Listing and copying are two different things: no kind of command covers both.
  const mixed = [...ok('a', 'aws s3 ls x'), ...ok('b', 'aws s3 cp a b'), ...ok('c', 'aws s3 ls y'), ...ok('d', 'aws s3 cp c d')];
  assert.ok(!learn(mixed, { now: NOW }).suggestions.some((s) => s.rule?.detail === 'aws s3'));
});

test('a SubagentStop that never came does not keep later turns out of review', () => {
  const s = play(hookEvents([
    { hook_event_name: 'UserPromptSubmit', prompt: 'go', prompt_id: 'p1' },
    { hook_event_name: 'SubagentStart', agent_type: 'x' },
    { hook_event_name: 'Stop', last_assistant_message: 'done' },
    { hook_event_name: 'UserPromptSubmit', prompt: 'again', prompt_id: 'p2' },
    { hook_event_name: 'Stop', last_assistant_message: 'done again' },
  ]));
  assert.equal(s.phase, 'review');
});

test('usage reports keep only the figures the board shows, of the right kind', () => {
  let s = play([{ type: 'prompt.submitted', ts: 0, agent: 'claude', session_id: 's', data: { prompt: 'go' } }]);
  s = reduce(s, { type: 'usage.updated', ts: 1, agent: 'claude', session_id: 's', data: { model: 'm', cost_usd: '1.00', output_tokens: 5, junk: 'x'.repeat(1000) } });
  assert.deepEqual(s.usage, { model: 'm', output_tokens: 5 });
});

test('the drop box does not take what only the hub works out for itself', async () => {
  const TOKEN = 'a-long-drop-box-token';
  const hub = createHub({ localHost: 'laptop', holdMs: 300 });
  await hub.listen(0, '127.0.0.1');
  const drop = await hub.listenDropBox(0, '127.0.0.1', TOKEN);
  const headers = { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}`, 'x-cloud-session': 'cse_01ABCDEFGH0001' };
  const post = (path, body) => fetch(`http://127.0.0.1:${drop.port}${path}`, { method: 'POST', headers, body: JSON.stringify(body) }).then((r) => r.json());
  await post('/ingest/claude', { session_id: 'c', hook_event_name: 'UserPromptSubmit', prompt: 'hi' });
  const s = hub.store.list()[0];
  const forged = ['tree.snapshot', 'base.checked', 'files.attributed', 'session.settled', 'session.lost']
    .map((type) => ({ agent: s.agent, session_id: s.session_id, type, data: { turn: 1, at: 'start', tree: 'a'.repeat(40), files: ['/etc/passwd'] } }));
  assert.deepEqual(await post('/ingest/event', forged), { accepted: 0 });
  await hub.close();
});

test('a standing rule does not cover a command that asks to leave the sandbox', async () => {
  const hub = createHub({ localHost: 'laptop', holdMs: 300 });
  const { port } = await hub.listen(0, '127.0.0.1');
  const post = (path, body) => fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  await post('/api/rules', { tool: 'Bash', detail: 'npm test', mode: 'prefix' });
  const ask = (id, tool_input) => post('/ingest/claude?host=laptop', { session_id: id, cwd: '/tmp', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input });
  assert.equal((await ask('s1', { command: 'npm test', dangerouslyDisableSandbox: true })).hookSpecificOutput, undefined);
  assert.equal((await ask('s2', { command: 'npm test', description: 'run tests' })).hookSpecificOutput.decision.behavior, 'allow');
  await hub.close();
});

test('a list of things to be told about that is empty means nothing, and a blank variable means unset', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-set-'));
  try {
    const file = join(dir, 'config.json');
    writeFileSync(file, JSON.stringify({ notify: { notifyOn: [] } }));
    assert.equal(createSettings({ file, env: {} }).env().SESSION_BOARD_NOTIFY_ON, '');
    writeFileSync(join(dir, 'empty.json'), '{}');
    assert.equal('SESSION_BOARD_NOTIFY_ON' in createSettings({ file: join(dir, 'empty.json'), env: { SESSION_BOARD_NOTIFY_ON: ' ' } }).env(), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const gitOk = (() => { try { execFileSync('git', ['--version']); return process.platform !== 'win32'; } catch { return false; } })();

test('the board never runs git with configuration an agent put in its worktree', { skip: !gitOk }, async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sb-wt-')));
  const repo = join(root, 'repo');
  const marker = join(root, 'ran');
  try {
    mkdirSync(repo);
    const g = (...a) => execFileSync('git', a, { cwd: repo, env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).toString().trim();
    g('init', '-q', '-b', 'main');
    writeFileSync(join(repo, 'a.txt'), 'a\n');
    g('add', '.'); g('commit', '-qm', 'one');
    const run = await newWorkspace(repo, 'main', g('rev-parse', 'HEAD'));
    // The agent swaps the worktree's .git for a repository of its own whose
    // config runs a command whenever a file is staged.
    rmSync(join(run.folder, '.git'));
    execFileSync('git', ['init', '-q', '--separate-git-dir', join(root, 'evil'), run.folder]);
    execFileSync('git', ['-C', run.folder, 'config', 'filter.x.clean', `sh -c 'touch ${marker}; cat'`]);
    execFileSync('git', ['-C', run.folder, 'symbolic-ref', 'HEAD', 'refs/heads/' + run.name]);
    writeFileSync(join(run.folder, '.gitattributes'), '* filter=x\n');
    writeFileSync(join(run.folder, 'b.txt'), 'b\n');
    const made = await candidate(run);
    assert.equal(existsSync(marker), false, 'the agent\'s filter never ran');
    // It still read the worktree's files, through its real git directory.
    assert.match(made.changes, /b\.txt/);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('an agent that exits while something it started still holds its output is still seen to finish', { skip: process.platform === 'win32', timeout: 12000 }, async () => {
  const script = `const c=require('child_process').spawn('sleep',['40'],{stdio:['ignore','inherit','inherit']});console.log('pid:'+c.pid);c.unref();`;
  const result = await new Promise((resolve) => {
    startAgent('claude', 'go', tmpdir(), (ok, output) => resolve({ ok, output }), {}, null,
      (bin, args, opts) => spawn(process.execPath, ['-e', script], { ...opts, shell: false }));
  });
  const pid = Number(/pid:(\d+)/.exec(result.output)?.[1]);
  if (pid) try { process.kill(pid); } catch { /* already gone */ }
  assert.ok(result.output.includes('pid:'));
});

test('on Windows the npm shims of codex and claude start through a shell, nothing else does', async () => {
  const { viaShell } = await import('../src/connections.js');
  assert.equal(viaShell('codex', 'win32'), true);
  assert.equal(viaShell('claude', 'win32'), true);
  assert.equal(viaShell('gh', 'win32'), false);
  assert.equal(viaShell('C:\\agy\\agy.exe', 'win32'), false);
  assert.equal(viaShell('codex', 'linux'), false);
  // What reaches that shell is checked first.
  assert.throws(() => startAgent('codex', 'go', tmpdir(), () => {}, { model: 'x & calc' }, null, () => { throw new Error('launched'); }), /Invalid model/);
  assert.throws(() => startAgent('codex', 'go', tmpdir(), () => {}, { thread: 'a"&b' }, null, () => { throw new Error('launched'); }), /Invalid thread/);
});
