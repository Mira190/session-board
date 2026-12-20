// Adds / removes session-board's hooks in the agents' own config files.
// Existing hooks are left untouched; ours are recognised by a marker.
import { readFileSync, writeFileSync, existsSync, mkdirSync, copyFileSync, renameSync, statSync, realpathSync } from 'node:fs';
import { homedir, hostname } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CLAUDE_EVENTS, CODEX_EVENTS } from './adapters/hooks.js';

const BIN = fileURLToPath(new URL('../bin/session-board.js', import.meta.url));
const MARK = 'session-board';
// A permission request waits for the human; everything else must be instant.
const WAIT_S = 600;
const QUICK_S = 5;
// Codex caps these two at 3 seconds and warns at every start when asked for
// more (0.172). The bridge gives up on the hub after 1.5 s anyway.
const CODEX_CAPPED = { SessionEnd: 3, Interrupt: 3 };

export const configPath = (agent) =>
  agent === 'claude'
    ? join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude'), 'settings.json')
    : join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'hooks.json');

const isOurs = (h) =>
  (typeof h.url === 'string' && h.url.includes('/ingest/') && h.url.includes(`board=${MARK}`)) ||
  (typeof h.command === 'string' && h.command.includes(MARK) && h.command.includes(' hook '));

export function strip(config) {
  const hooks = config.hooks || {};
  for (const event of Object.keys(hooks)) {
    hooks[event] = (hooks[event] || [])
      .map((group) => ({ ...group, hooks: (group.hooks || []).filter((h) => !isOurs(h)) }))
      .filter((group) => group.hooks.length);
    if (!hooks[event].length) delete hooks[event];
  }
  if (config.hooks && !Object.keys(hooks).length) delete config.hooks;
  return config;
}

// `url` is baked into Claude Code's HTTP hooks. The command bridge (all of
// Codex, and Claude's SessionStart) looks the hub up at call time instead,
// unless `pin` says the hub lives somewhere this machine cannot discover.
export function plan(agent, config, { url, host = hostname(), token = null, pin = false, httpOnly = false, cloudOnly = false } = {}) {
  const next = strip(structuredClone(config));
  next.hooks ||= {};
  const bridge = `node ${JSON.stringify(BIN)} hook ${agent} --host ${JSON.stringify(host)}` +
    (pin ? ` --url ${JSON.stringify(url)}` : '');
  const events = agent === 'claude' ? CLAUDE_EVENTS : CODEX_EVENTS;
  for (const event of events) {
    // On a machine that only has the agent (no session-board checkout), use
    // nothing but HTTP: skip the one event that needs the command bridge.
    if (httpOnly && (agent !== 'claude' || event === 'SessionStart')) continue;
    const timeout = event === 'PermissionRequest' ? WAIT_S : (agent === 'codex' && CODEX_CAPPED[event]) || QUICK_S;
    // Claude Code: SessionStart only accepts command/mcp_tool handlers, and the
    // bridge is also what tells us about tmux. Everything else is a direct
    // HTTP POST. Codex has no http handler type at all.
    const handler = agent === 'claude' && event !== 'SessionStart'
      ? {
          type: 'http',
          url: `${url}/ingest/claude?host=${encodeURIComponent(host)}&board=${MARK}${cloudOnly ? '&only=cloud' : ''}`,
          timeout,
          // In a Claude Code cloud container this variable holds the session's
          // cloud id; anywhere else it is empty. One config serves both.
          headers: { 'X-Cloud-Session': '$CLAUDE_CODE_REMOTE_SESSION_ID', ...(token ? { Authorization: 'Bearer $SESSION_BOARD_TOKEN' } : {}) },
          allowedEnvVars: ['CLAUDE_CODE_REMOTE_SESSION_ID', ...(token ? ['SESSION_BOARD_TOKEN'] : [])],
        }
      : { type: 'command', command: bridge, timeout };
    (next.hooks[event] ||= []).push({ hooks: [handler] });
  }
  return next;
}

// The hooks for another machine that reaches this hub through an SSH tunnel to
// its own localhost. With a token on the hub, they send that machine's
// SESSION_BOARD_TOKEN, which has to be set there to the same value.
export function remoteHooks({ port, host, token = false }) {
  return plan('claude', {}, { url: `http://127.0.0.1:${port}`, host, httpOnly: true, token: !!token }).hooks;
}

function load(path) {
  if (!existsSync(path)) return {};
  const raw = readFileSync(path, 'utf8').trim();
  try {
    return raw ? JSON.parse(raw) : {};
  } catch (err) {
    // Say which file: "Unexpected token } in JSON at position 812" alone
    // leaves the user guessing between three config files.
    throw new Error(`${path} is not valid JSON (${err.message}). Fix that file, or move it aside, then run this again. session-board has not changed it.`);
  }
}

// The copies taken before session-board first changed each config, that still exist.
export function backups() {
  return ['claude', 'codex'].map((a) => `${configPath(a)}${BAK}`).filter((p) => existsSync(p));
}
const BAK = '.session-board.bak';

// What is installed right now: { installed, url } (url only for Claude's HTTP hooks).
export function status(agent, path = configPath(agent)) {
  let config;
  try {
    config = load(path);
  } catch {
    return { path, installed: false, error: 'config is not valid JSON' };
  }
  const ours = Object.values(config.hooks || {}).flat().flatMap((g) => g.hooks || []).filter(isOurs);
  const http = ours.find((h) => h.url);
  // Events a newer version wants that this install does not have yet.
  const wanted = agent === 'claude' ? CLAUDE_EVENTS : CODEX_EVENTS;
  const have = new Set(Object.entries(config.hooks || {}).filter(([, groups]) => groups.some((g) => (g.hooks || []).some(isOurs))).map(([event]) => event));
  // Installed with --http-only: the command bridge was left out on purpose,
  // so the one event that needs it is not missing.
  const bridge = ours.filter((h) => h.command);
  const httpOnly = agent === 'claude' && ours.length > 0 && !bridge.length;
  const missing = ours.length ? wanted.filter((e) => !have.has(e) && !(httpOnly && e === 'SessionStart')) : [];
  return {
    path, installed: ours.length > 0, url: http ? http.url.split('/ingest/')[0] : null, missing,
    httpOnly, pinned: bridge.some((h) => / --url /.test(h.command)),
    // Whether the HTTP hooks send the hub's token. Installed before the hub
    // had one, every report they send is refused once it has.
    auth: http ? !!http.headers?.Authorization : null,
  };
}

const statuslineOurs = (c) => typeof c?.command === 'string' && c.command.includes(MARK) && c.command.includes(' statusline');

// Is the status line bridge in place? { installed, error? }
export function statuslineStatus(path = configPath('claude')) {
  try {
    return { path, installed: statuslineOurs(load(path).statusLine) };
  } catch {
    return { path, installed: false, error: 'config is not valid JSON' };
  }
}

// The agent's own config file: written whole to a temporary file and renamed
// over it, so a crash or a full disk never leaves it cut short. The backup is
// taken once, before the board first changes the file, and then kept: a later
// write must not replace the user's original with the board's own version.
export function writeConfig(link, config) {
  mkdirSync(dirname(link), { recursive: true });
  // A config kept elsewhere and linked here (by a dotfiles manager, say) is
  // written where it really lives, so the link stays a link.
  let path = link;
  try { path = realpathSync(link); } catch { /* not there yet */ }
  const bak = `${link}${BAK}`;
  let mode;
  if (existsSync(path)) {
    mode = statSync(path).mode & 0o777;
    if (!existsSync(bak)) copyFileSync(path, bak);
  } else if (!existsSync(bak)) {
    // There was no config before the board's: say so in the backup. Taken on
    // a later write instead, the "original" would be the board's own hooks.
    writeFileSync(bak, '{}\n');
  }
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(config, null, 2) + '\n', mode == null ? undefined : { mode });
  renameSync(tmp, path);
}

// Opt-in: route Claude Code's status line through the bridge so the board can
// show the usage-limit windows. The user's own status line keeps working.
export function installStatusline({ path = configPath('claude'), remove = false, remember, forget, original, dryRun = false } = {}) {
  // A dry run says what would change and changes nothing, the remembered
  // original status line included.
  if (dryRun) { remember = () => {}; forget = () => {}; }
  const config = load(path);
  const ours = statuslineOurs;
  const before = JSON.stringify(config);
  if (remove) {
    if (ours(config.statusLine)) {
      const prev = original();
      if (prev) config.statusLine = { ...config.statusLine, type: 'command', command: prev };
      else delete config.statusLine;
      forget();
    }
  } else if (!ours(config.statusLine)) {
    if (config.statusLine?.command) remember(config.statusLine.command);
    config.statusLine = { ...config.statusLine, type: 'command', command: `node ${JSON.stringify(BIN)} statusline` };
  }
  const changed = JSON.stringify(config) !== before;
  if (changed && !dryRun) {
    writeConfig(path, config);
  }
  return { path, changed, wrapped: !remove && !!original() };
}

export function install(agent, opts = {}) {
  const path = opts.path || configPath(agent);
  const before = load(path);
  const after = opts.remove ? strip(structuredClone(before)) : plan(agent, before, opts);
  const changed = JSON.stringify(before) !== JSON.stringify(after);
  // Written only when something changes: Codex re-asks the human to trust
  // hooks whenever the file's contents change.
  if (!opts.dryRun && changed) {
    writeConfig(path, after);
  }
  return { path, after, changed };
}
