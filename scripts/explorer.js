// 코드 탐색 그림. build-view.mjs가 system.html 안에 그대로 넣습니다. 인터넷도 외부 라이브러리도 쓰지 않습니다.
// 폴더 상자를 펼치면 파일이, 파일을 펼치면 함수가 안에 나옵니다. 상자는 끌어 옮길 수 있고 서로 밀어냅니다. 같은 자료면 처음 그림은 늘 같습니다.
// X = { files:[경로], fns:[{n,f,a,b,c}], calls:[[부르는 함수, 불리는 함수, 0 직접|1 값으로 넘김|2 사건, 줄]], folders:[{id,area,label,files:[번호]}], links:[{a,b,n}] }
//     links는 함수 자료가 없을 때만 씀
// 평면과 입체 두 가지로 봅니다. 자리 계산, 고르기, 끌기는 같고 입체의 높이와 그리기는 relief.js가 맡습니다.
function explorer(canvas, X, on) {
  const g = canvas.getContext("2d"),
    T = new Map(),
    still = matchMedia("(prefers-reduced-motion:reduce)").matches,
    open = new Set(),
    places = { flat: new Map(), relief: new Map() }; // 보기마다 상자 자리를 따로 기억
  const xid = (i) => `x:${X.files[X.fns[i].f]}#${X.fns[i].n}:${X.fns[i].a}`,
    add = (id, o) => {
      T.set(id, { id, kids: [], fns: [], ...o });
      if (o.up) T.get(o.up).kids.push(id);
      return T.get(id);
    };
  let mode = "flat",
    local = places.flat,
    turning = 0;
  const areas = [...new Set(X.folders.map((f) => f.area))];
  for (const f of X.folders) {
    add(`g:${f.id}`, { kind: "g", label: f.label, area: areas.indexOf(f.area), dim: !!f.tool });
    for (const i of f.files)
      add(`f:${X.files[i]}`, {
        kind: "f",
        label: X.files[i].split("/").pop(),
        area: areas.indexOf(f.area),
        up: `g:${f.id}`,
      });
  }
  const fnId = X.fns.map((f, i) => {
    const up = `f:${X.files[f.f]}`;
    if (!T.has(up)) return null;
    const id = xid(i);
    if (!T.has(id)) add(id, { kind: "x", label: f.n, area: T.get(up).area, up });
    T.get(id).fns.push(i);
    T.get(up).fns.push(i);
    T.get(T.get(up).up).fns.push(i);
    return id;
  });
  const roots = X.folders.map((f) => `g:${f.id}`),
    out = X.fns.map(() => []),
    into = X.fns.map(() => []);
  X.calls.forEach((c, i) => {
    out[c[0]].push(i);
    into[c[1]].push(i);
  });
  let kinds = new Set([0, 1, 2]),
    box = new Map(),
    edges = [],
    sel = null,
    mark = null,
    depth = 1,
    view = { x: 0, y: 0, z: 1 },
    hover = null,
    C = {},
    anim = 0,
    from = null;

  // 지금 보이는 상자와, 그 사이의 선
  const shown = (id) => {
    let top = id;
    for (let q = T.get(id); q; q = T.get(q.up)) if (q.up && !open.has(q.up)) top = q.up;
    return top;
  };
  function link() {
    const m = new Map(),
      put = (a, b, k, n) => {
        if (!a || !b || a === b) return;
        const key = `${a}>${b}`,
          e = m.get(key);
        if (e) {
          e.n += n;
          e.k = Math.min(e.k, k);
        } else m.set(key, { a, b, k, n });
      };
    if (X.fns.length) {
      const at = fnId.map((id) => id && shown(id));
      for (const c of X.calls) if (kinds.has(c[2])) put(at[c[0]], at[c[1]], c[2], 1);
    } else for (const l of X.links ?? []) put(`g:${l.a}`, `g:${l.b}`, 0, l.n);
    edges = [...m.values()];
  }

  // 자리: 안쪽 상자부터 크기를 정하고 바깥으로. 같은 층의 상자는 겹치지 않을 때까지 밀어냄
  const wide = (s, px) => {
      g.font = `650 ${px}px ${C.font}`;
      return g.measureText(s).width;
    },
    FS = { g: 15, f: 13, x: 12 };
  const inside = (id, up) => {
    for (let q = T.get(id)?.up; q; q = T.get(q).up) if (q === up) return true;
    return false;
  };
  const R3 = relief(g, { T, X, into, open, roots, FS, wide, inside, colors: () => C }),
    head = () => (mode === "relief" ? R3.head : 0);
  function push(l, ticks, pin) {
    for (let t = 0; t < ticks; t++) {
      let hit = false;
      for (let i = 0; i < l.length; i++)
        for (let j = i + 1; j < l.length; j++) {
          const a = l[i],
            b = l[j],
            dx = b.x - a.x || 0.01 * (j - i),
            dy = b.y - a.y || 0.01,
            ox = (a.w + b.w) / 2 + 12 - Math.abs(dx),
            front = mode === "relief" ? R3.gap((dy > 0 ? b : a).id) : 0,
            oy = (a.h + b.h) / 2 + 12 + front - Math.abs(dy);
          if (ox <= 0 || oy <= 0) continue;
          hit = true;
          const sx = ox < oy * 1.4,
            k = (sx ? Math.sign(dx) * ox : Math.sign(dy) * oy) * 0.52,
            ka = a.id === pin ? 0 : b.id === pin ? 2 : 1,
            kb = b.id === pin ? 0 : a.id === pin ? 2 : 1;
          if (sx) {
            a.x -= k * ka;
            b.x += k * kb;
          } else {
            a.y -= k * ka;
            b.y += k * kb;
          }
        }
      if (!hit) return true;
    }
    return false;
  }
  function place(ids, root) {
    const l = ids.map((id) => {
        const n = T.get(id);
        let w = wide(n.label, FS[n.kind]) + (n.kids.length ? 40 : 20),
          h = FS[n.kind] + 15;
        if (open.has(id)) {
          const s = place(n.kids);
          w = Math.max(w, s.w + 24);
          h = s.h + 46 + head();
        }
        return { id, w, h, ...(local.get(id) ?? {}) };
      }),
      at = new Map(l.map((n, i) => [n.id, i])),
      S = Math.sqrt(l.reduce((a, n) => a + (n.w + 26) * (n.h + 30), 0)) || 1,
      fresh = l.some((n) => n.x === undefined);
    if (fresh) {
      const links = [],
        deg = l.map(() => [0, 0]),
        seen = new Set(),
        of = X.fns.map(() => -1);
      for (const n of l) for (const i of T.get(n.id).fns) of[i] = at.get(n.id);
      const tie = (a, b) => {
        if (a < 0 || b < 0 || a === b || seen.has(`${a}>${b}`)) return;
        seen.add(`${a}>${b}`);
        links.push([a, b]);
        deg[a][1]++;
        deg[b][0]++;
      };
      if (X.fns.length)
        for (const i of l.flatMap((n) => T.get(n.id).fns)) for (const c of out[i]) tie(of[i], of[X.calls[c][1]]);
      else for (const e of X.links ?? []) tie(at.get(`g:${e.a}`) ?? -1, at.get(`g:${e.b}`) ?? -1);
      // 위: 남을 쓰는 쪽, 아래: 여러 곳에서 쓰는 쪽. 맨 바깥의 가로는 맨 앞 폴더별
      const W = S * 1.9,
        H = S * 0.72,
        ax = (n, i) =>
          (root ? ((T.get(n.id).area + 0.5) / areas.length) * W : W / 2) +
          Math.sin(i * 2.4) * W * (root ? 0.5 / areas.length : 0.42),
        ty = l.map((n, i) => {
          const [a, b] = deg[i];
          return a + b ? H * (0.06 + (0.88 * (a + 0.6)) / (a + b + 1.2)) : H * 0.97;
        });
      l.forEach((n, i) => {
        if (n.x === undefined) {
          n.x = ax(n, i);
          n.y = ty[i];
        }
      });
      for (let t = 0; t < 260; t++) {
        const c = 1 - t / 260;
        l.forEach((n, i) => {
          n.y += (ty[i] - n.y) * 0.06 * c;
          if (root) n.x += (((T.get(n.id).area + 0.5) / areas.length) * W - n.x) * 0.002 * c;
          else n.x += (W / 2 - n.x) * 0.01 * c;
        });
        for (const [a, b] of links) {
          const d = (l[b].x - l[a].x) * 0.004 * c;
          l[a].x += d;
          l[b].x -= d;
        }
        push(l, 1);
      }
    }
    push(l, 600);
    const x0 = Math.min(...l.map((n) => n.x - n.w / 2)),
      y0 = Math.min(...l.map((n) => n.y - n.h / 2)),
      x1 = Math.max(...l.map((n) => n.x + n.w / 2)),
      y1 = Math.max(...l.map((n) => n.y + n.h / 2));
    for (const n of l) {
      if (!root) {
        n.x -= x0;
        n.y -= y0;
      }
      local.set(n.id, { x: n.x, y: n.y });
      size.set(n.id, n);
    }
    return { w: x1 - x0, h: y1 - y0 };
  }
  const size = new Map(),
    settle = () => {
      box = new Map();
      const go = (ids, x, y, d) => {
          for (const id of ids) {
            const s = size.get(id),
              p = local.get(id),
              b = { id, x: x + p.x - s.w / 2, y: y + p.y - s.h / 2, w: s.w, h: s.h, d, open: open.has(id) };
            box.set(id, b);
            if (b.open) go(T.get(id).kids, b.x + (b.w - inner(id)) / 2, b.y + 36 + head(), d + 1);
          }
        },
        inner = (id) => {
          const k = T.get(id).kids.map((c) => [size.get(c), local.get(c)]);
          return Math.max(...k.map(([s, p]) => p.x + s.w / 2)) - Math.min(...k.map(([s, p]) => p.x - s.w / 2));
        };
      go(roots, 0, 0, 0);
      R3.sort(box);
    };
  function layout(keep) {
    const was = box,
      a = keep && was.get(keep),
      sx = a && a.x * view.z + view.x,
      sy = a && R3.up(a.y) * view.z + view.y;
    place(roots, true);
    settle();
    link();
    const b = keep && box.get(keep);
    if (a && b) {
      view.x = sx - b.x * view.z;
      view.y = sy - R3.up(b.y) * view.z;
    }
    tween(was);
  }
  // 바뀐 자리로 부드럽게
  function tween(was) {
    cancelAnimationFrame(anim);
    if (still || !was.size) {
      from = null;
      draw();
      return;
    }
    const start = new Map(
        [...box].map(([id, b]) => {
          let q = id;
          while (q && !was.has(q)) q = T.get(q).up;
          const o = was.get(id) ?? was.get(q);
          return [id, o ?? b];
        }),
      ),
      t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, Math.max(0, (t - t0) / 320)),
        e = 1 - (1 - k) ** 3;
      from = k < 1 ? { start, e } : null;
      draw();
      if (k < 1) anim = requestAnimationFrame(step);
    };
    anim = requestAnimationFrame(step);
  }
  const now = (id) => {
    const b = box.get(id);
    if (!from) return b;
    const s = from.start.get(id),
      m = (k) => s[k] + (b[k] - s[k]) * from.e;
    return { ...b, x: m("x"), y: m("y"), w: m("w"), h: m("h") };
  };

  // 고른 상자에서 이어지는 상자. 쓰는 쪽과 쓰이는 쪽을 따로 셈
  function near() {
    if (mark) return mark;
    if (!sel || !box.has(shown(sel))) return null;
    const s = shown(sel),
      inS = (id) => {
        for (let q = id; q; q = T.get(q).up) if (q === s) return true;
        return false;
      },
      lv = new Map(),
      use = new Set(),
      used = new Set(),
      walk = (dir, set) => {
        let l = [...box.keys()].filter(inS);
        const seen = new Set(l);
        for (let d = 1; d <= depth; d++) {
          const n = [];
          edges.forEach((e, i) => {
            const [a, b] = dir ? [e.a, e.b] : [e.b, e.a];
            if (l.includes(a)) {
              if (!inS(b) || !inS(a)) set.add(i);
              if (!seen.has(b)) {
                seen.add(b);
                n.push(b);
                if (!lv.has(b)) lv.set(b, d);
              }
            }
          });
          l = n;
        }
      };
    walk(true, use);
    walk(false, used);
    return { nodes: lv, use, used, self: s };
  }

  const css = () => {
    const s = getComputedStyle(document.documentElement),
      v = (n) => s.getPropertyValue(n).trim();
    C = {
      ink: v("--ink"),
      soft: v("--soft"),
      sheet: v("--sheet"),
      line: v("--main"),
      route: v("--route"),
      no: v("--no"),
      ok: v("--ok"),
      fill: [1, 2, 3, 0, 4, 5].map((i) => v(`--l${i}`)),
      edge: ["#4b88c4", "#8b6cc9", "#3f9a72", "#a98058", "#c06a85", "#73828c"],
      hot: ["#c23c15", "#d86a2b", "#e09a3e", "#d9bf5e"],
      font: getComputedStyle(document.body).fontFamily,
    };
  };
  function draw() {
    const R = devicePixelRatio || 1,
      W = canvas.clientWidth,
      H = canvas.clientHeight;
    if (canvas.width !== Math.round(W * R) || canvas.height !== Math.round(H * R)) {
      canvas.width = Math.round(W * R);
      canvas.height = Math.round(H * R);
    }
    g.setTransform(R, 0, 0, R, 0, 0);
    g.clearRect(0, 0, W, H);
    g.setTransform(R * view.z, 0, 0, R * view.z, R * view.x, R * view.y);
    const n = near(),
      z = view.z,
      solid = R3.amount > 0,
      seen = (b) =>
        b.x * z + view.x < W && (b.x + b.w) * z + view.x > 0 && b.y * z + view.y < H && (b.y + b.h) * z + view.y > 0,
      lit = (id) => !n || n.self === id || n.nodes.has(id) || inside(id, n.self);
    const P = new Map([...box.keys()].map((id) => [id, now(id)])),
      shape = (b) => {
        g.beginPath();
        g.roundRect(b.x, b.y, b.w, b.h, T.get(b.id).kind === "x" ? b.h / 2 : 9);
      };
    const paint = (b) => {
      const t = T.get(b.id),
        c = t.area % 6,
        lv = n?.nodes.get(b.id),
        hot = mark?.hot && lv !== undefined;
      if (!seen(b)) return;
      g.globalAlpha = lit(b.id) || (b.open && n) ? (t.dim && !n ? 0.55 : 1) : 0.16;
      shape(b);
      g.fillStyle = hot && !b.open ? C.hot[Math.min(3, lv)] : b.open ? C.fill[c] : C.sheet;
      if (b.open) g.globalAlpha *= 0.75;
      g.fill();
      if (!b.open && !hot) {
        g.fillStyle = C.fill[c];
        g.fill();
      }
      g.lineWidth = (b.id === n?.self ? 3.5 : hover === b.id ? 2.6 : 1.4) / Math.max(0.55, Math.min(1, z));
      g.strokeStyle = b.id === n?.self ? C.ink : C.edge[c];
      g.stroke();
      if (b.open) g.globalAlpha /= 0.75;
      const px =
        b.open && t.kind === "g"
          ? Math.max(FS.g, Math.min(12 / z, ((b.w - 40) / Math.max(1, wide(t.label, 100))) * 100))
          : FS[t.kind];
      if (px * z > 4.5) {
        g.fillStyle = hot && !b.open ? "#fff" : C.ink;
        g.font = `${b.open ? 750 : 650} ${px}px ${C.font}`;
        g.textBaseline = "middle";
        g.textAlign = "left";
        g.fillText(t.label, b.x + 10, b.open ? b.y + Math.max(18, px * 0.75) : b.y + b.h / 2 + 1);
        if (t.kids.length) {
          g.font = `700 ${FS[t.kind] + 1}px ${C.font}`;
          g.textAlign = "right";
          g.fillStyle = hot && !b.open ? "#fff" : C.soft;
          g.fillText(b.open ? "−" : "+", b.x + b.w - 9, b.open ? b.y + 18 : b.y + b.h / 2 + 1);
        }
      }
    };
    if (solid) R3.boxes({ now: (id) => P.get(id), near: n, hot: mark?.hot, hover, view, W, H });
    else for (const b of P.values()) if (b.open) paint(b);
    const edgeOf = (a, b) => {
      const ax = a.x + a.w / 2,
        ay = a.y + a.h / 2,
        bx = b.x + b.w / 2,
        by = b.y + b.h / 2,
        mx = (ax + bx) / 2 + (by - ay) * 0.1,
        my = (ay + by) / 2 - (bx - ax) * 0.1,
        cut = (r, cx, cy) => {
          const dx = mx - cx,
            dy = my - cy,
            k = Math.min((r.w / 2 + 3) / Math.abs(dx || 0.01), (r.h / 2 + 3) / Math.abs(dy || 0.01), 1);
          return [cx + dx * k, cy + dy * k];
        };
      return [cut(a, ax, ay), [mx, my], cut(b, bx, by)];
    };
    edges.forEach((e, i) => {
      const a = P.get(e.a),
        b = P.get(e.b);
      if (!a || !b) return;
      const use = n?.use?.has(i),
        used = n?.used?.has(i),
        on = use || used;
      if (n && !on) return;
      const [p, m, q] = solid ? R3.arc(a, b) : edgeOf(a, b);
      g.globalAlpha = on ? 0.95 : Math.max(0.1, Math.min(0.34, 60 / edges.length));
      g.strokeStyle = g.fillStyle = use ? C.route : used ? C.no : C.line;
      g.lineWidth = (on ? 2 : 1 + Math.min(1.6, Math.log2(e.n) * 0.25)) / Math.max(0.5, Math.min(1, z));
      g.setLineDash(e.k === 2 ? [7, 5] : []);
      g.beginPath();
      g.moveTo(...p);
      g.quadraticCurveTo(...m, ...q);
      g.stroke();
      g.setLineDash([]);
      if (on || edges.length < 900) {
        const t = Math.atan2(q[1] - m[1], q[0] - m[0]),
          s = (on ? 9 : 6) / Math.max(0.6, Math.min(1, z));
        g.beginPath();
        g.moveTo(...q);
        g.lineTo(q[0] - s * Math.cos(t - 0.4), q[1] - s * Math.sin(t - 0.4));
        g.lineTo(q[0] - s * Math.cos(t + 0.4), q[1] - s * Math.sin(t + 0.4));
        g.fill();
      }
    });
    if (!solid) for (const b of P.values()) if (!b.open) paint(b);
    g.globalAlpha = 1;
  }
  // 바뀌는 도중에 만지면 바로 끝낸 모습으로
  const stopTurn = () => {
    cancelAnimationFrame(turning);
    R3.amount = mode === "relief" ? 1 : 0;
  };
  // 화면에서 차지하는 자리. 입체면 높이까지
  const seenAt = (b) => (R3.amount ? R3.bounds(b) : b);
  const fit = (ids) => {
    stopTurn();
    const l = (ids ?? [...box.keys()])
      .map((i) => box.get(i))
      .filter(Boolean)
      .map(seenAt);
    if (!l.length) return;
    const x = Math.min(...l.map((b) => b.x)),
      y = Math.min(...l.map((b) => b.y)),
      w = Math.max(...l.map((b) => b.x + b.w)) - x,
      h = Math.max(...l.map((b) => b.y + b.h)) - y,
      W = canvas.clientWidth,
      H = canvas.clientHeight;
    view.z = Math.max(0.05, Math.min(ids ? 1.3 : 1.6, (W - 40) / w, (H - 40) / h));
    view.x = (W - w * view.z) / 2 - x * view.z;
    view.y = (H - h * view.z) / 2 - y * view.z;
    draw();
  };
  const zoom = (k, x = canvas.clientWidth / 2, y = canvas.clientHeight / 2) => {
    stopTurn();
    const z = Math.max(0.05, Math.min(3, view.z * k));
    view.x = x - ((x - view.x) * z) / view.z;
    view.y = y - ((y - view.y) * z) / view.z;
    view.z = z;
    draw();
  };
  const at = (e) => {
    const r = canvas.getBoundingClientRect(),
      x = (e.clientX - r.x - view.x) / view.z,
      y = (e.clientY - r.y - view.y) / view.z;
    if (R3.amount) return R3.hit(box, x, y);
    let hit = null;
    for (const b of box.values())
      if (x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h && (!hit || b.d > hit.d)) hit = b;
    return { hit, chip: hit && T.get(hit.id).kids.length && x > hit.x + hit.w - 26 && y < hit.y + 34 };
  };
  const toggle = (id) => {
    if (!T.get(id)?.kids.length) return;
    stopTurn();
    if (open.has(id)) {
      open.delete(id);
      for (const k of T.get(id).kids) open.delete(k);
    } else open.add(id);
    layout(id);
  };
  const reveal = (id) => {
    let add = false;
    for (let q = T.get(id)?.up; q; q = T.get(q).up)
      if (!open.has(q)) {
        open.add(q);
        add = true;
      }
    if (add) layout(id);
  };

  // 평면과 입체를 바꿈. 상자를 새 간격으로 다시 놓고 전체가 보이게 맞춤
  function turn(to) {
    if (to === mode) return;
    const a0 = R3.amount,
      v0 = { ...view };
    mode = to;
    local = places[to];
    const a1 = to === "relief" ? 1 : 0;
    R3.amount = a1;
    layout();
    fit();
    if (still) return;
    const v1 = { ...view },
      t0 = performance.now();
    const step = (t) => {
      const k = Math.min(1, Math.max(0, (t - t0) / 420)),
        e = 1 - (1 - k) ** 3;
      R3.amount = k < 1 ? a0 + (a1 - a0) * e : a1;
      for (const x of ["x", "y", "z"]) view[x] = v0[x] + (v1[x] - v0[x]) * e;
      draw();
      if (k < 1) turning = requestAnimationFrame(step);
    };
    turning = requestAnimationFrame(step);
  }

  // 끌기: 빈 곳이면 화면을, 상자면 그 상자를 옮김. 옆 상자는 밀려남
  let d = null;
  canvas.addEventListener("pointerdown", (e) => {
    if (e.button) return;
    stopTurn();
    const { hit, chip } = at(e);
    d = { x: e.clientX, y: e.clientY, hit, chip, moved: false, view: { ...view }, p: hit && { ...local.get(hit.id) } };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!d) {
      const h = at(e).hit?.id ?? null;
      if (h !== hover) {
        hover = h;
        canvas.style.cursor = h ? "pointer" : "grab";
        canvas.title = h ? h.slice(2) : "";
        draw();
      }
      return;
    }
    const dx = e.clientX - d.x,
      dy = e.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 5) return;
    d.moved = true;
    if (!d.hit || d.hit.open) {
      view.x = d.view.x + dx;
      view.y = d.view.y + dy;
    } else {
      const t = T.get(d.hit.id),
        sib = t.up ? T.get(t.up).kids : roots;
      local.set(d.hit.id, { x: d.p.x + dx / view.z, y: d.p.y + dy / view.z / R3.squash() });
      const l = sib.map((id) => ({ id, ...size.get(id), ...local.get(id) }));
      push(l, 6, d.hit.id);
      for (const n of l) local.set(n.id, { x: n.x, y: n.y });
      settle();
    }
    draw();
  });
  canvas.addEventListener("pointerup", (e) => {
    const s = d;
    d = null;
    if (!s) return;
    if (s.moved) {
      if (s.hit && !s.hit.open) layout(s.hit.id);
      return;
    }
    if (s.chip) toggle(s.hit.id);
    else on.pick(s.hit?.id ?? null);
  });
  canvas.addEventListener("pointercancel", () => {
    d = null;
  });
  canvas.addEventListener("dblclick", (e) => {
    const { hit, chip } = at(e);
    if (hit && !chip) toggle(hit.id);
  });
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const r = canvas.getBoundingClientRect();
      zoom(Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * 0.004), e.clientX - r.x, e.clientY - r.y);
    },
    { passive: false },
  );
  canvas.addEventListener("keydown", (e) => {
    stopTurn();
    const m = { ArrowLeft: [60, 0], ArrowRight: [-60, 0], ArrowUp: [0, 60], ArrowDown: [0, -60] }[e.key];
    if (m) {
      view.x += m[0];
      view.y += m[1];
      draw();
    } else if (e.key === "+" || e.key === "=") zoom(1.25);
    else if (e.key === "-") zoom(0.8);
    else if (e.key === "Enter" && sel) toggle(shown(sel));
    else return;
    e.preventDefault();
  });
  new ResizeObserver(() => draw()).observe(canvas);
  matchMedia("(prefers-color-scheme:dark)").addEventListener("change", () => {
    css();
    draw();
  });

  // 함수 단위 찾기: 길(부르는 방향으로 가장 짧은 것)과 영향(이 코드를 쓰는 모든 곳)
  const okCall = (c) => kinds.has(X.calls[c][2]);
  const path = (a, b) => {
    const A = T.get(a)?.fns ?? [],
      B = new Set(T.get(b)?.fns ?? []),
      prev = new Map(A.map((i) => [i, -1])),
      q = [...A];
    for (const i of q) {
      if (B.has(i) && prev.get(i) !== -1) {
        const p = [];
        for (let c = prev.get(i); c !== -1; c = prev.get(X.calls[c][0])) p.unshift(c);
        return p;
      }
      for (const c of out[i])
        if (okCall(c) && !prev.has(X.calls[c][1])) {
          prev.set(X.calls[c][1], c);
          q.push(X.calls[c][1]);
        }
    }
    return null;
  };
  const impact = (id, max = 99) => {
    const far = new Map((T.get(id)?.fns ?? []).map((i) => [i, 0])),
      q = [...far.keys()];
    for (const i of q)
      if (far.get(i) < max)
        for (const c of into[i])
          if (okCall(c) && !far.has(X.calls[c][0])) {
            far.set(X.calls[c][0], far.get(i) + 1);
            q.push(X.calls[c][0]);
          }
    return far;
  };
  function show(kind, arg) {
    mark = null;
    if (kind === "path") {
      for (const c of arg)
        for (const i of X.calls[c].slice(0, 2)) for (let q = T.get(fnId[i])?.up; q; q = T.get(q).up) open.add(q);
      layout();
      const ids = [...new Set(arg.flatMap((c) => X.calls[c].slice(0, 2).map((i) => fnId[i])))],
        ks = new Set(arg.map((c) => `${fnId[X.calls[c][0]]}>${fnId[X.calls[c][1]]}`));
      mark = {
        nodes: new Map(ids.map((i, k) => [i, k])),
        use: new Set(edges.flatMap((e, i) => (ks.has(`${e.a}>${e.b}`) ? [i] : []))),
      };
      fit(ids);
    } else if (kind === "impact") {
      const lv = new Map();
      for (const [i, n] of arg) {
        if (!fnId[i]) continue;
        const s = shown(fnId[i]);
        lv.set(s, Math.min(n, lv.get(s) ?? 99));
      }
      mark = {
        hot: true,
        nodes: lv,
        self: sel && shown(sel),
        used: new Set(edges.flatMap((e, i) => (lv.has(e.a) && lv.has(e.b) && lv.get(e.a) > lv.get(e.b) ? [i] : []))),
      };
      draw();
    } else if (kind === "light") {
      for (const id of arg) for (let q = T.get(id)?.up; q; q = T.get(q).up) open.add(q);
      layout();
      const ids = arg.filter((id) => T.has(id)),
        s = new Set(ids);
      mark = {
        nodes: new Map(ids.map((i) => [i, 0])),
        use: new Set(edges.flatMap((e, i) => (s.has(e.a) && s.has(e.b) ? [i] : []))),
      };
      fit(ids);
    } else if (kind === "set") {
      mark = {
        nodes: new Map(arg.map((i) => [i, 0])),
        use: new Set(edges.flatMap((e, i) => (arg.includes(e.a) && arg.includes(e.b) ? [i] : []))),
      };
      draw();
    } else draw();
  }
  css();
  layout();
  return {
    X,
    T,
    areas: areas.map((a, i) => [a, C.edge[i % 6]]),
    fnId,
    out,
    into,
    open,
    fit,
    zoom,
    toggle,
    reveal,
    path,
    impact,
    show,
    shown,
    draw,
    css,
    select(id, look) {
      stopTurn();
      mark = null;
      sel = T.has(id) ? id : null;
      if (look && sel) {
        const b = seenAt(box.get(shown(sel))),
          W = canvas.clientWidth,
          H = canvas.clientHeight;
        if (view.z < 0.45) view.z = 0.8;
        const x = b.x * view.z + view.x,
          y = b.y * view.z + view.y;
        if (x < 0 || y < 0 || x + b.w * view.z > W || y + b.h * view.z > H) {
          view.x = W / 2 - (b.x + b.w / 2) * view.z;
          view.y = H / 2 - (b.y + b.h / 2) * view.z;
        }
      }
      draw();
    },
    mode: () => mode,
    turn,
    level(k) {
      open.clear();
      if (k !== "g") for (const t of T.values()) if (t.kids.length && (k === "x" || t.kind === "g")) open.add(t.id);
      layout();
      fit();
    },
    kinds(s) {
      kinds = s;
      link();
      draw();
    },
    depth(n) {
      depth = n;
      draw();
    },
    // 시험용: 고른 상자가 쓰는 상자 수, 같은 층에서 겹친 상자 수, 화면 좌표
    uses: () => {
      const n = near();
      return new Set([...(n?.use ?? [])].map((i) => edges[i].b)).size;
    },
    overlaps: () => {
      let c = 0;
      const by = {};
      for (const b of box.values()) (by[T.get(b.id).up ?? ""] ??= []).push(b);
      for (const l of Object.values(by))
        for (let i = 0; i < l.length; i++)
          for (let j = i + 1; j < l.length; j++)
            if (
              Math.min(l[i].x + l[i].w, l[j].x + l[j].w) - Math.max(l[i].x, l[j].x) > 1 &&
              Math.min(l[i].y + l[i].h, l[j].y + l[j].h) - Math.max(l[i].y, l[j].y) > 1
            )
              c++;
      return c;
    },
    spot: (id) => {
      const b = box.get(id),
        r = canvas.getBoundingClientRect();
      if (!b) return b;
      const y = b.y + Math.min(17, b.h / 2);
      return [r.x + view.x + (b.x + b.w / 2) * view.z, r.y + view.y + (R3.amount ? R3.up(y, R3.top(b)) : y) * view.z];
    },
    // 화면의 그 자리에 있는 상자
    under: (x, y) => at({ clientX: x, clientY: y }).hit?.id ?? null,
    count: () => [box.size, edges.length],
    lights: () => mark?.nodes.size ?? 0,
  };
}
