// Round 15: cleaning up the worktrees the board left behind.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, existsSync, realpathSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../src/store.js';
import { deliveryCenter } from '../src/delivery.js';
import { newWorkspace, leftovers, removeLeftover } from '../src/workspaces.js';

// Each repository in a folder of its own, so its worktrees (made beside it) stay inside the test's folder.
function repo() {
  const cwd = join(realpathSync(mkdtempSync(join(tmpdir(), 'board r15 '))), 'app');
  execFileSync('git', ['init', '-q', '-b', 'main', cwd]);
  const git = (dir, ...args) => execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=t@example.org', ...args], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  writeFileSync(join(cwd, 'a.txt'), 'a\n');
  git(cwd, 'add', 'a.txt');
  git(cwd, 'commit', '-q', '-m', 'base');
  const head = git(cwd, 'rev-parse', 'HEAD');
  const make = () => newWorkspace(cwd, 'main', head);
  const commitIn = (folder, name) => { writeFileSync(join(folder, name), name + '\n'); git(folder, 'add', name); git(folder, 'commit', '-q', '-m', name); return git(folder, 'rev-parse', 'HEAD'); };
  const branchExists = (name) => { try { git(cwd, 'rev-parse', '--verify', '-q', 'refs/heads/' + name); return true; } catch { return false; } };
  return { cwd, git, make, commitIn, branchExists };
}

test('only worktrees the board made are listed, with what removing each would lose', async () => {
  const r = repo();
  const clean = await r.make();
  const committed = await r.make();
  const dirty = await r.make();
  const kept = await r.make();
  r.commitIn(committed.folder, 'b.txt');
  writeFileSync(join(dirty.folder, 'draft.txt'), 'not committed\n');
  const shared = r.commitIn(kept.folder, 'c.txt');
  r.git(r.cwd, 'branch', 'keep-this', shared); // the same commit is also on a branch of the person's
  // The person's own worktrees are never listed, even on a branch named like the board's.
  r.git(r.cwd, 'worktree', 'add', '-q', '-b', 'mine', join(dirname(r.cwd), 'mine'));
  r.git(r.cwd, 'worktree', 'add', '-q', '-b', 'session-board/00000000-0000-0000-0000-000000000000', join(dirname(r.cwd), 'lookalike'));

  const list = await leftovers(r.cwd);
  const by = Object.fromEntries(list.map((w) => [w.folder, w]));
  assert.deepEqual(Object.keys(by).sort(), [clean, committed, dirty, kept].map((w) => w.folder).sort());
  assert.deepEqual([by[clean.folder].dirty, by[clean.folder].only], [0, 0]);
  assert.deepEqual([by[committed.folder].dirty, by[committed.folder].only], [0, 1]);
  assert.equal(by[dirty.folder].dirty, 1);
  assert.equal(by[kept.folder].only, 0, 'a commit that is also on another branch is not lost');
});

test('removing keeps uncommitted work, in-use folders and commits found nowhere else', async () => {
  const r = repo();
  const clean = await r.make();
  const committed = await r.make();
  const dirty = await r.make();
  const busy = await r.make();
  const tip = r.commitIn(committed.folder, 'b.txt');
  writeFileSync(join(dirty.folder, 'draft.txt'), 'not committed\n');
  const list = Object.fromEntries((await leftovers(r.cwd)).map((w) => [w.folder, w]));
  const inUse = (f) => f === busy.folder;

  // A clean one: folder and branch go.
  assert.deepEqual(await removeLeftover(r.cwd, list[clean.folder], inUse), { folder: clean.folder, result: 'removed', branch: 'deleted', name: clean.name });
  assert.equal(existsSync(clean.folder), false);
  assert.equal(r.branchExists(clean.name), false);

  // Commits only here: the folder goes, the branch with them stays.
  const out = await removeLeftover(r.cwd, list[committed.folder], inUse);
  assert.deepEqual([out.result, out.branch, out.only], ['removed', 'kept', 1]);
  assert.equal(existsSync(committed.folder), false);
  assert.equal(r.git(r.cwd, 'rev-parse', committed.name), tip);

  // Uncommitted changes, and a folder still in use: nothing happens.
  assert.equal((await removeLeftover(r.cwd, list[dirty.folder], inUse)).result, 'dirty');
  assert.equal(existsSync(join(dirty.folder, 'draft.txt')), true);
  assert.equal((await removeLeftover(r.cwd, list[busy.folder], inUse)).result, 'in-use');
  assert.equal(existsSync(busy.folder), true);

  // Something changed after the list was shown: kept.
  r.commitIn(busy.folder, 'late.txt');
  assert.equal((await removeLeftover(r.cwd, list[busy.folder], () => false)).result, 'changed');
  assert.equal(existsSync(busy.folder), true);
  // A folder someone deleted by hand: Git's note of it goes, and so does its empty branch.
  const lost = await r.make();
  rmSync(lost.folder, { recursive: true, force: true });
  const gone = (await leftovers(r.cwd)).find((w) => w.folder === lost.folder);
  assert.equal(gone.exists, false);
  assert.equal((await removeLeftover(r.cwd, gone)).result, 'removed');
  assert.equal((await leftovers(r.cwd)).some((w) => w.folder === lost.folder), false);
  assert.equal(r.branchExists(lost.name), false);
  // Not one of the board's: nothing to remove.
  assert.equal((await removeLeftover(r.cwd, { folder: r.cwd, head: list[busy.folder].head })).result, 'gone');
});

test('the delivery center lists leftovers of its tasks and removes only what was ticked, after a confirm', async () => {
  const r = repo();
  const store = new Store(join(mkdtempSync(join(tmpdir(), 'board r15 db ')), 'db'));
  const center = deliveryCenter(store, () => {}, () => true, Date.now);
  await center.action({ action: 'edit', title: 'goal', criteria: '', cwd: r.cwd, deps: [], keys: [] });
  const a = await r.make();
  const b = await r.make();
  const used = await r.make();
  // A session on this machine still working in one of them.
  store.append({ type: 'session.started', agent: 'claude', session_id: 's1', ts: Date.now(), host: 'laptop', cwd: join(used.folder, 'src'), data: {} });

  const { items } = await center.action({ action: 'leftovers' });
  const by = Object.fromEntries(items.map((w) => [w.folder, w]));
  assert.equal(items.length, 3);
  assert.equal(by[a.folder].keep, null);
  assert.equal(by[used.folder].keep, 'in-use');

  await assert.rejects(center.action({ action: 'cleanup', items: [{ folder: a.folder, head: by[a.folder].head }] }), /Confirm/);
  assert.equal(existsSync(a.folder), true);
  const { results } = await center.action({ action: 'cleanup', confirm: true, items: [a, used].map((w) => ({ folder: w.folder, head: by[w.folder].head })) });
  assert.deepEqual(results.map((x) => x.result), ['removed', 'in-use']);
  assert.equal(existsSync(a.folder), false);
  assert.equal(existsSync(b.folder), true, 'not ticked, not touched');
  assert.equal(existsSync(used.folder), true);
  await center.close();
  store.close();
});
