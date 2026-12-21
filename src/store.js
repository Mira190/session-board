// Append-only event log + in-memory projection, persisted in SQLite, with a
// snapshot of the projection so a start does not have to replay everything.
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { privateDir, privateFile } from './endpoint.js';
import { dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { reduce, sessionKey } from './reduce.js';

// A snapshot is only as good as the code that folded it. Its version is the
// hash of the reducer, what it reads commands with, and this file, so any change to how events are folded
// makes older snapshots unusable and the next start replays the whole log.
const SNAPSHOT_FORMAT = 2; // 2: one row per session, only changed ones rewritten
export const SNAPSHOT_VERSION = (() => {
  const h = createHash('sha256').update(String(SNAPSHOT_FORMAT));
  for (const f of ['./reduce.js', './checks.js', './store.js']) h.update(readFileSync(new URL(f, import.meta.url)));
  return h.digest('hex').slice(0, 16);
})();
// Write a snapshot after this many applied events, so a start (even after a
// crash) replays at most about this many.
export const SNAPSHOT_EVERY = 5000;

const SLIM_INPUT = 16384;

export class Store {
  constructor(path = ':memory:', { snapshotEvery = SNAPSHOT_EVERY, version = SNAPSHOT_VERSION } = {}) {
    if (path !== ':memory:') {
      privateDir(dirname(path));
      // Created 0600 before SQLite opens it; SQLite gives the -wal and -shm
      // files the database's own mode. Ones left by an older version are tightened.
      writeFileSync(path, '', { flag: 'a', mode: 0o600 });
      for (const f of [path, `${path}-wal`, `${path}-shm`]) privateFile(f);
    }
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      CREATE TABLE IF NOT EXISTS rules (
        tool TEXT NOT NULL,
        detail TEXT NOT NULL,
        created INTEGER NOT NULL,
        PRIMARY KEY (tool, detail)
      );
      CREATE TABLE IF NOT EXISTS events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        ts INTEGER NOT NULL,
        key TEXT NOT NULL,
        type TEXT NOT NULL,
        body TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS events_key ON events (key, id);
      -- The learner reads a month of a few event types on every refresh.
      CREATE INDEX IF NOT EXISTS events_type_ts ON events (type, ts);
      -- The event row is its own receipt: an event that names itself (eid) is
      -- looked up here instead of being remembered in memory.
      CREATE INDEX IF NOT EXISTS events_eid ON events (key, json_extract(body, '$.eid'))
        WHERE json_extract(body, '$.eid') IS NOT NULL;
      -- The folded state as of event last_id. Only ever a shortcut: the log
      -- stays complete, and a snapshot that does not match is ignored.
      CREATE TABLE IF NOT EXISTS snapshot (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        version TEXT NOT NULL,
        last_id INTEGER NOT NULL,
        ts INTEGER NOT NULL,
        body TEXT NOT NULL
      );
      -- The sessions of that snapshot, one row each, so a save rewrites only
      -- the ones that changed (most are archived and never change again).
      CREATE TABLE IF NOT EXISTS snapshot_sessions (
        key TEXT PRIMARY KEY,
        pos INTEGER NOT NULL, -- order of first appearance, as a replay has it
        body TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS dismissed_suggestions (
        id TEXT PRIMARY KEY,
        created INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS muted_projects (
        project TEXT PRIMARY KEY,
        created INTEGER NOT NULL
      );
    `);
    // Older databases have rules without a mode: those are exact rules.
    if (!this.db.prepare('PRAGMA table_info(rules)').all().some((c) => c.name === 'mode')) {
      this.db.exec("ALTER TABLE rules ADD COLUMN mode TEXT NOT NULL DEFAULT 'exact'");
    }
    this.insert = this.db.prepare('INSERT INTO events (ts, key, type, body) VALUES (?, ?, ?, ?)');
    this.receipt = this.db.prepare("SELECT 1 FROM events WHERE key = ? AND json_extract(body, '$.eid') = ? AND json_extract(body, '$.eid') IS NOT NULL LIMIT 1");
    this.durable = path !== ':memory:';
    this.version = version;
    this.snapshotEvery = snapshotEvery;
    this.sessions = new Map();
    this.seqs = new Map(); // `${session}|${source}` -> highest sequence accepted
    this.lastId = 0; // newest event folded into `sessions`
    this.unsaved = 0; // events folded since the last snapshot
    this.changed = new Set(); // sessions whose snapshot row is out of date
    this.rewriteAll = false; // the snapshot rows belong to another fold: replace them all
    this.listeners = new Set();
    this.load();
  }

  // Start from the snapshot when it was made by this same code, and replay
  // only the events after it; otherwise replay the whole log.
  load() {
    let snap = null;
    try {
      const row = this.db.prepare('SELECT version, last_id, body FROM snapshot WHERE id = 1').get();
      if (row && row.version === this.version) {
        const body = JSON.parse(row.body);
        if (Array.isArray(body.seqs)) {
          const sessions = this.db.prepare('SELECT body FROM snapshot_sessions ORDER BY pos').all().map((r) => JSON.parse(r.body));
          snap = { lastId: row.last_id, seqs: body.seqs, sessions };
        }
      }
    } catch {
      snap = null; // unreadable: the log is still there
    }
    if (!snap) return this.rebuild();
    this.sessions = new Map(snap.sessions.map((s) => [s.key, s]));
    this.seqs = new Map(snap.seqs);
    this.lastId = snap.lastId;
    this.replay(snap.lastId);
  }

  // Replay the whole log, ignoring any snapshot. This is what a snapshot must
  // always agree with.
  rebuild() {
    this.rewriteAll = true;
    this.changed.clear();
    this.sessions = new Map();
    this.seqs = new Map();
    this.lastId = 0;
    this.replay(0);
  }

  replay(after) {
    let n = 0;
    // Hold the statement for the whole loop: on Node 22.13 a statement that
    // nothing references can be collected mid-iteration ("statement has been
    // finalized"), which the macOS runner hits on long replays.
    const rows = this.db.prepare('SELECT id, body FROM events WHERE id > ? ORDER BY id');
    for (const row of rows.iterate(after)) {
      this.lastId = row.id;
      n++;
      const ev = JSON.parse(row.body);
      if (ev.late) continue;
      const key = sessionKey(ev);
      this.inOrder(key, ev);
      // A row the reducer cannot fold (written before append checked, or
      // made unreadable by a code change) is skipped, so one bad report can
      // never stop the board from starting.
      try {
        this.sessions.set(key, reduce(this.sessions.get(key), ev));
        this.changed.add(key);
      } catch {
        this.skipped = (this.skipped || 0) + 1;
      }
    }
    this.unsaved = n;
    this.replayed = n; // events folded at start-up, after the snapshot if there was one
    if (n >= this.snapshotEvery) this.saveSnapshot();
    return n;
  }

  // Only the sessions changed since the last save are written: with
  // thousands of archived sessions a full rewrite blocked the hub for a
  // noticeable moment every few thousand events. One transaction, so a crash
  // leaves the old snapshot or the new one, never half of each.
  saveSnapshot() {
    if (!this.lastId) return false;
    this.db.exec('BEGIN');
    try {
      if (this.rewriteAll) this.db.exec('DELETE FROM snapshot_sessions');
      const put = this.db.prepare('INSERT OR REPLACE INTO snapshot_sessions (key, pos, body) VALUES (?, ?, ?)');
      let pos = 0;
      for (const [key, s] of this.sessions) {
        if (this.rewriteAll || this.changed.has(key)) put.run(key, pos, JSON.stringify(s));
        pos++;
      }
      this.db.prepare('INSERT OR REPLACE INTO snapshot (id, version, last_id, ts, body) VALUES (1, ?, ?, ?, ?)')
        .run(this.version, this.lastId, Date.now(), JSON.stringify({ seqs: [...this.seqs] }));
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    this.changed.clear();
    this.rewriteAll = false;
    this.unsaved = 0;
    return true;
  }

  // Reporters that number their events (the hook bridge, remote senders) get
  // out-of-order protection: a report whose sequence is not higher than the
  // last one accepted from the same source is recorded but never applied.
  inOrder(key, ev) {
    if (ev.seq == null) return true;
    const k = `${key}|${ev.source || ''}`;
    const last = this.seqs.get(k);
    if (last != null && ev.seq <= last) return false;
    this.seqs.set(k, ev.seq);
    return true;
  }

  append(ev) {
    const key = sessionKey(ev);
    // Idempotent ingestion: an event that names itself is applied once, however
    // many times it is delivered. The event row is its own receipt.
    if (ev.eid && this.receipt.get(key, typeof ev.eid === 'number' ? ev.eid : String(ev.eid))) return this.sessions.get(key);
    const seqKey = `${key}|${ev.source || ''}`;
    const lastSeq = this.seqs.get(seqKey);
    if (!this.inOrder(key, ev)) {
      this.record(ev.ts, key, ev.type, JSON.stringify({ ...ev, late: true }));
      return this.sessions.get(key);
    }
    // Fold before recording: a report the reducer refuses is never written,
    // so it cannot break the next start-up's replay of the log.
    const prev = this.sessions.get(key);
    let next;
    try {
      next = reduce(prev, ev);
    } catch (err) {
      // Give back the sequence number this refused report claimed.
      if (lastSeq === undefined) this.seqs.delete(seqKey); else this.seqs.set(seqKey, lastSeq);
      throw err;
    }
    this.record(ev.ts, key, ev.type, JSON.stringify(ev));
    this.sessions.set(key, next);
    this.changed.add(key);
    for (const fn of this.listeners) fn(next, prev, ev);
    if (this.unsaved >= this.snapshotEvery) this.saveSnapshot();
    return next;
  }

  record(ts, key, type, body) {
    this.lastId = Number(this.insert.run(ts, key, type, body).lastInsertRowid);
    this.unsaved++;
  }

  get(key) {
    return this.sessions.get(key);
  }

  list() {
    return [...this.sessions.values()];
  }

  events(key, limit = 200) {
    return this.db
      .prepare('SELECT id, body FROM events WHERE key = ? ORDER BY id DESC LIMIT ?')
      .all(key, limit)
      .map((r) => ({ id: r.id, ...JSON.parse(r.body) }))
      .reverse();
  }

  // Words anywhere in what the board saw of the conversations: prompts, the
  // agents' replies, the commands and questions they asked about, the human's
  // replies. Newest first, one hit per session. Read on request from the log,
  // so nothing extra is kept or indexed.
  search(q, { limit = 30, scan = 20000 } = {}) {
    const words = String(q).toLowerCase().split(/\s+/).filter(Boolean).slice(0, 5);
    if (!words.length) return [];
    const like = (w) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const rows = this.db.prepare(`SELECT id, ts, key, type, body FROM events
      WHERE type IN ('prompt.submitted','turn.completed','turn.failed','permission.requested','question.asked','reply.sent','session.imported')
      ${words.map(() => "AND body LIKE ? ESCAPE '\\'").join(' ')}
      ORDER BY id DESC LIMIT ?`).all(...words.map(like), scan);
    const out = [];
    const seen = new Set();
    for (const r of rows) {
      if (seen.has(r.key)) continue;
      const d = JSON.parse(r.body).data || {};
      const text = [d.prompt, d.message, d.error, d.text, d.title, d.last_prompt, d.last_message,
        d.input && (d.input.command || d.input.file_path || JSON.stringify(d.input))].filter((x) => typeof x === 'string').join('\n');
      const lower = text.toLowerCase();
      if (!words.every((w) => lower.includes(w))) continue; // the match was in a field not shown
      seen.add(r.key);
      const at = lower.indexOf(words[0]);
      const from = Math.max(0, at - 60);
      out.push({ key: r.key, ts: r.ts, type: r.type, snippet: (from ? '…' : '') + text.slice(from, at + 140).replace(/\s+/g, ' ') + (at + 140 < text.length ? '…' : '') });
      if (out.length >= limit) break;
    }
    return out;
  }

  // Global rules: "this exact request is always fine, in any session".
  rules() {
    return this.db.prepare('SELECT tool, detail, mode, created FROM rules ORDER BY created').all();
  }
  addRule(tool, detail, created, mode = 'exact') {
    this.db.prepare('INSERT OR REPLACE INTO rules (tool, detail, mode, created) VALUES (?, ?, ?, ?)').run(tool, detail, mode, created);
  }
  removeRule(tool, detail) {
    this.db.prepare('DELETE FROM rules WHERE tool = ? AND detail = ?').run(tool, detail);
  }

  // Projects the human muted as a whole: their sessions still queue, but
  // never push or beep. Kept apart from the event log because a project is
  // not a session, and a new session in it should be muted from its first event.
  mutedProjects() {
    return new Set(this.db.prepare('SELECT project FROM muted_projects').all().map((r) => r.project));
  }
  muteProject(project, muted, created = Date.now()) {
    if (muted) this.db.prepare('INSERT OR REPLACE INTO muted_projects (project, created) VALUES (?, ?)').run(project, created);
    else this.db.prepare('DELETE FROM muted_projects WHERE project = ?').run(project);
  }

  // Suggestions the human turned down, so they are not proposed again.
  dismissedSuggestions() {
    return new Set(this.db.prepare('SELECT id FROM dismissed_suggestions').all().map((r) => r.id));
  }
  dismissSuggestion(id, created = Date.now()) {
    this.db.prepare('INSERT OR REPLACE INTO dismissed_suggestions (id, created) VALUES (?, ?)').run(id, created);
  }
  // Events of the given types since `since`, in order, for the learner.
  // `only` keeps a type to the named tools (most tool runs are not questions).
  // `slim` types come back with only who, when and which tool: their inputs
  // can be long commands the reader does not need, and parsing them was most
  // of the cost.
  eventsOfTypes(types, since, { only = {}, slim = [] } = {}) {
    const marks = (xs) => xs.map(() => '?').join(', ');
    const plain = types.filter((t) => !only[t]);
    const kept = Object.entries(only).filter(([t]) => types.includes(t));
    const where = [`type IN (${marks(plain)})`, ...kept.map(([, tools]) => `(type = ? AND json_extract(body, '$.data.tool') IN (${marks(tools)}))`)].join(' OR ');
    // A slim event keeps the tool, the call's id and its input (unless the input is
    // large, then only a mark), so it still says which request it answered.
    const base = `json_object('agent', json_extract(body, '$.agent'), 'session_id', json_extract(body, '$.session_id'), 'ts', json_extract(body, '$.ts'), 'type', type, 'data', json_object('tool', json_extract(body, '$.data.tool'), 'use', json_extract(body, '$.data.use')))`;
    const body = slim.length
      ? `CASE WHEN type NOT IN (${marks(slim)}) THEN body WHEN json_type(body, '$.data.input') IS NULL THEN ${base}
          WHEN length(json_extract(body, '$.data.input')) <= ${SLIM_INPUT} THEN json_set(${base}, '$.data.input', json_extract(body, '$.data.input'))
          ELSE json_set(${base}, '$.data.large', json('true')) END`
      : 'body';
    return this.db.prepare(`SELECT ${body} AS body FROM events WHERE ts > ? AND (${where}) ORDER BY id`)
      .all(...slim, since, ...plain, ...kept.flatMap(([t, tools]) => [t, ...tools]))
      .map((r) => JSON.parse(r.body));
  }

  onChange(fn) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  close() {
    if (this.durable && this.unsaved) {
      try { this.saveSnapshot(); } catch { /* the log is complete without it */ }
    }
    this.db.close();
  }
}
