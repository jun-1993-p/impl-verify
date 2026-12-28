// 코드 탐색의 입체 보기. build-view.mjs가 explorer.js 앞에 붙여 넣고, explorer.js가 부릅니다.
// 정면에서 비스듬히 내려다본 모습이라 가로는 평면과 같고, 세로만 줄고 높이만큼 위로 올라갑니다. 그래서 글자가 기울지 않습니다.
// 판의 층은 폴더 > 파일 > 함수의 깊이이고, 닫힌 상자의 높이는 그 상자 밖에서 부르는 함수의 수(로그)입니다.
// s = { T 상자들, X 자료, into 함수마다 불리는 호출, open 펼친 상자, roots 맨 바깥, FS 글자 크기, wide 글자 너비, inside 안에 있는지, colors 지금 색 }
function relief(g, s) {
  const { T, X, into, open, roots, FS, wide, inside } = s,
    SQUASH = 0.26,
    PLATE = 9,
    HEAD = 34;
  let amount = 0, // 0 평면, 1 입체. 바뀌는 동안은 그 사이
    order = [];

  const users = new Map();
  for (const [id, t] of T) {
    const own = new Set(t.fns),
      from = new Set();
    for (const i of t.fns) for (const c of into[i]) if (!own.has(X.calls[c][0])) from.add(X.calls[c][0]);
    if (!X.fns.length) for (const l of X.links ?? []) if (`g:${l.b}` === id && l.a !== l.b) from.add(l.a);
    users.set(id, from.size);
  }
  const tall = (id) => (open.has(id) ? PLATE : 6 + Math.min(44, 7.5 * Math.log2(1 + users.get(id)))),
    base = (b) => b.d * PLATE,
    top = (b) => base(b) + tall(b.id),
    // 평면의 세로 자리 y와 높이 h를 화면의 세로 자리로
    up = (y, h = 0) => y * (1 - SQUASH * amount) - h * amount,
    down = (sy, h = 0) => (sy + h * amount) / (1 - SQUASH * amount),
    bounds = (b) => {
      const y = up(b.y, top(b));
      return { x: b.x, y, w: b.w, h: up(b.y + b.h, base(b)) - y };
    };

  // 뒤에서 앞으로. 형제는 겹치지 않으므로 위쪽 끝이 뒤에 있는 것부터 그리면 됨
  function sort(box) {
    order = [];
    const go = (ids) => {
      const l = ids.map((id) => box.get(id)).sort((a, b) => a.y - b.y || a.x - b.x);
      for (const b of l) {
        order.push(b.id);
        if (b.open) go(T.get(b.id).kids);
      }
    };
    go(roots);
  }

  // 화면에서 맨 앞에 보이는 상자. 윗면과 앞면을 모두 봄
  function hit(box, x, sy) {
    for (let i = order.length - 1; i >= 0; i--) {
      const b = box.get(order[i]);
      if (x < b.x || x > b.x + b.w || sy < up(b.y, top(b)) || sy > up(b.y + b.h, base(b))) continue;
      const y = down(sy, top(b));
      return { hit: b, chip: !!T.get(b.id).kids.length && x > b.x + b.w - 26 && y < b.y + 34 };
    }
    return { hit: null, chip: false };
  }

  const rgb = (c) => {
      const h = c.replace("#", ""),
        l = h.length === 3 ? [...h].map((x) => x + x).join("") : h;
      return [0, 2, 4].map((i) => parseInt(l.slice(i, i + 2), 16));
    },
    mixed = new Map(),
    mix = (a, b, k) => {
      const key = `${a}${b}${k}`;
      let v = mixed.get(key);
      if (!v) {
        const p = rgb(a),
          q = rgb(b);
        v = `#${p
          .map((n, i) =>
            Math.round(n + (q[i] - n) * k)
              .toString(16)
              .padStart(2, "0"),
          )
          .join("")}`;
        mixed.set(key, v);
      }
      return v;
    };

  // o = { now 지금 자리, near 고른 상자와 이어진 것, hot 영향 보기인지, hover, view, W, H }
  function boxes(o) {
    const C = s.colors(),
      { near: n, view, W, H } = o,
      z = view.z,
      dark = rgb(C.sheet)[0] < 128,
      thin = 1 / Math.max(0.55, Math.min(1, z)),
      names = [],
      around = new Set(); // 이어진 상자를 담은 바깥 상자는 흐리게 하지 않음
    if (n) for (const id of [n.self, ...n.nodes.keys()]) for (let q = T.get(id)?.up; q; q = T.get(q).up) around.add(q);
    for (const id of order) {
      const b = o.now(id),
        r = bounds(b);
      if (r.x * z + view.x > W || (r.x + r.w) * z + view.x < 0) continue;
      if (r.y * z + view.y > H || (r.y + r.h) * z + view.y < 0) continue;
      const t = T.get(id),
        c = t.area % 6,
        lv = n?.nodes.get(id),
        hot = o.hot && lv !== undefined && !b.open,
        on = !n || n.self === id || lv !== undefined || around.has(id) || inside(id, n.self),
        self = id === n?.self,
        fade = on ? (t.dim && !n ? 0.4 : 0) : 0.8,
        heat = hot && C.hot[Math.min(3, lv)],
        plain = b.open ? mix(C.fill[c], C.sheet, 0.35) : self ? mix(C.fill[c], C.edge[c], 0.35) : C.fill[c],
        face = mix(heat || plain, C.sheet, fade),
        edge = mix(heat ? mix(heat, "#000000", 0.25) : C.edge[c], C.sheet, fade),
        wall = dark ? mix(edge, "#000000", 0.45) : mix(edge, C.sheet, 0.15),
        faceH = up(b.y + b.h, top(b)) - r.y;
      // 멀리서 보면 옆면, 둥근 모서리, 그림자, 글자를 생략
      if (!b.open && b.h * z < 9) {
        g.fillStyle = wall;
        g.fillRect(r.x, r.y, r.w, r.h);
        g.fillStyle = self ? C.ink : mix(face, edge, 0.5);
        g.fillRect(r.x, r.y, r.w, faceH);
        continue;
      }
      const round = Math.min(t.kind === "x" ? 14 : 9, faceH / 2);
      if (on) {
        const far = b.open ? 5 : 3 + tall(id) * 0.22;
        g.globalAlpha = (dark ? 0.3 : 0.1) * amount;
        g.fillStyle = "#000000";
        g.beginPath();
        g.roundRect(r.x + far, r.y + r.h - faceH + far * 0.7, r.w, faceH, round);
        g.fill();
        g.globalAlpha = 1;
      }
      g.fillStyle = wall;
      g.beginPath();
      g.roundRect(r.x, r.y, r.w, r.h, round);
      g.fill();
      g.fillStyle = face;
      g.lineWidth = (self ? 3 : o.hover === id ? 2.4 : 1.2) * thin;
      g.strokeStyle = self ? C.ink : edge;
      g.beginPath();
      g.roundRect(r.x, r.y, r.w, faceH, round);
      g.fill();
      g.stroke();

      const big = b.open && t.kind === "g",
        px = big ? Math.max(FS.g, Math.min(12 / z, ((b.w - 40) / Math.max(1, wide(t.label, 100))) * 100)) : FS[t.kind];
      if (px * z <= 4.5) continue;
      const y = up(b.open ? b.y + Math.max(18, px * 0.75) : b.y + b.h / 2 + 1, top(b)),
        name = { text: t.label, x: b.x + 10, y, px, on, weight: b.open ? 750 : 650, ink: hot ? "#ffffff" : C.ink };
      // 멀리서 크게 쓴 폴더 이름은 안쪽 상자에 가리지 않게 맨 나중에 씀
      if (big && px > FS.g) names.push(name);
      else write(name);
      if (t.kids.length) {
        g.globalAlpha = on ? 1 : 0.35;
        g.font = `700 ${FS[t.kind] + 1}px ${C.font}`;
        g.textAlign = "right";
        g.fillStyle = hot ? "#ffffff" : C.soft;
        g.fillText(b.open ? "−" : "+", b.x + b.w - 9, b.open ? up(b.y + 18, top(b)) : y);
        g.globalAlpha = 1;
      }
    }
    for (const x of names) write(x, C.sheet);

    function write(x, halo) {
      g.globalAlpha = x.on ? 1 : 0.35;
      g.font = `${x.weight} ${x.px}px ${C.font}`;
      g.textAlign = "left";
      g.textBaseline = "middle";
      if (halo) {
        g.lineJoin = "round";
        g.lineWidth = x.px * 0.3;
        g.strokeStyle = halo;
        g.strokeText(x.text, x.x, x.y);
      }
      g.fillStyle = x.ink;
      g.fillText(x.text, x.x, x.y);
      g.globalAlpha = 1;
    }
  }

  // 선: 윗면 가장자리에서 떠올라 윗면 가장자리로 내려앉음. [시작, 휘는 점, 끝]
  function arc(a, b) {
    const ax = a.x + a.w / 2,
      ay = a.y + a.h / 2,
      bx = b.x + b.w / 2,
      by = b.y + b.h / 2,
      cut = (r, x, y, dx, dy) => {
        const k = Math.min(r.w / 2 / Math.abs(dx || 0.01), r.h / 2 / Math.abs(dy || 0.01), 1);
        return [x + dx * k, up(y + dy * k, top(r))];
      },
      p = cut(a, ax, ay, bx - ax, by - ay),
      q = cut(b, bx, by, ax - bx, ay - by),
      rise = Math.min(170, 16 + Math.hypot(q[0] - p[0], q[1] - p[1]) * 0.34) * amount;
    return [p, [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2 - rise], q];
  }

  return {
    sort,
    hit,
    boxes,
    arc,
    bounds,
    top,
    up,
    users,
    // 앞 상자의 높이가 뒤 상자의 이름을 가리지 않게 벌릴 간격, 판의 이름 아래에 더 둘 자리
    gap: (id) => tall(id) / (1 - SQUASH),
    head: HEAD,
    squash: () => 1 - SQUASH * amount,
    get amount() {
      return amount;
    },
    set amount(v) {
      amount = v;
    },
  };
}
