#!/usr/bin/env node
// 로직 지도를 이미지 파일 없이 마크다운 글만으로 넣습니다. 게시할 곳마다 그림으로 바꿔 주는 문법이 달라 파일을 따로 만듭니다.
// 사용법: node map-md.mjs <maps.json> --report <report.md> [--formats github,velog,text]
//         node map-md.mjs <logic.json> --format github|velog|text   (지도 하나를 화면에 출력)
//   github: Mermaid (GitHub 저장소, 위키)
//   velog : KaTeX 수식의 상자와 화살표. 색은 velog가 남겨 두는 # 형식의 글자색만 씀
//   text  : 코드 블록 안의 글자 순서도. 어디서나 보임
// report.md에 {{로직 지도}} 한 줄이 있어야 합니다. 그 자리를 지도로 바꿔 report-github.md처럼 저장하고 원본은 고치지 않습니다.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const file = process.argv[2],
  opt = (k) => {
    const i = process.argv.indexOf(k);
    return i < 0 ? undefined : process.argv[i + 1];
  };
const die = (m) => {
  process.stderr.write(`${m}\n`);
  process.exit(2);
};
if (!file) die("사용법: node map-md.mjs <maps.json> --report <report.md> | <logic.json> --format github|velog|text");
const read = (f) => JSON.parse(readFileSync(f, "utf8"));
const COLOR = {
  decision: "#d97706",
  stop: "#e03131",
  start: "#2f9e44",
  end: "#2f9e44",
  external: "#868e96",
  process: "#1c7ed6",
};
const FILL = {
  decision: "#fff3bf",
  stop: "#ffe3e3",
  start: "#d3f9d8",
  end: "#d3f9d8",
  external: "#f1f3f5",
  process: "#e7f5ff",
};
const MARK = {
  일치: ["🟢", "#2f9e44"],
  차이: ["🔴", "#e03131"],
  미구현: ["🟣", "#9775fa"],
  "확인 불가": ["⚪", "#868e96"],
};

// 단계 안에서 주 흐름(main, yes)을 먼저 따라가 위에서 아래로 이어지게 순서를 정함
function load(o) {
  const by = Object.fromEntries(o.nodes.map((n) => [n.id, n])),
    out = (id) => o.edges.filter((e) => e.from === id);
  for (const e of o.edges) if (!by[e.from] || !by[e.to]) die(`없는 노드로 가는 선: ${e.from} → ${e.to}`);
  const leaf = new Set(o.nodes.filter((n) => n.kind === "stop" && !out(n.id).length).map((n) => n.id)),
    ids = [];
  const rank = (e) => (out(e.to).length ? 0 : 2) + ({ main: 0, yes: 0 }[e.kind] ?? (/^예/.test(e.label ?? "") ? 0 : 1)); // 거기서 끝나는 곁가지는 나중에
  for (const p of o.phases) {
    const left = new Set(o.nodes.filter((n) => n.phase === p.id && !leaf.has(n.id)).map((n) => n.id));
    while (left.size) {
      // 같은 단계의 남은 노드에서 들어오는 선이 없는 노드부터 시작. 모두 돌고 있으면 적힌 순서대로
      let id =
        [...left].find((x) => !o.edges.some((e) => e.to === x && e.from !== x && left.has(e.from))) ?? [...left][0];
      while (id) {
        ids.push(id);
        left.delete(id);
        id = out(id)
          .filter((e) => left.has(e.to))
          .sort((a, b) => rank(a) - rank(b))[0]?.to;
      }
    }
  }
  if (ids.length + leaf.size !== o.nodes.length) die("단계(phase)가 없는 노드가 있음");
  const num = Object.fromEntries(ids.map((id, i) => [id, i + 1]));
  // 노드마다 바로 아래로 이어지는 선(down)과 옆으로 가는 선(rest)
  const rows = (p) => {
    const m = ids.filter((id) => by[id].phase === p.id);
    return m.map((id, k) => {
      const es = out(id),
        down = es.find((e) => e.to === m[k + 1]);
      return { n: by[id], down, rest: es.filter((e) => e !== down), last: k === m.length - 1 };
    });
  };
  return { by, leaf, ids, num, rows };
}

function text(o, mark) {
  const { by, leaf, num, rows } = load(o),
    sym = { decision: "◇", stop: "■", start: "●", end: "◎", external: "☁", process: "□" };
  return o.phases
    .map((p) => {
      const L = [];
      for (const { n, down, rest, last } of rows(p)) {
        const tags = (n.tasks ?? []).map((t) => (MARK[mark[t]]?.[0] ?? "") + t).join(" ");
        L.push(`${sym[n.kind]} ${num[n.id]}. ${n.title}${tags ? `  ${tags}` : ""}`);
        if (n.sub) L.push(`${down || rest.length ? "│" : " "}     ${n.sub}`);
        rest.forEach((e, i) =>
          L.push(
            `${!down && i === rest.length - 1 ? "└" : "├"}─${e.label ? ` ${e.label} ` : ""}─▶ ${leaf.has(e.to) ? "■" : `${num[e.to]}.`} ${by[e.to].title}`,
          ),
        );
        if (down) L.push(`│${down.label ? ` ${down.label}` : ""}`, "▼");
        else if (!last) L.push("");
      }
      return `**${p.title}**\n\n\`\`\`text\n${L.join("\n")}\n\`\`\``;
    })
    .join("\n\n");
}

function mermaid(o, mark) {
  const { by, leaf, ids } = load(o),
    all = [...ids, ...leaf],
    at = Object.fromEntries(all.map((id, i) => [id, i]));
  const q = (s) =>
    s.replace(/#/g, "#35;").replace(/"/g, "#quot;").replace(/</g, "#lt;").replace(/>/g, "#gt;").replace(/`/g, "#96;");
  const S = {
    decision: ["{{", "}}"],
    start: ["([", "])"],
    end: ["([", "])"],
    external: ["[/", "/]"],
    stop: ["[", "]"],
    process: ["[", "]"],
  };
  const L = ['%%{init: {"flowchart": {"nodeSpacing": 20, "rankSpacing": 32}}}%%', "flowchart TD"];
  for (const id of all) {
    const n = by[id],
      tags = (n.tasks ?? []).map((t) => (MARK[mark[t]]?.[0] ?? "") + t).join(" ");
    L.push(
      `  n${at[id]}${S[n.kind][0]}"${[n.title, n.sub, tags].filter(Boolean).map(q).join("<br/>")}"${S[n.kind][1]}:::k_${n.kind}`,
    );
  }
  for (const e of [...o.edges].sort((a, b) => at[a.from] - at[b.from]))
    L.push(`  n${at[e.from]} -->${e.label ? `|"${q(e.label)}"|` : ""} n${at[e.to]}`);
  for (const k of new Set(o.nodes.map((n) => n.kind)))
    L.push(`  classDef k_${k} fill:${FILL[k]},stroke:${COLOR[k]},color:#212529`);
  return `\`\`\`mermaid\n${L.join("\n")}\n\`\`\``;
}

function katex(o, mark) {
  const { by, leaf, num, rows } = load(o),
    esc = { "\\": "\\textbackslash{}", "^": "\\textasciicircum{}", "~": "\\textasciitilde{}" };
  const x = (s) => `\\textsf{${s.replace(/[\\^~%&#_${}]/g, (c) => esc[c] ?? `\\${c}`)}}`,
    col = (c, s) => `{\\color{${c}}${s}}`;
  const box = (n) => {
    const b = col(
      COLOR[n.kind],
      `\\boxed{\\begin{array}{c}${x(`${num[n.id]}. ${n.title}`)}${n.sub ? ` \\\\ \\scriptsize ${x(n.sub)}` : ""}\\end{array}}`,
    );
    const t = (n.tasks ?? []).map((k) => col(MARK[mark[k]]?.[1] ?? COLOR.external, `\\bullet${x(k)}`));
    return t.length ? `\\begin{array}{c}${b} \\\\ \\scriptsize ${t.join("\\ ")}\\end{array}` : b;
  };
  const to = (id) => col(COLOR[by[id].kind], x(`${leaf.has(id) ? "■" : `${num[id]}.`} ${by[id].title}`));
  return o.phases
    .map((p) => {
      const R = [];
      for (const { n, down, rest, last } of rows(p)) {
        const br = rest.map((e) => `${e.label ? `${x(e.label)}\\ ` : ""}\\longrightarrow\\ ${to(e.to)}`);
        R.push(`${box(n)} & ${br.length > 1 ? `\\begin{array}{l}${br.join(" \\\\ ")}\\end{array}` : (br[0] ?? "")}`);
        if (down) R.push(`\\big\\downarrow${down.label ? `\\mathrlap{\\ ${x(down.label)}}` : ""} &`);
        else if (!last) R.push("\\\\[-0.4em] &");
      }
      return `**${p.title}**\n\n$$\n\\footnotesize\\begin{array}{cl}\n${R.join(" \\\\\n")}\n\\end{array}\n$$`;
    })
    .join("\n\n");
}

const DRAW = { github: mermaid, velog: katex, text },
  colors = "파란색은 처리, 빨간색은 멈춤, 초록색은 시작과 끝, 회색은 외부입니다.",
  go = "번호는 옮겨 갈 단계이고, 지도마다 새로 매깁니다.";
const LEGEND = {
  github: `노란색은 판단, ${colors}`,
  velog: `위에서 아래로 읽습니다. 주황색은 판단, ${colors} 옆 화살표의 ${go}`,
  text: `위에서 아래로 읽습니다. \`◇\`는 판단, \`□\`는 처리, \`■\`는 멈춤, \`●\`는 시작, \`◎\`는 끝, \`☁\`는 외부입니다. \`─▶\` 뒤의 ${go}`,
};
const known = (f) => DRAW[f] ?? die(`모르는 형식: ${f} (github, velog, text 중 하나)`);

const top = read(file),
  report = opt("--report");
if (top.nodes) {
  process.stdout.write(`${known(opt("--format") ?? "text")(top, {})}\n`);
  process.exit(0);
}
if (!report) die("--report <report.md>가 필요함");
const base = path.dirname(path.resolve(file)),
  at = (f) => path.resolve(base, f),
  src = readFileSync(report, "utf8"),
  slot = /^\{\{로직 지도\}\}[ \t]*\r?$/gm;
if ((src.match(slot) ?? []).length !== 1) die("report.md에 {{로직 지도}} 줄이 정확히 하나 있어야 함");
const mark =
  top.verdicts && existsSync(at(top.verdicts))
    ? Object.fromEntries(read(at(top.verdicts)).map((v) => [v.id, v.verdict]))
    : {};
const over = read(at(top.overview)),
  maps = [over, ...Object.values(top.inside ?? {}).map((f) => read(at(f)))];
const tagged = maps.some((m) => m.nodes.some((n) => (n.tasks ?? []).some((t) => mark[t])));
for (const f of (opt("--formats") ?? "github,velog,text").split(",")) {
  const draw = known(f),
    part = [
      LEGEND[f],
      ...(tagged
        ? [
            `작업 번호의 색: ${Object.entries(MARK)
              .map(([k, [e]]) => `${e} ${k}`)
              .join(", ")}`,
          ]
        : []),
    ];
  for (const m of maps) part.push(`### ${m.title}`, ...(m.intro ? [m.intro] : []), draw(m, mark));
  const out = report.replace(/(\.md)?$/i, `-${f}.md`);
  writeFileSync(
    out,
    src.replace(slot, () => part.join("\n\n")),
  );
  process.stdout.write(`${out}: 지도 ${maps.length}장\n`);
}
