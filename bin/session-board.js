#!/usr/bin/env node
// The version check comes before anything else is loaded: on an older Node an
// import would fail first, with an error that does not say what to do. The
// hook bridge and the status line need only fetch, so they run on any Node.
import { MIN_NODE, nodeTooOld } from '../src/runtime.js';

if (nodeTooOld() && !['hook', 'statusline'].includes(process.argv[2])) {
  console.error(`session-board needs Node.js ${MIN_NODE} or newer; this is v${process.versions.node}.\n` +
    'Install a current LTS from https://nodejs.org (or with your version manager, e.g. `nvm install --lts`), then run it again.');
  process.exit(1);
}
// node:sqlite still prints an ExperimentalWarning on every start. It is noise
// to someone running the board, so that one warning is dropped; every other
// warning is printed as Node would.
process.removeAllListeners('warning');
process.on('warning', (w) => {
  if (w.name === 'ExperimentalWarning' && /SQLite/i.test(w.message)) return;
  console.warn(`${w.name}: ${w.message}`);
});
const { parseArgs } = await import('node:util');
const { homedir, hostname } = await import('node:os');
const { join } = await import('node:path');

// The hook and statusline commands run inside the agent: an option this
// version does not know (a config written by a newer one) must not make them
// fail the agent, so only they read their arguments leniently.
const quiet = ['hook', 'statusline'].includes(process.argv[2]);
let parsed;
try {
  parsed = parseArgs({
    allowPositionals: true,
    strict: !quiet,
    options: {
      port: { type: 'string', default: process.env.SESSION_BOARD_PORT || '4590' },
      bind: { type: 'string', default: process.env.SESSION_BOARD_BIND || '127.0.0.1' },
      db: { type: 'string' },
      url: { type: 'string' },
      host: { type: 'string', default: hostname() },
      days: { type: 'string', default: '7' },
      sessions: { type: 'string' },
      triage: { type: 'boolean', default: false },
      once: { type: 'boolean', default: false },
      'push-test': { type: 'boolean', default: false },
      statusline: { type: 'boolean', default: false },
      'http-only': { type: 'boolean', default: false },
      'drop-port': { type: 'string' },
      'drop-bind': { type: 'string', default: '127.0.0.1' },
      local: { type: 'boolean', default: false },
      model: { type: 'string' },
      interval: { type: 'string', default: '20' },
      'dry-run': { type: 'boolean', default: false },
      clear: { type: 'boolean', default: false },
      short: { type: 'boolean', default: false },
      base: { type: 'string' },
      json: { type: 'boolean', default: false },
      markdown: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
      version: { type: 'boolean', short: 'v', default: false },
    },
  });
} catch (err) {
  console.error(`${err.message}\nsession-board --help lists the commands and options.`);
  process.exit(1);
}
const { values: opt, positionals } = parsed;
const [cmd, arg] = positionals;

// Numbers are checked before anything is done with them: \`up --port abc\`
// used to write hooks pointing at "http://127.0.0.1:abc" and only then fail.
if (!quiet) {
  const bad = (name, what) => {
    const env = name === 'port' && !process.argv.some((a) => a === '--port' || a.startsWith('--port=')) ? ' (from SESSION_BOARD_PORT)' : '';
    console.error(`--${name} ${JSON.stringify(opt[name])}${env} is not ${what}.\nsession-board --help lists the commands and options.`);
    process.exit(1);
  };
  const whole = (v) => /^\d+$/.test(String(v));
  for (const name of ['port', 'drop-port']) {
    if (opt[name] !== undefined && !(whole(opt[name]) && Number(opt[name]) >= 1 && Number(opt[name]) <= 65535)) bad(name, 'a port (1 to 65535)');
  }
  if (!(whole(opt.days) && Number(opt.days) >= 1)) bad('days', 'a number of days (1 or more)');
  if (opt.sessions !== undefined && !(whole(opt.sessions) && Number(opt.sessions) >= 1 && Number(opt.sessions) <= 5000)) bad('sessions', 'a number of sessions (1 to 5000)');
  if (!(whole(opt.interval) && Number(opt.interval) >= 1)) bad('interval', 'a number of seconds (1 or more)');
}

const HELP = `session-board — one place for all your coding-agent sessions

  session-board up                        install hooks for the agents found here, then serve
  session-board serve                     start the hub and the board UI
  session-board install <claude|codex>    add hooks to the agent's config
  session-board install claude --statusline   only the status line bridge: usage-limit windows for the board (subscribers; install the hooks first)
  session-board install claude --http-only    Claude Code posts straight to the hub, with no command bridge
  session-board remote <ssh-host>         bring sessions on another machine onto this board
  session-board watch <git url|folder>    also look for cloud sessions in a repository this machine has not used
  session-board unwatch <git url|folder>  stop looking there; \`watch\` alone lists what is watched
  session-board cloud-setup --url https://…   make this repository's Claude cloud sessions report to your hub
  session-board cloud-reporter [--local]  how to list all your Claude cloud sessions on the board
  session-board codex-cloud               show how Codex cloud tasks are read (enable with SESSION_BOARD_CODEX_CLOUD=1)
  session-board uninstall <claude|codex>  remove them again (with --statusline: only the status line bridge)
  session-board uninstall                 remove everything it added to Claude Code and Codex
  session-board doctor [--push-test]      check on this machine that every piece actually works
  session-board status                    is the hub up, are the hooks in place
  session-board status --short            just how many wait on you (for a tmux or menu bar status line; - when the hub is down)
  session-board backfill [--days 7]       import sessions that predate the hooks
  session-board verify ["npm test"] [--base main] [--markdown|--json]   run this project's tests on a clean copy, before and after
                                          the change, and say what that proves (no hub needed; exit 0 pass, 1 fail, 2 no result, 3 pass with warnings)
  session-board mcp                       MCP server (stdio) so agents can read the board
  session-board triage [--once] [--model m] [--interval 20]   have an agent pre-read the queue and write a note on each item
  session-board demo [--sessions 150]     play scripted sessions into a running hub
  session-board demo --clear              take the demo sessions off the board again
  session-board hook <claude|codex>       (used by hooks) forward stdin to the hub

Options: --port 4590  --bind 127.0.0.1  --db <file>  --url <hub url>
         --host <label for this machine>  --dry-run  --version
         serve --drop-port 4591 [--drop-bind 127.0.0.1]   a write-only door for cloud sessions (see cloud-setup)
Env:     SESSION_BOARD_TOKEN  require this bearer token on every request
         SESSION_BOARD_NTFY   push to this ntfy topic URL when a session needs you and you are away
         SESSION_BOARD_WEBHOOK  ...or POST JSON here; SESSION_BOARD_NOTIFY_DETAIL=1 includes the command text
         SESSION_BOARD_PHONE_APPROVE=1  Review/Deny buttons on permission pushes (the phone must reach the board)
         SESSION_BOARD_HOME   where the database, endpoint file and config.json live
         SESSION_BOARD_PORT, SESSION_BOARD_BIND, SESSION_BOARD_DB  defaults for --port, --bind and --db
         SESSION_BOARD_URL    where hooks and the CLI find the hub when no address is written down
         SESSION_BOARD_DROP_TOKEN  the token the drop box (serve --drop-port) requires, 16+ characters
         The full list is in the README under "Environment variables".
         Notification settings can also be changed in the board (Settings); a variable that is set wins.`;

async function endpoint() {
  const { readEndpoint } = await import('../src/endpoint.js');
  const found = readEndpoint();
  return { url: (opt.url || found.url).replace(/\/$/, ''), token: process.env.SESSION_BOARD_TOKEN || found.token || null };
}
const authHeaders = (token) => ({
  'content-type': 'application/json',
  ...(token ? { authorization: `Bearer ${token}` } : {}),
});

// Runs inside the agent's hook: quick, silent, and it never fails the agent.
async function hook(agent) {
  try {
    let body = '';
    for await (const chunk of process.stdin) body += chunk;
    const { url, token } = await endpoint();
    const q = new URLSearchParams({
      host: opt.host,
      source: 'bridge',
      // Microsecond send time: lets the hub drop a report that arrives after
      // a newer one from this bridge.
      seq: String(Math.round((performance.timeOrigin + performance.now()) * 1000)),
    });
    // Only Claude Code runs a hook in the session's own process, so only
    // there does this environment describe the session. Codex runs hooks in a
    // shared background server whose environment is that of whichever
    // terminal started it (verified on 0.172: a TUI in tmux pane %2 reports
    // pane %1). A Codex session is identified by the ids in its payload alone.
    if (agent === 'claude') {
      // Inside a Claude Code cloud container: say which cloud session this is.
      if (process.env.CLAUDE_CODE_REMOTE_SESSION_ID) q.set('cloud', process.env.CLAUDE_CODE_REMOTE_SESSION_ID);
      if (process.env.TMUX && process.env.TMUX_PANE) {
        q.set('tmux_socket', process.env.TMUX.split(',')[0]);
        q.set('tmux_pane', process.env.TMUX_PANE);
      }
    }
    // A permission request waits for the human's answer; the rest must not.
    const waits = /"hook_event_name"\s*:\s*"PermissionRequest"/.test(body);
    const res = await fetch(`${url}/ingest/${agent}?${q}`, {
      method: 'POST',
      headers: authHeaders(token),
      body,
      signal: AbortSignal.timeout(waits ? 590_000 : 1500),
    });
    const answer = await res.text();
    if (waits && res.ok && answer.includes('hookSpecificOutput')) process.stdout.write(answer);
  } catch {
    /* hub not running: the agent must not notice */
  }
}

// What a command that needs the hub says when nothing answers there, in place
// of fetch's own "fetch failed".
const noHub = (url) => new Error(`No session-board hub answers at ${url}. Start one with \`session-board up\` (or \`serve\`), or point at it with --url.`);
async function hubUp(url) {
  // Any answer at all means something listens there; a missing token is
  // reported by the request that follows.
  return fetch(`${url}/`, { signal: AbortSignal.timeout(3000) }).then(() => true, () => false);
}
const COMMANDS = new Set(['up', 'serve', 'install', 'uninstall', 'remote', 'watch', 'unwatch', 'cloud-setup', 'cloud-reporter', 'codex-cloud',
  'doctor', 'status', 'backfill', 'mcp', 'verify', 'triage', 'demo', 'hook', 'statusline']);

async function main() {
  if (opt.version) {
    const { readFileSync } = await import('node:fs');
    return console.log(JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
  }
  if (opt.help || !cmd) return console.log(HELP);
  if (!COMMANDS.has(cmd)) {
    console.error(`session-board: unknown command "${cmd}".\n\n${HELP}`);
    process.exit(1);
  }
  if (cmd === 'hook') return hook(arg);
  if (cmd === 'statusline') {
    const { statusline } = await import('../src/statusline.js');
    const { url, token } = await endpoint();
    return statusline({ url, token }).catch(() => {});
  }
  if (cmd === 'mcp') {
    const { serveMcp } = await import('../src/mcp.js');
    return serveMcp({ endpoint, triage: opt.triage });
  }

  if (cmd === 'verify') {
    const { verify } = await import('../src/verify.js');
    const stop = new AbortController();
    // Ctrl-C stops the tests and removes the copy before leaving.
    for (const s of ['SIGINT', 'SIGTERM']) process.once(s, () => stop.abort());
    try {
      const out = await verify({ cwd: process.cwd(), command: arg, base: opt.base, signal: stop.signal,
        format: opt.json ? 'json' : opt.markdown ? 'markdown' : 'text', log: (l) => console.error(l), print: (l) => console.log(l) });
      process.exitCode = out.exit;
    } catch (err) {
      console.error(stop.signal.aborted ? 'Stopped.' : err.message);
      process.exitCode = stop.signal.aborted ? 130 : 2;
    }
    return;
  }

  // `up`: the one command for a fresh machine. Wires in whichever agents are
  // present, then serves.
  if (cmd === 'up') {
    const { install, configPath } = await import('../src/install.js');
    const { existsSync } = await import('node:fs');
    const { dirname } = await import('node:path');
    const { selfAddress } = await import('../src/endpoint.js');
    const url = `http://${selfAddress(opt.bind)}:${opt.port}`;
    // Hooks are written only once it is clear the hub can listen where they point.
    const { createServer } = await import('node:net');
    await new Promise((ok, fail) => {
      const probe = createServer();
      probe.once('error', (err) => fail(new Error(err.code === 'EADDRINUSE'
        ? `Port ${opt.port} on ${opt.bind} is already in use. Is session-board already running? (session-board status) Or choose another port with --port.`
        : `Could not listen on ${opt.bind}:${opt.port}: ${err.message}`)));
      probe.listen(Number(opt.port), opt.bind, () => probe.close(ok));
    });
    for (const agent of ['claude', 'codex']) {
      if (!existsSync(dirname(configPath(agent)))) { console.log(`${agent}: not found on this machine, skipped`); continue; }
      const { changed, path } = install(agent, { url, host: opt.host, token: process.env.SESSION_BOARD_TOKEN || null });
      console.log(`${agent}: hooks ${changed ? 'installed' : 'already in place'} (${path})`);
      if (agent === 'codex' && changed) console.log('  Codex asks you to review new hooks: run /hooks inside Codex once.');
    }
    // Hooks that run a command point at this file. Under npx it lives in npm's
    // cache, which npm may clear; running `up` again points them back.
    if (/[\\/]_npx[\\/]/.test(process.argv[1] || '')) {
      console.log('Running from the npx cache: hooks that run a command point into it. If npm clears that cache, run `npx session-board up` again,');
      console.log('or install it for good with `npm install -g session-board` and use `session-board up`.');
    }
  }
  if (cmd === 'serve' || cmd === 'up') {
    const { createHub } = await import('../src/hub.js');
    const { writeEndpoint, home, selfAddress } = await import('../src/endpoint.js');
    const { install, status } = await import('../src/install.js');
    const token = process.env.SESSION_BOARD_TOKEN || null;
    const local = opt.bind === '127.0.0.1' || opt.bind === 'localhost';
    if (!local && !token) {
      console.error('Refusing to listen beyond localhost without SESSION_BOARD_TOKEN set.');
      process.exit(1);
    }
    const db = opt.db || process.env.SESSION_BOARD_DB || join(home(), 'board.db');
    // A second hub with the same home would take over the address the hooks
    // use and write to the same database. One that answers on another port
    // is said and left running; a stale address is just replaced.
    {
      const { readEndpoint } = await import('../src/endpoint.js');
      const { existsSync } = await import('node:fs');
      const before = existsSync(join(home(), 'endpoint.json')) ? readEndpoint().url : null;
      const there = before && await fetch(`${before}/`, { signal: AbortSignal.timeout(1500) }).then((r) => r.headers.get('x-session-board') === '1', () => false);
      if (there && before !== `http://${selfAddress(opt.bind)}:${opt.port}`) {
        console.error(`A session-board hub is already running at ${before} (${home()}). Stop it first, or set SESSION_BOARD_HOME for a separate board.`);
        process.exit(1);
      }
    }
    // Where this machine's hooks and CLI reach the hub. Bound to one address
    // (a tailnet or LAN IP), nothing listens on 127.0.0.1, so use that one.
    const url = `http://${selfAddress(opt.bind)}:${opt.port}`;
    // Links in phone notifications must point somewhere the phone can reach.
    const boardUrl = (process.env.SESSION_BOARD_PUBLIC_URL || url).replace(/\/$/, '');
    const { triageDir } = await import('../src/triage.js');
    // Cloud sessions through git: on unless switched off. Looks at the remotes
    // of the repositories Claude Code has been used in on this machine.
    const { claudeProjectDirs } = await import('../src/cloudgit.js');
    const { watched, recentRepos } = await import('../src/watch.js');
    const lately = process.env.SESSION_BOARD_CLOUD_DISCOVER === 'off' ? async () => [] : recentRepos();
    const cloudGit = process.env.SESSION_BOARD_CLOUD_GIT === 'off' ? null : {
      cacheRoot: join(home(), 'git'),
      dirs: () => [...claudeProjectDirs(), ...watched(home()).filter((w) => !/^(https?:|git@|ssh:)/.test(w))],
      urls: async () => [...watched(home()).filter((w) => /^(https?:|git@|ssh:)/.test(w)), ...(await lately())],
    };
    // Codex through its own local server (what its desktop app and IDE
    // extension use): on when Codex is installed, unless switched off.
    let codexApp = null;
    if (process.env.SESSION_BOARD_CODEX_APP !== 'off') {
      const { poller } = await import('../src/codexapp.js');
      codexApp = poller();
    }
    const { detectVersions, versionNotice } = await import('../src/versions.js');
    const { createSettings } = await import('../src/settings.js');
    const settings = createSettings({ file: join(home(), 'config.json') });
    // Commands the board offers to copy use the same way of running this CLI.
    const self = process.argv[1] || '';
    const cli = /[\\/]_npx[\\/]/.test(self) ? 'npx session-board' : /[\\/]node_modules[\\/]|[\\/]session-board(\.cmd)?$/.test(self) ? 'session-board' : `node ${JSON.stringify(self)}`;
    const hub = createHub({ dbPath: db, token, localHost: opt.host, boardUrl, hubUrl: url, settings, cli, ignoreCwds: [triageDir(home())], cloudGit, codexApp, versions: detectVersions });
    await hub.listen(Number(opt.port), opt.bind);
    // A clean stop hands held requests back and saves a snapshot of the state,
    // so the next start replays only what came after it.
    for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => {
      // Longer than delivery waits for a launch to clean up (8 s); a second Ctrl-C quits at once.
      setTimeout(() => process.exit(0), 12000).unref();
      hub.close().finally(() => process.exit(0));
    });
    writeEndpoint({ url, token });
    console.log(`session-board on ${url}${token ? '/?token=…' : ''}  (db: ${db})`);
    // A write-only door for cloud sessions and other machines; the board itself stays where it is.
    if (opt['drop-port']) {
      const dropToken = process.env.SESSION_BOARD_DROP_TOKEN;
      if (!dropToken) { console.error('Set SESSION_BOARD_DROP_TOKEN (16+ characters) to open the drop box.'); process.exit(1); }
      await hub.listenDropBox(Number(opt['drop-port']), opt['drop-bind'], dropToken);
      console.log(`drop box on ${opt['drop-bind']}:${opt['drop-port']}: accepts event deliveries only; nothing can be read or decided through it`);
    }
    const pushEnv = settings.env();
    if (pushEnv.SESSION_BOARD_NTFY || pushEnv.SESSION_BOARD_WEBHOOK) console.log('phone notifications: on (sent when no board page is in view)');
    // A board with nothing on it yet: bring in the last week of history.
    hub.importIfEmpty({ days: 7 }).then((r) => r && console.log(`first run: imported ${r.imported} past session(s) from the last 7 days`)).catch(() => {});
    // Claude Code's HTTP hooks carry the hub address; follow the hub if it moved.
    // Keep installed hooks current: follow the hub if it moved, and add events
    // that a newer version of session-board listens for.
    const claude = status('claude');
    const tokenChanged = claude.auth != null && claude.auth !== !!token;
    if (claude.installed && (claude.url !== url || claude.missing.length || tokenChanged)) {
      // As it was installed: an --http-only install stays without the command bridge.
      install('claude', { url, host: opt.host, token, httpOnly: claude.httpOnly, pin: claude.pinned });
      console.log(claude.url !== url ? `updated Claude Code hooks: ${claude.url} -> ${url}`
        : tokenChanged ? (token ? 'Claude Code hooks now send SESSION_BOARD_TOKEN (set it in the environment Claude Code starts in)' : 'Claude Code hooks no longer send a token')
          : `added new Claude Code hook events: ${claude.missing.join(', ')}`);
    }
    const codex = status('codex');
    if (codex.installed && codex.missing.length) {
      install('codex', { url, host: opt.host, token });
      console.log(`added new Codex hook events: ${codex.missing.join(', ')} (Codex will ask you to trust them again: /hooks)`);
    }
    if (process.env.SESSION_BOARD_CODEX_CLOUD === '1') {
      const { listCloudTasks, toEvents } = await import('../src/codexcloud.js');
      const poll = async () => {
        const tasks = await listCloudTasks();
        if (!tasks) return false;
        await fetch(`${url}/ingest/event`, { method: 'POST', headers: authHeaders(token), body: JSON.stringify(toEvents(tasks)) }).catch(() => {});
        return true;
      };
      console.log((await poll()) ? 'Codex cloud tasks: on (listed through the codex CLI every 2 minutes)' : 'Codex cloud tasks: `codex cloud list` did not work (logged in?); will keep trying');
      setInterval(poll, 120_000).unref();
    }
    if (cloudGit) {
      hub.scanCloudBranches().then((r) => r.sessions && console.log(`cloud sessions found through git: ${r.sessions} across ${r.remotes} repositor${r.remotes === 1 ? 'y' : 'ies'}`)).catch(() => {});
    }
    hub.scanCodex().then((r) => r && console.log(`Codex local server: ${r.threads} thread(s)${r.limits ? ', usage windows available' : ''}` +
      (r.live ? ', live from the Codex daemon' : '; no Codex daemon running, so these are saved threads (live state comes from hooks)'))).catch(() => {});
    for (const v of Object.values((await hub.checkVersions()) || {})) if (versionNotice(v)) console.log(`note: ${versionNotice(v)}`);
    const lost = await hub.reconcile().catch(() => 0);
    if (lost) console.log(`${lost} session(s) had no agent process left and were marked unknown`);
    const settled = await hub.settle().catch(() => 0);
    if (settled) console.log(`${settled} session(s) were settled (merged or long finished)`);
    return;
  }

  // Everything `up` and `install` added, gone in one step. The board's own
  // data stays, and the last line says where it is.
  if (cmd === 'uninstall' && !arg) {
    const { install, installStatusline } = await import('../src/install.js');
    const { forgetOriginal, originalCommand } = await import('../src/statusline.js');
    const { home } = await import('../src/endpoint.js');
    const dry = opt['dry-run'];
    for (const agent of ['claude', 'codex']) {
      const { path, changed } = install(agent, { remove: true, dryRun: dry });
      console.log(`${agent}: ${changed ? `${dry ? 'would remove' : 'removed'} the hooks from ${path}` : 'nothing of ours installed'}`);
    }
    const out = installStatusline({ remove: true, forget: forgetOriginal, original: originalCommand, dryRun: dry });
    if (out.changed) console.log(`claude: ${dry ? 'would restore' : 'restored'} the status line in ${out.path}`);
    const { backups } = await import('../src/install.js');
    const left = backups();
    if (left.length) console.log(`Copies of your configs from before session-board first changed them are kept beside them; delete them once you no longer need them:\n  ${left.join('\n  ')}`);
    console.log(`The board's own data (database, settings) is in ${home()}; delete that folder to remove it as well.`);
    return;
  }
  if (cmd === 'install' || cmd === 'uninstall') {
    if (arg !== 'claude' && arg !== 'codex') throw new Error(`usage: session-board ${cmd} <claude|codex>${arg ? ` ("${arg}" is not one of them)` : ''}`);
    const { install, configPath } = await import('../src/install.js');
    // Installing for an agent that is not on this machine would create its
    // config folder, and later tools take that folder to mean it is installed.
    if (cmd === 'install' && !opt['dry-run']) {
      const { existsSync } = await import('node:fs');
      const { dirname } = await import('node:path');
      const folder = dirname(configPath(arg));
      if (!existsSync(folder)) throw new Error(`${arg === 'claude' ? 'Claude Code' : 'Codex'} does not look installed here (${folder} does not exist). Run it once, then install the hooks again.`);
    }
    const { url, token } = await endpoint();
    if (opt.statusline) {
      if (arg !== 'claude') throw new Error('the status line bridge is for Claude Code');
      const { installStatusline } = await import('../src/install.js');
      const { rememberOriginal, forgetOriginal, originalCommand } = await import('../src/statusline.js');
      const out = installStatusline({ remove: cmd === 'uninstall', remember: rememberOriginal, forget: forgetOriginal, original: originalCommand });
      console.log(!out.changed ? `${out.path}: status line already ${cmd === 'uninstall' ? 'not ours' : 'bridged'}`
        : cmd === 'uninstall' ? `${out.path}: your status line is back as it was`
          : `${out.path}: status line now reports usage limits to the board${out.wrapped ? ' (your own status line still shows)' : ''}`);
      return;
    }
    const { path, after, changed } = install(arg, {
      url, host: opt.host, token, pin: !!opt.url, httpOnly: opt['http-only'], dryRun: opt['dry-run'], remove: cmd === 'uninstall',
    });
    if (opt['dry-run']) console.log(JSON.stringify(after, null, 2));
    console.log(!changed ? `${path} is already up to date` : `${opt['dry-run'] ? 'Would write' : 'Wrote'} ${path}`);
    if (arg === 'codex' && cmd === 'install' && changed && !opt['dry-run']) {
      console.log('Codex asks you to review new hooks: run /hooks inside Codex once to trust them.');
    }
    return;
  }

  // Pre-read the queue with a boxed-in agent whenever something has no note yet.
  if (cmd === 'triage') {
    const { runOnce } = await import('../src/triage.js');
    const { home } = await import('../src/endpoint.js');
    const { url, token } = await endpoint();
    const pending = () => fetch(`${url}/api/triage`, { headers: authHeaders(token), signal: AbortSignal.timeout(3000) })
      .then((r) => (r.ok ? r.json() : null)).catch(() => null);
    console.log(`triage: watching ${url}${opt.model ? ` with model ${opt.model}` : ''}. It writes notes; it cannot approve anything.`);
    for (;;) {
      const items = await pending();
      if (items === null) {
        if (opt.once) throw noHub(url);
        console.log('triage: hub not reachable');
      }
      else if (items.length) {
        const t0 = Date.now();
        const { ok, out } = await runOnce({ home: home(), model: opt.model });
        const left = (await pending())?.length ?? '?';
        console.log(`triage: ${items.length} item(s) -> ${ok ? 'done' : 'run failed'} in ${Math.round((Date.now() - t0) / 1000)}s, ${left} still without a note${ok ? '' : `\n${out.slice(-400)}`}`);
        if (!ok && !opt.once) await new Promise((r) => setTimeout(r, 60_000)); // do not hammer on a failure
      } else if (opt.once) console.log('triage: nothing to do');
      if (opt.once) return;
      await new Promise((r) => setTimeout(r, Math.max(5, Number(opt.interval)) * 1000));
    }
  }

  if (cmd === 'doctor') {
    const { doctor } = await import('../src/doctor.js');
    const { createSettings } = await import('../src/settings.js');
    const { url, token } = await endpoint();
    // The same push settings the hub uses: the environment, then config.json.
    const { failed } = await doctor({ url, token, env: createSettings().env(), pushTest: opt['push-test'] });
    process.exit(failed ? 1 : 0);
  }

  // Another machine: its agents post to their own localhost, and an SSH reverse
  // tunnel carries that to this hub. No relay service, nothing exposed.
  if (cmd === 'remote') {
    if (!arg) throw new Error('usage: session-board remote <ssh-host>');
    const { remoteHooks } = await import('../src/install.js');
    const { spawn } = await import('node:child_process');
    // The hub that is running, not the default, unless a port was asked for.
    const { url, token } = await endpoint();
    const asked = process.argv.some((a) => a === '--port' || a.startsWith('--port=')) || process.env.SESSION_BOARD_PORT;
    const port = String((!asked && (() => { try { return new URL(url).port; } catch { return ''; } })()) || opt.port);
    if (!/^\d{1,5}$/.test(port)) throw new Error(`not a port: ${port}`);
    // The tunnel opens this hub, the whole board, on the other machine's
    // localhost. Without a token anyone on that machine (another user, any
    // process) could read every session there and approve commands here.
    if (!token) throw new Error(`remote needs SESSION_BOARD_TOKEN: the tunnel puts this hub on ${arg}'s localhost, where every user and program there could otherwise read the board and approve requests. Start the hub with SESSION_BOARD_TOKEN set (16+ characters), then run this again.`);
    const snippet = JSON.stringify(remoteHooks({ port, host: arg, token }));
    console.log(`On ${arg}, merge this into ~/.claude/settings.json under "hooks" (it only posts to its own localhost:${port}):\n\n${snippet}\n`);
    console.log(`This hub requires a token: on ${arg}, set SESSION_BOARD_TOKEN to the same value in the environment Claude Code starts in.\n`);
    console.log(`Opening the tunnel: ${arg}:${port} -> this hub. Leave this running; Ctrl+C to stop.`);
    console.log('From here you can see those sessions and approve or answer their requests. Replying, diffs and PR status need the files, so they stay on that machine.\n');
    for (;;) {
      const child = spawn('ssh', ['-N', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=30', '-R', `${port}:127.0.0.1:${port}`, arg], { stdio: 'inherit' });
      const code = await new Promise((r) => child.on('close', r));
      console.log(`tunnel closed (ssh exited ${code}); retrying in 10s`);
      await new Promise((r) => setTimeout(r, 10_000));
    }
  }

  // Claude Code cloud sessions: hooks committed to the repository report from
  // inside each cloud container to a hub the cloud can reach.
  if (cmd === 'cloud-setup') {
    const { plan, strip } = await import('../src/install.js');
    const { existsSync, readFileSync, writeFileSync, mkdirSync } = await import('node:fs');
    const publicUrl = (opt.url || process.env.SESSION_BOARD_PUBLIC_URL || '').replace(/\/$/, '');
    if (!/^https:\/\//.test(publicUrl)) throw new Error('give the address the cloud can reach your hub at: session-board cloud-setup --url https://board.example.com');
    const file = join(process.cwd(), '.claude', 'settings.json');
    let before = {};
    try { before = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8') || '{}') : {}; } catch (err) {
      throw new Error(`${file} is not valid JSON (${err.message}). Fix that file, then run this again; it has not been changed.`);
    }
    const after = plan('claude', strip(structuredClone(before)), { url: publicUrl, host: 'claude-cloud', token: true, httpOnly: true, cloudOnly: true });
    if (opt['dry-run']) console.log(JSON.stringify(after, null, 2));
    else { mkdirSync(join(process.cwd(), '.claude'), { recursive: true }); writeFileSync(file, JSON.stringify(after, null, 2) + '\n'); }
    const host = new URL(publicUrl).host;
    console.log(`${opt['dry-run'] ? 'Would write' : 'Wrote'} ${file}

Three things make it work:
  1. Commit that file. Every cloud session of this repository then reports to ${publicUrl}.
     Opened on your own machine the same hooks stay silent (they are marked cloud-only).
  2. Open the drop box on your hub, and put ONLY that port behind ${publicUrl}:
       SESSION_BOARD_DROP_TOKEN=<a long random string> session-board serve --drop-port 4591
     The drop box accepts event deliveries and nothing else. The board itself (which can approve
     commands and reply) keeps listening on 127.0.0.1 only and is not part of what you expose.
  3. In the cloud environment's settings: allow the host ${host} in its network access, and give
     sessions that same string as SESSION_BOARD_TOKEN (the hooks send it as a Bearer header).

Then check with one cloud session: it should appear on the board marked as cloud, with a link back to claude.ai.
No tunnel at all: \`session-board cloud-reporter --local\` uses Remote Control instead (coarser).`);
    return;
  }

  // The other route: a cloud session can read the account's whole session list
  // with its built-in tool. This prints what to tell one to do with it.
  if (cmd === 'cloud-reporter') {
    if (opt.local) {
      // Nothing is exposed: the cloud session reaches this hub through the
      // user's own computer, over Remote Control, which they approve.
      console.log(`Give this to a Claude Code cloud session, with your computer available over Remote Control
(Claude desktop app: Settings, Claude Code, Remote Control):

  List my Claude Code cloud sessions with your session-listing tool (up to 100). Then connect to my
  computer and, on my computer, save that list exactly as the tool returned it to a temporary file and
  send it as the JSON body of one HTTP POST to http://127.0.0.1:${opt.port}/ingest/cloud with curl.
  Do not summarise or reformat the list. Delete the file afterwards and reply with only the number accepted.

Your hub stays on 127.0.0.1 and no port is opened to the internet: the request to it is made on your
own machine. You approve the connection when the session asks. It is a snapshot (state, what each
session is doing, unread, parent and children), and each run costs that session a turn.`);
      return;
    }
    const publicUrl = (opt.url || process.env.SESSION_BOARD_PUBLIC_URL || 'https://<your drop box>').replace(/\/$/, '');
    console.log(`Give this to a Claude Code cloud session (or make it a scheduled task there):

  List my Claude Code cloud sessions with your session-listing tool (up to 100), then send that list,
  exactly as the tool returned it, as the JSON body of one HTTP POST to
  ${publicUrl}/ingest/cloud  with the header  Authorization: Bearer $SESSION_BOARD_TOKEN .
  Send it with curl from a file; do not summarise or reformat it. Reply with only the number accepted.

It shows every cloud session of your account on the board (state, what it is doing, unread, parent and
children), including ones in repositories without hooks. It is a snapshot taken when that session runs,
and each run costs that session a turn, so use it on demand or on a slow schedule. The hooks from
\`session-board cloud-setup\` are the live, free route. To expose nothing at all, use --local.`);
    return;
  }

  // Repositories to look at for cloud sessions that this machine would not find by itself.
  if (cmd === 'watch' || cmd === 'unwatch') {
    const { watched, setWatched } = await import('../src/watch.js');
    const { home } = await import('../src/endpoint.js');
    const { resolve } = await import('node:path');
    const { existsSync } = await import('node:fs');
    const list = watched(home());
    if (!arg) return console.log(list.length ? `watching:\n  ${list.join('\n  ')}` : 'not watching anything extra. Add one with: session-board watch <git url or folder>');
    const item = /^(https?:|git@|ssh:)/.test(arg) ? arg : resolve(arg);
    if (cmd === 'watch' && item === resolve(arg) && !existsSync(item)) throw new Error(`${item} is not a folder here (or give a git URL)`);
    setWatched(home(), cmd === 'watch' ? [...list, item] : list.filter((x) => x !== item));
    return console.log(`${cmd === 'watch' ? 'now watching' : 'no longer watching'} ${item}. The hub picks this up within a minute.`);
  }

  if (cmd === 'codex-cloud') {
    const { listCloudTasks, phaseOf } = await import('../src/codexcloud.js');
    const tasks = await listCloudTasks();
    if (!tasks) return console.log('`codex cloud list --json` did not return a task list. Is Codex installed and logged in?');
    console.log(`${tasks.length} task(s) as session-board reads them:`);
    for (const t of tasks) console.log(`  ${String(t.status).padEnd(12)} -> ${String(phaseOf(t.status) || 'not recognised').padEnd(14)} ${t.title || '(no title read)'}`);
    return console.log('If titles or states look wrong, the JSON has fields this reader does not know yet.');
  }

  if (cmd === 'status') {
    const { status } = await import('../src/install.js');
    const { url, token } = await endpoint();
    const up = await fetch(`${url}/api/sessions`, { headers: authHeaders(token), signal: AbortSignal.timeout(1500) })
      .then((r) => (r.ok ? r.json() : null)).catch(() => null);
    // One short line for a status bar, refreshed every few seconds: the count
    // of what waits on you, nothing when nothing does, - when the hub is down.
    if (opt.short) {
      console.log(!Array.isArray(up?.queue) ? '-' : up.queue.length ? String(up.queue.length) : '');
      return;
    }
    console.log(`hub     ${url}  ${up ? `up, ${up.sessions.length} sessions, ${up.queue.length} waiting on you` : 'not reachable'}`);
    for (const agent of ['claude', 'codex']) {
      const s = status(agent);
      const note = !s.installed ? 'hooks not installed' : s.url && s.url !== url ? `hooks point at ${s.url} (start the hub to repair)` : 'hooks installed';
      console.log(`${agent.padEnd(7)} ${note}  (${s.path})`);
    }
    return;
  }

  if (cmd === 'backfill' || cmd === 'demo') {
    const { url, token } = await endpoint();
    if (!(await hubUp(url))) throw noHub(url);
    if (cmd === 'demo' && opt.clear) {
      const { clearDemo } = await import('../src/demo.js');
      const n = await clearDemo(url, { headers: authHeaders(token) });
      return console.log(n ? `took ${n} demo session(s) off the board (archived; nothing else was touched)` : 'no demo sessions on the board');
    }
    if (cmd === 'demo') {
      const { demo, demoFleet } = await import('../src/demo.js');
      if (opt.sessions) await demoFleet(url, Number(opt.sessions), { headers: authHeaders(token) });
      else await demo(url, { headers: authHeaders(token) });
      return console.log('demo events sent. Its permission requests stay open until you answer them in the board (Ctrl+C to stop).\nTake the demo sessions off the board again with `session-board demo --clear`.');
    }
    const res = await fetch(`${url}/api/backfill`, { method: 'POST', headers: authHeaders(token), body: JSON.stringify({ days: Number(opt.days) }) }).catch(() => { throw noHub(url); });
    const out = await res.json();
    if (!res.ok) throw new Error(out.error);
    return console.log(`found ${out.scanned} sessions in the last ${opt.days} days, imported ${out.imported} new`);
  }

  console.log(HELP);
  process.exit(1);
}

main().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
