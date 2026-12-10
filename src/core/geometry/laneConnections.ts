import type { Vec2 } from '../math/types';
import type { CubicBezier } from '../math/bezier';
import type { CurveFrame } from '../math/curve';
import { addScaled, cross, dot, length, neg, signedAngle, sub, withZ } from '../math/vec';
import { mainPartFlags, parseCombinedSectionId, partOffsets } from '../network/combinedSection';
import { type LaneInfo, isExpresswayOrHighway, isMotorUse, laneInfos, totalWidth } from '../network/crossSections';
import { endLanes, endWidths } from '../network/segmentProfile';
import type { CrossSection, LaneLink, UturnMode } from '../network/types';
import { TURN_THRESHOLD, uturnSetting } from './constants';
import { arcHandleRatio, lateralPoint, polyline3, sampleBezier } from './frames';
import { type ArmContext, armLaneClass } from './junctionArms';
import type { TransitionRoles } from './transition';
import type { ApproachBan, JunctionKind, LaneConnection, Miter, ThroughLink, TurnType } from './types';
import { type UturnRoute, uturnRoute, uturnRouteUnchecked } from './uturn';
import { type UturnZoneShape, defaultZoneUturn } from './uturnZone';

// 车道连接：默认规则和掉头（docs/modules/junction-control.md"车道连接"）
// 和玩家编辑过的覆盖值（RoadNode.laneLinks）。

export interface LaneEnd {
  readonly lane: LaneInfo;
  /** 端口处（停止线所在的端口线上）的车道中心点。 */
  readonly point: Vec2;
}

export interface ArmLanes {
  readonly arm: ArmContext;
  /** 驶入节点的车道，按行驶方向从左到右。 */
  readonly inbound: LaneEnd[];
  /** 驶离节点的车道，按行驶方向从左到右。 */
  readonly outbound: LaneEnd[];
  /** 驶入方向（端口处）。 */
  readonly inDir: Vec2;
  /** 驶离方向（端口处）。 */
  readonly outDir: Vec2;
}

type Group = 'motor' | 'bike';

/** 主辅路臂里一条机动车道所在的一侧：主幅、辅幅。 */
type LaneSide = 'main' | 'side';

function groupOf(l: LaneInfo): Group {
  return isMotorUse(l.use) ? 'motor' : 'bike';
}

/**
 * 分合流节点各臂在 arms 里的序号。up、down 是主线上游（终点在节点上）、下游臂；
 * aux 是附加车道与匝道车道相连的主线臂（分流是上游，合流是下游），gore 是另一条主线臂（三角区在它这一侧）。
 */
export interface RampRoles {
  readonly kind: 'merge' | 'diverge';
  readonly ramp: number;
  readonly up: number;
  readonly down: number;
  readonly aux: number;
  readonly gore: number;
}

/** 匝道分岔节点各臂在 arms 里的序号：主干、偏左和偏右的分支（左分支接主干左边的车道）。 */
export interface ForkRoles {
  readonly kind: 'merge' | 'diverge';
  readonly trunk: number;
  readonly left: number;
  readonly right: number;
}

/**
 * 分幅点（合幅点）各臂在 arms 里的序号：不带偏移的主干（双向路或组合路段），带偏移的 2～4 幅，
 * 幅按在主干上的横向位置从左到右排（主干坐标系：面向主干 start → end，向右为正）。
 */
export interface SplitRoles {
  readonly trunk: number;
  readonly parts: readonly number[];
}

/** 分幅点上一幅的方向与主干相同时为 1，相反时为 −1（同向时幅的横向坐标与主干坐标系一致，反向时取相反数）。 */
export function partSign(trunk: ArmContext, part: ArmContext): 1 | -1 {
  return (trunk.end === 'end') === (part.end === 'start') ? 1 : -1;
}

/** 分幅点上一幅的路面在主干坐标系里的横向范围 [左, 右]（按这一端的元素，含端点偏移）。 */
export function partExtent(trunk: ArmContext, part: ArmContext): [number, number] {
  const s = partSign(trunk, part);
  const x0 = s * (part.shift! + part.spans[0]!.left);
  const x1 = s * (part.shift! + part.spans[part.spans.length - 1]!.right);
  return [Math.min(x0, x1), Math.max(x0, x1)];
}

/** 分幅点上一件各条车道在主干坐标系里的横向范围 [左, 右]（按这一端的车道，含端点偏移）。 */
export function partLaneSpans(trunk: ArmContext, part: ArmContext): [number, number][] {
  const s = partSign(trunk, part);
  return endLanes(part.profile, part.segment, part.end).map((l) => {
    const a = s * (part.shift! + l.left);
    const b = s * (part.shift! + l.right);
    return [Math.min(a, b), Math.max(a, b)];
  });
}

/**
 * 臂在端口处按 laneIndex 查车道的表（稀疏数组）。有进口道展宽时取端部布置（segmentProfile.ts 的 endLanes，含新车道）；
 * 否则是基本横断面的车道，与不考虑进口道展宽时逐位相同。
 */
export function armLaneTable(arm: ArmContext): readonly LaneInfo[] {
  const p = arm.profile;
  if (!p.approaches.start && !p.approaches.end) return laneInfos(arm.crossSection);
  const out: LaneInfo[] = [];
  for (const l of endLanes(p, arm.segment, arm.end)) out[l.laneIndex] = l;
  return out;
}

/** 臂上最左侧的驶入、驶出机动车道（默认掉头的起终车道，顺序同 laneConnections.ts 的 armLanes）。 */
export function leadingMotorLanes(arm: ArmContext): { from: LaneInfo; to: LaneInfo } | null {
  const lanes = armLaneTable(arm).filter((l) => isMotorUse(l.use));
  const fwd = lanes.filter((l) => l.direction === 'forward');
  const bwd = lanes.filter((l) => l.direction === 'backward');
  const from = arm.end === 'end' ? fwd[0] : bwd[bwd.length - 1];
  const to = arm.end === 'end' ? bwd[bwd.length - 1] : fwd[0];
  return from && to ? { from, to } : null;
}

/**
 * 臂在端口处的车道：有效横断面这一端的车道（segmentProfile.ts 的 endLanes：位置取端部布置，去掉在这一端宽度为 0 的车道），
 * 按元素从左到右排（进口道展宽的新车道编号排在最后，但位置在最左）。
 */
export function armLanes(arm: ArmContext, frame: CurveFrame, miter: Miter | null): ArmLanes {
  const lanes = endLanes(arm.profile, arm.segment, arm.end);
  const end = (l: LaneInfo): LaneEnd => ({ lane: l, point: lateralPoint(frame, l.offset, miter) });
  const fwd = lanes.filter((l) => l.direction === 'forward');
  const bwd = lanes.filter((l) => l.direction === 'backward');
  // 节点在路段 end 端：forward 车道驶入（行驶方向与路段方向相同，左到右 = 元素顺序）
  // 节点在路段 start 端：backward 车道驶入（行驶方向相反，左到右 = 元素倒序）
  const asc = (xs: LaneInfo[]) => xs.map(end);
  const desc = (xs: LaneInfo[]) => [...xs].reverse().map(end);
  const outDir = arm.end === 'start' ? frame.tangent : neg(frame.tangent);
  if (arm.end === 'end') {
    return { arm, inbound: asc(fwd), outbound: desc(bwd), inDir: frame.tangent, outDir };
  }
  return { arm, inbound: desc(bwd), outbound: asc(fwd), inDir: neg(frame.tangent), outDir };
}

export function classify(angle: number): TurnType {
  if (angle > TURN_THRESHOLD) return 'left';
  if (angle < -TURN_THRESHOLD) return 'right';
  return 'straight';
}

/** 从 src 臂驶入、从 dst 臂驶出的转向；同一条臂是掉头。 */
export function turnBetween(src: ArmLanes, dst: ArmLanes): TurnType {
  if (src.arm.segmentId === dst.arm.segmentId && src.arm.end === dst.arm.end) return 'uturn';
  return classify(signedAngle(src.inDir, dst.outDir));
}

/**
 * 每条进口车道（从左到右）负责哪些转向。
 * 规则见 docs/modules/junction-control.md"默认规则"；"没有右转出口"按"没有左转出口"镜像处理。
 */
export function assignTurns(n: number, hasL: boolean, hasS: boolean, hasR: boolean): Set<TurnType>[] {
  const out = Array.from({ length: n }, () => new Set<TurnType>());
  if (n === 0) return out;
  const all = (t: TurnType) => out.forEach((s) => s.add(t));
  if (n === 1) {
    if (hasL) out[0]!.add('left');
    if (hasS) out[0]!.add('straight');
    if (hasR) out[0]!.add('right');
    return out;
  }
  const first = out[0]!;
  const last = out[n - 1]!;
  if (hasS && hasL && hasR) {
    first.add('left');
    last.add('right');
    for (let i = 1; i < n - 1; i++) out[i]!.add('straight');
    if (n <= 3) last.add('straight');
    if (n === 2) first.add('straight');
  } else if (hasS && hasR) {
    // 没有左转出口：除最右侧外都直行，最右侧右转兼直行
    all('straight');
    last.add('right');
  } else if (hasS && hasL) {
    all('straight');
    first.add('left');
  } else if (hasL && hasR) {
    // 没有直行出口：左半部分左转，右半部分右转（奇数时左转多一条）
    const nl = Math.ceil(n / 2);
    for (let i = 0; i < n; i++) out[i]!.add(i < nl ? 'left' : 'right');
  } else if (hasS) {
    all('straight');
  } else if (hasL) {
    all('left');
  } else if (hasR) {
    all('right');
  }
  return out;
}

export const PATH_SPACING = 1;
export const PATH_TURN = (5 * Math.PI) / 180;

/**
 * 路口里（非掉头）连接路径的采样点。
 * 一般是一条三次贝塞尔，两端控制柄等长：弦长 × arcHandleRatio。两条切线交于前方、而两端到交点的距离差很多时（臂与斜交路
 * 相邻、停止线退后很远，进口一侧几十米、出口一侧十几米），控制柄会越过近的一端到交点的距离，路径先向转弯的反方向鼓出，
 * 压到相邻车道的连接上。这时远的一端先沿切线直行，直到控制柄正好等于近的一端到交点的距离，再接同样规则的贝塞尔：路径留在
 * 两端点与交点围成的三角形里；直行段在控制柄刚好越界时长度为 0，玩家拖动道路时路径形状连续变化。
 */
export function connectionPath(p0: Vec2, d0: Vec2, p3: Vec2, d3: Vec2): Vec2[] {
  const phi = Math.abs(signedAngle(d0, d3));
  const ratio = arcHandleRatio(phi);
  const w = sub(p3, p0);
  const c = cross(d0, d3);
  if (Math.abs(c) > 1e-6) {
    const leg0 = cross(w, d3) / c;
    const leg3 = cross(d0, w) / c;
    const leg = Math.min(leg0, leg3);
    if (leg > 0 && ratio * length(w) > leg) {
      // 远的一端沿切线移动 t，使移动后的弦长 = leg / ratio（取较小的根：从原端点出发第一次满足）
      const far = leg0 >= leg3;
      const q = far ? w : neg(w);
      const d = far ? d0 : neg(d3);
      const r = leg / ratio;
      const qd = dot(q, d);
      const t = qd - Math.sqrt(Math.max(0, qd * qd - dot(q, q) + r * r));
      const a = far ? addScaled(p0, d0, t) : p0;
      const b = far ? p3 : addScaled(p3, d3, -t);
      const pts = sampleBezier(bezierFrom(a, d0, b, d3, leg), PATH_SPACING, PATH_TURN);
      if (far) pts.unshift(p0);
      else pts.push(p3);
      return pts;
    }
  }
  return sampleBezier(bezierFrom(p0, d0, p3, d3, ratio * length(w)), PATH_SPACING, PATH_TURN);
}

function bezierFrom(p0: Vec2, d0: Vec2, p3: Vec2, d3: Vec2, h: number): CubicBezier {
  return { p0, p1: addScaled(p0, d0, h), p2: addScaled(p3, d3, -h), p3 };
}

/** 一条待生成的连接；掉头的路径在判断放不放得下时已经算好。 */
interface Pair {
  readonly src: ArmLanes;
  readonly s: LaneEnd;
  readonly dst: ArmLanes;
  readonly d: LaneEnd;
  readonly turn: TurnType;
  readonly uturn?: UturnRoute;
  /** 掉头段里的掉头：s、d 是掉头段上游端的车道端点。 */
  readonly zone?: true;
  /** 左转的额外落点（LaneConnection.alternate）。 */
  readonly alternate?: true;
}

/** 占用分隔带的变速车道：只由主辅路进出口的 side 连接接上，不参加按位置的默认连接。 */
function isPartAux(arm: ArmContext, l: LaneInfo): boolean {
  return arm.segment.auxLanes?.[l.laneIndex - arm.profile.firstAuxLane]?.part !== undefined;
}

/** 组合路段上一幅全部机动车道同向：辅路（单向路）。 */
function isOneWaySection(cs: CrossSection): boolean {
  return new Set(laneInfos(cs).filter((l) => isMotorUse(l.use)).map((l) => l.direction)).size === 1;
}

/** 主辅路臂的各幅：主幅、单向辅幅的幅序和每幅红线的横向范围。 */
interface MainSideArm {
  readonly main: readonly number[];
  readonly side: readonly number[];
  readonly ranges: readonly (readonly [number, number])[];
}

/**
 * 臂是主辅路时返回主幅、辅幅的幅序；不是组合路段、或组合路段里没有单向辅幅（主路下穿时两侧辅路合成的组合路段、
 * 两条平行双向路合的一条）时返回 null，这些臂按普通路口分配转向。
 */
export function mainSideArm(arm: ArmContext): MainSideArm | null {
  const parsed = parseCombinedSectionId(arm.crossSection.id);
  if (!parsed) return null;
  const flags = mainPartFlags(arm.lookup, arm.crossSection.id);
  const centers = partOffsets(arm.lookup, parsed.parts, parsed.gaps);
  const sections = parsed.parts.map((p) => arm.lookup(p.crossSectionId)!);
  const main: number[] = [];
  const side: number[] = [];
  flags.forEach((isMain, i) => {
    if (isMain) main.push(i);
    else if (isOneWaySection(sections[i]!)) side.push(i);
  });
  if (side.length === 0) return null;
  const ranges = centers.map((c, i) => {
    const half = totalWidth(sections[i]!) / 2;
    return [c - half, c + half] as const;
  });
  return { main, side, ranges };
}

/** 车道的横向位置落在主辅路臂的哪一幅；落在幅间分隔带（进口道展宽的新车道以外）里时为 −1。 */
export function lanePart(info: MainSideArm, lane: LaneInfo): number {
  return info.ranges.findIndex(([lo, hi]) => lane.offset >= lo - 1e-6 && lane.offset <= hi + 1e-6);
}

/** 臂上一条机动车道属于主幅还是辅幅；不属于这两类（组合路段里别的双向幅）时为 null。 */
function laneSide(info: MainSideArm | null, lane: LaneInfo): LaneSide | null {
  if (!info) return null;
  const part = lanePart(info, lane);
  if (info.main.includes(part)) return 'main';
  if (info.side.includes(part)) return 'side';
  return null;
}

/**
 * 辅路接入口节点里主辅路臂的默认连接（docs/modules/side-join.md）：从 src 侧的一条机动车道驶向 dst 侧能不能走这个转向。
 * 主幅只直行到对面主幅、掉头；横路不接主幅，右转只进辅幅、不左转；辅幅直行和右转、不左转。
 * 主幅右转经上游「出口」进辅路、横路进主路经辅路和「入口」，不在路口里连。
 */
function sideJoinAllows(src: LaneSide | null, dst: LaneSide | null, turn: TurnType): boolean {
  if (dst === 'main') return src === 'main' && turn === 'straight';
  if (dst === 'side') return src !== 'main' && (turn === 'straight' || turn === 'right');
  if (src === 'main') return turn === 'straight';
  if (src === 'side') return turn !== 'left';
  return true;
}

/** 辅路接入口：直通的两条组合臂，以及每条横路和它接的这一侧辅幅（面向组合路段 start → end）。 */
export interface SideJoinRoles {
  readonly through: readonly [number, number];
  readonly sides: readonly { readonly cross: number; readonly sidePart: number }[];
}

/** 接入口里一条默认连接的走向：保留为连接边、改成零长度直连、不生成。 */
type SideJoinUse = 'keep' | 'pass' | 'drop';

/**
 * 接入口节点上一条连接的去向（docs/modules/side-join.md 的车道连接）：两条组合臂之间、两端都不在接入口某一侧
 * 辅幅的直行改成零长度直连（主路、两侧辅路连续通过，不进路口的放行判定）；横路和对侧幅之间、两条横路之间不生成；
 * 接进来的这一侧辅幅的直行、横路右进、这一侧辅幅右出保留为连接边，横路汇入时按让行标志让辅路直行车。
 * 幅归属按节点算一次，同一个节点上的车道对不再重复解析组合横断面。
 */
function sideJoinRules(data: readonly ArmLanes[], sj: SideJoinRoles) {
  const armIndex = new Map<ArmLanes, number>();
  data.forEach((a, i) => armIndex.set(a, i));
  const infos = data.map((a) => mainSideArm(a.arm));
  const partOf = (i: number, lane: LaneInfo): number => {
    const info = infos[i];
    return info ? lanePart(info, lane) : -1;
  };
  const bothThrough = (p: Pair): boolean => sj.through.includes(armIndex.get(p.src)!) && sj.through.includes(armIndex.get(p.dst)!);
  const isSidePart = (part: number) => sj.sides.some((s) => s.sidePart === part);
  const use = (p: Pair): SideJoinUse => {
    const si = armIndex.get(p.src)!;
    const di = armIndex.get(p.dst)!;
    const srcThrough = sj.through.includes(si);
    const dstThrough = sj.through.includes(di);
    if (srcThrough && dstThrough) {
      // 掉头、跨幅的连接不合法（旧存档），不生成（docs/modules/side-join.md 的存档）
      if (p.turn !== 'straight') return 'drop';
      const sp = partOf(si, p.s.lane);
      const dp = partOf(di, p.d.lane);
      if (sp === dp && isSidePart(sp)) return 'keep';
      return !isSidePart(sp) && !isSidePart(dp) ? 'pass' : 'drop';
    }
    // 两条横路之间不生成任何连接；丁字横路上玩家设的掉头（同一臂进出）照旧保留
    if (!srcThrough && !dstThrough) return si === di && sj.sides.length === 1 ? 'keep' : 'drop';
    const end = srcThrough ? si : di;
    const cross = srcThrough ? di : si;
    const side = sj.sides.find((s) => s.cross === cross);
    return side && partOf(end, srcThrough ? p.s.lane : p.d.lane) === side.sidePart ? 'keep' : 'drop';
  };
  return { bothThrough, use };
}

/** 一条出口：驶向哪个臂、什么转向、可选的目标车道（按行驶方向从左到右）。 */
interface ExitPlan {
  readonly dst: ArmLanes;
  readonly turn: TurnType;
  readonly targets: readonly LaneEnd[];
}

/**
 * 环道路段进口的车道分工：每条车道都能沿环道继续走（左转），也都能出环（右转）。环道每段车道边只有十几米，来不及变道，
 * 所以出环不要求先并到外侧；细分到哪条车道由选连接（engine/navigator.ts）按还要绕几段环道决定，见 docs/modules/roundabout.md。
 */
function ringRoles(n: number, hasExit: boolean): Set<TurnType>[] {
  return Array.from({ length: n }, () => new Set<TurnType>(hasExit ? ['left', 'right'] : ['left']));
}

/**
 * 臂进环的第二个落点：默认规则把臂的每条驶入车道接到环道最外侧车道，这里再给同一车道接一条最内侧环道。
 * 两条落点的代价相同时（内侧、外侧都能接上路线），由选连接按还要绕几段环道选外侧还是内侧（engine/navigator.ts）。
 */
function ringInnerEntries(src: ArmLanes, pairs: readonly Pair[]): Pair[] {
  if (src.arm.segment.ring) return [];
  const out: Pair[] = [];
  for (const p of pairs) {
    if (!p.dst.arm.segment.ring || p.turn === 'uturn' || groupOf(p.s.lane) !== 'motor') continue;
    const inner = p.dst.outbound.find((l) => groupOf(l.lane) === 'motor');
    if (inner && inner !== p.d) out.push({ src, s: p.s, dst: p.dst, d: inner, turn: p.turn });
  }
  return out;
}

/** 按转向把 sources（同一侧、按行驶方向从左到右）分配到各出口的目标车道；roles 不给时按出口里有的转向分配。 */
function connectExits(src: ArmLanes, sources: readonly LaneEnd[], exits: readonly ExitPlan[], roles?: readonly Set<TurnType>[]): Pair[] {
  if (sources.length === 0) return [];
  const has = (t: TurnType) => exits.some((e) => e.turn === t && e.targets.length > 0);
  const assigned = roles ?? (src.arm.segment.ring ? ringRoles(sources.length, has('right')) : assignTurns(sources.length, has('left'), has('straight'), has('right')));
  const out: Pair[] = [];
  for (const e of exits) {
    if (e.targets.length === 0) continue;
    const idx = sources.map((_, k) => k).filter((k) => assigned[k]!.has(e.turn));
    const m = e.targets.length;
    idx.forEach((k, pos) => {
      let t: number;
      if (e.turn === 'left') {
        t = Math.min(pos, m - 1);
      } else if (e.turn === 'right') {
        t = m - 1 - Math.min(idx.length - 1 - pos, m - 1);
      } else {
        // 直行按顺序对齐；尽量保持与进口车道相同的横向位置，放不下时多出的并入最右侧
        const shift = Math.max(0, Math.min(idx[0]!, m - idx.length));
        t = Math.min(pos + shift, m - 1);
      }
      out.push({ src, s: sources[k]!, dst: e.dst, d: e.targets[t]!, turn: e.turn });
    });
  }
  return out;
}

/**
 * 接入口横路的默认连接：每条驶入机动车道都只右转，进这一侧辅幅的驶出车道（docs/modules/side-join.md）。
 * 横路不能直穿主辅路，几何上的直行、左转不生成，所以不按转向分配，全部按右转对齐落点。
 */
function sideJoinRightPairs(data: readonly ArmLanes[], through: readonly [number, number], side: { readonly cross: number; readonly sidePart: number }): Pair[] {
  const src = data[side.cross]!;
  const sources = src.inbound.filter((l) => groupOf(l.lane) === 'motor');
  // 右转进入的直通臂：横路右侧的那一条组合臂
  const target = through.map((i) => data[i]!).find((d) => turnBetween(src, d) === 'right');
  const info = target ? mainSideArm(target.arm) : null;
  if (!target || !info) return [];
  const targets = target.outbound.filter((l) => groupOf(l.lane) === 'motor' && lanePart(info, l.lane) === side.sidePart);
  if (targets.length === 0) return [];
  return connectExits(src, sources, [{ dst: target, targets, turn: 'right' }], sources.map(() => new Set<TurnType>(['right'])));
}

/**
 * 平交（完整路口）里主辅路臂的出口：dst 是主辅路臂时左转、右转各有主幅、辅幅两个落点（内侧车道、外侧车道），直行按进口的幅选主要落点
 * （docs/design/lanes.md"路口"）。主幅不右转，辅幅不左转，辅幅对面是普通路时不直行。
 */
function mainSideExits(exits: readonly ExitPlan[], from: LaneSide | null, infoOf: (dst: ArmLanes) => MainSideArm | null): ExitPlan[] {
  const plans: ExitPlan[] = [];
  for (const e of exits) {
    const di = infoOf(e.dst);
    if (from === 'main' && e.turn === 'right') continue;
    if (from === 'side' && e.turn === 'left') continue;
    if (!di) {
      if (!(from === 'side' && e.turn === 'straight')) plans.push(e);
      continue;
    }
    const lanesOf = (side: LaneSide) => e.targets.filter((l) => laneSide(di, l.lane) === side);
    const main = lanesOf('main');
    const side = lanesOf('side');
    const add = (targets: readonly LaneEnd[]) => {
      if (targets.length > 0) plans.push({ dst: e.dst, turn: e.turn, targets });
    };
    if (e.turn === 'left') {
      add(main.slice(0, 1));
      add(side.slice(0, 1));
    } else if (e.turn === 'right') {
      add(main.slice(-1));
      add(side.slice(-1));
    } else {
      add(from === 'side' ? side : main);
    }
  }
  return plans;
}

/**
 * 主辅路交叉直行：对面是主辅路臂时，主幅和横路最右一条直行车道另接对面辅幅最内侧车道，辅幅最内侧直行车道另接对面主幅最外侧车道。
 * pairs 是这一组车道（from）已有的连接，sources 是它们的进口车道。
 */
function crossStraightPairs(
  src: ArmLanes,
  from: LaneSide | null,
  sources: readonly LaneEnd[],
  pairs: readonly Pair[],
  exits: readonly ExitPlan[],
  infoOf: (dst: ArmLanes) => MainSideArm | null,
): Pair[] {
  const out: Pair[] = [];
  for (const e of exits) {
    const di = infoOf(e.dst);
    if (!di || e.turn !== 'straight') continue;
    const mine = pairs.filter((p) => p.dst === e.dst && p.turn === 'straight');
    if (mine.length === 0) continue;
    const order = (p: Pair) => sources.indexOf(p.s);
    const pick = from === 'side' ? mine.reduce((a, b) => (order(a) <= order(b) ? a : b)) : mine.reduce((a, b) => (order(a) >= order(b) ? a : b));
    const lanes = e.targets.filter((l) => laneSide(di, l.lane) === (from === 'side' ? 'main' : 'side'));
    const d = from === 'side' ? lanes[lanes.length - 1] : lanes[0];
    if (d && !mine.some((p) => p.s === pick.s && p.d === d)) out.push({ src, s: pick.s, dst: e.dst, d, turn: 'straight' });
  }
  return out;
}

/** 默认规则下从 src 臂驶入、某一组车道（机动 / 非机动）的左转、直行、右转连接。 */
function defaultPairs(data: readonly ArmLanes[], src: ArmLanes, group: Group, legacy = false): Pair[] {
  // legacy 为真时（辅路接入口、两条臂的节点：进出口开口、折角）按旧规则：主幅只直行到主幅、辅幅直行和右转
  const sources = src.inbound.filter((l) => groupOf(l.lane) === group && !isPartAux(src.arm, l.lane));
  if (sources.length === 0) return [];
  const exits: ExitPlan[] = [];
  for (const dst of data) {
    if (dst === src || dst.arm.segmentId === src.arm.segmentId) continue;
    const targets = dst.outbound.filter((l) => groupOf(l.lane) === group && !isPartAux(dst.arm, l.lane));
    if (targets.length === 0) continue;
    exits.push({ dst, targets, turn: turnBetween(src, dst) });
  }
  if (exits.length === 0) return [];
  // 机动车的默认连接按主辅路的幅分（非机动车道两旁都是非机动车道，不限制）
  const info = group === 'motor' ? mainSideArm(src.arm) : null;
  const dstInfo = new Map<ArmLanes, MainSideArm | null>();
  const infoOf = (dst: ArmLanes) => {
    let x = dstInfo.get(dst);
    if (x === undefined) dstInfo.set(dst, (x = group === 'motor' ? mainSideArm(dst.arm) : null));
    return x;
  };
  // 从这个侧别的进口车道能走的转向和能去的车道；一个出口都不剩时退回不按幅限制（不留没有去向的车道）
  const exitsFor = (from: LaneSide | null): ExitPlan[] => {
    if (group !== 'motor') return exits;
    if (!legacy) {
      const plans = mainSideExits(exits, from, infoOf);
      return plans.length > 0 ? plans : exits;
    }
    const plans: ExitPlan[] = [];
    for (const e of exits) {
      const di = infoOf(e.dst);
      const targets = e.targets.filter((l) => sideJoinAllows(from, laneSide(di, l.lane), e.turn));
      if (targets.length > 0) plans.push({ dst: e.dst, turn: e.turn, targets });
    }
    return plans.length > 0 ? plans : exits;
  };
  /** 一组车道连到各出口；平交时再加主辅交叉直行的第二落点。 */
  const connect = (from: LaneSide | null, lanes: readonly LaneEnd[], roles?: readonly Set<TurnType>[]): Pair[] => {
    const plans = exitsFor(from);
    const pairs = connectExits(src, lanes, plans, roles);
    return group === 'motor' && !legacy ? [...pairs, ...crossStraightPairs(src, from, lanes, pairs, exits, infoOf)] : pairs;
  };
  if (!info) {
    const plans = exitsFor(null);
    const a = group === 'motor' ? src.arm.profile.approaches[src.arm.end] : null;
    const k = a ? a.newLanes.length : 0;
    const has = (t: TurnType) => plans.some((e) => e.turn === t);
    if (a && has(a.widening.turn) && sources.length >= k + 1) {
      // 进口道展宽：加左转时最左几条（新车道）只走左转，加右转时最右一条只走右转；其余车道按默认规则分配、去掉这个转向
      const t = a.widening.turn;
      const rest = assignTurns(sources.length - k, t !== 'left' && has('left'), has('straight'), t !== 'right' && has('right'));
      // 左转的出口是主辅路臂时左转只有最左一条车道（平交），展宽的其余新车道改直行，在出口并道
      const onlyFirst = t === 'left' && !legacy && has('straight') && plans.some((e) => e.turn === 'left' && infoOf(e.dst));
      const lefts = Array.from({ length: k }, (_, i) => new Set<TurnType>([i === 0 || !onlyFirst ? 'left' : 'straight']));
      const roles = t === 'left' ? [...lefts, ...rest] : [...rest, new Set<TurnType>(['right'])];
      return connect(null, sources, roles);
    }
    return connect(null, sources);
  }
  // 主辅路臂：主幅、辅幅各自只走允许的转向、只去允许的车道
  const groups: LaneEnd[][] = [[], [], []];
  const order: readonly (LaneSide | null)[] = ['main', 'side', null];
  for (const l of sources) groups[order.indexOf(laneSide(info, l.lane))]!.push(l);
  return groups.flatMap((lanes, i) => {
    const from = order[i]!;
    if (legacy || from !== 'main' || lanes.length < 2) return connect(from, lanes);
    // 平交的主幅：最内侧一条车道只左转（兼掉头），其余直行
    const plans = exitsFor('main');
    const has = (t: TurnType) => plans.some((e) => e.turn === t);
    if (!has('left') || !has('straight')) return connect(from, lanes);
    return connect(from, lanes, lanes.map((_, j) => new Set<TurnType>([j === 0 ? 'left' : 'straight'])));
  });
}

/**
 * 左转的额外落点（docs/modules/junction-control.md"默认规则"）：一个进口驶向某个出口的左转只有一条主连接（一条车道、一个落点）时，
 * 这条车道还接落点右侧的其余出口机动车道。几条左转车道（或一条车道几个落点）时各车道按导向线一一驶入，不加
 * （GB 5768.3-2025 第 6.5.3、6.5.4 条）。不接别的进口的右转驶入的出口车道（左转与右转不在同一条出口车道合流）；设了直行待行区的
 * 进口的直行驶入的出口车道由 waitingZones.ts 的 placeWaitingZones 按生效的待行区去掉。右转、直行不加（理由见决策记录"转弯连接的额外落点"）。
 * pairs 是各臂的主连接（默认规则或玩家的 laneLinks，与 data 对应）。
 */
function leftAlternates(data: readonly ArmLanes[], pairs: readonly (readonly Pair[])[]): Pair[][] {
  const taken = new Set<LaneEnd>();
  for (const ps of pairs) {
    for (const p of ps) {
      if (p.turn === 'right') taken.add(p.d);
    }
  }
  return data.map((src, i) => {
    const lefts = pairs[i]!.filter((p) => p.turn === 'left');
    const out: Pair[] = [];
    for (const dst of new Set(lefts.map((p) => p.dst))) {
      const mine = lefts.filter((p) => p.dst === dst);
      if (mine.length !== 1) continue;
      const only = mine[0]!;
      const targets = dst.outbound.filter((l) => groupOf(l.lane) === 'motor');
      for (let x = targets.indexOf(only.d) + 1; x < targets.length; x++) {
        const d = targets[x]!;
        if (!taken.has(d)) out.push({ src, s: only.s, dst, d, turn: 'left', alternate: true });
      }
    }
    return out;
  });
}

/** 掉头的起终车道有一条在快速路、高速公路幅上就不能掉头（组合路段按车道所在幅判断）。 */
function uturnBanned(src: ArmLanes, from: LaneEnd, to: LaneEnd): boolean {
  return [from, to].some((e) => isExpresswayOrHighway(armLaneClass(src.arm, e.lane.laneIndex)));
}

/**
 * 默认掉头：双向（同时有驶入和驶出的机动车道）、非快速路的臂，从最左侧驶入车道到最左侧驶出车道。
 * 快速路不生成：实施条例第八十二条不得穿越中央分隔带掉头，城市快速路同样处理。放不下时不生成。
 */
function defaultUturn(src: ArmLanes, polygon: readonly Vec2[]): Pair | null {
  const s = src.inbound.find((l) => groupOf(l.lane) === 'motor');
  const d = src.outbound.find((l) => groupOf(l.lane) === 'motor');
  if (!s || !d || uturnBanned(src, s, d)) return null;
  const route = uturnRoute(s.point, src.inDir, d.point, polygon);
  return route ? { src, s, dst: src, d, turn: 'uturn', uturn: route } : null;
}

/** 掉头段里的默认掉头（uturnZone.ts 的 defaultZoneUturn）；快速路、放不下时为 null。 */
function zoneUturn(src: ArmLanes, zone: UturnZoneShape): Pair | null {
  const u = defaultZoneUturn(zone.lanes, zone.polygon);
  if (u && uturnBanned(src, u.from, u.to)) return null;
  return u ? { src, s: u.from, dst: src, d: u.to, turn: 'uturn', uturn: u.route, zone: true } : null;
}

/**
 * 覆盖值里从 src 臂驶入的连接；引用不到车道的（数据不合法，validateNetwork 会报）跳过。
 * 这条臂有掉头段（zone）时掉头在掉头段里，车道端点取掉头段上游端的。
 */
function overridePairs(
  data: readonly ArmLanes[],
  src: ArmLanes,
  links: readonly LaneLink[],
  polygon: readonly Vec2[],
  zone: UturnZoneShape | null,
): Pair[] {
  const out: Pair[] = [];
  for (const l of links) {
    if (l.from.segment !== src.arm.segmentId) continue;
    const s = src.inbound.find((x) => x.lane.laneIndex === l.from.laneIndex && groupOf(x.lane) === 'motor');
    const dst = data.find((a) => a.arm.segmentId === l.to.segment);
    const d = dst?.outbound.find((x) => x.lane.laneIndex === l.to.laneIndex && groupOf(x.lane) === 'motor');
    if (!s || !dst || !d) continue;
    const turn = turnBetween(src, dst);
    if (turn !== 'uturn') {
      out.push({ src, s, dst, d, turn });
      continue;
    }
    // 编辑时已检查放得下；之后路口形状变了放不下时仍保留连接，免得这条车道没有去向
    if (zone) {
      const zs = zone.lanes.inbound.find((x) => x.lane.laneIndex === s.lane.laneIndex)!;
      const zd = zone.lanes.outbound.find((x) => x.lane.laneIndex === d.lane.laneIndex)!;
      const dir = zone.lanes.inDir;
      const route = uturnRoute(zs.point, dir, zd.point, zone.polygon) ?? uturnRouteUnchecked(zs.point, dir, zd.point);
      out.push({ src, s: zs, dst, d: zd, turn, uturn: route, zone: true });
      continue;
    }
    const route = uturnRoute(s.point, src.inDir, d.point, polygon) ?? uturnRouteUnchecked(s.point, src.inDir, d.point);
    out.push({ src, s, dst, d, turn, uturn: route });
  }
  return out;
}

export interface LaneConnectionInput {
  readonly arms: readonly ArmContext[];
  readonly frames: readonly CurveFrame[];
  readonly miters: readonly (Miter | null)[];
  readonly kind: JunctionKind;
  /** 分合流节点、分幅点各臂的角色。 */
  readonly ramp?: RampRoles;
  readonly split?: SplitRoles;
  readonly fork?: ForkRoles;
  /** 变宽点的角色和元素对应。 */
  readonly transition?: TransitionRoles;
  readonly z: number;
  /** 路口车行道多边形（二维）；掉头路径必须落在它里面。 */
  readonly polygon: readonly Vec2[];
  /** 节点的 laneLinks；只在 ≥ 3 条臂的路口生效。 */
  readonly laneLinks?: readonly LaneLink[];
  /** 掉头开口：from 里的臂（arms 的序号）各加一条默认掉头，路径落在 polygon（开口内的机动车道范围）里。 */
  readonly uturns?: { readonly from: readonly number[]; readonly polygon: readonly Vec2[] };
  /** ≥ 3 条臂的路口每条臂生效的掉头段（JunctionLayout.zones），与 arms 对应；有掉头段的臂在掉头段里掉头，路口里不掉头。 */
  readonly zones?: readonly (UturnZoneShape | null)[];
  /** 节点的掉头方式（RoadNode.uturnMode）：'none' 时不生成默认掉头。 */
  readonly uturnMode?: UturnMode;
  /** 辅路接入口：主路和辅路从节点上连续通过，不生成默认掉头（docs/modules/side-join.md）。 */
  readonly sideJoin?: SideJoinRoles;
  /** 主辅路进出口：从 upstream 臂的第 fromLane 条车道接到另一臂的第 toLane 条车道。 */
  readonly side?: { readonly upstream: number; readonly fromLane: number; readonly toLane: number };
}

export interface LaneConnectionResult {
  readonly connections: LaneConnection[];
  readonly approachBans: ApproachBan[];
  /** 接入口里改成零长度直连的机动车车道对（主路；丁字还有没有横路那一侧辅路）。 */
  readonly throughLinks: readonly ThroughLink[];
  /** 同上，非机动车道。 */
  readonly throughBikeLinks: readonly ThroughLink[];
}

export function buildLaneConnections(input: LaneConnectionInput): LaneConnectionResult {
  const { arms, kind, z } = input;
  const data = arms.map((a, i) => armLanes(a, input.frames[i]!, input.miters[i]!));
  const connections: LaneConnection[] = [];

  const emit = (p: Pair) => {
    let pts: Vec2[];
    if (p.uturn) pts = p.uturn.points;
    else if (kind !== 'junction') pts = [p.s.point, p.d.point];
    else
      pts = connectionPath(p.s.point, p.src.inDir, p.d.point, p.dst.outDir);
    connections.push({
      from: { segment: p.src.arm.segmentId, laneIndex: p.s.lane.laneIndex },
      to: { segment: p.dst.arm.segmentId, laneIndex: p.d.lane.laneIndex },
      turn: p.turn,
      path: polyline3(pts.map((q) => withZ(q, z))),
      ...(p.uturn ? { uturnRadius: p.uturn.radius } : {}),
      ...(p.zone ? { uturnZone: true as const } : {}),
      ...(p.alternate ? { alternate: true as const } : {}),
    });
  };

  /** 零长度直连：from 的第 k 条接 to 的第 min(k, m − 1) 条。 */
  const straight = (src: ArmLanes, from: readonly LaneEnd[], dst: ArmLanes, to: readonly LaneEnd[]) => {
    const m = to.length;
    if (m === 0) return;
    from.forEach((s, k) => emit({ src, s, dst, d: to[Math.min(k, m - 1)]!, turn: 'straight' }));
  };

  if (input.ramp) {
    // 主线基本车道 k → k；附加车道 ↔ 匝道车道一一相连
    const r = input.ramp;
    const up = data[r.up]!;
    const down = data[r.down]!;
    const ramp = data[r.ramp]!;
    const firstAux = (a: ArmLanes) => a.arm.profile.firstAuxLane;
    const base = (a: ArmLanes, xs: LaneEnd[]) => xs.filter((l) => l.lane.laneIndex < firstAux(a));
    const aux = (a: ArmLanes, xs: LaneEnd[]) => xs.filter((l) => l.lane.laneIndex >= firstAux(a));
    straight(up, base(up, up.inbound), down, base(down, down.outbound));
    if (r.kind === 'diverge') straight(up, aux(up, up.inbound), ramp, ramp.outbound);
    else straight(ramp, ramp.inbound, down, aux(down, down.outbound));
    return { connections, approachBans: [], throughLinks: [], throughBikeLinks: [] };
  }

  if (input.split) {
    // 主干每个方向的车道按横向位置分给各件（落在这一件某条车道范围内的），逐条直连。
    // 先连完全部"主干 → 件"再连"件 → 主干"：两幅时与推广前的连接顺序相同
    const sp = input.split;
    const trunk = data[sp.trunk]!;
    const within = (xs: readonly LaneEnd[], i: number) => {
      const spans = partLaneSpans(trunk.arm, data[i]!.arm);
      return xs.filter((l) => spans.some(([lo, hi]) => l.lane.offset >= lo - 1e-6 && l.lane.offset <= hi + 1e-6));
    };
    for (const i of sp.parts) straight(trunk, within(trunk.inbound, i), data[i]!, data[i]!.outbound);
    for (const i of sp.parts) straight(data[i]!, data[i]!.inbound, trunk, within(trunk.outbound, i));
    return { connections, approachBans: [], throughLinks: [], throughBikeLinks: [] };
  }

  if (input.fork) {
    // 主干的车道从左到右依次接左分支、右分支的车道
    const f = input.fork;
    const t = data[f.trunk]!;
    const l = data[f.left]!;
    const r = data[f.right]!;
    if (f.kind === 'diverge') {
      const n = l.outbound.length;
      straight(t, t.inbound.slice(0, n), l, l.outbound);
      straight(t, t.inbound.slice(n), r, r.outbound);
    } else {
      const n = l.inbound.length;
      straight(l, l.inbound, t, t.outbound.slice(0, n));
      straight(r, r.inbound, t, t.outbound.slice(n));
    }
    return { connections, approachBans: [], throughLinks: [], throughBikeLinks: [] };
  }

  if (input.transition) {
    transitionConnections(input, input.transition).forEach(emit);
    return { connections, approachBans: [], throughLinks: [], throughBikeLinks: [] };
  }

  if (kind === 'continuation') {
    for (let i = 0; i < 2; i++) {
      const src = data[i]!;
      const dst = data[1 - i]!;
      const m = dst.outbound.length;
      if (m === 0) continue;
      src.inbound.forEach((s, k) => emit({ src, s, dst, d: dst.outbound[Math.min(k, m - 1)]!, turn: 'straight' }));
    }
    return { connections, approachBans: [], throughLinks: [], throughBikeLinks: [] };
  }

  const isIntersection = kind === 'junction' && arms.length >= 3;
  // 禁止掉头时玩家连接里的掉头不生效（仍存着，改回别的掉头方式后恢复）
  const links = isIntersection ? (input.uturnMode === 'none' ? input.laneLinks?.filter((l) => l.from.segment !== l.to.segment) : input.laneLinks) : undefined;
  const approachBans: ApproachBan[] = [];
  const throughLinks: ThroughLink[] = [];
  const throughBikeLinks: ThroughLink[] = [];
  const sj = input.sideJoin;
  const sideJoin = sj ? sideJoinRules(data, sj) : null;
  /** 机动车、非机动车共用：直通的车道对进零长度直连列表，其余生成连接边或丢弃。 */
  const place = (p: Pair, passLinks: ThroughLink[]) => {
    const use = sideJoin ? sideJoin.use(p) : 'keep';
    if (use === 'pass') passLinks.push([p.src.arm.segmentId, p.s.lane.laneIndex, p.dst.arm.segmentId, p.d.lane.laneIndex]);
    else if (use === 'keep') emit(p);
  };
  // 接入口横路只右进：每条驶入机动车道都接到这一侧辅幅，不按转向分配
  const defaults = data.map((src, i) => {
    const crossSide = sj?.sides.find((s) => s.cross === i);
    return sj && crossSide ? sideJoinRightPairs(data, sj.through, crossSide) : defaultPairs(data, src, 'motor', !!sj || !isIntersection);
  });
  // 两条臂的折角节点没有车道可选，不加额外落点
  const alternates = isIntersection ? leftAlternates(data, defaults) : null;
  // 臂进环的第二个落点（最内侧环道），排在默认落点之后
  const ringEntries = isIntersection ? defaults.map((ps, i) => ringInnerEntries(data[i]!, ps)) : null;
  const zones = data.map((_, i) => (isIntersection ? (input.zones?.[i] ?? null) : null));
  const overrides = links ? data.map((src, i) => overridePairs(data, src, links, input.polygon, zones[i]!)) : null;
  // 玩家的连接是主连接，额外落点同样按规则加在上面
  const overrideAlternates = overrides ? leftAlternates(data, overrides) : null;
  for (const [i, src] of data.entries()) {
    // 接入口：零长度直连的直行由节点结构决定（主路；丁字还有没有横路那一侧辅路），玩家保存的连接里没有它们也照常生成
    if (sideJoin && sj!.through.includes(i)) {
      for (const p of defaults[i]!) if (sideJoin.bothThrough(p)) place(p, throughLinks);
    }
    let motor = alternates ? [...defaults[i]!, ...alternates[i]!] : defaults[i]!;
    const zone = zones[i]!;
    if (isIntersection && uturnSetting.defaultEnabled && input.uturnMode !== 'none' && !input.sideJoin) {
      // 有掉头段时在掉头段里掉头；路段放不下掉头段时在路口里掉头
      const u = zone ? zoneUturn(src, zone) : defaultUturn(src, input.polygon);
      if (u) motor.push(u);
    }
    if (input.uturns?.from.includes(i)) {
      const u = defaultUturn(src, input.uturns.polygon);
      if (u) motor.push(u);
    }
    if (overrides) {
      const current = overrides[i]!;
      // 默认规则有这个转向、当前一条都没有：路口旁画禁行标志
      const lacks = (t: TurnType) => motor.some((p) => p.turn === t) && !current.some((p) => p.turn === t);
      if (src.inbound.some((l) => groupOf(l.lane) === 'motor')) {
        approachBans.push({ segmentId: src.arm.segmentId, noLeft: lacks('left'), noUturn: lacks('uturn') });
      }
      // 有额外落点时与存档里 laneLinks 的顺序（laneOperations.ts 的 normalize）一致：按进口车道、出口路段、出口车道排
      const alts = overrideAlternates![i]!;
      motor =
        alts.length === 0
          ? current
          : [...current, ...alts].sort(
              (p, q) => p.s.lane.laneIndex - q.s.lane.laneIndex || p.dst.arm.segmentId - q.dst.arm.segmentId || p.d.lane.laneIndex - q.d.lane.laneIndex,
            );
    } else {
      if (ringEntries) motor = [...motor, ...ringEntries[i]!];
      if (isIntersection && src.inbound.some((l) => groupOf(l.lane) === 'motor')) {
        approachBans.push({ segmentId: src.arm.segmentId, noLeft: false, noUturn: false });
      }
    }
    if (input.side?.upstream === i) {
      const sd = input.side;
      const dst = data[1 - i]!;
      const s = src.inbound.find((l) => l.lane.laneIndex === sd.fromLane);
      const d = dst.outbound.find((l) => l.lane.laneIndex === sd.toLane);
      // 连接边向右横移算右转、向左算左转，按转向让直行车
      if (s && d) motor.push({ src, s, dst, d, turn: cross(src.inDir, sub(d.point, s.point)) < 0 ? 'right' : 'left' });
    }
    for (const p of motor) {
      if (sideJoin?.bothThrough(p)) continue;
      place(p, throughLinks);
    }
    // 覆盖值只含机动车道；非机动车道始终按默认规则连接
    for (const p of defaultPairs(data, src, 'bike')) place(p, throughBikeLinks);
  }
  return { connections, approachBans, throughLinks, throughBikeLinks };
}

/**
 * 这一端的车道，元素序号换成 endElements 里的序号：有效横断面的车道，去掉在这一端渐变到 0 的附加车道、宽度为 0 的车道
 * （它们在节点上没有前后连接）。
 */
function endLaneInfos(arm: ArmContext): readonly LaneInfo[] {
  const p = arm.profile;
  if (p.approaches.start || p.approaches.end) {
    const at: number[] = [];
    let k = 0;
    for (const w of endWidths(p, arm.end)) at.push(w > 1e-9 ? k++ : -1);
    return endLanes(p, arm.segment, arm.end).map((l) => ({ ...l, elementIndex: at[l.elementIndex]! }));
  }
  if (p.firstAuxLane >= p.lanes.length) return p.lanes;
  const aux = arm.segment.auxLanes ?? [];
  return p.lanes.filter((l) => {
    if (l.laneIndex < p.firstAuxLane) return true;
    const a = aux[l.laneIndex - p.firstAuxLane];
    const taper = arm.end === 'start' ? a?.startTaper : a?.endTaper;
    return !(taper !== undefined && taper > 0);
  });
}

/**
 * 变宽点：对应上的车道零长度直连（较宽一条在节点处的车道中心按渐变到节点的元素位置取，与路段车道路径的端点相同）；
 * 较宽一条收掉、新增的车道在节点上没有连接。较窄一条在这一端满宽的附加车道按顺序接较宽一条的基本车道。
 */
function transitionConnections(input: LaneConnectionInput, t: TransitionRoles): Pair[] {
  const W = input.arms[t.wide]!;
  const N = input.arms[t.narrow]!;
  const fw = input.frames[t.wide]!;
  const fn = input.frames[t.narrow]!;
  const mw = input.miters[t.wide]!;
  const mn = input.miters[t.narrow]!;
  const wLanes = laneInfos(W.crossSection);
  // 较窄一条按这一端的有效车道（满宽的附加车道接较宽一条的基本车道），元素序号是 endElements 里的序号
  const nLanes = endLaneInfos(N);
  const nCount = N.endElements.length;
  const wData = armLanes(W, fw, mw);
  const nData = armLanes(N, fn, mn);
  const out: Pair[] = [];
  for (const l of wLanes) {
    const j = t.match[l.elementIndex]!;
    if (j < 0) continue;
    // 较窄一条按较宽路段方向排的第 j 个元素，换回它自己的元素序号
    const ne = t.sameDirection ? j : nCount - 1 - j;
    const nl = nLanes.find((x) => x.elementIndex === ne);
    if (!nl) continue;
    const [left, right] = t.nodeEdges[l.elementIndex]!;
    const we: LaneEnd = { lane: l, point: lateralPoint(fw, (left + right) / 2, mw) };
    const nEnd: LaneEnd = { lane: nl, point: lateralPoint(fn, nl.offset, mn) };
    const wInbound = (l.direction === 'forward') === (W.end === 'end');
    if (wInbound) out.push({ src: wData, s: we, dst: nData, d: nEnd, turn: 'straight' });
    else out.push({ src: nData, s: nEnd, dst: wData, d: we, turn: 'straight' });
  }
  return out;
}
