import test from 'node:test';
import assert from 'node:assert/strict';
import { groupTasks } from '../src/tasks.js';
import { createHub } from '../src/hub.js';
import { createMcp } from '../src/mcp.js';

const s = (key, over = {}) => ({ key, created_ts: Number(key.replace(/\D/g, '')) || 0, repo: 'api', branch: 'main', title: `unique title for ${key}`, ...over });
const ids = (list) => { const m = groupTasks(list); return list.map((x) => `${x.key}:${m.get(x.key).id.replace('task:', '')}/${m.get(x.key).size}`).join(' '); };

test('sessions are one task when they share an opening instruction or a feature branch', () => {
  const same = { title: 'Add pagination to the list endpoint' };
  assert.equal(ids([s('a1', same), s('b2', { ...same, title: '  add PAGINATION to the   list endpoint ' }), s('c3')]), 'a1:a1/2 b2:a1/2 c3:c3/1',
    'the same instruction, however it is spaced or cased');
  assert.equal(ids([s('a1', same), s('b2', { ...same, repo: 'web' })]), 'a1:a1/1 b2:b2/1', 'the same words in another repository are another task');
  assert.equal(ids([s('a1', { branch: 'feat/x' }), s('b2', { branch: 'feat/x' }), s('c3', { branch: 'feat/y' })]), 'a1:a1/2 b2:a1/2 c3:c3/1');
  assert.equal(ids([s('a1'), s('b2')]), 'a1:a1/1 b2:b2/1', 'sharing main means nothing');
  assert.equal(ids([s('a1', { title: 'continue' }), s('b2', { title: 'continue' })]), 'a1:a1/1 b2:b2/1', 'a prompt too short to name a task does not join');
  // Worktrees: different folders, one repository.
  assert.equal(ids([s('a1', { ...same, repo: 'api-wt1', repo_id: 'git@github.com:acme/api.git' }), s('b2', { ...same, repo: 'api-wt2', repo_id: 'git@github.com:acme/api.git' })]), 'a1:a1/2 b2:a1/2');
  // Chains: a shares a branch with b, b shares a prompt with c.
  assert.equal(ids([s('a1', { branch: 'f' }), s('b2', { branch: 'f', ...same }), s('c3', same)]), 'a1:a1/3 b2:a1/3 c3:a1/3');
  // By hand: join, and pull out.
  assert.equal(ids([s('a1'), s('b2', { task_manual: 'a1' })]), 'a1:a1/2 b2:a1/2');
  assert.equal(ids([s('a1', same), s('b2', { ...same, task_manual: 'solo' })]), 'a1:a1/1 b2:b2/1');
});

test('accept by task: everything at once, or adopt one version and file the rest; a triage agent can only annotate', async () => {
  const hub = createHub({ ignoreCwds: ['/home/me/.session-board/triage'] });
  const { port } = await hub.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const get = async (path) => (await fetch(base + path)).json();
  const hook = (agent, id, name, extra = {}) => post(`/ingest/${agent}`, { session_id: id, cwd: '/w/api', hook_event_name: name, ...extra });
  const rows = async () => Object.fromEntries((await get('/api/sessions')).sessions.map((x) => [x.session_id, x]));
  const prompt = 'Rewrite the retry logic with backoff';
  await hook('claude', 'c1', 'UserPromptSubmit', { prompt });
  await hook('codex', 'x1', 'UserPromptSubmit', { prompt });
  await hook('claude', 'c2', 'UserPromptSubmit', { prompt });
  await hook('claude', 'other', 'UserPromptSubmit', { prompt: 'Something else entirely here' });
  let r = await rows();
  assert.deepEqual([r.c1.task.size, r.x1.task.id, r.c2.task.id, r.other.task], [3, r.c1.task.id, r.c1.task.id, null]);

  await hook('claude', 'c1', 'Stop', { last_assistant_message: 'version A' });
  await hook('codex', 'x1', 'Stop', { last_assistant_message: 'version B' });
  // c2 is still working. Adopt Codex's version.
  const out = await (await post(`/api/tasks/${encodeURIComponent(r.c1.task.id)}/ack`, { adopt: 'codex:x1' })).json();
  assert.deepEqual(out, { acked: ['claude:c1', 'codex:x1'], archived: ['claude:c1'] }, 'the running attempt is left alone');
  r = await rows();
  assert.deepEqual([r.c1, r.x1.state, r.c2.state], [undefined, 'idle', 'working']);
  assert.equal((await post(`/api/tasks/${encodeURIComponent(r.x1.task.id)}/ack`, { adopt: 'claude:other' })).status, 400);

  // Pull one out by hand.
  await post(`/api/sessions/${encodeURIComponent('claude:c2')}/task`, { join: null });
  r = await rows();
  assert.deepEqual([r.c2.task, r.x1.task], [null, null], 'a task of one is just a session');

  // Triage: read what is open, attach a note, nothing else.
  await hook('claude', 'p1', 'UserPromptSubmit', { prompt: 'install deps for the importer' });
  await hook('claude', 'p1', 'Notification', { notification_type: 'permission_prompt' });
  const mcp = createMcp({ triage: true, call: (p) => get(p), post: async (p, b) => { const res = await post(p, b); const j = await res.json(); if (!res.ok) throw new Error(j.error); return j; } });
  const tool = async (name, args) => (await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).result;
  const names = (await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).result.tools.map((t) => t.name);
  assert.deepEqual(names.slice(-2), ['triage_queue', 'annotate']);
  assert.ok(!names.some((n) => /approve|allow|answer|ack|send|decide/.test(n)), 'triage adds notes, not decisions');
  const plain = (await createMcp({ call: get })({ jsonrpc: '2.0', id: 1, method: 'tools/list' })).result.tools.map((t) => t.name);
  assert.ok(!plain.includes('annotate'), 'ordinary sessions cannot write notes on their own requests');

  const { items } = JSON.parse((await tool('triage_queue', {})).content[0].text);
  const item = items.find((i) => i.kind === 'permission');
  assert.ok(item.item.startsWith('claude:p1@permission@'));
  await tool('annotate', { item: item.item, summary: 'Installs project dependencies.', suggestion: 'allow' });
  r = await rows();
  assert.deepEqual([r.p1.triage.suggestion, r.p1.triage.summary, r.p1.state], ['allow', 'Installs project dependencies.', 'needs_input'], 'noted, not decided');
  assert.ok(!JSON.parse((await tool('triage_queue', {})).content[0].text).items.some((i) => i.item === item.item), 'an annotated item is not handed out again');
  assert.equal((await tool('annotate', { item: item.item, summary: 'x', suggestion: 'approve-it' })).isError, true);

  // The note is about that request only: once it is gone, so is the note.
  await hook('claude', 'p1', 'PostToolUse', { tool_name: 'Bash' });
  await hook('claude', 'p1', 'Stop', { last_assistant_message: 'installed' });
  r = await rows();
  assert.equal(r.p1.triage, null);
  assert.equal((await tool('annotate', { item: item.item, summary: 'late', suggestion: 'allow' })).isError, true, 'a stale item cannot be annotated');

  // The triage runner's own session never reaches the board.
  await post('/ingest/claude', { session_id: 'runner', cwd: '/home/me/.session-board/triage', hook_event_name: 'UserPromptSubmit', prompt: 'triage' });
  assert.equal((await rows()).runner, undefined);
  await hub.close();
});

test('a shared branch joins sessions that followed one another, not ones that ran side by side; the task says why', () => {
  const at = (key, from, to, over = {}) => ({ key, created_ts: from, last_work_ts: to, repo: 'api', branch: 'feat/x', title: `distinct work number ${key}`, ...over });
  let m = groupTasks([at('a', 100, 200), at('b', 300, 400)]);
  assert.deepEqual([m.get('b').id, m.get('b').why], ['task:a', ['branch']], 'picked back up later: one task');
  m = groupTasks([at('a', 100, 300), at('b', 200, 400)]);
  assert.equal(m.get('b').size, 1, 'both active at once on one branch: two workers, not one task');
  m = groupTasks([at('a', 100, 300, { title: 'the very same instruction' }), at('b', 200, 400, { title: 'the very same instruction' })]);
  assert.deepEqual([m.get('b').size, m.get('b').why], [2, ['prompt']], 'the same instruction still joins them');
  m = groupTasks([at('a', 100, 300), at('b', 200, 400, { task_manual: 'a' })]);
  assert.deepEqual(m.get('a').why, ['manual']);
});

test('one session writes, another only reads: one task, with author and reviewer roles and the reason for each', () => {
  const at = (key, from, to, over = {}) => ({ key, created_ts: from, last_work_ts: to, repo: 'api', branch: 'feat/x', title: `distinct work number ${key}`, hooked: true, turns: 1, phase: 'working', files: [], checks: [], ...over });
  const edited = { files: ['/w/api/a.js'], last_edit_ts: 150 };
  // Side by side on one branch: the writer and a reviewer that ran the tests.
  let m = groupTasks([at('a', 100, 300, edited), at('b', 200, 400, { checks: [{ kind: 'test', ok: true }] })]);
  assert.deepEqual([m.get('b').id, m.get('b').why], ['task:a', ['review']]);
  assert.deepEqual(m.get('a').roles, { a: { role: 'author', why: 'edited' }, b: { role: 'reviewer', why: 'checks' } });
  // Both wrote at once: parallel workers, still not one task.
  m = groupTasks([at('a', 100, 300, edited), at('b', 200, 400, edited)]);
  assert.equal(m.get('b').size, 1);
  // Nothing done yet: no evidence either way, so no pairing.
  m = groupTasks([at('a', 100, 300, edited), at('b', 200, 400)]);
  assert.equal(m.get('b').size, 1, 'a session that has only just started is not called a reviewer');
  // Being asked to review is the weakest sign, but enough with nothing against it.
  m = groupTasks([at('a', 100, 300, edited), at('b', 200, 400, { title: 'Review the retry change on this branch' })]);
  assert.deepEqual(m.get('b').roles.b, { role: 'reviewer', why: 'asked' });
  // ...and it never outweighs edits: asked to review, but it edited, so it is a parallel writer.
  m = groupTasks([at('a', 100, 300, edited), at('b', 200, 400, { ...edited, title: 'Review and fix the retry change' })]);
  assert.equal(m.get('b').size, 1);
  // Opening the pull request makes the author; a finished turn with no edits makes the reviewer.
  m = groupTasks([at('a', 100, 300, { opened_pr: true }), at('b', 200, 400, { phase: 'review' })]);
  assert.deepEqual(m.get('a').roles, { a: { role: 'author', why: 'opened_pr' }, b: { role: 'reviewer', why: 'read' } });
  // Followed one another: the reviewer is still labelled as such.
  m = groupTasks([at('a', 100, 200, edited), at('b', 300, 400, { phase: 'idle' })]);
  assert.deepEqual([m.get('b').why, m.get('b').roles.b.role], [['review'], 'reviewer']);
  // Asked about "PR #12" from the default branch, edited nothing: reviewer of whoever wrote PR #12.
  m = groupTasks([at('a', 100, 300, { ...edited, pr: { number: 12 } }), at('b', 200, 400, { branch: 'main', title: 'Look at PR #12 and tell me what is wrong' })]);
  assert.deepEqual([m.get('b').id, m.get('b').roles.b], ['task:a', { role: 'reviewer', why: 'pr_ref' }]);
  m = groupTasks([at('a', 100, 300, { ...edited, pr: { number: 12 } }), at('b', 200, 400, { branch: 'main', repo: 'web', title: 'Look at PR #12 and tell me what is wrong' })]);
  assert.equal(m.get('b').size, 1, 'PR #12 of another repository is another pull request');
  // Pulled out by hand: no pairing.
  m = groupTasks([at('a', 100, 300, edited), at('b', 200, 400, { checks: [{ kind: 'test', ok: true }], task_manual: 'solo' })]);
  assert.deepEqual([m.get('b').size, m.get('a').roles], [1, null]);
});

test('after the default branch moves, a sibling branch that now conflicts gets a rebase card; a clean one does not', async () => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync, realpathSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { encoding: 'utf8' }).trim();
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'sb-rebase-')));
  const repo = join(root, 'repo');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  writeFileSync(join(repo, 'app.txt'), 'v1\n'); writeFileSync(join(repo, 'other.txt'), 'o\n');
  git(repo, 'add', '-A'); git(repo, 'commit', '-qm', 'init');
  const wt = (name, file, text) => {
    const dir = join(root, name);
    git(repo, 'worktree', 'add', '-q', '-b', name, dir);
    writeFileSync(join(dir, file), text); git(dir, 'commit', '-qam', name);
    return dir;
  };
  const clash = wt('feat-clash', 'app.txt', 'v1 changed on the branch\n');
  const clean = wt('feat-clean', 'other.txt', 'o changed\n');

  const hub = createHub({ localHost: 'laptop', github: { findPr: async () => null } });
  const { port } = await hub.listen(0, '127.0.0.1');
  const hook = (id, cwd, name, extra = {}) => fetch(`http://127.0.0.1:${port}/ingest/claude?host=laptop`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session_id: id, cwd, hook_event_name: name, ...extra }),
  });
  for (const [id, cwd] of [['c1', clash], ['c2', clean]]) {
    await hook(id, cwd, 'UserPromptSubmit', { prompt: `work in ${id} on its own branch` });
    await hook(id, cwd, 'Stop', { last_assistant_message: 'done' });
  }
  const s = (id) => hub.store.get(`claude:${id}`);
  for (let i = 0; i < 300 && !(s('c1').branch && s('c2').branch); i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(await hub.checkBases(), 0, 'the first look only notes where the default branch is');
  assert.equal(await hub.checkBases(), 0, 'nothing moved, nothing to check');

  // Another branch is merged into main and it touched app.txt too.
  git(repo, 'commit', '-qm', 'merged elsewhere', '--allow-empty');
  writeFileSync(join(repo, 'app.txt'), 'v2 from the merged pull request\n'); git(repo, 'commit', '-qam', 'Merge PR #3');
  assert.equal(await hub.checkBases(), 2);
  assert.deepEqual([s('c1').state, s('c1').waiting?.kind, s('c1').base_conflicts, s('c1').base_branch], ['needs_input', 'rebase', ['app.txt'], 'main']);
  assert.deepEqual([s('c2').state, s('c2').base_conflicts], ['review', []], 'merges cleanly: no card');
  const row = (await (await fetch(`http://127.0.0.1:${port}/api/sessions`)).json()).sessions.find((x) => x.key === 'claude:c1');
  assert.equal(row.waiting.capability, 'message', 'answered by sending it a message, which the board does only on a click');
  assert.equal(await hub.checkBases(), 0, 'the same answer is not recorded twice');
  await hub.close();
});
