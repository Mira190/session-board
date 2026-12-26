import { t } from '/i18n.js';

export function quotaDetails(row) {
  const windows = row.windows || [];
  const lines = windows.map(w=>[w.scope,w.minutes ? w.minutes/60+'h' : w.kind,
    t('{n}% remaining',{n:+(100-w.used).toFixed(2)}),w.resets_at && t('Resets')+' '+new Date(w.resets_at).toLocaleString()].filter(Boolean).join(' · '));
  if (row.id==='claude' && row.signedIn && !windows.some(w=>w.kind==='five_hour')) lines.push('5h · '+t('Quota unknown'));
  return lines;
}

export function deliveryView({ el, call, sessions, queue, byKey, open, describe, dispatchStatus, prLine, filter, draft:saveDraft, targetOf, newId, copy }) {
  const root = document.querySelector('#delivery');
  const dialog = document.querySelector('#delivery-dialog');
  const api = '/api/delivery';
  let data = { tasks: [], runs: [] }, selected, generation = 0, signature, error = '', limit = 50;
  let lane = 'all', fetching;
  const running = task => runs(task).some(r => ['starting','running','pausing','stopping','scheduled'].includes(r.status));
  const taskById = id => data.tasks.find(x => x.id === id);
  const byTask = new Map();
  const runs = task => byTask.get(task.id) || [];
  const keys = task => [...new Set([...task.keys, ...runs(task).flatMap(r => r.keys)])];
  const name = s => s.title || s.session_id;
  const member = task => keys(task).map(byKey).filter(Boolean);
  const label = (title, input) => el('label', {}, title, input);
  const row = (...items) => el('div', { className: 'dc-row' }, ...items);
  const small = str => el('small', { textContent: str });
  const box = (...items) => el('section', { className: 'dc-box' }, ...items);
  const title = textContent => el('h3', { textContent });
  const input = (value = '', placeholder = '') => el('input', { value, placeholder });
  const area = (value = '', rows = 4) => el('textarea', { value, rows });
  const check = checked => el('input', { type: 'checkbox', checked });
  const select = options => el('select', {}, options.map(o => el('option', { value: o, textContent: t(o) })));
  const pre = textContent => el('pre', { textContent });
  const date = at => new Date(at).toLocaleString();
  const btn = (textContent, fn, primary = false, disabled = false) => el('button', {
    textContent, disabled, className: primary ? 'primary' : '', onclick: async e => {
      const button = e.currentTarget;
      // Back to how it was when clicked: a button enabled since it was made
      // (by a freshness check) must not be left disabled after one use.
      const before = button.disabled;
      button.disabled = true;
      try { await fn(button); }
      catch (err) {
        if (dialog.open) dialog.querySelector('[role=alert]').textContent = t(err.message);
        else { error = err.message; paint(); }
      } finally { button.disabled = before; }
    },
  });
  let opener;
  // A repaint can replace the button that opened the dialog, so focus goes back to its successor.
  dialog.addEventListener('close', () => {
    const back = opener;
    opener = null;
    if (back?.isConnected && !root.contains(document.activeElement)) back.focus({ preventScroll: true });
  });
  function modal(heading, ...items) {
    const name = title(heading);
    name.id = 'delivery-dialog-title';
    dialog.setAttribute('aria-labelledby', name.id);
    dialog.replaceChildren(el('article', {}, row(name, btn(t('Close'), () => dialog.close())),
      ...items, el('p', { role: 'alert' })));
    if (!dialog.open) {
      if (root.contains(document.activeElement)) opener = document.activeElement;
      dialog.showModal();
    }
  }
  let tracking;
  async function refresh(seed) {
    if (root.hidden) return;
    if (seed?.key) tracking = seed.key;
    const seq = ++generation;
    try {
      const result = await call(api + '?task=' + encodeURIComponent(selected || ''));
      if (generation !== seq) return;
      data = result;
      byTask.clear();
      for (const run of data.runs) {
        if (!byTask.has(run.task)) byTask.set(run.task, []);
        byTask.get(run.task).push(run);
      }
      signature = null;
      error = '';
      if (tracking && !root.hidden) {
        const session = byKey(tracking);
        tracking = null;
        lane = 'all';
        if (session) {
          const existing = data.tasks.filter(x => keys(x).includes(session.key)).sort((a,b) => Number(a.done)-Number(b.done) || b.updated-a.updated);
          if (existing.length) selected = existing[0].id;
          else edit(null, session);
          root.scrollTop = 0;
        }
      }
    } catch (err) { if (generation !== seq) return; error = err.message; }
    paint();
  }
  const post = (task, action, fields) => call(api, { id: task?.id, rev: task?.rev, action, ...fields });
  async function submit(task, action, fields) {
    const result = await post(task, action, fields);
    selected = task?.id || result.id;
    dialog.close();
    await refresh();
  }

  function edit(task, seed) {
    const goal = input(task?.title || (seed ? name(seed) : ''));
    const criteria = area(task?.criteria);
    const cwd = input(task?.cwd || (seed?.local ? seed.cwd : '') || '');
    const choices = sessions().map(s => ({ s, field: check(task?.keys.includes(s.key) || s === seed) }));
    const deps = data.tasks.filter(x => x !== task).map(x => ({ x, field: check(task?.deps.includes(x.id)) }));
    const search = input('', t('Search sessions'));
    const list = el('div', { className: 'dc-choices' });
    const draw = () => list.replaceChildren(...choices.filter(({ s }) => [name(s), s.cwd, s.agent, s.branch].join(' ').toLowerCase().includes(search.value.toLowerCase()))
      .map(({ s, field }) => label(s.agent + ' · ' + name(s) + ' · ' + (s.cwd || s.host), field)));
    search.oninput = draw;
    for (const { field, s } of choices) field.onchange = () => {
      if (field.checked && s.local && !cwd.value) cwd.value = s.cwd || '';
    };
    draw();
    modal(task ? t('Edit task') : t('New task'), label(t('Goal'), goal),
      label(t('Acceptance criteria'), criteria), label(t('Trusted local Git folder (optional)'), cwd),
      title(t('Link sessions')), search, list,
      deps.length ? title(t('Depends on')) : null,
      el('div', { className: 'dc-choices' }, deps.map(({ x, field }) => label(x.title, field))),
      btn(t('Save task'), () => submit(task, 'edit', { title: goal.value, criteria: criteria.value, cwd: cwd.value,
        keys: [...(task?.keys || []).filter(k => !byKey(k)), ...choices.filter(c => c.field.checked).map(c => c.s.key)],
        deps: deps.filter(d => d.field.checked).map(d => d.x.id) }), true));
  }

  // Worktrees the board made for runs and left on disk. The list is the
  // confirmation: only what is ticked goes, each checked again first.
  const leftoverNote = w => {
    if (w.keep === 'dirty') return t('{n} changes not committed: kept', { n: w.dirty });
    if (w.keep === 'in-use') return t('A session or run is still working here: kept');
    if (w.keep === 'locked') return t('Locked in Git: kept');
    if (w.keep === 'unknown') return t('Could not be checked: kept');
    if (!w.exists) return t('The folder is already gone: only Git’s note of it is removed');
    if (w.only > 0) return t('{n} commits are only here: the folder goes, branch {name} stays', { n: w.only, name: w.name });
    return t('Everything here is also on another branch: the folder and its branch go');
  };
  const leftoverResult = r => r.result === 'removed'
    ? (r.branch === 'kept' ? t('Removed; branch {name} kept', { name: r.name }) : t('Removed, with its branch'))
    : ({ dirty: t('Kept: changes not committed'), 'in-use': t('Kept: still in use'), locked: t('Kept: locked in Git'), changed: t('Kept: it changed since the list'),
      gone: t('Already gone'), refused: t('Git refused: {error}', { error: r.error || '' }) }[r.result] || t('Kept: could not be checked'));
  async function cleanup() {
    const { items } = await post(null, 'leftovers');
    if (!items.length) return modal(t('Clean up worktrees'), el('p', { textContent: t('No worktrees left behind by the board.') }));
    const rows = items.map(w => ({ w, field: Object.assign(check(!w.keep), { disabled: !!w.keep }) }));
    const go = btn(t('Remove ticked'), async () => {
      const chosen = rows.filter(r => r.field.checked && !r.w.keep);
      if (!chosen.length) return;
      const { results } = await post(null, 'cleanup', { confirm: true, items: chosen.map(r => ({ folder: r.w.folder, head: r.w.head })) });
      const byFolder = new Map(results.map(r => [r.folder, r]));
      modal(t('Clean up worktrees'), el('ul', { className: 'dc-choices' }, chosen.map(r =>
        el('li', {}, el('strong', { textContent: r.w.folder.split(/[\\/]/).pop() }), ' · ', leftoverResult(byFolder.get(r.w.folder) || { result: 'gone' })))));
      await refresh();
    }, true);
    modal(t('Clean up worktrees'),
      el('p', { textContent: t('Worktrees the board made for runs. Ticked ones are removed when you press Remove; nothing goes before that. Folders with uncommitted changes, or with a session or run still in them, stay. Files Git ignores there, such as node_modules, go with the folder.') }),
      el('div', { className: 'dc-choices' }, rows.map(({ w, field }) => label(el('span', {},
        el('strong', { textContent: w.folder.split(/[\\/]/).pop() }),
        w.run?.title ? ' · ' + w.run.title : '', w.run?.at ? ' · ' + date(w.run.at) : '',
        el('br'), small(leftoverNote(w))), field))),
      go);
  }

  function brief(task) {
    return [task.title, task.criteria, ...task.decisions.map(d => date(d.at) + ' · ' + d.note),
      ...task.deps.map(id => t('Depends on') + ' · ' + taskById(id).title),
      task.check && t('Historical preview only') + ' · ' + (task.check.tree || task.check.conflict) + ' ' + (task.check.review?.note || '')]
      .filter(Boolean).join('\n\n');
  }
  function contextButtons(task, field) {
    const sources = member(task);
    if (!sources.length) return null;
    const list = select(sources.map(s => s.agent + ' · ' + name(s)));
    return row(label(t('Source session'), list), btn(t('Append context'), async () => {
      const s = sources[list.selectedIndex];
      const detail = await call('/api/sessions/' + encodeURIComponent(s.key) + '/detail');
      if (!field.readOnly) field.value += '\n\n' + [s.agent, s.branch, detail.last_prompt, detail.last_message,
        detail.error, detail.files?.slice(0,30).join('\n')].filter(Boolean).join('\n');
      if (!field.readOnly) field.oninput?.();
    }));
  }
  function handoff(task) {
    const key = 'handoff:' + task.id + ':' + task.rev;
    const draft = area(saveDraft(key) || brief(task), 9);
    draft.oninput = () => saveDraft(key, draft.value);
    const options = [];
    const preview = el('div');
    const save = btn(t('Send selected drafts'), async () => {
      for (const item of options) {
        if (!save.isConnected || !dialog.open) break;
        if (!item.field.checked || item.sent) continue;
        const { s, field, message, status } = item;
        const previous = byKey(s.key)?.dispatch;
        if (previous?.id && previous.id === item.id && previous.state === 'failed') {
          item.lastDispatch = previous.id;
          item.id = null;
        }
        if (!message.value.trim()) { status.textContent = t('Enter a message'); continue; }
        if (!item.id && s.dispatch && s.dispatch.state !== 'failed' &&
            (s.dispatch.state === 'uncertain' || s.dispatch.text === message.value.trim().slice(0,600)) &&
            !confirm(t('This may have already been submitted. Send again?'))) continue;
        item.id ||= newId();
        status.textContent = t('Submitting…');
        message.readOnly = true;
        field.disabled = true;
        try {
          const out = await call('/api/sessions/' + encodeURIComponent(s.key) + '/message', {
            command_id:item.id, text:message.value, expected:{ ...targetOf(s), lastDispatch:item.lastDispatch },
          });
          status.textContent = dispatchStatus(out);
          item.sent = true;
          saveDraft(item.key, '');
          field.checked = false;
        } catch (err) {
          status.textContent = err.message + ' · ' + t('Check the original session before retrying.');
          field.disabled = false;
          message.readOnly = false;
        }
      }
    }, true);
    modal(t('Handoff'), small(t('Check recipients and remove confidential context before sending.')),
      label(t('Editable brief'), draft), contextButtons(task, draft),
      row(btn(t('Copy'), button => copy(draft.value, button)),
        btn(t('Preview JSON'), async () => {
          const report = await post(task, 'handoff');
          const text = JSON.stringify({ ...report, brief: draft.value }, null, 2);
          modal(t('Handoff'), small(t('Includes paths and task decisions. Review before sharing.')), pre(text),
            btn(t('Download JSON'), () => {
              const url = URL.createObjectURL(new Blob([text], { type:'application/json' }));
              el('a', { href:url, download:'handoff-' + task.id + '.json' }).click();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            }));
        }),
        btn(t('Preview recipients'), () => {
          draft.readOnly = true;
          if (options.length) return;
          for (const s of member(task)) {
            const target = key + ':' + JSON.stringify([s.key,s.host,s.cwd,s.branch]);
            const saved = saveDraft(target);
            const field = check(false), message = area(saved || draft.value), status = small(saved ? t('Restored recipient draft') : '');
            field.disabled = !s.reply || s.requests.some(r => ['question','permission'].includes(r.kind));
            const item = { s, field, message, status, key:target, lastDispatch:targetOf(s).lastDispatch };
            options.push(item);
            message.oninput = () => {
              const previous = byKey(s.key)?.dispatch;
              if (previous?.id && previous.id === item.id && previous.state === 'failed') item.lastDispatch = previous.id;
              saveDraft(target, message.value);
              item.id = null;
              field.checked = false;
            };
            preview.append(box(label(s.agent + ' · ' + name(s), field), small([s.host, s.cwd, s.branch].filter(Boolean).join(' · ')),
              field.disabled ? small(t('Manual handoff required')) : message, status));
          }
          if (options.length) preview.append(save);
          else preview.append(small(t('Link sessions')));
        })), preview);
  }

  const providerName = { codex:'Codex', claude:'Claude Code', agy:'Antigravity', auto:t('Automatic') };
  const statuses = {
    scheduled:t('Scheduled'), dependencies:t('Waiting for dependencies'), quota:t('Waiting for quota'), retry:t('Retrying GitHub'),
    waiting:t('Waiting for quota'),retrying:t('Retrying GitHub'),blocked:t('Blocked'),
    starting:t('Preparing'), running:t('Running'), pausing:t('Pausing'), stopping:t('Stopping'), failed:t('Run failed'),
    unknown:t('Check run status'), exited:t('Finished'), paused:t('Paused'), cancelled:t('Stopped'),
    plan:t('Plan'), build:t('Implement'), test:t('Test'), repair:t('Repair'), review:t('Independent review'),
    ready:t('Ready for human review'), ci:t('GitHub checks'), green:t('CI passed'),
    started:t('Started'), finished:t('Finished'), passed:t('Passed'), failing:t('Checks failing'), passing:t('Checks passing'), pending:t('Pending'),
  };
  const state = value => statuses[value] || value;
  const percent = n => n == null ? t('Quota unknown') : t('{n}% remaining', {n});
  const routing = {offline:t('Sign-in required'),cooldown:t('Cooling down'),failed:t('Failed this step'),
    budget:t('Budget limit'),mode:t('Read-only mode unavailable'),author:t('Cannot review own changes'),
    unknown:t('Quota unknown'),reserve:t('Below reserve'),reviewer:t('Preserve independent review')};
  function routingDetails(event) {
    if (!event.choices?.length) return null;
    return el('details',{},el('summary',{},t('Routing decision')),...event.choices.map(c=>
      row(small([providerName[c.id],c.remaining!=null && percent(c.remaining),c.id===event.agent && t('Selected agent'),
        c.reason ? routing[c.reason] : t('Score {n}',{n:Math.round(c.score)}),c.reset && date(c.reset)].filter(Boolean).join(' · ')))));
  }
  async function automate(task, common, info, base) {
    const capacity = await call(api, { action:'capacity' });
    const trust = check(false), local = check(false);
    const codexModel = input(capacity.find(x=>x.id==='codex')?.model || '');
    const runner = select(['docker','local']);
    runner.options[0].textContent = 'Docker · node --test';
    runner.options[1].textContent = t('This machine · node --test');
    const localLabel = label(t('I allow this repository to execute tests on this machine with my account permissions.'),local);
    localLabel.hidden = true;
    runner.onchange = () => { localLabel.hidden = runner.value !== 'local'; local.checked = false; };
    const choices = capacity.map(r => ({...r, field:check(r.signedIn && !r.reason && r.remaining != null)}));
    const preferred = select(['',...choices.filter(x=>x.signedIn).map(x=>x.id)]);
    for (const o of preferred.options) o.textContent = providerName[o.value || 'auto'];
    const reserve = select(['5','10','20','30','0']);
    const calls = select(['10','6','12','16','20']);
    const repairs = select(['2','0','1','3','4']);
    const waitForQuota = check(true);
    const waitMinutes = select(['10','60','480','1440']);
    waitForQuota.onchange = () => { waitMinutes.disabled = !waitForQuota.checked; };
    const afterDependencies = task.waiting.length>0;
    const budget = input('','0');
    const costs = choices.map(x=>({ id:x.id, price:input('','0') }));
    const cents = field => {
      if (!/^\d{1,6}(\.\d{1,2})?$/.test(field.value.trim())) throw Error(t('Enter amounts in USD with up to two decimals.'));
      return Math.round(Number(field.value)*100);
    };
    const goal = area(brief(task),5);
    const version = small(info.tips[base.value]);
    base.onchange = () => { version.textContent = info.tips[base.value]; };
    const send = btn(afterDependencies ? t('Start after dependencies') : t('Start workflow'), async () => {
      const allowed = choices.filter(x=>x.field.checked).map(x=>x.id);
      if (allowed.length < 2) throw Error(t('Choose at least two signed-in agents.'));
      if (preferred.value && !allowed.includes(preferred.value)) throw Error(t('Select the preferred agent first.'));
      if (!trust.checked || runner.value === 'local' && !local.checked) throw Error(t('Confirm execution first.'));
      const limit = budget.value.trim() ? cents(budget) : 0;
      const prices = limit ? Object.fromEntries(costs.filter(x=>allowed.includes(x.id)).map(x=>[x.id,cents(x.price)])) : {};
      await submit(task,'automate',{base:base.value,sha:info.tips[base.value],allowed,preferred:preferred.value,
        budget:limit, prices, afterDependencies, waitMinutes:Number(waitMinutes.value), waitForQuota:waitForQuota.checked, model:allowed.includes('codex') ? codexModel.value.trim() : '',
        unknown:choices.filter(x=>x.field.checked && x.remaining==null).map(x=>x.id),
        prompt:goal.value,runner:runner.value,localTrusted:local.checked,trusted:true,
        reserve:Number(reserve.value),maxCalls:Number(calls.value),maxRepairs:Number(repairs.value)});
    },true);
    modal(t('Autonomous delivery'), ...common, version, label(t('Goal and acceptance criteria'),goal),
      small(t('Plan → implement → test → independent review. Failed checks return to repair. Publishing needs your approval.')),
      title(t('Allowed agents')), small(t('Only selected agents may share this worktree, the goal and failure reports. Unknown quota can incur charges.')),
      ...choices.map(x => {
        x.field.disabled = !x.signedIn;
        const windows = quotaDetails(x);
        return box(label([providerName[x.id],x.signedIn ? percent(x.remaining) : t('Sign-in required'),
          x.load ? t('Running') + ' ' + x.load : '', x.reset ? t('Resets')+' '+date(x.reset) : ''].filter(Boolean).join(' · '),x.field),...windows.map(s=>small(s)));
      }),
      !document.querySelector('#connections').hidden && btn(t('Connections'),()=>document.querySelector('#connections').click()),
      label(t('Codex model (blank uses CLI default)'),codexModel),
      row(label(t('Preference'),preferred),label(t('Reserve (%)'),reserve),label(t('Agent call cap'),calls),label(t('Repair cap'),repairs)),
      row(label(t('Wait for quota'),waitForQuota),label(t('Maximum wait (minutes)'),waitMinutes)),
      small(t('If a selected agent is below reserve, a known reset within the wait limit allows queuing. Planning needs two available agents.')),
      small(t('Scheduled work resumes after a restart. Waiting releases the execution slot.')),
      afterDependencies && small(t('Start within 24 hours after all dependencies resolve. Uses the selected commit without merging upstream changes.')),
      small(t('Measured quota, load and your preference determine routing. Call caps do not cap charges.')),
      el('details',{},el('summary',{},t('Estimated cost control (optional)')),
        small(t('Set an estimated USD budget and per-call costs. Zero disables this budget. These estimates are not provider billing limits.')),
        label(t('Estimated budget (USD)'),budget),row(...costs.map(x=>label(providerName[x.id],x.price)))),
      label(t('Test runner'),runner),localLabel,
      label(t('I trust this project and authorize the selected agents to edit and retry in a new worktree.'),trust),send);
    dialog.querySelector('article').oninput = e => { if(e.target !== trust) trust.checked = false; };
  }
  function runCard(task,r) {
    const control = (op,extra={}) => submit(task,'control',{op,run:r.id,version:r.version,attempt:r.attempt,confirm:true,...extra});
    const canResume = ['paused','failed','cancelled','unknown'].includes(r.status) && r.folder;
    const takeover = () => {
      const agent = select(r.review ? ['codex','claude'] : ['codex','claude','agy']);
      agent.value = [...agent.options].find(o=>o.value !== r.agent).value;
      const prompt = area([brief(task),t('Inspect current changes before continuing.'),r.output].filter(Boolean).join('\n\n'),8);
      modal(t('Transfer work'),small(r.folder),label(t('Provider'),agent),label(t('Prompt'),prompt),
        small(t('Review the context before sending. The selected agent will use the same worktree.')),
        btn(t('Transfer work'),()=>control('takeover',{agent:agent.value,prompt:prompt.value}),true));
    };
    const resume = () => {
      const orphan = r.status === 'unknown';
      if (confirm(orphan ? t('Confirm the previous process has stopped. Resume in this worktree?') : t('Resume from the current files? The unfinished step may run again.')))
        return control('resume',{orphanChecked:orphan});
    };
    const stages = ['plan','build','test','review','ready'];
    const phase = ['green','ci'].includes(r.phase) ? 'ready' : r.phase === 'repair' ? 'build' : r.phase;
    return box(row(title(r.auto ? t('Autonomous delivery') : providerName[r.agent]), small(state(r.status))),
      r.auto && el('ol',{className:'dc-stages'},stages.map((stage,i)=>{
        const progress = i < stages.indexOf(phase) ? 'done' : stage === phase ? 'current' : 'later';
        // Colour alone does not say which stages are done.
        const item = el('li',{dataset:{progress}},(progress === 'done' ? '✓ ' : '') + (stage === 'ready' ? t('Acceptance') : state(stage)));
        if (progress === 'current') item.setAttribute('aria-current','step');
        return item;
      })),
      small([date(r.at),r.auto && state(r.phase),r.auto && providerName[r.agent],r.model,r.review && !r.auto && t('Read-only review')].filter(Boolean).join(' · ')),
      r.auto && small([t('Agent calls') + ' ' + r.calls + '/' + r.maxCalls,t('Repairs') + ' ' + r.repairs + '/' + r.maxRepairs,
        r.allowed.map(a=>providerName[a]).join(' / ')].join(' · ')),
      r.budget > 0 && small(t('Estimated cost') + ' $' + (r.estimate/100).toFixed(2) + ' / $' + (r.budget/100).toFixed(2)),
      r.plan && el('ol',{},r.plan.map((step,i)=>el('li',{},(i<r.step ? '✓ ' : '')+step))),
      r.auto && r.events?.length > 0 && el('details',{},el('summary',{},t('Run history') + ' · ' + r.events.length),
        ...r.events.slice().reverse().map(e=>el('div',{}, small([date(e.at),state(e.phase),providerName[e.agent],state(e.status),
          e.status==='started' && percent(e.remaining),e.reset && t('Resets')+' '+date(e.reset),e.tree?.slice(0,12),e.head?.slice(0,12)].filter(Boolean).join(' · ')),routingDetails(e),e.detail && pre(e.detail)))),
      r.verified && el('div',{className:'dc-proof'},el('b',{},t('Tests and independent review passed')),
        small([r.runner + ' · node --test',providerName[r.verified.author] + ' → ' + providerName[r.verified.reviewer],
          t('Reviewed tree') + ' ' + r.verified.tree.slice(0,12)].join(' · '))),
      r.schedule && small([state(r.schedule.kind),r.schedule.kind==='dependencies' ?
        t('Automatic start deadline')+' '+date(r.schedule.until) : t('Next check')+' '+date(r.schedule.at)].join(' · ')),
      r.wait && ['paused','running','scheduled'].includes(r.status) && small([t('Waiting for quota'),providerName[r.wait.agent],date(r.wait.reset),r.status==='paused' && t('Resume to check again')].filter(Boolean).join(' · ')),
      r.ci && box(row(r.ci.number ? el('a',{href:'https://github.com/'+r.ci.repo+'/pull/'+r.ci.number,target:'_blank',rel:'noreferrer',textContent:'PR #'+r.ci.number}) : 'GitHub',
        small(r.ci.head.slice(0,12)+' · '+state(r.ci.status||'pending'))),
        r.phase==='ready' && r.ci.status==='failing' && small(t('Repair reviewed locally. Publish to retest this PR.')),
        r.ci.output && el('details',{},el('summary',{},t('GitHub checks')),pre(r.ci.output))),
      r.output && pre(['failed','paused'].includes(r.status)?t(r.output):r.output),
      el('details',{},el('summary',{},t('Worktree')),pre([r.name,r.folder,r.sha].filter(Boolean).join('\n'))),
      row(['running','scheduled'].includes(r.status) && btn(t('Pause'),()=>control('pause')),
        ['running','scheduled'].includes(r.status) && btn(t('Stop run'),()=>confirm(t('Interrupt this managed run? Worktree files will be retained.')) && control('stop')),
        canResume && btn(t('Resume'),resume,true),
        !r.auto && r.folder && ['exited','failed','paused','cancelled'].includes(r.status) && btn(t('Transfer work'),takeover),
        r.folder && ['exited','failed','paused','cancelled'].includes(r.status) && btn(t('Review worktree'),()=>publish(task,r)),
        r.auto && r.writer && r.calls < r.maxCalls && ['exited','failed','paused'].includes(r.status) && btn(t('Revalidate'),()=>confirm(t('Rerun tests and review with the remaining budget?')) && control('validate')),
        r.verified && !running(task) && btn(t('Watch CI and repair'),()=>confirm(t('Share filtered CI failures with the selected agents and repair within the remaining budget? New changes require another publish approval.')) && control('ci'))));
  }
  async function workspace(task, launch) {
    const info = await call(api, { action: 'inspect', cwd: task.cwd });
    if (!info.branches.length) throw new Error(t('Commit the initial version first.'));
    const base = select(info.branches);
    base.value = info.branches.includes(task.check?.versions[0]?.name) ? task.check.versions[0].name : info.current || info.branches[0];
    const common = [small(info.cwd), small(t('Only committed versions are included. Uncommitted changes stay in place.')),
      info.dirty && small(t('This checkout has uncommitted changes.')), label(t('Base branch'), base)];
    if (launch === 'auto') return automate(task,common,info,base);
    if (launch) {
      const key = 'launch:' + task.id + ':' + task.rev;
      const agent = select(['codex','claude','agy']), prompt = area(saveDraft(key) || brief(task), 7), trust = check(false);
      prompt.oninput = () => { trust.checked = false; saveDraft(key, prompt.value); };
      agent.options[2].textContent = 'Antigravity · Gemini';
      agent.options[2].value = 'agy';
      const model = input(), review = check(false);
      review.onchange = model.oninput = () => { trust.checked = false; };
      const version = small(info.tips[base.value]);
      const billing = small(t('Uses the active Antigravity account and model. Check quota and billing before starting.'));
      billing.hidden = true;
      agent.onchange = () => {
        trust.checked = review.checked = false;
        model.value = '';
        review.disabled = agent.value === 'agy';
        billing.hidden = !review.disabled;
      };
      base.onchange = () => { version.textContent = info.tips[base.value]; trust.checked = false; };
      modal(t('Start agent'), ...common, version, label(t('Provider'), agent),
        billing, label(t('Model (optional)'), model),
        !document.querySelector('#connections').hidden && btn(t('Connections'), () => document.querySelector('#connections').click()),
        label(t('Read-only review'), review),
        label(t('Prompt'), prompt), contextButtons(task, prompt), label(t('I trust this repository and approve sending this prompt to the selected CLI in a new worktree.'), trust),
        btn(t('Create worktree and run'), () => submit(task, 'launch', { base: base.value, sha: info.tips[base.value],
          agent: agent.value, prompt: prompt.value, model: model.value, review: review.checked, trusted: trust.checked }).then(() => saveDraft(key, '')), true));
      return;
    }
    const order = el('div', { className: 'dc-choices' });
    const picked = [];
    const branches = select(info.branches);
    const draw = () => order.replaceChildren(...picked.map((name, i) =>
      row(small((i+1) + ' · ' + name), btn(t('Remove'), () => { picked.splice(i,1); draw(); }))));
    base.onchange = () => { picked.length = 0; draw(); };
    for (const entry of task.check?.versions.slice(1) || []) if (info.branches.includes(entry.name) && entry.name !== base.value) picked.push(entry.name);
    draw();
    modal(t('Combine branches'), ...common, label(t('Append in merge order'), branches),
      btn(t('Add branch'), () => {
        if (branches.value !== base.value && !picked.includes(branches.value)) picked.push(branches.value);
        draw();
      }), order, btn(t('Run Git preview'), () => submit(task, 'preview', { refs: [base.value, ...picked] }), true));
  }

  async function publish(task, run, message = '') {
    const view = await post(task, 'publication', { run: run.id });
    const commit = input(task.title);
    const execute = async (operation, extra = {}, watch = false) => {
      const result = await post(task, 'publication', { run: run.id, operation, revision: view.revision, ...extra });
      if (watch) {
        try { return await submit(task,'control',{op:'ci',confirm:true,run:run.id,version:run.version,
          expectedHead:view.head,expectedRepo:view.repo}); }
        catch (err) {
          modal(t('Published. CI tracking did not start.'),pre(result.url || view.head),pre(t(err.message)));
          await refresh();
          return;
        }
      }
      await publish(task, run, result.url || t('Done'));
    };
    const confirmRemote = (action, operation) => {
      const watch=check(false);
      modal(action, pre([view.repo, run.name, view.head, '→ ' + run.base, view.changes].join('\n')),
        run.auto && label(t('Track the open PR after publishing and repair failures within the remaining budget. Share filtered failure details with selected agents.'),watch),
        btn(action, () => execute(operation,{},watch.checked), true));
    };
    modal(t('Review worktree'), small(run.folder), small(run.name + ' · ' + view.head), message && pre(message),
      run.auto && small(view.matchesReview ? t('Files match the reviewed tree') : t('Revalidate before publishing')),
      view.status && pre(view.status), view.changes && pre(view.changes),
      view.unstaged && el('details', {}, el('summary', {}, t('Unstaged changes')), pre(view.unstaged)),
      view.unstaged && btn(t('Stage tracked changes'), () => execute('stage')),
      view.untracked.length > 0 && el('div', { className: 'dc-choices' }, view.untracked.map(file =>
        row(small(file), btn(t('Stage file'), () => execute('add', { file }))))),
      view.diff && box(title(t('Staged changes')), pre(view.diff), label(t('Commit message'), commit),
        btn(t('Commit staged changes'), () => execute('commit', { message: commit.value }), true)),
      !view.dirty && view.changes && view.repo && (!run.auto || view.matchesReview && run.status==='exited') && row(small(view.repo),
        btn(t('Push branch'), () => confirmRemote(t('Push branch'), 'push')),
        btn(t('Create draft PR'), () => confirmRemote(t('Create draft PR'), 'draft'))));
  }

  function evidence(task) {
    const result = task.check;
    if (!result) return small(t('Not verified'));
    const state = small(t('Historical preview only'));
    const run = btn(t('Test combination'), () => {
      modal(t('Test combination'), small(result.tree),
        el('p', {}, t('Run node --test on the Git export in local Docker using node:22-bookworm-slim. No network, host mounts or package installs. Only run trusted code.')),
        btn(t('Run tests'), () => submit(task, 'test', { confirm: true }), true));
    }, false, true);
    const review = btn(t('Record review'), () => {
      const note = area();
      const verdict = select(['fail', 'pass']);
      modal(t('Record review'), small(result.tree), label(t('Manual verdict'), verdict),
        label(t('Test evidence or reason for changes'), note),
        btn(t('Save'), () => submit(task, 'review', { note: note.value, verdict: verdict.value }), true));
    }, false, true);
    let query = 0;
    const verify = async () => {
      const seq = ++query;
      review.disabled = run.disabled = true;
      state.textContent = t('Checking versions…');
      try {
        const { valid } = await post(task, 'fresh');
        if (seq !== query) return;
        state.textContent = valid ? t('Branch tips match at last check') : t('Stale · rerun preview');
        review.disabled = run.disabled = !valid || !result.tree;
      } catch (err) { if (seq === query) state.textContent = err.message; }
    };
    const files = result.context?.map(c => c.name + '\n' + (c.files || '—')).join('\n\n');
    if (!document.hidden) void verify();
    return el('div', {}, small(date(result.at)), row(state, btn(t('Check freshness'), verify), result.tree && run, result.tree && review),
      pre(result.versions.map(v => v.name + '  ' + v.sha.slice(0,12)).join('\n')),
      result.conflict ? pre(t('Stopped at conflict') + ' · ' + result.conflict + '\n' + result.details)
        : el('div', {}, small((result.test ? t('Git merge clean') : t('Git merge clean · no tests run')) + ' · ' + result.tree),
          result.test && el('details', {}, el('summary', {}, (result.test.stale ? t('Stale') : t('Historical preview only')) + ' · node --test · ' + result.test.status + ' · ' + date(result.test.at)),
            pre(result.test.imageId + '\n' + result.test.output)),
          result.review && pre(t('Manual verdict') + ' · ' + t(result.review.verdict) + ' · ' + date(result.review.at) + '\n' + result.review.note),
          el('details', {}, el('summary', {}, t('Combined changes')), pre(result.stat || '—')),
          result.delta != null && el('details', {}, el('summary', {}, t('Since previous preview')), pre(result.delta || '—')),
          el('details', {}, el('summary', {}, t('Committed instruction fingerprints')), pre(files))));
  }

  function sessionRow(s, unlocks) {
    const d = describe(s);
    return el('button', { className: 'dc-session', onclick: () => open(s.key) },
      el('b', {}, name(s)), small([s.agent, s.branch || s.repo, d.what, s.pr && prLine(s.pr), s.overlap?.file].filter(Boolean).join(' · ')),
      unlocks > 0 && small(t('Unblocks') + ' ' + unlocks),
      (s.dispatch || s.outgoing) && small(dispatchStatus(s.dispatch || s.outgoing)));
  }
  function detail(task, next) {
    const linked = member(task);
    const blocked = !!task.waiting.length;
    return el('div', { className: 'dc-detail' },
      row(title(task.title), btn(t('Edit task'), () => edit(task)), btn(task.done ? t('Reopen') : t('Mark resolved'),
        () => task.done ? submit(task, 'complete') : modal(t('Check before resolving'),
          el('p', {}, t('Resolve this dependency manually? This does not approve tests or merge code.')),
          btn(t('Mark resolved'), () => submit(task, 'complete'), true)), false, (blocked || running(task)) && !task.done)),
      running(task) && small(t('Wait for the active run before resolving this task.')),
      task.criteria && pre(task.criteria),
      next && el('div', { className:'dc-next' },
        el('strong', {}, next.delivery_issue && !next.waiting?.decidable ? t('Check delivery') : describe(next).what),
        small(name(next)), next.delivery_issue && small(dispatchStatus(next.dispatch || next.outgoing)),
        btn(t('Open session') + ' →', () => open(next.key))),
      row(btn(blocked ? t('Start after dependencies') : t('Autonomous delivery'), () => workspace(task, 'auto'), true, !task.cwd || running(task) || task.done),
        btn(t('Start agent'), () => workspace(task, true), false, !task.cwd || blocked || task.done),
        btn(t('Handoff'), () => handoff(task)), btn(t('Combine branches'), () => workspace(task, false), false, !task.cwd)),
      !task.cwd && small(t('Add a local Git folder in Edit task to launch or preview.')),
      task.cwd && small(task.cwd),
      task.deps.length > 0 && row(small(t('Depends on')), task.deps.map(id => btn((task.waiting.includes(id) ? '○ ' : '✓ ') + taskById(id).title,
        () => choose(id)))),
      task.unlocks > 0 && row(small(t('Unblocks') + ' ' + task.unlocks),
        data.tasks.filter(x => !x.done && x.waiting.length === 1 && x.waiting[0] === task.id).map(x => btn(x.title, () => choose(x.id)))),
      ...runs(task).slice().reverse().map(r=>runCard(task,r)),
      box(row(title(t('Decision log')), btn(t('Add decision'), () => {
        const note = area();
        modal(t('Add decision'), label(task.title, note), btn(t('Save'), () => submit(task, 'decision', { note: note.value }), true));
      })), ...task.decisions.slice().reverse().map(d => el('div', {}, small(date(d.at)), pre(d.note)))),
      (task.check || !runs(task).some(r=>r.auto)) && box(title(t('Delivery evidence')), evidence(task)),
      box(title(t('Linked sessions') + ' · ' + linked.length), ...linked.map(s => sessionRow(s))));
  }
  function choose(id) { selected = id; paint(); }
  function paint() {
    if (root.hidden) return;
    const matches = x => x.join(' ').toLowerCase().includes(filter());
    const tasks = data.tasks.filter(x => matches([x.title, x.criteria, x.cwd, ...member(x).map(name)]))
      .sort((a,b) => Number(a.done)-Number(b.done) || Number(!!a.waiting.length)-Number(!!b.waiting.length) ||
        b.unlocks-a.unlocks || a.updated-b.updated);
    const task = tasks.find(x => x.id === selected) || tasks[0];
    if (task) selected = task.id;
    // The list holds only summaries of other tasks' runs; fetch this one's history once.
    if (task && data.focus !== task.id && fetching !== task.id) { fetching = task.id; refresh(); }
    const visible = sessions().filter(s => matches([name(s), s.agent, s.branch, s.cwd, s.repo, s.host,
      s.pr?.title, s.pr && '#' + s.pr.number, s.waiting?.detail, s.last_prompt, s.last_message, s.dispatch?.text]));
    const urgent = new Map(queue().map((k, i) => [k,i]));
    const impact = new Map();
    const tracked = new Map();
    for (const x of tasks) for (const k of keys(x)) if (!tracked.has(k)) tracked.set(k,x.id);
    for (const x of data.tasks) if (!x.waiting.length && x.unlocks) {
      for (const k of keys(x)) impact.set(k, Math.max(impact.get(k) || 0, x.unlocks));
    }
    const issue = s => !s.snoozed && s.delivery_issue;
    const needs = s => urgent.has(s.key) && s.state !== 'review';
    const review = s => urgent.has(s.key) && s.state === 'review';
    const lanes = [
      ['all', t('All sessions'), () => true], ['needs',t('Needs you'), needs],
      ['issue',t('Check delivery'),issue], ['review',t('To review'),review],
    ];
    const counts = lanes.map(([, , predicate]) => visible.filter(predicate).length);
    const priority = s => needs(s) && s.waiting?.decidable ? 0 : needs(s) ? 1 : issue(s) ? 2 : review(s) ? 3 : 4;
    const rank = (a,b) => priority(a)-priority(b) ||
      Number(!!b.waiting?.risky)-Number(!!a.waiting?.risky) ||
      (impact.get(b.key) || 0)-(impact.get(a.key) || 0) || (urgent.get(a.key) || 0)-(urgent.get(b.key) || 0);
    const ranked = visible.filter(lanes.find(([id]) => lane === id)[2]).sort(rank);
    const next = task && !task.done && member(task).filter(s => priority(s) < 4).sort(rank)[0];
    const progress = x => {
      if (x.done) return t('Resolved');
      const scheduled = runs(x).find(r=>r.schedule);
      if (scheduled) return state(scheduled.schedule.kind);
      if (x.waiting.length) return t('Blocked') + ' · ' + x.waiting.length;
      const linked = member(x);
      if (linked.some(issue)) return t('Check delivery');
      if (linked.some(needs)) return t('Needs you');
      if (running(x) || linked.some(s => s.state === 'working')) return t('In progress');
      const last = runs(x).at(-1);
      if (last?.status === 'paused') return t('Paused');
      if (last?.status === 'failed') return t('Run failed');
      if (last?.status === 'unknown') return t('Check run status');
      if (last?.status === 'exited' || linked.some(review)) return t('To review');
      return t('Ready to start');
    };
    const labels = tasks.map(progress);
    const sig = JSON.stringify([selected, filter(), error, lane, counts, labels, next?.key, urgent.size, limit, ranked.length,
      [...ranked.slice(0,limit), ...(task ? member(task) : [])].map(s => [s.key,s.title,s.state,s.since,s.branch,s.pr,s.dispatch,s.waiting,s.delivery_issue,s.overlap?.file,s.trust,s.snoozed])]);
    if (sig === signature) return;
    signature = sig;
    const focus = root.contains(document.activeElement) && [...root.querySelectorAll('button')].indexOf(document.activeElement);
    const expanded = new Set([...root.querySelectorAll('details[open] summary')].map(s => s.textContent));
    const waiting = tasks.filter(x => !x.done && x.waiting.length).length;
    root.replaceChildren(
      row(el('h2', {}, t('Delivery center')), small([t('Execution slots')+' '+(data.slots?.used ?? 0)+'/'+(data.slots?.total ?? 8),t('Scheduled')+' '+data.runs.filter(r=>r.schedule).length,t('Blocked') + ' ' + waiting, t('In queue') + ' ' + urgent.size].join('   /   ')),
        btn(t('Refresh'), () => refresh()), btn(t('Clean up worktrees'), () => cleanup()), btn('+ ' + t('New task'), () => edit(), true)),
      error && el('p', { role: 'alert' }, t(error)),
      el('div', { className:'dc-row dc-lanes' },
        ...lanes.map(([id,label], i) => el('button', { ariaPressed:String(id === lane),
          onclick:() => { lane = id; limit = 50; paint(); root.scrollTop = 0; } }, label, ' ', el('b', {}, counts[i]))),
        ranked.length > 0 && priority(ranked[0]) < 4 && btn(t('Open first') + ' →', () => open(ranked[0].key))),
      el('div', { className: 'dc-grid' },
        box(title(t('Tasks') + ' · ' + tasks.length),
          ...tasks.map((x,i) => el('button', { className: 'dc-task', ariaPressed: String(x.id === selected), onclick: () => choose(x.id) },
            el('b', {}, x.title), small(labels[i] + (x.unlocks ? ' · ' + t('Unblocks') + ' ' + x.unlocks : '')))),
          !tasks.length && small(t('Create a task or link a session to start.'))),
        task ? detail(task, next) : box(title(t('Start from your current work')),
          el('p', {}, t('Set a goal, link existing sessions and record what counts as done.')),
          btn(t('New task'), () => edit(), true)),
        box(title(t('Session inbox') + ' · ' + ranked.length),
          !ranked.length && small(t('No sessions match this filter.')),
          ...ranked.slice(0,limit).map(s => row(sessionRow(s, impact.get(s.key)), tracked.has(s.key)
            ? btn(t('View task'), () => choose(tracked.get(s.key))) : btn(t('Track'), () => edit(null, s)))),
          ranked.length > limit && btn(t('Show more sessions'), () => { limit += 50; paint(); }))));
    root.dataset.focused = String(lane !== 'all');
    for (const s of root.querySelectorAll('details summary')) if (expanded.has(s.textContent)) s.parentElement.open = true;
    if (focus !== false) root.querySelectorAll('button')[focus]?.focus({ preventScroll: true });
  }
  return { paint, refresh };
}
