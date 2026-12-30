// 코드의 흐름 읽기와 지도 선 검사, 한 번에 실행하기(all.mjs)를 확인합니다: node --test tests/flow.test.mjs
// Node.js 24 이상이 필요하고, 처음 한 번 atlas가 쓰는 부품을 atlas/node_modules에 받습니다. 기대값은 모두 소스를 읽고 손으로 정했습니다.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { atlasDir } from "../scripts/flow.mts";

const here = path.dirname(fileURLToPath(import.meta.url)),
  dir = mkdtempSync(path.join(os.tmpdir(), "spec-atlas-flow-")),
  at = (...f) => path.join(dir, ...f);
const put = (f, s) => {
  mkdirSync(path.dirname(at(f)), { recursive: true });
  writeFileSync(at(f), typeof s === "string" ? s : JSON.stringify(s));
};
const run = (name, ...a) =>
  new Promise((ok) => {
    const c = spawn(process.execPath, ["--no-warnings", path.join(here, "../scripts", name), ...a]);
    let out = "";
    for (const s of [c.stdout, c.stderr]) s.setEncoding("utf8").on("data", (d) => (out += d));
    c.on("close", (code) => ok({ code, out }));
  });
after(() => rmSync(dir, { recursive: true, force: true }));

// 2줄 조건, 4줄 이어진 조건, 7줄 반복, 8줄 멈춤. 줄 번호가 같도록 씀
const body = (iff, loop, x) =>
  `  ${iff("a > 1")} {\n    return one();\n  } else ${iff("a < 0")} {\n    two();\n  }\n  ${loop} {\n    ${iff(`${x} == 3`)} {\n      break;\n    }\n    two();\n  }\n  return three();\n}\n`;
const paren = (c) => `if (${c})`,
  plain = (c) => `if ${c}`,
  brace = { 2: "참→3줄, 거짓→4줄", 4: "참→5줄, 거짓→7줄", 7: "참→8줄, 거짓→13줄", 8: "참→9줄, 거짓→11줄" };
const LANGS = {
  "a.ts": [`export function f(a: number, xs: number[]) {\n${body(paren, "for (const x of xs)", "x")}`, brace],
  "a.js": [`export function f(a, xs) {\n${body(paren, "for (const x of xs)", "x")}`, brace],
  "a.dart": [`int f(int a, List<int> xs) {\n${body(paren, "for (final x in xs)", "x")}`, brace],
  "A.java": [`class A { int f(int a, int[] xs) {\n${body(paren, "for (int x : xs)", "x")}}\n`, brace],
  "a.go": [`func f(a int, xs []int) int {\n${body(plain, "for _, x := range xs", "x")}`, brace],
  "a.rs": [`fn f(a: i32, xs: Vec<i32>) -> i32 {\n${body(plain, "for x in xs", "x")}`, brace],
  "a.py": [
    "def f(a, xs):\n    if a > 1:\n        return one()\n    elif a < 0:\n        two()\n    for x in xs:\n        if x == 3:\n            break\n        two()\n    return three()\n",
    { 2: "참→3줄, 거짓→4줄", 4: "참→5줄, 거짓→6줄", 6: "참→7줄, 거짓→10줄", 7: "참→8줄, 거짓→9줄" },
  ],
};

// gate → check → (참) stop / (거짓) save → log. alone은 시험에서만 쓰임
const APP = `import { check } from "./check.js";
export function gate(x) {
  const r = check(x);
  if (r === "stop") {
    return halt();
  }
  save(r);
  log(r);
  return r;
}
function halt() { return null; }
function save(r) { return r; }
function log(r) { return r; }
export function alone(x) { return x; }
`,
  CHECK = `export function check(x) {
  if (x < 0) return "stop";
  return "go";
}
`;
const node = (id, kind, ...evidence) => ({ id, kind, title: id, evidence }),
  edge = (from, to, when) => ({ from, to, label: "", evidence: [], ...(when && { when }) });
const N = [
  node("부름", "process", "src/app.js:3"),
  node("음수", "decision", "src/check.js:2"),
  node("멈춤인가", "decision", "src/app.js:4"),
  node("멈춤", "stop", "src/app.js:5"),
  node("저장", "process", "src/app.js:7"),
  node("기록", "process", "src/app.js:8"),
];
const GOOD = {
  nodes: N,
  edges: [
    edge("부름", "음수"),
    edge("음수", "멈춤인가", "src/check.js:2 거짓"),
    edge("멈춤인가", "멈춤", "src/app.js:4 참"),
    edge("멈춤인가", "저장", "src/app.js:4 거짓"),
    edge("저장", "기록"),
  ],
};

describe("코드의 흐름", { concurrency: 4 }, () => {
  before(async () => {
    atlasDir();
    for (const [f, [s]] of Object.entries(LANGS)) put(`lang/${f}`, s);
    put("app/src/app.js", APP);
    put("app/src/check.js", CHECK);
    put(
      "app/src/one.js",
      "export function pick(a) { return a > 1 ? big(a) : small(a); }\nfunction big(a) { return a; }\nfunction small(a) { return a; }\nexport const use = () => pick(2);\n",
    );
    put("app/src/main.js", 'import { gate } from "./app.js";\nexport const start = () => gate(1);\n');
    put("app/src/app.test.js", 'import { gate, alone } from "./app.js";\ngate(1);\nalone(1);\n');
    const r = await run("flow.mts", "index", at("app"), "--db", at("app.db"));
    assert.equal(r.code, 0, r.out);
  });
  const check = async (name, L) => {
    put(`${name}.json`, L);
    const r = await run("flow.mts", "check", at("app"), "--db", at("app.db"), "--maps", at(`${name}.json`), "--write");
    return { ...r, L: JSON.parse(readFileSync(at(`${name}.json`), "utf8")) };
  };

  for (const [f, [, want]] of Object.entries(LANGS))
    test(`${f}: 조건마다 참과 거짓일 때 가는 줄이 맞다`, async () => {
      const r = await run("flow.mts", "show", at("lang"), "--fn", `${f}#f`);
      assert.equal(r.code, 0, r.out);
      const got = Object.fromEntries(
        [...r.out.matchAll(/^ {2}(\d+): (?!부름).*? {2}(\S+→.*)$/gm)].map((m) => [m[1], m[2]]),
      );
      assert.deepEqual(got, Object.fromEntries(Object.entries(want)), r.out);
    });
  test("맞는 지도는 모든 선이 증명된다. 부른 함수로 들어갔다 돌아오는 길도 찾는다", async () => {
    const r = await check("good", GOOD);
    assert.equal(r.code, 0, r.out);
    assert.ok(
      r.L.edges.every((e) => e.proof && !e.inferred),
      r.out,
    );
    assert.match(r.L.edges[1].proof, /src\/app\.js:3로 돌아옴/);
  });
  const wrong = {
    "순서가 반대인 선": [{ nodes: N, edges: [edge("기록", "저장")] }, /순서가 반대/],
    "다른 칸을 건너뛴 선": [{ nodes: N, edges: [edge("부름", "멈춤")] }, /다른 칸을 거침/],
    "예와 아니오가 바뀐 선": [
      { nodes: N, edges: [edge("멈춤인가", "멈춤", "src/app.js:4 거짓")] },
      /다른 답일 때 닿음/,
    ],
    "근거에 없는 조건을 댄 선": [
      { nodes: N, edges: [edge("멈춤인가", "멈춤", "src/check.js:2 참")] },
      /맞는 조건이 칸 근거에 없음/,
    ],
    "시험에서만 쓰는 함수": [
      { nodes: [...N, node("혼자", "process", "src/app.js:14")], edges: [] },
      /alone은 시험에서만 쓰임/,
    ],
    "근거가 똑같은 두 칸": [
      { nodes: [...N, node("또 저장", "process", "src/app.js:7")], edges: [] },
      /근거가 똑같은 줄/,
    ],
  };
  for (const [name, [L, re]] of Object.entries(wrong))
    test(`거절: ${name}`, async () => {
      const r = await check(`bad-${Object.keys(wrong).indexOf(name)}`, L);
      assert.equal(r.code, 1, r.out);
      assert.match(r.out, re);
    });
  test("밖에서 부르는 공개 함수는 이유를 적으면 쓸 수 있다", async () => {
    const r = await check("ext", {
      external: { "src/app.js#alone": "공개 함수" },
      nodes: [node("혼자", "process", "src/app.js:14")],
      edges: [],
    });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /공개 함수/);
  });
  test("한 줄에 있는 두 결과도 when으로 구분한다", async () => {
    const two = [
      node("고르기", "decision", "src/one.js:1"),
      node("큰 값", "process", "src/one.js:1"),
      node("작은 값", "process", "src/one.js:1"),
    ];
    const r = await check("one", {
      nodes: two,
      edges: [edge("고르기", "큰 값", "src/one.js:1 참"), edge("고르기", "작은 값", "src/one.js:1 거짓")],
    });
    assert.equal(r.code, 0, r.out);
    assert.ok(
      r.L.edges.every((e) => e.proof),
      r.out,
    );
    const no = await check("one-no", { nodes: two, edges: [edge("고르기", "큰 값"), edge("고르기", "작은 값")] });
    assert.equal(no.code, 1);
    assert.match(no.out, /근거가 똑같은 줄/);
  });
  test("이어지지 않는 선은 점선이 된다", async () => {
    const r = await check("loose", {
      nodes: [node("멈춤", "stop", "src/app.js:5"), node("저장", "process", "src/app.js:7")],
      edges: [edge("멈춤", "저장")],
    });
    assert.equal(r.L.edges[0].inferred, true, r.out);
    assert.equal(r.L.edges[0].proof, undefined);
  });
});

test("all.mjs: 빠진 것이 있으면 끝나지 않고, 다 있으면 결과를 남긴다", async () => {
  const shop = at("shop"),
    W = at("work"),
    R = at("result"),
    w = (f, s) => writeFileSync(path.join(W, f), typeof s === "string" ? s : JSON.stringify(s));
  cpSync(path.join(here, "../examples/shop"), shop, { recursive: true });
  const copy = `"${process.execPath}" "${path.join(here, "copy.mjs")}" "${path.join(here, "fixtures/pytest-result.xml")}" {junit}`;
  const s = await run("all.mjs", "start", shop, "--work", W, "--spec", path.join(shop, "spec"), "--test", copy);
  assert.equal(s.code, 0, s.out);
  assert.match(s.out, /통과 6, 실패 1, 건너뜀 1/);
  const no = await run("all.mjs", "finish", W, "--out", R);
  assert.equal(no.code, 1);
  for (const x of ["logic.json", "안쪽 지도 2개 이상", "report.md", "verdicts.json"])
    assert.ok(no.out.includes(x), no.out);
  assert.ok(!existsSync(R));
  const V = JSON.parse(readFileSync(path.join(W, "verdicts-draft.json"), "utf8"));
  w("verdicts.json", V);
  w("logic.json", readFileSync(path.join(shop, "logic.json"), "utf8"));
  w("skip.json", { "안쪽 지도": "함수마다 조건이 하나뿐임" });
  const n = (v) => V.filter((x) => x.verdict === v).length,
    report = (k) =>
      `# 가게\n\n${["일치", "차이", "미구현", "확인 불가"].map((v) => `| ${v} | ${n(v) + (v === "일치" ? k : 0)} |`).join("\n")}\n\n{{로직 지도}}\n\n${V.map((v) => `| ${v.id} | ${v.verdict} |`).join("\n")}\n\n## 차이\n\n## 미구현과 확인 불가\n\n## 한계\n`;
  w("report.md", report(1));
  const off = await run("all.mjs", "finish", W, "--out", R);
  assert.equal(off.code, 1, off.out);
  assert.match(off.out, /요약 표의 일치는 2이어야 함/);
  assert.ok(!existsSync(R));
  w("report.md", report(0));
  const ok = await run("all.mjs", "finish", W, "--out", R);
  assert.equal(ok.code, 0, ok.out);
  for (const f of [
    "atlas.html",
    "atlas.md",
    "evidence/verdicts.json",
    "evidence/flow-check.txt",
    "evidence/logic.json",
  ])
    assert.ok(existsSync(path.join(R, f)), f);
  for (const f of ["map.png", "report.md", "wiki"]) assert.ok(!existsSync(path.join(R, f)), f);
  assert.match(ok.out, /뜻으로 찾기: \d+개 준비/);
  {
    const r = await run(
      "ask.mjs",
      "cypher",
      "MATCH (a:Function {name:'checkout'})-[:CALLS]->(b) RETURN b.name ORDER BY b.name",
      "--in",
      R,
    );
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /apply\nhold\nnext_state\ntotal\n4줄/);
    const f = await run("ask.mjs", "find", "쿠폰", "--in", R, "--json"),
      o = JSON.parse(f.out);
    assert.equal(o.meaning, true);
    assert.ok(o.results.some((x) => x.title === "coupon" && x.by.includes("글자")));
  }
  const md = readFileSync(path.join(R, "atlas.md"), "utf8");
  assert.doesNotMatch(md, /\{\{/);
  for (const x of ["# 가게", "## 흐름", "## 폴더", "`pricing`", "ask.mjs"]) assert.ok(md.includes(x), x);
});

test("all.mjs: 커밋이 바뀐 뒤 다시 시작하면 무엇을 다시 볼지 알려 준다", async () => {
  const app = at("again"),
    W = at("again-work"),
    git = (...a) => {
      const r = spawnSync("git", ["-C", app, "-c", "user.name=t", "-c", "user.email=t@t", ...a], { encoding: "utf8" });
      assert.equal(r.status, 0, r.stderr);
    };
  put("again/src/app.js", APP);
  put("again/src/check.js", CHECK);
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "1");
  const a = await run("all.mjs", "start", app, "--work", W, "--no-meaning");
  assert.equal(a.code, 0, a.out);
  assert.doesNotMatch(a.out, /변경 영향/);
  assert.match(a.out, /폴더 .*: 파일 2개, 함수 6개/);
  writeFileSync(path.join(W, "logic.json"), JSON.stringify({ ...GOOD, folders: {} }));
  put("again/src/check.js", CHECK.replace("x < 0", "x <= 0"));
  git("commit", "-qam", "2");
  const b = await run("all.mjs", "start", app, "--work", W, "--no-meaning");
  assert.equal(b.code, 0, b.out);
  assert.match(b.out, /바뀐 함수 1개/);
  assert.match(b.out, /다시 그릴 칸 \(직접 바뀜\): 음수 \[logic\.json\]/);
  assert.match(b.out, /확인할 칸 \(2번 건너까지\): 부름, 멈춤인가, 멈춤, 저장, 기록/);
});

test("all.mjs start: atlas.json을 찾아 쓰고, 없으면 md를 모은다", async () => {
  const P = at("plan"),
    put = (f, s) => {
      mkdirSync(path.dirname(path.join(P, f)), { recursive: true });
      writeFileSync(path.join(P, f), s);
    };
  put("src/block.js", "export function block(id) {\n  return id;\n}\n");
  put("README.md", "# 가게\n계정을 차단한다.\n");
  const start = (W) => run("all.mjs", "start", P, "--work", W, "--no-meaning");

  const md = await start(at("plan-md"));
  assert.equal(md.code, 0, md.out);
  assert.match(md.out, /대상 1, 위키 0, 이슈 0/);
  assert.ok(existsSync(path.join(at("plan-md"), "spec-docs/repo/README.md")));
  const lack = await run("all.mjs", "finish", at("plan-md"));
  assert.match(lack.out, /명세 대조:/);

  put(".scratch/a/atlas.json", JSON.stringify({ notice: "AI가 작성했습니다", tasks: [{ id: "B01", title: "차단" }] }));
  const atlas = await start(at("plan-atlas"));
  assert.equal(atlas.code, 0, atlas.out);
  assert.match(atlas.out, /atlas\.json 1개를 씀/);
  assert.match(atlas.out, /AI가 작성했습니다/);
  assert.ok(!existsSync(path.join(at("plan-atlas"), "spec-docs")));
});
