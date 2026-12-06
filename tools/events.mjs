#!/usr/bin/env node
// Claude Code のセッションログ（エージェント自身のイベントログ）を残し、検索できるようにする。外部依存なし。
//
//   events.mjs sync       セッションログを .kb/sessions/ に写し、.kb/events.sqlite に足す（増えた分だけ）
//   events.mjs describe   表と列、イベントの種類とツールごとの件数、期間を出す
//   events.mjs search <語>... [--type user|assistant|tool_use|tool_result] [--tool <名前>]
//                                    [--session <ID の先頭>] [--from YYYY-MM-DD] [--through YYYY-MM-DD] [--limit 20]
//   events.mjs query "<SELECT 文>"   読み取り専用で SQL を実行する
//   events.mjs sessions [--limit 30] セッションを新しい順に出す
//   events.mjs read <セッション ID の先頭> [--from <id>] [--limit 40] [--full]   セッションのイベントを順に読む
//
// 口は記事の Tardigrade（describe・search・query）に合わせた。kb.mjs とは .kb/events.sqlite だけでつながる。
// 外すときは、このファイルと .kb/events.sqlite を消す（kb.mjs はファイルがなければつながない）。
//
// 入っているもの:
//   events          利用者の発言、Claude の発言、ツールの呼び出しと結果。サブエージェントの分も含む
//   sessions        セッションごとの題名、最初の依頼、期間、件数
//   slack_messages  Slack の検索ツールの結果から取り出した投稿の原文（チャンネルと ts で1件）
//   slack_threads   slack_read_thread の結果（スレッドの原文）
//   drive_docs      Google Drive の read_file_content の結果（会議メモと文字起こしなど）
//   raw_search      slack_messages・slack_threads・drive_docs の全文検索。kb.mjs search が引く
//
// ワークスペースのルートは lib/config.mjs の順で決める。--src <dir> でセッションログの元の場所を差し替えられる（テスト用）。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { findRoot, toolCommand } from './lib/config.mjs';

const args = process.argv.slice(2);
const cmd = args[0];
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const FLAGS = ['--root', '--src', '--type', '--tool', '--session', '--from', '--through', '--limit'];
const ROOT = findRoot(args);
const SELF = toolCommand(ROOT, fileURLToPath(import.meta.url));
// Claude Code は、作業ディレクトリの英数字以外を - に置き換えた名前でログを置く
const SRC = path.resolve(opt('--src') ?? path.join(os.homedir(), '.claude', 'projects', ROOT.replace(/[^A-Za-z0-9]/g, '-')));
const MIRROR = path.join(ROOT, '.kb', 'sessions');
const DB_FILE = path.join(ROOT, '.kb', 'events.sqlite');

// 全文検索に入れる文字数の上限。超えた分は切り、元の長さを chars に残す。全文は .kb/sessions/ の jsonl にある
const CAP = { tool_use: 5000, tool_result: 20000 };
const SLACK_SEARCH = /^mcp__.*[Ss]lack.*__slack_search_(public|public_and_private)$/;
const SLACK_THREAD = /^mcp__.*[Ss]lack.*__slack_read_thread$/;
const DRIVE_READ = /^mcp__.*Drive.*__read_file_content$/;
const isRawTool = (t) => SLACK_SEARCH.test(t) || SLACK_THREAD.test(t) || DRIVE_READ.test(t);

const SCHEMA = `
CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, offset INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (session_id TEXT PRIMARY KEY, title TEXT, first_prompt TEXT, started_at TEXT, ended_at TEXT, events INTEGER);
CREATE TABLE IF NOT EXISTS session_titles (session_id TEXT PRIMARY KEY, title TEXT);
CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, session_id TEXT, agent TEXT, ts TEXT, type TEXT, tool TEXT,
  tool_use_id TEXT, uuid TEXT, block INTEGER, chars INTEGER, text TEXT, UNIQUE (uuid, block));
CREATE INDEX IF NOT EXISTS events_session ON events (session_id, id);
CREATE INDEX IF NOT EXISTS events_tool_use ON events (tool_use_id);
CREATE VIRTUAL TABLE IF NOT EXISTS events_fts USING fts5(text, content='events', content_rowid='id', tokenize='trigram');
CREATE TABLE IF NOT EXISTS slack_messages (channel_id TEXT, ts TEXT, channel TEXT, thread_ts TEXT, user TEXT, user_id TEXT,
  time TEXT, date TEXT, permalink TEXT, text TEXT, session_id TEXT, PRIMARY KEY (channel_id, ts));
CREATE TABLE IF NOT EXISTS slack_threads (channel_id TEXT, thread_ts TEXT, fetched_at TEXT, text TEXT, session_id TEXT,
  PRIMARY KEY (channel_id, thread_ts));
CREATE TABLE IF NOT EXISTS drive_docs (file_id TEXT PRIMARY KEY, title TEXT, fetched_at TEXT, chars INTEGER, text TEXT, session_id TEXT);
CREATE VIRTUAL TABLE IF NOT EXISTS raw_search USING fts5(kind, ref, title, updated UNINDEXED, body, tokenize='trigram');
`;

const TABLE_NOTES = {
  sessions: 'Claude Code のセッション。title は Claude Code が付けた題名、first_prompt は最初の依頼の先頭、日時は ISO 8601（UTC）',
  events: 'セッションのイベント。type は user | assistant | tool_use | tool_result。tool はツール名、agent はサブエージェントの ID（本体は NULL）。text は上限で切ってあり、元の長さは chars。順番は id',
  slack_messages: 'Slack の検索ツールの結果から取り出した投稿の原文。date は Asia/Tokyo の日付。Claude が検索した範囲だけが入る',
  slack_threads: 'slack_read_thread の結果（スレッドの原文）。同じスレッドは最後に読んだものだけ',
  drive_docs: 'Google Drive の read_file_content の結果（会議メモと文字起こしなど）。同じファイルは最後に読んだものだけ',
  raw_search: 'slack_messages・slack_threads・drive_docs の全文検索（FTS5、trigram）。kind は slack | slack-thread | drive',
};

// ---- 写し ----

// 元の場所にあるファイルを .kb/sessions/ に写す。消さない。元が小さくなっていたら写さない（残っているほうを守る）
function mirror() {
  let copied = 0;
  const walk = (dir, relDir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = path.join(relDir, ent.name);
      const src = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (relDir === '' && ent.name === 'memory') continue;
        walk(src, rel);
      } else if (ent.isFile()) {
        const dst = path.join(MIRROR, rel);
        const s = fs.statSync(src);
        const d = fs.existsSync(dst) ? fs.statSync(dst) : null;
        if (d && s.size <= d.size) continue;
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst);
        copied++;
      }
    }
  };
  if (fs.existsSync(SRC)) walk(SRC, '');
  fs.mkdirSync(MIRROR, { recursive: true });
  fs.writeFileSync(path.join(MIRROR, '.last_mirror'), new Date().toISOString());
  return copied;
}

// ---- 取り込み ----

function openDb(readOnly = false) {
  if (readOnly) return new DatabaseSync(DB_FILE, { readOnly: true });
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  const db = new DatabaseSync(DB_FILE);
  db.exec('PRAGMA busy_timeout = 20000; PRAGMA journal_mode = WAL;');
  db.exec(SCHEMA);
  return db;
}

// ツールの結果は JSON の文字列で返ることがある。そのままでは日本語が \uXXXX のままで検索に掛からないので、
// 文字列の値だけを取り出してつなぐ
function flatten(text) {
  const t = text.trimStart();
  if (!(t.startsWith('{') || t.startsWith('['))) return text;
  let v;
  try {
    v = JSON.parse(t);
  } catch {
    return text;
  }
  const out = [];
  const visit = (x) => {
    if (typeof x === 'string') out.push(x);
    else if (x && typeof x === 'object') for (const c of Object.values(x)) visit(c);
    else if (x !== null && x !== undefined) out.push(String(x));
  };
  visit(v);
  return out.join('\n');
}

const blockText = (content) =>
  typeof content === 'string' ? content : Array.isArray(content) ? content.filter((b) => b?.type === 'text').map((b) => b.text).join('\n') : '';

// 大きな結果は Claude Code が別のファイルに逃がし、ログには置き場所だけを残す。写しの中から読み戻す
function restorePersisted(text) {
  const m = text.match(/Full output saved to: (\S+)/);
  if (!m || !text.includes('persisted-output')) return text;
  const parts = m[1].split(path.sep);
  const at = parts.lastIndexOf('tool-results');
  if (at < 1) return text;
  const file = path.join(MIRROR, ...parts.slice(at - 1));
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : text;
}

const jsonOr = (text) => {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

function parseSlackSearch(raw) {
  const results = jsonOr(raw)?.results;
  if (typeof results !== 'string') return [];
  const out = [];
  for (const chunk of results.split(/^### Result \d+ of \d+\s*$/m).slice(1)) {
    const ch = chunk.match(/^Channel: (.*?) \(ID: (\w+)\)/m);
    const ts = chunk.match(/^Message_ts: ([\d.]+)/m)?.[1];
    if (!ch || !ts) continue;
    const from = chunk.match(/^From: (.*?)(?: <[^>]*>)? \(ID: (\w+)\)/m);
    const time = chunk.match(/^Time: (.*)$/m)?.[1].trim() ?? null;
    const permalink = chunk.match(/^Permalink: \[link\]\((.*?)\)/m)?.[1] ?? null;
    const body = chunk.split(/^Text: ?\n?/m)[1] ?? '';
    out.push({
      channel_id: ch[2], ts, channel: ch[1], thread_ts: permalink?.match(/thread_ts=([\d.]+)/)?.[1] ?? null,
      user: from?.[1] ?? null, user_id: from?.[2] ?? null, time, date: time?.match(/^\d{4}-\d{2}-\d{2}/)?.[0] ?? null,
      permalink, text: body.replace(/\n---\s*$/, '').trim(),
    });
  }
  return out;
}

function driveTitle(text) {
  for (const m of text.matchAll(/^#{1,3}\s+(.+)$/gm)) {
    const t = m[1].replace(/[*_`\\]/g, '').trim();
    if (t && !/メモ$/.test(t)) return t.slice(0, 120);
  }
  return text.trim().split('\n')[0]?.slice(0, 120) ?? '';
}

const REBUILD_SESSIONS = `
  DELETE FROM sessions;
  INSERT INTO sessions
    SELECT e.session_id, (SELECT title FROM session_titles t WHERE t.session_id = e.session_id),
      (SELECT substr(replace(text, char(10), ' '), 1, 200) FROM events f WHERE f.session_id = e.session_id AND f.type = 'user' AND f.agent IS NULL ORDER BY f.id LIMIT 1),
      min(e.ts), max(e.ts), count(*)
    FROM events e WHERE e.session_id IS NOT NULL GROUP BY e.session_id;`;
const REBUILD_RAW = `
  DELETE FROM raw_search;
  INSERT INTO raw_search SELECT 'slack', coalesce(permalink, channel_id || '/' || ts), channel || ' ' || coalesce(user, ''), date, text FROM slack_messages;
  INSERT INTO raw_search SELECT 'slack-thread', 'slack:' || channel_id || '/' || thread_ts, 'スレッド ' || channel_id || ' ' || thread_ts, substr(fetched_at, 1, 10), text FROM slack_threads;
  INSERT INTO raw_search SELECT 'drive', 'https://drive.google.com/open?id=' || file_id, title, substr(fetched_at, 1, 10), text FROM drive_docs;`;

function ingest(db) {
  const st = {
    offset: db.prepare('SELECT offset FROM files WHERE path = ?'),
    setOffset: db.prepare('INSERT INTO files (path, offset) VALUES (?, ?) ON CONFLICT(path) DO UPDATE SET offset = excluded.offset'),
    event: db.prepare('INSERT OR IGNORE INTO events (session_id, agent, ts, type, tool, tool_use_id, uuid, block, chars, text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    fts: db.prepare('INSERT INTO events_fts (rowid, text) VALUES (?, ?)'),
    toolOf: db.prepare("SELECT tool, text FROM events WHERE tool_use_id = ? AND type = 'tool_use' LIMIT 1"),
    title: db.prepare('INSERT INTO session_titles (session_id, title) VALUES (?, ?) ON CONFLICT(session_id) DO UPDATE SET title = excluded.title'),
    slack: db.prepare(`INSERT INTO slack_messages VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(channel_id, ts) DO UPDATE SET text = excluded.text, session_id = excluded.session_id WHERE length(excluded.text) >= length(text)`),
    thread: db.prepare(`INSERT INTO slack_threads VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(channel_id, thread_ts) DO UPDATE SET fetched_at = excluded.fetched_at, text = excluded.text, session_id = excluded.session_id WHERE excluded.fetched_at >= fetched_at`),
    drive: db.prepare(`INSERT INTO drive_docs VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(file_id) DO UPDATE SET title = excluded.title, fetched_at = excluded.fetched_at, chars = excluded.chars, text = excluded.text, session_id = excluded.session_id WHERE excluded.fetched_at >= fetched_at`),
  };
  const counts = { files: 0, events: 0, raw: 0 };
  const add = (d, block, type, tool, toolUseId, text, cap) => {
    if (!text) return;
    const kept = cap && text.length > cap ? text.slice(0, cap) : text;
    const r = st.event.run(d.sessionId ?? null, d.agentId ?? null, d.timestamp ?? null, type, tool, toolUseId, d.uuid, block, text.length, kept);
    if (r.changes === 0) return;
    st.fts.run(r.lastInsertRowid, kept);
    counts.events++;
  };
  const raw = (d, tool, input, text) => {
    if (SLACK_SEARCH.test(tool)) {
      for (const m of parseSlackSearch(text)) {
        st.slack.run(m.channel_id, m.ts, m.channel, m.thread_ts, m.user, m.user_id, m.time, m.date, m.permalink, m.text, d.sessionId ?? null);
        counts.raw++;
      }
    } else if (SLACK_THREAD.test(tool) && input?.channel_id && input?.message_ts) {
      const body = jsonOr(text)?.messages;
      if (typeof body !== 'string') return;
      st.thread.run(input.channel_id, String(input.message_ts), d.timestamp ?? '', body, d.sessionId ?? null);
      counts.raw++;
    } else if (DRIVE_READ.test(tool) && input?.fileId) {
      const body = jsonOr(text)?.fileContent;
      if (typeof body !== 'string') return;
      st.drive.run(input.fileId, driveTitle(body), d.timestamp ?? '', body.length, body, d.sessionId ?? null);
      counts.raw++;
    }
  };

  const files = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.name.endsWith('.jsonl')) files.push(p);
    }
  };
  if (fs.existsSync(MIRROR)) walk(MIRROR);

  for (const file of files.sort()) {
    const rel = path.relative(MIRROR, file);
    const size = fs.statSync(file).size;
    const from = st.offset.get(rel)?.offset ?? 0;
    if (size <= from) continue;
    const buf = Buffer.alloc(size - from);
    const fd = fs.openSync(file, 'r');
    fs.readSync(fd, buf, 0, buf.length, from);
    fs.closeSync(fd);
    // 書きかけの最後の行は次回に回す
    const end = buf.lastIndexOf(0x0a);
    if (end < 0) continue;
    db.exec('BEGIN IMMEDIATE');
    const pending = new Map(); // このファイルの中で見た tool_use
    for (const line of buf.subarray(0, end).toString('utf8').split('\n')) {
      if (!line.includes('"type":"user"') && !line.includes('"type":"assistant"') && !line.includes('-title"')) continue;
      const d = jsonOr(line);
      if (!d) continue;
      if (d.type === 'ai-title' || d.type === 'custom-title') {
        const t = d.aiTitle ?? d.customTitle;
        if (d.sessionId && t) st.title.run(d.sessionId, t);
        continue;
      }
      if ((d.type !== 'user' && d.type !== 'assistant') || !d.uuid) continue;
      const content = d.message?.content;
      if (typeof content === 'string') {
        add(d, 0, d.type, null, null, content);
        continue;
      }
      if (!Array.isArray(content)) continue;
      content.forEach((b, i) => {
        if (b?.type === 'text') add(d, i, d.type, null, null, b.text);
        else if (b?.type === 'tool_use') {
          pending.set(b.id, { tool: b.name, input: b.input });
          add(d, i, 'tool_use', b.name, b.id, JSON.stringify(b.input ?? {}), CAP.tool_use);
        } else if (b?.type === 'tool_result') {
          let use = pending.get(b.tool_use_id);
          if (!use) {
            const row = st.toolOf.get(b.tool_use_id);
            if (row) use = { tool: row.tool, input: jsonOr(row.text) };
          }
          const tool = use?.tool ?? null;
          const text = restorePersisted(blockText(b.content));
          if (tool && isRawTool(tool)) raw(d, tool, use.input, text);
          add(d, i, 'tool_result', tool, b.tool_use_id, flatten(text), tool && isRawTool(tool) ? 0 : CAP.tool_result);
        }
      });
    }
    st.setOffset.run(rel, from + end + 1);
    db.exec('COMMIT');
    counts.files++;
  }

  if (counts.events > 0 || counts.files > 0) db.exec(`BEGIN IMMEDIATE; ${REBUILD_SESSIONS} COMMIT;`);
  if (counts.raw > 0) db.exec(`BEGIN IMMEDIATE; ${REBUILD_RAW} COMMIT;`);
  return counts;
}

function sync() {
  const t = Date.now();
  // 元の場所も写しもなければ、何も作らない（計測用のコピーやテストのワークスペース）
  if (!fs.existsSync(SRC) && !fs.existsSync(MIRROR)) return;
  const copied = mirror();
  const db = openDb();
  const c = ingest(db);
  db.close();
  if (!args.includes('--quiet')) console.log(`.kb/sessions に ${copied} ファイルを写し、${c.files} ファイルから ${c.events} イベントを足した（${((Date.now() - t) / 1000).toFixed(1)} 秒）`);
}

// 指定した日以降のイベントと原文を索引から消す。計測（kb-bench.sh）で、質問より前のログだけを残すために使う。
// 写し（.kb/sessions/）がある場所では使わない（次の sync で戻らないので、索引だけが欠ける）
function trim() {
  const cutoff = args[1];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cutoff ?? '')) {
    console.error(`使い方: ${SELF} trim YYYY-MM-DD --root <計測用のコピー>`);
    process.exitCode = 2;
    return;
  }
  if (fs.existsSync(MIRROR)) {
    console.error('.kb/sessions がある場所では trim しない。計測用のコピーに対して使う');
    process.exitCode = 1;
    return;
  }
  const db = openDb();
  db.exec('BEGIN IMMEDIATE');
  db.prepare('DELETE FROM events_fts WHERE rowid IN (SELECT id FROM events WHERE ts >= ?)').run(cutoff);
  db.prepare('DELETE FROM events WHERE ts >= ?').run(cutoff);
  db.prepare('DELETE FROM slack_messages WHERE session_id NOT IN (SELECT DISTINCT session_id FROM events) OR date >= ?').run(cutoff);
  db.prepare('DELETE FROM slack_threads WHERE fetched_at >= ?').run(cutoff);
  db.prepare('DELETE FROM drive_docs WHERE fetched_at >= ?').run(cutoff);
  db.exec(`${REBUILD_SESSIONS} ${REBUILD_RAW} COMMIT; VACUUM;`);
  db.close();
}

// ---- 読む側 ----

const cellText = (v) => (v === null || v === undefined ? '' : String(v).replace(/\t/g, ' ').replace(/\r?\n/g, '\\n'));
function printRows(rows) {
  if (rows.length === 0) return console.log('(0 行)');
  const cols = Object.keys(rows[0]);
  console.log(cols.join('\t'));
  for (const r of rows) console.log(cols.map((c) => cellText(r[c])).join('\t'));
  console.log(`(${rows.length} 行)`);
}

function need() {
  if (fs.existsSync(DB_FILE)) return openDb(true);
  console.error(`.kb/events.sqlite がない。${SELF} sync を実行する`);
  process.exitCode = 1;
  return null;
}

function describe() {
  const d = need();
  if (!d) return;
  for (const { name } of d.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE '%_fts%' AND name NOT LIKE 'raw_search_%' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('files', 'session_titles') ORDER BY rowid").all()) {
    const cols = d.prepare(`PRAGMA table_info(${name})`).all().map((c) => c.name);
    console.log(`${name}（${d.prepare(`SELECT count(*) AS n FROM ${name}`).get().n} 行）: ${cols.join(', ')}`);
    if (TABLE_NOTES[name]) console.log(`  ${TABLE_NOTES[name]}`);
  }
  const span = d.prepare('SELECT min(ts) AS a, max(ts) AS b FROM events').get();
  console.log(`\n期間: ${span.a ?? '-'} 〜 ${span.b ?? '-'}`);
  console.log('\nイベントの種類とツール（多い順に 30）:');
  printRows(d.prepare("SELECT type, coalesce(tool, '') AS tool, count(*) AS n FROM events GROUP BY type, tool ORDER BY n DESC LIMIT 30").all());
}

// すべての語を含むイベントを返す。trigram は3文字未満の語を MATCH できないので、その語は LIKE で絞る
function search() {
  const terms = [];
  for (let i = 1; i < args.length; i++) {
    if (FLAGS.includes(args[i])) i++;
    else if (!args[i].startsWith('--')) terms.push(args[i]);
  }
  if (terms.length === 0) {
    console.error(`使い方: ${SELF} search <語>... [--type <種類>] [--tool <名前>] [--session <ID>] [--from YYYY-MM-DD] [--through YYYY-MM-DD] [--limit 20]`);
    process.exitCode = 2;
    return;
  }
  const d = need();
  if (!d) return;
  const long = terms.filter((t) => [...t].length >= 3);
  const where = [];
  const params = [];
  if (long.length) {
    where.push('events_fts MATCH ?');
    params.push(long.map((t) => `"${t.replace(/"/g, '""')}"`).join(' AND '));
  }
  for (const t of terms.filter((x) => [...x].length < 3)) {
    where.push('e.text LIKE ?');
    params.push(`%${t}%`);
  }
  for (const [flag, col] of [['--type', 'e.type'], ['--tool', 'e.tool']]) {
    if (opt(flag)) {
      where.push(`${col} = ?`);
      params.push(opt(flag));
    }
  }
  if (opt('--session')) {
    where.push('e.session_id LIKE ?');
    params.push(`${opt('--session')}%`);
  }
  if (opt('--from')) {
    where.push('e.ts >= ?');
    params.push(opt('--from'));
  }
  if (opt('--through')) {
    where.push('e.ts < ?');
    params.push(`${opt('--through')}T99`);
  }
  const from = long.length ? 'events_fts JOIN events e ON e.id = events_fts.rowid' : 'events e';
  const order = long.length ? 'ORDER BY bm25(events_fts), e.id DESC' : 'ORDER BY e.id DESC';
  const rows = d.prepare(`SELECT e.id, e.session_id, e.ts, e.type, e.tool, e.agent, e.text FROM ${from} WHERE ${where.join(' AND ')} ${order} LIMIT ?`).all(...params, Number(opt('--limit') ?? 20));
  printRows(rows.map((r) => ({ id: r.id, session: r.session_id?.slice(0, 8), ts: r.ts?.slice(0, 16), type: r.type, tool: r.tool, agent: r.agent ? 'sub' : '', snippet: snippet(r.text, terms) })));
}

function snippet(body, terms) {
  const at = Math.min(...terms.map((t) => body.indexOf(t)).filter((i) => i >= 0), body.length);
  const from = Math.max(0, at - 60);
  return (from > 0 ? '…' : '') + body.slice(from, from + 200).replace(/\s+/g, ' ') + (from + 200 < body.length ? '…' : '');
}

function query() {
  const q = args[1];
  if (!q) {
    console.error(`使い方: ${SELF} query "<SELECT 文>"`);
    process.exitCode = 2;
    return;
  }
  const d = need();
  if (!d) return;
  try {
    printRows(d.prepare(q).all());
  } catch (e) {
    console.error(`SQL エラー: ${e.message}`);
    process.exitCode = 1;
  }
}

function sessions() {
  const d = need();
  if (!d) return;
  printRows(d.prepare('SELECT session_id, substr(started_at, 1, 16) AS started, substr(ended_at, 1, 16) AS ended, events, title, substr(first_prompt, 1, 80) AS first_prompt FROM sessions ORDER BY started_at DESC LIMIT ?').all(Number(opt('--limit') ?? 30)));
}

function read() {
  const id = args[1];
  if (!id || id.startsWith('--')) {
    console.error(`使い方: ${SELF} read <セッション ID の先頭> [--from <id>] [--limit 40] [--full]`);
    process.exitCode = 2;
    return;
  }
  const d = need();
  if (!d) return;
  const full = args.includes('--full');
  const rows = d.prepare('SELECT id, ts, type, tool, agent, chars, text FROM events WHERE session_id LIKE ? AND id >= ? ORDER BY id LIMIT ?').all(`${id}%`, Number(opt('--from') ?? 0), Number(opt('--limit') ?? 40));
  for (const r of rows) {
    const body = full || r.text.length <= 600 ? r.text : `${r.text.slice(0, 600)}…（全 ${r.chars} 字）`;
    console.log(`--- ${r.id} ${r.ts?.slice(0, 19) ?? ''} ${r.type}${r.tool ? ` ${r.tool}` : ''}${r.agent ? ' (sub)' : ''}\n${body}`);
  }
  console.log(`(${rows.length} 件${rows.length ? `。続きは --from ${rows.at(-1).id + 1}` : ''})`);
}

const COMMANDS = { sync, describe, search, query, sessions, read, trim };
if (COMMANDS[cmd]) COMMANDS[cmd]();
else {
  console.error(`使い方: ${SELF} sync | describe | search <語>... | query "<SELECT 文>" | sessions | read <セッション ID>`);
  process.exitCode = 2;
}
