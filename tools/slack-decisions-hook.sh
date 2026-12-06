#!/bin/zsh
# SessionStart フックから呼ぶ。次の2つを行い、すぐ戻る。
#   1. 未処理の日があれば、日次抽出（slack-decisions-daily.sh）をバックグラウンドで起動する
#   2. 確認が済んでいない決定ログ・質問と回答があれば、対話中の Claude に additionalContext で知らせる
# launchd から起動すると macOS のプライバシー保護で ~/Documents を読めなかったため、
# ターミナルの権限で動く Claude Code の起動時に相乗りする。
#
# 抽出を起動しない条件:
#   - 昨日まで処理済み（state.json の last_processed_date が昨日以降）
#   - 今日すでに起動を試みた（失敗しても1日1回まで。logs/.last_attempt）
#   - 前回の実行がまだ動いている（logs/.lock。6時間を超えたものは残骸とみなして消す）
# 環境変数（テスト用）: SLACK_HOOK_TODAY=YYYY-MM-DD で今日を差し替え、SLACK_HOOK_DRY_RUN=1 で抽出を起動しない

set -u
# ワークスペース（知識層のあるディレクトリ）とツールの置き場所は別。ツールはワークスペースの外にあってもよい
TC="${0:A:h}"
ROOT="${THREE_CONTEXT_ROOT:-${CLAUDE_PROJECT_DIR:-$PWD}}"
export THREE_CONTEXT_ROOT="$ROOT"
cd "$ROOT" || exit 0
LOGS=sources/slack/logs
mkdir -p "$LOGS"

today="${SLACK_HOOK_TODAY:-$(date +%Y-%m-%d)}"
yesterday=$(date -j -v-1d -f %Y-%m-%d "$today" +%Y-%m-%d)
last=$(sed -n 's/.*"last_processed_date": *"\([0-9-]*\)".*/\1/p' sources/slack/state.json 2>/dev/null)

should_start() {
  [[ -n "$last" && ! "$last" < "$yesterday" ]] && return 1
  [[ "$(cat "$LOGS/.last_attempt" 2>/dev/null)" == "$today" ]] && return 1
  if [[ -d "$LOGS/.lock" ]]; then
    [[ -n "$(find "$LOGS/.lock" -maxdepth 0 -mmin +360)" ]] || return 1
    rmdir "$LOGS/.lock"
  fi
  return 0
}

started=""
if should_start; then
  if [[ -n "${SLACK_HOOK_DRY_RUN:-}" ]]; then
    started="dry-run"
  else
    echo "$today" > "$LOGS/.last_attempt"
    if mkdir "$LOGS/.lock"; then
      nohup zsh -c '"$1"/slack-decisions-daily.sh; rmdir sources/slack/logs/.lock' _ "$TC" >/dev/null 2>&1 &!
      started="yes"
    fi
  fi
fi

# 「- 確認: 未」の項目を日ごとに数える
pending=()
for f in sources/slack/decisions/*.md(N) sources/slack/qa/*.md(N); do
  n=$(grep -c '^- 確認: 未' "$f")
  kind="決定"; [[ "$f" == */qa/* ]] && kind="質問と回答"
  (( n > 0 )) && pending+=("${f:t:r} の${kind}（${n}件）")
done

msg=""
[[ -n "$started" ]] && msg="Slack の決定事項の抽出をバックグラウンドで開始しました（${last} の翌日から ${yesterday} まで）。"
ctx=""
if (( ${#pending} > 0 )); then
  ctx="Slack の決定ログ・質問と回答に、まだ確認していない項目があります: ${(j:、:)pending}。ユーザーの最初の依頼に答えたあと、/review-slack-decisions で確認するか尋ねる。"
  msg+="未確認の Slack ログ: ${(j:、:)pending}"
fi

[[ -z "$msg" ]] && exit 0
jq -n --arg msg "$msg" --arg ctx "$ctx" '
  {systemMessage: $msg}
  + (if $ctx == "" then {} else {hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: $ctx}} end)'
exit 0
