import type { Vec3 } from '../../core/math/types';

// 主路下穿时辅路组合路段中间的宽分隔带，在主幅暗埋段上方（SegmentGeometry.bareStrips）只沿两边各画一条窄的实体分隔带，
// 中间不画、露出地面（docs/modules/road-planning-combine-main-cross.md#显示）。整条画成实体时是横跨三四十米、
// 两端半圆头的一整块米灰色板，像贴错材质的地面（#253）。

/** 窄带宽度：CJJ 37 表 5.3.4 两侧带分隔带最小宽度 1.5 m。 */
export const BARE_BAND = 1.5;
/** 分隔带不到这个宽度时整条画实体：两条窄带中间留不出成片的地面。 */
export const BARE_SPLIT_WIDTH = 4 * BARE_BAND;

const lerp = (a: Vec3, b: Vec3, t: number): Vec3 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t });

/** 一个采样点上两条窄带的内缘（左带的右缘、右带的左缘）；分隔带不到 BARE_SPLIT_WIDTH 时 null。 */
export function bandInner(l: Vec3, r: Vec3): readonly [Vec3, Vec3] | null {
  const w = Math.hypot(r.x - l.x, r.y - l.y);
  if (w < BARE_SPLIT_WIDTH) return null;
  const t = BARE_BAND / w;
  return [lerp(l, r, t), lerp(r, l, t)];
}

/** 端头的窄带和端头外面的路面。 */
export interface BareEnd {
  /** 窄带顶面（路面高程，逆时针）：沿端头轮廓一圈、向里宽 BARE_BAND，两头在底边上与直段的窄带相接。 */
  readonly band: readonly Vec3[];
  /** band 里与直段窄带相接的两条边（不画立面）。 */
  readonly caps: readonly (readonly [Vec3, Vec3])[];
  /** 端头轮廓以外、底边到 near 末点之间的路面（掉头段压平的部分）；没有这一段时 null。 */
  readonly pavement: readonly Vec3[] | null;
}

interface Line {
  readonly p: Vec3;
  readonly ux: number;
  readonly uy: number;
}

/** 两条直线的交点；同向平行（相邻两条边共线）时取第二条的起点，它就在两条线上；反向平行（轮廓折返）时 null。 */
function meet(a: Line, b: Line): Vec3 | null {
  const cross = a.ux * b.uy - a.uy * b.ux;
  if (Math.abs(cross) < 1e-9) return a.ux * b.ux + a.uy * b.uy > 0 ? b.p : null;
  const s = ((b.p.x - a.p.x) * b.uy - (b.p.y - a.p.y) * b.ux) / cross;
  return { x: a.p.x + a.ux * s, y: a.p.y + a.uy * s, z: b.p.z };
}

/**
 * 折线 chain 向左（端头轮廓逆时针时就是向里）平移 d，两头截到 cut 这条线上。
 * 按各边的平移线求相邻交点；平移后反向的边（端头两角半径 1 m 的圆弧比窄带还窄）去掉，再求一次，直到没有反向的边。
 * 全部边都反向、或轮廓折返（相邻两条边反向平行）时 null。
 */
function insetChain(chain: readonly Vec3[], d: number, cut: Line): Vec3[] | null {
  const lines: Line[] = [];
  for (let i = 0; i + 1 < chain.length; i++) {
    const a = chain[i]!;
    const b = chain[i + 1]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    const ux = (b.x - a.x) / len;
    const uy = (b.y - a.y) / len;
    lines.push({ p: { x: a.x - uy * d, y: a.y + ux * d, z: a.z }, ux, uy });
  }
  let active = lines;
  for (;;) {
    if (active.length === 0) return null;
    const met = [meet(cut, active[0]!)];
    for (let k = 1; k < active.length; k++) met.push(meet(active[k - 1]!, active[k]!));
    met.push(meet(active[active.length - 1]!, cut));
    if (met.includes(null)) return null;
    const pts = met as Vec3[];
    const flipped = active.findIndex((l, k) => (pts[k + 1]!.x - pts[k]!.x) * l.ux + (pts[k + 1]!.y - pts[k]!.y) * l.uy <= 0);
    if (flipped < 0) return pts;
    active = active.filter((_, k) => k !== flipped);
  }
}

/**
 * 端头 polygon（StripEnd.polygon：逆时针，点 0、点 1 是底边）在实体范围里的画法。
 * nearL、nearR 是分隔带左右缘从底边起、朝端头方向到端头以外最后一个要换掉的采样点为止的点（各自第 0 点在底边上）。
 * 底边两端不在分隔带两边上（nearL[0]、nearR[0]），或端头轮廓太小、窄带向里平移后整圈反向时 null（照旧整块画实体）：
 * 窄带的两头要正好接上直段窄带的内缘。
 */
export function bareEnd(polygon: readonly Vec3[], nearL: readonly Vec3[], nearR: readonly Vec3[]): BareEnd | null {
  const p0 = polygon[0]!;
  const p1 = polygon[1]!;
  // 轮廓：从底边的点 1 起逆时针绕过尖端回到点 0，去掉重合的点
  const arc: Vec3[] = [];
  for (const q of [...polygon.slice(1), p0]) {
    const last = arc[arc.length - 1];
    if (!last || Math.hypot(q.x - last.x, q.y - last.y) > 1e-6) arc.push(q);
  }
  if (arc.length < 3) return null;
  const near = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y) < 0.01;
  if (!((near(p1, nearL[0]!) && near(p0, nearR[0]!)) || (near(p1, nearR[0]!) && near(p0, nearL[0]!)))) return null;
  const len = Math.hypot(p0.x - p1.x, p0.y - p1.y);
  const inner = insetChain(arc, BARE_BAND, { p: p1, ux: (p0.x - p1.x) / len, uy: (p0.y - p1.y) / len });
  if (!inner) return null;
  // 两头截在底边上、离两边正好 BARE_BAND，与直段窄带的内缘（bandInner）重合：轮廓第一段不垂直于底边时交点会差几毫米
  const t = BARE_BAND / len;
  inner[0] = lerp(p1, p0, t);
  inner[inner.length - 1] = lerp(p0, p1, t);
  const band = [...arc, ...[...inner].reverse()];
  const caps: [Vec3, Vec3][] = [
    [arc[arc.length - 1]!, inner[inner.length - 1]!],
    [inner[0]!, arc[0]!],
  ];
  let pavement: Vec3[] | null = null;
  if (nearL.length > 1) {
    // 点 1 在哪一侧：那一侧的边先走到末点，再从另一侧走回底边，最后沿轮廓（不含底边两点）回到起点
    const p1Left = Math.hypot(p1.x - nearL[0]!.x, p1.y - nearL[0]!.y) <= Math.hypot(p1.x - nearR[0]!.x, p1.y - nearR[0]!.y);
    const [c1, c0] = p1Left ? [nearL, nearR] : [nearR, nearL];
    pavement = [...c1, ...[...c0].reverse(), ...arc.slice(1, -1).reverse()];
  }
  return { band, caps, pavement };
}
