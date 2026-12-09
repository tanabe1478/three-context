#!/bin/zsh
# Slack の決定事項の日次抽出。SessionStart フック（slack-decisions-hook.sh）から呼ぶ。手動でも実行できる。
#   slack-decisions-daily.sh            前回の続きから昨日までを処理する
#   slack-decisions-daily.sh 2026-10-26 その日だけを処理する
set -eu

# ワークスペース（知識層のあるディレクトリ）とツールの置き場所は別。ツールはワークスペースの外にあってもよい
TC="${0:A:h}"
ROOT="${THREE_CONTEXT_ROOT:-${CLAUDE_PROJECT_DIR:-$PWD}}"
export THREE_CONTEXT_ROOT="$ROOT"
cd "$ROOT"
mkdir -p sources/slack/logs
log="sources/slack/logs/$(date +%Y%m%d-%H%M%S).log"

# セッションログに残る検索結果が Slack の原文の置き場になる。--no-session-persistence を付けない
# PATH に依存しないよう、claude を絶対パスで呼ぶ
CLAUDE="${CLAUDE:-$(command -v claude || echo "$HOME/.local/bin/claude")}"

# 今日を渡されたときは、終わっていない日なので state を進めない。スキルが進めても元に戻す
state=sources/slack/state.json
keep=""
[[ "${1:-}" == "$(TZ=Asia/Tokyo date +%Y-%m-%d)" && -f "$state" ]] && keep="$(<"$state")"

rc=0
"$CLAUDE" -p "/slack-decisions ${1:-}" \
  --allowedTools "mcp__claude_ai_Slack__slack_search_public mcp__claude_ai_Slack__slack_search_public_and_private mcp__claude_ai_Slack__slack_read_thread mcp__claude_ai_Slack__slack_get_reactions Read Write Edit Glob Grep" \
  --max-turns 150 \
  >"$log" 2>&1 || rc=$?
[[ -n "$keep" ]] && print -r -- "$keep" >"$state"
echo "exit=$rc log=$log"
exit $rc
