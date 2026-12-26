import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { pipeline } from 'node:stream/promises';
import { createInterface } from 'node:readline';
import { isAbsolute, dirname, join, basename, relative, sep } from 'node:path';
import { lstat, readlink, realpath, mkdtemp, unlink, rmdir, readFile, readdir, rm, symlink, mkdir, copyFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { agy, agentEnv, deliveryEnv, viaShell } from './connections.js';
import { home, privateDir } from './endpoint.js';

// Where test copies and temporary indexes go: a folder of this user's own.
// Under the shared /tmp, Node looked for packages up to /tmp/node_modules,
// which any user of the machine can create, so a test run could load (and
// run) another user's code, or be made to pass.
export const scratch = () => privateDir(join(home(), 'tmp'));

const exec = promisify(execFile);
export const gitEnv = { ...agentEnv('git'), GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0',
  GIT_AUTHOR_NAME: 'Session Board', GIT_COMMITTER_NAME: 'Session Board',
  GIT_AUTHOR_EMAIL: 'preview@localhost', GIT_COMMITTER_EMAIL: 'preview@localhost' };
const env = gitEnv;
export const SAFE = ['-c', 'core.hooksPath=' + (process.platform === 'win32' ? 'NUL' : '/dev/null'), '-c', 'core.fsmonitor=false'];
const gitWith = async (extra, cwd, ...args) => (await exec('git', [...SAFE, ...args],
  { cwd, env: { ...env, ...extra }, windowsHide: true, timeout: 30000, maxBuffer: 2 << 20 })).stdout.trimEnd();
const git = (cwd, ...args) => gitWith({}, cwd, ...args);
// For output that can be large (a review of many files): more room, and a
// sentence instead of Node's "maxBuffer length exceeded".
const BIG = 64 << 20;
const gitBig = async (extra, cwd, ...args) => {
  try {
    return (await exec('git', [...SAFE, ...args], { cwd, env: { ...env, ...extra }, windowsHide: true, timeout: 120000, maxBuffer: BIG })).stdout.trimEnd();
  } catch (err) {
    if (err.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw new Error('The changes in this worktree are too large to review here (over 64 MB of diff). Review and commit them in Git.');
    throw err;
  }
};
// Content hashes of many files in one git process (one per file took minutes
// for a few thousand). -> hashes in the order given.
function hashFiles(extra, cwd, files) {
  if (!files.length) return Promise.resolve([]);
  return new Promise((resolve, reject) => {
    const child = spawn('git', [...SAFE, 'hash-object', '--no-filters', '--stdin-paths'], { cwd, env: { ...env, ...extra }, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (d) => { out += d; });
    child.stderr.setEncoding('utf8').on('data', (d) => { err = (err + d).slice(-2000); });
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve(out.trim().split('\n')) : reject(new Error(err.trim() || 'git hash-object failed')));
    child.stdin.on('error', () => {});
    child.stdin.end(files.join('\n') + '\n');
  });
}
// Past this many new files, a review here would be unreadable anyway.
export const UNTRACKED_MAX = 5000;

// The git directory a run's worktree really belongs to, found from the
// repository it was made from and never from the worktree itself. An agent
// working there can replace its .git with one of its own whose config runs a
// command of its choosing (a filter, a pager, an ssh command); every git call
// the board makes in a worktree goes through this, so it never reads that.
export async function worktreeGit(run) {
  if (!run?.folder || !run.name?.startsWith('session-board/')) throw new Error('Worktree or branch changed');
  const folder = await realpath(run.folder);
  const repo = run.repo || folder.replace(/-sb-[0-9a-f]{12}$/, '');
  if (repo === folder) throw new Error('Worktree or branch changed');
  const common = await realpath(await git(await repository(repo), 'rev-parse', '--path-format=absolute', '--git-common-dir'));
  const own = join(folder, '.git');
  for (const id of await readdir(join(common, 'worktrees')).catch(() => [])) {
    const dir = join(common, 'worktrees', id);
    const back = (await readFile(join(dir, 'gitdir'), 'utf8').catch(() => '')).trim();
    if (back && (back === own || (basename(back) === '.git' && await realpath(dirname(back)).catch(() => null) === folder))) {
      const pin = { GIT_DIR: dir, GIT_WORK_TREE: folder };
      if (await gitWith(pin, folder, 'symbolic-ref', '--short', 'HEAD').catch(() => null) !== run.name) throw new Error('Worktree or branch changed');
      return { folder, dir, pin, git: (...args) => gitWith(pin, folder, ...args) };
    }
  }
  throw new Error('Worktree or branch changed');
}

export async function repository(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || /^[\\/]{2}/.test(path)) throw new Error('Local absolute path required');
  const cwd = await realpath(path);
  return realpath(await git(cwd, 'rev-parse', '--show-toplevel'));
}

export async function inspect(path) {
  const cwd = await repository(path);
  const refs = await git(cwd, 'for-each-ref', '--format=%(refname:strip=2) %(objectname)', 'refs/heads');
  const tips = Object.fromEntries(refs.split('\n').filter(Boolean).map(line => line.split(' ')));
  const current = await git(cwd, 'branch', '--show-current');
  const dirty = !!await git(cwd, 'status', '--porcelain');
  return { cwd, branches: Object.keys(tips), current, dirty, tips };
}

async function inputs(cwd, refs) {
  if (!Array.isArray(refs) || refs.length < 2 || refs.length > 32 || new Set(refs).size !== refs.length ||
      refs.some(r => typeof r !== 'string' || !r || r.length > 512)) throw new Error('Choose a base and 1–31 distinct local branches');
  const { branches, tips } = await inspect(cwd);
  if (!refs.every(r => branches.includes(r))) throw new Error('Branch unavailable');
  return refs.map(name => ({ name, sha: tips[name] }));
}

async function changesSince(cwd, from, to) {
  return git(cwd, 'diff', '--no-ext-diff', '--no-textconv', '--stat', from, to, '--');
}

export async function preview(path, refs, previous) {
  const cwd = await repository(path);
  const versions = await inputs(cwd, refs);
  let tip = versions[0].sha;
  const steps = [];
  for (const { name, sha } of versions.slice(1)) {
    let tree;
    try {
      tree = await git(cwd, 'merge-tree', '--write-tree', '--name-only', tip, sha);
    } catch (err) {
      if (err.code !== 1 || !/^[a-f0-9]{40,64}\n/.test(err.stdout || '')) throw err;
      return { cwd, versions, steps, conflict: name, details: err.stdout.slice(0, 5000) };
    }
    if (!/^[a-f0-9]{40,64}$/.test(tree)) throw new Error('Unexpected Git merge result');
    steps.push({ name, tree });
    // Unreferenced parents let the next merge use the correct common ancestor.
    tip = await git(cwd, 'commit-tree', tree, '-p', tip, '-p', sha, '-m', 'Session Board preview');
  }
  const tree = steps.at(-1).tree;
  const stat = await changesSince(cwd, versions[0].sha, tree);
  const delta = previous?.tree && previous.cwd === cwd
    ? await changesSince(cwd, previous.tree, tree).catch(() => null) : null;
  const context = [];
  for (const { name, sha } of [...versions, { name: '∑', sha: tree }]) {
    const files = await git(cwd, 'ls-tree', sha, '--', 'AGENTS.md', 'CLAUDE.md', 'GEMINI.md', '.cursor/rules', '.claude/rules');
    context.push({ name, files });
  }
  return { cwd, versions, steps, tree, stat: stat.slice(0, 12000), delta: delta?.slice(0, 12000) ?? null, context };
}

export async function fresh(result) {
  const current = await inputs(result.cwd, result.versions.map(v => v.name));
  if (JSON.stringify(current) !== JSON.stringify(result.versions)) return false;
  if (!result.tree) return !!result.conflict;
  return result.tree === result.steps.at(-1)?.tree && await git(result.cwd, 'cat-file', '-t', result.tree) === 'tree';
}

export async function dockerRuntime() {
  const context = await exec('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], { timeout: 8000, windowsHide: true });
  const endpoint = context.stdout.trim();
  if (!/^(unix|npipe):\/\//.test(endpoint)) throw new Error('Local Docker engine required');
  const image = 'node:22-bookworm-slim';
  const docker = ['--host', endpoint];
  const { stdout } = await exec('docker', [...docker, 'image', 'inspect', '--format', '{{.Id}}', image], { timeout: 10000, windowsHide: true });
  const imageId = stdout.trim();
  if (!/^sha256:[a-f0-9]{64}$/.test(imageId)) throw new Error('Local Node image unavailable');
  return { docker, imageId };
}

// Run a command in its own process group and stop the whole group, children
// included, on timeout or when the signal fires. Output is capped, never fatal.
export function grouped(cmd, args, { cwd, env: childEnv, timeout, signal, cap = 4 << 20, input = false, shell = false }) {
  const child = spawn(cmd, args, { cwd, env: childEnv, shell, windowsHide: true, detached: process.platform !== 'win32', stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
  const out = { stdout: '', stderr: '' };
  for (const key of ['stdout', 'stderr']) child[key].on('data', d => { out[key] = (out[key] + d).slice(-cap); });
  const alive = () => child.exitCode === null && child.signalCode === null;
  const send = (sig) => { try { process.kill(-child.pid, sig); } catch { child.kill(sig); } };
  let force;
  const kill = () => {
    if (!alive() || force) return;
    if (process.platform === 'win32') { force = true; spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () => {}); return; }
    // Ask first, so git can undo what it started; then make sure.
    send('SIGTERM');
    force = setTimeout(() => alive() && send('SIGKILL'), 2000);
    force.unref();
  };
  const timer = setTimeout(kill, timeout);
  signal?.addEventListener('abort', kill, { once: true });
  if (signal?.aborted) kill();
  const done = new Promise(ok => {
    child.on('error', err => { out.stderr += '\n' + err.message; });
    child.on('close', (code, sig) => {
      clearTimeout(timer);
      if (force && force !== true) clearTimeout(force);
      // The leader is gone; whatever it started in the background may not be,
      // and it must not go on changing files after the result is in.
      if (process.platform !== 'win32') { try { process.kill(-child.pid, 'SIGKILL'); } catch {} }
      signal?.removeEventListener('abort', kill);
      ok({ ...out, code, signal: sig, aborted: !!signal?.aborted });
    });
  });
  return { child, done, kill };
}

// Run a command whose stdout is piped somewhere else. Only the tail of stderr is kept.
function streamed(cmd, args, { cwd, env: childEnv, timeout }) {
  const child = spawn(cmd, args, { cwd, env: childEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', d => { stderr = (stderr + d).slice(-4000); });
  const timer = setTimeout(() => child.kill(), timeout);
  const done = new Promise((ok, fail) => {
    child.on('error', err => { clearTimeout(timer); fail(err); });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (code === 0) ok();
      else fail(Object.assign(new Error(stderr.trim() || `${cmd} ${signal ? 'killed by ' + signal : 'exited ' + code}`), { code, signal }));
    });
  });
  return { child, done };
}

// The board runs `node --test` and nothing else. In a project whose tests use
// Jest, Mocha or Vitest, that run finds no real test (or only a helper under
// test/ that loads and exits), and "# pass 1" was taken for passing tests.
// -> null when the tree is a node:test project, or why it is not.
export async function notNodeTest(cwd, tree, pin = {}) {
  let script = null;
  try { script = JSON.parse(await gitWith(pin, cwd, 'show', `${tree}:package.json`))?.scripts?.test ?? null; } catch { /* no package.json */ }
  if (typeof script === 'string' && script.trim() && !/(^|[\s;&|])node\b[^;&|]*--test\b/.test(script))
    return `This project runs its tests with "${script.slice(0, 200)}". The board can only run node:test suites, so there is no test evidence here; run them yourself.`;
  const uses = await gitWith(pin, cwd, 'grep', '-l', '-I', '-E', `from ['"]node:test['"]|require\\(['"]node:test['"]\\)`, tree, '--').catch(() => '');
  if (!uses.trim()) return 'No file in this tree uses node:test, so the board has no tests to run here.';
  return null;
}

// Stream a Git export into an ephemeral container. No host mount, credentials or dependency downloads.
export async function testTree({ cwd, tree, pin = {}, signal }) {
  const why = await notNodeTest(cwd, tree, pin);
  if (why) return { status: 'unsupported', output: why, tree };
  const { docker, imageId } = await dockerRuntime();
  const timeout = 125000;
  const name = 'session-board-test-' + randomUUID().slice(0, 12);
  // Streamed, never buffered: a repository's tar can be far bigger than any sane maxBuffer.
  const archive = streamed('git', [...SAFE, 'archive', '--format=tar', tree], { cwd, env: { ...env, ...pin }, timeout });
  const runner = grouped('docker', [...docker, 'run', '--rm', '-i', '--name', name, '--pull=never', '--network=none', '--read-only',
    '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=128', '--memory=1g', '--cpus=2',
    '--tmpfs', '/tmp:rw,exec,size=512m', '--user=node', '--workdir=/tmp', imageId,
    'sh', '-c', 'mkdir repo && cd repo && tar -xf - && timeout 90 node --test --test-reporter=tap'], { env: process.env, timeout, signal, input: true });
  // Stopping the docker client does not stop the container, so remove it by name.
  const removeContainer = () => { exec('docker', [...docker, 'rm', '-f', name], { timeout: 15000, windowsHide: true }).catch(() => {}); };
  signal?.addEventListener('abort', removeContainer, { once: true });
  const [source, run, stream] = await Promise.allSettled([archive.done, runner.done, pipeline(archive.child.stdout, runner.child.stdin)]);
  signal?.removeEventListener('abort', removeContainer);
  const result = run.value;
  if (result.aborted) throw Object.assign(new Error('Tests stopped'), { name: 'AbortError' });
  // A container that failed first breaks the pipe: report the container, not the broken pipe.
  if (result.code === 0) {
    if (source.status === 'rejected') throw source.reason;
    if (stream.status === 'rejected') throw stream.reason;
  }
  const output = (result.stdout + '\n' + result.stderr).slice(-12000);
  const status = result.code === 0 && /^# pass [1-9]/m.test(output) ? 'passed'
    : result.code === 1 && /^# fail [1-9]/m.test(output) ? 'failed' : 'unknown';
  return { status, output, imageId, tree };
}

export async function newWorkspace(path, branch, expected, signal) {
  const cwd = await repository(path);
  const { branches, tips } = await inspect(cwd);
  if (!branches.includes(branch)) throw new Error('Select a base branch');
  const sha = tips[branch];
  if (sha !== expected) throw new Error('Base changed. Refresh before starting');
  const id = randomUUID();
  const folder = join(dirname(cwd), basename(cwd) + '-sb-' + id.slice(0, 12));
  const name = 'session-board/' + id;
  if (await lstat(folder).catch(() => null)) throw new Error('Workspace folder already exists');
  try {
    // Checking out a large repository can take minutes. In a group of its own,
    // so Ctrl-C in the terminal reaches the board, which then stops it cleanly.
    const add = grouped('git', [...SAFE, 'worktree', 'add', '-b', name, folder, sha], { cwd, env, timeout: 600000, signal, cap: 64 << 10 });
    const result = await add.done;
    if (result.aborted) throw Object.assign(new Error('The operation was aborted'), { name: 'AbortError' });
    if (result.code !== 0) throw new Error(result.stderr.trim() || 'git worktree add failed');
  } catch (err) {
    // Git may have made the branch, and written files, before it stopped: leave nothing behind.
    // Twice forced: a checkout stopped part way is still marked locked.
    await git(cwd, 'worktree', 'remove', '--force', '--force', folder).catch(() => {});
    // The folder is new (checked above) and named by us, so what is left is the half-done checkout.
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
    // Where the remove failed (on Windows the stopped checkout can still hold
    // its files for a moment), git keeps the worktree listed as locked, and
    // prune leaves a locked one alone even after its folder is gone.
    await git(cwd, 'worktree', 'unlock', folder).catch(() => {});
    await git(cwd, 'worktree', 'prune').catch(() => {});
    await git(cwd, 'update-ref', '-d', 'refs/heads/' + name, sha).catch(() => {});
    throw err;
  }
  return { folder, name, sha, base: branch, repo: cwd };
}

// Worktrees the board made (newWorkspace) that are still on disk. Only those
// whose branch is session-board/<id> and whose folder is <repo>-sb-<start of
// id> beside the repository: anything else is the user's own. For each: has
// it changes that are not committed (dirty), and how many of its commits are
// on no other branch, remote branch or tag (only), so removing its branch
// would lose them. Git runs in the repository, and in a worktree only with
// its git directory taken from the repository, never from the worktree
// itself (see worktreeGit).
export async function leftovers(path) {
  const cwd = await repository(path);
  const common = await realpath(await git(cwd, 'rev-parse', '--path-format=absolute', '--git-common-dir'));
  const blocks = (await git(cwd, 'worktree', 'list', '--porcelain')).split(/\n\n+/);
  const found = [];
  for (const block of blocks) {
    const line = (k) => block.split('\n').find((l) => l === k || l.startsWith(k + ' '));
    const at = line('worktree')?.slice(9);
    const branch = /^branch refs\/heads\/(session-board\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}))$/.exec(line('branch') || '');
    const head = line('HEAD')?.slice(5);
    if (!at || !branch || !head) continue;
    const listed = at.replace(/\//g, sep);
    if (dirname(listed) !== dirname(cwd) || basename(listed) !== `${basename(cwd)}-sb-${branch[2].slice(0, 12)}`) continue;
    const exists = !!(await lstat(listed).catch(() => null))?.isDirectory();
    const folder = exists ? await realpath(listed) : listed;
    let dirty = null;
    if (exists) {
      const dir = await adminDir(common, folder);
      if (dir) {
        const out = await gitWith({ GIT_DIR: dir, GIT_WORK_TREE: folder }, folder, 'status', '--porcelain', '--untracked-files=normal').catch(() => null);
        if (out != null) dirty = out ? out.split('\n').length : 0;
      }
    } else dirty = 0;
    const only = Number(await git(cwd, 'rev-list', '--count', head, '--not', '--exclude=session-board/*', '--branches', '--remotes', '--tags', 'HEAD').catch(() => NaN));
    found.push({ repo: cwd, folder, name: branch[1], head, exists, locked: !!line('locked'), dirty, only: Number.isFinite(only) ? only : null });
  }
  return found;
}

async function adminDir(common, folder) {
  const own = join(folder, '.git');
  for (const id of await readdir(join(common, 'worktrees')).catch(() => [])) {
    const dir = join(common, 'worktrees', id);
    const back = (await readFile(join(dir, 'gitdir'), 'utf8').catch(() => '')).trim();
    if (back && (back === own || (basename(back) === '.git' && await realpath(dirname(back)).catch(() => null) === folder))) return dir;
  }
  return null;
}

// Why a leftover stays: changes not committed, locked, a session or run still
// in it, or not readable. null: it can go.
export function keepReason(w, busy = () => false) {
  if (w.locked) return 'locked';
  if (w.dirty == null || w.only == null) return 'unknown';
  if (w.dirty > 0) return 'dirty';
  if (busy(w.folder)) return 'in-use';
  return null;
}

// Remove one leftover, checked again now: it must still be listed with the
// same commit the person saw. Its folder goes (git itself refuses if anything
// changed meanwhile); its branch goes too only when every commit on it is also
// somewhere else, otherwise the branch stays and nothing is lost.
export async function removeLeftover(path, { folder, head }, busy = () => false) {
  const w = (await leftovers(path)).find((x) => x.folder === folder);
  if (!w) return { folder, result: 'gone' };
  if (w.head !== head) return { folder, result: 'changed' };
  const keep = keepReason(w, busy);
  if (keep) return { folder, result: keep };
  try {
    if (w.exists) await git(w.repo, 'worktree', 'remove', folder);
    else await git(w.repo, 'worktree', 'prune');
  } catch (err) {
    return { folder, result: 'refused', error: String(err.stderr || err.message || err).trim().slice(0, 300) };
  }
  if (w.only > 0) return { folder, result: 'removed', branch: 'kept', name: w.name, only: w.only };
  const deleted = await git(w.repo, 'update-ref', '-d', 'refs/heads/' + w.name, head).then(() => true, () => false);
  return { folder, result: 'removed', branch: deleted ? 'deleted' : 'kept', name: w.name };
}

// Undo a newWorkspace whose run never started. Git refuses if anything was written there.
export async function dropWorkspace(path, { folder, name, sha }) {
  if (!name?.startsWith('session-board/')) return;
  const cwd = await repository(path);
  await git(cwd, 'worktree', 'remove', folder);
  await git(cwd, 'update-ref', '-d', 'refs/heads/' + name, sha);
}

// Build an immutable candidate from the working files without disturbing the user's index.
export async function candidate(run, includeDiff = false) {
  const wt = await worktreeGit(run);
  const head = await wt.git('rev-parse', '--verify', 'HEAD');
  const dir = await mkdtemp(join(scratch(), 'sb-index-'));
  const index = join(dir, 'index');
  const isolated = async args => (await gitWith({ ...wt.pin, GIT_INDEX_FILE:index }, wt.folder, ...args)).trim();
  try {
    await isolated(['read-tree','HEAD']);
    await isolated(['add','-A','--','.']);
    const tree = await isolated(['write-tree']);
    const changes = await wt.git('diff', '--no-ext-diff', '--no-textconv', '--stat', run.sha, tree, '--');
    const result = { tree, head, changes:changes.slice(-4000) };
    if (includeDiff) {
      const patch = await wt.git('diff','--no-ext-diff','--no-textconv','--no-color',run.sha,tree,'--')
        .catch(err => { if (err.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw err; });
      if (patch && patch.length <= 32000 && !/^Binary files .* differ$/m.test(patch)) result.patch = patch;
    }
    return result;
  } finally {
    await unlink(index).catch(() => {});
    await rmdir(dir).catch(() => {});
  }
}

// Run the project's tests on exactly the given tree, in a fresh copy outside the
// worktree, so files the agent left there but Git ignores (build output, .env,
// stray fixtures) can't make a candidate pass. Installed dependencies are the one
// exception: the worktree's node_modules is linked in when the tree has none.
export async function localTests(run, tree, signal) {
  const wt = await worktreeGit(run);
  const why = await notNodeTest(wt.folder, tree, wt.pin);
  if (why) return { status: 'unsupported', output: why };
  const dir = await mkdtemp(join(scratch(), 'sb-test-'));
  const root = join(dir, 'repo');
  const pin = { ...wt.pin, GIT_INDEX_FILE: join(dir, 'index') };
  try {
    await gitWith(pin, wt.folder, 'read-tree', tree);
    await exec('git', [...SAFE, 'checkout-index', '-a', '--prefix=' + root.replaceAll('\\', '/') + '/'],
      { cwd: wt.folder, env: { ...env, ...pin }, windowsHide: true, timeout: 600000, maxBuffer: 2 << 20, signal });
    if (!await lstat(join(root, 'node_modules')).catch(() => null)) await linkDeps(join(wt.folder, 'node_modules'), join(root, 'node_modules'), wt.folder, root);
    const testEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) =>
      /^(path|systemroot|windir|pathext|comspec|temp|tmp|tmpdir|home|userprofile|localappdata|appdata|lang|tz)$/i.test(k)));
    const result = await grouped(process.execPath, ['--test','--test-reporter=tap'], { cwd: root, env: testEnv, timeout: 120000, signal }).done;
    if (result.aborted) throw Object.assign(new Error('Tests stopped'), { name: 'AbortError' });
    const output = [result.stdout, result.stderr].join('\n');
    const status = result.code === 0 && /^# pass [1-9]/m.test(output) ? 'passed'
      : result.code === 1 && /^# fail [1-9]/m.test(output) ? 'failed' : 'unknown';
    return { status, output:output.slice(-6000) };
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}

// Copies left by a board that was killed while testing. Only old ones: another
// board on this machine may be using a fresh one.
export async function sweepTemp(age = 3600000, dir = null) {
  // Both places: copies from before they moved out of the shared temp folder too.
  if (dir == null) { await sweepTemp(age, scratch()); return sweepTemp(age, tmpdir()); }
  for (const name of await readdir(dir).catch(() => [])) {
    if (!/^sb-(test|index)-/.test(name)) continue;
    const path = join(dir, name);
    const info = await lstat(path).catch(() => null);
    if (info?.isDirectory() && Date.now() - info.mtimeMs > age) await rm(path, { recursive: true, force: true }).catch(() => {});
  }
}

// Give the copy the worktree's installed dependencies, one link per package.
// A package that is itself a folder of the worktree (an npm workspace, say)
// points at that folder in the copy, so files Git ignores there stay out too.
export async function linkDeps(from, to, folder, root, depth = 0) {
  if (!(await lstat(from).catch(() => null))?.isDirectory()) return;
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const source = join(from, entry.name), target = join(to, entry.name);
    if (entry.isDirectory() && entry.name.startsWith('@') && depth === 0) { await linkDeps(source, target, folder, root, 1); continue; }
    const real = await realpath(source).catch(() => null);
    if (!real) continue;
    const inside = relative(folder, real);
    const own = !inside.startsWith('..') && !isAbsolute(inside) && !inside.split(sep).includes('node_modules');
    const dest = own ? join(root, inside) : real;
    const info = await stat(dest).catch(() => null);
    if (!info) continue;
    if (info.isDirectory()) await symlink(dest, target, 'junction');
    else await copyFile(dest, target);
  }
}

// Only the generated branch of an exited run can be published. Never infer permission from task status.
export async function publication(run, request) {
  const wt = await worktreeGit(run);
  const cwd = wt.folder;
  const current = run.name;
  const head = await wt.git('rev-parse', '--verify', 'HEAD');
  const untracked = (await gitBig(wt.pin, cwd, 'ls-files', '--others', '--exclude-standard', '-z')).split('\0').filter(Boolean);
  if (untracked.length > UNTRACKED_MAX) throw new Error(`This worktree has ${untracked.length} new files that Git does not ignore. Add the generated ones to .gitignore, or remove them, then review again.`);
  const status = await gitBig(wt.pin, cwd, 'status', '--porcelain', '--untracked-files=all');
  const dirty = !!status;
  const diff = await gitBig(wt.pin, cwd, 'diff', '--no-ext-diff', '--no-textconv', '--cached', '--binary', 'HEAD', '--');
  const unstaged = await gitBig(wt.pin, cwd, 'diff', '--no-ext-diff', '--no-textconv', '--binary', '--');
  const remote = await wt.git('remote', 'get-url', '--push', '--all', 'origin').catch(() => '');
  const repo = /^(?:https:\/\/github\.com\/|git@github\.com:)([\w.-]+\/[\w.-]+?)(?:\.git)?$/.exec(remote)?.[1];
  const content = [];
  const plain = [];
  for (const file of untracked) {
    const path = join(cwd, file);
    const stat = await lstat(path);
    if (!stat.isFile() && !stat.isSymbolicLink()) throw new Error('Review nested repositories or special files in Git first');
    const row = [file, stat.mode, stat.isSymbolicLink() ? await readlink(path) : null];
    // A name with a line break cannot go through --stdin-paths: on its own.
    if (row[2] == null && /[\r\n]/.test(file)) row[2] = await wt.git('hash-object', '--no-filters', '--', file);
    else if (row[2] == null) plain.push(row);
    content.push(row);
  }
  const hashes = await hashFiles(wt.pin, cwd, plain.map((r) => r[0]));
  plain.forEach((r, i) => { r[2] = hashes[i]; });
  const revision = createHash('sha256').update(JSON.stringify([head, status, diff, unstaged, remote, content])).digest('hex');
  const changes = await wt.git('diff', '--no-ext-diff', '--no-textconv', '--stat', run.sha, head, '--');
  if (!request.operation) return { revision, head, status, diff, unstaged, changes, repo, dirty, untracked };
  if (request.revision !== revision) throw new Error('Workspace changed. Review it again');
  // The human's own identity and credentials, the pinned git directory, and
  // no hooks: what is committed and pushed is what was reviewed.
  const options = { cwd, windowsHide: true, timeout: 60000, env: { ...agentEnv('git'), ...wt.pin, GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1' } };
  if (request.operation === 'stage' && unstaged) {
    await exec('git', [...SAFE, 'add', '-u', '--', '.'], options);
    return { ok: true };
  }
  if (request.operation === 'add' && untracked.includes(request.file)) {
    await exec('git', [...SAFE, '--literal-pathspecs', 'add', '--', request.file], options);
    return { ok: true };
  }
  if (request.operation === 'commit' && diff && typeof request.message === 'string' && request.message.trim() && request.message.length <= 500) {
    await exec('git', [...SAFE, 'commit', '-m', request.message], options);
    return { ok: true };
  }
  if (!repo || dirty || !changes || !run.base || run.base.startsWith('-')) throw new Error('Need clean worktree, changes and a GitHub origin');
  if (request.operation === 'push') {
    await exec('git', [...SAFE, 'push', remote, head + ':refs/heads/' + current], options);
    return { ok: true };
  }
  if (request.operation === 'draft') {
    const tip = await wt.git('ls-remote', remote, 'refs/heads/' + current);
    if (tip.split('\t')[0] !== head) throw new Error('Push the reviewed version first');
    const { stdout } = await exec('gh', ['pr', 'create', '--repo', repo, '--draft', '--base', run.base, '--head', current, '--fill'], options);
    return { url: stdout.trim() };
  }
  throw new Error('Action unavailable');
}

export async function checkProvider(agent) {
  if (agent === 'agy') {
    try { await exec(agy, ['login','--status'], { timeout: 12000, windowsHide: true }); }
    catch { throw new Error('Connect Antigravity before launching a task'); }
    return;
  }
  if (!['claude', 'codex'].includes(agent)) throw new Error('Unsupported provider');
  await exec(agent, ['--version'], { timeout: 8000, windowsHide: true, shell: viaShell(agent) });
}

export function startAgent(agent, prompt, cwd, finished, { model, review, thread, auto, onUsage }, started, launch = spawn) {
  const args = agent === 'agy' ? ['--input-format','stream-json','--output-format','stream-json','--disable-slash-commands']
    : agent === 'claude' && auto ? ['-p','--verbose','--output-format','stream-json','--restricted','--strict-mcp-config','--permission-prompts','none',
      '--tools',review ? 'Read,Glob,Grep' : 'Read,Glob,Grep,Edit,Write','--permission-mode',review ? 'plan' : 'acceptEdits']
    : agent === 'claude' ? ['-p', ...(review ? ['--permission-mode', 'plan'] : [])]
    : ['exec', '--sandbox', review ? 'read-only' : 'workspace-write'];
  // Both can reach a Windows shell (see viaShell): only plain names pass.
  if (model && !/^[a-zA-Z0-9][\w.:/-]{0,119}$/.test(model)) throw new Error('Invalid model');
  if (thread && !/^[\w-]{1,80}$/.test(thread)) throw new Error('Invalid thread');
  if (model) args.push('--model', model);
  if (agent === 'codex') args.push('--json', ...(thread ? ['resume', thread] : []), '-');
  const bin = agent === 'agy' ? agy : agent;
  const child = launch(bin, args, { cwd, env:deliveryEnv(agent), windowsHide: true, detached:process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'], shell: viaShell(bin) });
  let output = '';
  const append = data => { output = (output + data).slice(-6000); };
  let reply = '';
  let failure = '';
  let success = agent === 'claude' && !auto;
  if (agent === 'codex' || agent === 'agy' || auto) {
    createInterface({ input: child.stdout }).on('line', line => {
      let ev;
      try { ev = JSON.parse(line); } catch { return; }
      if (!ev) return;
      if (agent === 'claude') {
        if (ev.type==='rate_limit_event') {
          const windows=(ev.rate_limit_info || ev.rateLimitInfo)?.unifiedWindows;
          const limits={};
          for (const kind of ['five_hour','seven_day']) {
            const w=windows?.[kind];
            if (Number.isFinite(w?.utilization) && w.utilization>=0 && w.utilization<=1 && Number.isFinite(w.resetsAt))
              limits[kind]={used_percentage:w.status==='rejected'?100:+(100*w.utilization).toFixed(6),resets_at:w.resetsAt};
          }
          if (Object.keys(limits).length) onUsage?.(limits);
        } else if (ev.type==='result') {
          success=ev.subtype==='success' && !ev.is_error;
          reply=String(ev.result || '').slice(0,6000);
          if (!success) failure=reply || 'Claude command failed';
        }
        return;
      }
      if (agent === 'agy') {
        if (ev.event === 'result') {
          success = ev.result?.status === 'SUCCESS';
          reply = String(ev.result?.response || ev.result?.status || '').slice(-6000);
        }
        return;
      }
      if (ev.type === 'thread.started' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(ev.thread_id)) started?.(ev.thread_id);
      if (ev.type === 'turn.completed' || ev.type === 'turn.failed') success = ev.type === 'turn.completed';
      if (ev.type === 'item.completed' && ev.item?.type === 'agent_message') {
        const message=String(ev.item.text || '');
        reply=auto ? message.slice(0,6000) : message.slice(-6000);
      }
      if (ev.type === 'error' || ev.type === 'turn.failed') failure = ev.message || ev.error?.message || 'Codex error';
    });
  } else child.stdout.setEncoding('utf8').on('data', data => { reply = (reply + data).slice(-6000); });
  child.stderr.setEncoding('utf8').on('data', append);
  child.stdin.on('error', () => {});
  child.stdin.end(agent === 'agy' ? JSON.stringify({ event:'user', message:{ content:prompt } }) + '\n' : prompt);
  child.on('error', err => append(err.message));
  // 'close' waits for every holder of the agent's output to let go. Something
  // it started in the background can hold it for ever: once the agent itself
  // has exited, give that a few seconds, then stop listening.
  let closed = false;
  child.once('exit', () => {
    // The run is over when the agent is: a server or watcher it left running
    // would go on changing the worktree after its result was taken. Asked to
    // stop first, then made to.
    if (process.platform !== 'win32' && child.pid) {
      try { process.kill(-child.pid, 'SIGTERM'); } catch { /* nothing left */ }
      setTimeout(() => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }, 2000).unref();
    }
    setTimeout(() => {
      if (!closed) { child.stdout?.destroy(); child.stderr?.destroy(); }
    }, 5000).unref();
  });
  child.once('close', () => { closed = true; });
  child.once('close', (code,signal) => finished(code === 0 && success && (!(auto || agent==='claude') || !!reply.trim()),
    code === 0 && success && reply ? reply : failure || (signal && agent + ' stopped: ' + signal) ||
      output.split(/\r?\n/).filter(line=>!/^\S+\s+WARN\s/.test(line)).join('\n').trim() || reply || agent + ' returned no result'));
  return () => {
    // The agent may have exited while what it started still runs: stop the
    // whole group until the run is really over.
    if (!child.pid || closed) return;
    if (process.platform === 'win32') {
      execFile('taskkill.exe', ['/PID',String(child.pid),'/T','/F'], { windowsHide:true }, err => {
        if (err && child.exitCode == null) child.kill();
      });
    } else {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill(); }
    }
  };
}
