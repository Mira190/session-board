import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, win32 } from 'node:path';
import { homedir, tmpdir } from 'node:os';
import { claudeWindows } from './quota.js';
import { promisify, stripVTControlCharacters } from 'node:util';
import { reviewHooks } from './codexapp.js';
import { status } from './install.js';

export const agy = [join(homedir(), '.session-board', 'bin', process.platform === 'win32' ? 'agy.exe' : 'agy'),
  ...(process.env.LOCALAPPDATA ? [join(process.env.LOCALAPPDATA,'agy','bin','agy.exe')] : [])].find(p => existsSync(p)) || 'agy';
const providers = {
  codex: ['codex', ['login','status'], ['login']],
  claude: ['claude', ['auth','status','--json'], ['auth','login']],
  agy: [agy, ['login','--status'], ['login']],
  gh: ['gh', ['auth','status','--hostname','github.com'], ['auth','login','--web','--hostname','github.com','--git-protocol','https']],
};
const exec = promisify(execFile);
// On Windows the npm-installed `codex` and `claude` are .cmd shims, which only
// start through a shell. Every argument passed to them is fixed or checked
// first, so that is safe.
export const viaShell = (bin, platform = process.platform) => platform === 'win32' && (bin === 'codex' || bin === 'claude');

// For a call whose arguments carry someone's text (a reply), a shell is out of
// the question: cmd.exe would read characters in it as its own. So on Windows
// the agent is found the way cmd.exe would find it, without one: an .exe on
// PATH runs as it is, and an npm .cmd shim is read for the script it starts,
// which then runs with this Node. -> [command, leading args], or null when
// neither is there (the caller says so instead of guessing).
const SHIM_SCRIPT = /"%~?dp0%?\\([^"%]+?\.[cm]?js)"/i;
export function resolveBin(bin, { platform = process.platform, env = process.env, exists = existsSync, read = (f) => readFileSync(f, 'utf8'), node = process.execPath } = {}) {
  if (platform !== 'win32') return [bin, []];
  const path = env.PATH ?? env.Path ?? '';
  for (const dir of path.split(';').filter(Boolean)) {
    const exe = win32.join(dir, `${bin}.exe`);
    if (exists(exe)) return [exe, []];
    const cmd = win32.join(dir, `${bin}.cmd`);
    if (!exists(cmd)) continue;
    let text = '';
    try { text = read(cmd); } catch { continue; }
    const m = SHIM_SCRIPT.exec(text);
    if (!m) continue;
    const script = win32.join(dir, m[1]);
    if (exists(script)) return [node, [script]];
  }
  return null;
}
const opts = { timeout: 12000, windowsHide: true, maxBuffer: 128 * 1024 };
const reject = (message, status = 409) => { throw Object.assign(new Error(message), { status }); };

export function agentEnv(agent, env = process.env) {
  const child = { ...env };
  // Desktop's Core registration belongs to its parent, not an independent CLI.
  for (const key of Object.keys(child)) if (/^SESSION_BOARD_(?:.*TOKEN|WEBHOOK|NTFY)$/i.test(key) ||
    (agent==='codex' && key.toUpperCase()==='CODEX_WINDOWS_REGISTERED_CORE')) delete child[key];
  return child;
}

// Delivery agents read repository files and CI logs that others wrote, so they get only what a CLI
// needs to run and sign in to its own provider: never the GitHub, cloud or other tools' secrets that
// happen to be in the board's environment. SESSION_BOARD_AGENT_ENV names any extra variables to pass.
const SYSTEM = /^(?:PATH|PATHEXT|HOME|USER|USERNAME|LOGNAME|SHELL|TERM|COLORTERM|LANG|LANGUAGE|LC_\w+|TZ|TMPDIR|TEMP|TMP|XDG_\w+|SYSTEMROOT|SYSTEMDRIVE|WINDIR|COMSPEC|USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES(?:\(X86\))?|PROGRAMW6432|COMMONPROGRAMFILES(?:\(X86\))?|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE|OS|(?:HTTPS?|ALL|NO)_PROXY|NODE_EXTRA_CA_CERTS|SSL_CERT_(?:FILE|DIR))$/i;
const PROVIDER = {
  claude: /^(?:ANTHROPIC_\w+|CLAUDE_\w+|DISABLE_\w+|MCP_TIMEOUT|BASH_\w+_TIMEOUT_MS)$/i,
  codex: /^(?:OPENAI_\w+|CODEX_\w+|AZURE_OPENAI_\w+)$/i,
  agy: /^(?:GEMINI_\w+|GOOGLE_\w+|ANTIGRAVITY_\w+|AGY_\w+)$/i,
};
export function deliveryEnv(agent, env = process.env) {
  const extra = new Set(String(env.SESSION_BOARD_AGENT_ENV || '').split(',').map(k => k.trim().toUpperCase()).filter(Boolean));
  const has = k => Object.keys(env).some(key => key.toUpperCase() === k);
  // Claude on Bedrock or Vertex signs in with that cloud's credentials, so they go only when chosen.
  const cloud = agent !== 'claude' ? null : (has('CLAUDE_CODE_USE_BEDROCK') ? /^AWS_\w+$/i : has('CLAUDE_CODE_USE_VERTEX') ? /^(?:GOOGLE_\w+|GCLOUD_\w+|CLOUDSDK_\w+|CLOUD_ML_REGION)$/i : null);
  const child = {};
  for (const [key, value] of Object.entries(agentEnv(agent, env))) {
    if (/^SESSION_BOARD_/i.test(key)) continue;
    if (SYSTEM.test(key) || PROVIDER[agent]?.test(key) || cloud?.test(key) || extra.has(key.toUpperCase())) child[key] = value;
  }
  return child;
}

export function connections(host, { run = exec, login = execFile, review = reviewHooks, hookStatus = status, now = Date.now } = {}) {
  const attempts = new Map();
  let cached;
  function usage(account) {
    if (cached && cached.account===account && now()<cached.until) return cached.result;
    const entry = {account,until:now()+60000};
    cached = entry;
    // Through cmd.exe an empty argument vanishes; "" reaches claude as one.
    const shell = viaShell('claude');
    entry.result = run('claude',['-p','--restricted','--strict-mcp-config','--tools',shell ? '""' : '','--max-turns','1',
      '--no-session-persistence','--output-format','json','/usage'],{...opts,cwd:tmpdir(),env:agentEnv('claude'),shell})
      .then(({stdout})=>{
        const windows = claudeWindows(JSON.parse(stdout),now());
        for(const w of windows) if(w.resets_at) entry.until=Math.min(entry.until,w.resets_at);
        return windows;
      }).catch(()=>[]);
    return entry.result;
  }
  async function inspect(id, hooks = true) {
    const [bin, args] = providers[id];
    const row = { id };
    try {
      const { stdout } = await run(bin, args, { ...opts, shell: viaShell(bin) });
      const info = id==='claude' && JSON.parse(stdout);
      row.signedIn = id!=='claude' || info?.loggedIn === true;
      if (!hooks && row.signedIn && info.authMethod==='claude.ai') {
        row.windows = await usage(JSON.stringify([info.email,info.orgId,info.configDirectory]));
      }
    } catch (err) {
      if (err.code === 'ENOENT') return { id, missing: true };
      row.signedIn = err.code === 1 && !err.killed ? false : null;
    }
    if (hooks && (id === 'claude' || id === 'codex')) {
      const h = hookStatus(id);
      row.installed = h.installed && !h.missing.length;
      if (id === 'codex' && row.installed) row.review = await review(host).catch(() => null);
    }
    return row;
  }

  // Several runs often ask at once. Each check starts CLIs, so they share one that is
  // still running. Nothing is kept afterwards: a new login must show on the next check.
  const recent = new Map();
  const fresh = id => {
    if (recent.has(id)) return recent.get(id);
    const row = check(id).finally(() => recent.delete(id));
    recent.set(id, row);
    return row;
  };
  async function check(id) {
    const row = await inspect(id, false);
    if (id === 'agy' && row.signedIn) {
      // Accept only explicitly labelled remaining percentages, never guess the direction.
      const { stdout } = await run(agy, ['usage'], opts).catch(() => ({}));
      const values = [...stripVTControlCharacters(stdout || '').matchAll(/(?:remaining\s*:?\s*(\d{1,3})%|(\d{1,3})%\s*(?:left|remaining))/gi)]
        .map(m => Number(m[1] || m[2])).filter(n => n <= 100);
      if (values.length) row.remaining = Math.min(...values);
    }
    return row;
  }
  return {
    async availability(ids) {
      return (await Promise.all(ids.map(fresh))).map(row => ({ ...row }));
    },
    async action({ action, id, digest }) {
      if (action === 'list') return Promise.all(Object.keys(providers).map(id=>inspect(id)));
      if (typeof id !== 'string' || !Object.hasOwn(providers, id)) reject('Unknown provider', 400);
      if (action === 'trust' && id === 'codex' && typeof digest === 'string' && /^[a-f0-9]{64}$/.test(digest)) {
        try {
          const result = await review(host, digest);
          if (result.pending) reject('Trust still pending');
          return { ok: true };
        } catch { reject('Check Codex /hooks and review again'); }
      }
      if ((action === 'usage' || action === 'models') && id === 'agy') {
        try {
          const { stdout } = await run(agy, [action], opts);
          const usage = stripVTControlCharacters(stdout).split('\n')
            .filter(line => !/token|secret|@|authorization|api.key|https?:/i.test(line)).join('\n').trim().slice(0, 4000);
          if (usage) return { usage };
        } catch { /* no quota evidence */ }
        reject('Antigravity data unavailable. Check agy login --status.');
      }
      const state = () => {
        const item = attempts.get(id);
        return { pending: !!item?.child, failed: !!item?.failed, code: item?.code };
      };
      if (action === 'poll') return state();
      if (action !== 'login') reject('Invalid connection action', 400);
      if (state().pending) return state();
      if (id==='claude') cached = null;
      const [bin,, args] = providers[id];
      const item = {};
      attempts.set(id, item);
      item.child = login(bin, args, { ...opts, timeout: 300000, shell: viaShell(bin) }, err => {
        item.child = null;
        item.failed = !!err;
        delete item.code;
      });
      item.child.stdin?.end();
      if (id === 'gh') {
        let tail = '';
        item.child.stderr.on('data', chunk => {
          tail = (tail + chunk).slice(-500);
          item.code ||= tail.match(/\b[A-Z0-9]{4}-[A-Z0-9]{4}\b/)?.[0];
        });
      }
      return state();
    },
    close() { for (const item of attempts.values()) item.child?.kill(); },
  };
}
