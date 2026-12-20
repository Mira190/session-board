import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHub } from '../src/hub.js';
import { reduce } from '../src/reduce.js';
import { fromHook } from '../src/adapters/hooks.js';
import { createMcp } from '../src/mcp.js';

const BIN = fileURLToPath(new URL('../bin/session-board.js', import.meta.url));
const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const tmp = () => mkdtempSync(join(tmpdir(), 'board round13 '));
const hubFor = async () => {
  const hub = createHub({ dbPath: ':memory:', localHost: 'laptop', github: { findPr: async () => undefined } });
  const { port } = await hub.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(body) });
  const hook = (id, name, extra = {}) => post('/ingest/claude?host=laptop', { session_id: id, cwd: '/w/api', hook_event_name: name, ...extra });
  return { hub, base, port, post, hook };
};

// --- subagents, one by one -----------------------------------------------------

test('each subagent is followed on its own: what it is doing, and what it said when it finished', () => {
  let s = null;
  const ev = (type, data = {}, ts = 1) => { s = reduce(s, { ts, agent: 'claude', session_id: 'p', type, data }); };
  ev('prompt.submitted', { prompt: 'look into the flaky test' });
  ev('subagent.started', { agent_type: 'Explore', helper: 'h1' }, 2);
  ev('subagent.started', { agent_type: 'Plan', helper: 'h2' }, 3);
  ev('tool.started', { tool: 'Grep', input: { pattern: 'retry' }, helper: 'h1' }, 4);
  ev('subagent.stopped', { agent_type: 'Plan', helper: 'h2', message: 'Plan: pin the clock' }, 5);
  assert.equal(s.subagents, 1);
  assert.deepEqual(s.helpers.map((h) => [h.type, !!h.ended]), [['Explore', false], ['Plan', true]]);
  assert.match(s.helpers[0].tool, /^Grep/);
  assert.equal(s.helpers[1].message, 'Plan: pin the clock');
  // Without ids (an older Claude Code), the oldest running one of that type stops.
  ev('subagent.started', { agent_type: 'Explore' }, 6);
  ev('subagent.stopped', { agent_type: 'Explore' }, 7);
  assert.equal(s.helpers.find((h) => h.id === 'h1').ended, 7);
  ev('session.ended', {}, 8);
  assert.ok(s.helpers.every((h) => h.ended), 'none runs on after the session ends');
});

test('a subagent\'s hooks carry its id to the board', () => {
  const [start] = fromHook('claude', { session_id: 's', hook_event_name: 'SubagentStart', agent_type: 'Explore', agent_id: 'a1' }, {});
  const [tool] = fromHook('claude', { session_id: 's', hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: {}, tool_use_id: 't', agent_id: 'a1' }, {});
  const [stop] = fromHook('claude', { session_id: 's', hook_event_name: 'SubagentStop', agent_type: 'Explore', agent_id: 'a1', last_assistant_message: 'found it' }, {});
  assert.deepEqual([start.data.helper, tool.data.helper, stop.data.helper, stop.data.message], ['a1', 'a1', 'a1', 'found it']);
});

test('MCP get_session lists the subagents', async (t) => {
  const { hub, base, hook } = await hubFor();
  t.after(() => hub.close());
  await hook('m', 'UserPromptSubmit', { prompt: 'go' });
  await hook('m', 'SubagentStart', { agent_type: 'Explore', agent_id: 'x' });
  const mcp = createMcp({ call: async (path) => (await fetch(base + path)).json() });
  const out = JSON.parse((await mcp({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_session', arguments: { session: 'm' } } })).result.content[0].text);
  assert.deepEqual(out.subagents, [{ type: 'Explore', running: true, doing: null, said: null }]);
});

// --- search ----------------------------------------------------------------------

test('search finds words anywhere in the conversations the board saw, archived ones too', async (t) => {
  const { hub, base, post, hook } = await hubFor();
  t.after(() => hub.close());
  await hook('a', 'UserPromptSubmit', { prompt: 'migrate the billing_100% table' });
  await hook('b', 'UserPromptSubmit', { prompt: 'fix login' });
  await hook('b', 'Stop', { last_assistant_message: 'The Billing export now streams.' });
  await hook('b', 'UserPromptSubmit', { prompt: 'and the billing tests' });
  await post(`/api/sessions/${encodeURIComponent('claude:a')}/archive`, {});
  const search = async (q) => (await fetch(`${base}/api/search?q=${encodeURIComponent(q)}`)).json();
  const hits = (await search('BILLING')).hits;
  assert.deepEqual(hits.map((h) => h.key), ['claude:b', 'claude:a'], 'one hit per session, newest first');
  assert.equal(hits[1].archived, true);
  assert.deepEqual((await search('100%')).hits.map((h) => h.key), ['claude:a'], 'a % is a character, not a wildcard');
  assert.deepEqual((await search('_100%')).hits.map((h) => h.key), ['claude:a']);
  assert.deepEqual((await search('g_1')).hits.map((h) => h.key), ['claude:a'], 'nor is a _');
  assert.match((await search('export streams')).hits[0].snippet, /export now streams/);
  assert.equal((await fetch(`${base}/api/search?q=x`)).status, 400);
});

// --- outside the tab -------------------------------------------------------------

test('status --short prints how many wait on you, for a status bar', async (t) => {
  const { hub, port, hook } = await hubFor();
  t.after(() => hub.close());
  await hook('w', 'UserPromptSubmit', { prompt: 'go' });
  const asking = hook('w', 'PermissionRequest', { tool_name: 'Bash', tool_input: { command: 'npm test' } }).catch(() => {});
  for (let i = 0; i < 100 && hub.store.get('claude:w')?.state !== 'needs_input'; i++) await new Promise((r) => setTimeout(r, 10));
  const run = (home) => new Promise((resolve) => {
    const child = spawn(process.execPath, [BIN, 'status', '--short'], { env: { ...process.env, SESSION_BOARD_HOME: home, SESSION_BOARD_TOKEN: '' } });
    let out = '';
    child.stdout.on('data', (c) => (out += c));
    child.on('close', () => resolve(out.trim()));
  });
  const up = tmp();
  writeFileSync(join(up, 'endpoint.json'), JSON.stringify({ url: `http://127.0.0.1:${port}`, token: null }));
  assert.equal(await run(up), '1');
  const down = tmp();
  writeFileSync(join(down, 'endpoint.json'), JSON.stringify({ url: 'http://127.0.0.1:9', token: null }));
  assert.equal(await run(down), '-');
  void asking;
});

test('page: the count on the tab icon and the app badge, presenting mode, history search', () => {
  const app = readFileSync(join(PUBLIC, 'app.js'), 'utf8');
  const html = readFileSync(join(PUBLIC, 'index.html'), 'utf8');
  assert.match(app, /showBadge\(count\.attention\)/);
  assert.match(app, /navigator\.setAppBadge/);
  assert.match(app, /if \(k === 'p'\) return setPresenting/);
  assert.match(app, /presenting\(\) \? agentName\(s\)/, 'a browser notification carries no text while presenting');
  assert.match(readFileSync(join(PUBLIC, 'style.css'), 'utf8'), /body\.presenting/);
  assert.match(app, /\/api\/search\?q=/);
  assert.match(html, /id="search-dialog"/);
  assert.match(app, /function helpersPanel/);
});
