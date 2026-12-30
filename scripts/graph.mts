#!/usr/bin/env node
// 코드 전체를 분석해 graph.json을 만듭니다. all.mjs가 부르고, 화면과 위키가 이 자료를 씁니다. 대상 코드를 실행하지 않습니다.
//   node graph.mts analyze <대상> --db flow.db --out graph.json [--maps logic.json,in-a.json] [--verdicts verdicts.json]
//     함수와 호출(직접, 값으로 넘김, 사건) / 지도에서 빠진 폴더 / 판단에 쓰인 값의 출처 / API 경로와 읽는 항목 / 신호 이름 / 외부 입력이 닿는 위험한 곳
//     빠진 폴더는 문제로 칩니다. 지도에 넣거나 logic.json의 omit에 이유를 적습니다: "omit": {"platform/hash": "이번 범위가 아님"} (앞부분만 적으면 아래 폴더 전부)
//   node graph.mts impact <대상> --db flow.db --base <이전 커밋> --out impact.json [--maps ..] [--verdicts verdicts.json]
//     바뀐 함수 → 그 함수를 부르는 곳(4번 거슬러까지) → 다시 볼 칸과 작업. --maps와 --verdicts는 이전 커밋 기준의 줄 번호
// API, 신호, 보안 결과는 "확인할 후보"입니다. 판정이 아닙니다. 이름 모양으로 찾으므로 놓치거나 잘못 짚을 수 있습니다.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { codeLinks } from "./code-links.mjs";
import { fileLinks, openFlow, trail } from "./flow.mts";
import type { Atom, Call, FileFlow, Fn, Literal, LogicMap, Pos } from "./types.mts";
import { reach } from "./values.mts";

/** 작업 하나의 판정(verdicts.json)에서 읽는 부분 */
interface Verdict {
  id: string;
  verdict: string;
  evidence?: string[];
}
/** 바뀐 함수에 닿은 근거. far는 몇 번 건너인지 */
interface Hit {
  far: number;
  fn: string;
  evidence: string;
}
interface Use {
  at: string;
  l: Literal;
}
interface Route {
  path: string;
  in: Use[];
  out: Use[];
}
interface Risk {
  what: string;
  at: string;
  from: string;
  raw: boolean;
  path: string[];
}

const [mode, target, ...rest] = process.argv.slice(2),
  opt = (n: string) => {
    const i = rest.indexOf(n);
    return i < 0 ? null : rest[i + 1];
  },
  json = (f: string) => JSON.parse(readFileSync(f, "utf8")),
  say = (s: string) => process.stdout.write(`${s}\n`),
  die = (m: string): never => {
    process.stderr.write(`${m}\n`);
    process.exit(2);
  };
if (!["analyze", "impact"].includes(mode) || !target || !opt("--db") || !opt("--out"))
  die(
    "사용법: node graph.mts analyze|impact <대상> --db <flow.db> --out <결과.json> [--maps a.json,b.json] [--base 커밋] [--verdicts v.json]",
  );
// 지도는 맨 먼저 읽음: all.mjs가 선 검사(지도에 결과를 씀)와 동시에 돌림
const maps = (opt("--maps") ?? "")
    .split(",")
    .filter(Boolean)
    .map((f) => ({ file: path.basename(f), L: json(f) as LogicMap })),
  F = await openFlow(target, opt("--db")),
  EV = /^(?!spec:)(.+):(\d+)(?:-(\d+))?$/;
const key = (f: Fn) => `${f.file}#${f.name}:${f.s[0]}`,
  uniq = <X,>(a: X[]) => [...new Set(a)],
  where = (a: Atom) => `${a.fn.file}:${a.s[0]}`,
  named = (f: Fn): Fn => {
    while (f && !f.top && !f.named && f.outer) f = f.outer;
    return f;
  };
// logic.json의 tools: 제품이 아닌 폴더(시험, 배포 도구). 빠진 폴더, API, 신호, 보안에서 뺌
const tools = maps[0]?.L.tools ?? [],
  isTool = (f: string) => tools.some((t) => f === t || f.startsWith(t.replace(/\/?$/, "/")));
const linesIn = (R: FileFlow, a: number, b: number) => {
  const hit = R.fns.filter((f) => !f.top && f.atoms.some((x) => x.s[0] <= b && x.e[0] >= a)),
    inner = hit.filter((f) => !hit.some((g) => g !== f && g.outer === f && g.s[0] <= a && g.e[0] >= b));
  return uniq(
    (inner.length
      ? inner
      : R.fns.filter((f) => !f.top && (f.nameLine ?? f.s[0]) >= a && (f.nameLine ?? f.s[0]) <= b)
    ).map(named),
  );
};

function impact() {
  const base = opt("--base") ?? die("--base가 필요함"),
    git = (...a: string[]) => spawnSync("git", ["-C", F.root, ...a], { encoding: "utf8", maxBuffer: 1 << 28 }),
    d = git("diff", "-U0", "--no-color", "--no-renames", base, "HEAD");
  if (d.status !== 0) {
    process.stderr.write(`커밋 ${base}를 읽지 못함: ${d.stderr}\n`);
    process.exit(1);
  }
  const changed = new Map<Fn, number>(),
    gone: string[] = [],
    added: string[] = [],
    others: string[] = [];
  let f: string | null = null,
    old: string | null = null;
  const R = {},
    oldR: Record<string, FileFlow | null> = {},
    before = (x: string) => (oldR[x] ??= F.parse(x, git("show", `${base}:${x}`).stdout));
  const name = (g: Fn) => `${g.file}#${g.name}`,
    oldNames: Record<string, Set<string>> = {},
    had = (x: string) => (oldNames[x] ??= new Set(before(x)?.fns.map(name) ?? []));
  for (const l of d.stdout.split("\n")) {
    let m: RegExpExecArray | null;
    if ((m = /^--- (?:a\/)?(.+)$/.exec(l))) old = m[1] === "/dev/null" ? null : m[1];
    else if ((m = /^\+\+\+ (?:b\/)?(.+)$/.exec(l))) {
      f = m[1] === "/dev/null" ? null : m[1];
      if (!F.file((f ?? old)!)) others.push((f ?? old)!);
    } else if ((m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(l))) {
      const [a, n, b, k] = [+m[1], +(m[2] ?? 1), +m[3], +(m[4] ?? 1)];
      if (f && !F.isTest(f) && F.file(f))
        for (const g of linesIn(F.file(f)!, k ? b : Math.max(1, b), k ? b + k - 1 : b + 1)) {
          if (g.top) continue;
          changed.set(g, 0);
          if (!old || !had(old).has(name(g))) added.push(key(g));
        }
      if (old && n && !F.isTest(old) && before(old))
        for (const g of linesIn(before(old)!, a, a + n - 1))
          if (!g.top && !(f && F.file(f)?.fns.some((x) => x.name === g.name))) gone.push(name(g));
    }
  }
  const via = new Map<Fn, Fn>(),
    q = [...changed.keys()];
  for (const g of q) {
    const n = changed.get(g)!;
    if (n >= 4) continue;
    for (const [a] of F.callers(g, 1)) {
      const c = named(a.fn);
      if (c.top || changed.has(c)) continue;
      changed.set(c, n + 1);
      via.set(c, g);
      q.push(c);
    }
  }
  const far = new Map([...changed].map(([g, n]) => [name(g), n]));
  for (const g of gone) far.set(g, 0);
  // 칸과 작업의 근거는 이전 커밋의 줄이므로, 그때의 함수 이름으로 바꿔 견줌
  const hit = (ev: string[] | undefined): Partial<Hit> | null => {
    let best: Hit | null = null;
    for (const e of ev ?? []) {
      const m = EV.exec(e);
      if (!m || !before(m[1])) continue;
      for (const g of linesIn(before(m[1])!, +m[2], +(m[3] ?? m[2]))) {
        const n = far.get(name(g));
        if (n !== undefined && (!best || n < best.far)) best = { far: n, fn: name(g), evidence: e };
      }
    }
    return best;
  };
  const cells = maps
      .flatMap(({ file, L }) =>
        L.nodes.map((n) => ({ map: file, id: n.id, title: n.title, tasks: n.tasks ?? [], ...hit(n.evidence) })),
      )
      .filter((x) => x.fn)
      .sort((a, b) => a.far! - b.far!),
    V: Verdict[] = opt("--verdicts") && existsSync(opt("--verdicts")!) ? json(opt("--verdicts")!) : [];
  const tasks = V.map((v) => ({ id: v.id, verdict: v.verdict, ...hit(v.evidence) }))
    .filter((x) => x.fn)
    .sort((a, b) => a.far! - b.far!);
  const out = {
    base,
    changed: [...changed].filter(([, n]) => !n).map(([g]) => key(g)),
    added: uniq(added),
    gone: uniq(gone),
    affected: [...changed].filter(([, n]) => n).map(([g, n]) => ({ fn: key(g), far: n, via: key(via.get(g)!) })),
    cells,
    tasks,
    others: uniq(others),
  };
  writeFileSync(opt("--out")!, `${JSON.stringify(out, null, 1)}\n`);
  say(
    `${base.slice(0, 7)} 이후 바뀐 함수 ${out.changed.length}개(새로 생김 ${out.added.length}, 없어짐 ${out.gone.length}), 그 함수를 쓰는 함수 ${out.affected.length}개`,
  );
  const far0 = <X extends Partial<Hit>>(l: X[], t: (x: X) => string) =>
    `${
      l
        .filter((x) => !x.far)
        .map(t)
        .join(", ") || "없음"
    }`;
  if (V.length)
    say(
      `다시 판정할 작업 (직접 바뀜): ${far0(tasks, (x) => x.id)}\n확인할 작업 (바뀐 함수를 쓰는 곳): ${
        tasks
          .filter((x) => x.far)
          .map((x) => `${x.id}(${x.far}번 건너)`)
          .join(", ") || "없음"
      }`,
    );
  if (maps.length)
    say(
      `다시 그릴 칸 (직접 바뀜): ${far0(cells, (x) => `${x.title} [${x.map}]`)}\n확인할 칸 (2번 건너까지): ${uniq(cells.filter((x) => x.far && x.far < 3).map((x) => x.title)).join(", ") || "없음"}`,
    );
}

// 질의문처럼 첫 인자만 위험한 곳은 첫 인자만 봄. 요청을 보낸 값은 그 응답과 다른 값이므로 거기서 멈춤
// 이름 모양으로 찾는 목록. 대상에 맞게 바꾸려면 작업 폴더의 taint.json에 {"source":"정규식","sink":{"이름":"정규식"},"clean":"정규식"}
const TAINT = {
  source:
    "(^|\\.)(req|request)(\\.\\w+)*\\.(body|query|params|headers|cookies|form|args|files|url|json|text|formData|getParameter|FormValue|PostFormValue)\\b|(^|\\.)location\\.(search|hash|href)\\b|\\bsearchParams\\b|(^|\\.)(ev|event|e|message|msg)\\.data\\b|\\bprocess\\.argv\\b|\\bsys\\.argv\\b|^input\\(|\\bos\\.Args\\b",
  sink: {
    "코드 실행":
      "^(eval|exec|execSync|Function|spawn|spawnSync|system|popen|execfile|execFile|fork)$|(^|\\.)(child_process|subprocess|os|Runtime)\\.\\w*(exec|run|call|spawn|system|popen|Popen)\\w*$|\\bexec\\.Command$",
    "화면에 HTML로 넣기": "(insertAdjacentHTML|document\\.write|dangerouslySetInnerHTML|createContextualFragment)$",
    "데이터베이스 질의":
      "\\b(db|sql|conn|connection|cursor|client|pool|tx|storage\\.sql)\\w*\\.(query|execute|raw|exec|prepare|run|all|get)$",
    "파일 열기":
      "\\b(readFile|readFileSync|writeFile|writeFileSync|createReadStream|createWriteStream|unlink|rm|rmSync|sendFile)$|^((fs|os|io|codecs|path|Path|promises|fsp)\\.)?open$",
    "다른 주소로 보내기": "(^|\\.)(redirect|sendRedirect|location\\.(assign|replace))$",
  },
  store: "^(innerHTML|outerHTML|srcdoc)$",
  clean:
    "esc(ape)?|sanit|encode|valid|check|verify|parse|clean|exact|match|test$|assert|number|int$|hash|digest|allow|safe|quote|includes$|has$",
};
function analyze() {
  const V = F.valued().V,
    { S, C, LOD } = V,
    files = F.appFiles().filter((f) => F.file(f)),
    fns = files.flatMap((f) => F.file(f)!.fns.filter((g) => !g.top && g.named)),
    id = new Map(fns.map((g, i) => [g, i]));
  // 1. 함수와 호출
  const links = new Map<string, [from: number, to: number, kind: number, line: number]>(),
    KIND: Record<string, number> = { 호출: 0, 값: 1, 사건: 2 };
  for (const f of files)
    for (const g of F.file(f)!.fns)
      for (const a of g.atoms)
        for (const [h, how] of F.callees(a, 1)) {
          const x = id.get(named(g)),
            y = id.get(named(h));
          if (y === undefined || (x === y && h === g)) continue;
          if (x === undefined) continue;
          if (x === y) continue;
          const k = `${x}>${y}`,
            o = links.get(k);
          if (!o) links.set(k, [x, y, KIND[how], a.s[0]]);
          else o[2] = Math.min(o[2], KIND[how]);
        }
  const calls = [...links.values()],
    called = new Set(calls.map((c) => c[1])),
    topCalls = new Set(
      files.flatMap((f) =>
        F.file(f)!.fns[0].atoms.flatMap((a) => [...F.callees(a, 1).keys()].map((h) => id.get(named(h)))),
      ),
    );

  // 2. 지도가 다루는 함수와 빠진 폴더
  const cells: Record<string, string[]> = {},
    touched = new Set<number>(),
    verdicts: Verdict[] = opt("--verdicts") && existsSync(opt("--verdicts")!) ? json(opt("--verdicts")!) : []; // 칸이 맡은 작업의 판정 근거도 그 칸의 코드
  for (const { file, L } of maps)
    for (const n of L.nodes)
      for (const e of [
        ...(n.evidence ?? []),
        ...verdicts.filter((v) => n.tasks?.includes(v.id)).flatMap((v) => v.evidence ?? []),
      ]) {
        const m = EV.exec(e);
        if (!m || !F.file(m[1])) continue;
        for (const g of linesIn(F.file(m[1])!, +m[2], +(m[3] ?? m[2]))) {
          const x = id.get(g);
          if (x === undefined) continue;
          touched.add(x);
          if (file === maps[0].file) (cells[x] ??= []).push(n.id);
        }
      }
  for (const x in cells) cells[x] = uniq(cells[x]);
  return fileLinks(opt("--db")!).then((fl) => {
    const cl = codeLinks(F.root, fl),
      omit = maps[0]?.L.omit ?? {},
      folders = Object.entries(cl.folders).map(([name, f]) => {
        const own = fns.map((g, i): [Fn, number] => [g, i]).filter(([g]) => f.files.includes(g.file)),
          cond = own.reduce((n, [g]) => n + g.atoms.filter((a) => a.kind === "cond").length, 0),
          on = own.filter(([, i]) => touched.has(i)).length,
          why = Object.entries(omit).find(([k]) => name === k || name.startsWith(k.replace(/\/?$/, "/")))?.[1];
        return {
          name,
          files: f.files.length,
          fns: own.length,
          cond,
          on,
          ...(why ? { omit: why } : {}),
          ...(f.files.every(isTool) ? { tool: 1 } : {}),
          starts: own
            .filter(([, i]) => !called.has(i))
            .map(([g]) => g.name)
            .slice(0, 6),
          usedBy: uniq(
            calls
              .filter((c) => own.some(([, i]) => i === c[1]))
              .map((c) => Object.keys(cl.folders).find((k) => cl.folders[k].files.includes(fns[c[0]].file))),
          ).filter((x) => x && x !== name),
        };
      });
    const blank = folders.filter((f) => f.files && !f.tool && !(f.omit && !f.on) && !maps[0]?.L.folders?.[f.name]),
      lost = folders.filter((f) => f.fns && f.cond && !f.on && !f.omit && !f.tool),
      stale = Object.keys(omit).filter(
        (k) => !folders.some((f) => f.name === k || f.name.startsWith(k.replace(/\/?$/, "/"))),
      );

    // 3. 판단에 쓰인 값이 어디서 왔나. 밖에서 받은 결과, 아무도 부르지 않는 함수의 인자, 코드에 적힌 값에서 멈춤
    const atomSlots = new Map<Atom, number[]>();
    S.forEach((s, i) => {
      if (!s.p || !s.file || !["이름", "항목", "결과"].includes(s.kind)) return;
      const a = F.at(s.file, s.p);
      if (a?.kind === "cond") (atomSlots.get(a) ?? atomSlots.set(a, []).get(a)!).push(i);
    });
    const waited = new Set(V.waits.map((w) => w.s ?? (w as unknown as Call).r)),
      FETCH =
        /^(get\w*|read\w*|fetch\w*|load\w*|query\w*|request\w*|recv\w*|receive\w*|input|scan\w*|random\w*|now|json|text|formData|environ|getenv)$/i,
      origin = (i: number) => {
        const s = S[i];
        if (
          s.kind === "결과" &&
          s.call &&
          !s.call.fns.size &&
          !s.call.to.size &&
          (!V.into[i].length || waited.has(i) || FETCH.test(s.call.name.split(".").at(-1)!))
        )
          return `저장소 밖 함수의 결과: ${s.call.name}`;
        if (s.kind === "인자" && s.param && !F.callers(s.param, 1).size)
          return `밖에서 넘겨받은 값: ${s.param.name}의 ${s.label}`;
        if (s.label === "잡은 오류") return "잡은 오류";
        if (s.kind === "글자") return `코드에 적힌 값: ${s.label}`;
        return null;
      };
    const origins: Record<string, { total: number; list: { what: string; path: string[] }[] }> = {};
    for (const n of maps[0]?.L.nodes ?? [])
      if (n.kind === "decision") {
        const from = uniq(
          (n.evidence ?? []).flatMap((e) => {
            const m = EV.exec(e);
            return m && F.file(m[1])
              ? F.file(m[1])!.fns.flatMap((g) =>
                  g.atoms.filter((a) => a.kind === "cond" && a.s[0] >= +m[2] && a.s[0] <= +(m[3] ?? m[2])),
                )
              : [];
          }),
        ).flatMap((a) => atomSlots.get(a) ?? []);
        if (!from.length) continue;
        const r = reach(V, from, { back: true, stop: (i) => !!origin(i), max: 6000 }),
          got = new Map<string, string[]>();
        for (const i of r.all.keys()) {
          const o = origin(i);
          if (!o || (from.includes(i) && S[i].kind === "글자")) continue;
          const p = trail(V, r.path(i));
          if (!got.has(o) || got.get(o)!.length > p.length) got.set(o, p);
        }
        const l = [...got]
          .map(([what, p]) => ({ what, path: p }))
          .sort(
            (a, b) =>
              (/^코드/.test(a.what) as unknown as number) - (/^코드/.test(b.what) as unknown as number) ||
              a.path.length - b.path.length,
          );
        if (l.length)
          origins[n.id] = {
            total: l.length,
            list: l.slice(0, 8).map((x) => ({
              ...x,
              path: x.path.length > 12 ? [...x.path.slice(0, 6), "…", ...x.path.slice(-5)] : x.path,
            })),
          };
      }

    // 4. API 경로: 견주거나 등록하는 쪽(받음)과 인자로 넣는 쪽(보냄)
    const at = (l: Literal) => `${l.file}:${l.p[0]}`,
      isPath = (t: string) =>
        /^\/[A-Za-z][\w\-./:{}<>*]*$/.test(t) &&
        !/\.(mjs|js|css|png|svg|html|json|ico|webp|mp4|ts)$/.test(t) &&
        !/^\/(tmp|usr|etc|var|home|dev)\b/.test(t),
      norm = (t: string) => t.replace(/\/$/, "").replace(/(:\w+|\{\w+\}|<[\w:]+>)/g, "*"),
      callAt = new Map<number, Call[]>();
    for (const c of C) for (const a of c.args) if (a.s >= 0) (callAt.get(a.s) ?? callAt.set(a.s, []).get(a.s)!).push(c);
    const R: Record<string, Route> = {},
      add = (t: string, side: "in" | "out", x: Use) => {
        const e = (R[t] ??= { path: t, in: [], out: [] });
        if (!e[side].some((y) => y.at === x.at)) e[side].push(x);
      },
      handled = (l: Literal) =>
        (callAt.get(l.s) ?? []).some((c) =>
          c.args.some((a) => a.s !== l.s && a.s >= 0 && [...V.pts[a.s]].some((o) => V.O[o].fn)),
        );
    for (const l of V.lits)
      if (isPath(l.text) && !isTool(l.file)) {
        if (l.cut) {
          if (l.role === "인자" || !l.role) add(`${l.text}*`, "out", { at: at(l), l });
        } else if (["비교", "이름표", "등록"].includes(l.role!) || handled(l))
          add(norm(l.text), "in", { at: at(l), l });
        else if (l.role === "인자") add(norm(l.text), "out", { at: at(l), l });
      }
    // 응답에서 읽는 이름이 받는 쪽이 만드는 객체에 있는지
    const callee = new Set(C.map((c) => c.f)),
      reads = (l: Literal) => {
        const got = new Map<string, string>(),
          r1 = reach(V, [l.s], { max: 60 }),
          first = [...r1.all.keys()]
            .filter((i) => S[i].kind === "결과" && S[i].call && !S[i].call!.fns.size && !S[i].call!.to.size)
            .slice(0, 1);
        if (!first.length) return got;
        const same = (from: number[]) => {
            const seen = new Set(from),
              q = [...from];
            for (const x of q)
              for (const [y, k] of V.out[x]) if (!k && !seen.has(y) && q.length < 200) (seen.add(y), q.push(y));
            return seen;
          },
          body = [...same(first)].filter(
            (i) => S[i].kind === "결과" && S[i].call && i !== first[0] && !S[i].call!.fns.size,
          );
        const s = same(body);
        const home = F.at(l.file, l.p)?.fn,
          inside = (x: number) => {
            let g: Fn | null | undefined = F.at(S[x].file!, S[x].p!)?.fn;
            while (g && g !== home) g = g.outer;
            return !!g && !home!.top;
          };
        for (const L of LOD)
          if (s.has(L.o) && L.n !== "[]" && !callee.has(L.r) && S[L.r].file && inside(L.r))
            got.set(L.n, `${S[L.r].file}:${S[L.r].p![0]}`);
        return got;
      };
    const makes = (l: Literal) => {
      const a = F.at(l.file, l.p),
        ks = new Set<string>();
      if (!a) return ks;
      const seen = new Set<Fn>(),
        go = (g: Fn, d: number, only?: Set<Atom>) => {
          if (d > 3 || seen.has(g)) return;
          seen.add(g);
          for (const o of V.O)
            if (
              o.file === g.file &&
              o.p &&
              !o.fn &&
              !o.cls &&
              o.p[0] >= g.s[0] &&
              o.p[0] <= g.e[0] &&
              (!only || only.has(F.at(o.file, o.p)!))
            )
              for (const n of o.fields.keys()) ks.add(n);
          for (const x of g.atoms) if (!only || only.has(x)) for (const h of F.callees(x, 1).keys()) go(h, d + 1);
        };
      const only = new Set([a]),
        q = a.out.filter((o) => a.kind !== "cond" || !/^거짓/.test(o.k)).map((o) => o.to);
      while (q.length) {
        const x = q.pop()!;
        if (only.has(x)) continue;
        only.add(x);
        q.push(...x.out.map((o) => o.to));
      }
      go(a.fn, 0, only);
      return ks;
    };
    const routes = Object.values(R)
      .filter(
        (r) =>
          (r.in.length && r.out.length) ||
          r.out.some((x) =>
            (callAt.get(x.l.s) ?? []).some((c) => /fetch|request|axios|http|get|post|open|url|path/i.test(c.name)),
          ) ||
          r.in.length,
      )
      .map((r) => {
        const wild =
            r.path.endsWith("*") && !r.in.length
              ? Object.values(R)
                  .filter((q) => q.in.length && q.path.startsWith(r.path.slice(0, -1)))
                  .map((q) => q.path)
              : [],
          miss: { name: string; at: string }[] = [];
        if (r.in.length)
          for (const o of r.out) {
            const want = reads(o.l),
              have = new Set(r.in.flatMap((x) => [...makes(x.l)]));
            if (have.size > 1) for (const [n, w] of want) if (!have.has(n)) miss.push({ name: n, at: w });
          }
        return {
          path: r.path,
          in: r.in.map((x) => x.at),
          out: r.out.map((x) => x.at),
          ...(wild.length ? { covers: wild } : {}),
          ...(miss.length ? { miss } : {}),
        };
      })
      .sort((a, b) => (a.path < b.path ? -1 : 1));
    const known = (p: string) =>
        routes.some((r) => r.in.length && (r.path === p || (p.endsWith("*") && r.path.startsWith(p.slice(0, -1))))),
      noServer = routes.filter((r) => r.out.length && !known(r.path));

    // 5. 신호: 밖으로 보내는 객체의 type 같은 이름과, 받아서 견주는 곳
    const sent: Record<string, Record<string, Set<string>>> = {},
      got: Record<string, Record<string, Set<string>>> = {},
      sig = /^(type|kind|event|action|cmd|command|op|topic|channel)$/;
    const SEND = /post|send|dispatch|emit|publish|enqueue|notify|trigger|produce|broadcast|fire/i,
      last = (c: Call) => c.name.split(".").at(-1)!,
      sendArg = new Set(C.filter((c) => !c.fns.size && SEND.test(last(c))).flatMap((c) => c.args.map((a) => a.s))),
      packs = (c: Call) =>
        /stringify|dumps|marshal|encode|serial/i.test(last(c)) &&
        [...reach(V, [c.r], { max: 40 }).all.keys()].some((i) => sendArg.has(i));
    for (const c of C)
      if (!c.fns.size && !isTool(c.file) && (SEND.test(last(c)) || packs(c)))
        for (const a of c.args)
          if (a.s >= 0)
            for (const o of V.pts[a.s])
              for (const [n, s] of V.O[o].fields)
                if (sig.test(n))
                  for (const [i] of V.into[s])
                    if (S[i].kind === "글자" && S[i].text)
                      ((sent[n] ??= {})[S[i].text!] ??= new Set()).add(`${S[i].file}:${S[i].p![0]}`);
    for (const l of V.lits)
      if ((l.role === "비교" || l.role === "이름표") && l.key && sig.test(l.key) && l.text && !isTool(l.file))
        ((got[l.key] ??= {})[l.text] ??= new Set()).add(at(l));
    const signals = Object.keys(sent)
      .filter((k) => got[k] && Object.keys(sent[k]).some((v) => got[k][v]))
      .flatMap((k) =>
        uniq([...Object.keys(sent[k]), ...Object.keys(got[k])])
          .map((v) => ({ key: k, value: v, out: [...(sent[k][v] ?? [])], in: [...(got[k][v] ?? [])] }))
          .filter((x) => x.out.length),
      );

    // 6. 외부 입력이 위험한 곳까지. 이름이 검사나 변환처럼 보이는 함수를 지나면 거른 것으로 봄
    const conf = path.join(path.dirname(path.resolve(opt("--out")!)), "taint.json"),
      K: typeof TAINT = { ...TAINT, ...(existsSync(conf) ? json(conf) : {}) },
      src = new RegExp(K.source),
      clean = new RegExp(K.clean, "i"),
      store = new RegExp(K.store),
      sinks = Object.entries(K.sink).map(([n, r]): [string, RegExp] => [n, new RegExp(r)]);
    const from = S.flatMap((s, i) =>
        (s.kind === "항목" || s.kind === "결과") &&
        s.file &&
        !isTool(s.file) &&
        src.test(s.label.replace(/\(…\)$/, "("))
          ? [i]
          : [],
      ),
      pass = (i: number) =>
        (S[i].kind === "결과" &&
          S[i].call &&
          !S[i].call!.fns.size &&
          /^(fetch|request|axios|urlopen)$|^(axios|requests|http|https|client)\.\w+$/.test(S[i].call.name)) ||
        (S[i].kind === "결과" && S[i].call && clean.test(S[i].call.name.split(".").at(-1)!)) ||
        (S[i].kind === "인자" && S[i].param && clean.test(S[i].param.name)),
      free = reach(V, from, { stop: pass, max: 200000 }),
      any = reach(V, from, { max: 200000 }),
      risk: Risk[] = [];
    const sink = (name: string, s: number, w: string) => {
      if (s < 0 || !any.has(s)) return;
      const raw = free.has(s) && !pass(s),
        p = trail(V, (raw ? free : any).path(s));
      if (!risk.some((x) => x.at === w && x.what === name))
        risk.push({
          what: name,
          at: w,
          from: p[0],
          raw,
          path: p.length > 14 ? [...p.slice(0, 7), "…", ...p.slice(-6)] : p,
        });
    };
    for (const c of C)
      if (!c.fns.size && !isTool(c.file))
        for (const [n, r] of sinks)
          if (r.test(c.name))
            for (const a of c.args.slice(0, n === "코드 실행" ? 2 : 1)) sink(n, a.s, `${c.file}:${c.p[0]}`);
    for (const L of V.STO) if (store.test(L.n)) sink("화면에 HTML로 넣기", L.v, `${L.at.file}:${L.at.p[0]}`);
    risk.sort((a, b) => (b.raw as unknown as number) - (a.raw as unknown as number));

    const out = {
      fns: fns.map((g, i) => ({
        n: g.name,
        f: files.indexOf(g.file),
        a: g.s[0],
        b: g.e[0],
        c: g.atoms.filter((a) => a.kind === "cond").length,
        ...(cells[i] ? { cells: cells[i] } : {}),
        ...(!called.has(i) && !topCalls.has(i) ? { start: 1 } : {}),
      })),
      files,
      calls,
      folders,
      origins,
      routes,
      signals,
      risk,
    };
    writeFileSync(opt("--out")!, `${JSON.stringify(out)}\n`);
    say(
      `함수 ${fns.length}개, 호출 ${calls.length}개(직접 ${calls.filter((c) => !c[2]).length}, 값으로 넘김 ${calls.filter((c) => c[2] === 1).length}, 사건 ${calls.filter((c) => c[2] === 2).length})`,
    );
    say(`판단 ${Object.keys(origins).length}개의 값 출처를 찾음`);
    say(
      `API 경로 ${routes.length}개: 보내고 받는 곳이 모두 있음 ${routes.filter((r) => r.in.length && r.out.length).length}, 받는 곳을 못 찾음 ${noServer.length}${
        noServer.length
          ? ` (${noServer
              .slice(0, 6)
              .map((r) => r.path)
              .join(", ")})`
          : ""
      }, 응답에 없는 이름을 읽는 후보 ${routes.reduce((n, r) => n + (r.miss?.length ?? 0), 0)}`,
    );
    const alone = signals.filter((x) => !x.in.length);
    say(
      `신호 ${signals.length}개, 받는 곳을 못 찾음 ${alone.length}${
        alone.length
          ? ` (${alone
              .slice(0, 6)
              .map((x) => x.value)
              .join(", ")})`
          : ""
      }`,
    );
    say(
      `외부 입력이 위험한 곳에 닿는 후보 ${risk.length}개, 그중 거르는 함수를 거치지 않는 길 ${risk.filter((x) => x.raw).length}개`,
    );
    if (maps.length) {
      say(
        `지도에 칸이 있는 폴더 ${folders.filter((f) => f.on).length}개, 이유를 적고 뺀 폴더 ${folders.filter((f) => f.omit && !f.on).length}개`,
      );
      for (const k of stale)
        say(
          existsSync(path.join(F.root, k))
            ? `주의: omit의 ${k}에는 분석할 코드가 없음. 적지 않아도 됨`
            : `주의: omit의 ${k}에 맞는 폴더가 대상에 없음. 이름을 확인할 것`,
        );
      for (const f of lost)
        say(
          `문제: 지도에 없는 폴더 ${f.name}: 함수 ${f.fns}개, 조건 ${f.cond}개${f.starts.length ? `, 시작 ${f.starts.slice(0, 4).join(", ")}` : ""}${f.usedBy.length ? `, 부르는 곳 ${f.usedBy.slice(0, 3).join(", ")}` : ""}`,
        );
      for (const f of blank) say(`문제: 설명이 없는 폴더 ${f.name}: logic.json의 folders에 하는 일을 한 줄로`);
      if (lost.length || blank.length) process.exitCode = 1;
    } else
      for (const f of folders)
        say(
          `폴더 ${f.name}: 파일 ${f.files}개, 함수 ${f.fns}개, 조건 ${f.cond}개${f.starts.length ? `, 밖에서 시작 ${f.starts.slice(0, 4).join(", ")}` : ""}`,
        );
  });
}
await (mode === "impact" ? impact() : analyze());
