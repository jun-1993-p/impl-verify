// 값 추적(콜백, 약속, 사건), 데이터 흐름, 코드 분석(빠진 폴더, API, 신호, 보안, 변경 영향), 위키를 확인합니다: node --test tests/graph.test.mjs
// 기대값은 모두 아래 소스를 읽고 손으로 정했습니다.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { atlasDir } from "../scripts/flow.mts";
import { wiki } from "../scripts/wiki.mjs";

const here = path.dirname(fileURLToPath(import.meta.url)),
  dir = mkdtempSync(path.join(os.tmpdir(), "spec-atlas-graph-")),
  at = (...f) => path.join(dir, ...f),
  json = (f) => JSON.parse(readFileSync(at(f), "utf8"));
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
const node = (id, kind, ...evidence) => ({ id, kind, title: id, evidence }),
  edge = (from, to, more) => ({ from, to, label: "", evidence: [], ...more });

// 함수를 값으로 넘기는 같은 모양. 시작 → (넘긴 함수의) 끝. other는 이름만 같은 다른 함수라 이어지면 안 됨
const CB = {
  "js/a.js": [
    "export function go(x) {\n  const p = { done: end };\n  use(p);\n}\nfunction use(q) {\n  q.done(1);\n}\nfunction end(v) {\n  return v;\n}\nfunction other(v) {\n  return v + 1;\n}\n",
    2,
    9,
    12,
  ],
  "py/a.py": [
    "def go(x):\n    p = 1\n    use(end)\n\ndef use(q):\n    q(1)\n\ndef end(v):\n    return v\n\ndef other(v):\n    return v + 1\n",
    2,
    9,
    12,
  ],
  "go/a.go": [
    "package a\nfunc Go(x int) {\n\tp := end\n\tuse(p)\n}\nfunc use(q func(int) int) {\n\tq(1)\n}\nfunc end(v int) int {\n\treturn v\n}\nfunc other(v int) int {\n\treturn v + 1\n}\n",
    3,
    10,
    13,
  ],
  "rs/a.rs": [
    "fn go(x: i32) {\n    let p = end;\n    use_it(p);\n}\nfn use_it(q: fn(i32) -> i32) {\n    q(1);\n}\nfn end(v: i32) -> i32 {\n    v\n}\nfn other(v: i32) -> i32 {\n    v + 1\n}\n",
    2,
    9,
    12,
  ],
};
const WAIT = `export async function load(id) {
  const r = await ask(id);
  if (r.ok) {
    show(r);
  }
}
function ask(id) {
  return fetch("/x/" + id);
}
function show(r) {
  return r;
}
export function wire(button) {
  button.addEventListener("click", press);
}
function press() {
  return load(1);
}
export function guard(x) {
  try {
    must(x);
  } catch (e) {
    return "bad";
  }
}
function must(x) {
  if (!x) throw Error("no");
  return x;
}
`;
const WEB = {
  "src/server/api.js": `import { find } from "../store/find.js";
import { escapeHtml } from "../store/text.js";
export function handle(req, res, page) {
  if (req.path === "/items") {
    find(req.query.q);
    return res.send({ id: 1, name: "a" });
  }
  page.innerHTML = escapeHtml(req.body.note);
}
`,
  "src/store/find.js": `export function find(q) {
  if (q === "") return null;
  return db.query("select " + q);
}
`,
  "src/store/text.js": `export function escapeHtml(s) {
  return String(s).replace(/</g, "&lt;");
}
`,
  "src/client/load.js": `export async function load(port) {
  const response = await fetch("/items");
  const data = await response.json();
  if (data.name) port.postMessage({ type: "ready" });
  port.postMessage({ type: "lost" });
  return data.title;
}
export async function gone() {
  return fetch("/gone");
}
export function more(port) {
  port.postMessage({ type: "listed" });
  port.postMessage({ type: "switched" });
}
`,
  "src/client/hear.js": `export function hear(event) {
  if (event.data.type === "ready") return 1;
  if (["listed", "x"].includes(event.data.type)) return 2;
  switch (event.data.type) {
    case "switched": return 3;
  }
  return 0;
}
`,
  "src/store/safe.js": `export function safe(req) {
  return db.query("select ?", req.query.id);
}
export function door(req, box) {
  return box.open(req.query.id);
}
`,
};

describe("코드 분석", { concurrency: 4 }, () => {
  before(async () => {
    atlasDir();
    for (const [f, [s]] of Object.entries(CB)) put(`cb/${f}`, s);
    put("wait/a.js", WAIT);
    for (const [f, s] of Object.entries(WEB)) put(`web/${f}`, s);
    const git = (...a) => {
      const r = spawnSync("git", ["-C", at("web"), "-c", "user.name=t", "-c", "user.email=t@t", ...a], {
        encoding: "utf8",
      });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout.trim();
    };
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "1");
    put("base.txt", git("rev-parse", "HEAD"));
    put("web/src/store/find.js", WEB["src/store/find.js"].replace('"select "', '"select * "'));
    git("commit", "-qam", "2");
    const r = await Promise.all(
      ["cb", "wait", "web"].map((x) => run("flow.mts", "index", at(x), "--db", at(`${x}.db`))),
    );
    for (const x of r) assert.equal(x.code, 0, x.out);
  });
  const check = async (repo, name, L) => {
    put(`${name}.json`, L);
    const r = await run(
      "flow.mts",
      "check",
      at(repo),
      "--db",
      at(`${repo}.db`),
      "--maps",
      at(`${name}.json`),
      "--write",
    );
    return { ...r, edges: json(`${name}.json`).edges };
  };

  for (const [f, [, a, b, c]] of Object.entries(CB))
    test(`값으로 넘긴 함수까지 잇고, 넘기지 않은 함수에는 잇지 않음: ${f}`, async () => {
      const n = f.replace(/\W/g, "-"),
        ns = [
          node("시작", "process", `${f}:${a}`),
          node("끝", "process", `${f}:${b}`),
          node("다른 함수", "process", `${f}:${c}`),
        ];
      const good = await check("cb", `good-${n}`, { nodes: ns.slice(0, 2), edges: [edge("시작", "끝")] });
      assert.equal(good.code, 0, good.out);
      assert.ok(good.edges[0].proof, good.out);
      assert.ok(!good.edges[0].inferred && !good.edges[0].event);
      const bad = await check("cb", `bad-${n}`, { nodes: ns, edges: [edge("시작", "다른 함수")] });
      assert.ok(!bad.edges[0].proof, bad.out);
    });
  test("기다린 응답 뒤, 누르기, 던진 오류를 잇는다", async () => {
    const L = {
      nodes: [
        node("물어봄", "process", "a.js:8"),
        node("됐나", "decision", "a.js:3"),
        node("보여 줌", "process", "a.js:11"),
        node("단추 연결", "process", "a.js:14"),
        node("누름", "process", "a.js:17"),
        node("없나", "decision", "a.js:27"),
        node("나쁨", "stop", "a.js:23"),
      ],
      edges: [
        edge("물어봄", "됐나"),
        edge("됐나", "보여 줌", { when: "a.js:3 참" }),
        edge("단추 연결", "누름"),
        edge("없나", "나쁨", { when: "a.js:27 참" }),
      ],
    };
    const r = await check("wait", "wait-map", L);
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(
      r.edges.map((e) => [!!e.proof, !!e.event]),
      [
        [true, false],
        [true, false],
        [true, true],
        [true, false],
      ],
      r.out,
    );
  });
  test("carries: 값이 닿으면 길을 적고, 닿지 않으면 문제", async () => {
    const ns = [node("받음", "process", "src/server/api.js:5"), node("찾음", "process", "src/store/find.js:3")],
      ok = await check("web", "carry", {
        nodes: ns,
        edges: [edge("받음", "찾음", { carries: "src/server/api.js:5 req.query.q" })],
      });
    assert.equal(ok.code, 0, ok.out);
    assert.ok(
      ok.edges[0].carried.some((x) => x.startsWith("src/store/find.js:")),
      JSON.stringify(ok.edges[0]),
    );
    const no = await check("web", "carry-no", {
      nodes: ns,
      edges: [edge("받음", "찾음", { carries: "src/server/api.js:8 req.body.note" })],
    });
    assert.equal(no.code, 1);
    assert.match(no.out, /닿지 않음/);
  });

  const MAP = {
    nodes: [node("항목 요청인가", "decision", "src/server/api.js:4"), node("조회", "process", "src/store/find.js:3")],
    edges: [],
    folders: { client: "화면", server: "서버", store: "저장소" },
  };
  const analyze = async (name, L) => {
    put(`${name}.json`, L);
    const r = await run(
      "graph.mjs",
      "analyze",
      at("web"),
      "--db",
      at("web.db"),
      "--out",
      at(`${name}.out.json`),
      "--maps",
      at(`${name}.json`),
    );
    return { ...r, G: json(`${name}.out.json`) };
  };
  test("지도에 없는 폴더와 설명 없는 폴더를 문제로 알리고, 이유를 적으면 통과한다", async () => {
    const a = await analyze("m1", MAP);
    assert.equal(a.code, 1);
    assert.match(a.out, /문제: 지도에 없는 폴더 client: 함수 4개/);
    assert.doesNotMatch(a.out, /지도에 없는 폴더 (server|store)/);
    const b = await analyze("m2", { ...MAP, omit: { client: "화면은 범위가 아님" } });
    assert.equal(b.code, 0, b.out);
    const c = await analyze("m3", { ...MAP, folders: {}, omit: { client: "화면은 범위가 아님" } });
    assert.equal(c.code, 1);
    assert.match(c.out, /설명이 없는 폴더 store/);
  });
  test("API 경로, 신호, 외부 입력이 닿는 곳을 찾는다", async () => {
    const { G } = await analyze("m4", { ...MAP, omit: { client: "x" } }),
      R = Object.fromEntries(G.routes.map((r) => [r.path, r]));
    assert.deepEqual(R["/items"].in, ["src/server/api.js:4"]);
    assert.deepEqual(R["/items"].out, ["src/client/load.js:2"]);
    assert.deepEqual(R["/items"].miss, [{ name: "title", at: "src/client/load.js:6" }]);
    assert.deepEqual(R["/gone"].in, []);
    assert.deepEqual(
      G.signals.map((s) => [s.value, s.in]),
      [
        ["ready", ["src/client/hear.js:2"]],
        ["lost", []],
        ["listed", ["src/client/hear.js:3"]],
        ["switched", ["src/client/hear.js:5"]],
      ],
    );
    assert.deepEqual(
      G.risk.map((r) => [r.what, r.at, r.raw]),
      [
        ["데이터베이스 질의", "src/store/find.js:3", true],
        ["화면에 HTML로 넣기", "src/server/api.js:8", false],
      ],
    );
    assert.ok(
      G.origins["항목 요청인가"].list.some((o) => o.what.includes("handle의 req")),
      JSON.stringify(G.origins),
    );
  });
  test("바뀐 함수에서 다시 볼 칸과 작업을 찾는다", async () => {
    put("i.json", { ...MAP, nodes: [...MAP.nodes, node("무관", "process", "src/client/hear.js:8")] });
    put("v.json", [
      { id: "T1", verdict: "일치", evidence: ["src/store/find.js:3"] },
      { id: "T2", verdict: "일치", evidence: ["src/client/hear.js:2"] },
    ]);
    const r = await run(
        "graph.mjs",
        "impact",
        at("web"),
        "--db",
        at("web.db"),
        "--base",
        readFileSync(at("base.txt"), "utf8"),
        "--out",
        at("impact.json"),
        "--maps",
        at("i.json"),
        "--verdicts",
        at("v.json"),
      ),
      I = json("impact.json");
    assert.equal(r.code, 0, r.out);
    assert.deepEqual(I.changed, ["src/store/find.js#find:1"]);
    assert.deepEqual(
      I.affected.map((x) => [x.fn, x.far]),
      [["src/server/api.js#handle:3", 1]],
    );
    assert.deepEqual(
      I.cells.map((c) => [c.title, c.far]),
      [
        ["조회", 0],
        ["항목 요청인가", 1],
      ],
    );
    assert.deepEqual(
      I.tasks.map((t) => t.id),
      ["T1"],
    );
  });
});

test("위키의 쪽마다 제목이 있고, 쪽 사이의 링크가 모두 있는 쪽을 가리킨다", () => {
  const L = {
    title: "가게",
    headline: "주문을 받습니다",
    intro: "",
    phases: [
      { id: "p1", title: "시작", say: "연다" },
      { id: "p2", title: "끝", say: "닫는다" },
    ],
    nodes: [
      { id: "a", kind: "decision", phase: "p1", title: "열었나", evidence: ["src/[id]/(x)/a.ts:1"], tasks: ["T1"] },
      { id: "b", kind: "end", phase: "p2", title: "닫음" },
    ],
    edges: [{ from: "a", to: "b", label: "예 | 네", inferred: true }],
  };
  const folders = [
      { id: "[id]/(x)", say: "번호 | 화면", files: ["src/[id]/(x)/a.ts"], lines: 1, uses: [], usedBy: [] },
    ],
    pages = wiki({
      L,
      tasks: { T1: { v: "일치", title: "열기", say: "연다", note: "", ev: ["src/[id]/(x)/a.ts:1"] } },
      folders,
      repo: "https://example.com/blob/x/",
    }),
    ids = new Set(pages.map((p) => p.id));
  assert.deepEqual([...ids].slice(0, 3), ["README", "flow-p1", "flow-p2"]);
  for (const p of pages) {
    assert.ok(p.md.startsWith(`# ${p.title}\n`));
    for (const m of p.md.matchAll(/\]\(([^):/]+)\.md\)/g)) assert.ok(ids.has(m[1]), `${p.id} → ${m[1]}`);
    for (const m of p.md.matchAll(/\]\((https[^)]*)\)/g)) assert.match(m[1], /a\.ts#L1$/);
  }
  assert.match(pages[1].md, /열었나[\s\S]*예 \| 네 → \[닫음\]\(flow-p2\.md\) \(코드에서 길을 찾지 못해 읽고 이음\)/);
  assert.match(pages[0].md, /번호 \\\| 화면/);
});
