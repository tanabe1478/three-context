#!/bin/bash
# 知識層の計測。ワークスペースのコピーに research/eval/questions.tsv の質問を claude -p で解かせ、
# トークン数・ターン数・費用・回答を並べる。
#
#   kb-bench.sh <作業ディレクトリ> [質問の数（既定 20。新しい順）]
#   KB_BENCH_EVENTS=1 kb-bench.sh ...   セッションログの索引を足した条件 C も解かせる（費用は 1.5 倍）
#   KB_BENCH_DRY_RUN=1 kb-bench.sh ...  コピーを作るところまでで止める（claude を呼ばない）
#
# 条件
#   A  three-context を入れる前。three-context.config.json の bench.base に書いたコミットの CLAUDE.md と tools/ を使う。
#      bench.base がなければ、ツールを置かず、いまの CLAUDE.md のまま解かせる
#   B  いまの作業ツリー。セッションログの索引は使わない
#   C  B にセッションログの索引を足したもの（KB_BENCH_EVENTS=1 のときだけ）
# git 管理しているファイルと、bench.copy のディレクトリをコピーする。コネクタのモジュールも git 管理しているものが入る。
# どの条件も .claude/ を除き（フックを動かさないため）、正解を含む research/eval/ と計測の記録もコピーしない。
# ツールは、各コピーの three-context/tools/ に置く。
# 出力は <作業ディレクトリ>/summary.md。正誤は回答と期待する答えを見比べて人か Claude が付け、
# records/YYYY-MM-知識層の計測/README.md に残し、research/eval/state.json の last_run を更新する。
# 費用の目安は 1 問 1 条件あたり約 $0.15〜0.25。
set -euo pipefail

TC=$(cd "$(dirname "$0")" && pwd -P)
ROOT="${THREE_CONTEXT_ROOT:-${CLAUDE_PROJECT_DIR:-$PWD}}"
unset THREE_CONTEXT_ROOT  # コピーの中のツールが、元のワークスペースを見ないようにする
S=${1:?作業ディレクトリを指定する}
N=${2:-20}
EXCLUDE=(-e '^\.claude/' -e '^research/eval/' -e '^records/[^/]*知識層[^/]*計測[^/]*/')
CLAUDE="${CLAUDE:-$(command -v claude || echo "$HOME/.local/bin/claude")}"
BASE=$(node -e 'const fs=require("fs");const f=process.argv[1]+"/three-context.config.json";process.stdout.write(fs.existsSync(f)?(JSON.parse(fs.readFileSync(f,"utf8")).bench?.base??""):"")' "$ROOT")

COPY=$(node -e 'const fs=require("fs");const f=process.argv[1]+"/three-context.config.json";console.log(fs.existsSync(f)?(JSON.parse(fs.readFileSync(f,"utf8")).bench?.copy??[]).join("\n"):"")' "$ROOT")

[[ -e "$S" ]] && { echo "$S がすでにある。空のディレクトリを指定する" >&2; exit 1; }
mkdir -p "$S/out"

for c in A B; do
  mkdir -p "$S/$c"
  git -C "$ROOT" ls-files -z | grep -zv "${EXCLUDE[@]}" | (cd "$ROOT" && xargs -0 -I{} rsync -R "{}" "$S/$c/")
  # git 管理外の資料（コネクタの cache など）。three-context.config.json の bench.copy に書いたディレクトリ
  while IFS= read -r d; do
    [[ -n "$d" && -d "$ROOT/$d" ]] && mkdir -p "$S/$c/$d" && rsync -a "$ROOT/$d/" "$S/$c/$d/"
  done <<< "$COPY"
done
if [[ -n "$BASE" ]]; then
  git -C "$ROOT" show "$BASE:CLAUDE.md" > "$S/A/CLAUDE.md"
  rm -rf "$S/A/tools"
  if git -C "$ROOT" cat-file -e "$BASE:tools" 2>/dev/null; then git -C "$ROOT" archive "$BASE" tools | tar -x -C "$S/A"; fi
fi
# A と B は、セッションログの索引を使わない。B には events.mjs を置かない
mkdir -p "$S/B/three-context/tools"
rsync -a --exclude events.mjs --exclude '*.test.mjs' "$TC/" "$S/B/three-context/tools/"
(cd "$S/B" && node three-context/tools/kb.mjs db)

# C には、索引（events.sqlite）だけを写す。正本（log.sqlite）は写さない。
# セッションログには質問に答えたときのやり取りが入っているので、C にはいちばん古い質問の日より前の分だけを残す。
# その日より後に知識層へ足した資料は A・B にも入っているので、C は B より不利な側に寄る
CONDS=(A B)
if [[ -n "${KB_BENCH_EVENTS:-}" && -f "$ROOT/.kb/events.sqlite" ]]; then
  CONDS=(A B C)
  rsync -a --exclude .kb "$S/B/" "$S/C/"
  cp "$TC/events.mjs" "$S/C/three-context/tools/events.mjs"
  mkdir -p "$S/C/.kb"
  sqlite3 "$ROOT/.kb/events.sqlite" ".backup '$S/C/.kb/events.sqlite'"
  cutoff=$(tail -n +2 "$ROOT/research/eval/questions.tsv" | tail -n "$N" | cut -f1 | sort | head -1)
  node "$TC/events.mjs" trim "$cutoff" --root "$S/C"
  (cd "$S/C" && node three-context/tools/kb.mjs db)
  echo "条件 C: $cutoff より前のセッションログだけを残した"
fi

# 新しい順に N 問
tail -n +2 "$ROOT/research/eval/questions.tsv" | tail -n "$N" | awk -F'\t' '{printf "q%02d\t%s\t%s\n", NR, $2, $3}' > "$S/questions.tsv"

run() {
  local c=$1 id=$2 q=$3
  (cd "$S/$c" && "$CLAUDE" -p "$q

答えは簡潔に。根拠にしたファイルのパスか URL を1つ以上示して。" \
    --output-format json --no-session-persistence --strict-mcp-config --max-budget-usd 3 \
    --allowedTools Read Grep Glob "Bash(node *)" "Bash(grep *)" "Bash(rg *)" "Bash(find *)" "Bash(ls *)" "Bash(cat *)" "Bash(head *)" "Bash(tail *)" "Bash(wc *)" "Bash(sed *)" "Bash(awk *)" "Bash(sort *)" "Bash(uniq *)" "Bash(jq *)" "Bash(python3 *)" \
    --disallowedTools Write Edit NotebookEdit WebFetch WebSearch Agent \
    > "$S/out/$c-$id.json" 2> "$S/out/$c-$id.err") || true
  echo "$c-$id"
}
export -f run
export S CLAUDE
[[ -n "${KB_BENCH_DRY_RUN:-}" ]] && { echo "コピーを作った: ${S}（${CONDS[*]}）"; exit 0; }
while IFS=$'\t' read -r id q _; do
  for c in "${CONDS[@]}"; do printf '%s\t%s\t%s\0' "$c" "$id" "$q"; done
done < "$S/questions.tsv" | xargs -0 -P 4 -I{} bash -c 'IFS=$'"'"'\t'"'"' read -r c id q <<< "$1"; run "$c" "$id" "$q"' _ {}

node - "$S" "${CONDS[@]}" <<'EOF'
const fs = require('fs');
const [S, ...CONDS] = process.argv.slice(2);
const qs = fs.readFileSync(`${S}/questions.tsv`, 'utf8').trim().split('\n').map((l) => l.split('\t'));
const load = (c, id) => { try { return JSON.parse(fs.readFileSync(`${S}/out/${c}-${id}.json`, 'utf8')); } catch { return null; } };
const tok = (r) => r ? r.usage.input_tokens + r.usage.cache_creation_input_tokens + r.usage.cache_read_input_tokens + r.usage.output_tokens : 0;
const sum = Object.fromEntries(CONDS.map((c) => [c, { k: 0, t: 0, c: 0 }]));
const rows = [];
const answers = [];
for (const [id, q, expected] of qs) {
  const cells = [id];
  for (const c of CONDS) {
    const r = load(c, id);
    cells.push(r ? `${Math.round(tok(r) / 1000)}k` : '失敗', r?.num_turns ?? '', r ? `$${r.total_cost_usd.toFixed(2)}` : '');
    if (r) { sum[c].k += tok(r); sum[c].t += r.num_turns; sum[c].c += r.total_cost_usd; }
  }
  rows.push(`| ${cells.join(' | ')} |`);
  const one = (c) => (load(c, id)?.result ?? '（結果なし）').replace(/\s+/g, ' ').slice(0, 400);
  answers.push(`### ${id} ${q}\n\n- 期待する答え: ${expected}\n${CONDS.map((c) => `- ${c}: ${one(c)}`).join('\n')}\n- 正誤: ${CONDS.map((c) => `${c} 未判定`).join('、')}\n`);
}
const total = (c) => [`${Math.round(sum[c].k / 1000)}k`, sum[c].t, `$${sum[c].c.toFixed(2)}`];
const md = [
  `| 質問 | ${CONDS.map((c) => `${c} トークン | ${c} ターン | ${c} 費用`).join(' | ')} |`,
  `|---|${CONDS.map(() => '---|---|---|').join('')}`,
  ...rows,
  `| 合計 | ${CONDS.flatMap(total).join(' | ')} |`,
  '',
  '## 回答',
  '',
  ...answers,
].join('\n');
fs.writeFileSync(`${S}/summary.md`, md);
console.log(md.split('\n## 回答')[0]);
console.log(`\n回答と正誤欄: ${S}/summary.md`);
EOF
