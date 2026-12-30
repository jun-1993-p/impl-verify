// 작업 폴더의 표식, 무거운 산출물 지우기, 남은 작업 폴더 정리. all.mjs가 부릅니다.
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

// start가 만든 작업 폴더라는 표식. start가 중간에 멈춰도 같은 폴더로 다시 시작할 수 있음
const MARK = "spec-atlas-run.json";
const json = (f) => {
  try {
    return JSON.parse(readFileSync(f, "utf8"));
  } catch {
    return null;
  }
};
export const readMark = (work) => json(path.join(work, MARK));
export const writeMark = (work, target, complete) =>
  writeFileSync(path.join(work, MARK), `${JSON.stringify({ target, complete }, null, 1)}\n`);

export function size(p) {
  let s;
  try {
    s = lstatSync(p);
  } catch {
    return 0;
  }
  if (!s.isDirectory()) return s.size;
  return readdirSync(p).reduce((n, x) => n + size(path.join(p, x)), 0);
}
export const human = (n) =>
  n >= 2 ** 30
    ? `${(n / 2 ** 30).toFixed(1)}GB`
    : n >= 2 ** 20
      ? `${Math.round(n / 2 ** 20)}MB`
      : `${Math.ceil(n / 1024)}KB`;

// 받은 복사본에 설치하거나 빌드해 생긴 node_modules와 target만 지움. git이 관리하는 파일이 있으면 두고, 링크는 따라가지 않음
export function removeHeavy(root) {
  const gone = [];
  const tracked = (rel) => {
    try {
      const opts = { encoding: "utf8", maxBuffer: 1 << 27, stdio: ["ignore", "pipe", "ignore"] };
      return execFileSync("git", ["-C", root, "ls-files", "--", rel], opts) !== "";
    } catch {
      return true; // 확인할 수 없으면 지우지 않음
    }
  };
  const walk = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (!e.isDirectory() || e.name === ".git") continue;
      const p = path.join(dir, e.name),
        rel = path.relative(root, p).replace(/\\/g, "/");
      if ((e.name === "node_modules" || e.name === "target") && !tracked(rel)) {
        const n = size(p);
        rmSync(p, { recursive: true, force: true });
        gone.push({ rel, n });
      } else walk(p);
    }
  };
  walk(root);
  return gone;
}

// 이 스킬이 만든 작업 폴더인지: 표식이 있거나, 표식 이전 판의 state.json과 색인이 함께 있음
function kind(dir) {
  const mark = readMark(dir);
  if (mark) return mark.complete ? "start 끝남" : "start가 끝까지 되지 않음";
  const s = json(path.join(dir, "state.json"));
  return s?.root && Array.isArray(s.ids) && existsSync(path.join(dir, "flow.db")) ? "start 끝남" : null;
}
export function workDirs(from) {
  if (!existsSync(from)) return [];
  const list = kind(from)
    ? [from]
    : readdirSync(from, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => path.join(from, e.name));
  return list.map((dir) => ({ dir, state: kind(dir) })).filter((x) => x.state);
}
