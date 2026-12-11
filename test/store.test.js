import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../src/store.js';
import { fromHook } from '../src/adapters/hooks.js';

const tmpDb = () => join(mkdtempSync(join(tmpdir(), 'sb-snap-')), 'board.db');
// What a client sees: the state as it leaves the hub.
const view = (store) => JSON.parse(JSON.stringify([...store.sessions.values()].sort((a, b) => a.key.localeCompare(b.key))));

// A recorded hook sequence plus a generated one that exercises what a snapshot
// has to carry: several sessions and agents, open requests, human filing,
// duplicate deliveries (receipts) and late numbered reports (sequences).
function events() {
  let ts = 1_000_000;
  const out = [];
  const hook = (agent, p, opts = {}) => out.push(...fromHook(agent, { cwd: '/w', ...p }, { now: (ts += 1000), ...opts }));
  const recorded = readFileSync(new URL('./fixtures/claude-2.1.330-askuserquestion.jsonl', import.meta.url), 'utf8').trim().split('\n');
  for (const line of recorded) hook('claude', JSON.parse(line));
  let rnd = 7;
  const pick = (n) => Math.floor((rnd = (rnd * 1103515245 + 12345) % 2147483648) / 65536) % n;
  const sessions = [['claude', 'a'], ['claude', 'b'], ['codex', 'c'], ['codex', 'd']];
  const seqs = new Map();
  for (let i = 0; i < 400; i++) {
    const [agent, id] = sessions[pick(sessions.length)];
    const tool = ['Bash', 'Edit', 'Read'][pick(3)];
    const tool_use_id = `t${pick(40)}`; // repeats on purpose: re-delivered events
    const k = pick(12);
    if (k === 0) hook(agent, { session_id: id, hook_event_name: 'UserPromptSubmit', prompt: `task ${i}`, prompt_id: `p${pick(30)}` });
    else if (k <= 3) hook(agent, { session_id: id, hook_event_name: 'PreToolUse', tool_name: tool, tool_use_id, tool_input: { command: 'npm test', file_path: `/w/f${pick(5)}.js` } });
    else if (k <= 5) hook(agent, { session_id: id, hook_event_name: 'PostToolUse', tool_name: tool, tool_use_id, tool_input: { command: 'npm test' } });
    else if (k === 6) hook(agent, { session_id: id, hook_event_name: 'PermissionRequest', tool_name: tool, tool_input: { command: `rm -rf /tmp/${i}` } });
    else if (k === 7) hook(agent, { session_id: id, hook_event_name: 'Stop', last_assistant_message: `done ${i}` });
    else if (k === 8) {
      // A numbered source; every fourth report arrives after a newer one.
      const n = (seqs.get(id) || 0) + 10;
      seqs.set(id, n);
      hook(agent, { session_id: id, hook_event_name: i % 2 ? 'Stop' : 'UserPromptSubmit', prompt: `seq ${i}`, last_assistant_message: `seq ${i}` }, { source: 'bridge', seq: i % 4 === 0 ? n - 15 : n });
    } else if (k === 9) out.push({ ts: (ts += 1000), agent, session_id: id, type: ['human.acknowledged', 'human.unacknowledged', 'human.seen', 'human.snoozed'][pick(4)], data: { until: ts + 5000 } });
    else if (k === 10) out.push({ ts: (ts += 1000), agent, session_id: id, type: 'usage.updated', data: { context_tokens: i * 10 } });
    else hook(agent, { session_id: id, hook_event_name: 'SessionEnd' });
  }
  return out;
}

test('folding from a snapshot gives exactly the state of folding the whole log', () => {
  const all = events();
  const reference = new Store(':memory:');
  for (const ev of all) reference.append(structuredClone(ev));
  const expected = view(reference);
  assert.ok(expected.length >= 5);

  // A snapshot cut after any number of events, then the rest appended live.
  for (let cut = 0; cut <= all.length; cut += 37) {
    const path = tmpDb();
    let store = new Store(path, { snapshotEvery: Infinity });
    for (const ev of all.slice(0, cut)) store.append(structuredClone(ev));
    store.close();
    store = new Store(path, { snapshotEvery: Infinity });
    assert.equal(store.replayed, 0, `cut ${cut}: nothing after the snapshot to replay`);
    for (const ev of all.slice(cut)) store.append(structuredClone(ev));
    assert.deepEqual(view(store), expected, `snapshot after ${cut} events`);
    store.rebuild();
    assert.deepEqual(view(store), expected, `full replay of the same log, cut ${cut}`);
    store.close();
  }

  // Snapshots written along the way, then a crash (no clean close): the start
  // replays only what came after the newest one.
  const path = tmpDb();
  const live = new Store(path, { snapshotEvery: 50 });
  for (const ev of all) live.append(structuredClone(ev));
  assert.deepEqual(view(live), expected);
  live.db.close(); // no snapshot on the way out
  const after = new Store(path, { snapshotEvery: 50 });
  assert.ok(after.replayed > 0 && after.replayed < 50, `replayed ${after.replayed}`);
  assert.deepEqual(view(after), expected);
  after.close();
});

test('a snapshot from other code, or one that cannot be read, is ignored for a full replay', () => {
  const path = tmpDb();
  let store = new Store(path);
  for (const ev of events().slice(0, 120)) store.append(ev);
  const expected = view(store);
  store.close();

  // Made by a different reducer: its contents must not be trusted.
  store = new Store(path);
  store.db.prepare("UPDATE snapshot SET body = ? WHERE id = 1").run(JSON.stringify({ sessions: [{ key: 'claude:ghost', state: 'working' }], seqs: [] }));
  store.db.close();
  store = new Store(path, { version: 'from-other-code' });
  assert.equal(store.replayed, store.db.prepare('SELECT COUNT(*) AS n FROM events').get().n, 'replayed the whole log');
  assert.deepEqual(view(store), expected);
  store.close(); // writes a snapshot for this version

  store = new Store(path, { version: 'from-other-code' });
  store.db.prepare("UPDATE snapshot SET body = '{not json' WHERE id = 1").run();
  store.db.close();
  store = new Store(path, { version: 'from-other-code' });
  assert.deepEqual(view(store), expected);
  store.close();
});

test('receipts and sequences survive a snapshot: duplicates and late reports stay out', () => {
  const path = tmpDb();
  const prompt = (prompt_id, seq) => fromHook('claude', { session_id: 's', hook_event_name: 'UserPromptSubmit', prompt: 'go', prompt_id }, { now: 1, source: 'bridge', seq })[0];
  let store = new Store(path);
  store.append(prompt('p1', 5));
  store.close();
  store = new Store(path);
  assert.equal(store.replayed, 0);
  store.append(prompt('p1', 6)); // already applied before the snapshot
  assert.equal(store.get('claude:s').turns, 1);
  store.append(prompt('p2', 4)); // older than what the bridge already reported
  assert.equal(store.get('claude:s').turns, 1);
  store.append(prompt('p3', 7));
  assert.equal(store.get('claude:s').turns, 2);
  store.close();
});
