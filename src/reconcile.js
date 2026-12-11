// Is there still an agent process behind a session we show as active?
// Hooks cannot tell us about a crash or a killed terminal, so we look.
//
// What can be seen depends on the platform:
//   Linux    process list (ps) + each process's folder (/proc/<pid>/cwd)
//   macOS    process list (ps) + each process's folder (lsof)
//   Windows  process list only (PowerShell, Win32_Process). Windows exposes
//            no other process's working folder without native code, so a
//            session is judged lost only when no process of its agent is left
//            on the machine at all, not when the one in its folder is gone.
import { execFile } from 'node:child_process';
import { readlink } from 'node:fs/promises';

// -> { out } on success, { out: null, missing } on failure; `missing` says the
// command is not installed at all (as opposed to failing this once).
const sh = (cmd, args, timeout = 4000) =>
  new Promise((resolve) =>
    execFile(cmd, args, { timeout, maxBuffer: 8 << 20, windowsHide: true }, (err, out) =>
      resolve(err ? { out: null, missing: err.code === 'ENOENT' } : { out })),
  );

const KIND = [
  ['claude', /^claude(\.exe|\.js|\.cjs|\.mjs)?$/],
  ['codex', /^codex([-.].*)?$/],
];
const RUNTIME = /^(node|bun|deno)(\.exe)?$/;
// npm on Windows starts Claude Code as `node ...\@anthropic-ai\claude-code\cli.js`.
const CLAUDE_PACKAGE = /[\\/]@anthropic-ai[\\/]claude-code[\\/]/;
const base = (p) => p.split(/[\\/]/).pop();

// The first two words of a command line; a quoted word may contain spaces
// (Windows command lines quote "C:\Program Files\...").
const words = (line) => (line.trim().match(/"[^"]*"|\S+/g) || []).slice(0, 2).map((w) => w.replace(/^"(.*)"$/, '$1'));

export function classify(args) {
  const [a0 = '', a1] = words(args);
  const names = [base(a0)];
  if (RUNTIME.test(names[0]) && a1) {
    if (CLAUDE_PACKAGE.test(a1)) return 'claude';
    names.push(base(a1));
  }
  for (const [agent, re] of KIND) if (names.some((n) => re.test(n))) return agent;
  return null;
}

// PowerShell's ConvertTo-Json gives an array, or a bare object for one row.
export function parseWin32Processes(json) {
  let rows;
  try {
    rows = JSON.parse(json);
  } catch {
    return null;
  }
  if (!rows || typeof rows !== 'object') return null;
  const found = [];
  for (const r of Array.isArray(rows) ? rows : [rows]) {
    const agent = r?.CommandLine && classify(r.CommandLine);
    if (agent) found.push({ agent, pid: Number(r.ProcessId), cwd: null });
  }
  return found;
}

const WIN32_PS = 'Get-CimInstance Win32_Process | Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress';

// How much the process check can tell here: 'full' (process and folder),
// 'process' (process only: folders unknown), or 'off' (no process list).
export function livenessOf(agents) {
  if (!agents) return 'off';
  return agents.cwdUnknown ? 'process' : 'full';
}

// -> [{ agent, pid, cwd | null }], or null when the process list is unavailable.
// The list carries `cwdUnknown: true` when this machine cannot report folders.
export async function liveAgents({ platform = process.platform } = {}) {
  if (platform === 'win32') {
    const { out } = await sh('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WIN32_PS], 20_000);
    const found = out == null ? null : parseWin32Processes(out);
    if (found) found.cwdUnknown = true;
    return found;
  }
  const { out } = await sh('ps', ['-eo', 'pid=,args=']);
  if (out == null) return null;
  const found = [];
  for (const line of out.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(.*)$/);
    if (!m) continue;
    const agent = classify(m[2]);
    if (agent) found.push({ agent, pid: Number(m[1]), cwd: null });
  }
  if (platform === 'linux') {
    await Promise.all(found.map(async (p) => (p.cwd = await readlink(`/proc/${p.pid}/cwd`).catch(() => null))));
  } else if (found.length) {
    const lsof = await sh('lsof', ['-a', '-d', 'cwd', '-Fpn', '-p', found.map((p) => p.pid).join(',')]);
    if (lsof.missing) found.cwdUnknown = true;
    let pid = null;
    for (const line of (lsof.out || '').split('\n')) {
      if (line[0] === 'p') pid = Number(line.slice(1));
      else if (line[0] === 'n') {
        const p = found.find((x) => x.pid === pid);
        if (p) p.cwd = line.slice(1);
      }
    }
  }
  return found;
}

const related = (a, b) => a === b || a.startsWith(b + '/') || b.startsWith(a + '/');

// Returns a reason string when the session is certainly orphaned, else null.
// Anything uncertain counts as alive: a false "lost" is worse than a late one.
export function orphanReason(session, agents) {
  if (!agents) return null;
  const same = agents.filter((p) => p.agent === session.agent);
  if (!same.length) return `no ${session.agent} process is running on this machine`;
  if (!session.cwd || same.some((p) => !p.cwd)) return null;
  if (same.some((p) => related(p.cwd, session.cwd))) return null;
  return `no ${session.agent} process is running in ${session.cwd}`;
}
