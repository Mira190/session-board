// Learning from use. The board watches what the human decides and, when a
// pattern is clear, proposes a change: a standing rule, a project to mute, a
// command to put on the agent's own deny list. It never applies one by
// itself. Every proposal says what it was learned from, takes one click to
// accept, and can be dismissed for good (or undone like any rule).
//
// Pure: (events, context) -> { suggestions, insights }, so it is tested on
// recorded sequences and recomputed from the event log at any time.
import { summarizeToolInput, isRisky } from './reduce.js';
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
        const detail = summarizeToolInput(d.tool, d.input);
        const same = list(k).find((r) => r.tool === d.tool && r.detail === detail);
        if (same) same.id ??= d.request_id ?? null;
        else list(k).push({ id: d.request_id ?? null, agent: ev.agent, kind, tool: d.tool, detail, ts: ev.ts });
        break;
      }
      case 'tool.started':
        // A question without a permission prompt is asked by starting the tool.
        if (QUESTION_TOOLS.has(d.tool) && !list(k).some((r) => r.tool === d.tool)) {
          list(k).push({ id: null, agent: ev.agent, kind: 'question', tool: d.tool, detail: summarizeToolInput(d.tool, d.input), ts: ev.ts });
        }
        break;
      case 'request.resolved': {
        if (d.all) { open.set(k, []); break; }
        const i = d.id ? list(k).findIndex((r) => r.id === d.id) : -1;
        if (i < 0) break;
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
        const i = list(k).findIndex((r) => r.tool === d.tool);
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
    const p = proposeRule(g, rules);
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

// --- normal silence -------------------------------------------------------
// "No activity for 10 minutes" is a false alarm in a project whose test suite
// runs for twenty. So the board learns, per project, how long silences
// normally last: how long each command usually runs, and the longest gaps
// between events in turns that carried on normally afterwards. A session is
// flagged as quiet only once it is silent for longer than that. The fixed
// threshold stays the floor: learning only ever removes alarms, never adds.
export const QUIET_TYPES = [
  'prompt.submitted', 'tool.started', 'tool.finished', 'subagent.started', 'subagent.stopped', 'heartbeat',
  'permission.requested', 'question.asked', 'request.resolved', 'permission.denied',
  'turn.completed', 'turn.failed', 'turn.interrupted', 'session.ended', 'session.lost', 'human.stop_requested',
];
const MIN_COMMAND_RUNS = 3;
const MIN_GAPS = 5;
const LONG_GAP_MS = 60_000; // shorter pauses say nothing about long ones
const SLACK = 1.5; // how far past the usual worst case before calling it quiet

const p90 = (xs) => {
  const v = [...xs].sort((a, b) => a - b);
  return v[Math.max(0, Math.ceil(v.length * 0.9) - 1)];
};
// What the board calls a command when learning how long it takes: its kind,
// plus the script name for runners, so "npm run lint" and "npm run e2e" are
// learned apart. Other tools (a subagent, a web fetch) by their name.
const RUNNERS = new Set(['run', 'run-script', 'exec', 'x', 'dlx']);
export function commandLabel(tool, detail) {
  if (!SHELL.has(tool) || typeof detail !== 'string') return tool || null;
  const stem = stemOf(detail);
  if (!stem) return detail.trim().split(/\s+/).slice(0, 3).join(' ').slice(0, 80);
  const w = detail.trim().split(/\s+/);
  return RUNNERS.has(w[1]) && w[2] && !w[2].startsWith('-') ? `${stem} ${w[2]}` : stem;
}

export function quietNorms(events, { projectOf = () => null, floor = 10 * 60_000, cap = 90 * 60_000 } = {}) {
  const state = new Map(); // session key -> { working, last, tool: { name, label, start, asked } }
  const runs = new Map(); // project \n label -> [ms]
  const gaps = new Map(); // project -> [ms]
  const push = (m, k, v) => (m.get(k) || m.set(k, []).get(k)).push(v);
  // A silence that ended in these was not normal: it was stuck, lost, or given up on.
  const BAD_END = new Set(['session.lost', 'turn.interrupted', 'human.stop_requested', 'turn.failed']);
  const WAITING = new Set(['permission.requested', 'question.asked']);
  const IDLE = new Set(['turn.completed', 'turn.failed', 'turn.interrupted', 'session.ended', 'session.lost']);
  for (const ev of events) {
    const k = `${ev.agent}:${ev.session_id}`;
    const d = ev.data || {};
    const st = state.get(k) || state.set(k, { working: false, last: 0, tool: null }).get(k);
    const project = projectOf(k);
    if (st.working && st.last && project && !BAD_END.has(ev.type)) {
      const gap = ev.ts - st.last;
      if (gap >= LONG_GAP_MS) push(gaps, project, gap);
    }
    if (ev.type === 'tool.started' && !QUESTION_TOOLS.has(d.tool)) {
      st.tool = { name: d.tool, label: commandLabel(d.tool, summarizeToolInput(d.tool, d.input)), start: ev.ts, asked: false };
    } else if (WAITING.has(ev.type) && st.tool) {
      st.tool.asked = true; // its run time includes the human's, so it says nothing about the command
    } else if (ev.type === 'tool.finished' && st.tool?.name === d.tool) {
      if (!st.tool.asked && project && st.tool.label) push(runs, `${project}\n${st.tool.label}`, ev.ts - st.tool.start);
      st.tool = null;
    }
    if (IDLE.has(ev.type)) { st.working = false; st.tool = null; }
    else if (WAITING.has(ev.type) || (ev.type === 'tool.started' && QUESTION_TOOLS.has(d.tool))) st.working = false;
    else st.working = true;
    st.last = ev.ts;
  }
  const allow = (xs) => Math.min(cap, Math.max(floor, Math.round(p90(xs) * SLACK)));
  const commands = new Map();
  for (const [key, xs] of runs) {
    if (xs.length < MIN_COMMAND_RUNS) continue;
    const [project, label] = key.split('\n');
    commands.set(key, { project, label, samples: xs.length, usual_ms: p90(xs), allow_ms: allow(xs) });
  }
  const projects = new Map();
  for (const [project, xs] of gaps) {
    if (xs.length < MIN_GAPS) continue;
    projects.set(project, { project, samples: xs.length, usual_ms: p90(xs), allow_ms: allow(xs) });
  }
  return { commands, projects, floor };
}

// How long this session may stay silent before it counts as quiet, and why.
export function quietAllowance(s, norms, project) {
  const floor = norms?.floor ?? 10 * 60_000;
  if (!norms || !project) return { ms: floor, basis: 'default' };
  const label = s.tool_running && s.current_tool ? commandLabel(s.current_tool.tool, s.current_tool.detail) : null;
  const cmd = label && norms.commands.get(`${project}\n${label}`);
  if (cmd) return { ms: cmd.allow_ms, basis: 'command', label, usual_ms: cmd.usual_ms, samples: cmd.samples };
  const p = norms.projects.get(project);
  if (p) return { ms: p.allow_ms, basis: 'project', usual_ms: p.usual_ms, samples: p.samples };
  return { ms: floor, basis: 'default' };
}
