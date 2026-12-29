// 결과 화면의 자료(D, V)로 찾기와 질의에 쓸 것을 만듭니다. system.html과 ask.mjs가 같은 코드를 씁니다. 외부 라이브러리를 쓰지 않습니다.
//   docs(D, V)  → 찾을 것 목록 [{ k: 화면 주소, kind, title, sub, body, mean: 뜻을 잴 글(없으면 글자로만 찾음) }]
//   words(docs) → 글자로 찾기(BM25). 이름은 cartTotal → cart, total처럼 나누고 한글은 두 글자씩 겹쳐 봄
//   near(vecs, q) → 뜻으로 찾기(코사인). mix(...) → 두 순위를 합침(RRF). 글자가 일부만 맞은 것은 적게 셈
//   world(D, V) → cypher.mts가 읽을 그래프
const COMMENT = /^\s*(\/\/|\/\*|\*|#|--|"""|''')/;
export function docs(D, V) {
  const X = V.x,
    out = [],
    say = Object.fromEntries(D.folders.map((f) => [f.id, f.say])),
    at = {},
    cell = Object.fromEntries(D.nodes.map((n) => [n.id, n])),
    T = D.tasks;
  if (X) for (const f of X.folders) for (const i of f.files) at[i] = f.id;
  for (const n of D.nodes) {
    const t = (n.tasks ?? []).map((x) => `${x} ${T[x]?.title ?? ""}`.trim()).join(", "),
      d = [n.title, n.sub, n.detail].filter(Boolean).join(". ");
    out.push({
      k: `n:${n.id}`,
      kind: "칸",
      title: n.title,
      sub: t || D.phases.find((p) => p.id === n.phase)?.title || "",
      body: `${d} ${t}`,
      mean: `${d}. ${t}`,
    });
  }
  for (const [id, t] of Object.entries(T)) {
    const n = D.nodes.find((x) => x.tasks?.includes(id));
    if (n)
      out.push({
        k: `n:${n.id}`,
        kind: "작업",
        title: `${id} ${t.title}`.trim(),
        sub: t.v,
        body: `${t.say} ${t.note} ${t.diff ? Object.values(t.diff).join(" ") : ""}`,
        mean: `${t.title}. ${t.say || t.note}`,
      });
  }
  for (const f of D.folders)
    out.push({ k: `g:${f.id}`, kind: "폴더", title: f.id, sub: f.say, body: f.say, mean: `${f.id}. ${f.say}` });
  if (!X) return out;
  X.files.forEach((f, i) =>
    out.push({
      k: `f:${f}`,
      kind: "파일",
      title: f.split("/").pop(),
      sub: f,
      body: f,
      tool: !!X.folders.find((g) => g.id === at[i])?.tool,
    }),
  );
  const src = {},
    line = (i) => (src[i] ??= (X.src?.[i] ?? "").split(/\r?\n/)),
    tool = new Set(X.folders.filter((f) => f.tool).map((f) => f.id));
  X.fns.forEach((f, i) => {
    const s = line(f.f),
      body = s.slice(f.a - 1, f.b),
      c = [];
    for (let j = f.a - 2; j >= 0 && c.length < 8 && COMMENT.test(s[j]); j--)
      c.unshift(s[j].replace(/^[\s/*#"'-]+|[\s*/"']+$/g, ""));
    const cells = (f.cells ?? [])
        .map((x) => cell[x]?.title)
        .filter(Boolean)
        .join(", "),
      note = c.filter(Boolean).join(" ");
    out.push({
      k: `x:${X.files[f.f]}#${f.n}:${f.a}`,
      kind: "함수",
      title: f.n,
      sub: `${X.files[f.f]}:${f.a}`,
      note,
      fn: i,
      tool: tool.has(at[f.f]),
      body: `${note} ${cells} ${body.join("\n")}`,
      mean: `${split(f.n).join(" ").toLowerCase()}. ${split(X.files[f.f].replace(/\.\w+$/, ""))
        .join(" ")
        .toLowerCase()}. ${say[at[f.f]] ?? ""}. ${note}\n${body
        .map((l) => l.trim())
        .join(" ")
        .slice(0, 220)}`,
    });
  });
  for (const r of D.routes ?? []) {
    const e = r.in[0] ?? r.out[0];
    if (e) out.push({ k: `l:${e}`, kind: "API", title: r.path, sub: e, body: r.path });
  }
  for (const p of V.wiki ?? [])
    if (!/^folder-/.test(p.id)) out.push({ k: `w:${p.id}`, kind: "위키", title: p.title, sub: "", body: p.md });
  return out;
}
const split = (s) => s.match(/\p{Lu}+(?!\p{Ll})|\p{Lu}?\p{Ll}+|\p{Lo}+|\d+/gu) ?? [];
export function tokens(s) {
  const o = [];
  for (const w of String(s).match(/[\p{L}\p{N}]+/gu) ?? []) {
    const p = split(w);
    for (const x of p) {
      if (/^\p{Lo}+$/u.test(x)) {
        const c = [...x];
        if (c.length < 2) o.push(x);
        for (let i = 0; i + 1 < c.length; i++) o.push(c[i] + c[i + 1]);
      } else o.push(x.toLowerCase());
    }
    if (p.length > 1) o.push(w.toLowerCase());
  }
  return o;
}
function field(texts) {
  const post = new Map(),
    len = [];
  texts.forEach((t, i) => {
    const c = new Map();
    const l = tokens(t);
    len.push(l.length);
    for (const w of l) c.set(w, (c.get(w) ?? 0) + 1);
    for (const [w, n] of c) {
      const p = post.get(w);
      p ? p.push([i, n]) : post.set(w, [[i, n]]);
    }
  });
  return { post, len, avg: len.reduce((a, b) => a + b, 0) / (len.length || 1) || 1, n: texts.length };
}
export function words(list) {
  const F = [
      [field(list.map((d) => `${d.title} ${d.note ?? ""}`)), 2.5],
      [field(list.map((d) => `${d.sub} ${d.body}`)), 1],
    ],
    low = list.map((d) => d.title.toLowerCase());
  return (q) => {
    const s = new Map(),
      hits = new Map(),
      ws = [...new Set(tokens(q))],
      full = q.trim().toLowerCase();
    for (const w of ws) {
      const got = new Set();
      for (const [f, k] of F) {
        const p = f.post.get(w);
        if (!p) continue;
        const idf = Math.log(1 + (f.n - p.length + 0.5) / (p.length + 0.5));
        for (const [i, n] of p) {
          s.set(i, (s.get(i) ?? 0) + k * idf * ((n * 2.2) / (n + 1.2 * (0.25 + (0.75 * f.len[i]) / f.avg))));
          got.add(i);
        }
      }
      for (const i of got) hits.set(i, (hits.get(i) ?? 0) + 1);
    }
    if (full)
      low.forEach((t, i) => {
        if (t.includes(full)) s.set(i, (s.get(i) ?? 0) + (t === full ? 60 : t.startsWith(full) ? 25 : 12));
      });
    return [...s]
      .map(([i, v]) => ({
        i,
        c: low[i].includes(full) ? 1 : (hits.get(i) ?? 0) / (ws.length || 1),
        s: v * (0.4 + (0.6 * (hits.get(i) ?? ws.length)) / (ws.length || 1)) * (list[i].tool ? 0.6 : 1),
      }))
      .sort((a, b) => b.s - a.s || a.i - b.i);
  };
}
// 뜻: 문서마다 크기 1로 맞춘 벡터를 -127..127로 줄여 이어 둔 것
export const unpack = (b64) => {
  const s = atob(b64),
    a = new Int8Array(s.length);
  for (let i = 0; i < s.length; i++) a[i] = (s.charCodeAt(i) << 24) >> 24;
  return a;
};
export function near(vecs, q, rows, dim = q.length) {
  const o = [];
  for (let r = 0; r < rows.length; r++) {
    let d = 0,
      m = 0;
    for (let j = 0; j < dim; j++) {
      const v = vecs[r * dim + j];
      d += v * q[j];
      m += v * v;
    }
    o.push({ i: rows[r], s: d / (Math.sqrt(m) || 1) });
  }
  let n = 0;
  for (const x of q) n += x * x;
  n = Math.sqrt(n) || 1;
  for (const x of o) x.s /= n;
  return o.sort((a, b) => b.s - a.s || a.i - b.i);
}
export const meanRows = (list) => list.flatMap((d, i) => (d.mean ? [i] : []));
export function mix(w, m, list, n = 40, K = 10) {
  const s = new Map();
  w.slice(0, 100).forEach((x, r) => s.set(x.i, { i: x.i, s: (x.c ?? 1) ** 2 / (K + r), w: r + 1 }));
  (m ?? []).slice(0, 100).forEach((x, r) => {
    const o = s.get(x.i) ?? { i: x.i, s: 0 };
    o.s += (list[x.i].tool ? 0.6 : 1) / (K + r);
    o.m = r + 1;
    s.set(x.i, o);
  });
  return [...s.values()].sort((a, b) => b.s - a.s || a.i - b.i).slice(0, n);
}

// 그래프. 이름표는 영어와 한글 둘 다 됨
export const SCHEMA = {
  nodes: [
    ["Function", "함수", "name, file, line, endLine, lines, conditions, start, tool"],
    ["File", "파일", "name, path, functions, tool"],
    ["Folder", "폴더", "name, say, area, tool"],
    ["Cell", "칸", "name, id, kind, phase"],
    ["Task", "작업", "name, id, verdict"],
    ["Api", "경로", "name"],
    ["Signal", "신호", "name, key"],
  ],
  rels: [
    ["CALLS", "함수 → 함수. how(직접, 값, 사건), line"],
    ["CONTAINS", "폴더 → 파일 → 함수"],
    ["USES", "폴더 → 폴더"],
    ["NEXT", "칸 → 칸. label, proved(코드에서 확인), event"],
    ["CODE", "칸 → 함수, 작업 → 함수"],
    ["DOES", "칸 → 작업"],
    ["SENDS", "함수 → API, 신호"],
    ["RECEIVES", "함수 → API, 신호"],
  ],
};
export function world(D, V) {
  const nodes = [],
    rels = [],
    by = new Map(),
    X = V.x,
    node = (k, l, props) => {
      const n = { id: k, labels: l, props };
      nodes.push(n);
      if (!by.has(k)) by.set(k, n);
      return n;
    },
    rel = (type, a, b, props = {}) => {
      if (a && b) rels.push({ type, a, b, props });
    };
  const H = { decision: "판단", stop: "멈춤", start: "시작", end: "끝", external: "외부", process: "처리" };
  for (const [id, t] of Object.entries(D.tasks))
    node(`t:${id}`, ["Task", "작업"], { name: t.title, id, verdict: t.v || null });
  for (const n of D.nodes) {
    const c = node(`n:${n.id}`, ["Cell", "칸"], {
      name: n.title,
      id: n.id,
      kind: H[n.kind] ?? n.kind,
      phase: D.phases.find((p) => p.id === n.phase)?.title ?? null,
    });
    for (const t of n.tasks ?? []) rel("DOES", c, by.get(`t:${t}`));
  }
  for (const e of D.edges)
    rel("NEXT", by.get(`n:${e.from}`), by.get(`n:${e.to}`), {
      label: e.label || null,
      proved: !e.inferred,
      event: !!e.event,
    });
  const F = Object.fromEntries((X?.folders ?? []).map((f) => [f.id, f]));
  for (const f of D.folders)
    node(`g:${f.id}`, ["Folder", "폴더"], {
      name: f.id,
      say: f.say || null,
      area: F[f.id]?.area ?? null,
      tool: !!F[f.id]?.tool,
    });
  for (const f of D.folders) for (const u of f.uses) rel("USES", by.get(`g:${f.id}`), by.get(`g:${u}`));
  if (!X) return { nodes, rels };
  const tool = {},
    count = {};
  for (const f of X.folders) for (const i of f.files) tool[i] = [f.id, !!f.tool];
  for (const f of X.fns) count[f.f] = (count[f.f] ?? 0) + 1;
  const files = X.files.map((p, i) => {
    const n = node(`f:${p}`, ["File", "파일"], {
      name: p.split("/").pop(),
      path: p,
      functions: count[i] ?? 0,
      tool: tool[i]?.[1] ?? false,
    });
    if (tool[i]) rel("CONTAINS", by.get(`g:${tool[i][0]}`), n);
    return n;
  });
  const fns = X.fns.map((f) => {
    const n = node(`x:${X.files[f.f]}#${f.n}:${f.a}`, ["Function", "함수"], {
      name: f.n,
      file: X.files[f.f],
      line: f.a,
      endLine: f.b,
      lines: f.b - f.a + 1,
      conditions: f.c,
      start: !!f.start,
      tool: tool[f.f]?.[1] ?? false,
    });
    rel("CONTAINS", files[f.f], n);
    for (const c of new Set(f.cells ?? [])) rel("CODE", by.get(`n:${c}`), n);
    return n;
  });
  for (const [a, b, k, line] of X.calls) rel("CALLS", fns[a], fns[b], { how: ["직접", "값", "사건"][k], line });
  const per = {};
  X.fns.forEach((f, i) => (per[X.files[f.f]] ??= []).push(i));
  const at = (e) => {
      const m = /^(.+?):(\d+)(?:-(\d+))?$/.exec(e);
      if (!m) return null;
      let best = null;
      for (const i of per[m[1]] ?? []) {
        const f = X.fns[i];
        if (f.a <= +m[2] && f.b >= +m[2] && (best === null || f.b - f.a <= X.fns[best].b - X.fns[best].a)) best = i;
      }
      return best === null ? null : fns[best];
    },
    once = (l) => [...new Set(l.map(at).filter(Boolean))];
  for (const [id, t] of Object.entries(D.tasks)) for (const f of once(t.ev)) rel("CODE", by.get(`t:${id}`), f);
  for (const r of D.routes ?? []) {
    const n = node(`a:${r.path}`, ["Api", "경로"], { name: r.path });
    for (const f of once(r.in)) rel("RECEIVES", f, n);
    for (const f of once(r.out)) rel("SENDS", f, n);
  }
  for (const s of D.signals ?? []) {
    const n = node(`s:${s.key}:${s.value}`, ["Signal", "신호"], { name: s.value, key: s.key });
    for (const f of once(s.in)) rel("RECEIVES", f, n);
    for (const f of once(s.out)) rel("SENDS", f, n);
  }
  return { nodes, rels };
}
