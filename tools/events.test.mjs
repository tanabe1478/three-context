// node --test tools/events.test.mjs で実行する。一時ディレクトリにセッションログを作り、events.mjs と kb.mjs の出力を確かめる。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const EVENTS = path.join(DIR, 'events.mjs');
const KB = path.join(DIR, 'kb.mjs');
const SID = '11111111-2222-3333-4444-555555555555';

const line = (o) => `${JSON.stringify(o)}\n`;
const base = (uuid, type, content, extra = {}) => ({ type, uuid, sessionId: SID, timestamp: '2026-11-10T01:00:00.000Z', message: { content }, ...extra });
const use = (uuid, id, name, input) => base(uuid, 'assistant', [{ type: 'tool_use', id, name, input }]);
const result = (uuid, id, text) => base(uuid, 'user', [{ type: 'tool_result', tool_use_id: id, content: [{ type: 'text', text }] }]);

const SLACK = JSON.stringify({
  results:
    '# Search Results\n\n## Messages (2 results)\n### Result 1 of 2\nChannel: #prj-test (ID: C123)\nFrom: 太郎 山田 <taro@example.com> (ID: U1) \nTime: 2026-11-09 09:38:26 JST\nMessage_ts: 1794184706.808169\n' +
    'Permalink: [link](https://example.slack.com/archives/C123/p1794184706808169?thread_ts=1793856725.753459&cid=C123)\nText: \nレートリミット作業は 11/10 の 14:00 開始にします\n\n---\n\n' +
    '### Result 2 of 2\nChannel: #prj-test (ID: C123)\nFrom: 花子 鈴木 <hanako@example.com> (ID: U2) \nTime: 2026-11-09 09:39:15 JST\nMessage_ts: 1794184755.525049\n' +
    'Permalink: [link](https://example.slack.com/archives/C123/p1794184755525049)\nText: \nはい。大丈夫です\n',
  pagination_info: 'End of results',
});

function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'events-test-'));
  const src = path.join(root, 'claude-projects');
  fs.mkdirSync(path.join(src, SID, 'subagents'), { recursive: true });
  fs.mkdirSync(path.join(src, SID, 'tool-results'), { recursive: true });
  fs.mkdirSync(path.join(src, 'memory'), { recursive: true });
  fs.writeFileSync(path.join(src, 'memory', 'MEMORY.md'), 'x');
  const persisted = path.join(src, SID, 'tool-results', 'big.txt');
  fs.writeFileSync(persisted, JSON.stringify({ fileContent: '# **📝 メモ**\n\n## **週次定例**\n\n文字起こし: 外部 Lambda は dev-internal に作る' }));
  fs.writeFileSync(
    path.join(src, `${SID}.jsonl`),
    line({ type: 'ai-title', aiTitle: '検索の動作確認', sessionId: SID }) +
      line(base('u1', 'user', '認証コードの有効期間を調べて')) +
      line(base('a1', 'assistant', [{ type: 'text', text: '既定値は 5 分です' }])) +
      line(use('a2', 't1', 'mcp__claude_ai_Slack__slack_search_public', { query: 'in:<#C123> on:2026-11-09' })) +
      line(result('u2', 't1', SLACK)) +
      line(use('a3', 't2', 'mcp__claude_ai_Slack__slack_read_thread', { channel_id: 'C123', message_ts: '1793856725.753459' })) +
      line(result('u3', 't2', JSON.stringify({ messages: 'THREAD: [太郎] 予定を入れます\n> 了解です' }))) +
      line(use('a4', 't3', 'mcp__claude_ai_Google_Drive__read_file_content', { fileId: 'FILE1' })) +
      line(result('u4', 't3', `<persisted-output>\nOutput too large. Full output saved to: ${persisted}\n\nPreview\n</persisted-output>`)) +
      line(use('a5', 't4', 'Bash', { command: 'echo hi' })) +
      line(result('u5', 't4', 'x'.repeat(30000))) +
      line({ type: 'api-request-blob', blob: 'y'.repeat(100) }),
  );
  fs.writeFileSync(path.join(src, SID, 'subagents', 'agent-abc.jsonl'), line(base('s1', 'user', 'サブエージェントへの依頼', { agentId: 'abc', isSidechain: true })));
  return { root, src };
}

function ev(env, ...a) {
  const r = spawnSync(process.execPath, [EVENTS, ...a, '--root', env.root, '--src', env.src], { encoding: 'utf8' });
  return { code: r.status, out: r.stdout + r.stderr };
}
function kb(env, ...a) {
  const r = spawnSync(process.execPath, [KB, ...a, '--root', env.root, '--src', env.src, '--today', '2026-11-10'], { encoding: 'utf8', env: { ...process.env, ...(env.vars ?? {}) } });
  return { code: r.status, out: r.stdout + r.stderr };
}

test('sync はログを正本に入れ、発言・ツールの呼び出しと結果を索引に取り込む。memory は入れない', () => {
  const env = setup();
  const r = ev(env, 'sync');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /2 ファイルから 13 行と、そのほかのファイル 1 個/);
  assert.match(ev(env, 'query', 'SELECT path, generation, lines FROM log.sources ORDER BY path').out, new RegExp(`${SID}\\.jsonl\\t1\\t12\\n${SID}/subagents/agent-abc\\.jsonl\\t1\\t1`));
  assert.match(ev(env, 'query', 'SELECT path FROM log.blobs').out, new RegExp(`${SID}/tool-results/big\\.txt`));
  assert.match(ev(env, 'query', "SELECT (SELECT count(*) FROM log.sources WHERE path LIKE 'memory%') + (SELECT count(*) FROM log.blobs WHERE path LIKE 'memory%') AS n").out, /^n\n0\n/);
  // 索引に入れない種類の行も、正本には入っていて、JSON として引ける
  assert.match(ev(env, 'query', "SELECT json_extract(raw, '$.type') AS t, length(raw) AS n FROM log.lines WHERE json_extract(raw, '$.type') = 'api-request-blob'").out, /api-request-blob\t\d+/);
  const q = ev(env, 'query', 'SELECT type, tool, agent, chars, length(text) AS kept FROM events ORDER BY id');
  assert.match(q.out, /user\t\t\t14\t14/);
  assert.match(q.out, /tool_result\tBash\t\t30000\t20000/, '長い結果は上限で切り、元の長さを残す');
  assert.match(q.out, /user\t\tabc\t/, 'サブエージェントのログも入る');
  assert.match(ev(env, 'sessions').out, /検索の動作確認/);
});

test('Slack の検索結果・スレッド・Drive の文書を原文の表に取り出す', () => {
  const env = setup();
  ev(env, 'sync');
  const m = ev(env, 'query', 'SELECT channel, user, user_id, date, thread_ts, text FROM slack_messages ORDER BY ts');
  assert.match(m.out, /#prj-test\t太郎 山田\tU1\t2026-11-09\t1793856725\.753459\tレートリミット作業は 11\/10 の 14:00 開始にします/);
  assert.match(m.out, /花子 鈴木\tU2\t2026-11-09\t\tはい。大丈夫です/);
  assert.match(ev(env, 'query', 'SELECT channel_id, thread_ts, text FROM slack_threads').out, /C123\t1793856725\.753459\tTHREAD: \[太郎\] 予定を入れます/);
  // 別のファイルに逃がされた大きな結果を読み戻す
  assert.match(ev(env, 'query', 'SELECT file_id, title, text FROM drive_docs').out, /FILE1\t週次定例\t.*外部 Lambda は dev-internal に作る/);
});

test('2回目の sync は増えた分だけを足し、同じイベントを重ねない', () => {
  const env = setup();
  ev(env, 'sync');
  const before = ev(env, 'query', 'SELECT count(*) AS n FROM events').out;
  assert.match(ev(env, 'sync').out, /0 ファイルから 0 行.*索引に 0 イベント/);
  fs.appendFileSync(path.join(env.src, `${SID}.jsonl`), line(base('u9', 'user', '続きの依頼')) + '{"type":"user","uuid":"u10","書きかけ');
  assert.match(ev(env, 'sync').out, /1 ファイルから 1 行.*索引に 1 イベント/);
  assert.notEqual(ev(env, 'query', 'SELECT count(*) AS n FROM events').out, before);
  // 書きかけの行は、続きが書かれてから入る
  fs.appendFileSync(path.join(env.src, `${SID}.jsonl`), '":"x"}\n');
  assert.match(ev(env, 'sync').out, /1 ファイルから 1 行/);
  // 元のログが消えても、正本と索引は残る
  fs.rmSync(env.src, { recursive: true });
  assert.equal(ev(env, 'sync').code, 0);
  assert.match(ev(env, 'search', '続きの依頼').out, /続きの依頼/);
});

test('search は種類・ツール・期間で絞り、read はセッションを順に出す', () => {
  const env = setup();
  ev(env, 'sync');
  assert.match(ev(env, 'search', '有効期間').out, /user.*認証コードの有効期間を調べて/);
  assert.match(ev(env, 'search', '有効期間', '--type', 'assistant').out, /\(0 行\)/);
  assert.match(ev(env, 'search', 'レートリミット', '--tool', 'mcp__claude_ai_Slack__slack_search_public').out, /tool_result/);
  assert.match(ev(env, 'search', '有効期間', '--from', '2026-11-11').out, /\(0 行\)/);
  assert.match(ev(env, 'search', '5 分').out, /既定値は 5 分です/, '3文字未満の語は LIKE で絞る');
  const r = ev(env, 'read', SID.slice(0, 8), '--limit', '2');
  assert.match(r.out, /user\n認証コードの有効期間を調べて/);
  assert.match(r.out, /続きは --from/);
  assert.match(ev(env, 'describe').out, /tool_use\tBash\t1/);
});

test('kb.mjs は索引があれば原文も引き、sql でつなぎ、KB_EVENTS=0 ならつながない', () => {
  const env = setup();
  fs.mkdirSync(path.join(env.root, 'reference'), { recursive: true });
  fs.writeFileSync(path.join(env.root, 'reference', 'a.md'), '# レートリミット\n\nレートリミットの設定は WAF で行う\n');
  const s = kb(env, 'search', 'レートリミット');
  const lines = s.out.split('\n');
  assert.ok(lines.findIndex((l) => l.startsWith('docs\t')) < lines.findIndex((l) => l.startsWith('slack\t')), `確定した層を原文より先に出す\n${s.out}`);
  assert.match(s.out, /slack\thttps:\/\/example\.slack\.com\/archives\/C123\/p1794184706808169/);
  assert.match(s.out, /セッションログに \d+ 件。node \S*events\.mjs search レートリミット/);
  assert.match(kb(env, 'search', 'dev-internal', '--kind', 'drive').out, /drive\thttps:\/\/drive\.google\.com\/open\?id=FILE1\t週次定例/);
  assert.match(kb(env, 'sql', 'SELECT count(*) AS n FROM slack_messages').out, /^n\n2\n/);
  assert.match(kb(env, 'sql', 'DELETE FROM slack_messages').out, /SQL エラー/);
  assert.match(kb(env, 'schema').out, /slack_messages（2 行）/);
  const off = { ...env, vars: { KB_EVENTS: '0' } };
  assert.doesNotMatch(kb(off, 'search', 'レートリミット').out, /slack\t|セッションログ/);
  assert.match(kb(off, 'sql', 'SELECT count(*) AS n FROM slack_messages').out, /no such table/);
});

test('search と sql の実行を記録し、access と ops が 0 件だった検索を出す', () => {
  const env = setup();
  fs.mkdirSync(path.join(env.root, 'reference'), { recursive: true });
  fs.writeFileSync(path.join(env.root, 'reference', 'a.md'), '# レートリミット\n\n本文\n');
  kb(env, 'search', 'レートリミット');
  kb(env, 'sql', 'SELECT 1');
  for (let i = 0; i < 10; i++) kb(env, 'search', `見つからない語${i}`);
  kb(env, 'search', '見つからない語', '--kind', 'docs');
  const log = fs.readFileSync(path.join(env.root, '.kb', 'access.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(log.length, 13);
  assert.deepEqual(log[0].terms, ['レートリミット']);
  assert.ok(log[0].hits >= 2 && log[0].refs.includes('reference/a.md'));
  assert.equal(log[1].cmd, 'sql');
  const a = kb(env, 'access');
  assert.match(a.out, /search 12 回、sql 1 回/);
  assert.match(a.out, /2026-\d\d-\d\d\t見つからない語0\t0/);
  assert.match(a.out, /\d+\treference\/a\.md/);
  assert.match(kb(env, 'ops').out, /0 件だった検索が 10 件ある/, '種類を絞った検索は数えない');
  // 見た日を記録すると、それより後の分だけを数える
  fs.mkdirSync(path.join(env.root, 'research', 'eval'), { recursive: true });
  fs.writeFileSync(path.join(env.root, 'research', 'eval', 'state.json'), JSON.stringify({ last_run: '2026-11-01', access_reviewed: '2099-01-01' }));
  assert.doesNotMatch(kb(env, 'ops').out, /0 件だった検索/);
  // 手入れから 30 日を超えると知らせる
  fs.writeFileSync(path.join(env.root, 'research', 'eval', 'state.json'), JSON.stringify({ last_run: '2026-11-01', access_reviewed: '2099-01-01', maintained: '2026-10-01', rethought: '2026-08-01' }));
  assert.match(kb(env, 'ops').out, /前回の知識層の手入れ（2026-10-01）から 40 日経った。\/kb-maintain を実行する/);
  assert.match(kb(env, 'ops').out, /前回の知識層の仕組みの見直し（2026-08-01）から 101 日経った。\/kb-rethink を実行する/);
  const quiet = { ...env, vars: { KB_ACCESS_LOG: '0' } };
  kb(quiet, 'search', '記録しない');
  assert.equal(fs.readFileSync(path.join(env.root, '.kb', 'access.jsonl'), 'utf8').trim().split('\n').length, 14 - 1);
});

test('export は、元のファイルをバイト単位で復元する', () => {
  const env = setup();
  // UTF-8 として読めないバイト列と、空の行も、そのまま戻る
  fs.appendFileSync(path.join(env.src, `${SID}.jsonl`), Buffer.concat([Buffer.from('{"bin":"'), Buffer.from([0xff, 0xfe, 0x80]), Buffer.from('"}\n\n{"type":"x"}\n')]));
  assert.equal(ev(env, 'sync').code, 0);
  const out = path.join(env.root, 'restored');
  assert.equal(ev(env, 'export', out).code, 0);
  for (const rel of [`${SID}.jsonl`, `${SID}/subagents/agent-abc.jsonl`, `${SID}/tool-results/big.txt`]) {
    assert.ok(fs.readFileSync(path.join(out, rel)).equals(fs.readFileSync(path.join(env.src, rel))), rel);
  }
  assert.match(ev(env, 'query', 'SELECT typeof(raw) AS t, count(*) AS n FROM log.lines GROUP BY 1 ORDER BY 1').out, /blob\t1\ntext\t\d+/);
});

test('元のファイルが書き換わっていたら、上書きせず別の世代として入れ直し、知らせる', () => {
  const env = setup();
  ev(env, 'sync');
  const file = path.join(env.src, `${SID}.jsonl`);
  const before = fs.readFileSync(file);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('認証コードの有効期間を調べて', '認証コードの桁数を調べて'));
  const r = ev(env, 'sync');
  assert.equal(r.code, 1);
  assert.match(r.out, /元のファイルが書き換わっていた。世代 2 として入れ直した/);
  assert.match(ev(env, 'query', `SELECT generation, lines FROM log.sources WHERE path = '${SID}.jsonl' ORDER BY generation`).out, /1\t12\n2\t12/);
  assert.match(ev(env, 'query', 'SELECT kind FROM log.notices').out, /rewritten/);
  // 前の世代も、新しい世代も、復元できる
  const out = path.join(env.root, 'restored');
  ev(env, 'export', out);
  assert.ok(fs.readFileSync(path.join(out, `${SID}.jsonl.gen1`)).equals(before));
  assert.ok(fs.readFileSync(path.join(out, `${SID}.jsonl`)).equals(fs.readFileSync(file)));
  // 索引は、同じ ID のイベントを最初の版だけ持つ。書き換わった後の版は、正本から引ける
  assert.match(ev(env, 'search', '有効期間を調べて').out, /\(1 行\)/);
  assert.match(ev(env, 'query', "SELECT s.generation FROM log.lines l JOIN log.sources s ON s.id = l.source_id WHERE l.raw LIKE '%桁数を調べて%'").out, /^generation\n2\n/);
  assert.match(kb(env, 'ops').out, /セッションログの取り込みで異常が 1 件あった/);
  assert.equal(ev(env, 'verify').code, 0);
});

test('verify は行の改変と欠けを見つけ、通ったときだけ写しを取る。正本は追記しかできない', () => {
  const env = setup();
  ev(env, 'sync');
  assert.match(kb(env, 'ops').out, /検査したことがない/);
  let r = ev(env, 'verify', '--backup');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /元のファイル 2、行 13、そのほかのファイル 1/);
  assert.match(r.out, /問題なし。\.kb\/backup\/log\.sqlite に写しを取った/);
  assert.doesNotMatch(kb(env, 'ops').out, /検査/);
  const backup = path.join(env.root, '.kb', 'backup', 'log.sqlite');
  const stamp = fs.statSync(backup).mtimeMs;

  const logFile = path.join(env.root, '.kb', 'log.sqlite');
  let db = new DatabaseSync(logFile);
  assert.throws(() => db.exec("UPDATE lines SET raw = 'x' WHERE id = 2"), /追記だけ/);
  assert.throws(() => db.exec('DELETE FROM lines WHERE id = 2'), /追記だけ/);
  assert.throws(() => db.exec('DELETE FROM blobs'), /追記だけ/);
  // 守りを外して書き換える（ファイルが壊れた場合の代わり）
  db.exec("DROP TRIGGER lines_no_update; UPDATE lines SET raw = replace(raw, '有効期間', '有効期限') WHERE raw LIKE '%有効期間%'");
  db.close();
  r = ev(env, 'verify', '--backup');
  assert.equal(r.code, 1);
  assert.match(r.out, /内容のハッシュが合わない（行が変わっている）/);
  assert.equal(fs.statSync(backup).mtimeMs, stamp, '検査に通らなければ、前の写しを上書きしない');
  assert.match(kb(env, 'ops').out, /検査で問題が 1 件あった/);

  db = new DatabaseSync(logFile);
  db.exec('DROP TRIGGER lines_no_delete; DELETE FROM lines WHERE id = 5');
  db.close();
  assert.match(ev(env, 'verify', '--quick').out, /行数が合わない（記録 12、実際 11/);
});

test('sync --auto-verify は、検査から日が経っていれば検査して写しを取る', () => {
  const env = setup();
  const r = ev(env, 'sync', '--auto-verify');
  assert.match(r.out, /問題なし。\.kb\/backup\/log\.sqlite に写しを取った/);
  assert.doesNotMatch(ev(env, 'sync', '--auto-verify').out, /検査/);
  const f = path.join(env.root, '.kb', 'events.verify.json');
  fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), full_at: '2026-01-01T00:00:00.000Z' }));
  assert.match(kb(env, 'ops').out, /セッションログの正本の検査が \d+ 日前のまま/);
  assert.match(ev(env, 'sync', '--auto-verify').out, /問題なし/);
});

test('索引を消しても、正本から作り直せる', () => {
  const env = setup();
  ev(env, 'sync');
  fs.rmSync(env.src, { recursive: true });
  const before = ev(env, 'query', 'SELECT count(*) AS n FROM events').out;
  for (const f of ['events.sqlite', 'events.sqlite-wal', 'events.sqlite-shm']) fs.rmSync(path.join(env.root, '.kb', f), { force: true });
  assert.match(ev(env, 'sync').out, /0 ファイルから 0 行.*索引に \d+ イベント/);
  assert.equal(ev(env, 'query', 'SELECT count(*) AS n FROM events').out, before);
  assert.match(ev(env, 'query', 'SELECT title FROM drive_docs').out, /週次定例/);
});

test('ops はセッションログの取り込みが古いと知らせる', () => {
  const env = setup();
  ev(env, 'sync');
  fs.writeFileSync(path.join(env.root, '.kb', 'events.last_sync'), '2026-11-01T00:00:00.000Z');
  // sync が日時を更新しないよう、索引をつながずに確かめる
  assert.match(kb({ ...env, vars: { KB_EVENTS: '0' } }, 'ops').out, /セッションログの取り込みが 9 日前のまま/);
});

test('trim は正本のある場所では動かない', () => {
  const env = setup();
  ev(env, 'sync');
  const r = ev(env, 'trim', '2026-11-01');
  assert.equal(r.code, 1);
  assert.match(r.out, /trim しない/);
});
