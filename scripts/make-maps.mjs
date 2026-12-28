#!/usr/bin/env node
// 지도 전체를 한 번에 만듭니다: 모든 logic.json 검사 → 안쪽 지도 → 전체 지도 → 그림 → 결과 화면(system.html) → 누르기 시험.
// 사용법: node make-maps.mjs <작업 폴더>/maps.json [--no-check-browser]
// maps.json (경로는 이 파일 기준):
// { "view":"system.html", "out":"map.html", "overview":"logic.json", "inside":{"노드 id":"in-x.json"}, "target":"대상 폴더", "docs":"명세 폴더",
//   "spec":"spec", "coverage":"coverage.json", "verdicts":"verdicts.json", "flow":"flow.db", "graph":"graph.json", "impact":"impact.json", "ids":["K01"], "functions":{"노드 id":["src/a.ts"]} }
// overview, out 말고는 생략할 수 있습니다. 검사가 하나라도 실패하면 지도를 만들지 않습니다.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const file = process.argv[2];
if (!file) {
  process.stderr.write("사용법: node make-maps.mjs <maps.json>\n");
  process.exit(2);
}
const base = path.dirname(path.resolve(file)),
  here = path.dirname(fileURLToPath(import.meta.url)),
  m = JSON.parse(readFileSync(file, "utf8")),
  p = (f) => path.resolve(base, f);
const run = (script, a) =>
  new Promise((ok) => {
    const c = spawn(process.execPath, ["--no-warnings", path.join(here, script), ...a]);
    let o = "";
    c.stdout.on("data", (d) => (o += d));
    c.stderr.on("data", (d) => (o += d));
    c.on("close", (code) => ok({ code, o: o.trim() }));
  });
const o = (k, v) => (v ? [k, p(v)] : []);
const show = (name, r) => process.stdout.write(`[${name}] ${r.o.replace(/\n/g, "\n  ")}\n`);
const inside = Object.entries(m.inside ?? {}),
  html = (id) => p(m.out).replace(/\.html$/, `.in-${id}.html`);

if (m.target) {
  const r = spawnSync("git", ["-C", p(m.target), "rev-parse", "--short", "HEAD"], { encoding: "utf8" }),
    head = r.status === 0 ? r.stdout.trim() : null;
  if (head)
    for (const f of [m.overview, ...Object.values(m.inside ?? {})]) {
      const c = JSON.parse(readFileSync(p(f), "utf8")).commit;
      if (c && !head.startsWith(c) && !c.startsWith(head)) {
        process.stderr.write(`${f}의 커밋 ${c}가 대상 ${head}와 다름. move-logic.mjs로 옮길 것\n`);
        process.exit(1);
      }
    }
}

const common = [...o("--target", m.target), ...o("--docs", m.docs)];
const checks = await Promise.all([
  run("check-logic.mjs", [
    p(m.overview),
    ...common,
    ...o("--spec", m.spec),
    ...(m.ids ? ["--ids", m.ids.join(",")] : []),
  ]),
  ...inside.map(([id, f]) =>
    run("check-logic.mjs", [p(f), ...common, ...(m.functions?.[id] ? ["--functions", m.functions[id].join(",")] : [])]),
  ),
]);
["전체", ...inside.map(([id]) => id)].forEach((n, i) => show(`검사 ${n}`, checks[i]));
if (checks.some((c) => c.code)) process.exit(1);
const ids = new Set(JSON.parse(readFileSync(p(m.overview), "utf8")).nodes.map((n) => n.id));
for (const [id] of inside)
  if (!ids.has(id)) {
    process.stderr.write(`전체 지도에 없는 노드: ${id}\n`);
    process.exit(1);
  }

const png = (f) => ["--png", f.replace(/\.html$/, ".png")];
const ins = await Promise.all(
  inside.map(([id, f]) =>
    run("build-map.mjs", [p(f), "--out", html(id), ...o("--target", m.target), ...png(html(id))]),
  ),
);
inside.forEach(([id], i) => show(`안쪽 ${id}`, ins[i]));
const over = await run("build-map.mjs", [
  p(m.overview),
  "--out",
  p(m.out),
  ...o("--spec", m.spec),
  ...o("--coverage", m.coverage),
  ...o("--verdicts", m.verdicts),
  ...(inside.length ? ["--inside", inside.map(([id]) => `${id}=${html(id)}`).join(",")] : []),
  ...png(p(m.out)),
]);
show("전체", over);
let bad = [...ins, over].some((r) => r.code);
const view = p(m.view ?? "system.html");
if (!bad) {
  const v = await run("build-view.mjs", [path.resolve(file)]);
  show("결과 화면", v);
  bad = !!v.code;
}

// 시험 코드를 문서 끝에 끼움. 자리를 못 찾으면 시험 없이 넘어가지 않고 멈춤
const withTest = (html, script) => {
  const end = /<\/body>\s*<\/html>\s*$/;
  if (!end.test(html)) throw Error("시험 코드를 넣을 자리(</body></html>)를 찾지 못함");
  return html.replace(end, () => `${script}</body></html>`);
};
// 실제 브라우저에서 안쪽 지도를 열고 닫아 봄
const chrome = [
  process.env.CHROME_PATH,
  "C:/Program Files/Google/Chrome/Application/chrome.exe",
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/usr/bin/google-chrome",
  "/usr/bin/chromium",
].find((f) => f && existsSync(f));
if (inside.length && existsSync(p(m.out)) && !process.argv.includes("--no-check-browser")) {
  if (!chrome) process.stdout.write("[누르기 시험] 못 함: Chrome 없음\n");
  else {
    const goto = Object.fromEntries(
      inside.map(([id, f]) => [
        id,
        JSON.parse(readFileSync(p(f), "utf8"))
          .nodes.filter((n) => n.goto)
          .map((n) => [n.id, n.goto[0]]),
      ]),
    );
    for (const [id, g] of Object.entries(goto))
      for (const [n, t] of g)
        if (!m.inside[t]) {
          process.stdout.write(`문제: ${id}의 ${n}이 없는 안쪽 지도 ${t}로 이동함\n`);
          bad = true;
        }
    const t =
      `<script>addEventListener("load",async()=>{const out=[],w=()=>new Promise(r=>setTimeout(r,400)),ck=(d,id)=>d.querySelector('[data-n="'+id+'"]').dispatchEvent(new d.defaultView.MouseEvent("click",{bubbles:true})),fr=()=>document.querySelector("iframe");try{for(const [id,g] of Object.entries(${JSON.stringify(goto)})){ck(document,id);document.querySelector('#card [data-open="'+id+'"]').click();await w();if(!fr().contentDocument.querySelector("h1"))throw Error(id+" 열리지 않음");for(const [n,to] of g){const t0=fr();ck(t0.contentDocument,n);t0.contentDocument.querySelector('[data-open="'+to+'"]').click();await w();if(fr()===t0)throw Error(n+" 이동 안 됨");}document.querySelector("#bk").click();if(fr())throw Error(id+" 닫히지 않음");clear();out.push(id)}document.title="OK:"+out.join(",")}catch(e){document.title="FAIL:"+e.message}document.body.innerHTML=""})</scr` +
      `ipt>`;
    const dir = mkdtempSync(path.join(os.tmpdir(), "map-click-")),
      f = path.join(dir, "t.html");
    writeFileSync(f, withTest(readFileSync(p(m.out), "utf8"), t));
    const r = spawnSync(
      chrome,
      [
        "--headless",
        "--disable-gpu",
        `--user-data-dir=${dir}/p`,
        "--virtual-time-budget=20000",
        "--dump-dom",
        pathToFileURL(f).href,
      ],
      { encoding: "utf8", timeout: 60000, maxBuffer: 1 << 28 },
    );
    const res = /<title>((?:OK|FAIL):[^<]*)/.exec(r.stdout ?? "")?.[1] ?? "FAIL:응답 없음";
    if (!res.startsWith("OK")) bad = true;
    process.stdout.write(`[누르기 시험] ${res}\n`);
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {}
  }
}
// 크롬은 주소가 너무 자주 바뀌면 잠시 막으므로 at()은 바뀔 때까지 다시 시도함
// 결과 화면의 모든 칸, 폴더, 위키 쪽을 눌러 보고, 글자가 상자를 넘는지, 펼친 상자가 겹치는지, 길 찾기와 따라가기가 되는지 확인
if (!bad && chrome && !process.argv.includes("--no-check-browser")) {
  const t =
    `<script>setTimeout(async()=>{const bad=[],w=(t)=>new Promise(r=>setTimeout(r,t)),q=s=>document.querySelector(s),at=async k=>{if(hash()===k)return show();for(let i=0;i<8&&hash()!==k;i++){const p=new Promise(r=>addEventListener("hashchange",r,{once:true}));location.hash=encodeURIComponent(k);await Promise.race([p,w(3000)])}},press=(id,n=1)=>{const p=E.spot(id),o={clientX:p[0],clientY:p[1],bubbles:true,pointerId:1,button:0},c=E.canvas;c.setPointerCapture=()=>{};c.dispatchEvent(new PointerEvent("pointerdown",o));c.dispatchEvent(new PointerEvent("pointerup",o));if(n>1)c.dispatchEvent(new MouseEvent("dblclick",o))};addEventListener("error",e=>bad.push(e.message));try{await w(200);document.querySelectorAll("#cv .n").forEach(g=>{const b=g.querySelector(".bx").getBBox();g.querySelectorAll("text").forEach(t=>{if(t.getBBox().width>b.width-4)bad.push("글자 넘침 "+t.textContent)})});
for(const n of D.nodes){await at("n:"+n.id);if(!q("#side h2")?.textContent.includes(n.title)||!q("#cv .n.on"))bad.push("칸 "+n.id)}for(const p of D.phases)await at("p:"+p.id);
const st=D.nodes.find(n=>D.edges.some(e=>e.from===n.id));await at("n:"+st.id);q("[data-play='"+st.id+"']").click();const to=D.edges.find(e=>e.from===st.id).to;q("[data-step='"+to+"']").click();if(play?.at!==to||!q("#cv .n.went"))bad.push("따라가기");q("[data-back]").click();if(play.at!==st.id)bad.push("뒤로");q("[data-stop]").click();
if(X){await at("code");if(E.overlaps())bad.push("폴더 겹침 "+E.overlaps());for(const f of D.folders){await at("g:"+f.id);if(E.uses()!==f.uses.length||!q("#side h2").textContent.includes(f.id))bad.push("폴더 "+f.id+" "+E.uses()+"/"+f.uses.length)}
{const e=E.count()[0],pe=(t,x,y)=>E.canvas.dispatchEvent(new PointerEvent(t,{clientX:x,clientY:y,bubbles:true,pointerId:1,button:0}));E.canvas.setPointerCapture=()=>{};await at("code");q("[data-turn=relief]").click();if(E.mode()!=="relief"||q("[data-turn=relief]").getAttribute("aria-pressed")!=="true"||q("#tall").hidden)bad.push("입체로 바꾸기");if(E.overlaps())bad.push("입체 겹침 "+E.overlaps());for(const f of D.folders){const u=E.under(...E.spot("g:"+f.id));if(u!=="g:"+f.id)bad.push("입체 누르기 "+f.id+" "+u)}
const f=D.folders[0],a=E.spot("g:"+f.id);pe("pointerdown",...a);pe("pointermove",a[0]-60,a[1]-45);const b=E.spot("g:"+f.id);pe("pointerup",a[0]-60,a[1]-45);if(Math.hypot(b[0]-a[0]+60,b[1]-a[1]+45)>2)bad.push("입체 끌기 "+(b[0]-a[0])+","+(b[1]-a[1]));if(E.overlaps())bad.push("입체 끌기 뒤 겹침");press("g:"+f.id,2);await w(50);if(E.count()[0]!==e+f.files.length)bad.push("입체 펼치기 "+E.count()[0]);if(X.fns.length){E.level("x");if(E.overlaps())bad.push("입체 함수 겹침 "+E.overlaps());for(let i=0;i<X.fns.length;i+=Math.ceil(X.fns.length/40)){const u=E.under(...E.spot(fid(i)));if(u!==fid(i))bad.push("입체 함수 누르기 "+fid(i)+" "+u)}}E.level("g");q("[data-turn=flat]").click();if(E.mode()!=="flat"||!q("#tall").hidden)bad.push("평면으로 바꾸기")}
if(X.fns.length){const f=D.folders.find(f=>f.files.length>1)??D.folders[0];await at("code");E.level("g");const n0=E.count()[0];press("g:"+f.id,2);await w(400);if(E.count()[0]!==n0+f.files.length)bad.push("펼치기 "+f.id);if(hash()!=="g:"+f.id)bad.push("누르기 "+hash());E.level("f");if(E.overlaps())bad.push("파일 겹침 "+E.overlaps());E.level("x");if(E.overlaps())bad.push("함수 겹침 "+E.overlaps());const boxes=E.count()[0],want=D.folders.length+X.files.length+new Set(X.fns.map((_,i)=>fid(i))).size;if(boxes!==want)bad.push("함수 상자 "+boxes+"/"+want);E.level("g");for(let i=0;i<X.fns.length;i+=Math.ceil(X.fns.length/60)){await at(fid(i));if(!q("#side h2").textContent.includes(X.fns[i].n))bad.push("함수 "+X.fns[i].n)}
const c=X.calls.find(c=>c[0]!==c[1]);if(c){const p=E.path(fid(c[0]),fid(c[1]));if(p?.length!==1)bad.push("길 찾기");await at(fid(c[0]));q("[data-from]").click();await at(fid(c[1]));if(!q("#side h2").textContent.includes("부르는 길"))bad.push("길 화면 "+q("#side h2").textContent);if(!E.impact(fid(c[1])).has(c[0]))bad.push("영향");await at(fid(c[1]));q("[data-imp]").click();if(!q("#side h2").textContent.includes("영향"))bad.push("영향 화면")}}}
{const A=()=>q("#ans");await at("q:"+D.nodes[0].title);if(!q("#ans [data-s='n:"+D.nodes[0].id+"']"))bad.push("말로 찾기 "+A().textContent.slice(0,80));await at("c:MATCH (n:칸) RETURN count(n) AS n");if(q("#ans td")?.textContent!==String(D.nodes.length))bad.push("질의 "+A().textContent.slice(0,80));await at("c:CREATE (n)");if(!q("#ans [role=alert]"))bad.push("쓰기 질의를 막지 않음");{const type=async v=>{await at("ask");q("#aq").value=v;q("#aq").dispatchEvent(new KeyboardEvent("keydown",{key:"Enter",bubbles:true,cancelable:true}));for(let i=0;i<40&&hash()!=="q:"+v;i++)await w(50);await w(20)};await type("MATCH (n:칸)\\nRETURN count(n) AS n");if(q("#ans td")?.textContent!==String(D.nodes.length))bad.push("칸에 친 질의 "+A().textContent.slice(0,80));await type(D.nodes[0].title);if(!q("#ans [data-s='n:"+D.nodes[0].id+"']"))bad.push("칸에 친 말 "+A().textContent.slice(0,80));await type(EX[0][0]);if(!/^\\d+줄, /.test(A().textContent)||q("#aq").value!==EX[0][0])bad.push("보기 이름 "+A().textContent.slice(0,80))}for(const [t,s] of EX){await at("c:"+s);if(q("#ans [role=alert]")||q("#ans .bad"))bad.push("보기 질의 "+t+" "+A().textContent.slice(0,80))}if(X?.fns.length){await at("c:MATCH (f:Function) RETURN f LIMIT 3");q("#lit").click();await w(600);if(tab!=="code"||E.lights()!==new Set([0,1,2].map(fid)).size)bad.push("그림에서 보기 "+tab+" "+E.lights());E.level("g")}if(V.mean&&!index().v)bad.push("뜻 자료의 수가 다름")}
if(checks){await at("check");if(!q("#cv .doc section"))bad.push("확인할 곳");for(const b of [...document.querySelectorAll("#cv [data-s^='l:']")].slice(0,12)){b.click();await w(25);if(!q("#side pre .h"))bad.push("줄 "+b.dataset.s)}}
for(const p of V.wiki){await at("w:"+p.id);if(q("#cv article h1")?.textContent!==p.title.replace(/\`/g,""))bad.push("위키 "+p.id);document.querySelectorAll("#cv article [data-s^='w:']").forEach(b=>{if(!W[b.dataset.s.slice(2)])bad.push("위키 링크 "+b.dataset.s)})}
}catch(e){bad.push(e.stack.slice(0,300))}document.title=(bad.length?"FAIL:"+[...new Set(bad)].slice(0,8).join(" | "):"OK:칸 "+D.nodes.length+", 폴더 "+(X?D.folders.length:0)+", 함수 "+(X?.fns.length??0)+", 위키 "+V.wiki.length+"쪽");document.body.innerHTML=""},100)</scr` +
    `ipt>`;
  const dir = mkdtempSync(path.join(os.tmpdir(), "view-click-")),
    f = path.join(dir, "t.html");
  writeFileSync(f, withTest(readFileSync(view, "utf8"), t));
  const r = spawnSync(
    chrome,
    [
      "--headless",
      "--disable-gpu",
      "--window-size=1440,900",
      "--force-prefers-reduced-motion",
      `--user-data-dir=${dir}/p`,
      "--virtual-time-budget=240000",
      "--dump-dom",
      pathToFileURL(f).href,
    ],
    { encoding: "utf8", timeout: 90000, maxBuffer: 1 << 28 },
  );
  const res = /<title>((?:OK|FAIL):[^<]*)/.exec(r.stdout ?? "")?.[1] ?? "FAIL:응답 없음";
  if (!res.startsWith("OK")) bad = true;
  process.stdout.write(`[결과 화면 시험] ${res}\n`);
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {}
}
process.stdout.write(bad ? "확인할 문제 있음\n" : `완료: ${view}\n`);
process.exitCode = bad ? 1 : 0;
