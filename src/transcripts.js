// Reads the agents' own session files, for two things hooks do not carry:
// usage/cost, and sessions that existed before the hooks were installed.
//
// These formats are internal to each vendor and may change in any release, so
// everything here is best-effort: unknown shapes are skipped, never fatal.
// Claude Code's format was checked against real files (v2.1.330). The Codex
// rollout format is implemented from memory of its layout and is unverified.
import { open, readdir, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';

// Each line of a session file, parsed, one at a time: a long session's file
// can be hundreds of megabytes, and read whole it took several times that in
// memory (and past about 512 MB could not be read at all).
async function eachLine(path, fn) {
  const input = createReadStream(path, { encoding: 'utf8' });
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      if (!line) continue;
      let l;
      try { l = JSON.parse(line); } catch { continue; /* torn write */ }
      fn(l);
    }
  } finally {
    input.destroy();
  }
}

const num = (v) => (Number.isFinite(v) ? v : 0);

// Usage is folded one entry at a time, so a long session's file can be read
// in pieces and only what was added since the last look is read again.
function claudeUsageFold() {
  let usage = null;
  let model = null;
  let cost = null;
  // Several entries of one request carry its output count so far; the last
  // one counts. They come close together, so only recent requests are kept
  // apart and older ones are added up.
  let settled = 0;
  const recent = new Map();
  return {
    add(l) {
      if (l.type === 'assistant' && l.message?.usage && !l.isSidechain) {
        usage = l.message.usage;
        model = l.message.model || model;
        const id = l.requestId || l.uuid;
        recent.delete(id);
        recent.set(id, num(usage.output_tokens));
        if (recent.size > 256) {
          const [oldest, value] = recent.entries().next().value;
          settled += value;
          recent.delete(oldest);
        }
      } else if (l.type === 'cost-state' && Number.isFinite(l.totalCostUSD)) {
        cost = l.totalCostUSD; // Claude Code's own running total for the session
      }
    },
    result() {
      if (!usage) return null;
      return {
        model,
        context_tokens:
          num(usage.input_tokens) + num(usage.cache_read_input_tokens) + num(usage.cache_creation_input_tokens),
        output_tokens: settled + [...recent.values()].reduce((a, b) => a + b, 0),
        ...(cost != null ? { cost_usd: Math.round(cost * 10000) / 10000 } : {}),
      };
    },
  };
}

function codexUsageFold() {
  let info = null;
  let model = null;
  return {
    add(l) {
      const p = l.payload || {};
      if (p.type === 'token_count' && p.info) info = p.info;
      if (typeof p.model === 'string') model = p.model;
    },
    result() {
      if (!info) return null;
      const last = info.last_token_usage || {};
      const total = info.total_token_usage || {};
      return {
        model,
        context_tokens: num(last.input_tokens) || num(last.total_tokens),
        output_tokens: num(total.output_tokens),
      };
    },
  };
}

const foldAll = (fold, lines) => {
  for (const l of lines) fold.add(l);
  return fold.result();
};
export const claudeUsage = (lines) => foldAll(claudeUsageFold(), lines);
export const codexUsage = (lines) => foldAll(codexUsageFold(), lines);

// Reads the whole file once, in pieces, then only what was appended since.
// Reading just its end undercounted the output of a long session.
const CHUNK = 4 << 20;
const folds = new Map(); // path -> { agent, ino, offset, fold }
const FOLDS_KEPT = 500;
const reading = new Map(); // path -> the read in progress; reads of one file take turns
export function usageFor(agent, path) {
  const next = (reading.get(path) || Promise.resolve()).catch(() => {}).then(() => readUsage(agent, path));
  reading.set(path, next);
  next.finally(() => { if (reading.get(path) === next) reading.delete(path); }).catch(() => {});
  return next;
}
async function readUsage(agent, path) {
  const fh = await open(path, 'r');
  try {
    const { size, ino } = await fh.stat();
    let st = folds.get(path);
    if (!st || st.agent !== agent || st.ino !== ino || size < st.offset) {
      st = { agent, ino, offset: 0, fold: agent === 'claude' ? claudeUsageFold() : codexUsageFold() };
    }
    folds.delete(path);
    folds.set(path, st);
    if (folds.size > FOLDS_KEPT) folds.delete(folds.keys().next().value);
    let carry = Buffer.alloc(0);
    let pos = st.offset;
    while (pos < size) {
      const buf = Buffer.alloc(Math.min(CHUNK, size - pos));
      const { bytesRead } = await fh.read(buf, 0, buf.length, pos);
      if (!bytesRead) break;
      pos += bytesRead;
      const data = carry.length ? Buffer.concat([carry, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead);
      const cut = data.lastIndexOf(10); // only whole lines; the rest waits for its newline
      if (cut < 0) {
        carry = Buffer.from(data);
        continue;
      }
      for (const line of data.subarray(0, cut).toString('utf8').split('\n')) {
        if (!line) continue;
        try {
          st.fold.add(JSON.parse(line));
        } catch {
          /* torn write */
        }
      }
      carry = Buffer.from(data.subarray(cut + 1));
    }
    st.offset = pos - carry.length;
    return st.fold.result();
  } finally {
    await fh.close();
  }
}

// What a Claude Code transcript ends with, from its last few entries: the
// tool call still waiting for its result, if any (the agent may be running it,
// or showing a prompt hooks did not report), or whether its last word was a
// reply (the turn is over, whatever the hooks said). Subagent entries are
// skipped: only the main conversation decides whether it is blocked.
export function claudeTail(lines) {
  const pending = new Map(); // tool_use id -> { tool, ts }
  let last = null; // 'tool' | 'reply' | 'user'
  for (const l of lines) {
    if (l.isSidechain || (l.type !== 'assistant' && l.type !== 'user')) continue;
    const content = Array.isArray(l.message?.content) ? l.message.content : null;
    const ts = Date.parse(l.timestamp) || null;
    if (l.type === 'assistant' && content) {
      const uses = content.filter((c) => c?.type === 'tool_use' && c.id);
      for (const u of uses) pending.set(u.id, { tool: typeof u.name === 'string' ? u.name : null, ts });
      if (uses.length) last = 'tool';
      else if (content.some((c) => c?.type === 'text' && typeof c.text === 'string' && c.text.trim())) last = 'reply';
    } else if (l.type === 'user') {
      for (const c of content || []) if (c?.type === 'tool_result') pending.delete(c.tool_use_id);
      last = 'user';
    }
  }
  return { pending: [...pending.values()][0] || null, ended: last === 'reply' && !pending.size };
}

// Reads only the end of the file, so it stays cheap however long the session
// has run. -> { mtime, pending, ended } or null (unreadable, or a format this
// does not know: only Claude Code's has been checked against real files).
const PEEK = 64 << 10;
const PEEK_MAX = 8 << 20;
const counts = (l) => !l.isSidechain && (l.type === 'assistant' || l.type === 'user');
export async function transcriptTail(agent, path, { bytes = PEEK, maxBytes = PEEK_MAX } = {}) {
  if (agent !== 'claude' || !path) return null;
  const fh = await open(path, 'r');
  try {
    const { size, mtimeMs } = await fh.stat();
    // One tool call can be a single line far longer than the window (a Write
    // of a big file). Cut off at the front, it would be dropped and the call
    // never seen as waiting, so the window grows until it holds a whole line.
    for (let n = bytes; ; n *= 4) {
      const start = Math.max(0, size - n);
      const buf = Buffer.alloc(size - start);
      await fh.read(buf, 0, buf.length, start);
      const lines = [];
      const raw = buf.toString('utf8').split('\n');
      if (start > 0) raw.shift(); // partial first line
      for (const line of raw) {
        if (!line) continue;
        try { lines.push(JSON.parse(line)); } catch { /* torn write */ }
      }
      if (start === 0 || n >= maxBytes || lines.some(counts)) return { mtime: Math.round(mtimeMs), ...claudeTail(lines) };
    }
  } finally {
    await fh.close();
  }
}

const textOf = (content) => {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content) || content.some((c) => c?.type === 'tool_result')) return null;
  return content.filter((c) => typeof c?.text === 'string').map((c) => c.text).join('\n') || null;
};
// Slash-command echoes and injected reminders are not what the human asked.
const real = (t) => t && !/^\s*<(command-|local-command|system-reminder|task-notification)/.test(t);

function claudeSummaryFold() {
  const s = { session_id: null, cwd: null, branch: null, title: null, last_prompt: null, last_message: null, turns: 0 };
  return {
    add(l) {
      if (l.isSidechain) return;
      s.session_id ||= l.sessionId || null;
      s.cwd ||= l.cwd || null;
      if (l.gitBranch) s.branch = l.gitBranch;
      if (l.type === 'user') {
        const t = textOf(l.message?.content);
        if (real(t)) {
          s.turns += 1;
          s.title ||= t.split('\n')[0];
          s.last_prompt = t;
        }
      } else if (l.type === 'assistant') {
        const t = textOf(l.message?.content);
        if (t) s.last_message = t;
      }
    },
    result: () => (s.session_id && s.turns ? s : null),
  };
}
export const summarizeClaude = (lines) => foldAll(claudeSummaryFold(), lines);

function codexSummaryFold() {
  const s = { session_id: null, cwd: null, branch: null, title: null, last_prompt: null, last_message: null, turns: 0 };
  return {
    add(l) {
      const p = l.payload || {};
      if (l.type === 'session_meta') {
        s.session_id ||= p.id || null;
        s.cwd ||= p.cwd || null;
        s.branch ||= p.git?.branch || null;
      } else if (p.type === 'user_message' && typeof p.message === 'string') {
        s.turns += 1;
        s.title ||= p.message.split('\n')[0];
        s.last_prompt = p.message;
      } else if (p.type === 'agent_message' && typeof p.message === 'string') {
        s.last_message = p.message;
      }
    },
    result: () => (s.session_id && s.turns ? s : null),
  };
}
export const summarizeCodex = (lines) => foldAll(codexSummaryFold(), lines);

async function walk(dir, match, depth, out = []) {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory() && depth > 0) await walk(p, match, depth - 1, out);
    else if (e.isFile() && match(e.name)) out.push(p);
  }
  return out;
}

export const roots = () => ({
  claude: join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'projects'),
  codex: join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'sessions'),
});

// The session id a file is named after, when its name says it: Claude Code's
// <id>.jsonl, Codex's rollout-<date>-<id>.jsonl. Lets a caller skip a session
// it already has without reading the file.
export function idFromName(agent, path) {
  const name = basename(path, '.jsonl');
  if (agent === 'claude') return /^[0-9a-f-]{8,}$/i.test(name) ? name : null;
  return /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(name)?.[1] ?? null;
}

// -> [{ agent, path, mtime, summary, usage }] for sessions touched in the last `days`.
// `known(agent, id)` true for a session already on the board: its file is not read.
export async function scanHistory({ days = 7, now = Date.now(), dirs = roots(), known = () => false } = {}) {
  const since = now - days * 86_400_000;
  const files = [
    // <projects>/<project>/<session>.jsonl — depth 1 skips nested subagent logs
    ...(await walk(dirs.claude, (n) => n.endsWith('.jsonl'), 1)).map((path) => ({ agent: 'claude', path })),
    // <sessions>/YYYY/MM/DD/rollout-*.jsonl
    ...(await walk(dirs.codex, (n) => n.startsWith('rollout-') && n.endsWith('.jsonl'), 3)).map((path) => ({ agent: 'codex', path })),
  ];
  const found = [];
  for (const f of files) {
    try {
      const st = await stat(f.path);
      if (st.mtimeMs < since) continue;
      const named = idFromName(f.agent, f.path);
      if (named && known(f.agent, named)) continue;
      const sum = f.agent === 'claude' ? claudeSummaryFold() : codexSummaryFold();
      const use = f.agent === 'claude' ? claudeUsageFold() : codexUsageFold();
      await eachLine(f.path, (l) => { sum.add(l); use.add(l); });
      const summary = sum.result();
      if (!summary) continue;
      const usage = use.result();
      found.push({ ...f, mtime: Math.round(st.mtimeMs), summary: { ...summary, repo: summary.cwd ? basename(summary.cwd) : null }, usage });
    } catch {
      /* unreadable file: skip */
    }
  }
  return found.sort((a, b) => a.mtime - b.mtime);
}
