// 보고서의 작업별 판정 표가 verdicts.json과 같은지 봅니다. all.mjs finish가 부릅니다.
// 판정은 요구마다 하나일 수 있으므로, 같은 작업 ID의 행과 판정을 모두 모아 비교합니다.
const VERDICTS = ["일치", "차이", "미구현", "확인 불가"];

export function checkRows(report, verdicts) {
  // 다른 절(미구현과 확인 불가)의 표에도 작업 ID가 나오므로 "## 작업별 판정" 절만 봄. 절이 없으면 전체
  const from = report.search(/^## 작업별 판정/m),
    rest = from < 0 ? report : report.slice(from + 3),
    to = from < 0 ? -1 : rest.search(/^## /m),
    lines = (to < 0 ? rest : rest.slice(0, to)).split("\n"),
    E = [];
  for (const id of new Set(verdicts.map((v) => v.id))) {
    const start = new RegExp(`^\\|\\s*${id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w-])`),
      rows = lines.filter((l) => start.test(l));
    if (!rows.length) {
      E.push(`작업별 표에 ${id}가 없음`);
      continue;
    }
    // 판정 칸은 판정 낱말만 적힌 칸. 굵게 쓴 것도 받음
    const said = rows.map((l) =>
        l
          .split("|")
          .slice(2)
          .map((c) => c.replace(/[*`]/g, "").trim())
          .find((c) => VERDICTS.includes(c)),
      ),
      want = verdicts.filter((v) => v.id === id).map((v) => v.verdict);
    for (const v of VERDICTS) {
      const need = want.filter((x) => x === v).length,
        has = said.filter((x) => x === v).length;
      if (need > has) E.push(`${id}의 "${v}" 판정은 verdicts.json에 ${need}개인데 작업별 표에는 ${has}행`);
      else if (!need && has) E.push(`${id}의 작업별 표에 verdicts.json에 없는 판정 "${v}"이 있음`);
    }
    if (said.includes(undefined)) E.push(`${id}의 작업별 표에 판정 칸이 없는 행이 있음`);
  }
  return E;
}
