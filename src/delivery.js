import { createHash, randomUUID } from 'node:crypto';
import { resolve, sep } from 'node:path';
import { inspect, preview, fresh, newWorkspace, dropWorkspace, checkProvider, startAgent, testTree, publication, candidate, dockerRuntime, worktreeGit, sweepTemp, leftovers, removeLeftover, keepReason } from './workspaces.js';
import { agents, drive, rank } from './workflow.js';

function requireThat(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}
function text(value, limit) {
  requireThat(typeof value === 'string' && value.length <= limit, 'Invalid text');
  return value.trim();
}
function unique(items) {
  requireThat(Array.isArray(items) && items.length <= 100 && items.every(i => typeof i === 'string'), 'Invalid links');
  return [...new Set(items)];
}

export function deliveryCenter(store, notify, local, now, providers = { checkProvider, startAgent }, onRun = () => {}, availability = providers.availability, onUsage) {
  const db = store.db;
  db.exec('CREATE TABLE IF NOT EXISTS deliveries (id TEXT PRIMARY KEY, data TEXT NOT NULL);' +
    'CREATE TABLE IF NOT EXISTS dispatches (id TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT);' +
    'CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, task TEXT NOT NULL, data TEXT NOT NULL)');
  const list = table => db.prepare('SELECT data FROM ' + table).all().map(r => JSON.parse(r.data));
  const tasks = () => list('deliveries');
  const read = id => JSON.parse(db.prepare('SELECT data FROM deliveries WHERE id=?').get(id)?.data || 'null');
  const active = new Map();
  const maxActive = 8;
  const maxDispatches = 5000;
  db.exec(`CREATE TABLE IF NOT EXISTS provider_cooldown (agent TEXT PRIMARY KEY, until INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS scheduled_runs ON runs(json_extract(data,'$.schedule.at')) WHERE json_extract(data,'$.status')='scheduled'`);
  const publishing = new Set();
  // Older node:sqlite has no isOpen, so the center keeps its own flag.
  let closed = false;
  const launching = new Set();
  sweepTemp().catch(() => {});
  const gone = () => closed || db.isOpen === false;
  const runs = () => list('runs').map(r => active.has(r.id) || !['starting','running','pausing','stopping'].includes(r.status) ? r : { ...r, status: 'unknown' });
  async function pool(ids) {
    const rows = await availability(ids);
    const cooldown = new Map(db.prepare('SELECT * FROM provider_cooldown').all().map(r=>[r.agent,r.until]));
    return rows.map(row => ({ ...row, ...(cooldown.get(row.id) > now() && { remaining:0, cooling:true, reset:Math.max(cooldown.get(row.id),row.remaining===0 && row.reset || 0) }),
      load:[...active.values()].filter(c=>c.busy && c.run.agent === row.id).length }));
  }
  function acquire(run) {
    requireThat(!publishing.has(run.id) && !active.has(run.id) && active.size < maxActive, 'Run busy', 409);
    active.set(run.id, { run, abort:new AbortController() });
    run.attempt = (run.attempt || 0) + 1;
  }
  function saveRun(run) {
    if (gone()) return;
    run.version = (run.version || 0) + 1;
    db.prepare('INSERT OR REPLACE INTO runs VALUES (?,?,?)').run(run.id, run.task, JSON.stringify(run));
    notify();
  }
  function current(body) {
    const task = read(body.id);
    requireThat(task && task.rev === body.rev, 'Task changed. Refresh before continuing', 409);
    return task;
  }
  function save(task) {
    // A request that was still waiting (on a provider check, say) when the board shut down writes nothing.
    requireThat(!gone(), 'Stopped because session-board shut down', 409);
    task.rev++;
    task.updated = now();
    db.prepare('INSERT OR REPLACE INTO deliveries VALUES (?,?)').run(task.id, JSON.stringify(task));
    notify();
    return task;
  }
  function edit(body) {
    const task = body.id ? current(body) : { id: randomUUID(), rev: 0, done: false, decisions: [] };
    const title = text(body.title, 180);
    requireThat(title, 'Title required');
    const keys = unique(body.keys);
    requireThat(keys.every(k => store.get(k)), 'Session unavailable');
    const deps = unique(body.deps);
    const graph = new Map(tasks().map(t => [t.id, t.deps]));
    const seen = new Set();
    const pending = [...deps];
    while (pending.length) {
      const id = pending.pop();
      requireThat(id !== task.id && graph.has(id), 'Missing or circular dependency');
      if (seen.has(id)) continue;
      seen.add(id);
      pending.push(...graph.get(id));
    }
    const criteria = text(body.criteria, 8000);
    const cwd = text(body.cwd, 4096);
    if (cwd !== task.cwd || criteria !== task.criteria || title !== task.title) task.check = null;
    return save({ ...task, title, keys, deps, criteria, cwd, done: false });
  }

  // A pending row may mean the external side effect already happened. Never retry it silently.
  async function dispatch(id, payload, send) {
    if (id == null) return send();
    requireThat(typeof id === 'string' && /^[\w:-]{1,128}$/.test(id), 'Invalid command ID');
    const digest = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const row = db.prepare('SELECT * FROM dispatches WHERE id=?').get(id);
    if (row) {
      requireThat(row.digest === digest, 'Command ID already used for a different message', 409);
      requireThat(row.result, 'Delivery uncertain. Check the original session before sending again', 409);
      return JSON.parse(row.result);
    }
    db.prepare('INSERT INTO dispatches VALUES (?,?,NULL)').run(id, digest);
    // Old receipts only guard against double clicks and client retries.
    db.prepare('DELETE FROM dispatches WHERE rowid <= (SELECT MAX(rowid) FROM dispatches) - ?').run(maxDispatches);
    let result;
    try { result = await send(); }
    catch (err) {
      // Refused before anything reached the agent: the same command may be tried again.
      if (err.notSent && !gone()) db.prepare('DELETE FROM dispatches WHERE id=? AND result IS NULL').run(id);
      throw err;
    }
    if (!gone()) db.prepare('UPDATE dispatches SET result=? WHERE id=?').run(JSON.stringify(result), id);
    return result;
  }

  // Full run history only for the task being looked at: a busy board otherwise sends megabytes on every change.
  function slim(job) {
    const { output, events, plan, initial, excluded, prices, ...rest } = job;
    if (rest.verified) rest.verified = { ...rest.verified, report: undefined };
    if (rest.ci) rest.ci = { ...rest.ci, output: undefined };
    return { ...rest, summary: true };
  }
  function snapshot(focus) {
    const all = tasks();
    const done = new Set(all.filter(t => t.done).map(t => t.id));
    const jobs = runs();
    const sessions = jobs.length ? store.list().filter(s => local(s) && typeof s.cwd === 'string') : [];
    for (const job of jobs) {
      delete job.prompt;
      delete job.takeover;
      delete job.feedback;
      job.keys = job.thread ? ['codex:' + job.thread] : job.folder ? sessions.filter(s => resolve(s.cwd) === resolve(job.folder)).map(s => s.key) : [];
    }
    const impact = new Map();
    for (const t of all) {
      t.waiting = t.deps.filter(d => !done.has(d));
      if (t.done || t.waiting.length !== 1) continue;
      const [id] = t.waiting;
      impact.set(id, (impact.get(id) || 0) + 1);
    }
    for (const t of all) t.unlocks = impact.get(t.id) || 0;
    return { tasks: all, runs: focus === undefined ? jobs : jobs.map(job => job.task === focus ? job : slim(job)),
      ...(focus !== undefined && { focus }), slots:{used:active.size,total:maxActive} };
  }

  // A stale timer or browser must never overwrite a newer pause or claim.
  function claim(run,status) {
    const version = run.version;
    run.version++;
    run.status = status;
    delete run.schedule;
    return db.prepare(`UPDATE runs SET data=? WHERE id=? AND json_extract(data,'$.status')='scheduled'
      AND json_extract(data,'$.version')=?`).run(JSON.stringify(run),run.id,version).changes;
  }
  function tick() {
    if (active.size >= maxActive || gone()) return;
    const due = db.prepare(`SELECT data FROM runs WHERE json_extract(data,'$.status')='scheduled'
      AND json_extract(data,'$.schedule.at')<=? ORDER BY json_extract(data,'$.schedule.at')`).all(now());
    for (const row of due) {
      if (active.size >= maxActive) break;
      const run = JSON.parse(row.data);
      const task = read(run.task);
      const expired = now() > run.schedule.until;
      const changed = !task || task.done || run.spec !== spec(task);
      if (expired || changed) {
        run.output = expired ? 'Automatic resume window expired' : 'Task changed while waiting';
        if (claim(run,'paused')) notify();
        continue;
      }
      if (run.schedule.kind==='dependencies' && task.deps.some(id=>!read(id)?.done)) continue;
      if (!claim(run,'running')) continue;
      acquire(run);
      execute(run,run.prompt);
    }
  }

  function execute(run, prompt) {
    const ctl = active.get(run.id);
    const guard = () => {
      requireThat(!ctl.abort.signal.aborted && !gone(), 'Interrupted');
      const task = read(run.task);
      requireThat(!task.done && (!run.spec || run.spec === spec(task)) && task.deps.every(id => read(id).done), 'Task or prerequisites changed', 409);
    };
    function finish(ok, output) {
      if (active.get(run.id) !== ctl) return;
      active.delete(run.id);
      if (gone()) return;
      if (ctl.intent || !ok) delete run.schedule;
      run.status = ctl.intent || (!ok ? 'failed' : run.schedule ? 'scheduled' : run.wait?.manual ? 'paused' : 'exited');
      run.output = String(output || '').slice(-6000);
      saveRun(run);
      if (run.thread) onRun(run, prompt);
    }
    function launch(input, done) {
      guard();
      ctl.busy = true;
      const timeout = setTimeout(() => {
        ctl.timedOut = true;
        ctl.stop?.();
      }, 30 * 60_000);
      timeout.unref();
      const end = (ok, output) => {
        clearTimeout(timeout);
        ctl.busy = false;
        ctl.stop = null;
        if (ctl.timedOut) { ok = false; output = 'Agent timed out'; ctl.timedOut = false; }
        if (!ok && /quota exhausted|rate.limit(?:ed| exceeded| reached)|usage limit reached|insufficient_quota|too many requests|you.ve hit your .*limit|\bHTTP 429\b/i.test(output)) {
          if (!gone()) db.prepare('INSERT OR REPLACE INTO provider_cooldown VALUES (?,?)').run(run.agent,now()+300000);
        }
        done(ok, output);
      };
      try {
        ctl.stop = providers.startAgent(run.agent, input, run.folder, end, onUsage ? {...run,onUsage} : run, thread => {
          if (gone() || !ctl.busy || run.auto || (run.thread && run.thread !== thread)) return;
          run.thread = thread;
          saveRun(run);
          onRun(run, prompt);
        });
      } catch (err) { end(false, err.message); }
    }
    run.status = 'running';
    run.output = '';
    saveRun(run);
    if (!run.auto) {
      try { launch(prompt, finish); } catch (err) { finish(false, err.message); }
      return;
    }
    drive(run, { guard, save:saveRun, now, pool, signal:ctl.abort.signal, remoteCheck:providers.remoteCheck,
      defer(kind,ms) {
        const at = now()+ms;
        run.schedule = {kind,at,until:kind==='quota' ? run.wait.until : at+600000};
      },
      test:providers.test, invoke:input => new Promise(resolve => launch(input, (ok,output) => resolve({ok,output}))),
    }).then(() => finish(true, run.verified?.report), err => finish(false, err.message));
  }
  const spec = t => createHash('sha256').update(JSON.stringify([t.title,t.criteria,t.cwd,t.deps,t.decisions])).digest('hex');

  async function resume(s, prompt) {
    let run;
    try {
      run = runs().find(r => r.id === s.managed && r.thread === s.session_id && r.agent === 'codex');
      requireThat(run && ['exited','failed','paused','cancelled'].includes(run.status) && run.folder === s.cwd, 'Original run unavailable', 409);
      await worktreeGit(run).catch(() => requireThat(false, 'Worktree or branch changed', 409));
      requireThat(!gone() && !publishing.has(run.id) && !active.has(run.id) && active.size < maxActive && store.get(s.key).state !== 'working', 'Run busy', 409);
      const task = read(run.task);
      requireThat(task && !task.done && (!run.spec || run.spec === spec(task)) && task.deps.every(id => read(id)?.done), 'Task or prerequisites changed', 409);
    } catch (err) { throw Object.assign(err, { notSent: true }); }
    run.prompt = prompt;
    acquire(run);
    execute(run, prompt);
    // A launch refused on the spot never reached the agent: do not report it sent.
    if (run.status === 'failed') throw Object.assign(new Error(run.output || 'Not sent'), { status: 409, notSent: true });
  }
  // --- worktrees left behind by finished runs ----------------------------
  // A folder is in use while a run of the board works in it, or a session on
  // this machine that has not ended has its folder inside it.
  const inside = (cwd, folder) => cwd === folder || cwd.startsWith(folder + sep);
  const busy = (folder) => [...active.values()].some(c => c.run.folder === folder) ||
    runs().some(r => r.folder === folder && ['starting','running','pausing','stopping'].includes(r.status)) ||
    store.list().some(s => local(s) && s.state !== 'ended' && typeof s.cwd === 'string' && inside(s.cwd, folder));
  const repos = () => [...new Set([...tasks().map(t => t.cwd), ...runs().map(r => r.repo)].filter(p => typeof p === 'string' && p))];
  async function found() {
    const all = new Map();
    for (const repo of repos()) for (const w of await leftovers(repo).catch(() => [])) all.set(w.folder, w);
    return [...all.values()];
  }
  async function leftoverList() {
    const byFolder = new Map(runs().filter(r => r.folder).map(r => [r.folder, r]));
    return { items: (await found()).map(w => {
      const run = byFolder.get(w.folder);
      const task = run && read(run.task);
      return { ...w, keep: keepReason(w, busy), run: run ? { id: run.id, status: run.status, task: run.task, title: task?.title || null, at: run.at || null } : null };
    }) };
  }
  // Only what the person ticked, each checked again just before it goes.
  async function cleanup(body) {
    requireThat(body.confirm === true, 'Confirm first');
    const items = body.items;
    requireThat(Array.isArray(items) && items.length >= 1 && items.length <= 100 &&
      items.every(i => i && typeof i.folder === 'string' && typeof i.head === 'string' && /^[0-9a-f]{40,64}$/.test(i.head)), 'Invalid selection');
    const where = new Map((await found()).map(w => [w.folder, w.repo]));
    const results = [];
    for (const item of items) {
      const repo = where.get(item.folder);
      results.push(repo ? await removeLeftover(repo, item, busy) : { folder: item.folder, result: 'gone' });
    }
    notify();
    return { results };
  }

  async function action(body) {
    if (body.action === 'edit') return edit(body);
    if (body.action === 'inspect') return inspect(body.cwd);
    if (body.action === 'capacity') {
      const rows = rank(await pool(agents), { phase:'build', reserve:5 },now());
      const codex = rows.find(row=>row.id==='codex');
      if (codex && process.env.SESSION_BOARD_CODEX_MODEL) codex.model = process.env.SESSION_BOARD_CODEX_MODEL;
      return rows;
    }
    if (body.action === 'leftovers') return leftoverList();
    if (body.action === 'cleanup') return cleanup(body);
    const task = current(body);
    if (body.action === 'control') {
      const ctl = active.get(body.run);
      if (['pause','stop'].includes(body.op)) {
        if (!ctl) {
          const run = runs().find(r=>r.id===body.run && r.task===task.id);
          requireThat(run && run.version===body.version && run.attempt===body.attempt && body.confirm===true &&
            claim(run,body.op==='pause'?'paused':'cancelled'), 'Run no longer scheduled',409);
          notify();
          return {ok:true};
        }
        requireThat(ctl && ctl.run.task === task.id && ctl.run.attempt === body.attempt && !ctl.intent && ctl.run.status === 'running', 'Run no longer active', 409);
        ctl.intent = body.op === 'pause' ? 'paused' : 'cancelled';
        ctl.run.status = body.op === 'pause' ? 'pausing' : 'stopping';
        saveRun(ctl.run);
        ctl.abort.abort();
        ctl.stop?.();
        return { ok:true };
      }
      const run = runs().find(r => r.id === body.run && r.task === task.id);
      requireThat(run?.folder && !ctl && run.status!=='scheduled' && run.version === body.version && body.confirm === true, 'Review current run first',409);
      requireThat(!task.done && (!run.spec || run.spec === spec(task)) && task.deps.every(id=>read(id).done), 'Task or prerequisites changed',409);
      requireThat(['resume','ci','takeover','validate'].includes(body.op), 'Invalid control');
      const state = await candidate(run);
      if (body.op === 'validate') {
        requireThat(run.auto && run.writer && run.calls < run.maxCalls && ['failed','exited','paused'].includes(run.status), 'Cannot revalidate this run',409);
        run.phase = 'test';
        delete run.wait;
        run.excluded = [];
        run.verified = null;
        run.ci = null;
        run.rejected = null;
      } else if (body.op === 'ci') {
        const view = await publication(run,{});
        requireThat(run.auto && run.verified?.tree === state.tree && !view.dirty && view.repo && view.head === state.head &&
          (!body.expectedHead || body.expectedHead===view.head && body.expectedRepo===view.repo), 'Commit and push the reviewed tree first',409);
        requireThat(!run.ci?.number || run.ci.repo===view.repo,'PR or commit changed',409);
        delete run.wait;
        run.phase = 'ci';
        run.ci = { repo:view.repo, head:view.head, polls:0, number:run.ci?.number };
      } else {
        requireThat(['paused','failed','cancelled','unknown'].includes(run.status) || (!run.auto && run.status === 'exited'), 'Run not resumable',409);
        requireThat(run.status !== 'unknown' || body.orphanChecked === true, 'Check for an existing process before recovery',409);
        if (body.op === 'takeover') {
          requireThat(!run.auto && agents.includes(body.agent) && !(run.review && body.agent === 'agy'), 'Invalid provider');
          run.prompt = text(body.prompt,32000);
          requireThat(run.prompt,'Prompt required');
          run.agent = body.agent;
          run.model = '';
          delete run.thread;
        }
        requireThat(run.prompt, 'Original prompt unavailable');
        if (!run.auto) await providers.checkProvider(run.agent);
        else {
          requireThat(run.phase==='ci' || run.calls < run.maxCalls && run.repairs <= run.maxRepairs, 'Agent call limit reached');
          run.excluded = [];
          if (run.wait) delete run.wait.until;
          if (run.phase === 'ci') { run.ci.polls = 0; run.ci.retries = 0; }
        }
      }
      current(body);
      requireThat(runs().find(r=>r.id === run.id)?.version === body.version, 'Run changed',409);
      acquire(run);
      execute(run,run.prompt);
      return { ok:true };
    }
    if (body.action === 'handoff') {
      const workspace = task.cwd ? await inspect(task.cwd) : null;
      const check = task.check;
      const freshAtExport = check ? await fresh(check).catch(() => false) : null;
      current(body);
      return {
        format: 'session-board/handoff-v1', exported: now(), id: task.id, rev: task.rev,
        title: task.title, criteria: task.criteria, decisions: task.decisions,
        dependsOn: task.deps.map(id => { const { title, done } = read(id); return { id, title, done }; }),
        workspace: workspace && { cwd: workspace.cwd, branch: workspace.current, head: workspace.tips[workspace.current], dirty: workspace.dirty },
        sessions: task.keys.map(key => {
          const s = store.get(key);
          return { key, agent: s?.agent, cwd: s?.cwd, branch: s?.branch, state: s?.state, error: s?.error };
        }),
        runs: runs().filter(r => r.task === task.id).map(({agent, thread, folder, name, sha, status}) =>
          ({ agent, thread, folder, branch:name, base:sha, status })),
        candidate: check && { versions:check.versions, tree:check.tree, conflict:check.conflict, freshAtExport,
          review:check.review, test:check.test && { status:check.test.status, tree:check.test.tree, imageId:check.test.imageId, at:check.test.at } },
      };
    }
    if (body.action === 'publication') {
      const run = runs().find(r => r.id === body.run && r.task === task.id);
      requireThat(run?.folder && ['exited','failed','paused','cancelled'].includes(run.status), 'Run unavailable');
      requireThat(!publishing.has(run.id), 'Worktree busy', 409);
      publishing.add(run.id);
      try {
        if (run.auto && ['push','draft'].includes(body.operation)) {
          requireThat(run.status === 'exited' && run.verified?.tree === (await candidate(run)).tree && run.spec === spec(task) &&
            task.deps.every(id=>read(id).done), 'Revalidate the current tree before publishing',409);
          current(body);
        }
        if (task.check && ['push','draft'].includes(body.operation)) {
          requireThat(await fresh(task.check), 'Stale preview. Recheck branches', 409);
          current(body);
        }
        const result = await publication(run, body);
        if (run.auto && !body.operation && run.verified) result.matchesReview =
          run.spec === spec(task) && (await candidate(run)).tree === run.verified.tree;
        return result;
      }
      finally { publishing.delete(run.id); }
    }
    if (body.action === 'decision') {
      const note = text(body.note, 8000);
      requireThat(note, 'Decision required');
      task.decisions.push({ note, at: now() });
      return save(task);
    }
    if (body.action === 'complete') {
      if (!task.done) requireThat(!runs().some(r => r.task === task.id && (active.has(r.id) || r.status==='scheduled')), 'Task still running', 409);
      if (!task.done) requireThat(task.deps.every(id => read(id).done), 'Resolve dependencies first', 409);
      task.done = !task.done;
      return save(task);
    }
    if (body.action === 'preview') {
      const result = await preview(task.cwd, body.refs, task.check);
      current(body);
      return save({ ...task, check: { ...result, at: now() } });
    }
    if (body.action === 'fresh') {
      requireThat(task.check, 'No preview');
      const valid = await fresh(task.check);
      current(body);
      return { valid };
    }
    if (body.action === 'test') {
      requireThat(body.confirm === true && task.check?.tree && await fresh(task.check), 'Check the preview first', 409);
      current(body);
      const result = await (providers.testTree || testTree)(task.check);
      const valid = await fresh(task.check).catch(() => false);
      current(body);
      task.check.test = { ...result, stale: !valid, at: now() };
      return save(task);
    }
    if (body.action === 'review') {
      requireThat(task.check?.tree && await fresh(task.check), 'Stale preview. Recheck branches', 409);
      current(body);
      const note = text(body.note, 4000);
      requireThat(note && ['pass', 'fail'].includes(body.verdict), 'Review evidence required');
      task.check.review = { note, verdict: body.verdict, at: now() };
      return save(task);
    }
    if (body.action === 'launch' || body.action === 'automate') {
      const auto = body.action === 'automate';
      const prompt = text(body.prompt, 32000);
      const model = text(body.model ?? '', 120);
      requireThat(!model || /^[a-zA-Z0-9][\w.:/-]*$/.test(model), 'Invalid model');
      requireThat(prompt && body.trusted === true && !task.done, 'Confirm prompt and trusted repository');
      requireThat(body.agent !== 'agy' || !body.review, 'Antigravity does not guarantee read-only review');
      const queue = auto && body.afterDependencies===true && task.deps.some(id=>!read(id).done);
      const ready = () => requireThat(queue || task.deps.every(id => read(id).done), 'Resolve dependencies first', 409);
      ready();
      let config = {};
      if (auto) {
        const allowed = unique(body.allowed);
        requireThat(allowed.length >= 2 && allowed.every(a => agents.includes(a)), 'Select at least two providers');
        const { reserve, maxCalls, maxRepairs, runner, preferred } = body;
        requireThat(Number.isInteger(reserve) && reserve >= 0 && reserve < 100 && Number.isInteger(maxCalls) && maxCalls >= 3 && maxCalls <= 20 &&
          Number.isInteger(maxRepairs) && maxRepairs >= 0 && maxRepairs <= 4 && (!preferred || allowed.includes(preferred)), 'Invalid automation limits');
        requireThat(runner === 'docker' || runner === 'local' && body.localTrusted === true, 'Confirm local test execution');
        if (runner === 'docker') {
          try { await (providers.dockerRuntime || dockerRuntime)(); }
          catch { throw new Error('Start local Docker with node:22-bookworm-slim or explicitly select local tests.'); }
        }
        const budget = body.budget ?? 0;
        requireThat(Number.isSafeInteger(budget) && budget >= 0 && budget <= 10000000,'Invalid budget');
        const prices = {};
        if (budget) for (const id of allowed) {
          const price = body.prices?.[id];
          requireThat(Number.isSafeInteger(price) && price >= 0 && price <= budget,'Enter a cost for each selected agent');
          prices[id] = price;
        }
        const waitMinutes = body.waitMinutes ?? 10;
        requireThat([10,60,480,1440].includes(waitMinutes),'Invalid quota wait');
        const rows = (await pool(allowed)).filter(row=>allowed.includes(row.id));
        const unknown = unique(body.unknown ?? []).filter(id=>allowed.includes(id));
        const at = now();
        // A known reset permits queueing only. drive rechecks live capacity before spending.
        const candidates = rank(rows,{phase:'build',reserve,unknown},at).filter(row =>
          !row.reason || row.reason==='reviewer' || (body.waitForQuota===true &&
            ['reserve','cooldown'].includes(row.reason) && row.reset>at && row.reset+1000<=at+waitMinutes*60000));
        requireThat(candidates.length>=2, 'Need two available agents above reserve',409);
        if (budget) requireThat(rank(candidates.map(({id,signedIn})=>({id,signedIn})),
          {phase:'plan',reserve,prices,budget},at).some(row=>!row.reason),
          'Budget must cover planning, implementation and independent review',409);
        config = { auto:true, waitMinutes, waitForQuota:body.waitForQuota===true, codexModel:model, allowed, unknown, preferred, reserve, maxCalls, maxRepairs, runner, budget, prices, estimate:0, calls:0, repairs:0, step:0,
          phase:'plan', events:[], excluded:[], spec:spec(task), agent:'auto', model:'', review:false };
      } else await providers.checkProvider(body.agent);
      current(body);
      ready();
      requireThat(!gone(), 'Stopped because session-board shut down', 409);
      requireThat(active.size < maxActive, 'Eight launches already active', 409);
      if (auto) requireThat(!runs().some(r=>r.task===task.id && r.auto && (active.has(r.id) || r.status==='scheduled')), 'Workflow already active',409);
      const run = { id: randomUUID(), task: task.id, agent: body.agent, model, review: body.review === true, at: now(), status: 'starting', prompt, ...config };
      acquire(run);
      saveRun(run);
      save(task);
      const { abort } = active.get(run.id);
      let started = false;
      let settle;
      const pending = new Promise(ok => { settle = ok; });
      launching.add(pending);
      try {
        Object.assign(run, await (providers.newWorkspace || newWorkspace)(task.cwd, body.base, body.sha, abort.signal));
        requireThat(!abort.signal.aborted && !gone(), 'Stopped because session-board shut down', 409);
        if (queue) {
          const {tree,head,changes} = await candidate(run);
          requireThat(head===run.sha && !changes,'Workspace changed',409);
          run.initial = {tree,head};
          requireThat(!abort.signal.aborted && !gone(), 'Stopped because session-board shut down', 409);
        }
        requireThat(read(task.id).rev === task.rev, 'Task changed during launch', 409);
        ready();
        started = true;
        if (queue) {
          active.delete(run.id);
          run.status = 'scheduled';
          run.schedule = {kind:'dependencies',at:now(),until:now()+86400000};
          saveRun(run);
          return run;
        }
        execute(run, prompt);
        return run;
      } catch (err) {
        active.delete(run.id);
        // Nothing ran in it yet, so leave no empty worktree or branch behind,
        // also when shutting down marked the run failed while it was being made.
        if (run.folder && !started) {
          try {
            await (providers.dropWorkspace || dropWorkspace)(task.cwd, run);
            delete run.folder;
            delete run.name;
          } catch { /* kept for the user to look at */ }
        }
        run.status = 'failed';
        run.output = err.message;
        saveRun(run);
        throw err;
      } finally {
        launching.delete(pending);
        settle();
      }
    }
    throw new Error('Unknown action');
  }
  // Agents run in their own process group, so they outlive the hub unless stopped here.
  // Resolves once launches that were under way have cleaned up after themselves
  // (a worktree being made is stopped and removed), or after a few seconds.
  function close() {
    if (closed) return settled();
    for (const ctl of active.values()) {
      ctl.run.status = 'failed';
      delete ctl.run.schedule;
      ctl.run.output = ((ctl.run.output || '') + '\nStopped because session-board shut down').trim().slice(-6000);
      saveRun(ctl.run);
    }
    closed = true;
    const stopping = [...active.values()];
    active.clear();
    for (const ctl of stopping) {
      ctl.abort.abort();
      try { ctl.stop?.(); } catch {}
    }
    return settled();
  }
  function settled() {
    let timer;
    const limit = new Promise(ok => { timer = setTimeout(ok, 8000); timer.unref?.(); });
    return Promise.race([Promise.allSettled([...launching]), limit]).finally(() => clearTimeout(timer));
  }
  return { snapshot, action, dispatch, resume, tick, close };
}
