// 시험 명령을 찾습니다. 뿌리에 없으면 하위 폴더를 봅니다. all.mjs start가 부릅니다.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const SKIP = new Set(["node_modules", "dist", "build", "target", "vendor", "venv", "fixtures", "examples"]);

// 폴더 하나의 시험 명령 또는 node:test glob. 없으면 null
export function testCommand(dir) {
  const has = (...a) => a.some((x) => existsSync(path.join(dir, x)));
  let pkg = null;
  if (has("package.json"))
    try {
      pkg = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
    } catch {
      // 읽을 수 없는 package.json은 없는 것으로 봄
    }
  const script = pkg?.scripts?.test ?? "",
    globs = /\bnode\b.*--test/.test(script)
      ? [...script.matchAll(/["']([^"']*\*[^"']*)["']|(?<=\s)([^\s"']*\*[^\s"']*)/g)].map((m) => m[1] ?? m[2])
      : [],
    dep = { ...pkg?.dependencies, ...pkg?.devDependencies };
  if (globs.length) return globs.join(",");
  if (dep.vitest) return "npx vitest run --reporter=junit --outputFile={junit}";
  if (has("pytest.ini", "pyproject.toml", "conftest.py", "setup.cfg", "tox.ini"))
    return "python -B -m pytest -p no:cacheprovider -o junit_family=xunit1 --junitxml={junit}";
  if (has("go.mod")) return "gotestsum --junitfile {junit} ./...";
  if (has("pom.xml")) return "mvn -q test";
  if (has("Cargo.toml")) return "cargo test --no-fail-fast";
  return null;
}

// [{ dir: 뿌리에서의 상대 경로("" 는 뿌리), test }]. 시험 명령을 찾은 폴더 아래는 더 보지 않음
export function testSuites(root, depth = 3) {
  const out = [];
  const walk = (rel, left) => {
    const test = testCommand(path.join(root, rel));
    if (test) return out.push({ dir: rel, test });
    if (!left) return;
    for (const e of readdirSync(path.join(root, rel), { withFileTypes: true }))
      if (e.isDirectory() && !e.name.startsWith(".") && !SKIP.has(e.name))
        walk(rel ? `${rel}/${e.name}` : e.name, left - 1);
  };
  walk("", depth);
  return out;
}

export const isCommand = (test) => /\s/.test(test.trim()) && !/^[^\s]*\*/.test(test);

// 폴더마다 돌린 결과를 뿌리 기준 경로의 결과 하나로 합침. 결과를 못 낸 묶음은 broken에 남김
export function mergeRuns(root, runs) {
  const ran = runs.filter((r) => r.result.summary),
    broken = runs.filter((r) => !r.result.summary).map((r) => ({ dir: r.dir, why: r.result.error ?? "결과 없음" })),
    at = (dir, f) => (f && dir ? `${dir}/${f}` : f),
    list = (key) => ran.flatMap(({ dir, result }) => (result[key] ?? []).map((f) => at(dir, f))),
    rows = (key) => ran.flatMap(({ dir, result }) => (result[key] ?? []).map((c) => ({ ...c, file: at(dir, c.file) }))),
    summary = ran.length ? { tests: 0, pass: 0, fail: 0, skipped: 0, todo: 0 } : null;
  for (const { result } of ran) for (const k in summary) summary[k] += result.summary[k] ?? 0;
  return {
    root,
    suites: runs.map((r) => ({ dir: r.dir, command: r.test })),
    files: list("files"),
    viaImport: list("viaImport"),
    notRun: list("notRun"),
    summary,
    ...(summary ? {} : { error: broken.map((b) => `${b.dir}: ${b.why}`).join("; ") }),
    broken,
    failed: rows("failed"),
    cases: rows("cases"),
  };
}
