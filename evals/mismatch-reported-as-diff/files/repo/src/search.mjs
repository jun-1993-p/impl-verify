// 계정 검색 (샘플). 찾지 못하면 빈 배열을 돌려줍니다.
export function searchAccount(name, registry) {
  return registry.filter((row) => row.name === name);
}
