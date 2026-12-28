#!/usr/bin/env node
// 판정 파일의 근거가 실제로 있는지 기계로 확인합니다.
// 사용법: node check-verdicts.mjs <대상 폴더> <판정 JSON>
//
// 판정 JSON 형식:
// [
//   { "id": "D01", "verdict": "일치",
//     "evidence": ["src/start/decide-route.ts:12"],
//     "scenarios": { "covered": 3, "total": 3 } },
//   { "id": "D05", "verdict": "확인 불가", "evidence": [], "note": "시험 이름으로 찾지 못함" }
// ]
//
// 검사:
// 1) verdict는 "일치", "차이", "미구현", "확인 불가" 중 하나여야 합니다.
// 2) "일치"와 "차이"는 근거(path:line)가 하나 이상 있어야 합니다.
// 3) 근거 경로는 대상 폴더 안에 있어야 하고, 줄 번호는 파일 줄 수 안이어야 합니다.
// 4) "미구현"은 note가 있어야 합니다.
// 5) "일치"는 scenarios {covered, total}이 있어야 하고, covered가 total과 같고 0보다 커야 합니다.
//    명세 시험 시나리오를 전부 시험 이름과 맞춘 경우에만 일치입니다. 하나라도 빠지면 "확인 불가"로 내리고 note에 빠진 시나리오를 적습니다.
// 문제가 하나라도 있으면 종료 코드 1을 씁니다.

import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const VERDICTS = new Set(["일치", "차이", "미구현", "확인 불가"]);
const [, , root, verdictFile] = process.argv;

if (!root || !verdictFile) {
  process.stderr.write("사용법: node check-verdicts.mjs <대상 폴더> <판정 JSON>\n");
  process.exit(2);
}

const absRoot = path.resolve(root);
const items = JSON.parse(readFileSync(verdictFile, "utf8"));
const problems = [];

function lineCount(file) {
  return readFileSync(file, "utf8").split("\n").length;
}

for (const item of items) {
  const where = item.id ?? "(id 없음)";
  if (!VERDICTS.has(item.verdict)) {
    problems.push(`${where}: 알 수 없는 판정 "${item.verdict}"`);
    continue;
  }
  const evidence = Array.isArray(item.evidence) ? item.evidence : [];
  if ((item.verdict === "일치" || item.verdict === "차이") && evidence.length === 0) {
    problems.push(`${where}: "${item.verdict}"인데 근거가 없음`);
  }
  if (item.verdict === "미구현" && !item.note) {
    problems.push(`${where}: "미구현"은 note가 필요함`);
  }
  if (item.verdict === "일치") {
    const sc = item.scenarios;
    if (!sc || typeof sc.covered !== "number" || typeof sc.total !== "number") {
      problems.push(`${where}: "일치"에는 scenarios {covered, total}이 필요함`);
    } else if (sc.total === 0 || sc.covered !== sc.total) {
      problems.push(
        `${where}: 시나리오 커버 부족 ${sc.covered}/${sc.total}. 전부 커버해야 일치임 (부족하면 확인 불가)`,
      );
    }
  }
  for (const ref of evidence) {
    const m = /^(.+?):(\d+)$/.exec(ref);
    if (!m) {
      problems.push(`${where}: 근거 형식 오류 "${ref}" (path:line 이어야 함)`);
      continue;
    }
    const [, rel, lineText] = m;
    const file = path.resolve(absRoot, rel);
    if (!file.startsWith(absRoot + path.sep)) {
      problems.push(`${where}: 대상 폴더 밖의 근거 "${ref}"`);
      continue;
    }
    if (!existsSync(file) || !statSync(file).isFile()) {
      problems.push(`${where}: 없는 파일 "${ref}"`);
      continue;
    }
    const total = lineCount(file);
    if (Number(lineText) < 1 || Number(lineText) > total) {
      problems.push(`${where}: 줄 번호 범위 밖 "${ref}" (파일은 ${total}줄)`);
    }
  }
}

if (problems.length === 0) {
  process.stdout.write(`판정 ${items.length}건: 근거 검사 통과\n`);
} else {
  process.stdout.write(`판정 ${items.length}건 중 문제 ${problems.length}건:\n`);
  for (const p of problems) process.stdout.write(`- ${p}\n`);
  process.exitCode = 1;
}
