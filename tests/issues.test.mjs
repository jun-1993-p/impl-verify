// GitHub 이슈 #11–#19에서 확인한 문제가 다시 생기지 않는지 봅니다: node --test tests/issues.test.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { parseCargo } from "../scripts/junit.mjs";
import { checkRows } from "../scripts/report-rows.mjs";
import { mergeRuns, testSuites } from "../scripts/test-suites.mjs";
import { removeHeavy, workDirs, writeMark } from "../scripts/work-dir.mjs";

// 시험 안에서 띄운 node --test가 바깥 시험의 일부로 동작하지 않게 함
const env = { ...process.env };
delete env.NODE_TEST_CONTEXT;
const here = path.dirname(fileURLToPath(import.meta.url)),
  dir = mkdtempSync(path.join(os.tmpdir(), "spec-atlas-issues-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const at = (...f) => path.join(dir, ...f),
  put = (f, s) => {
    mkdirSync(path.dirname(at(f)), { recursive: true });
    writeFileSync(at(f), typeof s === "string" ? s : JSON.stringify(s));
  },
  json = (f) => JSON.parse(readFileSync(at(f), "utf8")),
  run = (name, ...a) =>
    spawnSync(process.execPath, ["--no-warnings", path.join(here, "../scripts", name), ...a], {
      encoding: "utf8",
      env,
    });

test("#11 #15 #16: 산문 명세는 요구 파일로 받고, 하위 폴더의 시험을 돌리며, 멈춘 작업 폴더로 다시 시작한다", () => {
  const nodeTest = (name) =>
    `import { test } from "node:test";\nimport { f } from "../src/a.js";\ntest("${name}", () => f(1));\n`;
  for (const [sub, name] of [
    ["web", "web saves input"],
    ["api", "api saves input"],
  ]) {
    put(`repo/${sub}/package.json`, { type: "module", scripts: { test: 'node --test "test/*.test.js"' } });
    put(`repo/${sub}/src/a.js`, "export function f(x) {\n  return x;\n}\n");
    put(`repo/${sub}/test/a.test.js`, nodeTest(name));
  }
  put("spec/01-save.md", "# 저장\n\n- [x] 입력을 저장한다\n");
  const start = (...a) =>
    run("all.mjs", "start", at("repo"), "--work", at("work"), "--spec", at("spec"), "--no-meaning", ...a);

  const first = start();
  assert.notEqual(first.status, 0);
  assert.match(first.stderr, /--requirements/);

  put("work/requirements.json", [
    {
      id: "A01",
      title: "저장",
      requirements: [{ text: "입력을 저장한다" }],
      tests: [{ scenario: "web saves input" }],
    },
  ]);
  const second = start("--requirements", at("work/requirements.json"));
  assert.equal(second.status, 0, second.stdout + second.stderr);
  assert.deepEqual(json("work/state.json").ids, ["A01"]);
  const T = json("work/tests.json");
  assert.deepEqual(T.summary, { tests: 2, pass: 2, fail: 0, skipped: 0, todo: 0 });
  assert.deepEqual(T.files, ["api/test/a.test.js", "web/test/a.test.js"]);
  assert.equal(json("work/coverage.json").A01.covered, 1);

  const other = run("all.mjs", "start", at("spec"), "--work", at("work"), "--no-meaning");
  assert.match(other.stderr, /다른 대상/);
});

test("#12: 값이 없는 대입이 있어도 코드 분석이 끝난다", () => {
  put("rs/a.rs", "pub struct S {\n    a: bool,\n}\npub fn f(s: &mut S) {\n    s.a = true;\n}\n");
  assert.equal(run("flow.mts", "index", at("rs"), "--db", at("rs.db")).status, 0);
  const r = run("graph.mts", "analyze", at("rs"), "--db", at("rs.db"), "--out", at("rs.json"));
  assert.equal(r.status, 0, r.stderr);
});

test("#13: 같은 작업의 판정이 여럿이면 작업별 판정 표의 모든 행을 맞춘다", () => {
  const V = [
      { id: "L01", verdict: "일치" },
      { id: "L01", verdict: "확인 불가" },
    ],
    report = (rows) =>
      `## 작업별 판정\n\n| 작업 | 요구 | 판정 |\n|---|---|---|\n${rows}\n\n## 미구현과 확인 불가\n\n| L01 | b | 확인 불가 |\n`;
  assert.deepEqual(checkRows(report("| L01 | a | 일치 |\n| L01 | b | **확인 불가** |"), V), []);
  assert.equal(checkRows(report("| L01 | a | 일치 |"), V).length, 1); // 다른 절의 행은 세지 않음
  assert.equal(checkRows(report("| L01 | a | 일치 |\n| L01 | b | 확인 불가 |\n| L01 | c | 차이 |"), V).length, 1);
  assert.deepEqual(checkRows(report("| L01 | a | 차이 |\n| L01 | b | 차이 |"), [{ id: "L01", verdict: "차이" }]), []);
  assert.equal(checkRows(report("| L010 | a | 일치 |"), [{ id: "L01", verdict: "일치" }]).length, 1);
});

test("#15: cargo test의 출력에서 시험별 결과와 파일을 읽는다", () => {
  put("crate/src/lib.rs", "mod money;\n");
  put("crate/src/money.rs", "#[cfg(test)]\nmod tests {\n    #[test]\n    fn rounds_down() {}\n}\n");
  put("crate/tests/pay.rs", "#[test]\nfn rounds_down() {}\n#[test]\nfn refunds() {}\n");
  const out = [
    "     Running unittests src/lib.rs (target/debug/deps/x-1)",
    "test money::tests::rounds_down ... ok",
    "test result: ok. 1 passed; 0 failed",
    "     Running tests\\pay.rs (target\\debug\\deps\\pay-1.exe)",
    "test rounds_down ... FAILED",
    "test refunds ... ignored, later",
  ].join("\r\n");
  assert.deepEqual(
    parseCargo(out, at("crate")).map((c) => [c.name, c.file, c.status]),
    [
      ["money::tests::rounds_down", "src/money.rs", "pass"],
      ["rounds_down", "tests/pay.rs", "fail"],
      ["refunds", "tests/pay.rs", "skip"],
    ],
  );
});

test("#15: 뿌리에 없으면 하위 폴더의 시험을 찾고, 결과를 못 낸 묶음은 따로 남긴다", () => {
  put("mono/desktop/src-tauri/Cargo.toml", "[package]\n");
  put("mono/web/package.json", { devDependencies: { vitest: "1" } });
  put("mono/web/node_modules/x/package.json", { devDependencies: { vitest: "1" } });
  assert.deepEqual(
    testSuites(at("mono")).map((s) => s.dir),
    ["desktop/src-tauri", "web"],
  );
  const M = mergeRuns("r", [
    { dir: "web", result: { summary: { tests: 1, pass: 1 }, files: ["a.test.ts"], cases: [{ file: "a.test.ts" }] } },
    { dir: "rs", result: { summary: null, error: "cargo 없음" } },
  ]);
  assert.equal(M.summary.pass, 1);
  assert.deepEqual(M.files, ["web/a.test.ts"]);
  assert.deepEqual(M.broken, [{ dir: "rs", why: "cargo 없음" }]);
});

test("#17: omit으로 덮은 하위 폴더에는 설명을 요구하지 않는다", () => {
  put("om/main.js", "export function f(a) {\n  return a;\n}\n");
  put("om/api/app/x.js", "export function g(a) {\n  if (a) return 1;\n}\n");
  put("om/.github/ci.yml", "on: push\n");
  put("om-logic.json", {
    nodes: [{ id: "n", evidence: ["main.js:2"] }],
    edges: [],
    folders: { "(맨 위)": "시작" },
    omit: { api: "범위 밖", ".github": "배포", nope: "없음" },
  });
  assert.equal(run("flow.mts", "index", at("om"), "--db", at("om.db")).status, 0);
  const r = run(
    "graph.mts",
    "analyze",
    at("om"),
    "--db",
    at("om.db"),
    "--out",
    at("om.json"),
    "--maps",
    at("om-logic.json"),
  );
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /\.github에는 분석할 코드가 없음/);
  assert.match(r.stdout, /nope에 맞는 폴더가 대상에 없음/);
});

test("#19: 복사본의 node_modules와 target만 지우고, clean은 --yes일 때만 지운다", () => {
  const git = (...a) => spawnSync("git", ["-C", at("w/one/app"), ...a]);
  put("w/one/app/target/keep.txt", "git이 관리하는 target");
  git("init", "-q");
  git("add", "-A");
  put("w/one/app/web/node_modules/x.js", "x");
  put("w/one/app/rs/target/bin", "x");
  assert.deepEqual(
    removeHeavy(at("w/one/app"))
      .map((x) => x.rel)
      .sort(),
    ["rs/target", "web/node_modules"],
  );
  assert.ok(existsSync(at("w/one/app/target/keep.txt")));

  writeMark(at("w/one"), "app", true);
  put("w/other/state.json", {}); // 이 스킬의 것이 아닌 폴더
  assert.deepEqual(
    workDirs(at("w")).map((x) => path.basename(x.dir)),
    ["one"],
  );
  assert.equal(run("all.mjs", "clean", at("w")).status, 0);
  assert.ok(existsSync(at("w/one")));
  assert.equal(run("all.mjs", "clean", at("w"), "--yes").status, 0);
  assert.ok(!existsSync(at("w/one")) && existsSync(at("w/other/state.json")));
});

test("명세의 ID로 출력 폴더 밖에 쓰지 않는다", () => {
  const block = (id) => `~~~json\n${JSON.stringify({ id })}\n~~~\n`;
  put("bad/spec/a.md", ["../escape", "a\\b", "index", "D 01"].map(block).join("\n"));
  const r = run("extract-spec.mjs", at("bad/spec"), at("bad/out"));
  assert.equal(r.status, 0, r.stderr);
  assert.ok(!existsSync(at("bad/escape.json")));
  assert.deepEqual(
    json("bad/out/index.json").map((x) => x.id),
    ["D 01"],
  );
});
