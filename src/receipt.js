// Acceptance receipts: the board runs the project's own tests itself, on a
// clean copy of exactly the files the session left, and says what that proves.
//
//   after    the files as they are now
//   before   the files as they were when the session began, so "broke it" and
//            "was already broken" are told apart
//   proof    the old code with the new tests: they should fail there. Tests
//            that pass either way do not show that the change does anything.
//
// It also lists what makes a green run worth less: tests deleted or skipped,
// assertions removed, the test command or its config changed. Those are found by
// reading the diff, so they are things to look at, not verdicts.
//
// The command runs project code with the human's own rights, like running it
// in a terminal. It is not a sandbox.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { copyFile, lstat, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, utimes } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { basename, delimiter, dirname, join, relative } from 'node:path';
import { SAFE, gitEnv, grouped, linkDeps, scratch } from './workspaces.js';
import { checksIn } from './checks.js';
import { diffPath } from '../public/review.js';

const exec = promisify(execFile);
const slash = (p) => p.replaceAll('\\', '/');
const fail = (message, status = 409) => Object.assign(new Error(message), { status });

// --- which command --------------------------------------------------------

// Folders from `cwd` up to the top of the repository.
function upwards(cwd, root) {
  const out = [];
  for (let d = cwd; ; d = dirname(d)) {
    out.push(d);
    if (d === root || dirname(d) === d) return out;
  }
}
const text = (path) => readFile(path, 'utf8').catch(() => '');

// How this project runs its tests, from its own files -> { command, dir } or null.
export async function suggest(cwd, root) {
  for (const at of upwards(cwd, root)) {
    const has = (f) => existsSync(join(at, f));
    const dir = slash(relative(root, at));
    if (has('package.json')) {
      let script = null;
      try { script = JSON.parse(await text(join(at, 'package.json'))).scripts?.test; } catch { /* not readable */ }
      if (typeof script === 'string' && script.trim() && !/no test specified/.test(script)) {
        const lock = (f) => upwards(at, root).some((d) => existsSync(join(d, f)));
        const pm = lock('pnpm-lock.yaml') ? 'pnpm' : lock('yarn.lock') ? 'yarn' : lock('bun.lock') || lock('bun.lockb') ? 'bun run' : 'npm';
        return { command: `${pm} test`, dir };
      }
    }
    if (has('Cargo.toml')) return { command: 'cargo test', dir };
    if (has('go.mod')) return { command: 'go test ./...', dir };
    if (has('pytest.ini') || has('conftest.py') || /pytest/.test(await text(join(at, 'pyproject.toml')))) {
      const venv = ['.venv', 'venv'].find((v) => has(`${v}/bin/python`));
      return { command: `${venv ? `${venv}/bin/python` : 'python3'} -m pytest`, dir };
    }
    if (/^test:/m.test(await text(join(at, 'Makefile')))) return { command: 'make test', dir };
  }
  return null;
}

// Why a command cannot be used, or null. One that succeeds whatever the tests
// did ("npm test | tail") would make every receipt green.
export function commandProblem(command) {
  if (typeof command !== 'string' || !command.trim()) return 'Enter the command that runs the tests';
  if (command.length > 500 || /[\r\n\0]/.test(command)) return 'The test command must be one line of at most 500 characters';
  if (checksIn(command, true).some((c) => c.kind === 'test' && c.ok !== true)) return 'This command can succeed even when tests fail. Remove what hides the result (a pipe, "|| true", "; …").';
  return null;
}

// --- what the change did to the tests -------------------------------------

export function isTestPath(path) {
  const name = basename(path);
  return /(^|\/)(tests?|__tests__|specs?|e2e|__snapshots__|__mocks__|testdata|fixtures?)\//i.test(path) ||
    /(^|[._-])(test|tests|spec)\.[a-z]+$/i.test(name) || /^test_.*\.py$/.test(name) || /_(test|spec)\.\w+$/.test(name) ||
    /[a-z]Tests?\.(java|kt|kts|cs|swift|php|scala|groovy)$/.test(name) || name === 'conftest.py' || name.endsWith('.snap');
}
const CONFIG = /^((jest|vitest|vite|playwright|cypress|karma|ava|wdio)\.config\.\w+|\.mocharc.*|pytest\.ini|tox\.ini|noxfile\.py|phpunit\.xml(\.dist)?|\.rspec|conftest\.py)$/;
const LOCK = /^(package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|poetry\.lock|uv\.lock|requirements.*\.txt|Cargo\.lock|go\.sum|Gemfile\.lock|composer\.lock)$/;
// At the start of a line, so that a string holding "it.skip(" is not one.
const SKIP = /^\s*(await\s+)?(it|test|describe|context|suite)(\.\w+)*\.(skip|todo|fixme|failing)\b|^\s*(xit|xdescribe|xtest)\s*\(|^\s*(@\w+\s+)*@(pytest\.mark\.(skip|skipif|xfail)|unittest\.(skip|expectedFailure)|Disabled|Ignore)\b|\bpytest\.(skip|xfail)\(|\b[tb]\.Skip(Now|f)?\(|^\s*#\[ignore|\b(skip|todo):\s*(true\b|['"`])/;
const ONLY = /^\s*(await\s+)?(it|test|describe|context|suite)(\.\w+)*\.only\b|^\s*(fit|fdescribe)\s*\(|\bonly:\s*true\b/;
const ASSERT = /\b(assert\w*|expect\w*|should|require|verify|XCTAssert\w*)\s*[.(!]|^\s*assert\s|\bt\.(Error|Fatal|Fail)\w*\(/;
const COMMENT = /^\s*(\/\/|\*|\/\*|#(?!\[))/;

// Reads a diff with no context lines (-U0) -> flags.
export function testFlags(diff) {
  const flags = [];
  for (const part of diff.split(/^(?=diff --git )/m)) {
    const file = diffPath(part);
    if (file == null || !isTestPath(file)) continue;
    if (/^deleted file mode/m.test(part)) { flags.push({ kind: 'deleted', file }); continue; }
    if (file.endsWith('.snap')) continue;
    const body = part.slice(Math.max(0, part.search(/^@@/m))).split('\n');
    const lines = (sign) => body.filter((l) => l[0] === sign && !COMMENT.test(l.slice(1))).map((l) => l.slice(1));
    const plus = lines('+'), minus = lines('-');
    // Only what is new: a line moved or re-indented is not a new skip.
    const count = (lines, re) => lines.reduce((n, l) => n + (l.match(new RegExp(re, 'g')) || []).length, 0);
    const more = (re) => count(plus, re) - count(minus, re);
    if (more(SKIP) > 0) flags.push({ kind: 'skipped', file, n: more(SKIP), line: plus.find((l) => SKIP.test(l)).trim().slice(0, 160) });
    if (more(ONLY) > 0) flags.push({ kind: 'only', file, line: plus.find((l) => ONLY.test(l)).trim().slice(0, 160) });
    if (more(ASSERT) < 0) flags.push({ kind: 'fewer_asserts', file, n: -more(ASSERT) });
  }
  return flags;
}

// --- running --------------------------------------------------------------

const KEEP_ENV = /^(path|systemroot|windir|pathext|comspec|temp|tmp|tmpdir|home|userprofile|localappdata|appdata|programdata|programfiles.*|lang|lc_\w+|tz|user|username|logname|shell|java_home|gopath|goroot|gomodcache|cargo_home|rustup_home|nvm_dir|volta_home|pyenv_root|pnpm_home)$/i;
// Exit 0 with nothing run is no evidence.
const NOTHING_RAN = [/^(#|ℹ) tests 0\s*$/m, /^No tests? (files )?found/mi, /^no tests ran/mi, /^collected 0 items/m, /^Ran 0 tests/m];
// Rust prints a count per target, and so a zero for each one without tests.
const rustNone = (output) => { const n = [...output.matchAll(/^running (\d+) tests?\s*$/gm)]; return n.length > 0 && n.every((m) => m[1] === '0'); };
export function outcomeOf({ code, signal, timedOut, output }) {
  if (timedOut) return 'timeout';
  if (code === 126 || code === 127 || code == null || signal) return 'error';
  // cmd.exe says so in words and exits 1.
  if (code !== 0 && /^'.+' is not recognized as an internal or external command/m.test(output)) return 'error';
  // pytest exits 5 when it found nothing to run.
  if (code === 5 && /no tests ran|^collected 0 items|\bdeselected\b/m.test(output)) return 'empty';
  if (code !== 0) return 'failed';
  if (NOTHING_RAN.some((re) => re.test(output)) || rustNone(output) || (/\[no test files\]/.test(output) && !/^ok\s/m.test(output))) return 'empty';
  return 'passed';
}

const top = async (cwd) => realpath((await exec('git', [...SAFE, 'rev-parse', '--show-toplevel'], { cwd, env: gitEnv, windowsHide: true, timeout: 30000 })).stdout.trim());

// A place to build trees and copies in. New git objects go there too, so
// nothing is added to the repository, and all of it is deleted at the end.
async function workshop(root) {
  const dir = await mkdtemp(join(scratch(), 'sb-test-'));
  const objects = join(dir, 'objects');
  await mkdir(objects);
  let n = 0;
  const run = async (args, extra = {}, signal) => (await exec('git', [...SAFE, '-c', 'core.quotePath=false', ...args],
    { cwd: root, env: { ...gitEnv, ...extra }, windowsHide: true, timeout: 600000, maxBuffer: 64 << 20, signal })).stdout.trimEnd();
  const real = await run(['rev-parse', '--path-format=absolute', '--git-path', 'objects', '--git-path', 'index']);
  const [store, index] = real.split('\n');
  const env = { GIT_OBJECT_DIRECTORY: objects, GIT_ALTERNATE_OBJECT_DIRECTORIES: store.includes(delimiter) ? `"${store}"` : store };
  const git = (args, extra, signal) => run(args, { ...env, ...extra }, signal);
  const freshIndex = () => ({ GIT_INDEX_FILE: join(dir, `index-${(n += 1)}`) });
  return {
    dir, git, freshIndex,
    // The files as they are now: tracked, and new ones Git does not ignore.
    async current() {
      let at = freshIndex();
      try {
        // A copy of the real index, with its times, spares rehashing every file.
        const st = await stat(index);
        await copyFile(index, at.GIT_INDEX_FILE);
        await utimes(at.GIT_INDEX_FILE, st.atime, st.mtime);
        await git(['add', '-A', '--', '.'], at);
      } catch {
        at = freshIndex();
        await git(['read-tree', 'HEAD'], at);
        await git(['add', '-A', '--', '.'], at);
      }
      return git(['write-tree'], at);
    },
    close: () => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {}),
  };
}

// The tree a receipt would be about right now.
export async function currentTree(cwd) {
  const shop = await workshop(await top(cwd));
  try { return await shop.current(); } finally { await shop.close(); }
}

// A virtualenv where the project is installed in editable mode points back at
// the original folder: a copy would quietly test that instead of itself.
async function editableVenv(root, at) {
  for (const base of new Set([root, at])) {
    for (const v of ['.venv', 'venv']) {
      const lib = join(base, v, 'lib');
      if (!existsSync(lib)) continue;
      const out = await exec('grep', ['-rlF', '--include=*.pth', '--include=__editable__*', root, lib], { timeout: 20000, windowsHide: true }).catch(() => ({ stdout: '' }));
      if (out.stdout.trim()) return true;
    }
  }
  return false;
}

async function runOn(shop, root, tree, { command, dir, timeout, signal }) {
  const place = await mkdtemp(join(shop.dir, 'copy-'));
  const copy = join(place, 'repo');
  try {
    const at = shop.freshIndex();
    await shop.git(['read-tree', tree], at, signal);
    await shop.git(['checkout-index', '-a', `--prefix=${slash(copy)}/`], at, signal);
    await mkdir(join(copy, dir), { recursive: true });
    // What was installed is not in Git: linked in from the original folder.
    const listed = await shop.git(['ls-files', '--', 'package.json', '*/package.json'], at);
    const packages = new Set(['', dir, ...listed.split('\n').filter(Boolean).map((p) => slash(dirname(p))).map((d) => (d === '.' ? '' : d))]);
    for (const d of [...packages].slice(0, 300)) {
      const to = join(copy, d, 'node_modules');
      if (existsSync(join(copy, d)) && !await lstat(to).catch(() => null)) await linkDeps(join(root, d, 'node_modules'), to, root, copy);
    }
    for (const d of new Set(['', dir])) {
      for (const v of ['.venv', 'venv', 'vendor']) {
        const from = join(root, d, v);
        if (existsSync(from) && !existsSync(join(copy, d, v))) await symlink(from, join(copy, d, v), 'junction').catch(() => {});
      }
    }
    const env = { ...Object.fromEntries(Object.entries(process.env).filter(([k]) => KEEP_ENV.test(k))),
      CI: '1', NO_COLOR: '1', GIT_CEILING_DIRECTORIES: place };
    const started = Date.now();
    const r = await grouped(command, [], { cwd: join(copy, dir), env, timeout, signal, cap: 1 << 20, shell: true }).done;
    if (r.aborted) throw Object.assign(new Error('Tests stopped'), { name: 'AbortError' });
    const ms = Date.now() - started;
    const output = [r.stdout, r.stderr].map((x) => x.trim()).filter(Boolean).join('\n').replace(/\x1b\[[\d;?]*[A-Za-z]/g, '').replaceAll(copy, '.');
    return { result: outcomeOf({ code: r.code, signal: r.signal, timedOut: ms >= timeout, output }), code: r.code, ms, output: output.slice(-4000) };
  } finally {
    await rm(place, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}

const CAUTIONS = new Set(['deleted', 'skipped', 'only', 'fewer_asserts', 'config', 'script', 'lenient', 'proves_nothing']);
export function verdictOf({ after, before, flags }) {
  if (after.result === 'passed') return flags.some((f) => CAUTIONS.has(f.kind)) ? 'caution' : 'passed';
  if (after.result !== 'failed') return 'unknown';
  return before?.result === 'passed' ? 'broke' : before?.result === 'failed' ? 'failed_before' : 'failed';
}

// -> the receipt. `base` is the commit the session started from, or null.
export async function makeReceipt({ cwd, base = null, command, dir = '', timeout = 600_000, signal, onStep = () => {} }) {
  const root = await top(cwd);
  if (typeof dir !== 'string' || dir.startsWith('/') || dir.split(/[\\/]/).includes('..')) throw fail('Unknown folder', 400);
  if (await editableVenv(root, join(root, dir))) throw fail('This project is installed in its virtualenv in editable mode, so a copy would test the original folder instead of itself. No receipt can be made here yet.');
  const shop = await workshop(root);
  try {
    onStep('after');
    const tree = await shop.current();
    const baseTree = base && /^[0-9a-f]{40,64}$/.test(base) ? await shop.git(['rev-parse', '--verify', '--quiet', `${base}^{tree}`]).catch(() => null) : null;
    const flags = [];
    let changed = [];
    if (baseTree && baseTree !== tree) {
      const rows = (await shop.git(['diff-tree', '-r', '-z', '--no-renames', baseTree, tree])).split('\0');
      for (let i = 0; i + 1 < rows.length; i += 2) {
        const [, mode, , sha, status] = rows[i].split(' ');
        changed.push({ path: rows[i + 1], mode, sha, status });
      }
      const show = (t, path) => shop.git(['show', `${t}:${path}`]).catch(() => '');
      const tests = changed.filter((c) => isTestPath(c.path));
      if (tests.length) flags.push(...testFlags(await shop.git(['diff', '--no-ext-diff', '--no-textconv', '--no-color', '-U0', '-M', baseTree, tree, '--', ...tests.slice(0, 500).map((c) => `:(literal)${c.path}`)])));
      for (const c of changed.filter((x) => x.status !== 'A' && basename(x.path) === 'package.json').slice(0, 50)) {
        const read = async (t) => { try { return JSON.parse(await show(t, c.path)); } catch { return {}; } };
        const [was, is] = [await read(baseTree), await read(tree)];
        const names = [...new Set([...Object.keys(was.scripts || {}), ...Object.keys(is.scripts || {})])].filter((n) => /test/.test(n) && was.scripts?.[n] !== is.scripts?.[n] && was.scripts?.[n] != null);
        for (const n of names) flags.push({ kind: 'script', file: c.path, line: `${n}: ${was.scripts[n]} → ${is.scripts?.[n] ?? '∅'}`.slice(0, 240) });
        if (JSON.stringify([was.jest, was.vitest, was.mocha]) !== JSON.stringify([is.jest, is.vitest, is.mocha])) flags.push({ kind: 'config', file: c.path });
      }
      for (const c of changed) {
        if (CONFIG.test(basename(c.path)) && c.status !== 'A') flags.push({ kind: 'config', file: c.path });
        else if (basename(c.path) === 'Makefile' && /\bmake\b/.test(command)) flags.push({ kind: 'config', file: c.path });
        else if (basename(c.path) === 'pyproject.toml' && c.status === 'M') {
          const section = (s) => (s.match(/^\[tool\.pytest[\s\S]*?(?=^\[|(?![\s\S]))/m) || [''])[0];
          if (section(await show(baseTree, c.path)) !== section(await show(tree, c.path))) flags.push({ kind: 'config', file: c.path });
        }
      }
      const lock = changed.find((c) => LOCK.test(basename(c.path)));
      if (lock) flags.push({ kind: 'deps', file: lock.path });
    }
    // "npm test" is only as honest as the script behind it.
    const script = /^\s*(?:npm|pnpm|yarn|bun)(?:\s+run)?\s+(tests?[\w:.-]*|t)\s*$/.exec(command)?.[1];
    if (script) {
      let line = null;
      try { line = JSON.parse(await shop.git(['show', `${tree}:${dir ? `${dir}/` : ''}package.json`])).scripts?.[script === 't' ? 'test' : script]; } catch { /* none */ }
      if (line && checksIn(line, true).some((c) => c.kind === 'test' && c.ok !== true)) flags.push({ kind: 'lenient', file: 'package.json', line: line.slice(0, 160) });
    }

    const run = (t) => runOn(shop, root, t, { command, dir, timeout, signal });
    const after = await run(tree);
    let before = null, proof = null, why = null;
    const tests = changed.filter((c) => isTestPath(c.path));
    const addsTests = tests.some((c) => c.status !== 'D');
    if (!baseTree) why = 'no_base';
    else if (baseTree === tree) why = 'no_change';
    else {
      onStep('before');
      before = await run(baseTree);
      if (!addsTests) why = 'no_tests';
      else if (tests.length === changed.length) why = 'only_tests';
      else if (after.result !== 'passed') why = 'after_not_passed';
      else if (before.result !== 'passed') why = 'before_not_passed';
      else {
        onStep('proof');
        const at = shop.freshIndex();
        await shop.git(['read-tree', baseTree], at);
        const add = tests.filter((c) => c.status !== 'D');
        for (let i = 0; i < add.length; i += 200) await shop.git(['update-index', '--add', ...add.slice(i, i + 200).flatMap((c) => ['--cacheinfo', `${c.mode},${c.sha},${c.path}`])], at);
        proof = await run(await shop.git(['write-tree'], at));
        if (proof.result === 'passed') flags.push({ kind: 'proves_nothing' });
        else if (proof.result !== 'failed') why = 'proof_unclear';
      }
    }
    return { command, dir, tree, base: baseTree, files: changed.length, tests: tests.length, after, before, proof, why, flags: flags.slice(0, 40), verdict: verdictOf({ after, before, flags }) };
  } finally {
    await shop.close();
  }
}

// --- the board's side: one at a time, stopped with the hub ----------------

export function createReceipts({ get, list, emit, changed, isLocal, sharing = () => false, now = Date.now, timeout, onError = () => {} }) {
  let job = null; // { key, step, command, stop, done }
  const repoOf = (s) => s.repo_id || s.repo || s.cwd;
  const usable = (s) => isLocal(s) && !!s.cwd && existsSync(s.cwd);
  const running = (key) => (job?.key === key ? { step: job.step, command: job.command, since: job.since } : null);
  return {
    running,
    async look(s) {
      if (!usable(s)) return { available: false };
      let root;
      try { root = await top(s.cwd); } catch { return { available: false }; }
      const last = s.receipt || list().filter((o) => o.receipt && repoOf(o) === repoOf(s) && isLocal(o)).sort((a, b) => b.receipt.at - a.receipt.at)[0]?.receipt;
      const guess = last ? { command: last.command, dir: last.dir } : await suggest(await realpath(s.cwd), root).catch(() => null);
      return {
        available: true, suggested: guess || { command: '', dir: '' }, running: running(s.key), busy: !!job && job.key !== s.key,
        receipt: s.receipt || null, sharing: sharing(s),
        // Does it still speak for the files as they are?
        current: s.receipt?.tree ? (await currentTree(s.cwd).catch(() => null)) === s.receipt.tree : null,
      };
    },
    start(s, { command, dir = '' }) {
      const problem = commandProblem(command);
      if (problem) throw fail(problem, 400);
      if (!usable(s)) throw fail('A receipt needs the session’s folder on this machine');
      if (['working', 'needs_input'].includes(s.state)) throw fail('This session is still working. Make the receipt when its turn has ended.');
      if (job) throw fail('Another receipt is being made. Try again when it is done.');
      const stop = new AbortController();
      const mine = { key: s.key, step: 'after', command: command.trim(), since: now(), stop };
      job = mine;
      changed(s.key);
      const at = s.last_work_ts || s.last_event_ts;
      mine.done = makeReceipt({ cwd: s.cwd, base: s.baseline, command: mine.command, dir, signal: stop.signal, ...(timeout ? { timeout } : {}), onStep: (step) => { mine.step = step; changed(s.key); } })
        .then((r) => ({ ...r, sharing: sharing(s) }), (err) => (stop.signal.aborted ? null
          : { command: mine.command, dir, tree: null, flags: [], verdict: 'unknown', error: String(err.message).slice(0, 500) }))
        .then((r) => {
          job = null;
          const live = get(s.key);
          if (r && live) emit(live, 'receipt.filed', { ...r, at: now(), work_ts: at });
          else changed(s.key);
        })
        .catch(onError);
    },
    stop(key) { if (job?.key !== key) return false; job.stop.abort(); return true; },
    close: async () => { const j = job; j?.stop.abort(); await j?.done; },
  };
}
