// Push to the human's phone when a session starts needing them and they are
// not looking at the board. Off unless configured:
//
//   SESSION_BOARD_NTFY=https://ntfy.sh/<your-topic>   (or a self-hosted ntfy)
//   SESSION_BOARD_WEBHOOK=https://…                    (JSON POST, any service)
//
// By default a notification says which session and what kind of thing it
// needs, not the command or question itself: that text may contain code or
// secrets and the push service is someone else's computer. Set
// SESSION_BOARD_NOTIFY_DETAIL=1 to include it.
// Wording follows SESSION_BOARD_LANG / the system locale (see lang.js).
//
// Nothing is pushed that is already handled or that the human is already
// looking at. A change waits a moment first (SESSION_BOARD_NOTIFY_DELAY
// seconds, default 4; permission requests SESSION_BOARD_NOTIFY_DELAY_PERMISSION,
// default 10, since those are often answered in the terminal right away). When
// the wait is over, each item is checked against the session as it is now and
// dropped if that exact thing is no longer open. A session where the human
// just acted in its own terminal (typed a prompt, answered a request there)
// is held back until that has been quiet for a while: they are probably still
// sitting in front of it.
const KIND = {
  en: {
    permission: ['Needs permission', 'high'],
    question: ['Has a question', 'high'],
    failed: ['Stopped on an error', 'default'],
    unknown: ['Lost contact', 'default'],
    pr: ['PR needs attention', 'default'],
    review: ['Finished, awaiting review', 'low'],
  },
  zh: {
    permission: ['要权限', 'high'],
    question: ['有问题问你', 'high'],
    failed: ['出错停下了', 'default'],
    unknown: ['失联了', 'default'],
    pr: ['PR 需要处理', 'default'],
    review: ['做完了，待验收', 'low'],
  },
};
const WAITING = { en: (n) => `${n} sessions are waiting for you`, zh: (n) => `${n} 个会话在等你` };
const SEP = { en: ': ', zh: '：' };
import { serverLang } from './lang.js';

const BURST = 5; // more than this many at once becomes one summary
const MERGE_MS = 250; // items this close to due are sent along with ones that are due
const TERMINAL_MS = 120_000; // how long acting in a session's own terminal counts as being there

const seconds = (v, fallback) => {
  const n = Number(v);
  return v != null && String(v).trim() !== '' && Number.isFinite(n) && n >= 0 ? n * 1000 : fallback;
};

// "22:00-08:00" -> is `date` inside it? Handles ranges that cross midnight.
export function inQuietHours(spec, date = new Date()) {
  const m = /^(\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/.exec(String(spec || '').trim());
  if (!m) return false;
  const now = date.getHours() * 60 + date.getMinutes();
  const from = Number(m[1]) * 60 + Number(m[2]);
  const to = Number(m[3]) * 60 + Number(m[4]);
  return from <= to ? now >= from && now < to : now >= from || now < to;
}

export const attentionKind = (s) => {
  if (s.archived || s.snoozed_until) return null;
  if (s.state === 'needs_input') return s.waiting?.kind || 'question';
  if (s.state === 'failed' || s.state === 'unknown' || s.state === 'review') return s.state;
  return null;
};

// `current(key)` returns the session as it is now, for the check before
// sending; without it the last session seen by consider() is used.
export function createNotifier({ env = process.env, fetcher = fetch, boardUrl = '', isPresent = () => false, held = () => false, current = null, delayMs = null, terminalMs = TERMINAL_MS, clock = () => new Date() } = {}) {
  const ntfy = env.SESSION_BOARD_NTFY || null;
  const webhook = env.SESSION_BOARD_WEBHOOK || null;
  if (!ntfy && !webhook) return { enabled: false, consider() {} };
  const lang = serverLang(env);
  const sep = SEP[lang];
  const detail = env.SESSION_BOARD_NOTIFY_DETAIL === '1';
  const kinds = new Set((env.SESSION_BOARD_NOTIFY_ON || 'permission,question,failed,unknown,pr').split(',').map((k) => k.trim()));
  const delay = delayMs ?? seconds(env.SESSION_BOARD_NOTIFY_DELAY, 4000);
  const permissionDelay = delayMs ?? seconds(env.SESSION_BOARD_NOTIFY_DELAY_PERMISSION, 10_000);
  const told = new Map(); // key -> signature already pushed
  const latest = new Map(); // key -> last session seen, for batched keys
  let batch = [];
  let timer = null;
  const nowMs = () => clock().getTime();
  const sigOf = (kind, s) => `${kind}:${s.since}`;
  // Not before its delay, nor while the human was just active in that session's terminal.
  const dueOf = (i, s) => Math.max(i.queued + (i.kind === 'permission' ? permissionDelay : delay), (s?.terminal_ts || 0) + terminalMs);
  // Is this exactly the thing that was queued, still open?
  const stillOpen = (i, s) => {
    const kind = s && attentionKind(s);
    return !!kind && kind === i.kind && sigOf(kind, s) === i.sig && (i.wid == null || s.waiting?.id == null || s.waiting.id === i.wid) && !held(s);
  };
  const sessionOf = (key) => current?.(key) ?? latest.get(key);

  function schedule() {
    clearTimeout(timer);
    timer = null;
    if (!batch.length) return;
    const due = Math.min(...batch.map((i) => dueOf(i, sessionOf(i.key))));
    timer = setTimeout(flush, Math.max(0, due - nowMs()));
    timer.unref?.();
  }

  const post = (title, body, priority, click) => Promise.all([
    ntfy && fetcher(ntfy, {
      method: 'POST',
      headers: { Title: encodeURIComponent(title), Priority: priority, ...(click ? { Click: click } : {}), 'X-Title-Encoding': 'url' },
      body,
    }),
    webhook && fetcher(webhook, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title, body, priority, url: click || null }),
    }),
  ]).catch(() => {});

  function flush() {
    clearTimeout(timer);
    timer = null;
    const t = nowMs();
    const open = batch.filter((i) => stillOpen(i, sessionOf(i.key))); // the rest were handled, resumed, snoozed or archived meanwhile
    const ready = open.filter((i) => dueOf(i, sessionOf(i.key)) <= t + MERGE_MS);
    // Once something goes out, other news merges into it rather than following
    // seconds later. Not permission requests (their longer wait is the point),
    // and not sessions whose terminal the human was just using.
    if (ready.length) ready.push(...open.filter((i) => !ready.includes(i) && i.kind !== 'permission' && (sessionOf(i.key)?.terminal_ts || 0) + terminalMs <= t));
    batch = open.filter((i) => !ready.includes(i));
    for (const k of latest.keys()) if (!batch.some((i) => i.key === k)) latest.delete(k);
    schedule();
    if (!ready.length || isPresent()) return; // they came back and can see it
    if (inQuietHours(env.SESSION_BOARD_QUIET, clock())) return; // nothing is pushed during quiet hours; it is all on the board
    if (ready.length > BURST) {
      const high = ready.some((i) => i.priority === 'high');
      return post(WAITING[lang](ready.length), ready.slice(0, 8).map((i) => `${i.label}${sep}${i.title}`).join('\n'), high ? 'high' : 'default', boardUrl || undefined);
    }
    for (const i of ready) post(`${i.label}${sep}${i.title}`, i.body, i.priority, boardUrl ? `${boardUrl}/#${encodeURIComponent(i.key)}` : undefined);
  }

  const forget = (key) => {
    if (!batch.some((i) => i.key === key)) return;
    batch = batch.filter((i) => i.key !== key);
    latest.delete(key);
    schedule();
  };

  return {
    enabled: true,
    // Called with a session whenever it changes.
    consider(s) {
      const kind = attentionKind(s);
      if (!kind) {
        told.delete(s.key);
        return forget(s.key); // it resumed or was handled: nothing to tell
      }
      const sig = sigOf(kind, s);
      if (told.get(s.key) === sig) {
        if (latest.has(s.key)) latest.set(s.key, s);
        return;
      }
      told.set(s.key, sig);
      forget(s.key); // whatever was queued for it before is not what is open now
      // Held: its account's usage limit is used up; the board shows it in one group until the reset.
      if (!kinds.has(kind) || isPresent() || held(s)) return;
      const [label, priority] = KIND[lang][kind] || KIND[lang].question;
      const where = [s.repo, s.host].filter(Boolean).join(' · ');
      batch.push({
        key: s.key, kind, sig, wid: s.waiting?.id ?? null, queued: nowMs(), label, priority, title: s.title || s.session_id,
        body: [where, detail ? s.waiting?.detail || s.error || s.last_message : null].filter(Boolean).join('\n') || where || label,
      });
      latest.set(s.key, s);
      // Wait a moment: it may resolve by itself, or more may arrive to merge.
      schedule();
    },
    flush,
  };
}
