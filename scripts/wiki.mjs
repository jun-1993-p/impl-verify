// 분석 자료로 위키(마크다운)를 만듭니다. build-view.mjs가 부르며, 결과는 wiki/ 폴더와 system.html의 위키 탭에 들어갑니다. 어디에도 올리지 않습니다.
// 글은 logic.json(칸, 단계, folders 설명)과 판정에서, 나머지는 코드 분석에서 가져옵니다. 새 사실을 지어내지 않습니다.
const slug = (s) => s.replace(/[^\w가-힣.-]+/g, "-").replace(/^-+|-+$/g, "") || "top";
export const folderPage = (id) => `folder-${slug(id)}`;

export function wiki({ L, inside = {}, graph: G, tasks, folders, repo, commit, impact }) {
  const esc = (s) =>
      String(s ?? "")
        .replace(/\|/g, "\\|")
        .replace(/\n/g, " "),
    line = (e) => {
      const m = /^(.+):(\d+)(?:-\d+)?$/.exec(e);
      return m && repo
        ? `[\`${e}\`](${repo}${m[1]
            .split("/")
            .map((x) => encodeURIComponent(x).replace(/[()]/g, (c) => (c === "(" ? "%28" : "%29")))
            .join("/")}#L${m[2]})`
        : `\`${e}\``;
    },
    list = (a) => a.map((x) => `- ${x}`).join("\n"),
    table = (h, r) =>
      [
        `| ${h.join(" | ")} |`,
        `|${h.map(() => "---").join("|")}|`,
        ...r.map((x) => `| ${x.map(esc).join(" | ")} |`),
      ].join("\n");
  const by = Object.fromEntries(L.nodes.map((n) => [n.id, n])),
    of = Object.fromEntries(folders.flatMap((f) => f.files.map((x) => [x, f.id]))),
    pages = [],
    page = (id, group, title, ...md) =>
      pages.push({ id, group, title, md: `# ${title}\n\n${md.filter(Boolean).join("\n\n")}\n` }),
    flink = (id) => `[${id}](${folderPage(id)}.md)`,
    plink = (n) => `[${n.title}](flow-${slug(n.phase)}.md)`;
  const T = Object.entries(tasks),
    cnt = (v) => T.filter(([, t]) => t.v === v).length,
    gf = Object.fromEntries((G?.folders ?? []).map((f) => [f.name, f])),
    at = (l) => l.replace(/:[\d-]+$/, ""),
    KIND = ["", " (값으로 넘김)", " (사건)"];
  const flow = (ns, es) => {
    const inP = new Set(ns.map((n) => n.id)),
      id = (x) => `n${ns.findIndex((n) => n.id === x)}`,
      q = (s) => String(s ?? "").replace(/["<>]/g, "'");
    return `\`\`\`mermaid\nflowchart TD\n${ns.map((n) => `  ${id(n.id)}${n.kind === "decision" ? `{"${q(n.title)}"}` : n.kind === "stop" ? `(["${q(n.title)}"])` : `["${q(n.title)}"]`}`).join("\n")}\n${es
      .filter((e) => inP.has(e.from) && inP.has(e.to))
      .map(
        (e) =>
          `  ${id(e.from)} ${e.inferred || e.event ? "-.->" : "-->"}${e.label ? `|"${q(e.label)}"|` : ""} ${id(e.to)}`,
      )
      .join("\n")}\n\`\`\``;
  };

  const main = L.phases;
  page(
    "README",
    "",
    L.title,
    L.headline,
    L.intro,
    `코드에서 읽어 만든 문서입니다.${commit ? ` 기준 커밋은 \`${commit}\`입니다.` : ""} 코드가 바뀌면 다시 만들어야 합니다.`,
    "## 큰 흐름",
    main.map((p, i) => `${i + 1}. [${p.title}](flow-${slug(p.id)}.md): ${p.say ?? ""}`).join("\n"),
    folders.length && "## 폴더",
    folders.length &&
      table(
        ["폴더", "하는 일", "파일", "함수"],
        folders.map((f) => [flink(f.id), f.say, f.files.length, gf[f.id]?.fns ?? ""]),
      ),
    T.length &&
      T.some(([, t]) => t.v) &&
      `## 명세와 견준 결과\n\n${["일치", "차이", "미구현", "확인 불가"]
        .filter(cnt)
        .map((v) => `${v} ${cnt(v)}개`)
        .join(", ")}. 자세한 내용은 [작업](tasks.md)에 있습니다.`,
  );
  for (const p of main) {
    const ns = L.nodes.filter((n) => n.phase === p.id);
    page(
      `flow-${slug(p.id)}`,
      "흐름",
      p.title,
      p.say,
      flow(ns, L.edges),
      ...ns.map((n) => {
        const o = L.edges.filter((e) => e.from === n.id),
          from = G?.origins?.[n.id];
        return [
          `## ${n.title}`,
          n.sub,
          n.detail,
          o.length &&
            list(
              o.map(
                (e) =>
                  `${e.label ? `${e.label} → ` : "→ "}${e.to && by[e.to].phase === p.id ? `**${by[e.to].title}**` : plink(by[e.to])}${e.inferred ? " (코드에서 길을 찾지 못해 읽고 이음)" : e.event ? " (사건을 거쳐 이어짐)" : ""}`,
              ),
            ),
          n.tasks?.length &&
            `작업: ${n.tasks.map((t) => `${t} ${tasks[t]?.title ?? ""}${tasks[t]?.v ? ` (${tasks[t].v})` : ""}`).join(", ")}`,
          n.evidence?.length && `코드: ${n.evidence.map(line).join(", ")}`,
          from &&
            `이 판단에 쓰인 값:\n\n${list(from.list.slice(0, 5).map((x) => `${x.what}. ${line(x.path[0].split(" ")[0])}까지 옴`))}`,
        ]
          .filter(Boolean)
          .join("\n\n");
      }),
    );
  }
  for (const [id, x] of Object.entries(inside))
    page(
      `in-${slug(id)}`,
      "흐름",
      `${by[id]?.title ?? id} (안쪽)`,
      x.intro,
      flow(x.nodes, x.edges),
      list(
        x.nodes.map(
          (n) =>
            `${n.title}${n.fn ? ` \`${n.fn}\`` : ""}${n.evidence?.length ? ` ${n.evidence.map(line).join(", ")}` : ""}`,
        ),
      ),
    );

  const calls = G?.calls ?? [],
    fi = G ? G.fns.map((f) => of[G.files[f.f]]) : [];
  for (const f of folders) {
    const own = G ? G.fns.map((x, i) => [x, i]).filter(([, i]) => fi[i] === f.id) : [],
      used = new Map();
    for (const c of calls) used.set(c[1], (used.get(c[1]) ?? 0) + 1);
    const cells = L.nodes.filter((n) => (n.evidence ?? []).some((e) => of[at(e)] === f.id)),
      key = own
        .filter(([, i]) => used.get(i))
        .sort((a, b) => used.get(b[1]) - used.get(a[1]))
        .slice(0, 8);
    page(
      folderPage(f.id),
      "폴더",
      f.id,
      f.say,
      gf[f.id]?.omit && `로직 지도에는 넣지 않았습니다. 이유: ${gf[f.id].omit}`,
      cells.length && `흐름에서 맡은 칸: ${cells.map(plink).join(", ")}`,
      (f.uses.length || f.usedBy.length) &&
        `## 이어진 폴더\n\n${[f.uses.length && `쓰는 코드: ${f.uses.map(flink).join(", ")}`, f.usedBy.length && `이 폴더를 쓰는 곳: ${f.usedBy.map(flink).join(", ")}`].filter(Boolean).join("\n\n")}`,
      key.length &&
        `## 여러 곳에서 부르는 함수\n\n${table(
          ["함수", "위치", "부르는 곳"],
          key.map(([x, i]) => [`\`${x.n}\``, line(`${G.files[x.f]}:${x.a}`), used.get(i)]),
        )}`,
      "## 파일",
      f.files
        .map((x) => {
          const l = own.filter(([g]) => G.files[g.f] === x).map(([g]) => `\`${g.n}\``);
          return `- ${line(`${x}:1`).replace(":1`", "`")}${l.length ? `: ${l.slice(0, 14).join(", ")}${l.length > 14 ? ` 외 ${l.length - 14}개` : ""}` : ""}`;
        })
        .join("\n"),
    );
  }

  if (T.length)
    page(
      "tasks",
      "자료",
      "작업",
      ...T.map(([id, t]) =>
        [
          `## ${id} ${t.title}${t.v ? ` (${t.v})` : ""}`,
          t.say,
          t.diff
            ? list(
                [
                  ["명세", t.diff.spec],
                  ["코드", t.diff.code],
                  ["사실", t.diff.fact],
                ]
                  .filter((x) => x[1])
                  .map((x) => `${x[0]}: ${x[1]}`),
              )
            : t.note,
          t.ev.length && `코드: ${t.ev.map(line).join(", ")}`,
        ]
          .filter(Boolean)
          .join("\n\n"),
      ),
    );
  if (G?.routes.length || G?.signals.length)
    page(
      "api",
      "자료",
      "API와 신호",
      "코드에 적힌 이름을 모은 것입니다. 실행 중에 만들어지는 이름은 빠질 수 있습니다.",
      G.routes.length &&
        `## 경로\n\n${table(
          ["경로", "받는 곳", "보내는 곳", "확인할 것"],
          G.routes.map((r) => [
            `\`${r.path}\``,
            r.in.map(line).join(" "),
            r.out.map(line).join(" "),
            [
              !r.in.length && !r.covers && "받는 곳을 찾지 못함",
              r.miss?.length && `응답에서 못 찾은 이름: ${r.miss.map((x) => x.name).join(", ")}`,
            ]
              .filter(Boolean)
              .join(". "),
          ]),
        )}`,
      G.signals.length &&
        `## 신호\n\n${table(
          ["이름", "보내는 곳", "받아서 견주는 곳"],
          G.signals.map((s) => [
            `\`${s.key}: ${s.value}\``,
            s.out.map(line).join(" "),
            s.in.map(line).join(" ") || "찾지 못함",
          ]),
        )}`,
    );
  if (G?.risk.length)
    page(
      "risk",
      "자료",
      "외부 입력이 닿는 곳",
      "이름 모양으로 찾은 **확인할 후보**입니다. 취약점이라는 판정이 아닙니다.",
      ...G.risk.map(
        (r) =>
          `## ${r.what}: ${r.at}\n\n${r.raw ? "거르는 것으로 보이는 함수를 지나지 않는 길이 있습니다." : "거르는 것으로 보이는 함수를 지납니다."}\n\n${r.path.map((x, i) => `${i + 1}. ${x === "…" ? x : `${line(x.split(" ")[0])} ${esc(x.split(" ").slice(1).join(" "))}`}`).join("\n")}`,
      ),
    );
  if (impact)
    page(
      "impact",
      "자료",
      "지난 결과 이후 바뀐 곳",
      `커밋 \`${impact.base.slice(0, 7)}\` 이후 함수 ${impact.changed.length}개가 바뀌었고, 그 함수를 쓰는 함수는 ${impact.affected.length}개입니다.`,
      impact.tasks.length &&
        `## 다시 볼 작업\n\n${list(impact.tasks.map((t) => `${t.id}: ${t.far ? `바뀐 함수에서 ${t.far}번 건너` : "직접 바뀜"} (\`${t.fn}\`)`))}`,
      impact.cells.length &&
        `## 다시 볼 칸\n\n${list(impact.cells.map((c) => `${c.title}: ${c.far ? `${c.far}번 건너` : "직접 바뀜"} (\`${c.fn}\`)`))}`,
      `## 바뀐 함수\n\n${list(impact.changed.map((x) => `\`${x}\``))}`,
    );
  pages[0].md += `\n## 모든 문서\n\n${list(pages.slice(1).map((p) => `[${p.title}](${p.id}.md)`))}\n`;
  return pages;
}
