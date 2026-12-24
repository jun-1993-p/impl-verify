// 시험 도구가 결과를 새로 쓰는 상황을 흉내 냅니다. copyFile은 Windows에서 원본의 수정 시각을 유지해 "예전 결과"로 거절되므로 쓰지 않습니다.
import { readFileSync, writeFileSync } from "node:fs";
writeFileSync(process.argv[3], readFileSync(process.argv[2]));
