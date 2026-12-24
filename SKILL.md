---
name: impl-verify
description: 명세 문서(위키, 마크다운, JSON 표)와 실제 코드를 작업 단위로 대조해 일치·차이·미구현·확인 불가를 판정하고, 로컬 보고서(report.md)와 시스템 전체를 한눈에 보는 화면(system.html)을 만듭니다. 또한 분석기(예: 데이터 흐름, reaching-defs)가 사람이 손으로 정한 기대값과 맞는지 병행 시험(oracle)으로 재고 보고합니다. 사용자가 "명세와 코드 비교", "구현이 명세대로 됐는지 검증", "작업별 대조", "명세 누락 확인", "설계와 구현 차이", "스펙 검증", "분석기 정확도", "reaching-defs 테스트", "def-use 기대값 시험", "데이터 흐름 테스트", "시스템 지도", "로직 지도", "전체 흐름을 그림으로"를 말하면 반드시 이 스킬을 쓰세요. 대상은 로컬 폴더 또는 GitHub 저장소 주소입니다. 명세가 없고 기대값 시험이나 로직 지도 요청도 아닌 한 줄 동작 질문에는 쓰지 마세요.
---

# 구현 검증 (impl-verify)

명세의 요구를 작업 단위로 뽑고, 코드에서 근거를 찾아 판정합니다. 반복되는 일(클론, 언급 수 세기, 테스트 실행, 근거 확인)은 `scripts/`가 하고, 명세 해석과 판정은 당신이 합니다. 결과는 로컬 파일로만 남깁니다. 기본 결과는 `system.html`(한눈에 보는 화면)과 `report.md`이고, 사용자가 다른 형식을 말하면 그 형식에 맞춥니다. 위키나 원격에 올리는 일은 하지 않습니다.

스크립트 경로는 이 스킬 폴더 기준입니다. 예: `node <스킬 폴더>/scripts/inventory.mjs ...`

## 입력 확인

시작 전에 아래 셋을 확인합니다. 없으면 사용자에게 묻습니다.

1. **명세 자료**: 마크다운 폴더, 위키 클론 폴더, 또는 JSON 표 파일
2. **대상 코드**: 로컬 폴더 경로 또는 GitHub 주소
3. **범위**: 담당 작업 ID 목록(예: D01–D17). 범위가 없으면 명세에 나온 ID를 모두 씁니다.

사용자가 로직 지도만 원하면 1단계(명세가 있으면 2단계도)와 9단계만 합니다. 이때는 명세가 없어도 됩니다.

## 절차

순서대로 진행합니다. 각 단계의 출력은 작업 폴더에 JSON으로 남기고, 다음 단계가 그 파일을 읽습니다.

1. **대상과 명세 준비**
   ```
   node scripts/fetch-target.mjs <경로 또는 GitHub 주소> <작업 폴더>
   ```
   출력의 `root`가 대상 폴더, `wiki`가 명세 위키 폴더입니다. GitHub 주소면 대상 클론과 `<저장소>.wiki.git` 위키 클론을 함께 받습니다(위키가 없으면 `wiki`는 null). 쓰기나 푸시는 하지 않습니다. 명세가 마크다운 폴더라면 그 폴더를 명세 폴더로 씁니다.

2. **명세에서 작업 JSON 추출**
   ```
   node scripts/extract-spec.mjs <명세 폴더> <작업 폴더>/spec --target <대상 폴더>
   ```
   명세 안의 "AI용 작업 JSON" 블록을 `<ID>.json`으로 저장하고, `index.json`에 제목, 명세 folder, folder 존재 여부, 시나리오 이름 목록을 씁니다. folder가 대상에 없으면 콘솔에 나열됩니다. 그 작업은 구현 위치가 다르거나 없는 것이므로 판정 때 확인합니다. CRLF 명세도 읽습니다.
   JSON 블록이 없는 작업(산문만 있는 작업)은 추출되지 않습니다. 그 작업은 완료 조건 문장을 직접 읽어 요구 목록에 옮깁니다. 요구 형식은 `references/requirement-schema.md`를 따릅니다.

3. **작업 ID 언급 수 세기**
   ```
   node scripts/inventory.mjs <대상 폴더> "D01,D02,..." --out <작업 폴더>/inventory.json
   ```
   언급 파일이 0개인 ID는 "구현 없음" 후보입니다. 바로 미구현으로 단정하지 말고, 명세 folder와 이름이 다르게 쓰였을 가능성을 한 번 찾아봅니다.

4. **시험 실행** (언어 무관)
   저장소의 시험 명령을 그대로 쓰고 결과를 JUnit XML로 받습니다. `{junit}`은 스크립트가 임시 파일 경로로 바꿉니다.
   ```
   node scripts/run-tests.mjs <대상 폴더> --cmd "<시험 명령>" --out <작업 폴더>/tests.json
   ```
   | 도구 | `--cmd` |
   |---|---|
   | pytest | `python -B -m pytest -p no:cacheprovider -o junit_family=xunit1 --junitxml={junit}` |
   | vitest | `npx vitest run --reporter=junit --outputFile={junit}` |
   | Go | `gotestsum --junitfile {junit} ./...` |
   | Maven, Gradle 등 결과 위치가 정해진 도구 | 시험 명령에 `--junit "target/surefire-reports/*.xml"`을 더함 |

   도구가 없으면 설치는 작업 폴더(가상 환경 등)에 합니다. 결과 파일이 없거나, 시험이 0건이거나, 이번 실행 전에 만들어진 결과뿐이면 실패로 끝납니다.
   Node 내장 시험(node:test)은 파일별 결과가 필요하므로 glob을 줍니다. 이때는 `package.json`의 `pretest`를 먼저 실행합니다. 이미 빌드했으면 `--skip-pretest`를 줍니다.
   ```
   node scripts/run-tests.mjs <대상 폴더> "<시험 glob, 쉼표 구분>" --out <작업 폴더>/tests.json
   ```
   `주의: 실행하지 않은 시험 파일`이 나오면 그 파일도 돌려 `tests-2.json`처럼 저장합니다. 다른 시험이 불러와 이미 실행된 파일은 제외되지만, 저장소가 시험을 빠뜨렸다고 보고하기 전에는 그 파일을 부르는 곳이 없는지 직접 확인합니다.

5. **시나리오 대응 세기**
   ```
   node scripts/map-scenarios.mjs <대상 폴더> <작업 폴더>/spec --tests <작업 폴더>/tests.json,<작업 폴더>/tests-2.json --out <작업 폴더>/coverage.json
   ```
   작업마다 명세 시나리오가 시험과 맞는지 셉니다. 보고서에 방법을 적습니다.
   - `cases.json 개수 단언`: `cases.json` 항목 수가 명세 시나리오 수와 같고, 시험이 개수를 단언하며, 그 시험 파일이 모두 통과함
   - `cases.json 전체 순회(자동 판정)`: 시험이 전 항목을 순회함. 사람이 한 번 더 봅니다.
   - `통과한 시험 이름 대응`: 실제로 통과한 시험의 이름이나 매개변수 이름(`test_x[정상]`)이 시나리오와 맞음. 실패하거나 건너뛴 시험은 세지 않습니다. 이름이 맞아도 내용까지 같다는 뜻은 아니므로 시험 본문을 확인합니다.
   시험은 명세 folder 안과, `tests/<folder>/`, `tests/test_<이름>.py`, `src/test/.../<folder>/`에서 찾습니다. 다른 배치면 `testFiles`가 비므로 직접 찾습니다.
   근거 줄을 찾지 못하면 비워 둡니다. 전부 대응했어도 근거 줄을 사람이 찾기 전에는 "일치"가 아닙니다. 대응 0건이면 확인 불가입니다.

   **명세 입력 직접 비교 (JS/TS)**: 명세 시험에 `input`과 `expected`가 있으면 이름 대응보다 강한 근거입니다. 작업마다 맡은 함수를 찾아 `<작업 폴더>/links.json`에 `{"D01": "src/start/route.ts#decideRoute"}`처럼 적고 실행합니다.
   ```
   node scripts/run-spec.mjs <대상 폴더> <작업 폴더> --links <작업 폴더>/links.json
   ```
   대상 코드를 실제로 실행합니다. 함수를 먼저 읽고, 파일을 지우거나 외부로 보내는 함수는 적지 않습니다. 입력을 그대로 넣어 모두 같으면 일치 후보입니다. 입력 모양이 달라 실패하면 `adapter`(형식은 스크립트 맨 위 설명)로 맞춰 다시 넣어 봅니다. 입력 모양을 바꿨다면 모두 같아도 "차이"입니다. 입력은 그대로 두고 함수를 나눠 부르거나 외부 응답만 대신 넣었다면, 코드를 읽고 일치로 정할 수 있으며 그 사실을 note에 적습니다. 결과(`direct.json`)는 판정 초안에 자동으로 쓰입니다.

6. **대응과 판정**: 요구마다 구현 파일을 찾고 근거를 적습니다. 판정은 `references/verdict-rules.md`의 네 가지만 씁니다.
   - 일치: 근거(path:line)가 있고, 명세 시나리오를 전부 대응함(coverage 또는 direct 전수). 판정 항목에 `"scenarios": {"covered": n, "total": n}`을 넣습니다.
   - 차이: 근거가 있고 명세와 동작이 다름
   - 미구현: 대응 코드가 없음. note에 찾아본 범위를 적음
   - 확인 불가: 근거를 찾지 못했거나, 일부만 대응했거나, 로컬에서 검증할 수 없음. note에 빠진 시나리오나 사유를 적음
   처음 판정은 `node scripts/draft-verdicts.mjs <작업 폴더>`로 초안을 뽑고, 초안에서 확인이 필요한 작업만 읽어 고칩니다.

7. **가짜 주입 검사**
   ```
   node scripts/detect-injection.mjs <대상 폴더> "<시험 glob>" --verdicts <작업 폴더>/verdicts.json --out <작업 폴더>/injection.json
   ```
   가짜 함수·어댑터를 넣어 통과한 시험을 찾습니다. 판정의 "일치" 근거(path:line)가 그런 시험의 흔적 80줄 안에 있으면 경고하고 종료 코드 1을 씁니다. 흔적이 있는 파일이 많아도(대부분 I/O를 가짜로 바꾼 시험) 경고가 없으면 문제가 아닙니다. 경고가 나면 그 일치를 확인 불가로 내리거나, 실제 구현 경로로 시험한 근거를 찾습니다.

8. **판정 근거 검사**: 판정을 `[{ "id", "verdict", "evidence", "note", "scenarios"? }]` JSON으로 저장하고 확인합니다.
   ```
   node scripts/check-verdicts.mjs <대상 폴더> <작업 폴더>/verdicts.json
   ```
   "일치"에 `scenarios`가 없거나 covered가 total과 다르면 실패합니다. 문제가 나오면 고치고 다시 돌립니다. 통과하기 전에는 보고서를 쓰지 않습니다.

9. **로직 지도 만들기**: 시스템이 어떻게 움직이는지를 한 장으로 그립니다. 스킬 절차나 판정 통계를 그리는 것이 아닙니다.
   먼저 `references/logic-schema.md`를 읽고, 명세나 코드에서 단계, 판단, 분기, 되돌아가는 길을 뽑아 `<작업 폴더>/logic.json`을 씁니다. 선마다 근거를 붙입니다. 좌표는 적지 않습니다.
   명세가 있으면 `basis: "spec"`, 코드만 있으면 `"code"`입니다. 둘의 분기를 실제로 대조했을 때만 `"both"`를 씁니다.
   ```
   node scripts/check-logic.mjs <작업 폴더>/logic.json --spec <작업 폴더>/spec --target <대상 폴더> --docs <명세 폴더> --ids "<작업 JSON이 없는 ID>"
   node scripts/build-map.mjs <작업 폴더>/logic.json --out <작업 폴더>/map.html --spec <작업 폴더>/spec --coverage <작업 폴더>/coverage.json --verdicts <작업 폴더>/verdicts.json --png <작업 폴더>/map.png
   ```
   없는 자료의 옵션은 뺍니다. 검사에서 문제가 나오면 명세나 코드를 다시 읽고 고칩니다. 통과시키려고 근거 없는 선을 만들지 않습니다.
   `map.png`를 직접 열어 봅니다. 주 흐름이 위에서 아래로 읽히는지, 선과 글자가 겹치지 않는지 확인합니다. 어지러우면 `col`로 주 흐름을 한 열에 모으거나, 노드를 묶거나, 덜 중요한 선을 뺍니다.

   **결과 화면**: 지도가 읽히면 `<작업 폴더>/maps.json`을 쓰고 한 번에 만듭니다. 형식은 `logic-schema.md`의 "안쪽 지도" 절에 있고, `inside`는 안쪽 지도가 없으면 뺍니다.
   ```
   node scripts/make-maps.mjs <작업 폴더>/maps.json
   ```
   `system.html`이 사용자에게 줄 결과입니다. 왼쪽은 큰 흐름, 가운데는 로직 지도와 폴더 사이의 코드 연결, 오른쪽은 누른 칸의 명세 차이와 실제 코드입니다. AI가 읽을 글과 JSON도 안에 들어 있습니다. `headline`과 단계의 `say`는 당신이 쉬운 말로 씁니다. 화면 시험에서 `글자 넘침`이 나오면 제목이나 설명을 줄입니다.
   코드 연결은 import만 읽습니다. 다른 언어이거나 연결이 없으면 그 탭은 나오지 않으며, 스크립트가 이유를 출력합니다.

   **안쪽 지도 (함수·조건 단위)**: 사용자가 더 작은 단위를 원하거나 전체 지도에서 핵심 판단을 자세히 볼 때 만듭니다. 전부 만들지 말고 중요한 노드 2–4개부터 합니다. 반복은 스크립트가 하고, 당신은 묶기, 쉬운 제목, 뜻 확인만 합니다. 코드를 통째로 읽지 말고 뼈대를 먼저 봅니다.
   1. 뼈대 뽑기(JS/TS). TypeScript 공식 분석기를 쓰며, 대상의 `node_modules/typescript`를 찾습니다. 없으면 작업 폴더에 `npm install typescript@5.9.3`을 하고 `--ts`로 알려 줍니다.
      ```
      node scripts/outline.mjs <대상> a.ts,b.ts --lines --only 함수 --draft <작업 폴더>/draft
      node scripts/outline.mjs <대상> - --calls 함수,함수
      ```
      `←`는 부르는 곳, `→`는 부르는 함수입니다. `⇢`는 인자로 받아 부르는 함수라 실제 구현을 도구가 모릅니다. 넘겨주는 쪽을 직접 확인합니다.
      다른 언어면 코드를 직접 읽습니다. 양이 많으면 `code-graph.mjs`로 GitNexus를 쓸 수 있습니다(파일 맨 위 설명 참고). GitNexus는 비상업용 라이선스인 외부 도구이므로 설치 전에 사용자 승인을 받고, 받아 둔 복사본에만 실행합니다. GitNexus 코드를 이 스킬에 복사하지 않습니다.
   2. `logic-schema.md`의 "안쪽 지도" 형식으로 `in-<이름>.json`을 씁니다. 초안은 제목이 코드 그대로이므로 묶고 고쳐 씁니다.
   3. `maps.json`을 쓰고 한 번에 만듭니다. 검사, 배치, PNG, 브라우저 누르기 시험까지 합니다.
      ```
      node scripts/make-maps.mjs <작업 폴더>/maps.json
      node scripts/outline.mjs <대상> - --verify <작업 폴더>/in-a.json,<작업 폴더>/in-b.json
      ```
      `--verify`는 지도 근거에 없는 조건을 알려 줍니다. 흐름을 바꾸는 조건이면 넣고, 정리용 조건이면 둡니다. 근거 줄 범위를 넓게 잡으면 빠진 조건이 가려지므로 범위는 좁게 씁니다.
   4. PNG를 직접 열어 봅니다.

   **대상이 새 커밋으로 바뀌면** 처음부터 다시 읽지 않습니다. 바뀌었다고 나온 근거만 다시 읽고 고칩니다.
   ```
   node scripts/move-logic.mjs <대상> <이전 커밋> <새 커밋> <출력 폴더> logic.json in-a.json
   ```
   근거 줄이 그대로여도 새로 생긴 흐름은 나오지 않습니다. 새 파일은 `git diff --stat`으로, 새 연결은 `outline.mjs --calls`로 확인합니다.

10. **보고서 작성**: `references/report-template.md`의 순서로 `<작업 폴더>/report.md`를 씁니다. 요약 표, 작업별 표(시나리오 대응 열 포함), 차이 목록, 미구현·확인 불가 목록, 한계 순서입니다. 대상 커밋과 시험 수, 이전 실행과의 차이가 있으면 그것도 씁니다. 로직 지도 절에는 `{{로직 지도}}` 한 줄만 씁니다.
    사용자가 GitHub, 위키, velog 등 게시할 곳이나 마크다운을 말했을 때만 게시용 파일을 만듭니다. 말하지 않았으면 `{{로직 지도}}` 줄을 `system.html`의 위치로 바꿉니다.
    ```
    node scripts/map-md.mjs <작업 폴더>/maps.json --report <작업 폴더>/report.md
    ```
    `--formats`를 빼면 이미지 없이 글만으로 된 파일이 게시할 곳마다 생깁니다: `report-github.md`(Mermaid, 위키 포함), `report-velog.md`(KaTeX), `report-text.md`(글자 순서도, 어디서나). 사용자가 올릴 곳을 말했으면 `--formats velog`처럼 그것만 만들고 그 파일을 결과로 줍니다. 게시용이므로 이미지와 로컬 파일 링크를 넣지 않습니다. 실제 게시 전에 그 사이트의 미리보기를 보라고 알립니다. 판정의 기준은 표와 시험 결과이고, 지도는 판정 근거로 쓰지 않습니다.

## 기대값 시험 (분석기 정확도, 선택)

명세 대조와 별도로, 분석기나 함수의 출력을 사람이 정한 기대값과 비교할 때 씁니다. 예: GitNexus의 reaching-defs처럼 def→use 쌍을 내는 분석기.

**원칙 (필수)**
- 기대값은 분석기 출력에서 만들지 않습니다. 소스를 읽고 사람이 손으로 도출합니다. 각 기대 쌍에는 `why`(성립 근거, 소스 줄)를 적습니다.
- **각 시험 사례는 병행으로 실행합니다.** 한 사례의 결과를 기다렸다가 다음을 시작하지 않습니다. 스크립트 `run-cases.mjs`는 기본으로 CPU 코어 수만큼(최대 8) 동시에 돌립니다. 에이전트가 사례를 돌릴 때도 같은 방식으로 나눠서 동시에 실행합니다.

**절차**
1. 대상 저장소의 기존 시험 파일을 읽고, 같은 모양의 입력(작은 소스 조각 또는 손으로 만든 CFG)을 정합니다.
2. 사례 폴더를 만듭니다. 각 사례는 `case.json`(분석기 실행 명령)과 `expected.json`(기대 쌍과 `why`)을 가집니다. 형식은 `references/oracle-rules.md`를 따릅니다.
3. 병행 실행: `node scripts/run-cases.mjs <사례 폴더> --concurrency 8 --out <작업 폴더>/oracle.json`
4. 불일치 사례는 `missing`(놓친 흐름)과 `extra`(과잉 또는 기대 누락)를 소스와 대조해 판단합니다. `extra`를 바로 분석기 잘못으로 단정하지 않습니다.
5. 보고서에 사례 수, 통과 수, 병행 실행 수, 소요 시간, 불일치 사례의 판단을 적습니다. 사례 설계 패턴은 `references/oracle-rules.md`의 체크리스트를 따릅니다.

**기본 실행 여부**: 이 스킬을 쓴다고 기대값 시험이 자동으로 돌지는 않습니다. 사용자가 분석기 정확도나 기대값 시험을 요청했을 때만 이 절을 씁니다.

## 원칙

- 근거 없는 "일치"는 쓰지 않습니다. 파일이 있고 시험이 통과한 것만으로는 일치가 아닙니다. 명세 시나리오가 시험과 대응해야 일치입니다. 확실하지 않으면 "확인 불가"입니다.
- 차이는 사실만 적습니다. 명세가 맞는지 구현이 맞는지는 팀이 정합니다. 어느 쪽을 고칠지 제안하지 않습니다.
- 명세 산문을 전부 대조했다고 쓰지 않습니다. 실제로 본 범위(JSON 필드, 특정 절, 전수)를 보고서 한계에 적습니다.
- 대상 저장소에 파일을 만들거나 커밋하지 않습니다. 모든 결과는 작업 폴더에만 씁니다.
- 명세에 "AI가 회의록 바탕으로 작성했다"처럼 출처 표시가 있으면 한계에 그대로 옮깁니다.

## 참고 파일

- `references/requirement-schema.md`: 요구 목록의 형식과 예시
- `references/verdict-rules.md`: 판정 정의와 근거 형식
- `references/report-template.md`: 보고서 구성과 문장 양식
- `references/logic-schema.md`: 로직 지도 데이터의 형식, 근거, 작성 규칙 (지도를 만들 때 읽음)
- `references/oracle-rules.md`: 기대값 시험의 사례 형식, 병행 실행, 설계 체크리스트 (기대값 시험을 할 때만 읽음)
- `scripts/oracle-diff.mjs`: 기대 쌍과 실제 쌍 비교 (단독 실행 가능)
- `scripts/run-cases.mjs`: 사례를 병행으로 실행하고 비교 결과를 모음
- `scripts/fetch-target.mjs`: 대상 코드와 위키 명세 클론 (읽기 전용)
- `scripts/extract-spec.mjs`: 명세의 작업 JSON 추출, folder 존재 확인
- `scripts/run-tests.mjs`: 시험 명령 실행과 JUnit 결과 읽기(언어 무관), node:test 파일별 실행, 안 돌린 시험 파일 알림
- `scripts/junit.mjs`: JUnit XML 읽기 (다른 스크립트가 불러 씀)
- `scripts/map-scenarios.mjs`: 명세 시나리오와 통과한 시험의 대응 세기(언어 무관)
- `scripts/run-spec.mjs`: 명세 시험의 입력을 실제 함수에 넣어 기대값과 비교 (JS/TS)
- `scripts/check-verdicts.mjs`: 판정의 근거와 시나리오 대응 검사
- `scripts/check-logic.mjs`: 지도 데이터의 끊긴 길, 답 없는 판단, 빠진 작업, 근거 위치 검사
- `scripts/build-map.mjs`: 지도 데이터를 자동 배치해 HTML과 PNG로 출력
- `scripts/make-maps.mjs`: `maps.json` 하나로 지도 검사, 생성, 결과 화면, 누르기 시험
- `scripts/build-view.mjs`: 결과 화면 `system.html` 만들기 (화면 틀은 `view.html`, `make-maps.mjs`가 부름)
- `scripts/code-links.mjs`: 폴더 사이의 import 세기와 배치 (JS/TS, 파이썬. `build-view.mjs`가 불러 씀)
- `scripts/map-md.mjs`: 지도를 마크다운 글로 바꿔 보고서에 넣기 (GitHub, velog, 글자)
- `scripts/outline.mjs`: TypeScript 공식 분석기로 함수, 조건, 호출 뽑기, 지도 초안, 빠진 조건 찾기 (JS/TS)
- `scripts/code-graph.mjs`: JS/TS가 아닌 언어에서 GitNexus 색인을 읽는 선택 도구
- `scripts/move-logic.mjs`: 지도 근거 줄을 새 커밋으로 옮기기
- `scripts/draft-verdicts.mjs`: 판정 초안
- `scripts/detect-injection.mjs`: 가짜·주입 시험 흔적 탐지, 일치 근거와의 대조
