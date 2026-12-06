// コネクタの見本。外部の資料を索引に入れる。ワークスペースに写して、設定の connectors に登録する。
//
//   "connectors": [{ "module": "connectors/wiki.mjs", "sync": ["node", "connectors/wiki-sync.mjs"] }]
//
// この見本は、sources/wiki/cache/<番号>.md（frontmatter に title・url・updated_at）を読む。
// cache を作る同期のコマンド（sync）は、別のスクリプトとして用意する。仕様は docs/connectors.md（日本語は connectors.ja.md）。

import fs from 'node:fs';
import path from 'node:path';

const cacheDir = (root) => path.join(root, 'sources', 'wiki', 'cache');
const cacheFiles = (root) => (fs.existsSync(cacheDir(root)) ? fs.readdirSync(cacheDir(root)).filter((f) => /^\d+\.md$/.test(f)).map((f) => path.join(cacheDir(root), f)) : []);

export default {
  name: 'wiki',
  // 索引に足す表
  schema: 'CREATE TABLE wiki (number INTEGER PRIMARY KEY, title TEXT, url TEXT, updated_at TEXT, path TEXT, body TEXT);',
  // schema コマンドで出す、表の説明
  notes: { wiki: 'wiki の資料（sources/wiki/cache）。全文検索の kind は wiki' },
  // docs の表に入れないディレクトリ（ここでは cache を二重に入れないため）
  skipDirs: ['sources/wiki'],
  // 索引より新しければ作り直すファイル
  inputs: ({ root }) => cacheFiles(root),
  // 表と全文検索に入れる
  build({ root, insert, search, count, helpers }) {
    const row = insert('wiki', 6);
    for (const file of cacheFiles(root)) {
      const text = fs.readFileSync(file, 'utf8');
      const fm = helpers.parseFrontmatter(text) ?? {};
      const body = helpers.stripFrontmatter(text);
      const number = Number(path.basename(file, '.md'));
      row.run(number, fm.title ?? '', fm.url ?? null, fm.updated_at ?? null, helpers.rel(file), body);
      search('wiki', fm.url ?? helpers.rel(file), `#${number} ${fm.title ?? ''}`, null, fm.updated_at?.slice(0, 10) ?? null, body);
      count('wiki');
    }
  },
  // 運用の知らせ。同期が止まっていたら知らせる
  ops({ root, config, ageDays }) {
    const stamp = path.join(cacheDir(root), '.last_sync');
    if (!fs.existsSync(stamp)) return [];
    const d = ageDays(Date.parse(fs.readFileSync(stamp, 'utf8').trim()));
    return d > (config.ops?.wikiSyncDays ?? 3) ? [`wiki の cache の同期が ${d} 日前のまま。.kb/logs/ の同期ログを見る`] : [];
  },
};
