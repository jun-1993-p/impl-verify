// flow.mts와 values.mts가 함께 쓰는 자료 모양. 타입만 있어 실행되는 것은 없습니다.
import type { Node } from "web-tree-sitter";

export type { Node };
/** [줄(1부터), 열(0부터)] */
export type Pos = [number, number];

/** 흐름의 한 칸. 문장 하나나 조건 하나 */
export interface Atom {
  fn: Fn;
  kind: "stmt" | "cond" | "entry" | "exit";
  s: Pos;
  e: Pos;
  text: string;
  /** 다음 칸과 그리로 가는 까닭: seq, 참, 거짓, 반환, 오류, 값 … */
  out: { to: Atom; k: string }[];
  no?: Atom;
}

export interface Param {
  s: number;
  name: string;
  rest: boolean;
}

export interface Fn {
  file: string;
  name: string;
  nameLine: number | null;
  /** 이름이 코드에 적혀 있는지. 콜백은 false */
  named: boolean;
  arg: Pos | false | null | undefined;
  s: Pos;
  e: Pos;
  outer: Fn | null;
  atoms: Atom[];
  /** 함수 밖, 파일 맨 위의 코드 */
  top: boolean;
  entry: Atom;
  exit: Atom;
  /** 아래 셋은 values가 채움. 결과가 머무는 자리, 인자, 인자를 알기 전에 불린 곳 */
  ret: number;
  params: Param[];
  pending: Call[] | null;
}

/** 파일 하나에서 읽은 함수와, 바로 뒤에 괄호가 오는 이름 */
export interface FileFlow {
  fns: Fn[];
  names: { name: string; at: Pos; dot: boolean }[];
}

/** 값이 머무는 곳 */
export interface Slot {
  label: string;
  file: string | null;
  p: Pos | null | undefined;
  kind: string;
  syms?: number[];
  /** 저장소 밖의 이름 */
  ext?: boolean;
  text?: string;
  call?: Call;
  base?: number;
  key?: string;
  param?: Fn;
}

/** 객체, 클래스, 함수처럼 항목을 가진 것 */
export interface Obj {
  label: string;
  file: string;
  p: Pos;
  fields: Map<string, number>;
  copyTo: Set<number>;
  fn?: Fn;
  cls?: boolean;
  parent?: number;
  rest?: number[];
}

export interface Arg {
  s: number;
  name?: string;
  spread?: boolean;
}

export interface Call {
  r: number;
  args: Arg[];
  to: Set<number>;
  fns: Set<Fn>;
  f: number;
  recv: number;
  name: string;
  file: string;
  p: Pos;
  fn: Fn;
  n: number;
  ctor?: Call;
  /** flow가 채움. 부르는 줄이 든 칸 */
  atom?: Atom | null;
}

export interface Load {
  o: number;
  n: string;
  r: number;
  read?: boolean;
  up?: Set<number>;
}

export interface Store {
  o: number;
  n: string;
  v: number;
  at: Place;
  syms?: number[];
}

export interface Place {
  file: string;
  p: Pos;
}

export interface Wait extends Place {
  s: number;
  sure: Set<Fn>;
  fns: Set<Fn>;
}

export interface Literal extends Place {
  text: string;
  s: number;
  role: string | null;
  key: string | null;
  fn: Fn;
  cut: boolean;
}

/** 색인이 아는 이름 */
export interface Sym {
  key: string;
  name: string;
  line: number;
  col: number;
}
export interface Ref extends Sym {
  kind: string;
  path: string;
  sl: number;
}

/** values가 코드를 읽을 때 쓰는 것 */
export interface Source {
  files: string[];
  root(file: string): Node | null;
  file(file: string): FileFlow | null;
  at(file: string, p: Pos): Atom | null;
  /** "줄:열" → 그 자리의 이름이 가리키는 것 */
  rel(file: string): Map<string, Ref[]>;
  defs(file: string): Map<string, Sym[]>;
  fnOf(file: string, name: string, line: number): Fn | undefined;
  isFn(n: Node): boolean;
}

/** 이어진 자리와, 그 값 그대로(0)인지 그 값으로 만든 것(1)인지 */
export type Link = [slot: number, k: number];

export interface Values {
  waits: Wait[];
  thens: [Fn, Fn][];
  S: Slot[];
  O: Obj[];
  C: Call[];
  lits: Literal[];
  out: Link[][];
  into: Link[][];
  pts: Set<number>[];
  strict: Map<Call, Set<Fn>>;
  events: Map<Call, Set<Fn>>;
  maybe: Map<Call, Set<Fn>>;
  later: (Place & { fn: Fn })[];
  LOD: Load[];
  STO: Store[];
}

/** 지도 파일(logic.json)에서 선 검사와 분석이 읽고 쓰는 부분 */
export interface MapNode {
  id: string;
  title: string;
  kind?: string;
  evidence?: string[];
  /** 이 칸이 맡은 작업의 id */
  tasks?: string[];
}
export interface MapEdge {
  from: string;
  to: string;
  label?: string;
  when?: string;
  evidence?: string[];
  carries?: string;
  proof?: string;
  guess?: string;
  event?: boolean;
  carried?: string[];
  inferred?: boolean;
}
export interface LogicMap {
  nodes: MapNode[];
  edges: MapEdge[];
  external?: Record<string, string>;
  /** 제품이 아닌 폴더 */
  tools?: string[];
  /** 지도에서 뺀 폴더와 그 이유 */
  omit?: Record<string, string>;
  /** 폴더가 하는 일 */
  folders?: Record<string, string>;
}
