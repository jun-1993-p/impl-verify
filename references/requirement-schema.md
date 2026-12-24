# 요구 목록 형식

명세에서 뽑은 요구는 아래 JSON 배열로 저장합니다. 이 파일이 이후 판정과 보고서의 기준이 됩니다.

```json
[
  {
    "id": "D01",
    "owner": "홍길동",
    "title": "Intake와 상담 시작",
    "requirements": [
      {
        "text": "입력 객체의 issued 필드로 발급 번호를 받는다",
        "source": { "file": "작업-명세.md", "section": "Intake와 상담 시작", "line": 120 },
        "kind": "input",
        "acceptance": "issued가 없으면 INVALID"
      }
    ],
    "tests_in_spec": 12
  }
]
```

## 필드

- `id`: 명세의 작업 ID. 보고서 표의 행 기준입니다.
- `owner`: 담당자. 없으면 빈 문자열입니다.
- `requirements[].text`: 요구를 한 문장으로 적습니다. 명세 문장을 그대로 옮겨도 됩니다.
- `requirements[].source`: 명세 위치. 파일, 절 제목, 줄 번호를 모두 적습니다. 줄을 모르면 `null`로 두고 절 제목만 적습니다.
- `requirements[].kind`: `input`, `output`, `error`, `order`, `policy` 중 하나. 판정에 쓰지 않고 보고서 정렬에만 씁니다.
- `requirements[].acceptance`: 수용 기준을 확인할 수 있는 문장. 명세에 수용 기준이 없으면 요구 문장을 그대로 씁니다.
- `tests_in_spec`: 명세 JSON의 시험 사례 수. 없으면 0입니다.

## 나누는 기준

- 한 작업에 요구가 여러 개면 요구마다 항목을 나눕니다. 판정도 작업 단위가 아니라 요구 단위로 합니다.
- 명세가 "~할 수 있다", "~해야 한다" 같은 조건부로 쓰면 `kind`를 `policy`로 두고 `acceptance`에 조건을 그대로 적습니다.
- 같은 문장이 여러 절에 반복되면 가장 자세한 절 하나만 씁니다. 나머지는 한계에 "중복 생략"으로 적습니다.

## 판정 입력 형식

요구마다 판정은 아래 형식으로 기록하고 `check-verdicts.mjs`에 넘깁니다.

```json
[
  {
    "id": "D01",
    "requirement": "입력 객체의 issued 필드로 발급 번호를 받는다",
    "verdict": "차이",
    "evidence": ["src/start/decide-route.ts:42"],
    "note": "issued를 읽지 않고 인자로 받음"
  }
]
```

`id`는 요구 목록의 `id`와 같아야 합니다. 요구 단위로 나누었다면 `requirement`로 구분합니다.
