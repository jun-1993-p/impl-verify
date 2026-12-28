#!/usr/bin/env node
// 작업 ID별로 대상 코드에서 언급된 파일을 셉니다.
// 사용법: node inventory.mjs <대상 폴더> <ID 목록, 쉼표 구분> [--out 파일.json]
// 예: node inventory.mjs ./repo "D01,D02,R05,K04"
//
// ID는 앞뒤가 영문·숫자가 아닐 때만 한 번으로 셉니다. "D01"은 "D010"이나 "XD01"에 맞지 않습니다.
// 제외: .git, node_modules, dist, 그리고 1 MB가 넘는 파일.

import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

const SKIP_DIRS = new Set([".git", "node_modules", "dist", ".claude"]);
const MAX_BYTES = 1024 * 1024;

const args = process.argv.slice(2);
const outIndex = args.indexOf("--out");
const outFile = outIndex === -1 ? null : args[outIndex + 1];
const positional = args.filter((_, i) => i !== outIndex && i !== outIndex + 1);
const [root, idList] = positional;

if (!root || !idList) {
  process.stderr.write("사용법: node inventory.mjs <대상 폴더> <ID 목록, 쉼표 구분> [--out 파일.json]\n");
  process.exit(2);
}

const ids = idList
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

function* walk(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full);
    else if (entry.isFile()) yield full;
  }
}

const result = Object.fromEntries(ids.map((id) => [id, { files: [], count: 0 }]));
const patterns = Object.fromEntries(
  ids.map((id) => [id, new RegExp(`(?<![A-Za-z0-9])${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![0-9])`, "g")]),
);

for (const file of walk(root)) {
  if (statSync(file).size > MAX_BYTES) continue;
  let text;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    continue;
  }
  const rel = path.relative(root, file).split(path.sep).join("/");
  for (const id of ids) {
    const matches = text.match(patterns[id]);
    if (matches) {
      result[id].files.push(rel);
      result[id].count += matches.length;
    }
  }
}

for (const id of ids) result[id].files.sort();

const json = `${JSON.stringify({ root: path.resolve(root), ids: result }, null, 2)}\n`;
if (outFile) writeFileSync(outFile, json);
else process.stdout.write(json);
