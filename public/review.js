// Inline review comments: the parts with no DOM in them, shared by the page
// and the tests. A pending review is a per-viewer draft, like unsent reply
// text, so it lives in this browser until it is sent as one reply.

// The file a `diff --git` header names (the new side). Git quotes a path
// with a quote, backslash or control character in it ("b/a\"b"), and, unless
// core.quotePath is off, any byte outside ASCII too ("b/\344\270\255.txt");
// both are decoded here, so a file named in Chinese is found under its name.
const ESC = { n: 10, t: 9, r: 13, '"': 34, '\\': 92, a: 7, b: 8, f: 12, v: 11 };
function unquoteC(q) {
  const enc = new TextEncoder();
  const bytes = [];
  for (let i = 0; i < q.length; i++) {
    if (q[i] !== '\\') { bytes.push(...enc.encode(q[i])); continue; }
    const n = q[++i];
    if (/[0-7]/.test(n || '')) { bytes.push(parseInt(q.slice(i, i + 3), 8) & 255); i += 2; } else bytes.push(ESC[n] ?? n.charCodeAt(0));
  }
  return new TextDecoder().decode(new Uint8Array(bytes));
}
export function diffPath(part) {
  const quoted = /^diff --git .* "b\/((?:[^"\\]|\\.)*)"$/m.exec(part);
  if (quoted) return unquoteC(quoted[1]);
  return /^diff --git a\/.* b\/(.*)$/m.exec(part)?.[1] ?? null;
}

const fill = (s, vars = {}) => s.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? String(vars[k]) : m));

// One file's unified diff, line by line, with the line number each line has
// in the old and the new version of the file (null where it has none).
export function numberLines(diff) {
  const out = [];
  // A hunk header says how many old and new lines follow; counting them is the
  // only reliable way to know where the hunk ends (a trailing newline or the
  // gap before the next file is not a context line).
  let oldLeft = 0;
  let newLeft = 0;
  let oldN = 0;
  let newN = 0;
  for (const text of String(diff || '').split('\n')) {
    const h = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(text);
    const inHunk = oldLeft > 0 || newLeft > 0;
    if (h) {
      oldN = Number(h[1]);
      newN = Number(h[3]);
      oldLeft = h[2] === undefined ? 1 : Number(h[2]);
      newLeft = h[4] === undefined ? 1 : Number(h[4]);
      out.push({ text, kind: 'hunk', old: null, new: null });
    } else if (!inHunk || text.startsWith('\\')) {
      if (text.startsWith('diff --git ')) out.push({ text, kind: 'file', old: null, new: null });
      else out.push({ text, kind: 'meta', old: null, new: null });
    } else if (text.startsWith('+')) {
      newLeft--;
      out.push({ text, kind: 'add', old: null, new: newN++ });
    } else if (text.startsWith('-')) {
      oldLeft--;
      out.push({ text, kind: 'del', old: oldN++, new: null });
    } else {
      oldLeft--;
      newLeft--;
      out.push({ text, kind: 'ctx', old: oldN++, new: newN++ });
    }
  }
  return out;
}

// Where a comment on this diff line points: the line in the file as it is now,
// or, for a removed line, where it was in the old version.
export const anchorOf = (l) => (l.new != null ? { side: 'new', line: l.new } : l.old != null ? { side: 'old', line: l.old } : null);
export const quoteOf = (l) => l.text.slice(1).replace(/\s+$/, '');

// A comment was written against one version of the diff. If the file has
// changed since, find its line again by the text it quoted; failing that it
// is outdated (still kept, still sent, with its quote).
export function reanchor(c, lines) {
  if (c.line == null) return { line: null, outdated: false };
  const on = (l) => (c.side === 'old' ? l.old : l.new);
  const same = (l) => on(l) != null && quoteOf(l) === c.quote;
  if (lines.some((l) => on(l) === c.line && same(l))) return { line: c.line, outdated: false };
  const moved = lines.filter(same).sort((a, b) => Math.abs(on(a) - c.line) - Math.abs(on(b) - c.line))[0];
  return moved ? { line: on(moved), outdated: false } : { line: c.line, outdated: true };
}

const order = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : (a.line ?? -1) - (b.line ?? -1) || (a.side === 'old') - (b.side === 'old'));

// The pending comments as one message an agent can act on: each names the
// file, the line in the file as it is now, quotes that line, then says what
// to do about it. `note` is anything the human also typed in the reply box.
export function formatReview(comments, { note = '', t = fill } = {}) {
  const items = [...comments].filter((c) => c.body?.trim()).sort(order).map((c, i) => {
    const where = c.line == null ? t('{path} (the whole file)', { path: c.path })
      : c.side === 'old' ? t('{path}, removed line {line} (numbered as in the old version)', { path: c.path, line: c.line })
        : `${c.path}:${c.line}`;
    const quote = c.quote != null && c.line != null ? [`   > ${c.quote.length > 200 ? `${c.quote.slice(0, 199)}…` : c.quote}`] : [];
    const body = c.body.trim().split('\n').map((l) => `   ${l}`.replace(/\s+$/, ''));
    return [`${i + 1}. ${where}`, ...quote, ...body].join('\n');
  });
  if (!items.length) return note.trim();
  const head = t('Review comments on your changes ({n}). Line numbers are for the files as they are now; please address each one:', { n: items.length });
  return [head, ...items, note.trim()].filter(Boolean).join('\n\n');
}

// Per-viewer storage of the pending review for one session. `prefs` is
// { get, set } over localStorage, each already guarded against it failing.
const storeKey = (key) => `review:${key}`;
export function loadPending(prefs, key) {
  try {
    const list = JSON.parse(prefs.get(storeKey(key)) || '[]');
    return Array.isArray(list) ? list.filter((c) => c && typeof c.path === 'string' && typeof c.body === 'string') : [];
  } catch {
    return [];
  }
}
export function savePending(prefs, key, list) {
  prefs.set(storeKey(key), list.length ? JSON.stringify(list) : '');
}
