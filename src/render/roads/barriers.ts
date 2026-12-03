import type { Vec2, Vec3 } from '../../core/math/types';
import type { CrossSectionElement } from '../../core/network/types';
import type { MeshBuilder } from './MeshBuilder';
import { BARRIER_BASE_HEIGHT, COLORS, type Rgb } from './palette';

// 护栏分隔带（median 的 barrier 样式）的护栏本体。条带本身按其他高出路面的元素画成 BARRIER_BASE_HEIGHT 高的底座
// （端面、圆头收口、掉头段压平都沿用条带的画法），本体立在底座上：
// 城市道路是金属隔离栏（立柱、上下横栏、竖向栅栏），快速路和匝道是混凝土护栏（底宽顶窄的断面）。
// 画法从横断面元素判断（渲染层拿不到路网里的横断面定义），见 barrierLookAt。

export type BarrierKind = 'concrete' | 'fence';

/** 护栏的行车一侧：最左、最右条带是行车道外缘的单面护栏，背面竖直；其余是两面都朝行车道的中央护栏。 */
export type TrafficSide = 'left' | 'right' | 'both';

/** 一段连续的护栏：L、R 是条带左右边缘（路面高程）上逐点对应的点；open 为真的一端露在外面，要收口。 */
export interface BarrierRun {
  readonly L: readonly Vec3[];
  readonly R: readonly Vec3[];
  readonly startOpen: boolean;
  readonly endOpen: boolean;
}

function isBarrierAt(e: CrossSectionElement | undefined): boolean {
  return e !== undefined && isBarrier(e);
}

export function isBarrier(e: CrossSectionElement): boolean {
  return e.kind === 'median' && e.style === 'barrier';
}

/** 路缘一侧：条带不在行车一侧而是绿化带、人行道，或路段边缘。 */
function isRoadsideNeighbor(e: CrossSectionElement | undefined): boolean {
  return e === undefined || e.kind === 'sidewalk' || (e.kind === 'median' && e.style === 'green');
}

/**
 * 第 index 个条带（护栏）的画法：贴着绿化带、人行道或路段边缘的是路缘护栏（快速路、匝道，也包括合进组合路段的快速路幅），
 * 画单面混凝土护栏，行车一侧是另一边；两侧都是路面的是中央护栏：宽 1 m 以上或贴着另一道护栏的、没有人行道的横断面画混凝土，
 * 其余（城市道路）画金属隔离栏。
 */
export function barrierLookAt(elements: readonly CrossSectionElement[], index: number): { kind: BarrierKind; side: TrafficSide } {
  // 宽 1 m 以上的中央护栏，和紧贴另一道护栏的护栏（两幅快速路贴合），是混凝土护栏；城市道路的金属栏窄（0.5 m）
  const self = elements[index];
  const marked = (self?.width ?? 0) >= 1 || isBarrierAt(elements[index - 1]) || isBarrierAt(elements[index + 1]);
  const leftOff = isRoadsideNeighbor(elements[index - 1]);
  const rightOff = isRoadsideNeighbor(elements[index + 1]);
  if (leftOff && !rightOff) return { kind: 'concrete', side: 'right' };
  if (rightOff && !leftOff) return { kind: 'concrete', side: 'left' };
  return { kind: marked || !elements.some((e) => e.kind === 'sidewalk') ? 'concrete' : 'fence', side: 'both' };
}

/** 按每个点选网格（高架部分进投射阴影的结构网格）。 */
export type PickBuilder = (p: Vec3) => MeshBuilder;

export function addBarrierBody(run: BarrierRun, kind: BarrierKind, side: TrafficSide, pick: PickBuilder): void {
  if (run.L.length < 2) return;
  if (kind === 'concrete') addConcrete(run, side, pick);
  else addFence(run, pick);
}

// ---------- 混凝土护栏 ----------

/** 混凝土护栏顶面高出路面的高度。 */
const CONCRETE_HEIGHT = 0.85;
/** 断面折点：离行车一侧边缘的距离和高度（F 型护栏下部缓坡、上部陡坡）。 */
const CONCRETE_KNEE = { inset: 0.08, z: 0.3 };
/** 中央护栏顶面离两侧边缘的距离；单面护栏顶面离行车一侧边缘的距离。 */
const CONCRETE_TOP_INSET_BOTH = 0.16;
const CONCRETE_TOP_INSET_SINGLE = 0.3;
/** 露在外面的一端：护栏在这段长度内降到底座高度，不露出断面。 */
const CONCRETE_TAPER = 1.5;

/** 断面上的点：edge 为 −1/1 时从左/右边缘量 off（正值朝右），0 时从中线量；z 是高出路面的高度。按左 → 顶 → 右的顺序。 */interface ProfilePoint {
  readonly edge: -1 | 0 | 1;
  readonly off: number;
  readonly z: number;
}

function concreteProfile(side: TrafficSide): ProfilePoint[] {
  const B = BARRIER_BASE_HEIGHT;
  const H = CONCRETE_HEIGHT;
  const k = CONCRETE_KNEE;
  if (side === 'both') {
    const t = CONCRETE_TOP_INSET_BOTH;
    return [
      { edge: -1, off: 0, z: B },
      { edge: -1, off: k.inset, z: k.z },
      { edge: -1, off: t, z: H },
      { edge: 1, off: -t, z: H },
      { edge: 1, off: -k.inset, z: k.z },
      { edge: 1, off: 0, z: B },
    ];
  }
  const t = CONCRETE_TOP_INSET_SINGLE;
  if (side === 'right') {
    return [
      { edge: -1, off: 0, z: B },
      { edge: -1, off: 0, z: H },
      { edge: 1, off: -t, z: H },
      { edge: 1, off: -k.inset, z: k.z },
      { edge: 1, off: 0, z: B },
    ];
  }
  return [
    { edge: -1, off: 0, z: B },
    { edge: -1, off: k.inset, z: k.z },
    { edge: -1, off: t, z: H },
    { edge: 1, off: 0, z: H },
    { edge: 1, off: 0, z: B },
  ];
}

function addConcrete(run: BarrierRun, side: TrafficSide, pick: PickBuilder): void {
  const T = CONCRETE_TAPER;
  const d0 = arcLengths(run.L, run.R);
  const len = d0[d0.length - 1]!;
  const stops: number[] = [];
  if (run.startOpen) stops.push(T);
  if (run.endOpen) stops.push(len - T);
  const { L, R, d } = withStops(run.L, run.R, d0, stops);
  const scale = (s: number) => {
    let f = 1;
    if (run.startOpen) f = Math.min(f, s / T);
    if (run.endOpen) f = Math.min(f, (len - s) / T);
    return Math.max(0, f);
  };
  const B = BARRIER_BASE_HEIGHT;
  extrude(L, R, concreteProfile(side), false, COLORS.barrier, pick, (z, k) => B + (z - B) * scale(d[k]!));
}

// ---------- 金属隔离栏 ----------

/** 立柱：间距、截面边长、顶部高出路面的高度。 */
const POST_SPACING = 2.5;
const POST_SIZE = 0.08;
const POST_TOP = 1.06;
/** 上下横栏中心高出路面的高度、截面边长。 */
const RAIL_TOP = 1.0;
const RAIL_BOTTOM = 0.26;
const RAIL_SIZE = 0.05;
/** 竖向栅栏：间距、宽度、厚度。 */
const PICKET_SPACING = 0.2;
const PICKET_WIDTH = 0.03;
const PICKET_THICKNESS = 0.02;
/** 露在外面的一端：端柱离条带端口的距离，立在底座上。 */
const FENCE_END_INSET = 0.15;
const FENCE_COLOR = COLORS.fence;
const PICKET_COLOR = COLORS.fencePicket;

function addFence(run: BarrierRun, pick: PickBuilder): void {
  const d0 = arcLengths(run.L, run.R);
  const len = d0[d0.length - 1]!;
  const a = run.startOpen ? Math.min(FENCE_END_INSET, len / 2) : 0;
  const b = run.endOpen ? Math.max(len - FENCE_END_INSET, len / 2) : len;
  if (b - a < 1e-3) return;
  const cut = withStops(run.L, run.R, d0, [a, b]);
  const keep = cut.d.map((s, k) => (s >= a - 1e-9 && s <= b + 1e-9 ? k : -1)).filter((k) => k >= 0);
  const L = keep.map((k) => cut.L[k]!);
  const R = keep.map((k) => cut.R[k]!);
  const d = keep.map((k) => cut.d[k]! - a);
  const span = b - a;
  const h = RAIL_SIZE / 2;
  for (const zc of [RAIL_TOP, RAIL_BOTTOM]) {
    const rail: ProfilePoint[] = [
      { edge: 0, off: -h, z: zc - h },
      { edge: 0, off: -h, z: zc + h },
      { edge: 0, off: h, z: zc + h },
      { edge: 0, off: h, z: zc - h },
    ];
    extrude(L, R, rail, true, FENCE_COLOR, pick, (z) => z);
  }
  // 立柱均匀分布，两端各一根（相接的一端与相邻路段的端柱重合）
  const posts = Math.max(1, Math.round(span / POST_SPACING));
  const postAt: number[] = [];
  for (let i = 0; i <= posts; i++) postAt.push((span * i) / posts);
  for (const s of postAt) {
    const f = frameAt(L, R, d, s);
    box(f, POST_SIZE / 2, POST_SIZE / 2, BARRIER_BASE_HEIGHT, POST_TOP, FENCE_COLOR, pick(f.c));
  }
  // 栅栏：每两根立柱之间等距排列
  const gap = span / posts;
  const per = Math.max(1, Math.round(gap / PICKET_SPACING));
  for (let i = 0; i < posts; i++) {
    for (let j = 1; j < per; j++) {
      const f = frameAt(L, R, d, gap * i + (gap * j) / per);
      picket(f, pick(f.c));
    }
  }
}

/** 一根竖向栅栏：只画朝两侧的面，宽和厚都只有几厘米，侧面看不出来。 */
function picket(f: Frame, out: MeshBuilder): void {
  const w = PICKET_WIDTH / 2;
  const t = PICKET_THICKNESS / 2;
  const z0 = RAIL_BOTTOM;
  const z1 = RAIL_TOP;
  for (const sgn of [-1, 1]) {
    const a = f.at(sgn * t, -w, z1);
    const b = f.at(sgn * t, w, z1);
    out.wall(a, b, f.c.z + z0, f.c.z + z0, PICKET_COLOR, { x: f.lat.x * sgn, y: f.lat.y * sgn });
  }
}

/** 竖直的长方体：u 沿横向、v 沿路线方向，z0 到 z1 是高出路面的高度；底面不画。 */
function box(f: Frame, hu: number, hv: number, z0: number, z1: number, color: Rgb, out: MeshBuilder): void {
  const p00 = f.at(-hu, -hv, z1);
  const p10 = f.at(hu, -hv, z1);
  const p11 = f.at(hu, hv, z1);
  const p01 = f.at(-hu, hv, z1);
  out.quadUp(p00, p10, p11, p01, color);
  const bottom = f.c.z + z0;
  const neg = (v: Vec2): Vec2 => ({ x: -v.x, y: -v.y });
  out.wall(p00, p10, bottom, bottom, color, neg(f.dir));
  out.wall(p10, p11, bottom, bottom, color, f.lat);
  out.wall(p11, p01, bottom, bottom, color, f.dir);
  out.wall(p01, p00, bottom, bottom, color, neg(f.lat));
}

// ---------- 公用 ----------

/** 中线上一点的局部坐标：c 是中点（路面高程），lat 是朝右的横向单位向量，dir 是路线方向。 */
interface Frame {
  readonly c: Vec3;
  readonly lat: Vec2;
  readonly dir: Vec2;
  /** u 沿 lat、v 沿 dir、z 是高出 c 的高度。 */
  at(u: number, v: number, z: number): Vec3;
}

function frameAt(L: readonly Vec3[], R: readonly Vec3[], d: readonly number[], s: number): Frame {
  let k = 0;
  while (k + 2 < d.length && d[k + 1]! < s) k++;
  const span = d[k + 1]! - d[k]!;
  const t = span > 1e-9 ? Math.min(1, Math.max(0, (s - d[k]!) / span)) : 0;
  const l = lerp3(L[k]!, L[k + 1]!, t);
  const r = lerp3(R[k]!, R[k + 1]!, t);
  const c = lerp3(l, r, 0.5);
  const lat = unit({ x: r.x - l.x, y: r.y - l.y });
  const c0 = lerp3(L[k]!, R[k]!, 0.5);
  const c1 = lerp3(L[k + 1]!, R[k + 1]!, 0.5);
  const dir = unit({ x: c1.x - c0.x, y: c1.y - c0.y });
  return {
    c,
    lat,
    dir,
    at: (u, v, z) => ({ x: c.x + lat.x * u + dir.x * v, y: c.y + lat.y * u + dir.y * v, z: c.z + z }),
  };
}

/**
 * 沿 L/R 拉伸断面。断面点按左 → 顶 → 右排列，每条边的外法向是把边方向在（横向、竖向）平面里向外转 90°；
 * closed 为真时最后一点连回第一点。height(z, k) 给出第 k 个点处断面点的实际高度。
 */
function extrude(
  L: readonly Vec3[],
  R: readonly Vec3[],
  profile: readonly ProfilePoint[],
  closed: boolean,
  color: Rgb,
  pick: PickBuilder,
  height: (z: number, k: number) => number,
): void {
  const rings = L.map((l, k) => {
    const r = R[k]!;
    const w = Math.hypot(r.x - l.x, r.y - l.y);
    const lat = unit({ x: r.x - l.x, y: r.y - l.y });
    const c = lerp3(l, r, 0.5);
    return profile.map((p) => {
      const u = p.edge * (w / 2) + p.off;
      const s = 0.5 + u / Math.max(w, 1e-9);
      return { x: c.x + lat.x * u, y: c.y + lat.y * u, z: l.z + (r.z - l.z) * s + height(p.z, k) };
    });
  });
  const m = profile.length;
  const edges = closed ? m : m - 1;
  for (let k = 0; k + 1 < rings.length; k++) {
    const A = rings[k]!;
    const Bk = rings[k + 1]!;
    const lat = unit({ x: R[k]!.x - L[k]!.x, y: R[k]!.y - L[k]!.y });
    const out = pick(A[0]!);
    for (let j = 0; j < edges; j++) {
      const j1 = (j + 1) % m;
      const p = A[j]!;
      const q = A[j1]!;
      // 断面边在（横向、竖向）平面里的方向，外法向 = (−dz, du)
      const du = (q.x - p.x) * lat.x + (q.y - p.y) * lat.y;
      const dz = q.z - p.z;
      const hint = { x: lat.x * -dz, y: lat.y * -dz, z: du };
      out.quad(A[j]!, A[j1]!, Bk[j1]!, Bk[j]!, color, hint);
    }
  }
}

/** 沿中线的累计水平弧长。 */
function arcLengths(L: readonly Vec3[], R: readonly Vec3[]): number[] {
  const d = [0];
  for (let k = 1; k < L.length; k++) {
    const a = lerp3(L[k - 1]!, R[k - 1]!, 0.5);
    const b = lerp3(L[k]!, R[k]!, 0.5);
    d.push(d[k - 1]! + Math.hypot(b.x - a.x, b.y - a.y));
  }
  return d;
}

/** 在弧长 stops 处插入点（已有点附近的不插）。 */
function withStops(
  L: readonly Vec3[],
  R: readonly Vec3[],
  d: readonly number[],
  stops: readonly number[],
): { L: Vec3[]; R: Vec3[]; d: number[] } {
  const oL: Vec3[] = [L[0]!];
  const oR: Vec3[] = [R[0]!];
  const od: number[] = [d[0]!];
  const sorted = [...stops].sort((x, y) => x - y);
  for (let k = 1; k < L.length; k++) {
    for (const s of sorted) {
      if (s <= d[k - 1]! + 1e-6 || s >= d[k]! - 1e-6) continue;
      const t = (s - d[k - 1]!) / (d[k]! - d[k - 1]!);
      oL.push(lerp3(L[k - 1]!, L[k]!, t));
      oR.push(lerp3(R[k - 1]!, R[k]!, t));
      od.push(s);
    }
    oL.push(L[k]!);
    oR.push(R[k]!);
    od.push(d[k]!);
  }
  return { L: oL, R: oR, d: od };
}

function lerp3(a: Vec3, b: Vec3, t: number): Vec3 {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
}

function unit(v: Vec2): Vec2 {
  const l = Math.hypot(v.x, v.y);
  return l > 1e-12 ? { x: v.x / l, y: v.y / l } : { x: 1, y: 0 };
}
