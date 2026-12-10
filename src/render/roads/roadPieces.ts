import { ShapeUtils, Vector2 } from 'three';
import type { BendGeometry, GoreGeometry, JunctionArm, JunctionGeometry, JunctionKind, LaneArrow, Marking, Pier, RingIslandStrip, SegmentGeometry } from '../../core/geometry/types';
import type { SegmentId } from '../../core/network/types';
import { FLAT_GROUND, type Ground } from '../../core/ground';
import type { Vec2, Vec3 } from '../../core/math/types';
import { rightNormal } from '../../core/math/vec';
import { PIER_COLUMN_RADIUS } from '../../core/geometry/piers';
import { type MeshData, MeshBuilder } from './MeshBuilder';
import { addEmbankment } from './embankment';
import { addTunnel, addTunnelEdges } from './tunnelPieces';
import { type BarrierRun, addBarrierBody, barrierLookAt, isBarrier } from './barriers';
import { COLORS, CURB_TOP_WIDTH, DECK_THICKNESS, ELEVATED_MIN_HEIGHT, type ElementLook, MARKING_LIFT, MIN_CURB_TOP_WIDTH, PAVEMENT, SIDEWALK_HEIGHT, SOLID_MEDIAN, elementLook } from './palette';

// 把一个对象（路段或路口）的几何变成网格片段。片段按对象缓存，分块重建时只做拼接。

/** 一个对象的网格片段：地面路面、高架结构（投射阴影）、标线、挖开地面的范围（隧道敞开段）。 */
export interface RoadPiece {
  readonly surface: MeshData;
  readonly structure: MeshData;
  readonly markings: MeshData;
  readonly cutout: MeshData;
}

/** 直线段上的采样点在渲染时合并掉：几何层为了车道路径按 ≤ 2 m 采样，画路面用不着这么密。 */
const SIMPLIFY_TOLERANCE = 0.02;

const surfaceB = new MeshBuilder();
const structureB = new MeshBuilder();
const markingB = new MeshBuilder();
const cutoutB = new MeshBuilder();
/** 正在构建的对象所在路网的地面：桥面、桥墩按离地高度判断。 */
let ground: Ground = FLAT_GROUND;
/** 正在构建的对象是贴地路段或接贴地路段的路口：离地高度一律按 0，不画桥面和立面。 */
let onGround = false;

function begin(g: Ground, flat = false): void {
  ground = g;
  onGround = flat;
  surfaceB.reset();
  structureB.reset();
  markingB.reset();
  cutoutB.reset();
}

function finish(): RoadPiece {
  return { surface: surfaceB.finish(), structure: structureB.finish(), markings: markingB.finish(), cutout: cutoutB.finish() };
}

const lift = (p: Vec3, h: number): Vec3 => (h === 0 ? p : { x: p.x, y: p.y, z: p.z + h });
const down = (p: Vec3, h: number): Vec3 => ({ x: p.x, y: p.y, z: p.z - h });
const sub2 = (a: Vec3, b: Vec3): Vec2 => ({ x: a.x - b.x, y: a.y - b.y });
const groundAt = (p: Vec2): number => ground.heightAt(p.x, p.y);
/** 离地高度。 */
const above = (p: Vec3): number => (onGround ? 0 : p.z - ground.heightAt(p.x, p.y));
/** 按离地高度 h 选网格：高于桥面下限的进投射阴影的结构网格。 */
const pick = (h: number): MeshBuilder => (h > ELEVATED_MIN_HEIGHT ? structureB : surfaceB);

// ---------- 路段 ----------

/**
 * 路段两端的相邻对象。分幅点的收口端面、按弯道画的路口要用到；
 * 没有给出时（修路预览）按没有相邻对象画。
 */
export interface SegmentNeighbors {
  readonly start?: JunctionGeometry;
  readonly end?: JunctionGeometry;
  readonly segment: (id: SegmentId) => SegmentGeometry | undefined;
}

/** 这些节点上路段端口与相邻对象直接相接，端口处不画端面（分幅点的收口另行处理；变宽点较宽一条在节点处已渐变到较窄一条的横断面）。 */
function seamless(kind: JunctionKind): boolean {
  return kind === 'continuation' || kind === 'diverge' || kind === 'merge' || kind === 'dual-split' || kind === 'transition' || kind === 'ramp-fork';
}

/**
 * 路段这一端与相邻对象直接相接：seamless 的节点，或按弯道画的路口（JunctionGeometry.bend，各元素条带从端口接着画下去）。
 * 弯道要读相邻的路口几何；没有给出时（修路预览）按普通路口画端面。
 */
function endSeamless(g: SegmentGeometry, neighbors: SegmentNeighbors | undefined, end: 'start' | 'end'): boolean {
  if (seamless(end === 'start' ? g.startKind : g.endKind)) return true;
  const j = end === 'start' ? neighbors?.start : neighbors?.end;
  if (!j || !j.arms.some((a) => a.segmentId === g.segmentId && a.end === end)) return false;
  // 辅路接入口只有两条组合臂（主路和辅路）接着弯道画，横路端口照常画端面（人行道端头由转角人行道接上）
  if (j.sideJoin) return j.sideJoin.through.includes(g.segmentId);
  return !!j.bend;
}

/**
 * 路段的网格片段。piers 是桥墩层给出的实际桥墩；没有给出时（修路预览、删除高亮）画几何里的理想桥墩。
 */
export function buildSegmentPiece(g: SegmentGeometry, ground: Ground, neighbors?: SegmentNeighbors, piers: readonly Pier[] = g.piers): RoadPiece {
  begin(ground, g.onGround === true);
  const strips = g.surfaces;
  const N = g.stations.length;
  if (strips.length === 0 || N < 2) return finish();
  const ranges = stripRanges(g);
  const lastIndex = strips.length - 1;
  // 每个采样点处最左、最右条带的外缘（被裁的条带不覆盖三角区一段，那里外缘退到车行道边缘）
  const outerL: Vec3[] = [];
  const outerR: Vec3[] = [];
  for (let i = 0; i < N; i++) {
    const a = coveringStrip(ranges, i, i, 'first');
    const b = coveringStrip(ranges, i, i, 'last');
    outerL.push(strips[a]!.left[i - ranges[a]![0]]!);
    outerR.push(strips[b]!.right[i - ranges[b]![0]]!);
  }
  // 只看最外缘会把渐变段里内侧元素（分隔带、车道）边缘的折点当成共线点丢掉，分隔带、护栏就在折点之间斜着拉成长弦，
  // 与按自己折点画的标线对不上。这里把铺满整条路段的条带两条边都算进去，一起保留折点
  const lines: Vec3[][] = [outerL, outerR];
  strips.forEach((strip, k) => {
    if (ranges[k]![0] === 0 && ranges[k]![1] === N - 1) lines.push(strip.left as Vec3[], strip.right as Vec3[]);
  });
  const keepSet = new Set(simplifyIndices(lines, SIMPLIFY_TOLERANCE));
  // 被裁条带的起止点必须保留：它们与三角区的边和鼻端端面相接
  for (const [i0, i1] of ranges) {
    keepSet.add(i0);
    keepSet.add(i1);
  }
  // 分隔带不画的范围起止点要保留：一条长四边形跨过洞口或接地点时，不画和照常画不能在一格里切换
  for (const span of g.hiddenStrips ?? []) {
    keepSet.add(span.from);
    keepSet.add(span.to);
  }
  // 绿化窄条的端点，以及内缘在槽墙外缘和主幅外缘之间切换的折点：留着长弦会把斜边拉进主幅的绿化带
  for (const m of g.marginStrips ?? []) {
    keepSet.add(m.from);
    keepSet.add(m.to);
    for (const side of [m.left, m.right]) {
      for (let j = 1; j + 1 < side.length; j++) {
        if (Math.abs(side[j + 1]! - 2 * side[j]! + side[j - 1]!) > 1e-3) keepSet.add(m.from + j);
      }
    }
  }
  for (const z of g.uturnZones) keepSet.add(z.far);
  for (const e of g.stripEnds) {
    keepSet.add(e.base);
    keepSet.add(e.tip);
  }
  const keep = [...keepSet].sort((a, b) => a - b);
  // 掉头段：对向车道之间的实体分隔带从掉头段上游端到端口压平成路面，上游端画端面（朝向掉头段）
  const opened = (strip: number, i: number): 'start' | 'end' | null => {
    for (const z of g.uturnZones) {
      if (!z.openedStrips.includes(strip)) continue;
      if (z.end === 'start' ? i < z.far : i >= z.far) return z.end;
    }
    return null;
  };

  const startJoined = endSeamless(g, neighbors, 'start');
  const endJoined = endSeamless(g, neighbors, 'end');
  const elements = strips.map((s) => s.element);
  strips.forEach((strip, index) => {
    const look = elementLook(strip.element);
    const h = look.height;
    const [i0, i1] = ranges[index]!;
    const local = keep.filter((i) => i >= i0 && i <= i1).map((i) => i - i0);
    const L = local.map((i) => strip.left[i]!);
    const R = local.map((i) => strip.right[i]!);
    const n = local.length;
    // 条带左缘的累计长度：路面材质的纵向坐标（米），从路段这一端算起
    const along: number[] = [0];
    for (let k = 1; k < n; k++) along.push(along[k - 1]! + Math.hypot(L[k]!.x - L[k - 1]!.x, L[k]!.y - L[k - 1]!.y));
    let openStart = false;
    let openEnd = false;
    // 分隔带收口（半圆端头）：base 到 tip 之间不按原样画，端头另画
    const hides = (g.hiddenStrips ?? []).filter((h) => h.strip === index);
    const hiddenAt = (i: number) => hides.some((h) => i >= h.from && i < h.to);
    // 暗埋段顶上照常按绿化分隔带画，端头照常立
    const notRaisedAt = (i: number) => hiddenAt(i);
    // 端头只能落在画出来的范围里：落在不画的范围（敞开段、槽口上方）的端头不立（#291）
    const overNotRaised = (e: (typeof g.stripEnds)[number]): boolean => {
      const lo = Math.min(e.base, e.tip);
      const hi = Math.max(e.base, e.tip);
      for (let i = lo; i < hi; i++) if (notRaisedAt(i)) return true;
      return false;
    };
    const ends = g.stripEnds.filter((e) => e.strip === index && !overNotRaised(e));
    const endAt = (i: number) => ends.find((e) => i >= Math.min(e.base, e.tip) && i < Math.max(e.base, e.tip));
    // 主路单独下穿、上跨：主幅与辅路同层的范围里分隔带不画，露出主幅；盖板顶上的分隔带照常画成绿化分隔带
    // 下穿段（路面低于地面）里的绿化分隔带没有土，画成实体分隔带；高架、地面的段落照旧
    const tunnelAt = (i: number) => g.tunnel !== undefined && (g.tunnel.layers[i] === 'open' || g.tunnel.layers[i] === 'covered');
    const solidMedian = strip.element.kind === 'median' && strip.element.style === 'green';
    // 每个四边形是否压平：掉头段、收口处，护栏在这里露出端头
    const flatBy: ('open' | null)[] = [];
    for (let k = 0; k + 1 < n; k++) {
      const at = local[k]! + i0;
      const zone = opened(index, at);
      // 端口处压平：没有端面
      if (zone === 'start') openStart = true;
      if (zone === 'end') openEnd = true;
      const end = endAt(at);
      if (hiddenAt(at)) {
        flatBy.push('open');
        continue;
      }
      // 掉头段、收口处压平：没有立缘石
      const flat = zone !== null || end !== undefined;
      flatBy.push(flat ? 'open' : null);
      // 压平的部分是路肩路面，其余照常
      if (flat) flatQuad(L[k]!, R[k]!, R[k + 1]!, L[k + 1]!);
      else stripQuad(L[k]!, R[k]!, R[k + 1]!, L[k + 1]!, solidMedian && tunnelAt(at) ? SOLID_MEDIAN : look, along[k]!, along[k + 1]!);
    }
    // 不画的范围里内缘到辅路车道内缘的余宽补成绿化窄条：合幅点到槽墙之间不露出地形草地（#291）。
    // 内缘偏移是组合横断面坐标，从中心线沿右向法线量；条带不一定以路段中线居中（两侧辅路不等宽时中分带整体偏置），
    // 所以不能按“条带宽度的一半”换算
    const marginEnd = (side: 'left' | 'right', k: number, o: number): MarginEnd => {
      const at = local[k]! + i0;
      const c = g.centerline.points[at]!;
      const n = lateralNormal(g.centerline.points, at);
      const outer = side === 'left' ? L[k]! : R[k]!;
      const lat = (outer.x - c.x) * n.x + (outer.y - c.y) * n.y;
      return {
        outer,
        inner: { x: c.x + n.x * o, y: c.y + n.y * o, z: c.z },
        d: side === 'left' ? o - lat : lat - o,
        outward: side === 'left' ? sub2(L[k]!, R[k]!) : sub2(R[k]!, L[k]!),
      };
    };
    for (const m of (g.marginStrips ?? []).filter((x) => x.strip === index)) {
      for (const side of ['left', 'right'] as const) {
        const paved = m[side === 'left' ? 'pavedLeft' : 'pavedRight'];
        const isPaved = (i: number): boolean => paved?.[i - m.from] === true;
        // 槽内段靠绿化一端：内缘收到条带边，绿化在这里收尖，路面从零宽铺开（#306）
        const atEdge = (k: number): MarginEnd => {
          const outer = side === 'left' ? L[k]! : R[k]!;
          return { outer, inner: outer, d: 0, outward: side === 'left' ? sub2(L[k]!, R[k]!) : sub2(R[k]!, L[k]!) };
        };
        const edgePaved = (i: number): boolean => isPaved(i) && ((i > m.from && !isPaved(i - 1)) || (i < m.to && !isPaved(i + 1)));
        const marginTip = (k: number, i: number): MarginEnd => (edgePaved(i) ? atEdge(k) : marginEnd(side, k, m[side][i - m.from]!));
        for (let k = 0; k + 1 < n; k++) {
          const g0 = local[k]! + i0;
          const g1 = local[k + 1]! + i0;
          if (g0 < m.from || g1 > m.to) continue;
          const a = marginTip(k, g0);
          const b = marginTip(k + 1, g1);
          // 槽内段铺路面；一端是绿化时余宽在收尖处收到零
          if (isPaved(g0) && isPaved(g1)) addWallApron(a, b);
          else marginQuad(a, b, look);
        }
      }
    }
    for (const e of ends) {
      const ring = e.polygon;
      raisedPolygon(ring, solidMedian && tunnelAt(e.tip) ? SOLID_MEDIAN : look, pick(Math.max(...ring.map(above))), true);
    }
    // 掉头段上游端是端头的尖端，或宽分隔带伸进掉头段的端头底边：端面块已封住这里
    const capped = (i: number) => ends.some((e) => e.tip === i || e.base === i);
    if (h > 0) {
      for (const z of g.uturnZones) {
        if (!z.openedStrips.includes(index) || capped(z.far) || notRaisedAt(z.far)) continue;
        const k = local.indexOf(z.far - i0);
        if (k <= 0 || k >= n - 1) continue;
        const toZone = z.end === 'start' ? sub2(L[k - 1]!, L[k]!) : sub2(L[k + 1]!, L[k]!);
        pick(above(L[k]!)).wall(lift(L[k]!, h), lift(R[k]!, h), L[k]!.z, R[k]!.z, COLORS.curb, toZone);
      }
      const outerSidewalk = strip.element.kind === 'sidewalk' && (index === 0 || index === lastIndex);
      const l0 = L[0]!;
      const r0 = R[0]!;
      const l1 = L[n - 1]!;
      const r1 = R[n - 1]!;
      const back = sub2(L[0]!, L[1]!);
      const ahead = sub2(L[n - 1]!, L[n - 2]!);
      // 被裁条带在鼻端处的一端朝向三角区路面，画端面；普通路口的转角路缘弧起点在端口外时，最外侧人行道从弧起点开始，
      // 这一端接路口的人行道转角，同路口端口处一样不画（见 stripEndWall）
      // startWall、endWall：端口处画了端面，护栏在这一端露出端头
      let startWall = false;
      let endWall = false;
      if (openStart || capped(i0) || notRaisedAt(i0)) {
        // 掉头段里压平了，端口处是端头，或分隔带在这里没有台面：端口处没有端面
      } else if (i0 > 0 && !(outerSidewalk && g.startKind === 'junction')) {
        pick(above(l0)).wall(lift(l0, h), lift(r0, h), l0.z, r0.z, COLORS.curb, back);
        startWall = true;
      } else if (g.startKind === 'dual-split') startWall = splitEndWalls(g, neighbors, neighbors?.start, l0, r0, h, back);
      else if (stripEndWall(g.startKind, startJoined, outerSidewalk)) {
        pick(above(l0)).wall(lift(l0, h), lift(r0, h), l0.z, r0.z, COLORS.curb, back);
        startWall = true;
      }
      if (openEnd || capped(i1) || notRaisedAt(i1 - 1)) {
        // 掉头段里压平了，端口处是端头，或分隔带在这里没有台面：端口处没有端面
      } else if (i1 < N - 1 && !(outerSidewalk && g.endKind === 'junction')) {
        pick(above(l1)).wall(lift(l1, h), lift(r1, h), l1.z, r1.z, COLORS.curb, ahead);
        endWall = true;
      } else if (g.endKind === 'dual-split') endWall = splitEndWalls(g, neighbors, neighbors?.end, l1, r1, h, ahead);
      else if (stripEndWall(g.endKind, endJoined, outerSidewalk)) {
        pick(above(l1)).wall(lift(l1, h), lift(r1, h), l1.z, r1.z, COLORS.curb, ahead);
        endWall = true;
      }
      if (isBarrier(strip.element)) {
        const barrier = barrierLookAt(elements, index);
        for (const run of barrierRuns(L, R, flatBy, startWall, endWall)) addBarrierBody(run, barrier.kind, barrier.side, pickAt);
      }
    }
  });

  addDeck(g, ranges, keep, outerL, outerR, startJoined, endJoined);
  if (onGround && !ground.flat) {
    const edgeL = keep.map((i) => outerL[i]!);
    const edgeR = keep.map((i) => outerR[i]!);
    for (let k = 0; k + 1 < keep.length; k++) cutoutB.quadUp(edgeL[k]!, edgeR[k]!, edgeR[k + 1]!, edgeL[k + 1]!, COLORS.asphalt);
    addEmbankment(edgeL, 1, ground, surfaceB, cutoutB);
    addEmbankment(edgeR, -1, ground, surfaceB, cutoutB);
  }
  // 主路下穿的槽沿最外侧主路车道边缘（g.tunnelEdges），不沿整条横断面的外缘
  addTunnel(g, ground, g.tunnelEdges?.left ?? outerL, g.tunnelEdges?.right ?? outerR, { structure: structureB, cutout: cutoutB });
  addTunnelEdges(g, surfaceB);
  for (const p of piers) addPier(p);
  for (const m of g.markings) addMarking(m);
  for (const a of g.laneArrows) addArrow(a);
  return finish();
}

const pickAt = (p: Vec3): MeshBuilder => pick(above(p));

/** 护栏分隔带上没有压平的连续几段；两端是否露在外面按相邻四边形压平的原因和端口处有没有端面定。 */
function barrierRuns(
  L: readonly Vec3[],
  R: readonly Vec3[],
  flatBy: readonly ('open' | null)[],
  startWall: boolean,
  endWall: boolean,
): BarrierRun[] {
  const runs: BarrierRun[] = [];
  const n = L.length;
  let s = -1;
  for (let k = 0; k < n; k++) {
    const flat = k < n - 1 ? flatBy[k]! : 'end';
    if (flat === null) {
      if (s < 0) s = k;
      continue;
    }
    if (s < 0) continue;
    runs.push({
      L: L.slice(s, k + 1),
      R: R.slice(s, k + 1),
      startOpen: s === 0 ? startWall : flatBy[s - 1] === 'open',
      endOpen: flat === 'end' ? endWall : flat === 'open',
    });
    s = -1;
  }
  return runs;
}

/** 一条条带的一个四边形：顶面，高出路面的元素再加两侧立面。v0、v1 是两端的纵向米数（路面坐标）。 */
function stripQuad(a: Vec3, b: Vec3, c: Vec3, d: Vec3, look: ElementLook, v0: number, v1: number): void {
  const h = look.height;
  const out = pick(Math.max(above(a), above(b), above(c), above(d)));
  const w0 = Math.hypot(b.x - a.x, b.y - a.y);
  const w1 = Math.hypot(c.x - d.x, c.y - d.y);
  if (look.curbTop && Math.min(w0, w1) >= MIN_CURB_TOP_WIDTH) {
    // 分隔带顶面两侧各画一圈立缘石，向分隔带内侧占宽；中间仍是分隔带本身，三块同高、不重叠（#292）
    const l0 = toward(a, b, CURB_TOP_WIDTH);
    const l1 = toward(d, c, CURB_TOP_WIDTH);
    const r0 = toward(b, a, CURB_TOP_WIDTH);
    const r1 = toward(c, d, CURB_TOP_WIDTH);
    out.quadUp(lift(a, h), lift(l0, h), lift(l1, h), lift(d, h), COLORS.curb);
    out.quadUp(lift(b, h), lift(r0, h), lift(r1, h), lift(c, h), COLORS.curb);
    out.quadUp(lift(l0, h), lift(r0, h), lift(r1, h), lift(l1, h), look.color);
  } else if (look.detail !== PAVEMENT.plain) {
    // 横断面元素自己的一条条带总是按左缘 0、右缘 1 给横向坐标：人行道的砖缝也按条带的实际宽度铺
    out.stripTop(lift(a, h), lift(b, h), lift(c, h), lift(d, h), look.color, v0, v1, look.detail);
  } else {
    out.quadUp(lift(a, h), lift(b, h), lift(c, h), lift(d, h), look.color, look.detail);
  }
  if (h > 0) {
    out.wall(lift(a, h), lift(d, h), a.z, d.z, COLORS.curb, sub2(a, b));
    out.wall(lift(b, h), lift(c, h), b.z, c.z, COLORS.curb, sub2(b, a));
  }
}

/** 从 p 沿 p→q 的水平方向量 dist 米的点，高程按比例插值。 */
function toward(p: Vec3, q: Vec3, dist: number): Vec3 {
  const dx = q.x - p.x;
  const dy = q.y - p.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-9) return p;
  const t = dist / len;
  return { x: p.x + dx * t, y: p.y + dy * t, z: p.z + (q.z - p.z) * t };
}

function flatQuad(a: Vec3, b: Vec3, c: Vec3, d: Vec3): void {
  pick(Math.max(above(a), above(b), above(c), above(d))).quadUp(a, b, c, d, COLORS.asphalt, PAVEMENT.asphalt);
}

/** 组合横断面第 at 个采样点的右向单位法线：横断面坐标（正右负左）沿它量。 */
function lateralNormal(points: readonly Vec3[], at: number): Vec2 {
  const a = points[Math.max(0, at - 1)]!;
  const b = points[Math.min(points.length - 1, at + 1)]!;
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  return rightNormal({ x: (b.x - a.x) / len, y: (b.y - a.y) / len });
}

/** 绿化窄条一个采样点上的几何：条带外缘（车道内缘）、内缘和两者间的余宽。 */
interface MarginEnd {
  readonly outer: Vec3;
  readonly inner: Vec3;
  /** 外缘到内缘的横向距离；零或负表示内缘已经到或越过了外缘（主幅比分隔带宽）。 */
  readonly d: number;
  /** 路缘立面朝向路面外侧的方向。 */
  readonly outward: Vec2;
}

/** 分隔带两侧的绿化窄条：outer 是条带边缘，inner 是主幅外缘。只有外侧画路缘，内侧与主幅的绿化带同高相接。 */
function addStripMargin(outer0: Vec3, outer1: Vec3, inner0: Vec3, inner1: Vec3, look: ElementLook, outward: Vec2): void {
  const h = look.height;
  const out = pick(Math.max(above(outer0), above(outer1), above(inner0), above(inner1)));
  const w0 = Math.hypot(inner0.x - outer0.x, inner0.y - outer0.y);
  const w1 = Math.hypot(inner1.x - outer1.x, inner1.y - outer1.y);
  if (look.curbTop && Math.min(w0, w1) >= MIN_CURB_TOP_WIDTH) {
    // 车道一侧也有立缘石顶面，与分隔带两侧的连成一条；内缘接主幅，不画（#292）
    const c0 = toward(outer0, inner0, CURB_TOP_WIDTH);
    const c1 = toward(outer1, inner1, CURB_TOP_WIDTH);
    out.quadUp(lift(outer0, h), lift(outer1, h), lift(c1, h), lift(c0, h), COLORS.curb);
    out.quadUp(lift(c0, h), lift(c1, h), lift(inner1, h), lift(inner0, h), look.color, look.detail);
  } else {
    out.quadUp(lift(outer0, h), lift(outer1, h), lift(inner1, h), lift(inner0, h), look.color, look.detail);
  }
  if (h > 0) out.wall(lift(outer0, h), lift(outer1, h), outer0.z, outer1.z, COLORS.curb, outward);
}

/** 槽墙外缘到辅路车道边之间的一段路面：平铺在地面高度，与车道路面同高同色，外侧不画立缘石（#306）。 */
function addWallApron(a: MarginEnd, b: MarginEnd): void {
  flatQuad(a.outer, b.outer, b.inner, a.inner);
}

/**
 * 一条绿化窄条的四边形（相邻两个采样点之间）。余宽 = 条带边到内缘，一侧为零或负（主幅比分隔带宽）时
 * 在虚交处收尖成三角形，不让内缘斜着盖进主幅；两端都没有余宽时不画。
 */
function marginQuad(a: MarginEnd, b: MarginEnd, look: ElementLook): void {
  if (a.d <= 1e-3 && b.d <= 1e-3) return;
  if (a.d > 1e-3 && b.d > 1e-3) {
    addStripMargin(a.outer, b.outer, a.inner, b.inner, look, a.outward);
    return;
  }
  // 没有余宽的一端收尖：外缘、内缘在条带边和内缘相交处合到一点
  const t = a.d / (a.d - b.d);
  const tip = lerp(a.inner, b.inner, t);
  if (a.d > 1e-3) addStripMargin(a.outer, lerp(a.outer, b.outer, t), a.inner, tip, look, a.outward);
  else addStripMargin(lerp(a.outer, b.outer, t), b.outer, tip, b.inner, look, b.outward);
}

const lerp = (a: Vec3, b: Vec3, t: number): Vec3 =>
  t === 0 ? a : t === 1 ? b : { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };

/**
 * 路段一端是否画这条带状元素（人行道、分隔带）的端面。
 * 延续、分合流、分幅节点处不画：两条路段的端面背对背、上沿与顶面重合，路面材质的 polygonOffset 带斜率因子，
 * 斜看时立面会透过顶面露出一条路缘石颜色的细线（分幅点内侧护栏没有对面元素时由 splitEndWalls 补画）。
 * 最外侧人行道在路口端也不画：端口被路口的人行道转角接上，原因同上；路口退化、没有人行道转角时由路口一侧补画端口立面
 * （buildJunctionPiece）。分隔带的端面朝向路口路面，要画。按弯道画的路口（endSeamless）各元素接着画下去，同延续节点。
 */
function stripEndWall(kind: JunctionKind, seamlessEnd: boolean, outerSidewalk: boolean): boolean {
  if (kind === 'dead-end') return true;
  if (seamlessEnd) return false;
  return !outerSidewalk;
}

// ---------- 被裁的条带 ----------

/**
 * 每条条带覆盖的采样点序号范围 [i0, i1]。几何层的条带点数不一定等于 stations.length：三角区一侧被裁的条带只有
 * 裁剪点之后（或之前）的点。被裁条带的内侧边与相邻条带共用同一批点，先按共用点定位；找不到时按"条带端点在
 * 该采样点的横断面上"定位。
 */
export function stripRanges(g: SegmentGeometry): [number, number][] {
  const N = g.stations.length;
  const strips = g.surfaces;
  const out: ([number, number] | null)[] = strips.map((s) => (s.left.length === N ? [0, N - 1] : null));
  const at = (k: number, i0: number): [number, number] => [i0, i0 + strips[k]!.left.length - 1];
  let progress = true;
  while (progress) {
    progress = false;
    strips.forEach((s, k) => {
      if (out[k]) return;
      const n = s.left.length;
      const prev = out[k - 1];
      const next = out[k + 1];
      for (let i = 0; i + n <= N; i++) {
        const byPrev = prev && i >= prev[0] && i <= prev[1] && samePoint(s.left[0]!, strips[k - 1]!.right[i - prev[0]]!);
        const byNext = next && i >= next[0] && i <= next[1] && samePoint(s.right[0]!, strips[k + 1]!.left[i - next[0]]!);
        if (byPrev || byNext) {
          out[k] = at(k, i);
          progress = true;
          return;
        }
      }
    });
  }
  const c = g.centerline.points;
  const tangent = (i: number): Vec2 => {
    const a = c[Math.max(0, i - 1)]!;
    const b = c[Math.min(N - 1, i + 1)]!;
    const l = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    return { x: (b.x - a.x) / l, y: (b.y - a.y) / l };
  };
  const along = (p: Vec3, i: number): number => {
    const t = tangent(i);
    return Math.abs((p.x - c[i]!.x) * t.x + (p.y - c[i]!.y) * t.y);
  };
  return out.map((r, k) => {
    if (r) return r;
    const s = strips[k]!;
    const n = s.left.length;
    let best = 0;
    let bestScore = Infinity;
    for (let i = 0; i + n <= N; i++) {
      const score = along(s.left[0]!, i) + along(s.left[n - 1]!, i + n - 1);
      if (score < bestScore) {
        bestScore = score;
        best = i;
      }
    }
    return at(k, best);
  });
}

/** 覆盖采样点区间 [a, b] 的第一条（最左）或最后一条（最右）条带。车道条带总是覆盖全部采样点。 */
function coveringStrip(ranges: readonly [number, number][], a: number, b: number, which: 'first' | 'last'): number {
  if (which === 'first') {
    for (let k = 0; k < ranges.length; k++) if (ranges[k]![0] <= a && b <= ranges[k]![1]) return k;
    return 0;
  }
  for (let k = ranges.length - 1; k >= 0; k--) if (ranges[k]![0] <= a && b <= ranges[k]![1]) return k;
  return ranges.length - 1;
}

// ---------- 分幅点的收口 ----------

/**
 * 分幅点上条带端口边 a–b 的端面：只在对面（同一节点上其他路段的端口条带）比它低的部分画，画到对面顶面为止。
 * 双向路有中央护栏时两幅内侧护栏正好接上，不画；没有时两幅内侧护栏在这里收口。
 */
function splitEndWalls(
  g: SegmentGeometry,
  neighbors: SegmentNeighbors | undefined,
  j: JunctionGeometry | undefined, a: Vec3, b: Vec3, h: number, outward: Vec2): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (!(len2 > 1e-10)) return false;
  const len = Math.sqrt(len2);
  const intervals: { t0: number; t1: number; h: number }[] = [];
  for (const arm of j?.arms ?? []) {
    if (arm.segmentId === g.segmentId || !neighbors) continue;
    const ng = neighbors.segment(arm.segmentId);
    if (!ng) continue;
    const nr = stripRanges(ng);
    const N = ng.stations.length;
    const idx = arm.end === 'start' ? 0 : N - 1;
    ng.surfaces.forEach((s, k) => {
      const [i0, i1] = nr[k]!;
      if (idx < i0 || idx > i1) return;
      const p = s.left[idx - i0]!;
      const q = s.right[idx - i0]!;
      const off = (r: Vec3) => Math.abs((r.x - a.x) * dy - (r.y - a.y) * dx) / len;
      if (off(p) > SPLIT_EDGE_TOLERANCE || off(q) > SPLIT_EDGE_TOLERANCE) return;
      const tp = ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2;
      const tq = ((q.x - a.x) * dx + (q.y - a.y) * dy) / len2;
      const t0 = Math.max(0, Math.min(tp, tq));
      const t1 = Math.min(1, Math.max(tp, tq));
      if (t1 - t0 > 1e-6) intervals.push({ t0, t1, h: elementLook(s.element).height });
    });
  }
  const ts = [0, 1];
  let drew = false;
  for (const iv of intervals) ts.push(iv.t0, iv.t1);
  ts.sort((x, y) => x - y);
  for (let k = 0; k + 1 < ts.length; k++) {
    const u = ts[k]!;
    const v = ts[k + 1]!;
    if (v - u <= 1e-6) continue;
    const mid = (u + v) / 2;
    let nh = 0;
    for (const iv of intervals) if (iv.t0 <= mid && mid <= iv.t1) nh = Math.max(nh, iv.h);
    if (nh >= h - 1e-6) continue;
    const p = lerp(a, b, u);
    const q = lerp(a, b, v);
    pick(above(p)).wall(lift(p, h), lift(q, h), p.z + nh, q.z + nh, COLORS.curb, outward);
    drew = true;
  }
  return drew;
}

/** 相邻路段端口边与本条带端口边共线的容差（分幅点上端口在同一条横线上，误差来自浮点）。 */
const SPLIT_EDGE_TOLERANCE = 0.01;

// ---------- 桥面 ----------

/**
 * 高架部分的桥面侧面、底面和端面。每个四边形的桥面从覆盖它的最左条带到最右条带；
 * 侧面只沿横断面最外侧的元素画（三角区一段的车行道边缘与三角区桥面相接）。
 */
function addDeck(
  g: SegmentGeometry,
  ranges: readonly [number, number][],
  keep: readonly number[],
  outerL: readonly Vec3[],
  outerR: readonly Vec3[],
  startJoined: boolean,
  endJoined: boolean,
): void {
  const strips = g.surfaces;
  const last = strips.length - 1;
  const K = keep.length;
  const t = DECK_THICKNESS;
  for (let k = 0; k + 1 < K; k++) {
    const i = keep[k]!;
    const j = keep[k + 1]!;
    const li = coveringStrip(ranges, i, j, 'first');
    const ri = coveringStrip(ranges, i, j, 'last');
    const ls = strips[li]!;
    const rs = strips[ri]!;
    const l0 = ranges[li]![0];
    const r0 = ranges[ri]![0];
    const a = ls.left[i - l0]!;
    const b = rs.right[i - r0]!;
    const c = rs.right[j - r0]!;
    const d = ls.left[j - l0]!;
    if (Math.max(above(a), above(b), above(c), above(d)) <= ELEVATED_MIN_HEIGHT) continue;
    if (li === 0) structureB.wall(a, d, a.z - t, d.z - t, COLORS.deckSide, sub2(a, b));
    if (ri === last) structureB.wall(b, c, b.z - t, c.z - t, COLORS.deckSide, sub2(b, a));
    structureB.quad(down(a, t), down(b, t), down(c, t), down(d, t), COLORS.deckBottom, { x: 0, y: 0, z: -1 });
  }
  const ends: [number, number][] = [];
  if (!startJoined) ends.push([0, 1]);
  if (!endJoined) ends.push([K - 1, K - 2]);
  for (const [i, j] of ends) {
    const a = outerL[keep[i]!]!;
    const b = outerR[keep[i]!]!;
    if (Math.max(above(a), above(b)) <= ELEVATED_MIN_HEIGHT) continue;
    structureB.wall(a, b, a.z - t, b.z - t, COLORS.deckSide, sub2(a, outerL[keep[j]!]!));
  }
}

// ---------- 桥墩 ----------

const PIER_CAP_HEIGHT = 0.9;
const PIER_CAP_DEPTH = 1.6;

/**
 * 桥墩：盖梁在桥面下，柱子往下画到地面。普通墩的盖梁长 0.9 × 桥宽；
 * 门式墩的横梁从最左一根柱子的外缘跨到最右一根的外缘，至少与普通墩的盖梁一样长。
 */
function addPier(p: Pier): void {
  const top = p.position.z;
  const capBottom = top - PIER_CAP_HEIGHT;
  if (capBottom - groundAt(p.position) <= 0.2) return;
  const dir = p.direction;
  // u 沿右法向（Pier.columns 的正方向）
  const perp = { x: dir.y, y: -dir.x };
  const c = p.position;
  const at = (u: number, v: number, z: number): Vec3 => ({
    x: c.x + perp.x * u + dir.x * v,
    y: c.y + perp.y * u + dir.y * v,
    z,
  });
  const half = (p.width * 0.9) / 2;
  let u0 = -half;
  let u1 = half;
  if (p.gantry && p.columns.length > 0) {
    u0 = Math.min(u0, p.columns[0]! - PIER_COLUMN_RADIUS);
    u1 = Math.max(u1, p.columns[p.columns.length - 1]! + PIER_COLUMN_RADIUS);
  }
  const mid = (u0 + u1) / 2;
  addBox((u, v, z) => at(mid + u, v, z), (u1 - u0) / 2, PIER_CAP_DEPTH / 2, capBottom, top, perp, dir);

  for (const u of p.columns) {
    const ring: Vec3[] = [];
    for (let i = 0; i < 8; i++) {
      const a = ((i + 0.5) * Math.PI) / 4;
      const q = at(u + Math.cos(a) * PIER_COLUMN_RADIUS, Math.sin(a) * PIER_COLUMN_RADIUS, capBottom);
      ring.push(q);
    }
    const center = at(u, 0, capBottom);
    for (let i = 0; i < 8; i++) {
      const q0 = ring[i]!;
      const q1 = ring[(i + 1) % 8]!;
      structureB.wall(q0, q1, groundAt(q0), groundAt(q1), COLORS.pier, { x: (q0.x + q1.x) / 2 - center.x, y: (q0.y + q1.y) / 2 - center.y });
    }
  }
}

/** 长方体：at(u, v, z) 是局部坐标到 core 坐标的映射，u ∈ [-hu, hu]，v ∈ [-hv, hv]。 */
function addBox(
  at: (u: number, v: number, z: number) => Vec3,
  hu: number,
  hv: number,
  z0: number,
  z1: number,
  uAxis: Vec2,
  vAxis: Vec2,
): void {
  const c = COLORS.pier;
  const p00 = at(-hu, -hv, z1);
  const p10 = at(hu, -hv, z1);
  const p11 = at(hu, hv, z1);
  const p01 = at(-hu, hv, z1);
  structureB.quadUp(p00, p10, p11, p01, c);
  structureB.quad(down(p00, z1 - z0), down(p10, z1 - z0), down(p11, z1 - z0), down(p01, z1 - z0), c, { x: 0, y: 0, z: -1 });
  const neg = (v: Vec2): Vec2 => ({ x: -v.x, y: -v.y });
  structureB.wall(p00, p10, z0, z0, c, neg(vAxis));
  structureB.wall(p10, p11, z0, z0, c, uAxis);
  structureB.wall(p11, p01, z0, z0, c, vAxis);
  structureB.wall(p01, p00, z0, z0, c, neg(uAxis));
}

// ---------- 标线 ----------

function addMarking(m: Marking): void {
  const keep = simplifyIndices([m.points], SIMPLIFY_TOLERANCE);
  const pts = keep.map((i) => m.points[i]!);
  if (pts.length < 2) return;
  const color = m.color === 'yellow' ? COLORS.yellow : COLORS.white;
  const half = m.width / 2;
  const miter = m.kind === 'gore-chevron';
  const L: Vec3[] = [];
  const R: Vec3[] = [];
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const prev = pts[Math.max(0, i - 1)]!;
    const next = pts[Math.min(pts.length - 1, i + 1)]!;
    let tx = next.x - prev.x;
    let ty = next.y - prev.y;
    if (miter && i > 0 && i < pts.length - 1) {
      // 两边长度不等时，按两段单位方向之和取角平分线
      const l1 = Math.hypot(p.x - prev.x, p.y - prev.y) || 1;
      const l2 = Math.hypot(next.x - p.x, next.y - p.y) || 1;
      tx = (p.x - prev.x) / l1 + (next.x - p.x) / l2;
      ty = (p.y - prev.y) / l1 + (next.y - p.y) / l2;
    }
    const len = Math.hypot(tx, ty) || 1;
    tx /= len;
    ty /= len;
    // V 形线的尖端是近 90° 的折角：按斜接放宽，保证两边都是满宽（其余标线折角很小，保持原样）
    const w = miter && i > 0 && i < pts.length - 1 ? half * miterScale(prev, p, next) : half;
    const z = p.z + MARKING_LIFT;
    L.push({ x: p.x - ty * w, y: p.y + tx * w, z });
    R.push({ x: p.x + ty * w, y: p.y - tx * w, z });
  }
  for (let i = 0; i + 1 < pts.length; i++) markingB.quadUp(L[i]!, R[i]!, R[i + 1]!, L[i + 1]!, color);
}

/** 折点处斜接的放宽系数 1 / cos(半折角)，上限 4。 */
function miterScale(a: Vec3, b: Vec3, c: Vec3): number {
  const u = Math.atan2(b.y - a.y, b.x - a.x);
  const v = Math.atan2(c.y - b.y, c.x - b.x);
  const cos = Math.abs(Math.cos((v - u) / 2));
  return 1 / Math.max(0.25, cos);
}

function addArrow(a: LaneArrow): void {
  const p = a.points;
  const t = a.triangles;
  for (let i = 0; i + 2 < t.length; i += 3) {
    markingB.triUp(lift(p[t[i]!]!, MARKING_LIFT), lift(p[t[i + 1]!]!, MARKING_LIFT), lift(p[t[i + 2]!]!, MARKING_LIFT), COLORS.white);
  }
}

// ---------- 路口 ----------

/** 路口的网格片段。piers 同 buildSegmentPiece：没有给出时画理想桥墩。 */
export function buildJunctionPiece(j: JunctionGeometry, ground: Ground, piers: readonly Pier[] = j.pier ? [j.pier] : []): RoadPiece {
  begin(ground, j.onGround === true);
  if (onGround && !ground.flat) addJunctionEmbankment(j);
  if (j.gore) return buildGorePiece(j, j.gore);
  if (j.bend) return buildBendPiece(j, j.bend, piers);
  const h = above(j.position);
  const elevated = h > ELEVATED_MIN_HEIGHT;
  const out = pick(h);
  if (j.polygon.length >= 3) {
    fillPolygon(j.polygon, 0, COLORS.asphalt, out, PAVEMENT.asphalt);
    if (elevated) addPolygonDeck(j.polygon);
  }
  // 端口边（转角与路段人行道相接的边）不画立面，原因见 stripEndWall。
  // 只有路口有转角、可能需要补端口立面：延续节点、变宽点、分幅点上两条路段的人行道直接相接，
  // 断头由路段自己画端面，这些节点补画的立面正好立在接缝上，透过人行道顶面露出细线
  const ports = j.kind === 'junction' ? sidewalkPorts(j.arms) : [];
  const covered = new Set<SidewalkPort>();
  for (const corner of j.sidewalkCorners) {
    if (corner.length < 3) continue;
    fillPolygon(corner, SIDEWALK_HEIGHT, COLORS.sidewalk, out, PAVEMENT.sidewalk);
    polygonWalls(corner, (a, b, outward) => {
      const port = ports.find((p) => isPortEdge(p, a, b));
      if (port) covered.add(port);
      else out.wall(lift(a, SIDEWALK_HEIGHT), lift(b, SIDEWALK_HEIGHT), a.z, b.z, COLORS.curb, outward);
    });
    if (elevated) addPolygonDeck(corner);
  }
  // 没有被转角接上的端口（路口退化成凸包，或转角自交被丢掉）：路段一侧不画人行道端面，由这里补上，朝向节点
  for (const p of ports) {
    if (covered.has(p)) continue;
    const toNode = { x: -p.direction.x, y: -p.direction.y };
    out.wall(lift(p.outer, SIDEWALK_HEIGHT), lift(p.inner, SIDEWALK_HEIGHT), p.outer.z, p.inner.z, COLORS.curb, toNode);
  }
  if (j.islandStrip) addIslandStrip(j.islandStrip, out);
  // 路口里的人行横道、待行区
  for (const m of j.markings) addMarking(m);
  for (const p of piers) addPier(p);
  return finish();
}

/** 环岛路口里的中心岛边缘绿化带：外观同环道路段的绿化带（绿色、高出路面，周边立缘石），两条径向边与路段的绿化带相接，不画立面。 */
function addIslandStrip(strip: RingIslandStrip, out: MeshBuilder): void {
  const look = elementLook({ kind: 'median', style: 'green', width: 0 });
  const ring = strip.polygon;
  const h = look.height;
  fillPolygon(ring, h, look.color, out, look.detail);
  const radial = strip.radialEdges.map((k) => [ring[k]!, ring[(k + 1) % ring.length]!] as const);
  polygonWalls(ring, (a, b, outward) => {
    if (radial.some(([p, q]) => a === p && b === q)) return;
    out.wall(lift(a, h), lift(b, h), a.z, b.z, COLORS.curb, outward);
  });
}

/**
 * 地面路口嵌入地形：路面和人行道转角的范围挖开地面；普通路口沿每个转角的外缘（街坊红线）、弯道路口沿最外两条条带的外缘画边坡。
 * 路口与路段相接的端口边由路段自己的边坡接上。
 */
function addJunctionEmbankment(j: JunctionGeometry): void {
  const fill = (poly: readonly Vec3[]) => fillPolygon(poly, 0, COLORS.asphalt, cutoutB, PAVEMENT.plain);
  if (j.polygon.length >= 3) fill(j.polygon);
  for (const corner of j.sidewalkCorners) if (corner.length >= 3) fill(corner);
  if (j.bend) {
    const strips = j.bend.surfaces;
    for (const s of strips) for (let k = 0; k + 1 < s.left.length; k++) cutoutB.quadUp(s.left[k]!, s.right[k]!, s.right[k + 1]!, s.left[k + 1]!, COLORS.asphalt);
    if (strips.length > 0) {
      // 接入口断开的那些侧最外条带是车道边线，在开口里，不画边坡；外缘由开口、转角人行道接上
      const sides = j.sideJoin?.sides ?? [];
      const leftExposed = !sides.includes('left');
      const rightExposed = !sides.includes('right');
      if (leftExposed) addEmbankment(strips[0]!.left, 1, ground, surfaceB, cutoutB);
      if (rightExposed) addEmbankment(strips[strips.length - 1]!.right, -1, ground, surfaceB, cutoutB);
    }
    // 开口路面和转角人行道的挖地范围开头已经填过，这里只补转角外缘的边坡
    if (j.sideJoin) for (const edge of j.cornerEdges) if (edge.length >= 2) addEmbankment(edge, -1, ground, surfaceB, cutoutB);
    return;
  }
  // 转角外缘从一条臂的左侧走向逆时针下一条臂的右侧，节点在左手边、外侧在右
  for (const edge of j.cornerEdges) addEmbankment(edge, -1, ground, surfaceB, cutoutB);
}

/**
 * 同一条路的转弯：每个元素条带照路段的画法（顶面，高出路面的元素加两侧立面），端口处不画端面，与路段的条带直接相接
 * （路段在这一端也不画端面，见 endSeamless）。高架时只沿最外两条边画桥面侧面，再加底面。
 */
function buildBendPiece(j: JunctionGeometry, bend: BendGeometry, piers: readonly Pier[]): RoadPiece {
  const h = above(j.position);
  const out = pick(h);
  // 辅路接入口：开口路面（从横路端口到组合路段最外机动车道边线）和横路两侧的转角人行道
  if (j.sideJoin) {
    if (j.polygon.length >= 3) fillPolygon(j.polygon, 0, COLORS.asphalt, out, PAVEMENT.asphalt);
    for (const corner of j.sidewalkCorners) {
      if (corner.length < 3) continue;
      fillPolygon(corner, SIDEWALK_HEIGHT, COLORS.sidewalk, out, PAVEMENT.sidewalk);
      polygonWalls(corner, (a, b, outward) => out.wall(lift(a, SIDEWALK_HEIGHT), lift(b, SIDEWALK_HEIGHT), a.z, b.z, COLORS.curb, outward));
    }
  }
  const strips = bend.surfaces;
  const elements = strips.map((s) => s.element);
  strips.forEach((strip, index) => {
    const look = elementLook(strip.element);
    const L = strip.left;
    const R = strip.right;
    // 同路段：左缘的累计长度是路面材质的纵向坐标
    const along: number[] = [0];
    for (let k = 1; k < L.length; k++) along.push(along[k - 1]! + Math.hypot(L[k]!.x - L[k - 1]!.x, L[k]!.y - L[k - 1]!.y));
    for (let k = 0; k + 1 < L.length; k++) stripQuad(L[k]!, R[k]!, R[k + 1]!, L[k + 1]!, look, along[k]!, along[k + 1]!);
    if (isBarrier(strip.element)) {
      const barrier = barrierLookAt(elements, index);
      addBarrierBody({ L, R, startOpen: false, endOpen: false }, barrier.kind, barrier.side, pickAt);
    }
  });
  // 掉头开口：两侧路段的分隔带在端口处截断，端面朝开口里
  for (const m of bend.openedMedians ?? []) {
    const h = elementLook(m.element).height;
    const strip = strips[m.strip];
    if (!strip || h <= 0 || strip.left.length < 2) continue;
    const L = strip.left;
    const R = strip.right;
    const n = L.length;
    pick(above(L[0]!)).wall(lift(L[0]!, h), lift(R[0]!, h), L[0]!.z, R[0]!.z, COLORS.curb, sub2(L[1]!, L[0]!));
    pick(above(L[n - 1]!)).wall(lift(L[n - 1]!, h), lift(R[n - 1]!, h), L[n - 1]!.z, R[n - 1]!.z, COLORS.curb, sub2(L[n - 2]!, L[n - 1]!));
  }
  // 主辅路进出口：斜切后剩下的分隔带块，与路段相接的边不画立面
  for (const piece of bend.sidePieces ?? []) {
    const ring = piece.polygon;
    raisedPolygon(ring, elementLook(piece.element), pick(Math.max(...ring.map(above))), true);
  }
  const t = DECK_THICKNESS;
  const outerL = strips[0]?.left ?? [];
  const outerR = strips[strips.length - 1]?.right ?? [];
  for (let k = 0; k + 1 < outerL.length; k++) {
    const a = outerL[k]!;
    const b = outerR[k]!;
    const c = outerR[k + 1]!;
    const d = outerL[k + 1]!;
    if (Math.max(above(a), above(b), above(c), above(d)) <= ELEVATED_MIN_HEIGHT) continue;
    structureB.wall(a, d, a.z - t, d.z - t, COLORS.deckSide, sub2(a, b));
    structureB.wall(b, c, b.z - t, c.z - t, COLORS.deckSide, sub2(b, a));
    structureB.quad(down(a, t), down(b, t), down(c, t), down(d, t), COLORS.deckBottom, { x: 0, y: 0, z: -1 });
  }
  for (const m of j.markings) addMarking(m);
  for (const p of piers) addPier(p);
  return finish();
}

/**
 * 分合流节点：三角区路面、三角区标线。三角区各顶点高程不同（按主线坡度），高架与否逐个三角形按离地高度判断。
 * 三角区四周都与路段相接，只有鼻端处主线外缘点到匝道外缘点之间的一小段边露在外面。
 * 桥面侧面只画这些露在外面的边，其余的边与路段桥面背对背，画了会透过路面露出细线（见 stripEndWall）。
 */
function buildGorePiece(j: JunctionGeometry, gore: GoreGeometry): RoadPiece {
  const ports: Vec3[] = [];
  for (const i of [gore.mainArm, gore.rampArm]) {
    const arm = j.arms[i];
    if (arm) ports.push(arm.portLeft, arm.portRight);
  }
  const isPort = (p: Vec3) => ports.some((q) => samePoint(p, q));
  if (j.polygon.length >= 3) addSlopedPolygon(j.polygon, (a, b) => isPort(a) && isPort(b));
  for (const m of j.markings) addMarking(m);
  return finish();
}

/** 顶点高程各不相同的路面多边形：逐个三角形选网格，高架的三角形补底面；exposed 为真的边补桥面侧面。 */
function addSlopedPolygon(poly: readonly Vec3[], exposed: (a: Vec3, b: Vec3) => boolean): void {
  const t = DECK_THICKNESS;
  for (const [a, b, c] of triangulate(poly)) {
    const h = Math.max(above(a), above(b), above(c));
    pick(h).triUp(a, b, c, COLORS.asphalt, PAVEMENT.asphalt);
    if (h > ELEVATED_MIN_HEIGHT) structureB.triDown(down(a, t), down(b, t), down(c, t), COLORS.deckBottom);
  }
  polygonWalls(poly, (a, b, outward) => {
    if (!exposed(a, b) || Math.max(above(a), above(b)) <= ELEVATED_MIN_HEIGHT) return;
    structureB.wall(a, b, a.z - t, b.z - t, COLORS.deckSide, outward);
  });
}

/** 路段人行道在路口一端的端边（人行道起点）：外缘点到车行道边缘点。 */
interface SidewalkPort {
  readonly outer: Vec3;
  readonly inner: Vec3;
  /** 离开节点方向的单位切向。 */
  readonly direction: Vec2;
}

/** 每条臂两侧有人行道的端口边。 */
function sidewalkPorts(arms: readonly JunctionArm[]): SidewalkPort[] {
  const out: SidewalkPort[] = [];
  for (const arm of arms) {
    for (const [outer, inner] of [
      [arm.sidewalkStartLeft.outer, arm.sidewalkStartLeft.inner],
      [arm.sidewalkStartRight.outer, arm.sidewalkStartRight.inner],
    ] as const) {
      if (Math.hypot(outer.x - inner.x, outer.y - inner.y) > PORT_TOLERANCE) out.push({ outer, inner, direction: arm.direction });
    }
  }
  return out;
}

/** 端口点和转角顶点由同一套计算得出，逐位相同；容差只防浮点误差。 */
const PORT_TOLERANCE = 1e-6;

function samePoint(a: Vec3, b: Vec3): boolean {
  return Math.abs(a.x - b.x) <= PORT_TOLERANCE && Math.abs(a.y - b.y) <= PORT_TOLERANCE;
}

function isPortEdge(p: SidewalkPort, a: Vec3, b: Vec3): boolean {
  return (samePoint(a, p.outer) && samePoint(b, p.inner)) || (samePoint(a, p.inner) && samePoint(b, p.outer));
}

function addPolygonDeck(poly: readonly Vec3[]): void {
  const t = DECK_THICKNESS;
  polygonWalls(poly, (a, b, outward) => structureB.wall(a, b, a.z - t, b.z - t, COLORS.deckSide, outward));
  for (const [a, b, c] of triangulate(poly)) structureB.triDown(down(a, t), down(b, t), down(c, t), COLORS.deckBottom);
}

/** 高出路面的多边形（逆时针）：顶面和四周立面；skipBase 为真时第 0 条边（与路段相接）不画立面。 */
function raisedPolygon(ring: readonly Vec3[], look: ElementLook, out: MeshBuilder, skipBase: boolean): void {
  const h = look.height;
  const baseWidth = ring.length >= 2 ? Math.hypot(ring[1]!.x - ring[0]!.x, ring[1]!.y - ring[0]!.y) : 0;
  if (look.curbTop && ring.length >= 3 && baseWidth >= MIN_CURB_TOP_WIDTH) {
    // 端头、进出口分隔块沿周边画立缘石顶面；与路段相接的底边不画，由相关条带的石边接上（#292）
    const banded = (i: number): boolean => !skipBase || i !== 0;
    const inner = insetRing(ring, CURB_TOP_WIDTH, banded);
    fillPolygon(inner, h, look.color, out, look.detail);
    for (let i = 0; i < ring.length; i++) {
      if (!banded(i)) continue;
      const a = ring[i]!;
      const b = ring[(i + 1) % ring.length]!;
      const ai = inner[i]!;
      const bi = inner[(i + 1) % ring.length]!;
      out.quadUp(lift(a, h), lift(b, h), lift(bi, h), lift(ai, h), COLORS.curb);
    }
  } else {
    fillPolygon(ring, h, look.color, out, look.detail);
  }
  polygonWalls(ring, (a, b, outward) => {
    if (skipBase && a === ring[0] && b === ring[1]) return;
    out.wall(lift(a, h), lift(b, h), a.z, b.z, COLORS.curb, outward);
  });
}

/**
 * 多边形顶点沿相邻两边的内法向斜接后内缩 width 米。banded(i) 为假的边不画石边，它两端的顶点只按另一条边的法向内缩。
 * 底边（边 0）不画时，底边两个顶点沿底边向中间收：与相邻条带两侧的石边严丝合缝，不会因为端头侧边和条带方向
 * 差一点而留出细缝。尖角处斜接会飞出很远，超过约 3 倍宽度时退回按一条边的法向收。
 */
function insetRing(ring: readonly Vec3[], width: number, banded: (i: number) => boolean): Vec3[] {
  const n = ring.length;
  const ccw = signedArea(ring) >= 0;
  const inward: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const a = ring[i]!;
    const b = ring[(i + 1) % n]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy) || 1;
    inward.push(ccw ? { x: -dy / len, y: dx / len } : { x: dy / len, y: -dx / len });
  }
  const at = (k: number, v: Vec2): Vec3 => ({ x: ring[k]!.x + v.x * width, y: ring[k]!.y + v.y * width, z: ring[k]!.z });
  // 底边两个顶点的内缩方向是底边方向（条带的横断面方向），和条带石边的内侧边端点重合
  let baseDir: Vec2 | null = null;
  if (!banded(0)) {
    const dx = ring[1]!.x - ring[0]!.x;
    const dy = ring[1]!.y - ring[0]!.y;
    const len = Math.hypot(dx, dy);
    if (len > 1e-9) baseDir = { x: dx / len, y: dy / len };
  }
  return ring.map((p, k) => {
    if (baseDir && k === 0) return at(0, baseDir);
    if (baseDir && k === 1) return at(1, { x: -baseDir.x, y: -baseDir.y });
    const e1 = (k + n - 1) % n;
    const e2 = k;
    const b1 = banded(e1);
    const b2 = banded(e2);
    if (!b1) return b2 ? at(k, inward[e2]!) : p;
    if (!b2) return at(k, inward[e1]!);
    const n1 = inward[e1]!;
    const n2 = inward[e2]!;
    const denom = 1 + n1.x * n2.x + n1.y * n2.y;
    if (denom < 0.2) return at(k, n1);
    const scale = width / denom;
    return { x: p.x + (n1.x + n2.x) * scale, y: p.y + (n1.y + n2.y) * scale, z: p.z };
  });
}

function fillPolygon(poly: readonly Vec3[], h: number, color: readonly [number, number, number], out: MeshBuilder, detail: number): void {
  // 先统一成逆时针：三角形的朝向由 triUp 按法向改，但带路面坐标的三角形改了朝向要和坐标一起交换，
  // 顺时针的多边形会切出两个顶点次序相反的三角形，路面坐标就乱在同一个多边形里
  const ccw = signedArea(poly) >= 0 ? poly : [...poly].reverse();
  for (const [a, b, c] of triangulate(ccw)) out.triUp(lift(a, h), lift(b, h), lift(c, h), color, detail);
}

/** 依次回调多边形的每条边和它的外法向（水平）。 */
function polygonWalls(poly: readonly Vec3[], fn: (a: Vec3, b: Vec3, outward: Vec2) => void): void {
  const ccw = signedArea(poly) >= 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    if (dx * dx + dy * dy < 1e-10) continue;
    fn(a, b, ccw ? { x: dy, y: -dx } : { x: -dy, y: dx });
  }
}

function signedArea(poly: readonly Vec3[]): number {
  let s = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i]!;
    const b = poly[(i + 1) % poly.length]!;
    s += a.x * b.y - b.x * a.y;
  }
  return s / 2;
}

/** 在 core 的 xy 平面上三角化（Vector2 只是二维容器，不涉及坐标换算）。 */
function triangulate(poly: readonly Vec3[]): [Vec3, Vec3, Vec3][] {
  let pts = poly;
  const f = pts[0]!;
  const l = pts[pts.length - 1]!;
  if (pts.length > 3 && f.x === l.x && f.y === l.y) pts = pts.slice(0, -1);
  const contour = pts.map((p) => new Vector2(p.x, p.y));
  const faces = ShapeUtils.triangulateShape(contour, []);
  return faces.map((t) => [pts[t[0]!]!, pts[t[1]!]!, pts[t[2]!]!]);
}

// ---------- 采样点合并 ----------

/**
 * 几条平行折线（点数相同）共同保留的采样点下标：去掉所有折线上都与弦的距离 ≤ tol 的中间点。
 * 首尾两点总是保留（端点处有斜接）。
 *
 * 从当前锚点向后延长弦，弦每延长一点，原做法要重查锚点到弦端之间的所有点，长直路段上是平方级。
 * 这里每条折线记一个参照弦方向 u0，以及已查过的点对它的距离上界 M 和到锚点的最远距离 R：
 * 弦端从 b 换到 b' 时，点到弦的距离最多增加 |q − a|·|u − u'|（q 是点在旧弦上的最近点，|q − a| ≤ 点到锚点的距离），
 * 前提是 |q − a| 不超过新弦长。上界 M + R·|u0 − u'| 留出余量后仍不超过 tol 时，旧点不必重查，结果与逐点重查相同；
 * 否则逐点重查，并以新弦为参照重新记。
 */
export function simplifyIndices(lines: readonly (readonly Vec3[])[], tol: number): number[] {
  const n = lines[0]!.length;
  if (n <= 2) return n === 2 ? [0, 1] : n === 1 ? [0] : [];
  // 上界与 tol 比较时留的余量，远大于米级坐标的浮点舍入误差，使跳过的点逐点重查也必然通过
  const safeTol = tol - 1e-7;
  const refs = lines.map(() => ({ ux: 0, uy: 0, uz: 0, maxDist: 0, maxReach: 0, valid: false }));
  const keep = [0];
  let anchor = 0;
  let j = 2;
  while (j < n) {
    let ok = true;
    for (let li = 0; li < lines.length && ok; li++) {
      const line = lines[li]!;
      const ref = refs[li]!;
      const a = line[anchor]!;
      const b = line[j]!;
      const p = line[j - 1]!;
      const newDist = distToSegment(p, a, b);
      if (newDist > tol) {
        ok = false;
        break;
      }
      const bx = b.x - a.x;
      const by = b.y - a.y;
      const bz = b.z - a.z;
      const len = Math.hypot(bx, by, bz);
      const reach = Math.hypot(p.x - a.x, p.y - a.y, p.z - a.z);
      if (len === 0) {
        // 弦退化成一点，没有方向可作参照：逐点重查，下一次再重新记参照
        for (let k = anchor + 1; k < j - 1 && ok; k++) if (distToSegment(line[k]!, a, b) > tol) ok = false;
        ref.valid = false;
        continue;
      }
      const ux = bx / len;
      const uy = by / len;
      const uz = bz / len;
      const turn = Math.hypot(ux - ref.ux, uy - ref.uy, uz - ref.uz);
      const skip = j - 1 === anchor + 1 || (ref.valid && ref.maxReach <= len && ref.maxDist + ref.maxReach * turn <= safeTol);
      if (skip) {
        if (j - 1 === anchor + 1) {
          ref.ux = ux;
          ref.uy = uy;
          ref.uz = uz;
          ref.maxDist = newDist;
          ref.maxReach = reach;
          ref.valid = true;
        } else {
          ref.maxDist = Math.max(ref.maxDist, newDist + reach * turn);
          ref.maxReach = Math.max(ref.maxReach, reach);
        }
        continue;
      }
      let maxDist = newDist;
      let maxReach = reach;
      for (let k = anchor + 1; k < j - 1; k++) {
        const q = line[k]!;
        const d = distToSegment(q, a, b);
        if (d > tol) {
          ok = false;
          break;
        }
        maxDist = Math.max(maxDist, d);
        maxReach = Math.max(maxReach, Math.hypot(q.x - a.x, q.y - a.y, q.z - a.z));
      }
      ref.ux = ux;
      ref.uy = uy;
      ref.uz = uz;
      ref.maxDist = maxDist;
      ref.maxReach = maxReach;
      ref.valid = true;
    }
    if (ok) {
      j++;
    } else {
      anchor = j - 1;
      keep.push(anchor);
      j = anchor + 2;
      for (const ref of refs) ref.valid = false;
    }
  }
  keep.push(n - 1);
  return keep;
}

function distToSegment(p: Vec3, a: Vec3, b: Vec3): number {
  const abx = b.x - a.x;
  const aby = b.y - a.y;
  const abz = b.z - a.z;
  const l2 = abx * abx + aby * aby + abz * abz;
  let t = l2 > 0 ? ((p.x - a.x) * abx + (p.y - a.y) * aby + (p.z - a.z) * abz) / l2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - a.x - abx * t, p.y - a.y - aby * t, p.z - a.z - abz * t);
}
