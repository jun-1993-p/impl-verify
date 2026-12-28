#!/usr/bin/env node
// 대상이 새 커밋으로 바뀌었을 때 logic.json의 "파일:줄" 근거를 새 줄 번호로 옮깁니다.
// 사용법: node move-logic.mjs <대상 git 폴더> <이전 커밋> <새 커밋> <출력 폴더> <logic.json...>
// 내용이 그대로인 줄은 번호만 옮기고, 바뀐 줄은 "다시 읽을 곳"으로 새 코드와 함께 출력합니다. 그 부분만 읽고 고치면 됩니다.
// 새로 생긴 분기는 찾지 못합니다. flow.mts check --missing으로 지도에 없는 조건을 확인합니다.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const [root, from, to, outDir, ...files] = process.argv.slice(2);
if (!files.length) {
  process.stderr.write("사용법: node move-logic.mjs <대상> <이전 커밋> <새 커밋> <출력 폴더> <logic.json...>\n");
  process.exit(2);
}
const git = (...a) => {
  const r = spawnSync("git", ["-C", root, ...a], { encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.status !== 0) {
    process.stderr.write(r.stderr);
    process.exit(2);
  }
  return r.stdout;
};
const sha = git("rev-parse", "--short", `${to}^{commit}`).trim();
const status = {};
for (const l of git("diff", "--name-status", "-M", from, to).split("\n")) {
  const [s, a, b] = l.split("\t");
  if (a) status[a] = { s: s[0], to: b ?? a };
}
const cache = {};
function info(f) {
  if (cache[f]) return cache[f];
  const st = status[f];
  if (!st) return (cache[f] = { same: true });
  if (st.s === "D") return (cache[f] = { gone: true });
  const hunks = [
    ...git("diff", "-U0", "-M", from, to, "--", f, st.to).matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm),
  ].map((m) => ({ a: +m[1], n: +(m[2] ?? 1), b: +m[3], k: +(m[4] ?? 1) }));
  return (cache[f] = { to: st.to, hunks, text: git("show", `${to}:${st.to}`).split(/\r?\n/) });
}
function move(ev) {
  const m = /^(.+):(\d+)(?:-(\d+))?$/.exec(ev);
  if (!m || ev.startsWith("spec:")) return { ev };
  const i = info(m[1]);
  if (i.same) return { ev };
  if (i.gone) return { ev, why: "파일이 없어짐" };
  const a = +m[2],
    b = +(m[3] ?? a);
  // 삽입(n=0)은 a줄 뒤에 들어감
  const shift = (x, end) =>
    i.hunks.reduce(
      (d, h) => ((h.n ? h.a + h.n - 1 : h.a) < x || (!end && h.n && h.a + h.n - 1 < x) ? d + h.k - h.n : d),
      0,
    ) + x;
  const hit = i.hunks.filter((h) => (h.n ? h.a <= b && h.a + h.n - 1 >= a : h.a >= a && h.a < b));
  const x = hit.some((h) => h.n && h.a <= a) ? hit[0].b : shift(a),
    y = Math.max(
      x,
      hit.some((h) => h.n && h.a + h.n - 1 >= b) ? hit.at(-1).b + Math.max(1, hit.at(-1).k) - 1 : shift(b, true),
    );
  return {
    ev: `${i.to}:${x}${y > x ? "-" + y : ""}`,
    ...(hit.length
      ? {
          why: "내용이 바뀜",
          code: i.text
            .slice(x - 1, y)
            .map((l, j) => `${x + j}  ${l}`)
            .join("\n"),
        }
      : {}),
  };
}
mkdirSync(outDir, { recursive: true });
let kept = 0;
const read = new Map();
for (const f of files) {
  const L = JSON.parse(readFileSync(f, "utf8"));
  const go = (o, where) => {
    if (o.evidence)
      o.evidence = o.evidence.map((e) => {
        const r = move(e);
        if (r.why) {
          const k = `${r.ev} (이전 ${e}) ${r.why}`;
          if (!read.has(k)) read.set(k, { code: r.code, at: [] });
          read.get(k).at.push(`${path.basename(f)} ${where}`);
        } else kept++;
        return r.ev;
      });
  };
  L.nodes.forEach((n) => go(n, n.id));
  L.edges.forEach((e) => go(e, `${e.from}→${e.to}`));
  L.commit = sha;
  writeFileSync(path.join(outDir, path.basename(f)), `${JSON.stringify(L, null, 1)}\n`);
}
process.stdout.write(`${from} → ${sha}: 그대로 옮긴 근거 ${kept}개, 다시 읽을 곳 ${read.size}개\n`);
let last = "";
for (const [k, v] of read) {
  process.stdout.write(`\n[${v.at.join(", ")}]\n${k}\n`);
  if (v.code && v.code !== last) process.stdout.write(`${v.code}\n`);
  last = v.code;
}
