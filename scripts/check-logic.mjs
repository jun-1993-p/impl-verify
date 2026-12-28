#!/usr/bin/env node
// logic.json의 구조와 근거를 검사합니다. 형식은 references/logic-schema.md.
// 사용법: node check-logic.mjs <logic.json> [--spec <extract-spec 출력>] [--target <대상 폴더>] [--docs <명세 폴더>] [--ids "K01,K02"] [--functions "src/a.ts,..."]
// 문제가 있으면 종료 코드 1. 주의만 있으면 0.
// --ids: 작업 JSON이 없어 index.json에 없는 작업 ID. 지도에 빠지지 않았는지 함께 봅니다.
// 한계: 근거의 위치가 있는지만 봅니다. 그 문장이나 코드가 흐름과 맞는지는 사람이 읽어야 합니다.
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const opt = (n) => {
  const i = args.indexOf(n);
  return i === -1 ? null : args[i + 1];
};
const file = args[0];
if (!file || file.startsWith("--")) {
  process.stderr.write(
    '사용법: node check-logic.mjs <logic.json> [--spec 폴더] [--target 폴더] [--docs 폴더] [--ids "K01,K02"]\n',
  );
  process.exit(2);
}
const L = JSON.parse(readFileSync(file, "utf8"));
const specDir = opt("--spec"),
  roots = [opt("--target"), opt("--docs")].filter(Boolean).map((r) => path.resolve(r));
const problems = [],
  notes = [];
const bad = (m) => problems.push(m);

const spec = {};
if (specDir)
  for (const i of JSON.parse(readFileSync(path.join(specDir, "index.json"), "utf8")))
    spec[i.id] = JSON.parse(readFileSync(path.join(specDir, `${i.id}.json`), "utf8"));
const links = new Set();
for (const o of Object.values(spec))
  for (const l of [...(o.outgoing ?? []), ...(o.incoming ?? [])])
    links.add(`${l.sender ?? o.id}>${l.receiver ?? o.id}`);

for (const k of ["lanes", "phases", "nodes", "edges"])
  if (!Array.isArray(L[k]) || !L[k].length) {
    process.stdout.write(`문제: ${k} 배열이 없거나 비어 있음\n`);
    process.exit(1);
  }
if (!["spec", "code", "both"].includes(L.basis)) bad(`basis는 spec, code, both 중 하나여야 함: ${L.basis}`);

function uniq(list, name) {
  const s = new Set();
  for (const x of list) {
    if (!x.id) bad(`${name}: id 없음`);
    if (s.has(x.id)) bad(`${name}: 중복 id ${x.id}`);
    s.add(x.id);
  }
  return s;
}
const lanes = uniq(L.lanes, "lanes"),
  phases = uniq(L.phases, "phases"),
  ids = uniq(L.nodes, "nodes");

function checkEvidence(where, list) {
  for (const ev of list) {
    let m;
    if ((m = /^spec:([^>.]+)>(.+)$/.exec(ev))) {
      if (!specDir) bad(`${where}: "${ev}"를 확인하려면 --spec이 필요함`);
      else if (!links.has(`${m[1]}>${m[2]}`)) bad(`${where}: 명세에 없는 전달 "${ev}"`);
    } else if ((m = /^spec:([^>.]+)\.(\w+)$/.exec(ev))) {
      const v = spec[m[1]]?.[m[2]];
      if (!specDir) bad(`${where}: "${ev}"를 확인하려면 --spec이 필요함`);
      else if (v == null || v.length === 0) bad(`${where}: 명세에 없는 항목 "${ev}"`);
    } else if ((m = /^(.+):(\d+)(?:-(\d+))?$/.exec(ev))) {
      const f = roots
        .map((r) => [r, path.resolve(r, m[1])])
        .find(([r, p]) => p.startsWith(r + path.sep) && existsSync(p) && statSync(p).isFile())?.[1];
      if (!roots.length) bad(`${where}: "${ev}"를 확인하려면 --target 또는 --docs가 필요함`);
      else if (!f) bad(`${where}: 없는 파일 "${ev}"`);
      else {
        const n = readFileSync(f, "utf8").split("\n");
        if (+m[2] < 1 || +(m[3] ?? m[2]) > n.length || +(m[3] ?? m[2]) < +m[2])
          bad(`${where}: 줄 번호 범위 밖 "${ev}"`);
        else if (!n[+m[2] - 1].trim()) bad(`${where}: 빈 줄을 가리킴 "${ev}"`);
      }
    } else bad(`${where}: 근거 형식 오류 "${ev}"`);
  }
}

const NK = new Set(["start", "process", "decision", "stop", "end", "external"]),
  EK = new Set(["main", "yes", "no", "back", "side"]);
const outs = {},
  ins = {};
let inferred = 0;
const seen = new Set();
for (const e of L.edges) {
  const w = `선 ${e.from}→${e.to}`;
  if (!ids.has(e.from) || !ids.has(e.to)) {
    bad(`${w}: 없는 노드를 가리킴`);
    continue;
  }
  if (e.from === e.to) bad(`${w}: 자기 자신으로 가는 선은 지원하지 않음`);
  if (seen.has(`${e.from}>${e.to}`)) bad(`${w}: 같은 선이 두 번 있음`);
  seen.add(`${e.from}>${e.to}`);
  if (!EK.has(e.kind)) bad(`${w}: 알 수 없는 kind "${e.kind}"`);
  if (e.only && (L.basis !== "both" || !["spec", "code"].includes(e.only)))
    bad(`${w}: only는 basis가 both일 때 spec 또는 code만 가능`);
  (outs[e.from] ??= []).push(e);
  (ins[e.to] ??= []).push(e);
  if (e.inferred) inferred++;
  else if (!e.evidence?.length) bad(`${w}: 근거 없음 (evidence를 적거나 inferred: true)`);
  checkEvidence(w, e.evidence ?? []);
}
const used = new Set();
// 함수 이름표가 근거 줄 안에 실제로 나오는지, 파일의 함수가 지도에서 빠졌는지
const fnText = L.nodes.map((n) => `${n.fn ?? ""} ${n.detail ?? ""}`).join(" ");
let fnOk = 0;
for (const n of L.nodes)
  for (const f of (n.fn ?? "")
    .split(/[,·→]/)
    .map((s) => s.replace(/\(\)/, "").trim())
    .filter(Boolean)) {
    const txt = (n.evidence ?? [])
      .map((e) => {
        const m = /^(.+):(\d+)(?:-(\d+))?$/.exec(e);
        const p = m && roots.map((r) => path.resolve(r, m[1])).find((q) => existsSync(q));
        return p
          ? readFileSync(p, "utf8")
              .split("\n")
              .slice(m[2] - 1, m[3] ?? m[2])
              .join("\n")
          : "";
      })
      .join("\n");
    if (new RegExp(`\\b${f.split(".").at(-1)}\\b`).test(txt)) fnOk++;
    else bad(`노드 ${n.id}: 근거 줄에 함수 ${f}가 나오지 않음`);
  }
if (fnOk) notes.push(`함수 이름 ${fnOk}개가 근거 줄에서 확인됨`);
for (const f of (opt("--functions") ?? "").split(",").filter(Boolean)) {
  const p = path.resolve(roots[0], f);
  const all = [...readFileSync(p, "utf8").matchAll(/^\s*(?:export )?(?:async )?function (\w+)/gm)].map((m) => m[1]);
  const miss = all.filter((x) => !new RegExp(`\\b${x}\\b`).test(fnText));
  notes.push(
    `${f}: 함수 ${all.length}개 중 ${all.length - miss.length}개가 지도에 있음${miss.length ? " / 없음: " + miss.join(", ") : ""}`,
  );
}
for (const n of L.nodes) {
  const w = `노드 ${n.id}`;
  if (!NK.has(n.kind)) bad(`${w}: 알 수 없는 kind "${n.kind}"`);
  if (!lanes.has(n.lane)) bad(`${w}: 없는 레인 "${n.lane}"`);
  if (!phases.has(n.phase)) bad(`${w}: 없는 단계 "${n.phase}"`);
  if (!n.title) bad(`${w}: 제목 없음`);
  for (const t of n.tasks ?? []) used.add(t);
  if (["process", "decision"].includes(n.kind) && !n.tasks?.length && !n.evidence?.length)
    bad(`${w}: tasks나 evidence가 필요함`);
  checkEvidence(w, n.evidence ?? []);
  const o = outs[n.id] ?? [];
  if (n.kind === "decision") {
    if (o.length < 2) bad(`${w}: 판단인데 나가는 길이 ${o.length}개`);
    const blank = o.filter(
      (e) => !e.label && e.kind !== "side" && L.nodes.find((x) => x.id === e.to)?.kind !== "external",
    );
    if (blank.length) bad(`${w}: 답이 없는 선 → ${blank.map((e) => e.to).join(", ")}`);
  } else if (!o.length && !["stop", "end", "external"].includes(n.kind))
    bad(`${w}: 막다른 길 (끝이면 kind를 end나 stop으로)`);
}
// 시작점에서 닿는지
const q = L.nodes.filter((n) => n.kind === "start" || n.entry).map((n) => n.id),
  reach = new Set(q);
if (!L.nodes.some((n) => n.kind === "start")) bad("start 노드가 없음");
while (q.length)
  for (const e of outs[q.pop()] ?? [])
    if (!reach.has(e.to)) {
      reach.add(e.to);
      q.push(e.to);
    }
for (const n of L.nodes) if (!reach.has(n.id)) bad(`노드 ${n.id}: 시작점에서 도달할 수 없음 (입력이면 entry: true)`);

const all = [
  ...Object.keys(spec),
  ...(opt("--ids") ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
];
const missing = all.filter((i) => !used.has(i));
if (missing.length) bad(`지도에 빠진 작업 ${missing.length}개: ${missing.join(", ")}`);
if (all.length) for (const t of used) if (!all.includes(t)) bad(`명세에 없는 작업 ID: ${t}`);
if (L.nodes.length > 48) notes.push(`노드가 ${L.nodes.length}개. 40개 안팎으로 묶기를 권함`);
if (inferred) notes.push(`추정한 선 ${inferred}개. 지도에 흐린 점선으로 표시됨`);
if (!L.edges.some((e) => e.kind === "no" || e.kind === "back"))
  notes.push("실패나 되돌아가는 길이 하나도 없음. 빠뜨리지 않았는지 확인");

process.stdout.write(`노드 ${L.nodes.length}, 선 ${L.edges.length}, 작업 ${used.size}\n`);
for (const n of notes) process.stdout.write(`주의: ${n}\n`);
for (const p of problems) process.stdout.write(`문제: ${p}\n`);
process.stdout.write(problems.length ? `문제 ${problems.length}건\n` : "로직 검사 통과\n");
process.exitCode = problems.length ? 1 : 0;
