import test from 'node:test';
import assert from 'node:assert/strict';
import { reduce, attentionQueue, promptHash } from '../src/reduce.js';
import { fromHook } from '../src/adapters/hooks.js';

let clock = 1000;
test('late and early hook confirmations match the full message, preserving only ten receipts', () => {
  let s;
  const event = (type,data) => { s = reduce(s, { agent:'codex', session_id:'long', type, data, ts:++clock }); };
  const prefix = '长'.repeat(600);
  for (let i=0;i<12;i++) {
    const text = prefix + i;
    event('human.dispatch', {id:String(i), text:prefix, hash:promptHash(text)});
    if (i===11) event('prompt.submitted', {prompt:text});
    event('reply.sent', {via:'queue',text});
  }
  assert.equal(s.dispatch.state,'received');
  assert.equal(s.dispatchHistory.length,9);
  event('prompt.submitted', {prompt:prefix});
  assert.ok(s.dispatchHistory.every(r=>r.state==='submitted'));
  event('prompt.submitted', {prompt:prefix+'6'});
  assert.deepEqual(s.dispatchHistory.filter(r=>r.state==='received').map(r=>r.id),['6']);
  assert.equal(s.dispatch.id,'11');
});
const run = (agent, id, steps, start) =>
  steps.reduce((s, [hook_event_name, extra]) => {
    clock += 1000;
    return fromHook(agent, { session_id: id, cwd: '/w', hook_event_name, ...extra }, { now: clock })
      .reduce(reduce, s);
  }, start);

test('a turn goes working -> review, and only a human moves it on', () => {
  let s = run('claude', 'a', [
    ['SessionStart', { source: 'startup' }],
    ['UserPromptSubmit', { prompt: 'fix the bug\nmore detail' }],
    ['PreToolUse', { tool_name: 'Bash', tool_input: { command: 'npm test' } }],
  ]);
  assert.equal(s.state, 'working');
  assert.equal(s.title, 'fix the bug');
  assert.deepEqual(s.current_tool, { tool: 'Bash', detail: 'npm test' });
  s = run('claude', 'a', [['PostToolUse', { tool_name: 'Bash' }], ['Stop', { last_assistant_message: 'done' }]], s);
  assert.equal(s.state, 'review');
  assert.equal(s.last_message, 'done');
  s = reduce(s, { ts: clock, agent: 'claude', session_id: 'a', type: 'human.acknowledged' });
  assert.equal(s.state, 'idle');
});

test('permission wait survives parallel tool calls and keeps its start time', () => {
  let s = run('claude', 'b', [
    ['UserPromptSubmit', { prompt: 'go' }],
    ['PreToolUse', { tool_name: 'Bash', tool_input: { command: 'rm -rf build' } }],
    ['PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'rm -rf build' } }],
  ]);
  const since = s.since;
  assert.equal(s.state, 'needs_input');
  assert.deepEqual(s.waiting, { id: null, kind: 'permission', tool: 'Bash', detail: 'rm -rf build', questions: null, risky: true });
  assert.equal(s.requests.length, 1, 'PreToolUse + PermissionRequest + Notification are one request');
  s = run('claude', 'b', [
    ['Notification', { notification_type: 'permission_prompt', message: 'Claude needs your permission' }],
    ['PreToolUse', { tool_name: 'Read', tool_input: { file_path: 'x' } }],
    ['PostToolUse', { tool_name: 'Read' }],
  ], s);
  assert.equal(s.state, 'needs_input', 'unrelated tools must not hide the request');
  assert.equal(s.since, since);
  assert.equal(s.waiting.detail, 'rm -rf build');
  s = run('claude', 'b', [['PostToolUse', { tool_name: 'Bash' }]], s);
  assert.equal(s.state, 'working');
  assert.equal(s.waiting, null);
});

test('several open requests queue up and resolve one by one, oldest shown first', () => {
  const ev = (type, data) => ({ ts: (clock += 1000), agent: 'claude', session_id: 'q', type, data });
  let s = [
    ev('prompt.submitted', { prompt: 'go' }),
    ev('permission.requested', { tool: 'Bash', input: { command: 'make' }, request_id: 'r1' }),
    ev('permission.requested', { tool: 'Write', input: { file_path: 'a.md' }, request_id: 'r2' }),
  ].reduce(reduce, undefined);
  const since = s.since;
  assert.equal(s.requests.length, 2);
  assert.equal(s.waiting.id, 'r1');
  s = reduce(s, ev('request.resolved', { id: 'r1', decision: 'allow', by: 'human' }));
  assert.equal(s.state, 'needs_input');
  assert.equal(s.waiting.id, 'r2');
  assert.ok(s.since > since, 'the wait clock belongs to the request now shown');
  s = reduce(s, ev('request.resolved', { id: 'r2', decision: 'deny', by: 'human' }));
  assert.equal(s.state, 'working', 'resolving the last request falls back to the lifecycle phase');
  s = reduce(s, ev('rule.added', { tool: 'Bash' }));
  assert.deepEqual(s.auto_allow, ['Bash']);
});

test('lost sessions become unknown; imports are history; any real event revives', () => {
  const ev = (type, data = {}) => ({ ts: (clock += 1000), agent: 'codex', session_id: 'l', type, data });
  let s = [ev('prompt.submitted', { prompt: 'go' }), ev('session.lost', { reason: 'no codex process' })].reduce(reduce, undefined);
  assert.equal(s.state, 'unknown');
  assert.equal(s.error, 'no codex process');
  s = reduce(s, ev('tool.started', { tool: 'shell' }));
  assert.equal(s.state, 'working');
  let h = reduce(undefined, { ...ev('session.imported', { title: 'old work', turns: 3, branch: 'main' }), session_id: 'h' });
  assert.equal(h.state, 'ended');
  assert.equal(h.imported, true);
  assert.equal(h.turns, 3);
  h = reduce(h, { ...ev('prompt.submitted', { prompt: 'again' }), session_id: 'h' });
  assert.equal(h.imported, false);
});

test('AskUserQuestion is a question, a failed turn is a failure', () => {
  let s = run('claude', 'c', [
    ['UserPromptSubmit', { prompt: 'go' }],
    ['PreToolUse', { tool_name: 'AskUserQuestion', tool_input: { questions: [{ question: 'A or B?' }] } }],
  ]);
  assert.equal(s.waiting.kind, 'question');
  assert.equal(s.waiting.detail, 'A or B?');
  s = run('claude', 'c', [['PostToolUse', { tool_name: 'AskUserQuestion' }], ['StopFailure', { error: 'rate_limit' }]], s);
  assert.equal(s.state, 'failed');
  assert.equal(s.error, 'rate_limit');
});

test('a stop with background work is still working; exit keeps unreviewed results', () => {
  let s = run('claude', 'd', [
    ['UserPromptSubmit', { prompt: 'go' }],
    ['Stop', { last_assistant_message: 'waiting on CI', background_tasks: [{ id: 1 }] }],
  ]);
  assert.equal(s.state, 'working');
  assert.equal(s.background, 1);
  s = run('claude', 'd', [['Stop', { last_assistant_message: 'all green' }], ['SessionEnd', { reason: 'other' }]], s);
  assert.equal(s.state, 'review');
  s = reduce(s, { ts: clock, agent: 'claude', session_id: 'd', type: 'human.acknowledged' });
  assert.equal(s.state, 'ended');
});

test('codex hooks map through the same machine', () => {
  let s = run('codex', 'e', [
    ['UserPromptSubmit', { prompt: 'go' }],
    ['PermissionRequest', { tool_name: 'shell', tool_input: { command: ['git', 'push'] } }],
  ]);
  assert.equal(s.key, 'codex:e');
  assert.equal(s.waiting.detail, 'git push');
  s = run('codex', 'e', [['Interrupt', {}]], s);
  assert.equal(s.state, 'idle');
});

test('attention queue: permission, question, failure, review; oldest first', () => {
  const mk = (key, state, since, kind) => ({ key, state, since, waiting: kind ? { kind } : null });
  const q = attentionQueue([
    mk('review-old', 'review', 1),
    mk('fail', 'failed', 2),
    mk('question', 'needs_input', 3, 'question'),
    mk('perm-new', 'needs_input', 9, 'permission'),
    mk('perm-old', 'needs_input', 4, 'permission'),
    mk('gone', 'unknown', 5),
    mk('busy', 'working', 0),
    { ...mk('hidden', 'review', 0), archived: true },
  ]).map((s) => s.key);
  assert.deepEqual(q, ['perm-old', 'perm-new', 'question', 'fail', 'gone', 'review-old']);
});

test('acting in the session\'s own terminal is recorded; acting on the board is not', () => {
  let s = run('claude', 'term', [['UserPromptSubmit', { prompt: 'typed in the terminal' }]]);
  assert.equal(s.terminal_ts, clock, 'a prompt typed there');
  const typed = s.terminal_ts;
  s = reduce(s, { ts: clock + 1, agent: 'claude', session_id: 'term', type: 'reply.sent', data: { text: 'from the board', via: 'tmux' } });
  s = run('claude', 'term', [['UserPromptSubmit', { prompt: 'from the board' }]], s);
  assert.equal(s.terminal_ts, typed, 'a reply sent from the board is not the terminal');

  // Answered in the terminal: the tool runs while the request is still open.
  s = run('claude', 'term', [['PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'git push' } }], ['PostToolUse', { tool_name: 'Bash' }]], s);
  assert.equal(s.terminal_ts, clock, 'a request answered there');
  const answered = s.terminal_ts;

  // Decided on the board: the request is resolved before the tool runs.
  s = run('claude', 'term', [['PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'ls' } }]], s);
  s = reduce(s, { ts: clock + 1, agent: 'claude', session_id: 'term', type: 'request.resolved', data: { id: s.waiting.id, kind: 'permission', tool: 'Bash', decision: 'allow', by: 'human' } });
  s = run('claude', 'term', [['PostToolUse', { tool_name: 'Bash' }]], s);
  assert.equal(s.terminal_ts, answered, 'a decision made on the board is not the terminal');

  s = run('claude', 'term', [['Notification', { notification_type: 'agent_needs_input', message: 'which one?' }], ['Notification', { notification_type: 'elicitation_response' }]], s);
  assert.equal(s.terminal_ts, clock, 'a question answered in the agent\'s own UI');
});

test('edits through apply_patch count as edits, and opening a pull request is noted', () => {
  const s = run('codex', 'p', [
    ['UserPromptSubmit', { prompt: 'patch it' }],
    ['PreToolUse', { tool_name: 'apply_patch', tool_input: { command: '*** Begin Patch\n*** Update File: src/a.js\n@@\n-x\n+y\n*** Add File: /abs/b.js\n+z\n*** End Patch' } }],
    ['PreToolUse', { tool_name: 'Bash', tool_input: { command: 'gh pr create --fill' } }],
  ]);
  assert.deepEqual(s.files, ['/w/src/a.js', '/abs/b.js']);
  assert.ok(s.last_edit_ts > 0);
  assert.equal(s.opened_pr, true);
});

test('the base moved and the branch now conflicts: a low-priority request, raised once, not mid-turn, gone when clean', () => {
  const ev = (s, type, data) => reduce(s, { ts: (clock += 1000), agent: 'claude', session_id: 'rb', type, data });
  let s = run('claude', 'rb', [['UserPromptSubmit', { prompt: 'build the importer' }], ['Stop', { last_assistant_message: 'done' }]]);
  s = ev(s, 'base.checked', { base: 'main', conflicts: [], moved: true });
  assert.equal(s.state, 'review', 'clean: no card');
  s = ev(s, 'base.checked', { base: 'main', conflicts: ['app.js'], moved: true });
  assert.deepEqual([s.state, s.waiting.kind, s.waiting.detail], ['needs_input', 'rebase', 'main']);
  const permission = run('claude', 'other', [['PreToolUse', { tool_name: 'Bash', tool_input: { command: 'ls' } }], ['PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'ls' } }]]);
  const review = run('claude', 'rev', [['UserPromptSubmit', { prompt: 'x' }], ['Stop', {}]]);
  assert.deepEqual(attentionQueue([s, review, permission], clock).map((x) => x.session_id), ['other', 'rev', 'rb'], 'after everything else, finished work included');
  // Dismissed: not raised again while it keeps conflicting.
  s = reduce(s, { ts: (clock += 1000), agent: 'claude', session_id: 'rb', type: 'human.acknowledged' });
  assert.equal(s.state, 'review', 'the work itself is still awaiting review');
  s = ev(s, 'base.checked', { base: 'main', conflicts: ['app.js', 'b.js'], moved: true });
  assert.equal(s.state, 'review');
  // Clean again, then a fresh conflict while it is working: held until the turn ends.
  s = ev(s, 'base.checked', { base: 'main', conflicts: [], moved: true });
  s = run('claude', 'rb', [['UserPromptSubmit', { prompt: 'more' }]], s);
  s = ev(s, 'base.checked', { base: 'main', conflicts: ['c.js'], moved: true });
  assert.equal(s.state, 'working');
  s = run('claude', 'rb', [['Stop', { last_assistant_message: 'ok' }]], s);
  assert.equal(s.waiting?.kind, 'rebase');
  // Telling it something answers it; a check that was not about a move raises nothing.
  s = run('claude', 'rb', [['UserPromptSubmit', { prompt: 'rebase please' }], ['Stop', {}]], s);
  assert.equal(s.state, 'review');
  let fresh = run('claude', 'f', [['UserPromptSubmit', { prompt: 'x' }], ['Stop', {}]]);
  fresh = reduce(fresh, { ts: (clock += 1000), agent: 'claude', session_id: 'f', type: 'base.checked', data: { base: 'main', conflicts: ['a'], moved: false } });
  assert.deepEqual([fresh.state, fresh.base_conflicts], ['review', ['a']], 'already conflicting when first seen: known, not raised');
});

test('a cloud session named by a PR that arrived before its branch keeps that name', () => {
  const e = (type, data, ts) => ({ ts, agent: 'claude', session_id: 'c1', runtime: 'cloud', type, data });
  let s = reduce(undefined, e('pr.updated', { pr: { number: 7, title: 'Speed up search', state: 'open' } }, 1000));
  s = reduce(s, e('cloud.branch', { branch: 'claude/search', tip: 'abc', subject: 'wip', ts: 1100 }, 1100));
  assert.equal(s.title, 'Speed up search');
  s = reduce(undefined, e('cloud.branch', { branch: 'claude/x', tip: 'def', subject: 'Add retries', ts: 1200 }, 1200));
  assert.equal(s.title, 'Add retries', 'without a PR the commit subject names it');
});
