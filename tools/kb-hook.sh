#!/bin/zsh
# SessionStart フックから呼ぶ。次の3つを行い、すぐ戻る。
#   1. コネクタの同期（sources-sync.sh）を、1日1回バックグラウンドで起動する
#   2. セッションログの取り込み（events.mjs sync）を、バックグラウンドで起動する。前回の検査から 7 日を超えていたら、検査と写しも行う
#   3. 量が増えたときの運用で対応が要るもの（kb.mjs ops）を、対話中の Claude に additionalContext で知らせる
# Slack の抽出は slack-decisions-hook.sh が別に行う。
#
# 同期を起動しない条件:
#   - 今日すでに起動を試みた（失敗しても1日1回まで。.kb/logs/.last_attempt）
#   - 前回の同期がまだ動いている（.kb/logs/.lock。2時間を超えたものは残骸とみなして消す）
# 環境変数（テスト用）: KB_HOOK_TODAY=YYYY-MM-DD で今日を差し替え、KB_HOOK_DRY_RUN=1 で同期を起動しない

set -u
# ワークスペース（知識層のあるディレクトリ）とツールの置き場所は別。ツールはワークスペースの外にあってもよい
TC="${0:A:h}"
ROOT="${THREE_CONTEXT_ROOT:-${CLAUDE_PROJECT_DIR:-$PWD}}"
export THREE_CONTEXT_ROOT="$ROOT"
cd "$ROOT" || exit 0
LOGS=.kb/logs
mkdir -p "$LOGS"
today="${KB_HOOK_TODAY:-$(date +%Y-%m-%d)}"

should_start() {
  [[ "$(cat "$LOGS/.last_attempt" 2>/dev/null)" == "$today" ]] && return 1
  if [[ -d "$LOGS/.lock" ]]; then
    [[ -n "$(find "$LOGS/.lock" -maxdepth 0 -mmin +120)" ]] || return 1
    rmdir "$LOGS/.lock"
  fi
  return 0
}

started=""
if should_start; then
  if [[ -n "${KB_HOOK_DRY_RUN:-}" ]]; then
    started="dry-run"
  else
    echo "$today" > "$LOGS/.last_attempt"
    if mkdir "$LOGS/.lock"; then
      nohup zsh -c '"$1"/sources-sync.sh; rmdir .kb/logs/.lock' _ "$TC" >/dev/null 2>&1 &!
      started="yes"
    fi
  fi
fi

# セッションログを .kb/log.sqlite に入れ、索引に足す。増えた分だけなので、起動のたびに行う
if [[ -z "${KB_HOOK_DRY_RUN:-}" && -f "$TC/events.mjs" ]]; then
  nohup node "$TC/events.mjs" sync --quiet --auto-verify >/dev/null 2>>"$LOGS/events.log" &!
fi

findings=("${(@f)$(node "$TC/kb.mjs" ops --today "$today" 2>/dev/null)}")
findings=(${findings:#})

msg=""
[[ -n "$started" ]] && msg="資料の同期をバックグラウンドで開始しました。"
ctx=""
if (( ${#findings} > 0 )); then
  ctx="知識層の運用で対応が要るものがあります: ${(j:／:)findings}。ユーザーの最初の依頼に答えたあと、対応するか尋ねる。"
  msg+="知識層の運用で対応が要るもの: ${#findings}件"
fi

[[ -z "$msg" ]] && exit 0
jq -n --arg msg "$msg" --arg ctx "$ctx" '
  {systemMessage: $msg}
  + (if $ctx == "" then {} else {hookSpecificOutput: {hookEventName: "SessionStart", additionalContext: $ctx}} end)'
exit 0
