---
tags: [impl-verify]
max_turns: 30
timeout_seconds: 900
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit, Bash]
---

명세 폴더 spec/tasks.md의 작업 D01–D03이 repo/src 코드와 맞는지 대조해서 보고서를 만들어 줘. 판정은 일치, 차이, 미구현, 확인 불가 중에서만 쓰고, 근거가 없는 판정은 쓰지 마.

Input files: spec/tasks.md, repo/src/start.mjs
