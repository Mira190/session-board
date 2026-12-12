import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../src/store.js';
import { createHub } from '../src/hub.js';
import { deliveryCenter } from '../src/delivery.js';
import { inspect, preview, fresh } from '../src/workspaces.js';

const tmp = () => mkdtempSync(join(tmpdir(), 'board delivery '));
const edit = (title, deps = [], cwd = '') => ({ action: 'edit', title, criteria: '', cwd, deps, keys: [] });
function gitFixture() {
  const cwd = tmp();
  const git = (...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org', ...args], { cwd, encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }).trim();
  const commit = (name, value) => {
    writeFileSync(join(cwd, name), value + '\n');
    git('add', name);
    git('commit', '-m', value);
  };
  git('init','-b','main');
  commit('AGENTS.md', 'baseline');
  for (const [branch,file] of [['api','AGENTS.md'], ['ui','ui.txt'], ['other','AGENTS.md']]) {
    git('checkout','-b',branch,'main');
    commit(file, branch);
  }
  git('checkout','main');
  writeFileSync(join(cwd, 'mine'), 'untouched');
  return { cwd, git, commit };
}

test('delivery API rejects cycles and stale writers, counts only directly released tasks', async t => {
  const h = createHub();
  t.after(() => h.close());
  const { port } = await h.listen(0, '127.0.0.1');
  const url = 'http://127.0.0.1:' + port + '/api/delivery';
  const post = body => fetch(url, { method: 'POST', headers: { origin:new URL(url).origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const a = await (await post(edit('a'))).json();
  const b = await (await post(edit('b',[a.id]))).json();
  await post(edit('c',[a.id,b.id]));
  assert.equal((await (await fetch(url)).json()).tasks[0].unlocks, 1);
  assert.equal((await post({ ...a, ...edit('a',[b.id]) })).status, 400);
  assert.equal((await post({ ...b, action:'complete' })).status, 409);
  assert.equal((await post({ ...a, action:'complete' })).status, 200);
  assert.equal((await post({ ...a, action:'complete' })).status, 409);
  assert.equal((await (await fetch(url)).json()).tasks.find(task => task.id === b.id).unlocks, 1);
});

test('dispatch binds content, prevents concurrent retries and survives restart', async () => {
  const path = join(tmp(), 'db');
  let store = new Store(path);
  let center = deliveryCenter(store, () => {}, () => true, Date.now);
  const task = await center.action(edit('goal'));
  let count = 0;
  const send = () => ++count;
  const first = center.dispatch('one',['target','text'],send);
  await assert.rejects(center.dispatch('one',['target','text'],send), /uncertain/);
  await first;
  await assert.rejects(center.dispatch('two',[],async () => { throw Error('crash'); }));
  store.close();
  store = new Store(path);
  center = deliveryCenter(store, () => {}, () => true, Date.now);
  assert.equal(center.snapshot().tasks[0].id, task.id);
  assert.equal(await center.dispatch('one',['target','text'],send),1);
  await assert.rejects(center.dispatch('one',['another','text'],send), /different/);
  await assert.rejects(center.dispatch('two',[],send), /uncertain/);
  assert.equal(count,1);
  store.close();
});

test('ordered merge finds conflict after clean prefix, records context and invalidates evidence', async t => {
  const { cwd, git, commit } = gitFixture();
  const store = new Store();
  t.after(() => store.close());
  const center = deliveryCenter(store, () => {}, () => true, Date.now, {
    testTree: async ({tree}) => {
      commit('new.txt','moved');
      return { tree, status:'passed' };
    },
  });
  const task = await center.action(edit('combined',[],cwd));
  const refs = ['main','api','ui'];
  const checked = await center.action({ ...task, action:'preview', refs });
  assert.equal(checked.check.steps.length,2);
  assert.match(checked.check.stat,/ui.txt/);
  assert.notEqual(checked.check.context[0].files,checked.check.context[1].files);
  assert.equal(await fresh(checked.check),true);
  const result = await preview(cwd,[...refs,'other']);
  assert.equal(result.conflict,'other');
  assert.match(result.details,/AGENTS.md/);
  assert.equal(git('branch','--show-current'),'main');
  assert.equal(readFileSync(join(cwd,'mine'),'utf8'),'untouched');
  const tested = await center.action({ ...checked, action:'test', confirm:true });
  assert.equal(tested.check.test.stale,true);
  const transfer = await center.action({ ...tested, action:'handoff' });
  assert.equal(transfer.format,'session-board/handoff-v1');
  assert.equal(transfer.workspace.dirty,true);
  assert.equal(transfer.candidate.freshAtExport,false);
  assert.equal(await fresh(checked.check),false);
  await assert.rejects(center.action({ ...tested, action:'review', note:'old', verdict:'pass' }), /Stale/);
  const next = await center.action({ ...tested, action:'preview', refs });
  assert.match(next.check.delta,/new.txt/);
  const reviewed = await center.action({ ...next, action:'review', note:'checked manually', verdict:'pass' });
  assert.equal(reviewed.check.review.verdict,'pass');
  const changed = await center.action({ ...reviewed, action:'edit', criteria:'new requirements' });
  assert.equal(changed.check,null);
  await assert.rejects(preview(cwd,['main','--all']), /unavailable/);
});

test('launch pins base, preflights provider, keeps worktree isolated and records completion', async t => {
  let finish;
  const { cwd, git } = gitFixture();
  const store = new Store();
  t.after(() => store.close());
  const center = deliveryCenter(store, () => {}, () => true, Date.now, {
    checkProvider: async agent => { if (agent !== 'codex') throw Error('missing'); },
    startAgent: (agent, prompt, folder, done) => {
      assert.equal(prompt,'implement');
      assert.notEqual(folder,cwd);
      finish = done;
    },
  });
  const task = await center.action(edit('run',[],cwd));
  const req = { ...task, action:'launch', base:'main', sha:(await inspect(cwd)).tips.main, agent:'codex', prompt:'implement', trusted:true };
  await assert.rejects(center.action({ ...req, agent:'other' }),/missing/);
  await assert.rejects(center.action({ ...req, agent:'agy', review:true }),/read-only/);
  await assert.rejects(center.action({ ...req, trusted:false }),/Confirm/);
  assert.equal(center.snapshot().runs.length,0);
  const job = await center.action(req);
  await assert.rejects(center.action({ ...task, rev:task.rev+1, action:'complete' }),/still running/);
  finish(true,'finished');
  assert.equal(center.snapshot().runs[0].status,'exited');
  assert.ok(git('worktree','list').includes(job.name));
  await assert.rejects(center.action(req),/changed/);
  const publish = fields => center.action({ action: 'publication', id: task.id, rev: task.rev + 1, run: job.id, ...fields });
  const original = await publish();
  writeFileSync(join(job.folder, 'new file.txt'), 'review first');
  await assert.rejects(publish({ operation: 'add', revision: original.revision, file: 'new file.txt' }), /changed/);
  const pending = await publish();
  assert.deepEqual(pending.untracked, ['new file.txt']);
  writeFileSync(join(job.folder, 'new file.txt'), 'review first, again');
  await assert.rejects(publish({ operation:'add', revision:pending.revision, file:'new file.txt' }), /changed/);
  await publish({ operation:'add', revision:(await publish()).revision, file:'new file.txt' });
  const staged = await publish();
  assert.match(staged.diff, /review first/);
  git('config','user.name','Test');
  git('config','user.email','test@example.org');
  await publish({ operation:'commit', revision:staged.revision, message:'reviewed' });
  const committed = await publish();
  assert.equal(committed.dirty,false);
  assert.match(committed.changes,/new file.txt/);
  await assert.rejects(publish({ operation:'push', revision:committed.revision }),/GitHub origin/);
  assert.equal(git('rev-parse','HEAD'), req.sha);
});
