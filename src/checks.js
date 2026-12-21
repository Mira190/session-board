// What a shell command proves about the work: which checks (tests, types,
// lint, build) it ran, and whether they passed.
//
// All the board knows is the command and whether it succeeded as a whole.
// "npm test | tail" succeeds when tail does, and "git commit -m 'fix jest'"
// runs no tests. So a check counts as passed only if the command could not have
// succeeded otherwise, and as failed only if nothing else explains the failure.
// Anything else, and any shell this file does not follow, is null: it ran, the
// result is not known.

// --- reading the shell -----------------------------------------------------

const HEREDOC = /^<<(-?)[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([^\s;&|<>()'"]+))/;

// Index just past a quoted string or substitution that starts at i. Throws when
// it never closes (a clipped command, or syntax not handled here).
function skip(src, i) {
  const open = src[i];
  if (open === "'") {
    const end = src.indexOf("'", i + 1);
    if (end < 0) throw new Error('unclosed');
    return end + 1;
  }
  if (open === '"' || open === '`') {
    for (let j = i + 1; j < src.length; j++) {
      if (src[j] === '\\') j++;
      else if (src[j] === open) return j + 1;
      else if (open === '"' && src[j] === '$' && src[j + 1] === '(') j = skip(src, j + 1) - 1;
      else if (open === '"' && src[j] === '`') j = skip(src, j) - 1;
    }
    throw new Error('unclosed');
  }
  // "(" up to its ")"
  let pending = [];
  for (let j = i + 1; j < src.length; j++) {
    const c = src[j];
    if (c === '\\') j++;
    else if (c === ')') return j + 1;
    else if (c === '(' || c === "'" || c === '"' || c === '`') j = skip(src, j) - 1;
    else if (c === '#' && /\s/.test(src[j - 1])) { while (j + 1 < src.length && src[j + 1] !== '\n') j++; }
    else if (c === '<' && src[j + 1] === '<' && src[j + 2] === '<') j += 2;
    else if (c === '<' && src[j + 1] === '<') {
      const m = HEREDOC.exec(src.slice(j));
      if (!m) throw new Error('heredoc');
      pending.push(m);
      j += m[0].length - 1;
    } else if (c === '\n' && pending.length) { j = heredocEnd(src, j + 1, pending) - 1; pending = []; }
  }
  throw new Error('unclosed');
}

// Index just past the bodies of the here-documents that start at line start i.
function heredocEnd(src, i, docs) {
  for (const m of docs) {
    const mark = m[2] ?? m[3] ?? m[4];
    for (;;) {
      if (i >= src.length) throw new Error('unclosed');
      const nl = src.indexOf('\n', i);
      const line = src.slice(i, nl < 0 ? src.length : nl);
      i = nl < 0 ? src.length : nl + 1;
      if ((m[1] ? line.replace(/^\t+/, '') : line) === mark) break;
    }
  }
  return i;
}

const unquote = (raw) => raw.replace(/'([^']*)'|"((?:\\[\s\S]|[^"\\])*)"|\\([\s\S])/g, (_, a, b, c) => a ?? b?.replace(/\\(["\\$`])/g, '$1') ?? c);

// -> [{ op, words, sub }]: op is what stands before the command (';' '&&' '||'
// '|', or '&' when the command before it went to the background).
function parse(src) {
  const out = [];
  let cmd = { op: ';', words: [], sub: null };
  let docs = [];
  let dropWord = false; // the next word is a redirection's target
  const push = (op) => {
    if (cmd.words.length || cmd.sub != null) { out.push(cmd); cmd = { op, words: [], sub: null }; }
    // A line break after && or | goes on with the same list.
    else if (op !== ';' || cmd.op === ';' || cmd.op === '&') cmd.op = op;
    dropWord = false;
  };
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const two = src.slice(i, i + 2);
    if (c === '\\' && src[i + 1] === '\n') i += 2;
    else if (c === '\n') { push(';'); i++; if (docs.length) { i = heredocEnd(src, i, docs); docs = []; } }
    else if (/\s/.test(c)) i++;
    else if (c === '#') { while (i < src.length && src[i] !== '\n') i++; }
    else if (two === '&&' || two === '||') { push(two); i += 2; }
    else if (two === '|&') { push('|'); i += 2; }
    else if (two === '&>') { i += src[i + 2] === '>' ? 3 : 2; dropWord = true; }
    else if (c === '|' || c === ';' || c === '&') { push(c); i++; }
    else if (c === '(') {
      if (cmd.words.length || cmd.sub != null) throw new Error('function or array');
      const end = skip(src, i);
      cmd.sub = src.slice(i + 1, end - 1);
      i = end;
    } else if (c === ')') throw new Error('unbalanced');
    else if (src.startsWith('<<<', i)) { i += 3; dropWord = true; }
    else if (two === '<<') {
      const m = HEREDOC.exec(src.slice(i));
      if (!m) throw new Error('heredoc');
      docs.push(m);
      i += m[0].length;
    } else if (two === '<(' || two === '>(') { i = skip(src, i + 1); if (!dropWord) cmd.words.push('<()'); dropWord = false; }
    else if (c === '<' || c === '>') {
      i++;
      while ('<>|&'.includes(src[i] || ' ')) i++;
      dropWord = true;
    } else {
      const from = i;
      while (i < src.length && !/[\s;|&<>()]/.test(src[i])) {
        if (src[i] === '\\') i += 2;
        else if (src[i] === "'" || src[i] === '"' || src[i] === '`') i = skip(src, i);
        else if (src[i] === '$' && src[i + 1] === '(') i = skip(src, i + 1);
        else if (src[i] === '$' && src[i + 1] === '{') { i = src.indexOf('}', i) + 1; if (!i) throw new Error('unclosed'); }
        else i++;
      }
      const raw = src.slice(from, i);
      if (dropWord) dropWord = false;
      else if (!(/^\d+$/.test(raw) && /[<>]/.test(src[i] || ''))) cmd.words.push(unquote(raw));
    }
  }
  if (docs.length) throw new Error('unclosed');
  const trailing = cmd.op;
  push(';');
  return { cmds: out, trailing };
}

// --- which command is a check ----------------------------------------------

const WRAPPERS = new Set(['env', 'cross-env', 'time', 'nice', 'nohup', 'command', 'timeout', 'gtimeout', 'sudo', 'stdbuf', 'caffeinate', 'xvfb-run', 'npx', 'pnpx', 'bunx', 'uvx']);
const LAUNCHERS = /^(npm (exec|x)|pnpm (exec|dlx)|yarn (exec|dlx)|bun x|bundle exec|(uv|poetry|pdm|hatch|pipenv|rye) run|mise (exec|x))$/;
const VALUED = new Set(['-u', '-n', '-k', '-s', '-p', '--package', '--with', '--signal', '--kill-after', '--extra', '--group', '--python', '-C', '--dir', '--prefix', '-w', '--workspace', '-F', '--filter', '--cwd', '--directory']);
const ASSIGN = /^[A-Za-z_]\w*\+?=/;
const base = (w) => (w || '').replace(/^.*[\\/]/, '').replace(/\.(cmd|exe|bat)$/i, '');

function strip(words) {
  let w = [...words];
  for (;;) {
    while (w.length && ASSIGN.test(w[0])) w.shift();
    const name = base(w[0]);
    const launcher = LAUNCHERS.test(`${name} ${w[1]}`);
    if (!WRAPPERS.has(name) && !launcher) return w;
    w = w.slice(launcher ? 2 : 1);
    while (w.length && (w[0].startsWith('-') || ASSIGN.test(w[0]))) {
      const flag = w.shift();
      if (flag === '--') break;
      if (VALUED.has(flag)) w.shift();
    }
    if (/timeout$/.test(name)) w.shift(); // how long
  }
}

const scriptKind = (s) => (/^(tests?|t|tst)([:_.-]|$)/.test(s) ? 'test' : /^(types?|type-?check|tsc|check[:-]types?)([:_.-]|$)/.test(s) ? 'types'
  : /^lint([:_.-]|$)/.test(s) ? 'lint' : /^build([:_.-]|$)/.test(s) ? 'build' : null);
const DIRECT = {
  test: ['pytest', 'py.test', 'jest', 'vitest', 'mocha', 'ava', 'rspec', 'phpunit', 'pest', 'ctest', 'tox', 'nox'],
  types: ['tsc', 'vue-tsc', 'mypy', 'pyright'],
  lint: ['eslint', 'flake8', 'pylint', 'rubocop', 'golangci-lint', 'oxlint'],
};
// Asks the tool about itself, or lists what it would run.
const NO_RUN = /^(--version|--help|--collect-only|--co|--listTests|--list|--list-tests|--showConfig|--init|--no-run|--dry-run|--print-config|--setup-show-only)$/;
// Succeeds without having checked anything, or whatever it found.
const LENIENT = /^(--if-present|--passWithNoTests|--pass-with-no-tests|--exit-zero|--watch|--watchAll|--ui|--ignore-failures|-Dmaven\.test\.failure\.ignore(=true)?|-DskipTests(=true)?|-Dmaven\.test\.skip(=true)?|--continue-on-error)$/;

function kindOf(words) {
  let w = strip(words);
  let name = base(w[0]);
  if (!name) return null;
  if (/^python[\d.]*$/.test(name) && w[1] === '-m') { w = w.slice(2); name = w[0] || ''; if (name === 'unittest') return 'test'; }
  if (/^python[\d.]*$/.test(name) && base(w[1]) === 'manage.py') return w[2] === 'test' ? 'test' : null;
  if (w.slice(1).some((x) => NO_RUN.test(x)) || (w.length === 2 && /^-[hvV]$/.test(w[1]) && name !== 'pytest')) return null;
  // The words that are not options, so "npm --prefix web test" reads as "test".
  const args = [];
  for (let i = 1; i < w.length && w[i] !== '--'; i++) {
    if (w[i].startsWith('-')) { if (VALUED.has(w[i])) i++; } else args.push(w[i]);
  }
  const [a, b] = args;
  switch (name) {
    case 'npm': case 'pnpm': case 'yarn': case 'bun':
      if (a === 'run' || a === 'run-script') return scriptKind(b || '');
      if (a === 'workspace' && name === 'yarn') return kindOf(['yarn', ...args.slice(2)]);
      if (name === 'npm') return a === 'test' || a === 't' || a === 'tst' ? 'test' : null;
      if (scriptKind(a || '')) return scriptKind(a);
      return a && a !== name && name !== 'bun' ? kindOf(args) : null; // "yarn jest"
    case 'node': return w.includes('--test') ? 'test' : null;
    case 'deno': return { test: 'test', check: 'types', lint: 'lint' }[a] || null;
    case 'go': return a === 'test' ? (w.includes('-c') || w.includes('-list') ? null : 'test') : a === 'build' ? 'build' : a === 'vet' ? 'lint' : null;
    case 'cargo': return { test: 'test', t: 'test', nextest: b === 'run' ? 'test' : null, check: 'types', clippy: 'lint', build: 'build' }[args.find((x) => !x.startsWith('+'))] || null;
    case 'swift': case 'dotnet': case 'mix': return { test: 'test', build: 'build' }[a] || null;
    case 'rails': case 'rake': case 'artisan': return /^(test|spec)(:|$)/.test(a || '') ? 'test' : null;
    case 'php': return base(a) === 'artisan' && b === 'test' ? 'test' : DIRECT.test.includes(base(a)) ? 'test' : null;
    case 'make': case 'gmake': case 'just':
      if (w.some((x) => /^-[a-z]*[nq]$/.test(x))) return null;
      return args.some((x) => /^(tests?|check)([:_.-]|$)/.test(x)) ? 'test' : args.some((x) => /^lint/.test(x)) ? 'lint'
        : name === 'just' ? (args.includes('build') ? 'build' : null) : args.every((x) => /^(all|build)$/.test(x) || ASSIGN.test(x)) ? 'build' : null;
    case 'gradle': case 'gradlew': return args.some((x) => /(^|:)(test|check)$/.test(x)) ? 'test' : args.some((x) => /(^|:)(build|assemble)$/.test(x)) ? 'build' : null;
    case 'mvn': case 'mvnw': return args.includes('test') ? 'test' : args.some((x) => /^(package|verify|install)$/.test(x)) ? 'build' : null;
    case 'playwright': return a === 'test' ? 'test' : null;
    case 'cypress': return a === 'run' ? 'test' : null;
    case 'ruff': return a === 'check' || (a === 'format' && w.includes('--check')) ? 'lint' : null;
    case 'biome': return /^(check|lint|ci)$/.test(a || '') ? 'lint' : null;
    case 'prettier': return w.includes('--check') || w.includes('-c') ? 'lint' : null;
    case 'vite': case 'next': return a === 'build' ? 'build' : null;
    case 'vitest': if (a === 'list' || a === 'init') return null; break;
  }
  return Object.keys(DIRECT).find((k) => DIRECT[k].includes(name)) || null;
}

// "bash -lc '…'" -> { script, pipefail, errexit }
function shellScript(words) {
  const w = strip(words);
  if (!/^(ba|z|da|k)?sh$/.test(base(w[0]))) return null;
  let pipefail = false, errexit = false, c = false;
  let i = 1;
  for (; i < w.length && /^-/.test(w[i]); i++) {
    if (w[i].startsWith('--')) continue;
    if (w[i].includes('c')) c = true;
    if (w[i].includes('e')) errexit = true;
    if (w[i].endsWith('o')) { i++; if (w[i] === 'pipefail') pipefail = true; if (w[i] === 'errexit') errexit = true; }
  }
  return c && w[i] != null ? { script: w[i], pipefail, errexit } : null;
}

// --- what its success or failure proves -------------------------------------

const KEYWORDS = new Set(['if', 'then', 'else', 'elif', 'fi', 'for', 'while', 'until', 'do', 'done', 'case', 'esac', 'select', 'function', '{', '}', '!', '[[']);
// Not followed: what these do to the rest, or to the exit status, is unclear.
const OPAQUE = new Set(['eval', 'exec', 'trap', 'return', 'break', 'continue', 'alias', 'source', '.']);
// Hardly ever why a command failed, so a failure is put down to the check.
const SETUP = new Set(['cd', 'pushd', 'popd', 'export', 'set', 'setopt', 'unset', 'echo', 'printf', 'true', ':', 'mkdir', 'pwd', 'sleep', 'date', 'cat', 'ls', 'tail', 'tee']);
const MAX_UNITS = 10;

function setFlags(words, flags) {
  if (words[0] === 'setopt') { for (const x of words.slice(1)) { if (/^pipe_?fail$/i.test(x)) flags.pipefail = true; } return; }
  for (let i = 1; i < words.length; i++) {
    const m = /^([-+])([a-zA-Z]+)$/.exec(words[i]);
    if (!m) continue;
    const on = m[1] === '-';
    if (m[2].includes('e')) flags.errexit = on;
    if (m[2].endsWith('o')) { i++; if (words[i] === 'pipefail') flags.pipefail = on; if (words[i] === 'errexit') flags.errexit = on; }
  }
}

const merge = (list) => {
  const by = new Map();
  for (const { kind, ok } of list) {
    if (!by.has(kind)) by.set(kind, ok);
    else { const was = by.get(kind); by.set(kind, was === false || ok === false ? false : was === null || ok === null ? null : true); }
  }
  return [...by].map(([kind, ok]) => ({ kind, ok }));
};

function analyse(src, ok, outer = {}, depth = 0) {
  if (depth > 4) return [];
  let parsed;
  try { parsed = parse(src); } catch {
    // Not followed. Say which checks seem to be in it, never how they went.
    return merge(src.split(/&&|\|\||[;|&\n()]/).map((part) => {
      const w = part.trim().split(/\s+/);
      while (KEYWORDS.has(w[0])) w.shift();
      return kindOf(w);
    }).filter(Boolean).map((kind) => ({ kind, ok: null })));
  }
  const { cmds, trailing } = parsed;
  let follow = true; // false: something here is beyond this file
  const flags = { pipefail: !!outer.pipefail, errexit: !!outer.errexit };
  const units = []; // pipelines: { op, items, pipefail, errexit, fixed, setup }
  for (const c of cmds) {
    let words = c.words;
    while (KEYWORDS.has(words[0])) { follow = false; words = words.slice(1); }
    const name = c.sub == null ? words.find((x) => !ASSIGN.test(x)) : null;
    if (OPAQUE.has(name) && !(/^(source|\.)$/.test(name))) follow = false;
    const script = c.sub != null ? { script: c.sub, ...flags } : shellScript(words);
    const item = { name, words, script, kind: script ? null : kindOf(words) };
    if (c.op === '|' && units.length) { units.at(-1).items.push(item); continue; }
    const unit = { op: c.op, items: [item], ...flags };
    if (c.op === '&' && units.length) units.at(-1).background = true;
    units.push(unit);
    if (name === 'set' || name === 'setopt') {
      if (c.op === '||') follow = false;
      setFlags(words, flags);
    }
  }
  if (trailing === '&' && units.length) units.at(-1).background = true;
  if (units.length > MAX_UNITS || units.some((u) => u.background)) follow = false;
  for (const u of units) {
    const only = u.items.length === 1 ? u.items[0] : null;
    if (only?.name === 'false') u.fixed = false;
    if (only?.name === 'exit') {
      if (/^[1-9]\d*$/.test(only.words[1] || '')) u.exits = true;
      else follow = false;
    }
    u.setup = u.items.every((x) => !x.script && !x.kind && (x.name === undefined || SETUP.has(x.name) || /^(source|\.)$/.test(x.name)));
  }

  // Every way the pipelines could have gone that ends the way it did.
  const seen = units.map(() => new Set()); // of true / false / undefined (did not run)
  if (follow && ok !== null) {
    const free = units.filter((u) => u.fixed === undefined && !u.exits && !(ok === false && u.setup));
    for (let bits = 0; bits < 2 ** free.length; bits++) {
      const went = new Map(free.map((u, i) => [u, !!(bits & (1 << i))]));
      const ran = units.map(() => undefined);
      let status = true;
      for (let i = 0; i < units.length; i++) {
        const u = units[i];
        if ((u.op === '&&' && !status) || (u.op === '||' && status)) continue;
        if (u.exits) { status = false; break; }
        status = u.fixed ?? went.get(u) ?? true;
        ran[i] = status;
        const last = !['&&', '||'].includes(units[i + 1]?.op);
        if (!status && last && u.errexit) break;
      }
      if (status === ok) ran.forEach((r, i) => seen[i].add(r));
    }
  }
  const found = [];
  units.forEach((u, i) => {
    const went = seen[i].size === 1 ? [...seen[i]][0] : undefined;
    u.items.forEach((x, k) => {
      let mine = null;
      const last = k === u.items.length - 1;
      if (went === true && (last || u.pipefail)) mine = true;
      if (went === false && (u.items.length === 1 || (u.pipefail && u.items.every((y) => y === x || SETUP.has(y.name))))) mine = false;
      if (x.script) found.push(...analyse(x.script.script, mine, x.script, depth + 1));
      else if (x.kind) found.push({ kind: x.kind, ok: mine === true && x.words.some((y) => LENIENT.test(y)) ? null : mine });
    });
  });
  return merge(found);
}

// The checks a command ran: [{ kind, ok }], ok true / false / null (not known).
// `command` is a shell line or an argv array; `ok` is whether it succeeded, or
// null when the agent did not say.
export function checksIn(command, ok = null) {
  const src = Array.isArray(command) ? command.map((x) => `'${String(x).replace(/'/g, `'\\''`)}'`).join(' ') : command;
  return typeof src === 'string' ? analyse(src, typeof ok === 'boolean' ? ok : null) : [];
}
export const checkKind = (command) => checksIn(command)[0]?.kind || null;
