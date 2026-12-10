import { pointInPolygon, signedArea } from '../math/polygon';
import type { Vec2, Vec3 } from '../math/types';
import { parseCombinedSectionId, partOffsets } from '../network/combinedSection';
import { type LaneInfo, elementSpans, isMotorUse, laneInfos, totalWidth } from '../network/crossSections';
import { SIDE_CHANNEL_WIDTH, sideChannelLength } from '../network/rampConstants';
import type { CrossSection, CrossSectionElement, SegmentId, SideOpening } from '../network/types';
import type { JunctionGeometry } from './types';

// 主辅路进出口（docs/modules/junction-settings.md"主辅路进出口"）：组合路段中间的 2 条臂节点，车辆从一幅横移到相邻一幅。
// 开口长度按连接边定：横移距离 × SIDE_OPENING_SLOPE。两幅之间高出路面的分隔带在开口里换成路面，开口是顺着连接边方向的
// 平行四边形，分隔带两端的端面按同一斜率斜切，锐角倒小圆角（决策记录"分隔带端头一律半圆"的例外）；带变速车道的平行式进出口
// 改为平头分隔带接两块三角地带（parallelGores），不再斜切。

/** 连接边横移 1 m 需要的纵向长度（米）：横移斜率 1/6（GB 51038-2015 条文说明，主辅道分合流处渐变率 1/6～1/14 取最陡）。 */
export const SIDE_OPENING_SLOPE = 6;

/** 开口最短长度（米）：CJJ 37-2012（2016 年版）第 6.2.8 条分隔带开口长度的下限。 */
export const SIDE_OPENING_MIN_LENGTH = 20;

/** 斜切端头锐角处圆角的半径上限（米）；分隔带窄时取宽度的 1/4。 */
const NOSE_RADIUS = 0.25;

/** 圆角每段最大圆心角（弧度）。 */
const NOSE_ARC_STEP = (10 * Math.PI) / 180;

/** 带变速车道或新增车道的开口长度（米）：两条车道中线的横向距离 × SIDE_OPENING_SLOPE，至少 SIDE_OPENING_MIN_LENGTH。 */
export function sideOpeningLaneLength(fromOffset: number, toOffset: number): number {
  return Math.max(SIDE_OPENING_MIN_LENGTH, SIDE_OPENING_SLOPE * Math.abs(toOffset - fromOffset));
}

/** 开口两侧的车道：驶出幅最靠这条分隔带的机动车道、驶入幅最靠这条分隔带的同向机动车道；横向位置在臂路段自身坐标系里。 */
export interface SideOpeningLanes {
  readonly from: LaneInfo;
  readonly to: LaneInfo;
  /** 开口长度（米）：带变速车道、新增车道时按它们中线重算（nodeType.ts）；两条都没有时是加长开口的长度（sideChannelLength）。 */
  readonly length: number;
  /** 驶出车道、驶入车道之间的净距（车道边到车道边，含路缘带，米）：加长开口按它算。 */
  readonly gap: number;
  /** 两车道之间绿化带、护栏等实体分隔带的总宽（米）：按它分档（变速车道、新增车道至少要 SIDE_LANES_MIN_MEDIAN）。 */
  readonly medianWidth: number;
  /** 实体分隔带在组合横断面里的元素序号（宽度最大的一条）。 */
  readonly medianAt: number;
}

/**
 * 组合横断面 cs 上从第 from 幅驶向第 to 幅的车道和开口长度；幅序超出组合横断面（改了横断面）、某一幅没有机动车道、驶入幅没有同向车道时为 null。
 * 车道属于哪一幅按车道中线落在哪一幅的红线范围里判断。
 */
export function sideOpeningLanes(lookup: (id: string) => CrossSection | undefined, cs: CrossSection, opening: SideOpening): SideOpeningLanes | null {
  const parsed = parseCombinedSectionId(cs.id);
  if (!parsed) return null;
  const n = parsed.parts.length;
  const { from, to } = opening;
  if (from >= n || to >= n) return null;
  const sections = parsed.parts.map((p) => lookup(p.crossSectionId));
  if (sections.some((s) => !s)) return null;
  const centers = partOffsets(lookup, parsed.parts, parsed.gaps);
  const within = (part: number) => {
    const half = totalWidth(sections[part]!) / 2;
    const c = centers[part]!;
    return laneInfos(cs).filter((l) => isMotorUse(l.use) && l.offset > c - half && l.offset < c + half);
  };
  // 分隔带在驶出幅的右侧（to > from）时，驶出幅取最右一条、驶入幅取最左一条同向车道；反之相反
  const right = to > from;
  const pick = (lanes: LaneInfo[], max: boolean) => (lanes.length === 0 ? null : lanes.reduce((a, b) => ((max ? b.offset > a.offset : b.offset < a.offset) ? b : a)));
  const out = pick(within(from), right);
  if (!out) return null;
  const into = pick(
    within(to).filter((l) => l.direction === out.direction),
    !right,
  );
  if (!into) return null;
  const gap = Math.abs(into.offset - out.offset) - (out.width + into.width) / 2;
  const lo = Math.min(out.offset, into.offset);
  const hi = Math.max(out.offset, into.offset);
  const medians = elementSpans(cs).filter((sp) => sp.element.kind === 'median' && sp.element.style !== 'paint' && sp.left > lo && sp.right < hi);
  if (medians.length === 0) return null;
  const medianWidth = medians.reduce((sum, sp) => sum + (sp.right - sp.left), 0);
  const widest = medians.reduce((a, b) => (b.right - b.left > a.right - a.left ? b : a));
  return { from: out, to: into, length: sideChannelLength(gap), gap, medianWidth, medianAt: widest.elementIndex };
}

/** 开口在弯道条带坐标系里的描述（bend.ts）：横向向右为正，纵向从 arms[0] 的端口量起。 */
export interface BendSide {
  /** 驶出车道、驶入车道中线的横向位置。 */
  readonly fromY: number;
  readonly toY: number;
  /** 车辆从 arms[0] 驶向 arms[1]。 */
  readonly forward: boolean;
  /** 驶出、驶入车道在弯道元素里的序号（按行驶方向从左到右）；用车道横向位置能找到时为 undefined。 */
  readonly fromElement?: number;
  readonly toElement?: number;
  /** 主路一侧有变速车道时：变速车道在驶出一侧（出口）还是驶入一侧（入口）；没有时为 undefined。 */
  readonly auxAtFrom?: boolean;
  /** 两侧都没有附加车道的加长开口：出口还是入口；有附加车道时为 undefined。 */
  readonly channel?: 'exit' | 'entry';
}

/** 开口上游端口、下游端口处的元素边界横向位置；带变速车道时两端不同（变速车道在一端满宽、另一端宽度为零）。 */
export interface SideOpeningEnds {
  readonly up: readonly number[];
  readonly down: readonly number[];
}

/** 开口里一块斜切后剩下的分隔带：elementIndex 是弯道元素序号，polygon 逆时针、点 0、点 1 是端口处与路段条带相接的底边。 */
export interface SideStripPiece {
  readonly strip: number;
  readonly element: CrossSectionElement;
  readonly polygon: readonly Vec3[];
}

/** 一处开口在弯道里的形状：哪些元素换成路面、留下的斜切块、各横向位置的开口纵向范围。 */
export interface SideOpeningShape {
  /** 换成路面的元素序号（高出路面的分隔带）。 */
  readonly opened: readonly number[];
  readonly pieces: readonly SideStripPiece[];
  /** 横向位置 y 处开口的纵向范围 [x0, x1]（从 arms[0] 的端口量起，已截到 [0, 长度]）。 */
  readonly rangeAt: (y: number) => readonly [number, number];
  /** 换成路面的分隔带最靠驶出车道、最靠驶入车道的边缘的横向位置：路面上看得见的缺口在这两处，两侧车道边界的标线按它们取纵向范围。 */
  readonly nearY: number;
  readonly farY: number;
  /**
   * 带变速车道时，主路最外侧车道与变速车道之间的三角地带在行驶方向上的范围（离上游端口的距离，米）：
   * 从变速车道满宽的一端（尖端）到分隔带端头（宽端）。没有变速车道时为 null。
   */
  readonly gore: { readonly from: number; readonly to: number } | null;
  /**
   * 带变速车道时开口两头的两块三角地带（平头分隔带端面接三角地带底边）：主路一侧一块，辅路一侧一块（没有新增车道时只有主路一侧）。
   * 没有变速车道时为空，开口两头沿用斜切的分隔带块（pieces）。
   */
  readonly gores: readonly SideGore[];
  /** 加长开口（两侧都没有附加车道）的通道；有附加车道时为 null。 */
  readonly channel: SideChannel | null;
}

/**
 * 加长开口里的斜向通道：宽 SIDE_CHANNEL_WIDTH、斜率 1:SIDE_CHANNEL_SLOPE，从主路一侧车道边横移到辅路一侧车道边。
 * u 是离主路一侧车道边向辅路的距离，0 到 gap；yAt(u) 是弯道坐标系的横向位置。
 * 出口：通道辅路一侧的斜边在 t = 0 离主路一侧车道边 0、到 t = lg 到达辅路一侧车道边；主路一侧的斜边晚 tail 到达。入口时间上镜像。
 * 两块三角地带的尖端在 t = lg（上游一块）和 t = tail（下游一块）。
 */
export interface SideChannel {
  readonly exit: boolean;
  readonly gap: number;
  /** 上游三角地带的长度（米）：gap × 斜率比。 */
  readonly lg: number;
  /** 通道主路一侧斜边与辅路一侧斜边到达同一条车道边的纵向间隔（米）：通道宽 × 斜率比。 */
  readonly tail: number;
  readonly yAt: (u: number) => number;
}

/**
 * 三角地带：沿行驶方向的位置 t（离上游端口）和横向位置 y（弯道坐标系，向右为正）。
 * 一条直边在 y = edgeY 上从 tipT 到 wideT；宽端在 t = wideT，从 edgeY 到 farY；斜边连接尖端 (tipT, edgeY) 与 (wideT, farY)。
 */
export interface SideGore {
  readonly tipT: number;
  readonly wideT: number;
  readonly edgeY: number;
  readonly farY: number;
}

/**
 * 弯道里的开口形状。offsets 是元素边界的横向位置，length 是两个端口之间的距离，toPoint(x, y) 给出路面点。
 * 驶出车道中线到驶入车道中线的连线是连接边的走向；开口是这条连线前后各 H 的带，H 取到端口为止：
 * 最靠驶出车道的分隔带边缘在上游端口处开始斜切，最靠驶入车道的分隔带边缘在下游端口处斜切完。
 * 两臂的附加车道位置不同（一端满宽、另一端是补出来的窄车道），哪些分隔带换成路面按驶出、驶入车道之间的元素定，
 * 两条长边离车道中线的距离取两端端口的较大、较小值。
 */
export function sideOpeningShape(
  elements: readonly CrossSectionElement[],
  offsets: readonly number[],
  side: BendSide,
  length: number,
  toPoint: (x: number, y: number) => Vec3,
  ends?: SideOpeningEnds,
): SideOpeningShape | null {
  const up = ends?.up ?? offsets;
  const down = ends?.down ?? offsets;
  const lat = Math.abs(side.toY - side.fromY);
  if (!(lat > 1e-6) || !(length > 1e-6)) return null;
  const sgn = side.toY > side.fromY ? 1 : -1;
  const d = (y: number) => (y - side.fromY) * sgn;
  // 车道元素序号：带附加车道时由 bend.ts 给出，否则按车道中线找
  const laneAt = (y: number) => elements.findIndex((e, k) => e.kind === 'lane' && offsets[k]! < y && offsets[k + 1]! > y);
  const kf = side.fromElement ?? laneAt(side.fromY);
  const kt = side.toElement ?? laneAt(side.toY);
  if (kf < 0 || kt < 0) return null;
  const lo = Math.min(kf, kt);
  const hi = Math.max(kf, kt);
  const opened = elements.flatMap((e, k) => (e.kind === 'median' && e.style !== 'paint' && k > lo && k < hi ? [k] : []));
  if (opened.length === 0) return null;
  const k = length / lat;
  const spansAt = (o: readonly number[]) =>
    opened.map((e) => {
      const a = d(o[e]!);
      const b = d(o[e + 1]!);
      return [Math.min(a, b), Math.max(a, b)] as const;
    });
  const spansUp = spansAt(up);
  const spansDown = spansAt(down);
  // 上游端口处最靠驶出车道的分隔带边缘、下游端口处最靠驶入车道的边缘：两条长边离车道中线的距离
  const near = Math.max(...spansUp.map((s) => s[0]), ...spansDown.map((s) => s[0]));
  const far = Math.min(...spansUp.map((s) => s[1]), ...spansDown.map((s) => s[1]));
  const H = k * Math.min(Math.max(0, near), Math.max(0, lat - far));
  // 沿车辆行驶方向的纵向位置 t 换成从 arms[0] 量起的 x
  const toX = (t: number) => (side.forward ? t : length - t);
  const point = (t: number, dd: number) => toPoint(toX(t), side.fromY + sgn * dd);
  const channel = side.channel !== undefined ? sideChannel(side, length, sgn, kf, kt, offsets) : null;
  const pieces: SideStripPiece[] = [];
  // 分隔带两条长边在 (t, d) 平面里是上游端口到下游端口的直线；端面（斜率 k）与它们的交点按这两条直线求，没有变速车道时就是水平线
  const cross = (e0: number, e1: number, sign: 1 | -1) => {
    const t = Math.max(0, Math.min(length, (k * e0 - sign * H) / (1 - (k * (e1 - e0)) / length)));
    return [t, e0 + ((e1 - e0) * t) / length] as [number, number];
  };
  // 三角地带：变速车道满宽的一端是尖端，另一端的分隔带端头是宽端
  let beforeNose = Number.NEGATIVE_INFINITY;
  let afterNose = Number.POSITIVE_INFINITY;
  const parallel = side.auxAtFrom !== undefined && ends !== undefined;
  if (!parallel && !channel) opened.forEach((e, i) => {
    const [a0, b0] = spansUp[i]!;
    const [a1, b1] = spansDown[i]!;
    const [a, b] = spansUp[i]!;
    const r = Math.min(NOSE_RADIUS, (b - a) / 4);
    // 上游一块：端口 → 斜切端面；下游一块：斜切端面 → 端口。(t, d) 平面里按行驶方向列点，锐角在端面与分隔带边的交点
    const upNose: [[number, number], [number, number]] = [cross(b0, b1, 1), cross(a0, a1, 1)];
    const downNose: [[number, number], [number, number]] = [cross(a0, a1, -1), cross(b0, b1, -1)];
    beforeNose = Math.max(beforeNose, upNose[0][0], upNose[1][0]);
    afterNose = Math.min(afterNose, downNose[0][0], downNose[1][0]);
    const before: [number, number][] = [[0, a0], [0, b0], ...upNose];
    const after: [number, number][] = [[length, b1], [length, a1], ...downNose];
    for (const ring of [before, after]) {
      const pts = roundAcute(dedupe(ring), r);
      if (pts.length < 3) continue;
      const world = pts.map(([t, dd]) => point(t, dd));
      const flat = world.map((p): Vec2 => ({ x: p.x, y: p.y }));
      const polygon = signedArea(flat) >= 0 ? world : [world[1]!, world[0]!, ...world.slice(2).reverse()];
      pieces.push({ strip: e, element: elements[e]!, polygon });
    }
  });
  const rangeAt = (y: number): readonly [number, number] => {
    const c = k * d(y);
    const t0 = Math.max(0, c - H);
    const t1 = Math.min(length, c + H);
    const x0 = toX(t0);
    const x1 = toX(t1);
    return [Math.min(x0, x1), Math.max(x0, x1)];
  };
  // 变速车道在驶出侧（出口）时满宽在行驶方向上游端，三角地带从上游端口到分隔带端头；在驶入侧（入口）时反过来
  const gores = parallel ? parallelGores(side, length, kf, kt, sgn, ends!) : channel ? channelGores(channel, length) : [];
  const gore =
    parallel
      ? { from: 0, to: length }
      : channel
        ? null
      : side.auxAtFrom === true
      ? { from: 0, to: afterNose }
      : side.auxAtFrom === false
        ? { from: beforeNose, to: length }
        : null;
  return { opened, pieces, rangeAt, nearY: side.fromY + sgn * near, farY: side.fromY + sgn * far, gore, gores, channel };
}

/**
 * 平行式进出口（带变速车道）的两块三角地带（CJJ 129-2009 图 7.1.3、GB 5768.3-2025 图 94、决策记录"主辅路进出口按规范重画"）。
 * 以主路在低位的方向量横向距离 e：主路一侧三角地带直边在变速车道的主路侧边界上，宽端接变速车道一端的对侧端口的分隔带端面，尖端在变速车道端口；
 * 辅路一侧三角地带直边在新增车道的远侧边界上，宽端接变速车道端口的分隔带端面，尖端在新增车道端口。
 * 出口的变速车道在上游、入口的在下游。
 */
function parallelGores(
  side: BendSide,
  length: number,
  kf: number,
  kt: number,
  sgn: 1 | -1,
  ends: SideOpeningEnds,
): SideGore[] {
  const exit = side.auxAtFrom === true;
  // e 向主路为负：出口的主路在驶出车道一侧（e 与 d 同向），入口反过来
  const flip = exit ? 1 : -1;
  const e = (y: number) => sgn * flip * (y - side.fromY);
  const yOf = (v: number) => side.fromY + sgn * flip * v;
  const speed = exit ? kf : kt;
  const other = exit ? kt : kf;
  const speedPort = exit ? ends.up : ends.down;
  const otherPort = exit ? ends.down : ends.up;
  const range = (o: readonly number[], k: number) => [Math.min(e(o[k]!), e(o[k + 1]!)), Math.max(e(o[k]!), e(o[k + 1]!))] as const;
  const mainEdge = range(speedPort, speed)[0];
  // 变速车道与另一条车道之间的分隔带在两个端口处的范围（e 坐标）
  const medianAt = (o: readonly number[]) => [range(o, speed)[1], range(o, other)[0]] as const;
  const speedMedian = medianAt(speedPort);
  const otherMedian = medianAt(otherPort);
  const tSpeed = exit ? 0 : length;
  const tOther = exit ? length : 0;
  const gores: SideGore[] = [
    // 主路一侧：尖端在变速车道端口，宽端在另一端口，宽到那里的分隔带远侧边
    { tipT: tSpeed, wideT: tOther, edgeY: yOf(mainEdge), farY: yOf(otherMedian[1]) },
  ];
  const sideLane = (exit ? side.toElement : side.fromElement) !== undefined;
  if (sideLane) {
    const farEdge = range(otherPort, other)[1];
    gores.push({ tipT: tOther, wideT: tSpeed, edgeY: yOf(farEdge), farY: yOf(speedMedian[0]) });
  }
  return gores;
}

function sideChannel(side: BendSide, length: number, sgn: 1 | -1, kf: number, kt: number, offsets: readonly number[]): SideChannel {
  const exit = side.channel === 'exit';
  // 驶出车道、驶入车道靠分隔带一侧的车道边（d 是离驶出车道中线向驶入车道的距离）
  const d = (y: number) => (y - side.fromY) * sgn;
  const edgeOf = (k: number, facing: 'left' | 'right') => offsets[facing === 'left' ? k : k + 1]!;
  const dFrom = d(edgeOf(kf, sgn > 0 ? 'right' : 'left'));
  const dTo = d(edgeOf(kt, sgn > 0 ? 'left' : 'right'));
  const gap = dTo - dFrom;
  const total = gap + SIDE_CHANNEL_WIDTH;
  return {
    exit,
    gap,
    lg: (length * gap) / total,
    tail: (length * SIDE_CHANNEL_WIDTH) / total,
    yAt: (u) => side.fromY + sgn * (exit ? dFrom + u : dTo - u),
  };
}

/**
 * 加长开口两头的两块导流线三角（决策记录"主辅路进出口按规范重画"的"分隔带窄时"）：宽端都在端口处接分隔带端面。
 * 出口：上游一块直边在辅路一侧车道边、尖端在 t = lg；下游一块直边在主路一侧车道边、尖端在 t = tail；两条斜边平行，夹出通道。入口时间上镜像，直边对调。
 */
function channelGores(c: SideChannel, length: number): SideGore[] {
  const main = c.yAt(0);
  const sideRoad = c.yAt(c.gap);
  return c.exit
    ? [
        { tipT: c.lg, wideT: 0, edgeY: sideRoad, farY: main },
        { tipT: c.tail, wideT: length, edgeY: main, farY: sideRoad },
      ]
    : [
        { tipT: c.lg, wideT: 0, edgeY: main, farY: sideRoad },
        { tipT: c.tail, wideT: length, edgeY: sideRoad, farY: main },
      ];
}

/**
 * 点选进出口节点范围里的点 p：落在开口（sideArea）外时是主路或辅路，返回端口离 p 较近的那条臂的路段；落在开口里或不是进出口时返回 null。
 */
export function sideOpeningArmAt(j: JunctionGeometry, p: Vec2): SegmentId | null {
  const area = j.bend?.sideArea;
  if (!area || pointInPolygon(p, area)) return null;
  const dist = (k: number) => Math.hypot(j.arms[k]!.portCenter.x - p.x, j.arms[k]!.portCenter.y - p.y);
  return j.arms[dist(0) <= dist(1) ? 0 : 1]!.segmentId;
}

/** 去掉与前一点重合的点（端面正好落在端口上时四边形退化成三角形）；点 0 保留。 */
function dedupe(ring: [number, number][]): [number, number][] {
  const same = (p: [number, number], q: [number, number]) => Math.hypot(p[0] - q[0], p[1] - q[1]) <= 1e-6;
  const out: [number, number][] = [];
  for (const p of ring) if (out.length === 0 || !same(p, out[out.length - 1]!)) out.push(p);
  while (out.length > 1 && same(out[out.length - 1]!, out[0]!)) out.pop();
  return out;
}

/** 把多边形里小于 45° 的尖角（斜切端面与分隔带边的交点）换成半径 r 的圆弧（与两条边相切）；r 为 0 时原样返回。 */
function roundAcute(ring: [number, number][], r: number): [number, number][] {
  if (!(r > 0)) return ring;
  const n = ring.length;
  const out: [number, number][] = [];
  for (let i = 0; i < n; i++) {
    const p = ring[i]!;
    const prev = ring[(i + n - 1) % n]!;
    const next = ring[(i + 1) % n]!;
    const u = unit([prev[0] - p[0], prev[1] - p[1]]);
    const w = unit([next[0] - p[0], next[1] - p[1]]);
    const cos = u[0] * w[0] + u[1] * w[1];
    const theta = Math.acos(Math.max(-1, Math.min(1, cos)));
    const back = r / Math.tan(theta / 2);
    const lu = Math.hypot(prev[0] - p[0], prev[1] - p[1]);
    const lw = Math.hypot(next[0] - p[0], next[1] - p[1]);
    if (theta >= Math.PI / 4 || back >= Math.min(lu, lw)) {
      out.push(p);
      continue;
    }
    const bis = unit([u[0] + w[0], u[1] + w[1]]);
    const dist = r / Math.sin(theta / 2);
    const c: [number, number] = [p[0] + bis[0] * dist, p[1] + bis[1] * dist];
    const a0 = Math.atan2(p[1] + u[1] * back - c[1], p[0] + u[0] * back - c[0]);
    const a1 = Math.atan2(p[1] + w[1] * back - c[1], p[0] + w[0] * back - c[0]);
    let sweep = a1 - a0;
    while (sweep > Math.PI) sweep -= 2 * Math.PI;
    while (sweep < -Math.PI) sweep += 2 * Math.PI;
    const m = Math.max(1, Math.ceil(Math.abs(sweep) / NOSE_ARC_STEP));
    for (let j = 0; j <= m; j++) {
      const a = a0 + (sweep * j) / m;
      out.push([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a)]);
    }
  }
  return out;
}

function unit(v: [number, number]): [number, number] {
  const l = Math.hypot(v[0], v[1]);
  return [v[0] / l, v[1] / l];
}
