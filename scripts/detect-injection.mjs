#!/usr/bin/env node
// 시험 파일에서 가짜 모듈이나 주입된 어댑터의 흔적을 찾습니다.
// 사용법: node detect-injection.mjs <대상 폴더> <시험 glob, 쉼표 구분> [--verdicts 판정.json] [--out 파일.json]
//
// 왜 필요한가: 가짜 모듈로만 통과한 시험을 "일치"의 근거로 쓰면 구현이 없는데도 맞는 것처럼 보입니다.
// (예: "test adapter"를 주입한 시험은 실제 어댑터가 없어도 통과합니다.)
//
// 검사 방식(휴리스틱, 사람 확인 필요):
// 1) 줄 단위로 패턴을 찾습니다. 패턴마다 이유(reason)를 붙입니다.
//    - 이름: fake, stub, mock, spy, dummy로 시작하거나 포함하는 식별자
//    - 문구: "test adapter", "test double", "test port", "injected", "inject" 같은 주석이나 문자열
//    - 경로: 가짜 모듈 파일을 import하는 줄(fake, stub, mock 등이 들어간 경로)
// 2) --verdicts를 주면 판정의 "일치" 근거(path:line) 가운데 가짜 흔적이 있는 시험 파일을 가리키는 것을 경고합니다.
//    근거가 시험 파일의 줄이고, 그 줄 근처 80줄 안에 흔적이 있으면 주입 의심으로 봅니다.
//
// 종료 코드: 주입 의심 근거가 일치 판정에 쓰였으면 1, 아니면 0. 흔적만 있으면 0입니다.

import { globSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const valueOf = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? null : args[i + 1];
};
const verdictsFile = valueOf("--verdicts");
const outFile = valueOf("--out");
const positional = args.filter(
  (a, i) => !a.startsWith("--") && args[i - 1] !== "--verdicts" && args[i - 1] !== "--out",
);
const [root, globList] = positional;
if (!root || !globList) {
  process.stderr.write(
    "사용법: node detect-injection.mjs <대상 폴더> <시험 glob, 쉼표 구분> [--verdicts 판정.json] [--out 파일.json]\n",
  );
  process.exit(2);
}
const absRoot = path.resolve(root);

// 코드 패턴은 문자열 리터럴을 지운 줄에서 찾습니다(테스트 데이터 'fake' 같은 값이 걸리지 않게).
// 문구 패턴은 주석과 제목을 포함한 원래 줄에서 찾습니다. 구체적인 표현만 씁니다.
const CODE_PATTERNS = [
  { re: /\b(fake|stub|mock|spy|dummy)(?=[A-Z_0-9]|\b)/, reason: "가짜 식별자" },
  { re: /\b[a-z]+(Fake|Stub|Mock|Spy|Dummy)[A-Za-z0-9_]*/, reason: "가짜 식별자" },
  { re: /\b(vi\.fn|jest\.fn|mock\.method|t\.mock\.)/, reason: "모킹 API" },
  { re: /from\s+['"][^'"]*(fake|stub|mock|double)[^'"]*['"]/i, reason: "가짜 모듈 import" },
];
const TEXT_PATTERNS = [
  { re: /test\s+(adapter|double|port)s?\b/i, reason: "시험용 어댑터 문구" },
  { re: /fake\s+(adapter|port|module|clock)s?\b/i, reason: "가짜 어댑터 문구" },
  { re: /\binjected\s+(adapter|port|module|clock|fetch|store)s?\b/i, reason: "주입 어댑터 문구" },
  { re: /replace (this|the) (method|module|function) with (node:)?test/i, reason: "메서드 교체 문구" },
];
const stripStrings = (line) => line.replace(/'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g, "''");

const files = [
  ...new Set(
    globList
      .split(",")
      .map((g) => g.trim())
      .filter(Boolean)
      .flatMap((g) => globSync(g, { cwd: absRoot })),
  ),
]
  .map((f) => f.replace(/\\/g, "/"))
  .sort();

const findings = {};
for (const rel of files) {
  const lines = readFileSync(path.join(absRoot, rel), "utf8").split("\n");
  const hits = [];
  lines.forEach((line, i) => {
    const code = stripStrings(line);
    for (const p of [...CODE_PATTERNS, ...TEXT_PATTERNS]) {
      const target = CODE_PATTERNS.includes(p) ? code : line;
      const m = p.re.exec(target);
      if (m) {
        hits.push({ line: i + 1, reason: p.reason, text: m[0], snippet: line.trim().slice(0, 140) });
        break;
      }
    }
  });
  if (hits.length) findings[rel] = hits;
}

// 판정 근거 검사
const warnings = [];
if (verdictsFile) {
  const verdicts = JSON.parse(readFileSync(verdictsFile, "utf8"));
  for (const v of verdicts) {
    if (v.verdict !== "일치") continue;
    for (const ref of v.evidence ?? []) {
      const m = /^(.+?):(\d+)$/.exec(ref);
      if (!m) continue;
      const rel = m[1].replace(/\\/g, "/");
      const line = Number(m[2]);
      if (!findings[rel]) continue;
      const near = findings[rel].filter((h) => Math.abs(h.line - line) <= 80);
      if (near.length) {
        warnings.push({ id: v.id, ref, hits: near.map((h) => `${h.line}행 ${h.reason}: ${h.snippet}`) });
      }
    }
  }
}

const result = {
  root: absRoot,
  filesScanned: files.length,
  filesWithHints: Object.keys(findings).length,
  findings,
  warnings,
};
const text = `${JSON.stringify(result, null, 2)}\n`;
if (outFile) writeFileSync(outFile, text);
else process.stdout.write(text);

process.stderr.write(
  `시험 파일 ${files.length}개 검사, 흔적 있는 파일 ${result.filesWithHints}개, 일치 판정 경고 ${warnings.length}건\n`,
);
process.exitCode = warnings.length ? 1 : 0;
