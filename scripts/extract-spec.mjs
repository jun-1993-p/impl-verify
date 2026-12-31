#!/usr/bin/env node
// 명세의 작업을 뽑아 작업 ID별 파일로 저장합니다.
// 사용법: node extract-spec.mjs [<명세 폴더 | atlas.json>] <출력 폴더> [--target <대상 폴더>] [--requirements <요구 파일>]
//
// - 명세 폴더 안에 atlas.json(spec-redefine이 만듦)이 있으면 그 tasks만 씁니다. md는 보지 않습니다.
// - atlas.json이 없으면 md의 "AI용 작업 JSON" 블록을 뽑습니다.
// - 줄바꿈이 CRLF여도 읽습니다(\r?\n). 이전에는 CRLF 때문에 0건이 나왔습니다.
// - 블록의 "id"를 키로 <출력 폴더>/<ID>.json을 씁니다.
// - index.json에 작업별 제목, 명세 폴더, 시나리오 이름 목록을 씁니다.
// - --target을 주면 명세의 folder가 대상 저장소에 실제로 있는지 확인합니다.
//   folder를 <대상>/<folder>와 <대상>/src/<folder>에서 찾고, 없으면 folderExists=false로 적습니다.
// - 같은 ID가 두 번 나오면 stderr에 경고합니다.
// - JSON 블록이 없는 작업(산문, 체크박스)은 사람이 읽고 references/requirement-schema.md 형식의 파일로 만들어
//   --requirements로 줍니다. 명세에서 뽑은 ID와 겹치지 않는 작업이 더해집니다. 이때 명세 폴더는 없어도 됩니다.

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { atlasTasks, findAtlas } from "./spec-source.mjs";

const args = process.argv.slice(2);
const valueOf = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
const target = valueOf("--target");
const requirements = valueOf("--requirements");
const positional = args.filter((a, i) => !a.startsWith("--") && !["--target", "--requirements"].includes(args[i - 1]));
const outDir = positional.at(-1);
const specDir = positional.length > 1 ? positional[0] : null;
if (!outDir || (!specDir && !requirements)) {
  process.stderr.write(
    "사용법: node extract-spec.mjs [<명세 폴더>] <출력 폴더> [--target <대상 폴더>] [--requirements <요구 파일>]\n",
  );
  process.exit(2);
}

function* walkMd(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walkMd(p);
    else if (entry.name.endsWith(".md")) yield p;
  }
}

const BLOCK = /~~~json\r?\n([\s\S]*?)\r?\n~~~/g;
const found = new Map();
const atlases = specDir ? findAtlas(specDir) : [];
const name = (file) => path.relative(specDir, file).replace(/\\/g, "/") || path.basename(file);
for (const { file, obj } of atlasTasks(atlases)) {
  if (found.has(obj.id)) process.stderr.write(`같은 ID 중복: ${obj.id} (${name(file)})\n`);
  else found.set(obj.id, { file: name(file), obj });
}
for (const file of atlases.length || !specDir ? [] : walkMd(specDir)) {
  const text = readFileSync(file, "utf8");
  for (const m of text.matchAll(BLOCK)) {
    let obj;
    try {
      obj = JSON.parse(m[1].replace(/\r/g, ""));
    } catch (e) {
      process.stderr.write(`JSON 파싱 실패: ${path.basename(file)} (${e.message.slice(0, 80)})\n`);
      continue;
    }
    if (!obj.id) continue;
    if (found.has(obj.id)) {
      process.stderr.write(`같은 ID 중복: ${obj.id} (${path.basename(file)} / ${found.get(obj.id).file})\n`);
      continue;
    }
    found.set(obj.id, { file: path.basename(file), obj });
  }
}

// 사람이 산문 명세에서 뽑은 요구. ID는 파일 이름이 되므로 경로 문자를 받지 않음
if (requirements) {
  let list;
  try {
    list = JSON.parse(readFileSync(requirements, "utf8").replace(/^\uFEFF/, ""));
  } catch (e) {
    process.stderr.write(`요구 파일을 읽지 못함: ${requirements} (${e.message.slice(0, 80)})\n`);
    process.exit(1);
  }
  const ok = (x) => /^[\p{L}\p{N}_-][\p{L}\p{N}_.-]*$/u.test(x?.id ?? "") && x.requirements?.length;
  if (!Array.isArray(list) || !list.every(ok)) {
    process.stderr.write(
      "요구 파일은 [{id, title, requirements: [...]}] 배열이어야 함. id에는 글자, 숫자, _ . -만 씀\n",
    );
    process.exit(1);
  }
  for (const obj of list) {
    if (found.has(obj.id)) process.stderr.write(`같은 ID가 명세에 있어 요구 파일의 것은 쓰지 않음: ${obj.id}\n`);
    else found.set(obj.id, { file: path.basename(requirements), obj });
  }
}

function resolveFolder(folder) {
  if (!target || !folder) return null;
  for (const cand of [path.join(target, folder), path.join(target, "src", folder)]) {
    if (existsSync(cand) && statSync(cand).isDirectory()) return path.relative(target, cand).replace(/\\/g, "/");
  }
  return null;
}

mkdirSync(outDir, { recursive: true });
const index = [];
for (const id of [...found.keys()].sort()) {
  const { file, obj } = found.get(id);
  // ID는 파일 이름이 됨. 위키나 이슈의 글로 출력 폴더 밖이나 index.json을 덮어쓰지 못하게 함
  if (/[\\/:\x00-\x1f]|^\.|^index$/i.test(String(id))) {
    process.stderr.write(`파일 이름으로 쓸 수 없는 ID라 건너뜀: ${JSON.stringify(id)} (${file})\n`);
    continue;
  }
  writeFileSync(path.join(outDir, `${id}.json`), `${JSON.stringify(obj, null, 2)}\n`);
  index.push({
    id,
    title: obj.title ?? null,
    folder: obj.folder ?? null,
    folderResolved: target && obj.folder ? resolveFolder(obj.folder) : undefined,
    folderExists: target && obj.folder ? resolveFolder(obj.folder) !== null : undefined,
    sourceFile: file,
    scenarios: (obj.tests ?? []).map((t) => t.scenario),
  });
}
writeFileSync(path.join(outDir, "index.json"), `${JSON.stringify(index, null, 2)}\n`);

const missingFolders = index.filter((x) => x.folderExists === false).map((x) => `${x.id}(${x.folder})`);
process.stdout.write(`명세 작업 JSON ${index.length}건 추출 -> ${outDir}\n`);
if (target)
  process.stdout.write(
    `명세 folder가 대상에 없음 ${missingFolders.length}건: ${missingFolders.join(", ") || "없음"}\n`,
  );
