---
name: slack-digest
description: Slack の決定ログ（sources/slack/decisions/）と質問と回答のログ（sources/slack/qa/）の1か月分を、sources/slack/digest/YYYY-MM.md の月次要約にまとめる。終わった月の要約がないと kb.mjs ops と SessionStart フックが知らせる。「月次要約を作って」「先月の Slack をまとめて」と言われたとき、または引数に月（YYYY-MM）を渡されたときに使う。
---

# Slack ログの月次要約を作る

方針は three-context/docs/design.ja.md の「量が増えたときの運用」。日ごとのログは消さずに残し、月次要約から日ごとのファイルへたどれるようにする。後から読む人と Claude は、まず月次要約を読み、詳しく知りたい項目だけ日ごとのファイルを開く。

## 1. 対象を集める

- 引数の月（YYYY-MM）が対象。引数がなければ、`node three-context/tools/kb.mjs ops` が「月次要約がない」と出した月のうち最も古いもの
- その月が終わっていなければ作らない（途中で作ると、残りの日が抜ける）
- 項目は索引から引く。`node three-context/tools/kb.mjs sql "SELECT date, kind, no, title, misextracted, confirmed, state, mapping, fields FROM slack_items WHERE date LIKE 'YYYY-MM-%' ORDER BY date, kind, no"`。`fields` は全項目の JSON で、昇格・決めた人・回答した人などが入っている
- 「確認: 未」の項目が残っていれば、先に `/review-slack-decisions` で確かめるようユーザーに勧める。そのまま作るなら、要約の中で未確認と分かるようにする

## 2. まとめる

- 誤抽出（`misextracted = 1`）は数だけ書き、一覧に入れない
- 決定事項は、確定と暫定に分け、領域ごとにまとめる。1項目1行で、決定の要約、決めた人、昇格先（ADR・records・設計の文書への追記依頼・不要・未）、日ごとのファイルへのリンク（`../decisions/YYYY-MM-DD.md` の何番か）を書く
- 質問と回答は、領域ごとに1項目1行で、質問の要約と答えの要点、日ごとのファイルへのリンクを書く。同じ話題の質問が何度も出ていれば、まとめて「よく出る質問」に挙げ、reference/ に書く候補としてユーザーに伝える
- 「残っているもの」に、暫定のままの決定、昇格が「未」の決定、未確認の項目を挙げる。次の月以降に追うためのもの
- 要約は日ごとのログに書いてあることだけから作る。Slack を読み直して足さない。足すべきことに気づいたら、日ごとのログを直す（`/review-slack-decisions` の手順）

## 3. 書く

`sources/slack/digest/YYYY-MM.md` に書く。

```markdown
---
month: YYYY-MM
days: [YYYY-MM-DD, ...]        # 決定ログか質問と回答のログがある日
decisions: 〈件数〉              # 誤抽出を除く
qa: 〈件数〉
misextracted: 〈件数〉
---

# YYYY-MM の Slack ログの要約

## 決定事項（確定）

### 〈領域〉

- 〈決定の要約〉。〈決めた人〉。昇格: 〈先〉（[MM-DD の N](../decisions/YYYY-MM-DD.md)）

## 決定事項（暫定）

## 質問と回答

### 〈領域〉

- 〈質問の要約〉→ 〈答えの要点〉（[MM-DD の N](../qa/YYYY-MM-DD.md)）

## よく出る質問

## 残っているもの
```

## 4. 終わったら

- `node three-context/tools/kb.mjs index` と `node three-context/tools/kb.mjs check` を実行し、その月の ops の指摘が消えたことを確かめる
- ユーザーに、件数、残っているもの、reference/ に書く候補を報告する
- コミットはユーザーに言われてから行う。ルートの git は remote を持たないので、push はしない
