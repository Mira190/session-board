// `session-board verify`: the same receipt as the board's, for any Git folder,
// with no hub and no hooks. It compares with where the branch left the main
// one, so a person, a CI job or an agent about to hand over can ask for it.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { realpath } from 'node:fs/promises';
import { relative } from 'node:path';
import { SAFE, gitEnv } from './workspaces.js';
import { commandProblem, makeReceipt, suggest } from './receipt.js';
import { receiptLines, receiptMarkdown, VERDICT } from '../public/receipt.js';

const exec = promisify(execFile);
const t = (s, v = {}) => s.replace(/\{(\w+)\}/g, (m, k) => v[k] ?? m);

// What a script can act on. "Passes, but look at these" is its own number: a
// gate decides for itself whether that is good enough.
export const EXIT = { passed: 0, broke: 1, failed_before: 1, failed: 1, unknown: 2, caution: 3 };

// Where the work began -> { sha, name }.
async function baseOf(git, asked) {
  const commit = (ref) => git('rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`).catch(() => null);
  if (asked) {
    const sha = await commit(asked);
    if (!sha) throw new Error(`"${asked}" is not a commit here. In a shallow clone (most CI checkouts), fetch the full history first.`);
    // As a pull request does: what others added to that branch since is not this change.
    const fork = await git('merge-base', sha, 'HEAD').catch(() => null);
    if (!fork) throw new Error(`"${asked}" and the current branch share no history here. In a shallow clone (most CI checkouts), fetch the full history first.`);
    return { sha: fork, name: asked };
  }
  for (const ref of ['refs/remotes/origin/HEAD', 'refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main', 'refs/heads/master']) {
    const sha = await commit(ref);
    const fork = sha && await git('merge-base', sha, 'HEAD').catch(() => null);
    if (fork) return { sha: fork, name: ref.replace(/^refs\/(remotes|heads)\//, '') };
  }
  const sha = await commit('HEAD');
  if (!sha) throw new Error('This repository has no commits yet, so there is nothing to compare with.');
  return { sha, name: 'HEAD' };
}

// -> { receipt, exit }. `log` is told what is happening, `print` gets the result.
export async function verify({ cwd, command, base: asked, format = 'text', timeout, signal, log = () => {}, print = () => {} }) {
  const git = async (...args) => (await exec('git', [...SAFE, ...args], { cwd, env: gitEnv, windowsHide: true, timeout: 30000 })).stdout.trim();
  let root;
  try { root = await realpath(await git('rev-parse', '--show-toplevel')); } catch { throw new Error('This folder is not in a Git repository.'); }
  const here = await realpath(cwd);
  const pick = command ? { command, dir: relative(root, here).replaceAll('\\', '/') } : await suggest(here, root);
  if (!pick) throw new Error('No test command found for this project. Give one: session-board verify "npm test"');
  const problem = commandProblem(pick.command);
  if (problem) throw new Error(problem);
  const base = await baseOf(git, asked);
  log(`${pick.command}${pick.dir ? ` (in ${pick.dir})` : ''}, compared with ${base.name} (${base.sha.slice(0, 10)})`);
  log('This runs project code with your rights, in a copy of the project. It is not a sandbox.');
  const STEP = { after: 'Testing the files as they are now…', before: 'Testing the files as they were before…', proof: 'Testing the old code with the new tests…' };
  const receipt = { ...await makeReceipt({ cwd: root, base: base.sha, ...pick, signal, ...(timeout ? { timeout } : {}), onStep: (s) => log(STEP[s]) }), at: Date.now() };
  if (format === 'json') print(JSON.stringify(receipt, null, 2));
  else if (format === 'markdown') print(receiptMarkdown(receipt, t));
  else {
    const mark = { ok: '✓', bad: '!', none: '·' };
    print([`${VERDICT[receipt.verdict].text}  (tree ${receipt.tree.slice(0, 10)})`,
      ...receiptLines(receipt, t).map((l) => `  ${mark[l.tone]} ${l.text}`),
      // The end of the run that went wrong is what the reader needs next.
      ...(receipt.after.result === 'passed' ? [] : ['', receipt.after.output])].join('\n'));
  }
  return { receipt, exit: EXIT[receipt.verdict] };
}
