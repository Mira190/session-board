import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHub } from '../src/hub.js';
import { resumeArgv, resumeCommand, shQuote, tmuxWindowArgs } from '../src/takeover.js';
import { selfAddress } from '../src/endpoint.js';

test('the resume command is each agent’s own, starts in the session’s folder, and quotes it for a shell', () => {
  assert.equal(resumeCommand({ agent: 'claude', session_id: 'abc-123', cwd: '/work/app' }), 'cd /work/app && claude --resume abc-123');
  assert.equal(resumeCommand({ agent: 'codex', session_id: 'abc-123', cwd: '/work/app' }), 'cd /work/app && codex resume abc-123');
  assert.equal(resumeCommand({ agent: 'claude', session_id: 'abc' }), 'claude --resume abc');
  // A folder name is never expanded by the shell it is pasted into.
  assert.equal(resumeCommand({ agent: 'claude', session_id: 'x', cwd: "/w/$(rm -rf ~)/it's" }), "cd '/w/$(rm -rf ~)/it'\\''s' && claude --resume x");
  assert.equal(shQuote('a b'), "'a b'");
  // Nothing is offered for ids that are not ids, cloud sessions, or other agents.
  assert.equal(resumeArgv({ agent: 'claude', session_id: '--dangerously-skip-permissions' }), null);
  assert.equal(resumeArgv({ agent: 'claude', session_id: 'a;b' }), null);
  assert.equal(resumeArgv({ agent: 'claude', session_id: 'abc', runtime: 'cloud' }), null);
  assert.equal(resumeArgv({ agent: 'other', session_id: 'abc' }), null);
  // tmux gets an argument vector: the agent runs without a shell, in the folder.
  const args = tmuxWindowArgs({ cwd: '/w/$(x)', argv: ['claude', '--resume', 'abc'] });
  assert.deepEqual(args.slice(args.indexOf('-c'), args.indexOf('-c') + 2), ['-c', '/w/$(x)']);
  assert.deepEqual(args.slice(args.indexOf('--')), ['--', 'claude', '--resume', 'abc']);
});

test('a hub bound to one address is reached at that address, not at loopback', () => {
  assert.equal(selfAddress('127.0.0.1'), '127.0.0.1');
  assert.equal(selfAddress('localhost'), '127.0.0.1');
  assert.equal(selfAddress('0.0.0.0'), '127.0.0.1');
  assert.equal(selfAddress('::'), '127.0.0.1');
  assert.equal(selfAddress('100.101.102.103'), '100.101.102.103'); // a tailnet address
  assert.equal(selfAddress('fd7a:115c:a1e0::1'), '[fd7a:115c:a1e0::1]');
  assert.equal(selfAddress('::1'), '[::1]');
});

test('open in tmux: local sessions only, in their folder, asks before a second copy of a live one', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'sb-take-'));
  const calls = [];
  let refuse = 0; // how many tmux commands fail before one works (no server running)
  const hub = createHub({
    localHost: 'laptop',
    tmux: async (args) => {
      calls.push(args);
      if (args[0] === '-V') return 'tmux 3.4\n';
      if (refuse > 0) { refuse -= 1; return null; }
      return 'main:3\n';
    },
  });
  const { port } = await hub.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  await new Promise((r) => setTimeout(r, 20)); // the tmux probe
  await post('/ingest/claude?host=laptop', { session_id: 'live-1', cwd: dir, hook_event_name: 'UserPromptSubmit', prompt: 'go' });
  await post('/ingest/claude?host=laptop', { session_id: 'away-1', cwd: '/srv/app', hook_event_name: 'UserPromptSubmit', prompt: 'go' });
  await post('/ingest/claude?host=other', { session_id: 'far-1', cwd: dir, hook_event_name: 'UserPromptSubmit', prompt: 'go' });
  const sessions = (await (await fetch(`${base}/api/sessions`)).json()).sessions;
  const by = (id) => sessions.find((s) => s.session_id === id);
  assert.deepEqual(by('live-1').takeover, { command: `cd ${shQuote(dir)} && claude --resume live-1`, tmux: true, running: true });
  assert.equal(by('far-1').takeover.tmux, false, 'another machine: the command to copy, but no window here');
  assert.equal(by('away-1').takeover.tmux, false, 'its folder is not on this machine');

  const open = (id, body = {}) => post(`/api/sessions/${encodeURIComponent(`claude:${id}`)}/terminal`, body);
  const live = await open('live-1');
  assert.equal(live.status, 409);
  assert.equal((await live.json()).running, true);
  calls.length = 0;
  assert.deepEqual(await (await open('live-1', { anyway: true })).json(), { window: 'main:3', attach: 'tmux attach' });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].slice(-4), ['--', 'claude', '--resume', 'live-1']);
  assert.equal(calls[0][calls[0].indexOf('-c') + 1], dir);
  assert.equal((await open('far-1', { anyway: true })).status, 409);
  assert.equal((await open('away-1', { anyway: true })).status, 409);

  // No tmux server running: a detached session to attach to instead.
  refuse = 1;
  calls.length = 0;
  assert.deepEqual(await (await open('live-1', { anyway: true })).json(), { window: 'main:3', attach: 'tmux attach -t session-board' });
  assert.equal(calls[1][0], 'new-session');
  await hub.close();
});
