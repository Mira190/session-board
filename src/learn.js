// Learning from use. The board watches what the human decides and, when a
// pattern is clear, proposes a change: a standing rule, a project to mute, a
// command to put on the agent's own deny list. It never applies one by
// itself. Every proposal says what it was learned from, takes one click to
// accept, and can be dismissed for good (or undone like any rule).
//
// Pure: (events, context) -> { suggestions, insights }, so it is tested on
// recorded sequences and recomputed from the event log at any time.
import { summarizeToolInput, isRisky, finishedRequest } from './reduce.js';
import { stemOf, ruleProblem, ruleMatches } from './rules.js';

export const WINDOW_MS = 30 * 24 * 60 * 60 * 1000; // what counts as "how you work now"
const RECENT_MS = 14 * 24 * 60 * 60 * 1000; // a pattern must still be happening
const INSIGHT_MS = 7 * 24 * 60 * 60 * 1000;
export const MIN_ALLOWS = 4; // this many approvals, none refused, before proposing a rule
const MIN_SESSIONS = 2; // ...across more than one session, so it is a habit, not one task's loop
const MIN_DENIES = 3;
const MIN_SNOOZES = 3;

const QUESTION_TOOLS = new Set(['AskUserQuestion', 'request_user_input']);
// Tools whose detail is a shell command, where "a kind of command" makes sense.
const SHELL = new Set(['Bash', 'shell', 'exec_command', 'local_shell', 'unified_exec']);
// Events the learner reads; the hub selects only these from the log.
export const LEARN_TYPES = [
  'permission.requested', 'permission.denied', 'request.resolved', 'tool.started', 'tool.finished',
  'turn.completed', 'turn.failed', 'turn.interrupted', 'session.ended', 'session.lost',
  'human.acknowledged', 'human.snoozed',
];

// How the hub reads them: a tool start matters only for a question tool, and
// a tool finish only by its name.
export const LEARN_READ = { only: { 'tool.started': [...QUESTION_TOOLS] }, slim: ['tool.finished'] };

const median = (xs) => {
  if (!xs.length) return null;
  const v = [...xs].sort((a, b) => a - b);
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : Math.round((v[m - 1] + v[m]) / 2);
};

// Replay the log into one record per request the human (or a rule) settled:
// { key, agent, kind, tool, detail, decision: allow|deny|answer, via: board|terminal|rule, wait_ms, ts }
export function decisions(events) {
  const open = new Map(); // session key -> [{ id, kind, tool, detail, ts }]
  const out = [];
  const reviews = []; // ms from "agent says done" to "human accepted"
  const done = new Map(); // key -> ts of the last finished turn not yet accepted
  const snoozes = []; // { key, ts }
  const list = (k) => open.get(k) || open.set(k, []).get(k);
  const settle = (k, i, decision, via, ts) => {
    const [r] = list(k).splice(i, 1);
    out.push({ key: k, agent: r.agent, kind: r.kind, tool: r.tool, detail: r.detail, decision, via, wait_ms: Math.max(0, ts - r.ts), ts });
  };
  for (const ev of events) {
    const k = `${ev.agent}:${ev.session_id}`;
    const d = ev.data || {};
    switch (ev.type) {
      case 'permission.requested': {
        if (!d.tool) break; // a bare "needs permission" notice repeats a request already counted
        const kind = QUESTION_TOOLS.has(d.tool) ? 'question' : 'permission';
        const detail = summarizeToolInput(d.tool, d.input, Infinity);
        const same = list(k).find((r) => r.tool === d.tool && r.detail === detail
          && !(d.request_id && r.id && r.id !== d.request_id) && !(d.use && r.use && r.use !== d.use));
        if (same) { same.id ??= d.request_id ?? null; same.use ??= d.use ?? null; }
        else list(k).push({ id: d.request_id ?? null, use: d.use ?? null, agent: ev.agent, kind, tool: d.tool, detail, ts: ev.ts });
        break;
      }
      case 'tool.started':
        // A question without a permission prompt is asked by starting the tool.
        if (QUESTION_TOOLS.has(d.tool) && !list(k).some((r) => r.tool === d.tool)) {
          list(k).push({ id: null, use: d.use ?? null, agent: ev.agent, kind: 'question', tool: d.tool, detail: summarizeToolInput(d.tool, d.input), ts: ev.ts });
        }
        break;
      case 'request.resolved': {
        if (d.all) { open.set(k, []); break; }
        const i = d.id ? list(k).findIndex((r) => r.id === d.id) : -1;
        if (i < 0) break;
        // Declined because the human stopped the whole session: not a verdict on
        // this command, so it must not count toward a deny rule.
        if (d.by === 'stop') { list(k).splice(i, 1); break; }
        const via = d.by === 'human' ? 'board' : 'rule';
        settle(k, i, d.decision === 'deny' ? 'deny' : d.decision === 'answer' ? 'answer' : 'allow', via, ev.ts);
        break;
      }
      case 'permission.denied': {
        const i = list(k).findIndex((r) => r.kind === 'permission' && (!d.tool || r.tool === d.tool));
        if (i >= 0) settle(k, i, 'deny', 'terminal', ev.ts);
        break;
      }
      case 'tool.finished': {
        // The tool ran, so whatever asked about it was answered in the terminal.
        // Only the call it was about: a parallel call of the same tool says
        // nothing about this request.
        // With neither the call's id nor its input there is no telling which request it was.
        if (!d.use && d.input === undefined) break;
        const i = finishedRequest(list(k), d, (r) => summarizeToolInput(d.tool, d.input, r.kind === 'permission' ? Infinity : undefined));
        if (i >= 0) settle(k, i, list(k)[i].kind === 'question' ? 'answer' : 'allow', 'terminal', ev.ts);
        break;
      }
      case 'turn.completed':
        open.set(k, []);
        done.set(k, ev.ts);
        break;
      case 'turn.failed': case 'turn.interrupted': case 'session.ended': case 'session.lost':
        open.set(k, []); // unanswered: nothing was decided
        break;
      case 'human.acknowledged':
        if (done.has(k)) { reviews.push({ ms: ev.ts - done.get(k), ts: ev.ts }); done.delete(k); }
        break;
      case 'human.snoozed':
        snoozes.push({ key: k, ts: ev.ts });
        break;
      default:
    }
  }
  return { records: out, reviews, snoozes };
}

// Command-line tools whose second word is only a family of commands
// ("aws s3", "gh pr", "kubectl get"): a kind of command needs a third word.
const MULTI_LEVEL = new Set([
  'aws', 'az', 'gcloud', 'gsutil', 'gh', 'glab', 'kubectl', 'oc', 'helm', 'docker', 'podman', 'terraform', 'tofu',
  'pulumi', 'firebase', 'heroku', 'flyctl', 'fly', 'vercel', 'doctl', 'wrangler', 'supabase', 'stripe',
]);
// The longest run of leading words every approved variant shares, or null
// when that is less than a kind of command.
export function narrowStem(variants) {
  if (variants.length < 2) return null;
  const split = variants.map((v) => v.trim().split(/\s+/));
  let n = 0;
  while (split.every((w) => w[n] !== undefined && w[n] === split[0][n])) n += 1;
  if (split[0][n - 1] === '--') n -= 1; // "npm test -- a", "npm test -- b": a kind of "npm test"
  if (n < (MULTI_LEVEL.has(split[0][0]) ? 3 : 2)) return null;
  const stem = split[0].slice(0, n).join(' ');
  return variants.every((v) => v === stem || v.startsWith(`${stem} `)) && !ruleProblem({ tool: 'Bash', detail: stem, mode: 'prefix' }) ? stem : null;
}

// The rule we would propose for a group of approvals, or null.
function proposeRule(group, rules) {
  const { tool, stem, items } = group;
  const allows = items.filter((r) => r.decision === 'allow');
  if (items.some((r) => r.decision === 'deny')) return null;
  const sessions = new Set(allows.map((r) => r.key)).size;
  if (allows.length < MIN_ALLOWS || sessions < MIN_SESSIONS) return null;
  const details = [...new Set(allows.map((r) => r.detail))];
  const rule = stem ? { tool, detail: stem, mode: 'prefix' } : { tool, detail: details[0], mode: 'exact' };
  if (ruleProblem(rule)) return null;
  // Already covered: everything it would allow is allowed today.
  if (details.every((x) => rules.some((r) => ruleMatches(r, tool, x)))) return null;
  return {
    id: `rule:${rule.mode}:${tool}:${rule.detail}`,
    kind: 'rule',
    rule,
    evidence: {
      allows: allows.length, sessions, denies: 0,
      median_wait_ms: median(allows.filter((r) => r.via !== 'rule').map((r) => r.wait_ms)),
      examples: details.slice(0, 3),
      last_ts: Math.max(...allows.map((r) => r.ts)),
    },
  };
}

// Claude Code's own permission syntax for a deny list entry.
const claudeDeny = (tool, detail, prefix) => (prefix ? `${tool}(${detail}:*)` : `${tool}(${detail})`);

export function learn(events, { now = Date.now(), rules = [], dismissed = new Set(), projectOf = () => null, mutedProjects = new Set() } = {}) {
  const { records, reviews, snoozes } = decisions(events);
  const recent = records.filter((r) => now - r.ts < WINDOW_MS);
  const human = recent.filter((r) => r.via !== 'rule' && r.kind === 'permission' && r.tool && typeof r.detail === 'string');
  const suggestions = [];

  // 1. Approvals you keep giving: offer a standing rule. A kind of command
  //    ("npm test …") when several variants were approved, else the exact one.
  const byStem = new Map();
  const byExact = new Map();
  for (const r of human) {
    const stem = SHELL.has(r.tool) ? stemOf(r.detail) : null;
    if (stem) (byStem.get(`${r.tool}\n${stem}`) || byStem.set(`${r.tool}\n${stem}`, { tool: r.tool, stem, items: [] }).get(`${r.tool}\n${stem}`)).items.push(r);
    (byExact.get(`${r.tool}\n${r.detail}`) || byExact.set(`${r.tool}\n${r.detail}`, { tool: r.tool, stem: null, items: [] }).get(`${r.tool}\n${r.detail}`)).items.push(r);
  }
  const proposed = [];
  for (const g of byStem.values()) {
    if (new Set(g.items.map((r) => r.detail)).size < 2) continue; // one variant only: the exact rule says it better
    // The narrowest kind of command that covers what was approved: approving
    // "aws s3 ls" twice is not approving "aws s3 rm".
    const stem = narrowStem([...new Set(g.items.filter((r) => r.decision === 'allow').map((r) => r.detail))]);
    if (!stem) continue;
    const p = proposeRule({ ...g, stem }, rules);
    if (p) proposed.push(p);
  }
  for (const g of byExact.values()) {
    const p = proposeRule(g, rules);
    // Not when a kind-of-command proposal already covers it.
    if (p && !proposed.some((q) => q.rule.mode === 'prefix' && ruleMatches(q.rule, g.tool, p.rule.detail))) proposed.push(p);
  }
  for (const p of proposed) if (now - p.evidence.last_ts < RECENT_MS) suggestions.push(p);

  // 2. Requests you always refuse: they keep costing you a decision. Claude
  //    Code can be told up front, in its own settings, so it stops asking.
  const denied = new Map();
  for (const r of human) {
    const stem = SHELL.has(r.tool) && !isRisky(r.detail) ? stemOf(r.detail) : null;
    const k = `${r.tool}\n${stem || r.detail}`;
    (denied.get(k) || denied.set(k, { tool: r.tool, detail: stem || r.detail, prefix: !!stem, items: [] }).get(k)).items.push(r);
  }
  for (const g of denied.values()) {
    const denies = g.items.filter((r) => r.decision === 'deny');
    if (denies.length < MIN_DENIES || g.items.some((r) => r.decision === 'allow')) continue;
    if (!denies.every((r) => r.agent === 'claude')) continue; // the snippet is Claude Code's syntax
    const entry = claudeDeny(g.tool, g.detail, g.prefix);
    suggestions.push({
      id: `deny:${entry}`,
      kind: 'deny',
      tool: g.tool,
      detail: g.detail,
      snippet: JSON.stringify({ permissions: { deny: [entry] } }, null, 2),
      evidence: { denies: denies.length, sessions: new Set(denies.map((r) => r.key)).size, examples: [...new Set(denies.map((r) => r.detail))].slice(0, 3), last_ts: Math.max(...denies.map((r) => r.ts)) },
    });
  }

  // 3. A project you keep putting off: offer to stop it interrupting you.
  const putOff = new Map();
  for (const z of snoozes) {
    if (now - z.ts > INSIGHT_MS) continue;
    const p = projectOf(z.key);
    if (p && !mutedProjects.has(p)) putOff.set(p, [...(putOff.get(p) || []), z]);
  }
  for (const [project, zs] of putOff) {
    if (zs.length < MIN_SNOOZES) continue;
    suggestions.push({ id: `mute:${project}`, kind: 'mute', project, evidence: { snoozes: zs.length, sessions: new Set(zs.map((z) => z.key)).size, last_ts: Math.max(...zs.map((z) => z.ts)) } });
  }

  // 4. What the last week looked like: measured, not guessed.
  const week = records.filter((r) => now - r.ts < INSIGHT_MS);
  const byHuman = week.filter((r) => r.via !== 'rule');
  const insights = {
    days: 7,
    decided_on_board: week.filter((r) => r.via === 'board').length,
    decided_in_terminal: week.filter((r) => r.via === 'terminal').length,
    decided_by_rules: week.filter((r) => r.via === 'rule').length, // clicks the rules saved
    denied: byHuman.filter((r) => r.decision === 'deny').length,
    median_permission_ms: median(byHuman.filter((r) => r.kind === 'permission').map((r) => r.wait_ms)),
    median_question_ms: median(byHuman.filter((r) => r.kind === 'question').map((r) => r.wait_ms)),
    // Time agents spent stopped, waiting on a person.
    agent_wait_ms: byHuman.reduce((n, r) => n + r.wait_ms, 0),
    median_review_ms: median(reviews.filter((x) => now - x.ts < INSIGHT_MS).map((x) => x.ms)),
    top_asks: [...byHuman.filter((r) => r.kind === 'permission').reduce((m, r) => {
      const label = `${r.tool}: ${(SHELL.has(r.tool) && stemOf(r.detail)) || r.detail}`;
      return m.set(label, (m.get(label) || 0) + 1);
    }, new Map())].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([label, count]) => ({ label, count })),
  };

  const live = suggestions.filter((s) => !dismissed.has(s.id));
  // Most useful first: what would save the most clicks.
  const weight = (s) => (s.kind === 'rule' ? s.evidence.allows : s.kind === 'deny' ? s.evidence.denies : s.evidence.snoozes);
  live.sort((a, b) => weight(b) - weight(a));
  return { suggestions: live, insights };
}
