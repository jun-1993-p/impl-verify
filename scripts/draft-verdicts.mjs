#!/usr/bin/env node
// coverage.json과 tests.json에서 판정 초안을 만듭니다. "일치"와 "확인 불가"만 씁니다.
// 사용법: node draft-verdicts.mjs <작업 폴더> [--ids "K01,K02"] > verdicts.json
// 일치 초안: 시나리오 전수 대응 + 근거 줄이 있음 + 그 작업의 시험 파일을 실제로 실행했고 실패가 없음.
// direct.json(run-spec.mjs 결과)이 있으면 그 작업은 직접 비교를 먼저 봅니다. 명세 입력을 그대로 넣어 전부 같아야 일치 초안입니다.
// 차이와 미구현은 코드를 읽어야 알 수 있으므로 만들지 않습니다. "전체 순회(자동 판정)"는 사람이 한 번 더 봅니다.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
const [dir] = process.argv.slice(2),
  i = process.argv.indexOf("--ids");
if (!dir) {
  process.stderr.write('사용법: node draft-verdicts.mjs <작업 폴더> [--ids "K01"]\n');
  process.exit(2);
}
const json = (f) => JSON.parse(readFileSync(path.join(dir, f), "utf8"));
const direct = existsSync(path.join(dir, "direct.json")) ? json("direct.json") : {};
const cov = json("coverage.json"),
  spec = Object.fromEntries(json("spec/index.json").map((x) => [x.id, x]));
// 나눠 돌린 결과(tests-1.json 등)도 합침
const runs = readdirSync(dir)
  .filter((f) => /^tests.*\.json$/.test(f))
  .map(json);
const failed = new Set(runs.flatMap((r) => r.failed.map((f) => f.file))),
  broken = !runs.length || runs.some((r) => !r.summary),
  ran = new Set(runs.flatMap((r) => [...(r.files ?? []), ...(r.viaImport ?? [])]));
const out = Object.entries(cov).map(([id, c]) => {
  const d = direct[id];
  if (d && !d.error) {
    const n = `명세 입력 직접 비교 ${d.covered}/${d.total}`;
    if (d.total && d.covered === d.total && !d.adapted && !d.sameExpected && d.evidence)
      return {
        id,
        verdict: "일치",
        evidence: [d.evidence],
        scenarios: { covered: d.covered, total: d.total },
        note: n,
      };
    return {
      id,
      verdict: "확인 불가",
      evidence: d.evidence ? [d.evidence] : [],
      note: `${n}. ${d.adapted ? "입력 모양을 바꿔 넣음" : d.covered < d.total ? `다른 시나리오: ${d.failed.map((f) => f.scenario).join(", ")}` : d.sameExpected ? "기대값이 모두 같아 약한 근거" : "함수가 다른 파일에서 온 것이라 근거 줄을 직접 찾아야 함"}. 코드를 읽고 판정을 정해야 함`,
    };
  }
  const bad = c.testFiles.filter((f) => failed.has(f)),
    un = c.testFiles.filter((f) => !ran.has(f));
  if (c.total && c.covered === c.total && c.evidence && !bad.length && !un.length && !broken)
    return {
      id,
      verdict: "일치",
      evidence: [c.evidence],
      scenarios: { covered: c.covered, total: c.total },
      note: c.method,
    };
  const why = broken
    ? "시험을 실행하지 못함"
    : bad.length
      ? `실패한 시험: ${bad.join(", ")}`
      : c.covered === c.total && un.length
        ? `실행하지 않은 시험: ${un.join(", ")}`
        : c.total && c.covered === c.total && !c.evidence
          ? `시나리오 ${c.covered}/${c.total}가 통과한 시험 이름과 맞음. 근거 줄은 사람이 찾아야 함`
          : spec[id]?.folderExists === false
            ? `명세 폴더 ${spec[id].folder}가 없음. 다른 위치를 찾아야 함`
            : `시나리오 자동 대응 ${c.covered}/${c.total}. 시험 본문을 읽지 않음`;
  return { id, verdict: "확인 불가", evidence: [], note: why };
});
for (const id of (i < 0 ? "" : process.argv[i + 1]).split(",").filter(Boolean))
  out.push({ id, verdict: "확인 불가", evidence: [], note: "작업 JSON이 없어 자동 대조하지 않음" });
process.stdout.write(`${JSON.stringify(out, null, 1)}\n`);
const n = {};
for (const v of out) n[v.verdict] = (n[v.verdict] ?? 0) + 1;
process.stderr.write(
  `판정 초안: ${Object.entries(n)
    .map(([k, v]) => `${k} ${v}`)
    .join(", ")}\n`,
);
