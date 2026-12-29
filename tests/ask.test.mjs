// 찾기와 질의를 확인합니다: node --test tests/ask.test.mjs
// 기대값은 아래 작은 그래프를 보고 손으로 정했습니다. 뜻으로 찾기의 모델 시험은 모델을 받아 둔 컴퓨터에서만 돕니다.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";
import { cypher, isQuery } from "../scripts/cypher.mts";
import { docs, meanRows, mix, near, tokens, unpack, words, world } from "../scripts/find.mjs";

// a → b → c → a(돌아옴), a → d, 혼자 e. b와 d는 묶음 G
const n = (id, l, props) => ({ id, labels: l, props }),
  P = {
    a: n("a", ["Fn"], { name: "a", size: 3 }),
    b: n("b", ["Fn"], { name: "b", size: 5 }),
    c: n("c", ["Fn"], { name: "c", size: 5 }),
    d: n("d", ["Fn"], { name: "d" }),
    e: n("e", ["Fn"], { name: "e", size: 1 }),
    g: n("g", ["Group"], { name: "G" }),
  };
const r = (type, a, b, props = {}) => ({ type, a: P[a], b: P[b], props }),
  G = {
    nodes: Object.values(P),
    rels: [
      r("CALLS", "a", "b", { line: 1 }),
      r("CALLS", "b", "c", { line: 2 }),
      r("CALLS", "c", "a", { line: 3 }),
      r("CALLS", "a", "d", { line: 4 }),
      r("HAS", "g", "b"),
      r("HAS", "g", "d"),
    ],
  };
const q = (s) => cypher(G, s),
  rows = (s) => q(s).rows.map((x) => Object.values(x)),
  one = (s) => rows(s).map((x) => x[0]),
  sorted = (s) => one(s).sort();

describe("입력칸 하나로 말과 Cypher 가르기", () => {
  test("Cypher로 봄", () => {
    for (const q of [
      "MATCH (n) RETURN n",
      "match (a:Function)-[:CALLS]->(b)\nRETURN b",
      "  // 설명\nOPTIONAL MATCH (n) RETURN n",
      "MATCH p = shortestPath((a)-[*]->(b)) RETURN p",
      "MATCH 길 = (a)-->(b) RETURN 길",
      "UNWIND [1,2] AS x RETURN x",
      "WITH 1 AS x RETURN x",
      "CREATE (n)",
    ])
      assert.ok(isQuery(q), q);
  });
  test("말로 봄", () => {
    for (const q of [
      "동의를 거둬들이는 곳",
      "match user name",
      "return value of login",
      "create account",
      "with token",
      "MATCH",
      "",
    ])
      assert.ok(!isQuery(q), q);
  });
});

describe("Cypher", () => {
  test("방향, 이름표, 속성, 관계 종류", () => {
    assert.deepEqual(one("MATCH (:Fn {name:'a'})-[:CALLS]->(x) RETURN x.name ORDER BY x.name"), ["b", "d"]);
    assert.deepEqual(one("MATCH (x)<-[:CALLS]-({name:'b'}) RETURN x.name"), ["c"]);
    assert.deepEqual(sorted("MATCH ({name:'a'})--(x) RETURN x.name"), ["b", "c", "d"]);
    assert.deepEqual(rows("MATCH (g:Group)-[:HAS]->(f)<-[k:CALLS]-(h) RETURN f.name, h.name, k.line ORDER BY k.line"), [
      ["b", "a", 1],
      ["d", "a", 4],
    ]);
    assert.deepEqual(one("MATCH ()-[k:HAS|CALLS]->({name:'d'}) RETURN type(k) ORDER BY type(k)"), ["CALLS", "HAS"]);
    assert.deepEqual(one("match (x:Fn) where x:Group return x"), []);
  });
  test("길이가 변하는 길은 같은 관계를 두 번 쓰지 않는다", () => {
    // a에서: b, d(1) c(2) a(3) d(4: a-b-c-a-d)
    assert.deepEqual(sorted("MATCH ({name:'a'})-[:CALLS*]->(x) RETURN x.name"), ["a", "b", "c", "d", "d"]);
    assert.deepEqual(sorted("MATCH ({name:'a'})-[:CALLS*]->(x) RETURN DISTINCT x.name"), ["a", "b", "c", "d"]);
    assert.deepEqual(one("MATCH ({name:'a'})-[:CALLS*]->(x) RETURN count(DISTINCT x)"), [4]);
    assert.deepEqual(sorted("MATCH ({name:'a'})-[:CALLS*2]->(x) RETURN x.name"), ["c"]);
    assert.deepEqual(sorted("MATCH ({name:'a'})-[:CALLS*0..1]->(x) RETURN x.name"), ["a", "b", "d"]);
    assert.deepEqual(sorted("MATCH ({name:'a'})-[:CALLS*0..1]->(x) RETURN DISTINCT x.name"), ["a", "b", "d"]);
    assert.deepEqual(sorted("MATCH (x)-[:CALLS*..2]->({name:'d'}) RETURN DISTINCT x.name"), ["a", "c"]);
    assert.deepEqual(rows("MATCH ({name:'b'})-[k:CALLS*2]->(x) RETURN x.name, [i IN k | i.line]"), [["a", [2, 3]]]);
    assert.deepEqual(rows("MATCH (x)-[k:CALLS*2]->({name:'a'}) RETURN x.name, [i IN k | i.line]"), [["b", [2, 3]]]);
  });
  test("한 MATCH 안에서 같은 관계는 한 번, 나눠 쓰면 다시 쓸 수 있다", () => {
    assert.deepEqual(one("MATCH (x)<-[:CALLS]-({name:'b'})-[:CALLS]->(y) RETURN count(*)"), [0]);
    assert.deepEqual(one("MATCH (b {name:'b'})-[:CALLS]->(x) MATCH (b)-[:CALLS]->(y) RETURN count(*)"), [1]);
  });
  test("길과 가장 짧은 길", () => {
    assert.deepEqual(
      rows("MATCH p = ({name:'b'})-[:CALLS*]->({name:'d'}) RETURN length(p), [x IN nodes(p) | x.name]"),
      [[3, ["b", "c", "a", "d"]]],
    );
    assert.deepEqual(rows("MATCH p = shortestPath((:Fn {name:'c'})-[:CALLS*]->(z {name:'c'})) RETURN length(p)"), []);
    assert.deepEqual(
      rows("MATCH p = shortestPath(({name:'c'})-[:CALLS*]->({name:'b'})) RETURN length(p), [x IN nodes(p) | x.name]"),
      [[2, ["c", "a", "b"]]],
    );
    assert.deepEqual(rows("MATCH p = shortestPath(({name:'c'})-[:CALLS*..1]->({name:'b'})) RETURN p"), []);
    assert.deepEqual(
      rows(
        "MATCH p = (x {name:'d'})<-[:CALLS]-(y)<-[:CALLS]-(z) RETURN [n IN nodes(p) | n.name], [k IN relationships(p) | k.line]",
      ),
      [
        [
          ["d", "a", "c"],
          [4, 3],
        ],
      ],
    );
  });
  test("OPTIONAL MATCH와 빈 값", () => {
    assert.deepEqual(rows("MATCH (x:Fn) OPTIONAL MATCH (x)<-[:HAS]-(g) RETURN x.name, g.name ORDER BY x.name"), [
      ["a", null],
      ["b", "G"],
      ["c", null],
      ["d", "G"],
      ["e", null],
    ]);
    assert.deepEqual(sorted("MATCH (x:Fn) WHERE x.size > 1 RETURN x.name"), ["a", "b", "c"]);
    assert.deepEqual(sorted("MATCH (x:Fn) WHERE NOT x.size > 1 RETURN x.name"), ["e"]);
    assert.deepEqual(one("MATCH (x:Fn) WHERE x.size IS NULL RETURN x.name"), ["d"]);
    assert.deepEqual(one("MATCH (x:Fn) WHERE x.size = null RETURN x.name"), []);
    assert.deepEqual(one("MATCH (x:Fn) RETURN x.size ORDER BY x.size"), [1, 3, 5, 5, null]);
  });
  test("모양으로 거르기", () => {
    assert.deepEqual(sorted("MATCH (x:Fn) WHERE NOT (x)--() RETURN x.name"), ["e"]);
    assert.deepEqual(sorted("MATCH (x:Fn) WHERE NOT (x)<-[:CALLS]-() AND (x.size < 9) RETURN x.name"), ["e"]);
    assert.deepEqual(sorted("MATCH (x) WHERE exists((x)-[:HAS]->({name:'d'})) RETURN x.name"), ["G"]);
    assert.deepEqual(rows("MATCH (x:Fn {name:'a'}) RETURN size((x)-[:CALLS]->())"), [[2]]);
  });
  test("묶어 세기", () => {
    assert.deepEqual(
      rows("MATCH (x:Fn) RETURN x.size AS s, count(*) AS n, collect(x.name) AS l ORDER BY n DESC, s LIMIT 1"),
      [[5, 2, ["b", "c"]]],
    );
    assert.deepEqual(
      rows(
        "MATCH (x:Fn) RETURN count(x.size), sum(x.size), avg(x.size), min(x.size), max(x.name), count(DISTINCT x.size) + 1",
      ),
      [[4, 14, 3.5, 1, "e", 4]],
    );
    assert.deepEqual(rows("MATCH (x:None) RETURN count(*), collect(x)"), [[0, []]]);
    assert.deepEqual(rows("MATCH (x:None) RETURN x, count(*)"), []);
    assert.deepEqual(
      rows(
        "MATCH (x)-[:CALLS]->(y) WITH x, count(y) AS n WHERE n > 1 MATCH (x)-[:CALLS]->(z) RETURN x.name, n, z.name ORDER BY z.name",
      ),
      [
        ["a", 2, "b"],
        ["a", 2, "d"],
      ],
    );
    assert.deepEqual(rows("MATCH (x:Fn) RETURN x.name ORDER BY x.size DESC, x.name SKIP 1 LIMIT 2"), [["b"], ["c"]]);
    assert.deepEqual(rows("MATCH (x)-[:CALLS]->() RETURN x.name, count(*) ORDER BY count(*) DESC, x.name LIMIT 1"), [
      ["a", 2],
    ]);
  });
  test("식", () => {
    assert.deepEqual(
      rows("UNWIND [1,2,3] AS i RETURN i * 2 + 1, i % 2 = 0, CASE WHEN i > 2 THEN 'big' ELSE 'small' END"),
      [
        [3, false, "small"],
        [5, true, "small"],
        [7, false, "big"],
      ],
    );
    assert.deepEqual(
      rows(
        "RETURN 7/2, 7.5/2, -2^2, 'a'+1, toUpper('ab'), 1 IN [2,null], 3 IN [3], [1,2,3][-1], [1,2,3][1..], size('가나')",
      ),
      [[3, 3.75, 4, "a1", "AB", null, true, 3, [2, 3], 2]],
    );
    assert.deepEqual(
      rows(
        "RETURN any(x IN [1,2] WHERE x>1), all(x IN [1,2] WHERE x>1), none(x IN [1] WHERE x>1), 'getName' STARTS WITH 'get', 'getName' =~ '(?i).*NAME', true OR null, true AND null, 1 < 2 < 3",
      ),
      [[true, false, true, true, true, true, null, true]],
    );
    assert.deepEqual(rows("RETURN 'it\\'s // no' AS `한 글` // 설명"), [["it's // no"]]);
  });
  test("잘못된 질의는 이유를 알린다", () => {
    for (const [s, m] of [
      ["CREATE (x)", /읽기만/],
      ["MATCH (x) SET x.a = 1 RETURN x", /읽기만/],
      ["MATCH (x) DETACH DELETE x", /읽기만/],
      ["MATCH (x)", /RETURN이 있어야/],
      ["MATCH (x) RETURN y", /모르는 이름: y/],
      ["MATCH (x) WITH x.name AS n RETURN x", /모르는 이름: x/],
      ["MATCH (x RETURN x", /1번째 줄 10번째 글자/],
      ["MATCH (x) RETURN foo(x)", /모르는 함수: foo/],
      ["RETURN 1 UNION RETURN 2", /UNION/],
      ["MATCH (x) WHERE x.name RETURN x", /참과 거짓/],
      ["MATCH (x) WHERE (x)-->(zz) RETURN x", /모르는 이름: zz/],
      ["RETURN $a", /매개변수/],
      ["", /비어/],
      ["MATCH (x) RETURN x LIMIT -1", /0 이상/],
    ])
      assert.throws(() => q(s), m, s);
    assert.match(q("MATCH (x:Fnn) RETURN x").notes.join(), /"Fnn"라는 이름표는 없음.*Fn, Group/);
    assert.match(q("MATCH (x)-[:CALL]->() RETURN x").notes.join(), /있는 관계: CALLS, HAS/);
    assert.match(q("MATCH (x) RETURN x.nme").notes.join(), /"nme"/);
    assert.deepEqual(q("MATCH (x:Fn) RETURN x.name").notes, []);
  });
  test("끝나지 않을 질의는 멈추고, 닿는지만 보는 질의는 빨리 끝난다", () => {
    const N = Array.from({ length: 40 }, (_, i) => n(`k${i}`, ["K"], { name: `k${i}` })),
      K = { nodes: N, rels: N.flatMap((a) => N.filter((b) => b !== a).map((b) => ({ type: "E", a, b, props: {} }))) };
    assert.throws(() => cypher(K, "MATCH (a)-[:E*]->(b) RETURN count(*)", { ms: 300 }), /안에 끝나지 않아/);
    assert.deepEqual(cypher(K, "MATCH (a {name:'k0'})-[:E*]->(b) RETURN count(DISTINCT b) AS n", { ms: 3000 }).rows, [
      { n: 40 },
    ]);
    assert.equal(cypher(K, "MATCH (a)-[:E*]->(b) RETURN b LIMIT 5", { ms: 3000 }).rows.length, 5);
  });
});

// 화면 자료와 같은 모양의 작은 예
const D = {
  phases: [{ id: "p", title: "주문" }],
  nodes: [
    { id: "pay", kind: "decision", phase: "p", title: "결제가 됐나요?", tasks: ["T1"] },
    { id: "end", kind: "end", phase: "p", title: "끝" },
  ],
  edges: [{ from: "pay", to: "end", label: "예" }],
  tasks: { T1: { v: "차이", title: "환불", say: "돈을 돌려준다", note: "", ev: ["src/pay/refund.js:3"] } },
  folders: [{ id: "pay", say: "결제", files: ["src/pay/refund.js"], uses: [] }],
  routes: [{ path: "/refund", in: ["src/pay/refund.js:3"], out: [] }],
  signals: [],
};
const V = {
  wiki: [],
  x: {
    files: ["src/pay/refund.js"],
    folders: [{ id: "pay", area: "pay", label: "pay", files: [0] }],
    fns: [
      { n: "refundOrder", f: 0, a: 2, b: 4, c: 0, cells: ["pay"] },
      { n: "log", f: 0, a: 5, b: 5, c: 0 },
    ],
    calls: [[0, 1, 0, 3]],
    src: { 0: "// 산 사람에게 돈을 돌려줌\nfunction refundOrder(id) {\n  return log(id);\n}\nfunction log(x) {}\n" },
  },
};
describe("찾기", () => {
  test("이름을 나누고 한글은 두 글자씩 본다", () => {
    assert.deepEqual(tokens("cartTotal HTTPServer 환불요청"), [
      "cart",
      "total",
      "carttotal",
      "http",
      "server",
      "httpserver",
      "환불",
      "불요",
      "요청",
    ]);
  });
  test("글자로 찾기: 이름, 설명, 코드", () => {
    const L = docs(D, V),
      W = words(L),
      top = (s) => L[W(s)[0]?.i]?.title;
    assert.equal(top("refundOrder"), "refundOrder");
    assert.equal(top("order refund"), "refundOrder");
    assert.equal(top("산 사람"), "refundOrder");
    assert.equal(top("/refund"), "/refund");
    assert.equal(W("없는말뿐").length, 0);
  });
  test("뜻 순위와 합치기", () => {
    const o = near(Int8Array.from([127, 0, 0, 127, 90, 90]), [1, 0.1], [4, 5, 6]);
    assert.deepEqual(
      o.map((x) => x.i),
      [4, 6, 5],
    );
    assert.deepEqual(
      mix([{ i: 1 }, { i: 2 }], [{ i: 2 }, { i: 3 }], [{}, {}, {}, {}]).map((x) => [x.i, x.w, x.m]),
      [
        [2, 2, 1],
        [1, 1, undefined],
        [3, undefined, 2],
      ],
    );
    assert.deepEqual([...unpack(Buffer.from(Int8Array.from([-127, 5]).buffer).toString("base64"))], [-127, 5]);
  });
  test("그래프: 칸, 작업, 폴더, 함수, API가 이어진다", () => {
    const W = world(D, V),
      f = (s) => cypher(W, s).rows.map((x) => Object.values(x));
    assert.deepEqual(
      f("MATCH (c:칸)-[:DOES]->(t:작업 {verdict:'차이'})-[:CODE]->(f:함수) RETURN c.name, t.id, f.name"),
      [["결제가 됐나요?", "T1", "refundOrder"]],
    );
    assert.deepEqual(
      f("MATCH (g:Folder)-[:CONTAINS*2]->(f:Function)-[c:CALLS]->(h) RETURN g.name, f.line, h.name, c.how, c.line"),
      [["pay", 2, "log", "직접", 3]],
    );
    assert.deepEqual(f("MATCH (a:Api)<-[:RECEIVES]-(f) RETURN a.name, f.name"), [["/refund", "refundOrder"]]);
    assert.deepEqual(f("MATCH (a:Cell)-[e:NEXT]->(b) RETURN a.id, e.label, e.proved, b.id"), [
      ["pay", "예", true, "end"],
    ]);
  });
  const model = path.join(path.dirname(fileURLToPath(import.meta.url)), "../meaning/model/.ready");
  test(
    "뜻으로 찾기: 글자가 하나도 겹치지 않아도 찾는다",
    { skip: !existsSync(model) && "모델을 아직 받지 않음(node scripts/meaning.mjs prepare)" },
    async () => {
      const { embed, pack, DIM } = await import("../scripts/meaning.mjs"),
        t = ["cancel the order and give the money back", "resize an image", "sort numbers in a list"],
        p = await pack(t, null),
        v = unpack(p.v);
      assert.equal(v.length, 3 * DIM);
      for (const [s, i] of [
        ["환불", 0],
        ["사진 크기 바꾸기", 1],
        ["숫자를 차례대로 놓기", 2],
      ])
        assert.equal(near(v, (await embed([s]))[0], [0, 1, 2])[0].i, i, s);
    },
  );
  test("뜻을 잴 글이 있는 것만 뜻으로 찾는다", () => {
    const L = docs(D, V);
    assert.ok(meanRows(L).every((i) => L[i].mean));
    assert.ok(L.some((d) => d.kind === "파일" && !d.mean));
  });
});

test("ask.mjs: --in이 없으면 새 이름과 예전 이름의 결과 폴더에서 가장 최근 것을 쓴다", () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "spec-atlas-ask-")),
    J = (x) => JSON.stringify(x).replace(/</g, "\\u003c"),
    page = `<script id="data" type="application/json">${J(D)}</script><script id="view" type="application/json">${J(V)}</script>`;
  const put = (top, sec) => {
      const f = path.join(home, top, "a", "system.html");
      mkdirSync(path.dirname(f), { recursive: true });
      writeFileSync(f, page);
      utimesSync(f, sec, sec);
    },
    ask = () =>
      spawnSync(
        process.execPath,
        [
          path.join(path.dirname(fileURLToPath(import.meta.url)), "../scripts/ask.mjs"),
          "cypher",
          "MATCH (f:Function) RETURN count(f)",
        ],
        { encoding: "utf8", env: { ...process.env, HOME: home, USERPROFILE: home } },
      );
  try {
    const none = ask();
    assert.equal(none.status, 1);
    assert.match(none.stderr, /결과 화면이 없음/);
    put("impl-verify-results", 1000);
    const old = ask();
    assert.equal(old.status, 0, old.stderr);
    assert.match(old.stdout, /^count\(f\)\n2\n/);
    assert.match(old.stderr, /impl-verify-results/);
    put("spec-atlas-results", 2000);
    assert.match(ask().stderr, /spec-atlas-results/);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});
