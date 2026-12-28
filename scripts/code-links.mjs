// 폴더 사이의 연결을 셉니다. build-view.mjs가 불러 씁니다. 코드를 실행하지 않습니다.
// 호출 색인(flow.db)이 있으면 실제 호출로, 없으면 import(JS/TS, 파이썬)로 셉니다. 실행 중에 정해지는 연결은 나오지 않습니다.
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const SKIP =
    /^(\..*|node_modules|dist|build|out|coverage|vendor|venv|env|__pycache__|site-packages|tests?|__tests__|testing|e2e|examples?)$/i,
  SRC = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|py)$/,
  NOT = /(\.d\.[mc]?ts$)|[._-](test|spec)\.\w+$|^test_|^conftest\.py$|\.config\.\w+$|\.min\.js$/;
function walk(root, dir = "", out = []) {
  for (const n of readdirSync(path.join(root, dir)).sort()) {
    const f = dir ? `${dir}/${n}` : n,
      s = lstatSync(path.join(root, f));
    if (s.isSymbolicLink()) continue;
    if (s.isDirectory()) {
      if (!SKIP.test(n)) walk(root, f, out);
    } else if (SRC.test(n) && !NOT.test(n) && s.size < 1e6) out.push(f);
  }
  return out;
}
const strip = (s) =>
  s.replace(/("(?:[^"\\\n]|\\.)*")|('(?:[^'\\\n]|\\.)*')|\/\*[\s\S]*?\*\/|(?<=^|\s)\/\/[^\n]*/g, (m, a, b) =>
    a || b ? m : " ",
  );

export function codeLinks(target, graph) {
  const files = graph
      ? graph.files.filter((f) => f.role !== "test" && existsSync(path.join(target, f.path))).map((f) => f.path)
      : walk(target),
    set = new Set(files),
    dirs = files.map((f) => f.split("/").slice(0, -1));
  let pre = 0;
  while (files.length && dirs.every((d) => d.length > pre && d[pre] === dirs[0][pre])) pre++; // 모두 같은 앞 폴더(src 등)는 뗌
  // 파일 몇 개만 바깥에 있을 때도 src 아래는 src를 떼고 묶음
  const parts = (d) => (pre ? d.slice(pre) : d[0] === "src" ? d.slice(1) : d),
    at = (n) => (f) => parts(f.split("/").slice(0, -1)).slice(0, n).join("/") || "(맨 위)";
  let grp = at(2);
  if (new Set(files.map(grp)).size > 60) grp = at(1);
  let alias = [];
  try {
    const c =
      JSON.parse(strip(readFileSync(path.join(target, "tsconfig.json"), "utf8")).replace(/,(\s*[}\]])/g, "$1"))
        .compilerOptions ?? {};
    alias = Object.entries(c.paths ?? {}).flatMap(([k, v]) =>
      v.map((x) => [k.replace(/\*$/, ""), path.posix.join(c.baseUrl ?? ".", x.replace(/\*$/, "")), k.endsWith("*")]),
    );
  } catch {}
  const js = (t) =>
    [
      t,
      ...["ts", "tsx", "mts", "js", "jsx", "mjs"].map((e) => `${t}.${e}`),
      t.replace(/\.([mc]?)jsx?$/, ".$1ts"),
      t.replace(/\.jsx?$/, ".tsx"),
      ...["ts", "tsx", "js", "mjs"].map((e) => `${t}/index.${e}`),
    ].find((x) => set.has(x));
  const py = (t) => [`${t}.py`, `${t}/__init__.py`].find((x) => set.has(x)),
    roots = [
      ...new Set([
        "",
        "src/",
        dirs[0]
          ?.slice(0, pre)
          .map((d) => d + "/")
          .join("") ?? "",
      ]),
    ];
  const folders = {},
    links = {};
  let missing = 0;
  // 호출 색인(flow.mjs index)이 있으면 import 글자 대신 실제로 부르는 횟수를 셈
  if (graph) {
    for (const f of files) {
      const g = (folders[grp(f)] ??= { files: [], lines: 0 });
      g.files.push(f);
      g.lines += readFileSync(path.join(target, f), "utf8").split("\n").length;
    }
    for (const e of graph.links)
      if (e.calls && set.has(e.a) && set.has(e.b) && grp(e.a) !== grp(e.b)) {
        const k = JSON.stringify([grp(e.a), grp(e.b)]);
        links[k] = (links[k] ?? 0) + Number(e.calls);
      }
    return {
      files: files.length,
      folders,
      links: Object.entries(links).map(([k, n]) => {
        const [a, b] = JSON.parse(k);
        return { a, b, n };
      }),
      missing,
      calls: true,
    };
  }
  for (const f of files) {
    const raw = readFileSync(path.join(target, f), "utf8"),
      g = (folders[grp(f)] ??= { files: [], lines: 0 }),
      dir = path.posix.dirname(f),
      hits = [];
    g.files.push(f);
    g.lines += raw.split("\n").length;
    if (f.endsWith(".py"))
      for (const m of raw.matchAll(
        /^[ \t]*(?:from[ \t]+(\.*)([\w.]*)[ \t]+import[ \t]+(\([^)]*\)|[^\n#]+)|import[ \t]+([^\n#]+))/gm,
      )) {
        if (m[4]) {
          for (const x of m[4].split(",")) {
            const t = x.trim().split(/\s/)[0].replaceAll(".", "/");
            hits.push(roots.map((r) => py(r + t)).find(Boolean));
          }
          continue;
        }
        const up = m[1] ? path.posix.join(dir, "../".repeat(m[1].length - 1)) : null,
          mod = m[2].replaceAll(".", "/"),
          bases = up !== null ? [path.posix.join(up, mod)] : roots.map((r) => r + mod);
        const names = m[3]
            .replace(/[()]/g, "")
            .split(",")
            .map((x) => x.trim().split(/\s/)[0])
            .filter(Boolean),
          sub = names.map((n) => bases.map((b) => py(`${b}/${n}`)).find(Boolean)).filter(Boolean);
        hits.push(...(sub.length ? sub : [bases.map(py).find(Boolean)]));
      }
    else
      for (const m of strip(raw).matchAll(
        /(?:^|[\n;])\s*(?:import|export)\s+(type\s+)?(?:[^"';]*?\sfrom\s+|[^"';]*?\}\s*from\s*)?["']([^"'\n]+)["']|(?:import|require)\(\s*["']([^"'\n]+)["']\s*\)/g,
      )) {
        const t = m[2] ?? m[3];
        if (m[1]) continue; // 타입만 가져오는 것은 실행 연결이 아님
        if (t.startsWith(".")) {
          const h = js(path.posix.join(dir, t));
          if (h) hits.push(h);
          else if (/^[^.]*$|\.[mc]?[jt]sx?$/.test(path.posix.basename(t))) missing++;
        } else
          for (const [k, v, star] of alias)
            if (star ? t.startsWith(k) : t === k) {
              const h = js(path.posix.join(v, star ? t.slice(k.length) : ""));
              if (h) {
                hits.push(h);
                break;
              }
            }
      }
    for (const h of new Set(hits.filter(Boolean)))
      if (grp(h) !== grp(f)) {
        const k = JSON.stringify([grp(f), grp(h)]);
        links[k] = (links[k] ?? 0) + 1;
      }
  }
  return {
    files: files.length,
    folders,
    links: Object.entries(links).map(([k, n]) => {
      const [a, b] = JSON.parse(k);
      return { a, b, n };
    }),
    missing,
  };
}
