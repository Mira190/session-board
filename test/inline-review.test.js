import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub } from '../src/hub.js';
import { reduce, turnBase } from '../src/reduce.js';
import { numberLines, anchorOf, quoteOf, reanchor, formatReview, loadPending, savePending } from '../public/review.js';

const git = (cwd, ...a) => execFileSync('git', ['-C', cwd, '-c', 'user.email=t@t', '-c', 'user.name=t', ...a], { encoding: 'utf8' }).trim();
const until = async (fn) => { for (let i = 0; i < 300; i++) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 10)); } assert.fail('timed out'); };
async function start(opts) {
  // A loaded machine (the whole suite in parallel) can make git slow; these
  // tests are about what the snapshots contain, not about the time limit.
  const hub = createHub({ localHost: 'laptop', github: { findPr: async () => undefined }, turnSnapshotMs: 20_000, ...opts });
  const { port } = await hub.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const get = async (path) => (await fetch(base + path)).json();
  const hook = (id, cwd, name, extra = {}) => post('/ingest/claude?host=laptop', { session_id: id, cwd, hook_event_name: name, ...extra });
  return { hub, post, get, hook };
}
const repo = () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'sb-turn-')));
  git(dir, 'init', '-q', '-b', 'main');
  writeFileSync(join(dir, 'a.txt'), 'one\n'); writeFileSync(join(dir, 'b.txt'), 'old\n');
  git(dir, 'add', '-A'); git(dir, 'commit', '-qm', 'init');
  return dir;
};
const snaps = (hub, key) => hub.store.events(key).filter((e) => e.type === 'tree.snapshot').map((e) => `${e.data.at}:${e.data.turn}`);

test('turn snapshots: taken when a prompt is submitted, before the hook answers, and when the turn ends', async () => {
  const dir = repo();
  const { hub, hook } = await start();
  await hook('s', dir, 'UserPromptSubmit', { prompt: 'first' });
  // The hook has answered, so the agent could start editing now: the snapshot must already be there.
  assert.deepEqual(snaps(hub, 'claude:s'), ['start:1']);
  const order = hub.store.events('claude:s').map((e) => e.type);
  assert.ok(order.indexOf('prompt.submitted') < order.indexOf('tree.snapshot'), 'numbered for the turn the prompt started');
  await hook('s', dir, 'Stop', { last_assistant_message: 'done' });
  await until(() => snaps(hub, 'claude:s').includes('end:1'));
  assert.equal(git(dir, 'stash', 'list'), '', 'no stash entry is left behind');
  assert.equal(git(dir, 'status', '--porcelain'), '', 'and the working tree is untouched');
  await hook('s', dir, 'UserPromptSubmit', { prompt: 'second' });
  assert.deepEqual(snaps(hub, 'claude:s'), ['start:1', 'end:1', 'start:2']);
  assert.deepEqual(Object.keys(hub.store.get('claude:s').turn_trees).sort(), ['1', '2'], 'only the latest turn and the one before are kept');
  await hub.close();
});

test('a reply handed over at the end of a turn starts the next turn from the end snapshot', async () => {
  const dir = repo();
  const { hub, post, hook } = await start();
  await hook('q', dir, 'UserPromptSubmit', { prompt: 'work' });
  await hook('q', dir, 'PreToolUse', { tool_name: 'Edit', tool_use_id: 't1', tool_input: { file_path: join(dir, 'a.txt') } });
  await post(`/api/sessions/${encodeURIComponent('claude:q')}/message`, { text: 'and then this' });
  writeFileSync(join(dir, 'a.txt'), 'edited in turn one\n');
  const out = await (await hook('q', dir, 'Stop', { last_assistant_message: 'done' })).json();
  assert.equal(out.decision, 'block', 'the queued reply carries the agent on');
  await until(() => snaps(hub, 'claude:q').includes('end:1'));
  const s = hub.store.get('claude:q');
  assert.equal(s.turns, 2);
  assert.equal(turnBase(s), s.turn_trees[1].end, 'no prompt hook ran for turn two; turn one’s end stands in');
  await hub.close();
});

test('the latest-turn diff shows what the turn changed and nothing from before it', async () => {
  const dir = repo();
  const { hub, get, hook } = await start();
  const key = encodeURIComponent('claude:t');
  await hook('t', dir, 'UserPromptSubmit', { prompt: 'turn one' });
  await until(() => hub.store.get('claude:t').baseline); // the since-it-started snapshot is taken in the background
  writeFileSync(join(dir, 'a.txt'), 'changed in turn one\n');
  await hook('t', dir, 'Stop', { last_assistant_message: 'done' });
  await until(() => snaps(hub, 'claude:t').includes('end:1'));
  // Between turns: an untracked file that the next turn leaves alone, and one it edits.
  writeFileSync(join(dir, 'notes.txt'), 'mine\n');
  writeFileSync(join(dir, 'draft.txt'), 'v1\n');
  await hook('t', dir, 'UserPromptSubmit', { prompt: 'turn two' });
  writeFileSync(join(dir, 'b.txt'), 'changed in turn two\n');
  writeFileSync(join(dir, 'draft.txt'), 'v2\n');
  writeFileSync(join(dir, 'new.txt'), 'created in turn two\n');
  await hook('t', dir, 'Stop', { last_assistant_message: 'done' });
  await until(() => snaps(hub, 'claude:t').includes('end:2'));

  const row = (await get('/api/sessions')).sessions.find((x) => x.key === 'claude:t');
  assert.equal(row.turn_diff, true, 'the board knows the latest-turn view is there');
  assert.equal(row.turn_trees, undefined, 'snapshots stay out of the board row');
  const turn = await get(`/api/sessions/${key}/diff?scope=turn`);
  assert.equal(turn.scope, 'turn');
  assert.equal(turn.turn, 2);
  assert.equal(turn.turn_available, true);
  assert.deepEqual(turn.files.map((f) => f.path).sort(), ['b.txt', 'draft.txt', 'new.txt']);
  assert.match(turn.diff, /\+changed in turn two/);
  assert.doesNotMatch(turn.diff, /turn one/, 'what the first turn did is not in it');
  const since = await get(`/api/sessions/${key}/diff?scope=since`);
  assert.ok(since.files.some((f) => f.path === 'a.txt'), 'the since-it-started view still has everything');
  await hub.close();
});

test('the latest-turn diff falls back to the whole workspace when there is no snapshot', async () => {
  const dir = repo();
  const { hub, get, hook } = await start();
  await hook('n', dir, 'SessionStart', { source: 'startup' });
  const d = await get(`/api/sessions/${encodeURIComponent('claude:n')}/diff?scope=turn`);
  assert.equal(d.available, true);
  assert.equal(d.scope, 'all');
  assert.equal(d.turn_available, false);
  await hub.close();
});

test('reducer: the latest turn is based on its own start, else the previous turn’s end', () => {
  let s;
  const ev = (type, data = {}) => { s = reduce(s, { ts: 1, agent: 'claude', session_id: 'r', type, data }); };
  ev('session.started', { cwd: '/w' });
  ev('prompt.submitted', { prompt: 'a' });
  assert.equal(turnBase(s), null);
  ev('tree.snapshot', { at: 'start', turn: 1, tree: 'S1', untracked: {} });
  ev('turn.completed');
  ev('tree.snapshot', { at: 'end', turn: 1, tree: 'E1', untracked: {} });
  assert.equal(turnBase(s).tree, 'S1');
  ev('prompt.submitted', { prompt: 'b' });
  assert.equal(turnBase(s).tree, 'E1', 'its own start was not taken (too slow, or the hub was down)');
  ev('tree.snapshot', { at: 'start', turn: 2, tree: 'S2', untracked: { 'x.txt': 'abc' } });
  assert.equal(turnBase(s).tree, 'S2');
  assert.deepEqual(turnBase(s).untracked, { 'x.txt': 'abc' });
  ev('tree.snapshot', { at: 'end', turn: 3, tree: 'E3' });
  assert.deepEqual(Object.keys(s.turn_trees).sort(), ['2', '3']);
  ev('tree.snapshot', { at: 'start', turn: 4 }); // no tree: ignored
  assert.deepEqual(Object.keys(s.turn_trees).sort(), ['2', '3']);
});

const DIFF = `diff --git a/src/app.js b/src/app.js
index 1111111..2222222 100644
--- a/src/app.js
+++ b/src/app.js
@@ -10,4 +10,5 @@ function x() {
 const a = 1;
-const b = 2;
+const b = 3;
+++counter;
 return a + b;
\\ No newline at end of file`;

test('diff lines are numbered as in the old and the new file', () => {
  const lines = numberLines(DIFF);
  const body = lines.filter((l) => l.old != null || l.new != null).map((l) => [l.kind, l.old, l.new]);
  assert.deepEqual(body, [['ctx', 10, 10], ['del', 11, null], ['add', null, 11], ['add', null, 12], ['ctx', 12, 13]]);
  assert.equal(lines.find((l) => l.text === '+++ b/src/app.js').kind, 'meta', 'the header is not a line of the file');
  assert.equal(lines.find((l) => l.text === '+++counter;').kind, 'add', 'but inside a hunk, a line starting with +++ is');
  assert.equal(lines.at(-1).kind, 'meta');
  assert.deepEqual(anchorOf(lines.find((l) => l.kind === 'del')), { side: 'old', line: 11 });
  assert.deepEqual(anchorOf(lines.find((l) => l.text === '+const b = 3;')), { side: 'new', line: 11 });
  assert.equal(quoteOf(lines.find((l) => l.text === '+const b = 3;')), 'const b = 3;');
});

test('a comment follows its line when the file moves, and is outdated when the line is gone', () => {
  const c = { path: 'src/app.js', side: 'new', line: 11, quote: 'const b = 3;' };
  assert.deepEqual(reanchor(c, numberLines(DIFF)), { line: 11, outdated: false });
  const shifted = DIFF.replace('@@ -10,4 +10,5 @@', '@@ -12,4 +12,5 @@');
  assert.deepEqual(reanchor(c, numberLines(shifted)), { line: 13, outdated: false });
  assert.deepEqual(reanchor(c, numberLines(DIFF.replace('+const b = 3;', '+const b = 4;'))), { line: 11, outdated: true });
  assert.deepEqual(reanchor({ path: 'src/app.js', line: null }, []), { line: null, outdated: false });
});

test('pending comments become one reply an agent can act on', () => {
  const text = formatReview([
    { path: 'src/z.js', side: null, line: null, quote: null, body: 'Split this file in two.' },
    { path: 'src/app.js', side: 'new', line: 12, quote: '++counter;', body: 'Why a pre-increment?\nUse += 1.' },
    { path: 'src/app.js', side: 'old', line: 11, quote: 'const b = 2;', body: 'Keep this line.' },
    { path: 'src/app.js', side: 'new', line: 11, quote: 'const b = 3;', body: '   ' }, // empty: left out
  ], { note: 'Then run the tests.' });
  assert.equal(text, [
    'Review comments on your changes (3). Line numbers are for the files as they are now; please address each one:',
    '1. src/app.js, removed line 11 (numbered as in the old version)\n   > const b = 2;\n   Keep this line.',
    '2. src/app.js:12\n   > ++counter;\n   Why a pre-increment?\n   Use += 1.',
    '3. src/z.js (the whole file)\n   Split this file in two.',
    'Then run the tests.',
  ].join('\n\n'));
  assert.equal(formatReview([], { note: ' just this ' }), 'just this', 'with no comments it is the plain reply');
  const zh = formatReview([{ path: 'a', side: 'new', line: 1, quote: 'x', body: 'y' }], { t: (k, v) => (k.startsWith('Review') ? `审查 ${v.n}` : k) });
  assert.equal(zh, '审查 1\n\n1. a:1\n   > x\n   y', 'the framing is translated, the paths and quotes are not');
});

test('the pending review survives a reload, and storage that fails costs nothing', () => {
  const box = new Map();
  const prefs = { get: (k) => box.get(k) ?? null, set: (k, v) => box.set(k, v) };
  const list = [{ id: '1', path: 'a.js', side: 'new', line: 3, quote: 'x', body: 'fix' }];
  savePending(prefs, 'claude:s', list);
  assert.deepEqual(loadPending(prefs, 'claude:s'), list);
  assert.deepEqual(loadPending(prefs, 'claude:other'), []);
  savePending(prefs, 'claude:s', []);
  assert.deepEqual(loadPending(prefs, 'claude:s'), []);
  box.set('review:claude:s', '{not json');
  assert.deepEqual(loadPending(prefs, 'claude:s'), []);
  box.set('review:claude:s', JSON.stringify([{ path: 1 }, null, { path: 'b', body: 'ok' }]));
  assert.deepEqual(loadPending(prefs, 'claude:s'), [{ path: 'b', body: 'ok' }]);
  assert.deepEqual(loadPending({ get: () => null, set() {} }, 'k'), []);
});

test('a review sent to a session that can take a reply arrives as one message', async () => {
  const dir = repo();
  const { hub, post, hook } = await start();
  await hook('m', dir, 'UserPromptSubmit', { prompt: 'work' });
  await hook('m', dir, 'PreToolUse', { tool_name: 'Edit', tool_use_id: 'e', tool_input: { file_path: join(dir, 'a.txt') } });
  const text = formatReview([{ path: 'a.txt', side: 'new', line: 1, quote: 'one', body: 'Say two.' }]);
  const res = await post(`/api/sessions/${encodeURIComponent('claude:m')}/message`, { text, command_id: 'r1' });
  assert.equal((await res.json()).via, 'hook', 'mid-turn: handed over when the turn ends');
  const out = await (await hook('m', dir, 'Stop', { last_assistant_message: 'done' })).json();
  assert.equal(out.reason, text);
  await hub.close();
});

test('a prompt snapshot that misses the time limit is dropped, not recorded mid-turn', async () => {
  const dir = repo();
  const { hub, hook } = await start({ turnSnapshotMs: 1 }); // no git process finishes in a millisecond
  await hook('slow', dir, 'UserPromptSubmit', { prompt: 'go' });
  await new Promise((r) => setTimeout(r, 300)); // long enough for the dropped snapshot to have finished
  assert.deepEqual(snaps(hub, 'claude:slow'), [], 'taken too late, it could hold the agent’s first edits');
  assert.equal(turnBase(hub.store.get('claude:slow')), null);
  await hub.close();
});

test('diff line numbers stop where the hunk ends', () => {
  const lines = numberLines('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c\n');
  assert.deepEqual(lines.filter((l) => l.new != null || l.old != null).map((l) => [l.kind, l.old, l.new]),
    [['ctx', 1, 1], ['del', 2, null], ['add', null, 2], ['ctx', 3, 3]], 'the trailing newline is not a numbered line');
});
