// ワークスペースのルートと設定（three-context.config.json）を決める。全ツールが使う。
//
// ルートは次の順で決める: --root <dir>、環境変数 THREE_CONTEXT_ROOT、
// 作業ディレクトリから上にたどって最初に three-context.config.json がある場所、作業ディレクトリ。
// ツール自身の置き場所は使わない（ツールはワークスペースの外に置かれることがある）。

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const CONFIG_FILE = 'three-context.config.json';

export function findRoot(argv = process.argv.slice(2), env = process.env, cwd = process.cwd()) {
  const i = argv.indexOf('--root');
  if (i >= 0 && argv[i + 1]) return path.resolve(argv[i + 1]);
  if (env.THREE_CONTEXT_ROOT) return path.resolve(env.THREE_CONTEXT_ROOT);
  for (let dir = path.resolve(cwd); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, CONFIG_FILE))) return dir;
    if (dir === path.dirname(dir)) break;
  }
  return path.resolve(cwd);
}

export function loadConfig(root) {
  const file = path.join(root, CONFIG_FILE);
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${file} を読めない: ${e.message}`);
  }
}

// 設定の必須項目が欠けていたら、何を書けばよいかを添えて例外にする
export function need(section, obj, keys) {
  const missing = keys.filter((k) => obj?.[k] === undefined || obj?.[k] === '' || (Array.isArray(obj?.[k]) && obj[k].length === 0));
  if (missing.length) throw new Error(`${CONFIG_FILE} の ${section} に ${missing.join('、')} がない。templates/three-context.config.example.json を参照`);
  return obj;
}

// 設定に書かれた実行ファイルのパス。先頭の ~ をホームディレクトリにする
export const expandHome = (p) => (typeof p === 'string' && p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p);

// 利用者に示すコマンド。ワークスペースの中にあるツールは相対パス、外にあるツールは絶対パスで書く
export function toolCommand(root, file) {
  const rel = path.relative(root, file);
  return `node ${rel.startsWith('..') || path.isAbsolute(rel) ? file : rel}`;
}
