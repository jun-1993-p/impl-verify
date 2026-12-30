// 외부 도구 없이 스킬의 주요 흐름을 확인합니다: node --test tests/smoke.test.mjs
// pytest 결과는 examples/shop을 실제로 돌려 저장한 fixtures/pytest-result.xml을 씁니다.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url)),
  shop = path.join(here, "../examples/shop"),
  dir = mkdtempSync(path.join(os.tmpdir(), "spec-atlas-"));
after(() => rmSync(dir, { recursive: true, force: true }));
const run = (name, ...a) =>
  spawnSync(process.execPath, [path.join(here, "../scripts", name), ...a], { encoding: "utf8" });
const at = (f) => path.join(dir, f),
  json = (f) => JSON.parse(readFileSync(at(f), "utf8"));
const copy = `"${process.execPath}" "${path.join(here, "copy.mjs")}" "${path.join(here, "fixtures/pytest-result.xml")}" {junit}`;

test("명세 추출부터 판정까지 예제의 기대 판정과 같다", () => {
  assert.equal(run("extract-spec.mjs", path.join(shop, "spec"), at("spec"), "--target", shop).status, 0);
  assert.equal(run("run-tests.mjs", shop, "--cmd", copy, "--out", at("tests.json")).status, 1); // 예제에 실패하는 시험이 있음
  assert.deepEqual(json("tests.json").summary, { tests: 8, pass: 6, fail: 1, skipped: 1, todo: 0 });
  assert.equal(
    run("map-scenarios.mjs", shop, at("spec"), "--tests", at("tests.json"), "--out", at("coverage.json")).status,
    0,
  );
  const d = run("draft-verdicts.mjs", dir);
  writeFileSync(at("verdicts.json"), d.stdout);
  assert.deepEqual(
    json("verdicts.json").map((v) => `${v.id} ${v.verdict}`),
    ["T01 일치", "T02 확인 불가", "T03 확인 불가", "T04 일치", "T05 확인 불가"],
  );
  assert.equal(run("check-verdicts.mjs", shop, at("verdicts.json")).status, 0);
});

test("근거가 없거나 시나리오가 모자란 일치는 거절한다", () => {
  writeFileSync(
    at("bad.json"),
    JSON.stringify([{ id: "A", verdict: "일치", evidence: ["src/none.py:1"], scenarios: { covered: 1, total: 1 } }]),
  );
  assert.equal(run("check-verdicts.mjs", shop, at("bad.json")).status, 1);
  writeFileSync(
    at("bad.json"),
    JSON.stringify([
      { id: "A", verdict: "일치", evidence: ["src/pricing/total.py:1"], scenarios: { covered: 1, total: 2 } },
    ]),
  );
  assert.equal(run("check-verdicts.mjs", shop, at("bad.json")).status, 1);
});

test("시험 결과가 없으면 통과로 보지 않는다", () => {
  assert.equal(
    run(
      "run-tests.mjs",
      shop,
      "--cmd",
      `"${process.execPath}" --version`,
      "--junit",
      "none/*.xml",
      "--out",
      at("none.json"),
    ).status,
    1,
  );
  assert.equal(json("none.json").summary, null);
});

test("예제 지도는 검사를 통과하고 HTML이 만들어진다", () => {
  const logic = path.join(shop, "logic.json");
  const c = run("check-logic.mjs", logic, "--target", shop);
  assert.equal(c.status, 0, c.stdout + c.stderr);
  const b = run("build-map.mjs", logic, "--out", at("map.html"), "--target", shop);
  assert.equal(b.status, 0, b.stdout + b.stderr);
  assert.match(readFileSync(at("map.html"), "utf8"), /작은 가게 로직 지도/);
});

test("길이 끊긴 지도는 거절한다", () => {
  const L = JSON.parse(readFileSync(path.join(shop, "logic.json"), "utf8"));
  L.edges = L.edges.filter((e) => e.to !== "stk");
  writeFileSync(at("broken.json"), JSON.stringify(L));
  assert.equal(run("check-logic.mjs", at("broken.json"), "--target", shop).status, 1);
});

test("지도를 이미지 없이 세 형식의 보고서로 넣는다", () => {
  const L = JSON.parse(readFileSync(path.join(shop, "logic.json"), "utf8"));
  L.nodes[0].tasks = ["T01"];
  L.nodes[0].sub = 'a_b "c" 50% <x> {y}';
  writeFileSync(at("l.json"), JSON.stringify(L));
  writeFileSync(at("v.json"), JSON.stringify([{ id: "T01", verdict: "일치" }]));
  writeFileSync(at("maps.json"), JSON.stringify({ out: "map.html", overview: "l.json", verdicts: "v.json" }));
  writeFileSync(at("report.md"), "# 보고서\n\n{{로직 지도}}\n\n끝\n");
  const r = run("map-md.mjs", at("maps.json"), "--report", at("report.md"));
  assert.equal(r.status, 0, r.stderr);
  const [g, v, t] = ["github", "velog", "text"].map((f) => readFileSync(at(`report-${f}.md`), "utf8"));
  for (const s of [g, v, t]) {
    assert.doesNotMatch(s, /!\[|\]\(|\{\{로직/);
    assert.match(s, /끝\n$/);
    for (const n of L.nodes) assert.ok(s.replaceAll("\\%", "%").includes(n.title), n.title);
  }
  assert.equal(g.match(/-->/g).length, L.edges.length);
  assert.match(g, /🟢T01/);
  assert.ok(g.includes("#quot;c#quot; 50% #lt;x#gt;"));
  assert.equal(v.match(/\\longrightarrow|\\downarrow/g).length, L.edges.length);
  assert.ok(v.includes('a\\_b "c" 50\\% <x> \\{y\\}'));
  assert.equal(t.match(/─▶ (\d+\.|■)|^▼$/gm).length, L.edges.length);
  writeFileSync(at("noslot.md"), "# 자리 없음\n");
  assert.equal(run("map-md.mjs", at("maps.json"), "--report", at("noslot.md")).status, 2);
});

test("명세 입력을 그대로 넣어 모두 같을 때만 일치 초안이 된다", () => {
  const w = at("direct"),
    t = path.join(w, "repo"),
    put = (f, s) => {
      mkdirSync(path.dirname(path.join(w, f)), { recursive: true });
      writeFileSync(path.join(w, f), typeof s === "string" ? s : JSON.stringify(s));
    };
  put("repo/src/a.mjs", "export function add(i) { return { sum: i.a + i.b }; }\nexport const same = () => 1;\n");
  const tests = [
    { scenario: "정상", input: { a: 1, b: 2 }, expected: { sum: 3 } },
    { scenario: "음수", input: { a: -1, b: 0 }, expected: { sum: -1 } },
  ];
  const spec = {
    A1: tests,
    A2: [tests[0], { ...tests[1], expected: { sum: 9 } }],
    A3: tests.map((x) => ({ ...x, input: { x: x.input.a, y: x.input.b } })),
    A4: tests.map((x) => ({ ...x, expected: 1 })),
  };
  for (const [id, s] of Object.entries(spec)) put(`spec/${id}.json`, { id, tests: s });
  put(
    "spec/index.json",
    Object.keys(spec).map((id) => ({ id })),
  );
  put("tests.json", { summary: {}, failed: [] });
  put(
    "coverage.json",
    Object.fromEntries(Object.keys(spec).map((id) => [id, { covered: 0, total: 2, testFiles: [] }])),
  );
  put("ad.mjs", "export default (i, fn) => fn({ a: i.x, b: i.y });\n");
  put("links.json", {
    A1: "src/a.mjs#add",
    A2: "src/a.mjs#add",
    A3: { fn: "src/a.mjs#add", adapter: "ad.mjs" },
    A4: "src/a.mjs#same",
  });
  const r = run("run-spec.mjs", t, w, "--links", path.join(w, "links.json"));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const d = JSON.parse(readFileSync(path.join(w, "direct.json"), "utf8"));
  assert.deepEqual(
    Object.values(d).map((x) => `${x.covered}/${x.total}`),
    ["2/2", "1/2", "2/2", "2/2"],
  );
  assert.equal(d.A1.evidence, "src/a.mjs:1");
  assert.deepEqual(
    JSON.parse(run("draft-verdicts.mjs", w).stdout).map((v) => v.verdict),
    ["일치", "확인 불가", "확인 불가", "확인 불가"],
  );
  put("links.json", { A1: "../ad.mjs#default" });
  assert.equal(run("run-spec.mjs", t, w, "--links", path.join(w, "links.json")).status, 1);
});

test("결과 화면에 흐름, 판정, 코드, 코드 연결이 모두 들어간다", () => {
  const w = at("view"),
    put = (f, s) => {
      mkdirSync(path.dirname(path.join(w, f)), { recursive: true });
      writeFileSync(path.join(w, f), typeof s === "string" ? s : JSON.stringify(s));
    };
  put(
    "repo/src/app/main.ts",
    'import { a } from "../core/a.js";\nimport type { T } from "../types/t.js";\n// import "../dead/d.js"\nexport const s = "</script><b>";\nimport {\n  u } from "@/util/u";\n',
  );
  put("repo/src/core/a.ts", "export const a = 1;\n");
  put("repo/src/types/t.ts", "export type T = 1;\n");
  put("repo/src/util/u.ts", "export const u = 1;\n");
  put("repo/src/dead/d.ts", "export {};\n");
  put("repo/src/app/main.test.ts", 'import "../dead/d.js";\n');
  put("repo/tsconfig.json", '{ // 주석\n "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["src/*"], } } }');
  put("repo/src/pya/__init__.py", "");
  put("repo/src/pya/x.py", "from pyb.y import f\nfrom . import z\nfrom ..pyc import q\n");
  put("repo/src/pya/z.py", "");
  put("repo/src/pyb/y.py", "def f(): pass\n");
  put("repo/src/pyc/q.py", "");
  const L = JSON.parse(readFileSync(path.join(shop, "logic.json"), "utf8"));
  for (const x of [...L.nodes, ...L.edges]) {
    delete x.fn;
    if (x.evidence?.length) x.evidence = ["src/app/main.ts:4"];
  }
  L.nodes[0].tasks = ["T1"];
  L.nodes[0].title = "합계 <img src=x>";
  put("logic.json", L);
  put("v.json", [
    { id: "T1", verdict: "차이", evidence: ["src/app/main.ts:4"], note: "n", diff: { spec: "명세값", code: "코드값" } },
  ]);
  put("maps.json", { out: "map.html", overview: "logic.json", target: "repo", verdicts: "v.json" });
  const r = run("make-maps.mjs", path.join(w, "maps.json"), "--no-check-browser");
  assert.equal(r.status, 0, r.stdout + r.stderr);
  const s = readFileSync(path.join(w, "atlas.html"), "utf8"),
    get = (id) => JSON.parse(new RegExp(`<script id="${id}" type="application/json">([\\s\\S]*?)</script>`).exec(s)[1]),
    D = get("data"),
    V = get("view");
  assert.deepEqual(Object.fromEntries(D.folders.filter((f) => f.uses.length).map((f) => [f.id, f.uses.toSorted()])), {
    app: ["core", "util"],
    pya: ["pyb", "pyc"],
  });
  assert.ok(V.code["src/app/main.ts:4"].lines.some((l) => l.includes("</script>")));
  assert.equal(s.match(/<\/script>/g).length, 3);
  assert.doesNotMatch(s, /__(TEXT|DATA|VIEW|TITLE)__|<img src=x/);
  for (const x of ["명세값", "코드값", "<code>app</code>", ...L.phases.map((p) => p.say)])
    assert.ok(s.slice(0, s.indexOf('<script id="data"')).includes(x), x);
});

test("atlas.json이 있으면 md의 블록보다 먼저 쓰고, 겹치는 ID에는 기능 이름을 붙인다", () => {
  const root = at("atlas-spec"),
    put = (f, s) => {
      mkdirSync(path.dirname(path.join(root, f)), { recursive: true });
      writeFileSync(path.join(root, f), s);
    },
    atlas = (feature) =>
      JSON.stringify({
        feature,
        sources: [{ id: "US-01", text: "원문" }],
        tasks: [
          { id: "B01", title: "차단", requirements: [{ from: ["US-01"] }], outgoing: [{ receiver: "B02" }] },
          { id: "B02", title: "보고" },
        ],
      });
  put("old.md", '~~~json\n{ "id": "T01" }\n~~~\n');
  put("assets/atlas.json", '{ "frames": {} }'); // tasks가 없는 같은 이름의 파일
  put(".scratch/a/atlas.json", atlas("a"));
  assert.equal(run("extract-spec.mjs", root, at("atlas-out"), "--target", root).status, 0);
  assert.deepEqual(
    json("atlas-out/index.json").map((x) => x.id),
    ["B01", "B02"],
  );
  assert.equal(json("atlas-out/index.json")[0].folderExists, undefined);
  assert.equal(json("atlas-out/B01.json").sources[0].text, "원문");

  put(".scratch/b/atlas.json", atlas("b"));
  assert.equal(run("extract-spec.mjs", root, at("atlas-two"), "--target", root).status, 0);
  assert.deepEqual(
    json("atlas-two/index.json").map((x) => x.id),
    ["a-B01", "a-B02", "b-B01", "b-B02"],
  );
  assert.equal(json("atlas-two/b-B01.json").outgoing[0].receiver, "b-B02");
});
