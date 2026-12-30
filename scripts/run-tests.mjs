#!/usr/bin/env node
// 대상 폴더에서 시험을 실행하고 요약과 시험별 결과(cases)를 JSON으로 남깁니다.
// 방법 1. 어떤 언어든: 저장소의 시험 명령을 그대로 쓰고 JUnit XML을 읽습니다. {junit}은 임시 결과 파일 경로로 바뀝니다.
//   node run-tests.mjs <대상> --cmd "python -m pytest -p no:cacheprovider -o junit_family=xunit1 --junitxml={junit}" --out tests.json
//   node run-tests.mjs <대상> --cmd "npx vitest run --reporter=junit --outputFile={junit}"
//   node run-tests.mjs <대상> --cmd "gotestsum --junitfile {junit} ./..."
//   node run-tests.mjs <대상> --cmd "mvn -q test" --junit "target/surefire-reports/*.xml"     (결과 위치가 정해진 도구)
//   node run-tests.mjs <대상> --cmd "cargo test --no-fail-fast"     (XML 대신 화면 출력을 읽음)
//   XML이 없거나 시험이 0건이면 실패로 끝냅니다. 이번 실행 전에 만들어진 XML은 읽지 않습니다.
// 방법 2. node:test: glob을 주면 파일마다 따로 돌립니다.
// 사용법: node run-tests.mjs <대상 폴더> <테스트 파일 glob, 쉼표 구분> [--out 파일.json] [--skip-pretest] [--concurrency N]
// 예: node run-tests.mjs ./repo "src/**/*.test.ts" --out results.json
//
// 동작:
// 1) 대상 package.json에 "pretest"가 있으면 먼저 실행합니다(빌드 산출물 준비).
//    pretest가 실패하면 시험을 돌리지 않고 종료합니다. --skip-pretest를 주면 건너뛰고 prerun.skipped=true로 남깁니다.
// 2) glob으로 시험 파일을 모은 뒤 파일마다 node --test를 따로 돌립니다.
//    (한 번에 돌리면 TAP에 파일 이름이 남지 않아 실패를 파일에 붙일 수 없습니다.)
// 3) 실패한 시험마다 file(파일 경로), name, hint를 적습니다.
// 4) hint: 진단에 ENOENT와 dist/ 경로가 있으면 "빌드 산출물 누락 의심"으로 표시합니다.

import { spawn, spawnSync } from "node:child_process";
import os from "node:os";
import { existsSync, globSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileResolver, isTestFile, parseCargo, parseJUnit, walkFiles } from "./junit.mjs";

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const valueOf = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? null : args[i + 1];
};
const outFile = valueOf("--out");
const skipPretest = flag("--skip-pretest");
const cmd = valueOf("--cmd"),
  junit = valueOf("--junit");
const cargo = !!cmd && /\bcargo(\s+\+\S+)?\s+test\b/.test(cmd) && !cmd.includes("{junit}") && !junit;
const positional = args.filter(
  (a, i) => !a.startsWith("--") && !["--out", "--concurrency", "--cmd", "--junit"].includes(args[i - 1]),
);
const [root, globList] = positional;

if (!root || (!globList && !cmd) || (cmd && !cargo && !cmd.includes("{junit}") && !junit)) {
  process.stderr.write(
    '사용법: node run-tests.mjs <대상 폴더> <테스트 파일 glob, 쉼표 구분> [--out 파일.json] [--skip-pretest]\n        node run-tests.mjs <대상 폴더> --cmd "<시험 명령, {junit} 포함>" [--junit "결과 xml glob"] [--out 파일.json]\n',
  );
  process.exit(2);
}

const absRoot = path.resolve(root);
const globs = (globList ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

// 저장소에 있는데 이번에 돌지 않은 시험 파일. 범위를 잘못 준 것을 알아채기 위함
// 돌린 시험이 import로 불러온 시험 파일은 함께 실행된 것이므로 뺍니다.
function missed(files) {
  const ran = [...files];
  for (let i = 0; i < ran.length; i++) {
    let t;
    try {
      t = readFileSync(path.join(absRoot, ran[i]), "utf8");
    } catch {
      continue;
    }
    for (const m of t.matchAll(/^\s*(?:import\s+(?:[^"';]*?from\s+)?|await\s+import\()["'](\.[^"']+)["']/gm)) {
      const f = path.posix.join(path.posix.dirname(ran[i]), m[1]);
      if (isTestFile(f) && !ran.includes(f)) ran.push(f);
    }
  }
  const m = [...walkFiles(absRoot)].filter((f) => isTestFile(f) && !ran.includes(f)).sort();
  if (m.length)
    process.stderr.write(
      `주의: 실행하지 않은 시험 파일 ${m.length}개: ${m.slice(0, 12).join(", ")}${m.length > 12 ? " ..." : ""}\n`,
    );
  return { left: m, via: ran.filter((f) => !files.includes(f)) };
}

function emit(obj) {
  if (obj.files) {
    const m = missed(obj.files);
    obj.notRun = m.left;
    if (m.via.length) obj.viaImport = m.via;
  }
  const text = `${JSON.stringify(obj, null, 2)}\n`;
  if (outFile) writeFileSync(outFile, text);
  else process.stdout.write(text);
}

if (cmd) {
  const tmp = mkdtempSync(path.join(os.tmpdir(), "run-tests-")),
    file = path.join(tmp, "junit.xml").replace(/\\/g, "/"),
    started = Date.now();
  const r = await new Promise((done) => {
    // cargo는 어느 파일을 돌리는지를 표준 오류에 적으므로 순서가 섞이지 않게 한 줄기로 받음
    const c = spawn(cargo ? `${cmd} 2>&1` : cmd.replaceAll("{junit}", file), { cwd: absRoot, shell: true });
    let o = "";
    for (const s of [c.stdout, c.stderr])
      s.setEncoding("utf8").on("data", (d) => {
        o = cargo ? o + d : (o + d).slice(-20000);
      });
    c.on("error", (e) => done({ code: -1, o: String(e) }));
    c.on("close", (code) => done({ code, o }));
  });
  const found = [
      ...(existsSync(file) ? [file] : []),
      ...(junit
        ? globSync(
            junit.split(",").map((s) => s.trim()),
            { cwd: absRoot },
          ).map((f) => path.join(absRoot, f))
        : []),
    ],
    xml = found.filter((f) => statSync(f).mtimeMs >= started - 1000);
  const locate = fileResolver(absRoot),
    cases = cargo
      ? parseCargo(r.o, absRoot)
      : xml.flatMap((f) => parseJUnit(readFileSync(f, "utf8"))).map((c) => ({ ...c, file: locate(c) }));
  rmSync(tmp, { recursive: true, force: true });
  const count = (s) => cases.filter((c) => c.status === s).length,
    bad =
      !cargo && !xml.length
        ? `JUnit 결과가 없음${found.length ? "(이번 실행 전에 만들어진 파일뿐임)" : ""}`
        : !cases.length
          ? "실행된 시험이 0건"
          : null;
  const failed = cases.filter((c) => c.status === "fail").map((c) => ({ file: c.file, name: c.name, hint: c.message }));
  // 명령이 실패했는데 실패한 시험이 없으면(수집 오류, 도구 오류) 따로 알림
  const odd = !bad && r.code !== 0 && !failed.length ? "시험은 실패가 없지만 명령이 오류로 끝남" : null;
  emit({
    root: absRoot,
    command: cmd,
    files: [...new Set(cases.map((c) => c.file).filter(Boolean))].sort(),
    noFile: cases.filter((c) => !c.file).length,
    exitCode: r.code,
    ...(bad || odd ? { error: bad ?? odd, output: r.o.slice(-3000) } : {}),
    summary: bad
      ? null
      : { tests: cases.length, pass: count("pass"), fail: failed.length, skipped: count("skip"), todo: 0 },
    failed,
    cases,
  });
  process.stderr.write(
    bad || odd
      ? `문제: ${bad ?? odd}\n${r.o.slice(-800)}\n`
      : `시험 ${cases.length}건: 통과 ${count("pass")}, 실패 ${failed.length}, 건너뜀 ${count("skip")}\n`,
  );
  process.exit(bad || odd || failed.length ? 1 : 0);
}

// 1) pretest
const prerun = { pretest: null, skipped: skipPretest, exitCode: null };
const pkgPath = path.join(absRoot, "package.json");
if (!skipPretest && existsSync(pkgPath)) {
  const scripts = JSON.parse(readFileSync(pkgPath, "utf8")).scripts ?? {};
  if (scripts.pretest) {
    prerun.pretest = scripts.pretest;
    const pre = spawnSync("npm", ["run", "pretest"], {
      cwd: absRoot,
      encoding: "utf8",
      shell: true,
      maxBuffer: 64 * 1024 * 1024,
    });
    prerun.exitCode = pre.status;
    if (pre.status !== 0) {
      emit({
        root: absRoot,
        globs,
        prerun,
        error: "pretest 실패. 시험을 돌리지 않았습니다.",
        summary: null,
        failed: [],
      });
      process.exitCode = 1;
      process.exit();
    }
  }
}

// 2) 파일별 실행
const files = [...new Set(globs.flatMap((g) => globSync(g, { cwd: absRoot })))]
  .map((f) => f.replace(/\\/g, "/"))
  .sort();
const summary = { tests: 0, pass: 0, fail: 0, skipped: 0, todo: 0 };
const failed = [],
  cases = [];
let anyFail = false;

// 파일끼리는 독립이므로 동시에 돌립니다(기본: 코어 수의 절반, 최대 8). 결과는 파일 순서대로 읽습니다.
const width = Number(valueOf("--concurrency")) || Math.max(1, Math.min(8, Math.floor(os.availableParallelism() / 2)));
const runs = new Array(files.length);
let next = 0;
await Promise.all(
  Array.from({ length: width }, async () => {
    while (next < files.length) {
      const i = next++;
      runs[i] = await new Promise((done) => {
        const child = spawn(process.execPath, ["--test", "--test-reporter=tap", files[i]], { cwd: absRoot });
        const r = { stdout: "", stderr: "", status: null };
        child.stdout.setEncoding("utf8").on("data", (d) => {
          r.stdout += d;
        });
        child.stderr.setEncoding("utf8").on("data", (d) => {
          r.stderr += d;
        });
        child.on("error", (e) => {
          r.stderr += String(e);
          done(r);
        });
        child.on("close", (code) => {
          r.status = code;
          done(r);
        });
      });
    }
  }),
);

for (const [i, file] of files.entries()) {
  const run = runs[i];
  if (run.status !== 0) anyFail = true;
  const output = `${run.stdout ?? ""}${run.stderr ?? ""}`;
  for (const key of Object.keys(summary)) {
    const m = output.match(new RegExp(`^# ${key}\\s+(\\d+)`, "m"));
    if (m) summary[key] += Number(m[1]);
  }
  // 실패 줄(중첩 포함)을 찾습니다. 오류 문구(ENOENT 등)는 실패 줄보다 앞에 찍히는 경우가 있어서
  // 힌트는 파일 전체 출력을 보고 이 파일의 모든 실패에 붙입니다.
  const fileHint = /ENOENT/.test(output) && /dist[\\/]/.test(output) ? "빌드 산출물 누락 의심(dist/ ENOENT)" : null;
  output.split("\n").forEach((line) => {
    const m = /^\s*not ok \d+ - (.+)$/.exec(line);
    if (m) failed.push({ file, name: m[1].trim(), hint: fileHint });
    const c = /^\s*(not )?ok \d+ - (.+?)(?:\s+# (SKIP|TODO)\b.*)?$/.exec(line.trimEnd());
    if (c)
      cases.push({
        name: c[2].replace(/\\(.)/g, "$1"),
        classname: "",
        file,
        line: null,
        status: c[3] ? "skip" : c[1] ? "fail" : "pass",
        message: null,
      });
  });
}

emit({
  root: absRoot,
  globs,
  filesRun: files.length,
  files,
  prerun,
  exitCode: anyFail ? 1 : 0,
  summary,
  failed,
  cases,
});
process.exitCode = anyFail ? 1 : 0;
