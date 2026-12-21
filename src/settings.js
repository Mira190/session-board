// The board's own settings: ~/.session-board/config.json, edited from the
// Settings dialog. Every setting also has an environment variable, and a
// variable that is set always wins, so a value pinned in a service file or a
// shell profile is never silently overridden from the page. The file is read
// again whenever it changes, so edits apply without a restart.
import { readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { home, privateDir, writePrivate } from './endpoint.js';

export const NOTIFY_KINDS = ['permission', 'question', 'failed', 'unknown', 'pr', 'review'];
export const DEFAULT_NOTIFY_ON = ['permission', 'question', 'failed', 'unknown', 'pr'];

// name -> environment variable, default, and how to check a value from the page.
const QUIET = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/;
const hhmm = (h, m) => Number(h) < 24 && Number(m) < 60;
const delay = (v) => (v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 3600) ? v : undefined);
const pushUrl = (v) => {
  if (v === null || v === '') return null;
  try {
    const u = new URL(String(v));
    return /^https?:$/.test(u.protocol) ? u.href : undefined;
  } catch {
    return undefined;
  }
};
export const FIELDS = {
  ntfy: { env: 'SESSION_BOARD_NTFY', secret: true, check: pushUrl },
  webhook: { env: 'SESSION_BOARD_WEBHOOK', secret: true, check: pushUrl },
  notifyOn: {
    env: 'SESSION_BOARD_NOTIFY_ON', default: DEFAULT_NOTIFY_ON,
    fromEnv: (v) => v.split(',').map((k) => k.trim()).filter(Boolean),
    toEnv: (v) => v.join(','),
    check: (v) => (v === null ? null : Array.isArray(v) && v.every((k) => NOTIFY_KINDS.includes(k)) ? NOTIFY_KINDS.filter((k) => v.includes(k)) : undefined),
  },
  quiet: {
    env: 'SESSION_BOARD_QUIET', default: '',
    check: (v) => {
      if (v === null || v === '') return null;
      const m = QUIET.exec(String(v).trim());
      return m && hhmm(m[1], m[2]) && hhmm(m[3], m[4]) ? String(v).trim() : undefined;
    },
  },
  delay: { env: 'SESSION_BOARD_NOTIFY_DELAY', default: 4, fromEnv: Number, check: delay },
  delayPermission: { env: 'SESSION_BOARD_NOTIFY_DELAY_PERMISSION', default: 10, fromEnv: Number, check: delay },
  detail: {
    env: 'SESSION_BOARD_NOTIFY_DETAIL', default: false,
    fromEnv: (v) => v === '1', toEnv: (v) => (v ? '1' : '0'),
    check: (v) => (v === null || typeof v === 'boolean' ? v : undefined),
  },
  // Allow and Deny on the notification itself. Off unless turned on: a push
  // that can approve is only safe when the board is reachable from the phone
  // over a network you control, and nowhere else (see notify.js).
  phoneApprove: {
    env: 'SESSION_BOARD_PHONE_APPROVE', default: false,
    fromEnv: (v) => v === '1', toEnv: (v) => (v ? '1' : '0'),
    check: (v) => (v === null || typeof v === 'boolean' ? v : undefined),
  },
};

const setInEnv = (env, f) => env[f.env] != null && String(env[f.env]).trim() !== '';

// Secrets go back to the page only far enough to recognise them.
export function mask(url) {
  try {
    const u = new URL(url);
    const tail = `${u.pathname}${u.search}`.replace(/^\//, '');
    return `${u.protocol}//${u.host}/${tail.length > 4 ? `…${tail.slice(-2)}` : '…'}`;
  } catch {
    return '…';
  }
}

export function createSettings({ file = join(home(), 'config.json'), env = process.env } = {}) {
  let cache = { mtime: -1, data: {} };
  let looked = 0;
  const read = () => {
    if (!file) return cache.data;
    // Edits to the file by hand are picked up within a second; saves from the page at once.
    if (cache.mtime !== -1 && Date.now() - looked < 1000) return cache.data;
    looked = Date.now();
    let mtime;
    try { mtime = statSync(file).mtimeMs; } catch { return (cache = { mtime: 0, data: {} }).data; }
    if (mtime !== cache.mtime) {
      let data = {};
      try { data = JSON.parse(readFileSync(file, 'utf8')) || {}; } catch { /* unreadable: treated as empty */ }
      cache = { mtime, data: typeof data === 'object' && !Array.isArray(data) ? data : {} };
    }
    return cache.data;
  };
  const notify = () => read().notify || {};

  return {
    file,
    // What the notifier reads: the environment, with the file filling in
    // whatever the environment leaves unset. Shaped like the environment.
    env() {
      const out = { ...env };
      const saved = notify();
      for (const [name, f] of Object.entries(FIELDS)) {
        if (setInEnv(env, f)) continue;
        // A blank variable is unset; an empty list saved here ("tell me about
        // nothing") is not, and must not fall back to the defaults.
        if (saved[name] == null) { delete out[f.env]; continue; }
        out[f.env] = f.toEnv ? f.toEnv(saved[name]) : String(saved[name]);
      }
      return out;
    },
    // For the page: each value, where it comes from, and secrets masked.
    view() {
      const saved = notify();
      const fields = {};
      for (const [name, f] of Object.entries(FIELDS)) {
        const fromEnv = setInEnv(env, f);
        let value = fromEnv ? (f.fromEnv ? f.fromEnv(String(env[f.env])) : String(env[f.env])) : saved[name] ?? f.default ?? null;
        if (f.secret) value = value ? mask(value) : null;
        fields[name] = { value, env: fromEnv ? f.env : null, ...(f.default !== undefined ? { default: f.default } : {}) };
      }
      return { file, fields, kinds: NOTIFY_KINDS };
    },
    // A partial update. null clears a value (back to the default); a field
    // the environment sets cannot be changed here. Throws on a bad value.
    update(patch = {}) {
      // Read now, not from the cache: an edit by hand a moment ago is kept.
      // A file that is there but does not parse is not overwritten, since the
      // rest of what is in it would be lost with it.
      let disk = {};
      if (file) {
        let text = null;
        try { text = readFileSync(file, 'utf8'); } catch { /* not written yet */ }
        if (text != null && text.trim()) {
          try { disk = JSON.parse(text); } catch { disk = null; }
          if (!disk || typeof disk !== 'object' || Array.isArray(disk))
            throw Object.assign(new Error(`${file} is not valid JSON; fix or remove it, then save again`), { status: 409 });
        }
      } else disk = cache.data;
      const next = { ...(disk.notify || {}) };
      for (const [name, raw] of Object.entries(patch || {})) {
        const f = FIELDS[name];
        if (!f) throw Object.assign(new Error(`unknown setting: ${name}`), { status: 400 });
        if (setInEnv(env, f)) throw Object.assign(new Error(`${name} is set by ${f.env}`), { status: 409 });
        const value = f.check(raw);
        if (value === undefined) throw Object.assign(new Error(`invalid value for ${name}`), { status: 400 });
        if (value === null) delete next[name];
        else next[name] = value;
      }
      const data = { ...disk, notify: next };
      if (file) {
        privateDir(dirname(file));
        // Written whole and then moved into place, so a reader never sees half
        // a file; two saves at once each use their own temporary file.
        writePrivate(file, JSON.stringify(data, null, 2) + '\n');
        cache = { mtime: -1, data: {} };
      } else cache = { mtime: -1, data };
      return this.view();
    },
  };
}
