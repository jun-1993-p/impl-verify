// 값이 어디서 만들어져 어디로 가는지 따라갑니다: 변수, 인자, 반환, 객체와 클래스의 항목. flow.mts가 불러 씁니다.
// 이것으로 (1) 값으로 넘긴 함수(콜백, 객체에 담은 함수)가 어디서 불리는지, (2) 어떤 값이 어디까지 닿는지를 압니다.
// 문법 노드의 이름 모양으로만 읽으므로 언어마다 따로 만든 규칙이 없습니다. 이름이 어디를 가리키는지는 호출 색인(atlas)을 씁니다.
// 한 변수에 여러 번 대입하면, 쓰는 자리에 실제로 닿는 대입만 잇습니다(reaching definitions).
// 한계: 한 함수를 여러 곳에서 불러도 구분하지 않아 실제보다 넓게 이을 수 있음. 저장소 밖 함수의 속은 모름. 문자열로 만든 이름(리플렉션)은 따라가지 못함.
import type {
  Arg,
  Atom,
  Call,
  Fn,
  Link,
  Literal,
  Load,
  Node,
  Obj,
  Place,
  Pos,
  Slot,
  Source,
  Store,
  Values,
  Wait,
} from "./types.mts";

const V = {
  id: /^(identifier|shorthand_property_identifier|shorthand_property_identifier_pattern|simple_identifier|variable_name|constant|instance_variable)$/,
  mem: /^(member_expression|attribute|selector_expression|field_expression|field_access|navigation_expression|member_access_expression|scoped_identifier|assignable_expression)$/,
  sub: /^(subscript_expression|subscript|index_expression|array_access|element_access_expression|element_reference)$/,
  call: /^(call_expression|call|method_invocation|invocation_expression|function_call_expression|member_call_expression|method_call)$/,
  make: /^(new_expression|object_creation_expression)$/,
  obj: /^(object|dictionary|hash|set_or_map_literal|map_literal|struct_expression|composite_literal)$/,
  arr: /^(array|list|tuple|array_expression|list_literal|set|tuple_expression|expression_list|array_initializer|vec)$/,
  cls: /^(class|class_declaration|class_definition|abstract_class_declaration|impl_item|class_expression|object_declaration)$/,
  same: /^(parenthesized_expression|await_expression|await|as_expression|satisfies_expression|non_null_expression|type_assertion|literal_element|argument|unary_await|try_expression|reference_expression|cast_expression|jsx_expression|export_statement|parenthesized_statements)$/,
  tern: /^(ternary_expression|conditional_expression|conditional|if_expression)$/,
  bin: /^(binary_expression|boolean_operator|binary_operator|comparison_operator|logical_or_expression|logical_and_expression|if_null_expression|equality_expression|additive_expression|relational_expression)$/,
  assign: /^(assignment_expression|assignment|assignment_statement|short_var_declaration|named_expression|walrus)$/,
  aug: /^(augmented_assignment|augmented_assignment_expression|compound_assignment_expr|operator_assignment)$/,
  decl: /^(variable_declarator|let_declaration|initialized_variable_definition|initialized_identifier|static_final_declaration|var_spec|const_spec|const_item|static_item|public_field_definition|field_definition|property_declaration|let_condition)$/,
  each: /^(for_in_statement|for_of_statement|for_statement|for_expression|enhanced_for_statement|range_clause|for_loop_parts|for_in_clause|foreach_statement)$/,
  ret: /^(return_statement|return_expression|return|yield|yield_expression|yield_statement)$/,
  str: /^(string|string_literal|interpreted_string_literal|raw_string_literal|template_string|encapsed_string|line_string_literal)$/,
  skip: /comment|^(import|package|interface|type_alias|enum|ambient)|(_type|type_annotation|type_identifier|type_arguments|type_parameters|modifiers|predefined_type|accessibility_modifier)$/,
  stmt: /statement|declaration|definition|block|clause|program|module|source_file|compilation_unit|body|_item$|_list$|elements?$/,
};
const kids = (n: Pick<Node, "namedChildren">) => n.namedChildren.filter((c) => c && !/comment/.test(c.type)) as Node[],
  F = (n: Node, ...fs: string[]): Node | null => {
    for (const f of fs) {
      const x = n.childForFieldName(f);
      if (x) return x;
    }
    return null;
  },
  FA = (n: Node, f: string) => n.childrenForFieldName(f).filter((c) => c && c.isNamed) as Node[];
const pos = (p: { row: number; column: number }): Pos => [p.row + 1, p.column],
  cmp = (a: Pos, b: Pos) => a[0] - b[0] || a[1] - b[1],
  cut = (s: string, n = 60) => {
    const t = s.replace(/\s+/g, " ").trim();
    return t.length > n ? `${t.slice(0, n - 1)}…` : t;
  };
const unq = (s: string) => s.replace(/^[A-Za-z]{0,2}(["'`]{1,3})([\s\S]*)\1$/, "$2");

/** 이름이 보이는 범위. 함수마다 하나 */
interface Scope {
  fn: Fn;
  up: Scope | null;
  vars: Map<string, Var>;
}
interface Var {
  name: string;
  sc: Scope;
  defs: Def[];
  /** 안쪽 함수에서도 고쳐서 순서를 알 수 없음 */
  wide: boolean;
}
interface Def {
  s: number;
  atom: Atom | null;
  end: Pos;
  /** 함수에 들어올 때 정해지는 값(인자) */
  entry?: boolean;
}
/** 코드를 읽는 자리의 사정: 이름의 범위, this, 클래스 */
interface Env {
  sc: Scope;
  self?: number;
  cls?: number;
  parent?: number;
}

// ctx: { files: [경로], root(f): 문법 나무, file(f): 함수와 흐름, at(f, p): 칸, rel(f): "줄:열" → 색인의 이름들, fnOf(경로, 이름, 줄), isFn }
export function values(ctx: Source): Values {
  // 자리(slot): 값이 머무는 곳. out은 다음 자리, k 0은 그 값 그대로, 1은 그 값으로 만든 다른 값
  const S: Slot[] = [],
    pts: Set<number>[] = [],
    out: Link[][] = [],
    into: Link[][] = [],
    loads: Load[][] = [],
    stores: Store[][] = [],
    calls: Call[][] = [],
    spreads: number[][] = [],
    O: Obj[] = [],
    queue: [number, number][] = [],
    C: Call[] = [],
    lits: Literal[] = [],
    STO: Store[] = [],
    LOD: Load[] = [],
    waits: Wait[] = [],
    tops = new Map<string, number>(),
    keys = new Map<string, number>(),
    classes = new Map<string, number>(),
    fnObj = new Map<Fn, number>(),
    seenEdge = new Set<string>();
  const slot = (label: string, file: string | null, p: Pos | null | undefined, kind = "값"): number => (
    S.push({ label, file, p, kind }),
    pts.push(new Set()),
    out.push([]),
    into.push([]),
    loads.push([]),
    stores.push([]),
    calls.push([]),
    spreads.push([]),
    S.length - 1
  );
  const give = (s: number, o: number) => {
    if (s < 0 || pts[s].has(o)) return;
    pts[s].add(o);
    queue.push([s, o]);
  };
  const edge = (a: number, b: number, k = 0) => {
    if (a < 0 || b < 0 || a === b) return;
    const e = `${a}>${b}:${k}`;
    if (seenEdge.has(e)) return;
    seenEdge.add(e);
    out[a].push([b, k]);
    into[b].push([a, k]);
    if (!k) for (const o of pts[a]) give(b, o);
  };
  const object = (label: string, file: string, p: Pos, more: Partial<Obj> = {}): number => (
    O.push({ label, file, p, fields: new Map(), copyTo: new Set(), ...more }),
    O.length - 1
  );
  const field = (o: number, n: string): number => {
    const x = O[o];
    let s = x.fields.get(n);
    if (s === undefined) {
      s = slot(`${x.label}.${n}`, x.file, x.p, "항목");
      x.fields.set(n, s);
      for (const t of x.copyTo) edge(s, field(t, n));
    }
    return s;
  };
  const copyInto = (src: number, dst: number) => {
    if (src === dst || O[src].copyTo.has(dst)) return;
    O[src].copyTo.add(dst);
    for (const [n, s] of [...O[src].fields]) edge(s, field(dst, n));
  };
  const load = (o: number, n: string, r: number) => {
      if (o < 0) o = slot("모르는 값", S[r]?.file, S[r]?.p);
      const L: Load = { o, n, r };
      LOD.push(L);
      loads[o].push(L);
      for (const x of pts[o]) doLoad(L, x);
    },
    store = (o: number, n: string, v: number, at: Place) => {
      if (o < 0) o = slot("모르는 값", at.file, at.p);
      const L: Store = { o, n, v, at };
      STO.push(L);
      stores[o].push(L);
      for (const x of pts[o]) edge(v, field(x, n));
    };
  const doLoad = (L: Load, x: number) => {
    edge(field(x, L.n), L.r);
    if (O[x].parent !== undefined && !L.up?.has(x)) {
      const N: Load = { o: O[x].parent, n: L.n, r: L.r, up: new Set([...(L.up ?? []), x]) };
      loads[N.o].push(N);
      for (const y of pts[N.o]) doLoad(N, y);
    }
  };
  const top = (f: string, n: string) => {
      const k = `${f}#${n}`;
      if (!tops.has(k)) tops.set(k, slot(n, f, null, "변수"));
      return tops.get(k)!;
    },
    sym = (k: string, n: string) => {
      if (!keys.has(k)) keys.set(k, slot(n, null, null, "항목"));
      return keys.get(k)!;
    };
  const clsOf = (f: string, n: string, p?: Pos) => {
    const k = `${f}#${n}`;
    if (!classes.has(k)) classes.set(k, object(n, f, p!, { cls: true }));
    return classes.get(k)!;
  };
  const fnO = (g: Fn) => {
    if (!fnObj.has(g)) {
      fnObj.set(g, object(g.name, g.file, g.s, { fn: g }));
      g.ret = slot(`${g.name}의 결과`, g.file, g.s, "반환");
      g.params = [];
      g.pending = [];
    }
    return fnObj.get(g)!;
  };
  const link = (c: Call, x: number, a = c) => {
    // 부르는 곳 c가 함수나 클래스 x를 부름
    const o = O[x];
    if (c.to.has(x)) return;
    c.to.add(x);
    if (o.cls) {
      give(c.r, x);
      for (const n of ["constructor", "__init__", "new", "initialize", o.label]) {
        const s = field(x, n);
        calls[s].push({ ...c, r: -1, ctor: c, to: new Set() });
        for (const y of pts[s]) link(calls[s].at(-1)!, y);
      }
      if (o.parent !== undefined && !o.fields.get("constructor")) {
        calls[o.parent].push({ ...c, r: -1, to: new Set() });
      }
      return;
    }
    if (!o.fn) return;
    const g = o.fn;
    (c.ctor ?? c).fns.add(g);
    g.pending ? g.pending.push(c) : bindArgs(c, g);
  };
  const bindArgs = (c: Call, g: Fn) => {
    edge(g.ret, c.r);
    c.args.forEach((x, i) => {
      const P = x.name
        ? g.params.find((q) => q.name === x.name)
        : (g.params[i] ?? (g.params.at(-1)?.rest ? g.params.at(-1) : null));
      if (!P) return;
      if (x.spread) for (const q of g.params.slice(i)) load(x.s, "[]", q.s);
      else if (P.rest) {
        const t = [...pts[P.s]][0];
        edge(x.s, field(t, "[]"));
      } else edge(x.s, P.s);
    });
  };
  const run = () => {
    while (queue.length) {
      const [s, x] = queue.pop()!;
      for (const [b, k] of [...out[s]]) if (!k) give(b, x);
      for (const L of [...loads[s]]) doLoad(L, x);
      for (const L of [...stores[s]]) edge(L.v, field(x, L.n));
      for (const t of spreads[s]) copyInto(x, t);
      for (const c of [...calls[s]]) link(c, x);
    }
  };

  function walkFile(file: string) {
    const root = ctx.root(file)!,
      R = ctx.file(file)!,
      rel = ctx.rel(file),
      at = new Map(R.fns.filter((f) => !f.top).map((f) => [f.s.join(":"), f])),
      uses: { v: Var; s: number; c: Env; p: Pos }[] = [];
    const fnAt = (n: Node) =>
        at.get(pos((n.type === "function_body" ? (n.previousNamedSibling ?? n) : n).startPosition).join(":")),
      here = (n: Node) => pos(n.startPosition),
      S1 = (n: Node, kind?: string) => slot(cut(n.text), file, here(n), kind);
    // 이름 찾기. 함수마다 선언한 이름을 먼저 모음
    const scope = (fn: Fn, up: Scope | null): Scope => ({ fn, up, vars: new Map() }),
      declare = (sc: Scope, name: string): Var => {
        if (!sc.vars.has(name)) sc.vars.set(name, { name, sc, defs: [], wide: !sc.up });
        return sc.vars.get(name)!;
      };
    const ids = (n: Node, f: (name: string) => void): void => {
      if (V.id.test(n.type)) return f(n.text);
      if (V.mem.test(n.type) || V.sub.test(n.type) || V.skip.test(n.type)) return;
      if (/pair/.test(n.type)) return ids(F(n, "value") ?? kids(n).at(-1)!, f);
      if (/assignment_pattern|default/.test(n.type)) return ids(F(n, "left", "name") ?? kids(n)[0], f);
      for (const c of kids(n)) if (!/literal|expression$/.test(c.type) || V.arr.test(c.type)) ids(c, f);
    };
    const collect = (n: Pick<Node, "namedChildren">, sc: Scope) => {
      for (const c of kids(n)) {
        if (ctx.isFn(c)) {
          const g = fnAt(c);
          if (g?.named && !/arrow|lambda|closure|expression|literal/.test(c.type) && !inClass(c)) declare(sc, g.name);
          continue;
        }
        if (V.cls.test(c.type)) {
          const m = F(c, "name");
          if (m) declare(sc, m.text);
          collect(c, sc);
          continue;
        }
        if (V.decl.test(c.type) && !/field|property/.test(c.type)) {
          const p = F(c, "name", "pattern") ?? kids(c)[0];
          if (p) for (const q of FA(c, "name").length ? FA(c, "name") : [p]) ids(q, (x) => declare(sc, x));
        } else if (/^(assignment|short_var_declaration|named_expression)$/.test(c.type)) {
          const l = F(c, "left", "name");
          if (l)
            ids(l, (x) => {
              if (c.type !== "assignment" || !known(sc.up, x) || sc.up?.up) declare(sc, x);
            });
        } else if (V.each.test(c.type)) {
          const l = F(c, "left", "name", "pattern");
          if (
            l &&
            (c.type !== "for_in_statement" || /\b(const|let|var)\b/.test(c.text.slice(0, l.startIndex - c.startIndex)))
          )
            ids(l, (x) => declare(sc, x));
        } else if (/^catch|except|rescue|as_pattern|with_item/.test(c.type)) {
          const p = F(c, "parameter", "alias", "name");
          if (p) ids(p, (x) => declare(sc, x));
        }
        collect(c, sc);
      }
    };
    const known = (sc: Scope | null, n: string): Var | null => {
        for (; sc; sc = sc.up) if (sc.vars.has(n)) return sc.vars.get(n)!;
        return null;
      },
      inClass = (n: Node) => {
        let p = n.parent;
        while (p && /body|block|list|decorated|class_member/.test(p.type)) p = p.parent;
        return !!p && V.cls.test(p.type);
      };
    const define = (name: string, c: Env, n: Node, end?: Node) => {
      const v = known(c.sc, name) ?? declare(c.sc, name),
        s = slot(name, file, here(n), "변수");
      if (v.sc !== c.sc) v.wide = true;
      v.defs.push({ s, atom: ctx.at(file, here(n)), end: end ? pos(end.endPosition) : here(n) });
      if (!v.sc.up) edge(s, top(file, name));
      return s;
    };
    const index = (n: Node, s: number, member?: boolean) => {
      // 색인이 아는 이름이면 그 함수, 클래스, 변수로
      let hit = false;
      for (const r of rel.get(here(n).join(":")) ?? []) {
        hit = true;
        const g = ctx.fnOf(r.path, r.name, r.line + 1);
        if (g) {
          if (!member) give(s, fnO(g));
          else give(sym(r.key, r.name), fnO(g));
        } else if (r.kind === "class") give(s, clsOf(r.path, r.name));
        if (member || /field|method|property|getter/.test(r.kind)) (S[s].syms ??= []).push(sym(r.key, r.name));
        else if (!g && r.kind !== "class") edge(top(r.path, r.name), s);
      }
      if (!hit) S[s].ext = true;
      return s;
    };
    const use = (n: Node, c: Env, name = n.text) => {
      const s = slot(name, file, here(n), "이름"),
        v = known(c.sc, name);
      if (v) uses.push({ v, s, c, p: here(n) });
      else index(n, s);
      return s;
    };
    const keyName = (k: Node) =>
      V.str.test(k.type) ? unq(k.text) : k.type === "computed_property_name" ? "[]" : k.text.replace(/:$/, "");
    // 받는 쪽(변수, 풀어 받기, 항목)에 값을 넣음
    function bind(p: Node, s: number, c: Env, end?: Node): void {
      const t = p.type;
      if (V.id.test(t)) return edge(s, define(p.text, c, p, end));
      if (/object_pattern|struct_pattern|dict_pattern|record_pattern/.test(t)) {
        for (const x of kids(p)) {
          if (/rest|spread/.test(x.type)) {
            const o = object(cut(x.text), file, here(x)),
              q = slot(cut(x.text), file, here(x));
            give(q, o);
            if (s >= 0) spreads[s].push(o);
            for (const y of pts[s] ?? []) copyInto(y, o);
            edge(s, q, 1);
            bind(kids(x)[0], q, c, end);
            continue;
          }
          const v = /pair|field_pattern/.test(x.type)
              ? (F(x, "value", "pattern") ?? kids(x).at(-1)!)
              : /assignment_pattern/.test(x.type)
                ? F(x, "left")!
                : x,
            k = /pair|field_pattern/.test(x.type) ? (F(x, "key", "name") ?? kids(x)[0]) : v,
            q = slot(k.text, file, here(k));
          load(s, keyName(k), q);
          index(k, q, true);
          const d = /assignment_pattern/.test(x.type)
            ? F(x, "right")
            : /assignment_pattern/.test(v.type)
              ? F(v, "right")
              : null;
          if (d) edge(exAt(d, c), q);
          bind(/assignment_pattern/.test(v.type) ? F(v, "left")! : v, q, c, end);
        }
        return;
      }
      if (V.mem.test(t)) {
        const [o, k] = parts(p);
        if (k) {
          const os = exAt(o, c),
            n = keyName(k);
          store(os, n, s, { file, p: here(k) });
          const m = slot(cut(p.text), file, here(k));
          index(k, m, true);
          for (const y of S[m].syms ?? []) edge(s, y);
          if (s < 0) s = slot("모르는 값", file, here(p));
          edge(s, m);
          STO.at(-1)!.syms = S[m].syms;
        }
        return;
      }
      if (V.sub.test(t)) {
        const [o, k] = parts(p);
        return store(exAt(o, c), k && V.str.test(k.type) ? keyName(k) : "[]", s, { file, p: here(p) });
      }
      if (/assignment_pattern|default/.test(t)) {
        const d = F(p, "right", "value");
        if (d) {
          const q = S1(p);
          edge(s, q);
          edge(exAt(d, c), q);
          s = q;
        }
        return bind(F(p, "left", "name") ?? kids(p)[0], s, c, end);
      }
      if (/array_pattern|tuple_pattern|pattern_list|expression_list|list_pattern|tuple|^list$/.test(t)) {
        const l = kids(p);
        if (l.length === 1) return bind(l[0], s, c, end);
        for (const x of l) {
          const q = S1(x);
          load(s, "[]", q);
          edge(s, q, 1);
          bind(/rest|spread/.test(x.type) ? kids(x)[0] : x, q, c, end);
        }
        return;
      }
      const q = F(p, "pattern", "name", "left") ?? kids(p).find((x) => !V.skip.test(x.type));
      if (q && q.id !== p.id) bind(q, s, c, end);
    }
    const parts = (n: Node): [Node, Node | undefined] => {
      const o = F(n, "object", "operand", "value", "expression", "path", "array", "argument"),
        k = F(n, "property", "attribute", "field", "name", "index", "subscript");
      if (o && k) return [o, k];
      const l = kids(n);
      return [l[0], /selector/.test(l[1]?.type ?? "") ? kids(l[1])[0] : l[1]];
    };
    const member = (o: Node, k: Node, n: Node, c: Env, os = exAt(o, c)) => {
      const s = slot(cut(n.text), file, here(k), "항목"),
        nm = V.sub.test(n.type) && !V.str.test(k.type) ? "[]" : keyName(k);
      if (V.sub.test(n.type)) exAt(k, c);
      load(os, nm, s);
      LOD.at(-1)!.read = true;
      index(k, s, true);
      S[s].base = os;
      S[s].key = nm;
      return s;
    };
    const args = (n: Node | null | undefined, c: Env): Arg[] =>
      (n ? (/argument|arguments|_list/.test(n.type) ? kids(n).filter((x) => x.type !== "selector") : [n]) : []).map(
        (a) => {
          const y = a.type === "argument" && kids(a).length ? kids(a)[0] : a;
          if (/spread|splat|rest/.test(y.type)) return { s: exAt(kids(y)[0], c), spread: true };
          if (/keyword_argument|named_argument/.test(y.type)) {
            const k = F(y, "name") ?? kids(y)[0],
              v = F(y, "value") ?? kids(y)[1];
            return { name: k.text.replace(/:$/, "").trim(), s: v ? exAt(v, c) : -1 };
          }
          return { s: exAt(y, c) };
        },
      );
    const invoke = (n: Node, fs: number, as: Arg[], c: Env, name: string, at0: Pos, recv = -1) => {
      const r = slot(`${cut(name, 40)}(…)`, file, here(n), "결과"),
        k: Call = {
          r,
          args: as,
          to: new Set(),
          fns: new Set(),
          f: fs,
          recv,
          name: cut(name, 80),
          file,
          p: at0,
          fn: c.sc.fn,
          n: S.length,
        };
      C.push(k);
      S[r].call = k;
      if (fs >= 0) {
        calls[fs].push(k);
        for (const x of [...pts[fs]]) link(k, x);
      }
      return r;
    };
    const literal = (n: Node, s: number, c: Env) => {
      const text =
        n.type === "template_string" || kids(n).some((x) => /interpolation|substitution/.test(x.type))
          ? unq(n.text).split(/\$\{|\{|\$/)[0]
          : unq(n.text);
      S[s].text = text;
      let role: string | null = null,
        key: string | null = null;
      for (
        let p: Node = n, q: Node | null = n.parent, i = 0;
        q && i < 8 && !/statement$|block|declaration$/.test(q.type);
        p = q, q = q.parent, i++
      ) {
        if (
          V.bin.test(q.type) &&
          /[=!]==?|\bin\b/.test(
            q.text.slice(
              p.startIndex > q.startIndex ? 0 : p.endIndex - q.startIndex,
              p.startIndex > q.startIndex ? p.startIndex - q.startIndex : undefined,
            ),
          )
        ) {
          role = "비교";
          const o = kids(q).find((x) => x.id !== p.id);
          key = /(\w+)\W*$/.exec(o?.text ?? "")?.[1] ?? null;
          break;
        }
        if (/case|arm|when/.test(q.type)) {
          role = "비교";
          let w: Node | null = q.parent;
          while (w && (!/switch|match|select/.test(w.type) || /body|block|case/.test(w.type))) w = w.parent;
          const v = w && (F(w, "value", "condition", "subject") ?? kids(w)[0]);
          key = /(\w+)\W*$/.exec(v?.text ?? "")?.[1] ?? null;
          break;
        }
        if (/^pair$/.test(q.type) && F(q, "key")?.id === p.id) {
          role = "이름표";
          break;
        }
        if (/decorator|annotation/.test(q.type)) {
          role = "등록";
          break;
        }
        if (V.mem.test(q.type) && V.arr.test(p.type) && V.call.test(q.parent?.type ?? "")) {
          role = "비교";
          key = /(\w+)\W*$/.exec(kids(F(q.parent!, "arguments", "argument") ?? q)[0]?.text ?? "")?.[1] ?? null;
          break;
        }
        if (V.call.test(q.type)) {
          if (
            /(includes|has|contains|test|match|startsWith|starts_with|startswith|in)$/.test(
              (F(q, "function", "name") ?? q).text.split("(")[0],
            )
          )
            role = "비교";
          else role ??= "인자";
          break;
        }
      }
      if (!key && /^pair$|keyed_element|named_argument|field_initializer/.test(n.parent?.type ?? ""))
        key = keyName(F(n.parent!, "key", "field") ?? kids(n.parent!)[0]);
      lits.push({ text, file, p: here(n), s, role, key, fn: c.sc.fn, cut: text !== unq(n.text) });
    };
    // Dart처럼 x .plan (1)이 형제 노드로 이어지는 문법
    const exAt = (n: Node, c: Env): number => {
      let s = ex(n, c),
        base = -1,
        name = n.text,
        at0 = here(n);
      for (let q = n.nextNamedSibling; q?.type === "selector"; q = q.nextNamedSibling) {
        const x = kids(q)[0];
        if (!x) break;
        if (/argument/.test(x.type)) {
          s = invoke(n, s, args(kids(x).find((y) => /^arguments$/.test(y.type)) ?? x, c), c, name, at0, base);
          base = -1;
        } else {
          const k = kids(x)[0];
          if (!k) continue;
          base = s;
          name += `.${k.text}`;
          at0 = here(k);
          const m = slot(cut(name), file, at0, "항목");
          load(s, /index/.test(x.type) ? "[]" : k.text, m);
          LOD.at(-1)!.read = true;
          index(k, m, true);
          S[m].base = s;
          S[m].key = k.text;
          s = m;
        }
      }
      return s;
    };
    const many = (l: Node[], c: Env) => l.filter((x) => x.type !== "selector").map((x) => exAt(x, c));
    function func(n: Node, c: Env, own = c.self): number {
      const g = fnAt(n);
      if (!g) {
        many(kids(n), c);
        return -1;
      }
      const o = fnO(g),
        s = slot(g.name, file, g.s, "함수"),
        sc = scope(g, c.sc),
        d: Env = { sc, self: own, cls: undefined };
      give(s, o);
      const holder = n.type === "function_body" ? n.previousNamedSibling : n,
        sig =
          holder && !F(holder, "parameters", "parameter")
            ? (function find(x: Node): Node | undefined {
                return x.type.match(/parameter_list|parameters/) ? x : kids(x).map(find).find(Boolean);
              })(holder)
            : null,
        pl = F(holder ?? n, "parameters", "parameter") ?? sig,
        list = pl
          ? /parameter(s|_list)$|parameters/.test(pl.type)
            ? kids(pl).flatMap((x) =>
                /optional_formal|named_parameters|optional_parameters/.test(x.type) ? kids(x) : [x],
              )
            : [pl]
          : [],
        body = n.type === "function_body" ? n : (F(n, "body") ?? kids(n).find((x) => /body|block/.test(x.type)));
      for (const p of list)
        ids(F(p, "pattern", "name") ?? (V.id.test(p.type) ? p : (kids(p).at(-1) ?? p)), (x) => declare(sc, x));
      const rc = F(n, "receiver");
      if (rc) ids(rc, (x) => declare(sc, x));
      if (body) collect(body.type === "function_body" ? body : { namedChildren: [body] }, sc);
      list.forEach((p, i) => {
        if (p.type === "self_parameter") return;
        const q = slot(cut((F(p, "pattern", "name") ?? p).text, 40), file, here(p), "인자"),
          nm = (F(p, "pattern", "name") ?? kids(p).at(-1) ?? p).text,
          rest = /rest|splat|variadic/.test(p.type) || /^\.\.\./.test(p.text);
        if (i === 0 && /^(self|cls)$/.test(nm) && c.cls !== undefined) {
          edge(own!, q);
          bind(p, q, d);
          return;
        }
        S[q].param = g;
        if (rest) {
          const a = object("인자들", file, here(p));
          give(q, a);
        }
        g.params.push({ s: q, name: nm, rest });
        const df = F(p, "value");
        if (df) edge(exAt(df, d), q);
        bind(
          rest ? (kids(p)[0] ?? p) : (F(p, "pattern", "name") ?? (V.id.test(p.type) ? p : (kids(p).at(-1) ?? p))),
          q,
          d,
        );
      });
      if (rc) {
        const q = slot("받는 객체", file, here(rc), "인자"),
          tn = /[A-Za-z_]\w*(?=\W*$)/.exec(kids(rc)[0]?.text ?? "")?.[0];
        if (tn) {
          const k = clsOf(file, tn, here(rc));
          give(q, k);
          edge(s, field(k, g.name));
        }
        bind(kids(rc)[0], q, d);
      }
      for (const v of sc.vars.values()) for (const f of v.defs) f.entry = true; // 인자는 함수 들머리에서 정해짐
      if (body) {
        if (
          /block|^body|statement/.test(body.type) ||
          (body.type === "function_body" && kids(body).some((x) => /block/.test(x.type)))
        ) {
          const b = body.type === "function_body" ? kids(body).find((x) => /block/.test(x.type))! : body;
          many(kids(b), d);
          const l = kids(b).at(-1);
          if (
            l &&
            /expression$|identifier$|literal$/.test(l.type) &&
            !/statement/.test(l.type) &&
            b.type === "block" &&
            holder?.type !== "function_definition"
          )
            edge(last.get(l.id) ?? -1, g.ret);
        } else
          for (const x of /function_(expression_)?body/.test(body.type)
            ? kids(body).filter((y) => y.type !== "selector")
            : [body])
            edge(exAt(x, d), g.ret);
      }
      const w = g.pending ?? [];
      g.pending = null;
      for (const k of w) bindArgs(k, g);
      return s;
    }
    const last = new Map<number, number>();
    function klass(n: Node, c: Env): number {
      const nm = F(n, "name", "type"),
        name = nm?.text ?? "(이름 없는 클래스)",
        k = clsOf(file, name, here(n)),
        s = slot(name, file, here(n), "클래스"),
        self = slot("this", file, here(n));
      give(s, k);
      give(self, k);
      if (nm) {
        const v = known(c.sc, name);
        if (v && n.type !== "impl_item") edge(s, define(name, c, nm));
      }
      const h = F(n, "superclass", "superclasses") ?? kids(n).find((x) => /heritage|superclass|extends/.test(x.type));
      if (h) {
        const p = slot(`${name}의 부모`, file, here(h));
        O[k].parent = p;
        const base = (x: Node): void =>
          V.id.test(x.type) || /type_identifier/.test(x.type)
            ? edge(V.id.test(x.type) ? use(x, c) : index(x, slot(x.text, file, here(x))), p)
            : kids(x).forEach(base);
        base(h);
      }
      const d: Env = { ...c, self, cls: k, parent: O[k].parent },
        item = (m: Node): number | void => {
          if (ctx.isFn(m)) {
            const g = fnAt(m),
              f = func(m, d, self);
            if (g?.name) {
              edge(f, field(k, g.name));
              declared(m, g, f);
            }
            return;
          }
          if (/decorated/.test(m.type)) return deco(m, d, (x) => item(x));
          if (V.decl.test(m.type)) {
            const p = F(m, "name", "property") ?? kids(m)[0],
              v = F(m, "value");
            if (v && p) {
              const q = exAt(v, d);
              edge(q, field(k, keyName(p)));
              own(p, q);
            }
            return;
          }
          if (/^(expression_statement)$/.test(m.type) && V.assign.test(kids(m)[0]?.type ?? "")) {
            const a = kids(m)[0],
              q = F(a, "right") ? exAt(F(a, "right")!, d) : -1;
            if (q >= 0) edge(q, field(k, F(a, "left")!.text));
            return;
          }
          if (V.skip.test(m.type) && !/_list|declaration$/.test(m.type)) return;
          for (const x of kids(m)) item(x);
        };
      const b = F(n, "body") ?? kids(n).at(-1);
      if (b) for (const m of kids(b)) item(m);
      return s;
    }
    const own = (k: Node, s: number) => {
        for (const y of ctx.defs(file).get(here(k).join(":")) ?? []) edge(s, sym(y.key, y.name));
      },
      declared = (m: Node, g: Fn, s: number) => {
        const k = F(m, "name");
        if (k) own(k, s);
      };
    function deco(n: Node, c: Env, go: (d: Node) => number | void): number {
      const d = F(n, "definition") ?? kids(n).at(-1)!,
        s =
          go(d) ??
          (ctx.isFn(d) && fnAt(d)
            ? (() => {
                const q = slot(fnAt(d)!.name, file, here(d), "함수");
                give(q, fnO(fnAt(d)!));
                return q;
              })()
            : -1);
      for (const x of kids(n))
        if (/decorator|annotation/.test(x.type)) {
          const e = kids(x)[0],
            q = e ? exAt(e, c) : -1;
          if (q >= 0) invoke(x, q, [{ s }], c, cut(x.text, 40), here(d));
        }
      return s;
    }
    function ex(n: Node, c: Env): number {
      const s = ex0(n, c);
      last.set(n.id, s);
      return s;
    }
    function ex0(n: Node, c: Env): number {
      const t = n.type;
      if (V.skip.test(t) && !/^type_identifier$/.test(t)) return -1;
      if (/^(this|self|super)$/.test(t)) {
        const s = slot(t, file, here(n));
        if (t === "super") edge(c.parent ?? -1, s);
        else if (c.self !== undefined) edge(c.self, s);
        return s;
      }
      if (V.id.test(t)) return use(n, c);
      if (ctx.isFn(n)) {
        const g = fnAt(n),
          s = func(n, c);
        const nm = F(n, "name");
        if (g?.named && nm && c.sc.vars.has(g.name) && !/arrow|lambda|closure|_expression|literal/.test(t))
          edge(s, define(g.name, c, nm));
        else if (n.type === "function_body" && g?.named) edge(s, define(g.name, c, n));
        return s;
      }
      if (V.cls.test(t)) return klass(n, c);
      if (/decorated/.test(t)) return deco(n, c, (d) => ex(d, c));
      if (V.str.test(t)) {
        const s = S1(n, "글자");
        for (const x of kids(n))
          if (/interpolation|substitution/.test(x.type)) for (const q of many(kids(x), c)) edge(q, s, 1);
        literal(n, s, c);
        return s;
      }
      if (/(number|integer|float|int|decimal|true|false|null|none|nil|undefined|regex|char)(_literal)?$/i.test(t))
        return S1(n, "글자");
      if (V.call.test(t) || V.make.test(t)) {
        const o = F(n, "object", "receiver"),
          nm = F(n, "name", "method"),
          f = F(n, "function", "constructor") ?? (!o && !nm ? (F(n, "type") ?? kids(n)[0]) : null),
          a = F(n, "arguments") ?? kids(n).find((x) => /argument/.test(x.type));
        let fs: number,
          recv = -1,
          at0 = here(n);
        if (f) {
          fs = f.type === "type_identifier" ? index(f, use(f, c)) : exAt(f, c);
          recv = S[fs]?.base ?? -1;
          at0 = S[fs]?.p ?? at0;
        } else if (o && nm) {
          recv = exAt(o, c);
          fs = slot(cut(`${o.text}.${nm.text}`), file, here(nm), "항목");
          load(recv, nm.text, fs);
          index(nm, fs, true);
          S[fs].base = recv;
          S[fs].key = nm.text;
          at0 = here(nm);
        } else fs = nm ? use(nm, c) : -1;
        return invoke(
          n,
          fs,
          a && !V.str.test(a.type) ? args(a, c) : a ? [{ s: exAt(a, c) }] : [],
          c,
          (f ?? nm ?? n).text,
          at0,
          recv,
        );
      }
      if (/^jsx_(self_closing_element|opening_element)$/.test(t)) {
        const nm = F(n, "name"),
          o = object(cut(n.text), file, here(n)),
          p = slot(cut(n.text), file, here(n));
        give(p, o);
        for (const x of kids(n))
          if (/jsx_attribute/.test(x.type)) {
            const [k, v] = kids(x);
            if (v) edge(exAt(v, c), field(o, k.text));
          } else if (x.id !== nm?.id) exAt(x, c);
        return invoke(
          n,
          nm && /^[A-Z]/.test(nm.text) ? exAt(nm, c) : -1,
          [{ s: p }],
          c,
          `<${nm?.text ?? ""}>`,
          here(n),
        );
      }
      if (V.mem.test(t) && !(t === "scoped_identifier" && !F(n, "path"))) {
        const [o, k] = parts(n);
        if (!k) return many(kids(n), c)[0] ?? -1;
        return member(o, k, n, c);
      }
      if (V.sub.test(t)) {
        const [o, k] = parts(n);
        return k ? member(o, k, n, c) : exAt(o, c);
      }
      if (V.obj.test(t)) {
        const o = object(cut(n.text, 40), file, here(n)),
          s = S1(n, "객체");
        give(s, o);
        const d: Env = { ...c, self: s },
          tn = F(n, "type", "name");
        if (tn && /type_identifier|identifier/.test(tn.type)) {
          const k = [...classes.keys()].find((x) => x === `${file}#${tn.text}`);
          if (k)
            O[o].parent = (() => {
              const q = slot(tn.text, file, here(tn));
              give(q, classes.get(k)!);
              return q;
            })();
        }
        for (const x of kids(F(n, "body") ?? n)) {
          if (x.id === tn?.id) continue;
          if (/spread|splat|base_field/.test(x.type)) {
            const q = exAt(kids(x)[0], c);
            if (q >= 0) {
              spreads[q].push(o);
              for (const y of [...pts[q]]) copyInto(y, o);
              (O[o].rest ??= []).push(q);
              edge(q, s, 1);
            }
            continue;
          }
          if (ctx.isFn(x)) {
            const g = fnAt(x),
              q = func(x, d, s);
            if (g) {
              edge(q, field(o, g.name));
              declared(x, g, q);
            }
            continue;
          }
          const short0 = /shorthand/.test(x.type),
            k =
              F(x, "key", "field", "name") ??
              (short0
                ? V.id.test(x.type)
                  ? x
                  : kids(x)[0]
                : /pair|keyed|initializer/.test(x.type)
                  ? kids(x)[0]
                  : null);
          if (!k) {
            const q = exAt(x, c);
            edge(q, field(o, "[]"));
            edge(q, s, 1);
            continue;
          }
          const v = short0 ? k : (F(x, "value") ?? kids(x).at(-1)!),
            q = short0 ? use(k, c) : exAt(v, d),
            nm = keyName(k);
          if (V.str.test(k.type)) exAt(k, c);
          if (/computed/.test(k.type)) many(kids(k), c);
          edge(q, field(o, nm));
          edge(q, s, 1);
          const m = slot(nm, file, here(k));
          index(k, m, true);
          own(k, q);
          for (const y of S[m].syms ?? []) edge(q, y);
        }
        return s;
      }
      if (V.arr.test(t)) {
        const l = kids(n);
        if (t === "expression_list" && l.length === 1) return exAt(l[0], c);
        const o = object(cut(n.text, 40), file, here(n)),
          s = S1(n, "목록");
        give(s, o);
        for (const x of l)
          if (x.type !== "selector") {
            if (/spread|splat/.test(x.type)) {
              const q = exAt(kids(x)[0], c);
              load(q, "[]", field(o, "[]"));
              edge(q, s, 1);
            } else {
              const q = exAt(x, c);
              edge(q, field(o, "[]"));
              edge(q, s, 1);
            }
          }
        return s;
      }
      if (V.same.test(t)) {
        const s = many(
          kids(n).filter((x) => !V.skip.test(x.type)),
          c,
        );
        if (/await/.test(t) && s[0] >= 0) waits.push({ s: s[0], file, p: here(n) } as Wait);
        return s[0] ?? -1;
      }
      if (V.tern.test(t) || /^(if_expression|match_expression)$/.test(t)) {
        const s = S1(n),
          q = F(n, "condition"),
          py = !q && t === "conditional_expression",
          l = kids(n);
        l.forEach((x, i) => {
          if (x.type === "selector") return;
          const v = exAt(x, c);
          if (py ? i !== 1 : x.id !== q?.id) edge(v, s);
        });
        return s;
      }
      if (V.bin.test(t)) {
        const s = S1(n, "계산"),
          keep = /(\|\||\?\?|&&)|\b(or|and)\b/.test(
            F(n, "operator")?.text ??
              (kids(n).length === 2
                ? n.text.slice(kids(n)[0].endIndex - n.startIndex, kids(n)[1].startIndex - n.startIndex)
                : ""),
          );
        for (const q of many(kids(n), c)) edge(q, s, keep ? 0 : 1);
        return s;
      }
      if (V.assign.test(t) || V.aug.test(t)) {
        const l = F(n, "left", "name"),
          r = F(n, "right", "value");
        if (!l || !r) {
          many(kids(n), c);
          return -1;
        }
        const ls = t === "expression_list" ? [] : kids(l),
          rs = /expression_list|pattern_list|tuple/.test(r.type) ? kids(r) : [];
        if (/_list|tuple/.test(l.type) && rs.length === ls.length && rs.length > 1) {
          const v = many(rs, c);
          ls.forEach((x, i) => bind(x, v[i], c, n));
          return -1;
        }
        let s = exAt(r, c);
        if (V.aug.test(t)) {
          const m = S1(n, "계산");
          edge(s, m, /(\|\||\?\?|&&)=/.test(n.text) ? 0 : 1);
          edge(exAt(l, c), m, 1);
          s = m;
        }
        if (/_list|tuple/.test(l.type) && ls.length > 1 && !/pattern/.test(l.type))
          for (const x of ls) bind(x, s, c, n);
        else bind(l, s, c, n);
        return s;
      }
      if (V.decl.test(t)) {
        const v = F(n, "value") ?? (t === "initialized_identifier" ? kids(n)[1] : null),
          p = FA(n, "name");
        if (!v) return -1;
        const s = exAt(v, c),
          l = p.length ? p : [F(n, "pattern") ?? kids(n)[0]];
        for (const x of l) bind(x, s, c, n);
        return s;
      }
      if (V.each.test(t)) {
        const l = F(n, "left", "name", "pattern"),
          r = F(n, "right", "value");
        if (l && r) {
          const s = exAt(r, c),
            q = slot(cut(`${r.text}의 하나`), file, here(l));
          load(s, "[]", q);
          edge(s, q, 1);
          bind(l, q, c);
        }
        many(
          kids(n).filter((x) => x.id !== l?.id && x.id !== r?.id),
          c,
        );
        return -1;
      }
      if (/^(catch_clause|except_clause)$/.test(t)) {
        const p = F(n, "parameter");
        if (p) bind(p, slot("잡은 오류", file, here(p)), c);
        many(
          kids(n).filter((x) => x.id !== p?.id),
          c,
        );
        return -1;
      }
      if (V.ret.test(t)) {
        for (const q of many(kids(n), c)) if (c.sc.fn && !c.sc.fn.top) edge(q, c.sc.fn.ret, 0);
        return -1;
      }
      if (V.stmt.test(t) && !/^(template_substitution|interpolation)$/.test(t)) {
        many(kids(n), c);
        return -1;
      }
      const l = many(kids(n), c);
      if (!l.length) return -1;
      const s = S1(n, "계산");
      for (const q of l) edge(q, s, 1);
      return s;
    }
    const g0 = R.fns[0],
      sc = scope(g0, null);
    fnO(g0);
    collect(root, sc);
    many(kids(root), { sc });
    // 쓰는 자리마다 실제로 닿는 대입만 이음. 안쪽 함수에서 쓰거나 고치는 변수는 언제 실행될지 몰라 모두 이음
    const by = new Map<Var, typeof uses>();
    for (const u of uses) by.set(u.v, [...(by.get(u.v) ?? []), u]);
    for (const [v, us] of by) {
      const near = us.filter((u) => u.c.sc === v.sc && !v.wide && v.defs.length > 1),
        far = us.filter((u) => !near.includes(u));
      for (const u of far) for (const d of v.defs) edge(d.s, u.s);
      if (!near.length) continue;
      const ua = near.map((u) => [u, ctx.at(file, u.p)] as const),
        defAt = new Set(v.defs.filter((d) => !d.entry).map((d) => d.atom)),
        got = new Set<(typeof uses)[number]>();
      for (const d of v.defs) {
        const start = d.entry ? v.sc.fn.entry : d.atom;
        if (!start) {
          for (const u of near) (edge(d.s, u.s), got.add(u));
          continue;
        }
        for (const [u, a] of ua) if (a === start && !d.entry && cmp(u.p, d.end) >= 0) (edge(d.s, u.s), got.add(u));
        const seen = new Set<Atom>(),
          q = start.out.map((o) => o.to);
        while (q.length) {
          const x = q.pop()!;
          if (seen.has(x)) continue;
          seen.add(x);
          for (const [u, a] of ua)
            if (a === x && !(defAt.has(x) && v.defs.some((e) => e.atom === x && cmp(u.p, e.end) >= 0)))
              (edge(d.s, u.s), got.add(u));
          if (!defAt.has(x)) q.push(...x.out.map((o) => o.to));
        }
      }
      for (const u of near) if (!got.has(u)) for (const d of v.defs) edge(d.s, u.s);
    }
  }
  for (const f of ctx.files) if (ctx.file(f)) walkFile(f);
  run();
  // 어떤 객체인지 모르는 항목은 색인이 아는 선언(타입의 항목)으로 이음
  for (const L of LOD) if (!pts[L.o].size) for (const s of [L.r]) for (const y of S[s].syms ?? []) edge(y, s);
  run();
  for (const c of C) if (!c.fns.size && c.f >= 0 && !pts[c.f].size) for (const y of S[c.f].syms ?? []) edge(y, c.f);
  run();
  // 담아 두었다가 나중에 기다리는(await) 결과: 그 결과를 내는 함수가 끝나면 기다리던 줄로 돌아옴
  const retOf = new Map([...fnObj.keys()].map((g) => [g.ret, g])),
    sources = (s: number) => {
      const seen = new Set([s]),
        q = [s],
        got: Fn[] = [];
      for (const x of q) {
        if (retOf.has(x)) {
          got.push(retOf.get(x)!);
        }
        if (q.length < 3000) for (const [y, k] of into[x]) if (!k && !seen.has(y)) (seen.add(y), q.push(y));
      }
      return got;
    };
  for (const w of waits) w.sure = new Set(sources(w.s));
  const strict = new Map(C.map((c) => [c, new Set(c.fns)]));
  // 저장소 밖 함수: 속을 모르므로 넣은 값이 결과로 나온다고 보고, 여기서 새로 이어지는 것은 짐작으로만 침
  const outside = C.filter((c) => !c.fns.size && !c.to.size),
    fnsIn = (s: number): Fn[] =>
      s < 0
        ? []
        : [...pts[s]].flatMap((o) =>
            O[o].fn
              ? [O[o].fn!]
              : O[o].cls
                ? []
                : [...O[o].fields.values()].flatMap((f) => [...pts[f]].map((x) => O[x].fn!).filter(Boolean)),
          );
  const events = new Map(C.map((c) => [c, new Set<Fn>()])),
    later: Values["later"] = [];
  for (const c of outside) for (const a of c.args) for (const g of fnsIn(a.s)) events.get(c)!.add(g);
  for (const L of STO)
    if (!pts[L.o].size && !(L.syms ?? []).length)
      for (const o of pts[L.v] ?? []) if (O[o].fn) later.push({ file: L.at.file, p: L.at.p, fn: O[o].fn! });
  for (const c of outside) {
    edge(c.recv, c.r);
    for (const a of c.args) {
      edge(a.s, c.r);
      edge(a.s, c.recv, 1);
    }
    for (const g of events.get(c)!) {
      edge(g.ret, c.r);
      for (const p of g.params ?? []) {
        edge(c.recv, p.s);
        edge(c.recv, p.s, 1);
        if (c.recv >= 0) load(c.recv, "[]", p.s);
      }
    }
  }
  run();
  for (const L of LOD) {
    if (!pts[L.o].size || [...pts[L.o]].some((o) => O[o].rest)) edge(L.o, L.r, 1);
  }
  const maybe = new Map(
    outside.map((c) => [c, new Set(c.args.flatMap((a) => fnsIn(a.s)).filter((g) => !events.get(c)!.has(g)))]),
  ); // 밖을 거친 값에서 새로 나온 콜백은 짐작
  for (const w of waits) w.fns = new Set(sources(w.s));
  const thens: Values["thens"] = [];
  for (const c of outside)
    if (c.recv >= 0 && events.get(c)!.size)
      for (const g of sources(c.recv)) for (const h of events.get(c)!) if (h !== g) thens.push([g, h]);
  return { waits, thens, S, O, C, lits, out, into, pts, strict, events, maybe, later, LOD, STO };
}

// 자리 a에서 값이 닿는 모든 자리와, 거기까지의 길. back이면 거꾸로(어디서 왔는지). stop이 참인 자리에서는 더 가지 않음
export function reach(
  V: Pick<Values, "into" | "out">,
  from: number[],
  {
    back = false,
    stop = null,
    max = 4000,
  }: { back?: boolean; stop?: ((s: number) => unknown) | null; max?: number } = {},
) {
  const E = back ? V.into : V.out,
    prev = new Map<number, Link | null>(from.map((s) => [s, null])),
    q = [...from];
  for (let i = 0; i < q.length && prev.size < max; i++) {
    if (i >= from.length && stop?.(q[i])) continue;
    for (const [b, k] of E[q[i]]) if (!prev.has(b)) (prev.set(b, [q[i], k]), q.push(b));
  }
  return {
    has: (s: number) => prev.has(s),
    all: prev,
    path: (s: number) => {
      const p: number[] = [];
      for (let x: number | null | undefined = s; x !== undefined && x !== null; x = prev.get(x)?.[0]) p.push(x);
      return back ? p : p.reverse();
    },
  };
}
