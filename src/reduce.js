import { createHash } from 'node:crypto';

export const promptHash = text => createHash('sha256').update(text).digest('hex');
// Pure state machine: (session | undefined, event) -> session.
// Everything the UI shows is derived from the event log through this function,
// so the projection can be rebuilt at any time by replaying the log (the store
// does this on start, from its last snapshot).

// The working tree as it was when the latest turn began: the snapshot taken
// at its prompt, or else the one taken when the turn before it ended.
export const turnBase = (s) => s.turn_trees?.[s.turns]?.start || s.turn_trees?.[s.turns - 1]?.end || null;

export const STATES = ['working', 'needs_input', 'review', 'idle', 'failed', 'unknown', 'unobserved', 'ended'];

// Events that mean "the human has seen / handled the pending request".
const QUESTION_TOOLS = new Set(['AskUserQuestion', 'request_user_input']);

const clip = (s, n) => {
  if (typeof s !== 'string') return s == null ? null : clip(JSON.stringify(s), n);
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
};

export function sessionKey(ev) {
  return `${ev.agent}:${ev.session_id}`;
}

function blank(ev) {
  return {
    key: sessionKey(ev),
    agent: ev.agent,
    session_id: ev.session_id,
    host: ev.host || 'local',
    runtime: ev.runtime || 'local',
    cwd: ev.cwd || null,
    repo: null,
    branch: null,
    title: null,
    // `phase` is the agent's own lifecycle. `requests` are the open questions
    // it has put to the human. `state` is derived from both: any open request
    // means needs_input, and resolving the last one falls back to the phase.
    phase: 'idle',
    phase_since: ev.ts,
    requests: [], // { id, kind: 'permission' | 'question', tool, detail, ts }
    auto_allow: [], // tools the human told the board to approve for this session
    files: [], // files this session's edit tools were pointed at
    start_head: null, // commit the working tree was on when first seen
    settled: null, // why the hub closed a review on its own ('merged')
    pr_alert: null, // the PR problem already raised, so it is raised once
    // Filing is kept apart from state: these record what the human did with
    // the session, not what the agent is doing.
    seen_ts: 0, // when the human last looked at it
    terminal_ts: 0, // when the human last acted in the session's own UI (typed a prompt, answered a request there)
    snoozed_until: null, // out of the queue until then, unless it needs them sooner
    acked: null, // { phase, since } before the last acknowledgement, for undo
    outgoing: null, // { text, via, ts } a reply sent from the board, not yet confirmed received
    queued: [], // messages waiting to be handed over by a hook when its turn ends
    stop_requested: false, // the human asked it to stop; the next hook tells it
    cloud_id: null, // the vendor's id for a cloud session
    url: null, // where to open it in the vendor's own UI
    activity: null, // what a cloud session says it is doing right now
    tip: null, // commit its branch points at (cloud sessions known through git)
    commits: [], // its recent commits: { sha, ts, subject }
    ahead: null, behind: null, // commits it has that the default branch lacks, and the reverse
    base_branch: null, // the repository's default branch
    base_conflicts: null, // files that would conflict merging into the default branch ([] = clean, null = unknown)
    rebase_alert: null, // 'due' | 'open' | 'dismissed': the default branch moved and its branch now conflicts
    rebase_ts: 0, // when that was first noticed
    opened_pr: false, // it ran the command that opens a pull request
    git_recent: false, // committed within the "recently active" window
    listed: false, // seen in the vendor's session list (which knows its state better than git does)
    last_commit_ts: 0, // newest commit on its branch, for sessions known through git
    hooked: false, // its own hooks report to us (so a coarse cloud listing must not drive its state)
    task_reason: null, // why task_manual was set: 'parent' when a parent session spawned it
    repo_id: null, // what identifies the repository across worktrees (remote, or the shared git dir)
    task_manual: null, // another session's key (joined by hand) or 'solo' (pulled out by hand)
    triage: null, // { for, summary, suggestion, ts } a triage agent's note on what is currently open
    first_prompt: null, // what was originally asked, for coming back to a session cold
    title_manual: false, // the human named it; do not rename it for them
    compactions: 0, // times the agent's context was compacted
    baseline: null, // commit-ish of the working tree when the session was first seen
    turn_trees: {}, // turn number -> { start, end }: working-tree snapshots { tree, untracked, ts } around the last two turns
    checks: [], // recent test / lint / type / build runs: { kind, cmd, ok, ts }
    last_edit_ts: 0, // last time an edit tool ran, to tell "tests passed" from "tests passed, then more edits"
    viewed: {}, // file -> content hash the human marked as reviewed
    pr: null, // { number, url, title, state: open|merged|closed, draft, checks, review, base, head_sha }
    github: null, // "owner/repo", when a sender tells us (cloud sessions)
    tmux: null, // { socket, pane } when the agent runs inside tmux
    state: 'idle',
    since: ev.ts,
    waiting: null, // the oldest open request, for display
    usage: null, // { model, context_tokens, output_tokens, cost_usd }
    transcript: null,
    background: 0,
    subagents: 0,
    helpers: [], // the latest subagents: { id, type, since, ended, tool, message }, running ones first to stay
    current_tool: null,
    open_tool: null, // { tool, ts } a tool call whose start was reported and whose end was not yet
    last_prompt: null,
    last_message: null,
    error: null,
    turns: 0,
    created_ts: ev.ts,
    last_event_ts: ev.ts,
    archived: false,
    muted: false, // the human asked not to be interrupted by it (it still queues, without push or sound)
    permission_mode: null, // what its own hooks report: default | acceptEdits | plan | auto | dontAsk | bypassPermissions
    helpers_pending: false, // its turn ended while subagents were still running
  };
}

function enter(s, phase, ts) {
  if (s.phase !== phase) {
    s.phase = phase;
    s.phase_since = ts;
  }
  if (phase !== 'failed' && phase !== 'unknown') s.error = null;
  if (phase !== 'working') {
    s.current_tool = null;
    s.open_tool = null;
  }
}

// Open a request, merging the duplicate reports one prompt produces
// (PreToolUse/PermissionRequest carry the tool, Notification does not).
// `full` is the whole command when `detail` had to be cut for the card: the
// risk check reads all of it, and the card shows how it ends.
const TAIL = 200;
function open(s, ts, kind, tool, detail, id, questions, full = detail, use = null) {
  const clipped = typeof full === 'string' && typeof detail === 'string' && full.length > detail.length;
  const risky = kind === 'permission' && isRisky(full);
  // Two requests that each carry their own id are two requests, however alike
  // they look: merging them would leave the second one unanswerable.
  const same = s.requests.find(
    (r) => r.kind === kind && !(id && r.id && r.id !== id) && !(use && r.use && r.use !== use)
      && (!tool || !r.tool || (r.tool === tool && (!detail || !r.detail || r.detail === detail))),
  );
  if (same) {
    same.tool ??= tool ?? null;
    same.detail ??= detail ?? null;
    same.id ??= id ?? null;
    same.use ??= use ?? null;
    same.questions ??= questions ?? null;
    if (risky) same.risky = true;
    if (clipped && !same.clipped) Object.assign(same, { clipped: true, tail: full.slice(-TAIL) });
    return;
  }
  s.requests.push({
    id: id ?? null, kind, tool: tool ?? null, detail: detail ?? null, ts, questions: questions ?? null,
    risky, ...(use ? { use } : {}),
    ...(clipped ? { clipped: true, tail: full.slice(-TAIL) } : {}),
  });
}

// Resolve the oldest open request that matches. A request reported without a
// tool name (bare notification) is resolved by anything.
function resolve(s, { id, kind, tool } = {}) {
  const i = s.requests.findIndex((r) =>
    id ? r.id === id : (!kind || r.kind === kind) && (!tool || !r.tool || r.tool === tool),
  );
  if (i >= 0) s.requests.splice(i, 1);
  return i >= 0;
}

// The request a finished tool call answered. Only a permission or a question
// is about a tool call; a pull request or a rebase alert never is. With the
// call's own id on both sides that decides it; without, the same tool with the
// same input, so a parallel call of the same tool leaves the other one open.
export function finishedRequest(requests, d, detailOf = (r) => summarizeToolInput(d.tool, d.input)) {
  return requests.findIndex((r) => {
    if (r.kind !== 'permission' && r.kind !== 'question') return false;
    if (d.use && r.use) return r.use === d.use;
    if (!r.tool) return r.kind === 'permission' && !requests.some((o) => o !== r && o.tool === d.tool);
    if (r.tool !== d.tool) return false;
    const detail = d.input === undefined ? null : detailOf(r);
    return !r.detail || detail == null || r.detail === detail;
  });
}

// A cloud session known only through git: what its commits and pull request
// allow us to say. Git shows what it did and when, never that it is waiting.
function gitState(s, ts) {
  if (s.pr?.state === 'merged') {
    if (s.phase !== 'idle') enter(s, 'idle', ts);
    s.settled = 'merged';
    s.activity = null;
  } else if (s.git_recent) {
    enter(s, 'working', ts);
    s.activity = null;
  } else if (s.pr?.state === 'open' && !s.pr.draft && s.reviewed_tip !== s.tip) {
    // It opened a pull request and went quiet: there is something to review
    // (unless the human already accepted exactly this commit).
    if (s.phase !== 'review') enter(s, 'review', ts);
    s.activity = null;
  } else {
    if (s.phase !== 'idle' && s.phase !== 'ended') enter(s, 'idle', ts);
    s.activity = 'quiet';
  }
}

// What is wrong with a pull request that the human should hear about, if anything.
export function prProblem(pr) {
  if (!pr || pr.state !== 'open') return null;
  const parts = [pr.checks === 'failing' && 'checks', pr.review === 'changes_requested' && 'review'].filter(Boolean);
  return parts.length ? parts.join('+') : null;
}
export const prAlertKey = (pr) => (prProblem(pr) ? `${pr.number}:${pr.head_sha || ''}:${prProblem(pr)}` : null);

// A fresh answer to "would its branch merge cleanly into the default branch?".
// Raised once, when the default branch moved under it and a branch that was
// clean (or not yet checked) now conflicts; cleared when it is clean again.
function noteBase(s, conflicts, moved, ts) {
  const was = s.base_conflicts;
  s.base_conflicts = Array.isArray(conflicts) ? conflicts.slice(0, 12) : null;
  if (!s.base_conflicts?.length) s.rebase_alert = null;
  else if (moved && !was?.length) {
    s.rebase_alert = 'due';
    s.rebase_ts = ts;
  }
}

function derive(s) {
  const first = s.requests[0];
  if (first) {
    s.state = 'needs_input';
    s.since = first.ts;
    s.waiting = { id: first.id, kind: first.kind, tool: first.tool, detail: first.detail, questions: first.questions, risky: !!first.risky, ...(first.clipped ? { clipped: true, tail: first.tail } : {}) };
  } else {
    s.state = s.phase;
    s.since = s.phase_since;
    s.waiting = null;
  }
  return s;
}

// The structured form of a multiple-choice question, bounded for storage.
function questionsOf(input) {
  if (!Array.isArray(input?.questions)) return null;
  return input.questions.slice(0, 8).map((q) => ({
    question: clip(String(q.question ?? ''), 400),
    header: q.header ? clip(String(q.header), 60) : null,
    multiSelect: !!q.multiSelect,
    options: (Array.isArray(q.options) ? q.options : []).slice(0, 12).map((o) => ({
      label: clip(String(o.label ?? o), 120),
      description: o.description ? clip(String(o.description), 300) : null,
    })),
  }));
}

// Commands that deserve a second look. This is a highlighter, not a security
// boundary: it only decides what is kept out of batch approval and standing
// rules, so that those shortcuts are never the way something drastic gets in.
const RISKY = [
  /\brm\s+(-[a-z]*\s+)*-[a-z]*[rf]/i, /\bsudo\b/, /--force\b|\s-f\b.*\bpush\b|\bpush\b.*\s-f\b/, /\|\s*(ba|z|k)?sh\b/,
  /\bmkfs\b|\bdd\s+if=/, /\bdrop\s+(table|database|schema)\b/i, /\btruncate\s+table\b/i, /\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f)/,
  /\bchmod\s+-R\b|\bchown\s+-R\b/, />\s*\/dev\/(sd|nvme|disk)/, /\b(shutdown|reboot)\b/, /\bkubectl\s+delete\b|\bterraform\s+(destroy|apply)\b/,
  /\bcurl\b.*\|\s*\w*sh\b|\bwget\b.*\|\s*\w*sh\b/, /\bgh\s+pr\s+merge\b|\bnpm\s+publish\b/,
  // Pushes that overwrite or delete what is on the remote without saying
  // --force: "+main", ":main", --delete, --mirror, --prune.
  /\bgit\s+push\b.*\s(\+\S|:\S|--delete\b|-d\b|--mirror\b|--prune\b)/, /\bgit\s+branch\s+(-[a-zA-Z]*D|--delete\s+--force)\b/,
  /\bgh\s+(repo|release)\s+delete\b/,
];
export const isRisky = (detail) => typeof detail === 'string' && RISKY.some((re) => re.test(detail));

// Commands that are evidence about the work: did it run the tests, did they pass.
const CHECKS = [
  ['test', /\b(pytest|jest|vitest|mocha|rspec|phpunit|playwright|cypress|go test|cargo test|dotnet test|ctest|(npm|pnpm|yarn|bun)( run)? test\w*|make (test|check)|tox|unittest)\b/],
  ['types', /\b(tsc|mypy|pyright|typecheck|type-check|cargo check)\b/],
  ['lint', /\b(eslint|ruff|flake8|pylint|rubocop|clippy|biome|golangci-lint|(npm|pnpm|yarn|bun)( run)? lint\w*|prettier --check)\b/],
  ['build', /\b((npm|pnpm|yarn|bun)( run)? build\w*|cargo build|go build|make( all)?$|gradle build|mvn (package|verify)|vite build|next build)\b/],
];
export const checkKind = (command) => (typeof command === 'string' ? (CHECKS.find(([, re]) => re.test(command)) || [null])[0] : null);

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const MAX_FILES = 300;
const MAX_HELPERS = 12;

// `limit` is how much a card shows. Rules are matched with no limit (Infinity),
// so nothing past the cut can ride along on a rule meant for its first part.
export function summarizeToolInput(tool, input, limit = 400) {
  if (input == null) return null;
  if (typeof input === 'string') return clip(input, limit);
  if (typeof input.command === 'string') return clip(input.command, limit);
  if (Array.isArray(input.command)) return clip(input.command.join(' '), limit);
  if (typeof input.file_path === 'string') return input.file_path;
  if (typeof input.path === 'string') return input.path;
  if (typeof input.url === 'string') return input.url;
  if (Array.isArray(input.questions)) {
    return clip(input.questions.map((q) => q.question).filter(Boolean).join(' / '), limit);
  }
  if (typeof input.question === 'string') return clip(input.question, limit);
  if (typeof input.description === 'string') return clip(input.description, limit);
  return clip(JSON.stringify(input), limit);
}

export function reduce(prev, ev) {
  const s = prev ? { ...prev, requests: prev.requests.map((r) => ({ ...r })), queued: [...prev.queued], auto_allow: [...prev.auto_allow], files: [...prev.files], checks: [...prev.checks], viewed: { ...prev.viewed } } : blank(ev);
  const d = ev.data || {};
  const ts = ev.ts;
  s.last_event_ts = ts;
  if (ev.cwd && !s.cwd) s.cwd = ev.cwd;
  if (ev.transcript) s.transcript = ev.transcript;
  if (ev.host && s.host === 'local') s.host = ev.host;
  if (ev.cloud_id && !s.cloud_id) {
    s.cloud_id = ev.cloud_id;
    s.url = `https://claude.ai/code/session_${ev.cloud_id}`;
    s.host = 'claude-cloud';
    s.runtime = 'cloud';
  }
  if (ev.runtime) s.runtime = ev.runtime;
  if (ev.permission_mode) s.permission_mode = ev.permission_mode;
  // Any sign of life un-archives a session, except the human's own actions.
  if (!ev.type.startsWith('human.') && !['session.ended', 'session.lost', 'session.imported', 'session.settled', 'meta.updated', 'usage.updated', 'pr.updated', 'rule.added', 'rule.removed', 'request.resolved', 'reply.sent', 'task.assigned', 'triage.noted', 'cloud.snapshot', 'cloud.branch', 'cloud.branch.gone', 'codex.thread', 'files.attributed', 'context.compacted', 'base.checked'].includes(ev.type)) s.archived = false;

  const working = () => enter(s, 'working', ts);
  // The turn or the session ended: no helper of it runs on.
  const stopHelpers = () => { if (s.helpers?.some((h) => !h.ended)) s.helpers = s.helpers.map((h) => (h.ended ? h : { ...h, ended: ts })); };
  // A reply waiting for the turn to end is handed over by the Stop hook of the
  // process it was written for. Once that process is gone it must not wait for
  // the next one: a session resumed a day later would get it as a fresh order.
  const dropQueued = () => {
    const fail = (r) => r.via === 'hook' && r.state === 'submitted' ? { ...r, state: 'failed', reason: 'The session ended before the reply was handed over', confirmed: ts } : r;
    if (s.dispatchHistory) s.dispatchHistory = s.dispatchHistory.map(fail);
    if (s.dispatch) s.dispatch = fail(s.dispatch);
    s.queued = [];
    if (s.outgoing?.via === 'hook') s.outgoing = null;
  };

  switch (ev.type) {
    case 'session.started':
      // A new process for this session (resumed, or started again): what was
      // queued for the old one is not handed to it.
      if (prev && (d.source === 'resume' || d.source === 'startup')) dropQueued();
      if (d.title && !s.title) s.title = clip(d.title, 120);
      s.tmux = d.tmux || null;
      // A resumed/forked session waits for a prompt; compaction happens mid-turn.
      if (d.source !== 'compact' && (s.phase === 'ended' || s.phase === 'unknown' || !prev)) {
        s.requests = [];
        enter(s, 'idle', ts);
      }
      break;

    case 'session.imported':
      // Found in the agent's own history files, not seen live. We know what it
      // was about, not whether anything is still running.
      if (d.title) s.title = clip(d.title, 120);
      if (d.last_prompt) s.last_prompt = clip(d.last_prompt, 600);
      if (d.last_message) s.last_message = clip(d.last_message, 1200);
      if (d.branch) s.branch = d.branch;
      if (d.repo) s.repo = d.repo;
      s.turns = d.turns || s.turns;
      s.imported = true;
      enter(s, 'ended', ts);
      break;

    case 'prompt.submitted': {
      // "Sent" is not "received": a reply from the board counts as delivered
      // only when the agent's own hook reports that very prompt.
      const hash = !d.via && s.dispatch && typeof d.prompt === 'string' && promptHash(d.prompt);
      const matches = r => hash && ['sending','submitted','uncertain'].includes(r.state) &&
        (r.hash ? r.hash === hash : r.text.length < 600 && r.text === d.prompt);
      // A delayed receipt belongs to the oldest outstanding matching message.
      const earlier = s.dispatchHistory?.find(matches);
      if (earlier) {
        s.dispatchHistory = s.dispatchHistory.map(r => r === earlier ? { ...r, state:'received', confirmed:ts } : r);
        if (s.outgoing?.id === earlier.id) s.outgoing = null;
      } else if (s.dispatch && matches(s.dispatch)) {
        s.dispatch = { ...s.dispatch, state: 'received', confirmed: ts };
        s.outgoing = null;
      } else if (!s.dispatch && s.outgoing && d.prompt === s.outgoing.text) s.outgoing = null;
      else s.terminal_ts = ts; // typed in the session's own terminal, not sent from the board
      s.turns += 1;
      s.helpers_pending = false;
      // A SubagentStop that never came would otherwise keep every later turn
      // from reaching review; whatever helpers really run report again.
      s.subagents = 0;
      stopHelpers();
      s.last_prompt = clip(d.prompt, 600);
      if (!s.title && d.prompt) s.title = clip(String(d.prompt).split('\n')[0], 120);
      if (!s.first_prompt && d.prompt) s.first_prompt = clip(d.prompt, 600);
      s.background = 0;
      s.settled = null;
      s.open_tool = null;
      s.requests = []; // the human is at the keyboard: nothing is pending
      if (s.rebase_alert) s.rebase_alert = 'dismissed';
      working();
      break;
    }

    case 'tool.started':
      if (QUESTION_TOOLS.has(d.tool)) {
        open(s, ts, 'question', d.tool, summarizeToolInput(d.tool, d.input), null, questionsOf(d.input), undefined, d.use);
      } else {
        s.current_tool = { tool: d.tool, detail: summarizeToolInput(d.tool, d.input) };
        if (d.helper && s.helpers?.some((h) => h.id === d.helper)) {
          s.helpers = s.helpers.map((h) => (h.id === d.helper ? { ...h, tool: clip(`${d.tool || ''} ${s.current_tool.detail || ''}`.trim(), 160) } : h));
        }
        s.open_tool = { tool: d.tool ?? null, ts };
      }
      // Remember which files this session set out to change, so review can
      // show its own work apart from everything else in the working tree.
      if (EDIT_TOOLS.has(d.tool)) {
        const file = d.input?.file_path || d.input?.notebook_path;
        if (typeof file === 'string' && !s.files.includes(file) && s.files.length < MAX_FILES) s.files.push(file);
        s.last_edit_ts = ts;
      } else {
        // Codex edits through apply_patch, as a tool of its own or a shell command.
        const text = typeof d.input === 'string' ? d.input : typeof d.input?.command === 'string' ? d.input.command
          : Array.isArray(d.input?.command) ? d.input.command.join(' ') : typeof d.input?.input === 'string' ? d.input.input : '';
        if (d.tool === 'apply_patch' || /^\s*apply_patch\b/.test(text)) {
          for (const m of text.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)) {
            const f = m[1].trim();
            const file = f.startsWith('/') || !s.cwd ? f : `${s.cwd}/${f}`;
            if (!s.files.includes(file) && s.files.length < MAX_FILES) s.files.push(file);
          }
          s.last_edit_ts = ts;
        }
        if (/\bgh\s+pr\s+create\b/.test(text)) s.opened_pr = true;
      }
      working();
      break;

    case 'tool.finished':
      // Only the tool a request was about resolves it; parallel tool calls
      // (e.g. from subagents) leave other requests open.
      // A request still open here was not decided on the board (that, or a
      // rule, resolves it first): the human answered in the agent's own UI.
      {
        const i = finishedRequest(s.requests, d);
        if (i >= 0) { s.requests.splice(i, 1); s.terminal_ts = ts; }
      }
      if (!s.open_tool || !d.tool || s.open_tool.tool === d.tool) s.open_tool = null;
      // Keep the last few runs of anything that checks the work.
      if (d.ok !== undefined) {
        const cmd = typeof d.input?.command === 'string' ? d.input.command : Array.isArray(d.input?.command) ? d.input.command.join(' ') : null;
        const kind = checkKind(cmd);
        if (kind) s.checks = [...s.checks.filter((c) => c.kind !== kind || c.cmd !== clip(cmd, 160)), { kind, cmd: clip(cmd, 160), ok: !!d.ok, ts }].slice(-6);
      }
      working();
      break;

    case 'files.attributed':
      // Files that changed while one of this session's shell commands ran.
      if (d.files?.length) s.last_edit_ts = ts;
      for (const f of d.files || []) if (!s.files.includes(f) && s.files.length < MAX_FILES) s.files.push(f);
      break;

    case 'context.compacted':
      s.compactions += 1;
      break;

    case 'permission.requested':
      if (QUESTION_TOOLS.has(d.tool)) {
        // A question tool asks through the permission channel: same request,
        // now with an id the board can answer.
        open(s, ts, 'question', d.tool, summarizeToolInput(d.tool, d.input), d.request_id, questionsOf(d.input), undefined, d.use);
      } else if (d.tool || !s.requests.length) {
        // A bare "needs your permission" notice adds nothing to an open request.
        open(s, ts, 'permission', d.tool, summarizeToolInput(d.tool, d.input), d.request_id, null, summarizeToolInput(d.tool, d.input, Infinity), d.use);
      }
      working();
      break;

    case 'permission.denied':
      resolve(s, { kind: 'permission', tool: d.tool });
      break;

    case 'question.asked':
      open(s, ts, 'question', d.tool ?? null, clip(d.message, 400));
      break;

    case 'request.resolved':
      if (d.all) s.requests = [];
      else if (resolve(s, { id: d.id, kind: d.kind, tool: d.tool }) && !d.by) s.terminal_ts = ts; // reported by the agent, not decided here
      break;

    case 'rule.added':
      if (d.tool && !s.auto_allow.includes(d.tool)) s.auto_allow.push(d.tool);
      break;

    case 'rule.removed':
      s.auto_allow = s.auto_allow.filter((t) => t !== d.tool);
      break;

    case 'turn.completed':
      if (d.message) s.last_message = clip(d.message, 1200);
      s.background = d.background || 0;
      s.requests = [];
      s.open_tool = null;
      // With background work or subagents still running the agent is not done:
      // the main loop can stop while its helpers carry on. Otherwise "agent
      // says done" is not "human accepted": park for review.
      s.helpers_pending = s.background === 0 && s.subagents > 0;
      enter(s, s.background > 0 || s.subagents > 0 ? 'working' : 'review', ts);
      break;

    case 'turn.failed':
      if (d.message) s.last_message = clip(d.message, 1200);
      s.requests = [];
      // Helpers do not outlive a failed or interrupted turn; a count left over
      // (a missed SubagentStop) would keep every later turn out of review.
      s.subagents = 0;
      stopHelpers();
      s.helpers_pending = false;
      enter(s, 'failed', ts);
      s.error = clip(d.error || 'unknown error', 300);
      s.rate_limited = /rate_limit|quota|billing|account_on_hold/.test(String(d.error));
      break;

    case 'turn.interrupted':
      // The human stopped it themselves; nothing to tell them.
      s.terminal_ts = ts;
      s.requests = [];
      s.subagents = 0;
      stopHelpers();
      s.helpers_pending = false;
      enter(s, 'idle', ts);
      break;

    case 'subagent.started':
      s.subagents += 1;
      // Each helper on its own, so the drawer can say which one is still
      // running and what it is doing, not only "+3 helpers".
      s.helpers = [...(s.helpers || []), { id: d.helper || null, type: clip(d.agent_type || '', 60) || null, since: ts, ended: null, tool: null, message: null }].slice(-MAX_HELPERS);
      working();
      break;

    case 'subagent.stopped': {
      s.subagents = Math.max(0, s.subagents - 1);
      const list = [...(s.helpers || [])];
      // The one named, else the oldest still running of that type, else the oldest still running.
      const i = [(h) => d.helper && h.id === d.helper, (h) => !h.ended && d.agent_type && h.type === d.agent_type, (h) => !h.ended]
        .map((f) => list.findIndex((h) => !h.ended && f(h))).find((n) => n >= 0) ?? -1;
      if (i >= 0) { list[i] = { ...list[i], ended: ts, message: d.message ? clip(d.message, 400) : list[i].message }; s.helpers = list; }
      // The turn already ended and the last helper just finished: now it is done.
      if (s.helpers_pending && s.subagents === 0 && s.phase === 'working') {
        s.helpers_pending = false;
        enter(s, 'review', ts);
      }
      break;
    }

    case 'session.ended':
      dropQueued();
      s.helpers_pending = false;
      s.subagents = 0;
      stopHelpers();
      s.background = 0;
      s.requests = [];
      s.stop_requested = false;
      // Keep unreviewed results and failures visible after the process exits.
      if (s.phase !== 'review' && s.phase !== 'failed') enter(s, 'ended', ts);
      s.exited = true;
      s.tmux = null;
      break;

    case 'session.lost':
      // Reconciliation found no live agent process behind a session we showed
      // as active. Say so rather than keep claiming it is working.
      dropQueued();
      s.requests = [];
      s.subagents = 0;
      stopHelpers();
      s.background = 0;
      s.helpers_pending = false;
      enter(s, 'unknown', ts);
      s.error = clip(d.reason || 'agent process not found', 300);
      s.exited = true;
      s.tmux = null;
      break;

    case 'human.acknowledged':
      // Dismissing a PR alert is its own act: the work itself stays in review.
      if (s.requests.some((r) => r.kind === 'pr' || r.kind === 'rebase')) {
        s.requests = s.requests.filter((r) => r.kind !== 'pr' && r.kind !== 'rebase');
        if (s.rebase_alert) s.rebase_alert = 'dismissed';
      } else if (['review', 'failed', 'unknown'].includes(s.phase)) {
        s.acked = { phase: s.phase, since: s.phase_since, error: s.error };
        s.reviewed_tip = s.tip || null;
        enter(s, s.exited ? 'ended' : 'idle', ts);
      }
      break;

    case 'human.unacknowledged': // undo
      if (s.acked && (s.phase === 'idle' || s.phase === 'ended')) {
        s.phase = s.acked.phase;
        s.phase_since = s.acked.since;
        s.error = s.acked.error;
        s.acked = null;
      }
      break;

    case 'human.archived':
      s.archived = true;
      break;

    case 'human.unarchived':
      s.archived = false;
      break;

    case 'human.seen':
      s.seen_ts = ts;
      break;

    case 'human.unseen':
      s.seen_ts = 0;
      break;

    case 'human.snoozed':
      s.snoozed_until = Number(d.until) || null;
      break;

    case 'human.unsnoozed':
      s.snoozed_until = null;
      break;

    case 'human.muted':
      s.muted = true;
      break;

    case 'human.unmuted':
      s.muted = false;
      break;

    case 'task.assigned':
      s.task_manual = d.task || null;
      s.task_reason = d.reason || null;
      break;

    case 'cloud.branch': {
      // Seen through git: a claude/ branch whose commits name this session.
      s.runtime = 'cloud';
      if (d.url) s.url = d.url;
      if (d.repo && !s.repo) s.repo = d.repo;
      if (d.repo_id && !s.repo_id) s.repo_id = d.repo_id;
      if (d.github) s.github = d.github;
      if (d.branch) s.branch = d.branch;
      s.tip = d.tip || s.tip;
      s.last_commit_ts = d.ts || s.last_commit_ts;
      s.commits = Array.isArray(d.commits) ? d.commits.slice(0, 15) : s.commits;
      s.ahead = d.ahead ?? null;
      s.behind = d.behind ?? null;
      s.base_branch = d.base || s.base_branch;
      noteBase(s, d.conflicts, !!d.base_moved, ts);
      s.git_recent = !!d.recent;
      // The branch is the record of what it changed: better than anything else we have for a cloud session.
      if (Array.isArray(d.files) && !s.cwd) s.files = d.files.slice(0, MAX_FILES);
      // Its name: the PR title when there is one (it may have arrived before the branch was found), else the commit subject.
      if (!s.title_manual && !s.listed && !s.hooked && (s.pr?.title || d.subject)) s.title = clip(s.pr?.title || d.subject, 120);
      if (s.hooked || s.listed) break; // better sources decide its state
      s.last_message = clip(d.subject, 1200);
      gitState(s, ts);
      break;
    }

    case 'cloud.branch.gone':
      // Its branch is no longer on the remote: merged and deleted, or dropped.
      s.git_recent = false;
      if (s.hooked || s.listed) break;
      s.requests = s.requests.filter((r) => r.kind !== 'pr');
      s.rebase_alert = null;
      if (s.pr?.state === 'merged') { enter(s, 'idle', ts); s.settled = 'merged'; } else enter(s, 'ended', ts);
      s.activity = 'gone';
      break;

    case 'human.managed': {
      s.managed = d.run;
      s.branch = d.branch;
      s.client = 'exec';
      s.title ||= clip(d.prompt, 120);
      s.last_prompt = d.prompt;
      s.exited = d.status !== 'running';
      if (!s.exited) {
        if (!s.hooked) s.turns++;
        enter(s, 'working', ts);
      } else if (['paused','cancelled'].includes(d.status)) {
        enter(s,'idle',ts);
        s.error = null;
      } else {
        enter(s, d.status === 'exited' ? 'review' : 'failed', ts);
        if (s.phase === 'failed') s.error = d.output || 'Codex exited with an error';
        else if (d.output) s.last_message = d.output;
      }
      if (s.dispatch?.via === 'managed') {
        s.outgoing = null;
        s.dispatch = { ...s.dispatch, state: d.status, confirmed: ts };
      }
      break;
    }
    case 'codex.thread': {
      // A row from Codex's own local server: every thread on this machine,
      // whichever client started it.
      if (d.title && !s.title_manual && !s.title) s.title = clip(d.title, 120);
      if (d.cwd && !s.cwd) s.cwd = d.cwd;
      if (d.branch) s.branch = d.branch;
      if (d.repo_id && !s.repo_id) s.repo_id = d.repo_id;
      s.client = d.client || s.client || null;
      s.listed = true;
      if (s.hooked) break; // its hooks give finer detail
      if (s.managed && d.status === 'notLoaded') break;
      if (d.status === 'active') s.exited = false;
      if (d.status === 'notLoaded') {
        s.requests = s.requests.filter(r => r.kind === 'pr' || r.kind === 'rebase');
        if (!s.imported && s.phase !== 'ended') enter(s, 'unobserved', ts);
        break;
      }
      if (d.status === 'active' && d.waiting) {
        enter(s, 'working', ts);
        if (!s.requests.some((r) => r.kind === d.waiting)) s.requests = [{ id: null, kind: d.waiting, tool: null, detail: null, ts, questions: null, risky: false }];
      } else if (d.status === 'active') {
        s.requests = [];
        enter(s, 'working', ts);
      } else if (d.status === 'systemError') {
        s.requests = [];
        enter(s, 'failed', ts);
        s.error = 'Codex reports a system error';
      } else {
        s.requests = s.requests.filter(r => r.kind === 'pr' || r.kind === 'rebase');
        // Stopped. Unread means there is a result you have not looked at.
        if (d.unread && s.phase !== 'review') enter(s, 'review', ts);
        else if (!d.unread && s.phase !== 'idle' && s.phase !== 'review' && s.phase !== 'ended') enter(s, 'idle', ts);
        else if (d.unread === false && s.phase === 'review') { enter(s, 'idle', ts); s.seen_ts = ts; }
      }
      break;
    }

    case 'cloud.snapshot': {
      // One row of the vendor's own session list. Coarser than hooks: it says
      // which bucket the session is in, not what it is waiting for.
      if (d.title && !s.title_manual) s.title = clip(d.title, 120);
      s.runtime = 'cloud';
      s.listed = true;
      if (d.url) s.url = d.url;
      if (d.summary) s.last_message = clip(d.summary, 1200);
      s.activity = d.activity ? clip(d.activity, 200) : null;
      if (s.hooked) break; // its own hooks know better
      if (d.bucket === 'working') enter(s, 'working', ts);
      else if (d.bucket === 'blocked') {
        enter(s, 'working', ts);
        if (!s.requests.length) s.requests.push({ id: null, kind: 'question', tool: null, detail: d.activity || null, ts, questions: null, risky: false });
      } else if (d.bucket === 'failed') {
        s.requests = [];
        enter(s, 'failed', ts);
        s.error = 'failed in the cloud';
      } else if (d.bucket === 'review' || (d.bucket === 'completed' && d.unread)) {
        s.requests = [];
        if (s.phase !== 'review') enter(s, 'review', ts);
      } else if (d.bucket === 'completed') {
        s.requests = [];
        // Finished and already read in the vendor's UI: nothing left for you here.
        if (s.phase !== 'idle') enter(s, 'idle', ts);
        s.seen_ts = ts;
      }
      if (d.bucket !== 'blocked') s.requests = s.requests.filter((r) => r.kind === 'pr' || r.kind === 'rebase');
      break;
    }

    case 'triage.noted':
      // Advice about one specific open item; it is ignored once that item is gone.
      s.triage = { for: d.for, summary: clip(d.summary, 240), suggestion: d.suggestion || 'none', ts };
      break;

    case 'human.dispatch':
      if (s.dispatch) {
        const previous = s.dispatch.state === 'sending' ? { ...s.dispatch, state:'uncertain' } : s.dispatch;
        s.dispatchHistory = [...(s.dispatchHistory || []).slice(-8), previous];
      }
      s.dispatch = { ...d, state: 'sending', ts };
      break;
    case 'human.dispatch_error':
      if (s.dispatch && s.dispatch.state !== 'received') s.dispatch = { ...s.dispatch, state: d.uncertain ? 'uncertain' : 'failed', reason: d.reason };
      break;
    case 'human.dispatch_checked':
      if (s.dispatch) s.dispatch = { ...s.dispatch, checked:ts };
      else if (s.outgoing) s.outgoing = { ...s.outgoing, checked:ts };
      break;
    case 'reply.queued':
      if (s.queued.length < 10) s.queued.push({ text: clip(d.text, 2000), ts });
      break;

    case 'reply.delivered':
    case 'human.stopped': {
      const settle = r => r.via === 'hook' && r.state === 'submitted'
        ? { ...r, state:ev.type === 'reply.delivered' ? 'handed' : 'cancelled', confirmed:ts } : r;
      if (s.dispatchHistory) s.dispatchHistory = s.dispatchHistory.map(settle);
      if (s.dispatch) s.dispatch = settle(s.dispatch);
      s.queued = [];
      if (s.outgoing?.via === 'hook') s.outgoing = null;
      if (ev.type === 'human.stopped') {
        s.stop_requested = false;
        s.requests = [];
        enter(s, 'idle', ts);
      }
      break;
    }

    case 'human.stop_requested':
      s.stop_requested = true;
      break;

    case 'reply.sent':
      if (['received', 'running', 'exited'].includes(s.dispatch?.state)) break;
      if (s.dispatch) s.dispatch = { ...s.dispatch, state: 'submitted', via: d.via, hash: promptHash(d.text), truncated:d.text.length > 600 };
      s.outgoing = { text: clip(d.text, 600), via: d.via, ts, ...(s.dispatch && { id:s.dispatch.id }) };
      break;

    case 'session.settled':
      // Decided by the hub from recorded facts, with no one watching.
      if (d.reason === 'merged' && s.phase === 'review') {
        enter(s, s.exited ? 'ended' : 'idle', ts);
        s.settled = 'merged';
      } else if (d.reason === 'inactive') {
        s.archived = true;
      }
      break;

    case 'meta.updated':
      if (d.repo !== undefined) s.repo = d.repo;
      if (d.branch !== undefined) s.branch = d.branch;
      if (d.head && !s.start_head) s.start_head = d.head;
      if (d.baseline && !s.baseline) s.baseline = d.baseline;
      if (d.github) s.github = d.github;
      if (d.repo_id) s.repo_id = d.repo_id;
      if (d.title && !s.title_manual) s.title = clip(d.title, 120);
      break;

    case 'human.renamed':
      if (typeof d.title === 'string' && d.title.trim()) {
        s.title = clip(d.title.trim(), 120);
        s.title_manual = true;
      }
      break;

    case 'tree.snapshot': {
      // Taken when a prompt is submitted ('start') and when a turn ends
      // ('end'). Only the latest turn and the one before it are kept: the
      // previous turn's end stands in for a start that could not be taken.
      if (!d.tree || !Number.isInteger(d.turn)) break;
      const keep = {};
      for (const [n, v] of Object.entries(s.turn_trees || {})) if (Number(n) >= d.turn - 1) keep[n] = v;
      keep[d.turn] = { ...keep[d.turn], [d.at === 'end' ? 'end' : 'start']: { tree: d.tree, untracked: d.untracked || {}, ts } };
      s.turn_trees = keep;
      break;
    }

    case 'human.viewed':
      // hash null = "not reviewed after all"
      if (d.hash) s.viewed[d.path] = d.hash;
      else delete s.viewed[d.path];
      break;

    case 'pr.updated': {
      s.pr = d.pr || null;
      if (s.runtime === 'cloud' && s.tip && !s.hooked && !s.listed) {
        if (s.pr?.title && !s.title_manual) s.title = clip(s.pr.title, 120);
        gitState(s, ts);
      }
      // A failing check or a "changes requested" review joins the queue as a
      // request of its own: once per problem, and not while the agent is
      // mid-turn (it may be fixing exactly this). It leaves when the problem
      // does, when the human dismisses it, or when they send the agent off.
      const key = prAlertKey(s.pr);
      if (!key) {
        s.requests = s.requests.filter((r) => r.kind !== 'pr');
        s.pr_alert = null;
      } else if (key !== s.pr_alert && s.phase !== 'working') {
        s.requests = s.requests.filter((r) => r.kind !== 'pr');
        s.requests.push({ id: null, kind: 'pr', tool: null, detail: prProblem(s.pr), ts, questions: null });
        s.pr_alert = key;
      }
      break;
    }

    case 'usage.updated': {
      // Only the figures the board shows, each of the right kind: a report
      // from outside must not grow the session without bound or break the page.
      const u = {};
      if (typeof d.model === 'string' && d.model) u.model = clip(d.model, 80);
      for (const k of ['context_tokens', 'output_tokens', 'cost_usd']) {
        const v = d[k];
        if (typeof v === 'number' && Number.isFinite(v) && v >= 0) u[k] = v;
      }
      if (Object.keys(u).length) s.usage = { ...s.usage, ...u };
      break;
    }

    case 'base.checked':
      // The hub dry-ran merging its branch into the default branch again.
      if (d.base) s.base_branch = d.base;
      noteBase(s, d.conflicts, !!d.moved, ts);
      break;

    default:
      break; // unknown event types are kept in the log but do not move state
  }
  const passive = ['session.ended', 'session.lost', 'session.imported', 'session.settled', 'meta.updated', 'usage.updated', 'pr.updated', 'rule.added', 'rule.removed', 'request.resolved', 'reply.sent', 'task.assigned', 'triage.noted', 'context.compacted', 'files.attributed', 'cloud.snapshot', 'cloud.branch', 'cloud.branch.gone', 'reply.queued', 'reply.delivered', 'codex.thread', 'base.checked'];
  if (!passive.includes(ev.type) && !ev.type.startsWith('human.')) {
    s.last_work_ts = ts;
    if (ev.type !== 'heartbeat' && ev.type !== 'notification') s.hooked = true;
    s.exited = false;
    s.imported = false;
  }
  if (s.phase !== 'failed') s.rate_limited = false;
  // "The base moved and it now conflicts" is a request of its own, put to the
  // human: not while the agent is mid-turn, and only until it is dismissed,
  // answered or resolved. Whatever cleared the requests above, it stands.
  s.requests = s.requests.filter((r) => r.kind !== 'rebase');
  if ((s.rebase_alert === 'due' || s.rebase_alert === 'open') && s.phase !== 'working' && s.phase !== 'ended') {
    s.rebase_alert = 'open';
    s.requests.push({ id: null, kind: 'rebase', tool: null, detail: s.base_branch, ts: s.rebase_ts, questions: null });
  }
  derive(s);
  // Snoozing covers what was on the table when the human snoozed. Anything
  // new (a request, a failure, a fresh result) brings the session back early.
  if (prev && ev.type !== 'human.snoozed' && (s.state !== prev.state || s.since !== prev.since)) s.snoozed_until = null;
  if (s.phase !== 'idle' && s.phase !== 'ended') s.acked = null;
  return s;
}

// How far the state on the board can be trusted. Hooks report what the agent
// does, but not everything it does: a client where hooks do not fire, a hook
// that failed, or a prompt raised somewhere hooks are not told about (such as a
// subagent's permission request) all look the same from here: silence. Silence
// only means something while the board says "working", since a working agent
// reports every tool call. So, for a session whose own hooks report to us:
//   confirmed    what is shown was last reported by its hooks, and nothing is overdue
//   unconfirmed  shown as working, but no hook has arrived for SILENT_MS: it may
//                be on a long command, or waiting on something hooks did not report
//   lost         the process check found no agent process behind it
// A session known only from a vendor listing or git makes no hook claim: null.
// `alive` (process check saw it running) and `tail` (what its transcript ends
// with, see transcripts.js) are optional evidence that explain the doubt; they
// never make the board decide anything on the human's behalf.
export const SILENT_MS = 3 * 60 * 1000;
export function trustOf(s, now, { alive = null, tail = null } = {}) {
  if (s.state === 'unknown') return { trust: 'lost', doubt: null };
  if (!s.hooked) return { trust: null, doubt: null };
  const heard = s.last_work_ts || s.last_event_ts;
  // A turn that ended with background work pending is expected to be quiet.
  if (s.state !== 'working' || s.background > 0 || now - heard < SILENT_MS) return { trust: 'confirmed', doubt: null };
  let hint = null;
  let tool = s.open_tool?.tool ?? null;
  let since = s.open_tool?.ts ?? null;
  if (tail?.pending) {
    hint = 'tool';
    tool = tail.pending.tool || tool;
    since = tail.pending.ts || since;
  } else if (tail?.ended) hint = 'ended';
  else if (tail?.mtime > heard + 60_000) hint = 'writing';
  else if (tool) hint = 'tool';
  return { trust: 'unconfirmed', doubt: { heard, alive: alive ?? null, hint, tool: hint === 'tool' ? tool : null, since: hint === 'tool' ? since : null } };
}

// Attention ordering. Deliberately simple and explainable: a fixed tier per
// kind of request, then longest-waiting first. (Olsen & Goodrich: a poor
// attention ranking can be worse than plain round-robin.)
export function attentionTier(s, now = 0) {
  if (s.archived) return null;
  if (s.snoozed_until && now < s.snoozed_until) return null;
  // Blocked agents first (a permission is the cheapest to clear), then broken
  // ones, then pull requests that need attention, then finished work.
  // A branch that needs rebasing comes last of all, after the sessions that
  // may be waiting: it is certain, but nothing is broken or blocked yet.
  if (s.state === 'needs_input') return s.waiting?.kind === 'permission' ? 0 : s.waiting?.kind === 'pr' ? 3 : s.waiting?.kind === 'rebase' ? 6 : 1;
  if (s.state === 'failed' || s.state === 'unknown') return 2;
  if (s.state === 'review') return 4;
  // Possibly waiting, not known to be: after everything that certainly needs
  // the human, so a long build never pushes a real request down.
  if (s.trust === 'unconfirmed') return 5;
  return null;
}

export function attentionQueue(sessions, now = 0) {
  return sessions
    .filter((s) => attentionTier(s, now) !== null)
    .sort((a, b) => attentionTier(a, now) - attentionTier(b, now) || a.since - b.since);
}
