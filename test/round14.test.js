// Round 14: allow or deny a permission request from the phone notification.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { createHub } from '../src/hub.js';
import { createNotifier, ntfyActions } from '../src/notify.js';
import { createSettings } from '../src/settings.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fromRfc2047 = (t) => { const m = /^=\?UTF-8\?B\?(.*)\?=$/.exec(t || ''); return m ? Buffer.from(m[1], 'base64').toString('utf8') : t; };

async function catcher() {
  const got = [];
  const srv = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => { got.push({ url: req.url, headers: req.headers, body }); res.end('ok'); });
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  return { got, port: srv.address().port, close: () => srv.close() };
}

const waiting = (key = 'claude:p') => ({ key, session_id: 'p', state: 'needs_input', since: 1, waiting: { kind: 'permission', id: 'r1' }, repo: 'shop', requests: [] });

test('the notifier puts Review and Deny on a permission push only when turned on', async () => {
  const sent = [];
  const fetcher = async (url, init) => { sent.push({ url, init }); return { ok: true }; };
  const asked = [];
  const approval = (key, id, o) => { asked.push([key, id, o.detail]); return { review: 'http://100.1.2.3:4590/approve/x', deny: 'http://100.1.2.3:4590/approve/x/deny' }; };
  const env = { SESSION_BOARD_NTFY: 'https://ntfy.example/t', SESSION_BOARD_WEBHOOK: 'https://hooks.example/x', SESSION_BOARD_LANG: 'en' };

  // Off by default: no buttons, and no link is even made.
  let n = createNotifier({ env, fetcher, approval, delayMs: 0, terminalMs: 0 });
  n.consider(waiting());
  for (let i = 0; i < 50 && sent.length < 2; i++) await sleep(5);
  assert.equal(asked.length, 0);
  assert.equal(sent.find((s) => s.url.includes('ntfy')).init.headers.Actions, undefined);

  sent.length = 0;
  n = createNotifier({ env: { ...env, SESSION_BOARD_PHONE_APPROVE: '1' }, fetcher, approval, delayMs: 0, terminalMs: 0 });
  n.consider(waiting());
  for (let i = 0; i < 50 && sent.length < 2; i++) await sleep(5);
  assert.deepEqual(asked, [['claude:p', 'r1', false]]);
  const ntfy = sent.find((s) => s.url.includes('ntfy')).init.headers;
  assert.equal(ntfy.Actions, 'view, Review, http://100.1.2.3:4590/approve/x; http, Deny, http://100.1.2.3:4590/approve/x/deny, method=POST, clear=true');
  assert.equal(ntfy.Click, 'http://100.1.2.3:4590/approve/x', 'tapping the push opens the review page');
  const hook = JSON.parse(sent.find((s) => s.url.includes('hooks')).init.body);
  assert.deepEqual(hook.actions.map((a) => a.label), ['Review', 'Deny']);

  // Questions get no buttons.
  sent.length = 0; asked.length = 0;
  n.consider({ ...waiting('claude:q'), waiting: { kind: 'question', id: 'q1' } });
  for (let i = 0; i < 50 && sent.length < 2; i++) await sleep(5);
  assert.equal(asked.length, 0);
  // Chinese labels are encoded like the title.
  assert.match(fromRfc2047(ntfyActions([{ action: 'view', label: '查看', url: 'u' }])), /^view, 查看, u$/);
});

// A hub whose board address a phone could reach, pushing to a local stand-in for ntfy.
async function phoneHub(extra = {}, envExtra = {}) {
  const ntfy = await catcher();
  const settings = createSettings({ file: null, env: {
    SESSION_BOARD_NTFY: `http://127.0.0.1:${ntfy.port}/t`, SESSION_BOARD_LANG: 'en', SESSION_BOARD_PHONE_APPROVE: '1',
    SESSION_BOARD_NOTIFY_DELAY_PERMISSION: '0', SESSION_BOARD_NOTIFY_DELAY: '0', ...envExtra } });
  const hub = createHub({ dbPath: join(mkdtempSync(join(tmpdir(), 'sb-r14-')), 'b.db'), localHost: 'laptop', boardUrl: 'http://100.101.102.103:4590', settings, ...extra });
  const { port } = await hub.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const ask = (command, id = 'p') => fetch(`${base}/ingest/claude?host=laptop`, { method: 'POST', headers: { 'content-type': 'application/json', ...(extra.token ? { authorization: `Bearer ${extra.token}` } : {}) },
    body: JSON.stringify({ session_id: id, cwd: '/nowhere', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command } }) });
  const pushed = async (count = 1) => { for (let i = 0; i < 300 && ntfy.got.length < count; i++) await sleep(10); return ntfy.got[count - 1]; };
  // The links name the board's address; the test reaches the same hub on loopback.
  const local = (link) => base + new URL(link).pathname;
  const links = (push) => Object.fromEntries(fromRfc2047(push.headers.actions || '').split('; ').filter(Boolean).map((a) => { const [kind, label, url] = a.split(', '); return [label, { kind, url }]; }));
  return { hub, base, ask, pushed, local, links, close: async () => { ntfy.close(); await hub.close(); } };
}

test('a phone link shows the command and answers that request once', async () => {
  const h = await phoneHub({ token: 'a-token-for-this-test-0123456789' });
  try {
    const answer = h.ask('git push origin main');
    const push = await h.pushed();
    assert.ok(push, 'the permission was pushed');
    const l = h.links(push);
    assert.deepEqual(Object.keys(l), ['Review', 'Deny'], 'no one-tap Allow while the push hides the command');
    assert.match(l.Review.url, /^http:\/\/100\.101\.102\.103:4590\/approve\/[A-Za-z0-9_-]{32}$/);

    // The board itself still wants the token; the link's own secret is what lets the phone in.
    assert.equal((await fetch(h.base + '/api/sessions')).status, 401);
    const page = await fetch(h.local(l.Review.url));
    assert.equal(page.status, 200);
    assert.equal(page.headers.get('cache-control'), 'no-store');
    assert.match(await page.text(), /approve\.js/);
    const info = await (await fetch(h.local(l.Review.url) + '/info')).json();
    assert.equal(info.detail, 'git push origin main');
    assert.equal(info.tool, 'Bash');

    // A made-up link answers nothing.
    assert.equal((await fetch(h.base + '/approve/' + 'A'.repeat(32) + '/allow', { method: 'POST' })).status, 410);
    assert.equal((await fetch(h.local(l.Review.url) + '/allow', { method: 'GET' })).status, 405);

    const ok = await fetch(h.local(l.Review.url) + '/allow', { method: 'POST' });
    assert.equal(ok.status, 200);
    assert.equal((await (await answer).json()).hookSpecificOutput.decision.behavior, 'allow');
    // Once only: neither this link nor the Deny one works now.
    assert.equal((await fetch(h.local(l.Review.url) + '/allow', { method: 'POST' })).status, 410);
    assert.equal((await fetch(h.local(l.Deny.url), { method: 'POST' })).status, 410);
    assert.equal((await fetch(h.local(l.Review.url) + '/info')).status, 410);
    const resolved = h.hub.store.events('claude:p').find((e) => e.type === 'request.resolved');
    assert.equal(resolved.data.by, 'phone');
  } finally { await h.close(); }
});

test('Deny from the push, a link for an answered request, and one-tap Allow only for a shown, harmless command', async () => {
  const h = await phoneHub({}, { SESSION_BOARD_NOTIFY_DETAIL: '1' });
  try {
    // Deny straight from the push.
    const first = h.ask('npm test', 'a');
    const l1 = h.links(await h.pushed(1));
    assert.ok(l1.Allow, 'the push shows the command and it is harmless: one tap allows');
    assert.equal((await fetch(h.local(l1.Deny.url), { method: 'POST' })).status, 200);
    const denied = (await (await first).json()).hookSpecificOutput.decision;
    assert.equal(denied.behavior, 'deny');
    assert.match(denied.message, /phone/);

    // Something drastic: Review and Deny only, even with the command in the push.
    h.ask('rm -rf /', 'b');
    const l2 = h.links(await h.pushed(2));
    assert.deepEqual(Object.keys(l2), ['Review', 'Deny']);
    const info = await (await fetch(h.local(l2.Review.url) + '/info')).json();
    assert.equal(info.risky, true);

    // Answered on the board instead: the phone link stops working.
    const id = h.hub.store.get('claude:b').requests[0].id;
    const r = await fetch(`${h.base}/api/requests/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'deny' }) });
    assert.equal(r.status, 200);
    assert.equal((await fetch(h.local(l2.Review.url) + '/info')).status, 410);
    assert.equal((await fetch(h.local(l2.Review.url) + '/allow', { method: 'POST' })).status, 410);
  } finally { await h.close(); }
});

test('no buttons when the board is only on this machine', async () => {
  const h = await phoneHub({ boardUrl: 'http://127.0.0.1:4590' });
  try {
    h.ask('git status');
    const push = await h.pushed();
    assert.ok(push);
    assert.equal(push.headers.actions, undefined);
    assert.equal(push.headers.click, 'http://127.0.0.1:4590/#claude%3Ap');
  } finally { await h.close(); }
});
