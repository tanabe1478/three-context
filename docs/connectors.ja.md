# コネクタ

[English](connectors.md)

外部の資料（文書サービス、issue トラッカーなど）を索引に入れる取り込み元。three-context 本体は特定のサービスを知らない。導入先のワークスペースにモジュールを置き、`three-context.config.json` に登録する。

```json
{
  "connectors": [
    { "module": "connectors/wiki.mjs", "sync": ["node", "connectors/wiki-sync.mjs"] }
  ]
}
```

- `module`: 索引への入れ方を書いた ES モジュール。ワークスペースのルートからの相対パス
- `sync`: 資料を取りに行くコマンド（省ける）。ワークスペースのルートで実行される。環境変数 `THREE_CONTEXT_ROOT` にルートが入る

見本は `templates/connector-example.mjs`。

## 2つの役割

| 役割 | いつ動くか | 何をするか |
|---|---|---|
| 同期（`sync` のコマンド） | `kb.mjs sync`。SessionStart フックが1日1回、バックグラウンドで呼ぶ | 外部から資料を取り、ワークスペースのファイル（cache）に書く |
| 索引（`module`） | `kb.mjs db`、`sql`、`search`、`ops` | cache を読んで、SQLite の表と全文検索に入れる |

同期はネットワークと認証を使い、失敗することがある。索引はファイルを読むだけにする。同期が1つ失敗しても、ほかのコネクタと索引の作り直しは続く。

## モジュールの形

`export default` で、次の項目を持つオブジェクトを返す。どれも省ける。

| 項目 | 形 | 意味 |
|---|---|---|
| `name` | 文字列 | 同期のログに出す名前 |
| `schema` | SQL | 索引に足す表（`CREATE TABLE ...`） |
| `notes` | `{ 表の名前: 説明 }` | `kb.mjs schema` で出す説明 |
| `skipDirs` | パスの配列 | `docs` の表に入れないディレクトリ（cache など） |
| `inputs(ctx)` | パスの配列を返す | 索引より新しければ作り直すファイル |
| `build(ctx)` | | 表と全文検索に入れる |
| `ops(ctx)` | 文の配列を返す | 対応が要ること（同期が止まっている、など）。フックが知らせる |

`ctx` には次が入る。

- どれにも: `root`（ワークスペースのルート）、`config`（設定の全体）、`today`、`ops`（目安の値）
- `build` に: `insert(表, 列の数)`（`.run(...)` で1行足す）、`search(kind, ref, title, status, updated, body)`（全文検索に足す）、`count(表)`（件数の表示用）、`helpers`（`parseFrontmatter`、`stripFrontmatter`、`firstHeading`、`json`、`readJson`、`rel`）
- `ops` に: `ageDays(ミリ秒の時刻)`（今日から何日前か）

`search` の `kind` は、`kb.mjs search --kind <kind>` で絞る名前になる。`ref` には、原文にたどれる URL かパスを入れる。

## 決まり

- cache は git 管理しない（正本は外部にある）。一覧や版の情報のように、差分を追いたいものだけを git 管理する
- 取得件数が全件数と合わないときは、同期を中断し、既存のファイルを消さない。権限不足や検索の失敗で全削除しないため
- トークンは、環境変数か、パスワード管理ツールを呼ぶコマンドから読む。設定やコードに値を書かない。値を出力しない
- 資料の置き場所と引き方は、ワークスペースの CLAUDE.md に書く。スキルはそれを見て資料を探す
- 計測（`kb-bench.sh`）で使う git 管理外のディレクトリは、設定の `bench.copy` に書く
