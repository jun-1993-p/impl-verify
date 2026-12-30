// 명세를 어디서 읽을지 정합니다. 프로젝트 안의 atlas.json이 먼저이고, 없으면 위키, 이슈, md 전체를 모읍니다.
// all.mjs와 extract-spec.mjs가 부릅니다.
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

// 의존성과 도구 폴더. .scratch는 spec-redefine이 atlas.json을 두는 곳이라 빼지 않음
const SKIP = new Set([".git", ".claude", "node_modules", "vendor", "dist", "build", "target", ".venv", "venv"]);

function* walk(dir, not) {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP.has(e.name) && p !== not) yield* walk(p, not);
    } else if (e.isFile()) yield p;
  }
}
const files = (from, not) => (statSync(from).isFile() ? [from] : [...walk(path.resolve(from), not)].sort());

// atlas.json이라는 이름이어도 tasks 배열이 없으면 다른 용도의 파일로 보고 뺍니다. JSON이 깨졌으면 예외를 던집니다.
export function findAtlas(from, not) {
  const out = [];
  for (const file of files(from, not)) {
    if (path.basename(file).toLowerCase() !== "atlas.json") continue;
    let data;
    try {
      data = JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
    } catch (e) {
      throw Error(`atlas.json을 읽지 못함: ${file} (${e.message.slice(0, 80)})`);
    }
    if (Array.isArray(data?.tasks) && data.tasks.length && data.tasks.every((t) => t?.id)) out.push({ file, data });
    else process.stderr.write(`작업 목록(tasks)이 없어 명세로 보지 않음: ${file}\n`);
  }
  return out;
}

// atlas.json의 작업을 작업 JSON으로 바꿉니다. 파일이 여럿이고 ID가 겹치면 모든 ID 앞에 기능 이름을 붙입니다.
export function atlasTasks(atlases) {
  const all = atlases.flatMap((a) => a.data.tasks.map((t) => String(t.id))),
    clash = new Set(all).size !== all.length,
    used = new Set();
  return atlases.flatMap(({ file, data }) => {
    let prefix = "";
    if (clash) {
      const base = String(data.feature || path.basename(path.dirname(file))).replace(/[^\p{L}\p{N}_-]+/gu, "_");
      let name = base;
      for (let n = 2; used.has(name); n++) name = `${base}${n}`;
      used.add(name);
      prefix = `${name}-`;
    }
    const own = new Set(data.tasks.map((t) => t.id)),
      id = (x) => (own.has(x) ? `${prefix}${x}` : x),
      sources = new Map((data.sources ?? []).map((s) => [s.id, s]));
    return data.tasks.map((t) => {
      const from = new Set((t.requirements ?? []).flatMap((r) => r.from ?? []));
      return {
        file,
        obj: {
          ...t,
          id: id(t.id),
          ...(t.outgoing && { outgoing: t.outgoing.map((o) => ({ ...o, receiver: id(o.receiver) })) }),
          // 작업 JSON 하나만 읽어도 요구의 원문이 보이게 함
          sources: [...from].map((x) => sources.get(x)).filter(Boolean),
        },
      };
    });
  });
}

export const githubRepo = (url) => /github\.com[:/]([^/]+\/[^/]+?)(\.git)?\/?$/.exec(url ?? "")?.[1] ?? null;

// atlas.json이 없을 때 읽을 글을 out에 모읍니다: repo/(대상의 md 전체), wiki/, issues/
export function collectDocs({ local, wiki, repo, out, not }) {
  const count = { repo: 0, wiki: 0, issues: 0 },
    skipped = [];
  const copy = (from, kind) => {
    for (const f of files(from, not)) {
      if (!/\.md$/i.test(f)) continue;
      const to = path.join(out, kind, path.relative(from, f));
      mkdirSync(path.dirname(to), { recursive: true });
      copyFileSync(f, to);
      count[kind]++;
    }
  };
  copy(local, "repo");
  if (wiki) copy(wiki, "wiki");
  if (!repo) skipped.push("GitHub 주소가 없어 이슈를 받지 않음");
  else {
    const r = spawnSync(
      "gh",
      ["issue", "list", "-R", repo, "--state", "all", "--limit", "1000", "--json"].concat(
        "number,title,body,state,labels,comments,url",
      ),
      { encoding: "utf8", maxBuffer: 1 << 27 },
    );
    if (r.status !== 0)
      skipped.push(`이슈를 받지 못함: ${(r.error?.message ?? r.stderr).trim().split("\n")[0].slice(0, 200)}`);
    else {
      const issues = JSON.parse(r.stdout);
      if (issues.length) mkdirSync(path.join(out, "issues"), { recursive: true });
      for (const i of issues) {
        const head = `# #${i.number} ${i.title}\n\n상태: ${i.state}. 라벨: ${i.labels.map((l) => l.name).join(", ") || "없음"}. ${i.url}`,
          talk = i.comments.map((c) => `## 댓글 (${c.author?.login ?? "알 수 없음"})\n\n${c.body}`);
        writeFileSync(path.join(out, "issues", `${i.number}.md`), `${[head, i.body, ...talk].join("\n\n")}\n`);
        count.issues++;
      }
      if (issues.length === 1000) skipped.push("이슈가 1000건 이상이라 최근 1000건만 받음");
    }
  }
  return { count, total: count.repo + count.wiki + count.issues, skipped };
}
