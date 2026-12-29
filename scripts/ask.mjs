#!/usr/bin/env node
// 만들어 둔 결과(atlas.html)에 묻습니다. 대상 코드나 다른 파일은 필요 없습니다.
// 사용법: node ask.mjs find "동의를 거둬들이는 곳" [--in <결과 폴더>] [--n 10] [--json]     글자와 뜻으로 찾기
//         node ask.mjs cypher "MATCH (a:Function)-[:CALLS]->(b) RETURN b.name, count(*) AS n ORDER BY n DESC LIMIT 5" [--in ..] [--json]
//         node ask.mjs schema                                                            그래프에 있는 이름표, 속성, 관계
//         node ask.mjs serve [--in ..] [--port 4870]                                     이 컴퓨터에서만 열리는 주소. 화면에서도 뜻으로 찾을 수 있음
// --in이 없으면 ~/spec-atlas-results에서 가장 최근 결과를 씁니다.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { cypher, kindOf } from "./cypher.mts";
import { docs, meanRows, mix, near, SCHEMA, unpack, words, world } from "./find.mjs";

const [mode, ...rest] = process.argv.slice(2),
  opt = (n) => {
    const i = rest.indexOf(n);
    return i < 0 ? null : rest[i + 1];
  },
  text = rest[0]?.startsWith("--") ? undefined : rest[0],
  die = (m) => {
    process.stderr.write(`${m}\n`);
    process.exit(1);
  },
  say = (s) => process.stdout.write(`${s}\n`);
if (mode === "schema") {
  say("이름표 (영어나 한글)");
  for (const [a, b, p] of SCHEMA.nodes) say(`  ${a} = ${b}: ${p}`);
  say("관계");
  for (const [a, b] of SCHEMA.rels) say(`  ${a}: ${b}`);
  process.exit(0);
}
if (!["find", "cypher", "serve"].includes(mode) || (mode !== "serve" && !text?.trim()))
  die('사용법: node ask.mjs find "찾을 말" | cypher "질의" | schema | serve   [--in <결과 폴더>]');
const home = path.join(os.homedir(), "spec-atlas-results"),
  // 결과 폴더의 화면. 예전 결과는 system.html
  screen = (dir) => {
    const f = path.join(dir, "atlas.html");
    return existsSync(f) ? f : path.join(dir, "system.html");
  },
  latest = () =>
    [home, path.join(os.homedir(), "impl-verify-results")]
      .filter((h) => existsSync(h))
      .flatMap((h) => readdirSync(h).map((d) => screen(path.join(h, d))))
      .filter((f) => existsSync(f))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0]; // 뒤의 것은 예전 이름일 때의 결과
const given = opt("--in"),
  file = given ? (/\.html$/.test(given) ? path.resolve(given) : screen(path.resolve(given))) : latest();
if (!file || !existsSync(file)) die(`결과 화면이 없음: ${file ?? home}. --in으로 결과 폴더를 줄 것`);
const html = readFileSync(file, "utf8"),
  part = (id) => {
    const m = new RegExp(`<script id="${id}" type="application/json">([\\s\\S]*?)</script>`).exec(html);
    return m ? JSON.parse(m[1]) : die(`spec-atlas의 결과 화면이 아님: ${file}`);
  };
if (!given) process.stderr.write(`결과: ${path.dirname(file)}\n`);

if (mode === "serve") {
  const port = +(opt("--port") ?? 4870),
    { embed } = await import("./meaning.mjs");
  if (!part("view").mean) process.stderr.write("주의: 이 결과에는 뜻 자료가 없어 글자로만 찾음\n");
  // 이 컴퓨터에서만 열림. 다른 이름으로 들어온 요청은 받지 않음
  const s = createServer(async (q, r) => {
    const end = (c, t, b) => {
      r.writeHead(c, {
        "Content-Type": `${t}; charset=utf-8`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "no-store",
      });
      r.end(b);
    };
    const u = new URL(q.url, "http://127.0.0.1");
    if (
      ![`127.0.0.1:${s.address().port}`, `localhost:${s.address().port}`].includes(q.headers.host) ||
      q.method !== "GET"
    )
      return end(403, "text/plain", "거절함");
    if (u.pathname === "/") return end(200, "text/html", html);
    if (u.pathname !== "/vec") return end(404, "text/plain", "없음");
    const t = (u.searchParams.get("q") ?? "").trim();
    if (!t || t.length > 500) return end(400, "text/plain", "1~500자로 물을 것");
    try {
      end(200, "application/json", JSON.stringify([...(await embed([t]))[0]]));
    } catch (e) {
      process.stderr.write(`${e.message}\n`);
      end(500, "text/plain", "뜻 모델을 쓸 수 없음");
    }
  });
  s.on("error", (e) =>
    die(e.code === "EADDRINUSE" ? `${port}번을 이미 쓰고 있음. --port로 다른 번호를 줄 것` : e.message),
  );
  s.listen(port, "127.0.0.1", () => say(`열 주소: http://127.0.0.1:${s.address().port}/\n끝낼 때는 Ctrl+C`));
} else {
  const D = part("data"),
    V = part("view");
  if (mode === "cypher") {
    let r;
    try {
      r = cypher(world(D, V), text, { ms: 30000 });
    } catch (e) {
      die(`질의 오류: ${e.message}`);
    }
    const show = (v) => {
      const k = kindOf(v);
      return k === "node"
        ? v.props.file
          ? `${v.props.name} (${v.props.file}:${v.props.line})`
          : `${v.props.path ?? v.props.name}`
        : k === "rel"
          ? `-[${v.type}]->`
          : k === "path"
            ? v.path.map((x, i) => (i % 2 ? (x.a === v.path[i - 1] ? "→" : "←") : show(x))).join(" ")
            : k === "list"
              ? `[${v.map(show).join(", ")}]`
              : k === "map"
                ? JSON.stringify(v)
                : v === null
                  ? "없음"
                  : String(v);
    };
    const flat = (v) => {
      const k = kindOf(v);
      return k === "node"
        ? { labels: v.labels, ...v.props }
        : k === "rel"
          ? { type: v.type, ...v.props }
          : k === "path"
            ? v.path.map(flat)
            : k === "list"
              ? v.map(flat)
              : v;
    };
    if (rest.includes("--json"))
      say(
        JSON.stringify(
          {
            rows: r.rows.map((x) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, flat(v)]))),
            notes: r.notes,
          },
          null,
          1,
        ),
      );
    else {
      say(r.cols.join(" | "));
      for (const x of r.rows.slice(0, 200)) say(r.cols.map((c) => show(x[c])).join(" | "));
      say(`${r.rows.length}줄${r.rows.length > 200 ? " (앞의 200줄만 보임)" : ""}`);
      for (const n of r.notes) say(`주의: ${n}`);
    }
  } else {
    const L = docs(D, V),
      R = meanRows(L),
      w = words(L)(text);
    let m = null,
      why = "";
    if (!V.mean || V.mean.n !== R.length) why = "이 결과에는 뜻 자료가 없음";
    else
      try {
        const { embed, MODEL } = await import("./meaning.mjs");
        if (V.mean.model !== MODEL) why = "뜻 자료를 만든 모델이 지금 것과 다름. finish를 다시 실행할 것";
        else m = near(unpack(V.mean.v), (await embed([text]))[0], R);
      } catch (e) {
        why = e.message;
      }
    const n = +(opt("--n") ?? 10),
      all = mix(w, m, L, 400),
      talk = new Set(["칸", "작업", "위키"]),
      out = [
        ["코드", all.filter((x) => !talk.has(L[x.i].kind)).slice(0, n)],
        ["흐름과 문서", all.filter((x) => talk.has(L[x.i].kind)).slice(0, Math.ceil(n / 2))],
      ];
    if (rest.includes("--json"))
      say(
        JSON.stringify(
          {
            meaning: !!m,
            results: out.flatMap(([, l]) =>
              l.map((x) => ({
                kind: L[x.i].kind,
                title: L[x.i].title,
                at: L[x.i].sub,
                note: L[x.i].note || undefined,
                by: [x.w && "글자", x.m && "뜻"].filter(Boolean),
              })),
            ),
          },
          null,
          1,
        ),
      );
    else {
      if (!m) say(`글자로만 찾음: ${why}`);
      for (const [t, l] of out) {
        say(`\n${t}`);
        l.forEach((x, i) => {
          const d = L[x.i];
          say(
            `${String(i + 1).padStart(2)}. [${d.kind}] ${d.title}  ${d.sub}${d.note ? `\n      ${d.note.slice(0, 120)}` : ""}`,
          );
        });
        if (!l.length) say("  없음");
      }
      if (m) say("\n가까운 순서이며, 맞는 답이라는 뜻은 아님");
    }
  }
}
