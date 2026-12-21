// Every piece of text the board shows has a Chinese entry.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const root = new URL('../public/', import.meta.url);
const read = (name) => readFileSync(new URL(name, root), 'utf8');

test('every string the board passes through t() has a Chinese translation', () => {
  const src = read('i18n.js');
  const start = src.indexOf('const ZH = {');
  assert.ok(start >= 0, 'the Chinese table is where this test looks for it');
  const block = src.slice(src.indexOf('{', start), src.indexOf('\n};', start) + 3);
  const zh = new Set(Object.keys(new Function(`return ${block}`)()));
  const used = new Map();
  for (const file of ['app.js', 'review.js', 'delivery.js', 'receipt.js']) {
    const code = read(file);
    for (const m of code.matchAll(/\bt\(\s*'((?:[^'\\]|\\.)*)'/g)) used.set(m[1].replace(/\\'/g, "'"), file);
    for (const m of code.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)) used.set(m[1], file);
  }
  for (const m of read('index.html').matchAll(/data-i18n(?:-[a-z-]+)?="([^"]*)"/g)) {
    used.set(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#39;/g, "'"), 'index.html');
  }
  assert.ok(used.size > 100, 'found the strings');
  const missing = [...used].filter(([k]) => !zh.has(k)).map(([k, f]) => `${f}: ${k}`);
  assert.deepEqual(missing, []);
});

// Errors from the delivery API reach the page as t(err.message), so each fixed
// message the server can send there needs a Chinese entry too.
function serverMessages(code) {
  const found = new Set();
  const literal = /^'((?:[^'\\]|\\.)*)'$/;
  for (const m of code.matchAll(/\b(?:new Error|Error)\(\s*'((?:[^'\\]|\\.)*)'\s*\)/g)) found.add(m[1]);
  for (const m of code.matchAll(/\brequireThat\(/g)) {
    const args = [];
    let depth = 0, quote = null, start = m.index + m[0].length, i = start;
    for (; i < code.length; i++) {
      const c = code[i];
      if (quote) { if (c === '\\') i++; else if (c === quote) quote = null; continue; }
      if (c === "'" || c === '"' || c === '`') quote = c;
      else if ('([{'.includes(c)) depth++;
      else if (')]}'.includes(c)) { if (!depth--) break; }
      else if (c === ',' && !depth) { args.push(code.slice(start, i).trim()); start = i + 1; }
    }
    args.push(code.slice(start, i).trim());
    const message = args[1]?.match(literal);
    if (message) found.add(message[1].replace(/\\'/g, "'"));
  }
  return found;
}

test('every fixed error the delivery API can return has a Chinese translation', () => {
  const src = read('i18n.js');
  const start = src.indexOf('const ZH = {');
  const zh = new Set(Object.keys(new Function(`return ${src.slice(src.indexOf('{', start), src.indexOf('\n};', start) + 3)}`)()));
  const messages = new Set();
  for (const file of ['delivery.js', 'workspaces.js', 'workflow.js', 'connections.js']) {
    for (const m of serverMessages(readFileSync(new URL('../src/' + file, import.meta.url), 'utf8'))) messages.add(m);
  }
  assert.ok(messages.size > 40, 'found the messages');
  assert.deepEqual([...messages].filter(m => !zh.has(m)).sort(), []);
});

test('the errors a session action can show have a Chinese translation', () => {
  const src = read('i18n.js');
  const start = src.indexOf('const ZH = {');
  const zh = new Set(Object.keys(new Function(`return ${src.slice(src.indexOf('{', start), src.indexOf('\n};', start) + 3)}`)()));
  const hub = readFileSync(new URL('../src/hub.js', import.meta.url), 'utf8');
  const messages = new Set([...hub.matchAll(/Object\.assign\(new Error\('([^']+)'\)/g)].map((m) => m[1]));
  // Refusals answered as JSON to the board's own buttons, and the two ways a
  // message can find no route.
  for (const m of hub.matchAll(/json\(res, 4\d\d, \{ error: '([^']+)' \}\)/g)) {
    if (/no longer|no such session|empty message|decision must|unauthorized|forbidden/.test(m[1])) messages.add(m[1]);
  }
  for (const m of hub.matchAll(/\? '(the terminal is showing a prompt[^']+)'\s*: '([^']+)'/g)) { messages.add(m[1]); messages.add(m[2]); }
  assert.ok(messages.size >= 15, `found the messages (${messages.size})`);
  assert.deepEqual([...messages].filter((m) => !zh.has(m)).sort(), []);
});
