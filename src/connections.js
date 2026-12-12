import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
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
const opts = { timeout: 12000, windowsHide: true, maxBuffer: 128 * 1024 };
const reject = (message, status = 409) => { throw Object.assign(new Error(message), { status }); };

export function agentEnv(agent, env = process.env) {
  const child = { ...env };
  // Desktop's Core registration belongs to its parent, not an independent CLI.
  for (const key of Object.keys(child)) if (/^SESSION_BOARD_(?:.*TOKEN|WEBHOOK|NTFY)$/i.test(key) ||
    (agent==='codex' && key.toUpperCase()==='CODEX_WINDOWS_REGISTERED_CORE')) delete child[key];
  return child;
}

export function connections(host, { run = exec, login = execFile, review = reviewHooks, hookStatus = status, now = Date.now } = {}) {
  const attempts = new Map();
  let cached;
  function usage(account) {
    if (cached && cached.account===account && now()<cached.until) return cached.result;
    const entry = {account,until:now()+60000};
    cached = entry;
    entry.result = run('claude',['-p','--restricted','--strict-mcp-config','--tools','','--max-turns','1',
      '--no-session-persistence','--output-format','json','/usage'],{...opts,cwd:tmpdir(),env:agentEnv('claude')})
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
      const { stdout } = await run(bin, args, opts);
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
      item.child = login(bin, args, { ...opts, timeout: 300000 }, err => {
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
