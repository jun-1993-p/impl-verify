// AI가 읽는 결과 파일(atlas.md)을 만듭니다: 보고서 + 흐름 + 폴더 + 더 묻는 법.
// 흐름과 폴더는 사람이 보는 화면(atlas.html)에 심은 자료에서 가져오므로 두 파일의 내용이 같습니다.

const KIND = { decision: "판단", stop: "멈춤", start: "시작", end: "끝", external: "외부", process: "처리" };
const code = (l) => (l ?? []).map((e) => `\`${e}\``).join(", ");

export function atlasMd(html, report, ask) {
  const m = /<script id="data" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
  if (!m) throw Error("결과 화면에서 자료를 찾지 못함");
  const D = JSON.parse(m[1]),
    N = Object.fromEntries(D.nodes.map((n) => [n.id, n]));
  const node = (n) => {
    const next = D.edges
      .filter((e) => e.from === n.id)
      .map((e) => `${e.label ? `${e.label}: ` : ""}${N[e.to].title}${e.inferred ? " (추정)" : ""}`);
    return [
      `- ${n.title} [${KIND[n.kind] ?? n.kind}]`,
      n.tasks?.length ? ` 작업 ${n.tasks.join(", ")}.` : "",
      n.evidence?.length ? ` 근거 ${code(n.evidence)}.` : "",
      next.length ? ` 다음 → ${next.join(" / ")}` : "",
    ].join("");
  };
  const flow = D.phases.map((p) =>
    [
      `### ${p.title}`,
      p.say,
      D.nodes
        .filter((n) => n.phase === p.id)
        .map(node)
        .join("\n"),
    ]
      .filter(Boolean)
      .join("\n\n"),
  );
  const folders = D.folders
    .map(
      (f) =>
        `- \`${f.id}\`${f.say ? ` ${f.say}.` : ""} 파일 ${f.files.length}개.${f.uses.length ? ` 쓰는 폴더: ${f.uses.join(", ")}` : ""}`,
    )
    .join("\n");
  return `${[
    report.replace(/\r\n/g, "\n").trim(),
    "## 흐름",
    ...flow,
    ...(folders ? ["## 폴더", folders] : []),
    "## 더 묻는 법",
    "함수, 호출 관계, API처럼 여기 없는 것은 같은 폴더의 `atlas.html`에 묻습니다. 이 HTML 파일은 통째로 읽지 않습니다.",
    `\`\`\`\n${ask} schema\n${ask} find "찾을 말" --in <이 폴더>\n${ask} cypher "MATCH (a:Function)-[:CALLS]->(b {name:'함수명'}) RETURN a.name, a.file" --in <이 폴더>\n\`\`\``,
  ].join("\n\n")}\n`;
}
