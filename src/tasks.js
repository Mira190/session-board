// The human thinks in tasks; the agents run sessions. Several sessions are one
// task when they are, on the evidence, attempts at the same thing:
//   - the same opening instruction in the same repository (a retry, or the
//     same job given to Claude and to Codex), or
//   - work on the same feature branch of the same repository, one after the
//     other (picking the work back up in a new session).
// Two sessions that were active on one branch at the same time are parallel
// workers, not attempts at one thing, so a shared branch does not join those,
// with one exception: one session writes the change and another only reads it
// (author and reviewer). The roles come from what each did, never from what it
// was told alone:
//   - author: it edited files, or ran the command that opens a pull request;
//   - reviewer: it edited nothing on that branch, and it ran checks, or
//     finished a turn, or (the weakest sign) was asked to review.
// A session that edited nothing and was asked about "PR #12" in so many words
// is the reviewer of whoever wrote the branch behind PR #12 in that repository.
// The human can also join two sessions by hand, or pull one out on its own.
const DEFAULT_BRANCHES = new Set(['main', 'master', 'trunk', 'develop', 'dev', 'HEAD']);
const MIN_PROMPT = 12; // "fix it" and "continue" say nothing about the task

// Words that ask for a review. Only a hint: they never outweigh edits.
const REVIEW_WORDS = /\b(review|reviewer|code review|audit|critique|look over|check (?:the|this|my) (?:pr|diff|changes|branch))\b|评审|审查|审阅|审核/i;
const PR_REF = /\b(?:PR|pull request|merge request)\s*#?\s*(\d+)\b|\/pull\/(\d+)\b/i;
const promptOf = (s) => String(s.first_prompt || s.title || s.last_prompt || '');
const wrote = (s) => (s.files?.length || 0) > 0 || (s.last_edit_ts || 0) > 0 || !!s.opened_pr;
// Why a session counts as the author or the reviewer (null: it is neither).
const authorWhy = (s) => (s.opened_pr ? 'opened_pr' : wrote(s) ? 'edited' : null);
const reviewerWhy = (s) => {
  if (wrote(s)) return null;
  if (s.checks?.length) return 'checks';
  if (s.hooked && s.turns > 0 && s.phase !== 'working') return 'read';
  return REVIEW_WORDS.test(promptOf(s)) ? 'asked' : null;
};
const prRef = (s) => { const m = PR_REF.exec(promptOf(s)); return m ? Number(m[1] || m[2]) : null; };

const norm = (t) => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim();
// When a session was doing its work: from its first sign of life to its last.
const span = (s) => [s.created_ts || 0, s.last_work_ts || s.last_event_ts || s.created_ts || 0];
const overlapped = (a, b) => span(a)[0] < span(b)[1] && span(b)[0] < span(a)[1];

// sessions -> Map(session key -> { id, size, members: [keys, oldest first],
//   why: ['prompt' | 'branch' | 'review' | 'manual' | 'parent'],
//   roles: { key: { role: 'author' | 'reviewer', why } } for sessions paired as author and reviewer, else null })
export function groupTasks(sessions) {
  const parent = new Map(sessions.map((s) => [s.key, s.key]));
  const why = new Map();
  const roles = new Map();
  const find = (k) => {
    while (parent.get(k) !== k) {
      parent.set(k, parent.get(parent.get(k)));
      k = parent.get(k);
    }
    return k;
  };
  // Pulled out of its task by hand: nothing joins it back, from either side
  // (another session naming it as its task, or sharing its branch or prompt).
  const solo = new Set(sessions.filter((s) => s.task_manual === 'solo').map((s) => s.key));
  const union = (a, b, reason) => {
    if (solo.has(a) || solo.has(b)) return;
    parent.set(find(a), find(b));
    for (const k of [a, b]) (why.get(k) || why.set(k, new Set()).get(k)).add(reason);
  };

  // One wrote, the other only read: join them and say who is who.
  const pair = (a, b, reason = null) => {
    // Asked about the pull request by number is evidence enough for one that edited nothing.
    const reads = (x) => (reason ? !wrote(x) : reviewerWhy(x));
    const [author, reviewer] = authorWhy(a) && reads(b) ? [a, b] : authorWhy(b) && reads(a) ? [b, a] : [];
    if (!author || solo.has(author.key) || solo.has(reviewer.key)) return false;
    union(author.key, reviewer.key, 'review');
    roles.set(author.key, { role: 'author', why: authorWhy(author) });
    roles.set(reviewer.key, { role: 'reviewer', why: reason || reviewerWhy(reviewer) });
    return true;
  };

  const byPrompt = new Map();
  const byBranch = new Map();
  const ordered = [...sessions].sort((a, b) => a.created_ts - b.created_ts);
  const byKey = new Map(sessions.map((s) => [s.key, s]));
  const repoOf = (s) => s.repo_id || s.repo || s.cwd;
  // Who wrote the branch behind each pull request.
  const byPr = new Map();
  for (const s of ordered) {
    if (s.task_manual === 'solo' || !s.pr?.number || !repoOf(s) || !wrote(s)) continue;
    const k = `${repoOf(s)}|${s.pr.number}`;
    (byPr.get(k) || byPr.set(k, []).get(k)).push(s);
  }
  for (const s of ordered) {
    if (s.task_manual === 'solo') continue;
    if (s.task_manual && byKey.has(s.task_manual)) union(s.key, s.task_manual, s.task_reason === 'parent' ? 'parent' : 'manual');
    const repo = repoOf(s);
    if (!repo) continue;
    const prompt = norm(s.title_manual ? s.first_prompt?.split('\n')[0] : s.title);
    if (prompt.length >= MIN_PROMPT) {
      const k = `${repo}|${prompt}`;
      if (byPrompt.has(k)) union(s.key, byPrompt.get(k), 'prompt');
      else byPrompt.set(k, s.key);
    }
    if (s.branch && !DEFAULT_BRANCHES.has(s.branch)) {
      const k = `${repo}|${s.branch}`;
      const earlier = byBranch.get(k) || [];
      // Join the earlier sessions on this branch that had stopped before this
      // one began, and any that one of the two only reviewed.
      for (const e of earlier) if (!pair(byKey.get(e), s) && !overlapped(byKey.get(e), s)) union(s.key, e, 'branch');
      byBranch.set(k, [...earlier, s.key]);
    }
    const n = !wrote(s) && prRef(s);
    if (n) for (const author of byPr.get(`${repo}|${n}`) || []) if (author.key !== s.key) pair(author, s, 'pr_ref');
  }

  const groups = new Map();
  for (const s of ordered) {
    const root = find(s.key);
    (groups.get(root) || groups.set(root, []).get(root)).push(s.key);
  }
  const out = new Map();
  for (const members of groups.values()) {
    const reasons = [...new Set(members.flatMap((k) => [...(why.get(k) || [])]))];
    const paired = members.filter((k) => roles.has(k));
    const task = { id: `task:${members[0]}`, size: members.length, members, why: reasons, roles: paired.length ? Object.fromEntries(paired.map((k) => [k, roles.get(k)])) : null };
    for (const key of members) out.set(key, task);
  }
  return out;
}
