#!/usr/bin/env node
// 코드 전체를 읽지 않고 구조만 봅니다. TypeScript 공식 분석기로 함수, 조건, 호출 관계를 뽑습니다(JS/TS 전용).
//   뼈대:  node outline.mjs <대상> a.ts,b.ts [--lines] [--only 함수,함수] [--draft 폴더]
//   호출:  node outline.mjs <대상> - --calls 함수,함수        실제 코드와 시험을 나눠, 부르는 곳과 값으로 넘기는 곳을 찾음
//   빠짐:  node outline.mjs <대상> - --verify in-a.json,in-b.json   지도 근거에 없는 조건을 찾음
//   --lines  조건마다 참/거짓일 때 가는 곳을 함께 출력
//   --draft  함수마다 지도 초안(logic.json 형식)을 저장. 제목은 코드 그대로이므로 묶고 쉬운 말로 고칠 것
//   --ts     typescript 패키지 폴더. 없으면 대상의 node_modules에서 찾음
// 출력 기호: ← 부르는 곳, → 부르는 함수, ⇢ 넘겨받아 불러서 실제 구현을 알 수 없는 함수(직접 확인할 것)
// 한계: 타입이 없는 JS에서 인자로 받은 함수와 문자열 이름으로 부르는 동적 호출은 놓칠 수 있습니다. JS/TS만 됩니다.
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const args = process.argv.slice(2),
  [root0, fileList] = args;
const die = (m) => {
  process.stderr.write(`${m}\n`);
  process.exit(2);
};
const opt = (n) => {
  const i = args.indexOf(n);
  return i < 0 ? null : args[i + 1];
};
const list = (s) =>
  (s ?? "")
    .split(",")
    .map((x) => x.trim())
    .filter(Boolean);
if (!root0 || !fileList)
  die(
    "사용법: node outline.mjs <대상> <파일,...|-> [--lines] [--only ..] [--draft 폴더] [--calls ..] [--verify ..] [--ts 폴더]",
  );
const root = path.resolve(root0),
  tsDir = path.resolve(opt("--ts") ?? path.join(root, "node_modules/typescript"));
let ts;
try {
  ts = createRequire(import.meta.url)(tsDir);
} catch {}
if (!ts?.createProgram || !ts.forEachChild)
  die(
    `TypeScript 분석기를 쓸 수 없음: ${tsDir}\n작업 폴더에서 npm install typescript@5.9.3 을 실행하고 --ts <작업 폴더>/node_modules/typescript 를 줄 것`,
  );
const K = ts.SyntaxKind,
  rel = (f) => path.relative(root, f).replace(/\\/g, "/"),
  isTest = (f) => /\.(test|spec)\.|(^|\/)(tests?|__tests__)\//.test(f);
const lineOf = (n, end) => {
  const s = n.getSourceFile();
  return s.getLineAndCharacterOfPosition(end ? n.end : n.getStart(s)).line + 1;
};
const lineText = (n) => n.getSourceFile().text.split(/\r?\n/)[lineOf(n) - 1].trim();
const flat = (n) => n.getText().replace(/\s+/g, " ");

// 함수와 이름
const isFn = (n) => ts.isFunctionLike(n) && !!n.body;
function nameOf(n) {
  if (n.name) return n.name.getText();
  if (n.kind === K.Constructor) return "constructor";
  let p = n.parent;
  while (ts.isParenthesizedExpression(p) || ts.isAsExpression(p) || ts.isSatisfiesExpression(p)) p = p.parent;
  if ((ts.isVariableDeclaration(p) || ts.isPropertyAssignment(p) || ts.isPropertyDeclaration(p)) && p.name)
    return p.name.getText();
  if (ts.isBinaryExpression(p) && p.operatorToken.kind === K.EqualsToken) return flat(p.left).slice(0, 40);
  if (ts.isCallExpression(p))
    return `${(ts.isPropertyAccessExpression(p.expression) ? p.expression.name.text : flat(p.expression)).slice(0, 30)} 콜백`;
  return "(이름 없음)";
}
const functionsIn = (sf) => {
  const out = [];
  const go = (n) => {
    if (isFn(n)) out.push(n);
    ts.forEachChild(n, go);
  };
  go(sf);
  return out;
};
const own = (fn, visit) => {
  const go = (n) => {
    if (isFn(n)) return;
    visit(n);
    ts.forEachChild(n, go);
  };
  ts.forEachChild(fn, go);
};

// 조건. flow는 길을 나누는 문장, value는 값만 고르는 식
const isLoop = (n) => ts.isIterationStatement(n, false);
function conditions(fn) {
  const out = [];
  own(fn, (n) => {
    if (ts.isIfStatement(n)) out.push({ n, type: "flow", at: n.expression, yes: n.thenStatement, no: n.elseStatement });
    else if (isLoop(n)) out.push({ n, type: "flow", at: n.expression ?? n.condition ?? n, yes: n.statement });
    else if (ts.isSwitchStatement(n)) out.push({ n, type: "flow", at: n.expression });
    else if (ts.isConditionalExpression(n))
      out.push({ n, type: "value", at: n.condition, yes: n.whenTrue, no: n.whenFalse });
  });
  return out;
}
const last = (s) => (ts.isBlock(s) ? s.statements.at(-1) : s);
const leaves = (s) => {
  const l = s && last(s);
  return (
    !!l && (ts.isReturnStatement(l) || ts.isThrowStatement(l) || ts.isBreakStatement(l) || ts.isContinueStatement(l))
  );
};
const where = (s) => {
  const l = last(s) ?? s;
  return `${lineOf(s)}줄${leaves(s) ? ` ${flat(l).slice(0, 50)}` : ""}`;
};

// 지도 초안: 문장을 차례로 따라가며, 아직 갈 곳이 정해지지 않은 길(open)을 다음 문장에 잇습니다.
function draft(fn, f) {
  const L = {
    title: `${nameOf(fn)} 초안`,
    intro: "자동으로 뽑은 뼈대입니다.",
    basis: "code",
    lanes: [
      { id: "stop", title: "멈추는 곳" },
      { id: "main", title: nameOf(fn), sub: path.basename(f) },
    ],
    phases: [{ id: "a", title: "흐름" }],
    nodes: [],
    edges: [],
  };
  const cut = (s) => (s.length > 24 ? `${s.slice(0, 23)}…` : s),
    ref = (a, b = a) => {
      const x = lineOf(a),
        y = lineOf(b, true);
      return `${f}:${x}${y > x ? `-${y}` : ""}`;
    };
  const node = (kind, title, evidence, extra = {}) => {
    const n = {
      id: `n${L.nodes.length}`,
      kind,
      lane: kind === "stop" ? "stop" : "main",
      phase: "a",
      title: cut(title),
      ...extra,
      evidence: [evidence],
    };
    L.nodes.push(n);
    return n;
  };
  const join = (open, to) => {
    for (const o of open)
      if (!L.edges.some((e) => e.from === o.from && e.to === to.id && e.label === o.label))
        L.edges.push({
          from: o.from,
          to: to.id,
          kind: o.kind ?? "main",
          ...(o.label && { label: o.label }),
          evidence: [o.ev],
        });
  };
  const from = (n, label, kind) => ({ from: n.id, label, kind, ev: n.evidence[0].replace(/-\d+$/, "") });
  const seq = (stmts, open, ctx) => {
    let run = null;
    for (const s of stmts) {
      if (!open.length) break;
      [open, run] = one(s, open, run, ctx);
    }
    return open;
  };
  const body = (s, open, ctx) => seq(ts.isBlock(s) ? s.statements : [s], open, ctx);
  function one(s, open, run, ctx) {
    if (
      ts.isFunctionDeclaration(s) ||
      ts.isEmptyStatement(s) ||
      ts.isInterfaceDeclaration(s) ||
      ts.isTypeAliasDeclaration(s)
    )
      return [open, run];
    if (ts.isBlock(s)) return [seq(s.statements, open, ctx), null];
    if (ts.isLabeledStatement(s)) return one(s.statement, open, run, ctx);
    if (ts.isIfStatement(s)) {
      const d = node("decision", flat(s.expression), ref(s.expression));
      join(open, d);
      const y = body(s.thenStatement, [from(d, "참", leaves(s.thenStatement) ? "no" : "yes")], ctx),
        no = from(d, "거짓", leaves(s.thenStatement) ? "yes" : "no");
      return [[...y, ...(s.elseStatement ? body(s.elseStatement, [no], ctx) : [no])], null];
    }
    if (isLoop(s)) {
      const h = s.expression ?? s.condition ?? s,
        d = node("decision", `반복: ${flat(h)}`, `${f}:${lineOf(h)}`),
        c = { out: [], next: [] };
      join(open, d);
      const y = body(s.statement, [from(d, "계속", "yes")], c);
      join(
        [...y, ...c.next].map((o) => ({ ...o, kind: "back" })),
        d,
      );
      return [[from(d, "끝", "no"), ...c.out], null];
    }
    if (ts.isSwitchStatement(s)) {
      const d = node("decision", flat(s.expression), ref(s.expression)),
        c = { out: [], next: ctx?.next };
      join(open, d);
      let through = [];
      for (const k of s.caseBlock.clauses)
        through = seq(k.statements, [...through, from(d, k.expression ? cut(flat(k.expression)) : "그 밖", "yes")], c);
      return [
        [...through, ...c.out, ...(s.caseBlock.clauses.some((k) => !k.expression) ? [] : [from(d, "그 밖", "no")])],
        null,
      ];
    }
    if (ts.isTryStatement(s)) {
      const t = node("process", "오류를 잡는 구간", `${f}:${lineOf(s)}`);
      join(open, t);
      let o = body(s.tryBlock, [from(t)], ctx);
      if (s.catchClause) o = [...o, ...body(s.catchClause.block, [from(t, "오류", "no")], ctx)];
      return [s.finallyBlock && o.length ? body(s.finallyBlock, o, ctx) : o, null];
    }
    if (ts.isReturnStatement(s) || ts.isThrowStatement(s)) {
      const e = s.expression ? flat(s.expression) : "",
        bad = ts.isThrowStatement(s) || /^(|null|undefined|false|stop\(\)|STOP)$/.test(e);
      join(open, node(bad ? "stop" : "end", flat(s), ref(s)));
      return [[], null];
    }
    if (ts.isBreakStatement(s) && ctx?.out) {
      ctx.out.push(...open);
      return [[], null];
    }
    if (ts.isContinueStatement(s) && ctx?.next) {
      ctx.next.push(...open);
      return [[], null];
    }
    if (run) {
      run.node.evidence = [ref(run.first, s)];
      return [[from(run.node)], run];
    }
    const p = node("process", flat(s), ref(s));
    join(open, p);
    return [[from(p)], { node: p, first: s }];
  }
  const st = node("start", nameOf(fn), `${f}:${lineOf(fn)}`, /^[\w$#]+$/.test(nameOf(fn)) ? { fn: nameOf(fn) } : {});
  const rest = ts.isBlock(fn.body)
    ? body(fn.body, [from(st)], null)
    : (join([from(st)], node("end", flat(fn.body), ref(fn.body))), []);
  if (rest.length) join(rest, node("end", "끝까지 진행", `${f}:${lineOf(fn, true)}`));
  return L;
}

// 전체 프로그램. 호출 관계는 이름이 아니라 분석기가 이어 준 선언으로 셈
const walk = function* (d) {
  for (const e of readdirSync(d, { withFileTypes: true })) {
    if (["node_modules", "dist", "build", "vendor", "coverage"].includes(e.name) || e.name.startsWith(".")) continue;
    const p = path.join(d, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (/\.[cm]?[jt]sx?$/.test(e.name) && !/\.d\.[cm]?ts$/.test(e.name)) yield p;
  }
};
function program() {
  const cfg = path.join(root, "tsconfig.json"),
    o = existsSync(cfg)
      ? ts.parseJsonConfigFileContent(ts.readConfigFile(cfg, ts.sys.readFile).config ?? {}, ts.sys, root).options
      : {
          target: ts.ScriptTarget.ESNext,
          module: ts.ModuleKind.ESNext,
          moduleResolution: ts.ModuleResolutionKind.Bundler,
        };
  const p = ts.createProgram([...walk(root)], {
    ...o,
    allowJs: true,
    checkJs: false,
    noEmit: true,
    skipLibCheck: true,
  });
  p.getTypeChecker(); // 구문 트리의 부모 정보는 이때 채워짐
  return p;
}
function callGraph(p) {
  const ck = p.getTypeChecker(),
    out = [];
  const toFn = (d) => {
    if (!d) return;
    if (isFn(d)) return d;
    let i = d.initializer;
    while (i && (ts.isParenthesizedExpression(i) || ts.isAsExpression(i) || ts.isSatisfiesExpression(i)))
      i = i.expression;
    if (i && isFn(i)) return i;
    if (ts.isShorthandPropertyAssignment(d)) return bySym(ck.getShorthandAssignmentValueSymbol(d));
    if (i && ts.isIdentifier(i)) return bySym(ck.getSymbolAtLocation(i));
  };
  const bySym = (s) => {
    if (!s) return;
    if (s.flags & ts.SymbolFlags.Alias) s = ck.getAliasedSymbol(s);
    for (const d of s.declarations ?? []) {
      const f = toFn(d);
      if (f) return f;
    }
  };
  for (const sf of p.getSourceFiles()) {
    if (p.isSourceFileFromExternalLibrary(sf) || sf.isDeclarationFile) continue;
    const go = (n, by) => {
      if (isFn(n)) by = n;
      if (ts.isCallExpression(n) || ts.isNewExpression(n)) {
        const e = ts.isPropertyAccessExpression(n.expression) ? n.expression.name : n.expression,
          t = bySym(ck.getSymbolAtLocation(e)) ?? toFn(ck.getResolvedSignature(n)?.declaration);
        if (t) out.push({ by, at: n, to: t, how: "call" });
        else {
          const d = ck.getSymbolAtLocation(e)?.declarations?.[0],
            s = d?.getSourceFile();
          if (s && !s.isDeclarationFile && !p.isSourceFileFromExternalLibrary(s) && ts.isIdentifier(e))
            out.push({ by, at: n, to: null, name: e.text, how: "open" });
        }
      } else if (
        ts.isIdentifier(n) &&
        !ts.isImportSpecifier(n.parent) &&
        !ts.isExportSpecifier(n.parent) &&
        !ts.isImportClause(n.parent) &&
        n.parent.name !== n &&
        !ts.isTypeQueryNode(n.parent)
      ) {
        let c = n;
        if (ts.isPropertyAccessExpression(c.parent) && c.parent.name === c) c = c.parent;
        if (!((ts.isCallExpression(c.parent) || ts.isNewExpression(c.parent)) && c.parent.expression === c)) {
          const t = bySym(ck.getSymbolAtLocation(n));
          if (t) out.push({ by, at: n, to: t, how: "pass" });
        }
      } else if (n.parent && ts.isShorthandPropertyAssignment(n.parent) && n.parent.name === n) {
        const t = bySym(ck.getShorthandAssignmentValueSymbol(n.parent));
        if (t) out.push({ by, at: n, to: t, how: "pass" });
      }
      ts.forEachChild(n, (c) => go(c, by));
    };
    go(sf, null);
  }
  return out;
}
const parse = (f) => {
  const p = path.join(root, f);
  if (!existsSync(p)) die(`파일이 없음: ${f}`);
  return ts.createSourceFile(p, readFileSync(p, "utf8"), ts.ScriptTarget.Latest, true);
};

if (opt("--dump")) {
  // 비교 시험용: 모든 조건과 호출을 JSON으로
  const p = program(),
    C = [],
    where = (n) => [rel(n.getSourceFile().fileName), lineOf(n), nameOf(n)];
  for (const sf of p.getSourceFiles())
    if (!sf.isDeclarationFile && !p.isSourceFileFromExternalLibrary(sf))
      for (const fn of functionsIn(sf))
        for (const c of conditions(fn)) C.push([rel(sf.fileName), lineOf(c.at), c.type, lineOf(c.n)]);
  writeFileSync(
    opt("--dump"),
    JSON.stringify({
      conditions: C,
      calls: callGraph(p)
        .filter((c) => c.to)
        .map((c) => ({
          how: c.how,
          by: c.by && where(c.by),
          to: where(c.to),
          file: rel(c.at.getSourceFile().fileName),
          line: lineOf(c.at),
        })),
    }),
  );
}
if (fileList !== "-") {
  const files = list(fileList),
    only = list(opt("--only")),
    dir = opt("--draft"),
    full = program(),
    graph = callGraph(full);
  if (dir) mkdirSync(dir, { recursive: true });
  for (const f of files) {
    const sf = full.getSourceFile(path.join(root, f).replace(/\\/g, "/")) ?? parse(f),
      fns = functionsIn(sf);
    process.stdout.write(`${f} (${sf.getLineStarts().length}줄, 함수 ${fns.length})\n`);
    for (const fn of fns) {
      const name = nameOf(fn),
        cs = conditions(fn),
        flow = cs.filter((c) => c.type === "flow");
      if (only.length ? !only.includes(name) : / 콜백$|^\(/.test(name) && !flow.length) continue;
      const names = (a) => [...new Set(a)].slice(0, 8).join(","),
        by = names(
          graph
            .filter((c) => c.to === fn && !isTest(rel(c.at.getSourceFile().fileName)))
            .map((c) => (c.by ? nameOf(c.by) : "파일 바깥쪽") + (c.how === "pass" ? "(넘김)" : "")),
        ),
        to = names(graph.filter((c) => c.by === fn && c.how === "call").map((c) => nameOf(c.to))),
        openTo = names(graph.filter((c) => c.by === fn && c.how === "open").map((c) => c.name));
      process.stdout.write(
        `  ${lineOf(fn)}-${lineOf(fn, true)} ${name}: 조건 ${flow.length}${cs.length > flow.length ? ` + 값 선택 ${cs.length - flow.length}` : ""}${by ? `  ← ${by}` : ""}${to ? `  → ${to}` : ""}${openTo ? `  ⇢ ${openTo}` : ""}\n`,
      );
      if (args.includes("--lines"))
        for (const c of cs)
          process.stdout.write(
            `    ${lineOf(c.at)}: ${c.type === "value" ? "(값) " : isLoop(c.n) ? "(반복) " : ""}${flat(c.at).slice(0, 150)}${c.type === "flow" && c.yes ? `  → 참: ${where(c.yes)}${c.no ? `, 거짓: ${where(c.no)}` : ""}` : ""}\n`,
          );
      if (dir) {
        const o = path.join(dir, `${name.replace(/[^\w가-힣-]/g, "_")}-${lineOf(fn)}.json`);
        writeFileSync(o, `${JSON.stringify(draft(fn, f), null, 1)}\n`);
        process.stdout.write(`    초안: ${o}\n`);
      }
    }
  }
}
const want = list(opt("--calls"));
if (want.length) {
  const all = callGraph(program()),
    g = all.filter((c) => c.to && want.includes(nameOf(c.to)));
  for (const w of want) {
    const h = g.filter((c) => nameOf(c.to) === w).map((c) => ({ ...c, file: rel(c.at.getSourceFile().fileName) })),
      pr = h.filter((c) => !isTest(c.file)),
      pc = pr.filter((c) => c.how === "call"),
      pp = pr.filter((c) => c.how === "pass");
    const s = (a) =>
      a.length
        ? ` (${a
            .slice(0, 6)
            .map((c) => `${c.by ? nameOf(c.by) : "파일 바깥쪽"} ${c.file}:${lineOf(c.at)}`)
            .join(", ")})`
        : "";
    const defs = new Set(h.map((c) => c.to)).size;
    process.stdout.write(
      `${w}${defs > 1 ? `(같은 이름의 함수 ${defs}개를 합침)` : ""}: 실제 호출 ${pc.length}곳${s(pc)}, 값으로 넘김 ${pp.length}곳${s(pp)}, 시험 ${h.length - pr.length}곳${!pr.length && h.length ? "  ← 시험에서만 씀" : !h.length ? "  ← 쓰는 곳을 찾지 못함" : ""}\n`,
    );
    const od = all.filter((c) => c.how === "open" && c.name === w && !isTest(rel(c.at.getSourceFile().fileName)));
    if (od.length)
      process.stdout.write(
        `  같은 이름을 넘겨받아 부르는 곳 ${od.length}곳: ${od
          .slice(0, 6)
          .map((c) => `${rel(c.at.getSourceFile().fileName)}:${lineOf(c.at)}`)
          .join(", ")} (이 함수인지 직접 확인)\n`,
      );
  }
}
for (const m of list(opt("--verify"))) {
  const L = JSON.parse(readFileSync(m, "utf8")),
    ev = [...L.nodes, ...L.edges]
      .flatMap((x) => x.evidence ?? [])
      .map((e) => /^([^:]+):(\d+)(?:-(\d+))?$/.exec(e))
      .filter((e) => e && /\.[cm]?[jt]sx?$/.test(e[1]))
      .map((e) => [e[1], +e[2], +(e[3] ?? e[2])]);
  let fnN = 0,
    all = 0,
    val = 0;
  const miss = [];
  for (const f of new Set(ev.map((e) => e[0]))) {
    const fns = functionsIn(parse(f)),
      mine = ev.filter((e) => e[0] === f),
      touched = new Set();
    for (const [, a, z] of mine)
      for (let i = a; i <= z; i++) {
        const inn = fns
          .filter((x) => lineOf(x) <= i && lineOf(x, true) >= i)
          .sort((x, y) => x.end - x.pos - (y.end - y.pos))[0];
        if (inn) touched.add(inn);
      }
    fnN += touched.size;
    for (const fn of touched)
      for (const c of conditions(fn)) {
        const hit = mine.some(([, a, z]) => a <= lineOf(c.at, true) && z >= lineOf(c.at));
        if (c.type === "value") {
          if (!hit) val++;
          continue;
        }
        all++;
        if (!hit) miss.push(`  ${f}:${lineOf(c.at)} ${nameOf(fn)}: ${lineText(c.at).slice(0, 130)}`);
      }
  }
  process.stdout.write(
    `${path.basename(m)}: 함수 ${fnN}개, 조건 ${all}개 중 ${all - miss.length}개가 근거에 있음${val ? ` (따로: 근거에 없는 값 선택 ${val}개)` : ""}\n${miss.map((x) => `${x}\n`).join("")}`,
  );
}
