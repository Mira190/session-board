// Which subscription account a session runs under.
//
// People run several Claude Code or Codex accounts side by side, each with
// its own config directory (CLAUDE_CONFIG_DIR, CODEX_HOME) and its own usage
// windows. Nothing new is collected to tell them apart: the session's
// transcript path already names the config directory it lives in
// (<dir>/projects/... for Claude Code, <dir>/sessions/... for Codex). For a
// Claude Code directory on this machine, the login recorded in its
// .claude.json, if any, is reduced to a short one-way hash, so two directories
// signed in to the same account count as one (they share one set of limits)
// and a directory that changes login is not mistaken for the old account.
// Nothing here leaves the machine, and Codex's auth.json, which holds tokens,
// is never read.
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const LAYOUT = {
  claude: /^(.*)[\\/]projects[\\/][^\\/]+[\\/].+$/,
  codex: /^(.*)[\\/](?:archived_)?sessions[\\/].+$/,
};

// The config directory a transcript lives in, or null.
export function configDirOf(agent, transcript) {
  const m = typeof transcript === 'string' && LAYOUT[agent]?.exec(transcript);
  return m ? m[1] : null;
}

export const defaultDir = (agent, env = process.env, home = homedir()) =>
  agent === 'claude' ? env.CLAUDE_CONFIG_DIR || join(home, '.claude')
    : agent === 'codex' ? env.CODEX_HOME || join(home, '.codex') : null;

// A short, one-way stand-in for the login a Claude Code config directory
// records, or null. Without CLAUDE_CONFIG_DIR the file sits in the home
// directory instead of inside ~/.claude.
export function loginHash(agent, dir, { home = homedir(), read = readFileSync } = {}) {
  if (agent !== 'claude') return null;
  const files = dir === join(home, '.claude') ? [join(home, '.claude.json'), join(dir, '.claude.json')] : [join(dir, '.claude.json')];
  for (const f of files) {
    try {
      const uuid = JSON.parse(read(f, 'utf8'))?.oauthAccount?.accountUuid;
      if (typeof uuid === 'string' && uuid) return createHash('sha256').update(`session-board:${uuid}`).digest('hex').slice(0, 12);
    } catch { /* absent or unreadable: fall back to the directory */ }
  }
  return null;
}

const pretty = (dir, home) => (dir === home ? '~' : dir.startsWith(`${home}/`) || dir.startsWith(`${home}\\`) ? `~${dir.slice(home.length)}` : dir);

export function createAccounts({ env = process.env, home = homedir(), read = readFileSync, now = () => Date.now(), ttlMs = 60_000 } = {}) {
  const hashes = new Map(); // agent:dir -> { at, hash }
  const labels = new Map(); // account id -> Set of directory labels
  const hashOf = (agent, dir) => {
    const k = `${agent}:${dir}`;
    const c = hashes.get(k);
    if (c && now() - c.at < ttlMs) return c.hash;
    const hash = loginHash(agent, dir, { home, read });
    hashes.set(k, { at: now(), hash });
    return hash;
  };
  return {
    // -> account id, or null when nothing says which account it is.
    // `local`: the session runs on this machine, so its files can be read.
    of(s, local) {
      if (!LAYOUT[s.agent]) return null;
      const dir = configDirOf(s.agent, s.transcript) || (local && s.runtime !== 'cloud' ? defaultDir(s.agent, env, home) : null);
      if (!dir) return null;
      const hash = local ? hashOf(s.agent, dir) : null;
      const id = hash ? `${s.agent}:${hash}` : `${s.agent}:${local ? '' : `${s.host}:`}${dir}`;
      const label = `${local ? '' : `${s.host}:`}${pretty(dir, home)}`;
      (labels.get(id) || labels.set(id, new Set()).get(id)).add(label);
      return id;
    },
    label: (id) => [...(labels.get(id) || [])].join(', ') || null,
  };
}
