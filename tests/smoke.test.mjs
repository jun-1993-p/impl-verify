// 외부 도구 없이 스킬의 주요 흐름을 확인합니다: node --test tests/smoke.test.mjs
// pytest 결과는 examples/shop을 실제로 돌려 저장한 fixtures/pytest-result.xml을 씁니다.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url)), shop = path.join(here, "../examples/shop"), dir = mkdtempSync(path.join(os.tmpdir(), "impl-verify-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const run = (name, ...a) => spawnSync(process.execPath, [path.join(here, "../scripts", name), ...a], { encoding: "utf8" });
const at = (f) => path.join(dir, f), json = (f) => JSON.parse(readFileSync(at(f), "utf8"));
const copy = `"${process.execPath}" "${path.join(here, "copy.mjs")}" "${path.join(here, "fixtures/pytest-result.xml")}" {junit}`;

test("명세 추출부터 판정까지 예제의 기대 판정과 같다", () => {
  assert.equal(run("extract-spec.mjs", path.join(shop, "spec"), at("spec"), "--target", shop).status, 0);
  assert.equal(run("run-tests.mjs", shop, "--cmd", copy, "--out", at("tests.json")).status, 1); // 예제에 실패하는 시험이 있음
  assert.deepEqual(json("tests.json").summary, { tests: 8, pass: 6, fail: 1, skipped: 1, todo: 0 });
  assert.equal(run("map-scenarios.mjs", shop, at("spec"), "--tests", at("tests.json"), "--out", at("coverage.json")).status, 0);
  const d = run("draft-verdicts.mjs", dir); writeFileSync(at("verdicts.json"), d.stdout);
  assert.deepEqual(json("verdicts.json").map((v) => `${v.id} ${v.verdict}`), ["T01 일치", "T02 확인 불가", "T03 확인 불가", "T04 일치", "T05 확인 불가"]);
  assert.equal(run("check-verdicts.mjs", shop, at("verdicts.json")).status, 0);
});

test("근거가 없거나 시나리오가 모자란 일치는 거절한다", () => {
  writeFileSync(at("bad.json"), JSON.stringify([{ id: "A", verdict: "일치", evidence: ["src/none.py:1"], scenarios: { covered: 1, total: 1 } }]));
  assert.equal(run("check-verdicts.mjs", shop, at("bad.json")).status, 1);
  writeFileSync(at("bad.json"), JSON.stringify([{ id: "A", verdict: "일치", evidence: ["src/pricing/total.py:1"], scenarios: { covered: 1, total: 2 } }]));
  assert.equal(run("check-verdicts.mjs", shop, at("bad.json")).status, 1);
});

test("시험 결과가 없으면 통과로 보지 않는다", () => {
  assert.equal(run("run-tests.mjs", shop, "--cmd", `"${process.execPath}" --version`, "--junit", "none/*.xml", "--out", at("none.json")).status, 1);
  assert.equal(json("none.json").summary, null);
});

test("예제 지도는 검사를 통과하고 HTML이 만들어진다", () => {
  const logic = path.join(shop, "logic.json");
  const c = run("check-logic.mjs", logic, "--target", shop); assert.equal(c.status, 0, c.stdout + c.stderr);
  const b = run("build-map.mjs", logic, "--out", at("map.html"), "--target", shop); assert.equal(b.status, 0, b.stdout + b.stderr);
  assert.match(readFileSync(at("map.html"), "utf8"), /작은 가게 로직 지도/);
});

test("길이 끊긴 지도는 거절한다", () => {
  const L = JSON.parse(readFileSync(path.join(shop, "logic.json"), "utf8")); L.edges = L.edges.filter((e) => e.to !== "stk");
  writeFileSync(at("broken.json"), JSON.stringify(L));
  assert.equal(run("check-logic.mjs", at("broken.json"), "--target", shop).status, 1);
});
