#!/usr/bin/env node
// GitNexus가 만든 색인에서 함수, 조건, 호출을 꺼냅니다. AI가 코드를 전부 읽지 않아도 됩니다.
// GitNexus는 이 스킬에 들어 있지 않습니다(PolyForm Noncommercial). 설치는 사용자 승인을 받고, 임시 폴더에 합니다.
//   npm install gitnexus@1.6.12      → <폴더>/node_modules/gitnexus/dist/cli/index.js 가 --cli 값
//
// 색인:   node code-graph.mjs index  <대상 복사본> --cli <index.js> --home <색인 등록 폴더>
// 뼈대:   node code-graph.mjs show   <대상> --cli .. --home .. --files a.ts,b.ts [--only 함수,함수] [--draft 폴더]
// 호출:   node code-graph.mjs callers <대상> --cli .. --home .. --names 함수,함수
// 빠짐:   node code-graph.mjs verify <대상> --cli .. --home .. --maps in-a.json,in-b.json
// index는 대상 안에 .gitnexus 폴더를 만듭니다. 사용자의 원본이 아니라 받아 둔 복사본에만 씁니다.
// verify는 지도에 나온 함수의 조건 가운데 어느 노드의 근거 줄에도 없는 것을 찾습니다. 빠진 것이 모두 잘못은 아닙니다(보조 조건은 묶을 수 있음).
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const [mode, root, ...rest] = process.argv.slice(2);
const opt = (n) => { const i = rest.indexOf(n); return i < 0 ? null : rest[i + 1]; };
const list = (s) => (s ?? "").split(",").map((x) => x.trim()).filter(Boolean);
const cli = opt("--cli"), home = opt("--home");
if (!["index", "show", "callers", "verify"].includes(mode) || !root || !cli || !home) { process.stderr.write("사용법: node code-graph.mjs index|show|callers|verify <대상> --cli <index.js> --home <폴더> ...\n"); process.exit(2); }
const env = { ...process.env, GITNEXUS_HOME: path.resolve(home) }, repo = `m-${path.basename(path.resolve(root))}-${createHash("sha1").update(path.resolve(root).toLowerCase()).digest("hex").slice(0, 8)}`;
const die = (m) => { process.stderr.write(`${m}\n`); process.exit(2); };

if (mode === "index") {
  mkdirSync(home, { recursive: true });
  const r = spawnSync(process.execPath, [cli, "analyze", path.resolve(root), "--index-only", "--pdg", "--skip-fts", "--name", repo], { env, encoding: "utf8", maxBuffer: 1 << 28 });
  const o = `${r.stdout}${r.stderr}`; if (r.status) die(o.slice(-1500));
  process.stdout.write(`${/[\d,]+ nodes \|.*flows/.exec(o)?.[0] ?? "색인 완료"}\n`); if (/whole flows are MISSING/.test(o)) process.stdout.write("참고: GitNexus의 실행 흐름 목록은 상한 때문에 일부가 빠짐. 이 스크립트는 그 목록을 쓰지 않음\n");
  process.exit(0);
}
// 표의 칸에는 | 가 들어갈 수 있는 원문을 넣지 않고 id, 줄, 종류만 받음
const LIMIT = 20000;
const query = (cy) => new Promise((ok) => { const c = spawn(process.execPath, [cli, "cypher", "-r", repo, "-l", String(LIMIT), cy], { env }); let o = "", e = ""; c.stdout.setEncoding("utf8").on("data", (d) => (o += d)); c.stderr.setEncoding("utf8").on("data", (d) => (e += d)); c.on("close", () => { let j; try { j = JSON.parse(o); } catch { die(`조회 실패: ${(o + e).slice(-600)}`); } if (j.error) die(`조회 실패: ${j.error}`); if (!j.markdown) return ok([]); const rows = j.markdown.split("\n").slice(2).filter(Boolean).map((l) => l.replace(/^\| ?| ?\|$/g, "").split(" | ").map((s) => s.trim())); if (rows.length >= LIMIT) die("결과가 상한에 걸림. 파일을 나눠 조회할 것"); ok(rows); }); });
const q = (s) => `'${s.replace(/\\/g, "/").replace(/'/g, "\\'")}'`;
const src = {}; const line = (f, n) => (src[f] ??= readFileSync(path.join(root, f), "utf8").split(/\r?\n/))[n - 1] ?? "";

if (mode === "callers") {
  const names = list(opt("--names")); if (!names.length) die("--names가 필요함");
  const rows = await query(`MATCH (a)-[r:CodeRelation]->(b) WHERE r.type='CALLS' AND b.name IN [${names.map(q).join(",")}] RETURN DISTINCT b.name AS n, b.filePath AS bf, a.name AS a, a.filePath AS f`);
  for (const n of names) { const h = rows.filter((r) => r[0] === n), t = h.filter((r) => /\.(test|spec)\./.test(r[3])), p = h.filter((r) => !t.includes(r)); process.stdout.write(`${n}: 실제 코드 ${p.length}곳${p.length ? ` (${p.slice(0, 6).map((r) => `${r[2]} ${r[3]}`).join(", ")})` : ""}, 시험 ${t.length}곳${!p.length ? "  ← 실제 호출을 찾지 못함" : ""}\n`); }
  process.stdout.write("참고: 인자로 넘긴 함수나 동적 호출은 빠질 수 있음. 0곳이면 outline.mjs --calls로 한 번 더 확인\n");
  process.exit(0);
}

const maps = mode === "verify" ? list(opt("--maps")).map((f) => [f, JSON.parse(readFileSync(f, "utf8"))]) : [];
const files = mode === "show" ? list(opt("--files")) : [...new Set(maps.flatMap(([, L]) => L.nodes.flatMap((n) => (n.evidence ?? []).map((e) => /^([^:]+):\d/.exec(e)?.[1]).filter(Boolean))))];
if (!files.length) die("대상 파일이 없음");
const F = `[${files.map(q).join(",")}]`;
const [blocks, edges, fns] = await Promise.all([
  query(`MATCH (b:BasicBlock) WHERE b.filePath IN ${F} RETURN b.id AS id, b.startLine AS s, b.endLine AS e`),
  query(`MATCH (a:BasicBlock)-[r:CodeRelation]->(b:BasicBlock) WHERE r.type='CFG' AND a.filePath IN ${F} RETURN a.id AS a, b.id AS b, r.reason AS k`),
  Promise.all(["Function", "Method"].map((t) => query(`MATCH (n:${t}) WHERE n.filePath IN ${F} RETURN n.name AS n, n.filePath AS f, n.startLine AS s, n.endLine AS e`))).then((x) => x.flat()),
]);
if (!blocks.length) die("색인에 조건 정보가 없음. index를 먼저 실행했는지, 파일 경로가 맞는지 확인");
// 블록 id: BasicBlock:<파일>:<함수 줄>:<칸>:<번호>. 번호 0은 입구, 1은 출구
const regions = new Map(), B = {};
for (const [id, s, e] of blocks) { const m = /^BasicBlock:(.+):(\d+):(\d+):(\d+)$/.exec(id); if (!m) continue; const k = `${m[1]}:${m[2]}:${m[3]}`; const b = (B[id] = { id, f: m[1], s: +s, e: +e, no: +m[4], out: [] }); if (!regions.has(k)) regions.set(k, { f: m[1], at: +m[2], blocks: [] }); regions.get(k).blocks.push(b); }
for (const [a, b, k] of edges) if (B[a] && B[b]) B[a].out.push({ to: B[b], k });
for (const r of regions.values()) { r.end = Math.max(...r.blocks.map((b) => b.e)); const c = fns.filter((x) => x[1] === r.f && Math.abs(+x[2] - r.at) <= 1).sort((x, y) => Math.abs(+x[2] - r.at) - Math.abs(+y[2] - r.at) || Math.abs(+x[3] - r.end) - Math.abs(+y[3] - r.end)); r.name = c[0]?.[0] ?? `(이름 없음 ${r.at}줄)`; r.blocks.sort((x, y) => x.s - y.s || x.no - y.no); }
const isCond = (b) => b.out.some((o) => o.k === "cond-true" || o.k === "cond-false") || (b.out.length > 1 && b.out.some((o) => /loop|case|switch/.test(o.k)));
const text = (b) => line(b.f, b.s).trim(), stops = (b) => /\b(return|throw)\b/.test(text(b)) && b.out.every((o) => o.to.no === 1 || /return|throw/.test(o.k));
const sorted = [...regions.values()].sort((a, b) => files.indexOf(a.f) - files.indexOf(b.f) || a.at - b.at);

if (mode === "show") {
  const only = list(opt("--only")), dir = opt("--draft"); if (dir) mkdirSync(dir, { recursive: true });
  let last = "";
  for (const r of sorted) {
    if (only.length && !only.includes(r.name)) continue;
    const conds = r.blocks.filter(isCond); if (!only.length && !conds.length) continue;
    if (r.f !== last) process.stdout.write(`${(last = r.f)}\n`);
    process.stdout.write(`  ${r.at}-${r.end} ${r.name}: 조건 ${conds.length}\n`);
    for (const c of conds) { const y = c.out.find((o) => o.k === "cond-true")?.to; process.stdout.write(`    ${c.s}: ${text(c).slice(0, 150)}${y && y.s !== c.s ? `  → 참이면 ${y.s}줄` : ""}\n`); }
    if (!dir) continue;
    // 초안: 조건은 판단, 이어진 문장은 하나의 처리로 묶음. 제목은 코드 그대로이므로 쉬운 말로 바꿔야 함
    const L = { title: `${r.name} 초안`, intro: "자동으로 뽑은 뼈대입니다.", basis: "code", lanes: [{ id: "stop", title: "멈추는 곳" }, { id: "main", title: r.name, sub: path.basename(r.f) }], phases: [{ id: "a", title: "흐름" }], nodes: [], edges: [] };
    const inn = {}; for (const b of r.blocks) for (const o of b.out) (inn[o.to.id] ??= []).push(b);
    const head = {}; for (const b of r.blocks) { const p = inn[b.id] ?? []; head[b.id] = p.length === 1 && b.no > 1 && !isCond(b) && !stops(b) && !isCond(p[0]) && p[0].no > 1 ? head[p[0].id] ?? p[0].id : b.id; }
    const groups = {}; for (const b of r.blocks) if (b.no !== 1) (groups[head[b.id]] ??= []).push(b);
    const cut = (s) => (s.length > 22 ? `${s.slice(0, 21)}…` : s), ev = (g) => { const a = Math.min(...g.map((b) => b.s)), z = Math.max(...g.map((b) => b.e)); return `${r.f}:${a}${z > a ? `-${z}` : ""}`; };
    for (const [h, g] of Object.entries(groups)) { const b = B[h], c = g.some(isCond), out = g.at(-1).out.filter((o) => o.to.no !== 1); L.nodes.push({ id: `b${b.no}`, kind: b.no === 0 ? "start" : c ? "decision" : !out.length ? (/return (null|undefined|false|STOP|stop\()|return;|throw/.test(text(b)) ? "stop" : "end") : "process", lane: "main", phase: "a", title: cut(b.no === 0 ? r.name : text(b).replace(/^(\} else )?if \(/, "")), fn: r.name, evidence: [b.no === 0 ? `${r.f}:${r.at}` : ev(g)] }); if (L.nodes.at(-1).kind === "stop") L.nodes.at(-1).lane = "stop"; if (L.nodes.at(-1).kind !== "start") delete L.nodes.at(-1).fn;
      for (const o of out) { const t = `b${B[head[o.to.id]].no}`; if (t !== `b${b.no}` && !L.edges.some((e) => e.from === `b${b.no}` && e.to === t)) L.edges.push({ from: `b${b.no}`, to: t, kind: /back/.test(o.k) ? "back" : !c ? "main" : o.k === "cond-true" ? "no" : "yes", ...(c ? { label: o.k === "cond-true" ? "참" : "거짓" } : {}), evidence: [`${r.f}:${g.at(-1).s}`] }); } }
    const f = path.join(dir, `${r.name.replace(/[^\w가-힣-]/g, "_")}-${r.at}.json`); writeFileSync(f, `${JSON.stringify(L, null, 1)}\n`); process.stdout.write(`    초안: ${f}\n`);
  }
} else {
  for (const [f, L] of maps) {
    const ev = [...L.nodes.flatMap((n) => n.evidence ?? []), ...L.edges.flatMap((e) => e.evidence ?? [])].map((e) => /^([^:]+):(\d+)(?:-(\d+))?$/.exec(e)).filter(Boolean).map((m) => [m[1], +m[2], +(m[3] ?? m[2])]);
    // 근거가 하나라도 걸린 함수만 봄. 안쪽 함수가 있으면 가장 안쪽 것
    const inner = (file, a) => sorted.filter((r) => r.f === file && r.at <= a && r.end >= a).sort((x, y) => x.end - x.at - (y.end - y.at))[0];
    const touched = new Set(); for (const [file, a, z] of ev) for (let i = a; i <= z; i++) { const r = inner(file, i); if (r) touched.add(r); }
    let all = 0; const miss = [];
    for (const r of touched) for (const c of r.blocks.filter(isCond)) { all++; if (!ev.some(([file, a, z]) => file === r.f && a <= c.e && z >= c.s)) miss.push(`  ${r.f}:${c.s} ${r.name}: ${text(c).slice(0, 130)}`); }
    process.stdout.write(`${path.basename(f)}: 함수 ${touched.size}개, 조건 ${all}개 중 ${all - miss.length}개가 근거에 있음\n${miss.map((m) => `${m}\n`).join("")}`);
  }
}
