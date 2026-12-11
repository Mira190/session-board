import test from 'node:test';
import assert from 'node:assert/strict';
import { learn, decisions } from '../src/learn.js';
import { createHub } from '../src/hub.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = 100 * DAY;
let n = 0;
// One permission request and how it ended.
function ask(session, command, decision, { via = 'board', at = NOW - DAY, wait = 5000, agent = 'claude', tool = 'Bash' } = {}) {
  const id = `r${++n}`;
  const base = { agent, session_id: session };
  const evs = [{ ...base, ts: at, type: 'permission.requested', data: { tool, input: { command }, request_id: id } }];
  if (via === 'board' || via === 'rule') evs.push({ ...base, ts: at + wait, type: 'request.resolved', data: { id, decision, by: via === 'board' ? 'human' : 'standing rule' } });
  else if (decision === 'allow') evs.push({ ...base, ts: at + wait, type: 'tool.finished', data: { tool, input: { command }, ok: true } });
  else evs.push({ ...base, ts: at + wait, type: 'permission.denied', data: { tool } });
  return evs;
}

test('requests are matched to how they ended, wherever they were answered', () => {
  const { records } = decisions([
    ...ask('a', 'npm test', 'allow'),
    ...ask('a', 'git push', 'deny', { via: 'terminal' }),
    ...ask('b', 'npm test', 'allow', { via: 'terminal', wait: 2000 }),
    ...ask('b', 'npm run lint', 'allow', { via: 'rule', wait: 0 }),
    // Asked, then the turn ended without an answer: nothing was decided.
    { agent: 'claude', session_id: 'c', ts: NOW, type: 'permission.requested', data: { tool: 'Bash', input: { command: 'ls' }, request_id: 'x' } },
    { agent: 'claude', session_id: 'c', ts: NOW + 1, type: 'turn.interrupted', data: {} },
  ]);
  assert.deepEqual(records.map((r) => [r.key, r.detail, r.decision, r.via, r.wait_ms]), [
    ['claude:a', 'npm test', 'allow', 'board', 5000],
    ['claude:a', 'git push', 'deny', 'terminal', 5000],
    ['claude:b', 'npm test', 'allow', 'terminal', 2000],
    ['claude:b', 'npm run lint', 'allow', 'rule', 0],
  ]);
});

test('a command you keep approving across sessions becomes a proposed rule, a kind of command when it varies', () => {
  const events = [
    ...ask('a', 'npm test -- auth', 'allow'), ...ask('a', 'npm test -- cart', 'allow'),
    ...ask('b', 'npm test', 'allow', { via: 'terminal' }), ...ask('c', 'npm test -- auth', 'allow'),
    ...ask('a', 'pnpm build', 'allow'), ...ask('b', 'pnpm build', 'allow'), ...ask('c', 'pnpm build', 'allow'), ...ask('d', 'pnpm build', 'allow'),
  ];
  const { suggestions } = learn(events, { now: NOW });
  const rules = suggestions.filter((s) => s.kind === 'rule').map((s) => s.rule);
  assert.deepEqual(rules, [
    { tool: 'Bash', detail: 'npm test', mode: 'prefix' },
    { tool: 'Bash', detail: 'pnpm build', mode: 'exact' },
  ]);
  const npm = suggestions.find((s) => s.rule?.detail === 'npm test');
  assert.equal(npm.evidence.allows, 4);
  assert.equal(npm.evidence.sessions, 3);
  assert.equal(npm.evidence.median_wait_ms, 5000);
});

test('no rule is proposed from too little, from one session, after any refusal, for risky commands, or when one exists', () => {
  const four = (cmd, sessions = ['a', 'b', 'c', 'd'], opts) => sessions.flatMap((s) => ask(s, cmd, 'allow', opts));
  const none = (events, ctx) => assert.deepEqual(learn(events, { now: NOW, ...ctx }).suggestions.filter((s) => s.kind === 'rule'), []);
  none(four('make test', ['a', 'b', 'c'])); // only three
  none(four('make test', ['a', 'a', 'a', 'a'])); // one session's loop is not a habit
  none([...four('make test'), ...ask('e', 'make test', 'deny')]); // you said no once
  none(four('rm -rf build')); // drastic: always asked one by one
  none(four('git push --force origin main'));
  none(four('make test'), { rules: [{ tool: 'Bash', detail: 'make test', mode: 'exact' }] }); // already a rule
  none(four('make test', undefined, { at: NOW - 20 * DAY })); // not happening any more
  none(four('make test', undefined, { via: 'rule' })); // rules deciding are not you deciding
  // Dismissed stays dismissed.
  const id = learn(four('make test'), { now: NOW }).suggestions[0].id;
  none(four('make test'), { dismissed: new Set([id]) });
});

test('what you always refuse is offered as a Claude Code deny entry, and putting a project off offers a mute', () => {
  const events = [
    ...ask('a', 'git push origin main', 'deny'), ...ask('b', 'git push origin dev', 'deny', { via: 'terminal' }), ...ask('c', 'git push', 'deny'),
    ...ask('a', 'curl https://x.dev', 'deny', { agent: 'codex', tool: 'shell' }), ...ask('b', 'curl https://x.dev', 'deny', { agent: 'codex', tool: 'shell' }), ...ask('c', 'curl https://x.dev', 'deny', { agent: 'codex', tool: 'shell' }),
    ...['p', 'q', 'p'].map((s, i) => ({ agent: 'claude', session_id: s, ts: NOW - i * 1000, type: 'human.snoozed', data: { until: NOW + DAY } })),
  ];
  const { suggestions } = learn(events, { now: NOW, projectOf: (key) => (key.endsWith(':p') || key.endsWith(':q') ? 'docs' : 'api') });
  const deny = suggestions.find((s) => s.kind === 'deny');
  assert.equal(deny.detail, 'git push');
  assert.deepEqual(JSON.parse(deny.snippet), { permissions: { deny: ['Bash(git push:*)'] } });
  assert.equal(suggestions.filter((s) => s.kind === 'deny').length, 1, 'Codex sessions do not get a Claude Code snippet');
  const mute = suggestions.find((s) => s.kind === 'mute');
  assert.deepEqual([mute.project, mute.evidence.snoozes], ['docs', 3]);
  assert.equal(learn(events, { now: NOW, projectOf: () => 'docs', mutedProjects: new Set(['docs']) }).suggestions.some((s) => s.kind === 'mute'), false);
});

test('last week in numbers', () => {
  const events = [
    ...ask('a', 'npm test', 'allow', { wait: 10_000 }), ...ask('b', 'npm test', 'allow', { via: 'terminal', wait: 30_000 }),
    ...ask('c', 'git push', 'deny', { wait: 20_000 }), ...ask('c', 'npm run lint', 'allow', { via: 'rule', wait: 0 }),
    ...ask('z', 'npm test', 'allow', { at: NOW - 10 * DAY }), // older than a week
    { agent: 'claude', session_id: 'a', ts: NOW - 5000, type: 'turn.completed', data: {} },
    { agent: 'claude', session_id: 'a', ts: NOW - 2000, type: 'human.acknowledged', data: {} },
  ];
  const { insights: i } = learn(events, { now: NOW });
  assert.deepEqual(
    [i.decided_on_board, i.decided_in_terminal, i.decided_by_rules, i.denied, i.median_permission_ms, i.agent_wait_ms, i.median_review_ms],
    [2, 1, 1, 1, 20_000, 60_000, 3000],
  );
  assert.deepEqual(i.top_asks[0], { label: 'Bash: npm test', count: 2 });
});

test('the hub proposes, the human accepts or dismisses, and accepting a rule retires the proposal', async () => {
  let t = NOW;
  const hub = createHub({ dbPath: ':memory:', now: () => t });
  const { port } = await hub.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  for (const s of ['a', 'b', 'c', 'd']) {
    post('/ingest/claude', { session_id: s, cwd: '/w/api', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: `npm test -- ${s}` } });
    let snap;
    do snap = await (await fetch(base + '/api/sessions')).json();
    while (!snap.sessions.find((x) => x.key === `claude:${s}`)?.waiting?.decidable);
    t += 4000;
    const id = snap.sessions.find((x) => x.key === `claude:${s}`).waiting.id;
    await post(`/api/requests/${id}`, { decision: 'allow' });
    t += 1000;
  }
  t += 61_000; // past the learner's cache
  let learned = await (await fetch(base + '/api/learn')).json();
  assert.deepEqual(learned.suggestions.map((s) => s.rule), [{ tool: 'Bash', detail: 'npm test', mode: 'prefix' }]);
  assert.equal(learned.insights.decided_on_board, 4);
  assert.equal((await (await fetch(base + '/api/sessions')).json()).suggestions, 1);

  await post('/api/rules', learned.suggestions[0].rule);
  learned = await (await fetch(base + '/api/learn')).json();
  assert.deepEqual(learned.suggestions, [], 'covered by the new rule');

  await fetch(base + '/api/rules', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ tool: 'Bash', detail: 'npm test' }) });
  learned = await (await fetch(base + '/api/learn')).json();
  assert.equal(learned.suggestions.length, 1, 'undoing the rule brings the proposal back');
  learned = await post('/api/learn/dismiss', { id: learned.suggestions[0].id });
  assert.deepEqual(learned.suggestions, []);
  await hub.close();
});

import { quietNorms, quietAllowance } from '../src/learn.js';
import { QUIET_MS } from '../src/hub.js';

const MIN = 60_000;
// A turn that runs one command for `ms`, then finishes normally (or not).
function runCmd(session, command, ms, { at, end = 'turn.completed', asked = false } = {}) {
  const base = { agent: 'claude', session_id: session };
  const evs = [
    { ...base, ts: at, type: 'prompt.submitted', data: { prompt: 'go' } },
    { ...base, ts: at + 1000, type: 'tool.started', data: { tool: 'Bash', input: { command } } },
  ];
  if (asked) evs.push({ ...base, ts: at + 2000, type: 'permission.requested', data: { tool: 'Bash', input: { command } } });
  if (end === 'turn.completed') evs.push({ ...base, ts: at + 1000 + ms, type: 'tool.finished', data: { tool: 'Bash', input: { command }, ok: true } });
  evs.push({ ...base, ts: at + 2000 + ms, type: end, data: {} });
  return evs;
}

test('how long a command normally runs is learned per project, from runs that ended normally', () => {
  const at = (i) => NOW - i * DAY;
  const events = [
    ...[18, 20, 22, 19].map((m, i) => runCmd(`e${i}`, `npm run e2e -- --shard=${i}`, m * MIN, { at: at(i + 1) })).flat(),
    // Not evidence of "normal": it was stuck and lost, or the human was approving.
    ...runCmd('x1', 'npm run e2e', 80 * MIN, { at: at(6), end: 'session.lost' }),
    ...runCmd('x2', 'npm run e2e', 70 * MIN, { at: at(7), asked: true }),
    // A different project with the same command is its own norm.
    ...[1, 2].map((m, i) => runCmd(`w${i}`, 'npm run e2e', m * MIN, { at: at(i + 1) })).flat(),
  ];
  const projectOf = (key) => (key.includes(':w') ? 'web' : 'api');
  const norms = quietNorms(events, { projectOf, floor: QUIET_MS });
  const e2e = norms.commands.get('api\nnpm run e2e');
  assert.equal(e2e.samples, 4, 'the lost run and the run with a human wait are left out');
  assert.equal(e2e.usual_ms, 22 * MIN);
  assert.equal(e2e.allow_ms, 33 * MIN);
  assert.equal(norms.commands.has('web\nnpm run e2e'), false, 'two runs are too few');
  const lint = { tool_running: true, current_tool: { tool: 'Bash', detail: 'npm run lint' } };
  assert.equal(quietAllowance(lint, norms, 'api').basis, 'default', 'another script of the same runner is not the e2e suite');

  const running = { tool_running: true, current_tool: { tool: 'Bash', detail: 'npm run e2e -- --shard=9' } };
  assert.deepEqual(quietAllowance(running, norms, 'api'), { ms: 33 * MIN, basis: 'command', label: 'npm run e2e', usual_ms: 22 * MIN, samples: 4 });
  assert.equal(quietAllowance(running, norms, 'web').ms, QUIET_MS, 'nothing learned: the fixed threshold');
  // Between steps the project's pauses apply, once there are enough of them (five).
  assert.equal(quietAllowance({ ...running, tool_running: false }, norms, 'api').basis, 'default', 'four long pauses are too few');
  const more = quietNorms([...events, ...runCmd('e9', 'cargo build', 25 * MIN, { at: at(9) })], { projectOf, floor: QUIET_MS });
  assert.deepEqual(quietAllowance({ ...running, tool_running: false }, more, 'api'), { ms: Math.round(25 * MIN * 1.5), basis: 'project', usual_ms: 25 * MIN, samples: 5 });
});

test('learning never lowers the threshold, and caps how far it raises it', () => {
  const at = (i) => NOW - i * DAY;
  const short = [1, 2, 1, 2, 1].map((m, i) => runCmd(`s${i}`, 'make', m * MIN, { at: at(i + 1) })).flat();
  const huge = [300, 300, 300].map((m, i) => runCmd(`h${i}`, 'make', m * MIN, { at: at(i + 1) })).flat();
  const one = (events) => quietNorms(events, { projectOf: () => 'p', floor: QUIET_MS, cap: 90 * MIN });
  assert.equal(one(short).projects.get('p').allow_ms, QUIET_MS);
  assert.equal(one(short).commands.get('p\nmake').allow_ms, QUIET_MS);
  assert.equal(one(huge).commands.get('p\nmake').allow_ms, 90 * MIN);
});

test('a session silent for 15 minutes is quiet in a fresh project, and normal where 20-minute runs are usual', async () => {
  let t = NOW;
  const hub = createHub({ dbPath: ':memory:', now: () => t });
  const { port } = await hub.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const hook = (s, cwd, name, extra = {}) => fetch(base + '/ingest/claude', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ session_id: s, cwd, hook_event_name: name, ...extra }) });
  const cmd = { tool_name: 'Bash', tool_input: { command: 'npm run e2e' } };
  for (const [i, m] of [18, 20, 22].entries()) {
    await hook(`old${i}`, '/w/shop', 'UserPromptSubmit', { prompt: 'e2e' });
    await hook(`old${i}`, '/w/shop', 'PreToolUse', cmd);
    t += m * MIN;
    await hook(`old${i}`, '/w/shop', 'PostToolUse', cmd);
    await hook(`old${i}`, '/w/shop', 'Stop', {});
    t += MIN;
  }
  for (const [s, cwd] of [['now1', '/w/shop'], ['now2', '/w/fresh']]) {
    await hook(s, cwd, 'UserPromptSubmit', { prompt: 'e2e' });
    await hook(s, cwd, 'PreToolUse', cmd);
  }
  t += 15 * MIN;
  const snap = await (await fetch(base + '/api/sessions')).json();
  const row = (k) => snap.sessions.find((x) => x.key === `claude:${k}`);
  assert.equal(row('now2').quiet, true);
  assert.equal(row('now2').quiet_after.basis, 'default');
  assert.equal(row('now1').quiet, false, '15 minutes of npm run e2e is normal in this project');
  assert.equal(row('now1').quiet_after.basis, 'command');
  assert.equal(row('now1').quiet_after.ms, 33 * MIN);
  const learned = await (await fetch(base + '/api/learn')).json();
  assert.deepEqual(learned.quiet_norms.map((q) => [q.project, q.label]), [['shop', 'npm run e2e']]);
  t += 20 * MIN; // 35 minutes: longer than normal even here
  const later = await (await fetch(base + '/api/sessions')).json();
  assert.equal(later.sessions.find((x) => x.key === 'claude:now1').quiet, true);
  await hub.close();
});
