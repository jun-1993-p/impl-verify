// 폴더 사이의 연결을 세고 자리를 정합니다. build-view.mjs가 불러 씁니다. 코드를 실행하지 않습니다.
// 호출 색인(flow.db)이 있으면 실제 호출로, 없으면 import(JS/TS, 파이썬)로 셉니다. 실행 중에 정해지는 연결은 나오지 않습니다.
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const SKIP = /^(\..*|node_modules|dist|build|out|coverage|vendor|venv|env|__pycache__|site-packages|tests?|__tests__|testing|e2e|examples?)$/i, SRC = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|py)$/, NOT = /(\.d\.[mc]?ts$)|[._-](test|spec)\.\w+$|^test_|^conftest\.py$|\.config\.\w+$|\.min\.js$/;
function walk(root, dir = "", out = []) {
  for (const n of readdirSync(path.join(root, dir)).sort()) { const f = dir ? `${dir}/${n}` : n, s = lstatSync(path.join(root, f));
    if (s.isSymbolicLink()) continue; if (s.isDirectory()) { if (!SKIP.test(n)) walk(root, f, out); } else if (SRC.test(n) && !NOT.test(n) && s.size < 1e6) out.push(f); }
  return out;
}
const strip = (s) => s.replace(/("(?:[^"\\\n]|\\.)*")|('(?:[^'\\\n]|\\.)*')|\/\*[\s\S]*?\*\/|(?<=^|\s)\/\/[^\n]*/g, (m, a, b) => (a || b ? m : " "));

export function codeLinks(target, graph) {
  const files = graph ? graph.files.filter((f) => f.role !== "test" && existsSync(path.join(target, f.path))).map((f) => f.path) : walk(target), set = new Set(files), dirs = files.map((f) => f.split("/").slice(0, -1));
  let pre = 0; while (files.length && dirs.every((d) => d.length > pre && d[pre] === dirs[0][pre])) pre++; // 모두 같은 앞 폴더(src 등)는 뗌
  // 파일 몇 개만 바깥에 있을 때도 src 아래는 src를 떼고 묶음
  const parts = (d) => (pre ? d.slice(pre) : d[0] === "src" ? d.slice(1) : d), at = (n) => (f) => parts(f.split("/").slice(0, -1)).slice(0, n).join("/") || "(맨 위)";
  let grp = at(2); if (new Set(files.map(grp)).size > 60) grp = at(1);
  let alias = []; try { const c = JSON.parse(strip(readFileSync(path.join(target, "tsconfig.json"), "utf8")).replace(/,(\s*[}\]])/g, "$1")).compilerOptions ?? {}; alias = Object.entries(c.paths ?? {}).flatMap(([k, v]) => v.map((x) => [k.replace(/\*$/, ""), path.posix.join(c.baseUrl ?? ".", x.replace(/\*$/, "")), k.endsWith("*")])); } catch {}
  const js = (t) => [t, ...["ts", "tsx", "mts", "js", "jsx", "mjs"].map((e) => `${t}.${e}`), t.replace(/\.([mc]?)jsx?$/, ".$1ts"), t.replace(/\.jsx?$/, ".tsx"), ...["ts", "tsx", "js", "mjs"].map((e) => `${t}/index.${e}`)].find((x) => set.has(x));
  const py = (t) => [`${t}.py`, `${t}/__init__.py`].find((x) => set.has(x)), roots = [...new Set(["", "src/", dirs[0]?.slice(0, pre).map((d) => d + "/").join("") ?? ""])];
  const folders = {}, links = {}; let missing = 0;
  // 호출 색인(flow.mjs index)이 있으면 import 글자 대신 실제로 부르는 횟수를 셈
  if (graph) {
    for (const f of files) { const g = (folders[grp(f)] ??= { files: [], lines: 0 }); g.files.push(f); g.lines += readFileSync(path.join(target, f), "utf8").split("\n").length; }
    for (const e of graph.links) if (e.calls && set.has(e.a) && set.has(e.b) && grp(e.a) !== grp(e.b)) { const k = JSON.stringify([grp(e.a), grp(e.b)]); links[k] = (links[k] ?? 0) + Number(e.calls); }
    return { files: files.length, folders, links: Object.entries(links).map(([k, n]) => { const [a, b] = JSON.parse(k); return { a, b, n }; }), missing, calls: true };
  }
  for (const f of files) {
    const raw = readFileSync(path.join(target, f), "utf8"), g = (folders[grp(f)] ??= { files: [], lines: 0 }), dir = path.posix.dirname(f), hits = []; g.files.push(f); g.lines += raw.split("\n").length;
    if (f.endsWith(".py")) for (const m of raw.matchAll(/^[ \t]*(?:from[ \t]+(\.*)([\w.]*)[ \t]+import[ \t]+(\([^)]*\)|[^\n#]+)|import[ \t]+([^\n#]+))/gm)) {
      if (m[4]) { for (const x of m[4].split(",")) { const t = x.trim().split(/\s/)[0].replaceAll(".", "/"); hits.push(roots.map((r) => py(r + t)).find(Boolean)); } continue; }
      const up = m[1] ? path.posix.join(dir, "../".repeat(m[1].length - 1)) : null, mod = m[2].replaceAll(".", "/"), bases = up !== null ? [path.posix.join(up, mod)] : roots.map((r) => r + mod);
      const names = m[3].replace(/[()]/g, "").split(",").map((x) => x.trim().split(/\s/)[0]).filter(Boolean), sub = names.map((n) => bases.map((b) => py(`${b}/${n}`)).find(Boolean)).filter(Boolean);
      hits.push(...(sub.length ? sub : [bases.map(py).find(Boolean)]));
    } else for (const m of strip(raw).matchAll(/(?:^|[\n;])\s*(?:import|export)\s+(type\s+)?(?:[^"';]*?\sfrom\s+|[^"';]*?\}\s*from\s*)?["']([^"'\n]+)["']|(?:import|require)\(\s*["']([^"'\n]+)["']\s*\)/g)) {
      const t = m[2] ?? m[3]; if (m[1]) continue; // 타입만 가져오는 것은 실행 연결이 아님
      if (t.startsWith(".")) { const h = js(path.posix.join(dir, t)); if (h) hits.push(h); else if (/^[^.]*$|\.[mc]?[jt]sx?$/.test(path.posix.basename(t))) missing++; }
      else for (const [k, v, star] of alias) if (star ? t.startsWith(k) : t === k) { const h = js(path.posix.join(v, star ? t.slice(k.length) : "")); if (h) { hits.push(h); break; } }
    }
    for (const h of new Set(hits.filter(Boolean))) if (grp(h) !== grp(f)) { const k = JSON.stringify([grp(f), grp(h)]); links[k] = (links[k] ?? 0) + 1; }
  }
  return { files: files.length, folders, links: Object.entries(links).map(([k, n]) => { const [a, b] = JSON.parse(k); return { a, b, n }; }), missing };
}

const tw = (s) => [...s].reduce((a, c) => a + (/[ㄱ-힣]/.test(c) ? 13 : 7.6), 0);
// 자리 정하기. 위: 남을 쓰는 쪽, 아래: 여러 곳에서 쓰이는 기초 코드. 가로는 맨 앞 폴더별. 같은 입력이면 늘 같은 그림
export function layout({ folders, links }, say = {}, areaName = {}) {
  const ids = Object.keys(folders).sort(), io = Object.fromEntries(ids.map((i) => [i, [links.filter((e) => e.b === i).length, links.filter((e) => e.a === i).length]])), size = {}, sum = {};
  for (const i of ids) { const a = i.split("/")[0]; size[a] = (size[a] ?? 0) + 1; }
  // 폴더가 하나뿐인 영역은 한데 모음
  const many = Object.keys(size).filter((a) => size[a] > 1), areaOf = (i) => { const a = i.split("/")[0]; return many.includes(a) ? a : "그 밖"; };
  for (const i of ids) { const a = areaOf(i); (sum[a] ??= [0, 0])[0] += io[i][0] - io[i][1]; sum[a][1]++; }
  const areas = Object.keys(sum).sort((a, b) => sum[a][0] / sum[a][1] - sum[b][0] / sum[b][1] || (a < b ? -1 : 1)), W = Math.max(700, 27 * ids.length + 230), H = Math.max(420, 11 * ids.length + 400), tot = areas.reduce((s, a) => s + Math.sqrt(sum[a][1]), 0), AX = {};
  let acc = 0; for (const a of areas) { const w = Math.sqrt(sum[a][1]) / tot; AX[a] = acc + w / 2; acc += w; }
  const top = Math.max(1, ...ids.map((i) => io[i][0]));
  const N = ids.map((id, i) => { const [q, o] = io[id], a = areaOf(id), label = a === "그 밖" ? id : id.split("/").slice(1).join("/") || a, sub = say[id] ?? "", sz = 1 + (q / top) * 0.45; return { id, area: a, color: areas.indexOf(a) % 6, label, sub, sz, w: Math.max(tw(label) * sz, tw(sub) * 0.9) + 28, h: 21 * sz + (sub ? 24 : 10), x: W * AX[a] + Math.sin(i * 2.4) * W * 0.12, ty: q + o ? H * (0.09 + (0.82 * (q + 0.6)) / (q + o + 1.2)) : H * 0.95 }; }), by = Object.fromEntries(N.map((n) => [n.id, n])); N.forEach((n) => (n.y = n.ty));
  for (let t = 0; t < 1500; t++) { const c = 1 - t / 1500;
    for (const n of N) { n.x += (W * AX[n.area] - n.x) * 0.006 * c; n.y += (n.ty - n.y) * 0.05 * c; }
    for (const e of links) { const a = by[e.a], b = by[e.b], d = (b.x - a.x) * 0.0016 * c; a.x += d; b.x -= d; }
    for (let i = 0; i < N.length; i++) for (let j = i + 1; j < N.length; j++) { const a = N[i], b = N[j], dx = b.x - a.x || 0.1, dy = b.y - a.y || 0.1, ox = (a.w + b.w) / 2 + 14 - Math.abs(dx), oy = (a.h + b.h) / 2 + 16 - Math.abs(dy); if (ox > 0 && oy > 0) { if (ox < oy * 1.6) { const k = (Math.sign(dx) * ox) / 2; a.x -= k; b.x += k; } else { const k = (Math.sign(dy) * oy) / 2; a.y -= k; b.y += k; } } } }
  const x0 = Math.min(...N.map((n) => n.x - n.w / 2)) - 14, y0 = Math.min(...N.map((n) => n.y - n.h / 2)) - 44; for (const n of N) { n.x -= x0; n.y -= y0; }
  let overlap = 0; for (let i = 0; i < N.length; i++) for (let j = i + 1; j < N.length; j++) if (Math.abs(N[i].x - N[j].x) < (N[i].w + N[j].w) / 2 && Math.abs(N[i].y - N[j].y) < (N[i].h + N[j].h) / 2) overlap++;
  // 영역 이름은 그 영역 폴더들의 가운데에 두되 서로 겹치지 않게 밀어냄. "그 밖"은 한곳에 모이지 않아 이름을 붙이지 않음
  const heads = areas.filter((a) => a !== "그 밖").map((a) => { const ns = N.filter((n) => n.area === a), t = areaName[a] ? `${a}: ${areaName[a]}` : a; return { t, w: tw(t) * 1.1 + 24, x: ns.reduce((s, n) => s + n.x, 0) / ns.length }; }).sort((a, b) => a.x - b.x);
  heads.forEach((d, i) => { d.x = Math.max(d.x, i ? heads[i - 1].x + (heads[i - 1].w + d.w) / 2 : d.w / 2); });
  return { W: Math.round(Math.max(...heads.map((d) => d.x + d.w / 2), ...N.map((n) => n.x + n.w / 2)) + 14), H: Math.round(Math.max(...N.map((n) => n.y + n.h / 2)) + 14), overlap, areas: heads.map((d) => [Math.round(d.x), d.t]), nodes: N.map(({ ty, ...n }) => ({ ...n, x: Math.round(n.x), y: Math.round(n.y), w: Math.round(n.w), h: Math.round(n.h), sz: +n.sz.toFixed(2) })), edges: links };
}
