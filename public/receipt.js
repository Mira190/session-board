// What a receipt says, in words: shared by the page, the Markdown copy and the
// tests. No DOM here. `t` translates.
export const VERDICT = {
  passed: { text: 'Tests pass', tone: 'ok' },
  caution: { text: 'Tests pass, but look at these', tone: 'bad' },
  broke: { text: 'This change broke the tests', tone: 'bad' },
  failed_before: { text: 'Tests fail, and failed before too', tone: 'bad' },
  failed: { text: 'Tests fail', tone: 'bad' },
  unknown: { text: 'No result', tone: 'none' },
};

// -> [{ tone: ok|bad|none, text }]
export function receiptLines(r, t) {
  const out = [];
  const add = (tone, text) => out.push({ tone, text });
  const why = (x) => ({ timeout: t('it ran out of time'), error: t('the command could not run or was killed'), empty: t('it ran no tests') }[x.result]);
  const secs = (x) => (x.ms < 1000 ? '<1s' : `${Math.round(x.ms / 1000)}s`);
  if (r.after) {
    if (r.after.result === 'passed') add('ok', t('The tests pass on these files ({s}).', { s: secs(r.after) }));
    else if (r.after.result === 'failed') add('bad', t('The tests fail on these files ({s}).', { s: secs(r.after) }));
    else add('none', t('No result for these files: {why}.', { why: why(r.after) }));
  }
  if (r.before) {
    if (r.before.result === 'passed') add('none', t('They passed before this session changed anything.'));
    else if (r.before.result === 'failed') add('none', r.after.result === 'passed' ? t('They failed before this session, and pass now.')
      : t('They already failed before this session. If they pass in your own folder, the copy may lack something Git ignores (a build, a .env): add the build step to the command.'));
    else add('none', t('No result for the files before the change: {why}.', { why: why(r.before) }));
  }
  if (r.proof?.result === 'failed') add('ok', t('The new or changed tests fail on the old code, so they do test this change.'));
  const NOT = {
    no_base: t('There is no snapshot from when the session started, so nothing to compare with.'),
    no_change: t('Nothing has changed since the session started.'),
    no_tests: t('No test was added or changed.'),
    only_tests: t('Only tests were changed.'),
    before_not_passed: t('Whether the new tests cover this change is not known: the old version did not pass to begin with.'),
    proof_unclear: t('Whether the new tests cover this change is not known: that run gave no result.'),
  };
  if (NOT[r.why]) add('none', NOT[r.why]);
  for (const f of r.flags || []) {
    const v = { file: f.file, n: f.n, line: f.line };
    const text = {
      proves_nothing: () => t('The new or changed tests also pass on the old code: they do not show that this change works.'),
      deleted: () => t('Test file deleted: {file}', v),
      skipped: () => t('Tests skipped in {file}: {line}', v),
      only: () => t('Only some tests run in {file}: {line}', v),
      fewer_asserts: () => t('{n} fewer assertion(s) in {file}', v),
      config: () => t('Test configuration changed: {file}', v),
      script: () => t('Test script changed in {file}: {line}', v),
      lenient: () => t('The test script can succeed even when tests fail: {line}', v),
      deps: () => t('Dependencies changed ({file}). Every run used the ones installed now.', v),
    }[f.kind];
    if (text) add(f.kind === 'deps' ? 'none' : 'bad', text());
  }
  if (r.sharing) add('none', t('Another session works in the same folder, so its changes are included.'));
  return out;
}

// One line of Markdown code, whatever is in it (a file name may hold a backtick).
const code = (s) => {
  const text = String(s).replace(/[\r\n]+/g, ' ');
  const fence = '`'.repeat(Math.max(0, ...(text.match(/`+/g) || []).map((x) => x.length)) + 1);
  return fence.length > 1 ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
};
// File names and code lines come from the agent's work: plain text, not markup.
const plain = (s) => s.replace(/[\r\n]+/g, ' ').replace(/[\\`*_[\]<>#|~!]/g, '\\$&').replace(/@/g, '@\u200b');

export function receiptMarkdown(r, t, { stale = false } = {}) {
  const mark = { ok: '✅', bad: '⚠️', none: '•' };
  return [
    `**${t('Acceptance receipt')}: ${t(VERDICT[r.verdict].text)}**`, '',
    ...(stale ? [`- ⚠️ ${t('The files have changed since this receipt. It no longer speaks for them.')}`] : []),
    ...receiptLines(r, t).map((l) => `- ${mark[l.tone]} ${plain(l.text)}`), '',
    `${t('Command')}: ${code(r.command)}${r.dir ? ` (${code(r.dir)})` : ''} · tree ${code(r.tree)} · ${new Date(r.at).toISOString()}`,
  ].join('\n');
}
