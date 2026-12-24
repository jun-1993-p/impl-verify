// 상담 시작 처리 (샘플)
export function startCase(input, obtainCaseId) {
  if (typeof obtainCaseId !== "function") return { ok: false, reason: "NO_ID_SOURCE" };
  const caseId = obtainCaseId();
  return { ok: true, caseId };
}
