import type { Ground } from '../ground';
import type { Vec3 } from '../math/types';
import { MIN_CLEARANCE } from '../network/rules';
import { UTURN_ZONE_FAR } from './constants';

// 隧道（决策记录"下穿隧道"）：离地高度为负的路。敞开段、暗埋段不存数据，由路面离地高度推出。

/** 路面离地高度在 ±此值以内算地面道路（与渲染的 ELEVATED_MIN_HEIGHT、街坊的 GROUND_MAX_HEIGHT 同值）。 */
export const GROUND_BAND = 0.5;
/**
 * 路面重叠时，高差不小于此值才算合法的立体交叉（留 0.3 m 给四边形内的高程变化）。几何不变量用它；
 * 它同时是暗埋段的最小深度：地面道路压在隧道上方的地方高差必然 ≥ 它，必然落在暗埋段里。
 */
export const LAYER_DZ = MIN_CLEARANCE - 0.3;
/** 路面比地面低这么多以上是暗埋段（上面有顶板，地面照常），以内是敞开段（U 形槽，地面挖开）。 */
export const COVER_MIN_DEPTH = LAYER_DZ;
/**
 * 敞开段挡墙的厚度：挖开范围是路面最外缘再往外这么多。规划的同层重叠检查把两条路的路面带各外扩 0.5 m（planBase.ts 的 BAND_MARGIN），
 * 墙厚不超过 0.5 m 时，地面道路的路面就碰不到挖开范围，不必另加检查。
 */
export const TUNNEL_WALL_THICKNESS = 0.5;

/** 侧向净宽（米，CJJ 37-2012 表 5.3.5）：设计速度 ≥ 60 km/h 取 0.75，< 60 取 0.5。主路下穿的槽墙内侧按它离最外侧车道边缘。 */
export function laneClearance(speedKmh: number): number {
  return speedKmh >= 60 ? 0.75 : 0.5;
}

/**
 * 路面中心线低于地面超过此值（米，浮点余量）就有隧道部分。不取 GROUND_BAND：路接着地面路往下修时，延续节点的竖曲线（凸形）
 * 把接地点外侧那段地面路段也拉低到地面以下（3.5% 的坡约 0.4 m、6% 以上超过 0.5 m），渲染要从这里开始挖开地面，不然路面被草地盖住。
 */
export const BELOW_GROUND_EPS = 0.01;

/**
 * 主路下穿链路在端口线外还盖住的长度（米）：默认长度掉头段的上游端（UTURN_ZONE_FAR）再加洞门端墙和墙顶护栏 1 m。
 * 洞口离横道外缘 = CROSSWALK_OFFSET + 它。
 */
export const COVER_PAST_PORTAL = UTURN_ZONE_FAR + TUNNEL_WALL_THICKNESS + 0.5;

/** 路面所在的层：高架、地面、敞开段、暗埋段。 */
export type SurfaceLayer = 'elevated' | 'ground' | 'open' | 'covered';

/** 离地高度 h 的路面在哪一层。 */
export function surfaceLayer(h: number): SurfaceLayer {
  if (h > GROUND_BAND) return 'elevated';
  if (h >= -GROUND_BAND) return 'ground';
  return h > -COVER_MIN_DEPTH ? 'open' : 'covered';
}

/** 离地高度 h、在不在可盖范围里处的层：深于 COVER_MIN_DEPTH 的路面出了可盖范围也是敞开段。 */
export function layerAt(h: number, covered: boolean): SurfaceLayer {
  if (h > GROUND_BAND) return 'elevated';
  if (h >= -GROUND_BAND) return 'ground';
  return h > -COVER_MIN_DEPTH || !covered ? 'open' : 'covered';
}

/** 离地高度 h 的路面是不是在隧道里（敞开段或暗埋段）。 */
export function inTunnel(h: number): boolean {
  return h < -GROUND_BAND;
}

/** 路段上连续的一段敞开段或暗埋段。 */
export interface TunnelPiece {
  readonly kind: 'open' | 'covered';
  /** 起止在整条曲线上的弧长（从 start 节点算起）。 */
  readonly from: number;
  readonly to: number;
  /** 路面最外缘（左、右）：区间内的采样点，首尾是分界处的插值点。 */
  readonly left: readonly Vec3[];
  readonly right: readonly Vec3[];
  /** 起点、终点是不是洞口（敞开段与暗埋段的分界）；不是时是接地点或路段端点。 */
  readonly startPortal: boolean;
  readonly endPortal: boolean;
}

/** 路段的隧道部分。路段有路面低于地面（BELOW_GROUND_EPS 以上）时才有；只是竖曲线拉低的一小段时没有 pieces。 */
export interface SegmentTunnel {
  /** 每个采样点（SegmentGeometry.stations）的层，按中心线离地高度。 */
  readonly layers: readonly SurfaceLayer[];
  readonly pieces: readonly TunnelPiece[];
}

/** 剖面上的一点：弧长、中心线离地高度、路面左右最外缘。 */
export interface ProfileRow {
  readonly s: number;
  readonly h: number;
  readonly left: Vec3;
  readonly right: Vec3;
}

const lerp3 = (a: Vec3, b: Vec3, t: number): Vec3 => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t });

/**
 * 采样点加上相邻采样点之间中心线离地高度穿过 thresholds 各值的插值点（按线性插值：采样间距 ≤ 2 m，误差可以忽略）。
 * hs 是各采样点中心线的离地高度。渲染按自己的分界（挖开地面从哪里开始）也用它。
 */
export function profileRows(
  stations: readonly number[],
  hs: readonly number[],
  left: readonly Vec3[],
  right: readonly Vec3[],
  thresholds: readonly number[],
): ProfileRow[] {
  const n = stations.length;
  const rows: ProfileRow[] = [];
  for (let i = 0; i < n; i++) {
    rows.push({ s: stations[i]!, h: hs[i]!, left: left[i]!, right: right[i]! });
    if (i + 1 === n) break;
    const h0 = hs[i]!;
    const h1 = hs[i + 1]!;
    const ts: number[] = [];
    for (const th of thresholds) {
      if ((h0 - th) * (h1 - th) < 0) ts.push((th - h0) / (h1 - h0));
    }
    ts.sort((a, b) => a - b);
    for (const t of ts) {
      rows.push({ s: stations[i]! + (stations[i + 1]! - stations[i]!) * t, h: h0 + (h1 - h0) * t, left: lerp3(left[i]!, left[i + 1]!, t), right: lerp3(right[i]!, right[i + 1]!, t) });
    }
  }
  return rows;
}

/**
 * 在剖面里按弧长插入分界点（高度、左右缘按弧长线性插值）。已有的点（与采样点重合的）不重复加。
 * 主路下穿链路的可盖范围端点、渲染按路段几何的洞口分界都用它。
 */
export function insertRows(rows: readonly ProfileRow[], stations: readonly number[]): ProfileRow[] {
  const first = rows[0]!.s;
  const last = rows[rows.length - 1]!.s;
  const cuts = [...new Set(stations)].filter((s) => s > first + 1e-9 && s < last - 1e-9).sort((a, b) => a - b);
  if (cuts.length === 0) return [...rows];
  const out: ProfileRow[] = [];
  let k = 0;
  for (let i = 0; i + 1 < rows.length; i++) {
    const a = rows[i]!;
    const b = rows[i + 1]!;
    out.push(a);
    while (k < cuts.length && cuts[k]! <= a.s + 1e-9) k++;
    while (k < cuts.length && cuts[k]! < b.s - 1e-9) {
      const s = cuts[k]!;
      const t = (s - a.s) / (b.s - a.s);
      out.push({ s, h: a.h + (b.h - a.h) * t, left: lerp3(a.left, b.left, t), right: lerp3(a.right, b.right, t) });
      k++;
    }
  }
  out.push(rows[rows.length - 1]!);
  return out;
}

/**
 * 路段的隧道部分。center、left、right 与 stations 一一对应（中心线、路面左右最外缘）；没有隧道部分时为 null。
 * cover 是主路下穿链路的可盖弧长区间（network/coverRanges.ts）：深于 COVER_MIN_DEPTH 的路面只有落在区间里才是暗埋段，
 * 为 null 时不限制（普通隧道按深度推出）。
 */
export function segmentTunnel(
  stations: readonly number[],
  center: readonly Vec3[],
  left: readonly Vec3[],
  right: readonly Vec3[],
  ground: Ground,
  cover: readonly (readonly [number, number])[] | null = null,
): SegmentTunnel | null {
  const hs = center.map((p) => p.z - ground.heightAt(p.x, p.y));
  if (!hs.some((h) => h < -BELOW_GROUND_EPS)) return null;
  const inCover = (s: number): boolean => cover === null || cover.some(([a, b]) => s >= a - 1e-9 && s <= b + 1e-9);
  const base = profileRows(stations, hs, left, right, [-GROUND_BAND, -COVER_MIN_DEPTH]);
  const pts = cover === null ? base : insertRows(base, cover.flat());
  // 每个区间的层取区间中点的离地高度，连续同层的区间合成一段
  const kinds = pts.slice(1).map((p, k) => layerAt((pts[k]!.h + p.h) / 2, inCover((pts[k]!.s + p.s) / 2)));
  const pieces: TunnelPiece[] = [];
  let k = 0;
  while (k < kinds.length) {
    const kind = kinds[k]!;
    let e = k;
    while (e + 1 < kinds.length && kinds[e + 1] === kind) e++;
    if (kind === 'open' || kind === 'covered') {
      const run = pts.slice(k, e + 2);
      const other = kind === 'open' ? 'covered' : 'open';
      pieces.push({
        kind,
        from: run[0]!.s,
        to: run[run.length - 1]!.s,
        left: run.map((p) => p.left),
        right: run.map((p) => p.right),
        startPortal: k > 0 && kinds[k - 1] === other,
        endPortal: e + 1 < kinds.length && kinds[e + 1] === other,
      });
    }
    k = e + 1;
  }
  return { layers: hs.map((h, i) => layerAt(h, inCover(stations[i]!))), pieces };
}

/**
 * 路面外缘沿横向往外扩 d：左缘往左、右缘往右（横向取同一采样处右缘指向左缘的方向）。挡墙外缘、挖开范围用它。
 */
export function widenEdges(left: readonly Vec3[], right: readonly Vec3[], d: number): { left: Vec3[]; right: Vec3[] } {
  const L: Vec3[] = [];
  const R: Vec3[] = [];
  left.forEach((l, i) => {
    const r = right[i]!;
    const dx = l.x - r.x;
    const dy = l.y - r.y;
    const len = Math.hypot(dx, dy) || 1;
    const ux = (dx / len) * d;
    const uy = (dy / len) * d;
    L.push({ x: l.x + ux, y: l.y + uy, z: l.z });
    R.push({ x: r.x - ux, y: r.y - uy, z: r.z });
  });
  return { left: L, right: R };
}

/** 洞口内外各这么远（米）的同向车道分界线画实线、禁止变道（CJJ 221 第 7.3.1 条"洞口内及洞外 50 m～100 m 宜设置实线车道分界线"，取 50 m）。 */
export const PORTAL_SOLID_LENGTH = 50;

/** 路段上洞口（敞开段与暗埋段的分界）前后各 PORTAL_SOLID_LENGTH 的范围（路段弧长），相交的合并；没有洞口时为空。 */
export function portalSolidRanges(tunnel: SegmentTunnel | undefined, length: number): [number, number][] {
  const ranges: [number, number][] = [];
  for (const p of tunnel?.pieces ?? []) {
    if (p.kind !== 'covered') continue;
    for (const [portal, isPortal] of [[p.from, p.startPortal], [p.to, p.endPortal]] as const) {
      if (isPortal) ranges.push([Math.max(0, portal - PORTAL_SOLID_LENGTH), Math.min(length, portal + PORTAL_SOLID_LENGTH)]);
    }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  const merged: [number, number][] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]);
    else merged.push([r[0], r[1]]);
  }
  return merged;
}
