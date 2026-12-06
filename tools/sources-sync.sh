#!/bin/zsh
# コネクタ（three-context.config.json の connectors）の同期コマンドを順に実行し、索引を作り直す。
# SessionStart フック（kb-hook.sh）から1日1回呼ぶ。手動でも実行できる。
# トークンをパスワード管理ツールから読むコネクタは、ロックされていると失敗する。失敗しても、ほかのコネクタと索引は続ける。
set -u

# ワークスペース（知識層のあるディレクトリ）とツールの置き場所は別。ツールはワークスペースの外にあってもよい
TC="${0:A:h}"
ROOT="${THREE_CONTEXT_ROOT:-${CLAUDE_PROJECT_DIR:-$PWD}}"
export THREE_CONTEXT_ROOT="$ROOT"
cd "$ROOT" || exit 1
mkdir -p .kb/logs
log=".kb/logs/sync-$(date +%Y%m%d-%H%M%S).log"

rc=0
node "$TC/kb.mjs" sync >"$log" 2>&1 || rc=$?
echo "== 終了 $(date '+%F %T') exit=$rc" >>"$log"
echo "exit=$rc log=$log"
exit $rc
