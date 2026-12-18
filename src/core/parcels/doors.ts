import { isGroundRoad } from '../blocks/groundRoad';
import type { Block } from '../blocks/types';
import type { GeometryCache } from '../geometry/GeometryCache';
import { isIntersection, type MarkingKind, type SegmentEnd, type SegmentGeometry } from '../geometry/types';
import { cumulativeLengths, pointAtLength, projectOnPolyline } from '../math/polyline';
import type { Vec2 } from '../math/types';
import { parseCombinedSectionId } from '../network/combinedSection';
import type { LaneDirection, NodeId, RoadClass, SegmentId } from '../network/types';
import { type FrontageEdge, roadKeepOutMargin } from './massing';
import type { ParcelCache } from './ParcelCache';
import { KeepOutChecker, roadKeepOuts } from './roadKeepOut';
import type { DoorKind, LandUse, Parcel, ParcelMarker } from './types';

// 地块的门（docs/design/zoning.md"门"）：每个已规划地块一个车行门、一个人行门，开在地块临路的红线上。
// 标记点上没有 doors 字段时按规则自动开；玩家拖过以后全部门按平面点记在标记点上，每次按地块现在的临路边重新落位。
// 断头路伸进地块时，断头就是这个地块的车行门（按普通路口处理，不在路段中间开门）。门的位置每次由路网、街坊和标记点算出，不缓存。

/** 地块边的中点离街坊红线不超过这么远（米）就算临路的边；切分线上的边不临路。 */
const FRONTAGE_TOLERANCE = 0.05;
/** 自动开门沿临路边取候选点的间距（米）。 */
const SAMPLE_STEP = 2;
/** 门离一段临路边两端至少这么远（米）：两端是路口转角或切分线。 */
const END_CLEARANCE = 4;
/** 玩家拖门、读存档里的门时，离临路边超过这么远（米）就落不上。 */
export const DOOR_SNAP = 15;
/** 沿路找路口最多找这么远（米）：最大的距离要求是 100 m。 */
const MAX_WALK = 150;
/** 断头路端点往外探这么远（米）判断伸进了哪个地块：街坊红线在断头处取端口横线。 */
const DEAD_END_PROBE = 2;
/** 自动开的人行门离车行门最多算这么远（米）：更远不再更好，改取临路边中段。 */
const PEDESTRIAN_SPREAD = 40;
/** 没有路口要检查时的余量（米），比较候选点用。 */
const NO_JUNCTION_SLACK = 1000;

const STOP_KINDS: ReadonlySet<MarkingKind> = new Set(['stop-line', 'yield-line', 'stop-sign-line']);
/** 干路：主干路、次干路；快速路的地面辅路路口按干路口算。 */
const TRUNK: ReadonlySet<RoadClass> = new Set(['arterial', 'collector', 'expressway']);
/** 能开车行门的道路等级：支路、次干路（主干路不开车行门，docs/design/zoning.md"门"）。 */
const VEHICLE_CLASSES: ReadonlySet<RoadClass> = new Set(['local', 'collector']);
/** 不开任何门的道路等级。 */
const NO_DOOR_CLASSES: ReadonlySet<RoadClass> = new Set(['expressway', 'highway', 'ramp']);
/** 有地下车库的用地性质：车行门就是车库出入口（docs/design/zoning.md"停车"）；办公、工业是普通大门。 */
const GARAGE_USES: ReadonlySet<LandUse> = new Set(['residential', 'commercial', 'mixed', 'public']);

/** 沿街底商算临街的道路等级：次干路、支路。 */
const SHOP_CLASSES: ReadonlySet<RoadClass> = new Set(['local', 'collector']);

/** 这种用地的车行门是地下车库出入口（画成坡道入口），否则是普通大门。 */
export function hasGarage(use: LandUse): boolean {
  return GARAGE_USES.has(use);
}

/** 一项离路口距离的检查（CJJ 152 第 4.2.17 条）。 */
export interface DoorCheck {
  /** 路口节点。 */
  readonly node: NodeId;
  /** 门到这个路口停止线的距离（沿路中心线，米）。 */
  readonly distance: number;
  /** 规范要求的最小距离（米）。 */
  readonly required: number;
  /** 路口有没有干路（主干路、次干路、快速路）。 */
  readonly trunk: boolean;
}

/**
 * 落在地图上的一个门。kind 为 'road' 是断头路成的门：point 是断头端点，direction 是驶向断头的方向。
 * 车行门、人行门的 point 在地块红线上，direction 是门一侧的行驶方向（右进右出只用这个方向的最右车道）。
 */
export interface PlacedDoor {
  readonly kind: DoorKind | 'road';
  readonly point: Vec2;
  /** 门临的路段。 */
  readonly segment: SegmentId;
  readonly direction: LaneDirection;
  /** 门一侧那幅路的等级（组合路段取临地块的那一幅）。 */
  readonly roadClass: RoadClass;
  /** 从地块指向道路的单位向量（画门用）。 */
  readonly outward: Vec2;
  /** 按规则自动开的（不是存在标记点上的）。 */
  readonly auto: boolean;
  /** 断头路成的门：断头节点。 */
  readonly node?: NodeId;
  /** 车行门离路口距离的检查；人行门、断头路门为空。 */
  readonly checks: readonly DoorCheck[];
}

export interface ParcelDoors {
  readonly parcel: Parcel;
  readonly marker: ParcelMarker;
  /** 先是存在标记点上（或自动开）的车行门、人行门，按标记点里的顺序；最后是断头路成的门。 */
  readonly doors: readonly PlacedDoor[];
  /** 临次干路、支路的红线总长（米）；只在开了沿街底商时计算，否则为 0（出行计划算底商面积用）。 */
  readonly shopFrontage: number;
  /** 临次干路、支路的红线线段；只在开了沿街底商时有（体块建筑挑出临街楼栋、底层画商店用）。 */
  readonly shopEdges: readonly (readonly [Vec2, Vec2])[];
  /** 全部临路边和所临道路等级（体块建筑按道路等级退让用）。 */
  readonly frontage: readonly FrontageEdge[];
}

/** 一段临路边：沿同一条路段、同一侧的红线折线。 */
interface Run {
  readonly segment: SegmentId;
  readonly geo: SegmentGeometry;
  readonly direction: LaneDirection;
  readonly roadClass: RoadClass;
  readonly points: readonly Vec2[];
  readonly cum: readonly number[];
  readonly length: number;
}

/** 临路边所临的路段和一侧。 */
interface Side {
  readonly road: Road;
  readonly direction: LaneDirection;
}

interface Road {
  readonly segment: SegmentId;
  readonly geo: SegmentGeometry;
  readonly pts: readonly Vec2[];
  readonly cum: readonly number[];
}

/** 门里不满足距离要求的检查。 */
export function failedChecks(door: PlacedDoor): DoorCheck[] {
  return door.checks.filter((c) => c.distance < c.required);
}

/** 不满足距离要求时给玩家的提示（一项检查一句）。 */
export function doorWarnings(door: PlacedDoor): string[] {
  return failedChecks(door).map((c) => `车行门距路口停止线 ${Math.round(c.distance)} m，${requirementText(door.roadClass, c.trunk)}（CJJ 152 第 4.2.17 条）`);
}

function requirementText(cls: RoadClass, trunk: boolean): string {
  if (cls === 'arterial') return '主干路上要 ≥ 100 m';
  if (cls === 'collector') return '次干路上要 ≥ 80 m';
  return trunk ? '支路上距干路口要 ≥ 50 m' : '支路上距支路口要 ≥ 30 m';
}

/** 门开在 cls 等级的路上，离 trunk（是否干路口）路口停止线的最小距离（米）。 */
export function requiredGap(cls: RoadClass, trunk: boolean): number {
  if (cls === 'arterial') return 100;
  if (cls === 'collector') return 80;
  return trunk ? 50 : 30;
}

/**
 * 算地块的门：路网、街坊、地块缓存都按当前状态。一次计算里缓存停止线和道路等级，
 * 全部已规划地块一起算时用 all()。
 */
export class DoorPlanner {
  private readonly stops = new Map<string, number>();
  private readonly roads = new Map<SegmentId, Road | null>();
  private deadEnds: Map<Parcel, { node: NodeId; segment: SegmentId; end: SegmentEnd; point: Vec2; out: Vec2 }[]> | null = null;
  private readonly blockers = new Map<Parcel, KeepOutChecker>();

  constructor(
    readonly parcels: ParcelCache,
    readonly geometry: GeometryCache,
  ) {}

  /** 全部已规划地块的门，地块按 ParcelCache.all 的顺序。 */
  all(): ParcelDoors[] {
    if (this.parcels.network.parcelData.markerCount === 0) return [];
    const out: ParcelDoors[] = [];
    for (const parcel of this.parcels.all()) {
      const d = this.of(parcel);
      if (d) out.push(d);
    }
    return out;
  }

  /** 地块临次干路、支路的红线总长（米）：沿街底商的商店面积按它算。 */
  shopFrontage(parcel: Parcel): number {
    const block = this.parcels.blocks.getBlock(parcel.blockKey)!;
    return this.runs(parcel, block).reduce((s, r) => s + (SHOP_CLASSES.has(r.roadClass) ? r.length : 0), 0);
  }

  /** 一个地块的门；未规划的地块为 null。 */
  of(parcel: Parcel): ParcelDoors | null {
    const marker = this.parcels.markersIn(parcel)[0];
    if (!marker) return null;
    const block = this.parcels.blocks.getBlock(parcel.blockKey)!;
    const runs = this.runs(parcel, block);
    const arterialOk = isFireStation(marker);
    const doors: PlacedDoor[] = [];
    const stored = marker.doors ?? [];
    for (const d of stored) {
      if (d.kind === 'vehicle' && marker.use === 'green') continue;
      const placed = this.snap(runs, d.kind, d, DOOR_SNAP, false, arterialOk, this.keepOutsOf(parcel), marker.use, marker.height);
      if (placed) doors.push(placed);
    }
    const deadEnds = this.deadEndsOf(parcel);
    // 绿地只开人行门；存着的门一个也落不上（路改了）时这一种按规则重新开；断头路伸进来时断头就是车行门，不再自动开
    const hasVehicle = marker.use === 'green' || doors.some((d) => d.kind === 'vehicle') || deadEnds.length > 0;
    const keep = this.keepOutsOf(parcel);
    const vehicle = hasVehicle ? null : this.autoVehicle(runs, arterialOk, keep, marker.use, marker.height);
    if (vehicle) doors.push(vehicle);
    if (!doors.some((d) => d.kind === 'pedestrian')) {
      const anchor = doors.find((d) => d.kind === 'vehicle')?.point ?? deadEnds[0]?.point ?? null;
      const ped = this.autoPedestrian(runs, anchor, doors.find((d) => d.kind === 'vehicle')?.segment ?? null, keep, marker.use, marker.height);
      if (ped) doors.push(ped);
    }
    for (const e of deadEnds) {
      doors.push({
        kind: 'road',
        point: e.point,
        segment: e.segment,
        direction: e.end === 'end' ? 'forward' : 'backward',
        roadClass: this.classOf(e.segment, null),
        outward: { x: -e.out.x, y: -e.out.y },
        auto: true,
        node: e.node,
        checks: [],
      });
    }
    const shopRuns = marker.shops ? runs.filter((r) => SHOP_CLASSES.has(r.roadClass)) : [];
    const shopEdges = shopRuns.flatMap((r) => r.points.slice(1).map((q, i): readonly [Vec2, Vec2] => [r.points[i]!, q]));
    const frontage = runs.flatMap((r) => r.points.slice(1).map((q, i): FrontageEdge => ({ a: r.points[i]!, b: q, roadClass: r.roadClass })));
    return { parcel, marker, doors, shopFrontage: shopRuns.reduce((sum, r) => sum + r.length, 0), shopEdges, frontage };
  }

  /** p 附近 maxDistance 以内、地块临路边上能开 kind 门的最近点；落不上为 null。拖门预览和提交用。 */
  place(parcel: Parcel, kind: DoorKind, p: Vec2, maxDistance: number): PlacedDoor | null {
    const block = this.parcels.blocks.getBlock(parcel.blockKey)!;
    const marker = this.parcels.markersIn(parcel)[0];
    return this.snap(this.runs(parcel, block), kind, p, maxDistance, false, isFireStation(marker), this.keepOutsOf(parcel), marker?.use ?? 'public', marker?.height ?? 0);
  }

  /** 地块附近不参与围合的道路投影的点查询（按地块缓存）。 */
  private keepOutsOf(parcel: Parcel): KeepOutChecker {
    let keep = this.blockers.get(parcel);
    if (!keep) {
      keep = new KeepOutChecker(roadKeepOuts(this.parcels.network, this.geometry, parcel.bounds));
      this.blockers.set(parcel, keep);
    }
    return keep;
  }

  private snap(runs: readonly Run[], kind: DoorKind, p: Vec2, maxDistance: number, auto: boolean, arterialOk: boolean, keep: KeepOutChecker, use: LandUse, height: number): PlacedDoor | null {
    let best: { run: Run; s: number; d: number } | null = null;
    for (const run of runs) {
      if (!this.allows(run, kind, arterialOk)) continue;
      const proj = projectOnPolyline(run.points, run.cum, p);
      const hit = this.nearestClear(run, clampOnRun(run, proj.s), keep, roadKeepOutMargin(use, height, run.roadClass));
      if (!hit) continue;
      const d = Math.hypot(hit.point.x - p.x, hit.point.y - p.y);
      if (d > maxDistance || (best && d >= best.d)) continue;
      best = { run, s: hit.s, d };
    }
    return best ? this.door(best.run, best.s, kind, auto) : null;
  }

  /** 临路边上 s 附近最近的不在道路投影退让范围内的点（s 处可以就用 s，否则沿路每米找）。 */
  private nearestClear(run: Run, s0: number, keep: KeepOutChecker, margin: number): { s: number; point: Vec2 } | null {
    const lo = run.length <= 2 * END_CLEARANCE ? run.length / 2 : END_CLEARANCE;
    const hi = run.length <= 2 * END_CLEARANCE ? run.length / 2 : run.length - END_CLEARANCE;
    const at = (s: number) => pointAtLength(run.points, run.cum, s).point;
    const q0 = at(s0);
    if (keep.clear(q0, margin)) return { s: s0, point: q0 };
    for (let step = 1; s0 - step >= lo || s0 + step <= hi; step++) {
      for (const s of [s0 - step, s0 + step]) {
        if (s < lo || s > hi) continue;
        const q = at(s);
        if (keep.clear(q, margin)) return { s, point: q };
      }
    }
    return null;
  }

  private autoVehicle(runs: readonly Run[], arterialOk: boolean, keep: KeepOutChecker, use: LandUse, height: number): PlacedDoor | null {
    let best: { door: PlacedDoor; key: number[] } | null = null;
    for (const run of runs) {
      if (!this.allows(run, 'vehicle', arterialOk)) continue;
      const margin = roadKeepOutMargin(use, height, run.roadClass);
      for (const s of samples(run)) {
        if (!keep.clear(pointAtLength(run.points, run.cum, s).point, margin)) continue;
        const door = this.door(run, s, 'vehicle', true);
        const slack = Math.min(NO_JUNCTION_SLACK, ...door.checks.map((c) => c.distance - c.required));
        // 先要满足距离要求，再优先支路，再离路口远
        const key = [slack >= 0 ? 0 : 1, run.roadClass === 'local' ? 0 : 1, -slack];
        if (!best || lessThan(key, best.key)) best = { door, key };
      }
    }
    return best?.door ?? null;
  }

  private autoPedestrian(runs: readonly Run[], anchor: Vec2 | null, anchorSegment: SegmentId | null, keep: KeepOutChecker, use: LandUse, height: number): PlacedDoor | null {
    let best: { run: Run; s: number; key: number[] } | null = null;
    for (const run of runs) {
      if (!this.allows(run, 'pedestrian', false)) continue;
      const margin = roadKeepOutMargin(use, height, run.roadClass);
      for (const s of samples(run)) {
        const q = pointAtLength(run.points, run.cum, s).point;
        if (!keep.clear(q, margin)) continue;
        const spread = anchor ? Math.min(PEDESTRIAN_SPREAD, Math.hypot(q.x - anchor.x, q.y - anchor.y)) : 0;
        // 优先开在车行门以外的路上、离车行门远些，再优先支路、临路边中段
        const key = [run.segment === anchorSegment ? 1 : 0, -spread, CLASS_RANK[run.roadClass], Math.abs(s - run.length / 2)];
        if (!best || lessThan(key, best.key)) best = { run, s, key };
      }
    }
    return best ? this.door(best.run, best.s, 'pedestrian', true) : null;
  }

  /** arterialOk：消防站可以在主干路上开车行门（docs/design/zoning.md"门"）。 */
  private allows(run: Run, kind: DoorKind, arterialOk: boolean): boolean {
    if (NO_DOOR_CLASSES.has(run.roadClass)) return false;
    if (kind === 'pedestrian') return true;
    return (VEHICLE_CLASSES.has(run.roadClass) || (arterialOk && run.roadClass === 'arterial')) && run.geo.lanes.some((l) => l.direction === run.direction && l.use === 'car');
  }

  private door(run: Run, s: number, kind: DoorKind, auto: boolean): PlacedDoor {
    const point = pointAtLength(run.points, run.cum, s).point;
    const road = this.road(run.segment)!;
    const proj = projectOnPolyline(road.pts, road.cum, point);
    const len = Math.hypot(proj.point.x - point.x, proj.point.y - point.y);
    const outward = len > 1e-9 ? { x: (proj.point.x - point.x) / len, y: (proj.point.y - point.y) / len } : { x: 0, y: 0 };
    const station = road.geo.stations[0]! + proj.s;
    return {
      kind,
      point,
      segment: run.segment,
      direction: run.direction,
      roadClass: run.roadClass,
      outward,
      auto,
      checks: kind === 'vehicle' ? this.checks(run.segment, station, run.roadClass) : [],
    };
  }

  /** 门在路段 segment 的 station（从 start 节点量的弧长）处：两个方向上最近的平面路口，延续节点穿过去接着找。 */
  private checks(segment: SegmentId, station: number, cls: RoadClass): DoorCheck[] {
    const out: DoorCheck[] = [];
    for (const toward of ['start', 'end'] as const) this.walk(segment, station, toward, 0, cls, out, 0);
    return out;
  }

  private walk(segment: SegmentId, station: number, toward: SegmentEnd, acc: number, cls: RoadClass, out: DoorCheck[], depth: number): void {
    const seg = this.parcels.network.getSegment(segment);
    const geo = this.geometry.getSegment(segment);
    if (!seg || !geo || depth > 20) return;
    const node = toward === 'start' ? seg.start : seg.end;
    const j = this.geometry.getJunction(node);
    if (!j) return;
    if (isIntersection(j)) {
      const trunk = j.arms.some((a) => TRUNK.has(this.classOf(a.segmentId, null)));
      out.push({ node, distance: acc + Math.abs(station - this.stopStation(segment, geo, toward)), required: requiredGap(cls, trunk), trunk });
      return;
    }
    if (j.arms.length !== 2) return;
    const reach = acc + (toward === 'start' ? station : geo.length - station);
    if (reach > MAX_WALK) return;
    const next = j.arms.find((a) => !(a.segmentId === segment && a.end === toward))!;
    const nextGeo = this.geometry.getSegment(next.segmentId);
    if (!nextGeo) return;
    this.walk(next.segmentId, next.end === 'start' ? 0 : nextGeo.length, next.end === 'start' ? 'end' : 'start', reach, cls, out, depth + 1);
  }

  /** 路段靠 toward 一端的停止线（含让行线）在中心线上的弧长；没有时取路段裁剪后的端点。 */
  private stopStation(segment: SegmentId, geo: SegmentGeometry, toward: SegmentEnd): number {
    const key = `${segment}${toward}`;
    const hit = this.stops.get(key);
    if (hit !== undefined) return hit;
    const road = this.road(segment)!;
    const half = geo.length / 2;
    let best = toward === 'start' ? geo.stations[0]! : geo.stations[geo.stations.length - 1]!;
    let found = false;
    for (const m of geo.markings) {
      if (!STOP_KINDS.has(m.kind)) continue;
      const a = m.points[0]!;
      const b = m.points[m.points.length - 1]!;
      const st = geo.stations[0]! + projectOnPolyline(road.pts, road.cum, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }).s;
      if (toward === 'start' ? st >= half : st <= half) continue;
      // 同一端有几条（停止线、让行线）时取离路口最远的一条
      if (!found || (toward === 'start' ? st > best : st < best)) best = st;
      found = true;
    }
    this.stops.set(key, best);
    return best;
  }

  /** 地块的临路边：地块轮廓上落在街坊红线上的边，按最近的边界路段和所在一侧分段。 */
  private runs(parcel: Parcel, block: Block): Run[] {
    const redLines = [block.polygon, ...block.holes];
    const roads: Road[] = [];
    const seen = new Set<SegmentId>();
    for (const e of [...block.boundary, ...block.holeBoundaries.flat()]) {
      if (seen.has(e.segmentId)) continue;
      seen.add(e.segmentId);
      const r = this.road(e.segmentId);
      if (r) roads.push(r);
    }
    const out: Run[] = [];
    for (const ring of [parcel.polygon, ...parcel.holes]) {
      const n = ring.length;
      const labels: (Side | null)[] = [];
      for (let i = 0; i < n; i++) {
        const a = ring[i]!;
        const b = ring[(i + 1) % n]!;
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        labels.push(onRings(mid, redLines) ? nearestRoad(roads, mid) : null);
      }
      const same = (i: number, k: number) => {
        const x = labels[i] as Side | null;
        const y = labels[k] as Side | null;
        return x === null ? y === null : y !== null && x.road === y.road && x.direction === y.direction;
      };
      let start = labels.findIndex((_, i) => !same(i, (i + n - 1) % n));
      if (start < 0) start = 0;
      for (let k = 0; k < n; ) {
        const i = (start + k) % n;
        let len = 1;
        while (k + len < n && same(i, (i + len) % n)) len++;
        const label = labels[i];
        if (label) {
          const points: Vec2[] = [];
          for (let t = 0; t <= len; t++) points.push(ring[(i + t) % n]!);
          const cum = cumulativeLengths(points);
          out.push({
            segment: label.road.segment,
            geo: label.road.geo,
            direction: label.direction,
            roadClass: this.classOf(label.road.segment, label.direction),
            points,
            cum,
            length: cum[cum.length - 1]!,
          });
        }
        k += len;
      }
    }
    return out;
  }

  /** 路段的道路等级；组合路段给了 side 时取临这一侧（forward 在右）的那一幅。 */
  private classOf(segment: SegmentId, side: LaneDirection | null): RoadClass {
    const net = this.parcels.network;
    const seg = net.getSegment(segment)!;
    const parts = side ? parseCombinedSectionId(seg.crossSectionId)?.parts : undefined;
    if (parts) return net.getCrossSection(parts[side === 'forward' ? parts.length - 1 : 0]!.crossSectionId)!.roadClass;
    return net.getCrossSection(seg.crossSectionId)!.roadClass;
  }

  private road(segment: SegmentId): Road | null {
    let r = this.roads.get(segment);
    if (r !== undefined) return r;
    const geo = this.geometry.getSegment(segment);
    if (geo && geo.centerline.points.length >= 2) {
      const pts = geo.centerline.points.map((p) => ({ x: p.x, y: p.y }));
      r = { segment, geo, pts, cum: cumulativeLengths(pts) };
    } else r = null;
    this.roads.set(segment, r);
    return r;
  }

  /** 伸进地块的断头路：地面路段的断头端点往外探 DEAD_END_PROBE 落在已规划地块里。 */
  private deadEndsOf(parcel: Parcel): { node: NodeId; segment: SegmentId; end: SegmentEnd; point: Vec2; out: Vec2 }[] {
    if (!this.deadEnds) {
      this.deadEnds = new Map();
      const net = this.parcels.network;
      for (const id of net.nodeIds()) {
        const node = net.getNode(id)!;
        if (node.segments.length !== 1) continue;
        const sid = node.segments[0]!;
        const seg = net.getSegment(sid)!;
        if (!isGroundRoad(net, seg)) continue;
        const road = this.road(sid);
        if (!road) continue;
        const end: SegmentEnd = seg.end === id ? 'end' : 'start';
        const s = end === 'end' ? road.cum[road.cum.length - 1]! : 0;
        const at = pointAtLength(road.pts, road.cum, s);
        const out = end === 'end' ? at.tangent : { x: -at.tangent.x, y: -at.tangent.y };
        const probe = { x: at.point.x + out.x * DEAD_END_PROBE, y: at.point.y + out.y * DEAD_END_PROBE };
        const p = this.parcels.parcelAt(probe);
        if (!p) continue;
        let list = this.deadEnds.get(p);
        if (!list) this.deadEnds.set(p, (list = []));
        list.push({ node: id, segment: sid, end, point: at.point, out });
      }
    }
    return this.deadEnds.get(parcel) ?? [];
  }
}

function isFireStation(marker: ParcelMarker | undefined): boolean {
  return marker?.facility?.kind === 'fire';
}

const CLASS_RANK: Readonly<Record<RoadClass, number>> = { local: 0, collector: 1, arterial: 2, expressway: 3, highway: 4, ramp: 5 };

/** 临路边上的候选点：离两端 END_CLEARANCE 以外每 SAMPLE_STEP 一个；太短时取中点。 */
function samples(run: Run): number[] {
  if (run.length <= 2 * END_CLEARANCE) return [run.length / 2];
  const out: number[] = [];
  for (let s = END_CLEARANCE; s <= run.length - END_CLEARANCE; s += SAMPLE_STEP) out.push(s);
  return out;
}

function clampOnRun(run: Run, s: number): number {
  if (run.length <= 2 * END_CLEARANCE) return run.length / 2;
  return Math.min(Math.max(s, END_CLEARANCE), run.length - END_CLEARANCE);
}

function lessThan(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i]! < b[i]!;
  return false;
}

function onRings(p: Vec2, rings: readonly (readonly Vec2[])[]): boolean {
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const a = ring[i]!;
      const b = ring[(i + 1) % ring.length]!;
      if (distanceToSegment(p, a, b) <= FRONTAGE_TOLERANCE) return true;
    }
  }
  return false;
}

/** 离 p 最近的路段中心线，和 p 在它的哪一侧（右侧是 forward 车道一侧）。 */
function nearestRoad(roads: readonly Road[], p: Vec2): Side | null {
  let best: { road: Road; direction: LaneDirection; d: number } | null = null;
  for (const road of roads) {
    const proj = projectOnPolyline(road.pts, road.cum, p);
    if (best && proj.distance >= best.d) continue;
    const t = pointAtLength(road.pts, road.cum, proj.s).tangent;
    const cross = t.x * (p.y - proj.point.y) - t.y * (p.x - proj.point.x);
    best = { road, direction: cross < 0 ? 'forward' : 'backward', d: proj.distance };
  }
  return best;
}

function distanceToSegment(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const l2 = dx * dx + dy * dy;
  const t = l2 > 0 ? Math.min(1, Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  return Math.hypot(a.x + dx * t - p.x, a.y + dy * t - p.y);
}
