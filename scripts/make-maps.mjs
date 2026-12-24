#!/usr/bin/env node
// 지도 전체를 한 번에 만듭니다: 모든 logic.json 검사 → 안쪽 지도 → 전체 지도 → 그림 → 결과 화면(system.html) → 누르기 시험.
// 사용법: node make-maps.mjs <작업 폴더>/maps.json [--no-check-browser]
// maps.json (경로는 이 파일 기준):
// { "view":"system.html", "out":"map.html", "overview":"logic.json", "inside":{"노드 id":"in-x.json"}, "target":"대상 폴더", "docs":"명세 폴더",
//   "spec":"spec", "coverage":"coverage.json", "verdicts":"verdicts.json", "ids":["K01"], "functions":{"노드 id":["src/a.ts"]} }
// overview, out 말고는 생략할 수 있습니다. 검사가 하나라도 실패하면 지도를 만들지 않습니다.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const file = process.argv[2]; if (!file) { process.stderr.write("사용법: node make-maps.mjs <maps.json>\n"); process.exit(2); }
const base = path.dirname(path.resolve(file)), here = path.dirname(fileURLToPath(import.meta.url)), m = JSON.parse(readFileSync(file, "utf8")), p = (f) => path.resolve(base, f);
const run = (script, a) => new Promise((ok) => { const c = spawn(process.execPath, [path.join(here, script), ...a]); let o = ""; c.stdout.on("data", (d) => (o += d)); c.stderr.on("data", (d) => (o += d)); c.on("close", (code) => ok({ code, o: o.trim() })); });
const o = (k, v) => (v ? [k, p(v)] : []);
const show = (name, r) => process.stdout.write(`[${name}] ${r.o.replace(/\n/g, "\n  ")}\n`);
const inside = Object.entries(m.inside ?? {}), html = (id) => p(m.out).replace(/\.html$/, `.in-${id}.html`);

if (m.target) { const r = spawnSync("git", ["-C", p(m.target), "rev-parse", "--short", "HEAD"], { encoding: "utf8" }), head = r.status === 0 ? r.stdout.trim() : null;
  if (head) for (const f of [m.overview, ...Object.values(m.inside ?? {})]) { const c = JSON.parse(readFileSync(p(f), "utf8")).commit; if (c && !head.startsWith(c) && !c.startsWith(head)) { process.stderr.write(`${f}의 커밋 ${c}가 대상 ${head}와 다름. move-logic.mjs로 옮길 것\n`); process.exit(1); } } }

const common = [...o("--target", m.target), ...o("--docs", m.docs)];
const checks = await Promise.all([run("check-logic.mjs", [p(m.overview), ...common, ...o("--spec", m.spec), ...(m.ids ? ["--ids", m.ids.join(",")] : [])]), ...inside.map(([id, f]) => run("check-logic.mjs", [p(f), ...common, ...(m.functions?.[id] ? ["--functions", m.functions[id].join(",")] : [])]))]);
["전체", ...inside.map(([id]) => id)].forEach((n, i) => show(`검사 ${n}`, checks[i]));
if (checks.some((c) => c.code)) process.exit(1);
const ids = new Set(JSON.parse(readFileSync(p(m.overview), "utf8")).nodes.map((n) => n.id));
for (const [id] of inside) if (!ids.has(id)) { process.stderr.write(`전체 지도에 없는 노드: ${id}\n`); process.exit(1); }

const png = (f) => ["--png", f.replace(/\.html$/, ".png")];
const ins = await Promise.all(inside.map(([id, f]) => run("build-map.mjs", [p(f), "--out", html(id), ...o("--target", m.target), ...png(html(id))])));
inside.forEach(([id], i) => show(`안쪽 ${id}`, ins[i]));
const over = await run("build-map.mjs", [p(m.overview), "--out", p(m.out), ...o("--spec", m.spec), ...o("--coverage", m.coverage), ...o("--verdicts", m.verdicts), ...(inside.length ? ["--inside", inside.map(([id]) => `${id}=${html(id)}`).join(",")] : []), ...png(p(m.out))]);
show("전체", over);
let bad = [...ins, over].some((r) => r.code);
const view = p(m.view ?? "system.html");
if (!bad) { const v = await run("build-view.mjs", [path.resolve(file)]); show("결과 화면", v); bad = !!v.code; }

// 실제 브라우저에서 안쪽 지도를 열고 닫아 봄
const chrome = [process.env.CHROME_PATH, "C:/Program Files/Google/Chrome/Application/chrome.exe", "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/usr/bin/google-chrome", "/usr/bin/chromium"].find((f) => f && existsSync(f));
if (inside.length && existsSync(p(m.out)) && !process.argv.includes("--no-check-browser")) {
  if (!chrome) process.stdout.write("[누르기 시험] 못 함: Chrome 없음\n");
  else {
    const goto = Object.fromEntries(inside.map(([id, f]) => [id, JSON.parse(readFileSync(p(f), "utf8")).nodes.filter((n) => n.goto).map((n) => [n.id, n.goto[0]])]));
    for (const [id, g] of Object.entries(goto)) for (const [n, t] of g) if (!m.inside[t]) { process.stdout.write(`문제: ${id}의 ${n}이 없는 안쪽 지도 ${t}로 이동함\n`); bad = true; }
    const t = `<script>addEventListener("load",async()=>{const out=[],w=()=>new Promise(r=>setTimeout(r,400)),ck=(d,id)=>d.querySelector('[data-n="'+id+'"]').dispatchEvent(new d.defaultView.MouseEvent("click",{bubbles:true})),fr=()=>document.querySelector("iframe");try{for(const [id,g] of Object.entries(${JSON.stringify(goto)})){ck(document,id);document.querySelector('#card [data-open="'+id+'"]').click();await w();if(!fr().contentDocument.querySelector("h1"))throw Error(id+" 열리지 않음");for(const [n,to] of g){const t0=fr();ck(t0.contentDocument,n);t0.contentDocument.querySelector('[data-open="'+to+'"]').click();await w();if(fr()===t0)throw Error(n+" 이동 안 됨");}document.querySelector("#bk").click();if(fr())throw Error(id+" 닫히지 않음");clear();out.push(id)}document.title="OK:"+out.join(",")}catch(e){document.title="FAIL:"+e.message}document.body.innerHTML=""})</scr` + `ipt>`;
    const dir = mkdtempSync(path.join(os.tmpdir(), "map-click-")), f = path.join(dir, "t.html");
    writeFileSync(f, readFileSync(p(m.out), "utf8").replace(/<\/body><\/html>\s*$/, () => `${t}</body></html>`));
    const r = spawnSync(chrome, ["--headless", "--disable-gpu", `--user-data-dir=${dir}/p`, "--virtual-time-budget=20000", "--dump-dom", pathToFileURL(f).href], { encoding: "utf8", timeout: 60000, maxBuffer: 1 << 28 });
    const res = /<title>((?:OK|FAIL):[^<]*)/.exec(r.stdout ?? "")?.[1] ?? "FAIL:응답 없음"; if (!res.startsWith("OK")) bad = true;
    process.stdout.write(`[누르기 시험] ${res}\n`); try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
  }
}
// 결과 화면의 모든 칸과 폴더를 눌러 보고 글자가 상자를 넘는지 확인
if (!bad && chrome && !process.argv.includes("--no-check-browser")) {
  const t = `<script>setTimeout(async()=>{const bad=[],w=(t)=>new Promise(r=>setTimeout(r,t)),q=s=>document.querySelector(s),over=(sel,box,pad)=>document.querySelectorAll("#cv "+sel).forEach(g=>{const b=g.querySelector(box).getBBox();g.querySelectorAll("text").forEach(t=>{if(t.getBBox().width>b.width-pad)bad.push("글자 넘침 "+t.textContent)})});try{await w(200);over(".n",".bx",4);for(const n of D.nodes){location.hash="n:"+n.id;await w(30);if(!q("#side h2")||!q("#side h2").textContent.includes(n.title)||!q("#cv .n.on"))bad.push("칸 "+n.id)}for(const p of D.phases){location.hash="p:"+p.id;await w(30)}if(V.graph){location.hash="code";await w(100);over(".f","rect",4);for(const f of D.folders){location.hash="g:"+f.id;await w(30);if(document.querySelectorAll("#cv .ln.use").length!==f.uses.length)bad.push("폴더 "+f.id)}}}catch(e){bad.push(e.message)}document.title=(bad.length?"FAIL:"+bad.slice(0,8).join(" | "):"OK:칸 "+D.nodes.length+", 폴더 "+(V.graph?D.folders.length:0));document.body.innerHTML=""},100)</scr` + `ipt>`;
  const dir = mkdtempSync(path.join(os.tmpdir(), "view-click-")), f = path.join(dir, "t.html"); writeFileSync(f, readFileSync(view, "utf8").replace(/<\/body><\/html>\s*$/, () => `${t}</body></html>`));
  const r = spawnSync(chrome, ["--headless", "--disable-gpu", "--window-size=1440,900", "--force-prefers-reduced-motion", `--user-data-dir=${dir}/p`, "--virtual-time-budget=60000", "--dump-dom", pathToFileURL(f).href], { encoding: "utf8", timeout: 90000, maxBuffer: 1 << 28 });
  const res = /<title>((?:OK|FAIL):[^<]*)/.exec(r.stdout ?? "")?.[1] ?? "FAIL:응답 없음"; if (!res.startsWith("OK")) bad = true;
  process.stdout.write(`[결과 화면 시험] ${res}\n`); try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch {}
}
process.stdout.write(bad ? "확인할 문제 있음\n" : `완료: ${view}\n`); process.exitCode = bad ? 1 : 0;
