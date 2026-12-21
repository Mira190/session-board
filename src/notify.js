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
//
// Answering from the notification (SESSION_BOARD_PHONE_APPROVE=1, off by
// default): a permission request's push carries buttons. "Review" opens a page
// on the hub that shows the whole command with Allow and Deny; "Deny" answers
// at once. "Allow" is on the push itself only where the push already shows the
// command (SESSION_BOARD_NOTIFY_DETAIL=1) and it does not look drastic. Each
// button holds a random link that works for that one request, once, while it
// is still open and for 15 minutes at most. The links point at the board's own
// address (SESSION_BOARD_PUBLIC_URL), so they only work from a phone that can
// reach the hub, e.g. over your tailnet; with the board on localhost the hub
// adds no buttons at all. `approval(key, requestId)` makes the links.
//
// Every one of these can also be set from the board's Settings dialog (saved in
// ~/.session-board/config.json, see settings.js); a variable that is set wins.
// `env` may be a function returning the current values, so a change made there
// applies to the next notification without a restart.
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
const BUTTONS = { en: { review: 'Review', allow: 'Allow', deny: 'Deny' }, zh: { review: '查看', allow: '允许', deny: '拒绝' } };

// ntfy's short form for buttons: "view, Label, url; http, Label, url, method=POST, clear=true".
// The links are the hub's own and hold no comma or semicolon; a label never does either.
export function ntfyActions(actions) {
  return actions.map((a) => [a.action, a.label.replace(/[,;]/g, ' '), a.url, ...(a.action === 'http' ? [`method=${a.method || 'POST'}`, 'clear=true'] : [])].join(', ')).join('; ');
}
import { serverLang } from './lang.js';

const DEFAULT_ON = 'permission,question,failed,unknown,pr';
const BURST = 5; // more than this many at once becomes one summary
const MERGE_MS = 250; // items this close to due are sent along with ones that are due
const TERMINAL_MS = 120_000; // how long acting in a session's own terminal counts as being there
const POST_TIMEOUT_MS = 10_000; // a push service that hangs must not hold sockets open forever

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
export function createNotifier({ env = process.env, fetcher = fetch, boardUrl = '', approval = null, isPresent = () => false, held = () => false, current = null, delayMs = null, terminalMs = TERMINAL_MS, clock = () => new Date() } = {}) {
  const cfg = typeof env === 'function' ? env : () => env;
  // Read on use, so settings changed while the hub runs take effect.
  const opts = () => {
    const e = cfg();
    return {
      ntfy: e.SESSION_BOARD_NTFY || null,
      webhook: e.SESSION_BOARD_WEBHOOK || null,
      lang: serverLang(e),
      detail: e.SESSION_BOARD_NOTIFY_DETAIL === '1',
      kinds: new Set((e.SESSION_BOARD_NOTIFY_ON ?? DEFAULT_ON).split(',').map((k) => k.trim())),
      delay: delayMs ?? seconds(e.SESSION_BOARD_NOTIFY_DELAY, 4000),
      permissionDelay: delayMs ?? seconds(e.SESSION_BOARD_NOTIFY_DELAY_PERMISSION, 10_000),
      quiet: e.SESSION_BOARD_QUIET,
      approve: e.SESSION_BOARD_PHONE_APPROVE === '1',
    };
  };
  const told = new Map(); // key -> signature already pushed
  const latest = new Map(); // key -> last session seen, for batched keys
  let batch = [];
  let timer = null;
  const nowMs = () => clock().getTime();
  const sigOf = (kind, s) => `${kind}:${s.since}`;
  // Not before its delay, nor while the human was just active in that session's terminal.
  const dueOf = (i, s, o = opts()) => Math.max(i.queued + (i.kind === 'permission' ? o.permissionDelay : o.delay), (s?.terminal_ts || 0) + terminalMs);
  // Is this exactly the thing that was queued, still open?
  const stillOpen = (i, s) => {
    const kind = s && attentionKind(s);
    return !!kind && kind === i.kind && sigOf(kind, s) === i.sig && (i.wid == null || s.waiting?.id == null || s.waiting.id === i.wid) && !held(s) && !s.muted;
  };
  const sessionOf = (key) => current?.(key) ?? latest.get(key);

  function schedule() {
    clearTimeout(timer);
    timer = null;
    if (!batch.length) return;
    const o = opts();
    const due = Math.min(...batch.map((i) => dueOf(i, sessionOf(i.key), o)));
    timer = setTimeout(flush, Math.max(0, due - nowMs()));
    timer.unref?.();
  }

  const post = ({ ntfy, webhook }, title, body, priority, click, actions = []) => Promise.all([
    ntfy && send(fetcher, ntfy, {
      headers: { Title: headerText(title), Priority: priority, ...(click ? { Click: click } : {}), ...(actions.length ? { Actions: headerText(ntfyActions(actions)) } : {}) },
      body,
    }, POST_TIMEOUT_MS),
    webhook && send(fetcher, webhook, {
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title, body, priority, url: click || null, ...(actions.length ? { actions } : {}) }),
    }, POST_TIMEOUT_MS),
  ]).then((res) => {
    // Said once in the hub's output, so a push that never arrives is not a mystery.
    const bad = res.find((r) => r && !r.ok);
    if (bad && !warned) { warned = true; console.error(`Phone notification failed: ${bad.status}. Settings → Phone notifications has a test button.`); }
    if (!bad) warned = false;
  });
  let warned = false;

  function flush() {
    clearTimeout(timer);
    timer = null;
    const t = nowMs();
    const o = opts();
    const { lang } = o;
    const open = batch.filter((i) => stillOpen(i, sessionOf(i.key))); // the rest were handled, resumed, snoozed or archived meanwhile
    const ready = open.filter((i) => dueOf(i, sessionOf(i.key), o) <= t + MERGE_MS);
    // Once something goes out, other news merges into it rather than following
    // seconds later. Not permission requests (their longer wait is the point),
    // and not sessions whose terminal the human was just using.
    if (ready.length) ready.push(...open.filter((i) => !ready.includes(i) && i.kind !== 'permission' && (sessionOf(i.key)?.terminal_ts || 0) + terminalMs <= t));
    batch = open.filter((i) => !ready.includes(i));
    for (const k of latest.keys()) if (!batch.some((i) => i.key === k)) latest.delete(k);
    schedule();
    if (!ready.length || isPresent()) return; // they came back and can see it
    if (!o.ntfy && !o.webhook) return; // switched off meanwhile
    if (inQuietHours(o.quiet, clock())) return; // nothing is pushed during quiet hours; it is all on the board
    if (ready.length > BURST) {
      const high = ready.some((i) => i.priority === 'high');
      return post(o, WAITING[lang](ready.length), ready.slice(0, 8).map((i) => `${i.label}${SEP[lang]}${i.title}`).join('\n'), high ? 'high' : 'default', boardUrl || undefined);
    }
    for (const i of ready) {
      const links = o.approve && i.kind === 'permission' && i.wid != null && approval ? approval(i.key, i.wid, { detail: o.detail }) : null;
      const actions = links ? [
        { action: 'view', label: BUTTONS[lang].review, url: links.review },
        ...(links.allow ? [{ action: 'http', label: BUTTONS[lang].allow, url: links.allow, method: 'POST' }] : []),
        { action: 'http', label: BUTTONS[lang].deny, url: links.deny, method: 'POST' },
      ] : [];
      post(o, `${i.label}${SEP[lang]}${i.title}`, i.body, i.priority, links ? links.review : boardUrl ? `${boardUrl}/#${encodeURIComponent(i.key)}` : undefined, actions);
    }
  }

  const forget = (key) => {
    if (!batch.some((i) => i.key === key)) return;
    batch = batch.filter((i) => i.key !== key);
    latest.delete(key);
    schedule();
  };

  return {
    get enabled() {
      const o = opts();
      return !!(o.ntfy || o.webhook);
    },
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
      const o = opts();
      // held: its account's usage limit is used up; the board shows it in one group until the reset.
      // muted (the session, or its whole project): it stays on the board, quietly.
      if ((!o.ntfy && !o.webhook) || !o.kinds.has(kind) || isPresent() || held(s) || s.muted) return;
      const [label, priority] = KIND[o.lang][kind] || KIND[o.lang].question;
      const where = [s.repo, s.host].filter(Boolean).join(' · ');
      batch.push({
        key: s.key, kind, sig, wid: s.waiting?.id ?? null, queued: nowMs(), label, priority, title: pushTitle(s, o.detail),
        body: [where, o.detail ? s.waiting?.detail || s.error || s.last_message : null].filter(Boolean).join('\n') || where || label,
      });
      latest.set(s.key, s);
      // Wait a moment: it may resolve by itself, or more may arrive to merge.
      schedule();
    },
    flush,
  };
}

// A session's name, as a push may show it. Most names are the first line of
// the first prompt, which can hold code or a secret just as a command can, so
// without "include the text" only a name the person gave it (or its PR's
// title) is used; otherwise where it runs.
export function pushTitle(s, detail) {
  if (detail || s.title_manual || (s.title && s.title === s.pr?.title)) return s.title || s.session_id;
  return [s.repo, s.branch].filter(Boolean).join(' · ') || String(s.session_id);
}

// ntfy reads headers as UTF-8 only where the client sends them so; Node's
// fetch refuses anything outside Latin-1. A title in Chinese, or with an
// emoji, goes as an RFC 2047 encoded word, which ntfy decodes. (Percent
// encoding, sent before, showed on the phone as "%E9%9C%80…".)
export function headerText(text) {
  const t = String(text).replace(/[\r\n]+/g, ' ');
  return /^[\x20-\x7e]*$/.test(t) ? t : `=?UTF-8?B?${Buffer.from(t, 'utf8').toString('base64')}?=`;
}

// A push address with a user and password in it (https://me:pw@ntfy.example/t)
// is a normal way to reach a self-hosted ntfy, but fetch refuses such a URL. The
// credentials go in an Authorization header instead. An error never repeats the
// address, which may carry them.
async function send(fetcher, target, { headers, body }, ms) {
  let url = target;
  const extra = {};
  try {
    const u = new URL(target);
    if (u.username || u.password) {
      extra.authorization = `Basic ${Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64')}`;
      u.username = ''; u.password = '';
      url = u.href;
    }
  } catch { /* checked when it was saved */ }
  try {
    const res = await fetcher(url, { method: 'POST', headers: { ...headers, ...extra }, body, signal: AbortSignal.timeout(ms) });
    return { ok: !!res.ok, status: res.status };
  } catch (err) {
    const code = err?.cause?.code || err?.code || (err?.name === 'TimeoutError' ? 'timed out' : null);
    return { ok: false, status: code ? `could not reach the push service (${code})` : 'could not reach the push service' };
  }
}

// One test notification, sent only when the human asks for it (`doctor
// --push-test`, or the button in Settings). Resolves to { ok, status }.
export async function testPush(env, { fetcher = fetch, text = 'Test notification from session-board' } = {}) {
  const ntfy = env.SESSION_BOARD_NTFY;
  const target = ntfy || env.SESSION_BOARD_WEBHOOK;
  if (!target) return { ok: false, status: 'not configured' };
  return send(fetcher, target, ntfy
    ? { headers: { Title: headerText('session-board ✓') }, body: text }
    : { headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'session-board', body: text }) }, 8000);
}
