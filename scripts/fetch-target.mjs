#!/usr/bin/env node
// 대상 코드와 명세 위키를 읽기 전용으로 준비합니다.
// 사용법: node fetch-target.mjs <로컬 경로 | GitHub 주소> <작업 폴더>
// 출력: JSON { root, kind, commit, wiki }
// - 로컬 경로면 그 자리를 그대로 씁니다. 아무것도 쓰지 않습니다.
// - GitHub 주소면 작업 폴더에 얕은 클론(--depth 1)을 받습니다. 푸시나 쓰기는 하지 않습니다.
// - GitHub 저장소면 같은 주소의 위키(<저장소>.wiki.git)도 시도합니다. 위키가 없으면 wiki는 null입니다.
//   명세가 위키에 있는 경우가 많아서(README의 "위키" 링크) 자동으로 받습니다.

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";

const [, , source, workDir] = process.argv;
if (!source || !workDir) {
  process.stderr.write("사용법: node fetch-target.mjs <로컬 경로 | GitHub 주소> <작업 폴더>\n");
  process.exit(2);
}

const isRemote = /^(https:\/\/|git@)/.test(source);

function git(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

// 이미 받아 둔 복사본이면 원격의 최신 커밋으로 맞춤. 여기서 받은 클론에만 씀
function latest(dir) {
  git(["fetch", "--quiet", "--depth", "1", "origin", "HEAD"], dir);
  git(["checkout", "--quiet", "--detach", "FETCH_HEAD"], dir);
}

let root;
let kind;
let wiki = null;
if (isRemote) {
  kind = "remote-clone";
  mkdirSync(workDir, { recursive: true });
  const base = source.replace(/\/+$/, "").replace(/\.git$/, "");
  const name = path.basename(base) || "target";
  root = path.resolve(workDir, name);
  if (!existsSync(root)) {
    git(["clone", "--quiet", "--depth", "1", `${base}.git`, root]);
  } else latest(root);

  // 위키 시도: 실패해도 대상 클론은 유지합니다.
  const wikiDir = path.resolve(workDir, `${name}.wiki`);
  try {
    if (existsSync(wikiDir)) latest(wikiDir);
    else git(["clone", "--quiet", "--depth", "1", `${base}.wiki.git`, wikiDir]);
    wiki = wikiDir;
  } catch {
    wiki = null;
    process.stderr.write(`위키를 받지 못했습니다(없거나 접근 불가): ${base}.wiki.git\n`);
  }
} else {
  kind = "local";
  root = path.resolve(source);
  if (!existsSync(root) || !statSync(root).isDirectory()) {
    process.stderr.write(`경로가 폴더가 아닙니다: ${root}\n`);
    process.exit(1);
  }
}

let commit = null;
try {
  commit = git(["rev-parse", "HEAD"], root);
} catch {
  // git 저장소가 아니면 커밋 정보는 없습니다.
}

process.stdout.write(`${JSON.stringify({ root, kind, commit, wiki }, null, 2)}\n`);
