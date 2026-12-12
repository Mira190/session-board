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
  for (const file of ['app.js', 'review.js', 'delivery.js']) {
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
