import { combinedSpeeds, comfortSamples } from '../../core/geometry/comfortSpeed';
import { climbGradeLimit } from '../../core/network/climbGrade';
import type { GeometryCache } from '../../core/geometry/GeometryCache';
import { type AuxLaneGeometry, type JunctionGeometry, type Polyline3, type TransitionLaneGeometry, isIntersection } from '../../core/geometry/types';
import { isExpresswayOrHighway, isMainSection, isMotorUse } from '../../core/network/crossSections';
import { BIKE_TYPES, MOTOR_TYPES } from '../../core/vehicleTypes';
import type { RoadNetwork } from '../../core/network/RoadNetwork';
import { segmentProfile } from '../../core/network/segmentProfile';
import { isCombinedSectionId, parseCombinedSectionId } from '../../core/network/combinedSection';
import { partBansOf, partNoLaneChangeOf, partOfLane, partSpeedsOf, speedOf } from '../../core/network/segmentSpeed';
import type { CrossSection, NodeId, SegmentId } from '../../core/network/types';
import { type PathBlock, PathBlockBuilder, pathLength } from './paths';
import { columnCount, columnOffset, columnRef, shiftPath } from './bikeColumns';
import { laneKey } from './stableKey';
import { DIR_BACKWARD, DIR_FORWARD, ROAD_CLASS_RANK, SOLID_ZONE_LENGTH } from './types';

/**
 * 一条路段的车道边（车道号升序），打包时整段写进车道图。
 * 取决于：路段本身（两端节点、横断面、附加车道、单独限速、分车型限速、限行、实线长度、禁止变道）、路段几何（含附加车道的角色、变道窗口、车道尽头）、
 * 终点所在节点的路口几何（实线区）。附加车道的角色取决于整条附加车道经过的各路段，几何缓存把它们一起标为已更新。
 * 终点经延续节点通向路口时，实线区取自路段几何的 approachLinks（几何缓存在链上的路段、节点变了时把这条路段标为已更新）。
 * 边的序号是本路段内的序号，打包时加上本路段第一条车道边的编号。
 */
export interface SegmentPart {
  readonly segment: SegmentId;
  readonly start: NodeId;
  readonly end: NodeId;
  /** 限速（m/s），本路段所有车道边相同：路段单独设定的限速，没有时取横断面的。 */
  readonly speed: number;
  /** 小客车以外车型的限速（m/s）：分车型限速与 speed 的较小者。 */
  readonly speedOther: number;
  /** 每条机动车道边的限速（m/s）、分车型限速（m/s）：组合路段各幅限速不同，其余路段每条边都等于 speed、speedOther。 */
  readonly edgeSpeed: Float64Array;
  readonly edgeSpeedOther: Float64Array;
  /** 每条机动车道边能走的车型掩码：全部机动车车型去掉限行的（组合路段按车道所在的幅）。混行车道再加上 bikeTypes。 */
  readonly edgeTypes: Uint8Array;
  /** 本路段能不能骑自行车：自行车的掩码去掉限行；快速路、高速公路、匝道和编译时关掉自行车时为 0。 */
  readonly bikeTypes: number;
  /**
   * 机动车道边是不是混行车道（1 = 是）：路段某一侧没有非机动车道时，这一侧最右侧的基本车道（含它的掉头段车道边），
   * 自行车在这条车道上与机动车混行（LaneGraph.edgeVehicleTypes）。bikeTypes 为 0 时全部为 0。
   */
  readonly mixed: Uint8Array;
  /** 非机动车道边（LaneGraph 的自行车边，打包时排在全部机动车边之后）。 */
  readonly bike: BikeLanePart;
  readonly classRank: number;
  /** 是不是环岛的环道路段（RoadSegment.ring）。 */
  readonly ring: boolean;
  /** 车道号 → 车道边序号；非机动车道为 -1。进口车道被掉头段切成两段时是前一段。 */
  readonly byLane: Int32Array;
  /** 车道号 → 掉头段车道边（LaneGraph.edgeUturnZone）的序号；没有为 -1。没有掉头段的路段为 null。 */
  readonly byLaneZone: Int32Array | null;
  /** 掉头段车道边为 1；没有掉头段的路段为 null。 */
  readonly zone: Uint8Array | null;
  /** 进口车道前一段 → 掉头段车道边的零长度直连，每 2 个数一组（本路段内的序号）。 */
  readonly zoneLinks: Int32Array;
  /**
   * 车道边（驶出车道）→ 端口到掉头段上游端的弧长（米）：掉头段里的掉头连接汇入驶出车道的位置（nodePart.ts）；
   * 驶出车道本身不截短。这一端没有掉头段的车道边为 0。
   */
  readonly entryS: Float64Array;
  readonly count: number;
  readonly keys: readonly string[];
  readonly lane: Int32Array;
  readonly direction: Uint8Array;
  readonly fromNode: Int32Array;
  readonly toNode: Int32Array;
  /** 相邻车道的车道边序号；没有为 -1。附加车道与主线车道之间可以是单向的（LaneGraph.edgeLeft）。 */
  readonly left: Int32Array;
  readonly right: Int32Array;
  readonly solidStart: Float64Array;
  /** 洞口前后的实线范围（LaneGraph.edgeNoChangeFrom、edgeNoChangeTo）；路段没有洞口时为 null，打包时取默认值。 */
  readonly noChangeFrom: Float64Array | null;
  readonly noChangeTo: Float64Array | null;
  /** 变道窗口起点（LaneGraph.edgeChangeFrom）、车道尽头（LaneGraph.edgeLaneEnd）；没有附加车道、没有变宽点渐变段的路段为 null，打包时取默认值。 */
  readonly changeFrom: Float64Array | null;
  readonly laneEnd: Float64Array | null;
  /** 附加车道为 1（LaneGraph.edgeAux）；没有附加车道的路段为 null。 */
  readonly aux: Uint8Array | null;
  readonly paths: PathBlock;
  /**
   * 车道边 → 舒适车速（m/s，comfortSpeed.ts）：沿边均分的采样点上弯道、陡坡舒适车速的较小值，点数 ≥ 3；
   * 没有任何采样点低于限速的边为 null。
   */
  readonly comfort: readonly (Float64Array | null)[];
}

/** 一条路段的非机动车道边，按车道号升序，同一条车道的各列（bikeColumns.ts）按列号升序相邻。 */
export interface BikeLanePart {
  /** 车道号 → 非机动车道第 0 列的边序号（本路段内，从 0 起）；不是非机动车道或不生成边时为 -1。第 c 列是这个序号加 c。 */
  readonly byLane: Int32Array;
  /** 车道号 → 列数；不是非机动车道时为 0。 */
  readonly columns: Int32Array;
  readonly count: number;
  readonly keys: readonly string[];
  readonly lane: Int32Array;
  /** 每条边的列号（面向行驶方向从左数）。 */
  readonly column: Int32Array;
  readonly direction: Uint8Array;
  readonly fromNode: Int32Array;
  readonly toNode: Int32Array;
  readonly paths: PathBlock;
}

/** 编译选项。 */
export interface CompileOptions {
  /** 是否编进自行车（非机动车道边、自行车连接边、混行车道的自行车掩码）；URL 参数 &bikes=off 时为假。 */
  readonly bikes: boolean;
}

export const DEFAULT_COMPILE_OPTIONS: CompileOptions = { bikes: true };

const NO_AUX: ReadonlyMap<number, AuxLaneGeometry> = new Map();
const NO_TRANSITION: ReadonlyMap<number, TransitionLaneGeometry> = new Map();

export function buildSegmentPart(network: RoadNetwork, cache: GeometryCache, sid: SegmentId, options: CompileOptions): SegmentPart {
  const seg = network.getSegment(sid);
  const cs = seg && network.getCrossSection(seg.crossSectionId);
  const geom = cache.getSegment(sid);
  if (!seg || !cs || !geom) throw new Error(`路段 ${sid} 缺少横断面或几何`);
  const profile = segmentProfile(network, seg);
  const infos = profile.lanes;
  const motor = geom.lanes.filter((l) => isMotorUse(l.use));
  const n = motor.length;
  // 掉头段（几何层 SegmentUturnZone）：进口车道在上游端切成两段，驶出车道不截短。
  // 车道边先是各车道（前一段），再是掉头段车道边，都按车道号升序
  const zoneAt = (end: 'start' | 'end') => geom.uturnZones.find((z) => z.end === end);
  const inZoneOf = (l: { direction: string }) => zoneAt(l.direction === 'forward' ? 'end' : 'start');
  const nz = geom.uturnZones.length > 0 ? motor.filter((l) => inZoneOf(l) !== undefined).length : 0;
  const total = n + nz;
  const byLane = new Int32Array(geom.lanes.length).fill(-1);
  const keys: string[] = [];
  const lane = new Int32Array(total);
  const direction = new Uint8Array(total);
  const fromNode = new Int32Array(total);
  const toNode = new Int32Array(total);
  const left = new Int32Array(total).fill(-1);
  const right = new Int32Array(total).fill(-1);
  const solidStart = new Float64Array(total);
  const builder = new PathBlockBuilder();
  // 与 builder 同序的路径（车道边序号），用来算舒适车速
  const edgePaths: Polyline3[] = [];
  const auxOf = geom.aux.length > 0 ? new Map<number, AuxLaneGeometry>(geom.aux.map((a) => [a.laneIndex, a])) : NO_AUX;
  const trOf =
    geom.transitionLanes.length > 0 ? new Map<number, TransitionLaneGeometry>(geom.transitionLanes.map((t) => [t.laneIndex, t])) : NO_TRANSITION;
  const special = auxOf.size > 0 || trOf.size > 0;
  const changeFrom = special ? new Float64Array(total) : null;
  const laneEnd = special ? new Float64Array(total).fill(Infinity) : null;
  const isAux = auxOf.size > 0 ? new Uint8Array(total) : null;
  // 元素序号 → 车道边序号，用来找相邻车道
  const byElement = new Map<number, number>();
  const elementOf = new Int32Array(n);
  const laneOrder = new Map(geom.lanes.map((l, k) => [l.laneIndex, k]));
  const entryS = new Float64Array(n);
  const zonePaths: { lane: number; up: number; path: Polyline3 }[] = [];
  motor.forEach((l, i) => {
    const forward = l.direction === 'forward';
    const k = laneOrder.get(l.laneIndex)!;
    // 驶出车道：fromNode 那一端的掉头段上游端离端口多远；进口车道：在 toNode 那一端的掉头段切分
    const outZone = zoneAt(forward ? 'start' : 'end');
    const inZone = inZoneOf(l);
    let path = l.path;
    if (outZone) entryS[i] = path.lengths[outZone.laneSplit[k]!]!;
    if (inZone) {
      const cut = inZone.laneSplit[k]!;
      zonePaths.push({ lane: l.laneIndex, up: i, path: slicePath(path, cut, path.points.length - 1) });
      path = slicePath(path, 0, cut);
    }
    builder.add(path);
    edgePaths.push(path);
    keys.push(laneKey({ segment: sid, laneIndex: l.laneIndex }));
    lane[i] = l.laneIndex;
    direction[i] = forward ? DIR_FORWARD : DIR_BACKWARD;
    fromNode[i] = forward ? seg.start : seg.end;
    toNode[i] = forward ? seg.end : seg.start;
    byLane[l.laneIndex] = i;
    byElement.set(infos[l.laneIndex]!.elementIndex, i);
    elementOf[i] = infos[l.laneIndex]!.elementIndex;
  });
  const byLaneZone = nz > 0 ? new Int32Array(geom.lanes.length).fill(-1) : null;
  const zone = nz > 0 ? new Uint8Array(total) : null;
  const zoneLinks = new Int32Array(nz * 2);
  zonePaths.forEach((z, j) => {
    const i = n + j;
    builder.add(z.path);
    edgePaths.push(z.path);
    keys.push(`${keys[z.up]!}z`);
    lane[i] = lane[z.up]!;
    direction[i] = direction[z.up]!;
    // 掉头段车道边两端都算在路口节点上：它是进口道的一部分，寻路的启发函数按节点间距离，它不贡献距离
    fromNode[i] = toNode[z.up]!;
    toNode[i] = toNode[z.up]!;
    byLaneZone![z.lane] = i;
    zone![i] = 1;
    zoneLinks[j * 2] = z.up;
    zoneLinks[j * 2 + 1] = i;
  });
  const paths = builder.build();
  const solidLength = seg.approachSolidLength ?? SOLID_ZONE_LENGTH;
  // 洞口前后的实线范围：几何层按路段弧长给，车道边弧长从路径起点算（forward 车道从起点切口，backward 车道从终点切口往回）；
  // 路径与中心线长度略有差别（车道偏移），按长度比例换算
  const portal = geom.portalSolids?.[0] ? geom.portalSolids : null;
  const noChangeFrom = portal ? new Float64Array(total).fill(Infinity) : null;
  const noChangeTo = portal ? new Float64Array(total) : null;
  for (let i = 0; i < n; i++) {
    const len = pathLength(paths, i);
    const aux = auxOf.get(lane[i]!);
    if (aux) {
      isAux![i] = 1;
      // 附加车道的变道窗口与几何层的出入口标线一致：changeTo 之后是接三角区的粗实线或渐变段
      solidStart[i] = aux.changeTo;
      changeFrom![i] = aux.changeFrom;
      laneEnd![i] = aux.endStop ?? Infinity;
    } else if (seg.ring) {
      // 环道没有进口道实线，同向车道分界全程虚线（docs/modules/roundabout-render.md）：整条车道边都能变道
      solidStart[i] = len;
    } else if (hasSolidZone(cache.getJunction(toNode[i]!))) {
      solidStart[i] = Math.max(0, len - solidLength);
    } else {
      // 经延续节点通向路口进口道（M5-P3）：实线区从路口那一段的末端往上游量进口路段的设定长度，跨过接缝接到这里
      const link = geom.approachLinks?.[direction[i] === DIR_FORWARD ? 'end' : 'start'];
      const rest = link ? link.solidLength - link.portDistance : 0;
      solidStart[i] = rest > 0 ? Math.max(0, len - rest) : len;
    }
    const tr = trOf.get(lane[i]!);
    if (tr) {
      // 变宽点收掉的车道：车道尽头与加速车道同义；新增的车道：渐变段宽到一半之前不许换入
      changeFrom![i] = tr.changeFrom;
      laneEnd![i] = tr.endStop ?? Infinity;
    }
  }
  // 进口车道切成两段：实线区、变道窗口按整条车道算出，再分到两段上；驶出车道不截短
  for (let j = 0; j < nz; j++) {
    const up = zoneLinks[j * 2]!;
    const z = zoneLinks[j * 2 + 1]!;
    const lenUp = pathLength(paths, up);
    const full = lenUp + pathLength(paths, z);
    const solid = hasSolidZone(cache.getJunction(toNode[up]!)) ? Math.max(0, full - solidLength) : full;
    solidStart[up] = Math.min(solid, lenUp);
    solidStart[z] = Math.max(0, solid - lenUp);
    if (changeFrom) changeFrom[z] = Math.max(0, changeFrom[up]! - lenUp);
    if (laneEnd) laneEnd[z] = laneEnd[up]! - lenUp;
    if (laneEnd && laneEnd[up]! > lenUp) laneEnd[up] = Infinity;
  }
  // 洞口前后的禁止变道范围：必须在上面拆分掉头段 solidStart 之后算。
  // 加速车道、变宽点收掉的车道和出口道展宽车道只靠自己的变道窗口并入主线，范围盖住窗口会让车停在车道尽头并不进去，所以不记
  if (portal) {
    const zoneEdgeOf = new Map(zonePaths.map((z, j) => [z.up, n + j]));
    const span = geom.length - geom.startCutback - geom.endCutback;
    for (let i = 0; i < n; i++) {
      const kind = trOf.get(lane[i]!)?.kind;
      if (auxOf.has(lane[i]!) || kind === 'drop' || kind === 'exit') continue;
      const z = zoneEdgeOf.get(i);
      // 有掉头段的车道在上游端切成两段，按整条车道算范围再分到两段上
      const lenUp = pathLength(paths, i);
      const len = z === undefined ? lenUp : lenUp + pathLength(paths, z);
      const k = span > 0 ? len / span : 1;
      const forward = direction[i] === DIR_FORWARD;
      // 一个路段有几个洞口范围时两个方向都取弧长最小的那个（反向车道的范围镜像后，"第一个"会是另一个洞口）
      const [a, b] = portal[0]!;
      const x = forward ? a - geom.startCutback : geom.length - geom.endCutback - b;
      const y = forward ? b - geom.startCutback : geom.length - geom.endCutback - a;
      const from = Math.max(0, x * k);
      // 不超过实线区起点：实线区里本来就不能变道，强制变道的期限按它算
      const solid = z === undefined ? solidStart[i]! : solidStart[i]! + solidStart[z]!;
      const to = Math.min(len, y * k, solid);
      if (to <= from) continue;
      if (from < lenUp) {
        noChangeFrom![i] = from;
        noChangeTo![i] = Math.min(to, lenUp);
      }
      if (z !== undefined && to > lenUp) {
        noChangeFrom![z] = Math.max(from, lenUp) - lenUp;
        noChangeTo![z] = to - lenUp;
      }
    }
  }
  // 掉头段车道边之间的相邻关系与前一段相同
  const zoneOf = (i: number) => (byLaneZone && i >= 0 ? byLaneZone[lane[i]!]! : -1);
  // 相邻车道：横断面里紧挨着（中间没有任何元素）、同方向的两条机动车道。
  // 整段禁止变道时基本车道之间全程是实线，没有相邻车道；附加车道与主线之间画的是出入口标线，不受禁止变道影响（与几何层一致）。
  // 附加车道按角色只开一个方向：加速车道只能并入主线，减速车道只能从主线换入，辅助车道两个方向都行。
  // 附加车道的车道号排在全部基本车道之后，两条车道里有附加车道时，车道号大的那条（外侧）一定是附加车道
  // 变宽点收掉的车道只能并入它朝向一侧（toward）的相邻车道，别的车道不能换进它；与附加车道一样不受整段禁止变道影响
  // （几何层在两者之间画换道线）。新增的车道两个方向都能变道，换入从 changeFrom 起。
  // 进口道展宽的新车道是转弯专用车道：只能从旁边车道换入（不受整段禁止变道影响，几何层画分界线），换入从 changeFrom 起
  const partOf = isCombinedSectionId(seg.crossSectionId) ? partOfLane(network, seg)! : null;
  // 组合路段按幅取：附加车道取它自己写的幅（AuxLane.part），其余不在基本横断面里的车道（展宽）取元素位置最近的基本车道所在的幅，
  // 掉头段车道边没有元素位置，取不到幅
  const partOfEdge = (i: number): number | undefined => {
    if (!partOf) return undefined;
    const own = partOf[lane[i]!];
    if (own !== undefined) return own;
    const aux = seg.auxLanes?.[lane[i]! - partOf.length]?.part;
    if (aux !== undefined) return aux;
    if (i >= n) return undefined;
    let best: number | undefined;
    let d = Infinity;
    for (let j = 0; j < n; j++) {
      const p = partOf[lane[j]!];
      if (p === undefined || Math.abs(elementOf[j]! - elementOf[i]!) >= d) continue;
      d = Math.abs(elementOf[j]! - elementOf[i]!);
      best = p;
    }
    return best;
  };
  const partNoChange = partNoLaneChangeOf(seg);
  const partBans = partBansOf(seg);
  const noChangeOf = (i: number): boolean => {
    const p = partOfEdge(i);
    return partNoChange && p !== undefined ? partNoChange[p]! : seg.noLaneChange === true;
  };
  const banOf = (i: number): number => {
    const p = partOfEdge(i);
    return partBans && p !== undefined ? partBans[p]! : (seg.bannedVehicleTypes ?? 0);
  };
  const canChange = (from: number, to: number): boolean => {
    const trTo = trOf.get(lane[to]!);
    const trFrom = trOf.get(lane[from]!);
    const rightInSegment = elementOf[to]! > elementOf[from]!;
    const travelRight = rightInSegment === (direction[from] === DIR_FORWARD);
    // 出口道展宽的车道收掉时向 toward 一侧并入；几条一起收掉时外侧的可以并进内侧的
    if (trTo?.kind === 'drop') return false;
    if (trTo?.kind === 'exit' && trFrom?.kind !== 'exit') return false;
    // 进口道展宽的新车道：只能换入，不能换出；几条新车道之间可以向左换（往更左的新车道）
    if (trFrom?.kind === 'approach') return trTo?.kind === 'approach' && !travelRight;
    if (trTo?.kind === 'approach') return true;
    if (trFrom?.kind === 'drop' || trFrom?.kind === 'exit') return trFrom.toward === (travelRight ? 'right' : 'left');
    const outer = lane[from]! > lane[to]! ? from : to;
    const aux = auxOf.get(lane[outer]!);
    if (!aux) return !noChangeOf(from);
    return from === outer ? aux.role !== 'decel' : aux.role !== 'accel';
  };
  // 占用分隔带的变速车道与主线车道之间隔着 0.5 m 路缘带（paint 分隔带），两条车道仍然相邻
  const partAux = seg.auxLanes?.[0]?.part !== undefined;
  const stripBetween = (element: number) => {
    const e = profile.elements[element + 1];
    return e !== undefined && e.kind === 'median' && e.style === 'paint';
  };
  for (const [element, i] of byElement) {
    let next = byElement.get(element + 1);
    if (next === undefined && partAux && stripBetween(element)) {
      const over = byElement.get(element + 2);
      if (over !== undefined && (auxOf.has(lane[i]!) || auxOf.has(lane[over]!))) next = over;
    }
    if (next === undefined || direction[next] !== direction[i]) continue;
    // 元素从左到右排列；forward 车道的行驶方向与之相同，backward 相反
    const forward = direction[i] === DIR_FORWARD;
    if (canChange(i, next)) {
      if (forward) right[i] = next;
      else left[i] = next;
    }
    if (canChange(next, i)) {
      if (forward) left[next] = i;
      else right[next] = i;
    }
  }
  for (let j = 0; j < nz; j++) {
    const up = zoneLinks[j * 2]!;
    const z = zoneLinks[j * 2 + 1]!;
    left[z] = zoneOf(left[up]!);
    right[z] = zoneOf(right[up]!);
  }
  const speedKmh = speedOf(network, seg);
  const laneSpeeds = partSpeedsOf(network, seg);
  // 组合路段按幅取限速：车道不在基本横断面里（展宽、附加车道）时取元素位置最近的基本车道所在的幅，
  // 否则主辅路上分隔带里的变速车道会按整条横断面最低的限速（辅路）算，主路车到 80 km/h 时换不进去
  const edgeKmh = Array.from(lane, (l, i) => {
    const p = partOfEdge(i);
    return laneSpeeds && p !== undefined ? laneSpeeds[p]! : speedKmh;
  });
  // 组合路段里快速路、高速公路、主路幅上的车道不走自行车，其余幅（辅路）按自己的等级走
  const partSections = isCombinedSectionId(seg.crossSectionId)
    ? parseCombinedSectionId(seg.crossSectionId)!.parts.map((p) => network.getCrossSection(p.crossSectionId)!)
    : null;
  const noBike = (c: CrossSection) => isExpresswayOrHighway(c.roadClass) || c.roadClass === 'ramp' || isMainSection(c.id);
  const noBikeOf = (i: number): boolean => {
    const p = partOfEdge(i);
    return partSections !== null && p !== undefined && noBike(partSections[p]!);
  };
  const edgeBan = Array.from(lane, (_, i) => banOf(i) | (noBikeOf(i) ? BIKE_TYPES : 0));
  // 各幅都禁的车型（不是组合路段时就是路段的限行）：有一幅能骑自行车，这条路段就有自行车边
  const banned = partBans ? partBans.reduce((m, b) => m & b, ~0) : (seg.bannedVehicleTypes ?? 0);
  // 快速路主路以外均设非机动车道（GB/T 51328 第 10.3.2 条），快速路、高速公路、匝道禁止非机动车（GB 51038 第 6.13 节）；主辅路的主路不设非机动车道，自行车走辅路
  const bikeTypes = options.bikes && (partSections ? !partSections.every(noBike) : !noBike(cs)) ? BIKE_TYPES & ~banned : 0;
  const mixed = new Uint8Array(total);
  if (bikeTypes !== 0) {
    for (const forward of [true, false]) {
      const dir = forward ? 'forward' : 'backward';
      if (geom.lanes.some((l) => l.use === 'bike' && l.direction === dir)) continue;
      // 元素从左到右排列：forward 车道最右是元素序号最大的，backward 相反；附加车道和变宽点处收掉、新增的车道不算，
      // 否则混行车道在变宽点前后接不上
      let best = -1;
      for (let i = 0; i < n; i++) {
        if (direction[i] !== (forward ? DIR_FORWARD : DIR_BACKWARD) || auxOf.has(lane[i]!) || trOf.has(lane[i]!)) continue;
        if (best < 0 || (elementOf[i]! > elementOf[best]!) === forward) best = i;
      }
      if (best < 0 || (edgeBan[best]! & BIKE_TYPES) !== 0) continue;
      mixed[best] = 1;
      const z = zoneOf(best);
      if (z >= 0) mixed[z] = 1;
    }
  }
  const speed = speedKmh / 3.6;
  const maxGrade = climbGradeLimit(network, seg);
  // 附加车道和变宽点收掉、新增的车道在渐变段里横向偏移，折线转角处的外接圆半径很小，会把直路算成急弯，所以不算
  const comfort = edgePaths.map((p, i) => {
    if (i < n && (auxOf.has(lane[i]!) || trOf.has(lane[i]!))) return null;
    const own = edgeKmh[i]! / 3.6;
    const speeds = combinedSpeeds(comfortSamples(p, own, maxGrade));
    return speeds.some((v) => v < own) ? speeds : null;
  });
  return {
    segment: sid,
    start: seg.start,
    end: seg.end,
    speed,
    speedOther: Math.min(speedKmh, seg.otherSpeedLimitKmh ?? Infinity) / 3.6,
    edgeSpeed: Float64Array.from(edgeKmh, (k) => k / 3.6),
    edgeSpeedOther: Float64Array.from(edgeKmh, (k) => Math.min(k, seg.otherSpeedLimitKmh ?? Infinity) / 3.6),
    edgeTypes: Uint8Array.from(edgeBan, (b) => MOTOR_TYPES & ~b),
    bikeTypes,
    mixed,
    bike: buildBikeLanes(sid, seg.start, seg.end, bikeTypes !== 0 ? geom.lanes.filter((l) => l.use === 'bike' && !(partSections && partOf![l.laneIndex] !== undefined && noBike(partSections[partOf![l.laneIndex]!]!)) && ((partBans && partOf![l.laneIndex] !== undefined ? partBans[partOf![l.laneIndex]!]! : banned) & BIKE_TYPES) === 0) : [], geom.lanes.length),
    classRank: ROAD_CLASS_RANK[cs.roadClass],
    ring: seg.ring !== undefined,
    byLane,
    byLaneZone,
    zone,
    zoneLinks,
    entryS,
    count: total,
    keys,
    lane,
    direction,
    fromNode,
    toNode,
    left,
    right,
    solidStart,
    noChangeFrom,
    noChangeTo,
    changeFrom,
    laneEnd,
    aux: isAux,
    paths,
    comfort,
  };
}

function buildBikeLanes(
  sid: SegmentId,
  start: NodeId,
  end: NodeId,
  lanes: readonly { laneIndex: number; direction: string; width: number; path: Polyline3 }[],
  laneCount: number,
): BikeLanePart {
  const byLane = new Int32Array(laneCount).fill(-1);
  const columns = new Int32Array(laneCount);
  const builder = new PathBlockBuilder();
  const keys: string[] = [];
  const lane: number[] = [];
  const column: number[] = [];
  const direction: number[] = [];
  const fromNode: number[] = [];
  const toNode: number[] = [];
  for (const l of lanes) {
    const forward = l.direction === 'forward';
    const k = columnCount(l.width);
    byLane[l.laneIndex] = keys.length;
    columns[l.laneIndex] = k;
    for (let c = 0; c < k; c++) {
      const offset = k === 1 ? 0 : columnOffset(l.width, k, c);
      builder.add(shiftPath(l.path, offset, offset));
      keys.push(laneKey(columnRef({ segment: sid, laneIndex: l.laneIndex }, c)));
      lane.push(l.laneIndex);
      column.push(c);
      direction.push(forward ? DIR_FORWARD : DIR_BACKWARD);
      fromNode.push(forward ? start : end);
      toNode.push(forward ? end : start);
    }
  }
  return {
    byLane,
    columns,
    count: keys.length,
    keys,
    lane: Int32Array.from(lane),
    column: Int32Array.from(column),
    direction: Uint8Array.from(direction),
    fromNode: Int32Array.from(fromNode),
    toNode: Int32Array.from(toNode),
    paths: builder.build(),
  };
}

/** 路径上第 a … b 个点（含两端），弧长从 0 起。 */
function slicePath(p: Polyline3, a: number, b: number): Polyline3 {
  const base = p.lengths[a]!;
  return { points: p.points.slice(a, b + 1), lengths: p.lengths.slice(a, b + 1).map((s) => s - base) };
}

/** 只有路口才有冲突车流，进口车道末端需要实线区；2 条臂的折角和断面过渡、分合流节点、分幅点没有。 */
function hasSolidZone(j: JunctionGeometry | undefined): boolean {
  return j !== undefined && isIntersection(j);
}
