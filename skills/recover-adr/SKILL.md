---
name: recover-adr
description: 会議資料・設計の文書・議事録・Slack スレッド・Google Drive の資料から、プロダクトの決定事項を見つけて ADR の下書き（status proposed、origin recovered）を decisions/ に作る。「この議事録から ADR にして」「この Slack スレッドの決定を残して」「この設計の文書から決定を拾って」と言われたとき、または decisions/ に ADR を追加・更新するときに使う。
---

# 既存資料から ADR を復元する

ADR は各チームに書いてもらわず、既存の資料から復元する（three-context/docs/design.ja.md の「層の分け方と ADR の復元」）。Claude が下書きを作り、人が承認して accepted にする。

## 1. 資料を読む

- Slack: Slack MCP でスレッドを読む。返信まで読む
- コネクタで同期している資料: 置き場所は CLAUDE.md の「知識層」。先に `node three-context/tools/kb.mjs sync` で最新にする
- Google Drive: Drive MCP で読む
- ローカルの議事録: そのまま読む。原文を残す価値があれば `sources/YYYY-MM-DD_会議名.md` に置く

Slack・Drive・外部の文書サービスの本文は sources/ にコピーしない。URL と要約だけを `sources/YYYY-MM-DD_話題.md` に書く（形式は sources/README.md）。

## 2. 既存の ADR を読む

- `decisions/INDEX.md` を読み、同じ product・同じ領域の ADR を開く
- 加えて、直近の ADR を3〜5件読んで書き方をそろえる
- すでに同じ決定の ADR があれば、新しく作らず追記するか、置き換え（supersedes）にするかをユーザーに聞く

## 3. 決定を取り出す

- 1つの決定につき1つの ADR にする。資料に複数の決定があれば分ける
- 決定ではないもの（検討中、作業の割り当て、事実の共有）は ADR にしない。事実の共有で長く使うものは reference/ の候補としてユーザーに伝える
- 「決まったのか、まだ検討中なのか」が資料から読み取れないものは、ADR にせず候補として列挙するだけにする

## 4. 下書きを書く

`decisions/TEMPLATE.md`（なければ `three-context/templates/ADR-TEMPLATE.md`）を写して `decisions/NNNN-短い英数字の名前.md` を作る。NNNN は既存の最大番号 + 1。

- status は `proposed`、origin は `recovered`
- sources に元資料の URL（Slack はパーマリンク）を必ず入れる。版のある文書は、根拠にした時点を固定するため `"<URL> (rev 3)"` のように版の番号を添える
- date は決定した日。分からなければ資料の日付にして、本文の背景に「資料の日付」と書く
- decided_by と decision_mode は、資料から読み取れる場合だけ書く。読み取れなければ `[不明]` と `不明`
- 資料に理由や却下した案が書かれていなければ「記録なし」と書く。推測で補わない。もっともらしい理由ほど後で誤った根拠になる
- code_refs には、決定に関係するコードのパスをワークスペースのルートからの相対パスで書く。実在を確かめてから書く
- 外部要因（AWS、WAF、他サービスの仕様、法令）に依存する決定には review_by を付ける

置き換えの場合は、古い ADR の status を `superseded` にし、superseded_by に新しい id を入れる。新しい ADR の supersedes に古い id を入れる。

## 5. 検査して承認を聞く

```
node three-context/tools/kb.mjs index
node three-context/tools/kb.mjs check
```

check の error がなくなるまで直す。そのうえで、proposed の ADR ごとに、承認するかを AskUserQuestion の選択式の質問で聞く。

- 質問を出している間、ユーザーには質問の画面しか見えないことがある。各質問だけで判断できるように、id とタイトル、決定の要点、「記録なし」「不明」にした項目と、確かめるなら誰に聞けばよいか（people.md と資料の発言者から）を書く
- 選択肢は、accepted にする、proposed のまま残す（当事者に確かめてから）、rejected にする、の3つを基本にする。勧めるものがあれば先頭に置き、ラベルの末尾に「(Recommended)」を付ける
- 1回に聞けるのは4問まで。多ければ分けて続けて聞く
- 「Other」で直す点を書かれたら、直してからもう一度聞く

回答に従って status を変え、もう一度 index と check を実行する。最後に、ADR にしなかった決定候補を報告する。コミットはユーザーに言われてから行う。ルートの git は remote を持たないので、push はしない。
