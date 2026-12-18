// Codex, through the same local server its own clients use (`codex
// app-server`, a JSON-RPC protocol whose schema Codex generates itself). It
// knows every Codex thread on this machine, whichever client started it, with
// its status, including "waiting on approval" and "waiting on user input", and
// it can read the account's usage windows. No hooks are needed for any of that.
//
// Where the live state is. Codex's terminal UI starts a shared background
// server (the "daemon") and runs its threads there. A separate
// `codex app-server` process reads the same saved threads from disk but
// reports every one of them as `notLoaded`, because none of them runs in it.
// So the board reads from the daemon when there is one (through
// `codex app-server proxy`, which relays the daemon's socket over stdio; the
// socket speaks WebSocket) and falls back to a private `codex app-server`
// otherwise. It never starts the daemon itself.
//
// The board is one more client of that server and must never get in the way
// of the others: polling only calls the read-only methods in READ_ONLY.
// Nothing here loads, resumes, subscribes to or writes a thread, so it never
// holds a thread's writer lock.
//
// Verified against Codex 0.172.0 (see test/fixtures/codex-0.172/): the
// handshake both ways, thread/list with live statuses from the daemon,
// readStates, the login-required answer for usage, and hooks/list.
import { spawn } from 'node:child_process';
import { randomBytes, createHash } from 'node:crypto';
import { StringDecoder } from 'node:string_decoder';
import { configPath, plan } from './install.js';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

// The only methods the board sends.
export const READ_ONLY = new Set(['initialize', 'thread/list', 'account/rateLimits/read', 'hooks/list']);

// Where the daemon listens; present only while it runs.
export const daemonSocket = (env = process.env) =>
  join(env.CODEX_HOME || join(homedir(), '.codex'), 'app-server-control', 'app-server-control.sock');

// `codex app-server`: one JSON message per line.
function lines(child, receive) {
  let buf = '';
  // A character can be split across two reads (a thread named in Chinese or
  // with an emoji): decode across reads, never one read at a time.
  const text = new StringDecoder('utf8');
  child.stdout.on('data', (c) => {
    buf += typeof c === 'string' ? c : text.write(c);
    for (let i; (i = buf.indexOf('\n')) >= 0;) { receive(buf.slice(0, i)); buf = buf.slice(i + 1); }
  });
  return (text) => child.stdin.write(`${text}\n`);
}

// `codex app-server proxy`: raw bytes of the daemon's WebSocket. A client
// sends masked frames; the server's come unmasked.
function websocket(child, receive, fail) {
  const frame = (op, payload) => {
    const n = payload.length;
    const head = n < 126 ? Buffer.from([0x80 | op, 0x80 | n])
      : n < 65536 ? Buffer.from([0x80 | op, 0xfe, n >> 8, n & 255])
        : Buffer.concat([Buffer.from([0x80 | op, 0xff]), (() => { const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(n)); return b; })()]);
    const mask = randomBytes(4);
    const body = Buffer.allocUnsafe(n);
    for (let i = 0; i < n; i++) body[i] = payload[i] ^ mask[i & 3];
    return Buffer.concat([head, mask, body]);
  };
  let open = false;
  let buf = Buffer.alloc(0);
  let parts = [];
  const pending = [];
  child.stdin.write('GET / HTTP/1.1\r\nHost: localhost\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
    `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
  child.stdout.on('data', (c) => {
    buf = Buffer.concat([buf, c]);
    if (!open) {
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      if (!/^HTTP\/1\.1 101/.test(buf.subarray(0, end).toString('latin1'))) return fail();
      buf = buf.subarray(end + 4);
      open = true;
      for (const p of pending.splice(0)) child.stdin.write(frame(1, p));
    }
    while (buf.length >= 2) {
      let n = buf[1] & 127;
      let at = 2;
      if (n === 126) { if (buf.length < 4) return; n = buf.readUInt16BE(2); at = 4; }
      else if (n === 127) { if (buf.length < 10) return; n = Number(buf.readBigUInt64BE(2)); at = 10; }
      const mask = buf[1] & 0x80 ? buf.subarray(at, at + 4) : null;
      if (mask) at += 4;
      if (buf.length < at + n) return;
      const data = Buffer.from(buf.subarray(at, at + n));
      if (mask) for (let i = 0; i < n; i++) data[i] ^= mask[i & 3];
      const fin = buf[0] & 0x80;
      const op = buf[0] & 15;
      buf = buf.subarray(at + n);
      if (op === 8) return fail(); // close
      if (op === 9) { child.stdin.write(frame(10, data)); continue; } // ping -> pong
      if (op > 2) continue;
      parts.push(data);
      if (fin) { receive(Buffer.concat(parts).toString()); parts = []; }
    }
  });
  return (text) => { const p = Buffer.from(text); if (open) child.stdin.write(frame(1, p)); else pending.push(p); };
}

export const connect = options => client(options, false);

// Only the local review dialog can request a write. Build the entire edit from
// fresh Codex metadata, never from keys, commands or hashes supplied by HTTP.
export async function reviewHooks(host, approved, options) {
  const path = configPath('codex');
  const expected = Object.entries(plan('codex', {}, { host }).hooks);
  const c = client(options, !!approved);
  try {
    const list = (await c.call('hooks/list', { cwds: [process.cwd()] })).data[0].hooks;
    const hooks = expected.map(([name, groups]) => {
      const def = groups[0].hooks[0];
      const found = list.filter(h => h.source === 'user' && h.sourcePath === path && h.enabled && !h.isManaged &&
        h.eventName === name[0].toLowerCase() + name.slice(1) && h.handlerType === 'command' &&
        h.command === def.command && !h.async && h.matcher == null && h.timeoutSec === def.timeout &&
        h.key.startsWith(path + ':') && /^sha256:[a-f0-9]{64}$/.test(h.currentHash));
      if (found.length !== 1) throw new Error('Check Codex hook definitions in /hooks');
      const { key, currentHash, trustStatus } = found[0];
      return { name, key, currentHash, trustStatus, timeout: def.timeout };
    });
    const digest = createHash('sha256').update(JSON.stringify(hooks)).digest('hex');
    if (hooks.some(h => !['trusted','untrusted','modified'].includes(h.trustStatus))) throw new Error('Unknown hook trust state');
    const pending = hooks.filter(h => h.trustStatus !== 'trusted');
    if (approved) {
      if (approved !== digest || !pending.length) throw new Error('Hook definitions changed. Review again.');
      const value = Object.fromEntries(pending.map(h => [h.key, { trusted_hash: h.currentHash }]));
      await c.call('config/batchWrite', { edits: [{ keyPath: 'hooks.state', value, mergeStrategy: 'upsert' }] });
      return reviewHooks(host, null, options);
    }
    return { path, command: expected[0][1][0].hooks[0].command, hooks, digest, pending: pending.length };
  } finally { c.close(); }
}
function client({ command = 'codex', daemon = false, launch = spawn, platform = process.platform } = {}, review) {
  // On Windows `codex` is an npm .cmd shim, which only starts through a
  // shell. The arguments are fixed, so that is safe here (a full path given
  // instead is started as it is).
  const child = launch(command, daemon ? ['app-server', 'proxy'] : ['app-server'], { stdio: ['pipe', 'pipe', 'ignore'], shell: platform === 'win32' && command === 'codex', windowsHide: true });
  let next = 1;
  const waiting = new Map();
  let closed = false;
  const fail = () => {
    if (!closed) { closed = true; try { child.kill(); } catch { /* gone */ } }
    for (const [, w] of waiting) w.reject(new Error('codex app-server closed'));
    waiting.clear();
  };
  child.on('error', fail);
  child.on('close', fail);
  child.stdin.on?.('error', fail);
  const receive = (line) => {
    let msg; try { msg = JSON.parse(line); } catch { return; }
    // Requests from the server (it asks clients to approve things) are for the
    // clients that run turns; the board runs none, so none arrive for it.
    const w = msg.method == null && msg.id != null && waiting.get(msg.id);
    if (!w) return; // notifications are not used: we poll
    waiting.delete(msg.id);
    msg.error ? w.reject(new Error(msg.error.message || 'error')) : w.resolve(msg.result);
  };
  const write = daemon ? websocket(child, receive, fail) : lines(child, receive);
  const send = (method, params) => new Promise((resolve, reject) => {
    if (!READ_ONLY.has(method) && !(review && method === 'config/batchWrite')) return reject(new Error(`${method} is not a read-only method; the board does not send it`));
    if (closed) return reject(new Error('codex app-server closed'));
    const id = next++;
    waiting.set(id, { resolve, reject });
    setTimeout(() => waiting.delete(id) && reject(new Error(`${method} timed out`)), 15_000).unref?.();
    write(JSON.stringify({ id, method, ...(params !== undefined ? { params } : {}) }));
  });
  const ready = send('initialize', { clientInfo: { name: 'session_board', title: 'session-board', version: '0.2.0' } })
    .then(() => write(JSON.stringify({ method: 'initialized' })));
  ready.catch(() => {});
  return {
    daemon,
    call: async (m, p) => { await ready; return send(m, p); },
    close: () => { closed = true; try { child.kill(); } catch { /* gone */ } },
    get closed() { return closed; },
  };
}

// Which server to read on each poll: the daemon whenever its socket is there
// (moving over when it appears), a private `codex app-server` otherwise. A
// daemon that will not answer is retried at most once a minute.
export function poller({ open = connect, socket = daemonSocket(), exists = existsSync, now = Date.now, retryMs = 60_000 } = {}) {
  let conn = null;
  let failedAt = -Infinity;
  // Polls never overlap: a second one started while the first waited closed
  // the first one's connection (or opened a second server beside it).
  let polling = null;
  return {
    poll() {
      polling ||= pollOnce().finally(() => { polling = null; });
      return polling;
    },
    close() { conn?.close(); conn = null; },
  };
  async function pollOnce() {
    const daemon = exists(socket) && now() - failedAt >= retryMs;
    if (conn && !conn.closed && !conn.daemon && daemon) { conn.close(); conn = null; }
    if (!conn || conn.closed) {
      if (daemon) {
        conn = open({ daemon: true });
        const snap = await snapshot(conn);
        if (snap) return snap;
        conn.close();
        failedAt = now();
      }
      conn = open({ daemon: false });
    }
    const snap = await snapshot(conn);
    if (!snap) { conn.close(); conn = null; }
    return snap;
  }
}

const ms = (t) => (Number.isFinite(t) ? (t < 1e12 ? t * 1000 : t) : null);
const SUB = /^subAgent/;
// Codex's terminal UI registers its threads with the daemon under the source
// `vscode`; the originator says which client it really was.
const ORIGINATOR = { 'codex-tui': 'cli', codex_exec: 'exec' };

// One thread from thread/list -> the facts the board uses.
export function readThread(t, readStates = {}) {
  const status = typeof t.status === 'string' ? { type: t.status } : t.status || {};
  const flags = status.activeFlags || [];
  const kind = typeof t.source === 'string' ? t.source : t.source?.type || Object.keys(t.source || {})[0] || 'unknown';
  // readStates[id].firstUnread: where the unread part starts, null when read.
  const read = readStates[t.id];
  return {
    id: t.id,
    title: t.name || (t.preview || '').split('\n')[0] || null,
    cwd: t.cwd || null,
    branch: t.gitInfo?.branch || null,
    repo_id: t.gitInfo?.originUrl ? String(t.gitInfo.originUrl).replace(/\/\/[^@/]*@/, '//') : null,
    client: SUB.test(kind) ? kind : ORIGINATOR[t.originator] || kind, // cli | vscode | exec | appServer (the desktop app) | subAgent…
    parent: t.parentThreadId || null,
    subagent: SUB.test(kind),
    updated: ms(t.updatedAt),
    status: status.type || 'notLoaded', // notLoaded | idle | systemError | active
    waiting: flags.includes('waitingOnApproval') ? 'permission' : flags.includes('waitingOnUserInput') ? 'question' : null,
    unread: read && 'firstUnread' in read ? read.firstUnread != null : null,
  };
}

// The account's usage windows -> { primary: { used, resets_at, minutes }, secondary } or null.
export function readLimits(r) {
  const snap = r?.rateLimits || Object.values(r?.rateLimitsByLimitId || {})[0];
  const win = (w) => (w && Number.isFinite(w.usedPercent) ? { used: Math.round(w.usedPercent), resets_at: ms(w.resetsAt), minutes: w.windowDurationMins ?? null } : null);
  const out = snap && { primary: win(snap.primary), secondary: win(snap.secondary) };
  return out && (out.primary || out.secondary) ? out : null;
}

// Poll once: -> { threads: [...], limits, live } or null when Codex is not there.
// `live` says whether this came from the server the threads run in.
export async function snapshot(conn) {
  try {
    // Codex omits exec (including our worktree launches) from its default list.
    const list = await conn.call('thread/list', { limit: 100, sortKey: 'updated_at', sourceKinds: ['cli', 'vscode', 'exec', 'appServer'] });
    const limits = await conn.call('account/rateLimits/read').then(readLimits).catch(() => null);
    return { threads: (list?.data || []).map((t) => readThread(t, list.readStates)).filter((t) => t.id && !t.subagent), limits, live: !!conn.daemon };
  } catch {
    return null;
  }
}

// session-board's hooks as Codex sees them: [{ event, trust }] for the ones
// whose command is our bridge. Codex runs a hook only once the human has
// trusted it in /hooks; until then it is listed as untrusted and skipped.
export async function hookTrust(conn, cwd = process.cwd()) {
  const r = await conn.call('hooks/list', { cwds: [cwd] });
  return (r?.data || []).flatMap((d) => d.hooks || [])
    .filter((h) => typeof h.command === 'string' && h.command.includes('session-board') && h.command.includes(' hook '))
    .map((h) => ({ event: h.eventName, trust: h.trustStatus || null, timeout: h.timeoutSec ?? null }));
}
