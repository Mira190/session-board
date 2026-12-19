// Where the hub is. `serve` writes this file; the hook bridge reads it on every
// call, so changing the port never needs the hooks to be reinstalled.
import { readFileSync, writeFileSync, mkdirSync, chmodSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve, sep } from 'node:path';

export const DEFAULT_URL = 'http://127.0.0.1:4590';
export const home = () => process.env.SESSION_BOARD_HOME || join(homedir(), '.session-board');
const file = () => join(home(), 'endpoint.json');

// This folder holds the event log (prompts, commands, file names), the push
// targets and the token. It is made readable by this user alone, as are the
// files in it, on every start, so an older install created 0755 is tightened
// too. A folder outside it (a --db somewhere else) is only created that way,
// never changed. Windows has no such modes; its per-user profile does the job.
export function privateDir(dir = home()) {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const own = resolve(home());
  const d = resolve(dir);
  if (process.platform !== 'win32' && (d === own || d.startsWith(own + sep))) {
    try { chmodSync(own, 0o700); if (d !== own) chmodSync(d, 0o700); } catch { /* not ours to change */ }
  }
  return dir;
}
export function privateFile(path) {
  if (process.platform === 'win32') return;
  try { chmodSync(path, 0o600); } catch { /* not there yet */ }
}
// Written whole, then moved into place: a reader (the hook bridge runs on
// every tool call) never sees half a file, and a crash leaves the old one.
export function writePrivate(path, text) {
  const tmp = `${path}.${process.pid}.${Date.now().toString(36)}.tmp`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, path);
  privateFile(path);
}

export function readEndpoint() {
  try {
    const e = JSON.parse(readFileSync(file(), 'utf8'));
    if (typeof e.url === 'string') return e;
  } catch {
    /* not written yet */
  }
  return { url: process.env.SESSION_BOARD_URL || DEFAULT_URL, token: process.env.SESSION_BOARD_TOKEN || null };
}

export function writeEndpoint(endpoint) {
  privateDir();
  writePrivate(file(), JSON.stringify(endpoint, null, 2) + '\n');
}

// The address this machine uses to reach a hub listening on `bind`: loopback
// when it listens there or on every interface, otherwise that address itself
// (a hub bound to a tailnet IP does not answer on 127.0.0.1).
export function selfAddress(bind) {
  const b = String(bind || '').replace(/^\[|\]$/g, '');
  if (!b || b === 'localhost' || b === '0.0.0.0' || b === '::') return '127.0.0.1';
  if (b === '::1') return '[::1]';
  return b.includes(':') ? `[${b}]` : b;
}
