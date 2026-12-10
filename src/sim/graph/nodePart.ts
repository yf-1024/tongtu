import { ALL_VEHICLE_TYPES, uturnTypeMask } from '../../core/vehicleTypes';
import { type ConnectionCrossing, rideCrossing } from '../../core/geometry/crossingBands';
import type { CrossingBand } from '../../core/geometry/crossings';
import { polyline3 } from '../../core/geometry/frames';
import { movementLight } from '../../core/geometry/signalState';
import { classify, connectionPath } from '../../core/geometry/laneConnections';
import type { Vec2 } from '../../core/math/types';
import { polylineLength } from '../../core/math/polyline';
import { normalize, signedAngle, sub, withZ } from '../../core/math/vec';
import type { GeometryCache } from '../../core/geometry/GeometryCache';
import { type JunctionArm, type JunctionGeometry, type JunctionKind, type LaneConnection, type TurnType, isIntersection } from '../../core/geometry/types';
import type { LaneRef, NodeId, SegmentId, SignalPlan } from '../../core/network/types';
import { findJunctionConflicts } from './conflicts';
import { BIKE_RIDE_SPEED } from './bikeRide';
import { columnOffset, columnRef, laneOfColumn, shiftPath, targetColumn } from './bikeColumns';
import { type TwoStageLeft, twoStageLeft } from './bikeTwoStage';
import { type BikeControl, type ControlPart, buildControlPart, movementIndex } from './controlPart';
import type { ConflictDraft, JunctionConnection } from './drafts';
import { buildChunkIndex, minTurnRadius } from './pathMath';
import { type PathBlock, PathBlockBuilder } from './paths';
import { decideSignalPriority } from './priority';
import { UTURN_SIMPLIFY_TOLERANCE } from './simplify';
import type { SegmentPart } from './segmentPart';
import { connectionKey } from './stableKey';
import { DIR_BACKWARD, DIR_FORWARD, RULE_SIGN, SIGN_NONE, TURN_LEFT, TURN_RIGHT, TURN_STRAIGHT, TURN_UTURN } from './types';

/** 连接边限速公式里的侧向加速度上限（m/s²）：v = √(a × 最小半径)。 */
export const CONNECTION_LATERAL_ACCEL = 2.5;

const TURN_CODE: Readonly<Record<TurnType, number>> = { left: TURN_LEFT, straight: TURN_STRAIGHT, right: TURN_RIGHT, uturn: TURN_UTURN };

/**
 * 车道在节点上零长度直连、不生成连接边的节点：延续节点、分合流节点、分幅点、变宽点（收掉的车道没有后继，新增的没有前驱）。
 * 这些节点上没有冲突车流、转向和控制方式，前后两条车道边直接互为后继。
 */
const DIRECT_KINDS: ReadonlySet<JunctionKind> = new Set<JunctionKind>(['continuation', 'merge', 'diverge', 'dual-split', 'transition', 'ramp-fork']);

/**
 * 一个节点的连接边（几何层的连接顺序）和它们之间的冲突，打包时整段写进车道图。
 * 取决于：节点的路口几何、关联路段的车道边（是否机动车道、方向、限速、道路等级、混行车道、能否骑自行车）。
 * 车道用 (路段 id, 车道号) 表示，冲突里的边用本节点内的序号，打包时再换成边编号。
 */
export interface NodePart {
  readonly node: NodeId;
  /** 延续节点、分合流节点、分幅点、变宽点（DIRECT_KINDS）：零长度的连接不生成边，前后两条车道直接相连。每 4 个数一组：进口路段、车道号、出口路段、车道号。 */
  readonly links: Int32Array;
  /** 同 links，非机动车道之间的零长度直连。 */
  readonly bikeLinks: Int32Array;
  /** 机动车连接边数：本节点内序号 0 … count-1。 */
  readonly count: number;
  /** 自行车连接边数：本节点内序号 count … count+bikeCount-1，打包时排在全部机动车边之后。下面每条边一项的数组都含两部分。 */
  readonly bikeCount: number;
  readonly keys: readonly string[];
  readonly inSegment: Int32Array;
  readonly inLane: Int32Array;
  /** 1 = 从进口车道的掉头段车道边出发（有掉头段的进口道上，掉头段里的掉头以外的连接）。 */
  readonly inZone: Uint8Array;
  /** 汇入驶出车道的弧长（米）：掉头段里的掉头连接是端口到掉头段上游端的距离，其余连接为 0。 */
  readonly entry: Float64Array;
  /** 1 = 左转的额外落点（几何层 LaneConnection.alternate）。 */
  readonly alternate: Uint8Array;
  readonly outSegment: Int32Array;
  readonly outLane: Int32Array;
  readonly speed: Float64Array;
  /** 小客车以外车型的限速（LaneGraph.edgeSpeedOther）。 */
  readonly speedOther: Float64Array;
  readonly direction: Uint8Array;
  readonly classRank: Uint8Array;
  readonly turn: Uint8Array;
  /** 能走这条连接边的车型掩码（LaneGraph.edgeVehicleTypes）。 */
  readonly vehicleTypes: Uint8Array;
  readonly paths: PathBlock;
  /** 机动车连接边之间的冲突。 */
  readonly conflicts: readonly ConflictDraft[];
  /** 每个冲突在信号路口里同时放行时的优先方（priority.ts 的 decideSignalPriority）；不是信号路口时等于 winner。 */
  readonly signalWinners: Uint8Array;
  /** 至少一方是自行车连接边的冲突，打包时排在全部机动车冲突之后。 */
  readonly bikeConflicts: readonly ConflictDraft[];
  readonly bikeSignalWinners: Uint8Array;
  /** 自行车连接边的让行标志（LaneGraph.edgeSign）：取同一进口的机动车连接边的。 */
  readonly bikeSign: Uint8Array;
  readonly control: ControlPart;
  readonly crosswalks: CrosswalkPart;
}

/**
 * 节点的人行横道和每条连接边穿过的横道（LaneGraph 的 crosswalk*、crossing*）。横道按 GeometryCache.getCrosswalks 的顺序；
 * 带画线安全岛（方框）的横道在每个方框中点分开，每段是一条横道（leg 从 1 到方框数 + 1），各段连排。
 */
export interface CrosswalkPart {
  /** 0 = 整条横道，1 … n + 1 = 带 n 个方框的横道按横道 x 从小到大分的各段。 */
  readonly leg: Uint8Array;
  /** 每条整条横道（GeometryCache.getCrosswalks 的序号）的第一段在本节点横道里的序号；长度比整条横道数多 1。 */
  readonly legBase: Uint32Array;
  readonly segment: Int32Array;
  /** 0 = 横穿路段的 start 端，1 = end 端。 */
  readonly end: Uint8Array;
  readonly length: Float64Array;
  readonly flow: Float64Array;
  /** 第 k 条连接边（本节点内序号，含自行车连接边）穿过的横道：crossing*[crossingStart[k]] …。 */
  readonly crossingStart: Uint32Array;
  /** 本节点内的横道序号。 */
  readonly crossingWalk: Int32Array;
  readonly crossingSIn: Float64Array;
  readonly crossingSOut: Float64Array;
  readonly crossingLo: Float64Array;
  readonly crossingHi: Float64Array;
}

/** 路段 id → 路段的车道边数据；路段不存在时为 undefined。 */
export type SegmentPartOf = (sid: SegmentId) => SegmentPart | undefined;

export function buildNodePart(cache: GeometryCache, nid: NodeId, partOf: SegmentPartOf): NodePart {
  const junction = cache.getJunction(nid);
  if (!junction) throw new Error(`节点 ${nid} 缺少路口几何`);
  const motorLane = (ref: LaneRef): { part: SegmentPart; i: number; motor: true } | undefined => {
    const part = partOf(ref.segment);
    const i = part?.byLane[ref.laneIndex];
    return part === undefined || i === undefined || i < 0 ? undefined : { part, i, motor: true };
  };
  const bikeLane = (ref: LaneRef): { part: SegmentPart; i: number } | undefined => {
    const part = partOf(ref.segment);
    const i = part?.bike.byLane[laneOfColumn(ref.laneIndex)];
    return part === undefined || i === undefined || i < 0 ? undefined : { part, i };
  };
  const direct = DIRECT_KINDS.has(junction.kind);
  const links: number[] = [];
  const bikeLinks: number[] = [];
  const keys: string[] = [];
  const refs: number[] = [];
  const speed: number[] = [];
  const speedOther: number[] = [];
  const direction: number[] = [];
  const classRank: number[] = [];
  const turn: number[] = [];
  const vehicleTypes: number[] = [];
  const inZone: number[] = [];
  const entry: number[] = [];
  const alternate: number[] = [];
  const builder = new PathBlockBuilder();
  const conns: JunctionConnection[] = [];
  const connections = junction.connections;
  // 几何层第 ci 条连接 → 本节点机动车连接边序号；自行车连接接在全部机动车连接后面
  const connEdge = new Int32Array(connections.length).fill(-1);
  const bikeConnections: number[] = [];
  /** 追加一条连接边；返回本节点内序号。 */
  const add = (
    c: LaneConnection,
    a: { part: SegmentPart; i: number; motor?: true },
    b: { part: SegmentPart; i: number; motor?: true },
    dir: number,
    types: number,
    fromZone: boolean,
    twoStage?: { turnRadius: number },
    rideRadius?: number,
  ) => {
    // 半径按几何层的原始采样点算：简化后的点间距不均匀，外接圆半径会失真。沿横道掉头的路径是折线，半径直接按骑行速度给
    const radius = twoStage?.turnRadius ?? rideRadius ?? minTurnRadius(c.path.points);
    const k = keys.length;
    keys.push(connectionKey(nid, c.from, c.to));
    refs.push(c.from.segment, c.from.laneIndex, c.to.segment, c.to.laneIndex);
    const turnSpeed = Math.sqrt(CONNECTION_LATERAL_ACCEL * radius);
    // 机动车道边按各自的限速（组合路段各幅不同），非机动车道边按路段的限速
    const limit = (x: { part: SegmentPart; i: number; motor?: true }) => (x.motor ? x.part.edgeSpeed[x.i]! : x.part.speed);
    const limitOther = (x: { part: SegmentPart; i: number; motor?: true }) => (x.motor ? x.part.edgeSpeedOther[x.i]! : x.part.speedOther);
    speed.push(Math.min(limit(a), limit(b), turnSpeed));
    speedOther.push(Math.min(limitOther(a), limitOther(b), turnSpeed));
    direction.push(dir);
    classRank.push(a.part.classRank);
    turn.push(TURN_CODE[c.turn]);
    vehicleTypes.push(types);
    inZone.push(fromZone ? 1 : 0);
    entry.push(c.uturnZone ? b.part.entryS[b.i]! : 0);
    alternate.push(c.alternate ? 1 : 0);
    builder.add(c.path, c.turn === 'uturn' ? UTURN_SIMPLIFY_TOLERANCE : undefined);
    const arm = inboundArm(junction, c.from.segment, dir);
    conns.push({
      edge: k,
      // 只用来判断两条连接是否同一进口 / 出口车道，不需要是边编号
      inLane: laneId(c.from, fromZone),
      outLane: laneId(c.to),
      inGroup: laneId({ segment: c.from.segment, laneIndex: laneOfColumn(c.from.laneIndex) }, fromZone),
      outGroup: laneId({ segment: c.to.segment, laneIndex: laneOfColumn(c.to.laneIndex) }),
      classRank: a.part.classRank,
      // 二次过街两段都随直行相位走，信号路口里按直行判优先方
      turn: twoStage ? TURN_STRAIGHT : TURN_CODE[c.turn],
      entry: entry[entry.length - 1]!,
      armAngle: arm.angle,
      inDir: { x: -arm.direction.x, y: -arm.direction.y },
      start: c.path.points[0]!,
      length: polylineLength(c.path.points),
    });
    return k;
  };
  for (let ci = 0; ci < connections.length; ci++) {
    const c = connections[ci]!;
    const a = motorLane(c.from);
    const b = motorLane(c.to);
    if (a === undefined || b === undefined) {
      // 非机动车道之间的连接是自行车连接，排在全部机动车连接之后；几何层的连接不会把机动车道接到非机动车道上
      if (bikeLane(c.from) !== undefined && bikeLane(c.to) !== undefined) bikeConnections.push(ci);
      continue;
    }
    if (direct) {
      links.push(c.from.segment, c.from.laneIndex, c.to.segment, c.to.laneIndex);
      continue;
    }
    // 驶入限行路段的连接边也不让被禁的车型走：寻路图按连接边的掩码合成，路口选连接也只看连接边。
    // 混行车道驶入混行车道的连接自行车也能走
    const turnTypes = c.turn === 'uturn' && c.uturnRadius !== undefined ? uturnTypeMask(c.uturnRadius) : ALL_VEHICLE_TYPES;
    const bikes = a.part.mixed[a.i] === 1 && b.part.mixed[b.i] === 1 ? b.part.bikeTypes : 0;
    // 有掉头段的进口道：掉头段里的掉头从进口车道前一段末端出发，其余连接从掉头段车道边出发；
    // 掉头段里的掉头汇入驶出车道的中间（掉头段上游端），其余连接接在端口
    const fromZone = !c.uturnZone && (a.part.byLaneZone?.[c.from.laneIndex] ?? -1) >= 0;
    connEdge[ci] = add(c, a, b, a.part.direction[a.i]!, turnTypes & (b.part.edgeTypes[b.i]! | bikes), fromZone);
  }
  const count = keys.length;
  const signal = junction.control?.kind === 'signal' && !direct;
  const plan = junction.control?.kind === 'signal' ? junction.control.plan : null;
  // 非机动车道切成多列（bikeColumns.ts）：每条自行车连接按进口的列复制，第 c 列连到出口的 targetColumn 列，路径两端各平移到所在列
  const columns = (ref: LaneRef) => {
    const b = bikeLane(ref);
    return b === undefined ? 1 : b.part.bike.columns[laneOfColumn(ref.laneIndex)]!;
  };
  const shiftOf = (ref: LaneRef, count: number, c: number) =>
    count === 1 ? 0 : columnOffset(laneWidth(cache, ref.segment, ref.laneIndex), count, c);
  /** 进口的每一列接出口的 targetColumn 列。 */
  const columnPairs = (from: LaneRef, to: LaneRef) => {
    const kin = columns(from);
    const kout = columns(to);
    return Array.from({ length: kin }, (_, col) => {
      const t = targetColumn(col, kin, kout);
      return { col, t, from: columnRef(from, col), to: columnRef(to, t) };
    });
  };
  const expand = (c: LaneConnection): LaneConnection[] => {
    const kin = columns(c.from);
    const kout = columns(c.to);
    if (kin === 1 && kout === 1) return [c];
    return columnPairs(c.from, c.to).map((p) => ({
      ...c,
      from: p.from,
      to: p.to,
      path: shiftPath(c.path, shiftOf(c.from, kin, p.col), shiftOf(c.to, kout, p.t)),
    }));
  };
  // 接入口：主路（丁字还有没有横路那一侧辅路）的直通车道对写成零长度直连（docs/modules/side-join.md）
  if (junction.sideJoin) {
    for (const [a, b, c, d] of junction.sideJoin.throughLinks) links.push(a, b, c, d);
    for (const [a, b, c, d] of junction.sideJoin.throughBikeLinks) {
      for (const p of columnPairs({ segment: a, laneIndex: b }, { segment: c, laneIndex: d })) {
        // 关闭自行车边、路段禁行自行车时这两条车道没有边（bikes.md 的开关和调试）
        if (bikeLane(p.from) === undefined || bikeLane(p.to) === undefined) continue;
        bikeLinks.push(p.from.segment, p.from.laneIndex, p.to.segment, p.to.laneIndex);
      }
    }
  }
  const bikeList = bikeConnections.flatMap((ci) => expand(connections[ci]!));
  const twoStage =
    signal && plan !== null ? twoStageLefts(junction, plan, bikeList, cache.getExtraCrossings(nid, bikeList), (ref) => laneWidth(cache, ref.segment, laneOfColumn(ref.laneIndex)) / columns(ref)) : new Map<number, TwoStagePlan>();
  const bikeControls: BikeControl[] = [];
  /** 自行车连接边（本节点内序号 count 起）的连接，二次过街的换了路径，按它们算横道。 */
  const bikeFinal: LaneConnection[] = [];
  bikeList.forEach((c, i) => {
    if (direct) {
      bikeLinks.push(c.from.segment, c.from.laneIndex, c.to.segment, c.to.laneIndex);
      return;
    }
    const a = bikeLane(c.from)!;
    const b = bikeLane(c.to)!;
    const t = twoStage.get(i);
    if (t !== undefined) {
      const moved: LaneConnection = { ...c, path: t.route.path };
      add(moved, a, b, a.part.bike.direction[a.i]!, b.part.bikeTypes, false, t.route);
      bikeFinal.push(moved);
      bikeControls.push({ movement: t.movement, first: t.first, waitStop: t.route.waitStop, zoneStart: t.route.zoneStart, columnWidth: t.columnWidth });
      return;
    }
    add(c, a, b, a.part.bike.direction[a.i]!, b.part.bikeTypes, false);
    bikeFinal.push(c);
    bikeControls.push(plainBikeControl(junction, signal, c.from.segment, c.to.segment));
  });
  // 几何层只连同一组车道，非机动车道与混行车道之间的自行车连接在这里补，排在几何层的自行车连接之后
  const extras = mixedBikeConnections(cache, junction, partOf, direct);
  for (const x of extras) {
    // 一端是混行车道，直连节点上也生成连接边（零长度直连只连两条非机动车道，见 pack.ts 的 bikeLaneEdge）
    for (const c of expand(x.c)) {
      const a = bikeLane(c.from) ?? motorLane(c.from)!;
      const b = bikeLane(c.to) ?? motorLane(c.to)!;
      const dir = x.fromBike ? a.part.bike.direction[a.i]! : a.part.direction[a.i]!;
      add(c, a, b, dir, a.part.bikeTypes & b.part.bikeTypes, x.fromZone);
      bikeFinal.push(c);
      bikeControls.push(plainBikeControl(junction, signal, c.from.segment, c.to.segment));
    }
  }
  // 沿横道带骑到对向非机动车道的掉头连接，排在全部自行车连接之后；它穿过的横道记录是它自己骑的那条
  const rideAt: number[] = [];
  const rideCross: ConnectionCrossing[] = [];
  if (!direct && isIntersection(junction)) {
    for (const x of crosswalkRideConnections(cache, nid, junction, partOf)) {
      for (const c of expand(x.c)) {
        const a = bikeLane(c.from)!;
        const b = bikeLane(c.to)!;
        const hit = rideCrossing(x.band, x.crosswalk, x.length, c.path);
        if (hit === null) continue;
        add(c, a, b, a.part.bike.direction[a.i]!, a.part.bikeTypes & b.part.bikeTypes, false, undefined, RIDE_RADIUS);
        rideAt.push(bikeFinal.length);
        rideCross.push(hit);
        bikeFinal.push(c);
        bikeControls.push({ movement: -1, first: -1, waitStop: -1, zoneStart: 0, columnWidth: 0 });
      }
    }
  }
  const total = keys.length;
  const paths = builder.build();
  const control = buildControlPart(junction, connEdge, count, bikeControls);
  // 机动车之间的冲突与没有自行车时逐项相同；含自行车连接的冲突另列，打包时排在全部机动车冲突之后
  const found: ConflictDraft[] = [];
  const bikeFound: ConflictDraft[] = [];
  if (total > 1) {
    const idx = buildChunkIndex(paths, total);
    if (count > 1) findJunctionConflicts(paths, idx, conns, found, 0, count);
    if (total > count) findJunctionConflicts(paths, idx, conns, bikeFound, count, total, count);
  }
  // 自行车连接的让行标志取同一进口的机动车连接的
  const bikeSign = new Uint8Array(total - count);
  if (control.signal === null && bikeSign.length > 0) {
    const signOf = new Map<number, number>();
    for (let k = 0; k < count; k++) if (control.edgeSign[k] !== SIGN_NONE) signOf.set(refs[k * 4]!, control.edgeSign[k]!);
    for (let k = count; k < total; k++) bikeSign[k - count] = signOf.get(refs[k * 4]!) ?? SIGN_NONE;
  }
  const signAt = (k: number) => (k < count ? control.edgeSign[k]! : bikeSign[k - count]!);
  const signed = control.signal === null ? withSigns(found, signAt) : found;
  const conflicts = junction.bend?.sideChannel === 'exit' ? channelExitFirst(signed, (k) => turn[k]!) : signed;
  // 骑车过横道的车与别的连接冲突时它优先：机动车像让行人一样让它，它自己只等行人灯，不等横道上的人（规则在引擎的 signalRules.ts 的 rideHeld）
  const rideSet = new Set(rideAt.map((i) => count + i));
  const rideWinner = (d: ConflictDraft): number => {
    const ra = rideSet.has(d.a);
    const rb = rideSet.has(d.b);
    return ra === rb ? -1 : ra ? 0 : 1;
  };
  const bikeConflictsRaw = control.signal === null ? withSigns(bikeFound, signAt) : bikeFound;
  const bikeConflicts = rideSet.size === 0 ? bikeConflictsRaw : bikeConflictsRaw.map((d) => (rideWinner(d) < 0 ? d : { ...d, winner: rideWinner(d) }));
  const winnersOf = (list: readonly ConflictDraft[]) => {
    // 不用 Uint8Array.from(conflicts, 映射函数)：40 × 40 网格有 11.9 万个冲突，那样写全量编译实测慢约 7 ms（M4 上约 150 ms）
    const out = new Uint8Array(list.length);
    for (let i = 0; i < list.length; i++) {
      const d = list[i]!;
      const ride = rideWinner(d);
      out[i] =
        ride >= 0
          ? ride
          : control.signal === null
            ? d.winner
            : decideSignalPriority(conns[d.a]!, conns[d.b]!, control.edgeFree[d.a] === 1, control.edgeFree[d.b] === 1);
    }
    return out;
  };
  const bikeCrossings = cache.getExtraCrossings(nid, bikeFinal).map((list, i) => {
    const r = rideAt.indexOf(i);
    return r < 0 ? list : [rideCross[r]!];
  });
  const crosswalks = buildCrosswalkPart(cache, nid, connEdge, count, bikeCrossings);
  const column = (stride: number, at: number) => Int32Array.from({ length: total }, (_, i) => refs[i * stride + at]!);
  return {
    node: nid,
    links: Int32Array.from(links),
    bikeLinks: Int32Array.from(bikeLinks),
    count,
    bikeCount: total - count,
    keys,
    inSegment: column(4, 0),
    inLane: column(4, 1),
    inZone: Uint8Array.from(inZone),
    entry: Float64Array.from(entry),
    alternate: Uint8Array.from(alternate),
    outSegment: column(4, 2),
    outLane: column(4, 3),
    speed: Float64Array.from(speed),
    speedOther: Float64Array.from(speedOther),
    direction: Uint8Array.from(direction),
    classRank: Uint8Array.from(classRank),
    turn: Uint8Array.from(turn),
    vehicleTypes: Uint8Array.from(vehicleTypes),
    paths,
    conflicts,
    signalWinners: winnersOf(conflicts),
    bikeConflicts,
    bikeSignalWinners: winnersOf(bikeConflicts),
    bikeSign,
    control,
    crosswalks,
  };
}

/**
 * connEdge[ci] 是几何层第 ci 条连接对应的机动车连接边序号（不生成边为 -1），count 是机动车连接边数；
 * bike 是自行车连接边（序号 count 起）穿过的横道。
 */
function buildCrosswalkPart(
  cache: GeometryCache,
  nid: NodeId,
  connEdge: Int32Array,
  motorCount: number,
  bike: readonly (readonly ConnectionCrossing[])[],
): CrosswalkPart {
  const walks = cache.getCrosswalks(nid);
  const perConnection = cache.getConnectionCrossings(nid);
  const count = motorCount + bike.length;
  const lists: (readonly ConnectionCrossing[])[] = Array.from({ length: count }, () => []);
  perConnection.forEach((list, ci) => {
    const k = connEdge[ci]!;
    if (k >= 0) lists[k] = list;
  });
  bike.forEach((list, i) => {
    lists[motorCount + i] = list;
  });
  // 带方框的横道按方框中点分成几段：每段一条横道，连接边穿过的记录按横向区间切给各段（横向位置改成从这一段的起点量起）
  const legs: { whole: number; leg: number; offset: number; length: number }[] = [];
  const legBase = new Uint32Array(walks.length + 1);
  walks.forEach((w, k) => {
    legBase[k] = legs.length;
    if (w.refuges.length === 0) {
      legs.push({ whole: k, leg: 0, offset: 0, length: w.length });
      return;
    }
    let at = 0;
    let leg = 1;
    for (const r of w.refuges) {
      const mid = (r.from + r.to) / 2;
      legs.push({ whole: k, leg: leg++, offset: at, length: mid - at });
      at = mid;
    }
    legs.push({ whole: k, leg, offset: at, length: w.length - at });
  });
  legBase[walks.length] = legs.length;
  const expanded = lists.map((list) =>
    list.flatMap((x) => {
      const a = legBase[x.crosswalk]!;
      const b = legBase[x.crosswalk + 1]!;
      if (b - a === 1) return [{ ...x, crosswalk: a }];
      const out: ConnectionCrossing[] = [];
      for (let k = a; k < b; k++) {
        const leg = legs[k]!;
        const lo = Math.max(x.lo, leg.offset);
        const hi = Math.min(x.hi, leg.offset + leg.length);
        if (hi > lo) out.push({ ...x, crosswalk: k, lo: lo - leg.offset, hi: hi - leg.offset });
      }
      return out;
    }),
  );
  const crossingStart = new Uint32Array(count + 1);
  for (let k = 0; k < count; k++) crossingStart[k + 1] = crossingStart[k]! + expanded[k]!.length;
  const flat = expanded.flat();
  return {
    leg: Uint8Array.from(legs, (l) => l.leg),
    legBase,
    segment: Int32Array.from(legs, (l) => walks[l.whole]!.segmentId),
    end: Uint8Array.from(legs, (l) => (walks[l.whole]!.end === 'end' ? 1 : 0)),
    length: Float64Array.from(legs, (l) => l.length),
    // 泊松到达时人到了就消失，流量只放在第 1 段（整条横道的流量），其余段为 0，不重复生成、重复计数
    flow: Float64Array.from(legs, (l) => (l.leg > 1 ? 0 : walks[l.whole]!.flow)),
    crossingStart,
    crossingWalk: Int32Array.from(flat, (x) => x.crosswalk),
    crossingSIn: Float64Array.from(flat, (x) => x.sIn),
    crossingSOut: Float64Array.from(flat, (x) => x.sOut),
    crossingLo: Float64Array.from(flat, (x) => x.lo),
    crossingHi: Float64Array.from(flat, (x) => x.hi),
  };
}

/** 加长开口的出口（辅路上画了让行线）：辅路直行车让从主路驶出、横移进辅路的车，横移的车优先于直行；其余冲突不变。 */
function channelExitFirst(conflicts: ConflictDraft[], turnOf: (k: number) => number): ConflictDraft[] {
  return conflicts.map((d) => {
    const sa = turnOf(d.a) === TURN_STRAIGHT;
    const sb = turnOf(d.b) === TURN_STRAIGHT;
    return sa === sb ? d : { ...d, winner: sa ? 1 : 0, rule: RULE_SIGN };
  });
}

/** 有让行标志的进口让没有标志的进口的所有冲突车流，不论道路等级、转向（docs/modules/junction-conflicts.md"优先方（无信号路口）"）；其余冲突不变。 */
function withSigns(conflicts: ConflictDraft[], sign: (k: number) => number): ConflictDraft[] {
  return conflicts.map((d) => {
    const sa = sign(d.a) !== SIGN_NONE;
    const sb = sign(d.b) !== SIGN_NONE;
    return sa === sb ? d : { ...d, winner: sa ? 1 : 0, rule: RULE_SIGN };
  });
}

/** 由路段 id 和车道号（非机动车道是编码车道号）得到的车道编号，不同车道、不同列互不相同（编码车道号小于 32768）；掉头段车道边与同一车道的前一段不同。 */
function laneId(ref: LaneRef, zone = false): number {
  return ref.segment * 65536 + ref.laneIndex + (zone ? 32768 : 0);
}

/** 车道驶入节点的那条臂：forward 车道在路段 end 端驶入，backward 车道在 start 端驶入。 */
function inboundArm(j: JunctionGeometry, segment: number, direction: number): JunctionArm {
  const end = direction === DIR_FORWARD ? 'end' : 'start';
  const arm = j.arms.find((a) => a.segmentId === segment && a.end === end);
  if (!arm) throw new Error(`节点 ${j.nodeId} 没有路段 ${segment} 的 ${end} 端臂`);
  return arm;
}

/** 一条二次过街的自行车左转：换上的路线，驶出、驶入待行区跟的流向（movements 里的序号）。 */
interface TwoStagePlan {
  readonly route: TwoStageLeft;
  readonly movement: number;
  readonly first: number;
  /** 待行区所在那一列自行车道的宽度（米）。 */
  readonly columnWidth: number;
}

/**
 * 信号路口里非机动车道之间的左转连接（list 里第 i 条，已按列复制；crossings 是每条穿过的横道）→ 二次过街（bikeTwoStage.ts）。
 * 需要：同一列的直行自行车连接、横向进口（直行驶向同一出口的进口）驶向同一列出口的直行自行车连接、两个受灯控的直行机动车流向，
 * 以及放得下待行区；缺一项的仍一次左转，跟同一对进出路段的机动车流向。待行区避开本进口各列的直行路线。
 */
function twoStageLefts(
  j: JunctionGeometry,
  plan: SignalPlan,
  list: readonly LaneConnection[],
  crossings: readonly (readonly ConnectionCrossing[])[],
  columnWidthOf: (ref: LaneRef) => number,
): Map<number, TwoStagePlan> {
  const out = new Map<number, TwoStagePlan>();
  const straight = (i: number) => list[i]!.turn === 'straight';
  list.forEach((c, i) => {
    if (c.turn !== 'left') return;
    const sa = list.findIndex((x, k) => straight(k) && sameLane(x.from, c.from));
    const sb = list.findIndex((x, k) => straight(k) && sameLane(x.to, c.to));
    if (sa < 0 || sb < 0) return;
    const first = movementIndex(j.movements, c.from.segment, list[sa]!.to.segment);
    const movement = movementIndex(j.movements, list[sb]!.from.segment, c.to.segment);
    if (first < 0 || movement < 0 || !controlled(j, plan, first) || !controlled(j, plan, movement)) return;
    const lane = laneOfColumn(c.from.laneIndex);
    const others = list.filter((x, k) => straight(k) && x.from.segment === c.from.segment && laneOfColumn(x.from.laneIndex) === lane).map((x) => x.path);
    const route = twoStageLeft(list[sa]!.path, others, list[sb]!.path, crossings[sb]!);
    if (route !== null) out.set(i, { route, movement, first, columnWidth: columnWidthOf(list[sb]!.from) });
  });
  return out;
}

/** 第 mi 个流向受灯控：不受控的流向不亮灯，待行区等不到它的绿灯。 */
function controlled(j: JunctionGeometry, plan: SignalPlan, mi: number): boolean {
  const probe = { phase: 0, stage: 'green', elapsed: 0 } as const;
  return movementLight(j.movements, plan, probe, j.movements[mi]!) !== 'none';
}

/** 一次通过的自行车连接：信号路口里跟同一对进出路段的机动车流向（没有这个流向时不受灯控）。 */
function plainBikeControl(j: JunctionGeometry, signal: boolean, from: SegmentId, to: SegmentId): BikeControl {
  return { movement: signal ? movementIndex(j.movements, from, to) : -1, first: -1, waitStop: -1, zoneStart: 0, columnWidth: 0 };
}

function sameLane(a: LaneRef, b: LaneRef): boolean {
  return a.segment === b.segment && a.laneIndex === b.laneIndex;
}

/** 骑车过横道的半径（米）：连接边限速按 √(CONNECTION_LATERAL_ACCEL × 半径) 算，取到刚好是 BIKE_RIDE_SPEED。 */
const RIDE_RADIUS = (BIKE_RIDE_SPEED * BIKE_RIDE_SPEED) / CONNECTION_LATERAL_ACCEL;
/** 折线路径转角处抹圆的长度（米）：只为让车和画面不在直角处拐。 */
const RIDE_CORNER = 1.5;

/** 一条臂上自行车沿横道掉头的连接：连接、横道带、它在横道序号和横道长度。 */
interface RideConnection {
  readonly c: LaneConnection;
  readonly band: CrossingBand;
  readonly crosswalk: number;
  readonly length: number;
}

/**
 * 沿人行横道带骑到对向非机动车道的掉头连接（docs/modules/bikes.md"横道掉头"）：每条画了人行横道的臂，进口一侧和出口一侧都有非机动车道时补一条。
 * 路径：从进口非机动车道末端沿路口里的方向骑到横道带中线，沿中线横过整条路，再退回出口非机动车道起点。路段中间的横道和不是路口的节点（折角、过渡、直连）不补。
 */
function crosswalkRideConnections(cache: GeometryCache, nid: NodeId, j: JunctionGeometry, partOf: SegmentPartOf): RideConnection[] {
  const out: RideConnection[] = [];
  const bands = cache.getCrossingBands(nid);
  const walks = cache.getCrosswalks(nid);
  if (bands.length === 0) return out;
  for (const arm of j.arms) {
    const k = bands.findIndex((b) => b.segmentId === arm.segmentId && b.end === arm.end);
    if (k < 0) continue;
    const part = partOf(arm.segmentId);
    const a = bikeEnd(part, arm.end === 'end' ? DIR_FORWARD : DIR_BACKWARD);
    const b = bikeEnd(part, arm.end === 'start' ? DIR_FORWARD : DIR_BACKWARD);
    if (a === null || b === null || !a.bike || !b.bike) continue;
    const pin = lanePath(cache, arm.segmentId, a.lane);
    const pout = lanePath(cache, arm.segmentId, b.lane);
    const p0 = pin[pin.length - 1]!;
    const p3 = pout[0]!;
    const band = bands[k]!;
    const inward = band.inward;
    const middle = (band.near + band.far) / 2;
    const depth = (p: { x: number; y: number }) => (p.x - band.origin.x) * inward.x + (p.y - band.origin.y) * inward.y;
    const d1 = Math.max(0.1, middle - depth(p0));
    const d2 = Math.max(0.1, middle - depth(p3));
    const q1: Vec2 = { x: p0.x + inward.x * d1, y: p0.y + inward.y * d1 };
    const q2: Vec2 = { x: p3.x + inward.x * d2, y: p3.y + inward.y * d2 };
    const span = Math.hypot(q2.x - q1.x, q2.y - q1.y);
    if (span < MIN_EXTRA_LENGTH) continue;
    const lat = normalize(sub(q2, q1));
    const r = Math.min(RIDE_CORNER, d1 / 2, d2 / 2, span / 2);
    const z = (p0.z + p3.z) / 2;
    const at = (q: Vec2, ax: number, ay: number): Vec2 => ({ x: q.x + ax, y: q.y + ay });
    const pts: Vec2[] = [p0, ...(r < 0.3 ? [q1, q2] : [at(q1, -inward.x * r, -inward.y * r), at(q1, lat.x * r, lat.y * r), at(q2, -lat.x * r, -lat.y * r), at(q2, -inward.x * r, -inward.y * r)]), p3];
    out.push({
      c: {
        from: { segment: arm.segmentId, laneIndex: a.lane },
        to: { segment: arm.segmentId, laneIndex: b.lane },
        turn: 'uturn',
        path: polyline3(pts.map((q) => withZ(q, z))),
      },
      band,
      crosswalk: k,
      length: walks[k]!.length,
    });
  }
  return out;
}

/** 补的一条自行车连接：fromBike 为进口是非机动车道，fromZone 为进口是混行车道的掉头段车道边。 */
interface ExtraBikeConnection {
  readonly c: LaneConnection;
  readonly fromBike: boolean;
  readonly fromZone: boolean;
}

/** 一条臂上自行车驶入或驶出节点的车道：车道号、是不是非机动车道、是否从掉头段车道边出发。 */
interface BikeEnd {
  readonly lane: number;
  readonly bike: boolean;
  readonly zone: boolean;
}

/** 两端点距离小于它（米）时不补连接：车道端点重合说明不是非机动车道与机动车道之间的换道。 */
const MIN_EXTRA_LENGTH = 0.1;

/**
 * 非机动车道与混行车道之间的自行车连接（docs/modules/bikes.md"车道图"）：每对不同路段的臂，进口一侧骑自行车的车道是非机动车道、
 * 出口一侧是混行车道，或者反过来时补一条。路口里按两端切线定转向、路径与几何层的连接同一画法；直连节点上是两端点之间的直线，转向为直行。
 */
function mixedBikeConnections(cache: GeometryCache, j: JunctionGeometry, partOf: SegmentPartOf, direct: boolean): ExtraBikeConnection[] {
  const out: ExtraBikeConnection[] = [];
  if (j.arms.length < 2) return out;
  // 接入口：零长度直连的车道在节点上直通，横路和它们的车道之间不补自行车连接（docs/modules/side-join.md）
  const pass = new Set<string>();
  for (const [a, b, c, d] of [...(j.sideJoin?.throughLinks ?? []), ...(j.sideJoin?.throughBikeLinks ?? [])]) {
    pass.add(`${a}:${b}`);
    pass.add(`${c}:${d}`);
  }
  const throughSegs = new Set<SegmentId>(j.sideJoin?.through ?? []);
  const isCross = (sid: SegmentId) => j.sideJoin !== undefined && !throughSegs.has(sid);
  for (const src of j.arms) {
    const a = bikeEnd(partOf(src.segmentId), src.end === 'end' ? DIR_FORWARD : DIR_BACKWARD);
    if (a === null) continue;
    for (const dst of j.arms) {
      if (dst.segmentId === src.segmentId) continue;
      const b = bikeEnd(partOf(dst.segmentId), dst.end === 'start' ? DIR_FORWARD : DIR_BACKWARD);
      if (b === null || a.bike === b.bike) continue;
      if (pass.has(`${src.segmentId}:${a.lane}`) || pass.has(`${dst.segmentId}:${b.lane}`)) continue;
      const pin = lanePath(cache, src.segmentId, a.lane);
      const pout = lanePath(cache, dst.segmentId, b.lane);
      const p0 = pin[pin.length - 1]!;
      const p3 = pout[0]!;
      if (Math.hypot(p3.x - p0.x, p3.y - p0.y) < MIN_EXTRA_LENGTH) continue;
      const d0 = normalize(sub(p0, pin[pin.length - 2]!));
      const d3 = normalize(sub(pout[1]!, p3));
      const turn = direct ? 'straight' : classify(signedAngle(d0, d3));
      // 接入口：自行车只在这一侧辅路右进右出，两条横路之间（直穿主辅路）、横路到另一侧辅路的左转都不补连接
      if (j.sideJoin && (turn !== 'right' || (isCross(src.segmentId) && isCross(dst.segmentId)))) continue;
      const z = (p0.z + p3.z) / 2;
      const pts: Vec2[] = direct ? [p0, p3] : connectionPath(p0, d0, p3, d3);
      out.push({
        c: {
          from: { segment: src.segmentId, laneIndex: a.lane },
          to: { segment: dst.segmentId, laneIndex: b.lane },
          turn,
          path: polyline3(pts.map((q) => withZ(q, z))),
        },
        fromBike: a.bike,
        fromZone: a.zone,
      });
    }
  }
  return out;
}

/**
 * 路段 part 上方向为 dir 的车道里自行车骑的一条：有非机动车道时取最靠右的（forward 车道号最大，backward 最小），否则取混行车道；
 * 都没有、或这条路不能骑自行车时为 null。
 */
function bikeEnd(part: SegmentPart | undefined, dir: number): BikeEnd | null {
  if (part === undefined || part.bikeTypes === 0) return null;
  const b = part.bike;
  let best = -1;
  for (let i = 0; i < b.count; i++) {
    if (b.direction[i] !== dir) continue;
    if (best < 0 || (b.lane[i]! > b.lane[best]!) === (dir === DIR_FORWARD)) best = i;
  }
  if (best >= 0) return { lane: b.lane[best]!, bike: true, zone: false };
  for (let i = 0; i < part.count; i++) {
    if (part.mixed[i] !== 1 || part.direction[i] !== dir || part.zone?.[i] === 1) continue;
    const lane = part.lane[i]!;
    return { lane, bike: false, zone: (part.byLaneZone?.[lane] ?? -1) >= 0 };
  }
  return null;
}

// 节点只通过下面两个函数读路段几何；增量编译据此判断路段重建后要不要重建另一端的节点
// （compile.ts 的 segmentUnchanged），在这里新读路段几何的别的字段时要一并加进那里的比较。

/** 路段 sid 第 lane 条车道的路径点（几何层，按行驶方向）。 */
function lanePath(cache: GeometryCache, sid: SegmentId, lane: number): readonly { x: number; y: number; z: number }[] {
  return cache.getSegment(sid)!.lanes.find((l) => l.laneIndex === lane)!.path.points;
}

/** 路段 sid 第 lane 条车道的宽度（米）。 */
function laneWidth(cache: GeometryCache, sid: SegmentId, lane: number): number {
  return cache.getSegment(sid)!.lanes.find((l) => l.laneIndex === lane)!.width;
}
