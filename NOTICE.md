# 함께 넣은 코드와 외부 도구

## 이 저장소에 들어 있는 것

| 이름 | 자리 | 라이선스 |
|---|---|---|
| [code-atlas](https://github.com/jun1734/code-atlas) 커밋 `859fdac` | `atlas/`. 함수 호출 색인. 원본 그대로 `git subtree`로 합침 | 원래 저장소에 라이선스 파일이 없음. 같은 소유자의 뜻으로 합쳤고 이 저장소의 라이선스(MIT)를 따름 |
| SCIP 형식 정의 | `atlas/proto` | Apache-2.0 (`atlas/proto/LICENSE-scip`) |

화면의 코드 탐색, 값 추적, 찾기, Cypher 질의는 [GitNexus](https://github.com/abhigyanpatwari/GitNexus)의 기능을 참고해 새로 만들었습니다. 그 프로젝트의 코드는 쓰거나 넣지 않았습니다.

## 처음 쓸 때 받는 것

`atlas/package-lock.json`에 적힌 버전을 `atlas/node_modules`에 받습니다. 저장소에는 들어 있지 않습니다.

| 도구 | 쓰는 곳 | 라이선스 |
|---|---|---|
| [@modelcontextprotocol/sdk](https://www.npmjs.com/package/@modelcontextprotocol/sdk) | 호출 색인 | MIT |
| [@repomix/tree-sitter-wasms](https://www.npmjs.com/package/@repomix/tree-sitter-wasms) | 언어별 문법 파일 | Unlicense |
| [@sourcegraph/scip-python](https://www.npmjs.com/package/@sourcegraph/scip-python) | 호출 색인 | MIT |
| [@sourcegraph/scip-typescript](https://www.npmjs.com/package/@sourcegraph/scip-typescript) | 호출 색인 | Apache-2.0 |
| [protobufjs](https://www.npmjs.com/package/protobufjs) | 호출 색인 | BSD-3-Clause |
| [web-tree-sitter](https://www.npmjs.com/package/web-tree-sitter) | 코드를 문법 나무로 읽을 때 | MIT |
| [zod](https://www.npmjs.com/package/zod) | 호출 색인 | MIT |
| [granite-embedding-97m-multilingual-r2](https://huggingface.co/ibm-granite/granite-embedding-97m-multilingual-r2) ([ONNX판](https://huggingface.co/onnx-community/granite-embedding-97m-multilingual-r2-ONNX) `536a9f2`) | 뜻으로 찾기의 모델. `meaning/model`에 받음 | Apache-2.0 |
| [onnxruntime-web](https://www.npmjs.com/package/onnxruntime-web) | 모델을 이 컴퓨터에서 돌릴 때. `meaning/node_modules`에 받음 | MIT |
| [@huggingface/tokenizers](https://www.npmjs.com/package/@huggingface/tokenizers) | 글을 모델이 읽는 조각으로 나눌 때 | Apache-2.0 |
| [TypeScript](https://github.com/microsoft/TypeScript) | `scripts/outline.mjs`가 JS/TS 지도 초안을 뽑을 때(선택) | Apache-2.0 |
