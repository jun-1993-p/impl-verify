// Cypher 질의 엔진(읽기 전용). ask.mjs와 system.html이 같은 코드를 씁니다. 외부 라이브러리를 쓰지 않습니다.
// cypher(G, "MATCH (a:Function)-[:CALLS]->(b) RETURN b.name, count(*) AS n ORDER BY n DESC LIMIT 5") → { cols, rows, notes }
// G = { nodes: [{ id, labels: [], props: {} }], rels: [{ type, a: 노드, b: 노드, props: {} }] }
// 되는 것: MATCH, OPTIONAL MATCH, WHERE, WITH, UNWIND, RETURN, DISTINCT, ORDER BY, SKIP, LIMIT, 길이가 변하는 길(*1..3), 이름 붙인 길, shortestPath, 집계, CASE, 목록 내포, any/all/none/single
// 안 되는 것은 조용히 넘기지 않고 오류로 알립니다: 쓰기(CREATE 등), UNION, CALL, $매개변수, EXISTS {}

/** 질의가 다루는 값. 그래프의 속성이 무엇이든 될 수 있어 정하지 않음 */
type Val = any;
type Row = Record<string, Val>;
interface GNode {
  id: Val;
  labels: string[];
  props: Record<string, Val>;
}
interface GRel {
  type: string;
  a: GNode;
  b: GNode;
  props: Record<string, Val>;
}
interface GPath {
  path: Val[];
}
export interface Graph {
  nodes: GNode[];
  rels: GRel[];
  look?: Look;
}
/** 그래프마다 한 번만 만드는 찾아보기 */
interface Look {
  out: Map<GNode, GRel[]>;
  into: Map<GNode, GRel[]>;
  by: Map<string, GNode[]>;
  names: Map<Val, GNode[]>;
  props: Set<string>;
  types: Set<string>;
}
interface Token {
  k: "str" | "num" | "id" | "op";
  v: Val;
  at: number;
  /** 따옴표로 감싼 이름 */
  q?: boolean;
  /** 대문자로 바꾼 이름. 예약어 견줌에 씀 */
  u?: string;
  int?: boolean;
}

type Prop = [name: string, e: Expr];
interface NodePat {
  v: string;
  named: boolean;
  /** 바깥은 "그리고", 안쪽은 "또는" */
  labels: string[][];
  props: Prop[];
  at?: number;
}
interface RelPat {
  v: string;
  named: boolean;
  types: string[];
  len: [min: number, max: number] | null;
  props: Prop[];
  /** 1 오른쪽, -1 왼쪽, 0 어느 쪽이든 */
  dir: number;
}
interface Chain {
  nodes: NodePat[];
  rels: RelPat[];
  path?: string | null;
  short?: boolean;
}
type Expr =
  | { t: "lit"; v: Val }
  | { t: "var"; v: string; at?: number }
  | { t: "prop"; a: Expr; k: string }
  | { t: "list"; l: Expr[] }
  | { t: "map"; p: Prop[] }
  | { t: "or" | "and" | "xor"; a: Expr; b: Expr }
  | { t: "not" | "null" | "neg"; a: Expr }
  | { t: "cmp" | "math"; o: string; a: Expr; b: Expr }
  | { t: "in"; a: Expr; b: Expr }
  | { t: "txt"; o: "startsWith" | "endsWith" | "includes"; a: Expr; b: Expr }
  | { t: "at"; a: Expr; i: Expr }
  | { t: "slice"; a: Expr; from: Expr | null; to: Expr | null }
  | { t: "label"; a: Expr; l: string[][] }
  | { t: "fn"; f: string; args: Expr[] }
  | { t: "agg"; f: string; star?: boolean; distinct?: boolean; args: Expr[] }
  | { t: "case"; on: Expr | null; w: [when: Expr, then: Expr][]; no: Expr | null }
  | { t: "comp"; v: string; l: Expr; w: Expr | null; m: Expr | null }
  | { t: "quant"; f: string; v: string; l: Expr; w: Expr }
  | { t: "pat"; c: Chain };
interface Projection {
  distinct: boolean;
  star: boolean;
  items: { e: Expr; as: string; said?: boolean }[];
  order: { e: Expr; desc: boolean }[];
  skip: Expr | null;
  limit: Expr | null;
}
type Step =
  | { t: "match"; optional: boolean; l: Chain[]; where: Expr | null }
  | { t: "unwind"; e: Expr; v: string }
  | ({ t: "with"; where: Expr | null } & Projection)
  | ({ t: "return"; where?: undefined } & Projection);
/** RETURN이나 WITH가 만드는 한 줄. src 만들기 전의 줄, g 함께 묶인 줄들 */
interface Made {
  r: Row;
  src: Row;
  g?: Row[];
}

const AGG = new Set(["count", "collect", "sum", "avg", "min", "max"]),
  WRITE = new Set(["CREATE", "MERGE", "DELETE", "DETACH", "SET", "REMOVE", "DROP", "LOAD", "FOREACH"]),
  NOTYET = new Set(["UNION", "CALL", "USE", "SHOW", "EXPLAIN", "PROFILE"]);
const isNode = (v: Val): v is GNode => !!v && Array.isArray(v.labels),
  isRel = (v: Val): v is GRel => !!v && typeof v === "object" && "type" in v && "a" in v && "b" in v,
  isPath = (v: Val): v is GPath => !!v?.path;

// 입력칸 하나로 받으려고 Cypher와 평소 말을 가름. "match user name" 같은 영어 문장은 말로 봄
export const isQuery = (text: string) =>
  /^(?:(?:optional\s+)?match\s*(?:[\p{L}_][\p{L}\p{N}_]*\s*=\s*)?(?:\w+\s*)?\(|unwind\s[\s\S]+\sas\s|with\s[\s\S]+\s(?:match|return)\s|(?:create|merge)\s*\(|call\s*(?:\{|[\w.]+\s*\())/iu.test(
    text.replace(/^(?:\s+|\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)+/, ""),
  );

// ── 읽기
function parse(text: string): Step[] {
  const re =
      /\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/|('(?:\\[\s\S]|[^'\\])*'|"(?:\\[\s\S]|[^"\\])*")|(`[^`]+`)|(\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)|([\p{L}_][\p{L}\p{N}_]*)|(<=|>=|<>|=~|\.\.|[-+*/%^=<>()[\]{},.:|;$])/uy,
    T: Token[] = [];
  const fail: (m: string, at?: number) => never = (m, at = T[i]?.at ?? text.length) => {
    const b = text.slice(0, at),
      l = b.split("\n");
    throw Error(
      `${m} (${l.length}번째 줄 ${l.at(-1)!.length + 1}번째 글자${at < text.length ? `, "${text.slice(at, at + 12).split("\n")[0]}" 근처` : ", 끝"})`,
    );
  };
  let i = 0;
  while (re.lastIndex < text.length) {
    const at = re.lastIndex,
      m = re.exec(text);
    if (!m) {
      T.length = 0;
      fail("읽을 수 없는 글자", at);
    }
    if (m[1] !== undefined)
      T.push({
        k: "str",
        v: m[1]
          .slice(1, -1)
          .replace(/\\(u[0-9a-fA-F]{4}|[\s\S])/g, (_, c: string) =>
            c.length > 1
              ? String.fromCharCode(parseInt(c.slice(1), 16))
              : (({ n: "\n", t: "\t", r: "\r", b: "\b", f: "\f" } as Record<string, string>)[c] ?? c),
          ),
        at,
      });
    else if (m[2]) T.push({ k: "id", v: m[2].slice(1, -1), q: true, at });
    else if (m[3]) T.push({ k: "num", v: +m[3], int: /^\d+$/.test(m[3]), at });
    else if (m[4]) T.push({ k: "id", v: m[4], u: m[4].toUpperCase(), at });
    else if (m[5]) T.push({ k: "op", v: m[5], at });
  }
  let anon = 0;
  const is = (v: string, n = 0) => T[i + n]?.k === "op" && T[i + n].v === v,
    kw = (w: string, n = 0) => T[i + n]?.u === w,
    eat = (v: string) => is(v) && !!++i,
    eatK = (...w: string[]) => w.every((x, n) => kw(x, n)) && !!(i += w.length),
    need = (v: string) => eat(v) || fail(`"${v}"가 있어야 함`),
    needK = (w: string) => eatK(w) || fail(`${w}가 있어야 함`),
    name = (): string => (T[i]?.k === "id" ? T[i++].v : fail("이름이 있어야 함"));

  // 노드와 관계의 모양
  const props = (): Prop[] => {
    const o: Prop[] = [];
    if (!eat("{")) return o;
    if (!eat("}")) {
      do {
        const k = name();
        need(":");
        o.push([k, expr()]);
      } while (eat(","));
      need("}");
    }
    return o;
  };
  const node = (): NodePat => {
    need("(");
    const at = T[i]?.at,
      v = T[i]?.k === "id" ? name() : null,
      labels: string[][] = [];
    while (eat(":")) {
      const any = [name()];
      while (eat("|")) {
        eat(":");
        any.push(name());
      }
      labels.push(any);
    }
    if (kw("WHERE")) fail("모양 안의 WHERE는 되지 않음. 뒤에 WHERE를 쓸 것");
    const p = props();
    need(")");
    return { v: v ?? `\0${anon++}`, named: v !== null, labels, props: p, at };
  };
  const rel = (): RelPat => {
    const left = eat("<");
    need("-");
    let v: string | null = null,
      types: string[] = [],
      len: RelPat["len"] = null,
      p: Prop[] = [];
    if (eat("[")) {
      if (T[i]?.k === "id") v = name();
      if (eat(":"))
        do {
          eat(":");
          types.push(name());
        } while (eat("|"));
      if (eat("*")) {
        len = [1, Infinity];
        const n = (): number | null => (T[i]?.int ? T[i++].v : null),
          a = n();
        if (eat("..")) {
          const b = n();
          len = [a ?? 1, b ?? Infinity];
        } else if (a !== null) len = [a, a];
        if (len[0] > len[1]) fail("길이의 앞이 뒤보다 큼");
      }
      p = props();
      need("]");
    }
    need("-");
    const right = eat(">");
    return { v: v ?? `\0${anon++}`, named: v !== null, types, len, props: p, dir: left === right ? 0 : right ? 1 : -1 };
  };
  const chain = (): Chain => {
    const nodes = [node()],
      rels: RelPat[] = [];
    while (is("-") || (is("<") && is("-", 1))) {
      rels.push(rel());
      nodes.push(node());
    }
    return { nodes, rels };
  };
  const pattern = (): Chain => {
    let path: string | null = null;
    if (T[i]?.k === "id" && is("=", 1)) {
      path = name();
      i++;
    }
    if (kw("ALLSHORTESTPATHS")) fail("allShortestPaths는 되지 않음. shortestPath를 쓸 것");
    if (kw("SHORTESTPATH") && is("(", 1)) {
      i += 2;
      const c = chain();
      need(")");
      if (c.rels.length !== 1) fail("shortestPath 안에는 관계가 하나여야 함");
      return { ...c, path, short: true };
    }
    return { ...chain(), path };
  };

  // 식. 낮은 순위부터
  const expr = (): Expr => {
    let a = xor();
    while (eatK("OR")) a = { t: "or", a, b: xor() };
    return a;
  };
  const xor = (): Expr => {
    let a = and();
    while (eatK("XOR")) a = { t: "xor", a, b: and() };
    return a;
  };
  const and = (): Expr => {
    let a = not();
    while (eatK("AND")) a = { t: "and", a, b: not() };
    return a;
  };
  const not = (): Expr => (eatK("NOT") ? { t: "not", a: not() } : cmp());
  const cmp = (): Expr => {
    let a = add(),
      all: Expr | null = null;
    const put = (x: Expr) => {
      all = all ? { t: "and", a: all, b: x } : x;
    };
    for (;;) {
      const o = ["=", "<>", "<=", ">=", "<", ">", "=~"].find((x) => is(x));
      if (o) {
        i++;
        const b = add();
        put({ t: "cmp", o, a, b });
        a = b;
      } else if (eatK("IS", "NOT", "NULL")) put({ t: "not", a: { t: "null", a } });
      else if (eatK("IS", "NULL")) put({ t: "null", a });
      else if (eatK("IN")) put({ t: "in", a, b: add() });
      else if (eatK("STARTS", "WITH")) put({ t: "txt", o: "startsWith", a, b: add() });
      else if (eatK("ENDS", "WITH")) put({ t: "txt", o: "endsWith", a, b: add() });
      else if (eatK("CONTAINS")) put({ t: "txt", o: "includes", a, b: add() });
      else return all ?? a;
    }
  };
  const bin = (ops: string[], next: () => Expr) => (): Expr => {
    let a = next();
    for (let o: string | undefined; (o = ops.find((x) => is(x)));) {
      i++;
      a = { t: "math", o, a, b: next() };
    }
    return a;
  };
  const sign = (): Expr => (eat("-") ? { t: "neg", a: sign() } : eat("+") ? sign() : post()),
    pow = bin(["^"], sign),
    mul = bin(["*", "/", "%"], pow),
    add = bin(["+", "-"], mul);
  const post = (): Expr => {
    let a = atom();
    for (;;) {
      if (is(".") && T[i + 1]?.k === "id") {
        i++;
        a = { t: "prop", a, k: name() };
      } else if (is("[")) {
        i++;
        const from = is("..") ? null : expr();
        if (eat("..")) {
          const to = is("]") ? null : expr();
          a = { t: "slice", a, from, to };
        } else a = { t: "at", a, i: from! };
        need("]");
      } else if (is(":") && T[i + 1]?.k === "id") {
        const l: string[][] = [];
        while (eat(":")) l.push([name()]);
        a = { t: "label", a, l };
      } else return a;
    }
  };
  // 괄호가 관계의 모양인지 식의 괄호인지는 읽어 봐야 앎
  const tryPattern = (): Expr | null => {
    const keep = i,
      a0 = anon;
    try {
      const c = chain();
      if (c.rels.length) return { t: "pat", c };
    } catch {}
    i = keep;
    anon = a0;
    return null;
  };
  const atom = (): Expr => {
    const x = T[i];
    if (!x) fail("식이 있어야 함");
    if (x.k === "str" || x.k === "num") {
      i++;
      return { t: "lit", v: x.v };
    }
    if (is("$")) fail("$매개변수는 되지 않음. 값을 바로 쓸 것");
    if (is("(")) {
      const p = tryPattern();
      if (p) return p;
      i++;
      const e = expr();
      need(")");
      return e;
    }
    if (is("{")) return { t: "map", p: props() };
    if (eat("[")) {
      if (T[i]?.k === "id" && kw("IN", 1)) {
        const v = name();
        i++;
        const l = expr(),
          w = eatK("WHERE") ? expr() : null,
          m = eat("|") ? expr() : null;
        need("]");
        return { t: "comp", v, l, w, m };
      }
      const l: Expr[] = [];
      if (!eat("]")) {
        do l.push(expr());
        while (eat(","));
        need("]");
      }
      return { t: "list", l };
    }
    if (x.k !== "id") fail("식이 있어야 함");
    if (!x.q) {
      if (["TRUE", "FALSE", "NULL"].includes(x.u!)) {
        i++;
        return { t: "lit", v: ({ TRUE: true, FALSE: false, NULL: null } as Record<string, Val>)[x.u!] };
      }
      if (eatK("CASE")) {
        const on = kw("WHEN") ? null : expr(),
          w: [Expr, Expr][] = [];
        while (eatK("WHEN")) {
          const c = expr();
          needK("THEN");
          w.push([c, expr()]);
        }
        if (!w.length) fail("WHEN이 있어야 함");
        const no = eatK("ELSE") ? expr() : null;
        needK("END");
        return { t: "case", on, w, no };
      }
      if ((kw("EXISTS") || kw("COUNT")) && is("{", 1)) fail(`${x.u} { }는 되지 않음. WHERE (a)-->(b)처럼 쓸 것`);
      if (is("(", 1)) {
        const f = x.v.toLowerCase();
        i += 2;
        if (["any", "all", "none", "single"].includes(f)) {
          const v = name();
          needK("IN");
          const l = expr();
          needK("WHERE");
          const w = expr();
          need(")");
          return { t: "quant", f, v, l, w };
        }
        const distinct = !!eatK("DISTINCT"),
          args: Expr[] = [];
        if (f === "count" && eat("*")) {
          need(")");
          return { t: "agg", f, star: true, args };
        }
        if (!eat(")")) {
          do args.push(expr());
          while (eat(","));
          need(")");
        }
        if (AGG.has(f)) {
          if (args.length !== 1) fail(`${f}에는 값이 하나여야 함`, x.at);
          return { t: "agg", f, distinct, args };
        }
        if (!FN[f]) fail(`모르는 함수: ${x.v}`, x.at);
        return { t: "fn", f, args };
      }
    }
    return { t: "var", v: name(), at: x.at };
  };

  const proj = (): Projection => {
    const distinct = !!eatK("DISTINCT"),
      items: Projection["items"] = [];
    let star = false;
    if (eat("*")) star = true;
    if (!star || eat(","))
      do {
        const s = T[i]?.at,
          e = expr(),
          end = T[i]?.at ?? text.length;
        items.push({
          e,
          as: eatK("AS") ? name() : text.slice(s, end).trim(),
          said: e.t === "var" || T[i - 2]?.u === "AS",
        });
      } while (eat(","));
    const order: Projection["order"] = [],
      num = (w: string) => {
        const e = expr();
        if (free(e).size) fail(`${w} 뒤에는 수가 있어야 함`);
        return e;
      };
    if (eatK("ORDER", "BY"))
      do {
        const e = expr();
        order.push({ e, desc: !!(eatK("DESC") || eatK("DESCENDING")) });
        if (!order.at(-1)!.desc) eatK("ASC") || eatK("ASCENDING");
      } while (eat(","));
    const skip = eatK("SKIP") ? num("SKIP") : null,
      limit = eatK("LIMIT") ? num("LIMIT") : null;
    return { distinct, star, items, order, skip, limit };
  };
  const steps: Step[] = [];
  let done = false;
  while (i < T.length) {
    if (eat(";")) {
      if (i < T.length) fail("질의는 한 번에 하나씩");
      break;
    }
    const u = T[i].u;
    if (WRITE.has(u!)) fail(`${u}: 읽기만 됨. 그래프를 바꿀 수 없음`);
    if (NOTYET.has(u!)) fail(`${u}: 되지 않는 문법`);
    if (done) fail("RETURN 뒤에는 아무것도 올 수 없음");
    if (kw("MATCH") || kw("OPTIONAL")) {
      const optional = !!eatK("OPTIONAL");
      needK("MATCH");
      const l = [pattern()];
      while (eat(",")) l.push(pattern());
      steps.push({ t: "match", optional, l, where: eatK("WHERE") ? expr() : null });
    } else if (eatK("UNWIND")) {
      const e = expr();
      needK("AS");
      steps.push({ t: "unwind", e, v: name() });
    } else if (eatK("WITH")) {
      const p = proj();
      for (const x of p.items) if (!x.said) fail(`WITH의 식에는 AS로 이름을 붙일 것: ${x.as}`);
      steps.push({ t: "with", ...p, where: eatK("WHERE") ? expr() : null });
    } else if (eatK("RETURN")) {
      steps.push({ t: "return", ...proj() });
      done = true;
    } else fail("MATCH, WITH, UNWIND, RETURN 중 하나가 와야 함");
  }
  if (!steps.length) fail("질의가 비어 있음");
  if (!done) fail("RETURN이 있어야 함");
  return steps;
}
// 식에 나온 변수 이름
function free(e: Expr | null | undefined, s = new Set<string>()): Set<string> {
  if (!e || typeof e !== "object") return s;
  if (e.t === "var") s.add(e.v);
  else if (e.t === "comp" || e.t === "quant") {
    free(e.l, s);
    const q = new Set([...free(e.w), ...free((e as { m?: Expr | null }).m)]);
    q.delete(e.v);
    for (const v of q) s.add(v);
  } else if (e.t === "pat") {
    for (const x of [...e.c.nodes, ...e.c.rels]) {
      if (x.named) s.add(x.v);
      for (const [, p] of x.props) free(p, s);
    }
  } else
    for (const v of Object.values(e))
      if (v && typeof v === "object") Array.isArray(v) ? v.flat().forEach((x) => free(x, s)) : free(v, s);
  return s;
}
const hasAgg = (e: Expr | null | undefined): boolean =>
  !!e &&
  typeof e === "object" &&
  (e.t === "agg" || Object.values(e).some((v) => (Array.isArray(v) ? v.flat().some(hasAgg) : hasAgg(v))));

// ── 값
const eq = (a: Val, b: Val): boolean | null => {
  if (a == null || b == null) return null;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    let r: boolean | null = true;
    for (let i = 0; i < a.length; i++) {
      const x = eq(a[i], b[i]);
      if (x === false) return false;
      if (x === null) r = null;
    }
    return r;
  }
  return isPath(a) || isPath(b) ? key(a) === key(b) : a === b;
};
const RANK = (v: Val) =>
  v == null
    ? 9
    : isNode(v)
      ? 1
      : isRel(v)
        ? 2
        : Array.isArray(v)
          ? 3
          : isPath(v)
            ? 4
            : typeof v === "object"
              ? 0
              : typeof v === "string"
                ? 5
                : typeof v === "boolean"
                  ? 6
                  : 7;
const order = (a: Val, b: Val): number => {
  const x = RANK(a),
    y = RANK(b);
  if (x !== y) return x - y;
  if (x === 9) return 0;
  if (x === 3) {
    for (let i = 0; i < Math.min(a.length, b.length); i++) {
      const c = order(a[i], b[i]);
      if (c) return c;
    }
    return a.length - b.length;
  }
  if (x < 5) {
    const p = key(a),
      q = key(b);
    return p < q ? -1 : p > q ? 1 : 0;
  }
  return a < b ? -1 : a > b ? 1 : 0;
};
const ids = new WeakMap<object, number>();
let last = 0;
const idOf = (o: object) => ids.get(o) ?? (ids.set(o, ++last), last);
const key = (v: Val): string =>
  v == null
    ? "~"
    : isNode(v) || isRel(v)
      ? `#${idOf(v)}`
      : Array.isArray(v)
        ? `[${v.map(key).join()}]`
        : isPath(v)
          ? `p${v.path.map(key).join()}`
          : typeof v === "object"
            ? `{${Object.keys(v)
                .sort()
                .map((k) => `${JSON.stringify(k)}:${key(v[k])}`)
                .join()}}`
            : typeof v + JSON.stringify(v);
const str = (v: Val) => (v == null ? null : typeof v === "string" ? v : typeof v === "object" ? null : String(v)),
  text =
    (f: (a: string, ...r: Val[]) => Val) =>
    (a: Val, ...r: Val[]) =>
      a == null ? null : typeof a === "string" ? f(a, ...r) : bad("글자"),
  num = (f: (a: number) => number) => (a: Val) => (a == null ? null : typeof a === "number" ? f(a) : bad("수")),
  bad = (w: string): never => {
    throw Error(`${w}가 아닌 값에 쓸 수 없는 함수나 셈이 있음`);
  };
const FN: Record<string, (...a: Val[]) => Val> = {
  id: (x) => (x == null ? null : isNode(x) ? x.id : idOf(x)),
  labels: (x) => x?.labels ?? null,
  type: (x) => (x == null ? null : isRel(x) ? x.type : bad("관계")),
  properties: (x) => (x == null ? null : (x.props ?? x)),
  keys: (x) => (x == null ? null : Object.keys(x.props ?? x)),
  size: (x) => (x == null ? null : typeof x === "string" ? [...x].length : Array.isArray(x) ? x.length : bad("목록")),
  length: (x) => (x == null ? null : isPath(x) ? (x.path.length - 1) / 2 : FN.size(x)),
  nodes: (p) => p?.path.filter((_: Val, i: number) => i % 2 === 0) ?? null,
  relationships: (p) => p?.path.filter((_: Val, i: number) => i % 2) ?? null,
  startnode: (r) => r?.a ?? null,
  endnode: (r) => r?.b ?? null,
  exists: (x) => x != null,
  tolower: text((s) => s.toLowerCase()),
  toupper: text((s) => s.toUpperCase()),
  trim: text((s) => s.trim()),
  split: text((s, d) => (d == null ? null : s.split(d))),
  replace: text((s, a, b) => (a == null || b == null ? null : s.replaceAll(a, () => b))),
  substring: text((s, a, n) => s.slice(a, n === undefined ? undefined : a + n)),
  left: text((s, n) => s.slice(0, n)),
  right: text((s, n) => (n > 0 ? s.slice(-n) : "")),
  reverse: (x) => (x == null ? null : typeof x === "string" ? [...x].reverse().join("") : [...x].reverse()),
  tostring: str,
  tointeger: (x) => {
    const n = Math.trunc(parseFloat(x));
    return Number.isNaN(n) ? null : n;
  },
  tofloat: (x) => {
    const n = parseFloat(x);
    return Number.isNaN(n) ? null : n;
  },
  abs: num(Math.abs),
  round: num(Math.round),
  floor: num(Math.floor),
  ceil: num(Math.ceil),
  sqrt: num(Math.sqrt),
  sign: num(Math.sign),
  head: (l) => l?.[0] ?? null,
  last: (l) => l?.at(-1) ?? null,
  tail: (l) => l?.slice(1) ?? null,
  coalesce: (...a) => a.find((x) => x != null) ?? null,
  range: (a, b, s = 1) => {
    if (!s || Math.abs((b - a) / s) > 1e6) throw Error("range의 범위가 잘못됨");
    const l: number[] = [];
    for (let i = a; s > 0 ? i <= b : i >= b; i += s) l.push(i);
    return l;
  },
};

// ── 실행
/** parse가 RETURN이 있는지 확인하므로 실제로는 늘 결과를 돌려줌 */
export function cypher(
  G: Graph,
  query: string,
  { ms = 10000 }: { ms?: number } = {},
): { cols: string[]; rows: Row[]; notes: string[] } | undefined {
  const steps = parse(query),
    notes = new Set<string>(),
    end = Date.now() + ms;
  let tick = 0;
  const beat = () => {
    if (!(++tick & 4095) && Date.now() > end)
      throw Error(
        `${ms / 1000}초 안에 끝나지 않아 멈춤. 결과는 내지 않음. 길이의 끝을 정하거나(*1..3) 이름표와 조건을 더할 것`,
      );
  };
  // 그래프마다 한 번만 만드는 찾아보기
  G.look ??= (() => {
    const out: Look["out"] = new Map(),
      into: Look["into"] = new Map(),
      by: Look["by"] = new Map(),
      names: Look["names"] = new Map(),
      put = <K, V>(m: Map<K, V[]>, k: K, v: V) => {
        const l = m.get(k);
        l ? l.push(v) : m.set(k, [v]);
      },
      props = new Set<string>(),
      types = new Set<string>();
    for (const n of G.nodes) {
      for (const l of n.labels) put(by, l, n);
      for (const k in n.props) props.add(k);
      put(names, n.props.name, n);
    }
    for (const r of G.rels) {
      put(out, r.a, r);
      put(into, r.b, r);
      types.add(r.type);
      for (const k in r.props) props.add(k);
    }
    return { out, into, by, names, props, types };
  })();
  const L = G.look,
    none: never[] = [],
    prop = (o: Val, k: string) => {
      if (o == null) return null;
      if (isNode(o) || isRel(o)) {
        if (!L.props.has(k)) notes.add(`"${k}"라는 속성은 없음. 있는 속성: ${[...L.props].join(", ")}`);
        return o.props[k] ?? null;
      }
      if (typeof o !== "object" || Array.isArray(o) || isPath(o))
        throw Error(`.${k}: 노드나 관계가 아닌 값의 속성은 읽을 수 없음`);
      return o[k] ?? null;
    };
  const truth = (v: Val): boolean | null => {
    if (v == null) return null;
    if (typeof v !== "boolean") throw Error("참과 거짓이 아닌 값을 조건으로 쓸 수 없음");
    return v;
  };
  const hasL = (n: Pick<GNode, "labels">, ls: string[][]) =>
    ls.every((any) =>
      any.some((l) => {
        if (!L.by.has(l)) notes.add(`"${l}"라는 이름표는 없음. 있는 이름표: ${[...L.by.keys()].join(", ")}`);
        return n.labels.includes(l);
      }),
    );

  // g가 있으면 집계는 g의 줄들로 셈
  function ev(e: Expr, r: Row, g?: Row[]): Val {
    switch (e.t) {
      case "lit":
        return e.v;
      case "var":
        if (!(e.v in r)) throw Error(`모르는 이름: ${e.v}`);
        return r[e.v];
      case "prop":
        return prop(ev(e.a, r, g), e.k);
      case "list":
        return e.l.map((x) => ev(x, r, g));
      case "map":
        return Object.fromEntries(e.p.map(([k, x]) => [k, ev(x, r, g)]));
      case "or": {
        const a = truth(ev(e.a, r, g));
        if (a) return true;
        const b = truth(ev(e.b, r, g));
        return b ? true : a === null || b === null ? null : false;
      }
      case "and": {
        const a = truth(ev(e.a, r, g));
        if (a === false) return false;
        const b = truth(ev(e.b, r, g));
        return b === false ? false : a === null || b === null ? null : true;
      }
      case "xor": {
        const a = truth(ev(e.a, r, g)),
          b = truth(ev(e.b, r, g));
        return a === null || b === null ? null : a !== b;
      }
      case "not": {
        const a = truth(ev(e.a, r, g));
        return a === null ? null : !a;
      }
      case "null":
        return ev(e.a, r, g) == null;
      case "cmp": {
        const a = ev(e.a, r, g),
          b = ev(e.b, r, g);
        if (e.o === "=") return eq(a, b);
        if (e.o === "<>") {
          const x = eq(a, b);
          return x === null ? null : !x;
        }
        if (a == null || b == null) return null;
        if (e.o === "=~") {
          if (typeof a !== "string") return null;
          return pat(b).test(a);
        }
        if (RANK(a) !== RANK(b)) return null;
        const c = order(a, b);
        return e.o === "<" ? c < 0 : e.o === ">" ? c > 0 : e.o === "<=" ? c <= 0 : c >= 0;
      }
      case "in": {
        const a = ev(e.a, r, g),
          l = ev(e.b, r, g);
        if (l == null) return null;
        if (!Array.isArray(l)) throw Error("IN 뒤에는 목록이 있어야 함");
        let u = false;
        for (const x of l) {
          const y = eq(a, x);
          if (y) return true;
          if (y === null) u = true;
        }
        return u ? null : false;
      }
      case "txt": {
        const a = ev(e.a, r, g),
          b = ev(e.b, r, g);
        return typeof a === "string" && typeof b === "string" ? a[e.o](b) : null;
      }
      case "neg": {
        const a = ev(e.a, r, g);
        return a == null ? null : typeof a === "number" ? -a : bad("수");
      }
      case "math": {
        const a = ev(e.a, r, g),
          b = ev(e.b, r, g);
        if (a == null || b == null) return null;
        if (e.o === "+") {
          if (Array.isArray(a) || Array.isArray(b)) return ([] as Val[]).concat(a, b);
          if (typeof a === "string" || typeof b === "string") return str(a)! + str(b)!;
        }
        if (typeof a !== "number" || typeof b !== "number") return bad("수");
        if (e.o === "/" && Number.isInteger(a) && Number.isInteger(b)) {
          if (!b) throw Error("0으로 나눔");
          return Math.trunc(a / b);
        }
        return ({ "+": a + b, "-": a - b, "*": a * b, "/": a / b, "%": a % b, "^": a ** b } as Record<string, number>)[
          e.o
        ];
      }
      case "at": {
        const a = ev(e.a, r, g),
          i = ev(e.i, r, g);
        return a == null || i == null ? null : typeof i === "string" ? prop(a, i) : (a.at(i) ?? null);
      }
      case "slice": {
        const a = ev(e.a, r, g);
        return a == null ? null : a.slice(e.from ? ev(e.from, r, g) : 0, e.to ? ev(e.to, r, g) : undefined);
      }
      case "label": {
        const a = ev(e.a, r, g);
        return a == null ? null : hasL(a, e.l);
      }
      case "fn":
        if (["size", "exists"].includes(e.f) && e.args[0]?.t === "pat") {
          let n = 0;
          for (const _ of match([e.args[0].c], r, null, true)) {
            n++;
            if (e.f === "exists") break;
          }
          return e.f === "exists" ? n > 0 : n;
        }
        return FN[e.f](...e.args.map((x) => ev(x, r, g)));
      case "case": {
        const on = e.on && ev(e.on, r, g);
        for (const [c, x] of e.w) if (e.on ? eq(on, ev(c, r, g)) : truth(ev(c, r, g))) return ev(x, r, g);
        return e.no ? ev(e.no, r, g) : null;
      }
      case "comp": {
        const l = ev(e.l, r, g);
        if (l == null) return null;
        const o: Val[] = [];
        for (const x of l) {
          const q = { ...r, [e.v]: x };
          if (!e.w || truth(ev(e.w, q, g))) o.push(e.m ? ev(e.m, q, g) : x);
        }
        return o;
      }
      case "quant": {
        const l = ev(e.l, r, g);
        if (l == null) return null;
        let n = 0,
          u = 0;
        for (const x of l) {
          const t = truth(ev(e.w, { ...r, [e.v]: x }, g));
          if (t) n++;
          else if (t === null) u++;
        }
        const f = l.length - n - u;
        return e.f === "any"
          ? n
            ? true
            : u
              ? null
              : false
          : e.f === "all"
            ? f
              ? false
              : u
                ? null
                : true
            : e.f === "none"
              ? n
                ? false
                : u
                  ? null
                  : true
              : n > 1
                ? false
                : u
                  ? null
                  : n === 1;
      }
      case "pat":
        for (const _ of match([e.c], r, null, true)) return true;
        return false;
      case "agg": {
        if (!g) throw Error(`${e.f}은 RETURN과 WITH에서만 쓸 수 있음`);
        if (e.star) return g.length;
        let l = g.map((x) => ev(e.args[0], x)).filter((x) => x != null);
        if (e.distinct) {
          const s = new Set<string>();
          l = l.filter((x) => {
            const k = key(x);
            return !s.has(k) && s.add(k);
          });
        }
        if (e.f === "count") return l.length;
        if (e.f === "collect") return l;
        if (e.f === "min" || e.f === "max") {
          let m: Val = null;
          for (const x of l) if (m === null || (e.f === "min" ? order(x, m) < 0 : order(x, m) > 0)) m = x;
          return m;
        }
        if (l.some((x) => typeof x !== "number")) return bad("수");
        const s = l.reduce((a, b) => a + b, 0);
        return e.f === "sum" ? s : l.length ? s / l.length : null;
      }
    }
    throw Error(`모르는 식: ${(e as Expr).t}`);
  }
  const pats = new Map<Val, RegExp>(),
    pat = (s: Val): RegExp => {
      if (!pats.has(s)) {
        let f = "u";
        const b = String(s).replace(/^\(\?([is]+)\)/, (_, x) => ((f += x), ""));
        try {
          pats.set(s, new RegExp(`^(?:${b})$`, f));
        } catch {
          throw Error(`정규식을 읽을 수 없음: ${s}`);
        }
      }
      return pats.get(s)!;
    };

  // 모양 맞추기. 한 MATCH 안에서 같은 관계는 한 번만 씀. 조건은 필요한 이름이 정해지는 대로 바로 봐서 헛걸음을 줄임
  function* match(l: Chain[], row: Row, where: Expr | null, quiet: boolean, reach?: boolean): Generator<Row> {
    const news = new Set(
        l
          .flatMap((c) => [...c.nodes, ...c.rels, ...(c.path ? [{ v: c.path }] : [])].map((x) => x.v))
          .filter((v) => !(v in row)),
      ),
      conj: { e: Expr; need: string[] }[] = [];
    const cut = (e: Expr | null) => {
      if (e?.t === "and") {
        cut(e.a);
        cut(e.b);
      } else if (e) conj.push({ e, need: [...free(e)].filter((v) => news.has(v)) });
    };
    cut(where);
    if (quiet)
      for (const c of l)
        for (const x of [...c.nodes, ...c.rels]) if (x.named && !(x.v in row)) throw Error(`모르는 이름: ${x.v}`);
    const ok = (r: Row, v: string | null) =>
        conj.every(
          (c) => (v !== null && !c.need.includes(v)) || !c.need.every((x) => x in r) || truth(ev(c.e, r)) === true,
        ),
      fits = (x: NodePat | RelPat, o: Val, r: Row) => x.props.every(([k, e]) => eq(prop(o, k), ev(e, r)) === true),
      fitN = (x: NodePat, n: GNode, r: Row) => hasL(n, x.labels) && fits(x, n, r),
      fitR = (x: RelPat, q: GRel, r: Row) => {
        for (const t of x.types)
          if (!L.types.has(t)) notes.add(`"${t}"라는 관계는 없음. 있는 관계: ${[...L.types].join(", ")}`);
        return (!x.types.length || x.types.includes(q.type)) && fits(x, q, r);
      };
    if (!ok(row, null)) return;
    const bind = (x: { v: string }, o: Val, r: Row): Row | null => {
      if (x.v in r) return (Array.isArray(o) ? key(r[x.v]) === key(o) : r[x.v] === o) ? r : null;
      const q = { ...r, [x.v]: o };
      return ok(q, x.v) ? q : null;
    };
    const pool = (x: NodePat, r: Row): GNode[] => {
      if (x.v in r)
        return r[x.v] == null
          ? none
          : isNode(r[x.v])
            ? [r[x.v]]
            : (() => {
                throw Error(`${x.v}는 노드가 아님`);
              })();
      hasL({ labels: [] }, x.labels);
      let p = G.nodes;
      const less = (q: GNode[]) => {
        if (q.length < p.length) p = q;
      };
      for (const any of x.labels) if (any.length === 1) less(L.by.get(any[0]) ?? none);
      const nm =
        x.props.find(([k]) => k === "name")?.[1] ??
        conj
          .map((c) => c.e)
          .filter((e): e is Extract<Expr, { t: "cmp" | "math" }> => e.t === "cmp" && e.o === "=")
          .flatMap((e) => [
            [e.a, e.b],
            [e.b, e.a],
          ])
          .find(
            ([a, b]) =>
              a.t === "prop" &&
              a.k === "name" &&
              a.a.t === "var" &&
              a.a.v === x.v &&
              [...free(b)].every((v) => v in r) &&
              !hasAgg(b),
          )?.[1];
      if (nm) less(L.names.get(ev(nm, r)) ?? none);
      return p;
    };
    const from = (x: RelPat, n: GNode, dir: number): GRel[] =>
        dir === 1
          ? (L.out.get(n) ?? none)
          : dir === -1
            ? (L.into.get(n) ?? none)
            : [...(L.out.get(n) ?? none), ...(L.into.get(n) ?? none).filter((q) => q.a !== q.b)],
      other = (q: GRel, n: GNode) => (q.a === n ? q.b : q.a);
    function* hop(
      x: RelPat,
      n: GNode,
      dir: number,
      r: Row,
      used: Set<GRel>,
    ): Generator<[rels: GRel[] | null, to: GNode]> {
      // 관계 하나(또는 길이가 변하는 길)를 건넘 → [관계 목록, 도착]
      if (!x.len) {
        for (const q of from(x, n, dir)) {
          beat();
          if (!used.has(q) && fitR(x, q, r)) yield [[q], other(q, n)];
        }
        return;
      }
      const [lo, hi] = x.len;
      if (reach) {
        // 닿는지만 알면 될 때는 길을 하나씩 세지 않고 넓혀 감
        const seen = new Set(lo ? [] : [n]);
        if (!lo) yield [[], n];
        let l = [n];
        for (let d = 1; d <= hi && l.length; d++) {
          const nx: GNode[] = [];
          for (const a of l)
            for (const q of from(x, a, dir)) {
              beat();
              const b = other(q, a);
              if (!seen.has(b) && fitR(x, q, r)) {
                seen.add(b);
                nx.push(b);
                yield [null, b];
              }
            }
          l = nx;
        }
        return;
      }
      const go = function* (a: GNode, p: GRel[]): Generator<[GRel[], GNode]> {
        beat();
        if (p.length >= lo) yield [[...p], a];
        if (p.length < hi)
          for (const q of from(x, a, dir))
            if (!used.has(q) && !p.includes(q) && fitR(x, q, r)) {
              p.push(q);
              yield* go(other(q, a), p);
              p.pop();
            }
      };
      yield* go(n, []);
    }
    function* solve(k: number, r: Row, used: Set<GRel>): Generator<Row> {
      if (k === l.length) {
        yield r;
        return;
      }
      const c = l[k],
        N = c.nodes,
        R = c.rels;
      const path = (r: Row, seg: GRel[][]) => {
        if (!c.path) return r;
        const p = [r[N[0].v]];
        seg.forEach((s) => {
          for (const q of s) p.push(q, other(q, p.at(-1)));
        });
        return bind({ v: c.path }, { path: p }, r);
      };
      if (c.short) {
        const [a, b] = N,
          x = R[0];
        for (const s of pool(a, r)) {
          const r1 = fitN(a, s, r) && bind(a, s, r);
          if (!r1) continue;
          const prev = new Map<GNode, [GRel, GNode] | null>([[s, null]]);
          let l = [s];
          const want = b.v in r1 ? 1 : Infinity;
          let hit = 0;
          for (let d = 1; d <= (x.len?.[1] ?? 1) && l.length && hit < want; d++) {
            const nx: GNode[] = [];
            for (const n of l)
              for (const q of from(x, n, x.dir)) {
                beat();
                const t = other(q, n);
                if (prev.has(t) || !fitR(x, q, r1)) continue;
                prev.set(t, [q, n]);
                nx.push(t);
                const r2 = fitN(b, t, r1) && bind(b, t, r1);
                if (!r2) continue;
                hit++;
                const p: GRel[] = [];
                for (let y = t; prev.get(y); y = prev.get(y)![1]) p.unshift(prev.get(y)![0]);
                const r3 = bind(x, x.len ? p : p[0], r2),
                  r4 = r3 && path(r3, [p]);
                if (r4) yield* solve(k + 1, r4, used);
              }
            l = nx;
          }
        }
        return;
      }
      // 후보가 가장 적은 노드에서 시작해 오른쪽, 그다음 왼쪽으로
      let s = 0,
        best: GNode[] | null = null;
      N.forEach((x, i) => {
        const p = pool(x, r);
        if (!best || p.length < best.length) {
          best = p;
          s = i;
        }
      });
      const seg: GRel[][] = R.map(() => none);
      const walk = function* (i: number, r: Row, used: Set<GRel>): Generator<Row> {
        // i < 오른쪽 개수면 오른쪽으로, 넘으면 왼쪽으로
        const right = i < R.length - s,
          j = right ? s + i : R.length - 1 - i;
        if (i === R.length) {
          const q = path(r, seg);
          if (q) yield* solve(k + 1, q, used);
          return;
        }
        const x = R[j],
          a = r[N[right ? j : j + 1].v],
          t = N[right ? j + 1 : j];
        for (const [p, b] of hop(x, a, right ? x.dir : -x.dir, r, used)) {
          if (!fitN(t, b, r)) continue;
          const r1 = bind(t, b, r);
          if (!r1) continue;
          const q = p && (right ? p : [...p].reverse()),
            r2 = q ? bind(x, x.len ? q : q[0], r1) : r1;
          if (!r2) continue;
          if (q) seg[j] = q;
          yield* walk(i + 1, r2, q ? new Set([...used, ...q]) : used);
        }
      };
      for (const n of best!) {
        beat();
        const r1 = fitN(N[s], n, r) && bind(N[s], n, r);
        if (r1) yield* walk(0, r1, used);
      }
    }
    yield* solve(0, row, new Set());
  }

  // 묶고, 고르고, 줄 세우기
  function project(p: Projection, rows: Iterable<Row>) {
    if (p.star && !vars.size && !p.items.length) throw Error("*로 돌려줄 이름이 없음");
    const items: Projection["items"] = [
        ...(p.star ? [...vars].map((v) => ({ e: { t: "var" as const, v }, as: v })) : []),
        ...p.items,
      ],
      cols = items.map((x) => x.as);
    if (new Set(cols).size < cols.length)
      throw Error(`같은 이름의 열이 둘 있음: ${cols.find((c, i) => cols.indexOf(c) < i)}`);
    let l: Iterable<Made>;
    const agg = items.some((x) => hasAgg(x.e)),
      byText = new Map(
        items.map((x) => [JSON.stringify(x.e, (k, v) => (k === "at" && typeof v === "number" ? undefined : v)), x.as]),
      );
    if (agg) {
      const ks = items.filter((x) => !hasAgg(x.e)),
        m = new Map<string, Row[]>();
      for (const r of rows) {
        beat();
        const k = ks.map((x) => key(ev(x.e, r))).join("\u0001"),
          g = m.get(k);
        g ? g.push(r) : m.set(k, [r]);
      }
      if (!m.size && !ks.length) m.set("", []);
      l = [...m.values()].map((g) => ({
        g,
        src: g[0] ?? {},
        r: Object.fromEntries(items.map((x) => [x.as, ev(x.e, g[0] ?? {}, g)])),
      }));
    } else {
      const it = function* (): Generator<Made> {
        for (const r of rows) yield { src: r, r: Object.fromEntries(items.map((x) => [x.as, ev(x.e, r)])) };
      };
      l = it();
    }
    if (p.distinct) {
      const old = l;
      l = (function* () {
        const s = new Set<string>();
        for (const x of old) {
          const k = cols.map((c) => key(x.r[c])).join("\u0001");
          if (!s.has(k)) {
            s.add(k);
            yield x;
          }
        }
      })();
    }
    const n = (e: Expr, w: string) => {
        const v = ev(e, {});
        if (!Number.isInteger(v) || v < 0) throw Error(`${w} 뒤에는 0 이상의 정수가 있어야 함`);
        return v;
      },
      skip = p.skip ? n(p.skip, "SKIP") : 0,
      limit = p.limit ? n(p.limit, "LIMIT") : Infinity;
    if (p.order.length) {
      const all = [...l].map((x) => ({
        x,
        k: p.order.map(({ e }) => {
          const same = byText.get(JSON.stringify(e, (k, v) => (k === "at" && typeof v === "number" ? undefined : v)));
          return same !== undefined ? x.r[same] : ev(e, p.distinct ? x.r : { ...x.src, ...x.r }, x.g);
        }),
      }));
      all.sort((a, b) => {
        for (let i = 0; i < p.order.length; i++) {
          const c = order(a.k[i], b.k[i]);
          if (c) return p.order[i].desc ? -c : c;
        }
        return 0;
      });
      l = all.map((o) => o.x);
    }
    const out: Row[] = [];
    let at = 0;
    if (limit)
      for (const x of l) {
        if (at++ < skip) continue;
        out.push(x.r);
        if (out.length >= limit) break;
      }
    return { cols, rows: out };
  }

  let rows: Iterable<Row> = [{}],
    vars = new Set<string>();
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i],
      prev = rows;
    if (s.t === "match") {
      const nw = s.l
        .flatMap((c) => [...c.nodes, ...c.rels, ...(c.path ? [{ v: c.path, named: true }] : [])])
        .filter((x) => x.named)
        .map((x) => x.v);
      for (const v of nw) vars.add(v);
      const chk = free(s.where);
      for (const v of chk) if (!vars.has(v)) throw Error(`모르는 이름: ${v}`);
      // 닿는지만 알면 되는 질의: 관계가 하나뿐이고 이름이 없으며, 바로 다음이 겹침을 없애는 RETURN이나 WITH
      const nx = steps[i + 1],
        R = s.l.flatMap((c) => c.rels),
        c = s.l[0],
        plain =
          !s.optional &&
          s.l.length === 1 &&
          R.length === 1 &&
          !c.path &&
          !c.short &&
          !R[0].named &&
          R[0].len?.[0]! <= 1 &&
          R[0].dir,
        dist =
          nx &&
          nx.t !== "match" &&
          nx.t !== "unwind" &&
          ((nx.distinct && !nx.items.some((x) => hasAgg(x.e))) ||
            (nx.items.some((x) => hasAgg(x.e)) &&
              nx.items.every(
                (x) => !hasAgg(x.e) || (x.e.t === "agg" && (x.e.distinct || x.e.f === "min" || x.e.f === "max")),
              ) &&
              nx.order.every((o) => !hasAgg(o.e) || (o.e.t === "agg" && o.e.distinct))));
      rows = (function* () {
        for (const r of prev) {
          let hit = false;
          for (const x of match(s.l, r, s.where, false, !!(plain && dist))) {
            hit = true;
            yield x;
          }
          if (!hit && s.optional)
            yield { ...r, ...Object.fromEntries(nw.filter((v) => !(v in r)).map((v) => [v, null])) };
        }
      })();
    } else if (s.t === "unwind") {
      rows = (function* () {
        for (const r of prev) {
          const l = ev(s.e, r);
          for (const x of l == null ? [] : Array.isArray(l) ? l : [l]) yield { ...r, [s.v]: x };
        }
      })();
      vars = new Set([...vars, s.v]);
    } else {
      for (const v of new Set(s.items.flatMap((x) => [...free(x.e)])))
        if (!vars.has(v)) throw Error(`모르는 이름: ${v}`);
      const o = project(s, prev);
      if (s.t === "return") return { ...o, notes: [...notes] };
      vars = new Set(o.cols);
      if (s.where) for (const v of free(s.where)) if (!vars.has(v)) throw Error(`WITH 뒤에 남지 않은 이름: ${v}`);
      rows = s.where ? o.rows.filter((r) => truth(ev(s.where!, r)) === true) : o.rows;
    }
  }
}
export const kindOf = (v: Val) =>
  isNode(v)
    ? "node"
    : isRel(v)
      ? "rel"
      : isPath(v)
        ? "path"
        : Array.isArray(v)
          ? "list"
          : v !== null && typeof v === "object"
            ? "map"
            : "value";
