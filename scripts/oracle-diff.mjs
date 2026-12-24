#!/usr/bin/env node
// 기대 def→use 쌍과 분석기 출력을 비교합니다.
// 사용법: node oracle-diff.mjs <기대 JSON> <실제 JSON>
//
// 형식: 배열의 각 원소는 { "def": "이름@줄", "use": "이름@줄" }입니다.
// 기대 JSON의 각 원소에는 "why"(이 쌍이 성립하는 이유, 소스 줄을 근거로)가 필요합니다.
// 비교는 쌍 단위 집합으로 합니다. 순서와 중복은 무시합니다.
//
// 출력: { pass, missing: [...], extra: [...] }
//   missing: 기대했지만 분석기가 내지 않은 쌍 (놓친 흐름)
//   extra:   분석기가 냈지만 기대에 없는 쌍 (과잉 흐름 또는 기대 누락)
// 종료 코드: 통과 0, 불일치 1, 입력 오류 2

import { readFileSync } from "node:fs";

const POINT = /^[A-Za-z_$][\w$]*@\d+$/;

export function normalizePairs(list, label) {
  if (!Array.isArray(list)) throw new Error(`${label}: 배열이어야 합니다`);
  const keys = new Set();
  for (const [i, pair] of list.entries()) {
    if (!pair || typeof pair !== "object") throw new Error(`${label}[${i}]: 객체가 아닙니다`);
    for (const side of ["def", "use"]) {
      if (typeof pair[side] !== "string" || !POINT.test(pair[side])) {
        throw new Error(`${label}[${i}].${side}: "이름@줄" 형식이어야 합니다 (받은 값: ${JSON.stringify(pair[side])})`);
      }
    }
    keys.add(`${pair.def} -> ${pair.use}`);
  }
  return keys;
}

export function compare(expected, actual) {
  const want = normalizePairs(expected, "expected");
  const got = normalizePairs(actual, "actual");
  const missing = [...want].filter((k) => !got.has(k)).sort();
  const extra = [...got].filter((k) => !want.has(k)).sort();
  return { pass: missing.length === 0 && extra.length === 0, missing, extra };
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, "/").split("/").pop());
if (isMain) {
  const [expFile, actFile] = process.argv.slice(2);
  if (!expFile || !actFile) {
    process.stderr.write("사용법: node oracle-diff.mjs <기대 JSON> <실제 JSON>\n");
    process.exit(2);
  }
  let result;
  try {
    const expected = JSON.parse(readFileSync(expFile, "utf8"));
    for (const [i, pair] of expected.entries()) {
      if (typeof pair.why !== "string" || pair.why.trim() === "") {
        throw new Error(`expected[${i}].why: 기대 쌍마다 근거(why)가 필요합니다`);
      }
    }
    result = compare(expected, JSON.parse(readFileSync(actFile, "utf8")));
  } catch (error) {
    process.stderr.write(`입력 오류: ${error.message}\n`);
    process.exit(2);
  }
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exitCode = result.pass ? 0 : 1;
}
