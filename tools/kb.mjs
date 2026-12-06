#!/usr/bin/env node
// 知識層の索引生成と検査。外部依存なし。
//
//   kb.mjs index   decisions/INDEX.md を生成する
//   kb.mjs check   frontmatter・期限・参照・ADR 間リンクを検査する（error があれば exit 1）
//   kb.mjs db      知識層の Markdown とコネクタの資料から .kb/kb.sqlite を作り直す
//   kb.mjs sync    コネクタの同期コマンドを順に実行し、索引を作り直す
//   kb.mjs schema  .kb/kb.sqlite の表と列を出す
//   kb.mjs sql "<SELECT 文>"          読み取り専用で SQL を実行する
//   kb.mjs search <語>... [--kind docs] [--limit 20]   全文検索（すべての語を含むもの）
//   kb.mjs ops     量が増えたときの運用で、対応が要るものを出す。check にも含む
//   kb.mjs access [--days 30]   search と sql の利用記録から、0 件だった検索とよく当たる資料を出す
//
// .kb/kb.sqlite は Markdown から作る派生物で、git 管理しない。sql と search は、元のファイルが
// 新しくなっていれば作り直してから実行する。
//
// events.mjs と .kb/events.sqlite（Claude Code のセッションログの索引、Slack と Drive の原文）があれば、
// sql では同じ接続につなぎ、search では原文も引く。環境変数 KB_EVENTS=0 でつながない（計測であり・なしを比べるため）。
// search と sql の実行は .kb/access.jsonl に記録する。KB_ACCESS_LOG=0 で記録しない。
//
// ワークスペースのルートは lib/config.mjs の順で決める（--root、THREE_CONTEXT_ROOT、three-context.config.json のある場所、作業ディレクトリ）。
// 目安の値は three-context.config.json の ops で上書きできる。
//
// 資料の取り込み元（コネクタ）は three-context.config.json の connectors に書く。docs/connectors.md（日本語は connectors.ja.md）を参照。
// --today YYYY-MM-DD で今日の日付を差し替えられる（テスト用）。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { spawnSync } from 'node:child_process';
import { findRoot, loadConfig, toolCommand, CONFIG_FILE } from './lib/config.mjs';

const args = process.argv.slice(2);
const cmd = args[0];
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const ROOT = findRoot(args);
const TOOLS = path.dirname(fileURLToPath(import.meta.url));
const tool = (name) => toolCommand(ROOT, path.join(TOOLS, name));
let CONFIG = {};
try {
  CONFIG = loadConfig(ROOT);
} catch (e) {
  console.error(`error: ${e.message}`);
  process.exit(1);
}
const TODAY = opt('--today') ?? new Date().toISOString().slice(0, 10);
const STALE_DAYS = 180;

// 量が増えたときの運用の目安。ops で確かめ、SessionStart フック（kb-hook.sh）が知らせる。設定の ops で上書きできる
const OPS = {
  benchDays: 90, // 前回の計測（tools/kb-bench.sh）からこれより経った
  questionsQuietDays: 30, // 質問の記録（research/eval/questions.tsv）がこれより途絶えている
  missesForVector: 3, // 前回の計測より後の取りこぼしがこれ以上
  markdownFiles: 2000, // 知識層の Markdown がこれを超えた
  dbBytes: 1024 ** 3, // 索引がこれを超えた
  zeroHitSearches: 10, // 0 件だった検索が、前回見た日（access_reviewed）より後にこれ以上
  mirrorDays: 7, // セッションログの取り込みがこれより古い。Claude Code は 30 日でログを消す
  verifyDays: 14, // セッションログの正本（.kb/log.sqlite）の検査がこれより古い
  eventsBytes: 2 * 1024 ** 3, // セッションログの索引がこれを超えた
  maintainDays: 30, // 前回の手入れ（/kb-maintain。research/eval/state.json の maintained）からこれより経った
  rethinkDays: 90, // 前回の仕組みの見直し（/kb-rethink。同じく rethought）からこれより経った
  ...(CONFIG.ops ?? {}),
};

const ADR_STATUS = ['proposed', 'accepted', 'rejected', 'superseded', 'deprecated'];
const ADR_ORIGIN = ['recovered', 'authored'];
const ADR_MODE = ['合意', '裁定', '不明'];
const ADR_REQUIRED = ['id', 'title', 'summary', 'status', 'product', 'date', 'origin', 'decided_by', 'decision_mode', 'owner'];
const ADR_FILE = /^(\d{4})-.+\.md$/;

// frontmatter の簡易パーサ。対応するのは key: value、key: [a, b]、key: の後に続く "  - item" だけ。
function parseFrontmatter(text) {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (!m) return null;
  const data = {};
  let listKey = null;
  for (const raw of m[1].split(/\r?\n/)) {
    const line = stripComment(raw);
    if (!line.trim()) continue;
    const item = line.match(/^\s+-\s*(.*)$/);
    if (item && listKey) {
      data[listKey].push(unquote(item[1].trim()));
      continue;
    }
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!kv) continue;
    const [, key, value] = kv;
    listKey = null;
    if (value === '') {
      data[key] = [];
      listKey = key;
    } else if (value.startsWith('[') && value.endsWith(']')) {
      data[key] = splitInline(value.slice(1, -1));
    } else {
      data[key] = unquote(value.trim());
    }
  }
  return data;
}

// 空白の後ろの # 以降をコメントとして落とす。引用符の中は落とさない。
function stripComment(line) {
  let quote = null;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quote) {
      if (c === quote) quote = null;
    } else if (c === '"' || c === "'") {
      quote = c;
    } else if (c === '#' && (i === 0 || /\s/.test(line[i - 1]))) {
      return line.slice(0, i).trimEnd();
    }
  }
  return line;
}

function splitInline(body) {
  const out = [];
  let cur = '';
  let quote = null;
  for (const c of body) {
    if (quote) {
      if (c === quote) quote = null;
      cur += c;
    } else if (c === '"' || c === "'") {
      quote = c;
      cur += c;
    } else if (c === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += c;
    }
  }
  out.push(cur);
  return out.map((s) => unquote(s.trim())).filter((s) => s !== '');
}

function unquote(s) {
  return /^(["']).*\1$/.test(s) ? s.slice(1, -1) : s;
}

const asList = (v) => (Array.isArray(v) ? v : v ? [v] : []);
const isEmpty = (v) => v === undefined || v === '' || (Array.isArray(v) && v.length === 0);
const rel = (p) => path.relative(ROOT, p);
const daysBetween = (a, b) => Math.floor((Date.parse(b) - Date.parse(a)) / 86400000);
const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s));

function loadAdrs() {
  const dir = path.join(ROOT, 'decisions');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => ADR_FILE.test(f))
    .sort()
    .map((f) => {
      const file = path.join(dir, f);
      const text = fs.readFileSync(file, 'utf8');
      return { file, name: f, text, fm: parseFrontmatter(text) };
    });
}

// reference/ と records/ はサブディレクトリごとの README.md、lessons/ は README.md 以外の各ファイル
function loadDocs() {
  const docs = [];
  const missing = [];
  for (const [area, required] of [
    ['reference', ['owner', 'last_verified', 'applies_to']],
    ['records', ['owner', 'recorded_at', 'applies_to']],
  ]) {
    const dir = path.join(ROOT, area);
    if (!fs.existsSync(dir)) continue;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue;
      const file = path.join(dir, ent.name, 'README.md');
      if (!fs.existsSync(file)) {
        missing.push(path.join(dir, ent.name));
        continue;
      }
      docs.push({ area, file, required, fm: parseFrontmatter(fs.readFileSync(file, 'utf8')) });
    }
  }
  const lessons = path.join(ROOT, 'lessons');
  if (fs.existsSync(lessons)) {
    for (const f of fs.readdirSync(lessons)) {
      if (!f.endsWith('.md') || f === 'README.md') continue;
      const file = path.join(lessons, f);
      docs.push({ area: 'lessons', file, required: ['owner', 'date', 'applies_to'], fm: parseFrontmatter(fs.readFileSync(file, 'utf8')) });
    }
  }
  return { docs, missing };
}

function check() {
  const errors = [];
  const warnings = [];
  const infos = [];
  const adrs = loadAdrs();
  const byId = new Map();

  for (const a of adrs) {
    const where = rel(a.file);
    if (!a.fm) {
      errors.push(`${where}: frontmatter がない`);
      continue;
    }
    const fm = a.fm;
    for (const k of ADR_REQUIRED) if (isEmpty(fm[k])) errors.push(`${where}: ${k} が空`);
    if (fm.status && !ADR_STATUS.includes(fm.status)) errors.push(`${where}: status "${fm.status}" は ${ADR_STATUS.join(' | ')} のどれでもない`);
    if (fm.origin && !ADR_ORIGIN.includes(fm.origin)) errors.push(`${where}: origin "${fm.origin}" は ${ADR_ORIGIN.join(' | ')} のどれでもない`);
    if (fm.decision_mode && !ADR_MODE.includes(fm.decision_mode)) errors.push(`${where}: decision_mode "${fm.decision_mode}" は ${ADR_MODE.join(' | ')} のどれでもない`);
    if (fm.date && !isDate(fm.date)) errors.push(`${where}: date "${fm.date}" が YYYY-MM-DD でない`);
    const num = a.name.match(ADR_FILE)[1];
    if (fm.id && fm.id !== `ADR-${num}`) errors.push(`${where}: id "${fm.id}" がファイル名の番号 ${num} と合わない`);
    if (fm.id) {
      if (byId.has(fm.id)) errors.push(`${where}: id "${fm.id}" が ${rel(byId.get(fm.id).file)} と重複`);
      else byId.set(fm.id, a);
    }
    if (fm.origin === 'recovered' && isEmpty(fm.sources)) errors.push(`${where}: origin が recovered なのに sources が空`);
    for (const ref of asList(fm.code_refs)) {
      if (!fs.existsSync(path.join(ROOT, ref))) errors.push(`${where}: code_refs の ${ref} が存在しない`);
    }
    if (!/^##\s*検討した案と却下した理由/m.test(a.text)) warnings.push(`${where}: 「検討した案と却下した理由」の節がない`);
    const live = fm.status === 'accepted' || fm.status === 'proposed';
    if (live && !isEmpty(fm.review_by)) {
      if (!isDate(fm.review_by)) errors.push(`${where}: review_by "${fm.review_by}" が YYYY-MM-DD でない`);
      else if (fm.review_by < TODAY) warnings.push(`${where}: 見直し期限 ${fm.review_by} を過ぎている`);
    }
    if (fm.status === 'superseded' && isEmpty(fm.superseded_by)) errors.push(`${where}: status が superseded なのに superseded_by が空`);
  }

  // ADR 間のリンクの整合。A が B を supersedes するなら、B は superseded で superseded_by に A を含む。
  for (const a of adrs) {
    if (!a.fm) continue;
    const where = rel(a.file);
    for (const target of asList(a.fm.supersedes)) {
      const b = byId.get(target);
      if (!b) {
        errors.push(`${where}: supersedes の ${target} が存在しない`);
        continue;
      }
      if (b.fm.status !== 'superseded') errors.push(`${rel(b.file)}: ${a.fm.id} に置き換えられているのに status が ${b.fm.status}`);
      if (!asList(b.fm.superseded_by).includes(a.fm.id)) errors.push(`${rel(b.file)}: superseded_by に ${a.fm.id} がない`);
    }
    for (const target of asList(a.fm.superseded_by)) {
      const b = byId.get(target);
      if (!b) errors.push(`${where}: superseded_by の ${target} が存在しない`);
      else if (!asList(b.fm.supersedes).includes(a.fm.id)) errors.push(`${rel(b.file)}: supersedes に ${a.fm.id} がない`);
    }
  }

  const { docs, missing } = loadDocs();
  for (const dir of missing) errors.push(`${rel(dir)}: README.md がない`);
  for (const d of docs) {
    const where = rel(d.file);
    if (!d.fm) {
      errors.push(`${where}: frontmatter がない`);
      continue;
    }
    for (const k of d.required) if (!(k in d.fm)) errors.push(`${where}: ${k} がない`);
    if (d.fm.owner === '未設定' || d.fm.owner === '') warnings.push(`${where}: owner が未設定`);
    if ('last_verified' in d.fm) {
      if (isEmpty(d.fm.last_verified)) warnings.push(`${where}: last_verified が空（内容が正しいか未確認）`);
      else if (!isDate(d.fm.last_verified)) errors.push(`${where}: last_verified "${d.fm.last_verified}" が YYYY-MM-DD でない`);
      else if (daysBetween(d.fm.last_verified, TODAY) > STALE_DAYS) warnings.push(`${where}: last_verified ${d.fm.last_verified} から${STALE_DAYS}日を過ぎている`);
    }
  }

  // 担当者が1人しかいない領域（product ごと、知識層のディレクトリごと）
  const owners = new Map();
  const add = (area, owner) => {
    if (!owner || owner === '未設定') return;
    if (!owners.has(area)) owners.set(area, new Set());
    owners.get(area).add(owner);
  };
  for (const a of adrs) {
    if (!a.fm) continue;
    for (const p of asList(a.fm.product)) add(`product:${p}`, a.fm.owner);
    add('decisions', a.fm.owner);
  }
  for (const d of docs) if (d.fm) add(d.area, d.fm.owner);
  for (const [area, set] of owners) if (set.size === 1) infos.push(`${area}: 担当者が ${[...set][0]} だけ`);

  warnings.push(...opsFindings());

  for (const e of errors) console.log(`error   ${e}`);
  for (const w of warnings) console.log(`warn    ${w}`);
  for (const i of infos) console.log(`info    ${i}`);
  console.log(`\nADR ${adrs.length} 件、文書 ${docs.length} 件を検査。error ${errors.length}、warn ${warnings.length}、info ${infos.length}`);
  process.exitCode = errors.length > 0 ? 1 : 0;
}

function index() {
  const adrs = loadAdrs().filter((a) => a.fm);
  const row = (a) => {
    const fm = a.fm;
    const cell = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ');
    return `| [${cell(fm.id)}](${a.name}) | ${cell(fm.title)} | ${cell(asList(fm.product).join(', '))} | ${cell(fm.status)} | ${cell(fm.date)} | ${cell(fm.summary)} |`;
  };
  const head = ['| ID | タイトル | product | status | 日付 | 要約 |', '|---|---|---|---|---|---|'];
  const live = adrs.filter((a) => a.fm.status === 'accepted' || a.fm.status === 'proposed');
  const past = adrs.filter((a) => !live.includes(a));
  const lines = [
    '# ADR 一覧',
    '',
    '`kb.mjs index` で生成する。手で編集しない。',
    '',
    '## 有効（accepted / proposed）',
    '',
    ...(live.length ? [...head, ...live.map(row)] : ['なし']),
    '',
    '## 過去（superseded / deprecated / rejected）',
    '',
    ...(past.length ? [...head, ...past.map(row)] : ['なし']),
    '',
  ];
  const out = path.join(ROOT, 'decisions', 'INDEX.md');
  fs.writeFileSync(out, lines.join('\n'));
  console.log(`${rel(out)} を生成（有効 ${live.length} 件、過去 ${past.length} 件）`);
}

// ---- SQLite の索引 ----

const DB_FILE = path.join(ROOT, '.kb', 'kb.sqlite');
const KB_DIRS = ['decisions', 'reference', 'records', 'lessons', 'research', 'sources'];
const KB_TOP_FILES = ['CLAUDE.md', 'people.md'];

// ---- コネクタ（資料の取り込み元）。設定の connectors に書いたモジュールを読み込む ----
// モジュールは { name, schema?, notes?, skipDirs?, inputs?(ctx), build?(ctx), ops?(ctx) } を default export する。
const CONNECTORS = [];
for (const c of CONFIG.connectors ?? []) {
  if (!c.module) continue;
  try {
    const mod = (await import(pathToFileURL(path.resolve(ROOT, c.module)).href)).default;
    CONNECTORS.push({ ...mod, name: mod.name ?? c.module, sync: c.sync });
  } catch (e) {
    console.error(`error: コネクタ ${c.module} を読み込めない: ${e.message}`);
    process.exit(1);
  }
}
const connectorCtx = (extra = {}) => ({ root: ROOT, config: CONFIG, today: TODAY, ops: OPS, ...extra });

const SKIP_DIRS = [path.join('sources', 'slack', 'logs'), ...CONNECTORS.flatMap((c) => (c.skipDirs ?? []).map((d) => path.normalize(d)))];

const SCHEMA = `
CREATE TABLE docs (path TEXT PRIMARY KEY, area TEXT, title TEXT, frontmatter TEXT, body TEXT);
CREATE TABLE adrs (id TEXT PRIMARY KEY, path TEXT, title TEXT, status TEXT, product TEXT, date TEXT, origin TEXT,
  decided_by TEXT, decision_mode TEXT, owner TEXT, review_by TEXT, supersedes TEXT, superseded_by TEXT, summary TEXT);
CREATE TABLE slack_items (path TEXT, kind TEXT, date TEXT, no INTEGER, title TEXT, misextracted INTEGER,
  confirmed TEXT, state TEXT, channel TEXT, mapping TEXT, fields TEXT, body TEXT, PRIMARY KEY (path, no));
CREATE VIRTUAL TABLE search USING fts5(kind, ref, title, status UNINDEXED, updated UNINDEXED, body, tokenize='trigram');
`;

// 表と列の説明。schema で出す。
const TABLE_NOTES = {
  docs: '知識層の Markdown 全部（コネクタが外したディレクトリを除く）。area は先頭のディレクトリ',
  adrs: 'decisions/ の ADR の frontmatter。product・decided_by などの配列は JSON 文字列',
  slack_items: 'sources/slack/decisions・qa の各項目。kind は decision | qa。confirmed は 未 | 済。fields は全項目の JSON',
  search: '全文検索（FTS5、trigram）。kind は docs と、コネクタが足した種類。ref はパスか URL。status は ADR の status など、updated はその資料の日付',
};
for (const c of CONNECTORS) Object.assign(TABLE_NOTES, c.notes ?? {});

function walkMarkdown(dir, out) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (!SKIP_DIRS.includes(rel(p))) walkMarkdown(p, out);
    } else if (ent.name.endsWith('.md')) out.push(p);
  }
  return out;
}

function sourceFiles() {
  const files = KB_TOP_FILES.map((f) => path.join(ROOT, f)).filter((f) => fs.existsSync(f));
  for (const d of KB_DIRS) walkMarkdown(path.join(ROOT, d), files);
  return files;
}

const stripFrontmatter = (text) => text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
const firstHeading = (body) => body.match(/^#\s+(.+)$/m)?.[1].trim() ?? '';
const json = (v) => (v === undefined ? null : JSON.stringify(v));
const readJson = (f) => (fs.existsSync(f) ? JSON.parse(fs.readFileSync(f, 'utf8')) : []);

// 「## 1. 見出し」で区切り、「- 項目: 値」を拾う
function parseSlackItems(text) {
  const items = [];
  for (const chunk of stripFrontmatter(text).split(/^(?=## )/m)) {
    const h = chunk.match(/^## (\d+)\.\s*(.+)$/m);
    if (!h) continue;
    const fields = {};
    for (const m of chunk.matchAll(/^- ([^:：\n]+):\s*(.*)$/gm)) fields[m[1].trim()] = m[2].trim();
    items.push({ no: Number(h[1]), title: h[2].replace(/^〔誤抽出〕/, '').trim(), misextracted: h[2].startsWith('〔誤抽出〕'), fields, body: chunk.trim() });
  }
  return items;
}

function buildDb() {
  fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
  const tmp = `${DB_FILE}.tmp`;
  fs.rmSync(tmp, { force: true });
  const db = new DatabaseSync(tmp);
  db.exec(SCHEMA);
  for (const c of CONNECTORS) if (c.schema) db.exec(c.schema);
  const ins = (table, n) => db.prepare(`INSERT INTO ${table} VALUES (${Array(n).fill('?').join(', ')})`);
  const search = ins('search', 6);
  const counts = {};
  const count = (t) => (counts[t] = (counts[t] ?? 0) + 1);
  db.exec('BEGIN');

  const doc = ins('docs', 5);
  const slack = ins('slack_items', 12);
  for (const file of sourceFiles()) {
    const text = fs.readFileSync(file, 'utf8');
    const body = stripFrontmatter(text);
    const p = rel(file);
    const title = firstHeading(body) || path.basename(file, '.md');
    const fm = parseFrontmatter(text) ?? undefined;
    doc.run(p, p.split(path.sep)[0], title, json(fm), body);
    search.run('docs', p, title, fm?.status ?? null, fm?.last_verified || fm?.recorded_at || fm?.date || null, body);
    count('docs');
    const sm = p.match(/^sources\/slack\/(decisions|qa)\/(\d{4}-\d{2}-\d{2})\.md$/);
    if (!sm) continue;
    for (const it of parseSlackItems(text)) {
      const f = it.fields;
      slack.run(p, sm[1] === 'qa' ? 'qa' : 'decision', sm[2], it.no, it.title, it.misextracted ? 1 : 0,
        f['確認']?.match(/^(未|済)/)?.[1] ?? null, f['状態'] ?? null, f['チャンネル'] ?? null, f['マッピング'] ?? null, JSON.stringify(f), it.body);
      count('slack_items');
    }
  }

  const adr = ins('adrs', 14);
  for (const a of loadAdrs()) {
    if (!a.fm) continue;
    const fm = a.fm;
    adr.run(fm.id ?? null, rel(a.file), fm.title ?? null, fm.status ?? null, json(fm.product), fm.date ?? null, fm.origin ?? null,
      json(fm.decided_by), fm.decision_mode ?? null, fm.owner ?? null, fm.review_by || null, json(fm.supersedes), json(fm.superseded_by), fm.summary ?? null);
    count('adrs');
  }

  // コネクタの資料。表への追加と、全文検索への追加は、渡した関数で行う
  for (const c of CONNECTORS) {
    c.build?.(connectorCtx({
      insert: ins,
      search: (kind, ref, title, status, updated, body) => search.run(kind, ref, title, status ?? null, updated ?? null, body ?? ''),
      count,
      helpers: { parseFrontmatter, stripFrontmatter, firstHeading, json, readJson, rel },
    }));
  }

  db.exec('COMMIT');
  db.close();
  fs.renameSync(tmp, DB_FILE);
  return counts;
}

// 元のファイルのどれかが索引より新しければ作り直す
function ensureDb() {
  const built = fs.existsSync(DB_FILE) ? fs.statSync(DB_FILE).mtimeMs : 0;
  const inputs = [...sourceFiles(), path.join(ROOT, CONFIG_FILE), ...CONNECTORS.flatMap((c) => c.inputs?.(connectorCtx()) ?? [])];
  const stale = inputs.some((f) => fs.existsSync(f) && fs.statSync(f).mtimeMs > built);
  if (stale) buildDb();
  const d = new DatabaseSync(DB_FILE, { readOnly: true });
  if (attachEvents(d)) d.hasEvents = true;
  return d;
}

// ---- セッションログの索引。events.mjs が作る。なければつながない ----

const EVENTS_TOOL = path.join(TOOLS, 'events.mjs');
const EVENTS_DB = path.join(ROOT, '.kb', 'events.sqlite');
const SYNC_STAMP = path.join(ROOT, '.kb', 'events.last_sync');
const LOG_DB = path.join(ROOT, '.kb', 'log.sqlite');
const VERIFY_FILE = path.join(ROOT, '.kb', 'events.verify.json');
const RAW_KINDS = ['slack', 'slack-thread', 'drive'];

function attachEvents(d) {
  if (process.env.KB_EVENTS === '0' || !fs.existsSync(EVENTS_TOOL)) return false;
  // 増えた分だけを取り込む。元の場所がなければ何もしない
  spawnSync(process.execPath, [EVENTS_TOOL, 'sync', '--quiet', '--root', ROOT, ...(opt('--src') ? ['--src', opt('--src')] : [])], { stdio: 'ignore' });
  if (!fs.existsSync(EVENTS_DB)) return false;
  try {
    d.prepare('ATTACH DATABASE ? AS ev').run(EVENTS_DB);
    return true;
  } catch {
    return false;
  }
}

// ---- 利用の記録 ----

const ACCESS_LOG = path.join(ROOT, '.kb', 'access.jsonl');

function logAccess(entry) {
  if (process.env.KB_ACCESS_LOG === '0') return;
  try {
    fs.mkdirSync(path.dirname(ACCESS_LOG), { recursive: true });
    fs.appendFileSync(ACCESS_LOG, `${JSON.stringify({ ts: new Date().toISOString(), ...entry })}\n`);
  } catch {
    // 記録できなくても、検索は止めない
  }
}

function readAccess() {
  if (!fs.existsSync(ACCESS_LOG)) return [];
  const out = [];
  for (const line of fs.readFileSync(ACCESS_LOG, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch {
      // 壊れた行は読み飛ばす
    }
  }
  return out;
}

const cellText = (v) => (v === null || v === undefined ? '' : String(v).replace(/\t/g, ' ').replace(/\r?\n/g, '\\n'));

function printRows(rows) {
  if (rows.length === 0) {
    console.log('(0 行)');
    return;
  }
  const cols = Object.keys(rows[0]);
  console.log(cols.join('\t'));
  for (const r of rows) console.log(cols.map((c) => cellText(r[c])).join('\t'));
  console.log(`(${rows.length} 行)`);
}

function db() {
  const t = Date.now();
  const counts = buildDb();
  const summary = Object.entries(counts).map(([k, v]) => `${k} ${v}`).join('、');
  console.log(`${rel(DB_FILE)} を生成（${summary}。${((Date.now() - t) / 1000).toFixed(1)} 秒）`);
}

function schema() {
  const d = ensureDb();
  for (const { name } of d.prepare("SELECT name FROM sqlite_master WHERE type IN ('table') AND name NOT LIKE 'search_%' AND name NOT LIKE 'sqlite_%' ORDER BY rowid").all()) {
    const cols = d.prepare(`PRAGMA table_info(${name})`).all().map((c) => c.name);
    const n = d.prepare(`SELECT count(*) AS n FROM ${name}`).get().n;
    console.log(`${name}（${n} 行）: ${cols.join(', ')}`);
    if (TABLE_NOTES[name]) console.log(`  ${TABLE_NOTES[name]}`);
  }
  if (!d.hasEvents) return;
  console.log(`\nセッションログの索引（.kb/events.sqlite。表の説明は ${tool('events.mjs')} describe）`);
  for (const { name } of d.prepare("SELECT name FROM ev.sqlite_master WHERE type = 'table' AND name IN ('sessions', 'events', 'slack_messages', 'slack_threads', 'drive_docs') ORDER BY rowid").all()) {
    const cols = d.prepare(`PRAGMA ev.table_info(${name})`).all().map((c) => c.name);
    console.log(`${name}（${d.prepare(`SELECT count(*) AS n FROM ev.${name}`).get().n} 行）: ${cols.join(', ')}`);
  }
}

function sql() {
  const q = args[1];
  if (!q) {
    console.error(`使い方: ${tool('kb.mjs')} sql "<SELECT 文>"`);
    process.exitCode = 2;
    return;
  }
  try {
    const rows = ensureDb().prepare(q).all();
    printRows(rows);
    logAccess({ cmd: 'sql', q, hits: rows.length });
  } catch (e) {
    console.error(`SQL エラー: ${e.message}`);
    process.exitCode = 1;
    logAccess({ cmd: 'sql', q, error: e.message });
  }
}

// すべての語を含むものを返す。trigram は3文字未満の語を MATCH できないので、その語は LIKE で絞る。
function searchCmd() {
  const terms = [];
  for (let i = 1; i < args.length; i++) {
    if (['--kind', '--limit', '--root', '--today', '--src'].includes(args[i])) i++;
    else terms.push(args[i]);
  }
  if (terms.length === 0) {
    console.error(`使い方: ${tool('kb.mjs')} search <語>... [--kind docs|slack|slack-thread|drive|<コネクタの種類>] [--limit 20]`);
    process.exitCode = 2;
    return;
  }
  const long = terms.filter((t) => [...t].length >= 3);
  const short = terms.filter((t) => [...t].length < 3);
  const where = [];
  const params = [];
  if (long.length) {
    where.push('search MATCH ?');
    params.push(long.map((t) => `"${t.replace(/"/g, '""')}"`).join(' AND '));
  }
  for (const t of short) {
    where.push('(title LIKE ? OR body LIKE ?)');
    params.push(`%${t}%`, `%${t}%`);
  }
  const kind = opt('--kind');
  if (kind) {
    where.push('kind = ?');
    params.push(kind);
  }
  const limit = Number(opt('--limit') ?? 20);
  const order = long.length ? 'ORDER BY bm25(search)' : '';
  const d = ensureDb();
  const select = (table) => d
    .prepare(`SELECT kind, ref, title, status, updated, body FROM ${table} WHERE ${where.join(' AND ')} ${order.replace('search', table.split('.').pop())} LIMIT ?`)
    .all(...params, limit);
  const rows = kind && RAW_KINDS.includes(kind) ? [] : select('search');
  // 原文（Slack の投稿とスレッド、Drive の文書）は、確定した層と要約の後ろに出す
  let raw = [];
  let sessionHits = 0;
  if (d.hasEvents) {
    const rawWhere = where.map((w) => w.replace('search MATCH', 'raw_search MATCH'));
    if (!kind || RAW_KINDS.includes(kind)) {
      raw = d
        .prepare(`SELECT kind, ref, title, NULL AS status, updated, body FROM ev.raw_search WHERE ${rawWhere.join(' AND ')} ${long.length ? 'ORDER BY bm25(raw_search)' : ''} LIMIT ?`)
        .all(...params, limit);
    }
    if (!kind && long.length) {
      sessionHits = d.prepare('SELECT count(*) AS n FROM ev.events_fts WHERE events_fts MATCH ?').get(params[0]).n;
    }
  }
  const all = [...rows, ...raw];
  printRows(all.map((r) => ({ kind: r.kind, ref: r.ref, title: r.title, status: r.status, updated: r.updated, snippet: snippet(r.body, terms) })));
  if (sessionHits > 0) console.log(`セッションログに ${sessionHits} 件。${tool('events.mjs')} search ${terms.join(' ')} で見る`);
  logAccess({ cmd: 'search', terms, kind: kind ?? null, hits: all.length, session_hits: sessionHits, refs: all.slice(0, 5).map((r) => r.ref) });
}

function snippet(body, terms) {
  const at = Math.min(...terms.map((t) => body.indexOf(t)).filter((i) => i >= 0), body.length);
  const from = Math.max(0, at - 40);
  return (from > 0 ? '…' : '') + body.slice(from, from + 120).replace(/\s+/g, ' ') + (from + 120 < body.length ? '…' : '');
}

// ---- 量が増えたときの運用 ----

const EVAL_DIR = path.join(ROOT, 'research', 'eval');

function readTsv(file) {
  if (!fs.existsSync(file)) return [];
  const [head, ...lines] = fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim());
  const cols = head.split('\t');
  return lines.map((l) => Object.fromEntries(l.split('\t').map((v, i) => [cols[i], v.trim()])));
}

const ageDays = (ms) => Math.floor((Date.parse(TODAY) - ms) / 86400000);

function opsFindings() {
  const out = [];

  // 終わった月の Slack ログに月次要約があるか
  const months = new Set();
  for (const sub of ['decisions', 'qa']) {
    const dir = path.join(ROOT, 'sources', 'slack', sub);
    if (!fs.existsSync(dir)) continue;
    for (const f of fs.readdirSync(dir)) {
      const m = f.match(/^(\d{4}-\d{2})-\d{2}\.md$/);
      if (m && m[1] < TODAY.slice(0, 7)) months.add(m[1]);
    }
  }
  for (const m of [...months].sort()) {
    if (!fs.existsSync(path.join(ROOT, 'sources', 'slack', 'digest', `${m}.md`))) out.push(`ops: ${m} の Slack ログの月次要約がない。/slack-digest ${m} で作る`);
  }

  // コネクタごとの知らせ（同期の鮮度など）
  for (const c of CONNECTORS) for (const f of c.ops?.(connectorCtx({ ageDays })) ?? []) out.push(f.startsWith('ops: ') ? f : `ops: ${f}`);

  // 計測と質問の記録
  const statePath = path.join(EVAL_DIR, 'state.json');
  const state = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : {};
  const lastRun = state.last_run;
  if (!lastRun) out.push('ops: 知識層の計測をしたことがない。kb-bench.sh で測る');
  else if (daysBetween(lastRun, TODAY) > OPS.benchDays) out.push(`ops: 前回の計測（${lastRun}）から ${daysBetween(lastRun, TODAY)} 日経った。kb-bench.sh で測り直す`);
  const qs = readTsv(path.join(EVAL_DIR, 'questions.tsv'));
  const latest = qs.map((q) => q.date).filter(isDate).sort().at(-1);
  if (latest && daysBetween(latest, TODAY) > OPS.questionsQuietDays) out.push(`ops: 質問の記録が ${latest} から途絶えている。research/eval/questions.tsv に足しているか確かめる`);
  // 計測、ベクトル検索を検討した日（vector_reviewed）、手入れの日（maintained）のうち、いちばん遅い日より後の取りこぼしを数える。
  // 手入れで原因を分けた取りこぼしを、もう一度知らせないため
  const missesSince = [lastRun, state.vector_reviewed, state.maintained].filter(isDate).sort().at(-1);
  const misses = qs.filter((q) => q.miss && (!missesSince || q.date > missesSince));
  if (misses.length >= OPS.missesForVector) out.push(`ops: ${missesSince ? `${missesSince} より後の` : ''}取りこぼしが ${misses.length} 件ある。/kb-maintain で原因を分け、言い換えが多ければ言い換えに強い検索（ベクトル検索）を検討する`);

  // 規模
  const md = sourceFiles().length;
  if (md > OPS.markdownFiles) out.push(`ops: 知識層の Markdown が ${md} 件ある（目安 ${OPS.markdownFiles}）。CLAUDE.md から直接たどる範囲と月次要約を見直す`);
  if (fs.existsSync(DB_FILE) && fs.statSync(DB_FILE).size > OPS.dbBytes) out.push(`ops: 索引が ${(fs.statSync(DB_FILE).size / 1024 ** 3).toFixed(1)}GB ある。全文検索に入れる本文を見直す`);

  // セッションログと利用の記録
  if (fs.existsSync(SYNC_STAMP)) {
    const d = ageDays(Date.parse(fs.readFileSync(SYNC_STAMP, 'utf8').trim()));
    if (d > OPS.mirrorDays) out.push(`ops: セッションログの取り込みが ${d} 日前のまま。Claude Code は 30 日でログを消すので、${tool('events.mjs')} sync を実行する`);
  }
  // 正本（log.sqlite）が壊れていないか。検査の結果と、取り込みで気づいた異常を知らせる
  if (fs.existsSync(LOG_DB)) {
    let v = null;
    try {
      v = JSON.parse(fs.readFileSync(VERIFY_FILE, 'utf8'));
    } catch {
      // 検査をしたことがない
    }
    if (v && v.ok === false) out.push(`ops: セッションログの正本（.kb/log.sqlite）の検査で問題が ${v.problems?.length ?? '?'} 件あった（${v.at?.slice(0, 10)}）。${tool('events.mjs')} verify で確かめ、直らなければ .kb/backup/log.sqlite から戻す`);
    else if (!v?.full_at) out.push(`ops: セッションログの正本（.kb/log.sqlite）を検査したことがない。${tool('events.mjs')} verify --backup を実行する`);
    else if (ageDays(Date.parse(v.full_at)) > OPS.verifyDays) out.push(`ops: セッションログの正本の検査が ${ageDays(Date.parse(v.full_at))} 日前のまま。${tool('events.mjs')} verify --backup を実行する`);
    try {
      const log = new DatabaseSync(LOG_DB, { readOnly: true });
      const since = isDate(state.maintained) ? state.maintained : '0000';
      const n = log.prepare('SELECT count(*) AS n FROM notices WHERE substr(at, 1, 10) > ?').get(since).n;
      log.close();
      if (n > 0) out.push(`ops: セッションログの取り込みで異常が ${n} 件あった（元のファイルの書き換わり、読み戻しの不一致）。${tool('events.mjs')} query "SELECT at, kind, path, detail FROM log.notices ORDER BY id DESC LIMIT 20" で見る`);
    } catch (e) {
      out.push(`ops: セッションログの正本（.kb/log.sqlite）を開けない: ${e.message}`);
    }
  }
  if (fs.existsSync(EVENTS_DB) && fs.statSync(EVENTS_DB).size > OPS.eventsBytes) out.push(`ops: セッションログの索引が ${(fs.statSync(EVENTS_DB).size / 1024 ** 3).toFixed(1)}GB ある。events.mjs の CAP（全文検索に入れる上限）を見直す`);
  const zero = zeroHitSearches(state.access_reviewed);
  if (zero.length >= OPS.zeroHitSearches) out.push(`ops: 0 件だった検索が${state.access_reviewed ? ` ${state.access_reviewed} より後に` : ''} ${zero.length} 件ある。/kb-maintain で原因を分ける`);
  if (isDate(state.maintained) && daysBetween(state.maintained, TODAY) > OPS.maintainDays) out.push(`ops: 前回の知識層の手入れ（${state.maintained}）から ${daysBetween(state.maintained, TODAY)} 日経った。/kb-maintain を実行する`);
  if (isDate(state.rethought) && daysBetween(state.rethought, TODAY) > OPS.rethinkDays) out.push(`ops: 前回の知識層の仕組みの見直し（${state.rethought}）から ${daysBetween(state.rethought, TODAY)} 日経った。/kb-rethink を実行する`);
  return out;
}

// コネクタの同期コマンドを順に実行し、索引を作り直す。1つが失敗しても続け、最後に失敗を返す
function sync() {
  let failed = 0;
  for (const c of CONNECTORS) {
    if (!Array.isArray(c.sync) || c.sync.length === 0) continue;
    console.log(`== ${c.name} ${new Date().toISOString()}`);
    const r = spawnSync(c.sync[0] === 'node' ? process.execPath : c.sync[0], c.sync.slice(1), { cwd: ROOT, stdio: 'inherit', env: { ...process.env, THREE_CONTEXT_ROOT: ROOT } });
    if (r.status !== 0) {
      failed++;
      console.log(`${c.name} の同期が失敗した（exit ${r.status ?? r.signal}）。続ける`);
    }
  }
  console.log(`== 索引 ${new Date().toISOString()}`);
  db();
  if (failed) process.exitCode = 1;
}

function ops() {
  for (const f of opsFindings()) console.log(f.replace(/^ops: /, ''));
}

// 知識層にも原文にも当たらなかった検索。語を変えて引き直した途中のものも含む
function zeroHitSearches(since) {
  return readAccess().filter((a) => a.cmd === 'search' && a.hits === 0 && !a.kind && (!isDate(since) || a.ts.slice(0, 10) > since));
}

function access() {
  const days = Number(opt('--days') ?? 30);
  const from = new Date(Date.parse(TODAY) - days * 86400000).toISOString().slice(0, 10);
  const log = readAccess().filter((a) => a.ts.slice(0, 10) >= from);
  const searches = log.filter((a) => a.cmd === 'search');
  console.log(`${from} 以降: search ${searches.length} 回、sql ${log.filter((a) => a.cmd === 'sql').length} 回`);
  console.log('\n0 件だった検索（session はセッションログにあった件数）');
  printRows(searches.filter((a) => a.hits === 0 && !a.kind).map((a) => ({ date: a.ts.slice(0, 10), terms: a.terms.join(' '), session: a.session_hits ?? 0 })));
  const hit = new Map();
  for (const a of searches) for (const r of a.refs ?? []) hit.set(r, (hit.get(r) ?? 0) + 1);
  console.log('\nよく当たる資料（検索の上位 5 件に入った回数。reference への昇格の候補）');
  printRows([...hit].sort((a, b) => b[1] - a[1]).slice(0, 20).map(([ref, n]) => ({ n, ref })));
}

const COMMANDS = { check, index, db, sync, schema, sql, search: searchCmd, ops, access };
if (COMMANDS[cmd]) COMMANDS[cmd]();
else {
  console.error(`使い方: ${tool('kb.mjs')} index | check | ops | access | db | sync | schema | sql "<SELECT 文>" | search <語>... [--root <dir>] [--today YYYY-MM-DD]`);
  process.exitCode = 2;
}
