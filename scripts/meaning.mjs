// 뜻으로 찾기: 글을 벡터로 바꿉니다. 모델은 이 컴퓨터에서만 돌고, 코드나 질문을 밖으로 보내지 않습니다.
// 처음 한 번 모델(granite-embedding-97m-multilingual-r2, Apache-2.0, 약 125MB)과 실행 부품(onnxruntime-web, 약 155MB)을 meaning/ 안에 받습니다. 판과 지문(sha256)을 고정해 확인합니다.
//   prepare() → 준비. embed(["글"]) → [Float32Array(384)]. pack(...) → build-view.mjs가 쓰는 묶음. 바뀐 글만 다시 계산
// 명령: node meaning.mjs prepare
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { fileURLToPath } from "node:url";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "../meaning"),
  sha = (b) => createHash("sha256").update(b).digest("hex");
export const DIM = 384,
  MODEL = "granite-embedding-97m-multilingual-r2@536a9f2",
  FROM =
    "https://huggingface.co/onnx-community/granite-embedding-97m-multilingual-r2-ONNX/resolve/536a9f241cb3f02a9c5995a1e708c784bd274859/";
const FILES = [
    ["onnx/model_quantized.onnx", "704c1ebca5fbb7cd83ced41827658ac4c9990c64f7f2874d22b78044e5022e22"],
    ["tokenizer.json", "51947676cae1f991fa51c6b9a24e14ee5460e5f0b9f692f13bb3159829d1592a"],
    ["tokenizer_config.json", "6ed69389e30a8ecabfce2f9ebcdf0c908b34056f24d994340f2f216521c057d5"],
  ],
  at = (f) => path.join(dir, "model", path.basename(f));
const MARK = path.join(dir, "model", ".ready"),
  want = () => sha(readFileSync(path.join(dir, "package-lock.json")) + JSON.stringify(FILES)),
  ready = () =>
    existsSync(MARK) &&
    readFileSync(MARK, "utf8") === want() &&
    existsSync(path.join(dir, "node_modules")) &&
    FILES.every(([f]) => existsSync(at(f)));
export async function prepare(say = () => {}) {
  if (ready()) return false;
  mkdirSync(path.join(dir, "model"), { recursive: true });
  const lock = path.join(dir, ".installing"),
    t = Date.now(),
    wait = (ms) => new Promise((r) => setTimeout(r, ms));
  for (;;) {
    try {
      mkdirSync(lock);
      break;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      if (ready()) return false;
      if (Date.now() - t > 600000)
        throw Error(`다른 설치가 끝나지 않음. 돌고 있는 설치가 없으면 ${lock} 폴더를 지울 것`);
      await wait(500);
    }
  }
  try {
    if (ready()) return false;
    say("뜻으로 찾기에 쓸 모델과 부품을 처음 한 번 받는 중 (약 125MB와 155MB)");
    const get = async ([f, h]) => {
      const to = at(f);
      if (existsSync(to) && sha(readFileSync(to)) === h) return;
      const r = await fetch(FROM + f, { signal: AbortSignal.timeout(600000) });
      if (!r.ok) throw Error(`모델을 받지 못함: ${f} (${r.status})`);
      const b = Buffer.from(await r.arrayBuffer());
      if (sha(b) !== h) throw Error(`받은 파일의 지문이 다름: ${f}. 쓰지 않음`);
      writeFileSync(`${to}.part`, b);
      renameSync(`${to}.part`, to);
    };
    await Promise.all(FILES.map(get));
    const r = spawnSync("npm ci --ignore-scripts --omit=dev --silent --no-audit --no-fund", {
      cwd: dir,
      encoding: "utf8",
      shell: true,
    });
    if (r.status) throw Error(`npm ci 실패: ${`${r.stderr}${r.stdout}`.slice(-600)}`);
    writeFileSync(MARK, want());
    return true;
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}
let M = null;
const load = () =>
  (M ??= (async () => {
    await prepare((s) => process.stderr.write(`${s}\n`));
    const q = createRequire(path.join(dir, "package.json")),
      ort = q("onnxruntime-web"),
      { Tokenizer } = q("@huggingface/tokenizers"),
      j = (f) => JSON.parse(readFileSync(at(f), "utf8"));
    ort.env.wasm.numThreads = 1;
    ort.env.logLevel = "error";
    return {
      ort,
      tok: new Tokenizer(j("tokenizer.json"), j("tokenizer_config.json")),
      s: await ort.InferenceSession.create(at(FILES[0][0])),
    };
  })());
// 한 번에 하나씩 넣음. 묶어 넣으면 같이 넣은 글에 따라 값이 조금씩 달라짐
export async function embed(texts, max = 128) {
  const { ort, tok, s } = await load(),
    out = [];
  for (const t of texts) {
    let ids = tok.encode(t).ids;
    if (ids.length > max) ids = [...ids.slice(0, max - 1), ids.at(-1)];
    const n = ids.length,
      T = (f) =>
        new ort.Tensor(
          "int64",
          BigInt64Array.from({ length: n }, (_, i) => BigInt(f(i))),
          [1, n],
        ),
      feed = { input_ids: T((i) => ids[i]), attention_mask: T(() => 1), token_type_ids: T(() => 0) };
    for (const k of Object.keys(feed)) if (!s.inputNames.includes(k)) delete feed[k];
    const h = (await s.run(feed))[s.outputNames[0]].data,
      v = Float32Array.from(h.subarray(0, DIM)); // 이 모델은 첫 자리의 벡터가 글 전체의 뜻
    let m = 0;
    for (const x of v) m += x * x;
    m = Math.sqrt(m) || 1;
    for (let j = 0; j < DIM; j++) v[j] /= m;
    out.push(v);
  }
  return out;
}
// 글이 많으면 일꾼 여러 개로 나눔(최대 4개, 하나에 메모리 약 500MB). 순서와 값은 혼자 할 때와 같음
async function many(texts) {
  const n = Math.max(
    1,
    Math.min(4, Math.floor(os.cpus().length / 2), Math.floor(os.freemem() / 6e8), Math.ceil(texts.length / 20)),
  );
  if (n < 2) return embed(texts);
  await prepare((s) => process.stderr.write(`${s}\n`));
  const out = Array(texts.length);
  let next = 0;
  await Promise.all(
    Array.from(
      { length: n },
      () =>
        new Promise((ok, no) => {
          const w = new Worker(fileURLToPath(import.meta.url), { workerData: "embed" }),
            give = () => {
              if (next >= texts.length) {
                w.terminate();
                return ok();
              }
              const at = next;
              next += 8;
              w.postMessage([at, texts.slice(at, at + 8)]);
            };
          w.on("message", ([at, v]) => {
            v.forEach((x, i) => {
              out[at + i] = x;
            });
            give();
          }).on("error", no);
          give();
        }),
    ),
  );
  return out;
}
if (!isMainThread && workerData === "embed")
  parentPort.on("message", async ([at, t]) => parentPort.postMessage([at, await embed(t)]));
const small = (v) => {
  let m = 0;
  for (const x of v) m = Math.max(m, Math.abs(x));
  return Int8Array.from(v, (x) => Math.round((x / (m || 1)) * 127));
};
export async function pack(texts, cache) {
  let old = {};
  try {
    const c = JSON.parse(readFileSync(cache, "utf8"));
    if (c.model === MODEL) old = c.v;
  } catch {}
  const ks = texts.map((t) => sha(t).slice(0, 24)),
    todo = [...new Map(ks.map((k, i) => [k, i])).entries()].filter(([k]) => !old[k]),
    v = await many(todo.map(([, i]) => texts[i])),
    now = {};
  todo.forEach(([k], i) => {
    old[k] = Buffer.from(small(v[i]).buffer).toString("base64");
  });
  for (const k of ks) now[k] = old[k];
  if (cache) writeFileSync(cache, JSON.stringify({ model: MODEL, v: now }));
  return {
    model: MODEL,
    dim: DIM,
    n: texts.length,
    v: Buffer.concat(ks.map((k) => Buffer.from(now[k], "base64"))).toString("base64"),
    fresh: todo.length,
  };
}
if (isMainThread && process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv[2] !== "prepare") {
    process.stderr.write("사용법: node meaning.mjs prepare\n");
    process.exit(2);
  }
  try {
    process.stdout.write(
      (await prepare((s) => process.stdout.write(`${s}\n`))) ? "뜻으로 찾기 준비 끝\n" : "뜻으로 찾기 준비되어 있음\n",
    );
  } catch (e) {
    process.stderr.write(`${e.message}\n`);
    process.exitCode = 1;
  }
}
