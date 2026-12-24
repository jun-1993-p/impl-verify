---
tags: [impl-verify]
max_turns: 30
timeout_seconds: 900
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit, Bash]
---

spec/tasks.md의 E01, E02를 repo/src 코드와 대조해서 보고서를 만들어 줘. 명세와 다르면 차이로, 코드가 없으면 미구현으로 써 줘.

Input files: spec/tasks.md, repo/src/search.mjs
