<!-- プロジェクトの CLAUDE.md に写して、置き場所と名前を合わせる -->

## 知識層

- `decisions/` なぜそうしたか（ADR）。一覧は `decisions/INDEX.md`
- `reference/` いまの姿（仕様の要約、用語）
- `records/` その時点の記録（障害、診断、導入）
- `lessons/` 経験則
- `sources/` 会議の要約、Slack や外部の文書の要約とリンク
- （コネクタを足したら、その資料の置き場所と引き方をここに書く。スキルはこの一覧を見て資料を探す）
- `sources/slack/decisions/`、`sources/slack/qa/`、`sources/slack/digest/` Slack から抜き出した決定事項、質問と回答、月次要約
- `.kb/kb.sqlite` 上のすべてを入れた SQLite の索引。git 管理しない。件数を数える・条件で絞る・並べ替える・複数の資料を突き合わせる質問は、grep より先にこれを使う。`node three-context/tools/kb.mjs schema` で表を見て、`node three-context/tools/kb.mjs sql "SELECT ..."` で引く。全文検索は `node three-context/tools/kb.mjs search <語>...`
- `.kb/log.sqlite` Claude Code のセッションログの正本（行をそのまま持つ。追記だけ）。消さない。git 管理しない
- `.kb/events.sqlite` セッションログの検索用の索引（過去の対話、ツールの呼び出しと結果）と、そこから取り出した Slack・Drive の原文。消しても作り直せる。git 管理しない。過去のセッションで何を調べ、どう失敗し、どう解いたかは `node three-context/tools/events.mjs search <語>...` で引き、`node three-context/tools/events.mjs read <セッション ID>` で前後を読む
- `people.md` 誰が何を知っているか
- `three-context/` 知識層の仕組み（ツール、スキル、原則）。独立した git リポジトリ。仕組みを見直すときだけ `three-context/docs/design.ja.md` と `three-context/research/` を読む

## ルール

- 仕様・決定の理由・経緯・運用・過去に調べたことを聞かれたら、答える前に `/kb-ask` スキルを使う。引く順番、当たらないときの引き直し方、根拠にしてよいものは、そこにある
- 設計や仕様を変える前に `decisions/INDEX.md` を見て、関係する ADR を読む。ADR と食い違う変更をするときは、そのことをユーザーに伝える
- ADR を作るときは `/recover-adr` スキルを使う。資料にない理由や却下した案を推測で補わず「記録なし」と書く
- git 管理する層には Slack・Drive の本文をコピーせず、パーマリンクと要約で持つ。原文は `.kb/events.sqlite` にある
- 要約（Slack の決定ログ、月次要約、会議の要約）は、原文の代わりではなく索引として扱う。要約と食い違う、要約に書かれていない、要約が曖昧、のどれかのときは原文で確かめる
- セッションログにあるのは、当時そう考えたという記録で、確定した知見ではない。根拠にするときは、そこからたどった原文か、いまのコード・資料で確かめる
- 答えるときは、確定した層（decisions・reference・lessons・records）と新しい資料を、生ログや古い資料より優先する。古い資料から答えるときは、その日付を添える
- 知識層を引いて仕様・経緯・運用の質問に答えたら、`research/eval/questions.tsv` に1行足す。列は date・question・answer（要約）・sources・how・miss（見つからなかった、言い換えないと見つからなかった、など。なければ空）
- SessionStart フックが「知識層の運用で対応が要るもの」を知らせたら、ユーザーの最初の依頼に答えたあと、対応するか尋ねる
- 知識層を変えたら `node three-context/tools/kb.mjs index` と `node three-context/tools/kb.mjs check` を実行する
- three-context の中を変えるときは、このワークスペースの固有の名前（人名、顧客名、チャンネル、リポジトリ名）を書かない。変えたら `node --test three-context/tools/*.test.mjs` を実行する
