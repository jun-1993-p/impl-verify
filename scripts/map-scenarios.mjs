// 명세의 시험 시나리오를 대상 시험과 맞춰 커버리지를 셉니다.
// 사용법: node map-scenarios.mjs <대상 폴더> <extract-spec 출력 폴더> [--tests tests.json,...] [--out 파일.json]
// --tests를 주면(권장, 모든 언어) run-tests 결과에서 실제로 통과한 시험의 이름으로 맞춥니다. 실패하거나 건너뛴 시험은 세지 않습니다.
//   매개변수 이름(test_x[정상])과 시나리오가 똑같으면 짧은 이름도 맞춘 것으로 봅니다.
// --tests가 없으면 시험 소스에서 test("제목")을 찾습니다(JS/TS만).
//
// 작업마다 두 방법 중 하나로 맞춥니다.
// 1) cases.json: 작업 폴더의 cases.json 항목 수가 명세 시나리오 수와 같고, 시험 파일이 그 파일을 읽어
//    개수를 단언(cases.length, N)하거나 전 항목을 순회하면 전수로 봅니다. 순회는 자동 판정이라 사람 확인이 필요합니다.
// 2) 시험 이름: 시나리오 이름이 시험 제목에 들어 있는지 봅니다. 4글자 이상만 비교합니다. 한글 짧은 이름은 대부분 맞지 않습니다.
// 결과: 작업별 { total, covered, method, evidence, matched, unmatched, testFiles }
// check-verdicts.mjs의 scenarios {covered, total}에 그대로 옮깁니다.
// 주의: 이름이나 개수가 맞는다고 동작이 같다는 뜻은 아닙니다. 대응만 확인합니다.

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isTestFile, walkFiles } from "./junit.mjs";

const args = process.argv.slice(2);
const outIndex = args.indexOf("--out");
const outFile = outIndex === -1 ? null : args[outIndex + 1];
const testsIndex = args.indexOf("--tests"),
  testRuns =
    testsIndex === -1 ? null : args[testsIndex + 1].split(",").map((f) => JSON.parse(readFileSync(f.trim(), "utf8")));
if (testRuns?.some((r) => !r.cases)) {
  process.stderr.write("시험별 결과(cases)가 없는 파일이 있음. run-tests.mjs로 다시 실행할 것\n");
  process.exit(2);
}
const ranCases = testRuns?.flatMap((r) => r.cases) ?? [];
const positional = args.filter((a, i) => !a.startsWith("--") && args[i - 1] !== "--out" && args[i - 1] !== "--tests");
const [root, indexDir] = positional;
if (!root || !indexDir) {
  process.stderr.write("사용법: node map-scenarios.mjs <대상 폴더> <extract-spec 출력 폴더> [--out 파일.json]\n");
  process.exit(2);
}

const absRoot = path.resolve(root);
const index = JSON.parse(readFileSync(path.join(indexDir, "index.json"), "utf8"));

const norm = (s) => s.toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");

function* testFiles(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === "dist" || entry.name === ".git") continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* testFiles(p);
    else if (isTestFile(entry.name)) yield p;
  }
}

function titlesIn(dir) {
  const titles = [];
  const files = [];
  for (const f of testFiles(dir)) {
    files.push(path.relative(absRoot, f).replace(/\\/g, "/"));
    const text = readFileSync(f, "utf8");
    for (const m of text.matchAll(/\btest\(\s*(['"`])((?:(?!\1).)+)\1/g)) titles.push(m[2]);
  }
  return { titles, files };
}

// 방법 1(전수): 시험 파일이 cases.json을 읽고 assert.equal(cases.length, N)으로 개수를 단언하면,
// 명세 시나리오 N개를 그 파일이 전부 시험한다고 봅니다. 개수가 다르면 이 방법을 쓰지 않습니다.
// 개수 단언이 있으면 "개수 단언", 없고 cases 전체를 순회하는 루프만 있으면 "전체 순회"로 나눕니다.
// 전체 순회는 자동 판정이라 사람이 한 번 더 확인해야 합니다(보고서에 방법을 적습니다).
function casesCoverage(dir, total) {
  const casesFile = path.join(dir, "cases.json");
  if (!existsSync(casesFile)) return null;
  for (const f of testFiles(dir)) {
    const text = readFileSync(f, "utf8");
    if (!/cases\.json/.test(text)) continue;
    const rel = path.relative(absRoot, f).replace(/\\/g, "/");
    const m = /cases\.length,\s*(\d+)|len\(cases\)\s*==\s*(\d+)/.exec(text);
    if (m && Number(m[1] ?? m[2]) === total) {
      return { file: rel, line: text.slice(0, m.index).split("\n").length, method: "cases.json 개수 단언" };
    }
    const loop =
      /cases\.entries\(\)|for \(const [^)]*\bof (cases|rows)\b|for [\w, ()]+ in (enumerate\()?cases\b|parametrize\([^)\n]*\bcases\b/.exec(
        text,
      );
    if (loop) {
      return {
        file: rel,
        line: text.slice(0, loop.index).split("\n").length,
        method: "cases.json 전체 순회(자동 판정)",
      };
    }
  }
  return null;
}

// 시험이 구현과 다른 폴더에 있는 저장소(tests/pay/, tests/test_pay.py, src/test/java/.../pay/)도 찾습니다.
const allTests = [...walkFiles(absRoot)].filter(isTestFile);
function mirrored(folder) {
  const f = folder.replace(/^(src|lib|app)\//, "").replace(/\/$/, ""),
    leaf = f.split("/").at(-1);
  return allTests.filter(
    (t) =>
      /(^|\/)(tests?|__tests__|spec)\//.test(t) &&
      (t.includes(`/${f}/`) || new RegExp(`/(test_${leaf}|${leaf}[._-](test|spec))\\.[a-z]+$`).test(`/${t}`)),
  );
}
// 시험 이름이 소스에 그대로 없으면(제목을 코드로 조립) 줄을 지어내지 않고 비워 둡니다. 이때는 사람이 근거를 찾습니다.
function placeOf(c, files) {
  const names = [c.name, c.name.replace(/\[.*$/s, ""), c.name.split("/")[0], c.name.split(/ > | › /).at(-1)].filter(
    (n) => n.length >= 4,
  );
  for (const f of c.file ? [c.file] : files) {
    const L = readFileSync(path.join(absRoot, f), "utf8").split("\n");
    for (const n of names) {
      const k = L.findIndex((l) => l.includes(n) && /\b(test|it|def|func|void|fun|fn|should|specify)\b|@Test/i.test(l));
      if (k >= 0) return `${f}:${k + 1}`;
    }
  }
  return null;
}
function byRun(files, scenarios, folder) {
  const mine = ranCases.filter((c) =>
      c.file
        ? files.includes(c.file)
        : files.length && (!folder || `/${c.classname}`.endsWith(`/${folder.replace(/^(src|lib|app)\//, "")}`)),
    ),
    found = {},
    matched = [],
    unmatched = [];
  const parts = (c) =>
    [c.name, ...(/\[(.*)\]$/s.exec(c.name)?.slice(1) ?? []), ...c.name.split(/ > | › |\//)].map((s) =>
      norm(s.replace(/^test_?/i, "")),
    );
  for (const sc of scenarios) {
    const n = norm(sc),
      hits = mine.filter((c) => parts(c).some((p) => p === n || (n.length >= 4 && p.includes(n)))),
      ok = hits.find((c) => c.status === "pass");
    if (ok && !hits.some((c) => c.status === "fail")) {
      matched.push(sc);
      found[sc] = `${placeOf(ok, files) ?? `${ok.file ?? ok.classname} (줄을 찾지 못함)`} ${ok.name}`;
    } else unmatched.push(sc + (hits.some((c) => c.status === "fail") ? " (실패)" : hits.length ? " (건너뜀)" : ""));
  }
  return { matched, unmatched, found };
}

const out = {};
for (const item of index) {
  const cands = [
    item.folder ? path.join(absRoot, item.folder) : null,
    item.folder ? path.join(absRoot, "src", item.folder) : null,
  ].filter((d) => d && existsSync(d) && statSync(d).isDirectory());
  const dir = cands[0] ?? null;
  // 명세에 folder가 없으면(atlas.json) 저장소의 시험 전체에서 이름을 찾음
  const { titles, files } = dir ? titlesIn(dir) : item.folder ? { titles: [], files: [] } : titlesIn(absRoot);
  if (dir) for (const f of mirrored(item.folder)) if (!files.includes(f)) files.push(f);
  // Rust의 단위 시험은 구현 파일 안에 있어 파일 이름으로 찾을 수 없으므로, 실행 결과의 파일을 더함
  const own = item.folder?.replace(/^(src|lib|app)\//, "").replace(/\/$/, "");
  for (const { file: f } of ranCases)
    if (f?.endsWith(".rs") && !files.includes(f) && (!own || `/${f}`.includes(`/${own}/`) || f.endsWith(`/${own}.rs`)))
      files.push(f);
  const total = item.scenarios.length;

  let cc = dir ? casesCoverage(dir, total) : null;
  // 그 시험 파일이 실제로 전부 통과했을 때만 인정
  if (cc && testRuns) {
    const r = ranCases.filter((c) => c.file === cc.file);
    if (!r.length || r.some((c) => c.status !== "pass")) cc = null;
  }
  if (cc) {
    out[item.id] = {
      folder: item.folder,
      total,
      covered: total,
      method: cc.method,
      evidence: `${cc.file}:${cc.line}`,
      matched: item.scenarios,
      unmatched: [],
      testFiles: files,
    };
    continue;
  }

  if (testRuns) {
    const r = byRun(files, item.scenarios, item.folder ?? ""),
      ev = Object.values(r.found)
        .map((x) => /^\S+:\d+/.exec(x)?.[0])
        .find(Boolean);
    out[item.id] = {
      folder: item.folder,
      total,
      covered: r.matched.length,
      method: r.matched.length ? "통과한 시험 이름 대응" : null,
      ...(ev && { evidence: ev }),
      matched: r.matched,
      unmatched: r.unmatched,
      found: r.found,
      testFiles: files,
    };
    continue;
  }

  // 방법 2(이름): 시나리오 이름이 시험 제목에 그대로 들어 있는지 봅니다. 한글 짧은 이름은 대부분 맞지 않습니다.
  const normTitles = titles.map(norm);
  const matched = [];
  const unmatched = [];
  for (const sc of item.scenarios) {
    const ns = norm(sc);
    const hit = ns.length >= 4 && normTitles.some((t) => t.includes(ns) || (t.length >= 4 && ns.includes(t)));
    (hit ? matched : unmatched).push(sc);
  }
  out[item.id] = {
    folder: item.folder,
    total,
    covered: matched.length,
    method: matched.length ? "시험 이름 대응" : null,
    matched,
    unmatched,
    testFiles: files,
  };
}

const text = `${JSON.stringify(out, null, 2)}\n`;
if (outFile) writeFileSync(outFile, text);
else process.stdout.write(text);
