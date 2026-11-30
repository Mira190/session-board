import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { reduce, attentionQueue, trustOf, SILENT_MS } from '../src/reduce.js';
import { fromHook } from '../src/adapters/hooks.js';
import { claudeTail, transcriptTail } from '../src/transcripts.js';
import { VERIFIED, parseVersion, checkVersion, versionNotice, detectVersions } from '../src/versions.js';
import { createHub, SETTLE_MS } from '../src/hub.js';
import { checkCliVersions, LOCAL_CHECKS } from '../src/doctor.js';

const FIXTURES = new URL('./fixtures/', import.meta.url);
const recorded = (name) => readFileSync(new URL(name, FIXTURES), 'utf8').trim().split('\n').map((l) => JSON.parse(l));

// Fold hook payloads the way the hub does, one second apart, each into its
// own session. A recorded line may wrap its payload with notes on how it was made.
function fold(agent, payloads, t0 = 1_000_000) {
  const all = new Map();
  let s;
  const steps = [];
  payloads.forEach((line, i) => {
    const p = line.payload || line;
    s = all.get(p.session_id);
    for (const ev of fromHook(agent, p, { now: t0 + i * 1000 })) s = reduce(s, ev);
    all.set(p.session_id, s);
    steps.push({ hook: p.hook_event_name, s });
  });
  return { s, all: [...all.values()], steps, last: t0 + (payloads.length - 1) * 1000 };
}
const label = (s) => `${s.state}${s.waiting ? `(${s.waiting.kind})` : ''}`;

// Every recorded hook sequence in test/fixtures comes with what the board must
// derive from it, event by event: <agent>-<version>-<what>.jsonl beside its
// .expected.json, or <agent>-<version>/hooks.jsonl beside hooks.expected.json.
// A recording from a new CLI version is added by dropping in the pair.
const recordings = readdirSync(FIXTURES, { withFileTypes: true }).flatMap((e) =>
  (e.isFile() && e.name.endsWith('.jsonl') ? [e.name]
    : e.isDirectory() && readdirSync(new URL(`${e.name}/`, FIXTURES)).includes('hooks.jsonl') ? [`${e.name}/hooks.jsonl`] : []));
const expectedOf = (file) => JSON.parse(readFileSync(new URL(file.replace(/\.jsonl$/, '.expected.json'), FIXTURES), 'utf8'));
for (const file of recordings) {
  const expected = expectedOf(file);
  test(`recorded hooks ${file}: ${expected.agent} ${expected.version} derives the expected states`, () => {
    const { all, steps, last } = fold(expected.agent, recorded(file));
    assert.deepEqual(steps.map((x) => `${x.hook}:${label(x.s)}`), expected.states);
    // A sequence that ends where the agent rests is never in doubt, however long it is quiet
    // (a session seen only through its SessionEnd makes no hook claim at all).
    for (const s of all) assert.equal(trustOf(s, last + 60 * 60 * 1000).trust, s.hooked ? 'confirmed' : null);
  });
}

test('the verified CLI versions and the recorded fixtures name each other', () => {
  assert.ok(recordings.length >= 2);
  const byVersion = new Set(recordings.map((f) => {
    const e = expectedOf(f);
    const [, agent, version] = /^(\w+)-(\d+(?:\.\d+)*)[-/]/.exec(f) || [];
    assert.ok(agent === e.agent && `${e.version}.`.startsWith(`${version}.`), `${f} is named after its agent and version (${e.agent} ${e.version})`);
    return `${e.agent}@${e.version}`;
  }));
  for (const [agent, versions] of Object.entries(VERIFIED)) {
    for (const v of versions) assert.ok(byVersion.has(`${agent}@${v}`), `${agent} ${v} is listed as verified, so a recording of it is kept in test/fixtures`);
  }
  for (const key of byVersion) {
    const [agent, v] = key.split('@');
    assert.ok(VERIFIED[agent]?.includes(v), `${key} has a recording, so it is listed as verified in src/versions.js`);
  }
});

test('a prompt the hooks did not report: the recorded sequence without its PermissionRequest is "unconfirmed", not "working"', () => {
  // The same real session, as it would arrive if the hooks had not reported
  // the prompt (a subagent's request, a client where hooks do not fire):
  // the tool starts, then nothing.
  const lines = recorded('claude-2.1.330-askuserquestion.jsonl').slice(0, 2).map((p) => (p.hook_event_name === 'PreToolUse' ? { ...p, tool_name: 'Edit', tool_input: { file_path: '/work/demo/a.js' } } : p));
  const { s, last } = fold('claude', lines);
  assert.equal(s.state, 'working');
  assert.deepEqual(s.open_tool, { tool: 'Edit', ts: last });
  assert.equal(trustOf(s, last + SILENT_MS - 1).trust, 'confirmed', 'a short silence is ordinary');
  const { trust, doubt } = trustOf(s, last + SILENT_MS);
  assert.equal(trust, 'unconfirmed');
  assert.deepEqual(doubt, { heard: last, alive: null, hint: 'tool', tool: 'Edit', since: last });
  // Its next hook settles it.
  const after = reduce(s, fromHook('claude', { ...lines[0], hook_event_name: 'PostToolUse', tool_name: 'Edit' }, { now: last + SILENT_MS + 5000 })[0]);
  assert.equal(after.open_tool, null);
  assert.equal(trustOf(after, last + SILENT_MS + 6000).trust, 'confirmed');
});

test('trust: which states can be in doubt, and which cannot', () => {
  const t0 = 5_000_000;
  const hook = (s, name, extra = {}, at = t0) => fromHook('claude', { session_id: 'x', cwd: '/w', hook_event_name: name, ...extra }, { now: at }).reduce(reduce, s);
  const working = hook(undefined, 'UserPromptSubmit', { prompt: 'go' });
  const late = t0 + SILENT_MS + 1;
  assert.deepEqual(trustOf(working, late), { trust: 'unconfirmed', doubt: { heard: t0, alive: null, hint: null, tool: null, since: null } });
  assert.equal(trustOf(working, late, { alive: true }).doubt.alive, true);
  // Waiting on the human, finished, idle: silence is what those look like.
  assert.equal(trustOf(hook(working, 'PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'ls' } }), late).trust, 'confirmed');
  assert.equal(trustOf(hook(working, 'Stop', { last_assistant_message: 'done' }), late).trust, 'confirmed');
  // Waiting on its own background task: quiet by design.
  assert.equal(trustOf(hook(working, 'Stop', { background_tasks: [{ id: 1 }] }), late).trust, 'confirmed');
  // Process gone.
  const lost = reduce(working, { ts: t0 + 1, agent: 'claude', session_id: 'x', type: 'session.lost', data: { reason: 'gone' } });
  assert.equal(trustOf(lost, late).trust, 'lost');
  // Known only from the vendor's list: no hook claim to doubt.
  const listed = reduce(undefined, { ts: t0, agent: 'claude', session_id: 'c', type: 'cloud.snapshot', data: { bucket: 'working' } });
  assert.deepEqual(trustOf(listed, late), { trust: null, doubt: null });
  // Passive updates are not hooks: a usage report does not make it confirmed again.
  const usage = reduce(working, { ts: late, agent: 'claude', session_id: 'x', type: 'usage.updated', data: { context_tokens: 5 } });
  assert.equal(trustOf(usage, late + 1).trust, 'unconfirmed');
  // What the transcript ends with explains the doubt.
  assert.equal(trustOf(working, late, { tail: { mtime: t0, pending: { tool: 'Bash', ts: t0 + 9 }, ended: false } }).doubt.tool, 'Bash');
  assert.equal(trustOf(working, late, { tail: { mtime: t0, pending: null, ended: true } }).doubt.hint, 'ended');
  assert.equal(trustOf(working, late, { tail: { mtime: t0 + 120_000, pending: null, ended: false } }).doubt.hint, 'writing');
});

test('an unconfirmed session ranks after everything that certainly needs the human', () => {
  const row = (key, state, since, extra = {}) => ({ key, state, since, ...extra });
  const q = attentionQueue([
    row('maybe', 'working', 1, { trust: 'unconfirmed' }),
    row('review', 'review', 50),
    row('perm', 'needs_input', 90, { waiting: { kind: 'permission' } }),
    row('busy', 'working', 0, { trust: 'confirmed' }),
    row('snoozed-maybe', 'working', 0, { trust: 'unconfirmed', snoozed_until: 10_000 }),
  ], 100);
  assert.deepEqual(q.map((s) => s.key), ['perm', 'review', 'maybe']);
});

test('transcript tail: an unanswered tool call, a finished turn, subagents ignored', () => {
  const at = (i) => new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString();
  const use = (id, name, i, extra = {}) => ({ type: 'assistant', timestamp: at(i), message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input: {} }] }, ...extra });
  const result = (id, i) => ({ type: 'user', timestamp: at(i), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'ok' }] } });
  const say = (text, i) => ({ type: 'assistant', timestamp: at(i), message: { role: 'assistant', content: [{ type: 'text', text }] } });
  assert.deepEqual(claudeTail([use('a', 'Bash', 1), result('a', 2), use('b', 'Edit', 3)]), { pending: { tool: 'Edit', ts: Date.parse(at(3)) }, ended: false });
  assert.deepEqual(claudeTail([use('a', 'Bash', 1), result('a', 2), say('All done.', 3)]), { pending: null, ended: true });
  assert.deepEqual(claudeTail([say('Let me check.', 1), use('a', 'Read', 2), result('a', 3)]), { pending: null, ended: false });
  assert.deepEqual(claudeTail([say('done', 1), use('s', 'Bash', 2, { isSidechain: true })]), { pending: null, ended: true }, 'a subagent step does not reopen the main turn');
  assert.deepEqual(claudeTail([{ type: 'summary' }, { nonsense: true }]), { pending: null, ended: false });
});

test('transcript tail reads only the end of the file', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-tail-'));
  const path = join(dir, 's.jsonl');
  const filler = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'old', name: 'Old' }] }, pad: 'x'.repeat(2000) });
  const lines = Array.from({ length: 200 }, () => filler); // ~400 KB of history, with an "open" call far back
  lines.push(JSON.stringify({ type: 'assistant', timestamp: '2026-01-01T00:00:00Z', message: { content: [{ type: 'tool_use', id: 'n', name: 'Write' }] } }));
  writeFileSync(path, lines.join('\n') + '\n');
  const tail = await transcriptTail('claude', path, { bytes: 8 << 10 });
  assert.equal(tail.pending.tool, 'Old', 'the oldest unanswered call inside the window');
  const small = await transcriptTail('claude', path, { bytes: 300 });
  assert.equal(small.pending.tool, 'Write', 'a torn first line is skipped');
  assert.ok(tail.mtime > 0);
  assert.equal(await transcriptTail('codex', path), null, 'only formats checked against real files');
});

async function start(opts) {
  const hub = createHub(opts);
  const { port } = await hub.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const get = async (path) => (await fetch(base + path)).json();
  return { hub, post, get };
}

test('hub: hooks go silent mid-tool; the board says so, explains it from the transcript and the process check, and ranks it last', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-trust-'));
  const transcript = join(dir, 's.jsonl');
  writeFileSync(transcript, '');
  let t = 10_000_000;
  const { hub, post, get } = await start({ now: () => t, localHost: 'laptop', agents: async () => [{ agent: 'claude', pid: 4, cwd: '/w' }] });
  const hook = (id, name, extra = {}) => post('/ingest/claude?host=laptop', { session_id: id, cwd: '/w', transcript_path: transcript, hook_event_name: name, ...extra });
  await hook('done', 'UserPromptSubmit', { prompt: 'a' });
  await hook('done', 'Stop', { last_assistant_message: 'finished' });
  await hook('s', 'UserPromptSubmit', { prompt: 'b' });
  await hook('s', 'PreToolUse', { tool_name: 'Edit', tool_input: { file_path: '/w/a.js' }, tool_use_id: 'u1' });
  const row = async (key = 'claude:s') => (await get('/api/sessions')).sessions.find((x) => x.key === key);

  let s = await row();
  assert.deepEqual([s.trust, s.doubt, s.quiet], ['confirmed', null, false]);
  assert.deepEqual((await get('/api/sessions')).queue, ['claude:done']);

  t += SILENT_MS + 1;
  s = await row();
  assert.equal(s.trust, 'unconfirmed');
  assert.equal(s.quiet, true, '"quiet" is the same case, for readers of the API');
  assert.deepEqual([s.doubt.hint, s.doubt.tool, s.doubt.alive], ['tool', 'Edit', null]);
  assert.deepEqual((await get('/api/sessions')).queue, ['claude:done', 'claude:s'], 'after the finished work');

  // The transcript says the turn actually ended: the end-of-turn hook was lost.
  writeFileSync(transcript, `${JSON.stringify({ type: 'assistant', timestamp: new Date(t).toISOString(), message: { content: [{ type: 'text', text: 'All done.' }] } })}\n`);
  assert.equal(await hub.probeSilent(), 1);
  s = await row();
  assert.equal(s.doubt.hint, 'ended');

  // The process check finds it running in its folder.
  t += SETTLE_MS;
  assert.equal(await hub.reconcile(), 0);
  s = await row();
  assert.equal(s.doubt.alive, true);
  assert.equal(s.state, 'working', 'evidence, never a state change made for the human');

  // Its next hook clears all of it.
  await hook('s', 'PostToolUse', { tool_name: 'Edit', tool_use_id: 'u1' });
  s = await row();
  assert.deepEqual([s.trust, s.doubt], ['confirmed', null]);
  assert.deepEqual((await get('/api/sessions')).queue, ['claude:done']);
  await hub.probeSilent();
  t += SILENT_MS + 1;
  assert.equal((await row()).doubt.hint, null, 'evidence from an earlier silence is not reused');
  await hub.close();
});

test('agent CLI versions: parsed, compared with the verified list, and shown by the hub', async () => {
  assert.equal(parseVersion('2.1.330 (Claude Code)'), '2.1.330');
  assert.equal(parseVersion('codex-cli 0.171.0'), '0.171.0');
  assert.equal(parseVersion(''), null);
  assert.equal(checkVersion('claude', '2.1.330').ok, true);
  assert.equal(checkVersion('claude', null).ok, null, 'not installed: nothing to say');
  const other = checkVersion('claude', '2.2.0');
  assert.equal(other.ok, false);
  assert.match(versionNotice(other), /Claude Code 2\.2\.0 is not a version the board was verified with \(2\.1\.330\)/);
  assert.equal(versionNotice(checkVersion('claude', '2.1.330')), null);
  assert.match(versionNotice(checkVersion('codex', '0.171.0')), /Codex 0\.171\.0 is not a version the board was verified with \(0\.172\.0\)/);
  assert.match(versionNotice(checkVersion('other', '1.0.0')), /not yet been verified with any other version/);

  const asked = [];
  const exec = async (cmd) => { asked.push(cmd); return cmd === 'claude' ? '2.2.0 (Claude Code)' : null; };
  const found = await detectVersions({ exec, fresh: true, now: 1 });
  assert.deepEqual([found.claude.installed, found.claude.ok, found.codex.installed], ['2.2.0', false, null]);
  await detectVersions({ exec, now: 2 });
  assert.deepEqual(asked, ['claude', 'codex'], 'remembered, not asked again');

  const { hub, get } = await start({ versions: async () => found });
  await hub.checkVersions();
  assert.equal((await get('/api/sessions')).cli_versions.claude.ok, false);
  await hub.close();
  const off = await start({});
  assert.equal((await off.get('/api/sessions')).cli_versions, null, 'off unless asked for');
  await off.hub.close();
});

test('health panel: the installed agent CLI versions are a row in the agents section', async () => {
  assert.ok(LOCAL_CHECKS.includes(checkCliVersions));
  const run = async (cmd) => (cmd === 'claude' ? { ok: true, out: '2.2.0 (Claude Code)' } : { ok: true, out: 'codex-cli 0.171.0' });
  const rows = await checkCliVersions({ run });
  assert.deepEqual(rows.map((r) => [r.id, r.section, r.status, r.vars.version]), [['version:claude', 'agents', 'note', '2.2.0'], ['version:codex', 'agents', 'note', '0.171.0']]);
  assert.equal(rows[0].vars.verified, '2.1.330');
  const same = await checkCliVersions({ run: async (cmd) => (cmd === 'claude' ? { ok: true, out: '2.1.330 (Claude Code)' } : { ok: false, out: '' }) });
  assert.deepEqual(same.map((r) => [r.id, r.status]), [['version:claude', 'ok']], 'a CLI that is not installed has no row');
});
