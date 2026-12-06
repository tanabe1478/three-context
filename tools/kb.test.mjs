// node --test tools/kb.test.mjs で実行する。一時ディレクトリに知識層を作り、kb.mjs の出力を確かめる。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const KB = path.join(path.dirname(fileURLToPath(import.meta.url)), 'kb.mjs');

function workspace(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kb-test-'));
  for (const [p, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
    fs.writeFileSync(path.join(root, p), body);
  }
  return root;
}

function run(root, cmd, today = '2026-10-26') {
  const r = spawnSync(process.execPath, [KB, cmd, '--root', root, '--today', today], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
}

function adr(fields, body = '## 検討した案と却下した理由\n\n記録なし\n') {
  const base = {
    id: 'ADR-0001',
    title: 't',
    summary: 's',
    status: 'accepted',
    product: '[auth]',
    date: '2026-10-01',
    origin: 'authored',
    decided_by: '[a]',
    decision_mode: '合意',
    owner: 'a',
  };
  const fm = Object.entries({ ...base, ...fields })
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${k}: ${v}`)
    .join('\n');
  return `---\n${fm}\n---\n\n${body}`;
}

test('正しい ADR は error にならない', () => {
  const root = workspace({ 'decisions/0001-a.md': adr({}) });
  const r = run(root, 'check');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /error 0/);
});

test('必須項目の欠落と不正な列挙値を検出する', () => {
  const root = workspace({ 'decisions/0001-a.md': adr({ owner: undefined, status: 'done', decision_mode: '多数決' }) });
  const r = run(root, 'check');
  assert.equal(r.code, 1);
  assert.match(r.out, /owner が空/);
  assert.match(r.out, /status "done"/);
  assert.match(r.out, /decision_mode "多数決"/);
});

test('id とファイル名の不一致、id の重複を検出する', () => {
  const root = workspace({
    'decisions/0001-a.md': adr({}),
    'decisions/0002-b.md': adr({ id: 'ADR-0001' }),
  });
  const r = run(root, 'check');
  assert.equal(r.code, 1);
  assert.match(r.out, /ファイル名の番号 0002 と合わない/);
  assert.match(r.out, /重複/);
});

test('存在しない code_refs を検出し、存在するものは通す', () => {
  const root = workspace({
    'repo/src/ok.ts': '',
    'decisions/0001-a.md': adr({ code_refs: '[repo/src/ok.ts, repo/src/gone.ts]' }),
  });
  const r = run(root, 'check');
  assert.equal(r.code, 1);
  assert.match(r.out, /gone\.ts が存在しない/);
  assert.doesNotMatch(r.out, /ok\.ts が存在しない/);
});

test('recovered なのに sources が空なら error', () => {
  const root = workspace({ 'decisions/0001-a.md': adr({ origin: 'recovered', sources: '[]' }) });
  const r = run(root, 'check');
  assert.equal(r.code, 1);
  assert.match(r.out, /sources が空/);
});

test('supersedes の片側だけの更新を検出する', () => {
  const root = workspace({
    'decisions/0001-old.md': adr({}),
    'decisions/0002-new.md': adr({ id: 'ADR-0002', supersedes: '[ADR-0001]' }),
  });
  const r = run(root, 'check');
  assert.equal(r.code, 1);
  assert.match(r.out, /0001-old\.md: ADR-0002 に置き換えられているのに status が accepted/);
  assert.match(r.out, /superseded_by に ADR-0002 がない/);
});

test('supersedes が両側そろっていれば通る', () => {
  const root = workspace({
    'decisions/0001-old.md': adr({ status: 'superseded', superseded_by: '[ADR-0002]' }),
    'decisions/0002-new.md': adr({ id: 'ADR-0002', supersedes: '[ADR-0001]' }),
  });
  const r = run(root, 'check');
  assert.equal(r.code, 0, r.out);
});

test('見直し期限切れは warn、失効済みの ADR では出さない', () => {
  const root = workspace({
    'decisions/0001-a.md': adr({ review_by: '2026-01-01' }),
    'decisions/0002-b.md': adr({ id: 'ADR-0002', status: 'rejected', review_by: '2026-01-01' }),
  });
  const r = run(root, 'check');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /0001-a\.md: 見直し期限 2026-01-01 を過ぎている/);
  assert.doesNotMatch(r.out, /0002-b\.md: 見直し期限/);
});

test('空白の後ろの # はコメントとして落とし、語中と引用符内の # は残す', () => {
  // code_refs は実在検査されるので、# 以降を誤って落とすと「存在しない」error になる
  const root = workspace({
    'repo/a#b.ts': '',
    'repo/c # d.ts': '',
    'decisions/0001-a.md': adr({
      status: 'accepted   # proposed | accepted',
      code_refs: '\n  - repo/a#b.ts\n  - "repo/c # d.ts"   # 空白入りのパス',
    }),
  });
  const r = run(root, 'check');
  assert.equal(r.code, 0, r.out);
});

test('README.md のない reference/records のサブディレクトリと古い last_verified を検出する', () => {
  const root = workspace({
    'records/2026-01-x/a.txt': '',
    'reference/guide/README.md': '---\nowner: a\nlast_verified: 2026-01-01\napplies_to: [x]\n---\n',
  });
  const r = run(root, 'check');
  assert.equal(r.code, 1);
  assert.match(r.out, /records\/2026-01-x: README\.md がない/);
  assert.match(r.out, /180日を過ぎている/);
});

test('index は有効と過去を分けて出力し、表の | をエスケープする', () => {
  const root = workspace({
    'decisions/0001-a.md': adr({ status: 'superseded', superseded_by: '[ADR-0002]' }),
    'decisions/0002-b.md': adr({ id: 'ADR-0002', title: 'A | B', supersedes: '[ADR-0001]' }),
    'decisions/TEMPLATE.md': adr({ id: 'ADR-0000' }),
  });
  const r = run(root, 'index');
  assert.equal(r.code, 0, r.out);
  const md = fs.readFileSync(path.join(root, 'decisions/INDEX.md'), 'utf8');
  const [live, past] = md.split('## 過去');
  assert.match(live, /ADR-0002.*A \\\| B/);
  assert.match(past, /ADR-0001/);
  assert.doesNotMatch(md, /ADR-0000/);
});

function runArgs(root, ...a) {
  const r = spawnSync(process.execPath, [KB, ...a, '--root', root], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
}

function dbWorkspace() {
  return workspace({
    'decisions/0001-a.md': adr({ title: 'Tomcat の方針', product: '[auth, shop]' }),
    'reference/guide/README.md': '---\nowner: a\nlast_verified: 2026-10-01\napplies_to: [x]\n---\n\n# 導入ガイド\n\nリフレッシュトークンの有効期限は24時間。\n',
    'sources/slack/qa/2026-10-27.md':
      '---\ndate: 2026-10-27\n---\n\n# 2026-10-27 の質問と回答\n\n## 1. 期限は延びるか\n\n- チャンネル: #dev\n- 確認: 未\n\n## 2. 〔誤抽出〕IP 制限\n\n- 確認: 済（2026-10-28）\n',
    // コネクタは templates/ の見本を使う
    'three-context.config.json': JSON.stringify({ connectors: [{ module: 'connectors/wiki.mjs', sync: ['node', 'connectors/wiki-sync.mjs'] }, { module: 'connectors/none.mjs' }] }),
    'connectors/wiki.mjs': fs.readFileSync(path.join(path.dirname(KB), '..', 'templates', 'connector-example.mjs'), 'utf8'),
    'connectors/none.mjs': 'export default {};\n',
    'connectors/wiki-sync.mjs':
      "import fs from 'node:fs';\nfs.writeFileSync('sources/wiki/cache/101.md', '---\\ntitle: \"同期で足した記事\"\\n---\\n\\n本文に OIDC と書く。\\n');\nif (process.env.WIKI_SYNC_FAIL) process.exit(3);\n",
    'sources/wiki/cache/100.md':
      '---\ntitle: "パスキー"\nurl: https://example.com/wiki/100\nupdated_at: 2026-10-01T00:00:00+09:00\n---\n\n# パスキー\n\nWebAuthn を使う。\n',
  });
}

test('db は知識層とコネクタの資料から表を作り、sql で集計できる', () => {
  const root = dbWorkspace();
  const r = runArgs(root, 'db');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /adrs 1、/);
  const q = (s) => runArgs(root, 'sql', s).out;
  assert.match(q("SELECT kind, confirmed, misextracted, title FROM slack_items ORDER BY no"), /qa\t未\t0\t期限は延びるか\nqa\t済\t1\tIP 制限/);
  assert.match(r.out, /wiki 1/);
  assert.match(q('SELECT number, title, url, path FROM wiki'), /100\tパスキー\thttps:\/\/example\.com\/wiki\/100\tsources\/wiki\/cache\/100\.md/);
  assert.match(q("SELECT count(*) AS n FROM docs WHERE path LIKE 'sources/wiki/%'"), /^n\n0\n/, 'コネクタが外したディレクトリは docs に入れない');
  assert.match(runArgs(root, 'schema').out, /wiki（1 行）: number, title, url, updated_at, path, body\n  wiki の資料/);
  assert.match(q('SELECT product FROM adrs'), /\["auth","shop"\]/);
});

test('sql は書き込みを拒否する', () => {
  const root = dbWorkspace();
  const r = runArgs(root, 'sql', 'DELETE FROM wiki');
  assert.equal(r.code, 1);
  assert.match(r.out, /readonly/);
});

test('search は3文字以上の語を全文検索し、短い語は LIKE で絞る', () => {
  const root = dbWorkspace();
  let r = runArgs(root, 'search', 'リフレッシュトークン', '期限');
  assert.match(r.out, /docs\treference\/guide\/README\.md\t導入ガイド/);
  assert.match(r.out, /\(1 行\)/);
  r = runArgs(root, 'search', 'WebAuthn', '--kind', 'wiki');
  assert.match(r.out, /wiki\thttps:\/\/example\.com\/wiki\/100\t#100 パスキー\t\t2026-10-01\t\s*# パスキー WebAuthn/);
  r = runArgs(root, 'search', '期限', '--kind', 'docs');
  assert.match(r.out, /reference\/guide\/README\.md/);
  assert.match(r.out, /sources\/slack\/qa\/2026-10-27\.md/);
  assert.match(r.out, /\(2 行\)/);
  assert.match(runArgs(root, 'search', 'WebAuthn', '--kind', 'docs').out, /\(0 行\)/);
});

test('元のファイルが索引より新しければ作り直す', () => {
  const root = dbWorkspace();
  runArgs(root, 'db');
  const old = new Date(Date.now() - 60_000);
  fs.utimesSync(path.join(root, '.kb/kb.sqlite'), old, old);
  fs.mkdirSync(path.join(root, 'lessons'));
  fs.writeFileSync(path.join(root, 'lessons/new.md'), '# 新しい教訓\n\nカナリアで試す。\n');
  assert.match(runArgs(root, 'search', 'カナリア').out, /lessons\/new\.md/);
});

test('sync はコネクタの同期コマンドを実行して索引を作り直し、失敗しても索引は作る', () => {
  const root = dbWorkspace();
  let r = runArgs(root, 'sync');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /== wiki /);
  assert.match(r.out, /wiki 2/);
  assert.match(runArgs(root, 'search', 'OIDC').out, /#101 同期で足した記事/);
  const f = spawnSync(process.execPath, [KB, 'sync', '--root', root], { encoding: 'utf8', env: { ...process.env, WIKI_SYNC_FAIL: '1' } });
  assert.equal(f.status, 1);
  assert.match(f.stdout, /wiki の同期が失敗した（exit 3）。続ける/);
  assert.match(f.stdout, /wiki 2/);
});

test('読み込めないコネクタは、どのモジュールかを示して止まる', () => {
  const root = workspace({ 'three-context.config.json': JSON.stringify({ connectors: [{ module: 'connectors/missing.mjs' }] }) });
  const r = runArgs(root, 'ops');
  assert.equal(r.code, 1);
  assert.match(r.out, /コネクタ connectors\/missing\.mjs を読み込めない/);
});

test('ops は終わった月の月次要約の欠け、同期の古さ、計測の期限、取りこぼしを出す', () => {
  const q = (date, miss = '') => `${date}\tq\ta\ts\tgrep\t${miss}`;
  const root = workspace({
    'sources/slack/decisions/2026-10-26.md': '# x\n',
    'sources/slack/qa/2026-11-02.md': '# x\n',
    'three-context.config.json': JSON.stringify({ connectors: [{ module: 'connectors/wiki.mjs' }], ops: { questionsQuietDays: 30 } }),
    'connectors/wiki.mjs': fs.readFileSync(path.join(path.dirname(KB), '..', 'templates', 'connector-example.mjs'), 'utf8'),
    'sources/wiki/cache/.last_sync': '2026-10-26T00:00:00.000Z\n',
    'research/eval/state.json': '{"last_run": "2026-10-29"}',
    'research/eval/questions.tsv': ['date\tquestion\tanswer\tsources\thow\tmiss', q('2026-10-20', '言い換え'), q('2026-11-01', '見つからない'), q('2026-11-02', '言い換え'), q('2026-11-03', '言い換え')].join('\n'),
  });
  let r = runArgs(root, 'ops', '--today', '2026-11-05');
  assert.match(r.out, /2026-10 の Slack ログの月次要約がない/);
  assert.doesNotMatch(r.out, /2026-11 の/);
  assert.match(r.out, /wiki の cache の同期が 10 日前/);
  assert.match(r.out, /2026-10-29 より後の取りこぼしが 3 件/);
  assert.doesNotMatch(r.out, /前回の計測（/);

  // ベクトル検索を検討した日より後の取りこぼしだけを数える
  fs.writeFileSync(path.join(root, 'research/eval/state.json'), '{"last_run": "2026-10-29", "vector_reviewed": "2026-11-02"}');
  assert.doesNotMatch(runArgs(root, 'ops', '--today', '2026-11-05').out, /取りこぼし/);
  // 手入れ（/kb-maintain）で原因を分けた日より後の取りこぼしだけを数える
  fs.writeFileSync(path.join(root, 'research/eval/state.json'), '{"last_run": "2026-10-29", "maintained": "2026-11-03"}');
  assert.doesNotMatch(runArgs(root, 'ops', '--today', '2026-11-05').out, /取りこぼし/);
  fs.writeFileSync(path.join(root, 'research/eval/state.json'), '{"last_run": "2026-10-29"}');

  fs.mkdirSync(path.join(root, 'sources/slack/digest'));
  fs.writeFileSync(path.join(root, 'sources/slack/digest/2026-10.md'), '# x\n');
  r = runArgs(root, 'ops', '--today', '2027-02-15');
  assert.doesNotMatch(r.out, /2026-10 の/);
  assert.match(r.out, /2026-11 の Slack ログの月次要約がない/);
  assert.match(r.out, /前回の計測（2026-10-29）から 109 日/);
  assert.match(r.out, /質問の記録が 2026-11-03 から途絶えている/);

  const c = runArgs(root, 'check', '--today', '2027-02-15');
  assert.match(c.out, /warn {4}ops: 2026-11 の Slack ログの月次要約がない/);
});

test('ops は計測をしたことがなければ知らせる', () => {
  const root = workspace({ 'decisions/0001-a.md': adr({}) });
  assert.match(runArgs(root, 'ops').out, /計測をしたことがない/);
});
