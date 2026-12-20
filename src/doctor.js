// `session-board doctor`: checks, on this machine, that each piece the board
// relies on actually works, and says what to do about the ones that do not.
//
// The checks that only look (and change nothing) are also what the board's
// Settings dialog shows, through GET /api/health. Each returns results shaped
//   { id, section, status: 'ok' | 'note' | 'fail', text, vars?, note?, fix?, command?, action? }
// where text / note / fix are English templates with {placeholders} filled
// from vars (the page translates them), `command` is something the human can
// copy and run, and `action` names a fix the page may offer as a button (the
// hub does it only when that button is clicked). A new check is one more
// function in LOCAL_CHECKS.
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { status as hookStatus, statuslineStatus, configPath } from './install.js';
import { liveAgents, livenessOf } from './reconcile.js';
import { MIN_NODE, nodeTooOld } from './runtime.js';
import { testPush } from './notify.js';
import { checkVersion, parseVersion } from './versions.js';

const BIN = fileURLToPath(new URL('../bin/session-board.js', import.meta.url));
// On Windows, npm installs CLIs as .cmd shims, which only start through a
// shell. Every command doctor runs has fixed arguments, so that is safe here.
export const sh = (cmd, args) => new Promise((resolve) => execFile(cmd, args, { timeout: 8000, shell: process.platform === 'win32', windowsHide: true }, (err, out, errOut) => resolve({ ok: !err, out: `${out || ''}${errOut || ''}`.trim() })));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const fill = (template, vars) => (template && vars ? template.replace(/\{(\w+)\}/g, (m, k) => (vars[k] ?? m)) : template);
const AGENT_NAME = { claude: 'Claude Code', codex: 'Codex' };

export const SECTIONS = {
  runtime: 'Runtime',
  liveness: 'Crashed-session detection',
  hub: 'Hub',
  agents: 'Agents',
  tmux: 'Replying into live sessions',
  github: 'Pull requests',
  push: 'Phone notifications',
  extras: 'Usage windows',
};

export function checkRuntime() {
  return nodeTooOld()
    ? { id: 'node', section: 'runtime', status: 'fail', text: 'Node {v} is too old', vars: { v: process.versions.node, min: MIN_NODE }, fix: 'install Node {min} or newer' }
    : { id: 'node', section: 'runtime', status: 'ok', text: 'Node {v}', vars: { v: process.versions.node } };
}

// Hooks cannot report a crash, so the hub looks at the process list.
export async function checkLiveness({ agents = liveAgents, platform = process.platform } = {}) {
  const mode = livenessOf(await agents());
  const base = { id: 'liveness', section: 'liveness' };
  if (mode === 'full') return { ...base, status: 'ok', text: 'the hub can see agent processes and the folder each runs in' };
  if (mode === 'process') return { ...base, status: 'note', text: 'the hub can see agent processes but not their folders', fix: platform === 'win32'
    ? 'Windows does not expose that; a session is marked Lost only when no process of its agent is left on the machine'
    : 'install lsof; until then a session is marked Lost only when no process of its agent is left on the machine' };
  return { ...base, status: 'fail', text: 'the hub cannot list processes, so a crashed session stays shown as it was', fix: platform === 'win32'
    ? 'it runs `powershell.exe Get-CimInstance Win32_Process`; check that PowerShell is on PATH and not blocked by policy'
    : 'it runs `ps -eo pid=,args=`; install procps (Linux) or check PATH' };
}

// For each agent: on this machine at all, and are the board's hooks in place
// and pointing at this hub. Installing them is offered as a button.
// Codex skips a hook until the human has trusted it in /hooks; ask Codex which ones it will run.
async function codexHookTrust() {
  const { connect, hookTrust } = await import('./codexapp.js');
  const conn = connect();
  try {
    return await Promise.race([hookTrust(conn), sleep(10_000).then(() => null)]).catch(() => null);
  } finally { conn.close(); }
}

export async function checkAgents({ url, run = sh, hooks = hookStatus, trust = codexHookTrust } = {}) {
  const out = [];
  for (const agent of ['claude', 'codex']) {
    const found = await run(agent, ['--version']);
    const h = hooks(agent);
    const base = { id: `hooks:${agent}`, section: 'agents', vars: { bin: agent, name: AGENT_NAME[agent], url, at: h.url, path: h.path } };
    const install = { command: `session-board install ${agent}`, action: `hooks:${agent}` };
    if (!found.ok && !h.installed) {
      out.push({ ...base, status: 'note', found: false, text: '{bin} is not on PATH', fix: 'nothing to do unless you use {name} on this machine' });
      continue;
    }
    base.vars.version = found.ok ? found.out.split('\n')[0] : '(not on PATH)';
    if (!h.installed) out.push({ ...base, status: 'fail', found: true, text: '{bin} {version}: hooks not installed', fix: 'install them so its sessions show up here', ...install });
    else if (url && h.url && h.url !== url) out.push({ ...base, status: 'fail', found: true, text: '{bin}: hooks point at {at}, the hub is at {url}', fix: 'restart the hub (it repairs this) or install again', ...install });
    else if (h.missing?.length) out.push({ ...base, status: 'note', found: true, text: '{bin}: hooks are missing newer events ({events})', vars: { ...base.vars, events: h.missing.join(', ') }, fix: 'restart the hub (it adds them) or install again', ...install });
    else if (agent === 'codex' && found.ok) {
      const listed = await trust();
      const waiting = (listed || []).filter((x) => x.trust !== 'trusted');
      if (!listed) out.push({ ...base, status: 'ok', found: true, text: '{bin} {version}: hooks installed', note: 'run /hooks inside Codex once to trust them' });
      else if (!listed.length) out.push({ ...base, status: 'fail', found: true, text: '{bin} {version}: Codex does not list the session-board hooks', fix: 'they are in {path}; is CODEX_HOME the same for Codex and for session-board?' });
      else if (waiting.length) out.push({ ...base, status: 'fail', found: true, text: '{bin} {version}: Codex has not trusted {n} of the session-board hooks, so it skips them', vars: { ...base.vars, n: waiting.length }, fix: 'open Codex and run /hooks to review and trust them' });
      else out.push({ ...base, status: 'ok', found: true, text: '{bin} {version}: hooks installed and trusted' });
    } else out.push({ ...base, status: 'ok', found: true, text: '{bin} {version}: hooks installed', note: agent === 'codex' ? 'run /hooks inside Codex once to trust them' : '{path}' });
  }
  return out;
}

// Which agent CLI versions are installed, against the ones the board was
// verified with (versions.js holds that list). A different version is a note,
// never a failure: the hook format is usually stable, but if a state looks
// wrong, this is the first place to look.
export async function checkCliVersions({ run = sh } = {}) {
  const out = [];
  for (const agent of ['claude', 'codex']) {
    const found = await run(agent, ['--version']);
    const v = checkVersion(agent, found.ok ? parseVersion(found.out) : null);
    if (!v.installed) continue; // not here, or a version string this cannot read: nothing to compare
    const base = { id: `version:${agent}`, section: 'agents', vars: { name: v.name, version: v.installed, verified: v.verified.join(', ') } };
    if (v.ok) out.push({ ...base, status: 'ok', text: '{name} {version} is a version the board was verified with' });
    else if (v.verified.length) out.push({ ...base, status: 'note', text: '{name} {version} is not a version the board was verified with ({verified})', fix: 'it will most likely work; if a state looks wrong, this may be why' });
    else out.push({ ...base, status: 'note', text: 'the board has not yet been verified with any {name} version', fix: 'it is implemented from the official docs; if a state looks wrong, this may be why' });
  }
  return out;
}

// Optional: the status line bridge, the only source of usage-limit windows.
export function checkStatusline({ statusline = statuslineStatus, hasClaude = () => existsSync(dirname(configPath('claude'))) } = {}) {
  if (!hasClaude()) return [];
  const s = statusline();
  const base = { id: 'statusline', section: 'extras', optional: true };
  if (s.installed) return { ...base, status: 'ok', text: 'the status line reports usage-limit windows to the board' };
  return { ...base, status: 'note', text: 'usage-limit windows are not reported', fix: 'optional, for subscribers: route Claude Code’s status line through the board (your own status line keeps showing)', command: 'session-board install claude --statusline', action: 'statusline' };
}

export async function checkTmux({ run = sh, env = process.env, platform = process.platform } = {}) {
  const tmux = await run('tmux', ['-V']);
  const base = { id: 'tmux', section: 'tmux', optional: true };
  if (!tmux.ok && platform === 'win32') return { ...base, status: 'note', text: 'tmux does not run on native Windows', fix: 'a Claude Code session still takes a reply at the end of its turn through the hooks, and Codex through `codex queue`; to type into a live terminal, run the agents and the board inside WSL with tmux' };
  if (!tmux.ok) return { ...base, status: 'note', text: 'tmux is not installed', fix: 'the board can only type into sessions that run inside tmux; without it you can still approve, answer and review' };
  return { ...base, status: 'ok', text: '{v}', vars: { v: tmux.out }, note: env.TMUX ? 'this shell is inside tmux' : 'start agents inside tmux to be able to reply to them from the board' };
}

// `verify` asks GitHub whether a token works (doctor does; the board's panel
// does not call out to GitHub just because Settings was opened).
export async function checkGitHub({ run = sh, env = process.env, verify = true } = {}) {
  const base = { id: 'github', section: 'github' };
  if (env.SESSION_BOARD_GITHUB === 'off') return { ...base, status: 'note', text: 'GitHub lookups are switched off', fix: 'unset SESSION_BOARD_GITHUB to turn them on' };
  const gh = await run('gh', ['auth', 'status']);
  const token = env.GITHUB_TOKEN || env.GH_TOKEN;
  if (gh.ok) return { ...base, status: 'ok', text: 'gh is logged in', note: 'private repositories work' };
  if (token && !verify) return { ...base, status: 'ok', text: 'a GitHub token is set', note: 'used through the REST API; `session-board doctor` checks that GitHub accepts it' };
  if (token) {
    // A token that exists is not a token that works: ask GitHub.
    const res = await fetch(`${env.GITHUB_API_URL || 'https://api.github.com'}/rate_limit`, {
      headers: { authorization: `Bearer ${token}`, 'user-agent': 'session-board' }, signal: AbortSignal.timeout(8000),
    }).catch((e) => ({ ok: false, status: e.message }));
    if (res.ok) return { ...base, status: 'ok', text: 'the GitHub token works', note: 'used through the REST API' };
    return { ...base, status: 'fail', text: 'the GitHub token was refused ({status})', vars: { status: res.status }, fix: 'it is expired, revoked, or GitHub is unreachable from here: log in with gh or set a valid GITHUB_TOKEN', command: 'gh auth login' };
  }
  return { ...base, status: 'note', text: 'no gh login and no GITHUB_TOKEN', fix: 'PR status will only work for public repositories, at a low rate limit', command: 'gh auth login' };
}

// Configured or not. Sending a test push is a separate, explicit step.
export function checkPush({ env = process.env } = {}) {
  const base = { id: 'push', section: 'push', optional: true };
  if (!env.SESSION_BOARD_NTFY && !env.SESSION_BOARD_WEBHOOK) return { ...base, status: 'note', text: 'not configured', fix: 'set an ntfy topic or webhook in Settings (or SESSION_BOARD_NTFY=https://ntfy.sh/<topic>) for the hub to reach you when you are away' };
  return { ...base, status: 'ok', text: 'configured', note: 'send a test notification to check it arrives' };
}

// The read-only checks, in display order. Each takes the shared context.
export const LOCAL_CHECKS = [checkRuntime, checkLiveness, checkAgents, checkCliVersions, checkStatusline, checkTmux, checkGitHub, checkPush];

export async function localChecks(ctx = {}, checks = LOCAL_CHECKS) {
  const out = [];
  for (const check of checks) {
    try {
      out.push(...[await check(ctx)].flat());
    } catch (err) {
      out.push({ id: check.name, section: 'runtime', status: 'note', text: 'a check could not run: {error}', vars: { error: err.message } });
    }
  }
  return out;
}

export async function doctor({ url, token, env = process.env, log = console.log, pushTest = false, agents = liveAgents, platform = process.platform, run = sh, timeoutMs = 10_000 } = {}) {
  const headers = { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) };
  const api = async (path, body) => {
    // A hub that accepts the connection but never answers must not hang doctor.
    const signal = AbortSignal.timeout(timeoutMs);
    const res = await fetch(url + path, body === undefined ? { headers, signal } : { method: 'POST', headers, body: JSON.stringify(body), signal });
    return { ok: res.ok, status: res.status, body: await res.json().catch(() => null) };
  };
  let failed = 0;
  const pass = (what, note = '') => log(`  ok    ${what}${note ? `  (${note})` : ''}`);
  const warn = (what, fix) => log(`  note  ${what}\n        -> ${fix}`);
  const fail = (what, fix) => { failed += 1; log(`  FAIL  ${what}\n        -> ${fix}`); };
  let section = null;
  const print = (r) => {
    if (r.section !== section) log(SECTIONS[(section = r.section)]);
    const v = r.vars;
    const fix = [fill(r.fix, v), r.command && `run: ${r.command}`].filter(Boolean).join('; ');
    if (r.status === 'ok') pass(fill(r.text, v), fill(r.note, v));
    else if (r.status === 'note') warn(fill(r.text, v), fix);
    else fail(fill(r.text, v), fix);
  };
  const ctx = { url, env, agents, platform, run };

  print(checkRuntime());
  print(await checkLiveness(ctx));

  log(SECTIONS.hub);
  section = 'hub';
  const up = await api('/api/sessions').catch(() => null);
  if (up?.status === 401) {
    fail(`the hub at ${url} refused the token`, token
      ? 'the token here is not the one the hub was started with; set SESSION_BOARD_TOKEN to that one'
      : 'the hub was started with a token; set SESSION_BOARD_TOKEN to it here');
    log('\nThe remaining checks need the hub.');
    return { failed };
  }
  if (!up?.ok) {
    fail(`not reachable at ${url}`, 'start it with: session-board up');
    log('\nThe remaining checks need the hub.');
    return { failed };
  }
  // Something answers there, but not this board (another app on the port).
  if (!Array.isArray(up.body?.sessions)) {
    fail(`something else answers at ${url}, not a session-board hub`, 'start the hub on another port (session-board up --port 4591), or stop what is using this one');
    log('\nThe remaining checks need the hub.');
    return { failed };
  }
  pass(`reachable at ${url}`, `${up.body.sessions.length} sessions, ${up.body.queue.length} waiting`);
  // Claude Code's HTTP hooks send $SESSION_BOARD_TOKEN from the environment
  // the agent starts in. The bridge and this check read the endpoint file, so
  // they pass while every HTTP hook report is refused.
  if (token && env.SESSION_BOARD_TOKEN !== token) {
    warn(`SESSION_BOARD_TOKEN is ${env.SESSION_BOARD_TOKEN ? 'not the hub\'s token' : 'not set'} in this shell`,
      'Claude Code sends that variable with each hook; set it to the hub\'s token where your agents start (shell profile), or their reports are refused');
  }

  // A full round trip through the same endpoints the agents use.
  const id = `doctor-${Date.now().toString(36)}`;
  const key = `claude:${id}`;
  const row = async () => (await api('/api/sessions')).body.sessions.find((s) => s.key === key);
  try {
    await api('/ingest/claude?host=doctor', { session_id: id, cwd: '/doctor', hook_event_name: 'UserPromptSubmit', prompt: 'doctor self-check' });
    if ((await row())?.state === 'working') pass('a hook event reaches the board');
    else fail('a hook event did not show up', 'check the hub log for errors');

    // Permission round trip: held open, answered through the API, released.
    const asked = fetch(`${url}/ingest/claude?host=doctor`, { method: 'POST', headers, body: JSON.stringify({ session_id: id, cwd: '/doctor', hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command: 'echo doctor' } }) }).then((r) => r.json());
    let req = null;
    for (let i = 0; i < 40 && !req; i++) { await sleep(50); req = (await row())?.requests.find((r) => r.decidable); }
    if (!req) fail('a permission request was not held for the board', 'check the hub log');
    else {
      await api(`/api/requests/${req.id}`, { decision: 'deny', message: 'doctor' });
      const answer = await Promise.race([asked, sleep(3000).then(() => null)]);
      if (answer?.hookSpecificOutput?.decision?.behavior === 'deny') pass('a decision made on the board gets back to the agent');
      else fail('the decision did not come back', 'something between the hub and the hook closed the connection early (proxy?)');
    }

    // The command bridge (used by Codex, and by Claude Code at session start).
    const bridged = await new Promise((resolve) => {
      const child = spawn(process.execPath, [BIN, 'hook', 'claude', '--host', 'doctor'], { env, stdio: ['pipe', 'ignore', 'ignore'] });
      child.on('close', () => resolve(true));
      child.on('error', () => resolve(false));
      child.stdin.end(JSON.stringify({ session_id: id, cwd: '/doctor', hook_event_name: 'Stop', last_assistant_message: 'bridge ok' }));
    });
    await sleep(200);
    if (bridged && (await row())?.last_message === 'bridge ok') pass('the command bridge finds the hub');
    else fail('the command bridge could not reach the hub', 'it reads the hub address from ~/.session-board/endpoint.json; is SESSION_BOARD_HOME the same for the hub and the agents?');
  } finally {
    await api(`/api/sessions/${encodeURIComponent(key)}/archive`, {}).catch(() => {});
  }

  for (const r of await checkAgents(ctx)) print(r);
  for (const r of await checkCliVersions(ctx)) print(r);
  print(await checkTmux(ctx));
  print(await checkGitHub(ctx));
  // In a repository: try the real lookup for the current branch.
  if (env.SESSION_BOARD_GITHUB !== 'off') {
    const branch = await run('git', ['rev-parse', '--abbrev-ref', 'HEAD']);
    if (branch.ok && branch.out && branch.out !== 'HEAD') {
      const { createGitHub } = await import('./github.js');
      const pr = await createGitHub({ env }).findPr({ cwd: process.cwd(), branch: branch.out });
      if (pr === undefined) warn(`could not look up a PR for branch ${branch.out}`, 'not a GitHub repository, or GitHub did not answer');
      else pass(pr ? `PR lookup works: #${pr.number} is ${pr.state}` : `PR lookup works: no PR for branch ${branch.out}`);
    }
  }

  const push = checkPush(ctx);
  if (push.status !== 'ok') print(push);
  else if (!pushTest) print({ ...push, note: 'run doctor --push-test to send a test notification' });
  else {
    log(SECTIONS.push);
    section = 'push';
    const res = await testPush(env, { text: 'Test notification from session-board doctor' });
    if (res.ok) pass('test notification sent', 'check your phone');
    else fail(`the push service answered ${res.status}`, 'check the URL and that this machine can reach it');
  }
  for (const r of [checkStatusline()].flat()) print(r);

  log(failed ? `\n${failed} check(s) failed.` : '\nEverything that could be checked from here works.');
  return { failed };
}
