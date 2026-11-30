// Which agent CLI versions the board's reading of their hooks was checked
// against with real sessions. This is the one place that list lives: the
// README's "What it can do" section, `doctor`, the hub's start-up line and the
// board's header all describe this list.
//
// A different version is not an error. The hook schema is usually stable, so
// the board will most likely work; the notice exists so that a state that
// looks wrong can be put down to the right cause.
import { execFile } from 'node:child_process';

export const VERIFIED = Object.freeze({
  claude: Object.freeze(['2.1.330']),
  codex: Object.freeze(['0.172.0']), // its CLI and hooks were run for real; model calls answered by a local stand-in
});

const NAMES = { claude: 'Claude Code', codex: 'Codex' };

// "2.1.330 (Claude Code)", "codex-cli 0.171.0" -> "2.1.330", "0.171.0"
export function parseVersion(out) {
  const m = /(\d+\.\d+\.\d+(?:[-+][\w.]+)?)/.exec(String(out || ''));
  return m ? m[1] : null;
}

// -> { agent, name, installed, verified, ok } where ok is true (a verified
// version), false (installed, not verified) or null (not installed / unknown).
export function checkVersion(agent, installed) {
  const verified = [...(VERIFIED[agent] || [])];
  return { agent, name: NAMES[agent] || agent, installed: installed || null, verified, ok: installed ? verified.includes(installed) : null };
}

// One plain sentence for a version that differs, or null.
export function versionNotice(v) {
  if (!v || v.ok !== false) return null;
  return v.verified.length
    ? `${v.name} ${v.installed} is not a version the board was verified with (${v.verified.join(', ')}). It will most likely work; if a state looks wrong, this may be why.`
    : `${v.name} ${v.installed}: the board has not yet been verified with any ${v.name} version. It is implemented from the official docs.`;
}

// On Windows, npm installs CLIs as .cmd shims, which only start through a
// shell. The arguments are fixed, so that is safe here.
const run = (cmd) => new Promise((resolve) =>
  execFile(cmd, ['--version'], { timeout: 5000, shell: process.platform === 'win32', windowsHide: true }, (err, out, errOut) =>
    resolve(err ? null : `${out || ''}${errOut || ''}`.trim())));

// `<cli> --version` for each agent, remembered for an hour: the CLIs update
// themselves, so a long-running hub looks again now and then, never often.
const TTL = 60 * 60 * 1000;
let cached = null;
export async function detectVersions({ exec = run, now = Date.now(), fresh = false } = {}) {
  if (!fresh && cached && now - cached.at < TTL) return cached.value;
  // The promise is what is remembered, so callers that ask at once share one run.
  const value = (async () => {
    const out = {};
    for (const agent of Object.keys(VERIFIED)) out[agent] = checkVersion(agent, parseVersion(await exec(agent)));
    return out;
  })();
  cached = { at: now, value };
  return value;
}
