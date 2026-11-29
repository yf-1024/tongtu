import type { Ground } from '../../core/ground';
import type { Vec2, Vec3 } from '../../core/math/types';
import type { SegmentGeometry } from '../../core/geometry/types';
import { COVER_MIN_DEPTH, TUNNEL_WALL_THICKNESS, profileRows, widenEdges } from '../../core/geometry/tunnel';
import type { MeshBuilder } from './MeshBuilder';
import { addBarrierBody } from './barriers';
import { COLORS } from './palette';

// 隧道的网格（决策记录"下穿隧道"）：敞开段的 U 形槽挡墙和挖开地面的范围、洞门、暗埋段的内壁和顶板、暗埋段在地面上的虚线轮廓。
// 敞开段、暗埋段由路面离地高度推出，与 core 的 SegmentTunnel 同一套分界；挖开地面另从离地 −CUT_DEPTH 开始。

/**
 * 路面比地面低这么多以上就把地面挖开（米）。草地网格比地面低 5 cm（Ground.ts）：从接地点（−0.5 m）才挖会让
 * 接地点外侧那一小段路面被草地盖住，所以挖开范围从路面刚低于草地处开始，挡墙在这里高度为零、往下逐渐长高。
 */
const CUT_DEPTH = 0.05;
/** 挡墙顶高出地面（米），墙顶即护栏。 */
const PARAPET_HEIGHT = 1.1;
/** 挡墙高出地面的部分从挖开处起在这么深（米）的范围内逐渐长到 PARAPET_HEIGHT：接地点一带收口。 */
const PARAPET_TAPER_DEPTH = 1.5;
/** 暗埋段顶板底面高出路面（米）：留 4.5 m 净高（CJJ 221 小客车与大车混行的最小净高）。 */
const CEILING_HEIGHT = 4.5;
/** 暗埋段虚线轮廓：线宽、实线长、间隔（米）。 */
const OUTLINE_WIDTH = 0.3;
const OUTLINE_DASH = 4;
const OUTLINE_GAP = 4;
/** 虚线轮廓高出地面（米），另有标线材质的 polygonOffset。 */
const OUTLINE_LIFT = 0.03;
/** 隔离护栏（机动车道与人行道、非机动车道之间）占非机动车一侧的宽度（米）。 */
const SEPARATOR_WIDTH = 0.4;
/** 检修道：宽、高出路面（米，CJJ 221 第 4.3.4 条：宽不小于 0.75 m，高 0.25～0.8 m）。 */
const WALKWAY_WIDTH = 0.75;
const WALKWAY_HEIGHT = 0.25;

export interface TunnelBuilders {
  /** 挡墙、洞门、内壁、顶板：投射阴影（敞开段里有挡墙的影子，暗埋段里被顶板挡住阳光）。 */
  readonly structure: MeshBuilder;
  /** 地面上的虚线轮廓。 */
  readonly markings: MeshBuilder;
  /** 挖开地面的范围（只写模板缓冲，见 RoadRenderer）。 */
  readonly cutout: MeshBuilder;
}

type Kind = 'open' | 'covered' | null;

const sub2 = (a: Vec2, b: Vec2): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const at = (p: Vec3, z: number): Vec3 => ({ x: p.x, y: p.y, z });

/** 路段的隧道网格。outerL、outerR 是每个采样点处路面最左、最右外缘。 */
export function addTunnel(g: SegmentGeometry, ground: Ground, outerL: readonly Vec3[], outerR: readonly Vec3[], out: TunnelBuilders): void {
  if (!g.tunnel) return;
  const groundAt = (p: Vec2): number => ground.heightAt(p.x, p.y);
  const hs = g.centerline.points.map((p) => p.z - groundAt(p));
  const rows = profileRows(g.stations, hs, outerL, outerR, [-CUT_DEPTH, -COVER_MIN_DEPTH]);
  const wide = widenEdges(
    rows.map((r) => r.left),
    rows.map((r) => r.right),
    TUNNEL_WALL_THICKNESS,
  );
  const kinds: Kind[] = rows.slice(1).map((r, k) => {
    const h = (rows[k]!.h + r.h) / 2;
    return h <= -COVER_MIN_DEPTH ? 'covered' : h < -CUT_DEPTH ? 'open' : null;
  });
  /** 第 k 行处墙顶的高程：地面加上随深度收口的护栏高度。 */
  const parapetTop = (p: Vec2, k: number): number => {
    const t = Math.min(1, Math.max(0, (-rows[k]!.h - CUT_DEPTH) / PARAPET_TAPER_DEPTH));
    return groundAt(p) + PARAPET_HEIGHT * t;
  };

  for (let k = 0; k < kinds.length; k++) {
    const kind = kinds[k];
    if (!kind) continue;
    const a = rows[k]!;
    const b = rows[k + 1]!;
    // 横向：右缘指向左缘
    const across = sub2(a.left, a.right);
    if (kind === 'open') {
      for (const side of ['left', 'right'] as const) {
        const ia = a[side];
        const ib = b[side];
        const oa = wide[side][k]!;
        const ob = wide[side][k + 1]!;
        const inward = side === 'left' ? { x: -across.x, y: -across.y } : across;
        const ta = parapetTop(ia, k);
        const tb = parapetTop(ib, k + 1);
        // 内壁（朝路面）、墙顶、外壁露出地面的部分
        out.structure.wall(at(ia, ta), at(ib, tb), ia.z, ib.z, COLORS.tunnelWall, inward);
        out.structure.quadUp(at(ia, ta), at(oa, ta), at(ob, tb), at(ib, tb), COLORS.barrier);
        out.structure.wall(at(oa, ta), at(ob, tb), groundAt(oa) - 0.1, groundAt(ob) - 0.1, COLORS.tunnelWall, { x: -inward.x, y: -inward.y });
      }
      const onGround = (p: Vec3) => at(p, groundAt(p));
      out.cutout.quadUp(onGround(wide.left[k]!), onGround(wide.right[k]!), onGround(wide.right[k + 1]!), onGround(wide.left[k + 1]!), COLORS.asphalt);
    } else {
      // 暗埋段：内壁和顶板（从敞开段望进洞口时看到；地面以下，平时被草地挡住）
      const ceil = (p: Vec3) => at(p, p.z + CEILING_HEIGHT);
      out.structure.wall(ceil(a.left), ceil(b.left), a.left.z, b.left.z, COLORS.tunnelWall, { x: -across.x, y: -across.y });
      out.structure.wall(ceil(a.right), ceil(b.right), a.right.z, b.right.z, COLORS.tunnelWall, across);
      out.structure.quad(ceil(a.left), ceil(a.right), ceil(b.right), ceil(b.left), COLORS.tunnelCeiling, { x: 0, y: 0, z: -1 });
    }
  }

  // 洞门：敞开段与暗埋段相接处的端墙，从顶板底面到墙顶，有一定厚度伸进暗埋段一侧
  for (let k = 1; k < rows.length - 1; k++) {
    const before = kinds[k - 1];
    const after = kinds[k];
    if (!((before === 'open' && after === 'covered') || (before === 'covered' && after === 'open'))) continue;
    const r = rows[k]!;
    // 指向敞开段一侧的方向
    const other = before === 'open' ? rows[k - 1]! : rows[k + 1]!;
    const toOpen = sub2(mid(other.left, other.right), mid(r.left, r.right));
    const len = Math.hypot(toOpen.x, toOpen.y) || 1;
    const back = { x: (-toOpen.x / len) * TUNNEL_WALL_THICKNESS, y: (-toOpen.y / len) * TUNNEL_WALL_THICKNESS };
    const l = wide.left[k]!;
    const rr = wide.right[k]!;
    const top = Math.max(parapetTop(l, k), parapetTop(rr, k));
    const bottom = Math.min(r.left.z, r.right.z) + CEILING_HEIGHT;
    const lb = { x: l.x + back.x, y: l.y + back.y, z: top };
    const rb = { x: rr.x + back.x, y: rr.y + back.y, z: top };
    out.structure.wall(at(l, top), at(rr, top), bottom, bottom, COLORS.tunnelWall, toOpen);
    out.structure.quadUp(at(l, top), at(rr, top), rb, lb, COLORS.barrier);
    out.structure.wall(lb, rb, groundAt(lb) - 0.1, groundAt(rb) - 0.1, COLORS.tunnelWall, { x: -toOpen.x, y: -toOpen.y });
  }

  // 暗埋段在地面上的虚线轮廓：沿挡墙外缘
  for (const side of ['left', 'right'] as const) {
    const line = wide[side];
    let s = 0;
    for (let k = 0; k < kinds.length; k++) {
      const p = line[k]!;
      const q = line[k + 1]!;
      const d = Math.hypot(q.x - p.x, q.y - p.y);
      if (kinds[k] === 'covered') dashes(p, q, s, d, groundAt, out.markings);
      s += d;
    }
  }
}

function mid(a: Vec3, b: Vec3): Vec3 {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, z: (a.z + b.z) / 2 };
}

/** p → q 一段线（起点在整条线上的弧长 s0，长 d）上落在虚线实线部分的小矩形，贴着地面。 */
function dashes(p: Vec3, q: Vec3, s0: number, d: number, groundAt: (p: Vec2) => number, out: MeshBuilder): void {
  if (d < 1e-6) return;
  const period = OUTLINE_DASH + OUTLINE_GAP;
  const ux = (q.x - p.x) / d;
  const uy = (q.y - p.y) / d;
  const nx = (-uy * OUTLINE_WIDTH) / 2;
  const ny = (ux * OUTLINE_WIDTH) / 2;
  const point = (t: number, sign: number): Vec3 => {
    const x = p.x + ux * t + sign * nx;
    const y = p.y + uy * t + sign * ny;
    return { x, y, z: groundAt({ x, y }) + OUTLINE_LIFT };
  };
  let m = Math.floor(s0 / period);
  for (;;) {
    const a = Math.max(m * period, s0) - s0;
    const b = Math.min(m * period + OUTLINE_DASH, s0 + d) - s0;
    if (a >= d) break;
    if (b > a) out.quadUp(point(a, 1), point(a, -1), point(b, -1), point(b, 1), COLORS.tunnelOutline);
    m++;
  }
}

/**
 * 隧道里的隔离护栏和检修道（GB 55011 第 3.4.7 条、CJJ 221 第 4.3.4 条）：横断面有人行道或非机动车道时，
 * 机动车道与它们之间画混凝土隔离护栏；没有人行道时，路面两侧最外缘画检修道。只画在中心线离地低于接地点的采样点之间。
 */
export function addTunnelEdges(g: SegmentGeometry, out: MeshBuilder): void {
  if (!g.tunnel) return;
  const N = g.stations.length;
  const strips = g.surfaces.filter((s) => s.left.length === N);
  if (strips.length === 0) return;
  const runs: [number, number][] = [];
  let i0 = -1;
  g.tunnel.layers.forEach((layer, i) => {
    const inside = layer === 'open' || layer === 'covered';
    if (inside && i0 < 0) i0 = i;
    if (!inside && i0 >= 0) {
      if (i - 1 > i0) runs.push([i0, i - 1]);
      i0 = -1;
    }
  });
  if (i0 >= 0 && N - 1 > i0) runs.push([i0, N - 1]);
  if (runs.length === 0) return;
  const motor = (k: number) => {
    const e = strips[k]!.element;
    return e.kind === 'lane' && e.use !== 'bike';
  };
  const slow = (k: number) => {
    const e = strips[k]!.element;
    return e.kind === 'sidewalk' || (e.kind === 'lane' && e.use === 'bike');
  };
  const pickOut = () => out;
  for (const [a, b] of runs) {
    const range = (pts: readonly Vec3[]) => pts.slice(a, b + 1);
    // 机动车道与相邻的人行道、非机动车道之间：护栏立在非机动车一侧
    for (let k = 0; k + 1 < strips.length; k++) {
      let edge: readonly Vec3[];
      let into: readonly Vec3[];
      if (motor(k) && slow(k + 1)) {
        edge = range(strips[k]!.right);
        into = range(strips[k + 1]!.right);
      } else if (slow(k) && motor(k + 1)) {
        edge = range(strips[k + 1]!.left);
        into = range(strips[k]!.left);
      } else continue;
      const inner = edge.map((p, j) => toward(p, into[j]!, SEPARATOR_WIDTH));
      const [L, R] = motor(k) ? [edge, inner] : [inner, edge];
      addBarrierBody({ L, R, startOpen: false, endOpen: false }, 'concrete', 'both', pickOut);
    }
    if (strips.some((s) => s.element.kind === 'sidewalk')) continue;
    // 检修道：贴着路面最外缘
    const outerL = range(strips[0]!.left);
    const outerR = range(strips[strips.length - 1]!.right);
    for (const [edge, other] of [[outerL, outerR], [outerR, outerL]] as const) {
      const inner = edge.map((p, j) => toward(p, other[j]!, WALKWAY_WIDTH));
      for (let j = 0; j + 1 < edge.length; j++) {
        const up = (p: Vec3) => at(p, p.z + WALKWAY_HEIGHT);
        out.quadUp(up(edge[j]!), up(inner[j]!), up(inner[j + 1]!), up(edge[j + 1]!), COLORS.sidewalk);
        out.wall(up(inner[j]!), up(inner[j + 1]!), inner[j]!.z, inner[j + 1]!.z, COLORS.curb, sub2(other[j]!, edge[j]!));
      }
    }
  }
}

/** 从 p 朝 q 方向（水平）走 d，高程取 p、q 之间按比例插值。 */
function toward(p: Vec3, q: Vec3, d: number): Vec3 {
  const len = Math.hypot(q.x - p.x, q.y - p.y) || 1;
  const t = Math.min(1, d / len);
  return { x: p.x + (q.x - p.x) * t, y: p.y + (q.y - p.y) * t, z: p.z + (q.z - p.z) * t };
}
