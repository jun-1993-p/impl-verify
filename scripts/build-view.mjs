#!/usr/bin/env node
// 기본 결과 화면(system.html)을 만듭니다: 큰 흐름 + 로직 지도 + 코드 연결 + 명세 차이와 실제 코드 + AI가 읽을 글과 JSON.
// 사용법: node build-view.mjs <작업 폴더>/maps.json   (보통은 make-maps.mjs가 부릅니다. map.html이 먼저 있어야 합니다)
// 출력 이름은 maps.json의 "view"(기본 system.html). 코드 연결은 target이 있을 때 나오며, flow(호출 색인)가 있으면 실제 호출을, 없으면 import(JS/TS, 파이썬)를 셉니다.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { codeLinks, layout } from "./code-links.mjs";
import { fileLinks } from "./flow.mjs";

const file = process.argv[2]; if (!file) { process.stderr.write("사용법: node build-view.mjs <maps.json>\n"); process.exit(2); }
const base = path.dirname(path.resolve(file)), here = path.dirname(fileURLToPath(import.meta.url)), p = (f) => path.resolve(base, f), j = (f) => JSON.parse(readFileSync(f, "utf8")), m = j(file), L = j(p(m.overview)), T = m.target ? p(m.target) : null, out = p(m.view ?? "system.html");
if (out === p(m.out)) { process.stderr.write("view와 out의 이름이 같음\n"); process.exit(2); }
const h = (x) => String(x ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]).replace(/`([^`]+)`/g, "<code>$1</code>");

// 작업과 판정
const spec = {}; if (m.spec) for (const x of j(p(path.join(m.spec, "index.json")))) spec[x.id] = j(p(path.join(m.spec, `${x.id}.json`)));
const vs = Object.fromEntries((m.verdicts ? j(p(m.verdicts)) : []).map((v) => [v.id, v])), str = (x) => (Array.isArray(x) ? x.map(str).join(" ") : typeof x === "string" ? x : "");
const tasks = Object.fromEntries([...new Set([...Object.keys(vs), ...Object.keys(spec), ...L.nodes.flatMap((n) => n.tasks ?? [])])].map((id) => [id, { v: vs[id]?.verdict ?? "", title: spec[id]?.title ?? L.tasks?.[id] ?? "", say: str(spec[id]?.process), note: str(vs[id]?.note), ev: vs[id]?.evidence ?? [], ...(vs[id]?.diff ? { diff: vs[id].diff } : {}) }]));
const nodes = L.nodes.map(({ id, kind, phase, lane, title, sub, detail, tasks, evidence }) => ({ id, kind, phase, lane, title, sub, detail, tasks, evidence }));

// 코드 연결. 폴더 설명은 logic.json의 folders, 없으면 그 폴더를 근거로 쓴 작업의 제목
let graph = null, folders = [], note = "대상 코드가 없어 코드 연결을 넣지 않음";
if (T) {
  const c = codeLinks(T, m.flow ? await fileLinks(p(m.flow)) : null), of = Object.fromEntries(Object.entries(c.folders).flatMap(([id, f]) => f.files.map((x) => [x, id]))), say = { ...L.folders };
  for (const t of Object.values(tasks)) for (const e of t.ev) { const g = of[e.replace(/:[\d-]+$/, "")]; if (g && t.title) say[g] ??= t.title; }
  folders = Object.entries(c.folders).map(([id, f]) => ({ id, say: say[id] ?? "", ...f, uses: c.links.filter((e) => e.a === id).map((e) => e.b), usedBy: c.links.filter((e) => e.b === id).map((e) => e.a) }));
  if (c.links.length) { graph = layout(c, say, L.areas); note = `폴더 ${folders.length}개, ${c.calls ? "호출로 이어진 연결" : "import 연결"} ${c.links.length}개, 겹침 ${graph.overlap}${c.missing ? `, 못 찾은 import ${c.missing}개` : ""}`; if (graph.overlap) process.exitCode = 1; }
  else { folders = []; note = `폴더 사이의 연결을 찾지 못해 코드 연결을 넣지 않음 (읽은 파일 ${c.files}개)`; }
}
// GitHub 주소와 커밋이 있을 때만 링크를 넣음
let repo = "", sha = ""; if (T) { const git = (...a) => { const r = spawnSync("git", ["-C", T, ...a], { encoding: "utf8" }); return r.status === 0 ? r.stdout.trim() : ""; }; sha = git("rev-parse", "HEAD"); const g = /github\.com[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(git("remote", "get-url", "origin")); if (sha && g) repo = `https://github.com/${g[1]}/${g[2]}/blob/${sha}/${git("rev-parse", "--show-prefix")}`; }
const code = {}; if (T) for (const e of new Set([...Object.values(tasks).flatMap((t) => t.ev), ...nodes.flatMap((n) => n.evidence ?? [])])) { const x = /^(.+):(\d+)(?:-(\d+))?$/.exec(e), f = x && path.resolve(T, x[1]); if (!f || !f.startsWith(T + path.sep) || !existsSync(f) || !statSync(f).isFile()) continue; const ls = readFileSync(f, "utf8").split(/\r?\n/), at = +x[2], to = +(x[3] ?? at), from = Math.max(1, at - 4); code[e] = { from, at, to, lines: ls.slice(from - 1, Math.min(to + 8, at + 60)) }; }

// build-map.mjs의 그림을 그대로 쓰고 색만 화면 변수로 바꿈(어두운 화면 대응)
const s0 = /<svg id="m" viewBox="0 0 (\d+) (\d+)"[^>]*>([\s\S]*?)<\/svg><\/div>/.exec(readFileSync(p(m.out), "utf8")); if (!s0) { process.stderr.write(`${m.out}에서 지도를 찾지 못함. build-map.mjs를 먼저 실행할 것\n`); process.exit(1); }
const X0 = 140, C = { "#57606a": "--main", "#1a7f37": "--ok", "#b35900": "--no", "#0969da": "--back", "#6e7781": "--unk", "#cf222e": "--diff", "#6e4b9e": "--none", "#faf6f2": "--l0", "#eef5fd": "--l1", "#f4f0fc": "--l2", "#ecf7f2": "--l3", "#fdf3f5": "--l4", "#f3f4f6": "--l5", "#8c959f": "--unk", "#424a53": "--ink", "#fff": "--on", "#eef1f4": "--bg" };
const svg = s0[3].replace(/<[^>]+>/g, (tag) => { const st = []; tag = tag.replace(/ (fill|stroke)="(#[0-9a-f]{3,6})"/g, (_, a, c) => { st.push(`${a}:${C[c] ? `var(${C[c]})` : c}`); return ""; }).replace('class="st"', 'class="st0"'); if (!st.length) return tag; return / style="/.test(tag) ? tag.replace(/ style="([^"]*)"/, (_, x) => ` style="${x};${st.join(";")}"`) : tag.replace(/(\/?>)$/, ` style="${st.join(";")}"$1`); });
const flow = `<svg viewBox="${X0} 0 ${s0[1] - X0} ${s0[2]}" data-w="${s0[1] - X0}" data-h="${s0[2]}" role="group" aria-label="시스템 흐름">${svg}</svg>`;
const inside = Object.fromEntries(Object.keys(m.inside ?? {}).map((k) => [k, readFileSync(p(m.out).replace(/\.html$/, `.in-${k}.html`), "utf8")]));

const BASIS = { spec: "명세에 적힌 로직입니다. 코드가 모든 분기에서 이대로 움직인다는 뜻은 아닙니다.", code: "현재 코드의 로직입니다.", both: "명세와 코드를 함께 그렸습니다. [명세만]은 코드에 없고 [코드만]은 명세에 없습니다." };
const D = { headline: L.headline ?? L.title, basis: L.basis, commit: sha.slice(0, 7), repo, phases: L.phases.map((x) => ({ id: x.id, title: x.title, say: x.say ?? "", aside: !!x.aside })), lanes: L.lanes, nodes, edges: L.edges.map(({ from, to, kind, label, inferred, only, proof, guess, evidence }) => ({ from, to, kind, proof, guess, label: (only ? (only === "spec" ? "[명세만] " : "[코드만] ") : "") + (label ?? ""), inferred, evidence: inferred ? evidence : undefined })), tasks, folders };

// AI와 화면 읽기 프로그램이 읽을 글
const K = { decision: "판단", stop: "멈춤", start: "시작", end: "끝", external: "외부", process: "처리" }, li = (a) => `<ul>\n${a.map((x) => `<li>${x}</li>`).join("\n")}\n</ul>`, codes = (a) => a.map((e) => `<code>${h(e)}</code>`).join(", ");
const flowText = (ns, es, all, tail) => { const by = Object.fromEntries(all.map((n) => [n.id, n])); return li(ns.map((n) => `${h(n.title)} [${K[n.kind]}]${n.sub ? " " + h(n.sub) : ""}${es.filter((e) => e.from === n.id).map((e) => ` → ${e.label ? h(e.label) + ": " : ""}${h(by[e.to].title)}${e.inferred ? " (추정)" : ""}${e.proof ? ` (코드의 길: ${h(e.proof)})` : e.guess ? ` (이름으로 짐작한 길: ${h(e.guess)})` : ""}${e.inferred && e.evidence?.length ? ` (읽고 이은 줄: ${codes(e.evidence)})` : ""}`).join(";")}${tail(n)}`)); };
const cnt = (v) => Object.values(tasks).filter((t) => t.v === v).length, V4 = ["일치", "차이", "미구현", "확인 불가"].filter(cnt), dt = (d) => [["명세", d.spec], ["코드", d.code], ["사실", d.fact]].filter((x) => x[1]).map((x) => `${x[0]}: ${h(x[1])}.`).join(" ");
const text = [`<h2>요약</h2>`, `<p>${h(D.headline)}. ${h(L.intro)}</p>`, `<p>${BASIS[L.basis] ?? ""}${sha ? ` 대상 커밋 ${sha.slice(0, 7)}.` : ""}</p>`, ...(V4.length ? [`<p>작업 ${Object.keys(tasks).length}개: ${V4.map((v) => `${v} ${cnt(v)}`).join(", ")}</p>`] : []), `<h2>흐름</h2>`,
  ...D.phases.flatMap((x) => [`<h3>${h(x.title)}</h3>`, ...(x.say ? [`<p>${h(x.say)}</p>`] : []), flowText(nodes.filter((n) => n.phase === x.id), D.edges, nodes, (n) => (n.tasks?.length ? ` (작업 ${n.tasks.map(h).join(", ")})` : "") + (n.evidence?.length ? ` 근거: ${codes(n.evidence)}` : ""))]),
  ...(Object.keys(tasks).length ? [`<h2>작업</h2>`, li(Object.entries(tasks).map(([id, t]) => `${h(id)} ${h(t.title)}${t.v ? `: <b>${t.v}</b>.` : ""} ${t.diff ? dt(t.diff) : h(t.note)}${t.ev.length ? ` 근거: ${codes(t.ev)}` : ""}`))] : []),
  ...(folders.length ? [`<h2>코드 연결 (폴더 → 그 폴더가 쓰는 폴더)</h2>`, li(folders.map((x) => `<code>${h(x.id)}</code>${x.say ? " " + h(x.say) + "," : ""} 파일 ${x.files.length}개${x.uses.length ? " → " + x.uses.map(h).join(", ") : ""}`))] : []),
  ...(Object.keys(inside).length ? [`<h2>함수 단위 흐름</h2>`, ...Object.entries(m.inside).flatMap(([id, f]) => { const x = j(p(f)); return [`<h3>${h(nodes.find((n) => n.id === id).title)}</h3>`, flowText(x.nodes, x.edges, x.nodes, (n) => `${n.fn ? ` <code>${h(n.fn)}</code>` : ""}${n.evidence?.length ? " " + codes(n.evidence) : ""}`)]; })] : [])].join("\n");
const J = (x) => JSON.stringify(x).replace(/</g, "\\u003c"), rows = "{\n" + Object.entries(D).map(([k, x]) => `${JSON.stringify(k)}:` + (Array.isArray(x) ? "[\n" + x.map(J).join(",\n") + "\n]" : k === "tasks" ? "{\n" + Object.entries(x).map(([a, b]) => JSON.stringify(a) + ":" + J(b)).join(",\n") + "\n}" : J(x))).join(",\n") + "\n}";
const fill = { TITLE: h(L.title), TEXT: text, DATA: rows, VIEW: J({ flow, graph, code, inside }) };
writeFileSync(out, readFileSync(path.join(here, "view.html"), "utf8").replace(/__(TITLE|TEXT|DATA|VIEW)__/g, (_, k) => fill[k]));
process.stdout.write(`화면 저장: ${out}\n코드 연결: ${note}\n`);
if (!L.headline || L.phases.some((x) => !x.say)) process.stdout.write("주의: headline이나 단계의 say가 비어 있음. 큰 흐름이 제목만 나옴\n");
