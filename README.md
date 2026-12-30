# spec-atlas

> 0.4.0에서 이름을 `impl-verify`에서 `spec-atlas`로 바꿨습니다. 예전 이름으로 설치했다면 지우고 새 이름으로 다시 설치합니다. 앞서 만든 `~/impl-verify-results`의 결과는 그대로 쓸 수 있습니다.

명세 문서와 실제 코드를 작업 단위로 대조해 **일치·차이·미구현·확인 불가**를 판정하는 에이전트 스킬(`SKILL.md`)입니다. 결과는 사람이 눌러 보는 **결과 화면**(`atlas.html`)과 AI가 읽는 **글**(`atlas.md`) 두 파일입니다. 한 번 부르면 준비부터 결과까지 전부 실행합니다.

반복되는 일(명세 추출, 시험 실행, 근거 확인, 지도 배치)은 스크립트가 하고, 명세 해석과 최종 판정은 에이전트가 합니다. 모든 판정에는 `파일:줄` 근거가 붙고, 근거가 없으면 "일치"를 쓸 수 없습니다.

![예제 가게의 결과 화면](docs/preview.png)

![코드 탐색에서 함수를 골라 이어진 것과 코드를 함께 보는 모습](docs/explorer.png)

## 할 수 있는 일

- **명세 대조:** 명세의 시나리오가 실제로 통과한 시험과 맞는지 세고 판정합니다.
- **로직 지도:** 판단, 분기, 되돌아가는 길을 한 장으로 그립니다. 상자를 누르면 규칙이 보이고, 함수·조건 단위의 안쪽 지도로 들어갈 수도 있습니다.
- **선 검사:** 지도의 선마다 코드에서 실제로 이어지는 길을 찾습니다. 순서가 반대이거나 답(예/아니오)이 틀린 선은 거절하고, 길을 못 찾은 선은 점선으로 그립니다. 값으로 넘긴 함수, 기다린 응답, 던진 오류까지 따라갑니다.
- **흐름 따라가기:** 시작 칸부터 답을 고르며 한 칸씩 가 볼 수 있습니다.
- **코드 탐색:** 접힌 폴더, 파일, 함수는 점으로 보이고, 고른 것과 이어진 것에만 이름이 붙습니다. 폴더를 펼치면 파일이, 파일을 펼치면 함수가 나옵니다. 코드는 지도 옆에 열립니다. 끌어 옮기고, 두 함수 사이의 길을 찾고, 바꾸면 영향받는 곳을 볼 수 있습니다.
- **데이터 흐름:** 판단에 쓰인 값이 어디서 왔는지 보여 주고, 중요한 값이 다음 칸까지 전해지는지 검사합니다.
- **변경 영향:** 새 커밋으로 다시 실행하면 다시 볼 작업과 칸을 골라 줍니다.
- **빠진 기능 찾기:** 지도에 없는 폴더가 있으면, 넣거나 이유를 적기 전에는 끝나지 않습니다.
- **확인할 후보:** 받는 곳이 없는 API 경로, 응답에 없는 항목, 받는 곳이 없는 신호, 외부 입력이 닿는 위험한 곳을 모읍니다.
- **말로 찾기:** "얼굴이 같은 사람인지 비교"라고 쓰면 `compareFaces`를 찾습니다. 글자와 뜻을 함께 봅니다. 모델은 내 컴퓨터에서만 돕니다.
- **Cypher 질의:** "아무도 부르지 않는 함수", "서로 쓰는 폴더"처럼 관계를 묻고, 결과를 코드 그림에서 봅니다.
- **위키와 보고서:** 흐름, 폴더, 작업, API 설명과 판정 보고서를 화면의 탭에서 읽습니다. 보고서의 작업 번호는 지도의 칸으로, `파일:줄`은 코드로 이어집니다.
- **AI가 읽을 글:** 판정, 차이, 흐름, 폴더를 `atlas.md` 하나에 담습니다. 어디에도 자동으로 올리지 않습니다.
- **게시용 보고서(요청할 때):** 지도를 이미지 파일 없이 마크다운 글로 넣습니다. GitHub와 velog가 그림으로 바꿔 보여 줍니다.
- **입력 직접 비교:** 명세에 적힌 시험 입력을 실제 함수에 넣어 기대값과 비교합니다(JS/TS).
- **근거 검사:** 없는 파일, 틀린 줄 번호, 끊긴 길, 가짜 객체로만 통과한 시험을 찾습니다.
- **기대값 시험:** 분석기의 출력을 사람이 정한 정답과 비교합니다(선택).

## 필요한 것

| 도구 | 언제 |
|---|---|
| Claude Code | 항상 |
| Node.js 24 이상 | 항상 |
| 인터넷 연결 | 처음 한 번. 함께 들어 있는 색인 도구(`atlas/`)의 부품을 `atlas/node_modules`에 받습니다. 약 2분, 160MB입니다 |
| `git` | 항상 |
| 대상 저장소의 시험 도구(pytest, vitest 등) | 시험을 실행할 때 |
| Chrome 또는 Edge | 지도를 PNG로 저장하거나 눌러 보는 시험을 할 때. 없어도 HTML은 만들어집니다 |
| TypeScript 5.x | JS/TS의 함수·조건을 자동으로 뽑을 때. 대상에 이미 있으면 그것을 씁니다 |

직접 설치할 npm 패키지는 없습니다. 결과 화면은 인터넷 없이 열립니다. Windows 11에서 직접 써 보며 확인했습니다. macOS와 Linux에서는 자동 시험(CI)만 통과했습니다. Windows에서는 Git Bash가 필요합니다.

## 설치

정식 출시 전(0.1대)이라 사용법과 파일 형식이 바뀔 수 있습니다.

아래 두 방법 중 **하나만** 씁니다. 둘 다 설치하면 같은 스킬이 두 번 나타납니다.

### 방법 1: Claude Code 플러그인

Claude Code 안에서 입력합니다.

```text
/plugin marketplace add jun-1993-p/spec-atlas
```

```text
/plugin install spec-atlas@spec-atlas
```

터미널에서도 할 수 있습니다.

```bash
claude plugin marketplace add jun-1993-p/spec-atlas
claude plugin install spec-atlas@spec-atlas
```

호출 이름은 `/spec-atlas:spec-atlas`입니다. 목록에 없으면 `/reload-plugins`를 입력하거나 Claude Code를 다시 시작합니다.

```bash
# 업데이트
claude plugin marketplace update spec-atlas
claude plugin update spec-atlas@spec-atlas

# 제거
claude plugin uninstall spec-atlas@spec-atlas
claude plugin marketplace remove spec-atlas
```

### 방법 2: git clone

스킬을 직접 고쳐 쓰거나 짧은 이름 `/spec-atlas`로 부르고 싶을 때 씁니다.

```bash
# macOS, Linux, Git Bash
git clone https://github.com/jun-1993-p/spec-atlas ~/.claude/skills/spec-atlas
```

```powershell
# Windows PowerShell
git clone https://github.com/jun-1993-p/spec-atlas "$HOME\.claude\skills\spec-atlas"
```

- 한 프로젝트에서만 쓰려면 그 프로젝트의 `.claude/skills/spec-atlas`에 clone합니다.
- 업데이트는 그 폴더에서 `git pull`, 제거는 폴더 삭제입니다.

## 사용

Claude Code에서 말로 요청합니다.

- "이 저장소가 `docs/spec` 명세대로 구현됐는지 검증해줘"
- "https://github.com/owner/repo 를 위키 명세와 대조해줘"
- "이 시스템의 로직 지도를 그려줘"
- "승인 단계를 함수 단위로 자세히 그려줘"

명세가 없어도 로직 지도는 만들 수 있습니다. 로컬 폴더를 줘도 원격(`origin`)에 등록된 최신 커밋을 따로 받아 봅니다. 결과는 `~/spec-atlas-results/<이름>-<커밋>`에 남습니다.

| 파일 | 내용 |
|---|---|
| `atlas.html` | 한눈에 보는 화면. 흐름, 코드 탐색, 확인할 곳, 위키, 보고서, 명세와의 차이, 실제 코드 |
| `atlas.md` | AI가 읽는 글. 판정, 차이와 한계, 흐름, 폴더, 더 묻는 법 |
| `report-github.md` (요청할 때) | GitHub 저장소와 위키에 올릴 보고서. 지도는 Mermaid |
| `report-velog.md` (요청할 때) | velog에 올릴 보고서. 지도는 KaTeX |
| `report-text.md` (요청할 때) | 그 밖의 곳에 올릴 보고서. 지도는 글자 순서도 |
| `evidence/` | 근거 자료. 판정(`verdicts.json`), 지도 자료(`logic.json`, `in-*.json`), 선마다 코드에서 찾은 길(`flow-check.txt`) |

### 판정의 뜻

| 판정 | 뜻 |
|---|---|
| 일치 | 근거가 있고, 명세 시나리오가 모두 통과한 시험과 대응함 |
| 차이 | 코드가 있지만 명세와 동작이 다름 |
| 미구현 | 찾아봤지만 대응하는 코드가 없음 |
| 확인 불가 | 근거가 모자라거나 이 컴퓨터에서 확인할 수 없음. 고장이라는 뜻이 아닙니다 |

자동 초안은 "일치"와 "확인 불가"만 냅니다. "차이"와 "미구현"은 에이전트가 코드를 읽고 정합니다.

## 명세 형식

프로젝트 안에 `atlas.json`(`spec-redefine` 스킬이 만듦)이 있으면 그것을 명세로 씁니다. 없으면 GitHub 위키, 이슈, 대상의 md 전체를 모읍니다.

md에 아래처럼 `~~~json` 블록이 있으면 스크립트가 자동으로 읽습니다. 블록이 없는 글은 에이전트가 직접 읽어 요구를 뽑습니다.

```text
~~~json
{ "id": "T01", "title": "합계", "folder": "pricing", "tests": [{ "scenario": "정상" }, { "scenario": "경계" }] }
~~~
```

`folder`는 대상 저장소나 그 안의 `src/`를 기준으로 한 구현 폴더입니다. 시나리오 이름을 시험 이름이나 매개변수 이름(`test_total[정상]`)에 넣으면 자동으로 맞춰집니다.

## 지원 언어

| 기능 | 지원 |
|---|---|
| 명세 추출, 근거 검사, 로직 지도 | 언어와 무관 |
| 시험 실행, 시나리오 대응 | JUnit XML을 내는 도구와 Node의 `node:test`. pytest와 `node:test`는 실제로 실행해 확인했고 Go, Vitest, Maven은 결과 형식 표본으로만 확인했습니다 |
| 명세 입력 직접 비교 | JS/TS. TS도 됩니다 |
| 조건의 흐름 읽기 | 문법 나무에서 언어별 규칙 없이 읽습니다. JS/TS, 파이썬, Go, Dart, Java, Rust에서 확인했습니다 |
| 함수 호출, 값 따라가기, 코드 탐색 | JS/TS, 파이썬, Go, Dart. 다른 언어는 한 파일 안에서 따라가고(Rust에서 확인), 파일 사이는 이름으로 짐작합니다 |
| API, 신호, 외부 입력 | 이름과 글자 모양으로 찾습니다. 언어와 무관하지만 후보일 뿐입니다 |
| 가짜 객체 검사 | 이름과 문구로 찾습니다. 언어별 모킹 문법을 모두 알지는 못합니다 |

## 예제로 확인하기

`examples/shop`은 일부러 결함을 넣은 작은 파이썬 프로젝트입니다. Claude Code에서 "examples/shop을 그 안의 spec 명세와 대조해줘"라고 하면 전부 실행됩니다. 스크립트만 하나씩 확인하려면 저장소 폴더의 Git Bash나 macOS·Linux 셸에서 실행합니다. pytest가 필요합니다.

```bash
mkdir -p work
node scripts/extract-spec.mjs examples/shop/spec work/spec --target examples/shop
node scripts/run-tests.mjs examples/shop --cmd "python -B -m pytest -p no:cacheprovider -o junit_family=xunit1 --junitxml={junit}" --out work/tests.json
node scripts/map-scenarios.mjs examples/shop work/spec --tests work/tests.json --out work/coverage.json
node scripts/draft-verdicts.mjs work > work/verdicts.json
node scripts/check-verdicts.mjs examples/shop work/verdicts.json
cp examples/shop/logic.json examples/shop/maps.json work/
node scripts/flow.mts index examples/shop --db work/flow.db
node scripts/graph.mts analyze examples/shop --db work/flow.db --out work/graph.json --maps work/logic.json --verdicts work/verdicts.json
node scripts/make-maps.mjs work/maps.json   # work/atlas.html
```

시험 8건 중 1건 실패, 1건 건너뜀이 정상입니다. 두 번째 명령은 실패한 시험이 있으므로 종료 코드 1로 끝납니다.

| 작업 | 상황 | 판정 |
|---|---|---|
| T01 합계 | 시나리오 3개가 모두 통과 | 일치 |
| T02 쿠폰 | 만료를 확인하지 않는 결함 | 확인 불가 |
| T03 재고 | 시험 하나를 건너뜀 | 확인 불가 |
| T04 주문 상태 | 사례 파일로 전부 시험 | 일치 |
| T05 환불 | 구현 폴더가 없음 | 확인 불가 |

pytest 없이 스크립트만 확인하려면 `node --test tests/*.test.mjs`를 실행합니다. 스크립트를 고친 뒤에는 `npx prettier@3.10.3 --write scripts tests`로 형식을 맞춥니다. `.mts` 파일의 타입은 `npm ci --prefix atlas` 뒤에 `node atlas/node_modules/typescript/bin/tsc -p .`로 검사합니다. 셋 다 PR마다 CI가 확인합니다.

## 결과에 묻기

```bash
node scripts/ask.mjs find "동의를 거둬들이는 곳"
node scripts/ask.mjs cypher "MATCH (a:Function)-[:CALLS]->(b) RETURN b.name, count(*) AS n ORDER BY n DESC LIMIT 5"
node scripts/ask.mjs serve     # 화면에서도 뜻으로 찾기. 이 컴퓨터에서만 열리는 주소가 나옴
```

- 화면의 "묻기" 탭에서도 됩니다. 칸 하나에 평소 말이나 Cypher를 쓰면 알아서 가려 실행합니다. 파일을 바로 열면 글자 찾기와 Cypher가 되고, 뜻으로 찾기는 `serve`로 열어야 됩니다.
- Cypher는 읽기만 됩니다. `MATCH`, `OPTIONAL MATCH`, `WHERE`, `WITH`, `UNWIND`, `RETURN`, 집계, `*1..3`, `shortestPath`를 씁니다. `UNION`, `CALL`, `EXISTS {}`는 안 됩니다.
- 함수 1,842개인 저장소에서, 정답을 먼저 정해 둔 질문 20개로 쟀습니다. 맞는 코드가 10위 안에 든 것은 글자만 9개, 글자와 뜻을 합치면 14개였습니다. 못 찾는 질문도 있으니 다른 말로도 찾아 보세요.

## 알아둘 점

- 뜻으로 찾기에 쓸 모델과 부품(약 280MB)을 처음 한 번 `meaning/`에 받습니다. 필요 없으면 `start`에 `--no-meaning`을 붙입니다. 뜻 자료를 처음 만들 때 함수 2천 개에 1분 반쯤 걸리고, 다음부터는 바뀐 것만 계산합니다.
- `atlas.html`에는 대상의 소스 코드(최대 4MB)와 저장소 주소가 들어가고, `atlas.md`에도 파일 이름과 주소가 들어갑니다. 비공개 저장소의 결과를 공유할 때 주의하세요.
- 시험을 실행하면 **대상 저장소의 코드가 내 컴퓨터에서 실행됩니다.** 믿을 수 있는 저장소에만 쓰세요.
- velog용 지도는 공개된 velog 소스의 변환 과정으로 확인했습니다. 올리기 전에 미리보기를 확인하세요. 휴대폰에서는 폭이 넘칠 수 있습니다.
- 스킬은 대상 코드를 고치거나 원격에 올리지 않도록 지시합니다. 다만 대상의 시험이나 빌드 명령이 만드는 파일은 막지 못합니다.
- 시험 이름이 맞아도 내용이 다를 수 있습니다. 중요한 "일치"는 시험 본문을 확인하세요.
- 실선은 코드에 그 길이 있다는 뜻입니다. 실제 값으로 그 길을 지난다는 뜻은 아닙니다. 실행 중에 이름을 만들어 부르는 함수처럼 글자로 알 수 없는 연결은 빠질 수 있습니다. 제목과 설명이 코드의 뜻과 맞는지는 사람이 확인해야 합니다.

## 라이선스

[MIT](LICENSE). 함께 넣은 코드와 외부 도구의 라이선스는 [NOTICE.md](NOTICE.md)에 적었습니다.
