# three-context

[English](README.md)

長く続くプロダクトの知識（決定の理由、いまの仕様、経緯）を、人と AI エージェントが取り出せる形で持つための仕組み。原文を残し、その索引と検索、エージェント自身のセッションログの検索、運用の目安、手入れのスキルを足す。

中身（ADR、議事録、要約）は導入先のワークスペースに置き、このリポジトリには仕組みだけを置く。

## 考え方

- 原文を残す。会議、チャット、エージェントのセッションログは、何が要るかが分かる前に要約すると情報を落とす。原文を残し、要るときにエージェントに検索させる
- 要約と抽出は、原文の代わりではなく、原文に早くたどり着くための索引とキャッシュとして持つ
- 確定した知見（ADR、reference）は小さく保ち、出典・承認者・見直し期限を持たせる。消さずに失効させる
- 何を確定した層へ上げるかは、検索の利用の記録で決める
- 足した部品は、あり・なしを測れて、外せるように作る

根拠は `research/`、設計の判断は `docs/design.ja.md` にある。

## 構成図

```mermaid
flowchart TB
  people["人"]

  subgraph outside["ワークスペースの外"]
    ext["文書サービス、issue トラッカー、wiki"]
    chat["チャット、会議メモ"]
    sess["エージェントのセッションログ<br/>エージェントが 30 日で消す"]
  end

  subgraph truth["ワークスペースに持つもの（正本）"]
    md["Markdown<br/>decisions、reference、records、lessons<br/>sources/ の要約"]
    cache["コネクタの cache"]
    log[(".kb/log.sqlite<br/>ログの行を1バイトも変えずに持つ<br/>追記だけ、検査する、写しを取る")]
  end

  subgraph derived["派生物の索引（消しても作り直せる）"]
    kb[(".kb/kb.sqlite")]
    ev[(".kb/events.sqlite")]
  end

  subgraph use["取り出す"]
    tools["kb.mjs search、sql<br/>events.mjs search、read、query"]
    agent["エージェント（/kb-ask）"]
  end

  subgraph loop["手入れの循環"]
    acc["利用の記録、取りこぼしの記録"]
    maint["/kb-maintain、/kb-rethink<br/>運用の目安、SessionStart フック"]
  end

  people -- "書く、承認する" --> md
  ext -- "コネクタの同期" --> cache
  chat -- "エージェントが読む" --> sess
  sess -- "events.mjs sync" --> log
  md --> kb
  cache --> kb
  log --> ev
  kb --> tools
  ev --> tools
  tools --> agent
  agent -- "根拠を示して答える" --> people
  tools --> acc
  acc --> maint
  maint -- "要約を直す、昇格する、失効させる" --> md
```

上から下へ読む。原文が外から入り、ワークスペースがそれを持ち、持っているものから索引を作り、エージェントが道具を通して取り出す。手入れの循環は、引かれたものと取りこぼしたものを使って、Markdown の層（人とエージェントが最初に読む索引とキャッシュ）を直す。

## 着想

セッションログと要約の扱いは、Arjun Kumar さんの [The bitter lesson for agent memory](https://hatchery.build/blog/the-bitter-lesson-for-agent-memory)（2026-12-02）に着想を得ている。次の点は、この記事による。

- 事実を前もって抽出せず、エージェント自身のイベントログを残して、エージェントに検索させる
- 加工した記憶は、原文の代わりではなく、原文へのキャッシュと索引として扱う
- 何を手元に置くかは利用の記録で決め、モデルの弱点を補う仕組みは外せるように作る
- エージェントに渡す道具を describe・search・query の3つにする。この形は、記事が紹介しているライブラリ [Tardigrade](https://github.com/clavia-labs/tardigrade) にならった。three-context は Tardigrade そのものは使っていない

記事は、ホットキャッシュ・索引・イベントログの階層を提案したうえで、実装も評価もしていないと断っている。three-context は、その考えを、すでにあるコーディングエージェントとチームの文書の上で動かしてみる試みである。ここでの効果も、まだ測っていない。各点をどう当てはめ、何を採らなかったかは、`docs/design.ja.md` と `research/` にある。

## 何が正本か

SQLite のファイルは3つあり、役割が違う。どれも git 管理しない。

- `.kb/log.sqlite` は、エージェントのセッションログの正本。追記だけで、壊れていないかを検査し、写しを取る。消さない
- `.kb/kb.sqlite` と `.kb/events.sqlite` は、派生物の索引。消しても作り直せる

| 知識の種類 | 正本 | そこから作るもの |
|---|---|---|
| 確定した知見（ADR、reference、records、lessons） | ワークスペースの Markdown。人が書き、承認する | `.kb/kb.sqlite` |
| 要約と抽出（決定ログ、月次要約、会議の要約） | そのもとになった原文。Markdown は原文への索引 | `.kb/kb.sqlite` |
| エージェントのセッション（発言、ツールの呼び出しと結果） | `.kb/log.sqlite`。セッションログの行を1バイトも変えずに持つ | `.kb/events.sqlite` |
| エージェントが読んだチャットと文書 | 外部のサービス。手元では、`.kb/log.sqlite` の中のツールの結果 | `.kb/events.sqlite` の表 |
| コネクタで取り込んだ資料 | 外部のサービス。手元では、コネクタの cache | `.kb/kb.sqlite` |

## 構成

| 置き場所 | 中身 |
|---|---|
| `tools/kb.mjs` | 索引（`.kb/kb.sqlite`）、全文検索、読み取り専用の SQL、ADR の検査、運用の目安、利用の記録 |
| `tools/events.mjs` | Claude Code のセッションログの保存と検索。ツールの結果から Slack と Google Drive の原文を取り出す |
| `tools/*-hook.sh`、`tools/*-daily.sh` | SessionStart フックと、1日1回のバックグラウンドの処理 |
| `tools/kb-bench.sh` | 部品のあり・なしで、同じ質問を解かせて比べる |
| `skills/` | `/kb-ask`、`/recover-adr`、`/slack-decisions`、`/review-slack-decisions`、`/slack-digest`、`/kb-maintain`、`/kb-rethink` |
| `templates/` | 設定、ADR、CLAUDE.md、.gitignore、コネクタの見本 |
| `research/` | 設計原則と文献 |

ツールは Node.js 24 以上で動き、外部の依存はない（SQLite は組み込みの `node:sqlite`）。シェルスクリプトは zsh と bash。

## 導入

ワークスペースのルートに、このリポジトリを `three-context/` として置く。

```sh
cd <ワークスペース>
git clone https://github.com/tanabe1478/three-context.git
node three-context/tools/install.mjs            # スキルのリンク、フック、設定の見本
node three-context/tools/install.mjs --hooks kb,slack-decisions   # Slack の日次の抽出も使うとき
```

そのあと、次を手で行う。

1. 外部の資料を取り込むなら、コネクタを書いて `three-context.config.json` に登録する（`docs/connectors.ja.md`）
2. `three-context/templates/CLAUDE-snippet.md` を CLAUDE.md に、`gitignore-snippet` を `.gitignore` に写す
3. `node three-context/tools/kb.mjs check` で確かめる

ワークスペースのルートは、`--root`、環境変数 `THREE_CONTEXT_ROOT`、作業ディレクトリから上にたどって最初に `three-context.config.json` がある場所、作業ディレクトリ、の順で決まる。ツールの置き場所には依存しない。

## セッションログを壊さずに持つ

Claude Code はセッションログを 30 日で消す。ログのファイルは、取り込みの最中に書き換わったり、途中で切れたりすることがある。`.kb/log.sqlite` は、壊れたことに気づけるように作ってある。

- 行は1バイトも変えずに入れる。UTF-8 として読めない行も、そのまま入れる
- 取り込みのたびに、入れた行を読み戻し、元のバイト列と SHA-256 を突き合わせる。合わなければ入れない
- 表は追記だけ。更新と削除は SQLite が拒む
- 元のファイルが書き換わったり縮んだりしていたら、上書きしない。別の世代として全体を入れ直し、そのことを記録する
- `events.mjs verify` が、SQLite の整合性と、ファイルごとのハッシュと行数を確かめる。フックが週に1回実行し、通ったときだけ写し（`.kb/backup/log.sqlite`）を取る。検査の失敗と、記録した異常は、セッションの開始時に知らせる
- `events.mjs export <出力先>` で、元のファイルをバイト単位で復元できる

## コネクタ

外部の資料（文書サービス、issue トラッカーなど）の取り込みは、本体に含めていない。導入先のワークスペースにコネクタのモジュールを置き、設定に登録すると、同期・索引・運用の目安に組み込まれる。仕様は `docs/connectors.ja.md`、見本は `templates/connector-example.mjs`。

## 使う

```sh
node three-context/tools/kb.mjs search <語>...          # 確定した層 → 要約 → 原文の順に出る
node three-context/tools/kb.mjs sql "SELECT ..."        # 表は schema で見る
node three-context/tools/kb.mjs sync                    # コネクタを同期して索引を作り直す
node three-context/tools/kb.mjs ops                     # 対応が要るもの
node three-context/tools/kb.mjs access                  # 0 件だった検索と、よく当たる資料
node three-context/tools/events.mjs search <語>...      # 過去のセッション
node three-context/tools/events.mjs read <セッション ID>
node three-context/tools/events.mjs query "SELECT ..."   # 元の行は log.lines（raw が JSON の1行）
node three-context/tools/events.mjs verify --backup     # 正本を検査して写しを取る
node three-context/tools/events.mjs export <出力先>     # 元のログのファイルを復元する
```

`KB_EVENTS=0` でセッションログの索引をつながず、`KB_ACCESS_LOG=0` で利用を記録しない。

## 扱う情報について

- `.kb/` には、セッションログと、そこに含まれるツールの結果（チャットや文書の原文）が入る。git 管理せず、外に出さない
- このリポジトリには、導入先の固有の名前（人名、顧客名、チャンネル、リポジトリ名）を書かない

## 状態

1つのワークスペースで運用しながら作っている。Claude Code を前提にした部分（スキル、フック、セッションログの形）と、エージェントに依らない部分（`tools/` のコマンド）を分けてある。Claude Code のプラグインとしての配布はまだ用意していない。

## 言語

ツールの出力、スキル、見本、`research/` は日本語で書いてある。`README` と `docs/` は英語と日本語がある。

## ライセンス

[MIT](LICENSE)
