const rfc2047 = (t) => { const m = /^=\?UTF-8\?B\?(.*)\?=$/.exec(t); return m ? Buffer.from(m[1], 'base64').toString('utf8') : t; };
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { configDirOf, loginHash, createAccounts } from '../src/accounts.js';
import { createHub } from '../src/hub.js';
import { createNotifier } from '../src/notify.js';

test('the config directory comes from where the transcript lives', () => {
  assert.equal(configDirOf('claude', '/h/.claude-work/projects/-w-api/0b1c.jsonl'), '/h/.claude-work');
  assert.equal(configDirOf('claude', '/h/.claude/projects/-w-api/0b1c/subagents/agent-1.jsonl'), '/h/.claude', 'a subagent transcript is in the same directory');
  assert.equal(configDirOf('claude', 'C:\\Users\\me\\.claude\\projects\\C--w\\1.jsonl'), 'C:\\Users\\me\\.claude');
  assert.equal(configDirOf('codex', '/h/.codex-2/sessions/2026/11/30/rollout-x.jsonl'), '/h/.codex-2');
  assert.equal(configDirOf('codex', '/h/.codex/archived_sessions/rollout-x.jsonl'), '/h/.codex');
  assert.equal(configDirOf('claude', null), null);
  assert.equal(configDirOf('claude', '/tmp/elsewhere.jsonl'), null);
  assert.equal(configDirOf('gemini', '/h/.gemini/projects/x/y.jsonl'), null);
});

test('a login is reduced to a short one-way hash, and only Claude Code\'s own config file is read', () => {
  const files = {
    '/h/.claude.json': { oauthAccount: { accountUuid: 'uuid-personal', emailAddress: 'me@example.com' } },
    '/h/.claude-alt/.claude.json': { oauthAccount: { accountUuid: 'uuid-personal' } },
    '/h/.claude-work/.claude.json': { oauthAccount: { accountUuid: 'uuid-work' } },
  };
  const opened = [];
  const read = (f) => { opened.push(f); return JSON.stringify(files[f.replaceAll('\\', '/')]); };
  const personal = loginHash('claude', join('/h','.claude'), { home: '/h', read });
  assert.match(personal, /^[0-9a-f]{12}$/);
  assert.equal(loginHash('claude', '/h/.claude-alt', { home: '/h', read }), personal, 'the same login in two directories is one account');
  assert.notEqual(loginHash('claude', '/h/.claude-work', { home: '/h', read }), personal);
  assert.equal(loginHash('claude', '/h/.claude-none', { home: '/h', read }), null);
  assert.ok(!personal.includes('uuid') && !opened.some((f) => f.includes('credentials')));
  opened.length = 0;
  assert.equal(loginHash('codex', '/h/.codex', { home: '/h', read }), null);
  assert.deepEqual(opened, [], 'Codex\'s auth file holds tokens and is never opened');
});

test('sessions are attributed to an account by directory, by login when known, or not at all', () => {
  const read = (f) => { if (f === join('/h','.claude-work','.claude.json')) return JSON.stringify({ oauthAccount: { accountUuid: 'w' } }); throw new Error('ENOENT'); };
  const acc = createAccounts({ env: {}, home: '/h', read });
  const work = acc.of({ agent: 'claude', transcript: '/h/.claude-work/projects/p/1.jsonl', host: 'laptop' }, true);
  assert.match(work, /^claude:[0-9a-f]{12}$/);
  assert.equal(acc.label(work), '~/.claude-work');
  assert.equal(acc.of({ agent: 'claude', transcript: '/h/.claude/projects/p/1.jsonl', host: 'laptop' }, true), 'claude:/h/.claude');
  assert.equal(acc.of({ agent: 'codex', host: 'laptop' }, true), 'codex:' + join('/h','.codex'), 'no transcript on this machine: the default directory');
  assert.equal(acc.of({ agent: 'claude', host: 'box', transcript: '/home/b/.claude/projects/p/1.jsonl' }, false), 'claude:box:/home/b/.claude');
  assert.equal(acc.label('claude:box:/home/b/.claude'), 'box:/home/b/.claude');
  assert.equal(acc.of({ agent: 'claude', host: 'claude-cloud', runtime: 'cloud' }, false), null, 'a cloud session: unknown account');
});

test('per-account windows; an exhausted account\'s sessions leave the queue until the reset', async () => {
  let t = 2_000_000_000_000;
  const read = () => { throw new Error('ENOENT'); };
  const hub = createHub({ localHost: 'laptop', now: () => t, accounts: createAccounts({ env: {}, home: '/h', read }), notifier: { consider() {} } });
  const { port } = await hub.listen(0, '127.0.0.1');
  const post = (path, body) => fetch(`http://127.0.0.1:${port}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const get = async () => (await fetch(`http://127.0.0.1:${port}/api/sessions`)).json();
  const hook = (id, dir, event, extra = {}) => post('/ingest/claude?host=laptop', { session_id: id, cwd: '/w', transcript_path: `${dir}/projects/-w/${id}.jsonl`, hook_event_name: event, ...extra });

  await hook('p', '/h/.claude', 'UserPromptSubmit', { prompt: 'personal account work' });
  await hook('w1', '/h/.claude-work', 'UserPromptSubmit', { prompt: 'work account, still going' });
  await hook('w2', '/h/.claude-work', 'Notification', { notification_type: 'agent_needs_input', message: 'which table?' });
  await hook('w3', '/h/.claude-work', 'StopFailure', { error: 'rate_limit' });
  await hook('p2', '/h/.claude', 'Notification', { notification_type: 'agent_needs_input', message: 'ok to go on?' });
  let snap = await get();
  const by = Object.fromEntries(snap.sessions.map((s) => [s.session_id, s]));
  assert.equal(by.p.account, 'claude:/h/.claude');
  assert.equal(by.w1.account, 'claude:/h/.claude-work');
  assert.deepEqual(snap.accounts.map((a) => [a.label, a.windows.length, a.exhausted_until]), [['~/.claude', 0, null], ['~/.claude-work', 0, null]]);
  assert.deepEqual(snap.queue.sort(), ['claude:p2', 'claude:w2', 'claude:w3']);

  const reset = Math.round(t / 1000) + 3600;
  await post('/ingest/status?agent=claude', { session_id: 'w1', transcript_path: '/h/.claude-work/projects/-w/w1.jsonl',
    rate_limits: { five_hour: { used_percentage: 100, resets_at: reset }, seven_day: { used_percentage: 40, resets_at: reset + 86400 } } });
  await post('/ingest/status?agent=claude', { session_id: 'p', transcript_path: '/h/.claude/projects/-w/p.jsonl',
    rate_limits: { five_hour: { used_percentage: 20, resets_at: reset } } });
  snap = await get();
  const work = snap.accounts.find((a) => a.label === '~/.claude-work');
  assert.deepEqual(work.windows.map((w) => [w.kind, w.used, w.minutes]), [['five_hour', 100, 300], ['seven_day', 40, 10080]]);
  assert.equal(work.exhausted_until, reset * 1000);
  assert.equal(snap.accounts.find((a) => a.label === '~/.claude').exhausted_until, null);
  assert.deepEqual(snap.queue, ['claude:p2'], 'the exhausted account\'s waiting and stopped sessions are on hold, the other account\'s are not');

  // Silent for a while: the held one is expected to be (its limit says why), the other is not confirmed any more.
  t += 4 * 60 * 1000;
  snap = await get();
  const w1 = snap.sessions.find((x) => x.session_id === 'w1');
  assert.deepEqual([w1.trust, w1.doubt], ['confirmed', null], 'the hold wins over the doubt');
  assert.equal(snap.sessions.find((x) => x.session_id === 'p').trust, 'unconfirmed');
  assert.deepEqual(snap.queue, ['claude:p2', 'claude:p'], 'held sessions stay out of the queue; the unconfirmed one comes last');

  t = reset * 1000 + 1;
  snap = await get();
  assert.equal(snap.accounts.find((a) => a.label === '~/.claude-work').exhausted_until, null, 'after the reset the hold lifts by itself');
  assert.deepEqual(snap.queue.slice(0, 3).sort(), ['claude:p2', 'claude:w2', 'claude:w3']);
  // An hour without hooks: the two "working" ones are no longer confirmed, and come last.
  assert.deepEqual(snap.queue.slice(3).sort(), ['claude:p', 'claude:w1']);
  await hub.close();
});

test('phone push holds back sessions whose account is at its limit', async () => {
  const sent = [];
  const env = { SESSION_BOARD_NTFY: 'https://ntfy.example/t', SESSION_BOARD_LANG: 'en' };
  const fetcher = async (url, init) => { sent.push(rfc2047(init.headers&&init.headers.Title || '')); return { ok: true }; };
  let out = new Set(['a']);
  const n = createNotifier({ env, fetcher, delayMs: 20, held: (s) => out.has(s.key) });
  const s = (key) => ({ key, session_id: key, title: key, state: 'needs_input', since: 1, waiting: { kind: 'question' }, terminal_ts: 0 });
  n.consider(s('a'));
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(sent, []);
  // Queued before the limit hit, held by the time it would go out.
  out = new Set();
  n.consider(s('b'));
  out = new Set(['b']);
  await new Promise((r) => setTimeout(r, 60));
  assert.deepEqual(sent, []);
});
