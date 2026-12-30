// JUnit XML 결과를 읽습니다. pytest, gotestsum, vitest, jest-junit, Maven, Gradle 등 대부분의 시험 도구가 이 형식을 냅니다.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const decode = (s) =>
  s
    .replace(/&#x([0-9a-f]+);|&#(\d+);|&(lt|gt|quot|apos|amp);/gi, (_, h, d, n) =>
      n
        ? { lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" }[n.toLowerCase()]
        : String.fromCodePoint(h ? parseInt(h, 16) : +d),
    )
    .replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))); // pytest는 한글 매개변수 이름을 \uXXXX로 적음
const attrs = (s) =>
  Object.fromEntries(
    [...s.matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)].map((m) => [m[1], decode(m[2] ?? m[3])]),
  );

export function parseJUnit(xml) {
  const out = [],
    suites = [];
  // CDATA와 주석 안의 글자를 태그로 읽지 않도록 먼저 지움
  const t = xml
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_, c) =>
      c.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"),
    );
  let cur = null;
  for (const m of t.matchAll(/<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>([^<]*)/g)) {
    const [, end, tag, a, self, body] = m;
    if (tag === "testsuite") {
      if (end) suites.pop();
      else if (!self) suites.push(attrs(a));
    } else if (tag === "testcase") {
      if (end) cur = null;
      else {
        const x = attrs(a);
        const c = {
          name: x.name ?? "",
          classname: x.classname ?? "",
          file: x.file ?? suites.at(-1)?.file ?? null,
          line: x.line ? +x.line : null,
          status: "pass",
          message: null,
        };
        out.push(c);
        cur = self ? null : c;
      }
    } else if (cur && !end && ["failure", "error", "skipped"].includes(tag)) {
      if (cur.status !== "fail") cur.status = tag === "skipped" ? "skip" : "fail";
      const x = attrs(a);
      cur.message ??= (x.message || decode(body)).trim().slice(0, 300) || null;
    }
  }
  return out;
}

export const isTestFile = (f) =>
  /([._-](test|spec)s?\.(?!json$|ya?ml$|md$|txt$|snap$|xml$|csv$)[a-z]+$)|((^|\/)test_[^/]+\.py$)|((Test|Tests|TestCase|IT|Spec)\.(java|kt|cs|scala|swift|php|groovy)$)/.test(
    f.replace(/\\/g, "/"),
  );
const SKIP = new Set([
  "node_modules",
  "dist",
  ".git",
  ".venv",
  "venv",
  "__pycache__",
  "target",
  "build",
  "vendor",
  ".tox",
]);
export function* walkFiles(dir, base = dir) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walkFiles(p, base);
    else if (e.isFile()) yield path.relative(base, p).replace(/\\/g, "/");
  }
}

// 결과에 파일이 없으면 classname(tests.pay.test_x.TestA, com.a.FooTest)으로 찾습니다. 하나로 정해지지 않으면 비워 둡니다.
export function fileResolver(root) {
  const all = [...walkFiles(root)],
    set = new Set(all),
    memo = new Map();
  return (c) => {
    if (c.file) {
      const f = (path.isAbsolute(c.file) ? path.relative(root, c.file) : c.file).replace(/\\/g, "/");
      if (set.has(f)) return f;
    }
    if (memo.has(c.classname)) return memo.get(c.classname);
    let hit = set.has(c.classname) ? c.classname : null;
    const parts = c.classname.split(/[.$]/).filter(Boolean);
    for (let n = parts.length; !hit && n > 0; n--) {
      const want = parts.slice(0, n).join("/"),
        found = all.filter((f) => {
          const b = f.replace(/\.[^./]+$/, "");
          return (b === want || b.endsWith(`/${want}`)) && isTestFile(f);
        });
      if (found.length === 1) hit = found[0];
      else if (found.length > 1) break;
    }
    memo.set(c.classname, hit);
    return hit;
  };
}

// cargo test는 JUnit XML을 내지 않으므로 화면 출력(표준 출력과 오류를 합친 것)을 읽습니다.
// 시험 파일은 fn 이름으로 찾습니다. 하나로 정해지지 않으면 비워 둡니다.
export function parseCargo(output, root) {
  const sources = [...walkFiles(root)]
      .filter((f) => f.endsWith(".rs"))
      .map((f) => [f, readFileSync(path.join(root, f), "utf8")]),
    out = [];
  let running = null;
  const locate = (name) => {
    const parts = name.split("::"),
      fn = new RegExp(`\\bfn\\s+${parts.pop().replace(/[^\p{L}\p{N}_]/gu, "")}\\b`, "u");
    let hit = sources.filter(([, text]) => fn.test(text)).map(([f]) => f);
    // 통합 시험(tests/x.rs)은 실행 중인 파일, 단위 시험은 모듈 이름이 들어 있는 파일
    const narrow = (keep) => {
      const n = hit.filter(keep);
      if (n.length) hit = n;
    };
    if (running) narrow((f) => f === running || f.endsWith(`/${running}`));
    for (const m of parts) narrow((f) => f.endsWith(`/${m}.rs`) || f.includes(`/${m}/`));
    return hit.length === 1 ? hit[0] : null;
  };
  for (const line of output.split(/\r?\n/)) {
    const at = /^\s*(?:Running (?:unittests )?(\S+\.rs)\b|Doc-tests )/.exec(line);
    if (at) {
      running = at[1]?.replace(/\\/g, "/") ?? null;
      continue;
    }
    const m = /^test (.+?)(?: - should panic)? \.\.\. (ok|FAILED|ignored)\b/.exec(line);
    if (!m) continue;
    const doc = /^(\S+\.rs) - .*\(line (\d+)\)/.exec(m[1]);
    out.push({
      name: m[1],
      classname: "",
      file: doc ? doc[1].replace(/\\/g, "/") : locate(m[1]),
      line: doc ? +doc[2] : null,
      status: m[2] === "ok" ? "pass" : m[2] === "FAILED" ? "fail" : "skip",
      message: null,
    });
  }
  return out;
}
