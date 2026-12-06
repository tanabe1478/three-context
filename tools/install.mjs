#!/usr/bin/env node
// three-context をワークスペースに導入する。何度実行してもよい。
//
//   node three-context/tools/install.mjs [--root <ワークスペース>] [--hooks kb,slack-decisions] [--dry-run]
//
// 行うこと
//   1. .claude/skills/<名前> を、three-context/skills/<名前> へのシンボリックリンクにする
//   2. .claude/settings.json の SessionStart フックに、選んだフックを足す（既定は kb だけ）
//   3. three-context.config.json、decisions/TEMPLATE.md がなければ、見本から作る
// 行わないこと: CLAUDE.md と .gitignore の編集。templates/ の見本を手で写す。
// 同じ名前のスキルやファイルがすでにあれば、上書きせずに知らせる。

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const DRY = args.includes('--dry-run');
const ROOT = path.resolve(opt('--root') ?? process.cwd());
const TC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const HOOKS = { kb: 'kb-hook.sh', 'slack-decisions': 'slack-decisions-hook.sh' };
const hooks = (opt('--hooks') ?? 'kb').split(',').map((s) => s.trim()).filter(Boolean);
const unknown = hooks.filter((h) => !HOOKS[h]);
if (unknown.length) {
  console.error(`知らないフック: ${unknown.join(', ')}（選べるのは ${Object.keys(HOOKS).join(', ')}）`);
  process.exit(2);
}

const inside = !path.relative(ROOT, TC).startsWith('..');
const say = (s) => console.log(`${DRY ? '[dry-run] ' : ''}${s}`);

// 1. スキル
const skillsDir = path.join(ROOT, '.claude', 'skills');
if (!DRY) fs.mkdirSync(skillsDir, { recursive: true });
for (const name of fs.readdirSync(path.join(TC, 'skills')).sort()) {
  const target = path.join(TC, 'skills', name);
  if (!fs.existsSync(path.join(target, 'SKILL.md'))) continue;
  const link = path.join(skillsDir, name);
  const want = inside ? path.relative(skillsDir, target) : target;
  const st = fs.lstatSync(link, { throwIfNoEntry: false });
  if (st?.isSymbolicLink() && fs.readlinkSync(link) === want) continue;
  if (st) {
    say(`スキル ${name}: すでに別のものがあるので触らない（${path.relative(ROOT, link)}）`);
    continue;
  }
  if (!DRY) fs.symlinkSync(want, link);
  say(`スキル ${name}: リンクを作った`);
}

// 2. フック
const settingsPath = path.join(ROOT, '.claude', 'settings.json');
const settings = fs.existsSync(settingsPath) ? JSON.parse(fs.readFileSync(settingsPath, 'utf8')) : {};
settings.hooks ??= {};
settings.hooks.SessionStart ??= [];
let group = settings.hooks.SessionStart.find((g) => g.matcher === 'startup|resume');
if (!group) {
  group = { matcher: 'startup|resume', hooks: [] };
  settings.hooks.SessionStart.push(group);
}
const all = settings.hooks.SessionStart.flatMap((g) => g.hooks ?? []);
let changed = false;
for (const h of hooks) {
  const command = inside ? `"$CLAUDE_PROJECT_DIR"/${path.relative(ROOT, path.join(TC, 'tools', HOOKS[h]))}` : path.join(TC, 'tools', HOOKS[h]);
  if (all.some((x) => x.command?.endsWith(`/${HOOKS[h]}`) || x.command?.endsWith(`/${HOOKS[h]}"`))) continue;
  group.hooks.push({ type: 'command', command, timeout: 10 });
  changed = true;
  say(`フック ${h}: .claude/settings.json に足した`);
}
if (changed && !DRY) {
  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  fs.writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
}

// 3. 見本
for (const [from, to] of [
  ['three-context.config.minimal.json', 'three-context.config.json'],
  ['ADR-TEMPLATE.md', path.join('decisions', 'TEMPLATE.md')],
]) {
  const dst = path.join(ROOT, to);
  if (fs.existsSync(dst)) continue;
  if (!DRY) {
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(path.join(TC, 'templates', from), dst);
  }
  say(`${to}: 見本から作った。中身を書き換える`);
}

console.log(`\n残りは手で行う: ${path.relative(ROOT, path.join(TC, 'templates', 'CLAUDE-snippet.md')) || 'templates/CLAUDE-snippet.md'} を CLAUDE.md に、gitignore-snippet を .gitignore に写す`);
