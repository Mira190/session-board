const rfc2047 = (t) => { const m = /^=\?UTF-8\?B\?(.*)\?=$/.exec(t); return m ? Buffer.from(m[1], 'base64').toString('utf8') : t; };
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, statSync, mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSettings, mask } from '../src/settings.js';
import { createNotifier } from '../src/notify.js';
import { createHub } from '../src/hub.js';
import { checkAgents, checkPush, checkStatusline, localChecks, fill } from '../src/doctor.js';
import { scanHistory } from '../src/transcripts.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'sb-set-'));

test('settings: the file fills in what the environment leaves unset, and a set variable always wins', () => {
  const file = join(tmp(), 'config.json');
  const env = { SESSION_BOARD_QUIET: '23:00-07:00', SESSION_BOARD_NTFY: 'https://ntfy.sh/my-secret-topic' };
  const s = createSettings({ file, env });
  let v = s.view();
  assert.deepEqual(v.fields.quiet, { value: '23:00-07:00', env: 'SESSION_BOARD_QUIET', default: '' });
  assert.equal(v.fields.ntfy.value, 'https://ntfy.sh/…ic', 'a push URL is masked: its path is the secret');
  assert.equal(v.fields.ntfy.env, 'SESSION_BOARD_NTFY');
  assert.deepEqual(v.fields.notifyOn.value, ['permission', 'question', 'failed', 'unknown', 'pr'], 'defaults when nothing is set');
  assert.equal(v.fields.webhook.value, null);

  v = s.update({ notifyOn: ['review', 'permission'], delay: 0, detail: true, webhook: 'https://hooks.example/abc123' });
  assert.deepEqual(v.fields.notifyOn, { value: ['permission', 'review'], env: null, default: ['permission', 'question', 'failed', 'unknown', 'pr'] });
  assert.equal(v.fields.webhook.value, 'https://hooks.example/…23');
  // Windows uses ACLs and exposes no owner/group mode bits through stat.
  if (process.platform !== 'win32') assert.equal(statSync(file).mode & 0o777, 0o600, 'the file holds push URLs, so only the owner reads it');
  const e = s.env();
  assert.equal(e.SESSION_BOARD_NOTIFY_ON, 'permission,review');
  assert.equal(e.SESSION_BOARD_NOTIFY_DELAY, '0');
  assert.equal(e.SESSION_BOARD_NOTIFY_DETAIL, '1');
  assert.equal(e.SESSION_BOARD_WEBHOOK, 'https://hooks.example/abc123', 'the hub itself gets the real value');
  assert.equal(e.SESSION_BOARD_QUIET, '23:00-07:00');

  assert.throws(() => s.update({ quiet: '22:00-08:00' }), (err) => err.status === 409, 'a value set by the environment is not changed from the page');
  const free = createSettings({ file: null, env: {} });
  for (const bad of [{ quiet: '25:00-01:00' }, { delay: -1 }, { notifyOn: ['everything'] }, { webhook: 'file:///etc/passwd' }, { nope: 1 }]) {
    assert.throws(() => free.update(bad), (err) => err.status === 400, JSON.stringify(bad));
  }
  s.update({ delay: null, webhook: null });
  assert.equal(s.env().SESSION_BOARD_NOTIFY_DELAY, undefined, 'null goes back to the default');
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).notify.webhook, undefined);
  assert.equal(mask('not a url'), '…');
});

test('settings: an edit to the file by hand is picked up without a restart', async () => {
  const dir = tmp();
  const file = join(dir, 'config.json');
  const s = createSettings({ file, env: {} });
  assert.equal(s.env().SESSION_BOARD_QUIET, undefined);
  writeFileSync(file, JSON.stringify({ notify: { quiet: '12:00-13:00' } }));
  await new Promise((r) => setTimeout(r, 1050));
  assert.equal(s.env().SESSION_BOARD_QUIET, '12:00-13:00');
  writeFileSync(file, '{ torn');
  await new Promise((r) => setTimeout(r, 1050));
  assert.equal(s.env().SESSION_BOARD_QUIET, undefined, 'an unreadable file counts as empty, not as a crash');
});

test('phone push follows settings changed while it runs', async () => {
  const sent = [];
  const fetcher = async (url, init) => { sent.push([url, rfc2047(init.headers&&init.headers.Title || '')]); return { ok: true }; };
  let env = { SESSION_BOARD_LANG: 'en' };
  const n = createNotifier({ env: () => env, fetcher, delayMs: 0 });
  const s = (key, over = {}) => ({ key, session_id: key, title: key, state: 'review', since: 1, ...over });
  assert.equal(n.enabled, false);
  n.consider(s('a', { state: 'needs_input', waiting: { kind: 'permission' } }));
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(sent, [], 'nothing configured, nothing sent');

  env = { ...env, SESSION_BOARD_NTFY: 'https://ntfy.example/t', SESSION_BOARD_NOTIFY_ON: 'review' };
  assert.equal(n.enabled, true);
  n.consider(s('b'));
  n.consider(s('c', { state: 'failed' }));
  await new Promise((r) => setTimeout(r, 15));
  assert.deepEqual(sent, [['https://ntfy.example/t', 'Finished, awaiting review: b']], 'only the kinds now chosen');
});

test('health checks: each says what is wrong, what to run, and which fix the page may offer', async () => {
  const run = (found) => async (cmd) => (found.includes(cmd) ? { ok: true, out: `${cmd} 1.0` } : { ok: false, out: '' });
  const hooks = (map) => (agent) => map[agent] || { installed: false, path: `/x/${agent}` };
  let out = await checkAgents({ url: 'http://127.0.0.1:4590', run: run(['claude']), hooks: hooks({}) });
  assert.deepEqual(out.map((r) => [r.id, r.status, r.found]), [['hooks:claude', 'fail', true], ['hooks:codex', 'note', false]]);
  assert.equal(out[0].action, 'hooks:claude');
  assert.equal(out[0].command, 'session-board install claude');
  assert.equal(out[1].action, undefined, 'nothing to install for an agent that is not here');
  assert.equal(fill(out[0].text, out[0].vars), 'claude claude 1.0: hooks not installed');

  out = await checkAgents({ url: 'http://127.0.0.1:4590', run: run(['claude', 'codex']), trust: async () => [{ trust: 'trusted' }], hooks: hooks({ claude: { installed: true, url: 'http://127.0.0.1:9999', path: '/c' }, codex: { installed: true, url: null, missing: [], path: '/d' } }) });
  assert.deepEqual(out.map((r) => r.status), ['fail', 'ok']);
  assert.match(fill(out[0].text, out[0].vars), /hooks point at http:\/\/127\.0\.0\.1:9999, the hub is at http:\/\/127\.0\.0\.1:4590/);

  assert.equal(checkPush({ env: {} }).status, 'note');
  assert.equal(checkPush({ env: { SESSION_BOARD_WEBHOOK: 'https://x' } }).status, 'ok');
  assert.deepEqual(checkStatusline({ hasClaude: () => false }), [], 'no Claude Code, no status line row');
  assert.equal(checkStatusline({ hasClaude: () => true, statusline: () => ({ installed: false }) }).action, 'statusline');

  // A check that throws becomes a note, and the rest still run.
  const boom = () => { throw new Error('no'); };
  const rows = await localChecks({}, [boom, () => ({ id: 'x', section: 'runtime', status: 'ok', text: 'fine' })]);
  assert.deepEqual(rows.map((r) => r.status), ['note', 'ok']);
});

async function start(opts) {
  const hub = createHub(opts);
  const { port } = await hub.listen(0, '127.0.0.1');
  const base = `http://127.0.0.1:${port}`;
  const post = (path, body, headers = {}) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: base, ...headers }, body: JSON.stringify(body) });
  return { hub, base, post };
}

test('the hub serves settings and health; fixes and test pushes happen only when asked', async () => {
  const received = [];
  const ntfy = createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { received.push(b); res.end('ok'); }); });
  await new Promise((r) => ntfy.listen(0, '127.0.0.1', r));
  const topic = `http://127.0.0.1:${ntfy.address().port}/my-topic`;

  const fixed = [];
  const file = join(tmp(), 'config.json');
  const { hub, base, post } = await start({
    settings: createSettings({ file, env: { SESSION_BOARD_NOTIFY_DELAY: '7' } }),
    hubUrl: 'http://127.0.0.1:4590',
    health: { checks: [() => ({ id: 'hooks:claude', section: 'agents', status: 'fail', text: 'not installed', action: 'hooks:claude' })] },
    fixes: { 'hooks:claude': () => { fixed.push('claude'); return { path: '/c', changed: true }; } },
  });
  try {
    let v = await (await fetch(base + '/api/settings')).json();
    assert.equal(v.fields.delay.env, 'SESSION_BOARD_NOTIFY_DELAY');
    assert.equal(v.fields.delay.value, 7);
    assert.equal((await post('/api/settings', { delay: 1 })).status, 409);
    assert.equal((await post('/api/settings', { quiet: 'soon' })).status, 400);
    v = await (await post('/api/settings', { ntfy: topic, quiet: '01:00-02:00' })).json();
    assert.equal(v.fields.ntfy.value, `http://127.0.0.1:${ntfy.address().port}/…ic`);
    assert.doesNotMatch(JSON.stringify(v), /my-topic/, 'the topic never goes back to the page');
    assert.equal((await post('/api/settings', { quiet: null }, { origin: 'http://evil.example' })).status, 403, 'another site cannot change settings');

    const h = await (await fetch(base + '/api/health')).json();
    assert.deepEqual(h.checks.map((c) => c.id), ['hooks:claude']);
    assert.equal(h.failed, 1);
    assert.deepEqual(fixed, [], 'looking changes nothing');
    assert.equal((await post('/api/health/fix', { action: 'rm -rf' })).status, 400);
    assert.deepEqual(await (await post('/api/health/fix', { action: 'hooks:claude' })).json(), { ok: true, path: '/c', changed: true });
    assert.deepEqual(fixed, ['claude']);

    assert.deepEqual(received, []);
    assert.equal((await (await post('/api/health/push-test', {})).json()).ok, true);
    assert.equal(received.length, 1, 'one test push, to the target saved a moment ago');
  } finally {
    await hub.close();
    ntfy.close();
  }
});

test('every health-check text the page shows has a Chinese translation', async () => {
  globalThis.localStorage = { getItem: () => 'zh', setItem() {} };
  try {
    const { t } = await import('../public/i18n.js');
    const src = readFileSync(new URL('../src/doctor.js', import.meta.url), 'utf8') + readFileSync(new URL('../src/hub.js', import.meta.url), 'utf8');
    const checks = src.slice(src.indexOf('export function checkRuntime'), src.indexOf('export async function doctor(')) +
      src.slice(src.indexOf('async function healthReport'), src.indexOf('const doFix'));
    const texts = [...checks.matchAll(/(?:\b(?:text|note|fix): |\? |^\s*: )'((?:[^'\\]|\\.)*)'/gm)].map((m) => m[1])
      .filter((k) => /[a-z]{3}/.test(k) && !/^(win32|hooks:|session-board |ok|note|fail)$|^(hooks:|session-board )/.test(k));
    assert.ok(texts.length > 30, `found ${texts.length} texts`);
    assert.deepEqual(texts.filter((k) => t(k) === k && !k.startsWith('Node {v}')), []);
  } finally {
    delete globalThis.localStorage;
  }
});

test('first run: an empty board imports the last week of history by itself, once', async () => {
  const dir = tmp();
  mkdirSync(join(dir, 'claude', '-work-a'), { recursive: true });
  writeFileSync(join(dir, 'claude', '-work-a', 'sess-1.jsonl'), JSON.stringify({ type: 'user', sessionId: 'sess-1', cwd: dir, message: { role: 'user', content: 'from last week' } }) + '\n');
  let scans = 0;
  const history = (o) => { scans += 1; return scanHistory({ ...o, dirs: { claude: join(dir, 'claude'), codex: join(dir, 'codex') } }); };
  const { hub, base } = await start({ history, health: { checks: [] } });
  try {
    assert.deepEqual(await hub.importIfEmpty(), { days: 7, scanned: 1, imported: 1 });
    assert.equal(await hub.importIfEmpty(), null, 'not again once there is something on the board');
    assert.equal(scans, 1);
    const h = await (await fetch(base + '/api/health')).json();
    assert.deepEqual(h.checks.map((c) => [c.id, c.status, fill(c.text, c.vars)]), [['history', 'ok', 'imported 1 past sessions from the last 7 days']]);
  } finally {
    await hub.close();
  }
});
