#!/usr/bin/env node
// 시험 사례들을 병행으로 실행하고 기대값과 비교합니다.
// 사용법: node run-cases.mjs <사례 폴더> [--concurrency N] [--timeout 초] [--out 결과.json]
//
// 사례 폴더 구조: <사례 폴더>/<사례 이름>/ 아래에
//   case.json     { "command": ["node", "analyzer.mjs", "input.ts"], "cwd": "선택" }
//   expected.json [ { "def": "x@2", "use": "x@4", "why": "3행에서 x를 다시 쓰므로 2행의 정의는 죽음" } ]
// command는 표준 출력에 실제 쌍 배열(JSON)을 내야 합니다.
//
// 병행 실행: 사례를 동시에 최대 N개 돌립니다(기본은 CPU 코어 수, 최대 8).
// 사례끼리는 서로 기다리지 않습니다. 한 사례가 실패해도 나머지는 끝까지 돕니다.

import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { compare } from "./oracle-diff.mjs";

const args = process.argv.slice(2);
function flag(name, fallback) {
  const i = args.indexOf(name);
  return i === -1 ? fallback : args[i + 1];
}
const casesDir = args.find((a, i) => !a.startsWith("--") && !(i > 0 && args[i - 1].startsWith("--")));
const concurrency = Math.max(1, Math.min(8, Number(flag("--concurrency", Math.min(8, os.cpus().length)))));
const timeoutMs = Number(flag("--timeout", 60)) * 1000;
const outFile = flag("--out", null);

if (!casesDir) {
  process.stderr.write("사용법: node run-cases.mjs <사례 폴더> [--concurrency N] [--timeout 초] [--out 결과.json]\n");
  process.exit(2);
}

function listCases(dir) {
  return readdirSync(dir)
    .map((name) => path.join(dir, name))
    .filter((p) => statSync(p).isDirectory() && existsSync(path.join(p, "case.json")))
    .sort();
}

function runCommand(command, cwd) {
  return new Promise((resolve) => {
    const child = spawn(command[0], command.slice(1), { cwd, windowsHide: true });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ ok: false, error: `실행 실패: ${err.message}` });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ ok: code === 0, code, stdout, stderr });
    });
  });
}

async function runOne(caseDir) {
  const name = path.basename(caseDir);
  let spec;
  let expected;
  try {
    spec = JSON.parse(readFileSync(path.join(caseDir, "case.json"), "utf8"));
    expected = JSON.parse(readFileSync(path.join(caseDir, "expected.json"), "utf8"));
  } catch (err) {
    return { name, status: "입력 오류", detail: err.message };
  }
  const cwd = spec.cwd ? path.resolve(caseDir, spec.cwd) : caseDir;
  const run = await runCommand(spec.command, cwd);
  if (!run.ok) {
    return {
      name,
      status: "분석기 실패",
      detail: run.error ?? `종료 코드 ${run.code}: ${run.stderr.trim().slice(0, 500)}`,
    };
  }
  let actual;
  try {
    actual = JSON.parse(run.stdout);
  } catch {
    return { name, status: "출력 오류", detail: "표준 출력이 JSON 배열이 아닙니다" };
  }
  let result;
  try {
    result = compare(expected, actual);
  } catch (err) {
    return { name, status: "형식 오류", detail: err.message };
  }
  return { name, status: result.pass ? "통과" : "불일치", missing: result.missing, extra: result.extra };
}

// 동시에 concurrency개까지만 돌리는 작업 풀
async function runAll(cases) {
  const results = new Array(cases.length);
  let next = 0;
  async function worker() {
    while (next < cases.length) {
      const i = next++;
      results[i] = await runOne(cases[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, cases.length) }, worker));
  return results;
}

const cases = listCases(path.resolve(casesDir));
if (cases.length === 0) {
  process.stderr.write("사례가 없습니다. case.json이 있는 하위 폴더를 확인하세요.\n");
  process.exit(2);
}

const started = Date.now();
const results = await runAll(cases);
const summary = {
  total: results.length,
  pass: results.filter((r) => r.status === "통과").length,
  concurrency,
  seconds: Math.round((Date.now() - started) / 100) / 10,
};
const report = { summary, results };
const json = `${JSON.stringify(report, null, 2)}\n`;
if (outFile) writeFileSync(outFile, json);
else process.stdout.write(json);
process.exitCode = summary.pass === summary.total ? 0 : 1;
