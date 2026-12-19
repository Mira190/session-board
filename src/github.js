// Pull-request status for a session's branch.
//
// Two ways to ask, tried in order:
//   1. the `gh` CLI, when it is installed and logged in: it already has the
//      user's access (private repos, enterprise hosts) and we handle no token;
//   2. the REST API, with GITHUB_TOKEN / GH_TOKEN if set (public repos work
//      without one, at GitHub's low anonymous rate limit).
// Both return the same normalized shape, or null when there is no PR.
import { execFile } from 'node:child_process';

const sh = (cmd, args, cwd) =>
  new Promise((resolve) =>
    execFile(cmd, args, { cwd, timeout: 15_000, maxBuffer: 8 << 20 }, (err, out) => resolve(err ? null : out)),
  );

// "owner/repo" from a GitHub remote URL (https, ssh, or scp-style), else null.
export function parseRemote(url) {
  const m = String(url || '').trim().match(/github\.com[:/]+([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i);
  return m ? { owner: m[1], repo: m[2] } : null;
}

// A cancelled job needs a rerun, not a code change. Require positive evidence.
export function rollup(items) {
  if (!items?.length) return null;
  let pending = false, blocked = false, passed = false;
  for (const c of items) {
    const status = String(c.status || c.state || '').toLowerCase();
    const conclusion = String(c.conclusion || '').toLowerCase();
    const state=conclusion || status;
    if (conclusion && status && status!=='completed') pending=true;
    else if (['failure','error'].includes(state)) return 'failing';
    else if (['timed_out','cancelled','action_required','startup_failure','stale'].includes(state)) blocked=true;
    else if (state==='success') passed=true;
    else if (!['neutral','skipped'].includes(state)) pending=true;
  }
  return pending ? 'pending' : blocked || !passed ? 'blocked' : 'passing';
}

// Prefer the PR that is still open; otherwise the most recently updated one.
const pick = (prs) =>
  prs.sort((a, b) => Number(b.state === 'open') - Number(a.state === 'open') || b.updated - a.updated)[0] || null;

const fromGh = (p) => ({
  number: p.number,
  url: p.url,
  title: p.title,
  state: p.state === 'MERGED' ? 'merged' : p.state === 'OPEN' ? 'open' : 'closed',
  draft: !!p.isDraft,
  head_sha: p.headRefOid || null,
  base: p.baseRefName || null,
  checks: rollup(p.statusCheckRollup),
  review: p.reviewDecision ? String(p.reviewDecision).toLowerCase() : null,
  updated: Date.parse(p.updatedAt) || 0,
});

const fromRest = (p) => ({
  number: p.number,
  url: p.html_url,
  title: p.title,
  state: p.merged_at ? 'merged' : p.state === 'open' ? 'open' : 'closed',
  draft: !!p.draft,
  head_sha: p.head?.sha || null,
  base: p.base?.ref || null,
  checks: null,
  review: null,
  updated: Date.parse(p.updated_at) || 0,
});

export function createGitHub({
  env = process.env,
  exec = sh,
  fetcher = fetch,
  api = env.GITHUB_API_URL || 'https://api.github.com',
} = {}) {
  let ghOk = null; // null = not checked yet
  let ghCheckedAt = 0;
  async function haveGh() {
    if (ghOk !== null && Date.now() - ghCheckedAt < 10 * 60_000) return ghOk;
    ghCheckedAt = Date.now();
    ghOk = (await exec('gh', ['auth', 'status'])) != null;
    return ghOk;
  }

  // With many sessions in one repository, asking per branch means one request
  // per session per poll. Instead the repository's recent PRs are listed once
  // and shared for a short while; only a branch missing from that list (an old
  // PR, beyond the first page) is looked up on its own.
  const LIST_TTL = 45_000;
  const lists = new Map(); // repo key -> { at, promise of Map(branch -> pr[]) }
  function shared(key, load) {
    const hit = lists.get(key);
    if (hit && Date.now() - hit.at < LIST_TTL) return hit.promise;
    const promise = load().catch(() => null);
    lists.delete(key);
    lists.set(key, { at: Date.now(), promise });
    // One entry per repository or worktree ever seen: keep the recent ones.
    while (lists.size > 200) lists.delete(lists.keys().next().value);
    return promise;
  }
  // A branch with no PR is asked about on every turn end. The answer "none"
  // is kept as long as a list is, so a busy session does not ask each time.
  const none = new Map(); // repo|branch -> when "no PR" was heard
  const knownNone = (key) => { const at = none.get(key); return at != null && Date.now() - at < LIST_TTL; };
  const noteNone = (key, prs) => {
    if (prs.length) { none.delete(key); return; }
    none.set(key, Date.now());
    while (none.size > 1000) none.delete(none.keys().next().value);
  };
  // Rate limited (403/429): no REST calls until GitHub says to try again.
  let coolUntil = 0;
  const byBranch = (prs, branchOf) => {
    const map = new Map();
    for (const p of prs) (map.get(branchOf(p)) || map.set(branchOf(p), []).get(branchOf(p))).push(p);
    return map;
  };
  const GH_FIELDS = 'number,state,url,title,isDraft,headRefName,headRefOid,baseRefName,updatedAt,reviewDecision,statusCheckRollup';

  async function viaGh(cwd, branch) {
    const all = await shared(`gh:${cwd}`, async () => {
      const out = await exec('gh', ['pr', 'list', '--state', 'all', '--limit', '100', '--json', GH_FIELDS], cwd);
      if (out == null) throw new Error('gh failed');
      return byBranch(JSON.parse(out), (p) => p.headRefName);
    });
    if (all == null) return undefined; // gh failed: let the caller try REST
    if (all.has(branch)) return pick(all.get(branch).map(fromGh));
    if (knownNone(`gh:${cwd}|${branch}`)) return null;
    const out = await exec('gh', ['pr', 'list', '--head', branch, '--state', 'all', '--limit', '5', '--json', GH_FIELDS], cwd);
    if (out == null) return undefined;
    const prs = JSON.parse(out);
    noteNone(`gh:${cwd}|${branch}`, prs);
    return pick(prs.map(fromGh));
  }

  async function rest(path) {
    const token = env.GITHUB_TOKEN || env.GH_TOKEN;
    const res = await fetcher(api + path, {
      headers: {
        accept: 'application/vnd.github+json',
        'user-agent': 'session-board',
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      signal: AbortSignal.timeout(15_000),
    });
    if (res.status === 403 || res.status === 429) {
      const after = Number(res.headers?.get?.('retry-after'));
      const reset = Number(res.headers?.get?.('x-ratelimit-reset'));
      coolUntil = Date.now() + (after > 0 ? after * 1000 : reset > 0 ? Math.max(0, reset * 1000 - Date.now()) : 5 * 60_000);
    }
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    return res.json();
  }

  async function viaRest({ owner, repo }, branch) {
    const all = await shared(`rest:${owner}/${repo}`, async () =>
      byBranch(await rest(`/repos/${owner}/${repo}/pulls?state=all&per_page=100&sort=updated&direction=desc`),
        (p) => (p.head?.repo?.owner?.login === owner || !p.head?.repo ? p.head?.ref : null)));
    let found = all?.get(branch);
    if (!found) {
      if (knownNone(`rest:${owner}/${repo}|${branch}`)) return null;
      const q = new URLSearchParams({ head: `${owner}:${branch}`, state: 'all', per_page: '5', sort: 'updated', direction: 'desc' });
      found = await rest(`/repos/${owner}/${repo}/pulls?${q}`);
      noteNone(`rest:${owner}/${repo}|${branch}`, found);
    }
    const pr = pick(found.map(fromRest));
    if (pr?.state === 'open' && pr.head_sha) {
      const runs = await rest(`/repos/${owner}/${repo}/commits/${pr.head_sha}/check-runs?per_page=100`).catch(() => null);
      pr.checks = rollup(runs?.check_runs);
      if (pr.checks === 'passing' && runs.total_count > runs.check_runs.length) pr.checks = 'pending';
    }
    return pr;
  }

  // -> normalized PR, null (no PR for this branch), or undefined (could not ask).
  async function findPr({ cwd, slug, branch }) {
    if (env.SESSION_BOARD_GITHUB === 'off' || !branch || branch === 'HEAD') return undefined;
    try {
      if (cwd && (await haveGh())) {
        const pr = await viaGh(cwd, branch);
        if (pr !== undefined) return pr;
      }
      const target = slug || (cwd ? parseRemote(await exec('git', ['-C', cwd, 'remote', 'get-url', 'origin'])) : null);
      if (!target || Date.now() < coolUntil) return undefined;
      return await viaRest(target, branch);
    } catch {
      return undefined;
    }
  }

  return { findPr };
}
