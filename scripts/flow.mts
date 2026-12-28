#!/usr/bin/env node
// 코드의 실제 흐름을 뽑고, 지도의 선이 그 흐름과 맞는지 검사합니다. 대상 코드를 고치지 않습니다.
//   색인:  node flow.mts index <대상> --db <작업 폴더>/flow.db        호출 관계(code-atlas)
//   보기:  node flow.mts show  <대상> --db .. --fn a.ts#함수,b.py#함수   조건마다 참/거짓일 때 가는 줄, 부르는 함수, 불리는 곳
//   검사:  node flow.mts check <대상> --db .. --maps logic.json,in-a.json [--write] [--missing]
//          --write: 증명된 선에 proof를, 증명하지 못한 선에 inferred: true를 적음   --missing: 지도에 없는 조건을 모두 나열
// 호출은 atlas(Dart, Python, JS/TS, Go)가 찾고, 값으로 넘긴 함수는 values.mts가 따라가고, 조건의 흐름은 Tree-sitter 문법 나무에서 직접 만듭니다.
// 문법 노드의 이름 모양(if_*, *_switch_*, return_* 등)으로 읽으므로 언어마다 따로 만든 규칙이 없습니다.
// 선이 "증명됨": 코드에서 앞 칸의 줄을 지난 뒤, 다른 칸을 거치지 않고 뒤 칸의 줄에 닿는 길이 있음(호출로 들어가거나 함수에서 돌아온 뒤 포함).
// 한계: 길이 있다는 것까지만 봄. 화면 클릭 같은 사건, 객체에 담아 넘긴 함수, 값 때문에 실제로는 못 가는 길은 가리지 못함.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { DatabaseSync as Db } from "node:sqlite";
import type { Parser as TreeParser } from "web-tree-sitter";
import type {
  Atom,
  Call,
  FileFlow,
  Fn,
  LogicMap,
  MapEdge,
  MapNode,
  Node,
  Pos,
  Ref,
  Slot,
  Sym,
  Values,
} from "./types.mts";
import { reach, values } from "./values.mts";

/** 부르는 칸과 불리는 함수를 양쪽에서 찾게 한 것 */
interface Links {
  out: Map<Atom, Set<Fn>>;
  in: Map<Fn, Set<Atom>>;
}
/** 값을 따라가 알게 된 연결. value 확실, event 나중에 불림, guess 짐작 */
interface Valued {
  value: Links;
  event: Links;
  guess: Links;
  /** 함수가 끝나면 돌아가는, 결과를 기다리던 칸 */
  back: Map<Fn, Map<Atom, string>>;
  /** 결과를 받아 이어지는 함수(then) */
  then: Map<Fn, Set<Fn>>;
  V: Values;
}
/** build가 안쪽으로 넘기는 사정: break와 continue가 갈 곳, 오류를 잡는 곳 */
interface Ctx {
  brk?: Atom;
  cont?: Atom;
  thr?: Atom[];
  /** 결과가 값으로 쓰이는 식 안 */
  value?: boolean;
  label?: string;
  labels?: Record<string, { brk?: Atom; cont?: Atom }>;
}
interface User {
  line: number;
  col: number;
  kind: string;
  path: string;
  role: string;
}
interface FileRow {
  path: string;
  role: string;
}
export type Flow = Awaited<ReturnType<typeof openFlow>>;

/** 선을 증명하는 길의 한 걸음 */
interface Step {
  how: string;
  at: Atom;
  to?: Fn;
  via?: string;
  k?: string;
}
type Path = Step[] & { mid?: number };
interface When {
  at: Atom;
  k: string;
}
interface Spot {
  atoms: Set<Atom>;
  entries: Set<Fn>;
  /** 근거가 읽을 수 있는 코드인지 */
  code: boolean;
}
/** 길을 못 찾은 구간을 hops 자신에 적어 둠 */
type Hops = { stuck?: string | null };
type Stop = Pick<MapNode, "id" | "title">;
interface Row {
  e: MapEdge;
  name: string;
  state: string;
  proof?: string;
  guess?: string;
  steps?: { n: number; cross: number };
  via?: number | string | null;
  first?: string;
  event?: boolean;
  stuck?: string | null;
  walk?: string[];
  carried?: string[];
}

// ── 도구 준비. 코드 색인은 이 저장소의 atlas 폴더(code-atlas를 합친 것)에 있고, 쓰는 부품은 처음 한 번만 그 안에 설치함
export function atlasDir() {
  const dir = path.resolve(
      process.env.SPEC_ATLAS_DIR ?? path.join(path.dirname(fileURLToPath(import.meta.url)), "../atlas"),
    ),
    mark = path.join(dir, "node_modules", ".spec-atlas"),
    lock = path.join(dir, ".installing");
  if (+process.versions.node.split(".")[0] < 24) throw Error(`Node.js 24 이상이 필요함 (지금 ${process.version})`);
  const want = createHash("sha256")
      .update(readFileSync(path.join(dir, "package-lock.json")))
      .digest("hex"),
    ready = () => existsSync(mark) && readFileSync(mark, "utf8") === want,
    wait = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  for (const t = Date.now(); !ready(); wait(500)) {
    try {
      mkdirSync(lock);
    } catch (e: any) {
      if (e.code !== "EEXIST") throw e;
      if (Date.now() - t > 600000)
        throw Error(`다른 설치가 끝나지 않음. 돌고 있는 설치가 없으면 ${lock} 폴더를 지울 것`);
      continue;
    } // 동시에 여러 번 불러도 한 번만 설치
    try {
      if (!ready()) {
        process.stderr.write("코드 색인 부품을 처음 한 번 설치하는 중 (2분쯤)\n");
        const r = spawnSync("npm ci --silent --omit=dev --no-audit --no-fund", {
          cwd: dir,
          encoding: "utf8",
          shell: true,
        });
        if (r.status) throw Error(`npm ci 실패: ${`${r.stderr}${r.stdout}`.slice(-600)}`);
        writeFileSync(mark, want);
      }
    } finally {
      rmSync(lock, { recursive: true, force: true });
    }
  }
  return dir;
}

const TEST = /(^|[/._-])(test|tests|spec|__tests__)([/._-]|$)/;
const GRAMMAR: Record<string, string> = {
  ts: "typescript",
  mts: "typescript",
  cts: "typescript",
  tsx: "tsx",
  js: "tsx",
  jsx: "tsx",
  mjs: "tsx",
  cjs: "tsx",
  py: "python",
  go: "go",
  dart: "dart",
  java: "java",
  rs: "rust",
  rb: "ruby",
  php: "php",
  cs: "c_sharp",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  hpp: "cpp",
  swift: "swift",
};

// ── 문법 노드의 종류. 이름 모양으로만 가림
const T = {
  fn: /^(function|method|constructor|lambda|closure|arrow|getter|setter|func|local_function|generator_function|anonymous_function|singleton_method)(_(declaration|definition|expression|item|literal|function|statement|creation_expression|declaration_statement))*$|^(function_item|func_literal|arrow_function|singleton_method|method)$/,
  if: /^(if|if_statement|if_expression|if_modifier)$/,
  unless: /^(unless|unless_modifier|guard_statement)$/,
  elif: /^(elif_clause|elsif|else_if_clause)$/,
  loop: /^(for|while|until|do|loop|repeat|foreach|enhanced_for|for_in|for_range|for_each|repeat_while)(_loop)?(_statement|_expression|_modifier)?$/,
  sw: /^((expression_|type_)?switch|match|select|case|case_match)(_statement|_expression)?$/,
  arm: /^(switch_case|switch_default|case_clause|expression_case|type_case|communication_case|default_case|match_arm|switch_statement_case|switch_statement_default|switch_block_statement_group|switch_rule|when|in_clause|switch_section|switch_entry|case_statement|default_statement|match_conditional_expression|match_default_expression|switch_expression_arm|switch_expression_case)$/,
  fall: /^(switch_case|switch_default|switch_statement_case|switch_statement_default|switch_block_statement_group|case_statement|default_statement)$/,
  try: /^(try|try_statement|try_with_resources_statement|begin|do_catch_statement)$/,
  catch: /^(catch|except|except_group|rescue|catch_clause|except_clause|except_group_clause|catch_block)$/,
  fin: /^(finally|finally_clause|ensure|finally_block)$/,
  ret: /^return(_statement|_expression)?$/,
  thr: /^(throw|raise|rethrow)(_statement|_expression)?$/,
  brk: /^break(_statement|_expression)?$/,
  cont: /^(continue|next)(_statement|_expression)?$/,
  tern: /^(ternary_expression|conditional_expression|conditional|if_expression|match_expression|switch_expression)$/,
  block:
    /^(block|statement_block|statement_list|statements|function_body|compound_statement|body_statement|then|else|else_clause|suite|do_block|declaration_list|program|module|source_file|translation_unit|compilation_unit|switch_block|control_structure_body)$/,
  skip: /comment|^(import|package|export_clause|interface|type_alias|class|enum|struct|trait|impl|abstract_class|ambient|extension|mixin)(_|$)/,
};
const kids = (n: Node) => n.namedChildren.filter((c) => c && !/comment/.test(c.type)) as Node[];
const field = (n: Node, f: string) => n.childForFieldName(f),
  fields = (n: Node, f: string) => n.childrenForFieldName(f).filter((c) => c && c.isNamed) as Node[];
export const isFn = (n: Node) =>
  (T.fn.test(n.type) && !!(field(n, "body") ?? kids(n).find((c) => /body|block/.test(c.type)))) ||
  (n.type === "function_body" && !!n.parent && !T.fn.test(n.parent.type));
const short = (s: string, n = 90) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

function nameNode(n: Node): Node | null {
  if (n.type === "function_body") {
    let s = n.previousNamedSibling;
    while (s && !/signature/.test(s.type)) s = s.previousNamedSibling;
    const f = (x: Node): Node | null | undefined => field(x, "name") ?? kids(x).map(f).find(Boolean);
    return s ? (f(s) ?? null) : null;
  }
  const own = field(n, "name");
  if (own) return own;
  const d = field(n, "declarator");
  if (d) {
    let x: Node = d;
    while (field(x, "declarator")) x = field(x, "declarator")!;
    return x;
  }
  let p = n.parent;
  while (p && /parenthesized|^(as|satisfies)_expression|expression_list|^await/.test(p.type)) p = p.parent;
  if (!p || /argument/.test(p.type)) return null;
  const x = field(p, "name") ?? field(p, "key") ?? field(p, "left") ?? field(p, "property");
  if (!x) return null;
  return /expression_list/.test(x.type) ? kids(x)[0] : (field(x, "property") ?? x);
}

// 파일 하나의 함수와 흐름. 함수마다 칸(atom)과 칸 사이의 길
function flowsOf(root: Node, file: string): FileFlow {
  const fns: Fn[] = [];
  const pos = (p: { row: number; column: number }): Pos => [p.row + 1, p.column];
  function make(node: Node, outer: Fn | null): Fn {
    const top = !outer,
      nn = top ? null : nameNode(node),
      callee =
        !top && !nn && node.parent?.parent
          ? (field(node.parent.parent, "function") ?? field(node.parent.parent, "name"))
          : null;
    const fn = {
      file,
      name: top
        ? "(파일 맨 위)"
        : (nn?.text ?? (callee ? `${short(callee.text.split(".").at(-1)!, 24)} 콜백` : "(이름 없음)")),
      nameLine: nn ? nn.startPosition.row + 1 : null,
      named: !!nn,
      arg:
        !top && /argument/.test(node.parent?.type ?? "")
          ? (field(node.parent!.parent!, "function") ?? field(node.parent!.parent!, "name") ?? node.parent!.parent!)
              ?.endPosition &&
            pos(
              (field(node.parent!.parent!, "function") ?? field(node.parent!.parent!, "name") ?? node.parent!.parent!)
                .startPosition,
            )
          : null,
      s: pos((node.type === "function_body" ? (node.previousNamedSibling ?? node) : node).startPosition),
      e: pos(node.endPosition),
      outer,
      atoms: [],
      top,
    } as unknown as Fn;
    fns.push(fn);
    const atom = (kind: Atom["kind"], a: Node["startPosition"], b: Node["startPosition"], text?: string) => {
      const x: Atom = { fn, kind, s: pos(a), e: pos(b), text: short(text ?? ""), out: [] };
      fn.atoms.push(x);
      return x;
    };
    const link = (a: Atom, to: Atom | undefined, k: string) => {
      if (to && !a.out.some((o) => o.to === to && o.k === k)) a.out.push({ to, k });
      return a;
    };
    fn.entry = { fn, kind: "entry", s: fn.s, e: fn.s, text: fn.name, out: [] };
    fn.exit = { fn, kind: "exit", s: fn.e, e: fn.e, text: "", out: [] };
    // 값 안에 든 조건식(a ? b : c)을 뒤에서부터 풀어 냄
    const inner = (n: Node) => {
      const out: Node[] = [];
      const go = (x: Node) => {
        for (const c of kids(x)) {
          if (isFn(c)) continue;
          if (T.tern.test(c.type)) out.push(c);
          else go(c);
        }
      };
      go(n);
      return out;
    };
    const wrap = (n: Node, to: Atom, c: Ctx, k = "seq"): Atom => {
      const a = atom("stmt", n.startPosition, n.endPosition, n.text);
      link(a, to, k);
      if (c.thr) for (const h of c.thr) link(a, h, "오류");
      return inner(n)
        .reverse()
        .reduce((next, t) => build(t, next, { ...c, value: true }), a);
    };
    const seq = (list: Node[], next: Atom, c: Ctx) =>
      list.filter((x) => !T.skip.test(x.type)).reduceRight((n, x) => build(x, n, c), next);
    const content = (n: Node) => {
      const b = field(n, "body") ?? field(n, "consequence");
      return b ? (fields(n, "body").length > 1 ? fields(n, "body") : [b]) : kids(n);
    };
    const cond = (n: Node, c: Ctx) => {
      const a = atom("cond", n.startPosition, n.endPosition, n.text);
      if (c.thr) for (const h of c.thr) link(a, h, "오류");
      return a;
    };
    function build(n: Node, next: Atom, c: Ctx): Atom {
      const t = n.type,
        one = kids(n);
      if (T.skip.test(t) || (isFn(n) && !c.value)) return next;
      if (T.block.test(t)) return seq(content(n), next, c);
      if (/^labeled_/.test(t) && one.length) {
        const l = one[0].text,
          b = one.at(-1)!;
        return build(b, next, { ...c, labels: { ...c.labels, [l]: { brk: next } }, label: l });
      }
      if (
        /^(expression_statement|parenthesized_expression|parenthesized_statements|export_statement)$/.test(t) &&
        one.length === 1 &&
        (T.tern.test(one[0].type) ||
          T.loop.test(one[0].type) ||
          T.ret.test(one[0].type) ||
          T.thr.test(one[0].type) ||
          T.brk.test(one[0].type) ||
          T.cont.test(one[0].type) ||
          T.sw.test(one[0].type) ||
          /^(try|begin|unless|if)/.test(one[0].type))
      )
        return build(one[0], next, c);
      if (T.if.test(t) || T.unless.test(t) || T.elif.test(t) || (T.tern.test(t) && !T.sw.test(t))) {
        const pyTern =
          t === "conditional_expression" &&
          !field(n, "consequence") &&
          one.length === 3 &&
          /^\s*if\b/.test(n.text.slice(one[0].endIndex - n.startIndex));
        const alt = fields(n, "alternative"),
          yes = pyTern
            ? [one[0]]
            : fields(n, "consequence").length
              ? fields(n, "consequence")
              : /modifier/.test(t)
                ? [field(n, "body")!]
                : null;
        const q = pyTern
            ? one[1]
            : (field(n, "condition") ??
              one.find((x) => !yes?.some((y) => y.id === x.id) && !alt.some((y) => y.id === x.id))),
          rest = one.filter((x) => x.id !== q?.id && x.endIndex > (q?.endIndex ?? 0));
        const body = yes ?? (rest[0] ? [rest[0]] : []),
          no = pyTern ? [one[2]] : yes || alt.length ? alt : rest.slice(1),
          v = (x: Node, to: Atom) =>
            c.value && !T.block.test(x.type) && !T.tern.test(x.type) ? wrap(x, to, c) : build(x, to, c);
        const a = cond(q ?? n, c),
          flip = T.unless.test(t),
          els = no.reduceRight((f, x) => {
            if (T.elif.test(x.type)) {
              const e = build(x, next, c);
              e.no = f;
              const last = e;
              const i = last.out.findIndex((o) => o.k === "거짓");
              if (i >= 0) last.out[i] = { to: f, k: "거짓" };
              return e;
            }
            return v(x, next);
          }, next);
        link(
          a,
          body.reduceRight((to, x) => v(x, to), next),
          flip ? "거짓" : "참",
        );
        link(a, els, flip ? "참" : "거짓");
        const init = field(n, "initializer");
        return init ? wrap(init, a, c) : a;
      }
      if (T.loop.test(t)) {
        const body = field(n, "body") ?? one.at(-1)!,
          isDo = /^(do|repeat)/.test(t) && !/^do_block/.test(t),
          q = field(n, "condition"),
          forever =
            /^loop/.test(t) ||
            (one.length === 1 && /^for/.test(t)) ||
            /^\(?\s*(true|True|1)\s*\)?$/.test(q?.text ?? "");
        const a =
          isDo && q
            ? atom("cond", q.startPosition, q.endPosition, q.text)
            : atom(
                "cond",
                n.startPosition,
                body.startIndex > n.startIndex ? (body.previousSibling ?? body).endPosition : n.startPosition,
                n.text.slice(0, Math.max(0, body.startIndex - n.startIndex)) || "반복",
              );
        const d: Ctx = {
            ...c,
            brk: next,
            cont: a,
            label: undefined,
            labels: c.label ? { ...c.labels, [c.label]: { brk: next, cont: a } } : c.labels,
          },
          b = build(body, a, d);
        link(a, b, "참");
        if (!forever) link(a, next, "거짓");
        return isDo ? b : a;
      }
      if (T.sw.test(t)) {
        const arms: Node[] = [];
        const find = (x: Node, d: number) => {
          for (const y of kids(x))
            if (T.arm.test(y.type)) arms.push(y);
            else if (d) find(y, d - 1);
        };
        find(n, 2);
        const b0 = arms[0],
          a = atom(
            "cond",
            n.startPosition,
            b0 ? (field(n, "body")?.startPosition ?? b0.startPosition) : n.endPosition,
            n.text.slice(0, b0 ? (field(n, "body")?.startIndex ?? b0.startIndex) - n.startIndex : undefined),
          );
        const d = { ...c, brk: next };
        let after = next,
          hasElse = false;
        for (const m of [...arms].reverse()) {
          const drop = new Set([
              ...["value", "pattern", "condition", "alternative_pattern"].flatMap((f) => fields(m, f)).map((x) => x.id),
            ]),
            b = fields(m, "body").length
              ? fields(m, "body")
              : fields(m, "consequence").length
                ? fields(m, "consequence")
                : /match_arm|expression_arm|expression_case/.test(m.type) &&
                    fields(m, "value").length &&
                    field(m, "pattern")
                  ? fields(m, "value")
                  : kids(m).filter((x) => !drop.has(x.id) && !/pattern|label|case_builtin/.test(x.type));
          const isDef =
            /default|else/.test(m.type) || /^(default|_|else)\b/.test(m.text.trim()) || /^case\s+_/.test(m.text.trim());
          hasElse ||= isDef;
          const to = b
            .filter((x) => !T.skip.test(x.type))
            .reduceRight(
              (nx, x) => (c.value && !/statement|block/.test(x.type) ? wrap(x, nx, d) : build(x, nx, d)),
              T.fall.test(m.type) ? after : next,
            );
          link(
            a,
            to,
            isDef ? "그 밖" : `값 ${short(m.text.split(/:|=>|\n|\{/)[0].replace(/^(case|when)\s+/, ""), 30)}`,
          );
          if (T.fall.test(m.type)) after = to;
        }
        if (!hasElse) link(a, next, "그 밖");
        return a;
      }
      if (T.try.test(t)) {
        const f = one.find((x) => T.fin.test(x.type)),
          end = f ? seq(content(f), next, c) : next,
          hs: Atom[] = [];
        one.forEach((x, i) => {
          if (!T.catch.test(x.type)) return;
          const own = content(x).filter((y) => /block|body|statement|then/.test(y.type));
          hs.push(seq(own.length ? own : one[i + 1] && T.block.test(one[i + 1].type) ? [one[i + 1]] : [], end, c));
        });
        const body = field(n, "body")
          ? [field(n, "body")!]
          : one.filter(
              (x) => !T.catch.test(x.type) && !T.fin.test(x.type) && !T.catch.test(x.previousNamedSibling?.type ?? ""),
            );
        return body.reduceRight((to, x) => build(x, to, { ...c, thr: hs.length ? hs : f ? [end] : c.thr }), end);
      }
      if (T.ret.test(t)) return wrap(n, fn.exit, c, "반환");
      if (T.thr.test(t)) {
        const a = atom("stmt", n.startPosition, n.endPosition, n.text);
        for (const h of c.thr ?? [fn.exit]) link(a, h, "오류");
        return a;
      }
      if (T.brk.test(t) || T.cont.test(t)) {
        const b = T.brk.test(t),
          l = one[0] && c.labels?.[one[0].text];
        const a = atom("stmt", n.startPosition, n.endPosition, n.text);
        return link(a, (b ? (l?.brk ?? c.brk) : (l?.cont ?? c.cont)) ?? next, "seq");
      }
      const b = field(n, "body");
      if (b && !c.value && T.block.test(b.type)) {
        const a = atom("stmt", n.startPosition, b.startPosition, n.text.slice(0, b.startIndex - n.startIndex));
        return link(a, build(b, next, c), "seq");
      } // with, using 등
      return wrap(n, next, c);
    }
    const body = top
        ? node
        : node.type === "function_body"
          ? node
          : (field(node, "body") ?? kids(node).find((c) => /body|block/.test(c.type)))!,
      stmts =
        T.block.test(body.type) && !(node.type === "function_body" && !kids(body).some((x) => T.block.test(x.type)));
    link(
      fn.entry,
      stmts
        ? seq(kids(body), fn.exit, {})
        : (node.type === "function_body" ? kids(body) : [body]).reduceRight(
            (nx, x) =>
              T.tern.test(x.type) ? build(x, nx, { value: true }) : wrap(x, nx, {}, nx === fn.exit ? "반환" : "seq"),
            fn.exit,
          ),
      "seq",
    );
    const walk = (x: Node) => {
      for (const y of kids(x))
        if (isFn(y)) make(y, fn);
        else walk(y);
    };
    walk(node);
    return fn;
  }
  make(root, null);
  // 이름 바로 뒤에 괄호가 오는 곳. 같은 파일 안쪽 함수의 호출을 찾을 때 씀
  const names: FileFlow["names"] = [],
    src = root.text,
    go = (n: Node) => {
      if (/identifier$|^constant$/.test(n.type)) {
        const after = /^\s*(<[^<>()]*>)?\s*\(/.test(
            src.slice(n.endIndex - root.startIndex, n.endIndex - root.startIndex + 80),
          ),
          dot = /(\.|->|::)\s*$/.test(
            src.slice(Math.max(0, n.startIndex - root.startIndex - 4), n.startIndex - root.startIndex),
          );
        if (after) names.push({ name: n.text, at: pos(n.startPosition), dot });
      }
      for (const c of kids(n)) go(c);
    };
  go(root);
  return { fns, names };
}

const cmp = (a: Pos, b: Pos) => a[0] - b[0] || a[1] - b[1],
  holds = (x: { s: Pos; e: Pos }, p: Pos) => cmp(x.s, p) <= 0 && cmp(p, x.e) < 0,
  size = (x: { s: Pos; e: Pos }) => (x.e[0] - x.s[0]) * 1000 + x.e[1] - x.s[1];
const innermost = <X extends { s: Pos; e: Pos }>(list: X[], p: Pos): X | undefined =>
  list.filter((x) => holds(x, p)).sort((a, b) => size(a) - size(b))[0];

export async function openFlow(target: string, dbFile?: string | null) {
  const dir = atlasDir(),
    req = createRequire(path.join(dir, "package.json")),
    { Parser, Language } = (await import(
      pathToFileURL(req.resolve("web-tree-sitter")) as unknown as string
    )) as typeof import("web-tree-sitter");
  await Parser.init();
  const root = path.resolve(target),
    parsers: Record<string, TreeParser> = {},
    cache = new Map<string, FileFlow | null>();
  const grammars = async (files: string[]) => {
    for (const f of files) {
      const g = GRAMMAR[f.split(".").at(-1)!];
      if (g && !parsers[g]) {
        const p = new Parser();
        p.setLanguage(await Language.load(req.resolve(`@repomix/tree-sitter-wasms/out/tree-sitter-${g}.wasm`)));
        parsers[g] = p;
      }
    }
  };
  let db: Db | null = null,
    roles = new Map<string, string>();
  if (dbFile) {
    const { DatabaseSync } = await import("node:sqlite");
    db = new DatabaseSync(dbFile, { readOnly: true });
    for (const r of db.prepare("SELECT path, role FROM files").all() as unknown as FileRow[]) roles.set(r.path, r.role);
    await grammars([...roles.keys()]);
  }
  const isTest = (f: string) => (roles.has(f) ? roles.get(f) === "test" : TEST.test(f));
  const file = (f: string): FileFlow | null => {
    if (cache.has(f)) return cache.get(f)!;
    const g = parsers[GRAMMAR[f.split(".").at(-1)!]],
      p = path.join(root, f);
    let r = null;
    if (g && existsSync(p)) {
      const t = g.parse(readFileSync(p, "utf8"))!;
      r = flowsOf(t.rootNode, f);
    }
    cache.set(f, r);
    return r;
  };
  const at = (f: string, p: Pos): Atom | null => {
    const r = file(f);
    if (!r) return null;
    const fn = innermost(r.fns, p) ?? r.fns[0];
    return innermost(fn.atoms, p) ?? null;
  };
  const text = new Map<string, string>(),
    tree = (f: string) => {
      const g = parsers[GRAMMAR[f.split(".").at(-1)!]],
        p = path.join(root, f);
      if (!g || !existsSync(p)) return null;
      if (!text.has(f)) text.set(f, readFileSync(p, "utf8"));
      return g.parse(text.get(f)!)!.rootNode;
    };
  const fnOf = (f: string, name: string, line: number): Fn | undefined =>
    file(f)?.fns.filter((x) => x.name === name && x.nameLine !== null && Math.abs(x.nameLine - line) <= 1)[0];
  const Q = db && {
    out: db.prepare(
      "SELECT r.line, r.col, s.name, s.line AS sl, g.path FROM relations r JOIN files f ON f.id=r.from_file_id JOIN symbols s ON s.key=r.to_symbol_key JOIN files g ON g.id=s.file_id WHERE r.kind='call' AND f.path=?",
    ),
    in: db.prepare(
      "SELECT r.line, r.col, r.kind, f.path, f.role FROM relations r JOIN files f ON f.id=r.from_file_id JOIN symbols s ON s.key=r.to_symbol_key JOIN files g ON g.id=s.file_id WHERE g.path=? AND s.name=? AND s.line=? AND r.doc=0 AND r.declaring=0 AND r.kind<>'import'",
    ),
  };
  // 칸마다 부르는 함수. 색인에 있는 호출 + 같은 파일 안쪽 함수
  const done = new Set<string>(),
    callsOf: Links["out"] = new Map(),
    callersOf: Links["in"] = new Map();
  const join = (a: Atom | null, fn: Fn | undefined) => {
    if (!a || !fn) return;
    if (!callsOf.has(a)) callsOf.set(a, new Set());
    callsOf.get(a)!.add(fn);
    if (!callersOf.has(fn)) callersOf.set(fn, new Set());
    callersOf.get(fn)!.add(a);
  };
  function calls(f: string) {
    if (done.has(f)) return;
    done.add(f);
    const r = file(f);
    if (!r) return;
    const seen = new Set();
    for (const c of (Q?.out.all(f) ?? []) as unknown as Ref[]) {
      const fn = fnOf(c.path, c.name, c.sl + 1);
      if (fn) {
        seen.add(`${c.line + 1}:${c.col}`);
        join(at(f, [c.line + 1, c.col]), fn);
      }
    }
    for (const n of r.names) {
      if (n.dot || seen.has(n.at.join(":"))) continue;
      let scope: Fn | null = innermost(r.fns, n.at) ?? r.fns[0],
        hit: Fn | undefined;
      for (; scope && !hit; scope = scope.outer) hit = r.fns.find((x) => x.outer === scope && x.name === n.name);
      if (hit && hit.nameLine !== n.at[0]) join(at(f, n.at), hit);
    }
  }
  // 값으로 넘긴 함수: values.mts가 변수, 인자, 객체를 거쳐 따라간 것. value 확실, event 저장소 밖(화면, 타이머, 약속)이 나중에 부름, guess 밖을 거쳐 짐작
  let val: Valued | null = null;
  const appFiles = () => [...roles.keys()].filter((f) => !isTest(f) && GRAMMAR[f.split(".").at(-1)!]);
  const valued = (): Valued => {
    if (val) return val;
    const rows = db?.prepare(
        "SELECT r.line, r.col, s.key, s.name, s.kind, s.line AS sl, g.path FROM relations r JOIN files f ON f.id=r.from_file_id JOIN symbols s ON s.key=r.to_symbol_key JOIN files g ON g.id=s.file_id WHERE f.path=? AND r.doc=0 AND r.kind<>'import'",
      ),
      ds = db?.prepare(
        "SELECT s.key, s.name, s.line, s.col FROM symbols s JOIN files f ON f.id=s.file_id WHERE f.path=?",
      ),
      dc = new Map<string, Map<string, Sym[]>>(),
      group = <X extends Sym>(l: X[]) => {
        const m = new Map<string, X[]>();
        for (const x of l) {
          const k = `${x.line + 1}:${x.col}`;
          m.set(k, [...(m.get(k) ?? []), x]);
        }
        return m;
      };
    const V = values({
      files: appFiles(),
      root: tree,
      file,
      at,
      isFn,
      fnOf,
      rel: (f) => {
        const m = group(
          ((rows?.all(f) ?? []) as unknown as Ref[]).map((r) => ({
            line: r.line,
            col: r.col,
            key: r.key,
            name: r.name,
            kind: r.kind,
            path: r.path,
            sl: r.sl,
          })),
        );
        for (const l of m.values()) for (const x of l) x.line = x.sl;
        return m;
      },
      defs: (f) => dc.get(f) ?? dc.set(f, group((ds?.all(f) ?? []) as unknown as Sym[])).get(f)!,
    });
    const mk = (): Links => ({ out: new Map(), in: new Map() }),
      L = { value: mk(), event: mk(), guess: mk() } as Valued,
      add = (l: Links, a: Atom | null, fn: Fn | undefined) => {
        if (!a || !fn || fn.top) return;
        (l.out.get(a) ?? l.out.set(a, new Set()).get(a)!).add(fn);
        (l.in.get(fn) ?? l.in.set(fn, new Set()).get(fn)!).add(a);
      };
    for (const c of V.C) {
      const a = at(c.file, c.p);
      c.atom = a;
      calls(c.file);
      const s = V.strict.get(c)!;
      for (const g of s) if (!callsOf.get(a!)?.has(g)) add(L.value, a, g);
      for (const g of V.events.get(c)!) if (!s.has(g)) add(L.event, a, g);
      for (const g of [...c.fns, ...(V.maybe.get(c) ?? [])]) if (!s.has(g)) add(L.guess, a, g);
    }
    for (const x of V.later) add(L.event, at(x.file, x.p), x.fn);
    const wait = (g: Fn, a: Atom | null, how: string) => {
      const m = L.back.get(g) ?? L.back.set(g, new Map()).get(g)!;
      if (a && a.fn !== g && !m.has(a)) m.set(a, how);
    };
    L.back = new Map();
    L.then = new Map();
    for (const w of V.waits) {
      const a = at(w.file, w.p);
      for (const g of w.fns) if (!callsOf.get(a!)?.has(g)) wait(g, a, w.sure.has(g) ? "값" : "짐작");
    }
    for (const [g, h] of V.thens) (L.then.get(g) ?? L.then.set(g, new Set()).get(g)!).add(h);
    return (val = { ...L, V });
  };
  // 그래도 남는 x.plan()은 저장소에 그 이름의 안쪽 함수가 하나뿐이거나,
  // 부르는 파일에서 가져오기로 두 번 안에 닿는 가장 가까운 파일들에 하나뿐일 때만 이름으로 이음.
  // 증명으로는 치지 않음
  let loose: Links | null = null;
  const byName = (): Links => {
    if (loose) return loose;
    const L: Links = { out: new Map(), in: new Map() },
      fs = [...roles.keys()].filter((f) => !isTest(f) && file(f)),
      at0 = new Map<string, Fn[]>();
    for (const f of fs) for (const x of file(f)!.fns) if (x.named) at0.set(x.name, [...(at0.get(x.name) ?? []), x]);
    const near = new Map<string, string[]>(),
      next = db?.prepare(
        "SELECT DISTINCT r.to_path AS p FROM relations r JOIN files f ON f.id=r.from_file_id WHERE r.kind='import' AND r.to_path IS NOT NULL AND f.path=?",
      ),
      imports = (f: string): string[] =>
        near.get(f) ?? near.set(f, next ? next.all(f).map((x) => x.p as string) : []).get(f)!;
    const pick = (f: string, n: string) => {
      const l = (at0.get(n) ?? []).filter((x) => x.outer && !x.outer.top);
      if (l.length < 2) return l[0];
      let ring = [f];
      const seen = new Set(ring);
      for (let i = 0; i < 2; i++) {
        ring = [...new Set(ring.flatMap(imports))].filter((x) => !seen.has(x));
        for (const x of ring) seen.add(x);
        const h = l.filter((x) => ring.includes(x.file));
        if (h.length) return h.length === 1 ? h[0] : null;
      }
      return null;
    };
    const add = (a: Atom | null, fn: Fn) => {
      if (!a || callsOf.get(a)?.has(fn)) return;
      (L.out.get(a) ?? L.out.set(a, new Set()).get(a)!).add(fn);
      (L.in.get(fn) ?? L.in.set(fn, new Set()).get(fn)!).add(a);
    };
    for (const f of fs) {
      calls(f);
      for (const n of file(f)!.names) {
        const fn = n.dot && pick(f, n.name);
        if (!fn || (fn.nameLine === n.at[0] && fn.file === f)) continue;
        add(at(f, n.at), fn);
      }
    }
    return (loose = L);
  };
  // level 0 직접 호출과 값으로 넘긴 함수, 1 사건까지, 2 이름으로 짐작한 것까지. how: 이어진 까닭
  const layers = (level: number): [how: string, l: Links][] => [
    ["호출", { out: callsOf, in: callersOf }],
    ["값", valued().value],
    ...(level > 0 ? ([["사건", valued().event]] as [string, Links][]) : []),
    ...(level > 1
      ? ([
          ["짐작", valued().guess],
          ["짐작", byName()],
        ] as [string, Links][])
      : []),
  ];
  const callees = (a: Atom, level = 0) => {
    calls(a.fn.file);
    const m = new Map<Fn, string>();
    for (const [how, l] of layers(+level)) for (const f of l.out.get(a) ?? []) if (!m.has(f)) m.set(f, how);
    return m;
  };
  // 함수가 끝난 뒤 돌아가는 곳: 부른 곳, 결과를 기다리던 곳(await). after는 결과를 받아 이어지는 함수(then)
  const returns = (fn: Fn, level = 0) => {
      const m = callers(fn, level);
      for (const [a, how] of valued().back.get(fn) ?? [])
        if (!isTest(a.fn.file) && !m.has(a) && (how === "값" || level > 1)) m.set(a, how);
      return m;
    },
    after = (fn: Fn, level = 0): Iterable<Fn> => (level > 0 ? (valued().then.get(fn) ?? []) : []);
  const users = (fn: Fn) => (Q && fn.nameLine ? Q.in.all(fn.file, fn.name, fn.nameLine - 1) : []) as unknown as User[];
  const callers = (fn: Fn, level = 0) => {
    calls(fn.file);
    for (const u of users(fn)) if (u.kind === "call") calls(u.path);
    const m = new Map<Atom, string>();
    for (const [how, l] of layers(+level))
      for (const a of l.in.get(fn) ?? []) if (!isTest(a.fn.file) && !m.has(a)) m.set(a, how);
    return m;
  };
  const parse = (f: string, src: string) => {
    const g = parsers[GRAMMAR[f.split(".").at(-1)!]];
    return g ? flowsOf(g.parse(src)!.rootNode, f) : null;
  };
  return {
    root,
    db,
    file,
    at,
    parse,
    appFiles,
    valued,
    fnOf,
    callees,
    callers,
    returns,
    after,
    users,
    isTest,
    grammars,
    roles,
  };
}

// 값이 지나간 자리를 "파일:줄 이름"으로. 같은 줄은 한 번만
export const trail = (V: { S: Slot[] }, p: number[]) => {
  const out: string[] = [];
  for (const i of p) {
    const s = V.S[i];
    if (!s.p) continue;
    const w = `${s.file}:${s.p[0]}`;
    if (out.at(-1)?.startsWith(w + " ")) continue;
    out.push(`${w} ${s.label}`);
  }
  return out;
};

// ── 지도 검사
const EV = /^(?!spec:)(.+):(\d+)(?:-(\d+))?$/,
  where = (a: Atom) => `${a.fn.file}:${a.s[0]}`;
export function checkMap(F: Flow, L: LogicMap) {
  const places: Record<string, Spot> = {},
    errors: string[] = [],
    notes: string[] = [],
    rows: Row[] = [];
  for (const n of L.nodes) {
    const P: Spot = { atoms: new Set(), entries: new Set(), code: false };
    places[n.id] = P;
    for (const e of n.evidence ?? []) {
      const m = EV.exec(e);
      if (!m || !F.file(m[1])) continue;
      P.code = true;
      const r = F.file(m[1])!,
        a = +m[2],
        b = +(m[3] ?? m[2]);
      for (const f of r.fns) {
        if (f.top) continue;
        if ((f.nameLine ?? f.s[0]) >= a && (f.nameLine ?? f.s[0]) <= b) P.entries.add(f);
      }
      const hit = r.fns.flatMap((f) =>
        f.atoms.filter(
          (x) =>
            x.s[0] >= a &&
            x.s[0] <= b &&
            !(x.fn.top && [...P.entries].some((g) => g.file === m[1] && cmp(x.s, g.s) <= 0 && cmp(g.e, x.e) <= 0)),
        ),
      );
      for (const x of hit) P.atoms.add(x);
      if (!hit.length && ![...P.entries].some((f) => f.file === m[1])) {
        const x =
          F.at(m[1], [a, 9999]) ??
          r.fns
            .flatMap((f) => f.atoms)
            .filter((x) => x.s[0] <= a && x.e[0] >= a)
            .sort((x, y) => size(x) - size(y))[0];
        if (x) P.atoms.add(x);
      }
    }
    // 시험에서만 쓰는 함수를 실제 흐름으로 그리지 않도록
    for (const f of new Set(
      [...P.atoms]
        .map((x) => {
          let g = x.fn;
          while (g.outer && !g.outer.top) g = g.outer;
          return g;
        })
        .filter((g) => !g.top),
    )) {
      const u = F.users(f);
      if (!u.length || F.isTest(f.file) || !u.every((x) => x.role === "test")) continue;
      const why = L.external?.[`${f.file}#${f.name}`];
      if (why) notes.push(`${f.name}은 저장소 안에서 시험만 부르지만 밖에서 부르는 함수로 적혀 있음: ${why}`);
      else
        errors.push(
          `칸 ${n.id}(${n.title}): ${f.name}은 시험에서만 쓰임 (${f.file}:${f.nameLine}). 실제로 쓰는 함수를 찾아 바꿀 것. 저장소 밖에서 부르는 공개 함수면 지도의 external에 이유를 적음`,
        );
    }
  }
  // 한 줄에 조건과 그 결과가 함께 있으면(if (x) return y) 조건은 판단 칸, 결과는 나머지 칸의 것으로 봄
  const core: Record<string, Set<Atom>> = Object.fromEntries(
    L.nodes.map((n) => {
      const a = [...places[n.id].atoms],
        c = a.filter((x) => x.kind === "cond"),
        s = a.filter((x) => x.kind !== "cond");
      return [n.id, new Set(n.kind === "decision" ? (c.length ? c : a) : s.length ? s : a)];
    }),
  );
  // 한 줄에 두 결과가 있으면(조건 ? A : B) 들어오는 선의 when이 가리키는 답 쪽 결과만 그 칸의 것으로 봄
  const line = (c: Atom, outs: Atom["out"]) => {
    const got = new Set<Atom>(),
      q = outs.map((o) => o.to);
    while (q.length) {
      const x = q.pop();
      if (!x?.s || x.s[0] !== c.s[0] || x === c || got.has(x)) continue;
      got.add(x);
      q.push(...(x.out ?? []).map((o) => o.to));
    }
    return got;
  };
  for (const n of L.nodes) {
    if (n.kind === "decision") continue;
    const mine = new Set<Atom>(),
      other = new Set<Atom>();
    for (const e of L.edges) {
      const m = e.to === n.id && /^(.+):(\d+) (.+)$/.exec(e.when ?? "");
      if (!m) continue;
      for (const c of core[e.from] ?? [])
        if (c.kind === "cond" && c.fn.file === m[1] && c.s[0] === +m[2]) {
          for (const x of line(
            c,
            c.out.filter((o) => o.k === m[3]),
          ))
            mine.add(x);
          for (const x of line(
            c,
            c.out.filter((o) => o.k !== m[3]),
          ))
            other.add(x);
        }
    }
    if ([...core[n.id]].some((x) => mine.has(x) && !other.has(x)))
      core[n.id] = new Set([...core[n.id]].filter((x) => !other.has(x)));
  }
  // 이어진 조건을 "예/아니오" 두 길로 그린 판단에서는, 다른 칸의 결과로 바로 가는 갈래를 그 칸 것으로 침
  const same: Record<string, string[]> = {};
  for (const n of L.nodes) {
    const k = [...core[n.id]]
      .map((x) => `${x.fn.file}:${x.s}:${x.e}`)
      .sort()
      .join();
    if (k) (same[k] ??= []).push(n.title);
  }
  for (const t of Object.values(same))
    if (t.length > 1)
      errors.push(`칸 ${t.join(", ")}: 근거가 똑같은 줄이라 구분할 수 없음. 각 결과가 나오는 줄로 좁힐 것`);
  // 함수를 NEAR번 넘게 건너는 길은 우연히 이어졌을 수 있어 증명으로 치지 않음. 지나는 줄(evidence)을 적으면 구간마다 따로 봄
  const NEAR = 3,
    crossed = (p: Step[]) => {
      let n = 0;
      for (const s of p) if (s.how !== "조건" && s.how !== "다음") n++;
      return n;
    };
  // 앞 칸에서 뒤 칸까지. 함수에서 돌아가는 것은 2번, 들어가는 것은 deep번까지만 따라감
  function find(
    A: Stop,
    B: Stop,
    block: boolean,
    errs = false,
    when: When | null = null,
    level = 0,
    deep = 2,
    ups = 1,
    lim = NEAR,
  ): Path | null {
    const goal = core[B.id],
      doors = places[B.id].entries,
      own = core[A.id],
      from = when ? [when.at] : [...own],
      wall = new Set<Atom>(),
      seen = new Map<Atom, Set<string>>(),
      queue: [x: Atom, up: number, down: number, p: Step[]][] = [];
    if (block)
      for (const id of Object.keys(places))
        if (id !== A.id && id !== B.id) for (const x of core[id]) if (!own.has(x) && !goal.has(x)) wall.add(x);
    let found: Path | null = null;
    const push = (x: Atom, up: number, down: number, p: Step[]) => {
      const n = crossed(p),
        k = `${up}${down}${Math.min(n, 9)}`;
      if (n > lim) return;
      const was = seen.get(x) ?? new Set();
      if (was.has(k)) return;
      seen.set(x, was.add(k));
      queue.push([x, up, down, p]);
    };
    const go = (to: Atom, up: number, down: number, p: Step[]) => {
      if (crossed(p) > lim) return;
      if (goal.has(to)) found ??= p;
      else if (!wall.has(to)) push(to, up, down, p);
    };
    const back = (fn: Fn, up: number, p: Step[]) => {
      if (up > ups) return;
      for (const g of F.after(fn, level)) {
        const q = [...p, { how: "호출", at: fn.exit, to: g, via: "사건" }];
        if (doors.has(g)) {
          found ??= q;
          return;
        }
        push(g.entry, up + 1, 0, q);
      }
      for (const [c, how] of F.returns(fn, level)) {
        const q = [...p, { how: "돌아옴", at: c, via: how }];
        if (goal.has(c) && !own.has(c)) {
          found ??= q;
          return;
        }
        for (const r of c.out) {
          if (r.k === "오류") continue;
          const z = c.kind === "cond" ? [...q, { how: "조건", at: c, k: r.k }] : q;
          if (r.to === c.fn.exit) back(c.fn, up + 1, z);
          else go(r.to, up + 1, 0, z);
        }
      }
    };
    // 함수 밖으로 던진 오류는 부른 곳의 catch로, 없으면 그 위로
    const toss = (fn: Fn, up: number, p: Step[]) => {
      if (up > ups + 1) return;
      for (const [c, how] of F.returns(fn, level)) {
        const q = [...p, { how: "오류로 돌아옴", at: c, via: how }],
          h = c.out.filter((o) => o.k === "오류");
        if (!h.length) toss(c.fn, up + 1, q);
        for (const o of h)
          if (o.to === c.fn.exit) toss(c.fn, up + 1, q);
          else go(o.to, up + 1, 0, q);
      }
    };
    const step = (x: Atom, up: number, down: number, p: Step[], first: boolean) => {
      if (!(when && first))
        for (const [f, how] of F.callees(x, level)) {
          const q = [...p, { how: "호출", at: x, to: f, via: how }];
          if (doors.has(f)) {
            if (crossed(q) <= lim) found ??= q;
            return;
          }
          if (down < deep) push(f.entry, up, down + 1, q);
        }
      for (const o of x.out) {
        if (when && first && o.k !== when.k) continue;
        if (o.k === "오류" && !errs && x.out.length > 1) continue;
        const q = first || x.kind === "cond" ? [...p, { how: x.kind === "cond" ? "조건" : "다음", at: x, k: o.k }] : p;
        if (o.to === x.fn.exit) {
          if (!down) (o.k === "오류" ? toss : back)(x.fn, up, q);
        } else go(o.to, up, down, q);
      }
    };
    for (const x of from.length ? from : [...places[A.id].entries].map((f) => f.entry)) {
      step(x, 0, 0, [], true);
      if (found) return found;
    }
    while (queue.length && !found) step(...queue.shift()!, false);
    return found;
  }
  // 읽고 이은 줄(evidence)이 있으면 그 줄들을 차례로 지나는 길을 구간마다 따로 찾음. 한 구간이라도 없으면 이어지지 않은 것
  function hops(A: Stop, B: Stop, e: MapEdge, when: When | null, level: number): Path | null {
    (hops as Hops).stuck = null;
    const mid = (e.evidence ?? [])
      .map((x) => EV.exec(x))
      .filter((m): m is RegExpExecArray => (m && F.file(m[1])) as unknown as boolean)
      .map((m, i) => {
        const id = `\0${i}`,
          r = F.file(m[1])!,
          a = +m[2],
          b = +(m[3] ?? m[2]),
          hit = r.fns.flatMap((f) => f.atoms.filter((x) => x.s[0] >= a && x.s[0] <= b)),
          one = hit.length
            ? hit
            : [
                F.at(m[1], [a, 9999]) ??
                  r.fns
                    .flatMap((f) => f.atoms)
                    .filter((x) => x.s[0] <= a && x.e[0] >= a)
                    .sort((x, y) => size(x) - size(y))[0],
              ].filter(Boolean);
        return { id, title: m[0], atoms: one };
      })
      .filter((m) => m.atoms.length && !m.atoms.some((x) => core[A.id].has(x) || core[B.id].has(x)));
    if (!mid.length) return null;
    for (const m of mid) {
      places[m.id] = { atoms: new Set(m.atoms), entries: new Set(), code: true };
      core[m.id] = new Set(m.atoms);
    }
    const seq = [A, ...mid, B],
      all: Path = [];
    try {
      for (let i = 0; i + 1 < seq.length; i++) {
        const [a, b] = [seq[i], seq[i + 1]],
          w = i ? null : when;
        for (const m of mid) if (m !== a && m !== b) delete places[m.id];
        const p = find(a, b, true, false, w, level, 5, 5) ?? find(a, b, true, true, w, level, 5, 5);
        for (const m of mid) places[m.id] ??= { atoms: core[m.id], entries: new Set(), code: true };
        if (!p) {
          (hops as Hops).stuck = `${a.title} → ${b.title}`;
          return null;
        }
        all.push(...p);
      }
    } finally {
      for (const m of mid) {
        delete places[m.id];
        delete core[m.id];
      }
    }
    all.mid = mid.length;
    return all;
  }
  // 선에 carries: "파일:줄 이름"이 있으면 그 값이 뒤 칸의 줄까지 실제로 닿는지 봄
  function carried(e: MapEdge, B: MapNode): { bad: string; path?: undefined } | { bad?: undefined; path: string[] } {
    const m = /^(.+):(\d+) (.+)$/.exec(e.carries!),
      { V } = F.valued();
    if (!m) return { bad: `carries는 "파일:줄 이름"으로 적을 것 ("${e.carries}")` };
    const from = V.S.flatMap((s, i) =>
      s.file === m[1] && s.p?.[0] === +m[2] && (s.label === m[3] || s.label.split(".").at(-1) === m[3]) ? [i] : [],
    );
    if (!from.length) return { bad: `${e.carries}라는 값이 그 줄에 없음` };
    const r = reach(V, from, { max: 60000 }),
      goal = V.S.findIndex(
        (s, i) => s.file && s.p && r.has(i) && !from.includes(i) && core[B.id].has(F.at(s.file, s.p)!),
      );
    return goal < 0 ? { bad: `${e.carries}의 값이 ${B.title}의 줄에 닿지 않음` } : { path: trail(V, r.path(goal)) };
  }
  const blind: string[] = [],
    by = Object.fromEntries(L.nodes.map((n) => [n.id, n])),
    bare = (t: string) => /^\((.*)\)$/.exec(t)?.[1] ?? t,
    say = (p: Step[]) =>
      (p.length > 5 ? [...p.slice(0, 2), null, ...p.slice(-2)] : p)
        .map((s) =>
          !s
            ? "…"
            : s.how === "호출"
              ? `${where(s.at)}에서 ${s.to!.name} ${({ 값: "(값으로 넘긴 함수) 호출", 사건: "(나중에 불림)", 짐작: "호출로 짐작" } as Record<string, string>)[s.via!] ?? "호출"}`
              : s.how === "오류로 돌아옴"
                ? `오류가 ${where(s.at)}로 돌아옴`
                : s.how === "돌아옴"
                  ? `${where(s.at)}로 돌아옴`
                  : s.how === "조건"
                    ? `${where(s.at)} (${short(bare(s.at.text), 60)}) ${s.k}`
                    : where(s.at),
        )
        .join(" → ");
  for (const e of L.edges) {
    const A = by[e.from],
      B = by[e.to],
      name = `${A.title} → ${B.title}${e.label ? ` [${e.label}]` : ""}`;
    if (!places[A.id].code || !places[B.id].code) {
      rows.push({ e, name, state: "코드 근거 없음" });
      continue;
    }
    let when: When | null = null;
    if (e.when) {
      const m = /^(.+):(\d+) (.+)$/.exec(e.when),
        c = m && [...core[e.from]].filter((x) => x.kind === "cond" && x.fn.file === m[1] && x.s[0] === +m[2]),
        hit = c?.find((x) => x.out.some((o) => o.k === m![3]));
      if (!hit) {
        rows.push({ e, name, state: "조건 틀림" });
        errors.push(
          `선 ${name}: when "${e.when}"에 맞는 조건이 칸 근거에 없음${c?.length ? ` (그 줄의 답: ${c.flatMap((x) => x.out.map((o) => o.k)).join(", ")})` : ""}`,
        );
        continue;
      }
      when = { at: hit, k: m![3] };
    }
    const p = find(A, B, true, false, when) ?? find(A, B, true, true, when);
    if (p) {
      if (A.kind === "decision" && !e.when) blind.push(name);
      rows.push({
        e,
        name,
        state: "증명됨",
        proof: say(p),
        steps: { n: p.length, cross: p.filter((q) => q.how !== "조건" && q.how !== "다음").length },
        via: p.mid,
        first: p[0]?.how === "조건" ? `${where(p[0].at)} ${p[0].k}` : "",
      });
      continue;
    }
    const via = find(A, B, false, true, when),
      back = !via && find(B, A, true);
    if (via) {
      const ids = Object.entries(places)
        .filter(([id, P]) => id !== A.id && id !== B.id && via.some((s) => core[id].has(s.at)))
        .map(([id]) => by[id].title);
      rows.push({
        e,
        name,
        state: "건너뜀",
        proof: say(via),
        steps: { n: via.length, cross: via.filter((q) => q.how !== "조건" && q.how !== "다음").length },
        via: via.mid,
      });
      errors.push(
        `선 ${name}: 바로 이어지지 않고 다른 칸을 거침${ids.length ? ` (${ids.join(", ")})` : ""}. 길: ${say(via)}`,
      );
    } else if (back) {
      rows.push({
        e,
        name,
        state: "반대",
        proof: say(back),
        steps: { n: back.length, cross: back.filter((q) => q.how !== "조건" && q.how !== "다음").length },
        via: back.mid,
      });
      errors.push(`선 ${name}: 코드에서는 순서가 반대임. 길: ${say(back)}`);
    } else if (when && (find(A, B, true) ?? find(A, B, true, true))) {
      rows.push({ e, name, state: "반대 답" });
      errors.push(`선 ${name}: ${e.when}일 때는 닿지 않고 다른 답일 때 닿음. 라벨이나 when이 틀림`);
    } else {
      const d = find(A, B, true, false, when, 0, 6) ?? find(A, B, true, true, when, 0, 6) ?? hops(A, B, e, when, 0);
      if (d) {
        if (A.kind === "decision" && !e.when) blind.push(name);
        rows.push({
          e,
          name,
          state: "증명됨",
          proof: say(d),
          steps: { n: d.length, cross: d.filter((q) => q.how !== "조건" && q.how !== "다음").length },
          via: d.mid,
          first: d[0]?.how === "조건" ? `${where(d[0].at)} ${d[0].k}` : "",
        });
        continue;
      }
      const v = find(A, B, true, false, when, 1, 6) ?? find(A, B, true, true, when, 1, 6) ?? hops(A, B, e, when, 1);
      if (v) {
        rows.push({
          e,
          name,
          state: "사건을 거쳐 이어짐",
          proof: say(v),
          steps: { n: v.length, cross: v.filter((q) => q.how !== "조건" && q.how !== "다음").length },
          via: v.mid,
          event: true,
          first: v[0]?.how === "조건" ? `${where(v[0].at)} ${v[0].k}` : "",
        });
        if (A.kind === "decision" && !e.when) blind.push(name);
        continue;
      }
      const far = find(A, B, true, false, when, 1, 6, 1, Infinity) ?? find(A, B, true, true, when, 1, 6, 1, Infinity);
      if (far) {
        rows.push({
          e,
          name,
          state: "길이 멂",
          guess: say(far),
          via: (hops as Hops).stuck,
          stuck: (hops as Hops).stuck,
          walk: far.filter((q) => q.how !== "조건" && q.how !== "다음").map((q) => where(q.at)),
        });
        if (A.kind === "decision" && !e.when) blind.push(name);
        continue;
      }
      const l = find(A, B, true, false, when, 2, 6) ?? find(A, B, true, true, when, 2, 6) ?? hops(A, B, e, when, 2);
      rows.push(
        l
          ? { e, name, state: "이름으로만 이어짐", guess: say(l) }
          : { e, name, state: "증명 못 함", stuck: (hops as Hops).stuck },
      );
    }
    if (A.kind === "decision" && !e.when) blind.push(name);
  }
  for (const r of rows)
    if (r.e.carries) {
      const c = carried(r.e, by[r.e.to]);
      if (c.bad) errors.push(`선 ${r.name}: ${c.bad}`);
      else r.carried = c.path;
    }
  // 판단의 두 답이 같은 조건의 같은 쪽으로만 증명되면 제목이나 근거가 잘못됐을 수 있음
  for (const n of L.nodes)
    if (n.kind === "decision") {
      const g: Record<string, string[]> = {};
      for (const r of rows) if (r.e.from === n.id && r.first) (g[r.first] ??= []).push(r.e.label || r.e.to);
      for (const [k, v] of Object.entries(g))
        if (v.length > 1)
          notes.push(`판단 ${n.title}: 답 ${v.join(", ")}이 모두 ${k}에서 나옴. 제목과 근거 줄을 다시 볼 것`);
    }
  const touched = new Set(
      Object.values(places)
        .flatMap((P) => [...P.atoms].map((x) => x.fn))
        .filter((f) => !f.top),
    ),
    all = [...touched].flatMap((f) => f.atoms.filter((x) => x.kind === "cond")),
    used = new Set(Object.values(places).flatMap((P) => [...P.atoms])),
    missing = all.filter((x) => !used.has(x));
  notes.push(
    `지도에 나온 함수 ${touched.size}개의 조건 ${all.length}개 중 ${all.length - missing.length}개가 지도에 있음`,
  );
  if (blind.length)
    notes.push(
      `판단에서 나가는 선 ${blind.length}개에 when이 없어 라벨의 참/거짓은 확인하지 않음: ${blind.join(" / ")}`,
    );
  return { rows, errors, notes: [...new Set(notes)], missing };
}

// 색인기(atlas)가 지원하지 않는 언어라도 문법을 읽을 수 있으면 분석에 넣음. 색인기가 읽은 확장자는 건드리지 않음(일부러 뺀 파일일 수 있음)
function others(root: string) {
  const g = spawnSync("git", ["-C", root, "ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
      encoding: "utf8",
      maxBuffer: 1 << 28,
    }),
    l =
      g.status === 0
        ? g.stdout.split("\0").filter(Boolean)
        : readdirSync(root, { recursive: true }).map((f) => String(f).replaceAll("\\", "/"));
  return l.filter(
    (f) =>
      GRAMMAR[f.split(".").at(-1)!] &&
      f.includes(".") &&
      !/(^|\/)(\.[^/]+|node_modules|dist|build|out|target|vendor|venv|third_party|site-packages)\//.test(f) &&
      !/\.(min|d)\.\w+$/.test(f) &&
      existsSync(path.join(root, f)) &&
      statSync(path.join(root, f)).size < 1e6,
  );
}
async function addFiles(dbFile: string, files: string[], fresh: boolean) {
  const { DatabaseSync } = await import("node:sqlite");
  if (fresh) for (const x of ["", "-wal", "-shm"]) rmSync(dbFile + x, { force: true });
  const db = new DatabaseSync(dbFile);
  if (fresh)
    db.exec(
      "CREATE TABLE files (id INTEGER PRIMARY KEY, path TEXT UNIQUE, language TEXT, role TEXT, hash TEXT); CREATE TABLE symbols (id INTEGER PRIMARY KEY, key TEXT UNIQUE, name TEXT, qualified_name TEXT, kind TEXT, file_id INTEGER, line INTEGER, col INTEGER, parent_key TEXT); CREATE TABLE relations (id INTEGER PRIMARY KEY, kind TEXT, from_file_id INTEGER, line INTEGER, col INTEGER, to_symbol_key TEXT, to_path TEXT, doc INTEGER, declaring INTEGER)",
    );
  const ext = (f: string) => GRAMMAR[f.split(".").at(-1)!],
    known = new Set(
      db
        .prepare("SELECT path FROM files")
        .all()
        .map((x) => ext(x.path as string)),
    ),
    more = files.filter(
      (f) =>
        !known.has(ext(f)) && !known.has(({ typescript: "tsx", tsx: "typescript" } as Record<string, string>)[ext(f)]),
    ),
    put = db.prepare("INSERT INTO files (path, language, role, hash) VALUES (?, ?, ?, '')");
  for (const f of more) put.run(f, ext(f), TEST.test(f) ? "test" : "source");
  db.close();
  return more;
}

// 폴더 사이의 연결: 파일마다 부르는 곳과 가져다 쓰는 곳
export async function fileLinks(dbFile: string) {
  const { DatabaseSync } = await import("node:sqlite"),
    db = new DatabaseSync(dbFile, { readOnly: true });
  const files = db.prepare("SELECT path, role FROM files").all() as unknown as FileRow[],
    links = (
      db
        .prepare(
          "SELECT f.path AS a, COALESCE(g.path, r.to_path) AS b, SUM(r.kind='call') AS calls, COUNT(*) AS n FROM relations r JOIN files f ON f.id=r.from_file_id LEFT JOIN symbols s ON s.key=r.to_symbol_key LEFT JOIN files g ON g.id=s.file_id WHERE r.doc=0 AND (g.path IS NOT NULL OR r.to_path IS NOT NULL) GROUP BY 1,2",
        )
        .all() as unknown as { a: string; b: string; calls: number; n: number }[]
    ).filter((x) => x.a !== x.b);
  db.close();
  return { files, links };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, target, ...rest] = process.argv.slice(2),
    opt = (n: string) => {
      const i = rest.indexOf(n);
      return i < 0 ? null : rest[i + 1];
    },
    list = (s: string | null) =>
      (s ?? "")
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean),
    die = (m: string, c = 2): never => {
      process.stderr.write(`${m}\n`);
      process.exit(c);
    };
  const dbFile = opt("--db");
  if (!["index", "show", "check"].includes(mode) || !target || (mode === "index" && !dbFile))
    die(
      "사용법: node flow.mts index|show|check <대상> --db <flow.db> [--fn 파일#함수,..] [--maps a.json,b.json] [--write] [--missing]",
    );
  try {
    if (mode === "index") {
      const r = spawnSync(
        process.execPath,
        [
          "--no-warnings",
          path.join(atlasDir(), "src/cli.ts"),
          "index",
          path.resolve(target),
          "--db",
          path.resolve(dbFile!),
        ],
        { encoding: "utf8", maxBuffer: 1 << 28 },
      );
      const extra = others(path.resolve(target));
      if (r.status && !(extra.length && /색인할 언어를 찾지 못/.test(`${r.stderr}${r.stdout}`)))
        die(`색인 실패: ${`${r.stderr}${r.stdout}`.slice(-1500)}`, 1);
      const more = await addFiles(path.resolve(dbFile!), extra, !!r.status);
      if (more.length)
        process.stdout.write(
          `색인기가 모르는 언어의 파일 ${more.length}개를 더함: 한 파일 안에서는 값까지 따라가고, 다른 파일의 함수는 이름으로만 짐작함\n`,
        );
      const { files, links } = await fileLinks(dbFile!);
      process.stdout.write(`호출 색인 완료: 파일 ${files.length}개, 파일 사이 연결 ${links.length}개\n`);
      if (r.stderr.trim() && !r.status) process.stdout.write(`${r.stderr.trim().slice(0, 1500)}\n`);
    } else {
      const F = await openFlow(target, dbFile);
      if (mode === "show")
        for (const x of list(opt("--fn"))) {
          const [f, name] = x.split("#");
          await F.grammars([f]);
          const r = F.file(f);
          if (!r) {
            process.stdout.write(`${f}: 읽을 수 없음(없는 파일이거나 모르는 언어)\n`);
            process.exitCode = 1;
            continue;
          }
          const fns = r.fns.filter((g) =>
            name ? g.name === name : !g.top && (g.named || g.atoms.some((a) => a.kind === "cond")),
          );
          if (!fns.length) {
            process.stdout.write(`${x}: 함수를 찾지 못함\n`);
            process.exitCode = 1;
          }
          for (const g of fns) {
            const up = [...F.callers(g, 1).keys()],
              u = F.users(g);
            process.stdout.write(
              `${f}:${g.s[0]}-${g.e[0]} ${g.name}${u.length && u.every((z) => z.role === "test") ? "  ※ 시험에서만 쓰임" : ""}\n`,
            );
            if (up.length)
              process.stdout.write(
                `  불리는 곳: ${up
                  .slice(0, 8)
                  .map((a) => `${a.fn.name} ${where(a)}`)
                  .join(", ")}${up.length > 8 ? ` 외 ${up.length - 8}` : ""}\n`,
              );
            for (const a of [...g.atoms].sort((p, q) => cmp(p.s, q.s))) {
              const c = [...F.callees(a, 1)];
              if (a.kind === "cond")
                process.stdout.write(
                  `  ${a.s[0]}: ${a.text}  ${a.out
                    .filter((o) => o.k !== "오류")
                    .map((o) => `${o.k}→${o.to === g.exit ? "끝" : `${o.to.s[0]}줄`}`)
                    .join(", ")}\n`,
                );
              if (c.length)
                process.stdout.write(
                  `  ${a.s[0]}: 부름 ${c.map(([h, how]) => `${h.name} ${h.file}:${h.s[0]}${{ 값: "(값으로 넘긴 함수)", 사건: "(나중에 불림)" }[how] ?? ""}`).join(", ")}\n`,
                );
            }
          }
        }
      else {
        let bad = 0;
        const maps = list(opt("--maps"));
        if (!maps.length) die("--maps가 필요함");
        for (const f of maps) {
          const L = JSON.parse(readFileSync(f, "utf8")) as LogicMap;
          await F.grammars(
            L.nodes
              .flatMap((n) => n.evidence ?? [])
              .map((e) => EV.exec(e)?.[1]!)
              .filter(Boolean),
          );
          const r = checkMap(F, L),
            n: Record<string, number> = {};
          for (const x of r.rows) n[x.state] = (n[x.state] ?? 0) + 1;
          process.stdout.write(
            `${path.basename(f)}: 선 ${r.rows.length}개 — ${Object.entries(n)
              .map(([k, v]) => `${k} ${v}`)
              .join(", ")}\n`,
          );
          for (const x of r.rows)
            process.stdout.write(
              `  [${x.state}] ${x.name}${(x.proof ?? x.guess) ? `\n      ${x.proof ?? x.guess}` : ""}${x.stuck ? `\n      끊긴 구간: ${x.stuck}` : ""}${x.walk ? `\n      건너는 줄: ${[...new Set(x.walk)].join(", ")}` : ""}\n`,
            );
          for (const x of r.notes) process.stdout.write(`주의: ${x}\n`);
          if (rest.includes("--missing"))
            for (const a of r.missing) process.stdout.write(`  지도에 없는 조건 ${where(a)} ${a.fn.name}: ${a.text}\n`);
          for (const x of r.errors) process.stdout.write(`문제: ${x}\n`);
          bad += r.errors.length;
          if (rest.includes("--write")) {
            for (const x of r.rows) {
              delete x.e.proof;
              delete x.e.guess;
              delete x.e.event;
              delete x.e.carried;
              if (x.carried) x.e.carried = x.carried;
              if (x.event) x.e.event = true;
              if (x.guess) x.e.guess = x.guess;
              if (x.proof && /이어짐|증명됨/.test(x.state)) {
                x.e.proof = x.proof;
                delete x.e.inferred;
              } else if (!(x.e.evidence ?? []).some((e) => /^spec:/.test(e))) x.e.inferred = true;
            }
            writeFileSync(f, `${JSON.stringify(L, null, 1)}\n`);
          }
        }
        process.stdout.write(bad ? `문제 ${bad}건\n` : "선 검사 통과\n");
        process.exitCode = bad ? 1 : 0;
      }
    }
  } catch (e: any) {
    die(e.stack ?? String(e), 1);
  }
}
