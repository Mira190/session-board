import test from 'node:test';
import assert from 'node:assert/strict';
import { checksIn } from '../src/checks.js';
import { fromHook } from '../src/adapters/hooks.js';
import { reduce } from '../src/reduce.js';

const show = (command, ok) => checksIn(command, ok).map((c) => `${c.kind}:${c.ok}`).join(' ');
const table = (ok, rows) => { for (const [command, want] of rows) assert.equal(show(command, ok), want, `${ok ? 'succeeded' : 'failed'}: ${command}`); };

test('mentioning a test tool is not running it', () => {
  table(true, [
    ['echo "npm test"', ''], ['grep -rn pytest .', ''], ['git commit -m "fix jest config"', ''], ['cat jest.config.js', ''],
    ['npm install -D vitest', ''], ['which pytest', ''], ['jest --version', ''], ['pytest --collect-only', ''], ['make -n test', ''],
    ['npx playwright install', ''], ['ls # npm test', ''], ['go test -c ./pkg', ''], ['cargo test --no-run', ''],
    ["cat > run.sh <<'EOF'\nnpm test\nEOF", ''],
    ["git commit -m \"$(cat <<'EOF'\nfix \"it\"\n\nnpm test\nEOF\n)\"", ''],
  ]);
});

test('a success counts only if the check must have passed', () => {
  table(true, [
    ['npm test', 'test:true'], ['cd api && pytest -q', 'test:true'], ['npm test 2>&1', 'test:true'], ['npm test > out.log 2>&1', 'test:true'],
    ['CI=1 timeout 60 npx --yes jest a.test.js', 'test:true'], ['(cd web && pnpm test)', 'test:true'], ["bash -lc 'cd web && npm test'", 'test:true'],
    ['npm run lint && npm test && echo ok', 'lint:true test:true'], ['npm test ||\n exit 1', 'test:true'], ['cd web || exit 1; npm test', 'test:true'],
    ['set -o pipefail; npm test | tail -20', 'test:true'], ['set -o pipefail && npm test 2>&1 | tee log', 'test:true'],
    ['set -euo pipefail\nnpm test | tail\necho done', 'test:true'], ["bash -eo pipefail -c 'npm test | tail; echo'", 'test:true'],
    ['npm --prefix web test', 'test:true'], ['python3 -m pytest', 'test:true'], ['./gradlew :app:test', 'test:true'], ['node --test', 'test:true'],
    // These succeed whatever the tests did.
    ['npm test 2>&1 | tail -20', 'test:null'], ['npm test |& tail', 'test:null'], ['npm test || true', 'test:null'], ['npm test; echo done', 'test:null'],
    ['npm test\ngit status', 'test:null'], ['npm test &', 'test:null'], ['npm test & wait', 'test:null'], ['! npm test', 'test:null'],
    ['if npm test; then echo ok; fi', 'test:null'], ['npm test; exit 0', 'test:null'], ['exit 0; npm test', 'test:null'], ['true || npm test', 'test:null'],
    ['set -e; npm test && echo ok; echo done', 'test:null'], ['set -o pipefail; set +o pipefail; npm test | tail', 'test:null'],
    ["bash -c 'npm test | tail'", 'test:null'], ['(npm test; true)', 'test:null'], ['jest --passWithNoTests', 'test:null'], ['npm test --if-present', 'test:null'],
    ['npm run build && npm test | tail', 'build:true test:null'], ['npm test "unclosed', 'test:null'],
    ['t() { npm test; }; t', 'test:null'],
  ]);
});

test('a failure is the check\'s only if nothing else explains it', () => {
  table(false, [
    ['npm test', 'test:false'], ['cd api && pytest -q', 'test:false'], ['npm test && echo ok', 'test:false'], ['npm test || exit 1', 'test:false'],
    ['set -o pipefail; npm test | tail', 'test:false'], ["bash -lc 'npm test'", 'test:false'],
    ['npm run lint && npm test', 'lint:null test:null'], ['npm test | grep fail', 'test:null'], ['npm test; false', 'test:null'],
    ['npm install && npm test', 'test:null'],
  ]);
});

test('an agent that does not say how it went leaves the result open', () => {
  assert.equal(show('npm test'), 'test:null');
  assert.equal(show(['bash', '-lc', 'cd web && npm test'], true), 'test:true');
  const after = (agent, extra) => {
    let s = null;
    for (const p of [{ hook_event_name: 'UserPromptSubmit', prompt: 'x' }, { hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command: 'npm test' }, ...extra }]) {
      for (const e of fromHook(agent, { session_id: 'a', ...p })) s = reduce(s, e);
    }
    return s.checks.map((c) => [c.kind, c.ok]);
  };
  assert.deepEqual(after('claude', { tool_response: { stdout: '' } }), [['test', true]]);
  assert.deepEqual(after('codex', { tool_response: '3 failed' }), [['test', null]], 'Codex gives no exit status: it ran, that is all');
  assert.deepEqual(after('claude', { tool_input: { command: 'npm test', run_in_background: true }, tool_response: {} }), [['test', null]]);
  assert.deepEqual(after('claude', { tool_response: { backgroundTaskId: 'b1' } }), [['test', null]]);
});
