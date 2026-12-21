// The hub: receives hook events, keeps the projection, serves the board, and
// carries the human's decisions back to the agents.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, statSync, copyFileSync, rmSync, utimesSync } from 'node:fs';
import { execFile, spawn } from 'node:child_process';
import { randomUUID, randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { basename, extname, isAbsolute, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from './store.js';
import { promptHash } from './reduce.js';
import { deliveryCenter } from './delivery.js';
import { connections, agentEnv, resolveBin } from './connections.js';
import { capacity } from './quota.js';
import { fromHook } from './adapters/hooks.js';
import { attentionQueue, prAlertKey, trustOf, SILENT_MS, turnBase, summarizeToolInput, isRisky, sessionKey } from './reduce.js';
import { liveAgents, orphanReason, livenessOf } from './reconcile.js';
import { scanHistory, usageFor, transcriptTail } from './transcripts.js';
import { createGitHub } from './github.js';
import { ruleMatches, ruleProblem, stemOf } from './rules.js';

// Event types that record a decision or speak for the human. They are only
// ever written by the board itself, never accepted from outside.
// What a Bash call can carry besides the command without changing what a rule allows.
const BASH_KEYS = new Set(['command', 'description', 'timeout', 'run_in_background']);
const plainCall = (tool, input) => !(input && typeof input === 'object' && (input.dangerouslyDisableSandbox ||
  (tool === 'Bash' && Object.keys(input).some((k) => !BASH_KEYS.has(k)))));
// Claude's own tools: what a rule names (the file, the address) is what matters,
// and the rest of their input is content. Any other tool (an MCP server's, say)
// may take options a rule never sees, so a rule covers only a call with nothing
// but the one field the card shows.
const DETAIL_TOOLS = new Set(['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'NotebookRead', 'WebFetch', 'WebSearch', 'Glob', 'Grep', 'LS']);
const ruleCall = (tool, input) => plainCall(tool, input) && (typeof input !== 'object' || input === null ||
  tool === 'Bash' || DETAIL_TOOLS.has(tool) || Object.keys(input).length <= 1);
const DECISION_TYPE = /^(human\.|rule\.|request\.resolved$|reply\.|receipt\.|task\.assigned$|triage\.noted$)/;
import { createNotifier, testPush } from './notify.js';
import { createSettings } from './settings.js';
import { localChecks } from './doctor.js';
import { install as installHooks, installStatusline } from './install.js';
import { rememberOriginal, forgetOriginal, originalCommand } from './statusline.js';
import { diffPath } from '../public/review.js';
import { createAccounts } from './accounts.js';
import { groupTasks } from './tasks.js';
import { createReceipts } from './receipt.js';
import { learn, LEARN_TYPES, LEARN_READ, WINDOW_MS } from './learn.js';
import { lsRemote, readRemote, branchFiles, branchConflicts, branchDiff, remoteOf } from './cloudgit.js';
import { parseRemote } from './github.js';
import { resumeArgv, resumeCommand, shQuote, tmuxWindowArgs, tmuxSessionArgs, TMUX_SESSION, SAFE_ID } from './takeover.js';

const PUBLIC = fileURLToPath(new URL('../public/', import.meta.url));
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
};
const MAX_BODY = 2 * 1024 * 1024;
const MAX_DIFF = 200 * 1024;
// A "working" session that has been silent this long is flagged, not hidden:
// we cannot tell a long build from a dead process, so we say what we know.
export const QUIET_MS = 10 * 60 * 1000;
// Do not judge a session orphaned until it has been silent this long.
export const SETTLE_MS = 2 * 60 * 1000;
// How long a permission request is held open for an answer from the board
// before it is handed back to the agent's own prompt.
export const HOLD_MS = 9 * 60 * 1000;
const LOCAL_NAMES = new Set(['localhost', '127.0.0.1', '[::1]']);
// How long a link on a phone notification can answer its request, at most.
export const APPROVE_MS = 15 * 60 * 1000;
const LOOPBACK = /^(localhost|127(\.\d+){3}|\[::1\]|0\.0\.0\.0|\[::\])$/i;
// "cse_01ABC…" and "session_01ABC…" name the same cloud session.
export const cloudSuffix = (id) => {
  const m = /^(?:cse|session)_([A-Za-z0-9]{8,})$/.exec(String(id || '').trim());
  return m ? m[1] : null;
};
const BUCKET = { WORKING: 'working', BLOCKED: 'blocked', REVIEW_READY: 'review', COMPLETED: 'completed', FAILED: 'failed' };
const SHELLS = new Set(['bash', 'zsh', 'sh', 'fish', 'dash', 'ksh', 'tcsh', 'csh', 'nu', 'pwsh', 'login']);

// Answering a question tool = allowing it with the answers filled in.
const answerBody = (input, answers) => ({
  hookSpecificOutput: {
    hookEventName: 'PermissionRequest',
    decision: { behavior: 'allow', updatedInput: { ...input, answers } },
  },
});
// Pull requests are re-read at most this often per session, except right after
// a turn ends (the agent may just have pushed, opened or merged one).
export const PR_POLL_MS = 2 * 60 * 1000;
// ...and only while the session has seen activity this recently.
const PR_WATCH_MS = 14 * 24 * 60 * 60 * 1000;
// How long finished sessions stay on the board before the hub files them away.
export const STALE_MS = 7 * 24 * 60 * 60 * 1000;
// A reply not confirmed by the agent within this long is shown as undelivered.
export const UNDELIVERED_MS = 20_000;
const ROW_TEXT = 200; // characters of prompt / reply text carried on a board row

const decisionBody = (behavior, message) => ({
  hookSpecificOutput: {
    hookEventName: 'PermissionRequest',
    decision: behavior === 'allow' ? { behavior } : { behavior, message: message || 'Denied from session-board' },
  },
});

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > MAX_BODY) {
        reject(Object.assign(new Error('body too large'), { status: 413 }));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// Resolves with stdout, or null on failure. `okCodes` lists non-zero exit
// codes that still mean success (git diff --no-index exits 1 on a difference).
// With a hundred sessions the hub would otherwise start a git process per
// event; a small pool keeps it from starving the agents it is watching.
// Requests from the drop box (cloud sessions, other machines) held open at once.
export const DROP_HELD_MAX = 50;
const MAX_PROCS = 4;
let procs = 0;
const waiting = [];
const slot = () => (procs < MAX_PROCS ? (procs += 1, Promise.resolve()) : new Promise((r) => waiting.push(r)));
const free = () => { const next = waiting.shift(); if (next) next(); else procs -= 1; };
const run = async (cmd, args, { okCodes = [], ...opts } = {}) => {
  await slot();
  // The board only looks: git must not take the index lock to refresh it
  // (`git status` does by default), or the agent's own `git add` fails.
  const env = cmd === 'git' ? { ...(opts.env || process.env), GIT_OPTIONAL_LOCKS: '0' } : opts.env;
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 5000, maxBuffer: 16 << 20, ...opts, ...(env && { env }) }, (err, out) => {
      free();
      resolve(err && !okCodes.includes(err.code) ? null : out);
    });
  });
};
// The agent CLI as a reply may start it: never through a shell, since the
// reply's text is among its arguments. Not found -> a sentence saying so.
function agentBin(name) {
  const found = resolveBin(name);
  if (!found) throw Object.assign(new Error(`${name} was not found on PATH (an .exe, or an npm .cmd shim); the reply was not sent`), { status: 409, notSent: true });
  return found;
}
const git = async (cwd, args) => (await run('git', ['-C', cwd, ...args]))?.trim() || null;
// A snapshot of the working tree (tracked files, as `git stash create` takes
// it) written as a commit on HEAD. `git stash create` refreshes the real index
// and so takes its lock, and an agent's own `git add` or `git commit` at that
// moment failed with "index.lock: File exists". This builds the snapshot in a
// copy of the index instead (beside the real one, so a split index still finds
// its shared part), and never touches the real index. One at a time per folder.
// Answers the snapshot's ref, the HEAD it stands for when nothing has
// changed, or null when git failed (never HEAD: that would claim the
// uncommitted changes were not there).
const stashing = new Map();
let indexCopies = 0;
async function snapshotTree(cwd, message) {
  // One call for the index's path, HEAD and its tree (fails with no commit yet).
  const [index, head, headTree] = ((await git(cwd, ['rev-parse', '--path-format=absolute', '--git-path', 'index', 'HEAD^{commit}', 'HEAD^{tree}'])) || '').split('\n');
  if (!index || !head || !headTree) return null;
  const copy = `${index}.session-board-${process.pid}-${(indexCopies += 1)}`;
  try {
    try {
      copyFileSync(index, copy);
      // With the index's own times: git trusts a file whose recorded size and
      // time match unless it changed in the same tick the index was written
      // ("racily clean"), and judges that by the index file's time. A copy
      // dated now made a same-size edit from that tick look unchanged.
      const st = statSync(index);
      utimesSync(copy, st.atime, st.mtime);
    } catch { /* no index yet: built from nothing */ }
    const env = { ...process.env, GIT_INDEX_FILE: copy };
    if ((await run('git', ['-C', cwd, 'add', '-u'], { env })) == null) return null;
    const tree = (await run('git', ['-C', cwd, 'write-tree'], { env }))?.trim();
    if (!tree) return null;
    if (tree === headTree) return head;
    const id = ['-c', 'user.name=session-board', '-c', 'user.email=session-board@localhost'];
    return (await run('git', ['-C', cwd, ...id, 'commit-tree', tree, '-p', head, '-m', message], { env }))?.trim() || null;
  } finally {
    rmSync(copy, { force: true });
    rmSync(`${copy}.lock`, { force: true });
  }
}
const stashCreate = (cwd, message) => {
  const turn = (stashing.get(cwd) || Promise.resolve()).then(() => snapshotTree(cwd, message));
  const settled = turn.catch(() => null);
  stashing.set(cwd, settled);
  settled.then(() => { if (stashing.get(cwd) === settled) stashing.delete(cwd); });
  return turn;
};

export function createHub({
  dbPath = ':memory:',
  token = null,
  now = () => Date.now(),
  localHost = null, // the host label this machine's hooks report as
  allowedHosts = [], // extra Host names the UI may be reached under
  holdMs = HOLD_MS,
  agents = liveAgents, // injectable for tests
  history = scanHistory,
  github = createGitHub(),
  notifier = null, // injectable; built from the environment by default
  settings = createSettings({ file: null }), // the board's own settings (config.json); in memory unless given a file
  hubUrl = null, // the address this machine's hooks should post to (offered fixes install hooks pointing here)
  receiptTimeout, // how long one test run of a receipt may take (tests)
  health = {}, // overrides for the health checks (tests)
  fixes = null, // the one-click fixes the health panel offers; injectable for tests
  cli = 'session-board', // how the human runs this CLI here, for commands the page offers to copy
  boardUrl = '',
  turnSnapshotMs = 1500, // how long a prompt hook waits for the working-tree snapshot before going without it
  ignoreCwds = [], // sessions running here are not shown (the triage runner's own)
  codexApp = null, // { poll: async () => ({ threads, limits, live }) | null, close? } reads Codex's own local server
  cloudGit = null, // { cacheRoot, dirs: () => [...] } turns on finding cloud sessions through git
  versions = null, // async () => installed agent CLI versions (versions.js detectVersions); off by default
  accounts = createAccounts(), // which subscription account each session runs under
  launch = (cmd, args, cwd) => {
    // An agent CLI that cannot be started (not on PATH) must not take the hub
    // down with it. On Windows an npm .cmd shim is run through its script.
    const [bin, lead] = agentBin(cmd);
    const child = spawn(bin, [...lead, ...args], { cwd, env:agentEnv(cmd), detached: true, stdio: 'ignore', windowsHide: true });
    return new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('spawn', () => { child.unref(); resolve(); });
    });
  },
  tmux = (args) => run('tmux', args), // opens resumed sessions in a new tmux window; injectable for tests
  queueCodex = execFile,
  cloudClaude = execFile,
  deliveryProviders,
  heartbeatMs = 20_000, // a ping on the event stream: proxies keep it open, and the page notices one that died quietly
} = {}) {
  const store = new Store(dbPath);
  const clients = new Set();
  // A board that stops reading (a sleeping laptop, a stuck tab) would make the
  // hub buffer every update for it. Past 1 MB unread it is dropped; the page
  // reconnects and gets a fresh snapshot when it wakes.
  const send = (res, msg) => {
    if (res.writableLength > 1 << 20) { clients.delete(res); res.destroy(); return; }
    res.write(msg);
  };
  const held = new Map(); // request id -> { res, key, tool, timer }
  // Request ids this process handed out. A held request lives only in the
  // process that holds it: one opened before a restart is still in the log,
  // but its hook was answered (or cut off) when the old process went away.
  const issued = new Set();
  const bootTs = now();
  const hostNames = new Set([...LOCAL_NAMES, ...allowedHosts]);
  const auth = connections(localHost || undefined,{now});

  const isLocal = (s) => s.runtime !== 'cloud' && !!localHost && s.host === localHost;
  // How a message typed in the board can reach this session, if at all.
  // Keys typed into a terminal go to whatever it is showing. While the agent
  // is asking for permission or putting a question, "text + Enter" would be
  // taken as the answer to that prompt, so typing is refused until it clears.
  const promptOpen = (s) => s.requests.some((r) => r.kind === 'permission' || r.kind === 'question');
  const replyRoute = (s) => {
    // A Claude cloud session takes messages through the CLI's own --cloud.
    // A cloud session that is mid-turn takes a message through its own hooks;
    // an idle one through the CLI's --cloud.
    if (s.runtime === 'cloud' && s.agent === 'claude' && hookRoute(s)) return 'hook';
    if (s.runtime === 'cloud' && s.agent === 'claude' && s.cloud_id) return 'cloud';
    if (!isLocal(s)) return null;
    // Both routes below put the session id on a command line. An id that
    // does not look like one an agent makes (a dash in front would be read as
    // an option) gets no command at all.
    if (!SAFE_ID.test(String(s.session_id || ''))) return s.tmux?.pane ? (promptOpen(s) ? null : 'tmux') : hookRoute(s);
    if (s.agent === 'codex' && s.managed) return s.exited && !promptOpen(s) && s.state !== 'working' ? 'managed' : null;
    // Codex has an official way to hand a message to an existing session
    // (`codex queue`), so it needs neither tmux nor a guess about the terminal.
    if (s.agent === 'codex' && !s.imported) return 'queue';
    if (s.tmux?.pane) return promptOpen(s) ? null : 'tmux';
    if (s.exited || s.imported) return 'headless';
    return hookRoute(s);
  };
  // No terminal to type into, but its hooks talk to us: a message can wait for
  // the end of its current turn and be handed over then.
  const hookRoute = (s) => (s.agent === 'claude' && s.hooked && !s.exited && (s.state === 'working' || s.state === 'needs_input') ? 'hook' : null);

  // How an open request can still be answered: 'live' (its hook is waiting on
  // us), 'message' (only by sending the session a message), 'terminal' (only
  // in the agent's own UI), or 'restarted' (it was held by the hub before it
  // restarted, so only the agent's own UI can answer it now).
  const capability = (s, r) => (r.id && held.has(r.id) ? 'live'
    : r.id && !issued.has(r.id) && (r.ts ?? s.since) <= bootTs ? 'restarted'
      : (r.kind === 'pr' || r.kind === 'rebase') && replyRoute(s) ? 'message' : 'terminal');
  const ATTENTION = new Set(['needs_input', 'review', 'failed', 'unknown']);
  const currentDispatch = s => s.dispatch?.state === 'sending' && !sending.has(s.key) ? { ...s.dispatch, state: 'uncertain' } : s.dispatch;
  const overdue = s => !!s.outgoing && s.outgoing.via !== 'hook' && now() - s.outgoing.ts > UNDELIVERED_MS;
  function needsCheck(s) {
    const r = currentDispatch(s) || s.outgoing;
    if (!r || r.checked) return false;
    return ['failed','uncertain'].includes(r.state) || ((!r.state || r.state === 'submitted') && (r.via === 'queue-held' || overdue(s)));
  }
  const full = (s) => ({
    ...s,
    requests: s.requests.map((r) => ({ ...r, decidable: !!r.id && held.has(r.id), capability: capability(s, r) })),
    waiting: s.waiting && {
      ...s.waiting, decidable: !!s.waiting.id && held.has(s.waiting.id), capability: capability(s, s.waiting),
      // The kind of command this is, when a rule for the whole kind is possible.
      // Not offered for a command cut short on the card: the kind would be
      // read from a part of it only.
      stem: s.waiting.kind === 'permission' && !s.waiting.clipped ? stemOf(s.waiting.detail) : null,
    },
    ...trustView(s),
    local: isLocal(s),
    dispatch: currentDispatch(s),
    ...(needsCheck(s) && { delivery_issue:true }),
    reply: replyRoute(s),
    prTarget: prAlertKey(s.pr),
    reply_blocked: isLocal(s) && !!s.tmux?.pane && promptOpen(s),
    // Something the human has not looked at since it came up.
    unseen: ATTENTION.has(s.state) && s.since > s.seen_ts,
    snoozed: !!s.snoozed_until && now() < s.snoozed_until,
    // A reply that the agent has not confirmed receiving.
    undelivered: overdue(s),
    // Stopping works through hooks, so only for sessions that have them and are doing something.
    can_stop: s.agent === 'claude' && s.hooked && !s.exited && (s.state === 'working' || s.state === 'needs_input'),
    // Which task this belongs to, when it shares one with other sessions.
    // role: { role: 'author' | 'reviewer', why } when it was paired with another session that way.
    task: tasks.get(s.key)?.size > 1 ? { id: tasks.get(s.key).id, size: tasks.get(s.key).size, why: tasks.get(s.key).why, role: tasks.get(s.key).roles?.[s.key] || null } : null,
    context_pct: contextPct.get(s.key) ?? null,
    account: accounts.of(s, isLocal(s)),
    // Muted sessions still queue and keep their unseen dot; they just do not interrupt.
    muted: !!mutedBy(s),
    muted_by: mutedBy(s),
    project: projectOf(s),
    overlap: overlaps.has(s.key) ? {
      files: overlaps.get(s.key).count, file: overlaps.get(s.key).file.split('/').pop(),
      with: [...overlaps.get(s.key).others.values()].slice(0, 2), sessions: overlaps.get(s.key).others.size,
    } : null,
    // A triage note counts only for the item it was written about.
    triage: s.triage && s.triage.for === itemId(s) ? s.triage : null,
    takeover: takeover(s),
  });
  // Continuing a session in a terminal: the command to copy, and whether the
  // board can open it in a new tmux window here (local, folder known, tmux installed).
  let tmuxHere = false;
  tmux(['-V']).then((out) => { tmuxHere = out != null; }, () => {});
  const stillRunning = (s) => !s.exited && !s.imported && s.state !== 'ended' && s.state !== 'unknown';
  const takeover = (s) => {
    const command = resumeCommand(s);
    return command && { command, tmux: tmuxHere && isLocal(s) && !!s.cwd && existsSync(s.cwd), running: stillRunning(s) };
  };
  async function openInTmux(s, { anyway = false } = {}) {
    const fail = (status, error, extra) => Object.assign(new Error(error), { status, extra });
    const argv = resumeArgv(s);
    if (!argv) throw fail(409, 'this session cannot be resumed in a terminal');
    if (!isLocal(s)) throw fail(409, 'this session ran on another machine; resume it there');
    if (!tmuxHere) throw fail(409, 'tmux is not installed on the machine the hub runs on');
    let dir = false;
    try { dir = !!s.cwd && isAbsolute(s.cwd) && statSync(s.cwd).isDirectory(); } catch { /* gone */ }
    if (!dir) throw fail(409, 'the folder this session ran in no longer exists');
    // A second copy of a live conversation is easy to start by accident.
    if (stillRunning(s) && !anyway) throw fail(409, 'this session still looks active in another terminal', { running: true });
    const socket = s.tmux?.socket && existsSync(s.tmux.socket) ? s.tmux.socket : null;
    const tries = [
      socket && { args: tmuxWindowArgs({ socket, cwd: s.cwd, argv }), attach: `tmux -S ${shQuote(socket)} attach` },
      { args: tmuxWindowArgs({ cwd: s.cwd, argv }), attach: 'tmux attach' },
      // No tmux server running: start a detached session to attach to later.
      { args: tmuxSessionArgs({ cwd: s.cwd, argv }), attach: `tmux attach -t ${TMUX_SESSION}` },
      { args: tmuxWindowArgs({ cwd: s.cwd, argv, target: `${TMUX_SESSION}:` }), attach: `tmux attach -t ${TMUX_SESSION}` },
    ].filter(Boolean);
    for (const { args, attach } of tries) {
      const out = await tmux(args);
      if (out != null) return { window: out.trim() || null, attach };
    }
    throw fail(502, 'tmux refused to open a window');
  }
  // How far its state can be trusted (reduce.js trustOf), with the evidence the
  // hub has gathered since its hooks went silent. `quiet` is kept for readers
  // of the API: it is the "unconfirmed" case.
  const tails = new Map(); // key -> { at, mtime, pending, ended } transcript ends read while it was silent
  const aliveAt = new Map(); // key -> when the process check last found its process (folder known)
  const trustView = (s) => {
    const heard = s.last_work_ts || s.last_event_ts;
    const tail = tails.get(s.key);
    const { trust, doubt } = trustOf(s, now(), { alive: aliveAt.get(s.key) >= heard ? true : null, tail: tail?.at >= heard ? tail : null });
    // Held by its account's usage limit: it is expected to be silent until the
    // reset, and the board already says why. The hold wins over the doubt.
    if (trust === 'unconfirmed' && heldByLimit(s)) return { trust: 'confirmed', doubt: null, quiet: false };
    return { trust, doubt, quiet: trust === 'unconfirmed' };
  };
  // What a triage note is about: this state of this session, since this moment.
  const itemId = (s) => `${s.key}@${s.waiting?.kind || s.state}@${s.since}`;
  // The board row: everything a card, the queue and the office need, and
  // nothing else. Long text and file lists come with the detail request for
  // the one session that is open. test/more.test.js holds this to a budget.
  const short = (t) => (typeof t === 'string' && t.length > ROW_TEXT ? `${t.slice(0, ROW_TEXT - 1)}…` : t);
  const view = (s) => {
    const { files, transcript, auto_allow, acked, start_head, pr_alert, repo_id, viewed, baseline, first_prompt, commits, turn_trees, dispatchHistory, receipt, ...row } = full(s);
    return { ...row, last_prompt: short(row.last_prompt), last_message: short(row.last_message), files_count: files.length, turn_diff: !!turnBase(s),
      // Whether the agent has done anything since is part of what a receipt is worth.
      ...(receipt ? { receipt: { verdict: receipt.verdict, at: receipt.at, flags: receipt.flags.length, stale: (s.last_work_ts || 0) > (receipt.work_ts || 0) } } : {}),
      ...(receipts.running(s.key) ? { verifying: receipts.running(s.key).step } : {}) };
  };
  // Task membership depends on every session, so it is recomputed as a whole
  // and the sessions whose task changed are re-sent.
  // Two live sessions editing the same file in the same repository are heading
  // for a conflict; say so while it is still cheap to sort out.
  let overlaps = new Map(); // key -> { count, file, with: [titles] }
  function refreshOverlaps(live) {
    const byFile = new Map();
    for (const s of live) {
      if (s.state === 'ended' || !s.files.length) continue;
      const repo = s.repo_id || s.repo || s.cwd;
      for (const full of s.files) {
        // Local sessions record absolute paths, cloud ones paths in the repository.
        const windows = /^[A-Za-z]:[\\/]/.test(s.cwd);
        const path = windows ? full.replaceAll('\\', '/') : full;
        const cwd = windows ? s.cwd.replaceAll('\\', '/') : s.cwd;
        const f = cwd && path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : path;
        (byFile.get(`${repo}\n${f}`) || byFile.set(`${repo}\n${f}`, []).get(`${repo}\n${f}`)).push(s);
      }
    }
    const next = new Map();
    for (const [k, group] of byFile) {
      if (group.length < 2) continue;
      const file = k.split('\n')[1];
      for (const s of group) {
        const o = next.get(s.key) || next.set(s.key, { count: 0, file, others: new Map() }).get(s.key);
        o.count += 1;
        for (const other of group) if (other.key !== s.key) o.others.set(other.key, other.title || other.session_id);
      }
    }
    const changed = [];
    for (const key of new Set([...next.keys(), ...overlaps.keys()])) {
      const a = next.get(key);
      const b = overlaps.get(key);
      if ((a?.count || 0) !== (b?.count || 0) || (a?.others.size || 0) !== (b?.others.size || 0)) changed.push(key);
    }
    overlaps = next;
    return changed;
  }

  let tasks = new Map();
  function refreshTasks() {
    const next = groupTasks(store.list().filter((s) => !s.archived));
    const changed = [];
    for (const [key, t] of next) {
      const was = tasks.get(key);
      if ((was?.size > 1 ? was.id : null) !== (t.size > 1 ? t.id : null) || (was?.size || 1) !== t.size ||
        JSON.stringify(was?.roles?.[key] || null) !== JSON.stringify(t.roles?.[key] || null) || String(was?.why) !== String(t.why)) changed.push(key);
    }
    tasks = next;
    return [...changed, ...refreshOverlaps(store.list().filter((s) => !s.archived))];
  }
  // Spend over the last five hours, from the agents' own running totals. This
  // is what was used, not what is left: the hub does not know anyone's limits.
  const BURN_MS = 5 * 60 * 60 * 1000;
  let burnCache = { at: 0, value: null };
  function burn() {
    if (now() - burnCache.at < 30_000) return burnCache.value;
    const first = new Map();
    const last = new Map();
    for (const row of store.db.prepare("SELECT key, body FROM events WHERE type = 'usage.updated' AND ts > ? ORDER BY id").iterate(now() - BURN_MS)) {
      const cost = JSON.parse(row.body).data?.cost_usd;
      if (cost == null) continue;
      if (!first.has(row.key)) first.set(row.key, cost);
      last.set(row.key, cost);
    }
    let usd = 0;
    for (const [key, cost] of last) {
      // A session that began inside the window spent its whole total in it.
      const began = store.get(key)?.created_ts > now() - BURN_MS;
      usd += began ? cost : Math.max(0, cost - first.get(key));
    }
    burnCache = { at: now(), value: last.size ? { usd: Math.round(usd * 100) / 100, sessions: last.size, hours: 5 } : null };
    return burnCache.value;
  }
  // Usage-limit windows, as the agent itself reports them to its status line
  // (Claude Code, subscribers only) or Codex's local server reads them. Kept
  // per account; `quota` is the latest Claude report, for the plain header.
  let quota = null; // { five_hour: { used, resets_at }, seven_day: {...}, at }
  const limits = new Map(); // account id -> { kind: { used, resets_at, minutes } }
  const sampled = new Map();
  const MINUTES = { five_hour: 300, seven_day: 10_080 };
  function noteLimits(id, windows) {
    const next = id.startsWith('claude:') ? {...limits.get(id)} : {};
    for (const [kind, w] of Object.entries(windows)) if (w) {
      sampled.set(id+':'+kind,now());
      next[kind] = { used: w.used, resets_at: w.resets_at, minutes: w.minutes ?? MINUTES[kind] ?? null };
    }
    if (JSON.stringify(next) === JSON.stringify(limits.get(id))) return false;
    limits.set(id, next);
    return true;
  }
  const liveWindows = (id) => Object.entries(limits.get(id) || {})
    .filter(([, w]) => !w.resets_at || w.resets_at > now()).map(([kind, w]) => ({ kind, ...w }));
  // An account with a window used up: when the last such window resets.
  const exhaustedUntil = (id) => {
    const out = id ? liveWindows(id).filter((w) => w.used >= 100 && w.resets_at).map((w) => w.resets_at) : [];
    return out.length ? Math.max(...out) : null;
  };
  // Sessions that cannot get anywhere until their account's limit resets:
  // folded into one group on the board, and not pushed one by one.
  const heldBy = (id, s, snoozed) => !s.archived && !snoozed &&
    (s.state === 'working' || s.state === 'needs_input' || (s.state === 'failed' && s.rate_limited)) && !!exhaustedUntil(id);
  const heldByLimit = (s) => heldBy(accounts.of(s, isLocal(s)), s, !!s.snoozed_until && now() < s.snoozed_until);
  // The queue of what needs the human, without what is on hold (board rows).
  const queueOf = (rows) => attentionQueue(rows.filter((r) => !heldBy(r.account, r, r.snoozed)), now()).map((x) => x.key);
  // The accounts in use, with their windows, for the header.
  const accountsView = (rows) => {
    const ids = new Set(limits.keys());
    for (const r of rows) if (r.account) ids.add(r.account);
    return [...ids].map((id) => ({ id, agent: id.slice(0, id.indexOf(':')), label: accounts.label(id), windows: liveWindows(id), exhausted_until: exhaustedUntil(id) }))
      .sort((a, b) => a.agent.localeCompare(b.agent) || String(a.label).localeCompare(String(b.label)));
  };
  const contextPct = new Map(); // session key -> % of the context window in use
  function noteStatus(agent, p) {
    const key = p.session_id ? `${agent}:${p.session_id}` : null;
    const pct = p.context_window?.used_percentage;
    if (key && Number.isFinite(pct) && Math.round(pct) !== contextPct.get(key)) {
      contextPct.set(key, Math.round(pct));
      if (store.get(key)) broadcast({ key });
    }
    const win = (w) => (w && Number.isFinite(w.used_percentage) && w.used_percentage>=0 && w.used_percentage<=100 &&
      (!w.resets_at || Number.isFinite(w.resets_at) && w.resets_at*1000<=now()+8*86400000) ?
      { used: w.used_percentage, resets_at: Number(w.resets_at) * 1000 || null } : null);
    const next = { five_hour: win(p.rate_limits?.five_hour), seven_day: win(p.rate_limits?.seven_day) };
    if (!next.five_hour && !next.seven_day) return;
    const rounded = Object.fromEntries(Object.entries(next).map(([k,w])=>[k,w && {...w,used:Math.round(w.used)}]));
    const same = JSON.stringify(rounded) === JSON.stringify({ five_hour: quota?.five_hour || null, seven_day: quota?.seven_day || null });
    quota = { ...rounded, at: now() };
    // The status line runs on this machine, inside the session it reports for.
    const id = accounts.of({ agent, transcript: p.transcript_path || null, host: localHost, runtime: 'local' }, true);
    const moved = id ? noteLimits(id, next) : false;
    if (!same || moved) { dirty.add('__quota__'); broadcast({}); }
  }
  // A window whose reset time has passed is no longer true.
  const liveQuota = () => {
    if (!quota) return null;
    const ok = (w) => (w && (!w.resets_at || w.resets_at > now()) ? w : null);
    const q = { five_hour: ok(quota.five_hour), seven_day: ok(quota.seven_day), at: quota.at };
    return q.five_hour || q.seven_day ? q : null;
  };
  const allQuota = () => {
    const claude = liveQuota();
    const ok = (w) => (w && (!w.resets_at || w.resets_at > now()) ? w : null);
    const codex = codexLimits && (ok(codexLimits.primary) || ok(codexLimits.secondary)) ? { primary: ok(codexLimits.primary), secondary: ok(codexLimits.secondary) } : null;
    return claude || codex ? { ...(claude || {}), codex } : null;
  };
  let rules = store.rules(); // global: [{ tool, detail, mode }]
  // Someone is "present" while a board page has reported itself visible lately.
  // Per open page: one tab going to the background says nothing about
  // another that is still in front of the human.
  const lookedAt = new Map(); // page id -> last time it said it was visible
  const present = () => {
    for (const [id, at] of lookedAt) if (now() - at >= 75_000) lookedAt.delete(id);
    return lookedAt.size > 0;
  };
  // A project is what the board shows as one: the repository, or the folder's name.
  const projectOf = (s) => s.repo || (s.cwd || '').split('/').filter(Boolean).pop() || null;
  let mutedProjects = store.mutedProjects();
  const mutedBy = (s) => (s.muted ? 'session' : mutedProjects.has(projectOf(s)) ? 'project' : null);
  // Before anything is pushed it is checked against the session as stored now.
  // --- answering from the phone's notification (see notify.js) ---------------
  // Each link holds a random secret, kept here only as its hash. It answers one
  // held request, once, while that request is still open and for APPROVE_MS at
  // most. No links when the board's address is this machine's own: a phone
  // could not reach it, and the hub stays local by default.
  const approvals = new Map(); // sha256(secret) -> { id, key, exp }
  const capHash = (cap) => createHash('sha256').update(String(cap)).digest('hex');
  const phoneBase = () => {
    try {
      const u = new URL(boardUrl);
      return /^https?:$/.test(u.protocol) && !LOOPBACK.test(u.hostname) ? u.origin + u.pathname.replace(/\/+$/, '') : null;
    } catch { return null; }
  };
  function approval(key, id, { detail = false } = {}) {
    const h = held.get(id);
    const base = phoneBase();
    if (!h || h.key !== key || !base) return null;
    const t = now();
    for (const [k, a] of approvals) if (a.exp <= t || !held.has(a.id)) approvals.delete(k);
    if (approvals.size >= 200) return null;
    const cap = randomBytes(24).toString('base64url');
    approvals.set(capHash(cap), { id, key, exp: t + APPROVE_MS });
    const r = store.get(key)?.requests.find((x) => x.id === id);
    const risky = isRisky(fullDetail(h.tool, h.input, r?.detail) || '');
    const link = `${base}/approve/${cap}`;
    // One tap on Allow only where the push itself shows what is allowed, and never for something drastic.
    return { review: link, deny: `${link}/deny`, ...(detail && !risky ? { allow: `${link}/allow` } : {}) };
  }
  const openApproval = (cap) => {
    const k = capHash(cap);
    const a = approvals.get(k);
    if (!a) return null;
    const h = held.get(a.id);
    if (a.exp <= now() || !h || h.key !== a.key) { approvals.delete(k); return null; }
    return a;
  };
  const push = notifier || createNotifier({ env: () => settings.env(), boardUrl, approval, isPresent: present, held: (s) => heldByLimit(s) || !!mutedBy(s), current: (key) => store.get(key), clock: () => new Date(now()) });
  store.onChange((s) => push.consider(mutedBy(s) ? { ...s, muted: true } : s));
  // What the board has learned from how the human works (see learn.js).
  // Recomputed at most once a minute, or right after something it depends on changes.
  let learned = { at: 0, value: null };
  // The header counts (rules, suggestions) live outside any session row, so a
  // change to them must re-send the top-level fields even when no row moved.
  const relearn = () => { learned = { at: 0, value: null }; dirty.add('__quota__'); };
  function lessons() {
    if (learned.value && now() - learned.at < 60_000) return learned.value;
    const value = learn(store.eventsOfTypes(LEARN_TYPES, now() - WINDOW_MS, LEARN_READ), {
      now: now(), rules, dismissed: store.dismissedSuggestions(), mutedProjects,
      projectOf: (key) => { const s = store.get(key); return s ? projectOf(s) : null; },
    });
    learned = { at: now(), value };
    return value;
  }
  const snapshot = () => {
    // Whatever the refresh regrouped must also reach the boards already open,
    // which only hear of changes the tick sees.
    for (const key of refreshTasks()) broadcast({ key });
    const sessions = store.list().filter((s) => !s.archived).map(view);
    return { now: now(), sessions, queue: queueOf(sessions), rules: rules.length, burn: burn(), quota: allQuota(), accounts: accountsView(sessions), liveness: livenessView(), cli_versions: cliVersions, suggestions: lessons().suggestions.length };
  };

  // Live updates are deltas: a client gets the full picture once, then only
  // the sessions that changed since the last tick. With hundreds of sessions
  // the full snapshot is hundreds of KB, and something changes many times a
  // second.
  let pending = null;
  const dirty = new Set();
  const sent = new Map(); // key -> last JSON sent, to drop no-op updates
  const TICK_MS = 120;
  let tasksAt = -Infinity; // when tasks were last regrouped (performance.now())
  let tasksCost = 0; // how long that took
  let tasksOwed = false; // a regroup was skipped and is still to come
  const broadcast = (s) => {
    if (s?.key) dirty.add(s.key);
    // Unknown scope: recheck everything on the board. An archived session left
    // the board when it was archived (that change named it), so it is skipped.
    else if (!s || Object.keys(s).length) for (const x of store.list()) if (!x.archived) dirty.add(x.key);
    if (pending) return;
    pending = setTimeout(() => {
      pending = null;
      // Regrouping looks at every session. On a large board it can take a good
      // part of a tick, so it runs at most once per ten times its own cost;
      // a skipped regroup is made up on a later tick.
      if (performance.now() - tasksAt >= tasksCost * 10) {
        const t0 = performance.now();
        for (const key of refreshTasks()) dirty.add(key);
        tasksAt = performance.now();
        tasksCost = tasksAt - t0;
        tasksOwed = false;
      } else tasksOwed = true;
      const changed = [];
      const removed = [];
      const quotaChanged = dirty.delete('__quota__');
      for (const key of dirty) {
        const x = store.get(key);
        if (!x || x.archived) {
          sent.delete(key);
          removed.push(key);
          continue;
        }
        const v = view(x);
        const json = JSON.stringify(v);
        if (sent.get(key) === json) continue;
        sent.set(key, json);
        changed.push(v);
      }
      dirty.clear();
      if (tasksOwed) broadcast({});
      if (!clients.size || (!changed.length && !removed.length && !quotaChanged)) return;
      const live = store.list().filter((x) => !x.archived).map(view);
      const msg = `data: ${JSON.stringify({ now: now(), changed, removed, queue: queueOf(live), rules: rules.length, burn: burn(), quota: allQuota(), accounts: accountsView(live), liveness: livenessView(), cli_versions: cliVersions, suggestions: lessons().suggestions.length })}\n\n`;
      for (const res of clients) send(res, msg);
    }, TICK_MS);
  };
  store.onChange(broadcast);
  // A request answered somewhere else (in the terminal, or swept away by the
  // turn ending) must not stay answerable here.
  store.onChange((s) => {
    for (const [id, h] of [...held]) {
      if (h.key === s.key && !s.requests.some((r) => r.id === id)) release(id);
    }
  });
  // Re-send periodically so "quiet" flags and timers stay honest without events.
  const tick = setInterval(() => clients.size && broadcast(), 30_000); // rechecks "quiet" flags
  tick.unref();
  const beat = setInterval(() => { for (const res of clients) send(res, 'event: ping\ndata: {}\n\n'); }, heartbeatMs);
  beat.unref();

  const emit = (s, type, data = {}) =>
    store.append({ ts: now(), agent: s.agent, session_id: s.session_id, type, data });

  // --- enrichment -----------------------------------------------------------
  // Repo/branch are looked up from the session's cwd when it exists on this
  // machine. Remote hosts can send them explicitly with a meta.updated event.
  const looked = new Map();
  async function refreshGitMeta(s) {
    // Only folders on this machine: a cloud or remote session's path can name
    // an unrelated local repository, and git must not run there for it.
    if (s.runtime === 'cloud' || (localHost && s.host !== localHost)) return;
    if (!s.cwd || !existsSync(s.cwd)) return;
    if (now() - (looked.get(s.key) || 0) < 15_000) return;
    looked.set(s.key, now());
    const [top, branch, head, remote, common] = await Promise.all([
      git(s.cwd, ['rev-parse', '--show-toplevel']),
      git(s.cwd, ['rev-parse', '--abbrev-ref', 'HEAD']),
      s.start_head ? null : git(s.cwd, ['rev-parse', 'HEAD']),
      s.repo_id ? null : git(s.cwd, ['remote', 'get-url', 'origin']),
      s.repo_id ? null : git(s.cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']),
    ]);
    // A snapshot of the working tree as it was when we first saw the session,
    // uncommitted changes included. `git stash create` writes a commit object
    // and nothing else: no ref, no change to the index or the files.
    const baseline = s.baseline || !head ? null : await stashCreate(s.cwd, 'session-board baseline');
    const repo = top ? basename(top) : basename(s.cwd);
    // Worktrees of one repository have different folders but share a remote
    // (or at least a git directory): that is what makes them the same repo.
    const repoId = s.repo_id ? null : (remote ? remote.replace(/\/\/[^@/]*@/, '//') : common);
    if (repo !== s.repo || branch !== s.branch || (head && !s.start_head) || repoId) {
      emit(s, 'meta.updated', { repo, branch, ...(head ? { head } : {}), ...(repoId ? { repo_id: repoId } : {}), ...(baseline ? { baseline } : {}) });
    }
  }

  // Usage and cost come from the agent's own session file, read at turn ends.
  const USAGE_AT = new Set(['turn.completed', 'turn.failed', 'session.ended']);
  async function refreshUsage(s) {
    if (!s.transcript || !existsSync(s.transcript)) return;
    const usage = await usageFor(s.agent, s.transcript);
    if (usage && JSON.stringify({ ...s.usage, ...usage }) !== JSON.stringify(s.usage)) {
      emit(s, 'usage.updated', usage);
    }
  }

  // Pull request for the session's branch. The agent can open, push to or
  // merge a PR with a shell command and nothing tells us, and a human can merge
  // on github.com, so this is read at turn ends and then polled.
  const prAsked = new Map();
  const prGeneration = new Map();
  async function refreshPr(s, { force = false } = {}) {
    if (!s.branch || (!isLocal(s) && !s.github && !s.cloud_id)) return false;
    if (isLocal(s) && (!s.cwd || !existsSync(s.cwd))) return false;
    if (!force && now() - (prAsked.get(s.key) || 0) < PR_POLL_MS) return false;
    prAsked.set(s.key, now());
    const generation = Symbol();
    prGeneration.set(s.key, generation);
    const [owner, repo] = (s.github || '').split('/');
    const found = await github.findPr({
      cwd: isLocal(s) ? s.cwd : null,
      slug: owner && repo ? { owner, repo } : null,
      branch: s.branch,
    });
    if (found === undefined || prGeneration.get(s.key) !== generation || store.get(s.key)?.branch !== s.branch) return false;
    s = store.get(s.key);
    const { updated, ...pr } = found || {};
    const next = found ? pr : null;
    const changed = JSON.stringify(next) !== JSON.stringify(s.pr);
    // A problem noticed while the agent was mid-turn was held back; if it is
    // still there now that the turn is over, say so.
    const overdue = force && prAlertKey(next) && prAlertKey(next) !== s.pr_alert;
    if (!changed && !overdue) return false;
    emit(s, 'pr.updated', { pr: next });
    return changed;
  }

  // Shared folders: when two live sessions work in one directory, a diff of
  // the directory cannot say who changed what. So around each shell command
  // of a session in a shared folder we note what the working tree looked like
  // before and after, and credit the difference to that session. (Two
  // commands running at the same moment can still both be credited.)
  const shared = (s) => isLocal(s) && s.cwd && existsSync(s.cwd) &&
    store.list().some((o) => o.key !== s.key && !o.archived && o.cwd === s.cwd && o.host === s.host && o.state !== 'ended' && now() - o.last_event_ts < QUIET_MS * 6);
  async function treeState(cwd) {
    const [tree, untracked] = await Promise.all([
      stashCreate(cwd, 'session-board attribution'),
      run('git', ['-C', cwd, '-c', 'core.quotePath=false', 'ls-files', '--others', '--exclude-standard', '-z']),
    ]);
    return { tree, untracked: new Set((untracked || '').split('\0').filter(Boolean)) };
  }
  const receipts = createReceipts({
    get: (key) => store.get(key), list: () => store.list(), emit, changed: (key) => { if (!closing) broadcast({ key }); }, isLocal,
    sharing: (s) => shared(s), now, timeout: receiptTimeout, onError: (err) => console.error('Receipt', err.message),
  });
  const before = new Map(); // tool_use_id -> tree state when the command began
  async function noteShellStart(s, id) {
    if (!id || !shared(s)) return;
    const state = await Promise.race([treeState(s.cwd), new Promise((r) => setTimeout(() => r(null), 1500))]);
    if (state?.tree) before.set(id, state);
    if (before.size > 200) before.delete(before.keys().next().value);
  }
  async function noteShellEnd(s, id) {
    const was = before.get(id);
    if (!was) return;
    before.delete(id);
    const is = await treeState(s.cwd);
    if (!is.tree) return;
    const changed = ((await git(s.cwd, ['diff', '--name-only', was.tree, is.tree])) || '').split('\n').filter(Boolean);
    const created = [...is.untracked].filter((f) => !was.untracked.has(f));
    const files = [...new Set([...changed, ...created])].slice(0, 100).map((f) => join(s.cwd, f));
    if (files.length) emit(store.get(s.key), 'files.attributed', { files, via: 'shell' });
  }

  // Turn snapshots: the working tree when a prompt is submitted and when the
  // turn ends, taken the same way as the shared-folder ones above, so review
  // can show only what the latest turn changed. Untracked files are not in a
  // `git stash create` commit, so their content hashes are noted beside it.
  async function snapshotTree(cwd) {
    const state = await treeState(cwd);
    if (!state.tree) return null;
    const list = [...state.untracked].slice(0, 200);
    const hashes = list.length ? ((await git(cwd, ['hash-object', '--', ...list])) || '').split('\n') : [];
    return { tree: state.tree, untracked: Object.fromEntries(list.map((p, i) => [p, (hashes[i] || '').slice(0, 12)])) };
  }
  // At a prompt the hook's answer waits for this (the agent has not started
  // yet); a snapshot that takes too long would be taken mid-turn, so it is
  // dropped and the previous turn's end snapshot stands in.
  async function snapTurn(s, at, turn, { wait = 0 } = {}) {
    if (!isLocal(s) || !s.cwd || !existsSync(s.cwd)) return;
    const taking = snapshotTree(s.cwd).catch(() => null);
    let timer;
    const late = new Promise((r) => { timer = setTimeout(() => r(null), wait); timer.unref?.(); });
    const snap = wait ? await Promise.race([taking, late]) : await taking;
    clearTimeout(timer);
    if (!snap) return;
    emit(store.get(s.key), 'tree.snapshot', { at, turn, ...snap });
    // The first prompt's snapshot is taken before the agent may act, so it is
    // also the best "since it started" baseline; the one taken when the session
    // is first looked at runs after the hook has answered and can already
    // contain the agent's first edits. The reducer keeps whichever came first.
    if (at === 'start' && !store.get(s.key)?.baseline) emit(store.get(s.key), 'meta.updated', { baseline: snap.tree });
  }

  // -> the last session touched. A report the reducer refuses is dropped
  // (nothing is written) and counted in `stats.refused`, so one malformed
  // event in a batch does not stop the rest.
  function ingest(events, stats) {
    let last = null;
    for (const ev of events) {
      let next;
      if (!stats) next = store.append(ev);
      else try { next = store.append(ev); } catch { stats.refused++; continue; }
      last = next || last;
      if (last && USAGE_AT.has(ev.type)) {
        refreshUsage(last).catch(() => {});
        const s = last;
        // After the branch lookup that the same event triggers.
        refreshGitMeta(s).catch(() => {}).then(() => refreshPr(store.get(s.key), { force: true })).catch(() => {});
      }
    }
    if (last) refreshGitMeta(last).catch(() => {});
    return last;
  }

  // --- permission round-trip --------------------------------------------------
  // A PermissionRequest hook is a request/response: whatever we answer is the
  // decision. We answer at once when a rule covers it or nobody has the board
  // open (the agent then shows its own prompt), and otherwise hold the request
  // until the human decides here.
  function release(id, body = {}) {
    const h = held.get(id);
    if (!h) return false;
    held.delete(id);
    clearTimeout(h.timer);
    if (!h.res.writableEnded) json(h.res, 200, body);
    broadcast({ key: h.key });
    return true;
  }
  function decide(id, decision, { message, remember, answers, by = 'human' } = {}) {
    const h = held.get(id);
    if (!h) return false;
    const s = store.get(h.key);
    if (decision === 'terminal') return release(id); // let the agent ask in its own UI
    if (decision === 'answer') {
      // { question text: chosen label | free text | [labels] }
      const clean = {};
      for (const [q, a] of Object.entries(answers || {})) {
        const text = Array.isArray(a) ? a.join(', ') : String(a ?? '');
        if (text.trim()) clean[q] = text.trim();
      }
      if (!Object.keys(clean).length) return false;
      release(id, answerBody(h.input, clean));
      emit(s, 'request.resolved', { id, decision: 'answer', by: 'human' });
      return true;
    }
    if (remember && decision === 'allow' && h.tool) emit(s, 'rule.added', { tool: h.tool });
    release(id, decisionBody(decision, message));
    emit(s, 'request.resolved', { id, decision, by });
    return true;
  }
  // The whole text of a waiting request, as rules must see it.
  const fullDetail = (tool, input, fallback) => (input ? summarizeToolInput(tool, input, Infinity) : null) ?? fallback;
  function holdPermission(req, res, event, input, { drop = false } = {}) {
    const id = randomUUID().slice(0, 8);
    issued.add(id);
    event.data.request_id = id;
    const s = ingest([event]);
    if (!s) return json(res, 200, {});
    const asked = s.requests.find((r) => r.id === id);
    // Not on the board (it arrived out of order and was not applied): nobody
    // could answer it there, so the agent asks in its own way at once.
    if (!asked) return json(res, 200, {});
    // Rules are matched against the whole command, not the clipped summary the
    // card shows: otherwise anything past the cut would ride along unseen.
    const detail = fullDetail(asked.tool, input, asked.detail);
    // A rule is about the command. A call that also asks for something the
    // command does not show (to run outside the sandbox, say) is decided by
    // the human each time.
    const plain = plainCall(event.data.tool, input);
    const standing = ruleCall(event.data.tool, input) && rules.some((r) => ruleMatches(r, asked.tool, detail));
    // "Allow this tool for this session" never covers a command that looks drastic.
    const perSession = plain && event.data.tool && s.auto_allow.includes(event.data.tool) && !isRisky(detail ?? summarizeToolInput(event.data.tool, input, Infinity));
    if (perSession || standing) {
      emit(s, 'request.resolved', { id, decision: 'allow', by: standing ? 'standing rule' : 'rule' });
      return json(res, 200, decisionBody('allow'));
    }
    // Claude Code keeps showing its own prompt while the hook is pending and
    // takes whichever answer comes first (verified, v2.1.330), so holding costs
    // the terminal nothing. That is not verified for other agents: for them we
    // only hold while someone actually has the board open.
    const parallel = event.agent === 'claude';
    if (!parallel && !clients.size) return json(res, 200, {});
    const timer = setTimeout(() => release(id), holdMs);
    timer.unref();
    held.set(id, { res, key: s.key, tool: event.data.tool || null, input: input || {}, timer, parallel, drop, until: now() + holdMs });
    // The agent gave up on the hook (answered in its own UI, interrupted, died).
    res.on('close', () => held.delete(id) && (clearTimeout(timer), broadcast({ key: s.key })));
    broadcast({ key: s.key });
  }
  // Nobody is watching the board any more: hand open requests back.
  let orphanTimer = null;
  function clientsChanged() {
    clearTimeout(orphanTimer);
    if (clients.size || !held.size) return;
    orphanTimer = setTimeout(() => {
      if (!clients.size) for (const [id, h] of [...held]) if (!h.parallel) release(id);
    }, 5000);
    orphanTimer.unref();
  }

  // --- talking back -------------------------------------------------------
  const sending = new Set();
  // A double click or a client retry must not type the message twice.
  let deliveryTimer;
  let closing = false;
  const delivery = deliveryCenter(store, () => {
    for (const res of clients) send(res, 'event: delivery\ndata: {}\n\n');
  }, isLocal, now, deliveryProviders, (run, prompt) => {
    store.append({ type: 'human.managed', agent: 'codex', session_id: run.thread, ts: now(), host: localHost, cwd: run.folder,
      data: { run: run.id, status: run.status, branch: run.name, prompt: prompt.slice(0,600), output: run.output?.slice(-1200) } });
  }, deliveryProviders?.availability || (async ids => (await auth.availability(ids)).map(row => {
    const id = accounts.of({ agent:row.id, host:localHost, runtime:'local' },true);
    const windows = liveWindows(id).filter(w=>now()-sampled.get(id+':'+w.kind)<=15*60000 || w.used>=100 && w.resets_at);
    return capacity(row,windows,now());
  })), rate_limits => { if (!closing && store.db.isOpen!==false) noteStatus('claude',{rate_limits}); });
  async function dispatchMessage(s, text, expected, commandId) {
    const via = replyRoute(s);
    if (sending.has(s.key)) throw Object.assign(new Error('Another message is being submitted'), { status: 409, notSent: true });
    if (expected && (expected.turns !== s.turns || expected.since !== s.since ||
        expected.cwd !== s.cwd || expected.route !== via || promptOpen(s) || s.archived ||
        ('host' in expected && expected.host !== s.host) ||
        ('lastDispatch' in expected && expected.lastDispatch !== (s.dispatch?.id || null)) ||
        ('branch' in expected && expected.branch !== s.branch) ||
        ('pr' in expected && (expected.pr !== prAlertKey(s.pr) || expected.kind !== s.waiting?.kind ||
          expected.tip !== s.tip || expected.detail !== s.waiting?.detail)))) {
      throw Object.assign(new Error('Target changed. Review the session first'), { status: 409, notSent: true });
    }
    const action = expected?.kind;
    const previous = s.dispatch;
    if (action && previous?.kind === action && previous.pr === expected.pr && previous.tip === expected.tip &&
        previous.since === s.since && previous.state !== 'failed' && expected.retry !== previous.id) {
      throw Object.assign(new Error('Already submitted. Check the original session before retrying'), { status: 409, notSent: true });
    }
    sending.add(s.key);
    try {
      emit(s, 'human.dispatch', { id: commandId || randomUUID(), via, kind: action || null, pr: prAlertKey(s.pr),
        since: s.since, tip: s.tip, text: text.slice(0,600), hash:promptHash(text), truncated:text.length > 600 });
      return await sendMessage(s, text);
    } catch (err) {
      const reason = err.message.replace(/(Bearer\s+|token=)\S+/gi, '$1…').slice(0, 350);
      emit(s, 'human.dispatch_error', { reason, uncertain: !!(err.uncertain || err.killed) });
      throw Object.assign(new Error(reason), { status: err.status || 502, notSent: !!err.notSent });
    } finally { sending.delete(s.key); }
  }
  async function sendMessage(s, text) {
    const done = (result) => {
      // Recorded as sent; it becomes "delivered" only when the agent's own
      // hook reports this prompt.
      emit(s, 'reply.sent', { text, via: result.via });
      return result;
    };
    const route = replyRoute(s);
    if (route === 'managed') {
      await delivery.resume(s, text);
      return done({ via: 'managed' });
    }
    if (route === 'tmux') {
      const t = ['-S', s.tmux.socket];
      // Asked separately: tmux rewrites control characters in its output, so
      // the two values cannot be told apart reliably on one line.
      const show = (what) => run('tmux', [...t, 'display-message', '-p', '-t', s.tmux.pane, what]);
      const [shown, where] = await Promise.all([show('#{pane_current_command}'), show('#{pane_current_path}')]);
      if (shown == null) throw Object.assign(new Error('the tmux pane this session ran in is gone'), { status: 409, notSent: true });
      // Keys go to whatever is in the pane now. If the agent has exited, that
      // is a shell and our text would be run as a command; if the pane was
      // recorded wrongly (a hook fired from a shared daemon), it is someone
      // else's terminal. Either way: do not type.
      const command = shown.trim();
      const path = (where || '').trim();
      if (SHELLS.has(command)) throw Object.assign(new Error(`the agent is no longer running in that tmux pane (it shows ${command}); typing there would run as a shell command`), { status: 409, notSent: true });
      const related = (a, b) => a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
      if (s.cwd && path && !related(path, s.cwd)) throw Object.assign(new Error('that tmux pane is in a different directory from this session; refusing to type into it'), { status: 409, notSent: true });
      // -l sends the text literally; Enter is a separate key so it is not typed.
      if ((await run('tmux', [...t, 'send-keys', '-t', s.tmux.pane, '-l', '--', text])) == null ||
          (await run('tmux', [...t, 'send-keys', '-t', s.tmux.pane, 'Enter'])) == null) {
        throw Object.assign(new Error('tmux refused the keys'), { status: 502 });
      }
      return done({ via: 'tmux' });
    }
    if (route === 'hook') {
      if (s.queued.length >= 10 || text.length > 2000) throw Object.assign(new Error('Hook queue full or message longer than 2000 characters'), { status: 409, notSent: true });
      emit(s, 'reply.queued', { text });
      return done({ via: 'hook' });
    }
    if (route === 'cloud') {
      const [bin, lead] = agentBin('claude');
      const out = await new Promise((resolve) => cloudClaude(bin, [...lead, '-p', '--cloud', `https://claude.ai/code/session_${s.cloud_id}`, '--', text],
        { timeout: 60_000, windowsHide: true, env:agentEnv('claude') }, (err, stdout, stderr) => resolve({ err, text: `${stdout || ''}${stderr || ''}`.trim() })));
      if (out.err) throw Object.assign(new Error(`Claude Cloud: ${out.text.split('\n').pop() || out.err.code || 'CLI error'}`), { status: 502, uncertain: !!out.err.killed });
      return done({ via: 'cloud' });
    }
    if (route === 'queue') {
      if (!s.cwd || !existsSync(s.cwd)) throw Object.assign(new Error('Original Codex directory unavailable'), { status: 409, notSent: true });
      const [bin, lead] = agentBin('codex');
      const out = await new Promise((resolve) => queueCodex(bin, [...lead, 'queue', '--thread', s.session_id, '--message', text, '--resume'],
        { cwd: s.cwd, env:agentEnv('codex'), timeout: 20_000 }, (err, stdout, stderr) => resolve({ err, text: `${stdout || ''}${stderr || ''}`.trim() })));
      if (out.err) throw Object.assign(new Error(`codex queue failed: ${out.text.split('\n').pop() || out.err.code || 'CLI error'}`), { status: 502, uncertain: !!out.err.killed });
      // Queued, but no Codex server has the session open to run it (no
      // daemon). Codex keeps it and runs it when the session is next opened
      // (verified on 0.172); the board says so rather than "sent".
      return done({ via: /could not resume/i.test(out.text) ? 'queue-held' : 'queue' });
    }
    if (route === 'headless') {
      if (!s.cwd || !existsSync(s.cwd)) throw Object.assign(new Error('the session directory no longer exists'), { status: 409, notSent: true });
      // The agent process is gone, so continue the same session without a
      // terminal. Its hooks report back here like any other turn. The text
      // goes after `--` so a message that starts with "-" is not read as a flag.
      const [cmd, args] = s.agent === 'claude'
        ? ['claude', ['-p', '--resume', s.session_id, '--', text]]
        : ['codex', ['exec', 'resume', s.session_id, '--', text]];
      await launch(cmd, args, s.cwd);
      return done({ via: 'headless' });
    }
    throw Object.assign(
      new Error(isLocal(s) && s.tmux?.pane
        ? 'the terminal is showing a prompt; typing now would answer it. Deal with the open request first'
        : 'this session is open in a terminal the board cannot type into (not tmux, not on this machine)'),
      { status: 409, notSent: true },
    );
  }

  // scope 'session' narrows everything to the files this session's edit
  // tools touched. Changes it made through shell commands are not attributed,
  // so the whole-tree view stays one click away.
  // Four ways to cut the diff:
  //   turn     what changed in the working tree during the latest turn: the
  //            tree now against the snapshot taken when that turn began
  //   since    everything that changed in the working tree since the session
  //            was first seen, whoever or whatever changed it (shell commands
  //            included). Exact when the session has the directory to itself.
  //   session  only the files this session's edit tools touched
  //   all      the whole working tree against the last commit
  async function workingTree(s, scope = 'all') {
    if (!isLocal(s) && s.cloud_id) return branchReview(s);
    if (!isLocal(s) || !s.cwd || !existsSync(s.cwd)) return { available: false };
    const exists = async (ref) => (await run('git', ['-C', s.cwd, 'cat-file', '-e', `${ref}^{commit}`])) != null;
    const sinceOk = scope === 'since' && !!s.baseline && (await exists(s.baseline));
    const turn = scope === 'turn' ? turnBase(s) : null;
    const turnOk = !!turn && (await exists(turn.tree));
    const base = turnOk ? turn.tree : sinceOk ? s.baseline : 'HEAD';
    const own = scope === 'session' && s.files.length ? ['--', ...s.files] : [];
    // Names as they are (core.quotePath=false, status -z): a file named in
    // Chinese would otherwise come back as "\344\270\255…" and never match a
    // file on disk, so it was left out of the review.
    const Q = ['-c', 'core.quotePath=false'];
    const [status, stat, tracked] = await Promise.all([
      run('git', ['-C', s.cwd, ...Q, 'status', '--porcelain', '-z', '-uall', ...own]),
      git(s.cwd, [...Q, 'diff', base, '--stat', ...own]),
      run('git', ['-C', s.cwd, ...Q, 'diff', base, ...own]),
    ]);
    if (status == null && tracked == null) return { available: false };
    // New files are not in `git diff HEAD`; show them as additions too.
    let fresh = [];
    const entries = (status || '').split('\0');
    for (let i = 0; i < entries.length; i++) {
      const e = entries[i];
      if (e.startsWith('?? ')) fresh.push(e.slice(3));
      else if (/^[RC]/.test(e)) i++; // a rename is followed by its old name
    }
    if (turnOk) {
      // Leave out untracked files that were already there, unchanged, when the turn began.
      const known = fresh.filter((f) => turn.untracked[f]);
      const now = known.length ? ((await git(s.cwd, ['hash-object', '--', ...known])) || '').split('\n') : [];
      const same = new Set(known.filter((f, i) => now[i] && now[i].startsWith(turn.untracked[f])));
      fresh = fresh.filter((f) => !same.has(f));
    }
    fresh = fresh.slice(0, 30);
    const added = await Promise.all(
      fresh.map((f) => run('git', ['-C', s.cwd, ...Q, 'diff', '--no-index', '--', '/dev/null', f], { okCodes: [1] })),
    );
    const diff = [tracked, ...added].filter(Boolean).join('\n');
    // Per file: its current content hash, and whether the human has reviewed
    // exactly this content (a later change makes it unreviewed again).
    const paths = [...new Set(diff.split(/^(?=diff --git )/m).map(diffPath).filter((p) => p != null))].slice(0, 200);
    const present = paths.filter((p) => existsSync(join(s.cwd, p)));
    const hashes = present.length ? ((await git(s.cwd, ['hash-object', '--', ...present])) || '').split('\n') : [];
    const hashOf = new Map(present.map((p, i) => [p, hashes[i] || null]));
    const files = paths.map((p) => {
      const hash = hashOf.get(p) || 'deleted';
      return { path: p, hash, viewed: s.viewed[p] === hash, changed_since_viewed: !!s.viewed[p] && s.viewed[p] !== hash };
    });
    return {
      available: true,
      scope: turnOk ? 'turn' : sinceOk ? 'since' : own.length ? 'session' : 'all',
      baseline: !!s.baseline,
      turn_available: !!turnBase(s),
      ...(turnOk ? { turn: s.turns, turn_since: turn.ts } : {}),
      files,
      attributed: s.files.length,
      status: status || '',
      stat: stat || '',
      diff: diff.slice(0, MAX_DIFF),
      truncated: diff.length > MAX_DIFF,
    };
  }

  // Coming back to a session cold: what was asked, and what has happened
  // since the human last looked, counted from the event log.
  function brief(s, since) {
    const events = store.events(s.key, 3000).filter((e) => e.ts > since && !e.late);
    const count = (type, pred = () => true) => events.filter((e) => e.type === type && pred(e)).length;
    const decisions = events.filter((e) => e.type === 'request.resolved' && e.data?.decision).map((e) => ({ decision: e.data.decision, by: e.data.by }));
    return {
      first_prompt: s.first_prompt,
      since,
      turns: count('prompt.submitted'),
      tools: count('tool.started'),
      failed_commands: count('tool.finished', (e) => e.data?.ok === false),
      requests: count('permission.requested') + count('question.asked'),
      allowed: decisions.filter((d) => d.decision === 'allow' || d.decision === 'answer').length,
      // Stopping a session declines what it was asking, but that was no answer to the request.
      denied: decisions.filter((d) => d.decision === 'deny' && d.by !== 'stop').length,
      by_rule: decisions.filter((d) => d.by && d.by !== 'human' && d.by !== 'stop').length,
      compactions: count('context.compacted'),
      total_compactions: s.compactions,
    };
  }

  // Would this session's branch merge cleanly with the branches of the other
  // live sessions in the same repository? A dry run: nothing is written.
  async function conflicts(s, coverage) {
    if (!isLocal(s) || !s.cwd || !s.branch || s.branch === 'HEAD' || !existsSync(s.cwd)) return [];
    const repo = s.repo_id || s.repo;
    const others = store.list().filter((o) => o.key !== s.key && !o.archived && o.state !== 'ended' &&
      (o.repo_id || o.repo) === repo && o.branch && o.branch !== s.branch && o.branch !== 'HEAD');
    const out = [];
    const branches = [...new Set(others.map(o => o.branch))];
    coverage.skipped = branches.slice(6);
    for (const branch of branches.slice(0, 6)) {
      const res = await new Promise((resolve) => execFile('git', ['-C', s.cwd, 'merge-tree', '--write-tree', '--name-only', '--', s.branch, branch],
        { timeout: 8000, maxBuffer: 4 << 20 }, (err, stdout) => resolve({ code: err ? err.code : 0, stdout: stdout || '' })));
      if (![0,1].includes(res.code)) { coverage.unknown.push(branch); continue; }
      coverage.checked.push(branch);
      if (!res.code) continue;
      const files = res.stdout.split('\n\n')[0].split('\n').slice(1,9).filter(Boolean);
      out.push({ branch, with: others.filter((o) => o.branch === branch).map((o) => o.title || o.session_id).slice(0, 2), files });
    }
    return out;
  }

  // Cloud sessions through git. Once a minute each known remote is asked, in
  // one small request, where its session branches point. Only when something
  // moved is anything fetched and worked out again (changed files, distance
  // from the default branch, whether it would conflict).
  const RECENT_MS = 30 * 60 * 1000;
  const remotes = new Map(); // url -> { sig, baseSha, dir, base, branches: Map(cloud id -> branch facts) }
  const cloudRef = new Map(); // session key -> { url, dir, ref } for showing its diff
  async function knownRemotes() {
    const dirs = new Set([...store.list().filter((s) => isLocal(s) && s.cwd).map((s) => s.cwd), ...(cloudGit.dirs ? cloudGit.dirs() : [])]);
    const urls = new Set(cloudGit.urls ? await cloudGit.urls() : []);
    for (const dir of [...dirs].slice(0, 80)) {
      const url = await remoteOf(dir);
      if (url) urls.add(url);
    }
    return [...urls].slice(0, 40);
  }
  // One scan at a time. A scan of many remotes can take longer than the minute
  // between scans (or someone asks for one meanwhile): a second one alongside
  // it fetched into the same caches and could delete a cache the first was
  // still reading. A caller that asks during a scan gets that scan's answer.
  let cloudScanning = null;
  function scanCloudBranches() {
    cloudScanning ||= scanCloudOnce().finally(() => { cloudScanning = null; });
    return cloudScanning;
  }
  async function scanCloudOnce() {
    if (!cloudGit) return { remotes: 0, sessions: 0 };
    const urls = await knownRemotes();
    let found = 0;
    for (const url of urls) {
      const seen = await lsRemote(url);
      if (!seen) continue;
      const sig = `${seen.base}@${seen.baseSha}|${[...seen.heads].sort().join(',')}`;
      let st = remotes.get(url);
      if (!st || st.sig !== sig) {
        const read = await readRemote(url, cloudGit.cacheRoot, seen);
        if (!read) continue;
        const branches = new Map();
        for (const b of read.branches) {
          const was = st?.branches.get(b.cloud_id);
          if (was && was.sha === b.sha && st.baseSha === seen.baseSha) Object.assign(b, { files: was.files, conflicts: was.conflicts });
          else {
            // Trees are fetched on demand for these; do them only when the branch moved.
            b.files = await branchFiles(read.dir, b.ref).catch(() => null);
            b.conflicts = seen.base ? await branchConflicts(read.dir, b.ref).catch(() => null) : null;
            // Its own commits are as they were: what changed is the default branch.
            b.base_moved = !!was && was.sha === b.sha && st.baseSha !== seen.baseSha;
          }
          branches.set(b.cloud_id, b);
        }
        // A branch that is gone from the remote: merged and deleted, or abandoned.
        for (const [id] of st?.branches || []) {
          if (branches.has(id)) continue;
          const s = store.list().find((x) => x.cloud_id === id);
          if (s) emit(s, 'cloud.branch.gone', {});
        }
        st = { sig, baseSha: seen.baseSha, dir: read.dir, base: read.base, branches };
        remotes.set(url, st);
      }
      const slug = parseRemote(url);
      const repo = url.replace(/\.git\/?$/, '').split(/[/:]/).pop();
      const repoId = url.replace(/\/\/[^@/]*@/, '//');
      const byCloud = new Map(store.list().filter((x) => x.cloud_id).map((x) => [x.cloud_id, x]));
      for (const b of st.branches.values()) {
        const have = byCloud.get(b.cloud_id);
        const ref = have ? { agent: have.agent, session_id: have.session_id } : { agent: 'claude', session_id: `session_${b.cloud_id}` };
        const recent = now() - b.ts < RECENT_MS;
        const moved = !have || have.tip !== b.sha;
        const s = store.append({
          ...ref, ts: now(), host: 'claude-cloud', runtime: 'cloud', cloud_id: b.cloud_id,
          eid: `git:${b.sha}:${st.baseSha}:${recent}`, type: 'cloud.branch',
          data: {
            branch: b.branch, repo, repo_id: repoId, github: slug ? `${slug.owner}/${slug.repo}` : null, tip: b.sha, subject: b.subject, ts: b.ts, recent,
            url: `https://claude.ai/code/session_${b.cloud_id}`, base: st.base, ahead: b.ahead, behind: b.behind,
            files: b.files, conflicts: b.conflicts, base_moved: !!b.base_moved, commits: b.commits,
          },
        });
        if (s) {
          cloudRef.set(s.key, { url, dir: st.dir, ref: b.ref });
          refreshPr(s, { force: moved }).catch(() => {});
        }
        found += 1;
      }
    }
    return { remotes: urls.length, sessions: found };
  }
  const cloudScanner = cloudGit ? setInterval(() => scanCloudBranches().catch(() => {}), 60_000) : null;
  cloudScanner?.unref();

  // A cloud session's work, read from the hub's own copy of its branch.
  async function branchReview(s) {
    const at = cloudRef.get(s.key);
    if (!at) return { available: false };
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s.tip || '')) return { available: false };
    const d = await branchDiff(at.dir, s.tip);
    if (!d) return { available: false };
    return {
      available: true, scope: 'branch', tip: s.tip, base: s.base_branch, baseline: true, attributed: d.files.length, status: '', stat: d.stat, diff: d.diff, truncated: d.truncated,
      files: d.files.map((f) => ({ ...f, viewed: s.viewed[f.path] === f.hash, changed_since_viewed: !!s.viewed[f.path] && s.viewed[f.path] !== f.hash })),
    };
  }
  // Would it conflict with the other session branches on the same remote?
  async function branchClashes(s, coverage) {
    const at = cloudRef.get(s.key);
    if (!at) return [];
    const out = [];
    for (const [key, other] of cloudRef) {
      if (key === s.key || other.url !== at.url) continue;
      const o = store.get(key);
      if (!o || o.archived || o.state === 'ended') continue;
      if (out.length >= 5) { coverage.skipped.push(o.branch); continue; }
      const files = await branchConflicts(at.dir, at.ref, other.ref);
      (files ? coverage.checked : coverage.unknown).push(o.branch);
      if (files?.length) out.push({ branch: o.branch, with: [o.title || o.session_id], files });
    }
    return out;
  }

  // Codex through its own local server: every Codex thread on this machine,
  // from any client, plus the account's usage windows.
  const codexSeen = new Map();
  const cloudSnap = new Map(); // cloud id -> its last vendor snapshot, as sent
  // One poll at a time: Codex's server can be slow to answer, and a second
  // poll started meanwhile closed the first one's connection.
  let codexPolling = null;
  function scanCodex() {
    codexPolling ||= scanCodexOnce().finally(() => { codexPolling = null; });
    return codexPolling;
  }
  async function scanCodexOnce() {
    if (!codexApp) return null;
    const snap = await codexApp.poll().catch(() => null);
    if (!snap) return null;
    for (const t of snap.threads) {
      // Old, stopped threads are history, not something to put on the board now.
      const fresh = t.status === 'active' || (t.updated && now() - t.updated < 3 * 86_400_000) || store.get(`codex:${t.id}`);
      if (!fresh) continue;
      const data = { title: t.title, cwd: t.cwd, branch: t.branch, repo_id: t.repo_id, client: t.client, status: t.status, waiting: t.waiting, unread: t.unread };
      // Only adjacent identical observations are duplicates. Active → idle → active is real.
      const sig = JSON.stringify(data);
      if (codexSeen.get(t.id) === sig) continue;
      store.append({ agent: 'codex', session_id: t.id, ts: now(), host: localHost, cwd: t.cwd, type: 'codex.thread', data });
      codexSeen.set(t.id, sig);
    }
    if (snap.limits) {
      codexLimits = snap.limits;
      // The local server runs with this hub's CODEX_HOME, so these are that account's.
      const id = accounts.of({ agent: 'codex', host: localHost, runtime: 'local' }, true);
      if (id && noteLimits(id, snap.limits)) {
        dirty.add('__quota__');
        broadcast({});
      }
    }
    return { threads: snap.threads.length, limits: !!snap.limits, live: !!snap.live };
  }
  let codexLimits = null;
  const codexScanner = codexApp ? setInterval(() => scanCodex().catch(() => {}), 15_000) : null;
  codexScanner?.unref();

  // --- upkeep -----------------------------------------------------------------
  // Reconciliation: a session we show as active, on this machine, silent for a
  // while, with no agent process behind it, is marked unknown instead of
  // being left "working" forever. Runs at startup and then every minute.
  // How much the lost-session check can see on this machine (see reconcile.js):
  // shown on the board when it is less than everything, never silently.
  let liveness = null;
  const livenessView = () => liveness && { mode: liveness, platform: process.platform };
  async function reconcile() {
    const suspects = store.list().filter(
      (s) => !s.archived && isLocal(s) && (s.state === 'working' || s.state === 'needs_input') &&
        now() - s.last_event_ts > SETTLE_MS &&
        // A hook we are still holding open is the agent waiting on us, alive.
        ![...held.values()].some((h) => h.key === s.key) &&
        // A Codex thread known only from Codex's own server: that server says
        // when it stops. Its state is re-sent only when it changes, so a thread
        // marked lost here would stay lost while Codex still runs it.
        !(codexApp && s.agent === 'codex' && s.listed && !s.hooked),
    );
    // The first run always looks, so the board can say what this check can see.
    if (!suspects.length && liveness) return 0;
    const procs = await agents();
    const mode = livenessOf(procs);
    if (mode !== liveness) {
      liveness = mode;
      dirty.add('__quota__'); // re-sends the top-level fields
      broadcast({});
    }
    let lost = 0;
    for (const s of suspects) {
      const reason = orphanReason(s, procs);
      // Seen running, in its own folder: its silence is not a crash.
      if (!reason && mode === 'full') aliveAt.set(s.key, now());
      if (!reason) continue;
      emit(s, 'session.lost', { reason });
      lost += 1;
    }
    return lost;
  }
  // Settlement: outcomes the hub can establish from recorded facts are closed
  // without waiting for a click, whether or not anyone has the board open.
  //  - merged:   a reviewed-pending branch whose commits are now in the default
  //              branch has been accepted by whoever merged it.
  //  - inactive: a finished session nobody has touched for a week is archived.
  // Squash and rebase merges rewrite commits, so git alone cannot see them: for
  // those the pull request's own state is the evidence. A PR counts only when
  // what was merged is exactly what this session left on its branch (same head
  // commit), so an old merged PR from a reused branch name settles nothing.
  const baseRef = async (cwd) => (await git(cwd, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])) ||
    (await git(cwd, ['rev-parse', '--verify', '--quiet', '--abbrev-ref', 'main'])) ||
    (await git(cwd, ['rev-parse', '--verify', '--quiet', '--abbrev-ref', 'master']));
  async function mergedInto(cwd, branch) {
    const base = await baseRef(cwd);
    if (!base || base === branch || base.endsWith(`/${branch}`)) return null;
    const tip = await git(cwd, ['rev-parse', '--verify', '--quiet', branch]);
    if (!tip) return null;
    const merged = await run('git', ['-C', cwd, 'merge-base', '--is-ancestor', tip, base]);
    return merged == null ? null : { tip, base };
  }
  async function pollPrs() {
    let changed = 0;
    for (const s of store.list()) {
      if (s.archived || now() - s.last_event_ts > PR_WATCH_MS) continue;
      // Worth asking while something can still change: work awaiting review,
      // or a PR we know to be open.
      if (s.state !== 'review' && s.pr?.state !== 'open') continue;
      if (await refreshPr(s).catch(() => false)) changed += 1;
    }
    return changed;
  }
  async function settle() {
    await pollPrs();
    let settled = 0;
    for (const s of store.list()) {
      if (s.archived) continue;
      if (s.state === 'ended' && now() - s.last_event_ts > STALE_MS) {
        emit(s, 'session.settled', { reason: 'inactive' });
        settled += 1;
      } else if (s.state === 'review' && isLocal(s) && s.cwd && s.branch && s.start_head && existsSync(s.cwd)) {
        const tip = await git(s.cwd, ['rev-parse', '--verify', '--quiet', s.branch]);
        // The branch must have moved since we first saw it: a branch with no
        // new commits is trivially "in" the default branch.
        if (!tip || tip === s.start_head) continue;
        const m = await mergedInto(s.cwd, s.branch);
        if (m) {
          emit(s, 'session.settled', { reason: 'merged', into: m.base, by: 'git' });
          settled += 1;
        } else if (s.pr?.state === 'merged' && s.pr.head_sha === tip) {
          emit(s, 'session.settled', { reason: 'merged', into: s.pr.base, by: 'pull request', pr: s.pr.number });
          settled += 1;
        }
      }
    }
    return settled;
  }

  // The default branch moved (a pull request was merged and pulled, or a
  // session merged into it): the other live branches of the repository are
  // dry-run merged into it again (`git merge-tree`, nothing is written). One
  // that now conflicts gets a low-priority card offering to ask it to rebase.
  // This reads the local copy of the default branch and never fetches, so a
  // merge on github.com counts once something here has pulled it. (Cloud
  // sessions are measured against the remote by the git scan above.)
  const baseSeen = new Map(); // folder -> commit its default branch pointed at when last looked
  async function checkBases() {
    const live = store.list().filter((s) => !s.archived && s.state !== 'ended' && s.settled !== 'merged' && isLocal(s) &&
      s.cwd && s.branch && s.branch !== 'HEAD' && existsSync(s.cwd));
    const moved = new Map(); // folder -> base ref, for the folders whose base moved
    for (const cwd of [...new Set(live.map((s) => s.cwd))].slice(0, 60)) {
      const base = await baseRef(cwd);
      const sha = base && (await git(cwd, ['rev-parse', '--verify', '--quiet', base]));
      if (!sha) continue;
      const was = baseSeen.get(cwd);
      baseSeen.set(cwd, sha);
      if (was && was !== sha) moved.set(cwd, base);
    }
    let checked = 0;
    for (const s of live) {
      const base = moved.get(s.cwd);
      if (!base) continue;
      const short = base.replace(/^origin\//, '');
      if (s.branch === short) continue;
      const res = await new Promise((resolve) => execFile('git', ['-C', s.cwd, 'merge-tree', '--write-tree', '--name-only', '--end-of-options', base, s.branch],
        { timeout: 8000, maxBuffer: 4 << 20 }, (err, stdout) => resolve({ code: err ? err.code : 0, stdout: stdout || '' })));
      if (res.code !== 0 && res.code !== 1) continue; // could not tell
      const files = res.code === 0 ? [] : res.stdout.split('\n').slice(1).filter((l) => l && !l.includes(' ')).slice(0, 12);
      const cur = store.get(s.key);
      if (cur.base_branch === short && JSON.stringify(cur.base_conflicts) === JSON.stringify(files)) continue;
      emit(cur, 'base.checked', { base: short, conflicts: files, moved: true });
      checked += 1;
    }
    return checked;
  }

  // Sessions shown as working whose hooks went silent: read the end of their
  // transcript (local ones only, 64 KB at most, a few per minute) for what
  // the hooks did not say. Evidence for the human, never a state change.
  async function probeSilent({ max = 20 } = {}) {
    let read = 0;
    for (const s of store.list()) {
      const silent = !s.archived && s.hooked && s.state === 'working' && now() - (s.last_work_ts || s.last_event_ts) >= SILENT_MS;
      if (!silent) {
        tails.delete(s.key);
        aliveAt.delete(s.key);
        continue;
      }
      if (!isLocal(s) || !s.transcript || read >= max) continue;
      read += 1;
      const tail = await transcriptTail(s.agent, s.transcript).catch(() => null);
      const was = tails.get(s.key);
      if (tail) tails.set(s.key, { at: now(), ...tail });
      else tails.delete(s.key);
      const sig = (x) => (x ? JSON.stringify([x.mtime, x.pending, x.ended]) : '');
      if (sig(tail) !== sig(was)) broadcast({ key: s.key });
    }
    return read;
  }
  // Installed agent CLI versions against the ones the board was verified with.
  let cliVersions = null;
  async function checkVersions() {
    if (!versions) return null;
    const next = await versions().catch(() => null);
    if (next && JSON.stringify(next) !== JSON.stringify(cliVersions)) {
      cliVersions = next;
      dirty.add('__quota__'); // re-sends the top-level fields
      broadcast({});
    }
    return cliVersions;
  }
  checkVersions();

  // Per-session memory the hub keeps beside the store. Without this each map
  // grows by one entry for every session ever seen, for as long as the hub runs.
  function prune() {
    const live = (key) => { const x = store.get(key); return !!x && !x.archived; };
    for (const m of [contextPct, looked, prAsked, prGeneration, cloudRef]) for (const key of m.keys()) if (!live(key)) m.delete(key);
    // Keep what was last sent for a session that is archived but still in the
    // store: forgetting it made the next scan append the same snapshot again,
    // every minute, for as long as Codex or the cloud kept listing it.
    for (const id of codexSeen.keys()) if (!store.get(`codex:${id}`)) codexSeen.delete(id);
    const clouds = new Set();
    const open = new Set(held.keys());
    for (const x of store.list()) {
      if (x.cloud_id) clouds.add(x.cloud_id);
      if (x.archived) continue;
      for (const r of x.requests || []) if (r.id) open.add(r.id);
    }
    for (const id of cloudSnap.keys()) if (!clouds.has(id)) cloudSnap.delete(id);
    for (const id of issued) if (!open.has(id)) issued.delete(id);
    return { contextPct: contextPct.size, looked: looked.size, prAsked: prAsked.size, cloudRef: cloudRef.size, codexSeen: codexSeen.size, cloudSnap: cloudSnap.size, issued: issued.size };
  }
  const reconciler = setInterval(() => {
    prune();
    reconcile().catch(() => {}).then(() => probeSilent()).catch(() => {});
    settle().catch(() => {}).then(() => checkBases()).catch(() => {});
    checkVersions();
  }, 60_000);
  reconciler.unref();

  // Backfill: sessions found in the agents' history files that the hub has
  // never seen (they predate the hooks). Imported as history, never as live.
  async function backfill({ days = 7 } = {}) {
    // A session already on the board is not read again: its file can be large.
    const found = await history({ days, now: now(), known: (agent, id) => !!store.get(`${agent}:${id}`) });
    let imported = 0;
    for (const f of found) {
      const id = { agent: f.agent, session_id: String(f.summary.session_id) };
      if (store.get(`${id.agent}:${id.session_id}`)) continue;
      const { session_id, cwd, ...data } = f.summary;
      store.append({ ...id, ts: f.mtime, host: localHost, cwd, transcript: f.path, type: 'session.imported', data });
      if (f.usage) store.append({ ...id, ts: f.mtime, type: 'usage.updated', data: f.usage });
      imported += 1;
    }
    return { scanned: found.length, imported };
  }

  // First run: a board with nothing on it imports the last week of history by
  // itself, so the human does not have to find a button for it.
  let firstRun = null;
  async function importIfEmpty({ days = 7 } = {}) {
    if (store.list().length) return null;
    firstRun = { days, ...(await backfill({ days })) };
    return firstRun;
  }

  // --- health: doctor's read-only checks, for the Settings dialog ---------
  // Running them starts a few short processes (agent --version, tmux, gh), so
  // a result is reused for a little while.
  let healthCache = null;
  const healthCtx = () => ({ url: hubUrl, env: settings.env(), agents, verify: false, ...health });
  async function healthReport({ fresh = false } = {}) {
    if (!fresh && healthCache && now() - healthCache.at < 15_000) return healthCache;
    const checks = (await localChecks(healthCtx(), health.checks))
      .map((c) => (c.command?.startsWith('session-board ') ? { ...c, command: cli + c.command.slice('session-board'.length) } : c));
    if (firstRun) {
      checks.push(firstRun.imported
        ? { id: 'history', section: 'history', status: 'ok', text: 'imported {n} past sessions from the last {days} days', vars: { n: firstRun.imported, days: firstRun.days } }
        : { id: 'history', section: 'history', status: 'note', text: 'no past sessions from the last {days} days were found', vars: { days: firstRun.days }, fix: 'sessions appear here as soon as an agent with hooks installed starts' });
    }
    healthCache = { at: now(), cli, checks, failed: checks.filter((c) => c.status === 'fail').length };
    return healthCache;
  }
  // Each one changes an agent's own config, so it runs only on an explicit click.
  const doFix = fixes || {
    'hooks:claude': () => installHooks('claude', { url: hubUrl, host: localHost || undefined, token }),
    'hooks:codex': () => installHooks('codex', { url: hubUrl, host: localHost || undefined, token }),
    statusline: () => installStatusline({ remember: rememberOriginal, forget: forgetOriginal, original: originalCommand }),
  };

  // --- http -----------------------------------------------------------------
  function json(res, status, body) {
    res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  }

  // The board can approve commands, so a web page in the same browser must not
  // be able to drive it. Without a token we only answer requests addressed to
  // a local name (stops DNS rebinding) and refuse cross-origin ones (stops
  // CSRF). With a token, the token is the gate: in the Authorization header
  // (hooks, the command bridge, the CLI), or for the browser in a cookie it got
  // in exchange for ?token= once, so the token does not stay in URLs where
  // history and proxy logs keep it. Compared in constant time either way.
  // The cookie is named after the token, so two hubs on one host do not
  // overwrite each other's (cookies ignore the port).
  const tokenCookie = token ? `session_board_${createHash('sha256').update(String(token)).digest('hex').slice(0, 12)}` : null;
  const cookieOf = (req, name) => {
    for (const part of String(req.headers.cookie || '').split(';')) {
      const at = part.indexOf('=');
      if (at > 0 && part.slice(0, at).trim() === name) {
        try { return decodeURIComponent(part.slice(at + 1).trim()); } catch { return null; }
      }
    }
    return null;
  };
  // SameSite treats every port on a host as one site, so a page served from
  // another local port would still send the cookie: check the origin too.
  const sameOrigin = (req) => {
    const site = req.headers['sec-fetch-site'];
    if (site && site !== 'same-origin' && site !== 'none') return false;
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
      const u = new URL(origin);
      return u.origin===origin && ['http:','https:'].includes(u.protocol) && u.host===req.headers.host;
    } catch { return false; }
  };
  // Settings decide where phone notifications go, and a fix rewrites an agent's
  // config. Any program on this machine can reach the hub, so these take a
  // browser's own request from the board page (it sends Origin, and JSON
  // needs CORS from anywhere else) or the token, never a bare local POST.
  const pageOrToken = (req) =>
    req.headers['content-type']?.split(';')[0] === 'application/json' &&
    ((req.headers.origin && sameOrigin(req)) || (token && sameToken(String(req.headers.authorization || ''), 'Bearer ' + token)));
  function guard(req) {
    if (token) {
      const header = String(req.headers.authorization || '');
      if (header.startsWith('Bearer ') && sameToken(header.slice(7), token)) return null;
      const cookie = cookieOf(req, tokenCookie);
      if (cookie == null || !sameToken(cookie, token)) return 401;
      return sameOrigin(req) ? null : 403;
    }
    const host = (req.headers.host || '').replace(/:\d+$/, '');
    if (!hostNames.has(host)) return 403;
    return sameOrigin(req) ? null : 403;
  }

  async function handle(req, res, { admitted = false, dropBox: viaDrop = false } = {}) {
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('X-Session-Board', '1');
    res.setHeader('Content-Security-Policy',"default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const url = new URL(req.url, 'http://localhost');
    const path = url.pathname;
    const body = async () => JSON.parse((await readBody(req)) || '{}');

    // A link from a phone notification: the secret in it is the permission,
    // so it skips the board's own gate, and answers nothing else.
    const phone = !viaDrop && path.match(/^\/approve\/([A-Za-z0-9_-]{32})(?:\/(info|allow|deny))?$/);
    if (phone) {
      res.setHeader('cache-control', 'no-store');
      if (!phone[2] && req.method === 'GET') {
        res.writeHead(200, { 'content-type': MIME['.html'], 'x-frame-options': 'DENY' });
        return res.end(await readFile(join(PUBLIC, 'approve.html')));
      }
      const a = openApproval(phone[1]);
      if (phone[2] === 'info' && req.method === 'GET') {
        if (!a) return json(res, 410, { error: 'this link no longer works' });
        const s = store.get(a.key);
        const h = held.get(a.id);
        const r = s?.requests.find((x) => x.id === a.id);
        const detail = fullDetail(h.tool, h.input, r?.detail) || '';
        return json(res, 200, {
          title: s?.title || s?.session_id || '', agent: s?.agent || null, repo: s?.repo || null, branch: s?.branch || null, host: s?.host || null,
          tool: r?.tool || h.tool || null, detail: detail.slice(0, 8000), clipped: detail.length > 8000, risky: isRisky(detail), expires: Math.min(a.exp, h.until ?? a.exp),
        });
      }
      if (phone[2] && phone[2] !== 'info' && req.method === 'POST') {
        if (!a) return json(res, 410, { error: 'this link no longer works' });
        // Used once: every link for this request stops working.
        for (const [k, x] of approvals) if (x.id === a.id) approvals.delete(k);
        return decide(a.id, phone[2], { by: 'phone', message: phone[2] === 'deny' ? 'Denied from session-board on the phone.' : undefined }) ? json(res, 200, { ok: true, decision: phone[2] }) : json(res, 410, { error: 'this link no longer works' });
      }
      return json(res, 405, { error: 'method not allowed' });
    }

    if (!admitted && (path.startsWith('/ingest/') || path.startsWith('/api/'))) {
      const denied = guard(req);
      if (denied) return json(res, denied, { error: denied === 401 ? 'unauthorized' : 'forbidden' });
    }

    // --- ingest ---------------------------------------------------------
    const hook = path.match(/^\/ingest\/(claude|codex)$/);
    if (hook && req.method === 'POST') {
      // A hook must never fail because of us: anything unreadable gets the
      // empty "no opinion" answer.
      let payload;
      try {
        payload = JSON.parse(await readBody(req));
      } catch {
        return json(res, 200, {});
      }
      // The triage runner is itself an agent session; it stays off the board.
      if (payload.cwd && ignoreCwds.includes(payload.cwd)) return json(res, 200, {});
      const q = url.searchParams;
      // Codex runs hooks in a shared background server, so a terminal named
      // in a Codex hook's environment belongs to whichever terminal started
      // that server, not to this session. Never target it.
      const tmux = hook[1] === 'claude' && q.get('tmux_pane') && q.get('tmux_socket')
        ? { socket: q.get('tmux_socket'), pane: q.get('tmux_pane') }
        : null;
      // A hook running inside a Claude Code cloud container names its cloud
      // session in a header (empty everywhere else).
      const cloudId = cloudSuffix(req.headers['x-cloud-session']) || cloudSuffix(q.get('cloud'));
      // Hooks committed to a repository for its cloud sessions also load when
      // the repository is opened locally, where the machine's own hooks
      // already report. Those are marked only=cloud and ignored off-cloud.
      if (q.get('only') === 'cloud' && !cloudId) return json(res, 200, {});
      const raw = fromHook(hook[1], payload, {
        host: cloudId ? 'claude-cloud' : q.get('host'),
        runtime: q.get('runtime'),
        cloudId,
        now: now(),
        seq: q.has('seq') ? Number(q.get('seq')) : null,
        source: q.get('source'),
        tmux,
      });
      const events = viaDrop ? raw.map(dropped).filter(dropMayTouch) : raw;
      if (viaDrop && raw.length && !events.length) return json(res, 200, {});
      if (payload.hook_event_name === 'PermissionRequest' && events.length) {
        // Each request held open is a socket kept for minutes. The drop box's
        // token sits in every cloud session's environment, so one sender could
        // otherwise hold thousands. Past the cap the agent asks in its own UI.
        if (viaDrop && [...held.values()].filter((h) => h.drop).length >= DROP_HELD_MAX) return json(res, 200, {});
        return holdPermission(req, res, events[0], payload.tool_input, { drop: viaDrop });
      }
      const s = ingest(events);
      // Snapshot the working tree at both edges of a turn (see snapTurn). The
      // end is numbered now, before a queued reply below starts the next turn.
      if (s && events.some((e) => e.type === 'turn.completed' || e.type === 'turn.failed')) snapTurn(s, 'end', s.turns).catch(() => {});
      if (s && events.some((e) => e.type === 'prompt.submitted')) await snapTurn(s, 'start', s.turns, { wait: turnSnapshotMs }).catch(() => {});
      // Hooks are a two-way street. The answer to one can tell the agent to
      // stop, or, when its turn has just ended, hand it what the human
      // queued so that it carries on. (Claude Code; verified on 2.1.330.)
      if (s && hook[1] === 'claude') {
        if (s.stop_requested) {
          emit(s, 'human.stopped');
          return json(res, 200, { continue: false, stopReason: 'Stopped from session-board by the user.' });
        }
        if (payload.hook_event_name === 'Stop' && s.queued.length) {
          const text = s.queued.map((m) => m.text).join('\n\n');
          emit(s, 'reply.delivered');
          emit(store.get(s.key), 'prompt.submitted', { prompt: text, via: 'board' });
          return json(res, 200, { decision: 'block', reason: text });
        }
      }
      // Shell commands in a shared folder: look before the command runs (the
      // hook's answer waits for that, a few tens of milliseconds) and after.
      const shell = s && payload.tool_use_id && ['Bash', 'shell', 'local_shell', 'exec_command'].includes(payload.tool_name);
      if (shell && payload.hook_event_name === 'PreToolUse') await noteShellStart(s, payload.tool_use_id).catch(() => {});
      else if (shell && /^PostToolUse/.test(payload.hook_event_name)) noteShellEnd(s, payload.tool_use_id).catch(() => {});
      return json(res, 200, {});
    }
    if (path === '/ingest/event' && req.method === 'POST') {
      // Normalized events from anything else (cloud sessions, other agents).
      const sent = await body();
      // Only what an agent itself can report. Decisions (human.*, rules,
      // resolved requests, queued replies, task assignments, triage notes) are
      // made on the board's own API and never arrive this way, so a sender with
      // the token (a cloud session, through the drop box) cannot approve its own
      // commands or speak for the human.
      let list = (Array.isArray(sent) ? sent : [sent]).filter(
        (e) => e && e.agent && e.session_id && typeof e.type === 'string' && !DECISION_TYPE.test(e.type),
      );
      if (viaDrop) list = list.map(dropped).filter(dropMayTouch);
      const stats = { refused: 0 };
      ingest(list.map(({ id, ...e }) => ({ ...e, ...(id != null ? { eid: String(id) } : {}), ts: now(), session_id: String(e.session_id) })), stats);
      return json(res, 200, { accepted: list.length - stats.refused });
    }

    // --- api ------------------------------------------------------------
    if (path === '/api/connections') {
      // Only POST exists here: a GET was told to "open the board on localhost"
      // even when it came from there.
      if (!viaDrop && req.method !== 'POST') { res.setHeader('Allow', 'POST'); return json(res, 405, { error: 'POST only' }); }
      if (viaDrop || !['::1','127.0.0.1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
          !LOCAL_NAMES.has(req.headers.host?.replace(/:\d+$/, '')) || req.method !== 'POST' ||
          !req.headers.origin || !sameOrigin(req) || req.headers['content-type']?.split(';')[0] !== 'application/json')
        return json(res, 403, { error: 'Open Session Board on localhost to connect accounts' });
      res.setHeader('Cache-Control', 'no-store');
      return json(res, 200, await auth.action(await body()));
    }
    if (path === '/api/delivery') {
      res.setHeader('Cache-Control','no-store');
      if (req.method === 'GET') return json(res, 200, delivery.snapshot(url.searchParams.has('task') ? url.searchParams.get('task') : undefined));
      if (req.method === 'POST') {
        if (!sameOrigin(req) || req.headers['content-type']?.split(';')[0] !== 'application/json') return json(res, 403, { error: 'forbidden' });
        const data = await body();
        if (!req.headers.origin && !(token && sameToken(req.headers.authorization || '', 'Bearer '+token)))
          return json(res,403,{error:'Origin required'});
        return json(res, 200, await delivery.action(data));
      }
    }
    if (path === '/api/sessions' && req.method === 'GET') return json(res, 200, snapshot());
    // Words anywhere in the conversations the board saw, archived ones too.
    if (path === '/api/search' && req.method === 'GET') {
      const q = (url.searchParams.get('q') || '').trim().slice(0, 200);
      if (q.length < 2) return json(res, 400, { error: 'search needs at least 2 characters' });
      const hits = store.search(q).map((h) => {
        const s = store.get(h.key);
        return s ? { ...h, title: s.title || s.session_id, agent: s.agent, repo: s.repo, branch: s.branch, archived: !!s.archived, state: s.state } : null;
      }).filter(Boolean);
      return json(res, 200, { q, hits });
    }
    if (path === '/api/stream' && req.method === 'GET') {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      res.write(`data: ${JSON.stringify(snapshot())}\n\n`);
      clients.add(res);
      clientsChanged();
      req.on('close', () => {
        clients.delete(res);
        clientsChanged();
      });
      return;
    }
    // --- triage: an agent may read what is open and attach advice; nothing more.
    if (path === '/api/triage' && req.method === 'GET') {
      const live = store.list().filter((s) => !s.archived);
      const open = attentionQueue(live, now()).filter((s) => s.triage?.for !== itemId(s)).slice(0, 12);
      return json(res, 200, open.map((s) => ({
        item: itemId(s),
        kind: s.waiting?.kind || s.state,
        agent: s.agent,
        repo: s.repo,
        task: s.title,
        tool: s.waiting?.tool || null,
        request: s.waiting?.detail || null,
        looks_drastic: !!s.waiting?.risky,
        error: s.error,
        last_instruction: s.last_prompt,
        last_reply: s.state === 'review' || s.state === 'failed' ? s.last_message : null,
        files_edited: s.files.length,
      })));
    }
    if (path === '/api/triage' && req.method === 'POST') {
      const { item, summary, suggestion } = await body();
      const s = store.get(String(item || '').split('@')[0]);
      if (!s || itemId(s) !== item) return json(res, 409, { error: 'that item is no longer open' });
      if (typeof summary !== 'string' || !summary.trim()) return json(res, 400, { error: 'summary required' });
      if (!['allow', 'deny', 'look', 'none'].includes(suggestion || 'none')) return json(res, 400, { error: 'suggestion must be allow, deny, look or none' });
      emit(s, 'triage.noted', { for: item, summary: summary.trim(), suggestion: suggestion || 'none' });
      return json(res, 200, { ok: true });
    }

    // --- tasks: accept a whole task at once, optionally adopting one version.
    const task = path.match(/^\/api\/tasks\/([^/]+)\/ack$/);
    if (task && req.method === 'POST') {
      const id = decodeURIComponent(task[1]);
      const { adopt } = await body();
      for (const key of refreshTasks()) broadcast({ key });
      const members = [...new Set([...tasks.values()].filter((t) => t.id === id).flatMap((t) => t.members))];
      if (!members.length) return json(res, 404, { error: 'no such task' });
      if (adopt && !members.includes(adopt)) return json(res, 400, { error: 'that session is not part of this task' });
      const acked = [];
      const archived = [];
      for (const key of members) {
        const s = store.get(key);
        if (['review', 'failed', 'unknown'].includes(s.phase)) { emit(s, 'human.acknowledged'); acked.push(key); }
        // Adopting one version files the others away; work still running is left alone.
        if (adopt && key !== adopt && store.get(key).state !== 'working' && store.get(key).state !== 'needs_input') {
          emit(store.get(key), 'human.archived');
          archived.push(key);
        }
      }
      return json(res, 200, { acked, archived });
    }

    if (path === '/ingest/cloud' && req.method === 'POST') {
      // The vendor's own list of the account's cloud sessions, as a cloud
      // session can read it. Accepts the list as that tool returns it.
      const sent = await body();
      const rows = Array.isArray(sent) ? sent : sent?.sessions || sent?.ccr?.data || sent?.data || [];
      const byCloud = new Map(store.list().filter((x) => x.cloud_id).map((x) => [x.cloud_id, x]));
      let taken = 0;
      const parents = [];
      for (const r of rows) {
        const id = cloudSuffix(r?.id);
        if (!id) continue;
        const have = byCloud.get(id);
        const ref = have ? { agent: have.agent, session_id: have.session_id } : { agent: 'claude', session_id: `session_${id}` };
        const bucket = BUCKET[String(r.status_bucket || '').replace('SESSION_STATUS_BUCKET_', '')] ||
          (/RUNNING/.test(r.session_status) ? 'working' : /IDLE/.test(r.session_status) ? 'completed' : null);
        const data = {
          bucket, title: r.title || null, unread: !!r.unread, url: `https://claude.ai/code/session_${id}`,
          summary: r.post_turn_summary?.recent_action || null,
          activity: r.task_summary || r.post_turn_summary?.needs_action || null,
        };
        // Skip only a repeat of this session's previous snapshot. A content id
        // (as before) would also skip a return to any earlier state, so a
        // session going working -> idle -> working stayed idle on the board.
        const sig = JSON.stringify(data);
        if (cloudSnap.get(id) !== sig) {
          cloudSnap.set(id, sig);
          const next = store.append({ ...ref, ts: now(), host: 'claude-cloud', runtime: 'cloud', cloud_id: id, type: 'cloud.snapshot', data });
          if (next) byCloud.set(id, next);
        }
        if (r.parent_session_id) parents.push([id, cloudSuffix(r.parent_session_id)]);
        taken += 1;
      }
      // Sessions a parent session spawned belong with it.
      for (const [child, parent] of parents) {
        const c = byCloud.get(child);
        const p = byCloud.get(parent);
        if (c && p && c.task_manual !== p.key && c.task_manual !== 'solo') emit(c, 'task.assigned', { task: p.key, reason: 'parent' });
      }
      return json(res, 200, { accepted: taken });
    }
    if (path === '/ingest/status' && req.method === 'POST') {
      if (viaDrop || !['::1','127.0.0.1','::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
          (url.searchParams.get('agent') || 'claude') !== 'claude' || req.headers.origin)
        return json(res,403,{error:'Local Claude status only'});
      // From the status line bridge: quota windows and context fill.
      const p = await body().catch(() => ({}));
      noteStatus(url.searchParams.get('agent') || 'claude', p || {});
      return json(res, 200, {});
    }
    if (path === '/api/presence' && req.method === 'POST') {
      const { visible, page } = await body();
      const id = typeof page === 'string' && page ? page.slice(0, 64) : '';
      if (visible) {
        lookedAt.set(id, now());
        if (lookedAt.size > 64) lookedAt.delete(lookedAt.keys().next().value);
      } else lookedAt.delete(id);
      return json(res, 200, { ok: true });
    }
    if (path === '/api/backfill' && req.method === 'POST') {
      const { days } = await body();
      return json(res, 200, await backfill({ days: Number(days) > 0 ? Number(days) : 7 }));
    }
    if (path === '/api/health' && req.method === 'GET') return json(res, 200, await healthReport({ fresh: url.searchParams.has('fresh') }));
    if ((path === '/api/health/fix' || path === '/api/health/push-test' || path === '/api/settings') && req.method === 'POST' && !pageOrToken(req))
      return json(res, 403, { error: 'Change settings from the board page' });
    if (path === '/api/health/fix' && req.method === 'POST') {
      const { action } = await body();
      if (!Object.hasOwn(doFix, action)) return json(res, 400, { error: 'unknown fix' });
      if (action.startsWith('hooks:') && !hubUrl) return json(res, 409, { error: 'the hub does not know its own address; run the command instead' });
      const out = await doFix[action]();
      healthCache = null;
      return json(res, 200, { ok: true, path: out?.path || null, changed: !!out?.changed });
    }
    if (path === '/api/health/push-test' && req.method === 'POST') return json(res, 200, await testPush(settings.env()));
    if (path === '/api/settings' && req.method === 'GET') return json(res, 200, settings.view());
    if (path === '/api/settings' && req.method === 'POST') {
      const view = settings.update(await body());
      healthCache = null;
      return json(res, 200, view);
    }
    if (path === '/api/cloud-scan' && req.method === 'POST') return json(res, 200, await scanCloudBranches());
    if (path === '/api/reconcile' && req.method === 'POST') {
      return json(res, 200, { lost: await reconcile(), settled: await settle() });
    }

    // Decide once, apply everywhere: the same request open in many sessions is
    // answered in one call, optionally becoming a standing rule.
    if (path === '/api/requests/batch' && req.method === 'POST') {
      // `remember` is a rule to add ({ tool, detail, mode }), or true for
      // "exactly this command" taken from the first request.
      const { ids, decision: d, remember } = await body();
      if (!Array.isArray(ids) || !['allow', 'deny'].includes(d)) return json(res, 400, { error: 'ids and decision (allow|deny) required' });
      let rule = null;
      if (remember && d === 'allow') {
        const h = held.get(ids.find((id) => held.has(id)));
        const r = h && store.get(h.key).requests.find((x) => held.get(x.id) === h);
        const whole = r && fullDetail(r.tool, h.input, r.detail);
        const wanted = remember === true ? r && { tool: r.tool, detail: whole, mode: 'exact' } : remember;
        // The rule must cover the request it is being made from.
        if (wanted && !ruleProblem(wanted) && r && ruleMatches(wanted, r.tool, whole)) {
          store.addRule(wanted.tool, wanted.detail, now(), wanted.mode || 'exact');
          rules = store.rules();
          relearn();
          rule = { tool: wanted.tool, detail: wanted.detail, mode: wanted.mode || 'exact' };
        }
      }
      // A drastic command is confirmed one at a time: alone it may be allowed
      // once, but it is never merged into a decision about several.
      const drastic = (id) => {
        const h = held.get(id);
        const r = h && store.get(h.key)?.requests.find((x) => x.id === id);
        return !!r && isRisky(fullDetail(r.tool, h.input, r.detail));
      };
      const done = ids.filter((id) => !(d === 'allow' && ids.length > 1 && drastic(id)) && decide(id, d)).length;
      return json(res, 200, { decided: done, rule });
    }
    if (path === '/api/learn' && req.method === 'GET') return json(res, 200, lessons());
    if (path === '/api/learn/dismiss' && req.method === 'POST') {
      const { id } = await body();
      if (typeof id !== 'string' || !id) return json(res, 400, { error: 'id required' });
      store.dismissSuggestion(id, now());
      relearn();
      broadcast();
      return json(res, 200, lessons());
    }

    if (path === '/api/mutes') {
      if (req.method === 'POST') {
        const { project, muted } = await body();
        if (typeof project !== 'string' || !project.trim()) return json(res, 400, { error: 'project required' });
        store.muteProject(project.trim(), muted !== false, now());
        mutedProjects = store.mutedProjects();
        relearn();
        broadcast();
      } else if (req.method !== 'GET') return json(res, 405, { error: 'method not allowed' });
      return json(res, 200, { projects: [...mutedProjects] });
    }

    if (path === '/api/rules') {
      if (req.method === 'GET') return json(res, 200, rules);
      const { tool, detail, mode = 'exact' } = await body();
      if (typeof tool !== 'string' || typeof detail !== 'string') return json(res, 400, { error: 'tool and detail required' });
      if (req.method === 'POST') {
        const problem = ruleProblem({ tool, detail, mode });
        if (problem) return json(res, 400, { error: problem });
        store.addRule(tool, detail, now(), mode);
        // Requests already waiting that the new rule covers are answered now.
        for (const [id, h] of [...held]) {
          const r = store.get(h.key).requests.find((x) => x.id === id);
          if (r && ruleCall(r.tool, h.input) && ruleMatches({ tool, detail, mode }, r.tool, fullDetail(r.tool, h.input, r.detail))) {
            release(id, decisionBody('allow'));
            emit(store.get(h.key), 'request.resolved', { id, decision: 'allow', by: 'standing rule' });
          }
        }
      } else if (req.method === 'DELETE') store.removeRule(tool, detail);
      else return json(res, 405, { error: 'method not allowed' });
      rules = store.rules();
      relearn();
      broadcast();
      return json(res, 200, rules);
    }

    const decision = path.match(/^\/api\/requests\/([^/]+)$/);
    if (decision && req.method === 'POST') {
      const { decision: d, message, remember, answers } = await body();
      if (!['allow', 'deny', 'terminal', 'answer'].includes(d)) return json(res, 400, { error: 'decision must be allow, deny, answer or terminal' });
      return decide(decision[1], d, { message, remember, answers })
        ? json(res, 200, { ok: true })
        : json(res, 410, { error: 'this request is no longer waiting on the board' });
    }

    const act = path.match(/^\/api\/sessions\/([^/]+)\/(ack|unack|archive|unarchive|seen|unseen|snooze|unsnooze|mute|unmute|events|message|checked|diff|rule|detail|state|task|rename|viewed|stop|terminal|receipt)$/);
    if (act) {
      const key = decodeURIComponent(act[1]);
      const s = store.get(key);
      if (!s) return json(res, 404, { error: 'no such session' });
      const verb = act[2];
      if (req.method === 'GET') {
        if (verb === 'events') return json(res, 200, store.events(key));
        // One session in full, and nothing else: what a client waiting on it
        // polls, instead of the whole board each second.
        if (verb === 'state') return json(res, 200, full(s));
        if (verb === 'detail') {
          const since = Number(url.searchParams.get('since')) || 0;
          const coverage = { checked: [], unknown: [], skipped: [] };
          return json(res, 200, { ...full(s), brief: brief(s, since), coverage, conflicts: isLocal(s) ? await conflicts(s, coverage) : await branchClashes(s, coverage) });
        }
        if (verb === 'receipt') return json(res, 200, await receipts.look(s));
        if (verb === 'diff') return json(res, 200, await workingTree(s, url.searchParams.get('scope') || 'all'));
      }
      if (req.method === 'POST') {
        if (verb === 'checked') {
          const { id, ts } = await body();
          const target = store.get(key);
          const receipt = target.dispatch || target.outgoing;
          if (!needsCheck(target) || receipt.id !== id || receipt.ts !== ts) return json(res, 409, { error:'Receipt changed. Check again.' });
          emit(target, 'human.dispatch_checked', { id, ts });
          return json(res, 200, { ok:true });
        }
        if (verb === 'message') {
          const { text, command_id, expected } = await body();
          if (typeof text !== 'string' || !text.trim()) return json(res, 400, { error: 'empty message' });
          const target = store.get(key);
          const result = await delivery.dispatch(command_id, [key, text.trim(), expected], () =>
            dispatchMessage(target, text.trim(), expected, command_id));
          return json(res, 200, result);
        }
        if (verb === 'rule') {
          const { tool, allow } = await body();
          if (typeof tool !== 'string') return json(res, 400, { error: 'tool required' });
          emit(s, allow === false ? 'rule.removed' : 'rule.added', { tool });
          return json(res, 200, view(store.get(key)));
        }
        if (verb === 'receipt') {
          // It runs a command of the sender's choosing: the board page or the token only.
          if (!pageOrToken(req)) return json(res, 403, { error: 'forbidden' });
          const { command, dir, stop } = await body();
          if (stop) return json(res, 200, { stopped: receipts.stop(key) });
          receipts.start(store.get(key), { command, dir });
          return json(res, 202, { ok: true });
        }
        if (verb === 'stop') {
          emit(s, 'human.stop_requested');
          // A request it is blocked on would keep it from ever reaching its next hook.
          for (const r of store.get(key).requests) if (r.id && held.has(r.id)) decide(r.id, 'deny', { message: 'Stopped from session-board by the user.', by: 'stop' });
          return json(res, 200, view(store.get(key)));
        }
        if (verb === 'terminal') {
          const { anyway } = await body();
          try {
            return json(res, 200, await openInTmux(s, { anyway: anyway === true }));
          } catch (err) {
            return json(res, err.status || 500, { error: err.message, ...err.extra });
          }
        }
        if (verb === 'rename') {
          const { title } = await body();
          if (typeof title !== 'string' || !title.trim()) return json(res, 400, { error: 'title required' });
          emit(s, 'human.renamed', { title });
          return json(res, 200, view(store.get(key)));
        }
        if (verb === 'viewed') {
          // { path, hash } marks that content as reviewed; hash null takes it back.
          const { path: file, hash } = await body();
          if (typeof file !== 'string') return json(res, 400, { error: 'path required' });
          emit(s, 'human.viewed', { path: file, hash: hash || null });
          return json(res, 200, { ok: true });
        }
        if (verb === 'task') {
          // { join: <session key> } puts it with that session's task; { join: null } pulls it out.
          const { join } = await body();
          if (join && (!store.get(join) || join === key)) return json(res, 400, { error: 'no such session to join' });
          emit(s, 'task.assigned', { task: join || 'solo' });
          return json(res, 200, view(store.get(key)));
        }
        if (verb === 'snooze') {
          const { minutes, until } = await body();
          const at = Number(until) || now() + (Number(minutes) > 0 ? Number(minutes) : 60) * 60_000;
          emit(s, 'human.snoozed', { until: at });
          return json(res, 200, view(store.get(key)));
        }
        const filing = {
          ack: 'human.acknowledged', unack: 'human.unacknowledged', archive: 'human.archived', unarchive: 'human.unarchived',
          seen: 'human.seen', unseen: 'human.unseen', unsnooze: 'human.unsnoozed',
          mute: 'human.muted', unmute: 'human.unmuted',
        }[verb];
        if (filing) {
          emit(s, filing);
          return json(res, 200, view(store.get(key)));
        }
      }
    }

    // --- static ---------------------------------------------------------
    // Opening the board with ?token=… once: swap it for a cookie and continue
    // at the same address without the token in it.
    if (req.method === 'GET' && token && url.searchParams.has('token') && sameToken(url.searchParams.get('token'), token)) {
      url.searchParams.delete('token');
      const secure = req.socket.encrypted || req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '';
      res.writeHead(302, {
        location: `/${path.replace(/^[/\\]+/, '')}${url.search || ''}`, // never //host: that would leave the board
        'set-cookie': `${tokenCookie}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000${secure}`,
        'cache-control': 'no-store',
        'referrer-policy': 'no-referrer',
      });
      return res.end();
    }
    if (req.method === 'GET') {
      const rel = normalize(path === '/' ? '/index.html' : path).replace(/^(\.\.[/\\])+/, '');
      const file = join(PUBLIC, rel);
      if (file.startsWith(PUBLIC) && MIME[extname(file)]) {
        try {
          const data = await readFile(file);
          res.writeHead(200, { 'content-type': MIME[extname(file)], 'cache-control': 'no-cache', 'x-frame-options': 'DENY' });
          return res.end(data);
        } catch {
          /* fall through to 404 */
        }
      }
    }
    json(res, 404, { error: 'not found' });
  }

  const server = createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (!res.headersSent) json(res, err.status || 400, { error: String(err.message || err) });
      else res.end();
    });
  });
  // Held permission requests legitimately stay open for minutes.
  server.requestTimeout = 0;

  // The drop box: a second, separate door for machines that are not this one
  // (cloud sessions, another computer). It accepts event deliveries and
  // nothing else. Nothing can be read through it and nothing can be decided,
  // replied, archived or changed: those all live behind the main door, which
  // can stay on 127.0.0.1. So what is exposed to a tunnel is write-only, and
  // the worst a leaked drop-box token allows is fake cards on the board.
  const sameToken = (a, b) => {
    const [x, y] = [a, b].map((v) => createHash('sha256').update(String(v)).digest());
    return timingSafeEqual(x, y);
  };
  // The drop box speaks for cloud sessions only. Whatever it delivers is
  // marked as remote and cloud, and loses what would point at this machine: a
  // tmux pane to type into, a transcript path to read, a sequence that could
  // make real reports look late. And it may not touch a session that came in
  // through the main door, so a leaked token cannot read the replies queued
  // for a local session, retarget its typing, or freeze it.
  const dropped = (e) => {
    const { seq: _seq, source: _source, transcript: _transcript, tmux: _tmux, ...rest } = e;
    const data = rest.data && typeof rest.data === 'object' ? (({ tmux: _t, ...d }) => d)(rest.data) : rest.data;
    return { ...rest, host: rest.cloud_id ? 'claude-cloud' : 'remote', runtime: 'cloud', ...(data !== undefined ? { data } : {}) };
  };
  // What the hub works out for itself, from this machine's own git and
  // clock, is never taken from a delivery.
  const HUB_ONLY = new Set(['tree.snapshot', 'base.checked', 'files.attributed', 'session.settled', 'session.lost']);
  const dropMayTouch = (e) => {
    if (HUB_ONLY.has(e.type)) return false;
    const s = store.get(sessionKey(e));
    return !s || s.runtime === 'cloud';
  };
  let dropBox = null;
  function listenDropBox(port, host, dropToken, { perMinute = 6000 } = {}) {
    if (!dropToken || String(dropToken).length < 16) throw new Error('the drop box needs a token of at least 16 characters');
    let windowStart = 0;
    let count = 0;
    dropBox = createServer((req, res) => {
      const url = new URL(req.url, 'http://localhost');
      // Only deliveries. Everything else does not exist here.
      if (req.method !== 'POST' || !/^\/ingest\/(claude|codex|event|cloud|status)$/.test(url.pathname)) return json(res, 404, { error: 'not found' });
      const sent = (req.headers.authorization || '').replace(/^Bearer /, '');
      if (!sameToken(sent, dropToken)) return json(res, 401, { error: 'unauthorized' });
      if (now() - windowStart > 60_000) { windowStart = now(); count = 0; }
      if ((count += 1) > perMinute) return json(res, 429, { error: 'too many deliveries' });
      handle(req, res, { admitted: true, dropBox: true }).catch((err) => {
        if (!res.headersSent) json(res, err.status || 400, { error: 'bad delivery' });
        else res.end();
      });
    });
    dropBox.requestTimeout = 0;
    return listenOn(dropBox, port, host);
  }
  // Listening fails with an error event (the port is taken, the address is
  // not this machine's). Without a listener for it that was an uncaught
  // exception and a stack trace; now the caller is told, in words.
  function listenOn(srv, port, host) {
    return new Promise((ok, fail) => {
      const failed = (err) => {
        const where = `${host}:${port}`;
        fail(Object.assign(new Error(
          err.code === 'EADDRINUSE' ? `Port ${port} on ${host} is already in use. Is session-board already running? (session-board status) Or choose another port with --port.`
            : err.code === 'EADDRNOTAVAIL' ? `${host} is not an address of this machine, so nothing can listen on ${where}. Check --bind.`
              : err.code === 'EACCES' ? `Not allowed to listen on ${where}. Ports below 1024 need extra rights; choose another with --port.`
                : `Could not listen on ${where}: ${err.message}`), { code: err.code }));
      };
      srv.once('error', failed);
      srv.listen(port, host, () => { srv.off('error', failed); ok(srv.address()); });
    });
  }

  return {
    store,
    server,
    snapshot,
    ingest,
    reconcile,
    probeSilent,
    checkVersions,
    scanCodex,
    scanCloudBranches,
    settle,
    checkBases,
    prune,
    refreshPr: (key, opts) => refreshPr(store.get(key), opts),
    backfill,
    importIfEmpty,
    healthReport,
    decide,
    listen: (port, host) => listenOn(server, port, host).then((address) => {
      deliveryTimer = setInterval(() => {
        try { delivery.tick(); } catch (err) { console.error('Delivery scheduler',err.message); }
      },1000);
      return address;
    }),
    listenDropBox,
    close: () =>
      new Promise((ok) => {
        closing = true;
        clearInterval(tick);
        clearInterval(beat);
        clearInterval(deliveryTimer);
        const deliveryStopped = Promise.all([delivery.close(), receipts.close()]);
        clearInterval(reconciler);
        clearInterval(cloudScanner);
        clearInterval(codexScanner);
        codexApp?.close?.();
        auth.close();
        clearTimeout(pending);
        clearTimeout(orphanTimer);
        for (const id of [...held.keys()]) release(id);
        for (const res of clients) res.end();
        dropBox?.close();
        dropBox?.closeAllConnections?.();
        // A launch that was making a worktree still writes its outcome and cleans up first.
        const serverClosed = new Promise((done) => server.close(done));
        Promise.all([serverClosed, deliveryStopped]).then(() => {
          store.close();
          ok();
        });
        server.closeAllConnections?.();
      }),
  };
}
