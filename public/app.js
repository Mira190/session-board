// The board is a pure render of the hub's snapshot; all state lives server-side.
// Layout: a list of sessions on the left, and on the right one "workbench"
// where the selected session can be read, answered, reviewed and replied to
// without leaving the page.
import { t, lang, langPref, setLangPref, translatePage } from '/i18n.js';
import { deliveryView, quotaDetails } from '/delivery.js';
import { receiptLines, receiptMarkdown, VERDICT } from '/receipt.js';
import { numberLines, anchorOf, quoteOf, reanchor, formatReview, loadPending, savePending, diffPath } from '/review.js';

const $ = (sel, root = document) => root.querySelector(sel);
const el = (tag, { dataset, ...props } = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  if (dataset) Object.assign(node.dataset, dataset);
  node.append(...kids.flat().filter((k) => k != null && k !== false));
  return node;
};

// With a token, the hub swaps ?token= for an HttpOnly cookie and redirects
// to the address without it, so requests here carry no token in their URLs.
// Should a token still be in the address bar, take it out of history.
if (new URLSearchParams(location.search).has('token')) {
  const clean = new URL(location.href);
  clean.searchParams.delete('token');
  history.replaceState(null, '', clean);
}
const api = (path) => path;
const call = async (path, body) => {
  const res = await fetch(api(path), body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const out = await res.json().catch(() => ({}));
  // The hub's fixed error messages have translations: every place that shows
  // one (a note, a button, a dialog) then speaks the page's language.
  if (!res.ok) throw new Error(typeof out.error === 'string' && out.error ? t(out.error) : t('Request failed ({status})', { status: res.status }));
  return out;
};

let snap = { now: Date.now(), sessions: [], queue: [], rules: 0 };
const all = new Map(); // key -> session, kept current from the hub's deltas
let skew = 0; // hub clock minus browser clock
let selected = null; // session key shown in the workbench
let pinned = false; // true once the human picked a session themselves
let notice = null; // { key, text } transient message in the workbench
const seen = new Map(); // key -> state signature, to detect new requests
const extra = new Map(); // key -> { sig, diff, events } lazily loaded detail
// Tab-local so a refresh survives without sharing unsent text between windows.
const drafts = new Map();
function draft(key, value) {
  const id = 'sb-draft:' + key;
  if (value === undefined) {
    if (!drafts.has(key)) {
      try { drafts.set(key, sessionStorage.getItem(id) || ''); } catch { return ''; }
    }
    return drafts.get(key);
  }
  drafts.set(key, value);
  try {
    if (value) sessionStorage.setItem(id, value);
    else sessionStorage.removeItem(id);
  } catch { /* in-memory editing still works */ }
}
const draftKey = s => JSON.stringify([s.key, s.host, s.cwd, s.branch]);
const targetOf = s => ({ turns:s.turns, since:s.since, cwd:s.cwd, route:s.reply, branch:s.branch,
  host:s.host, lastDispatch:s.dispatch?.id || null });
const picks = new Map(); // request id -> { question: { chosen: Set, other: string } }
const scopes = new Map(); // key -> 'turn' | 'since' | 'session' | 'all' for the diff view

const prefs = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
};

const byKey = (key) => all.get(key);

function age(ts) {
  const s = Math.max(0, Math.round((Date.now() + skew - ts) / 1000));
  if (s < 60) return t('{n}s', { n: s });
  if (s < 3600) return t('{n}m', { n: Math.floor(s / 60) });
  if (s < 86400) return t('{h}h {m}m', { h: Math.floor(s / 3600), m: Math.floor((s % 3600) / 60) });
  return t('{n}d', { n: Math.floor(s / 86400) });
}
// verb is one of the "…{age}" phrases, or empty for "<age> ago".
const ageText = (verb, since) => t(verb || '{age} ago', { age: age(since) });
const tokens = (n) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : String(n));

function rawColumn(s) {
  if (s.snoozed) return 'rest'; // filed away until later, whatever its state
  if (s.state === 'needs_input' && s.waiting?.kind === 'rebase') return 'review'; // low priority: nothing is broken yet
  if (s.state === 'needs_input' || s.state === 'failed' || s.state === 'unknown') return 'attention';
  if (s.state === 'review') return 'review';
  if (s.state === 'working') return 'working';
  return 'rest';
}

// A session that leaves the queue for "working" and comes straight back (one
// request answered, the next one already open) should not jump around: the
// move away is shown only once it has held for a moment.
const HOLD_MS = 400;
const placed = new Map(); // key -> { col, leaving }
function column(s) {
  const raw = rawColumn(s);
  const p = placed.get(s.key);
  const settledAway = !p || p.col === raw || raw !== 'working' || (p.col !== 'attention' && p.col !== 'review');
  if (settledAway) {
    placed.set(s.key, { col: raw, leaving: 0 });
    return raw;
  }
  const t = performance.now();
  if (!p.leaving) {
    p.leaving = t;
    setTimeout(render, HOLD_MS + 20);
  }
  if (t - p.leaving < HOLD_MS) return p.col;
  placed.set(s.key, { col: raw, leaving: 0 });
  return raw;
}

function describe(s) {
  if (s.snoozed) {
    const at = new Date(s.snoozed_until - skew).toLocaleString([], { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    return { ...describeState(s), tone: 'rest', what: t('Snoozed until {at}', { at }) };
  }
  return describeState(s);
}

// The state vocabulary: one colour per tone, the same in the Workbench, the
// Board and the Office, explained by the legend in the footer. People learn
// these colours, so their meanings stay fixed; the README promises as much.
const TONES = [
  ['urgent', t('Needs you'), t('Waiting on your answer, stopped on an error, or lost (its process is gone).')],
  ['unsure', t('Not confirmed'), t('Shown as working, but its hooks have been silent for a few minutes: it may be on a long command, or waiting for you somewhere the hooks did not report. Look in its own terminal.')],
  ['review', t('To review'), t('The agent says it is done and you have not accepted it yet.')],
  ['working', t('Working'), t('Its hooks confirm it is working. Nothing for you to do.')],
  ['rest', t('Idle / ended'), t('Waiting for your next job, snoozed, or already exited.')],
];
function legend() {
  return TONES.map(([tone, name, meaning]) => el('span', { className: 'key', dataset: { tone }, title: meaning }, el('i', { className: 'swatch' }), name));
}

// Why the board is not sure about a session its hooks went silent on.
function doubtText(s) {
  const d = s.doubt || {};
  const why = d.hint === 'tool'
    ? (d.tool ? t('{tool} has had no result for {age}: a long command, or a prompt the hooks did not report.', { tool: d.tool, age: age(d.since || d.heard) })
      : t('A tool call has had no result for {age}: a long command, or a prompt the hooks did not report.', { age: age(d.since || d.heard) }))
    : d.hint === 'ended' ? t('Its transcript shows the turn finished, but the end-of-turn hook never arrived.')
      : d.hint === 'writing' ? t('Its transcript is still being written, but no hook has reached the board for {age}.', { age: age(d.heard) })
        : t('No hook has reached the board for {age}.', { age: age(d.heard) });
  return d.alive ? `${why} ${t('Its process is still running.')}` : why;
}

function describeState(s) {
  switch (s.state) {
    case 'unobserved':
      return { tone: 'unsure', what: t('Saved Codex thread · live state unknown'), detail: null, verb: '' };
    case 'needs_input':
      if (s.waiting?.kind === 'pr') {
        return { tone: 'urgent', what: prWhat(s.waiting.detail), detail: s.pr ? `PR #${s.pr.number}　${s.pr.title || ''}` : null, verb: '{age}' };
      }
      if (s.waiting?.kind === 'rebase') {
        return { tone: 'review', what: t('{base} moved on; its branch now conflicts', { base: s.base_branch || t('the default branch') }), detail: (s.base_conflicts || []).join(', '), verb: '{age}' };
      }
      if (s.runtime === 'cloud' && !s.hooked) return { tone: 'urgent', what: t('Waiting on you in claude.ai'), detail: s.waiting?.detail || s.activity, verb: 'waiting {age}' };
      return s.waiting?.kind === 'permission'
        ? { tone: 'urgent', what: s.waiting.tool ? t('Needs permission: {tool}', { tool: s.waiting.tool }) : t('Needs permission'), detail: s.waiting.clipped ? `${s.waiting.detail}\n…\n${s.waiting.tail}` : s.waiting.detail, code: true, verb: 'waiting {age}' }
        : { tone: 'urgent', what: t('Asking you'), detail: s.waiting?.detail, verb: 'waiting {age}' };
    case 'failed':
      return { tone: 'urgent', what: s.rate_limited ? t('Stopped: rate limited or out of quota') : t('Stopped on an error'), detail: s.error, verb: 'stopped {age}' };
    case 'unknown':
      return { tone: 'urgent', what: t('Lost: its process is gone'), detail: s.error, verb: '{age}' };
    case 'review':
      return { tone: 'review', what: s.exited ? t('Finished and exited, awaiting review') : t('Finished, awaiting review'), detail: s.last_message, verb: 'waiting {age}' };
    case 'working':
      if (s.runtime === 'cloud' && !s.hooked && !s.listed) return { tone: 'working', what: t('Committed recently'), detail: s.last_message, verb: '{age}' };
      if (s.trust === 'unconfirmed') return { tone: 'unsure', what: t('May be waiting for you — not confirmed by hooks'), detail: doubtText(s), verb: '{age}' };
      if (s.activity && !s.current_tool) return { tone: 'working', what: t('Working'), detail: s.activity, verb: '{age}' };
      if (s.background) return { tone: 'working', what: t('Waiting on its own background task ({task})', { task: s.background }), detail: s.last_message, verb: '{age}' };
      return {
        tone: 'working',
        what: s.current_tool ? t('Using {tool}', { tool: s.current_tool.tool }) : t('Thinking'),
        detail: s.current_tool?.detail || s.last_prompt,
        code: !!s.current_tool?.detail,
        verb: '{age}',
      };
    case 'ended':
      if (s.activity === 'gone') return { tone: 'rest', what: t('Its branch was deleted without being merged'), detail: s.last_message, verb: '' };
      return { tone: 'rest', what: s.settled === 'merged' ? t('Merged, counted as accepted') : s.imported ? t('Past session (imported)') : t('Ended'), detail: s.last_message, verb: '' };
    default:
      if (s.activity === 'quiet' && !s.hooked && !s.listed && s.settled !== 'merged') {
        return { tone: 'rest', what: t('No commits lately: finished, waiting for you, or on a long task'), detail: s.last_message, verb: '{age}' };
      }
      return { tone: 'rest', what: s.settled === 'merged' ? t('Merged, counted as accepted') : t('Idle, waiting for work'), detail: s.last_message, verb: '{age}' };
  }
}

// Which Codex client a thread was started from, as its local server reports it.
const CLIENT = { vscode: 'IDE', appServer: 'desktop app', exec: 'headless' };
const where = (s) => [s.client && CLIENT[s.client] ? t(CLIENT[s.client]) : null, s.host, s.repo || (s.cwd || '').split('/').pop(), s.branch].filter(Boolean).join(' · ');
const agentName = (s) => (s.agent === 'claude' ? 'Claude' : s.agent === 'codex' ? 'Codex' : s.agent);
// Permission modes the agent reports in its hooks. Only the ones that let it act
// without asking are shown: the default needs no badge.
const MODES = {
  acceptEdits: ['Auto-accepts edits', ''],
  auto: ['Auto mode', ''],
  dontAsk: ['Does not ask', 'risky'],
  bypassPermissions: ['Approves everything itself', 'risky'],
};
const modeBadge = (s) => {
  const m = MODES[s.permission_mode];
  return m && el('span', { className: `mode ${m[1]}`, textContent: t(m[0]), title: t('Permission mode: {mode}', { mode: s.permission_mode }) });
};
const muteMark = (s) => s.muted && el('span', { className: 'muted', textContent: '🔕', title: s.muted_by === 'project' ? t('Project muted: no push or sound') : t('Muted: no push or sound') });
const prWhat = (problem) => ({
  checks: t('PR checks failing'), review: t('PR changes requested'), 'checks+review': t('PR checks failing and changes requested'),
}[problem] || t('PR needs attention'));
const prFixText = (s) => {
  const n = s.pr.number;
  switch (s.waiting.detail) {
    case 'checks': return t('PR #{n}: the checks failed. Look at why, fix it, and push.', { n });
    case 'review': return t('PR #{n}: a reviewer requested changes. Read the review comments, fix them, and push.', { n });
    case 'checks+review': return t('PR #{n}: the checks failed and a reviewer requested changes. Look at both, fix them, and push.', { n });
    default: return t('PR #{n} needs attention. Take a look, fix it, and push.', { n });
  }
};
// What "Ask it to rebase" sends: only on that click, never by itself.
const rebaseText = (s) => t('{base} has moved on and your branch now conflicts with it ({files}). Rebase onto the latest {base}, resolve the conflicts, run the tests, and push.', {
  base: s.base_branch || t('the default branch'), files: (s.base_conflicts || []).join(', ') || '?' });
const PR_STATE = { open: t('Open'), merged: t('Merged'), closed: t('Closed (not merged)') };
const PR_CHECKS = { passing: t('Checks passing'), failing: t('Checks failing'), pending: t('Checks incomplete'), blocked:t('Checks need attention') };
const PR_REVIEW = { approved: t('Approved'), changes_requested: t('Changes requested'), review_required: t('Review required') };
const prLine = (pr, tip) => [
  `PR #${pr.number}`, pr.draft && pr.state === 'open' ? t('Draft') : PR_STATE[pr.state],
  pr.state === 'open' ? PR_CHECKS[pr.checks] : null, pr.head_sha && '@' + pr.head_sha.slice(0,10), pr.state === 'open' ? PR_REVIEW[pr.review] : null,
  pr.checks === 'passing' && (!tip || tip !== pr.head_sha || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(tip)) && t('PR only · current tree unverified'),
].filter(Boolean).join(' · ');
const prTone = (pr) => (pr.state === 'merged' ? 'ok' : pr.checks === 'failing' || pr.review === 'changes_requested' ? 'bad' : '');
const usageLine = (s) => {
  const u = s.usage;
  if (!u) return null;
  return [
    u.model,
    u.context_tokens ? t('context {n}', { n: tokens(u.context_tokens) }) : null,
    u.output_tokens ? t('output {n}', { n: tokens(u.output_tokens) }) : null,
    u.cost_usd != null ? `$${u.cost_usd.toFixed(2)}` : null,
  ].filter(Boolean).join(' · ');
};

// ---------------------------------------------------------------- actions --

function say(key, text) {
  text = t(text); // the hub's fixed error messages have translations
  notice = { key, text };
  render();
  setTimeout(() => { if (notice?.text === text) { notice = null; render(); } }, 6000);
}

// After the human deals with one session, move straight to the next one that
// is waiting, so clearing the queue is one continuous pass.
function advance(fromKey) {
  const rest = snap.queue.filter((k) => k !== fromKey);
  pinned = false;
  if (rest.length) select(rest[0], false);
  else if (cardOpen) closeCard(); // phone: nothing else waiting, back to the inbox
}

async function act(s, fn, { thenNext = true } = {}) {
  try {
    await fn();
    if (thenNext) advance(s.key);
  } catch (err) {
    say(s.key, err.message);
  }
}

// One answer per request: a double click, or a key pressed while the click is
// still on its way, must not send a second decision.
const deciding = new Set();
const once = (id, fn) => {
  if (deciding.has(id)) return;
  deciding.add(id);
  return Promise.resolve().then(fn).finally(() => deciding.delete(id));
};
const decide = (s, decision, remember = false) => once(s.waiting.id,
  () => act(s, () => call(`/api/requests/${s.waiting.id}`, { decision, remember }), { thenNext: decision !== 'terminal' }));
// Multiple-choice questions are answered here with the same choices the
// agent's own terminal offers; free text stands in for "type something".
function answersFor(s) {
  const mine = picks.get(s.waiting.id) || {};
  const out = {};
  for (const q of s.waiting.questions) {
    const p = mine[q.question];
    const chosen = [...(p?.chosen || [])];
    const other = (p?.other || '').trim();
    if (other) chosen.push(other);
    if (chosen.length) out[q.question] = q.multiSelect ? chosen : chosen[chosen.length - 1];
  }
  return out;
}
const answer = (s) => {
  const answers = answersFor(s);
  if (Object.keys(answers).length < s.waiting.questions.length) return say(s.key, t('Pick or type an answer for every question.'));
  const id = s.waiting.id;
  return once(id, () => act(s, async () => {
    await call(`/api/requests/${id}`, { decision: 'answer', answers });
    picks.delete(id);
    draft('question:' + id, '');
  }));
};
// Every filing action can be taken back for a few seconds.
// It stays while the pointer or the focus is on it, and Z takes the last
// action back from the keyboard without hunting for the button.
let toastTimer = 0;
let toastUndo = null;
function toast(text, undo) {
  const box = $('#toast');
  clearTimeout(toastTimer);
  toastUndo = undo ? async () => { hideToast(); await undo().catch(() => {}); } : null;
  box.replaceChildren(text, ...(undo ? [el('button', { textContent: t('Undo'), title: t('Undo') + ' (Z)', ariaKeyShortcuts: 'Z', onclick: toastUndo })] : []));
  box.hidden = false;
  toastTimer = setTimeout(hideToast, 5000);
}
function hideToast() {
  const box = $('#toast');
  clearTimeout(toastTimer);
  if (box.contains(document.activeElement)) $('#bench').focus({ preventScroll: true });
  box.hidden = true;
  toastUndo = null;
}
{
  const box = $('#toast');
  const hold = () => clearTimeout(toastTimer);
  const resume = () => { if (!box.hidden && !box.matches(':hover') && !box.contains(document.activeElement)) toastTimer = setTimeout(hideToast, 3000); };
  box.addEventListener('pointerenter', hold);
  box.addEventListener('focusin', hold);
  box.addEventListener('pointerleave', resume);
  box.addEventListener('focusout', () => setTimeout(resume));
}
const file = (s, verb, reverse, text, body = {}) => act(s, async () => {
  const k = encodeURIComponent(s.key);
  await call(`/api/sessions/${k}/${verb}`, body);
  toast(text, () => call(`/api/sessions/${k}/${reverse}`, {}).then(() => select(s.key, true)));
});
const ack = (s) => file(s, 'ack', 'unack', s.state === 'review' ? t('Accepted.') : t('Noted.'));
const archive = (s) => file(s, 'archive', 'unarchive', t('Archived.'));
const tomorrow = () => { const d = new Date(Date.now() + skew); d.setDate(d.getDate() + 1); d.setHours(9, 0, 0, 0); return d.getTime(); };
const snooze = (s, body, label) => file(s, 'snooze', 'unsnooze', t('Snoozed until {label}. It comes back early if something new happens.', { label }), body);
// Kept unread until the human opens it again: when it stays in the drawer
// (nothing else is waiting), it must not mark itself read a moment later.
let keptUnread = null;
const markUnread = (s) => call(`/api/sessions/${encodeURIComponent(s.key)}/unseen`, {}).then(() => {
  clearTimeout(reading?.timer); reading = null; keptUnread = s.key; advance(s.key);
}).catch((e) => say(s.key, e.message));

const sending = new Map();
function dispatchStatus(d) {
  if (d.state === 'paused') return t('Paused');
  if (d.state === 'cancelled' && d.via === 'managed') return t('Stopped');
  if (d.state === 'cancelled') return t('Stopped before delivery');
  if (d.state === 'running') return t('Codex is running in the original worktree');
  if (d.state === 'exited') return t('Codex returned a result · review required');
  if (d.via === 'managed' && d.state === 'failed' && !d.reason) return t('Codex stopped with an error');
  if (d.state === 'sending') return t('Submitting…');
  if (d.state === 'failed') return t('Submission failed') + ' · ' + t(d.reason || '');
  if (d.state === 'uncertain') return t('No receipt. Check the original session before retrying.');
  if (d.state === 'received') return t('Prompt received by the agent');
  if (d.state === 'handed') return t('Returned to the agent through its hook');
  if (d.via === 'cloud') return t('Submitted to Claude Cloud. Execution not confirmed. Check the original session.');
  if (d.via === 'queue-held') return t('Queued but not running. Open the original thread in Codex or use codex resume.');
  if (d.via === 'queue') return t('Queued in Codex · awaiting confirmation');
  if (d.via === 'hook') return t('Queued for the end of this turn');
  return t('Submitted · awaiting confirmation');
}

async function send(s, instruction) {
  if (sending.has(s.key)) return;
  const key = draftKey(s);
  const note = draft(key);
  const comments = instruction ? [] : pendingOf(s.key);
  const text = instruction || (comments.length ? formatReview(comments, { note, t }) : note.trim());
  if (!text) return;
  const expected = targetOf(s);
  if (instruction) Object.assign(expected, { kind: s.waiting.kind, pr: s.prTarget, tip: s.tip, detail: s.waiting.detail });
  const previous = s.dispatch || s.outgoing;
  const sameAction = instruction && previous && (previous.kind === expected.kind && previous.pr === expected.pr &&
    previous.tip === expected.tip && previous.since === expected.since || !previous.state && previous.via === 'cloud');
  if (previous && previous.state !== 'failed' && (sameAction || previous.state === 'uncertain' || previous.text === text.slice(0,600))) {
    if (!confirm(t('This may have already been submitted. Send again?'))) return;
    expected.retry = previous.id;
  }
  sending.set(s.key, { state: 'sending', text });
  pinned = true;
  render();
  try {
    const out = await call(`/api/sessions/${encodeURIComponent(s.key)}/message`, { text, command_id: newId(), expected });
    if (!out.via) throw new Error(t('No receipt. Check the original session before retrying.'));
    if (!instruction && draft(key) === note) draft(key, '');
    if (comments.length) {
      commenting = null;
      setPending(s.key, pendingOf(s.key).filter(c => !comments.some(old => old.id === c.id)));
    }
    toast(dispatchStatus(out));
  } catch (err) {
    say(s.key, err.message);
    toast(t(err.message));
  } finally {
    sending.delete(s.key);
    paint.bench = null;
    render();
  }
}

function copy(text, button) {
  const done = () => {
    const old = button.textContent;
    button.textContent = t('Copied');
    setTimeout(() => (button.textContent = old), 1200);
  };
  // The clipboard API exists only on https or localhost; a phone reaching the
  // hub over plain http on your own network gets the older way.
  if (navigator.clipboard && isSecureContext) return navigator.clipboard.writeText(text).then(done, () => {});
  const area = el('textarea', { value: text, readOnly: true, style: 'position:fixed;opacity:0' });
  document.body.append(area);
  area.select();
  try { if (document.execCommand('copy')) done(); } catch { /* the command stays on screen to copy by hand */ }
  area.remove();
}

// ------------------------------------------------------------------ lists --
// Built for hundreds of sessions: cards are keyed and only the ones whose
// content changed are rebuilt; the groups that need nothing from you fold
// into a per-project summary; identical requests are offered as one decision.

const GROUPS = [
  ['attention', t('Needs you'), t('Permissions, questions, failures, lost sessions, PR problems. Higher means more urgent.')],
  ['review', t('To review'), t('The agent says it is done and you have not looked yet.')],
  ['working', t('Working'), t('Does not need you. Amber ones have gone silent and may be waiting for you.')],
  ['rest', t('Other sessions'), t('Waiting for your next job, or already exited.')],
];
const MANY = 12; // past this many sessions, the working group starts folded

let filter = '';
const repoOf = (s) => s.repo || (s.cwd || '').split('/').pop() || t('(unknown project)');
const matches = (s) => !filter ||
  [s.title, s.repo, s.cwd, s.host, s.agent, s.branch, s.last_prompt, s.last_message, s.waiting?.detail, s.pr?.title, s.pr && `#${s.pr.number}`]
    .filter(Boolean).join(' ').toLowerCase().includes(filter);
const visible = () => (filter ? snap.sessions.filter(matches) : snap.sessions);
const folded = (name) => {
  const saved = prefs.get(`fold:${name}`);
  if (saved) return saved === '1';
  // The list is an inbox: what needs nothing from you stays out of the way.
  return name === 'rest' || (name === 'working' && snap.sessions.length > MANY);
};

// Move/insert only what differs, so focus and scroll survive live updates.
function reconcile(container, items) {
  const old = new Map();
  for (const n of container.children) old.set(n.dataset.key, n);
  const nodes = items.map((it) => {
    const have = old.get(it.key);
    if (have && have.dataset.sig === it.sig) return have;
    const fresh = it.make();
    fresh.dataset.key = it.key;
    fresh.dataset.sig = it.sig;
    if (have && have === document.activeElement) queueMicrotask(() => fresh.focus());
    return fresh;
  });
  nodes.forEach((n, i) => { if (container.children[i] !== n) container.insertBefore(n, container.children[i] || null); });
  while (container.children.length > nodes.length) container.lastChild.remove();
}

const ageSpan = (s, d) => el('span', {
  className: 'age', dataset: { since: s.since, verb: d.verb }, textContent: ageText(d.verb, s.since),
});
function tickAges() {
  for (const n of document.querySelectorAll('.age[data-since]')) {
    const since = Number(n.dataset.since);
    n.textContent = ageText(n.dataset.verb, since);
  }
}

// A triage agent's note: advice, clearly marked as such.
const SUGGEST = { allow: t('Suggest allow'), deny: t('Suggest deny'), look: t('Needs a look'), none: '' };
const triageLine = (s) => s.triage && el('div', { className: `triage ${s.triage.suggestion}` },
  SUGGEST[s.triage.suggestion] && el('b', { textContent: SUGGEST[s.triage.suggestion] }), s.triage.summary);

// ---- tasks: several sessions that are attempts at the same thing ----
const COL_ORDER = ['attention', 'review', 'working', 'rest'];
const siblings = (s) => (s.task ? snap.sessions.filter((x) => x.task?.id === s.task.id) : [s]);

// Sessions that share a task become one entry, placed in the column of the
// member that needs the most from you.
function stack(groups) {
  const members = new Map();
  for (const name of COL_ORDER) for (const s of groups[name]) if (s.task) (members.get(s.task.id) || members.set(s.task.id, []).get(s.task.id)).push(s);
  const done = new Set();
  const out = {};
  for (const name of COL_ORDER) {
    out[name] = [];
    for (const s of groups[name]) {
      const group = s.task && members.get(s.task.id);
      if (!group || group.length < 2) { out[name].push(s); continue; }
      if (done.has(s.task.id)) continue;
      done.add(s.task.id); // first met in column order = its most urgent member's column
      out[name].push({ task: s.task.id, members: group, lead: group[0] });
    }
  }
  return out;
}

function taskCard(entry) {
  const tone = describe(entry.lead).tone;
  const agents = [...new Set(entry.members.map(agentName))].join(' + ');
  return el('div', { className: 'card task', dataset: { tone } },
    el('div', { className: 'meta' }, el('span', { className: 'tasktag', textContent: t('Task · {n} sessions', { n: entry.members.length }) }),
      el('span', { className: 'where', textContent: [agents, repoOf(entry.lead)].join(' · ') })),
    el('div', { className: 'title', textContent: entry.lead.title || t('(no task description yet)') }),
    el('div', { className: 'members' }, entry.members.map((m) => {
      const d = describe(m);
      return el('button', {
          className: 'member', type: 'button', dataset: { tone: d.tone }, ariaCurrent: String(m.key === selected), onclick: () => select(m.key, true),
        },
        m.unseen && el('span', { className: 'dot' }),
        el('span', { className: `badge ${m.agent}`, textContent: agentName(m) }),
        roleTag(m),
        el('span', { className: 'what', textContent: d.what }),
        m.triage && SUGGEST[m.triage.suggestion] && el('span', { className: `chip-s ${m.triage.suggestion}`, textContent: SUGGEST[m.triage.suggestion] }),
        ageSpan(m, d));
    })));
}

// Author or reviewer, when the board paired two sessions that way, and why.
const ROLE = { author: t('author'), reviewer: t('reviewer') };
const roleWhy = (r) => ({
  edited: t('it edited files'), opened_pr: t('it opened the pull request'), checks: t('it edited nothing and ran checks'),
  read: t('it edited nothing and read the work'), asked: t('it edited nothing and was asked to review'), pr_ref: t('it edited nothing and was asked about this pull request'),
}[r.why] || '');
const roleTag = (m) => m.task?.role && el('span', { className: `role ${m.task.role.role}`, textContent: ROLE[m.task.role.role], title: roleWhy(m.task.role) });

// On a finished session's card: was the work checked, in one glance.
function checkLine(s) {
  if (s.verifying) return el('div', { className: 'peek', textContent: t('The board is running the tests…') });
  // The board's own run outranks what was seen of the agent's, until the agent does more.
  if (s.receipt && !s.receipt.stale) return el('div', { className: VERDICT[s.receipt.verdict]?.tone === 'bad' ? 'warn' : 'peek', textContent: t('Receipt: {what}', { what: t(VERDICT[s.receipt.verdict]?.text || VERDICT.unknown.text) }) });
  const test = (s.checks || []).filter((c) => c.kind === 'test').at(-1);
  if (!test) return el('div', { className: 'peek', textContent: t('No test run seen') });
  if (test.ok === false) return el('div', { className: 'warn', textContent: t('Last test run failed') });
  if (s.last_edit_ts > test.ts) return el('div', { className: 'warn', textContent: t('Edited after the last test run') });
  if (test.ok !== true) return el('div', { className: 'warn', textContent: t('Tests ran · result not known') });
  return el('div', { className: 'peek', textContent: t('Previous test passed · current tree unverified') });
}

const cardSig = (s) => JSON.stringify([
  s.state, s.since, s.title, s.host, s.repo, s.cwd, s.branch, s.runtime, s.agent, s.subagents, s.requests.length,
  s.waiting && [s.waiting.kind, s.waiting.tool, s.waiting.detail, s.waiting.risky, s.waiting.clipped],
  s.current_tool, s.background, s.trust, s.doubt, s.pr, s.error, s.exited, s.settled, s.imported, s.rate_limited,
  s.state === 'working' ? s.last_prompt?.slice(0, 90) : s.last_message?.slice(0, 90), s.key === selected,
  s.unseen, s.snoozed && s.snoozed_until, column(s), s.triage, s.overlap, s.checks, s.receipt, s.verifying, s.last_edit_ts, s.activity, s.hooked, s.listed, s.base_conflicts?.length, s.ahead, s.behind, s.context_pct >= 85 && s.context_pct, s.task?.why, s.task?.role, multiAccount.has(s.agent) && accountName(s.account),
  // Muting and the permission mode change what the card says too.
  s.muted, s.muted_by, s.permission_mode,
]);

function card(s) {
  const d = describe(s);
  return el('button', {
      className: 'card', type: 'button', onclick: () => select(s.key, true),
      dataset: { tone: d.tone }, ariaCurrent: s.key === selected ? 'true' : 'false',
    },
    el('div', { className: 'meta' },
      el('span', { className: `badge ${s.agent}`, textContent: agentName(s) }),
      el('span', { className: 'where', textContent: where(s) }),
      accountTag(s),
      s.runtime === 'cloud' && el('span', { textContent: t('Cloud') }),
      s.subagents > 0 && el('span', { textContent: t('{n} subagents', { n: s.subagents }) }),
      modeBadge(s),
      muteMark(s),
    ),
    el('div', { className: 'title' }, s.unseen && el('span', { className: 'dot', title: t('Not seen yet') }), s.title || t('(no task description yet)')),
    el('div', { className: 'status' },
      el('span', { className: 'what', textContent: d.what + (s.requests.length > 1 ? t(' ({n} requests)', { n: s.requests.length }) : '') }),
      ageSpan(s, d),
    ),
    s.waiting?.risky && el('div', { className: 'warn', textContent: t('Risky command, confirm on its own') }),
    d.detail && el('div', { className: 'peek', textContent: d.detail.split('\n')[0] }),
    triageLine(s),
    s.overlap && el('div', { className: 'warn', textContent: t('Same file as {who}: {file}', { who: s.overlap.with[0], file: s.overlap.file }) }),
    s.base_conflicts?.length > 0 && el('div', { className: 'warn', textContent: t('Conflicts with {base}', { base: s.base_branch || t('the default branch') }) }),
    s.state === 'review' && s.runtime !== 'cloud' && checkLine(s),
    s.context_pct >= 85 && el('div', { className: 'warn', textContent: t('Context {n}% full: it will compact soon and may lose early details', { n: s.context_pct }) }),
    s.pr && el('div', { className: `pr ${prTone(s.pr)}`, textContent: prLine(s.pr, s.tip) }),
  );
}

// The same permission request open in several sessions: one decision for all.
// Drastic-looking commands are never batched.
function batches(sessions) {
  const groups = new Map();
  for (const s of sessions) {
    const w = s.waiting;
    // A command over several lines (a heredoc) is never batched: the card has room
    // for one line, and Allow all would approve the lines it does not show.
    if (s.state !== 'needs_input' || w?.kind !== 'permission' || !w.decidable || w.risky || w.clipped || !w.tool || !w.detail || w.detail.includes('\n')) continue;
    const k = `${w.tool}\n${w.detail}`;
    (groups.get(k) || groups.set(k, []).get(k)).push(s);
  }
  const exact = [...groups.values()].filter((g) => g.length > 1);
  // What is left may still be the same kind of command with different
  // arguments ("git push origin <branch>"): offer those as one decision too.
  const taken = new Set(exact.flat().map((s) => s.key));
  const kinds = new Map();
  for (const s of sessions) {
    const w = s.waiting;
    if (taken.has(s.key) || s.state !== 'needs_input' || w?.kind !== 'permission' || !w.decidable || w.risky || w.clipped || !w.stem || w.detail?.includes('\n')) continue;
    const k = `${w.tool}\n${w.stem}`;
    (kinds.get(k) || kinds.set(k, []).get(k)).push(s);
  }
  const alike = [...kinds.values()].filter((g) => g.length > 2).map((g) => Object.assign(g, { stem: g[0].waiting.stem }));
  return [...exact, ...alike].sort((a, b) => b.length - a.length);
}

// Sessions that stopped at the usage limit are one event, not N failures.
const limited = (sessions) => sessions.filter((s) => s.state === 'failed' && s.rate_limited);
// An account whose usage window is used up: its stopped, waiting and working
// sessions are held in one group until the window resets, then shown as usual.
// `hold` is { id, until } for that group; without it, the plain merged card.
function limitCard(group, hold = null) {
  const can = hold ? [] : group.filter((s) => s.reply);
  const stopped = hold ? group.filter((s) => s.state === 'failed') : group;
  const each = (list, fn) => Promise.allSettled(list.map(fn));
  const a = hold && accountOf(hold.id);
  return el('div', { className: `card batch${hold ? ' hold' : ''}`, dataset: { tone: hold ? 'rest' : 'urgent' } },
    hold && el('div', { className: 'meta' }, el('span', { className: `badge ${a.agent}`, textContent: agentName(a) }), el('span', { className: 'where', textContent: accountName(hold.id) })),
    el('div', { className: 'status' }, el('span', { className: 'what', textContent: hold
      ? t('Usage limit reached: {n} session(s) on hold until {at}', { n: group.length, at: resetAt(hold.until) })
      : t('{n} sessions stopped at the usage limit', { n: group.length }) })),
    el('div', { className: 'meta', textContent: hold
      ? t('This account has used up a usage window, so these are folded here instead of each asking for you. They come back on their own when it resets. Nothing is sent to them.')
      : t('Nothing is wrong with the work. When the limit resets they can pick up where they stopped.') +
        (snap.quota?.five_hour?.resets_at ? t(' The 5-hour window resets {at}.', { at: resetAt(snap.quota.five_hour.resets_at) }) : '') +
        t(' Interactive Claude Code sessions continue by themselves after the reset.') }),
    hold && el('div', { className: 'members' }, group.map((m) => {
      const d = describe(m);
      return el('button', { className: 'member', type: 'button', dataset: { tone: d.tone }, ariaCurrent: String(m.key === selected), onclick: () => select(m.key, true) },
        el('span', { className: 'what', textContent: m.title || m.session_id }), el('span', { className: 'facts', textContent: d.what }));
    })),
    el('div', { className: 'actions' },
      can.length > 0 && el('button', { className: 'primary', textContent: t('Tell {n} to continue', { n: can.length }), title: t('Sends “continue” to the ones the board can reach. Use it once the limit has reset.'),
        onclick: async () => {
          // Each session as it is now, not as it was when the card was drawn:
          // its target has moved on since, and the hub refuses a stale one.
          const now = can.map((s) => byKey(s.key)).filter((s) => s?.reply);
          const out = await each(now, (s) => call(`/api/sessions/${encodeURIComponent(s.key)}/message`, { text: t('Continue where you left off.'), command_id: newId(), expected:targetOf(s) }));
          const sent = out.filter((r) => r.status === 'fulfilled').length;
          const why = out.find((r) => r.status === 'rejected')?.reason?.message;
          toast(t('Sent to {n} session(s).', { n: sent }) + (why ? ` ${t('Not sent to {n}: {why}', { n: now.length - sent, why })}` : ''));
        } }),
      stopped.length > 0 && el('button', { textContent: t('Acknowledge all ({n})', { n: stopped.length }), onclick: async () => {
        await each(stopped, (s) => call(`/api/sessions/${encodeURIComponent(s.key)}/ack`, {}));
        toast(t('Acknowledged {n}.', { n: stopped.length }), () => each(stopped, (s) => call(`/api/sessions/${encodeURIComponent(s.key)}/unack`, {})));
      } })));
}

// Accounts: which subscription account a session runs under (from its config
// directory), and that account's usage windows. Read-only: the board never
// switches accounts.
let multiAccount = new Set(); // agents with sessions under more than one account
const accountOf = (id) => (id && snap.accounts?.find((a) => a.id === id)) || null;
const accountName = (id) => accountOf(id)?.label || t('unknown account');
const accountTag = (s) => multiAccount.has(s.agent) && el('span', { className: 'account', title: t('The account this session runs under, from its config directory'), textContent: accountName(s.account) });
function noteAccounts() {
  const by = new Map();
  // Only known accounts count: a cloud session or one on another machine has none, and is not a second account.
  for (const s of snap.sessions) if (s.account) (by.get(s.agent) || by.set(s.agent, new Set()).get(s.agent)).add(s.account);
  multiAccount = new Set([...by].filter(([, ids]) => ids.size > 1).map(([agent]) => agent));
}
// Held until this time (hub clock), or null.
const heldUntil = (s) => {
  const until = accountOf(s.account)?.exhausted_until;
  return until && until - skew > Date.now() && !s.snoozed &&
    (s.state === 'working' || s.state === 'needs_input' || (s.state === 'failed' && s.rate_limited)) ? until : null;
};
// Take held sessions out of the columns: account id -> { until, members }.
let unfoldTimer = 0;
function takeHeld(groups) {
  const holds = new Map();
  for (const name of ['attention', 'working']) {
    groups[name] = groups[name].filter((s) => {
      const until = heldUntil(s);
      if (!until) return true;
      (holds.get(s.account) || holds.set(s.account, { until, members: [] }).get(s.account)).members.push(s);
      return false;
    });
  }
  // Unfold by itself once the soonest window resets.
  clearTimeout(unfoldTimer);
  if (holds.size) unfoldTimer = setTimeout(render, Math.min(2 ** 31 - 1, Math.max(1000, Math.min(...[...holds.values()].map((h) => h.until)) - skew - Date.now() + 1000)));
  return holds;
}

// Like `once` for one request: a double click on Allow all sends one batch,
// and its "Handled 0." does not replace the toast that holds the rule's Undo.
const decideBatch = (group, decision, remember = false) =>
  group.some((s) => deciding.has(s.waiting.id)) ? undefined
    : once(group.map((s) => s.waiting.id).join(' '), () => {
      const ids = group.map((s) => s.waiting.id);
      for (const id of ids) deciding.add(id);
      return sendBatch(group, decision, remember).finally(() => { for (const id of ids) deciding.delete(id); });
    });
async function sendBatch(group, decision, remember) {
  try {
    const out = await call('/api/requests/batch', { ids: group.map((s) => s.waiting.id), decision, remember });
    pinned = false;
    toast(out.rule ? (out.rule.mode === 'prefix'
      ? t('Handled {n}. “{cmd} …” commands are now allowed automatically.', { n: out.decided, cmd: out.rule.detail })
      : t('Handled {n}. This command is now allowed automatically.', { n: out.decided })) : t('Handled {n}.', { n: out.decided }),
      out.rule && (() => fetch(api('/api/rules'), { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify(out.rule) })));
  } catch (err) {
    say(selected, err.message);
  }
}

function batchCard(group) {
  const w = group[0].waiting;
  const repos = [...new Set(group.map(repoOf))];
  if (group.stem) {
    const rule = { tool: w.tool, detail: group.stem, mode: 'prefix' };
    const cmds = [...new Set(group.map((s) => s.waiting.detail.split('\n')[0]))];
    return el('div', { className: 'card batch', dataset: { tone: 'urgent' } },
      el('div', { className: 'status' }, el('span', { className: 'what', textContent: t('{n} sessions are asking for the same kind of command: {tool}', { n: group.length, tool: w.tool }) })),
      el('div', { className: 'peek code', textContent: `${group.stem} …` }),
      el('ul', { className: 'cmds' }, cmds.slice(0, 4).map((c) => el('li', { textContent: c })), cmds.length > 4 && el('li', { textContent: t('…and {n} more', { n: cmds.length - 4 }) })),
      el('div', { className: 'actions' },
        el('button', { className: 'primary', textContent: t('Allow all ({n})', { n: group.length }), onclick: () => decideBatch(group, 'allow') }),
        el('button', { textContent: t('Allow all, and auto-allow this kind from now on'), title: t('From now on “{stem} ” with any arguments is allowed automatically; commands with ; | && or risky forms still ask. Undo in “Auto rules”.', { stem: group.stem }), onclick: () => decideBatch(group, 'allow', rule) }),
        el('button', { className: 'danger', textContent: t('Deny all'), onclick: () => decideBatch(group, 'deny') }),
      ));
  }
  return el('div', { className: 'card batch', dataset: { tone: 'urgent' } },
    el('div', { className: 'status' }, el('span', { className: 'what', textContent: t('{n} sessions are asking for the same thing: {tool}', { n: group.length, tool: w.tool }) })),
    el('div', { className: 'peek code', textContent: w.detail.split('\n')[0] }),
    el('div', { className: 'meta', textContent: repos.length > 4 ? t('{list} and others ({n} projects)', { list: repos.slice(0, 4).join(t(', ')), n: repos.length }) : repos.join(t(', ')) }),
    el('div', { className: 'actions' },
      el('button', { className: 'primary', textContent: t('Allow all ({n})', { n: group.length }), onclick: () => decideBatch(group, 'allow') }),
      el('button', { textContent: t('Allow all, and auto-allow from now on'), title: t('Applies to this exact command only. Undo in “Auto rules”.'), onclick: () => decideBatch(group, 'allow', true) }),
      el('button', { className: 'danger', textContent: t('Deny all'), onclick: () => decideBatch(group, 'deny') }),
    ));
}

function grouped() {
  const rank = new Map(snap.queue.map((k, i) => [k, i]));
  const groups = { attention: [], review: [], working: [], rest: [] };
  for (const s of visible()) groups[column(s)].push(s);
  groups.attention.sort((a, b) => (rank.get(a.key) ?? 1e9) - (rank.get(b.key) ?? 1e9));
  groups.review.sort((a, b) => a.since - b.since);
  groups.working.sort((a, b) => Number(b.quiet) - Number(a.quiet) || a.since - b.since);
  groups.rest.sort((a, b) => b.last_event_ts - a.last_event_ts);
  return groups;
}

const rollup = (list) => {
  const by = new Map();
  for (const s of list) by.set(repoOf(s), (by.get(repoOf(s)) || 0) + 1);
  const top = [...by].sort((a, b) => b[1] - a[1]);
  return top.slice(0, 8).map(([r, n]) => `${r} ${n}`).join(' · ') + (top.length > 8 ? t(' · {n} more projects', { n: top.length - 8 }) : '');
};

function renderLists(groups) {
  const holds = takeHeld(groups);
  const shown = stack(groups);
  const lists = $('#lists');
  if (!lists.children.length) {
    lists.replaceChildren(...GROUPS.map(([name, label, hint]) =>
      el('div', { className: 'group', dataset: { col: name } },
        el('h2', {}, el('button', {
          className: 'fold', type: 'button', onclick: () => { prefs.set(`fold:${name}`, folded(name) ? '0' : '1'); render(); },
        }, el('span', { className: 'caret' }), label, el('span', { className: 'count' }))),
        el('p', { className: 'hint', textContent: hint }),
        el('p', { className: 'rollup' }),
        el('div', { className: 'cards' }))));
  }
  for (const [name] of GROUPS) {
    const sec = $(`.group[data-col="${name}"]`, lists);
    const list = shown[name];
    const fold = folded(name) && list.length > 0;
    sec.dataset.folded = String(fold);
    $('.count', sec).textContent = list.length || '';
    $('.fold', sec).setAttribute('aria-expanded', String(!fold));
    $('.rollup', sec).textContent = fold ? rollup(groups[name]) : '';
    const items = fold ? [] : list.map((e) => (e.task
      ? { key: e.task, sig: e.members.map(cardSig).join('|'), make: () => taskCard(e) }
      : { key: e.key, sig: cardSig(e), make: () => card(e) }));
    if (name === 'attention' && !fold) {
      items.unshift(...batches(groups.attention).map((g) => ({
        key: `batch:${g[0].waiting.tool}:${g.stem ? `kind:${g.stem}` : g[0].waiting.detail}`, sig: g.map((s) => s.waiting.id).join(','), make: () => batchCard(g),
      })));
    }
    if (name === 'attention' && !fold && limited(groups.attention).length > 1) {
      const g = limited(groups.attention);
      items.unshift({ key: 'limit', sig: g.map((s) => `${s.key}${s.reply}`).join(','), make: () => limitCard(g) });
    }
    if (name === 'attention' && !fold) {
      for (const [id, h] of holds) {
        items.push({ key: `hold:${id}`, sig: JSON.stringify([h.until, accountName(id), selected, h.members.map((s) => [s.key, s.state, describe(s).what, s.title])]), make: () => limitCard(h.members, { id, until: h.until }) });
      }
    }
    if (!items.length && !fold) {
      items.push({ key: 'empty', sig: `${name}:${filter}`, make: () => el('div', {
        className: 'empty', textContent: filter ? t('No matching sessions.') : name === 'attention' ? t('Nobody is waiting for you.') : '—' }) });
    }
    reconcile($('.cards', sec), items);
  }
}

// ----------------------------------------------------------------- office --
// The same snapshot drawn as a room. Positions follow state only:
//   at its own desk        -> working / idle (nothing for you to do)
//   queued at your desk    -> needs you; the queue order is the attention order
//   paper in your in-tray  -> finished, waiting for review
// Desks are grouped into one room per project. Past a couple of dozen
// sessions the desks shrink to a compact grid: you read the rooms' totals and
// the queue, not a hundred nameplates.

const SPRITE = `<svg viewBox="0 0 22 26" aria-hidden="true">
  <rect x="10" y="0" width="2" height="3" fill="#8a8f96"/><rect x="9" y="0" width="4" height="1" fill="#8a8f96"/>
  <rect x="5" y="3" width="12" height="9" fill="#d5d8dc"/><rect x="6" y="5" width="10" height="4" fill="#2b2f36"/>
  <rect class="eye" x="8" y="6" width="2" height="2"/><rect class="eye" x="12" y="6" width="2" height="2"/>
  <rect class="body" x="5" y="13" width="12" height="8"/>
  <rect class="body arm-l" x="2" y="14" width="2" height="6"/><rect class="body arm-r" x="18" y="14" width="2" height="6"/>
  <rect class="leg-l" x="6" y="21" width="4" height="5" fill="#4a4e55"/><rect class="leg-r" x="12" y="21" width="4" height="5" fill="#4a4e55"/>
</svg>`;
const DESK = `<svg viewBox="0 0 60 32" aria-hidden="true">
  <g class="smoke" fill="#8a8f96"><rect x="27" y="0" width="3" height="3"/><rect x="31" y="3" width="2" height="2"/></g>
  <rect x="20" y="6" width="20" height="13" fill="#5b6068"/><rect class="screen" x="22" y="8" width="16" height="9"/>
  <rect x="28" y="19" width="4" height="3" fill="#5b6068"/>
  <rect x="2" y="22" width="56" height="5" fill="#b08a5e"/><rect x="5" y="27" width="4" height="5" fill="#8a6a45"/><rect x="51" y="27" width="4" height="5" fill="#8a6a45"/>
</svg>`;
const MY_DESK = `<svg width="150" height="70" viewBox="0 0 75 35" aria-hidden="true">
  <rect x="0" y="14" width="75" height="7" fill="#8a6a45"/><rect x="4" y="21" width="5" height="14" fill="#6d5236"/><rect x="66" y="21" width="5" height="14" fill="#6d5236"/>
  <rect x="48" y="6" width="22" height="8" fill="none" stroke="#5b6068" stroke-width="2"/>
</svg>`;

const ROOMY = { w: 150, h: 128, seat: { x: 4, y: 2 } };
const COMPACT = { w: 62, h: 52, seat: { x: 0, y: 4 } };
const COMPACT_OVER = 16; // more sessions than this: compact desks
const ROOM = { head: 26, pad: 8, gap: 12 };
const LOBBY = 150; // height of the strip in front of your desk
const QUEUE = { w: 84, h: 114 }; // one standing place in the queue
const QUEUE_ROWS = 2; // the queue never takes more rows than this
const agentNodes = new Map();

const bubbleFor = (s) => {
  if (s.state === 'needs_input' && s.waiting?.kind === 'rebase') return null; // low priority: no speech bubble
  if (s.state === 'needs_input') return s.waiting?.kind === 'permission' ? t('Needs permission') : s.waiting?.kind === 'pr' ? prWhat(s.waiting.detail) : t('Asking you');
  if (s.state === 'failed') return s.rate_limited ? t('Rate limited') : t('Stopped on an error');
  if (s.state === 'unknown') return t('Lost');
  return null;
};

function renderOffice() {
  const office = $('#office');
  const floor = $('.floor', office);
  const present = visible().filter((s) => s.state !== 'ended');
  const width = Math.max(320, office.clientWidth - 38);
  const compact = present.length > COMPACT_OVER;
  const cell = compact ? COMPACT : ROOMY;
  floor.classList.toggle('compact', compact);

  // Rooms: one per project, biggest first, packed left to right.
  const byRepo = new Map();
  for (const s of present) (byRepo.get(repoOf(s)) || byRepo.set(repoOf(s), []).get(repoOf(s))).push(s);
  const rooms = [...byRepo].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
  const maxCols = Math.max(2, Math.floor((width - 16 - 2 * ROOM.pad) / cell.w));
  const seat = new Map();
  const desks = [];
  const roomBoxes = [];
  let x = 12;
  let y = 12;
  let rowH = 0;
  for (const [repo, list] of rooms) {
    list.sort((a, b) => a.created_ts - b.created_ts);
    const cols = Math.min(maxCols, Math.max(compact ? 3 : 1, Math.ceil(Math.sqrt(list.length * (compact ? 2.2 : 1.6)))));
    const rows = Math.ceil(list.length / cols);
    const w = cols * cell.w + 2 * ROOM.pad;
    const h = ROOM.head + rows * cell.h + ROOM.pad;
    if (x > 12 && x + w > width) { x = 12; y += rowH + ROOM.gap; rowH = 0; }
    const n = (col) => list.filter((s) => column(s) === col).length;
    roomBoxes.push({ repo, x, y, w, h, wait: n('attention'), review: n('review'), work: n('working'), total: list.length });
    list.forEach((s, i) => {
      const dx = x + ROOM.pad + (i % cols) * cell.w;
      const dy = y + ROOM.head + Math.floor(i / cols) * cell.h;
      seat.set(s.key, { x: dx + cell.seat.x, y: dy + cell.seat.y });
      desks.push({ s, x: dx, y: dy });
    });
    x += w + ROOM.gap;
    rowH = Math.max(rowH, h);
  }
  const lobbyTop = y + rowH + 14;

  // The queue stands beside your desk, wraps when the room is narrow (on a
  // phone it forms up above the desk), and is capped: beyond the cap, agents
  // wait at their desks with a flag and the queue ends in "+N".
  const queue = snap.queue.map(byKey).filter((s) => s && column(s) === 'attention' && matches(s));
  const narrow = width < 560;
  const queueX = narrow ? 34 : 300;
  const perRow = Math.max(1, Math.floor((width - queueX - 8) / QUEUE.w));
  const cap = perRow * QUEUE_ROWS - (queue.length > perRow * QUEUE_ROWS ? 1 : 0);
  const queued = new Map(queue.slice(0, cap).map((s, i) => [s.key, i]));
  const overflow = queue.length - queued.size;
  const queueRows = Math.max(1, Math.ceil((queued.size + (overflow ? 1 : 0)) / perRow));
  const lobby = LOBBY + (queueRows - 1) * QUEUE.h + (narrow && queue.length ? QUEUE.h + 30 : 0);
  // Your desk and the queue go at the top: with a hundred desks below, the one
  // part of the room that needs you must not be a scroll away.
  for (const r of roomBoxes) r.y += lobby;
  for (const d of desks) d.y += lobby;
  for (const p of seat.values()) p.y += lobby;
  const height = Math.max(lobbyTop + lobby, office.clientHeight - 60);
  floor.style.height = `${height}px`;
  const myY = lobby - 92;
  const queueSlot = (q) => ({
    x: queueX + (q % perRow) * QUEUE.w,
    y: myY - 2 - (narrow ? QUEUE.h : 0) - (queueRows - 1 - Math.floor(q / perRow)) * QUEUE.h,
  });
  const waitingAtDesk = new Set(queue.slice(cap).map((s) => s.key));

  // Static scenery: rooms, the lobby, labels.
  const more = overflow ? queueSlot(queued.size) : null;
  $('.scene', floor).replaceChildren(...[
    el('div', { className: 'zone', style: `top:0;height:${lobby}px` }),
    el('div', { className: 'zone-label', style: 'left:14px;top:6px', textContent: t('At your desk: queued for you') }),
    ...roomBoxes.map((r) => el('div', { className: 'room', style: `left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px` },
      el('div', { className: 'room-label' },
        el('b', { textContent: r.repo }),
        r.wait > 0 && el('span', { className: 'n wait', textContent: t('{n} waiting', { n: r.wait }) }),
        r.review > 0 && el('span', { className: 'n review', textContent: t('{n} to review', { n: r.review }) }),
        el('span', { className: 'n', textContent: t('{n}/{total} working', { n: r.work, total: r.total }) })))),
    more && el('button', {
      className: 'queue-more', type: 'button', style: `left:${more.x}px;top:${more.y + 6}px`,
      textContent: `+${overflow}`, title: t('{n} more are waiting for you, holding up signs at their desks', { n: overflow }), onclick: () => setView('inbox'),
    }),
    !present.length && el('div', { className: 'empty-office', textContent: filter ? t('No matching sessions.') : t('Nobody is in the office yet. Start any Claude Code or Codex session and it will walk in by itself.') }),
  ].filter(Boolean));

  // Desks, keyed so that only changed ones are rebuilt.
  reconcile($('.desks', floor), desks.map(({ s, x: dx, y: dy }) => {
    const d = describe(s);
    const flag = waitingAtDesk.has(s.key) ? ['wait', '!'] : s.state === 'review' ? ['done', compact ? '✓' : t('To review')]
      : s.trust === 'unconfirmed' ? ['unsure', compact ? '?' : t('Not confirmed')] : !compact && s.subagents > 0 ? ['', t('+{n} helpers', { n: s.subagents })] : null;
    return {
      key: s.key,
      sig: JSON.stringify([dx, dy, compact, s.state, queued.has(s.key), flag, s.title, s.agent, s.repo, s.runtime, d.what]),
      make: () => {
        const node = el('button', {
            className: 'desk', type: 'button', style: `left:${dx}px;top:${dy}px`, title: t('{a}: {b}', { a: s.title || s.session_id, b: d.what }),
            dataset: { state: s.state, tone: d.tone, away: String(queued.has(s.key)) }, onclick: () => select(s.key, true),
          },
          flag && el('span', { className: `flag ${flag[0]}`, textContent: flag[1] }));
        node.insertAdjacentHTML('beforeend', DESK);
        if (!compact) {
          node.append(el('span', { className: 'plate' }, s.title || t('(no task yet)'),
            el('small', { textContent: [s.runtime === 'cloud' ? t('Cloud') : null, agentName(s)].filter(Boolean).join(' · ') })));
        }
        return node;
      },
    };
  }));

  // Your desk, with the in-tray of finished work.
  const reviews = present.filter((s) => s.state === 'review').sort((a, b) => a.since - b.since);
  const you = $('.you', floor);
  you.style.cssText = `left:18px;top:${myY}px`;
  you.innerHTML = MY_DESK;
  you.append(...[
    el('div', { className: 'plate', textContent: t('You') }),
    el('div', { className: 'tray', style: 'left:96px;bottom:54px' },
      reviews.slice(0, 5).map((s) => el('button', {
        className: 'paper', type: 'button', title: t('To review: {title}', { title: s.title || s.session_id }),
        ariaLabel: t('To review: {title}', { title: s.title || s.session_id }), ariaCurrent: String(s.key === selected), onclick: () => select(s.key, true),
      })),
      reviews.length > 5 && el('span', { className: 'paper more', textContent: `+${reviews.length - 5}` })),
    reviews.length > 0 && el('div', { className: 'tray-label', style: 'left:96px;bottom:86px', textContent: t('To review {n}', { n: reviews.length }) }),
  ].filter(Boolean));

  // Agents: kept across renders so moving between desk and queue animates.
  const layer = $('.agents', floor);
  const alive = new Set(present.map((s) => s.key));
  for (const [key, node] of agentNodes) {
    if (!alive.has(key)) { node.remove(); agentNodes.delete(key); }
  }
  for (const s of present) {
    const d = describe(s);
    const q = queued.get(s.key);
    const pos = q === undefined ? seat.get(s.key) : queueSlot(q);
    let node = agentNodes.get(s.key);
    const target = `translate(${Math.round(pos.x)}px, ${Math.round(pos.y)}px)`;
    if (!node) {
      node = el('button', { className: 'agent', type: 'button', onclick: () => select(s.key, true) });
      node.innerHTML = `<span class="ring"></span>${SPRITE}`;
      node.append(el('span', { className: 'bubble' }), el('span', { className: 'tag' }));
      node.addEventListener('transitionend', () => node.classList.remove('walking'));
      node.style.transform = `translate(${width + 20}px, ${Math.round(pos.y)}px)`; // walks in from the door
      layer.append(node);
      agentNodes.set(s.key, node);
      node.getBoundingClientRect(); // commit the start position before moving
    }
    if (node.style.transform !== target) {
      node.classList.add('walking');
      node.style.transform = target;
    }
    const sig = [s.agent, d.tone, s.state, q !== undefined, compact && q === undefined, s.key === selected, s.title, d.what, bubbleFor(s), s.since].join('|');
    if (node.dataset.sig === sig) continue;
    Object.assign(node.dataset, { sig, agent: s.agent, tone: d.tone, state: s.state, queued: String(q !== undefined), small: String(compact && q === undefined) });
    node.setAttribute('aria-current', String(s.key === selected));
    node.setAttribute('aria-label', t('{agent}: {title}, {what}', { agent: agentName(s), title: s.title || s.session_id, what: d.what }));
    node.title = t('{a}: {b}', { a: s.title || s.session_id, b: d.what });
    const label = q === undefined ? null : bubbleFor(s);
    $('.bubble', node).replaceChildren(...(label ? [label, el('small', { className: 'age', dataset: { since: s.since, verb: 'waited {age}' }, textContent: ageText('waited {age}', s.since) })] : []));
    $('.tag', node).textContent = s.title || s.session_id;
  }
}

// -------------------------------------------------------------- workbench --

// ---- review: evidence first, then the changes file by file ----
const CHECK_NAME = { test: 'tests', types: 'type check', lint: 'lint', build: 'build' };
function evidence(s) {
  const tests = s.checks?.filter((c) => c.kind === 'test') || [];
  const lastTest = tests.at(-1);
  return el('div', { className: 'evidence' },
    (s.checks || []).map((c) => el('span', { className: `check ${c.ok === false ? 'bad' : 'none'}`, title: c.ok === null ? `${c.cmd}\n${t('The command could end this way whether or not the check passed, or the agent did not report the result.')}` : c.cmd },
      [t(CHECK_NAME[c.kind]), c.ok === null ? t('Result not known') : c.ok ? t('Previously passed') : t('Previously failed'), t('{age} ago', { age: age(c.ts) }),
        s.last_edit_ts > c.ts ? t('Stale') : t('Current tree unverified')].join(' · '))),
    !lastTest && el('span', { className: 'check none', textContent: t('No test run seen in this session') }),
    lastTest && s.last_edit_ts > lastTest.ts && el('span', { className: 'check bad', textContent: t('Edited again after the last test run') }));
}

// The board's own run of the tests: what it proves, and the form to ask for one.
function receiptBlock(s, view) {
  if (!view?.available) return null;
  const at = `/api/sessions/${encodeURIComponent(s.key)}/receipt`;
  const id = 'receipt:' + s.key;
  const send = (body) => call(at, body).catch((e) => say(s.key, e.message));
  const r = view.receipt;
  const value = draft(id) || view.suggested.command;
  const dir = view.suggested.dir;
  const busy = !!s.verifying;
  const begin = () => {
    const command = ($('#receipt-command')?.value ?? value).trim();
    // The command remembered for the project becomes the next suggestion.
    send({ command, dir }).then((ok) => { if (ok) { draft(id, ''); if (notice?.key === s.key) { notice = null; render(); } } });
  };
  const lines = r ? receiptLines(r, t) : [];
  const STEP = { after: t('Testing the files as they are now…'), before: t('Testing the files as they were before…'), proof: t('Testing the old code with the new tests…') };
  const runs = r ? [[t('Now'), r.after], [t('Before'), r.before], [t('Old code, new tests'), r.proof]].filter(([, x]) => x?.output) : [];
  const old = r && (view.current === false || s.receipt?.stale);
  return el('div', { className: 'receipt', dataset: { tone: old ? 'none' : VERDICT[r?.verdict]?.tone || 'none' } },
    el('div', { className: 'actions' },
      el('b', { textContent: t('Acceptance receipt') }),
      r && el('span', { className: `check ${old ? 'none' : VERDICT[r.verdict].tone}`, textContent: t(VERDICT[r.verdict].text) }),
      r && el('span', { className: 'note', textContent: [t('{age} ago', { age: age(r.at) }), r.tree?.slice(0, 10)].filter(Boolean).join(' · ') }),
      r?.tree && el('button', { className: 'mini', textContent: t('Copy as Markdown'), onclick: (e) => copy(receiptMarkdown(r, t, { stale: old }), e.target) })),
    old && el('div', { className: 'warn', textContent: t('The files have changed since this receipt. It no longer speaks for them.') }),
    !r && !busy && el('p', { className: 'note', textContent: t('The board runs the tests itself on a clean copy, before and after the change. It does not rely on what the agent says.') }),
    r?.error && el('div', { className: 'warn', textContent: t(r.error) }),
    lines.length > 0 && el('ul', { className: 'receipt-lines' }, lines.map((l) => el('li', { dataset: { tone: l.tone } }, l.text))),
    runs.length > 0 && el('details', { dataset: { fold: 'receipt-output' } }, el('summary', { textContent: t('Test output') }),
      runs.map(([name, x]) => [el('div', { className: 'note', textContent: name }), el('pre', { className: 'diff', textContent: x.output })])),
    busy ? el('div', { className: 'actions' }, el('span', { textContent: STEP[s.verifying] }), el('button', { className: 'mini', textContent: t('Stop the tests'), onclick: () => send({ stop: true }) }))
      : el('div', { className: 'actions' },
        el('input', { id: 'receipt-command', type: 'text', value, spellcheck: false, ariaLabel: t('Test command'), placeholder: t('Test command, such as npm test'),
          oninput: (e) => { pinned = true; draft(id, e.target.value); }, onkeydown: (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); begin(); } } }),
        dir && el('span', { className: 'note', textContent: t('in {dir}', { dir }) }),
        el('button', { textContent: r ? t('Run again') : t('Make a receipt'), disabled: ['working', 'needs_input'].includes(s.state), onclick: begin,
          title: t('Runs this command on your computer with your rights, in a copy of the project. It is not a sandbox.') })),
    !busy && el('p', { className: 'note', textContent: t('Runs this command on your computer with your rights, in a copy of the project. It is not a sandbox.') }));
}

function briefBlock(s, b) {
  if (!b) return null;
  const parts = [
    b.turns && t('{n} new instruction(s) from you', { n: b.turns }),
    b.tools && t('{n} tool calls', { n: b.tools }),
    b.failed_commands && t('{n} failed command(s)', { n: b.failed_commands }),
    b.requests && t('{n} request(s) to you ({a} allowed, {d} denied, {r} by rule)', { n: b.requests, a: b.allowed, d: b.denied, r: b.by_rule }),
    b.compactions && t('context compacted {n} time(s): it may have forgotten early details', { n: b.compactions }),
  ].filter(Boolean);
  const asked = b.first_prompt && b.first_prompt !== s.last_prompt ? b.first_prompt : null;
  if (!parts.length && !asked) return null;
  return el('div', { className: 'brief' },
    asked && el('div', {}, el('b', { textContent: t('Originally asked: ') }), el('span', { className: 'prose', textContent: asked })),
    parts.length > 0 && el('div', {}, el('b', { textContent: b.since ? t('Since you last looked: ') : t('So far: ') }), parts.join(' · ')));
}

// A cloud session known through git: where its branch stands, and what it did.
function branchBlock(s, detail) {
  if (s.runtime !== 'cloud' || !s.tip) return null;
  const commits = detail.commits || [];
  const fresh = commits.filter((c) => c.ts > (openedAt.get(s.key) || 0)).length;
  return el('div', { className: 'brief' },
    el('div', {}, el('b', { textContent: t('Branch: ') }), el('code', { textContent: s.branch || '' }),
      s.ahead != null ? t(' · {a} commit(s) ahead of {base}, {b} behind', { a: s.ahead, b: s.behind, base: s.base_branch || t('the default branch') }) : ''),
    s.branch && s.branch === s.base_branch && el('div', { className: 'note', textContent: t('Its branch is the repository’s default branch, so there is nothing to compare it against.') }),
    s.base_conflicts?.length > 0 && el('div', { className: 'warn', textContent: t('Would conflict when merged into {base}: {files}', { base: s.base_branch, files: s.base_conflicts.join(', ') }) }),
    s.base_conflicts?.length === 0 && s.behind > 0 && el('div', { className: 'note', textContent: t('Merges cleanly into {base} as things stand.', { base: s.base_branch }) }),
    commits.length > 0 && el('details', { open: commits.length <= 6, dataset: { fold: 'commits' } },
      el('summary', { textContent: openedAt.get(s.key) && fresh ? t('Commits ({n}, {f} since you last looked)', { n: commits.length, f: fresh }) : t('Commits ({n})', { n: commits.length }) }),
      el('ul', { className: 'timeline' }, commits.map((c) => el('li', {}, el('time', { textContent: t('{age} ago', { age: age(c.ts) }) }), el('span', { textContent: c.subject }))))));
}

function conflictBlock(s, conflicts, coverage) {
  return el('div', {},
    coverage && (coverage.unknown.length || coverage.skipped.length) > 0 && el('div', { className: 'warn' },
      t('Checked {n} branches. Unknown or unchecked: {branches}', { n: coverage.checked.length, branches: [...coverage.unknown,...coverage.skipped].join(', ') })),
    s.overlap && el('div', { className: 'warn' }, t('Also being edited by {n} other live session(s) ({who}): {file}{more}', {
      n: s.overlap.sessions, who: s.overlap.with.join(', '), file: s.overlap.file, more: s.overlap.files > 1 ? t(' and {n} more file(s)', { n: s.overlap.files - 1 }) : '' })),
    (conflicts || []).map((c) => el('div', { className: 'warn' },
      t('Would conflict when merged with branch {branch} ({who}): {files}', { branch: c.branch, who: c.with.join(', '), files: c.files.join(', ') || '?' }))));
}

function reviewPanel(s, diff, scope) {
  if (!diff?.available) return null;
  const mark = (f, on) => call(`/api/sessions/${encodeURIComponent(s.key)}/viewed`, { path: f.path, hash: on ? f.hash : null })
    .then(() => {
      // Shown at once, not after the diff is fetched again: until then the old
      // diff would draw the box unticked and the file open.
      f.viewed = on; f.changed_since_viewed = false;
      reviewTick += 1; render();
    }).catch((e) => say(s.key, e.message));
  const files = diff.files || [];
  const done = files.filter((f) => f.viewed).length;
  // Split the unified diff into one block per file.
  const blocks = new Map();
  for (const part of (diff.diff || '').split(/^(?=diff --git )/m)) {
    const path = diffPath(part);
    if (path != null) blocks.set(path, part);
  }
  const SCOPES = [
    ['turn', t('Latest turn'), t('What changed in the working tree during its latest turn, from the moment the prompt was submitted. Other sessions in the same folder show up too.')],
    ['since', t('Since it started'), t('Everything that changed in the working tree since this session began, shell commands included. Other sessions in the same folder show up too.')],
    ['session', t('Its own edits'), t('Only files this session’s edit tools touched. Misses what it changed through shell commands.')],
    ['all', t('Whole workspace'), t('Everything uncommitted, whoever changed it.')],
  ];
  return el('div', { className: 'review' },
    el('h3', { textContent: t('Review') }),
    // Test runs are only visible for sessions whose own hooks report them.
    (s.runtime !== 'cloud' || s.hooked) && evidence(s),
    receiptBlock(s, extra.get(s.key)?.receipt),
    diff.scope === 'branch' && el('p', { className: 'note', textContent: t('Everything on its branch since it left {base}, read from the remote.', { base: diff.base || t('the default branch') }) }),
    el('div', { className: 'actions', style: 'margin-top:8px' },
      diff.scope !== 'branch' && el('div', { className: 'seg' }, SCOPES.filter(([id]) => id !== 'turn' || diff.turn_available || scope === 'turn').map(([id, label, tip]) => el('button', {
        textContent: label, title: tip, ariaPressed: String(diff.scope === id),
        onclick: () => { scopes.set(s.key, id); render(); },
      }))),
      scope === 'since' && diff.scope !== 'since' && el('span', { className: 'note', textContent: t('No snapshot from when it started, showing the whole workspace.') }),
      scope === 'turn' && diff.scope !== 'turn' && el('span', { className: 'note', textContent: t('No snapshot from when its latest turn began, showing the whole workspace.') }),
      files.length > 0 && el('span', { className: 'note', textContent: t('{done} of {n} files reviewed', { done, n: files.length }) })),
    pendingReview(s, files),
    !files.length && el('p', { className: 'note', textContent: t('No changes.') }),
    files.map((f) => el('details', { className: 'file', open: !f.viewed && files.length <= 12, dataset: { fold: `file:${f.path}` } },
      el('summary', {},
        el('input', { type: 'checkbox', checked: f.viewed, title: t('Mark as reviewed'), onclick: (e) => { e.stopPropagation(); mark(f, e.target.checked); } }),
        el('code', { textContent: f.path }),
        f.changed_since_viewed && el('span', { className: 'check bad', textContent: t('changed since you reviewed it') }),
        el('button', { className: 'mini', textContent: t('Comment'), title: t('Comment on this file as a whole'), onclick: (e) => {
          e.preventDefault();
          openComposer({ key: s.key, path: f.path, side: null, line: null, quote: null });
        } })),
      fileComments(s, f.path),
      blocks.has(f.path) ? commentableDiff(s, f.path, blocks.get(f.path)) : el('p', { className: 'note', textContent: t('(binary or too large to show)') }))),
    diff.truncated && el('p', { className: 'note', textContent: t('The diff was too long and is cut off.') }));
}

// --- inline review comments ------------------------------------------------
// Comments are drafted against lines of the diff, collected as a pending
// review, and sent as one reply. The pending review is this viewer's draft
// (like unsent reply text), kept in localStorage so it survives re-renders
// and reloads; once sent, the reply itself is in the session's event log.
const reviews = new Map(); // key -> pending comments [{ id, path, side, line, quote, body, ts }]
let commenting = null; // the comment being written: { key, path, side, line, quote, id?, body }
let reviewEpoch = 0; // bumped on every change above, so the workbench repaints
const pendingOf = (key) => reviews.get(key) || reviews.set(key, loadPending(prefs, key)).get(key);
const reviewChanged = () => { reviewEpoch += 1; render(); };
const setPending = (key, list) => { reviews.set(key, list); savePending(prefs, key, list); reviewChanged(); };
const newId = () => crypto.randomUUID?.() || crypto.getRandomValues(new Uint32Array(4)).join('-');
function openComposer(c) {
  commenting = { body: '', ...c };
  reviewChanged();
  setTimeout(() => $('#line-comment')?.focus(), 30);
}
const sameSpot = (c, key, path, side, line) => !!c && !c.id && c.key === key && c.path === path && c.line === line && (line == null || c.side === side);

function composer(s) {
  const c = commenting;
  const close = () => { commenting = null; reviewChanged(); };
  const save = () => {
    const body = (c.body || '').trim();
    const list = pendingOf(s.key).filter((x) => x.id !== c.id);
    if (body) list.push({ id: c.id || newId(), path: c.path, side: c.side, line: c.line, quote: c.quote, body, ts: Date.now() });
    commenting = null;
    setPending(s.key, list);
  };
  return el('span', { className: 'lc editing' },
    el('textarea', {
      id: 'line-comment', rows: 3, value: c.body || '',
      placeholder: c.line == null ? t('What should it change in this file?') : t('What should it change here?'),
      oninput: (e) => { c.body = e.target.value; },
      onkeydown: (e) => {
        if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); save(); }
        if (e.key === 'Escape') { e.preventDefault(); close(); }
      },
    }),
    el('span', { className: 'actions' },
      el('button', { className: 'primary mini', textContent: c.id ? t('Save comment') : t('Add to review'), onclick: save }),
      el('button', { className: 'mini', textContent: t('Cancel'), onclick: close }),
      el('span', { className: 'note', textContent: t('Ctrl/⌘ + Enter to add, Esc to cancel') })));
}

function commentNote(s, c, outdated) {
  if (commenting?.id === c.id) return composer(s);
  return el('span', { className: `lc${outdated ? ' outdated' : ''}` },
    outdated && el('span', { className: 'note', textContent: t('Line {line} has changed since you commented on it:', { line: c.line }) }),
    outdated && el('code', { textContent: c.quote }),
    el('span', { className: 'lc-body', textContent: c.body }),
    el('span', { className: 'actions' },
      el('button', { className: 'mini', textContent: t('Edit'), onclick: () => openComposer({ ...c, key: s.key }) }),
      el('button', { className: 'mini', textContent: t('Remove'), onclick: () => setPending(s.key, pendingOf(s.key).filter((x) => x.id !== c.id)) })));
}

function fileComments(s, path) {
  const mine = pendingOf(s.key).filter((c) => c.path === path && c.line == null);
  const adding = sameSpot(commenting, s.key, path, null, null);
  if (!mine.length && !adding) return null;
  return el('div', { className: 'file-comments' }, mine.map((c) => commentNote(s, c, false)), adding && composer(s));
}

// One file's diff with its line numbers; each number starts a comment on
// that line, and pending comments sit under the line they are about.
function commentableDiff(s, path, text) {
  const lines = numberLines(text);
  const at = new Map(); // 'side:line' -> comments
  const lost = [];
  for (const c of pendingOf(s.key)) {
    if (c.path !== path || c.line == null) continue;
    const where = reanchor(c, lines);
    if (where.outdated) { lost.push(c); continue; }
    const k = `${c.side}:${where.line}`;
    at.set(k, [...(at.get(k) || []), c]);
  }
  const cls = { add: 'add', del: 'del', hunk: 'hunk', file: 'file' };
  const pre = el('pre', { className: 'diff numbered', onkeydown: lineKeys }, lines.flatMap((l) => {
    const a = anchorOf(l);
    if (!a) return [el('span', { className: cls[l.kind] || '', textContent: l.text || ' ' })];
    const row = el('span', { className: cls[l.kind] || '' },
      el('button', {
        className: 'ln', tabIndex: -1, textContent: String(a.line), title: t('Comment on this line'),
        ariaLabel: a.side === 'old' ? t('Comment on removed line {n}', { n: a.line }) : t('Comment on line {n}', { n: a.line }),
        onclick: () => openComposer({ key: s.key, path, side: a.side, line: a.line, quote: quoteOf(l) }),
      }),
      l.text || ' ');
    const notes = (at.get(`${a.side}:${a.line}`) || []).map((c) => commentNote(s, c, false));
    return [row, ...notes, ...(sameSpot(commenting, s.key, path, a.side, a.line) ? [composer(s)] : [])];
  }), lost.map((c) => commentNote(s, c, true)));
  // One tab stop per file, not one per line: the arrow keys move between
  // line numbers once one has focus.
  const first = $('.ln', pre);
  if (first) first.tabIndex = 0;
  return pre;
}
function lineKeys(e) {
  if (!e.target.classList?.contains('ln') || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  const all = [...e.currentTarget.querySelectorAll('.ln')];
  const i = all.indexOf(e.target);
  const to = all[e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : Math.max(0, Math.min(all.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)))];
  e.preventDefault();
  if (!to || to === e.target) return;
  e.target.tabIndex = -1;
  to.tabIndex = 0;
  to.focus();
}

const spot = (c) => (c.line == null ? c.path : c.side === 'old' ? t('{path}, removed line {line}', { path: c.path, line: c.line }) : `${c.path}:${c.line}`);

// The pending review: every comment not yet sent, including ones on files
// this view of the diff does not show, and the one button that sends them.
function pendingReview(s, files) {
  const list = pendingOf(s.key);
  if (!list.length) return null;
  const shown = new Set(files.map((f) => f.path));
  const sorted = [...list].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : (a.line ?? -1) - (b.line ?? -1)));
  return el('div', { className: 'pending' },
    el('div', { className: 'actions' },
      el('b', { textContent: t('Pending review: {n} comment(s)', { n: list.length }) }),
        el('button', { className: 'primary', textContent: t('Send review'), disabled: !s.reply || sending.has(s.key), onclick: () => send(s) }),
      el('button', { textContent: t('Discard all'), onclick: () => { if (confirm(t('Discard all {n} pending comments?', { n: list.length }))) { commenting = null; setPending(s.key, []); } } })),
    el('p', { className: s.reply ? 'note' : 'warn', textContent: s.reply
      ? t('Sent as one reply that names each file and line. Anything in the reply box below goes with it.')
      : t('It cannot take a reply right now (see Reply below). Your comments stay here until it can.') }),
    el('ul', {}, sorted.map((c) => el('li', {},
      el('code', { textContent: spot(c) }),
      el('span', { textContent: ` ${c.body.length > 120 ? `${c.body.slice(0, 119)}…` : c.body}` }),
      !shown.has(c.path) && el('span', { className: 'note', textContent: t(' (not in this view of the diff)') }),
      el('button', { className: 'mini', textContent: '✕', title: t('Remove'), ariaLabel: t('Remove'), onclick: () => setPending(s.key, pendingOf(s.key).filter((x) => x.id !== c.id)) })))));
}

function diffView(diff) {
  const cls = (l) =>
    l.startsWith('diff --git') ? 'file' : l.startsWith('@@') ? 'hunk'
      : l.startsWith('+') && !l.startsWith('+++') ? 'add'
        : l.startsWith('-') && !l.startsWith('---') ? 'del' : '';
  return el('pre', { className: 'diff' }, diff.split('\n').map((l) => el('span', { className: cls(l), textContent: l || ' ' })));
}

// Its subagents one by one: which is still running and on what, and what
// the finished ones said, instead of a count alone.
function helpersPanel(s) {
  const running = s.helpers.filter((h) => !h.ended);
  const list = [...running, ...s.helpers.filter((h) => h.ended).reverse()];
  return el('details', { className: 'helpers', open: running.length > 0, dataset: { fold: 'helpers' } },
    el('summary', { textContent: running.length ? t('Subagents: {n} running', { n: running.length }) : t('Subagents ({n})', { n: s.helpers.length }) }),
    el('ul', { className: 'timeline' }, list.map((h) => el('li', { dataset: { state: h.ended ? 'done' : 'running' } },
      el('time', { textContent: h.ended ? t('finished') : t('running {age}', { age: age(h.since) }) }),
      el('span', { textContent: [h.type || t('subagent'), !h.ended && h.tool, h.ended && h.message].filter(Boolean).join(' · ') })))));
}

function replyBox(s) {
  if (!s.reply) {
    if (s.managed && s.state === 'working') return el('p', { className: 'note reply-part', textContent: t('Codex is running in the original worktree') });
    if (s.reply_blocked) return el('p', { className: 'note reply-part', textContent: t('Its terminal is stopped on the request above: anything typed there now would be taken as the answer to it. Handle the request first, then reply.') });
    if (s.runtime === 'cloud' || !s.local) return el('p', { className: 'note reply-part', textContent: t('This session is not on this machine; reply from its own interface.') });
    return el('p', { className: 'note reply-part', textContent: t('It runs in a terminal the board cannot type into (not tmux). Sessions started inside tmux can be replied to from here.') });
  }
  const area = el('textarea', {
    id: 'reply', placeholder: t('Tell it what to do next…'), value: draft(draftKey(s)),
    oninput: (e) => { pinned = true; draft(draftKey(s), e.target.value); },
    onkeydown: (e) => { if (!e.isComposing && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); send(s); } },
  });
  return el('div', { className: 'reply reply-part' }, area,
    el('div', { className: 'actions' },
      el('button', { className: 'primary', disabled: sending.has(s.key), textContent: pendingOf(s.key).length ? t('Send with {n} review comment(s)', { n: pendingOf(s.key).length }) : t('Send'), onclick: () => send(s) }),
      el('span', { className: 'note', textContent: (s.reply === 'tmux' ? t('Goes straight into its tmux window.')
        : s.reply === 'hook' ? t('It is mid-turn: this is handed to it when the turn ends, and it carries on from there.')
        : s.reply === 'cloud' ? t('Sent to the cloud session through the Claude Code CLI on this machine.')
        : s.reply === 'managed' ? t('Continue the same Codex thread in its original worktree.')
        : s.reply === 'queue' ? t('Queued for the session through Codex’s own message queue.')
          : t('Its process has exited: this resumes the same session for another round in the background.')) + t(' Ctrl/⌘ + Enter to send') }),
    ));
}

function questionForm(s) {
  const id = s.waiting.id;
  const key = 'question:' + id;
  const mine = picks.get(id) || picks.set(id, Object.create(null)).get(id);
  const save = () => draft(key, JSON.stringify(mine, (_, v) => v instanceof Set ? [...v] : v));
  if (!Object.keys(mine).length && draft(key)) {
    try {
      const saved = JSON.parse(draft(key));
      for (const q of s.waiting.questions) {
        const p = saved[q.question];
        if (Array.isArray(p?.chosen) && typeof p.other === 'string') mine[q.question] = { chosen:new Set(p.chosen), other:p.other };
      }
    } catch { draft(key, ''); }
  }
  const single = s.waiting.questions.length === 1 && !s.waiting.questions[0].multiSelect;
  return el('div', { className: 'questions' }, s.waiting.questions.map((q, i) => {
    const p = (mine[q.question] ||= { chosen: new Set(), other: '' });
    return el('fieldset', {},
      el('legend', { textContent: q.question }),
      q.multiSelect && el('div', { className: 'note', textContent: t('Multiple choice') }),
      el('div', { className: 'options' }, q.options.map((o) => el('button', {
        type: 'button', className: 'option', ariaPressed: String(p.chosen.has(o.label)),
        onclick: () => {
          if (q.multiSelect) p.chosen.has(o.label) ? p.chosen.delete(o.label) : p.chosen.add(o.label);
          else { p.chosen.clear(); p.chosen.add(o.label); p.other = ''; }
          save();
          if (single) answer(s); else { paint.bench = null; render(); }
        },
      }, el('b', { textContent: o.label }), o.description && el('span', { textContent: o.description })))),
      el('input', {
        id: `other-${id}-${i}`, type: 'text', placeholder: t('Or write your own answer…'), value: p.other,
        oninput: (e) => { p.other = e.target.value; if (!q.multiSelect && p.other) p.chosen.clear(); save(); },
        onkeydown: (e) => { if (!e.isComposing && e.key === 'Enter') { e.preventDefault(); answer(s); } },
      }),
    );
  }));
}

// Accept by task: all its sessions at once, or adopt one version and file the rest.
async function ackTask(s, adopt) {
  try {
    const out = await call(`/api/tasks/${encodeURIComponent(s.task.id)}/ack`, adopt ? { adopt } : {});
    const undo = () => Promise.all([
      ...out.archived.map((k) => call(`/api/sessions/${encodeURIComponent(k)}/unarchive`, {})),
      ...out.acked.map((k) => call(`/api/sessions/${encodeURIComponent(k)}/unack`, {})),
    ]);
    toast(adopt ? t('Adopted this version: accepted {a}, archived the other {b}.', { a: out.acked.length, b: out.archived.length }) : t('Accepted {n} sessions of this task.', { n: out.acked.length }), undo);
    advance(s.key);
  } catch (err) {
    say(s.key, err.message);
  }
}

// The versions next to each other: what each says it did, what checks it ran,
// how much it touched and what it cost.
function compareGrid(group) {
  const done = group.filter((m) => m.state === 'review' || m.state === 'idle' || m.state === 'ended');
  if (done.length < 2) return null;
  return el('details', { className: 'compare', open: done.length <= 3, dataset: { fold: 'compare' } },
    el('summary', { textContent: t('Compare the {n} finished versions', { n: done.length }) }),
    el('div', { className: 'cols' }, done.slice(0, 4).map((m) => el('div', { className: 'col', dataset: { current: String(m.key === selected) } },
      el('div', { className: 'meta' }, el('span', { className: `badge ${m.agent}`, textContent: agentName(m) }), el('span', { textContent: m.branch || '' })),
      evidence(m),
      el('div', { className: 'facts', textContent: [m.files_count ? t('{n} files changed', { n: m.files_count }) : t('no files edited'), m.usage?.cost_usd != null ? `$${m.usage.cost_usd.toFixed(2)}` : null, m.pr && prLine(m.pr)].filter(Boolean).join(' · ') }),
      el('div', { className: 'prose', textContent: m.last_message || '' }),
      el('button', { className: 'mini', textContent: t('Open'), onclick: () => select(m.key, true) })))),
    sideBySide(group[0].task.id, done.slice(0, 4)));
}

// The versions' changes file by file, next to each other. Each session's diff
// since it started is fetched only when this is opened, and long files are cut
// short here (the session's own review shows them whole).
const sbs = new Map(); // task id -> { open, sig, diffs: [diff | null] }
let compareTick = 0; // bumped when diffs arrive, to repaint the workbench
const SBS_FILES = 40;
const SBS_LINES = 160;
function fileBlocks(text) {
  const blocks = new Map();
  for (const part of (text || '').split(/^(?=diff --git )/m)) {
    const path = diffPath(part);
    if (path != null) blocks.set(path, part);
  }
  return blocks;
}
function sideBySide(taskId, done) {
  const st = sbs.get(taskId) || sbs.set(taskId, { open: false }).get(taskId);
  const sig = done.map((m) => `${m.key}:${m.last_event_ts}`).join('|');
  // Attempts in one folder cannot be told apart by "since it started": use their own edits.
  const scope = done.every((m) => m.cwd && m.cwd === done[0].cwd && m.host === done[0].host) ? 'session' : 'since';
  const load = () => {
    if (st.sig === sig) return;
    st.sig = sig;
    st.diffs = null;
    Promise.all(done.map((m) => call(`/api/sessions/${encodeURIComponent(m.key)}/diff?scope=${scope}`).catch(() => null))).then((diffs) => {
      if (st.sig !== sig) return;
      st.diffs = diffs;
      compareTick += 1;
      render();
    });
  };
  if (st.open) load();
  const body = () => {
    if (!st.diffs) return el('p', { className: 'note', textContent: t('Loading the changes…') });
    const per = done.map((m, i) => {
      const d = st.diffs[i];
      return { m, d, ok: !!d?.available, paths: new Set((d?.files || []).map((f) => f.path)), blocks: fileBlocks(d?.diff) };
    });
    const counts = new Map();
    for (const p of per) for (const f of p.paths) counts.set(f, (counts.get(f) || 0) + 1);
    // Files every version touched first, then the ones only some did.
    const files = [...counts.keys()].sort((a, b) => counts.get(b) - counts.get(a) || a.localeCompare(b));
    if (!files.length) return el('p', { className: 'note', textContent: t('None of the versions has changes to show.') });
    const cell = (p, f) => {
      if (!p.ok) return el('p', { className: 'note', textContent: t('Its changes are not available here.') });
      if (!p.paths.has(f)) return el('p', { className: 'note untouched', textContent: t('Not touched') });
      const block = p.blocks.get(f);
      if (!block) return el('p', { className: 'note', textContent: t('(binary or too large to show)') });
      const lines = block.split('\n');
      return el('div', {}, diffView(lines.slice(0, SBS_LINES).join('\n')),
        lines.length > SBS_LINES && el('p', { className: 'note', textContent: t('{n} more lines: open the session to see the whole file.', { n: lines.length - SBS_LINES }) }));
    };
    return el('div', {},
      el('div', { className: 'sbs-head', style: `--n:${per.length}` }, per.map((p) => el('div', {},
        el('span', { className: `badge ${p.m.agent}`, textContent: agentName(p.m) }), roleTag(p.m),
        el('span', { className: 'facts', textContent: p.ok ? t('{n} files changed', { n: p.paths.size }) : t('changes not available') }),
        p.d?.truncated && el('span', { className: 'note', textContent: t('cut off: too long') }),
        p.m.state === 'review' && el('button', { className: 'mini', textContent: t('Adopt this one'), title: t('Accept this session and archive the task’s other stopped sessions; ones still working are left alone'), onclick: () => ackTask(p.m, p.m.key) })))),
      files.slice(0, SBS_FILES).map((f) => {
        const only = per.filter((p) => p.paths.has(f));
        return el('details', { className: 'sbs-file', open: files.length <= 6 },
          el('summary', {}, el('code', { textContent: f }),
            only.length < per.length && el('span', { className: 'chip-s only', textContent: t('only in {who}', { who: only.map((p) => agentName(p.m)).join(', ') }) })),
          el('div', { className: 'sbs-row', style: `--n:${per.length}` }, per.map((p) => el('div', { className: 'sbs-cell' },
            el('div', { className: 'sbs-label' }, el('span', { className: `badge ${p.m.agent}`, textContent: agentName(p.m) })), cell(p, f)))));
      }),
      files.length > SBS_FILES && el('p', { className: 'note', textContent: t('{n} more files not shown: open each session to see them.', { n: files.length - SBS_FILES }) }));
  };
  return el('details', { className: 'sidebyside', open: st.open, ontoggle: (e) => { st.open = e.target.open; if (st.open) load(); } },
    el('summary', { textContent: t('Side by side, file by file') }),
    st.open && body());
}

// Put a session into another session's task by hand, when the guess missed.
function joinPicker(s) {
  const others = snap.sessions.filter((o) => o.key !== s.key && o.task?.id !== s.task?.id && repoOf(o) === repoOf(s) && o.state !== 'ended').slice(0, 30);
  if (!others.length) return null;
  return el('select', { className: 'join', ariaLabel: t('Join another session’s task'), onchange: (e) => {
    const join = e.target.value;
    if (join) call(`/api/sessions/${encodeURIComponent(s.key)}/task`, { join }).catch((err) => say(s.key, err.message));
  } }, el('option', { value: '', textContent: t('Same task as…') }), others.map((o) => el('option', { value: o.key, textContent: `${agentName(o)} · ${o.title || o.session_id}`.slice(0, 70) })));
}

function taskStrip(s) {
  const group = siblings(s);
  if (!s.task || group.length < 2) return joinPicker(s) && el('div', { className: 'taskjoin' }, joinPicker(s));
  const reviewable = group.filter((m) => ['review', 'failed', 'unknown'].includes(m.state));
  return el('div', { className: 'taskstrip' },
    el('div', { className: 'note', textContent: t('{n} sessions of one task, grouped because {why}. Click a row to switch between them, then accept by task.', {
      n: group.length, why: (s.task.why || []).map((w) => ({ prompt: t('they were given the same instruction'), branch: t('one picked up the same branch after another'), review: t('one wrote the change and another only reviewed it, on the same branch or pull request'), manual: t('you joined them'), parent: t('one session started the others') }[w])).filter(Boolean).join(t(' and ')) || t('they look like the same work') }) }),
    s.task.role && el('div', { className: 'note', textContent: t('This one is the {role}: {why}. If that is wrong, split it off.', { role: ROLE[s.task.role.role], why: roleWhy(s.task.role) }) }),
    el('div', { className: 'members' }, group.map((m) => {
      const d = describe(m);
      return el('button', { className: 'member wide', type: 'button', dataset: { tone: d.tone }, ariaCurrent: String(m.key === s.key), onclick: () => select(m.key, true) },
        el('span', { className: `badge ${m.agent}`, textContent: agentName(m) }),
        roleTag(m),
        el('span', { className: 'what', textContent: d.what }),
        el('span', { className: 'facts', textContent: [m.branch, m.files_count ? t('{n} files changed', { n: m.files_count }) : null, m.pr && prLine(m.pr), m.usage?.cost_usd != null ? `$${m.usage.cost_usd.toFixed(2)}` : null].filter(Boolean).join(' · ') }));
    })),
    compareGrid(group),
    el('div', { className: 'actions' },
      s.state === 'review' && el('button', { className: 'primary', textContent: t('Adopt this one, archive the rest'), title: t('Accept this session and archive the task’s other stopped sessions; ones still working are left alone'), onclick: () => ackTask(s, s.key) }),
      reviewable.length > 0 && el('button', { textContent: t('Accept all ({n})', { n: reviewable.length }), onclick: () => ackTask(s) }),
      joinPicker(s),
      el('button', { textContent: t('Split this session off'), title: t('It is actually a different task'), onclick: () => call(`/api/sessions/${encodeURIComponent(s.key)}/task`, { join: null }).catch((e) => say(s.key, e.message)) }),
    ));
}

function nowBlock(s, d, history) {
  const receipt = sending.get(s.key) || s.dispatch || s.outgoing;
  const busy = receipt?.state === 'sending';
  const asking = s.state === 'needs_input' && s.waiting.kind === 'question';
  const form = asking && s.waiting.decidable && s.waiting.questions?.length;
  const kids = [
    el('div', { className: 'status' },
      el('span', { className: 'what', textContent: d.what }),
      ageSpan(s, d)),
    !form && d.detail && el('div', { className: `box${d.code ? ' code' : ' prose'}`, textContent: d.detail }),
    form && questionForm(s),
    s.triage && el('div', { className: `triage big ${s.triage.suggestion}` },
      el('b', { textContent: SUGGEST[s.triage.suggestion] || t('Triage note') }), s.triage.summary,
      el('span', { className: 'note', textContent: t(' Advice from the triage agent, not a decision') })),
  ];
  const actions = el('div', { className: 'actions' });
  if (s.state === 'needs_input' && s.waiting.kind === 'pr') {
    actions.append(...[
      s.reply && s.pr && el('button', {
        className: 'primary', textContent: t('Have it fix this'), title: prFixText(s),
        disabled: busy, onclick: () => send(s, prFixText(s)),
      }),
      s.pr && safeUrl(s.pr.url) && el('button', { textContent: t('Open PR'), onclick: () => window.open(safeUrl(s.pr.url), '_blank', 'noreferrer') }),
      el('button', { textContent: t('Got it (E)'), title: t('Leave it for now; the same problem will not remind you again'), onclick: () => ack(s) }),
    ].filter(Boolean));
  } else if (s.state === 'needs_input' && s.waiting.kind === 'rebase') {
    actions.append(...[
      s.reply && el('button', {
        className: 'primary', textContent: t('Ask it to rebase'), title: rebaseText(s),
        disabled: busy, onclick: () => send(s, rebaseText(s)),
      }),
      el('button', { textContent: t('Got it (E)'), title: t('Leave it for now; it will not remind you again unless it becomes clean and then conflicts again'), onclick: () => ack(s) }),
    ].filter(Boolean));
  } else if (form) {
    actions.append(
      el('button', { className: 'primary', textContent: t('Answer'), onclick: () => answer(s) }),
      el('button', { textContent: t('Hand back to terminal'), title: t('Do not answer here; let it ask in its own terminal'), onclick: () => decide(s, 'terminal') }),
    );
  } else if (s.state === 'needs_input' && s.waiting.capability === 'restarted') {
    actions.append(el('span', { className: 'note', textContent: t('It was waiting before the hub restarted, so the board can no longer answer it: answer it in its own terminal (if it is still waiting there).') }));
  } else if (asking) {
    actions.append(el('span', { className: 'note', textContent: t('This question can only be answered in its own terminal right now.') }));
  } else if (s.state === 'needs_input' && s.waiting.kind === 'permission') {
    if (s.waiting.decidable) {
      actions.append(
        el('button', { className: 'primary', textContent: t('Allow (A)'), onclick: () => decide(s, 'allow') }),
        el('button', { className: 'danger', textContent: t('Deny (D)'), onclick: () => decide(s, 'deny') }),
        s.waiting.tool && el('button', { textContent: t('Allow {tool} for this session', { tool: s.waiting.tool }), onclick: () => decide(s, 'allow', true) }),
        el('button', { textContent: t('Hand back to terminal'), title: t('Do not decide here; let it ask in its own terminal'), onclick: () => decide(s, 'terminal') }),
      );
      // Decide it for every session, now and later.
      // A command cut short on the card is decided one at a time: an exact
      // rule would hold only its first part.
      if (!s.waiting.risky && !s.waiting.clipped && s.waiting.tool && s.waiting.detail) {
        const always = (rule, label) => call('/api/rules', rule)
          .then(() => { toast(t('{label} will be allowed automatically in every session from now on.', { label }), () => fetch(api('/api/rules'), { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify(rule) })); advance(s.key); })
          .catch((e) => say(s.key, e.message));
        kids.push(el('div', { className: 'actions rules-row' },
          el('span', { className: 'note', textContent: t('Auto-allow in every session from now on:') }),
          el('button', { textContent: t('This one'), title: s.waiting.detail, onclick: () => always({ tool: s.waiting.tool, detail: s.waiting.detail, mode: 'exact' }, t('this command')) }),
          s.waiting.stem && el('button', { textContent: `${s.waiting.stem} …`, title: t('With any arguments; commands with ; | && or risky forms still ask'), onclick: () => always({ tool: s.waiting.tool, detail: s.waiting.stem, mode: 'prefix' }, `“${s.waiting.stem} …”`) }),
        ));
      }
    } else {
      actions.append(el('span', { className: 'note', textContent: t('This request can only be answered in its own terminal right now (the board was not open when it was sent, or it was handed back).') }));
    }
  } else if (s.state === 'review') {
    actions.append(el('button', { className: 'primary', textContent: t('Accepted (E)'), onclick: () => ack(s) }));
  } else if (s.state === 'failed' || s.state === 'unknown') {
    actions.append(el('button', { className: 'primary', textContent: t('Got it (E)'), onclick: () => ack(s) }));
  } else if (column(s) === 'rest') {
    actions.append(el('button', { textContent: t('Archive'), onclick: () => archive(s) }));
  }
  // Not now: out of the queue until later, back early if it needs you.
  const deferrable = !s.snoozed && (s.state === 'review' || s.state === 'failed' || s.state === 'unknown' || s.waiting?.kind === 'pr' || s.waiting?.kind === 'rebase');
  if (deferrable) {
    actions.append(
      el('button', { textContent: t('In 1 hour'), onclick: () => snooze(s, { minutes: 60 }, t('1 hour from now')) }),
      el('button', { textContent: t('Tomorrow morning'), onclick: () => snooze(s, { until: tomorrow() }, t('tomorrow 9:00')) }),
      el('button', { textContent: t('Mark unread'), title: t('Keep it in the queue, look again later'), onclick: () => markUnread(s) }),
    );
  }
  if (s.can_stop) {
    actions.append(el('button', {
      className: 'danger', textContent: s.stop_requested ? t('Stopping…') : t('Stop it'), disabled: !!s.stop_requested,
      title: t('Tells it to stop at its next step. What it has already done stays done.'),
      onclick: () => call(`/api/sessions/${encodeURIComponent(s.key)}/stop`, {}).catch((e) => say(s.key, e.message)),
    }));
  }
  // Muting is about interruptions only: it stays in the queue, keeps its dot, just never pushes or beeps.
  const muteCall = (path, body) => () => call(path, body).catch((e) => say(s.key, e.message));
  if (s.muted_by === 'project') {
    actions.append(el('button', { textContent: t('Unmute project {project}', { project: s.project }), onclick: muteCall('/api/mutes', { project: s.project, muted: false }) }));
  } else {
    actions.append(el('button', {
      textContent: s.muted ? t('Unmute') : t('Mute'), title: t('No push or sound for this session; it still shows in the queue'),
      onclick: muteCall(`/api/sessions/${encodeURIComponent(s.key)}/${s.muted ? 'unmute' : 'mute'}`, {}),
    }));
    if (s.project && !s.muted) actions.append(el('button', {
      textContent: t('Mute project'), title: t('No push or sound for any session in {project}, including new ones', { project: s.project }),
      onclick: muteCall('/api/mutes', { project: s.project, muted: true }),
    }));
  }
  if (MODES[s.permission_mode]?.[1] === 'risky') kids.push(el('div', { className: 'warn', textContent: t('It runs in “{mode}” mode: it can run commands without asking, so nothing reaches this board to approve.', { mode: s.permission_mode }) }));
  if (s.helpers_pending) kids.push(el('div', { className: 'note', textContent: t('Its turn ended, but {n} subagents are still running: it counts as done when they finish.', { n: s.subagents }) }));
  if (s.helpers?.length) kids.push(helpersPanel(s));
  if (s.snoozed) actions.append(el('button', { className: 'primary', textContent: t('Handle now'), onclick: () => call(`/api/sessions/${encodeURIComponent(s.key)}/unsnooze`, {}).catch((e) => say(s.key, e.message)) }));
  if (s.trust === 'unconfirmed') kids.push(el('div', { className: 'note unsure', textContent: t('The board cannot see what it is doing right now. If it is waiting for you, the prompt is in its own terminal: look there. This clears by itself with its next hook.') }));
  if (s.requests.length > 1) kids.push(el('div', { className: 'note', textContent: t('{n} more requests are queued behind this one.', { n: s.requests.length - 1 }) }));
  if (actions.childNodes.length) kids.push(actions);
  if (receipt) kids.push(el('div', { role: 'status', className: 'dispatch-status' },
    el('b', {}, dispatchStatus(receipt)),
    receipt.ts && el('small', {}, new Date(receipt.ts).toLocaleString()),
    receipt.text && el('div', {}, receipt.text),
    receipt.via === 'queue-held' && s.takeover?.command && el('code', {}, s.takeover.command),
    receipt.via === 'cloud' && claudeUrl(s.url) && el('a', { href: claudeUrl(s.url), target: '_blank', rel: 'noreferrer', textContent: t('Open in claude.ai') }),
    receipt.truncated && el('small', {}, t('Preview only · first 600 characters')),
    receipt.checked && el('small', {}, t('Manually checked') + ' · ' + new Date(receipt.checked).toLocaleString()),
    !busy && s.delivery_issue && el('button', { className:'mini', textContent:t('I checked this submission'),
      title:t('Remove from delivery checks only. This does not confirm execution or dismiss the request.'),
      onclick:() => act(s, () => call(`/api/sessions/${encodeURIComponent(s.key)}/checked`, { id:receipt.id, ts:receipt.ts }), { thenNext:false }) }),
    receipt.text && !receipt.truncated && el('button', { className: 'mini', textContent: t('Copy'), onclick: e => copy(receipt.text, e.currentTarget) }),
    history?.length > 0 && el('details', { dataset: { fold: 'submissions' } }, el('summary', {}, t('Previous submissions ({n})', { n:history.length })),
      ...history.slice().reverse().map(r => el('section', {},
        el('small', {}, new Date(r.ts).toLocaleString(), ' · ', t(`via ${r.via}`), ' · ', dispatchStatus(r)),
        el('div', {}, r.text, r.truncated ? '…' : ''))))));
  return el('div', { className: 'now', dataset: { tone: d.tone } }, kids);
}

// When the drawer last moved on to another session. Single-key decisions
// wait a moment after that: a second A pressed while the first one's answer
// was coming back would otherwise approve the next request, unread.
let shownSince = -Infinity;
// The drawer is hidden in Board view and in the phone's list: a key must not
// decide a request that is not on the screen.
const benchInView = () => $('#app').dataset.view !== 'board' && $('#app').dataset.phone !== 'list' && !!$('#bench')?.getClientRects().length;
const SETTLE_MS = 700;
// Mid-composition in an input method (pinyin, kana), rebuilding the drawer
// would end the composition and drop what was being typed: the drawer waits
// for it to finish and is drawn then.
let composing = false;
let benchOwed = false;
document.addEventListener('compositionstart', () => { composing = true; }, true);
const composed = () => { composing = false; if (benchOwed) { benchOwed = false; render(); } };
document.addEventListener('compositionend', composed, true);
document.addEventListener('focusout', () => composing && composed(), true);
// Writing anything in the drawer (a line comment, an answer of one's own)
// holds it on this session: a new request elsewhere must not take it away.
for (const type of ['input', 'change']) document.addEventListener(type, (e) => { if ($('#bench')?.contains(e.target)) pinned = true; }, true);
function renderBench() {
  const bench = $('#bench');
  if (composing && bench.contains(document.activeElement)) { benchOwed = true; return; }
  let s = byKey(selected);
  // What the drawer stands for: the session, and the request or state in it.
  // A second request in the same session is a different decision too.
  const before = bench.dataset.shown || '';
  const shown = s ? JSON.stringify([s.key, s.waiting?.id || '', s.state]) : '';
  if (shown !== before) shownSince = performance.now();
  bench.dataset.shown = shown;
  if (!s) {
    bench.replaceChildren(el('div', { className: 'blank' },
      el('b', { textContent: snap.sessions.length ? t('Nobody is waiting for you') : t('No sessions yet') }),
      snap.sessions.length ? t('Pick a session on the left to look at it, or go do something else: it shows up here by itself when someone needs you.')
        : t('Start any Claude Code or Codex session and it will show up here by itself.'),
      !snap.sessions.length && firstRunChecklist()));
    return;
  }
  const row = s;
  const more = extra.get(row.key) || {};
  // The row carries clipped text; the detail request brings the rest.
  const detail = more.full || {};
  s = { ...row, files: detail.files || [], auto_allow: detail.auto_allow || [],
    last_prompt: detail.last_prompt ?? row.last_prompt, last_message: detail.last_message ?? row.last_message };
  const d = describe(s);
  // Typing, and the place of a keyboard user, must survive live re-renders.
  const active = document.activeElement;
  const typing = active?.id && active.matches('input[type="text"], textarea')
    ? { id: active.id, start: active.selectionStart, end: active.selectionEnd } : null;
  const pressing = !typing && active && active !== bench && bench.contains(active) && active.matches('button, a, summary, select, input') ? { ...focusMark(bench, active), shown: before } : null;
  // A fold the reader opened or closed stays that way when the drawer is drawn
  // again for the same session. Folds are known by a stable name (a count in
  // the summary changes as it grows), and the reader's choice wins only while
  // the drawer's own default for it is unchanged (a file marked reviewed folds).
  const foldId = (d) => d.dataset.fold || d.querySelector(':scope > summary')?.textContent || '';
  const sameSession = before && JSON.parse(before)[0] === s.key;
  const folds = new Map(sameSession ? [...bench.querySelectorAll('details')].map((d) => [foldId(d), { open: d.open, dflt: d.dataset.dflt }]) : []);
  const scope = scopeOf(s);

  const diff = more.diff;
  const changed = diff?.available && (diff.status || diff.diff);
  bench.replaceChildren(...[
    el('div', { className: 'meta' },
      el('span', { className: `badge ${s.agent}`, textContent: agentName(s) }),
      el('span', { className: 'where', textContent: [where(s), s.turns ? t('turn {n}', { n: s.turns }) : null, usageLine(s), s.context_pct != null ? t('context {n}% full', { n: s.context_pct }) : null].filter(Boolean).join(' · ') }),
      s.runtime === 'cloud' && el('span', { textContent: t('☁ Cloud') })),
    el('h2', {}, s.title || s.session_id, el('button', { className: 'mini', textContent: t('Rename'), onclick: () => {
      const title = prompt(t('Name this session'), s.title || '');
      if (title?.trim()) call(`/api/sessions/${encodeURIComponent(s.key)}/rename`, { title }).catch((e) => say(s.key, e.message));
    } }), el('button', { className:'mini', textContent:t('Track delivery'), onclick:() => {
      $('#filter').value = filter = '';
      setView('delivery', s);
    } })),
    s.pr && el('p', { className: `pr ${prTone(s.pr)}` },
      el('a', { href: safeUrl(s.pr.url) || undefined, target: '_blank', rel: 'noreferrer', textContent: prLine(s.pr, diff?.tip) }),
      s.pr.title ? `　${s.pr.title}` : '', s.pr.base ? ` → ${s.pr.base}` : ''),
    claudeUrl(s.url) && el('p', { className: 'pr' }, el('a', { href: claudeUrl(s.url), target: '_blank', rel: 'noreferrer', textContent: t('Open in claude.ai') }),
      s.hooked ? '' : s.listed ? t('　Known from your cloud session list: state only, no detail of what it is waiting for.')
        : t('　Found through git: its commits and pull request are visible, but not whether it is waiting for you.')),
    notice?.key === s.key && el('div', { className: 'warn', textContent: notice.text }),
    taskStrip(s),
    nowBlock(s, d, detail.dispatchHistory),

    s.last_prompt && el('h3', { className: 'said', textContent: t('What you said last') }),
    s.last_prompt && el('div', { className: 'prose said', textContent: s.last_prompt }),
    s.last_message && s.state !== 'review' && s.last_message !== d.detail && el('h3', { className: 'said', textContent: t('What it said last') }),
    s.last_message && s.state !== 'review' && s.last_message !== d.detail && el('div', { className: 'prose said', textContent: s.last_message }),

    branchBlock(s, detail),
    briefBlock(s, detail.brief),
    conflictBlock(s, detail.conflicts, detail.coverage),
    reviewPanel(s, diff, scope),

    el('h3', { className: 'reply-part', textContent: t('Reply') }),
    replyBox(s),
    takeoverBlock(s),

    s.auto_allow.length > 0 && el('h3', { textContent: t('Tools auto-allowed in this session') }),
    s.auto_allow.length > 0 && el('div', {}, s.auto_allow.map((tool) =>
      el('span', { className: 'chip' }, tool, el('button', {
        textContent: '✕', title: t('Stop auto-allowing'),
        onclick: () => call(`/api/sessions/${encodeURIComponent(s.key)}/rule`, { tool, allow: false }).catch((e) => say(s.key, e.message)),
      })))),

    more.events && el('details', { dataset: { fold: 'events' } },
      el('summary', { textContent: t('Event log (latest {n})', { n: more.events.length }) }),
      el('ul', { className: 'timeline' }, more.events.filter((e) => e.type !== 'meta.updated').map((e) => {
        const x = e.data || {};
        return el('li', {}, el('time', { textContent: new Date(e.ts).toLocaleTimeString() }),
          el('span', { textContent: [t(e.type), x.tool, x.kind && t(x.kind), x.decision && t(x.decision), x.by && t(x.by), x.source, x.reason, x.error, e.late && t('(late, not used)')].filter(Boolean).join(' · ') }));
      }))),
  ].filter(Boolean));
  if (narrow.matches && cardOpen) phoneCard(bench, s);

  for (const d of bench.querySelectorAll('details')) {
    const dflt = String(d.open);
    const was = folds.get(foldId(d));
    if (was && was.dflt === dflt) d.open = was.open;
    d.dataset.dflt = dflt;
  }
  if (typing) {
    const field = document.getElementById(typing.id);
    if (field) { field.focus(); field.setSelectionRange(typing.start, typing.end); }
    // The field went away under the cursor (a permission request replaced the
    // reply box). Keys still being typed must not land on the page, where a,
    // d and e answer that request: park the focus on the drawer instead.
    else { bench.focus({ preventScroll: true }); lastTyping = performance.now(); }
  } else if (pressing && pressing.shown === shown) {
    // Only back to the same session's control: after moving on to the next
    // session, the same-looking button there is a different decision.
    focusBack(bench, pressing);
  }
  // A screen reader hears what changed about this session, not the whole
  // drawer each time it is drawn again.
  const said = `${agentName(s)}: ${d.what}`;
  const live = $('#bench-said');
  if (live && live.dataset.key === s.key && live.textContent !== said) live.textContent = said;
  if (live) live.dataset.key = s.key;
}

// Links that agents report (a PR, a cloud session) are opened only as https,
// and a cloud session's only on claude.ai: a cloud agent must not be able to
// point "Open in claude.ai" at a look-alike page.
function safeUrl(u) {
  try { const x = new URL(u); return x.protocol === 'https:' ? x.href : null; } catch { return null; }
}
function claudeUrl(u) {
  const x = safeUrl(u);
  return x && new URL(x).hostname === 'claude.ai' ? x : null;
}

// Where the focus was, as something that can be found again after a redraw:
// the element's kind and words, and which of its look-alikes it was.
function focusMark(root, node) {
  const tag = node.tagName;
  const words = node.textContent.trim();
  const same = [...root.querySelectorAll(tag)].filter((x) => x.textContent.trim() === words);
  return { tag, words, i: same.indexOf(node) };
}
function focusBack(root, { tag, words, i }) {
  const same = [...root.querySelectorAll(tag)].filter((x) => x.textContent.trim() === words);
  (same[i] || same[0])?.focus({ preventScroll: true });
}

// Diff and event history are fetched when a session is opened and again
// whenever it changes state.
// The default cut of the diff: everything since the session began, unless it
// shares its directory with another live session, where that would mix them.
const sharesDir = (s) => snap.sessions.some((o) => o.key !== s.key && o.cwd === s.cwd && o.host === s.host && o.state !== 'ended');
// A session waiting for review opens on what its latest turn changed, when
// there is a snapshot from the start of that turn.
const scopeOf = (s) => scopes.get(s.key) || (sharesDir(s) && s.files_count ? 'session' : s.state === 'review' && s.turn_diff ? 'turn' : 'since');
const openedAt = new Map(); // key -> the seen mark when the session was opened, for "since you last looked"

async function loadExtra(s) {
  const scope = scopeOf(s);
  const sig = `${s.state}:${s.last_event_ts}:${s.tip}:${scope}:${reviewTick}:${s.verifying || ''}:${s.receipt?.at || ''}`;
  const have = extra.get(s.key);
  // A load that failed (the hub restarting, a dropped connection) is tried
  // again a few seconds later instead of standing for good.
  if (have?.sig === sig && !(have.failed && Date.now() - have.failed > 5000)) return;
  // Keep showing what was loaded until the new data arrives, so a working
  // session's diff and log do not vanish and come back on every event.
  const request = { ...have, sig, failed: 0 };
  keepExtra(s.key, request);
  if (!openedAt.has(s.key)) openedAt.set(s.key, s.seen_ts || 0);
  const key = encodeURIComponent(s.key);
  const [diff, events, full, receipt] = await Promise.all([
    call(`/api/sessions/${key}/diff?scope=${scope}`).catch(() => null),
    call(`/api/sessions/${key}/events`).catch(() => null),
    call(`/api/sessions/${key}/detail?since=${openedAt.get(s.key)}`).catch(() => null),
    s.runtime === 'cloud' ? null : call(`/api/sessions/${key}/receipt`).catch(() => null),
  ]);
  if (extra.get(s.key) !== request || (diff?.tip && diff.tip !== byKey(s.key)?.tip)) return;
  const failed = !diff || !events || !full ? Date.now() : 0;
  keepExtra(s.key, { sig, diff: diff ?? have?.diff ?? null, events: events ?? have?.events ?? null, full: full ?? have?.full ?? null, receipt: receipt ?? have?.receipt ?? null, failed });
  if (selected === s.key) render();
  if (failed && selected === s.key) setTimeout(() => selected === s.key && render(), 5200);
}
// Loaded detail (diffs, logs) is kept for the sessions looked at most
// recently, so a page left open for days does not grow without end.
const EXTRA_KEPT = 40;
function keepExtra(key, value) {
  extra.delete(key);
  extra.set(key, value);
  for (const old of extra.keys()) {
    if (extra.size <= EXTRA_KEPT) break;
    if (old !== selected) extra.delete(old);
  }
}
let reviewTick = 0; // bumped when a file is marked reviewed, to refetch the diff

// Looking at a session marks it seen (stored by the hub, so every device
// agrees), but only after a moment and only while the page is in view.
let reading = null;
function noteReading() {
  const s = byKey(selected);
  if (keptUnread && keptUnread !== selected) keptUnread = null;
  // Read means shown: not the head of a list on a phone, nor a drawer hidden in Board view.
  const want = s?.unseen && s.key !== keptUnread && !document.hidden && !['board','delivery'].includes($('#app').dataset.view) && benchInView() ? s.key : null;
  if (reading?.key === want) return;
  clearTimeout(reading?.timer);
  reading = want && { key: want, timer: setTimeout(() => {
    if (selected === want && !document.hidden) call(`/api/sessions/${encodeURIComponent(want)}/seen`, {}).catch(() => {});
  }, 1500) };
}
document.addEventListener('visibilitychange', () => noteReading());

function select(key, byHuman) {
  selected = key;
  if (byHuman) {
    pinned = true;
    if (keptUnread === key) keptUnread = null;
    if (['board', 'delivery'].includes($('#app').dataset.view)) setView('inbox');
    openCard();
  }
  if (cardOpen) scrollTo(0, 0);
  render();
  // Between phone and desktop widths the session opens below the lists, out
  // of sight: a click there brings it into view instead of the card.
  if (byHuman && stacked.matches && !narrow.matches) return $('#bench').scrollIntoView({ block: 'start' });
  $(`.card[data-key="${CSS.escape(key)}"]`)?.scrollIntoView({ block: 'nearest' });
}
const stacked = matchMedia('(max-width: 860px)');

// ------------------------------------------------------------------ phone --
// On a narrow screen the board is an inbox: the list, or one card at a time
// with its decision on top (allow or deny, the question's options, a short
// reply, acknowledge). Its changes, review and history fold away below. The
// phone's own Back gesture returns from a card to the list.
const narrow = matchMedia('(max-width: 640px)');
let cardOpen = false;
const moreOpen = new Set(); // keys whose folded part is open
function openCard() {
  if (!narrow.matches) return;
  if (!cardOpen) history.pushState({ sbCard: true }, '');
  cardOpen = true;
  paint.bench = null;
  render();
}
function closeCard() {
  if (history.state?.sbCard) return history.back(); // popstate does the rest
  cardOpen = false;
  paint.bench = null;
  render();
}
addEventListener('popstate', () => { if (cardOpen) { cardOpen = false; paint.bench = null; render(); } });
narrow.addEventListener('change', () => { paint.bench = null; render(); });
const nextWaiting = (key) => {
  const q = snap.queue;
  return q.length ? q[(q.indexOf(key) + 1) % q.length] : null;
};
function phoneCard(bench, s) {
  const kids = [...bench.children];
  const now = kids.findIndex((n) => n.classList.contains('now'));
  const after = kids.slice(now + 1);
  const is = (cls) => (n) => n.classList.contains(cls);
  const rest = [...kids.filter((n) => is('taskstrip')(n) || is('taskjoin')(n)), ...after.filter((n) => !is('reply-part')(n) && !is('said')(n))];
  const next = nextWaiting(s.key);
  bench.prepend(el('div', { className: 'phonebar' },
    el('button', { className: 'back', textContent: t('‹ Inbox'), onclick: closeCard }),
    next && next !== s.key && el('button', { textContent: t('Next waiting ›'), onclick: () => select(next, true) })));
  bench.append(...after.filter(is('reply-part')), ...after.filter(is('said')));
  if (rest.length) {
    bench.append(el('details', {
      className: 'phone-more', open: moreOpen.has(s.key),
      ontoggle: (e) => (e.currentTarget.open ? moreOpen.add(s.key) : moreOpen.delete(s.key)),
    }, el('summary', { textContent: t('Changes, review, history') }), ...rest));
  }
}

// Continue a session in its agent's own CLI: the exact command to paste and,
// when the hub can, a new tmux window opened in the session's folder. The hub
// builds both from what it recorded; nothing typed here reaches a shell.
function takeoverBlock(s) {
  const tk = s.takeover;
  if (!tk) return null;
  const open = async (button) => {
    if (tk.running && !confirm(t('It still looks active in another terminal. Resuming starts a second copy of the same conversation. Open it anyway?'))) return;
    button.disabled = true;
    try {
      const r = await call(`/api/sessions/${encodeURIComponent(s.key)}/terminal`, { anyway: tk.running });
      toast(t('Opened in tmux window {w}. To see it: {attach}', { w: r.window || '?', attach: r.attach }));
    } catch (err) {
      say(s.key, err.message);
    } finally {
      button.disabled = false;
    }
  };
  return el('div', { className: 'takeover' },
    el('h3', { textContent: t('Resume in terminal') }),
    el('code', { className: 'cmd', textContent: tk.command }),
    el('div', { className: 'actions' },
      el('button', { textContent: t('Copy command'), onclick: (e) => copy(tk.command, e.currentTarget) }),
      tk.tmux && el('button', { textContent: t('Open in a new tmux window'), title: t('Runs this command in a new tmux window, in the session’s folder'), onclick: (e) => open(e.currentTarget) }),
      el('span', { className: 'note', textContent: !s.local ? t('Run it on {host}.', { host: s.host || '?' })
        : tk.running ? t('It still looks active in another terminal: resuming starts a second copy.') : '' })));
}

// Usage-limit windows, when the status line bridge reports them.
const resetAt = (ms) => new Date(ms - skew).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' });
function quotaLine() {
  // Per account and vendor; an account is named only when its vendor has more than one.
  const list = (snap.accounts || []).filter((a) => a.windows.length);
  if (!list.length) return '';
  const named = new Set(list.filter((a) => multiAccount.has(a.agent) || list.some((b) => b !== a && b.agent === a.agent)).map((a) => a.id));
  const nameOf = (a, w) => (a.agent === 'codex'
    ? (w.minutes >= 10_080 ? t('Codex week') : t('Codex {h}h', { h: Math.round((w.minutes || 300) / 60) }))
    : w.kind === 'seven_day' ? t('week') : t('5-hour window'));
  const part = (name, w) => el('span', { className: w.used >= 90 ? 'q hot' : w.used >= 70 ? 'q warm' : 'q' },
    t(' · {name} {used}% used', { name, used: w.used }), w.resets_at ? t(', resets {at}', { at: resetAt(w.resets_at) }) : '');
  return el('span', { className: 'quota', title: t('Your plan’s usage windows, per account, as Claude Code reports them to its status line and Codex’s local server reads them.') },
    ...list.flatMap((a) => [
      named.has(a.id) && el('span', { className: 'acct', textContent: t(' · {who}:', { who: `${agentName(a)} ${accountName(a.id)}` }) }),
      ...a.windows.map((w) => part(nameOf(a, w), w)),
    ]));
}

// Said out loud when the check for crashed sessions sees less than everything.
// Working sessions whose hooks went silent: counted apart, never as "waiting".
function unsure() {
  const n = snap.sessions.filter((x) => x.trust === 'unconfirmed' && !x.snoozed).length;
  return n ? el('span', { className: 'unsure-count', title: TONES[1][2], textContent: t(' ({n} not confirmed)', { n }) }) : '';
}

// Agent CLI versions other than the ones the board was verified with: said
// once, quietly, in the header. It does not block anything.
function cliNotice() {
  const off = Object.values(snap.cli_versions || {}).filter((v) => v?.ok === false);
  const node = $('#cli-notice');
  node.hidden = !off.length;
  node.textContent = off.length ? t('Unverified version: {list}', { list: off.map((v) => `${v.name} ${v.installed}`).join(t(', ')) }) : '';
  node.title = off.map((v) => (v.verified.length
    ? t('{name} {installed} is not a version the board was verified with ({verified}). It will most likely work; if a state looks wrong, this may be why.', { name: v.name, installed: v.installed, verified: v.verified.join(', ') })
    : t('The board has not yet been verified with any {name} version. It is implemented from the official docs.', { name: v.name }))).join('\n');
}

function livenessNote() {
  const mode = snap.liveness?.mode;
  if (mode === 'process') return el('span', { className: 'liveness',
    title: t('This machine does not report which folder each agent process runs in (on Windows it never does). A session is marked Lost only when no process of its agent is left at all, so one that crashed while others of the same agent run on stays shown as it was.'),
    textContent: t(' · Lost-session check: process only') });
  if (mode === 'off') return el('span', { className: 'liveness off',
    title: t('The hub could not list the processes on this machine, so it cannot tell when an agent has crashed: a session that died stays shown as it was. Run session-board doctor to see why.'),
    textContent: t(' · Lost-session check: off') });
  return '';
}

let frame = 0;
function render() {
  if (frame) return;
  frame = requestAnimationFrame(() => { frame = 0; paint(); });
}

function paint() {
  if (wanted && all.has(wanted)) {
    selected = wanted;
    pinned = true;
    wanted = null;
    history.replaceState(null, '', location.pathname + location.search);
    if (['board', 'delivery'].includes($('#app').dataset.view)) setView('inbox');
    openCard(); // on a phone, straight to that card
  }
  // Follow the queue until the human picks something; never yank a session
  // they chose out from under them.
  const current = byKey(selected);
  if (!current || (!pinned && column(current) !== 'attention' && snap.queue.length)) {
    selected = snap.queue[0] || (current ? selected : snap.sessions[0]?.key) || null;
    if (!current) pinned = false;
  }
  $('#app').dataset.phone = !narrow.matches ? '' : cardOpen && byKey(selected) ? 'card' : 'list';
  if ($('#app').dataset.view === 'delivery') delivery.paint();
  else paintWorkbench();
  noteReading();
  paintSummary();
}

function paintWorkbench() {
  const groups = grouped();
  const office = $('#app').dataset.view === 'office' && !narrow.matches;
  if (office) renderOffice(); else renderLists(groups);
  const s = byKey(selected);
  // The workbench is rebuilt only when what it shows has changed.
  const more = extra.get(selected) || {};
  const benchSig = JSON.stringify([s, sending.has(selected), reviewTick, compareTick, more.diff?.files, more.full?.brief, more.full?.conflicts, more.full?.coverage, more.full?.commits?.length, s && siblings(s).map((m) => [m.key, m.state, m.since, m.files_count, m.pr, m.task?.role]), more.sig, !!more.diff, !!more.events, !!more.full, notice, scopes.get(selected), snap.sessions.length > 0, reviewEpoch]);
  if (benchSig !== paint.bench) { paint.bench = benchSig; renderBench(); }
  if (s) loadExtra(s);
}

let summarySaid = null;
function paintSummary() {
  const count = { attention: 0, review: 0, working: 0 };
  let onHold = 0;
  for (const x of snap.sessions) if (heldUntil(x)) onHold += 1; else if (column(x) in count) count[column(x)] += 1;
  const parts = [
    count.attention ? el('b', { textContent: t('{n} waiting for you', { n: count.attention }) }) : t('Nothing is waiting for you'),
    t(', {r} to review, {w} working', { r: count.review, w: count.working }),
    onHold ? t(', {n} on hold until a usage limit resets', { n: onHold }) : '',
    unsure(),
    filter ? t(' (filtered: showing {v} / {t})', { v: visible().length, t: snap.sessions.length }) : '',
    quotaLine(),
    livenessNote(),
    snap.burn ? el('span', { className: 'burn', title: t('What the agents report having spent, added up. It is what was used, not what is left: the board does not know your limits.'),
      textContent: t(' · ${usd} in the last {h}h across {n} session(s)', { usd: snap.burn.usd.toFixed(2), h: snap.burn.hours, n: snap.burn.sessions }) }) : '',
  ];
  // The summary is a live region: a screen reader reads it out each time it
  // is rewritten, so it is rewritten only when what it says changed.
  const said = parts.map((x) => (typeof x === 'string' ? x : x?.outerHTML || '')).join('');
  if (said !== summarySaid) { summarySaid = said; $('#summary').replaceChildren(...parts.filter((x) => x !== '' && x != null)); }
  $('#rules').textContent = t('Auto rules {n}', { n: snap.rules || 0 });
  cliNotice();
  $('#learn').textContent = snap.suggestions ? t('Learned {n}', { n: snap.suggestions }) : t('Learned');
  $('#learn').classList.toggle('fresh', !!snap.suggestions);
  document.title = `${count.attention ? `(${count.attention}) ` : ''}Session Board`;
  showBadge(count.attention);
}

// Presenting (P): commands, prompts, replies, paths and diffs are blurred, so
// the board can be shown on a shared screen. Kept for this browser only, and
// browser notifications then carry no text either.
const presenting = () => document.body.classList.contains('presenting');
function setPresenting(on) {
  document.body.classList.toggle('presenting', on);
  prefs.set('presenting', on ? '1' : '');
  toast(on ? t('Presenting: text is hidden. Press P to show it again.') : t('Text shown again.'));
}
if (prefs.get('presenting') === '1') document.body.classList.add('presenting');

// The count of what waits on you outside the page too: on the tab's icon,
// and on the app icon where the board is installed as an app.
const ICON = "<rect x='2' y='4' width='28' height='24' rx='5' fill='%232f6feb'/><rect x='7' y='10' width='8' height='12' rx='2' fill='white'/><rect x='17' y='10' width='8' height='7' rx='2' fill='white'/>";
let badgeShown = -1;
function showBadge(n) {
  if (n === badgeShown) return;
  badgeShown = n;
  const label = n > 99 ? '99+' : String(n);
  const dot = n ? `<circle cx='24' cy='9' r='9' fill='%23d1242f'/><text x='24' y='13' font-family='sans-serif' font-size='${label.length > 2 ? 8 : 12}' font-weight='bold' text-anchor='middle' fill='white'>${label}</text>` : '';
  const link = document.querySelector('link[rel="icon"]');
  if (link) link.href = `data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'%3E${ICON}${dot}%3C/svg%3E`.replace(/</g, '%3C').replace(/>/g, '%3E');
  try { n ? navigator.setAppBadge?.(n)?.catch?.(() => {}) : navigator.clearAppBadge?.()?.catch?.(() => {}); } catch { /* not supported */ }
}

// ---------------------------------------------------------- notifications --

function alertNew(sessions) {
  for (const s of sessions) {
    const sig = `${s.state}:${s.waiting?.kind || ''}:${s.since}`;
    const before = seen.get(s.key);
    seen.set(s.key, sig);
    if (before === undefined || before === sig) continue;
    // Only interrupt for things that block the agent. Finished work is
    // batchable: it shows up in the count, not as a popup.
    if (column(s) !== 'attention' || heldUntil(s) || s.muted) continue; // held ones are announced once per account; muted ones stay quiet
    const d = describe(s);
    if (prefs.get('sound') === '1') beep();
    if (prefs.get('notify') === '1' && document.hidden && Notification.permission === 'granted') {
      const n = new Notification(presenting() ? agentName(s) : `${s.title || s.session_id}`, { body: presenting() ? d.what : `${d.what}${d.detail ? '\n' + d.detail : ''}`, tag: s.key });
      n.onclick = () => { window.focus(); select(s.key, true); };
    }
  }
}

// One alert when an account's usage window runs out, instead of one per session.
const holdSeen = new Map(); // account id -> exhausted_until last seen
function alertHolds(first) {
  for (const a of snap.accounts || []) {
    const until = a.exhausted_until || 0;
    const before = holdSeen.get(a.id);
    holdSeen.set(a.id, until);
    if (first || !until || before === until) continue;
    const n = snap.sessions.filter((s) => s.account === a.id && heldUntil(s)).length;
    if (!n) continue;
    if (prefs.get('sound') === '1') beep();
    if (prefs.get('notify') === '1' && document.hidden && Notification.permission === 'granted') {
      new Notification(t('{who}: usage limit reached', { who: `${agentName(a)} ${accountName(a.id)}` }),
        { body: t('Usage limit reached: {n} session(s) on hold until {at}', { n, at: resetAt(until) }), tag: `hold:${a.id}` });
    }
  }
}

let audio;
function beep() {
  try {
    audio ||= new AudioContext();
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.frequency.value = 660;
    gain.gain.setValueAtTime(0.08, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.35);
    osc.connect(gain).connect(audio.destination);
    osc.start();
    osc.stop(audio.currentTime + 0.35);
  } catch { /* audio blocked until first interaction */ }
}

// ------------------------------------------------------------------- wiring --

const delivery = deliveryView({ el, call, byKey, draft, targetOf, newId, copy, sessions: () => snap.sessions, queue: () => snap.queue,
  open: key => select(key, true), describe, dispatchStatus, prLine, filter: () => filter });

function setView(view, seed) {
  $('#app').dataset.view = view;
  $('#view-delivery').setAttribute('aria-pressed', String(view === 'delivery'));
  $('#delivery').hidden = view !== 'delivery';
  $('footer').hidden = view === 'delivery';
  if (view === 'delivery') delivery.refresh(seed);
  $('#view-inbox').setAttribute('aria-pressed', String(view === 'inbox'));
  $('#view-board').setAttribute('aria-pressed', String(view === 'board'));
  $('#view-office').setAttribute('aria-pressed', String(view === 'office'));
  prefs.set('view', view);
  render();
}

// The hub pings the stream every 20 s. A stream that stays silent much longer
// than that died without closing (a laptop that slept, a proxy that dropped it),
// and the board would show old requests as live: it is reopened.
const STREAM_QUIET_MS = 65_000;
function connect() {
  const es = new EventSource(api('/api/stream'));
  let heard = Date.now();
  const watchdog = setInterval(() => {
    if (Date.now() - heard < STREAM_QUIET_MS) return;
    clearInterval(watchdog);
    es.close();
    $('#conn').textContent = t('Disconnected, reconnecting…'); $('#conn').className = 'conn bad';
    connect();
  }, 5000);
  const alive = () => { heard = Date.now(); };
  es.addEventListener('ping', alive);
  // A running workflow saves often; one refetch per quarter second is enough.
  let deliveryTimer;
  es.addEventListener('delivery', () => {
    deliveryTimer ??= setTimeout(() => { deliveryTimer = null; delivery.refresh(); }, 250);
  });
  const conn = $('#conn');
  es.onopen = () => { alive(); conn.textContent = t('Live'); conn.className = 'conn ok'; };
  es.onerror = () => {
    conn.textContent = t('Disconnected, reconnecting…'); conn.className = 'conn bad';
    // The browser retries by itself only while the stream is "connecting". An
    // answer such as 502 from a proxy while the hub restarts closes it for
    // good, so the page opens a new one itself.
    if (es.readyState === EventSource.CLOSED) { clearInterval(watchdog); es.close(); setTimeout(connect, 3000); }
  };
  es.onmessage = (m) => {
    alive();
    const msg = JSON.parse(m.data);
    if (msg.sessions) { // full picture, on (re)connect
      delivery.refresh();
      all.clear();
      for (const s of msg.sessions) all.set(s.key, s);
      // The way in for a board with nothing on it. Once there are sessions it
      // would only cover them, and what may be waiting there.
      if (!all.size && localBoard && !wanted && !prefs.get('connections-seen')) $('#connections').click();
    } else { // delta
      for (const s of msg.changed) all.set(s.key, s);
      for (const key of msg.removed) all.delete(key);
    }
    snap = { now: msg.now, sessions: [...all.values()], queue: msg.queue, rules: msg.rules, burn: msg.burn, quota: msg.quota, accounts: msg.accounts || [], liveness: msg.liveness, cli_versions: msg.cli_versions, suggestions: msg.suggestions };
    if (msg.sessions || msg.removed.length || msg.changed.some((s) => !s.waiting)) forgetGone();
    skew = snap.now - Date.now();
    noteAccounts();
    alertNew(msg.sessions ? snap.sessions : msg.changed);
    alertHolds(!!msg.sessions);
    render();
  };
}

// What the page keeps about a session goes when the session does, and a
// half-made answer to a question goes when the question does.
function forgetGone() {
  for (const m of [seen, extra, placed, openedAt]) for (const k of m.keys()) if (!all.has(k)) m.delete(k);
  for (const k of moreOpen) if (!all.has(k)) moreOpen.delete(k);
  const asking = new Set(snap.sessions.map((s) => s.waiting?.id).filter(Boolean));
  for (const id of picks.keys()) if (!asking.has(id)) picks.delete(id);
}

$('#view-delivery').onclick = () => setView('delivery');
$('#view-inbox').onclick = () => setView('inbox');
$('#view-board').onclick = () => setView('board');
$('#view-office').onclick = () => setView('office');
addEventListener('resize', render);

// When the person last typed into a field. Single-key shortcuts wait a moment
// after that, so a sentence that keeps going after its field has gone is not
// read as a, d or e.
let lastTyping = -Infinity;
document.addEventListener('input', (e) => { if (e.target.matches?.('input, textarea')) lastTyping = performance.now(); }, true);

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && e.target.id === 'filter') { e.target.value = ''; filter = ''; e.target.blur(); return render(); }
  // Single-key shortcuts act only on the page itself: not from any form field
  // (a phone's on-screen keyboard types there), not in a dialog, not mid-IME.
  if (e.target.closest('input, textarea, select, [contenteditable], dialog') || e.isComposing || e.repeat || e.metaKey || e.ctrlKey || e.altKey) return;
  if (performance.now() - lastTyping < 1500) return;
  const s = byKey(selected);
  const k = e.key.toLowerCase();
  if (k === '/') { e.preventDefault(); return $('#filter').focus(); }
  if (k === 'p') return setPresenting(!presenting());
  if (k === 'z' && toastUndo) { e.preventDefault(); return toastUndo(); }
  if ($('#app').dataset.view === 'delivery') return;
  if (k === 'n') {
    if (!snap.queue.length) return;
    const i = snap.queue.indexOf(selected);
    select(snap.queue[(i + 1) % snap.queue.length], true);
  } else if (!s) {
    return;
  } else if (['a', 'd', 'e'].includes(k) && (deciding.size || performance.now() - shownSince < SETTLE_MS || !benchInView())) {
    return;
  } else if (k === 'a' && s.waiting?.decidable) decide(s, 'allow');
  else if (k === 'd' && s.waiting?.decidable) decide(s, 'deny');
  else if (k === 'e' && (['review', 'failed', 'unknown'].includes(s.state) || s.waiting?.kind === 'pr' || s.waiting?.kind === 'rebase')) ack(s);
  else if (k === 'r' && $('#reply')) { e.preventDefault(); $('#reply').focus(); }
});

$('#filter').oninput = (e) => { filter = e.target.value.trim().toLowerCase(); render(); };
// Enter in the filter looks further: every conversation the board has seen,
// archived ones included, not only the sessions on the board now.
$('#filter').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' || e.isComposing) return;
  const q = e.target.value.trim();
  if (q.length < 2) return;
  e.preventDefault();
  searchHistory(q);
});
async function searchHistory(q) {
  const dialog = $('#search-dialog');
  const body = $('article', dialog);
  const close = el('div', { className: 'actions' }, el('button', { textContent: t('Close'), onclick: () => dialog.close() }));
  body.replaceChildren(el('h3', { id: 'search-title', textContent: t('Searching for “{q}”…', { q }) }), close);
  if (!dialog.open) dialog.showModal();
  let out;
  try { out = await call(`/api/search?q=${encodeURIComponent(q)}`); } catch (err) {
    body.replaceChildren(el('h3', { id: 'search-title', textContent: t('Search') }), el('p', { className: 'note', textContent: err.message }), close);
    return;
  }
  const open = async (h) => {
    if (h.archived) await call(`/api/sessions/${encodeURIComponent(h.key)}/unarchive`, {}).catch((err) => toast(err.message));
    dialog.close();
    if (all.has(h.key) || h.archived) { wanted = h.key; render(); }
  };
  body.replaceChildren(
    el('h3', { id: 'search-title', textContent: out.hits.length ? t('{n} sessions mention “{q}”', { n: out.hits.length, q }) : t('No conversation mentions “{q}”', { q }) }),
    el('p', { className: 'note', textContent: t('Prompts, replies and requests the board has seen, newest first. All the words must be in one message.') }),
    out.hits.length > 0 && el('ul', { className: 'search-hits' }, out.hits.map((h) => el('li', {},
      el('button', { className: 'mini', textContent: h.archived ? t('Restore and open') : t('Open'), onclick: () => open(h) }),
      el('b', { textContent: h.title || h.key }),
      el('small', { textContent: [h.repo, h.branch, t('{age} ago', { age: age(h.ts) }), h.archived && t('archived')].filter(Boolean).join(' · ') }),
      el('div', { className: 'peek', textContent: h.snippet })))),
    close);
}

// Standing rules: commands that are approved automatically in every session.
$('#rules').onclick = async () => {
  const dialog = $('#rules-dialog');
  const show = (rules) => $('article', dialog).replaceChildren(
    el('h3', { id: 'rules-title', textContent: t('Auto rules') }),
    el('p', { className: 'note', textContent: t('Commands that match are allowed automatically whenever any session asks. A rule is either one exact command or a kind of command with any arguments. Commands joined with ; | && never match a “kind” rule, and anything that looks risky is always confirmed one by one.') }),
    rules.length ? el('ul', { className: 'rules' }, rules.map((r) => el('li', {},
      el('code', { textContent: `${r.tool}: ${r.detail}${r.mode === 'prefix' ? t(' … (any arguments)') : ''}` }),
      el('button', { textContent: t('Undo'), onclick: async () => show(await fetch(api('/api/rules'), {
        method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify(r) }).then((x) => x.json())) }))))
      : el('p', { className: 'empty', textContent: t('No rules yet.') }),
    el('div', { className: 'actions' }, el('button', { textContent: t('Close'), onclick: () => dialog.close() })));
  show(await call('/api/rules'));
  dialog.showModal();
};

// ---------------------------------------------------------------- settings --
// Health (doctor's read-only checks, from the hub) and the board's own
// settings. Nothing here changes an agent's config unless the human clicks
// that fix; a test push is sent only from its button.
const SECTION = { runtime: t('Runtime'), liveness: t('Crashed-session detection'), agents: t('Agents'), extras: t('Usage windows'), tmux: t('Replying into live sessions'),
  github: t('Pull requests'), push: t('Phone notifications'), history: t('History') };
const FIX_LABEL = { 'hooks:claude': t('Install hooks'), 'hooks:codex': t('Install hooks'), statusline: t('Turn on') };
let health = null; // last report from /api/health
let healthLoading = null;
const markHealth = () => {
  const button = $('#settings');
  button.classList.toggle('attn', !!health?.failed);
  button.title = health?.failed ? t('Settings · {n} check(s) need attention', { n: health.failed }) : t('Settings');
};
const loadHealth = (fresh = false) => (healthLoading = healthLoading || call(`/api/health${fresh ? '?fresh=1' : ''}`)
  .then((h) => { health = h; markHealth(); return h; })
  .finally(() => { healthLoading = null; }));
const tx = (s, vars) => s && t(s, vars);

// One check: what it found, and if something is off, what to do about it.
function checkRow(c, refresh) {
  const fix = c.status !== 'ok' && c.action && el('button', { className: 'mini primary', type: 'button', textContent: FIX_LABEL[c.action] || t('Fix'), onclick: async (e) => {
    const button = e.currentTarget;
    button.disabled = true;
    try {
      await call('/api/health/fix', { action: c.action });
      await loadHealth(true);
      refresh();
    } catch (err) {
      button.textContent = err.message;
    }
  } });
  const mark = { ok: ['✓', t('OK')], note: ['•', t('Note')], fail: ['✕', t('Needs fixing')] }[c.status] || ['•', ''];
  return el('li', { className: `hc is-${c.status}` },
    el('span', { className: 'mark', textContent: mark[0], title: mark[1] }),
    el('div', {},
      el('span', { textContent: tx(c.text, c.vars) }),
      c.status === 'ok' && c.note && el('span', { className: 'note', textContent: `  ${tx(c.note, c.vars)}` }),
      c.status !== 'ok' && c.fix && el('div', { className: 'note', textContent: tx(c.fix, c.vars) }),
      c.status !== 'ok' && (fix || c.command) && el('div', { className: 'fixes' },
        fix,
        c.command && el('code', { textContent: c.command }),
        c.command && el('button', { className: 'mini', type: 'button', textContent: t('Copy'), onclick: (e) => copy(c.command, e.currentTarget) }))));
}
const checkList = (checks, refresh) => {
  const out = [];
  let section = null;
  for (const c of checks) {
    if (c.section !== section) out.push(el('li', { className: 'hsec', textContent: SECTION[(section = c.section)] || c.section }));
    out.push(checkRow(c, refresh));
  }
  return el('ul', { className: 'health' }, out);
};

// The empty board: what is set up and what is not, until the first session
// arrives. Runtime and crash detection appear only when something is off.
function firstRunChecklist() {
  const box = el('div', { className: 'firstrun' }, el('p', { className: 'note', textContent: t('Checking this machine…') }));
  const fill = () => {
    if (!health) return;
    const needed = health.checks.filter((c) => !c.optional && (['agents', 'history'].includes(c.section) || (['runtime', 'liveness'].includes(c.section) && c.status !== 'ok')));
    const extras = health.checks.filter((c) => c.optional);
    box.replaceChildren(
      el('h4', { textContent: t('Getting started') }),
      checkList(needed, fill),
      extras.length > 0 && el('details', {},
        el('summary', { textContent: t('Optional extras ({n})', { n: extras.length }) }),
        checkList(extras, fill)),
      el('p', { className: 'note', textContent: t('This list goes away once the first session shows up. The full check is under Settings (⚙).') }));
  };
  if (health) fill(); else loadHealth().then(fill).catch(() => box.replaceChildren());
  return box;
}

const KIND_LABEL = { permission: t('Needs permission'), question: t('Has a question'), failed: t('Stopped on an error'), unknown: t('Lost contact'), pr: t('PR needs attention'), review: t('Finished, awaiting review') };

// The phone-push part of the dialog. A field set by an environment variable
// is shown but locked: the variable wins, and the page says so.
function notifySettings(view, rerender) {
  const f = view.fields;
  const status = el('span', { className: 'note', role: 'status' });
  const locked = (name) => !!f[name].env;
  const envTag = (name) => locked(name) && el('span', { className: 'envtag', textContent: t('set by {name}', { name: f[name].env }) });
  const save = async (patch) => {
    try {
      rerender(await call('/api/settings', patch), t('Saved.'));
    } catch (err) {
      status.textContent = err.message;
    }
  };
  // A saved push URL is never sent back whole; the box shows it masked and
  // stays empty, and typing a new one replaces it.
  const target = (name, label, placeholder) => {
    const input = el('input', { type: 'url', id: `set-${name}`, disabled: locked(name), placeholder: f[name].value || placeholder, autocomplete: 'off', spellcheck: false });
    const box = el('div', { className: 'setting col' },
      el('label', { htmlFor: input.id, textContent: label }),
      el('div', { className: 'row' }, input,
        f[name].value && !locked(name) && el('button', { type: 'button', className: 'mini', textContent: t('Remove'), onclick: () => save({ [name]: null }) }),
        envTag(name)));
    box.input = input;
    return box;
  };
  const ntfy = target('ntfy', t('ntfy topic URL'), 'https://ntfy.sh/<topic>');
  const webhook = target('webhook', t('Webhook URL (JSON POST)'), 'https://…');
  const kinds = view.kinds.map((k) => el('input', { type: 'checkbox', value: k, checked: f.notifyOn.value.includes(k), disabled: locked('notifyOn') }));
  const [from, to] = (f.quiet.value || '').split('-');
  const quietOn = el('input', { type: 'checkbox', checked: !!f.quiet.value, disabled: locked('quiet') });
  const quietFrom = el('input', { type: 'time', value: from || '22:00', disabled: locked('quiet'), ariaLabel: t('From') });
  const quietTo = el('input', { type: 'time', value: to || '08:00', disabled: locked('quiet'), ariaLabel: t('To') });
  const num = (name) => el('input', { type: 'number', min: 0, max: 3600, step: 1, value: f[name].value ?? '', disabled: locked(name), className: 'num' });
  const delay = num('delay');
  const delayPermission = num('delayPermission');
  const detail = el('input', { type: 'checkbox', checked: !!f.detail.value, disabled: locked('detail') });
  const phoneApprove = f.phoneApprove && el('input', { type: 'checkbox', checked: !!f.phoneApprove.value, disabled: locked('phoneApprove') });

  const collect = () => {
    const patch = {};
    for (const [name, box] of [['ntfy', ntfy], ['webhook', webhook]]) if (!locked(name) && box.input.value.trim()) patch[name] = box.input.value.trim();
    if (!locked('notifyOn')) patch.notifyOn = kinds.filter((b) => b.checked).map((b) => b.value);
    if (!locked('quiet')) patch.quiet = quietOn.checked ? `${quietFrom.value}-${quietTo.value}` : null;
    for (const [name, input] of [['delay', delay], ['delayPermission', delayPermission]]) if (!locked(name)) patch[name] = input.value === '' ? null : Number(input.value);
    if (!locked('detail')) patch.detail = detail.checked;
    if (phoneApprove && !locked('phoneApprove')) patch.phoneApprove = phoneApprove.checked;
    // Only what was changed is saved, so an untouched value keeps following the default.
    for (const name of Object.keys(patch)) if (JSON.stringify(patch[name]) === JSON.stringify(f[name].value ?? null)) delete patch[name];
    return patch;
  };
  const configured = f.ntfy.value || f.webhook.value;
  return el('section', { className: 'settings-part' },
    el('h4', { textContent: t('Phone notifications') }),
    el('p', { className: 'note', textContent: t('When a session needs you and no board page is in view, the hub can push to your phone. Saved in {file}; an environment variable that is set takes precedence. Changes apply right away.', { file: view.file || 'config.json' }) }),
    ntfy, webhook,
    el('div', { className: 'setting col' }, el('span', { textContent: t('Push for') }),
      el('div', { className: 'row wrap' }, kinds.map((box) => el('label', { className: 'pick' }, box, KIND_LABEL[box.value] || box.value)), envTag('notifyOn'))),
    el('div', { className: 'setting' },
      el('label', { className: 'pick' }, quietOn, t('Quiet hours')), quietFrom, el('span', { textContent: '–' }), quietTo, envTag('quiet')),
    el('div', { className: 'setting wrap' },
      el('label', { className: 'pick' }, t('Wait before pushing (seconds)'), delay), envTag('delay'),
      el('label', { className: 'pick' }, t('for permission requests'), delayPermission), envTag('delayPermission')),
    el('p', { className: 'note', textContent: t('The wait lets things you answer in the terminal right away go unpushed. Nothing is pushed during quiet hours; it is all still on the board.') }),
    el('div', { className: 'setting' }, el('label', { className: 'pick' }, detail, t('Include the command or question text')), envTag('detail')),
    el('p', { className: 'note', textContent: t('Off by default: that text can contain code or secrets, and the push service is someone else’s computer.') }),
    phoneApprove && el('div', { className: 'setting' }, el('label', { className: 'pick' }, phoneApprove, t('Allow or deny from the notification')), envTag('phoneApprove')),
    phoneApprove && el('p', { className: 'note', textContent: t('Permission pushes get Review and Deny buttons (Allow too when the command is shown in the push). Each link answers that one request, once, for 15 minutes at most. It only works when your phone can reach this board over a network you control, such as your tailnet; with the board on localhost no buttons are added. Anyone who can read your notifications and reach the board could use a link, so keep the ntfy topic private.') }),
    el('div', { className: 'actions' },
      el('button', { type: 'button', className: 'primary', textContent: t('Save'), onclick: () => save(collect()) }),
      el('button', { type: 'button', textContent: t('Send a test notification'), disabled: !configured, onclick: async (e) => {
        const button = e.currentTarget;
        button.disabled = true;
        try {
          const out = await call('/api/health/push-test', {});
          status.textContent = out.ok ? t('Sent. Check your phone.') : t('The push service answered {status}.', { status: out.status });
        } catch (err) {
          status.textContent = err.message;
        }
        button.disabled = false;
      } }),
      status));
}

// What the board learned from how you work: proposals you accept with one
// click (never applied on its own), and last week's numbers.
const mins = (ms) => (ms == null ? '–' : ms < 60_000 ? t('{n}s', { n: Math.round(ms / 1000) }) : ms < 3_600_000 ? t('{n} min', { n: Math.round(ms / 60_000) }) : t('{n} h', { n: (ms / 3_600_000).toFixed(1) }));
function suggestionItem(sg, show) {
  const dismiss = el('button', { textContent: t('Not this'), title: t('Do not suggest this again'), onclick: async () => show(await call('/api/learn/dismiss', { id: sg.id })) });
  const ev = sg.evidence;
  if (sg.kind === 'rule') {
    const what = `${sg.rule.tool}: ${sg.rule.detail}${sg.rule.mode === 'prefix' ? t(' … (any arguments)') : ''}`;
    return el('li', { className: 'suggestion' },
      el('div', {}, el('strong', { textContent: t('Always allow') }), ' ', el('code', { textContent: what })),
      el('p', { className: 'note', textContent: t('You allowed it {n} times in {s} sessions in the last 30 days and never refused it. Median wait for you: {w}.', { n: ev.allows, s: ev.sessions, w: mins(ev.median_wait_ms) }) }),
      ev.examples.length > 1 && el('p', { className: 'note', textContent: t('For example: {list}', { list: ev.examples.join(' · ') }) }),
      el('div', { className: 'actions' },
        el('button', { className: 'primary', textContent: t('Make it a rule'), onclick: async () => {
          await call('/api/rules', sg.rule); toast(t('Rule added. Undo it under Auto rules.')); show(await call('/api/learn'));
        } }),
        dismiss));
  }
  if (sg.kind === 'deny') {
    return el('li', { className: 'suggestion' },
      el('div', {}, el('strong', { textContent: t('Stop it being asked') }), ' ', el('code', { textContent: `${sg.tool}: ${sg.detail}` })),
      el('p', { className: 'note', textContent: t('Agents asked for this {n} times in {s} sessions and you refused every time. Put it on Claude Code’s deny list (~/.claude/settings.json, or the project’s .claude/settings.json) so it is refused without asking you:', { n: ev.denies, s: ev.sessions }) }),
      el('pre', { textContent: sg.snippet }),
      el('div', { className: 'actions' },
        el('button', { className: 'primary', textContent: t('Copy'), onclick: (e) => copy(sg.snippet, e.currentTarget) }),
        dismiss));
  }
  return el('li', { className: 'suggestion' },
    el('div', {}, el('strong', { textContent: t('Mute project') }), ' ', el('code', { textContent: sg.project })),
    el('p', { className: 'note', textContent: t('You put off its sessions {n} times this week. Muted, it still queues but no longer pushes or beeps.', { n: ev.snoozes }) }),
    el('div', { className: 'actions' },
      el('button', { className: 'primary', textContent: t('Mute it'), onclick: async () => { await call('/api/mutes', { project: sg.project, muted: true }); show(await call('/api/learn')); } }),
      dismiss));
}
$('#learn').onclick = async () => {
  const dialog = $('#learn-dialog');
  const show = ({ suggestions, insights: i }) => $('article', dialog).replaceChildren(
    el('h3', { id: 'learn-title', textContent: t('Learned from how you work') }),
    el('p', { className: 'note', textContent: t('The board watches what you decide and proposes changes when a pattern is clear. Nothing changes until you accept it, and rules can be undone.') }),
    suggestions.length ? el('ul', { className: 'suggestions' }, suggestions.map((sg) => suggestionItem(sg, show)))
      : el('p', { className: 'empty', textContent: t('No suggestions right now. They appear once a pattern repeats across sessions.') }),
    el('h4', { textContent: t('The last 7 days') }),
    el('dl', { className: 'insights' },
      el('dt', { textContent: t('Decided on the board') }), el('dd', { textContent: String(i.decided_on_board) }),
      el('dt', { textContent: t('Answered in the terminal') }), el('dd', { textContent: String(i.decided_in_terminal) }),
      el('dt', { textContent: t('Handled by rules (clicks saved)') }), el('dd', { textContent: String(i.decided_by_rules) }),
      el('dt', { textContent: t('Refused') }), el('dd', { textContent: String(i.denied) }),
      el('dt', { textContent: t('Median time to answer a permission') }), el('dd', { textContent: mins(i.median_permission_ms) }),
      el('dt', { textContent: t('Median time to answer a question') }), el('dd', { textContent: mins(i.median_question_ms) }),
      el('dt', { textContent: t('Time agents spent waiting for you') }), el('dd', { textContent: mins(i.agent_wait_ms) }),
      el('dt', { textContent: t('Median time from done to accepted') }), el('dd', { textContent: mins(i.median_review_ms) }),
    ),
    i.top_asks.length > 0 && el('div', {}, el('h4', { textContent: t('Asked most often') }),
      el('ul', { className: 'rules' }, i.top_asks.map((a) => el('li', {}, el('code', { textContent: a.label }), el('span', { textContent: `×${a.count}` }))))),
    el('div', { className: 'actions' }, el('button', { textContent: t('Close'), onclick: () => dialog.close() })));
  show(await call('/api/learn'));
  dialog.showModal();
};
const connectionDialog = $('#connections-dialog');
const localBoard = ['localhost','127.0.0.1','[::1]'].includes(location.hostname);
$('#connections').hidden = !localBoard;
$('#connections').onclick = () => {
  const dialog = connectionDialog;
  const list = el('div');
  const note = el('p', { className: 'note', role: 'status' });
  const request = (action, id, digest) => call('/api/connections', { action, id, digest });
  const button = (textContent, fn, primary = false) => el('button', {
    textContent, className: primary ? 'primary' : '', onclick: async e => {
      const b = e.currentTarget;
      b.disabled = true;
      note.textContent = '';
      try { await fn(); } catch (err) { note.textContent = err.message; }
      finally { b.disabled = false; }
    },
  });
  const names = { codex: 'Codex', claude: 'Claude Code', agy: 'Antigravity · Gemini', gh: 'GitHub' };
  const urls = { codex:'https://developers.openai.com/codex/cli/', claude:'https://code.claude.com/docs/en/setup',
    agy:'https://antigravity.google/docs/getting-started/?tab=cli', gh:'https://cli.github.com/' };
  async function signIn(id) {
    let result = await request('login', id);
    while (result.pending && dialog.open && list.isConnected) {
      note.textContent = names[id] + ' · ' + t('Finish signing in with the provider') + (result.code ? ' · ' + result.code : '');
      await new Promise(resolve => setTimeout(resolve, 1500));
      result = await request('poll', id);
    }
    if (list.isConnected && dialog.open) {
      await refresh();
      if (result.failed) note.textContent = t('Sign-in failed or expired. Check the provider and retry.');
    }
  }
  function card({ id, missing, signedIn, installed, review }) {
    const actions = el('div', { className: 'actions' });
    const detail = el('section', { className: 'connection-card' },
      el('div', { className: 'connection-row' }, el('strong', {}, names[id]),
        el('span', {}, missing ? t('CLI not found') : signedIn ? t('Signed in') :
          signedIn === false ? t('Sign-in required') : t('Could not verify sign-in'))), actions);
    if (missing) actions.append(el('a', { href: urls[id], target:'_blank', rel:'noreferrer' }, t('Installation guide')));
    else if (!signedIn) actions.append(button(t('Sign in'), () => signIn(id), true));
    if (signedIn && ['codex','claude'].includes(id)) actions.append(button(t('Check quota'),async()=>{
      let pre = $('pre',detail);
      if (!pre) detail.append(pre=el('pre'));
      pre.textContent=t('Checking this machine…');
      try {
        const row=(await call('/api/delivery',{action:'capacity'})).find(x=>x.id===id);
        pre.textContent=row && quotaDetails(row).join('\n') || t('Quota unknown');
      } catch(err) { pre.textContent=err.message; }
    }));
    if (id === 'agy' && signedIn) for (const action of ['usage','models']) actions.append(button(action === 'usage' ? t('Check quota') : t('Available models'), async () => {
      let pre = $('pre', detail);
      if (!pre) detail.append(pre = el('pre'));
      pre.textContent = t('Checking this machine…');
      try { pre.textContent = (await request(action, id)).usage; }
      catch (err) { pre.textContent = err.message; }
    }));
    if (installed === false) actions.append(button(t('Install hooks'), async () => {
      if (!confirm(t('Add Session Board hooks to the local CLI configuration? Session events and approval requests will go to this board.'))) return;
      await call('/api/health/fix', { action: 'hooks:' + id });
      await refresh();
      loadHealth(true).catch(() => {});
    }));
    if (installed && id === 'claude') actions.append(el('span', {}, t('Hooks installed')));
    if (installed && id === 'codex') {
      if (!review) actions.append(t('Cannot verify hooks. Check /hooks in Codex.'));
      else if (!review.pending) actions.append(el('span', {}, t('Hooks trusted')));
      else {
        const approve = el('input', { type: 'checkbox' });
        const trust = button(t('Trust reviewed hooks'), async () => {
          if (!approve.checked) return;
          await request('trust', id, review.digest);
          await refresh();
          loadHealth(true).catch(() => {});
        }, true);
        trust.disabled = true;
        approve.onchange = () => { trust.disabled = !approve.checked; };
        detail.append(el('details', {},
          el('summary', {}, t('Review {n} pending hooks', { n: review.pending })),
          el('p', { className: 'note' }, t('Codex will run this local command for the events below. The board can receive session content and answer permission requests.')),
          el('pre', {}, review.path + '\n' + review.command),
          el('ul', {}, review.hooks.map(h => el('li', {}, h.name + ' · ' + h.timeout + 's · ' + h.trustStatus))),
          el('label', {}, approve, ' ', t('I reviewed this command and these events.')), el('div', {className:'actions'}, trust)));
      }
    }
    return detail;
  }
  let generation = 0;
  async function refresh() {
    const n = ++generation;
    note.textContent = t('Checking this machine…');
    const rows = await request('list');
    if (n !== generation) return;
    list.replaceChildren(...rows.map(card));
    note.textContent = '';
  }
  dialog.replaceChildren(el('article', {},
    el('div', {className:'connection-row'}, el('h3', {id:'connections-title'}, t('Connections')), button(t('Close'), () => dialog.close())),
    el('p', {className:'note'}, t('Sign in through official CLIs. Passwords stay with each provider. Hook access is a separate choice.')),
    list, note, button(t('Check again'), refresh)));
  dialog.showModal();
  prefs.set('connections-seen', '1');
  refresh().catch(err => { note.textContent = err.message; });
};

$('#settings').onclick = () => {
  const dialog = $('#settings-dialog');
  const article = $('article', dialog);
  const pick = el('select', { id: 'lang-select', onchange: (e) => { setLangPref(e.target.value); location.reload(); } },
    ...[['auto', t('Follow system')], ['en', 'English'], ['zh', '简体中文']].map(([value, label]) => el('option', { value, textContent: label, selected: value === langPref() })));
  const cli = () => health?.cli || 'session-board';
  const healthBox = el('section', { className: 'settings-part' });
  const showHealth = () => healthBox.replaceChildren(
    el('h4', {}, t('Health'), el('button', { type: 'button', className: 'mini', textContent: t('Check again'), onclick: async (e) => {
      e.currentTarget.disabled = true;
      await loadHealth(true).catch(() => {});
      showHealth();
    } })),
    // What needs a look comes first; what passes is folded away.
    ...(!health ? [el('p', { className: 'note', textContent: t('Checking this machine…') })] : [
      health.checks.some((c) => c.status !== 'ok') && checkList(health.checks.filter((c) => c.status !== 'ok'), showHealth),
      health.checks.some((c) => c.status === 'ok') && el('details', {},
        el('summary', { textContent: t('{n} checks pass', { n: health.checks.filter((c) => c.status === 'ok').length }) }),
        checkList(health.checks.filter((c) => c.status === 'ok'), showHealth)),
    ]),
    el('p', { className: 'note', textContent: t('These checks only look. The full round trip (a test event, a held permission request, the command bridge) runs from a terminal:') }),
    command(`${cli()} doctor`));
  const command = (cmd) => el('div', { className: 'fixes' }, el('code', { textContent: cmd }), el('button', { type: 'button', className: 'mini', textContent: t('Copy'), onclick: (e) => copy(cmd, e.currentTarget) }));
  const importButton = el('button', { type: 'button', textContent: t('Import history'), onclick: async (e) => {
    const button = e.currentTarget;
    button.disabled = true;
    try {
      const out = await call('/api/backfill', { days: 7 });
      button.textContent = out.imported ? t('Imported {n}', { n: out.imported }) : t('No new past sessions');
    } catch (err) {
      button.textContent = err.message;
    }
  } });
  let notifyBox = el('section', { className: 'settings-part' }, el('h4', { textContent: t('Phone notifications') }));
  const showNotify = (view, said) => {
    const next = notifySettings(view, showNotify);
    if (said) $('[role="status"]', next).textContent = said;
    notifyBox.replaceWith(next);
    notifyBox = next;
  };
  const advanced = () => el('details', { className: 'settings-part advanced' },
    el('summary', { textContent: t('Advanced') }),
    el('h4', { textContent: t('Past sessions') }),
    el('p', { className: 'note', textContent: t('On first start the board imports the last 7 days by itself. Import again to pick up sessions that ran while the hooks were not installed.') }),
    el('div', { className: 'actions' }, importButton),
    el('h4', { textContent: t('Triage agent (optional, spends your usage)') }),
    el('p', { className: 'note', textContent: t('An agent pre-reads the queue and writes a one-line note and suggestion on each item. It runs on your own agent account and uses your quota on every batch, which is why it only runs while you keep this command going. It can write notes, never decide.') }),
    command(`${cli()} triage --model haiku`),
    el('h4', { textContent: t('Let agents read the board (MCP)') }),
    el('p', { className: 'note', textContent: t('Read-only: an agent can see who is waiting and wait for another session to finish. Deciding stays here.') }),
    command(`claude mcp add session-board -- ${cli()} mcp`));
  let advancedBox = advanced();
  article.replaceChildren(
    el('h3', { id: 'settings-title', textContent: t('Settings') }),
    healthBox,
    notifyBox,
    el('section', { className: 'settings-part' },
      el('h4', { textContent: t('Language') }),
      el('label', { className: 'setting' }, el('span', { textContent: t('Language') }), pick),
      el('p', { className: 'note', textContent: t('Language changes apply right away. “Follow system” uses your browser’s language: Chinese if it is Chinese, English otherwise.') })),
    advancedBox,
    el('div', { className: 'actions' }, el('button', { type: 'button', textContent: t('Close'), onclick: () => dialog.close() })));
  showHealth();
  dialog.showModal();
  call('/api/settings').then((v) => showNotify(v)).catch((err) => notifyBox.append(el('p', { className: 'note', textContent: err.message })));
  if (!health || Date.now() + skew - health.at > 15_000) {
    loadHealth().then(() => {
      showHealth();
      // Commands in the advanced part use the CLI as it runs here.
      if (!advancedBox.open) { const next = advanced(); advancedBox.replaceWith(next); advancedBox = next; }
    }).catch(() => {});
  }
};

for (const id of ['notify', 'sound']) {
  const box = $(`#${id}`);
  box.checked = prefs.get(id) === '1';
  box.onchange = async () => {
    if (id === 'notify' && box.checked && Notification.permission !== 'granted') {
      box.checked = (await Notification.requestPermission()) === 'granted';
    }
    if (id === 'sound' && box.checked) beep();
    prefs.set(id, box.checked ? '1' : '0');
  };
}
// Tell the hub whether anyone is looking, so it knows when to push to a phone.
const pageId = Math.random().toString(36).slice(2, 12);
const presence = () => fetch(api('/api/presence'), {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ visible: !document.hidden, page: pageId }), keepalive: true,
}).catch(() => {});
document.addEventListener('visibilitychange', presence);
setInterval(() => !document.hidden && presence(), 30_000);
presence();

// A link from a notification opens that session: /#<session key>
// A link cut short ("#abc%") must not take the whole page down.
const hashKey = () => { try { return decodeURIComponent(location.hash.slice(1)) || null; } catch { return null; } };
let wanted = hashKey();
addEventListener('hashchange', () => { wanted = hashKey(); render(); });

translatePage();
loadHealth().catch(() => {}); // marks ⚙ when a check fails
setView(['board', 'office', 'delivery'].includes(prefs.get('view')) ? prefs.get('view') : 'inbox');
setInterval(tickAges, 5000); // waiting timers tick without re-rendering anything // keep timers ticking
$('#legend').replaceChildren(...legend());
connect();
