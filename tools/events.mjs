#!/usr/bin/env node
// Claude Code のセッションログ（エージェント自身のイベントログ）を残し、検索できるようにする。外部依存なし。
//
//   events.mjs sync       セッションログを .kb/log.sqlite にそのまま入れ、.kb/events.sqlite（検索用の索引）に足す（増えた分だけ）
//   events.mjs describe   表と列、イベントの種類とツールごとの件数、期間を出す
//   events.mjs search <語>... [--type user|assistant|tool_use|tool_result] [--tool <名前>]
//                         [--session <ID の先頭>] [--from YYYY-MM-DD] [--through YYYY-MM-DD] [--limit 20]
//   events.mjs query "<SELECT 文>"   読み取り専用で SQL を実行する。元の行は log.lines（raw が JSON の1行）で引ける
//   events.mjs sessions [--limit 30] セッションを新しい順に出す
//   events.mjs read <セッション ID の先頭> [--from <id>] [--limit 40] [--full]   セッションのイベントを順に読む
//   events.mjs verify [--quick] [--backup]   log.sqlite が壊れていないか、行が欠けたり変わったりしていないかを確かめる
//   events.mjs export <出力先>       log.sqlite から、元のファイルをバイト単位で復元する
//
// 2つのファイルに分ける。
//   .kb/log.sqlite     正本。セッションログの行を1バイトも変えずに入れる。追記だけで、更新と削除は拒む。消さない
//   .kb/events.sqlite  log.sqlite から作る検索用の索引。消しても sync で作り直せる
//
// 壊さずに入れる・壊れたら分かるための仕組み
//   - 入れた行をその場で読み戻し、元のバイト列とハッシュ（SHA-256）を突き合わせる。合わなければ入れない
//   - 元のファイルが書き換わったり縮んだりしていたら、上書きせず、別の世代として全体を入れ直して notices に残す
//   - verify が、SQLite の整合性と、元のファイルごとのハッシュ・行数を確かめ、結果を .kb/events.verify.json に書く
//   - verify --backup は、検査に通ったときだけ .kb/backup/log.sqlite に写しを取る（1世代）
//
// 口は describe・search・query の3つを基本にした。kb.mjs とは .kb/events.sqlite だけでつながる。
// 検索を外すときは、.kb/events.sqlite を消して KB_EVENTS=0 にする。log.sqlite は残す。
//
// events.sqlite に入っているもの:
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
import crypto from 'node:crypto';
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
const PROJECTS = path.join(os.homedir(), '.claude', 'projects');
const SLUG = ROOT.replace(/[^A-Za-z0-9]/g, '-');
const SRC = path.resolve(opt('--src') ?? path.join(PROJECTS, SLUG));

// 取り込む元の場所。ワークスペースのルートで始めたセッションに加えて、その中のサブディレクトリで始めたセッションも入れる。
// サブディレクトリのログは <ルートの名前>-<続き> という名前の場所にあるが、名前だけでは、ルートの隣にある別のディレクトリと
// 区別できない。ログの行にある作業ディレクトリ（cwd）がルートの中にあるものだけを選ぶ。
// 返すのは { dir, prefix }。prefix は log.sqlite の中のパスの先頭に付ける（ルートは空、ほかは「@<続き>/」）
function sourceDirs() {
  const out = [{ dir: SRC, prefix: '' }];
  if (opt('--src') || !fs.existsSync(PROJECTS)) return out;
  for (const name of fs.readdirSync(PROJECTS).sort()) {
    if (!name.startsWith(`${SLUG}-`)) continue;
    const dir = path.join(PROJECTS, name);
    if (!fs.statSync(dir).isDirectory() || !startedInside(dir)) continue;
    out.push({ dir, prefix: `@${name.slice(SLUG.length + 1)}/` });
  }
  return out;
}

// その場所のログが、ワークスペースの中で始めたセッションのものか。最初に見つかった cwd で決める
function startedInside(dir) {
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.jsonl')).sort()) {
    const fd = fs.openSync(path.join(dir, f), 'r');
    const buf = Buffer.alloc(262144);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    fs.closeSync(fd);
    const m = buf.subarray(0, n).toString('utf8').match(/"cwd":"((?:[^"\\]|\\.)*)"/);
    if (!m) continue;
    let cwd;
    try {
      cwd = JSON.parse(`"${m[1]}"`);
    } catch {
      continue;
    }
    return cwd === ROOT || cwd.startsWith(ROOT + path.sep);
  }
  return false;
}
const LOG_FILE = path.join(ROOT, '.kb', 'log.sqlite');
const BACKUP_FILE = path.join(ROOT, '.kb', 'backup', 'log.sqlite');
const SYNC_STAMP = path.join(ROOT, '.kb', 'events.last_sync');
const VERIFY_FILE = path.join(ROOT, '.kb', 'events.verify.json');
const VERIFY_DAYS = 7; // sync --auto-verify が、前回の検査からこれより経っていたら検査する
const DB_FILE = path.join(ROOT, '.kb', 'events.sqlite');

// 全文検索に入れる文字数の上限。超えた分は切り、元の長さを chars に残す。全文は log.sqlite の lines にある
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

// ---- 正本（log.sqlite）----

const LOG_SCHEMA = `
CREATE TABLE IF NOT EXISTS sources (id INTEGER PRIMARY KEY, path TEXT NOT NULL, generation INTEGER NOT NULL, bytes INTEGER NOT NULL,
  lines INTEGER NOT NULL, sha256 TEXT NOT NULL, mtime_ms INTEGER, first_seen TEXT, last_ingested TEXT, UNIQUE (path, generation));
CREATE TABLE IF NOT EXISTS lines (id INTEGER PRIMARY KEY, source_id INTEGER NOT NULL, line_no INTEGER NOT NULL, raw NOT NULL, UNIQUE (source_id, line_no));
CREATE TABLE IF NOT EXISTS blobs (id INTEGER PRIMARY KEY, path TEXT NOT NULL, sha256 TEXT NOT NULL, bytes INTEGER NOT NULL, content BLOB NOT NULL,
  first_seen TEXT, UNIQUE (path, sha256));
CREATE TABLE IF NOT EXISTS blob_state (path TEXT PRIMARY KEY, bytes INTEGER, mtime_ms INTEGER);
CREATE TABLE IF NOT EXISTS notices (id INTEGER PRIMARY KEY, at TEXT, kind TEXT, path TEXT, detail TEXT);
CREATE TRIGGER IF NOT EXISTS lines_no_update BEFORE UPDATE ON lines BEGIN SELECT RAISE(ABORT, 'lines は追記だけ'); END;
CREATE TRIGGER IF NOT EXISTS lines_no_delete BEFORE DELETE ON lines BEGIN SELECT RAISE(ABORT, 'lines は追記だけ'); END;
CREATE TRIGGER IF NOT EXISTS blobs_no_update BEFORE UPDATE ON blobs BEGIN SELECT RAISE(ABORT, 'blobs は追記だけ'); END;
CREATE TRIGGER IF NOT EXISTS blobs_no_delete BEFORE DELETE ON blobs BEGIN SELECT RAISE(ABORT, 'blobs は追記だけ'); END;
CREATE TRIGGER IF NOT EXISTS sources_no_delete BEFORE DELETE ON sources BEGIN SELECT RAISE(ABORT, 'sources は消さない'); END;
`;

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
// UTF-8 として往復できる行は文字列で入れる（SQL の json_extract で引ける）。往復できないバイト列は BLOB のまま入れる
const toStored = (buf) => {
  const text = buf.toString('utf8');
  return Buffer.from(text, 'utf8').equals(buf) ? text : buf;
};
const toBytes = (v) => (typeof v === 'string' ? Buffer.from(v, 'utf8') : Buffer.from(v));

function openLog(readOnly = false) {
  if (readOnly) return new DatabaseSync(LOG_FILE, { readOnly: true });
  fs.mkdirSync(path.dirname(LOG_FILE), { recursive: true });
  const db = new DatabaseSync(LOG_FILE);
  db.exec('PRAGMA busy_timeout = 20000; PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;');
  db.exec(LOG_SCHEMA);
  return db;
}

// 元の場所（sourceDirs）のファイルを log.sqlite に入れる。jsonl は行ごと、ほかのファイルは丸ごと。直下の memory/ は入れない
function ingestLog(log) {
  const now = new Date().toISOString();
  const st = {
    latest: log.prepare('SELECT * FROM sources WHERE path = ? ORDER BY generation DESC LIMIT 1'),
    newSource: log.prepare("INSERT INTO sources (path, generation, bytes, lines, sha256, mtime_ms, first_seen, last_ingested) VALUES (?, ?, 0, 0, '', NULL, ?, ?)"),
    advance: log.prepare('UPDATE sources SET bytes = ?, lines = ?, sha256 = ?, mtime_ms = ?, last_ingested = ? WHERE id = ?'),
    touch: log.prepare('UPDATE sources SET mtime_ms = ? WHERE id = ?'),
    line: log.prepare('INSERT INTO lines (source_id, line_no, raw) VALUES (?, ?, ?)'),
    readBack: log.prepare('SELECT raw FROM lines WHERE source_id = ? AND line_no > ? ORDER BY line_no'),
    notice: log.prepare('INSERT INTO notices (at, kind, path, detail) VALUES (?, ?, ?, ?)'),
    blobState: log.prepare('SELECT bytes, mtime_ms FROM blob_state WHERE path = ?'),
    setBlobState: log.prepare('INSERT INTO blob_state (path, bytes, mtime_ms) VALUES (?, ?, ?) ON CONFLICT(path) DO UPDATE SET bytes = excluded.bytes, mtime_ms = excluded.mtime_ms'),
    blob: log.prepare('INSERT OR IGNORE INTO blobs (path, sha256, bytes, content, first_seen) VALUES (?, ?, ?, ?, ?)'),
    blobBack: log.prepare('SELECT content FROM blobs WHERE path = ? AND sha256 = ?'),
  };
  const counts = { files: 0, lines: 0, blobs: 0, problems: [] };

  const jsonl = (file, rel) => {
    const stat = fs.statSync(file);
    let cur = st.latest.get(rel);
    if (cur && cur.bytes === stat.size && cur.mtime_ms === Math.floor(stat.mtimeMs)) return;
    const buf = fs.readFileSync(file);
    if (cur && (buf.length < cur.bytes || sha256(buf.subarray(0, cur.bytes)) !== cur.sha256)) {
      // 取り込み済みの部分が変わった。上書きせず、次の世代として全体を入れ直す
      st.notice.run(now, 'rewritten', rel, `取り込み済みの ${cur.bytes} バイトと内容が違う（いまは ${buf.length} バイト）。世代 ${cur.generation + 1} として入れ直した`);
      counts.problems.push(`${rel}: 元のファイルが書き換わっていた。世代 ${cur.generation + 1} として入れ直した`);
      st.newSource.run(rel, cur.generation + 1, now, now);
      cur = st.latest.get(rel);
    }
    if (!cur) {
      st.newSource.run(rel, 1, now, now);
      cur = st.latest.get(rel);
    }
    // 書きかけの最後の行は次回に回す
    const end = buf.lastIndexOf(0x0a) + 1;
    if (end <= cur.bytes) {
      st.touch.run(Math.floor(stat.mtimeMs), cur.id);
      return;
    }
    const segment = buf.subarray(cur.bytes, end);
    log.exec('BEGIN IMMEDIATE');
    let no = cur.lines;
    let at = 0;
    while (at < segment.length) {
      const nl = segment.indexOf(0x0a, at);
      st.line.run(cur.id, ++no, toStored(segment.subarray(at, nl)));
      at = nl + 1;
    }
    // 入れた行を読み戻し、元のバイト列と突き合わせる
    const back = crypto.createHash('sha256');
    for (const row of st.readBack.iterate(cur.id, cur.lines)) {
      back.update(toBytes(row.raw));
      back.update('\n');
    }
    if (back.digest('hex') !== sha256(segment)) {
      log.exec('ROLLBACK');
      st.notice.run(now, 'roundtrip-failed', rel, `行 ${cur.lines + 1}〜${no} を読み戻した内容が元と合わない。入れなかった`);
      counts.problems.push(`${rel}: 読み戻した内容が元と合わないので入れなかった`);
      return;
    }
    st.advance.run(end, no, sha256(buf.subarray(0, end)), Math.floor(stat.mtimeMs), now, cur.id);
    log.exec('COMMIT');
    counts.files++;
    counts.lines += no - cur.lines;
  };

  const blob = (file, rel) => {
    const stat = fs.statSync(file);
    const seen = st.blobState.get(rel);
    if (seen && seen.bytes === stat.size && seen.mtime_ms === Math.floor(stat.mtimeMs)) return;
    const buf = fs.readFileSync(file);
    const hash = sha256(buf);
    log.exec('BEGIN IMMEDIATE');
    const r = st.blob.run(rel, hash, buf.length, buf, now);
    const stored = st.blobBack.get(rel, hash);
    if (!stored || sha256(Buffer.from(stored.content)) !== hash) {
      log.exec('ROLLBACK');
      st.notice.run(now, 'roundtrip-failed', rel, '読み戻した内容が元と合わない。入れなかった');
      counts.problems.push(`${rel}: 読み戻した内容が元と合わないので入れなかった`);
      return;
    }
    st.setBlobState.run(rel, stat.size, Math.floor(stat.mtimeMs));
    log.exec('COMMIT');
    if (r.changes) counts.blobs++;
  };

  const walk = (dir, relDir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = relDir ? `${relDir}/${ent.name}` : ent.name;
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p, rel);
      else if (ent.isFile()) {
        if (ent.name.endsWith('.jsonl')) jsonl(p, rel);
        else blob(p, rel);
      }
    }
  };
  for (const { dir, prefix } of sourceDirs()) {
    if (!fs.existsSync(dir)) continue;
    // prefix は「@<続き>/」。walk には末尾の / を除いて渡す
    const base = prefix.replace(/\/$/, '');
    for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const rel = base ? `${base}/${ent.name}` : ent.name;
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (ent.name !== 'memory') walk(p, rel);
      } else if (ent.isFile()) {
        if (ent.name.endsWith('.jsonl')) jsonl(p, rel);
        else blob(p, rel);
      }
    }
  }
  return counts;
}

// log.sqlite が壊れていないか、行が欠けたり変わったりしていないかを確かめる
function verifyLog({ quick = false } = {}) {
  const problems = [];
  const checked = { sources: 0, lines: 0, blobs: 0 };
  if (!fs.existsSync(LOG_FILE)) return { ok: false, checked, problems: ['.kb/log.sqlite がない'] };
  let log;
  try {
    log = openLog(true);
    for (const row of log.prepare(quick ? 'PRAGMA quick_check' : 'PRAGMA integrity_check').all()) {
      const v = Object.values(row)[0];
      if (v !== 'ok') problems.push(`SQLite の整合性: ${v}`);
    }
    const lines = log.prepare('SELECT line_no, raw FROM lines WHERE source_id = ? ORDER BY line_no');
    const stat = log.prepare('SELECT count(*) AS n, coalesce(max(line_no), 0) AS max FROM lines WHERE source_id = ?');
    for (const src of log.prepare('SELECT * FROM sources ORDER BY id').all()) {
      checked.sources++;
      const label = `${src.path}（世代 ${src.generation}）`;
      const s = stat.get(src.id);
      if (s.n !== src.lines || s.max !== src.lines) {
        problems.push(`${label}: 行数が合わない（記録 ${src.lines}、実際 ${s.n}、最後の行番号 ${s.max}）`);
        continue;
      }
      checked.lines += s.n;
      if (quick) continue;
      const hash = crypto.createHash('sha256');
      let bytes = 0;
      let expect = 1;
      let gap = false;
      for (const row of lines.iterate(src.id)) {
        if (row.line_no !== expect++) gap = true;
        const b = toBytes(row.raw);
        hash.update(b);
        hash.update('\n');
        bytes += b.length + 1;
      }
      if (gap) problems.push(`${label}: 行番号が続いていない`);
      else if (bytes !== src.bytes || hash.digest('hex') !== src.sha256) problems.push(`${label}: 内容のハッシュが合わない（行が変わっている）`);
    }
    for (const b of log.prepare(quick ? 'SELECT path, sha256, bytes, length(content) AS len, NULL AS content FROM blobs' : 'SELECT path, sha256, bytes, length(content) AS len, content FROM blobs').iterate()) {
      checked.blobs++;
      if (b.len !== b.bytes) problems.push(`${b.path}: 大きさが合わない`);
      else if (!quick && sha256(Buffer.from(b.content)) !== b.sha256) problems.push(`${b.path}: 内容のハッシュが合わない`);
    }
  } catch (e) {
    problems.push(`log.sqlite を読めない: ${e.message}`);
  } finally {
    log?.close();
  }
  return { ok: problems.length === 0, checked, problems };
}

function verify() {
  const quick = args.includes('--quick');
  const t = Date.now();
  const r = verifyLog({ quick });
  let backup = null;
  if (r.ok && args.includes('--backup')) {
    // 検査に通ったものだけを写す。途中で止まっても、前の写しは残る
    fs.mkdirSync(path.dirname(BACKUP_FILE), { recursive: true });
    const tmp = `${BACKUP_FILE}.tmp`;
    fs.rmSync(tmp, { force: true });
    const log = openLog(true);
    log.prepare('VACUUM INTO ?').run(tmp);
    log.close();
    fs.renameSync(tmp, BACKUP_FILE);
    backup = path.relative(ROOT, BACKUP_FILE);
  }
  const result = { at: new Date().toISOString(), quick, ...r, backup };
  fs.mkdirSync(path.dirname(VERIFY_FILE), { recursive: true });
  // 簡易の検査では、前回の全部の検査の日時を残す（定期の検査の間隔は、全部の検査で数える）
  const prev = fs.existsSync(VERIFY_FILE) ? JSON.parse(fs.readFileSync(VERIFY_FILE, 'utf8')) : {};
  result.full_at = quick ? prev.full_at ?? null : result.at;
  fs.writeFileSync(VERIFY_FILE, `${JSON.stringify(result, null, 2)}\n`);
  if (!args.includes('--quiet')) {
    console.log(`${quick ? '簡易の検査' : '検査'}: 元のファイル ${r.checked.sources}、行 ${r.checked.lines}、そのほかのファイル ${r.checked.blobs}（${((Date.now() - t) / 1000).toFixed(1)} 秒）`);
    for (const p of r.problems) console.log(`問題: ${p}`);
    console.log(r.ok ? `問題なし${backup ? `。${backup} に写しを取った` : ''}` : `問題 ${r.problems.length} 件。写し（${path.relative(ROOT, BACKUP_FILE)}）があれば、そこから戻すことを検討する`);
  }
  if (!r.ok) process.exitCode = 1;
}

// log.sqlite から、元のファイルを復元する。最新の世代を元のパスに、古い世代は .gen<N> を付けて書く
function exportLog() {
  const out = args[1];
  if (!out || out.startsWith('--')) {
    console.error(`使い方: ${SELF} export <出力先のディレクトリ>`);
    process.exitCode = 2;
    return;
  }
  if (!fs.existsSync(LOG_FILE)) {
    console.error('.kb/log.sqlite がない');
    process.exitCode = 1;
    return;
  }
  const log = openLog(true);
  const lines = log.prepare('SELECT raw FROM lines WHERE source_id = ? ORDER BY line_no');
  const latest = new Map(log.prepare('SELECT path, max(generation) AS g FROM sources GROUP BY path').all().map((r) => [r.path, r.g]));
  let n = 0;
  for (const src of log.prepare('SELECT * FROM sources ORDER BY id').all()) {
    const file = path.join(out, src.generation === latest.get(src.path) ? src.path : `${src.path}.gen${src.generation}`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const fd = fs.openSync(file, 'w');
    for (const row of lines.iterate(src.id)) {
      fs.writeSync(fd, toBytes(row.raw));
      fs.writeSync(fd, '\n');
    }
    fs.closeSync(fd);
    n++;
  }
  // そのほかのファイルは、最後に入れた版を書く
  for (const b of log.prepare('SELECT path, content FROM blobs WHERE id IN (SELECT max(id) FROM blobs GROUP BY path)').iterate()) {
    const file = path.join(out, b.path);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, Buffer.from(b.content));
    n++;
  }
  log.close();
  console.log(`${n} ファイルを ${out} に書いた`);
}

// ---- 索引（events.sqlite）への取り込み ----// ---- 取り込み ----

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

// 大きな結果は Claude Code が別のファイルに逃がし、ログには置き場所だけを残す。log.sqlite の blobs から読み戻す
function restorePersisted(text, blobOf) {
  const m = text.match(/Full output saved to: (\S+)/);
  if (!m || !text.includes('persisted-output')) return text;
  const parts = m[1].split(/[\\/]/);
  const at = parts.lastIndexOf('tool-results');
  if (at < 1) return text;
  const row = blobOf.get(parts.slice(at - 1).join('/'));
  return row ? Buffer.from(row.content).toString('utf8') : text;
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

function ingest(db, log) {
  const st = {
    offset: db.prepare('SELECT offset FROM files WHERE path = ?'),
    setOffset: db.prepare('INSERT INTO files (path, offset) VALUES (?, ?) ON CONFLICT(path) DO UPDATE SET offset = excluded.offset'),
    event: db.prepare('INSERT OR IGNORE INTO events (session_id, agent, ts, type, tool, tool_use_id, uuid, block, chars, text) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'),
    fts: db.prepare('INSERT INTO events_fts (rowid, text) VALUES (?, ?)'),
    blobOf: log.prepare("SELECT content FROM blobs WHERE path = ?1 OR path LIKE '%/' || ?1 ORDER BY id DESC LIMIT 1"),
    lines: log.prepare('SELECT id, raw FROM lines WHERE id > ? ORDER BY id LIMIT 2000'),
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

  // log.sqlite の行を、入れた順にたどる。どこまで見たかは files の '(log)' に持つ。
  // 同じ ID（uuid とブロックの番号）のイベントは、最初に見た版だけを索引に入れる。再開したセッションの重複を除くため。
  // 元のファイルが書き換わって同じ ID で中身が違う行は、索引には入らず、log.lines からだけ引ける
  const KEY = '(log)';
  let last = st.offset.get(KEY)?.offset ?? 0;
  const pending = new Map(); // この実行の中で見た tool_use
  for (;;) {
    const rows = st.lines.all(last);
    if (rows.length === 0) break;
    db.exec('BEGIN IMMEDIATE');
    for (const row of rows) {
      last = row.id;
      const line = typeof row.raw === 'string' ? row.raw : Buffer.from(row.raw).toString('utf8');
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
            const found = st.toolOf.get(b.tool_use_id);
            if (found) use = { tool: found.tool, input: jsonOr(found.text) };
          }
          const tool = use?.tool ?? null;
          const text = restorePersisted(blockText(b.content), st.blobOf);
          if (tool && isRawTool(tool)) raw(d, tool, use.input, text);
          add(d, i, 'tool_result', tool, b.tool_use_id, flatten(text), tool && isRawTool(tool) ? 0 : CAP.tool_result);
        }
      });
    }
    st.setOffset.run(KEY, last);
    db.exec('COMMIT');
    counts.files += rows.length;
  }

  if (counts.events > 0 || counts.files > 0) db.exec(`BEGIN IMMEDIATE; ${REBUILD_SESSIONS} COMMIT;`);
  if (counts.raw > 0) db.exec(`BEGIN IMMEDIATE; ${REBUILD_RAW} COMMIT;`);
  return counts;
}

function sync() {
  const t = Date.now();
  // 元の場所も正本もなければ、何も作らない（計測用のコピーやテストのワークスペース）
  if (!sourceDirs().some((s) => fs.existsSync(s.dir)) && !fs.existsSync(LOG_FILE)) return;
  const log = openLog();
  const l = ingestLog(log);
  const db = openDb();
  const c = ingest(db, log);
  db.close();
  log.close();
  fs.writeFileSync(SYNC_STAMP, new Date().toISOString());
  if (!args.includes('--quiet')) {
    console.log(`log.sqlite に ${l.files} ファイルから ${l.lines} 行と、そのほかのファイル ${l.blobs} 個を入れ、索引に ${c.events} イベントを足した（${((Date.now() - t) / 1000).toFixed(1)} 秒）`);
    for (const p of l.problems) console.log(`問題: ${p}`);
  }
  if (l.problems.length) process.exitCode = 1;
  // 前回の全部の検査から日が経っていたら、検査して写しを取る（フックがバックグラウンドで呼ぶ）
  if (args.includes('--auto-verify')) {
    const prev = fs.existsSync(VERIFY_FILE) ? JSON.parse(fs.readFileSync(VERIFY_FILE, 'utf8')) : {};
    const age = prev.full_at ? (Date.now() - Date.parse(prev.full_at)) / 86400000 : Infinity;
    if (age > VERIFY_DAYS) {
      args.push('--backup');
      verify();
    }
  }
}

// 指定した日以降のイベントと原文を索引から消す。計測（kb-bench.sh）で、質問より前のログだけを残すために使う。
// 正本（.kb/log.sqlite）がある場所では使わない。計測用のコピーには索引だけを置くので、消しても戻らない
function trim() {
  const cutoff = args[1];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cutoff ?? '')) {
    console.error(`使い方: ${SELF} trim YYYY-MM-DD --root <計測用のコピー>`);
    process.exitCode = 2;
    return;
  }
  if (fs.existsSync(LOG_FILE)) {
    console.error('.kb/log.sqlite がある場所では trim しない。計測用のコピーに対して使う');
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
  if (fs.existsSync(DB_FILE)) {
    const d = openDb(true);
    // 元の行（log.lines、log.sources、log.blobs）も同じ接続から引けるようにする
    if (fs.existsSync(LOG_FILE)) d.prepare('ATTACH DATABASE ? AS log').run(LOG_FILE);
    return d;
  }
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
  if (fs.existsSync(LOG_FILE)) {
    const n = d.prepare('SELECT (SELECT count(*) FROM log.sources) AS s, (SELECT count(*) FROM log.lines) AS l, (SELECT count(*) FROM log.blobs) AS b, (SELECT count(*) FROM log.notices) AS n').get();
    console.log(`\n正本（.kb/log.sqlite。query では log.<表> で引く）`);
    console.log(`log.sources（${n.s} 行）: id, path, generation, bytes, lines, sha256, mtime_ms, first_seen, last_ingested\n  取り込んだ jsonl。書き換わったファイルは世代を分けて残す`);
    console.log(`log.lines（${n.l} 行）: id, source_id, line_no, raw\n  jsonl の1行をそのまま。raw は JSON なので json_extract(raw, '$.message.usage') のように引ける`);
    console.log(`log.blobs（${n.b} 行）: id, path, sha256, bytes, content, first_seen\n  jsonl 以外のファイル（別に逃がされた大きなツール結果など）`);
    console.log(`log.notices（${n.n} 行）: id, at, kind, path, detail\n  取り込みで気づいた異常（元のファイルの書き換わり、読み戻しの不一致）`);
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

const COMMANDS = { sync, describe, search, query, sessions, read, trim, verify, export: exportLog };
if (COMMANDS[cmd]) COMMANDS[cmd]();
else {
  console.error(`使い方: ${SELF} sync | describe | search <語>... | query "<SELECT 文>" | sessions | read <セッション ID> | verify [--backup] | export <出力先>`);
  process.exitCode = 2;
}
