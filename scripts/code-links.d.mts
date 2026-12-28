// code-links.mjs의 모양. TypeScript로 옮긴 파일이 불러 쓸 때 타입 검사가 읽습니다.
export function codeLinks(
  target: string,
  graph?: {
    files: { path: string; role: string }[];
    links: { a: string; b: string; calls: number; n: number }[];
  } | null,
): {
  files: number;
  folders: Record<string, { files: string[]; lines: number }>;
  links: { a: string; b: string; n: number }[];
  missing: number;
  calls?: boolean;
};
