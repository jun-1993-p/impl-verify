#!/usr/bin/env node
// 명세 시험의 input을 실제 함수에 넣고 결과를 expected와 비교합니다. JS/TS 전용(TS는 Node 22.18 이상).
// 사용법: node run-spec.mjs <대상 폴더> <작업 폴더> --links <links.json> [--out direct.json]
// links.json: { "D01": "src/start/route.ts#decideRoute",
//               "D04": { "fn": "src/a.ts#check", "adapter": "adapters/d04.mjs" } }   (adapter 경로는 links.json 기준)
// adapter는 입력 모양이 코드와 다르거나, 함수를 나눠 부르거나, 외부 응답을 대신 넣을 때 씁니다: export default (input, fn, module) => 결과
//   자동 초안에서는 전부 같아도 "일치"로 치지 않고 adapted: true로 남깁니다. 판정은 코드를 읽고 정합니다.
// 주의: 대상 코드를 이 컴퓨터에서 실행합니다. 적어 준 함수만 부르며, 파일을 지우거나 외부로 보내는 함수는 적지 않습니다.
//   fetch는 막지만 다른 방식의 통신과 파일 쓰기는 막지 못합니다.
import { fork } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const self = fileURLToPath(import.meta.url),
  LIMIT = 30000;
if (process.send && process.argv[2] === "--one") {
  const { file, name, adapter, tests } = JSON.parse(process.argv[3]);
  globalThis.fetch = async () => {
    throw Error("네트워크 막음");
  };
  process.on("unhandledRejection", () => {});
  const end = (m) => process.send(m, () => process.exit(0));
  try {
    const mod = await import(pathToFileURL(file)),
      fn = mod[name];
    if (typeof fn !== "function") throw Error(`공개된 함수 ${name}이 없음`);
    const wrap = adapter ? (await import(pathToFileURL(adapter))).default : (i, f) => f(i),
      res = [];
    for (const t of tests) {
      if (!("input" in t) || !("expected" in t)) {
        res.push({ scenario: t.scenario, ok: false, why: "명세에 input이나 expected가 없음" });
        continue;
      }
      try {
        const r = await wrap(structuredClone(t.input), fn, mod),
          got = r === undefined ? undefined : JSON.parse(JSON.stringify(r)),
          ok = isDeepStrictEqual(got, t.expected);
        res.push(
          ok
            ? { scenario: t.scenario, ok }
            : { scenario: t.scenario, ok, got: got ?? "undefined", expected: t.expected },
        );
      } catch (e) {
        res.push({
          scenario: t.scenario,
          ok: false,
          why: `예외: ${String(e?.message ?? e).slice(0, 200)}`,
          expected: t.expected,
        });
      }
    }
    end({ res });
  } catch (e) {
    end({ error: String(e?.message ?? e).slice(0, 300) });
  }
} else {
  const [target, dir] = process.argv.slice(2),
    opt = (k) => {
      const i = process.argv.indexOf(k);
      return i < 0 ? undefined : process.argv[i + 1];
    },
    links = opt("--links");
  if (!target || !dir || !links) {
    process.stderr.write(
      "사용법: node run-spec.mjs <대상 폴더> <작업 폴더> --links <links.json> [--out direct.json]\n",
    );
    process.exit(2);
  }
  const root = path.resolve(target),
    todo = Object.entries(JSON.parse(readFileSync(links, "utf8"))),
    out = {};
  const one = async ([id, l]) => {
    const { fn, adapter } = typeof l === "string" ? { fn: l } : l,
      [rel, name] = String(fn).split("#"),
      file = path.resolve(root, rel),
      spec = path.join(dir, "spec", `${id}.json`);
    const bad = (error) => ({ fn, error, covered: 0, total: 0 });
    if (!existsSync(spec)) return bad("명세 작업 JSON이 없음");
    if (!name || !file.startsWith(root + path.sep) || !existsSync(file))
      return bad("함수 위치가 틀림 (대상 안의 파일#함수)");
    const tests = JSON.parse(readFileSync(spec, "utf8")).tests ?? [];
    const esc = name.replace(/\$/g, "\\$"),
      line =
        readFileSync(file, "utf8")
          .split("\n")
          .findIndex((s) => new RegExp(`(function\\*?\\s+|(const|let|var)\\s+)${esc}(?![\\w$])`).test(s)) + 1;
    const m = await new Promise((ok) => {
      const c = fork(
        self,
        [
          "--one",
          JSON.stringify({ file, name, tests, adapter: adapter && path.resolve(path.dirname(links), adapter) }),
        ],
        { cwd: root, silent: true },
      );
      let got,
        late = false;
      const timer = setTimeout(() => {
        late = true;
        c.kill();
      }, LIMIT);
      c.on("message", (x) => (got = x));
      c.on("close", () => {
        clearTimeout(timer);
        ok(got ?? { error: late ? `${LIMIT / 1000}초 안에 끝나지 않음` : "결과 없이 끝남" });
      });
    });
    if (m.error) return { ...bad(m.error), total: tests.length };
    // 기대값이 모두 같으면 늘 같은 답만 내는 함수도 통과하므로 따로 알림
    return {
      fn,
      evidence: line ? `${rel}:${line}` : null,
      adapted: Boolean(adapter),
      covered: m.res.filter((r) => r.ok).length,
      total: tests.length,
      sameExpected: tests.length > 1 && new Set(tests.map((t) => JSON.stringify(t.expected))).size === 1,
      failed: m.res.filter((r) => !r.ok),
    };
  };
  await Promise.all(
    Array.from({ length: Math.min(8, os.cpus().length, todo.length) }, async () => {
      for (let t; (t = todo.shift());) out[t[0]] = await one(t);
    }),
  );
  const sorted = Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
  writeFileSync(opt("--out") ?? path.join(dir, "direct.json"), `${JSON.stringify(sorted, null, 1)}\n`);
  for (const [id, r] of Object.entries(sorted))
    process.stdout.write(
      `${id} ${r.covered}/${r.total}${r.adapted ? " (입력 모양 바꿈)" : ""}${r.sameExpected ? " (기대값이 모두 같음)" : ""} ${r.fn}${r.error ? ` 오류: ${r.error}` : ""}\n`,
    );
  if (Object.values(sorted).some((r) => r.error)) process.exitCode = 1;
}
