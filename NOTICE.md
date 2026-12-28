# 외부 도구

이 저장소에는 다른 프로젝트의 코드가 들어 있지 않습니다. 아래 도구는 처음 쓸 때 사용자 폴더(`~/.impl-verify/tools`)에 따로 받거나, 사용자가 설치했을 때만 불러 씁니다. 각 도구의 라이선스를 따릅니다.

| 도구 | 쓰는 곳 | 라이선스 |
|---|---|---|
| [code-atlas](https://github.com/jun1734/code-atlas) | `scripts/flow.mjs`가 함수 호출을 색인할 때. 정해 둔 커밋을 받음 | 저장소에 라이선스 파일이 없음 |
| [web-tree-sitter](https://github.com/tree-sitter/tree-sitter) | code-atlas와 함께 받음. 코드를 문법 나무로 읽을 때 | MIT |
| [@repomix/tree-sitter-wasms](https://www.npmjs.com/package/@repomix/tree-sitter-wasms) | code-atlas와 함께 받음. 언어별 문법 파일 | Unlicense |
| [TypeScript](https://github.com/microsoft/TypeScript) | `scripts/outline.mjs`가 JS/TS 지도 초안을 뽑을 때(선택) | Apache-2.0 |
