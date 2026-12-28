#!/usr/bin/env node
// logic.json으로 시스템 로직 지도(HTML 한 파일)를 그립니다. 배치, 선 경로, 글자 위치를 계산합니다. 외부 라이브러리 없음.
// 사용법: node build-map.mjs <logic.json> --out <map.html> [--spec 폴더] [--coverage coverage.json] [--verdicts verdicts.json] [--png map.png]
//        [--target 폴더] 근거 줄의 실제 코드를 상세 창에 넣음  [--inside "노드=안쪽지도.html,..."] 눌러 들어가는 지도를 넣음
// 보통은 make-maps.mjs로 한 번에 만듭니다.
// 먼저 check-logic.mjs를 통과해야 합니다.
// 결과의 "겹침"은 계산한 좌표 기준입니다. 글자 폭은 추정이므로 --png로 만든 그림을 눈으로 확인합니다.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

const args = process.argv.slice(2);
const opt = (n) => {
  const i = args.indexOf(n);
  return i === -1 ? null : args[i + 1];
};
const out = opt("--out");
if (!args[0] || args[0].startsWith("--") || !out) {
  process.stderr.write(
    "사용법: node build-map.mjs <logic.json> --out <map.html> [--spec 폴더] [--coverage 파일] [--verdicts 파일] [--png 파일]\n",
  );
  process.exit(2);
}
const json = (f) => JSON.parse(readFileSync(f, "utf8"));
const L = json(args[0]);
const G = 12,
  W = 20,
  H = 8,
  HS = 5 - 1; // 격자 한 칸 px, 노드 폭·높이(칸), 중단 노드 높이(칸)
const byId = Object.fromEntries(L.nodes.map((n) => [n.id, n]));
const phaseNo = Object.fromEntries(L.phases.map((p, i) => [p.id, i]));

// ---- 1. 행 정하기: 단계 순서와 앞뒤 관계를 지키고, 옆 열로 가는 선은 같은 행을 허용
const colKey = (n) => `${n.lane}/${n.col ?? 0}`;
function rank() {
  const row = {},
    taken = new Set();
  let base = 0;
  const phaseRow = [];
  const put = (n, r) => {
    while (taken.has(`${colKey(n)}@${r}`)) r++;
    taken.add(`${colKey(n)}@${r}`);
    row[n.id] = r;
  };
  L.phases.forEach((p, pi) => {
    phaseRow.push(base);
    const ns = L.nodes.filter((n) => phaseNo[n.phase] === pi),
      inP = new Set(ns.map((n) => n.id));
    const es = L.edges.filter((e) => inP.has(e.from) && inP.has(e.to) && e.kind !== "back");
    // 순환하는 선은 순위 계산에서 뺌
    const st = {},
      skip = new Set();
    const dfs = (id) => {
      st[id] = 1;
      for (const e of es)
        if (e.from === id) {
          if (st[e.to] === 1) skip.add(e);
          else if (!st[e.to]) dfs(e.to);
        }
      st[id] = 2;
    };
    for (const n of ns) if (!st[n.id]) dfs(n.id);
    const fw = es.filter((e) => !skip.has(e));
    const late = ns.filter(
      (n) =>
        n.entry &&
        fw.some((e) => e.from === n.id) &&
        fw.filter((e) => e.from === n.id).every((e) => colKey(byId[e.to]) !== colKey(n)),
    );
    const lateIds = new Set(late.map((n) => n.id));
    let todo = ns.filter((n) => !lateIds.has(n.id));
    while (todo.length) {
      const n = todo.find((x) => fw.every((e) => e.to !== x.id || lateIds.has(e.from) || row[e.from] !== undefined));
      let r = base;
      for (const e of fw)
        if (e.to === n.id && row[e.from] !== undefined)
          r = Math.max(r, row[e.from] + (colKey(byId[e.from]) === colKey(n) ? 1 : 0));
      put(n, r);
      todo = todo.filter((x) => x !== n);
    }
    for (const n of late) put(n, Math.min(...fw.filter((e) => e.from === n.id).map((e) => row[e.to] ?? base)));
    base = Math.max(base, ...ns.map((n) => row[n.id] + 1));
  });
  return { row, phaseRow, rows: base };
}
const R = rank();

// ---- 글자 폭 추정
const tw = (s, px) =>
  [...String(s)].reduce(
    (a, c) =>
      a +
      (/[\u1100-\u11ff\u3000-\u9fff\uac00-\ud7af\uff00-\uffef]/.test(c)
        ? 0.95
        : /[A-Z0-9]/.test(c)
          ? 0.64
          : /\s/.test(c)
            ? 0.33
            : 0.56),
    0,
  ) * px;

// ---- 2. 배치와 선 경로
function layout(rowGap, colGap) {
  const top = 7,
    gutter = 12;
  let x = gutter;
  const lanes = [],
    cx = {};
  for (const l of L.lanes) {
    const cols = [...new Set(L.nodes.filter((n) => n.lane === l.id).map((n) => n.col ?? 0))].sort((a, b) => a - b);
    if (!cols.length) cols.push(0);
    const pad = colGap / 2;
    const w = cols.length * W + (cols.length - 1) * colGap + pad * 2;
    cols.forEach((c, i) => {
      cx[`${l.id}/${c}`] = x + pad + i * (W + colGap) + W / 2;
    });
    lanes.push({ ...l, x, w });
    x += w + 1;
  }
  const phaseGap = 3;
  const GW = x + 2,
    yOf = (r) => {
      const pi = R.phaseRow.filter((s) => s <= r).length - 1;
      return top + 3 + H / 2 + r * (H + rowGap) + pi * phaseGap;
    };
  const GH = yOf(R.rows - 1) + H / 2 + 4;
  const N = {};
  for (const n of L.nodes) {
    const h = n.kind === "stop" ? HS : H;
    N[n.id] = { ...n, x: cx[colKey(n)], y: yOf(R.row[n.id]), w: W, h };
  }
  const size = (GW + 1) * (GH + 1),
    idx = (a, b) => b * (GW + 1) + a;
  const block = new Uint8Array(size),
    ring = new Uint8Array(size);
  for (const n of Object.values(N))
    for (let b = n.y - n.h / 2 - 1; b <= n.y + n.h / 2 + 1; b++)
      for (let a = n.x - n.w / 2 - 1; a <= n.x + n.w / 2 + 1; a++) {
        if (a >= n.x - n.w / 2 && a <= n.x + n.w / 2 && b >= n.y - n.h / 2 && b <= n.y + n.h / 2) block[idx(a, b)] = 1;
        else ring[idx(a, b)] = 1;
      }
  const occ = [new Uint8Array(size), new Uint8Array(size)]; // 가로, 세로
  const DX = [1, 0, -1, 0],
    DY = [0, 1, 0, -1];
  const portUse = {};
  const ports = (n) => {
    const p = [];
    const s = n.h > 5 ? [0, -2, 2, -3, 3] : [0, -1, 1],
      t = [0, -3, 3, -6, 6];
    for (const o of s) p.push([n.x + n.w / 2, n.y + o, 0, o], [n.x - n.w / 2, n.y + o, 2, o]);
    for (const o of t) p.push([n.x + o, n.y + n.h / 2, 1, o], [n.x + o, n.y - n.h / 2, 3, o]);
    return p.map(([a, b, d, o]) => ({ a, b, d, key: `${n.id}:${d}:${o}`, c: Math.abs(o) * 0.8 }));
  };
  const STUB = 2;
  function route(e) {
    const s = N[e.from],
      t = N[e.to];
    const best = new Float64Array(size * 4).fill(Infinity),
      prev = new Int32Array(size * 4).fill(-1);
    const heap = [];
    const push = (f, k) => {
      let i = heap.length;
      heap.push([f, k]);
      while (i) {
        const j = (i - 1) >> 1;
        if (heap[j][0] <= f) break;
        heap[i] = heap[j];
        i = j;
      }
      heap[i] = [f, k];
    };
    const pop = () => {
      const r = heap[0],
        l = heap.pop();
      if (heap.length) {
        let i = 0;
        for (;;) {
          let j = 2 * i + 1;
          if (j >= heap.length) break;
          if (j + 1 < heap.length && heap[j + 1][0] < heap[j][0]) j++;
          if (heap[j][0] >= l[0]) break;
          heap[i] = heap[j];
          i = j;
        }
        heap[i] = l;
      }
      return r;
    };
    const hx = (a, b) =>
      Math.max(0, Math.abs(a - t.x) - t.w / 2 - STUB) + Math.max(0, Math.abs(b - t.y) - t.h / 2 - STUB);
    const startOf = {},
      goal = {};
    const sameSide = (n, d) => (portUse[`${n.id}:${d}`] ?? 0) * 0.5;
    for (const p of ports(s)) {
      const a = p.a + DX[p.d] * STUB,
        b = p.b + DY[p.d] * STUB,
        k = idx(a, b) * 4 + p.d;
      if (a < gutter || a >= GW || b < top || b > GH || block[idx(a, b)]) continue;
      const c = p.c + (portUse[p.key] ?? 0) * 80 + sameSide(s, p.d) + (e.kind === "yes" && p.d === 3 ? 6 : 0);
      if (c < best[k]) {
        best[k] = c;
        startOf[k] = p;
        push(c + hx(a, b), k);
      }
    }
    for (const p of ports(t)) {
      const a = p.a + DX[p.d] * STUB,
        b = p.b + DY[p.d] * STUB;
      if (a < gutter || a >= GW || b < top || b > GH || block[idx(a, b)]) continue;
      goal[idx(a, b) * 4 + ((p.d + 2) % 4)] = {
        p,
        c: p.c + (portUse[p.key] ?? 0) * 80 + sameSide(t, p.d) + (p.d === 1 ? 4 : 0),
      };
    }
    let end = -1,
      endCost = Infinity;
    while (heap.length) {
      const [f, k] = pop();
      if (f >= endCost) break;
      const c = best[k],
        cell = k >> 2,
        d = k & 3,
        a = cell % (GW + 1),
        b = (cell - a) / (GW + 1);
      if (f > c + hx(a, b) + 1e-6) continue;
      if (goal[k] && c + goal[k].c < endCost) {
        endCost = c + goal[k].c;
        end = k;
      }
      for (let nd = 0; nd < 4; nd++) {
        if (nd === (d + 2) % 4) continue;
        const na = a + DX[nd],
          nb = b + DY[nd];
        if (na < gutter - 1 || na >= GW || nb < top || nb > GH) continue;
        const ni = idx(na, nb);
        if (block[ni]) continue;
        const ax = nd & 1,
          side = ax ? 1 : GW + 1;
        let nc =
          c +
          1 +
          (ring[ni] ? 3 : 0) +
          (occ[ax][ni] ? 40 : 0) +
          (occ[1 - ax][ni] ? 5 : 0) +
          (occ[ax][ni + side] || occ[ax][ni - side] ? 1.5 : 0);
        if (nd !== d) nc += 5 + (occ[0][cell] || occ[1][cell] ? 25 : 0);
        const nk = ni * 4 + nd;
        if (nc < best[nk] - 1e-9) {
          best[nk] = nc;
          prev[nk] = k;
          push(nc + hx(na, nb), nk);
        }
      }
    }
    if (end < 0) return null;
    const cells = [];
    let k = end;
    for (; prev[k] !== -1; k = prev[k]) cells.push(k >> 2);
    cells.push(k >> 2);
    const sp = startOf[k],
      tp = goal[end].p;
    const pts = [[sp.a, sp.b], ...cells.reverse().map((c) => [c % (GW + 1), Math.floor(c / (GW + 1))]), [tp.a, tp.b]];
    const line = [pts[0]];
    for (let i = 1; i < pts.length - 1; i++) {
      const [p, q, r] = [line[line.length - 1], pts[i], pts[i + 1]];
      if (!((p[0] === q[0] && q[0] === r[0]) || (p[1] === q[1] && q[1] === r[1]))) line.push(q);
    }
    line.push(pts[pts.length - 1]);
    return { line, sp, tp };
  }
  const mark = (r, v) => {
    for (const p of [r.sp, r.tp]) {
      portUse[p.key] = (portUse[p.key] ?? 0) + v;
      const sk = p.key.split(":").slice(0, 2).join(":");
      portUse[sk] = (portUse[sk] ?? 0) + v;
    }
    for (let i = 1; i < r.line.length; i++) {
      const [p, q] = [r.line[i - 1], r.line[i]],
        ax = p[0] === q[0] ? 1 : 0,
        n = Math.max(Math.abs(p[0] - q[0]), Math.abs(p[1] - q[1]));
      for (let s = 0; s <= n; s++) occ[ax][idx(p[0] + ((q[0] - p[0]) / n) * s, p[1] + ((q[1] - p[1]) / n) * s)] += v;
    }
  };
  const dist = (e) => Math.abs(N[e.from].x - N[e.to].x) + Math.abs(N[e.from].y - N[e.to].y);
  const order = [...L.edges.keys()].sort((a, b) => dist(L.edges[a]) - dist(L.edges[b]));
  const routes = [];
  for (const i of order) {
    routes[i] = route(L.edges[i]);
    if (routes[i]) mark(routes[i], 1);
  }
  for (let pass = 0; pass < 2; pass++)
    for (const i of order)
      if (routes[i]) {
        mark(routes[i], -1);
        routes[i] = route(L.edges[i]);
        mark(routes[i], 1);
      }

  // ---- 3. 라벨 자리
  const rects = Object.values(N).map((n) => [
    (n.x - n.w / 2) * G,
    (n.y - n.h / 2) * G,
    (n.x + n.w / 2) * G,
    (n.y + n.h / 2) * G,
  ]);
  const segs = routes.flatMap((r, i) =>
    r ? r.line.slice(1).map((q, j) => ({ i, a: r.line[j].map((v) => v * G), b: q.map((v) => v * G) })) : [],
  );
  const hit = (p, q) => p[0] < q[2] && q[0] < p[2] && p[1] < q[3] && q[1] < p[3];
  const labels = [],
    issues = [];
  const placed = [];
  L.edges.forEach((e, i) => {
    if (!routes[i]) {
      issues.push(`선을 그리지 못함: ${e.from}→${e.to}`);
      return;
    }
    const text = (e.only ? (e.only === "spec" ? "[명세만] " : "[코드만] ") : "") + (e.label ?? "");
    if (!text) return;
    const w = tw(text, 13) + 6,
      h = 16;
    let best = null,
      run = 0;
    for (const s of segs.filter((s) => s.i === i)) {
      const len = Math.abs(s.a[0] - s.b[0]) + Math.abs(s.a[1] - s.b[1]),
        hor = s.a[1] === s.b[1];
      for (let t = 6; t < len; t += 6) {
        const px = s.a[0] + ((s.b[0] - s.a[0]) * t) / len,
          py = s.a[1] + ((s.b[1] - s.a[1]) * t) / len;
        for (const [x, y, c] of hor
          ? [
              [px, py - 11, 0],
              [px, py + 11, 1],
            ]
          : [
              [px + w / 2 + 5, py, 0],
              [px - w / 2 - 5, py, 1],
            ]) {
          const box = [x - w / 2, y - h / 2, x + w / 2, y + h / 2];
          let cost = c + (run + t) * 0.02,
            hard = 0;
          if (hor && (box[0] < Math.min(s.a[0], s.b[0]) || box[2] > Math.max(s.a[0], s.b[0]))) cost += 3;
          for (const r of rects) if (hit(box, r)) hard += 100;
          for (const r of placed) if (hit(box, r)) hard += 100;
          for (const o of segs)
            if (
              hit(box, [
                Math.min(o.a[0], o.b[0]) - 1,
                Math.min(o.a[1], o.b[1]) - 1,
                Math.max(o.a[0], o.b[0]) + 1,
                Math.max(o.a[1], o.b[1]) + 1,
              ])
            )
              hard += 30;
          if (box[0] < gutter * G - 10 || box[2] > GW * G) hard += 100;
          cost += hard;
          if (!best || cost < best.cost) best = { x, y, box, cost, hard };
        }
      }
      run += len;
    }
    placed.push(best.box);
    labels.push({ i, text, x: best.x, y: best.y });
    if (best.hard) issues.push(`글자 겹침: "${text}" (${e.from}→${e.to})`);
  });
  // 같은 방향으로 겹쳐 달리는 선
  for (let i = 0; i < segs.length; i++)
    for (let j = i + 1; j < segs.length; j++) {
      const s = segs[i],
        o = segs[j];
      if (s.i === o.i) continue;
      const ax = s.a[0] === s.b[0] ? 0 : 1,
        ao = o.a[0] === o.b[0] ? 0 : 1;
      if (ax !== ao || s.a[ax] !== o.a[ax]) continue;
      const u = 1 - ax,
        lo = Math.max(Math.min(s.a[u], s.b[u]), Math.min(o.a[u], o.b[u])),
        hi = Math.min(Math.max(s.a[u], s.b[u]), Math.max(o.a[u], o.b[u]));
      if (hi > lo)
        issues.push(`선 겹침: ${L.edges[s.i].from}→${L.edges[s.i].to} / ${L.edges[o.i].from}→${L.edges[o.i].to}`);
    }
  return { N, lanes, routes, labels, issues: [...new Set(issues)], GW, GH, gutter, yOf, rowGap, top, phaseGap };
}
let M = null;
for (const [r, c] of [
  [5, 6],
  [5, 8],
  [5, 10],
  [6, 10],
  [6, 12],
  [7, 12],
  [9, 14],
]) {
  const m = layout(r, c);
  if (!M || m.issues.length < M.issues.length) M = m;
  if (!M.issues.length) break;
}

// ---- 4. 상세 자료
const specDir = opt("--spec"),
  cov = opt("--coverage") ? json(opt("--coverage")) : {},
  info = {};
const ver = opt("--verdicts") ? Object.fromEntries(json(opt("--verdicts")).map((v) => [v.id, v])) : {};
const used = [...new Set(L.nodes.flatMap((n) => n.tasks ?? []))];
for (const id of used) {
  const f = specDir && path.join(specDir, `${id}.json`),
    o = f && existsSync(f) ? json(f) : null;
  info[id] = {
    title: o?.title ?? L.tasks?.[id] ?? "",
    process: o?.process,
    decision: o?.decision,
    yes: o?.success,
    no: o?.otherwise,
    out: (o?.outgoing ?? []).filter((l) => (l.sender ?? id) === id).map((l) => [l.receiver, l.transfer]),
    verdict: ver[id]?.verdict,
    note: ver[id]?.note,
    cov: cov[id] ? `${cov[id].covered}/${cov[id].total}` : undefined,
  };
}
const target = opt("--target");
const codeOf = (list) =>
  (list ?? [])
    .map((e) => {
      const m = /^(.+):(\d+)(?:-(\d+))?$/.exec(e);
      if (!m || !target) return null;
      const f = path.join(target, m[1]);
      if (!existsSync(f)) return null;
      const a = +m[2],
        b = +(m[3] ?? a),
        ls = readFileSync(f, "utf8")
          .split(/\r?\n/)
          .slice(a - 1, b);
      return { at: e, code: ls.map((s, i) => String(a + i).padStart(4) + "  " + s).join("\n") };
    })
    .filter(Boolean);
const count = {};
for (const id of used) if (info[id].verdict) count[info[id].verdict] = (count[info[id].verdict] ?? 0) + 1;
const VC = {
  일치: ["#1a7f37", "#fff"],
  차이: ["#cf222e", "#fff"],
  미구현: ["#6e4b9e", "#fff"],
  "확인 불가": ["#fff", "#424a53"],
};

// ---- 5. 그리기
const esc = (s) =>
  String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/"/g, "&quot;");
const KC = { main: "#57606a", yes: "#1a7f37", no: "#b35900", back: "#0969da", side: "#6e7781", only: "#cf222e" };
const TINT = ["#faf6f2", "#eef5fd", "#f4f0fc", "#ecf7f2", "#fdf3f5", "#f3f4f6"];
const VW = (M.GW - 1) * G,
  VH = (M.GH + 1) * G;
const fit = [];
let g = "";
M.lanes.forEach((l, i) => {
  const x = l.x * G,
    w = l.w * G;
  g += `<rect x="${x}" y="${(M.top - 2) * G}" width="${w}" height="${VH - (M.top - 2) * G - 4}" rx="14" fill="${TINT[i % TINT.length]}"/><text x="${x + w / 2}" y="24" class="lane">${esc(l.title)}</text><text x="${x + w / 2}" y="44" class="lsub">${esc(l.sub)}</text>`;
});
L.phases.forEach((p, i) => {
  const y = (M.yOf(R.phaseRow[i]) - H / 2) * G;
  if (i) {
    const ly = y - ((M.rowGap + M.phaseGap) / 2) * G - 3;
    g += `<line x1="0" x2="${VW}" y1="${ly}" y2="${ly}" class="pl"/>`;
  }
  const words = `${i + 1} ${p.title}`.split(" "),
    rows = [""];
  for (const w of words)
    if (tw(`${rows.at(-1)} ${w}`, 15) > (M.gutter - 2) * G && rows.at(-1)) rows.push(w);
    else rows[rows.length - 1] = `${rows.at(-1)} ${w}`.trim();
  rows.forEach((t, j) => {
    g += `<text x="6" y="${y + 18 + j * 20}" class="phase">${esc(t)}</text>`;
  });
});
const rd = (p) => {
  let d = `M${p[0]}`;
  for (let i = 1; i < p.length; i++) {
    if (i === p.length - 1) {
      d += ` L${p[i]}`;
      break;
    }
    const [a, b, c] = [p[i - 1], p[i], p[i + 1]];
    const u = (w) => {
      const n = Math.hypot(w[0] - b[0], w[1] - b[1]),
        k = Math.min(9, n / 2);
      return [b[0] + ((w[0] - b[0]) / n) * k, b[1] + ((w[1] - b[1]) / n) * k];
    };
    d += ` L${u(a)} Q${b} ${u(c)}`;
  }
  return d;
};
let ev = "";
const color = (e) => (e.only ? "only" : e.kind);
L.edges.forEach((e, i) => {
  const r = M.routes[i];
  if (!r) return;
  const pts = r.line.map((p) => p.map((v) => v * G));
  // 육각형은 옆면이 기울어 있어 선 끝을 면까지 늘림
  for (const [p, id, d] of [
    [pts[0], e.from, r.sp.d],
    [pts.at(-1), e.to, r.tp.d],
  ]) {
    const n = M.N[id];
    if (n.kind === "decision" && !(d & 1))
      p[0] += (d === 0 ? -1 : 1) * 14 * (Math.abs(p[1] - n.y * G) / ((n.h * G) / 2));
  }
  const dash = e.inferred ? "2 5" : e.event ? "10 4 2 4" : e.kind === "back" || e.kind === "side" ? "7 5" : "";
  ev += `<path d="${rd(pts)}" class="e" data-f="${esc(e.from)}" data-t="${esc(e.to)}" stroke="${KC[color(e)]}"${dash ? ` stroke-dasharray="${dash}"` : ""}${e.inferred ? ' stroke-opacity=".6"' : ""} marker-end="url(#a-${color(e)})"/>`;
});
const lb = M.labels
  .map((l) => {
    const e = L.edges[l.i];
    return `<text x="${l.x}" y="${l.y + 4.5}" class="el" fill="${KC[color(e)]}" data-f="${esc(e.from)}" data-t="${esc(e.to)}">${esc(l.text)}</text>`;
  })
  .join("");
const inside = new Map(
  (opt("--inside") ?? "")
    .split(",")
    .filter(Boolean)
    .map((s) => s.split("=")),
);
let nv = "";
for (const n of Object.values(M.N)) {
  const x = n.x * G,
    y = n.y * G,
    w = n.w * G,
    h = n.h * G,
    l = x - w / 2,
    t = y - h / 2,
    r = l + w,
    b = t + h,
    tasks = n.tasks ?? [];
  const sh =
    n.kind === "decision"
      ? `<polygon points="${l + 14},${t} ${r - 14},${t} ${r},${y} ${r - 14},${b} ${l + 14},${b} ${l},${y}" class="bx decision"/>`
      : `<rect x="${l}" y="${t}" width="${w}" height="${h}" rx="${n.kind === "stop" ? h / 2 : ["start", "end"].includes(n.kind) ? 24 : 9}" class="bx ${n.kind}"/>`;
  let s = "";
  if (tw(n.title, n.kind === "stop" ? 14 : 15.5) > w - 26) fit.push(`제목이 김: ${n.id} "${n.title}"`);
  if (n.kind === "stop") s = `<text x="${x}" y="${y + 5}" class="xt">${esc(n.title)}</text>`;
  else {
    if (n.sub && tw(n.sub, 13) > w - 20) fit.push(`설명이 김: ${n.id} "${n.sub}"`);
    const cw = tasks.map((id) => Math.max(34, tw(id, 12) + 10)),
      tot = cw.reduce((a, c) => a + c + 4, -4);
    let cxp = x - tot / 2;
    if (tot > w - 24) fit.push(`작업 번호가 넘침: ${n.id}`);
    tasks.forEach((id, i) => {
      const [bg, fg] = VC[info[id].verdict] ?? VC["확인 불가"];
      s += `<rect x="${cxp}" y="${t + 9}" width="${cw[i]}" height="20" rx="5" fill="${bg}" stroke="${bg === "#fff" ? "#8c959f" : bg}"/><text x="${cxp + cw[i] / 2}" y="${t + 23}" class="ct" fill="${fg}">${esc(id)}</text>`;
      cxp += cw[i] + 4;
    });
    if (n.fn) {
      const fw = tw(n.fn, 12) + 14;
      if (fw > w - 24) fit.push(`함수 이름이 김: ${n.id}`);
      s += `<rect x="${x - fw / 2}" y="${t + 9}" width="${fw}" height="20" rx="5" fill="#eef1f4"/><text x="${x}" y="${t + 23}" class="ct" fill="#424a53">${esc(n.fn)}</text>`;
    }
    if (inside.has(n.id))
      s += `<g><circle cx="${r - (n.kind === "decision" ? 24 : 16)}" cy="${b - 16}" r="9" fill="#0969da"/><text x="${r - (n.kind === "decision" ? 24 : 16)}" y="${b - 11}" fill="#fff" style="font-size:15px;font-weight:700">+</text></g>`;
    const o = (tasks.length || n.fn ? 0 : -9) + (n.sub ? 0 : 10);
    s += `<text x="${x}" y="${t + 52 + o}" class="tt">${esc(n.title)}</text>${n.sub ? `<text x="${x}" y="${t + 75 + o}" class="st">${esc(n.sub)}</text>` : ""}`;
  }
  nv += `<g class="n" data-n="${esc(n.id)}" tabindex="0" role="button" aria-label="${esc([...tasks, n.title].join(" "))}">${sh}${s}</g>`;
}
const mk = Object.entries(KC)
  .map(
    ([k, c]) =>
      `<marker id="a-${k}" viewBox="0 0 10 10" refX="9" refY="5" markerUnits="userSpaceOnUse" markerWidth="12" markerHeight="12" orient="auto"><path d="M0,0 L10,5 L0,10 z" fill="${c}"/></marker>`,
  )
  .join("");
const has = (f) => L.edges.some(f),
  nInf = L.edges.filter((e) => e.inferred).length;
const BASIS = {
  spec: "명세에 적힌 로직입니다. 코드가 모든 분기에서 이대로 움직인다는 뜻은 아닙니다.",
  code: "현재 코드에서 읽은 로직입니다. 의도한 설계와 같은지는 알 수 없습니다.",
  both: "명세와 코드의 로직을 겹쳤습니다. 한쪽에만 있는 길은 붉은색입니다.",
};
const lg = [
  `<span><svg viewBox="0 0 30 18"><polygon points="5,1 25,1 29,9 25,17 5,17 1,9" class="bx decision"/></svg>판단</span><span><svg viewBox="0 0 30 18"><rect x="1" y="1" width="28" height="16" rx="4" class="bx"/></svg>처리</span>`,
  has((e) => e.kind === "yes") && `<span style="color:${KC.yes}">━ 통과</span>`,
  has((e) => e.kind === "no") && `<span style="color:${KC.no}">━ 막힘·다른 길</span>`,
  has((e) => e.kind === "back") && `<span style="color:${KC.back}">┅ 되돌아감</span>`,
  has((e) => e.kind === "side") && `<span style="color:${KC.side}">┅ 별도 경로</span>`,
  has((e) => e.event) && `<span>╌·╌ 사건(누르기, 응답)을 거쳐 이어짐 ${L.edges.filter((e) => e.event).length}개</span>`,
  nInf && `<span>┈ 추정 ${nInf}개</span>`,
  ...Object.entries(count).map(
    ([v, c]) =>
      `<span><b style="background:${VC[v][0]};color:${VC[v][1]};border:1px solid ${VC[v][0] === "#fff" ? "#8c959f" : VC[v][0]};border-radius:4px;padding:0 6px">번호</b>${v} ${c}${v === "확인 불가" ? " (고장이라는 뜻이 아님)" : ""}</span>`,
  ),
]
  .filter(Boolean)
  .join("");
const J = (o) => JSON.stringify(o).replace(/</g, "\\u003c");
function insideScript() {
  const docs = Object.fromEntries([...inside].map(([k, f]) => [k, readFileSync(f, "utf8")]));
  return (
    "const D=" +
    J(docs) +
    ";let F=null;function closeInside(){if(F){F.remove();F=null;document.body.style.overflow=''}}function openInside(k){closeInside();F=document.createElement('div');F.style.cssText='position:fixed;inset:0;background:#fff;z-index:9;display:flex;flex-direction:column';F.innerHTML='<div style=\"padding:10px 24px;border-bottom:1px solid #d0d7de;background:#f6f8fa\"><button id=\"bk\" style=\"font:inherit;font-size:14px;font-weight:700;padding:6px 14px;border:1px solid #afb8c1;border-radius:6px;background:#fff;cursor:pointer\">← 전체 지도로</button></div>';const i=document.createElement('iframe');i.title='코드 안쪽 지도';i.style.cssText='flex:1;border:0;width:100%';i.srcdoc=D[k];F.append(i);document.body.append(F);document.body.style.overflow='hidden';F.querySelector('#bk').onclick=closeInside;F.querySelector('#bk').focus()}window.openInside=openInside;document.addEventListener('keydown',v=>{if(v.key==='Escape')closeInside()});if(location.hash.startsWith('#in-')){openInside(location.hash.slice(4));}else "
  );
}
const nodeInfo = Object.fromEntries(
  L.nodes.map((n) => [
    n.id,
    {
      title: n.title,
      tasks: n.tasks ?? [],
      detail: n.detail,
      fn: n.fn,
      goto: n.goto,
      inside: inside.has(n.id) ? n.id : undefined,
      code: codeOf(n.evidence),
      evidence: n.evidence,
    },
  ]),
);
writeFileSync(
  out,
  `<!DOCTYPE html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(L.title)}</title><style>
body{font-family:"Malgun Gothic","Apple SD Gothic Neo","Noto Sans KR","Segoe UI",sans-serif;margin:0;color:#1f2328;background:#fff}
header{padding:18px 24px 10px}h1{font-size:22px;margin:0 0 6px}header p{margin:0 0 8px;font-size:14px;line-height:1.6;max-width:1100px}
.lg{display:flex;flex-wrap:wrap;gap:6px 20px;font-size:13px;color:#424a53;align-items:center}.lg span{display:inline-flex;align-items:center;gap:6px}.lg svg{width:30px;height:18px}
.wrap{overflow-x:auto;padding:0 12px 24px}#m{display:block;width:100%;min-width:${Math.min(VW, 1180)}px;max-width:${VW}px;height:auto;margin:auto}
svg text{font-family:inherit;text-anchor:middle}.lane{font-size:17px;font-weight:700;fill:#1f2328}.lsub{font-size:12.5px;fill:#57606a}
svg .phase{text-anchor:start;font-size:15px;font-weight:700;fill:#1f2328}.pl{stroke:#b4bcc5;stroke-dasharray:2 5}
.bx{fill:#fff;stroke:#8c959f;stroke-width:1.4}.bx.decision{fill:#fff8e1;stroke:#bf8700}.bx.stop{fill:#f1e7de;stroke:#b08968}.bx.external{fill:#f6f8fa;stroke-dasharray:5 4}.bx.start,.bx.end{stroke:#424a53;stroke-width:2}
.tt{font-size:15.5px;font-weight:700;fill:#1f2328}.st{font-size:13px;fill:#57606a}.xt{font-size:14px;font-weight:600;fill:#6b4423}.ct{font-size:12px;font-weight:700}
.e{fill:none;stroke-width:1.8}.el{font-size:13px;font-weight:700;paint-order:stroke;stroke:#fff;stroke-width:4px;stroke-linejoin:round}
.n{cursor:pointer;outline:none}.n:focus-visible .bx,.n.on .bx{stroke:#0969da;stroke-width:3}.pick .e:not(.on),.pick .el:not(.on){opacity:.12}.pick .n:not(.on):not(.near){opacity:.3}.e.on{stroke-width:3}
#card{position:fixed;right:18px;top:18px;width:${target ? 560 : 360}px;max-width:calc(100vw - 68px);max-height:calc(100vh - 66px);overflow:auto;overflow-wrap:anywhere;background:#fff;border:1px solid #afb8c1;border-radius:10px;box-shadow:0 6px 24px #0003;padding:14px 16px;font-size:13.5px;line-height:1.55;display:none}
#card pre{font:12px/1.5 Consolas,"D2Coding",monospace;background:#f6f8fa;border-radius:6px;padding:8px;overflow-x:auto;overflow-wrap:normal;margin:4px 0 8px}#card .go{display:inline-block;background:#0969da;color:#fff;border-radius:6px;padding:6px 14px;cursor:pointer;font-weight:700}#card h3{margin:14px 0 4px;font-size:15px}#card p{margin:3px 0}#card b.y{color:#1a7f37}#card b.no{color:#b35900}#card .m{color:#57606a;font-size:12.5px}#card button{float:right;border:0;background:#eef1f4;border-radius:6px;padding:4px 10px;cursor:pointer;font:inherit}
</style></head><body><header><h1>${esc(L.title)}</h1><p>${esc(L.intro)} ${BASIS[L.basis] ?? ""}${L.commit ? ` 기준 커밋 ${esc(L.commit)}.` : ""}${inside.size ? " 파란 + 표시가 있는 상자는 코드 안쪽까지 들어가 볼 수 있습니다." : ""} 상자를 누르면 그 단계의 규칙과 이어지는 길만 보입니다.</p><div class="lg">${lg}</div></header>
<div class="wrap"><svg id="m" viewBox="0 0 ${VW} ${VH}" role="group" aria-label="${esc(L.title)}"><defs>${mk}</defs>${g}<g>${ev}</g>${nv}<g pointer-events="none">${lb}</g></svg></div><aside id="card"></aside>
<script>const I=${J(info)},N=${J(nodeInfo)};
const m=document.getElementById('m'),c=document.getElementById('card'),h=s=>String(s??'').replace(/&/g,'&amp;').replace(/</g,'&lt;'),row=(k,v,z)=>v?'<p>'+(k?'<b class="'+(z||'')+'">'+k+'</b> ':'')+h(v)+'</p>':'';let cur=null;
function clear(){cur=null;m.classList.remove('pick');m.querySelectorAll('.on,.near').forEach(x=>x.classList.remove('on','near'));c.style.display='none'}
function pick(id){if(cur===id)return clear();clear();const n=N[id];if(!n)return;cur=id;m.classList.add('pick');const near=new Set();m.querySelectorAll('[data-f]').forEach(x=>{if(x.dataset.f===id||x.dataset.t===id){x.classList.add('on');near.add(x.dataset.f).add(x.dataset.t)}});m.querySelectorAll('.n').forEach(x=>{if(x.dataset.n===id)x.classList.add('on');else if(near.has(x.dataset.n))x.classList.add('near')});
let b=n.tasks.length?'':'<h3>'+h(n.title)+'</h3>';if(n.inside)b+='<p><a class="go" data-open="'+n.inside+'">코드 안쪽 보기</a></p>';if(n.goto)b+='<p><a class="go" data-open="'+n.goto[0]+'">'+h(n.goto[1])+'</a></p>';if(n.fn)b+='<p class="m">'+h(n.fn)+'</p>';b+=row('',n.detail);b+=(n.code||[]).map(x=>'<p class="m">'+h(x.at)+'</p><pre>'+h(x.code)+'</pre>').join('');b+=n.tasks.map(k=>{const i=I[k];return '<h3>'+h(k)+' '+h(i.title)+'</h3>'+row('',i.process)+row('판단',i.decision)+row('예',i.yes,'y')+row('아니오',i.no,'no')+(i.out.length?'<p class="m">넘기는 곳: '+i.out.map(o=>'<b>'+h(o[0])+'</b> '+h(o[1])).join(' · ')+'</p>':'')+(i.verdict?'<p class="m">검증 '+h(i.verdict)+(i.cov?' · 시나리오 대응 '+h(i.cov):'')+(i.note?' · '+h(i.note):'')+'</p>':'')}).join('');if(n.evidence&&n.evidence.length&&!(n.code||[]).length)b+='<p class="m">근거: '+n.evidence.map(h).join(', ')+'</p>';
c.innerHTML='<button>닫기</button>'+b;c.style.display='block';c.scrollTop=0;c.querySelector('button').onclick=clear;c.querySelectorAll('[data-open]').forEach(a=>{a.tabIndex=0;a.setAttribute('role','button');a.onclick=()=>(window.openInside||parent.openInside)(a.dataset.open);a.onkeydown=v=>{if(v.key==='Enter')a.onclick()}})}
m.addEventListener('click',v=>{const n=v.target.closest('.n');n?pick(n.dataset.n):clear()});m.addEventListener('keydown',v=>{if(v.key==='Enter'||v.key===' '){const n=v.target.closest('.n');if(n){v.preventDefault();pick(n.dataset.n)}}});document.addEventListener('keydown',v=>{if(v.key==='Escape')clear()});
${inside.size ? insideScript() : ""}if(location.hash)pick(decodeURIComponent(location.hash.slice(1)));</script></body></html>`,
);

const issues = [...M.issues, ...fit];
process.stdout.write(`지도 저장: ${out} (${VW}x${VH})\n`);
for (const i of issues) process.stdout.write(`겹침/넘침: ${i}\n`);
process.stdout.write(issues.length ? `확인할 곳 ${issues.length}건\n` : "겹침 없음(계산 기준)\n");

const png = opt("--png");
if (png) {
  const chrome = [
    process.env.CHROME_PATH,
    "C:/Program Files/Google/Chrome/Application/chrome.exe",
    "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  ].find((p) => p && existsSync(p));
  if (!chrome) process.stdout.write("그림 확인 못 함: Chrome을 찾지 못함 (CHROME_PATH로 지정)\n");
  else {
    const prof = mkdtempSync(path.join(os.tmpdir(), "map-chrome-"));
    if (existsSync(png)) rmSync(png);
    spawnSync(
      chrome,
      [
        "--headless",
        "--disable-gpu",
        `--user-data-dir=${prof}`,
        `--window-size=${VW + 24},${VH + 190}`,
        `--screenshot=${path.resolve(png)}`,
        pathToFileURL(path.resolve(out)).href,
      ],
      { timeout: 45000, stdio: "ignore" },
    );
    try {
      rmSync(prof, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {}
    process.stdout.write(existsSync(png) ? `그림 저장: ${png} (눈으로 확인할 것)\n` : "그림 확인 못 함: 렌더링 실패\n");
  }
}
process.exitCode = issues.length ? 1 : 0;
