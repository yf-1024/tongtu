import { type CubicBezier, reverseBezier, straightBezier } from '../math/bezier';
import type { Vec2 } from '../math/types';
import { type TangentCandidate, type TangentShape, pickTangentCandidate, tangentCandidates } from '../math/tangentPath';
import { scale } from '../math/vec';
import { type Changeset, combineChangesets } from '../commands/Changeset';
import { outgoingTangent } from '../snapping/roadWalk';
import { type RampCode, rampCurveRadius } from './alignment';
import { bypassObstacles } from './bypassObstacles';
import { planCollectorLane } from './collectorLane';
import { planSetJunctionControl } from './controlOperations';
import { totalWidth } from './crossSections';
import { type AddRoadRequest, type SnapTarget, findSnap, planAddRoad } from './operations';
import { layoutParallel, planParallelRoads } from './parallelRoad';
import { type PlanBase, extendBase } from './planBase';
import { planConnectRamp } from './rampConnect';
import { rampCodeOf, targetSegments } from './rampCode';
import type { RampPoint, RampStroke } from './rampPath';
import { planRamp } from './rampPlan';
import { type RampSite, checkRampSite, findRampSite, rampDrawStart } from './rampSite';
import type { RampKind, RampLaneSetting } from './rampTypes';
import { MIN_SEGMENT_LENGTH } from './rules';
import type { JunctionControl, NodeId, SegmentId } from './types';

// 立交的逐步搭建（M5-P192 立交模板、立交样例场景共用）：每一步按修路笔（RampPen）的同一套调用规划一条匝道、集散车道、
// 单行路或路口控制，在"路网 + 前面各步的变更集"上规划，结果合成一个变更集，整座立交一条撤销记录。

/** 某一步规划失败：label 是这一步修的是什么（"出口""环形匝道"）。 */
export class BuildStepError extends Error {
  constructor(
    readonly label: string,
    readonly errors: readonly string[],
  ) {
    super(`${label}：${errors.join('；')}`);
  }
}

export interface RampOpts {
  /** 匝道横断面，缺省 ramp-1-8m。 */
  readonly cs?: string;
  /** 匝道设计速度（km/h），缺省按横断面预设。 */
  readonly speed?: number;
  /** 中间点（修路笔里放下的中间点，各带高程）。 */
  readonly via?: readonly RampPoint[];
  /** 锁定半径（修路笔的 R）。 */
  readonly radius?: number;
  /** 最后一笔选这种形状的候选；不给时用默认候选。绕行只用于连接匝道，出口、入口不求障碍。 */
  readonly shape?: TangentShape;
  /** 求线形的最小半径取极限值（修路笔的极限值候选）；缺省取一般值。 */
  readonly limit?: boolean;
  /** 最后一笔在远端的方向（沿绘制方向）；不给时远端是只连一条路的路端才带方向。 */
  readonly endDirection?: Vec2;
}

type Result = { readonly ok: true; readonly changeset: Changeset; readonly warnings: readonly string[] } | { readonly ok: false; readonly errors: readonly string[] };

/** 绕行候选要的障碍条件：这一笔两端高程、分合流处的主线路段。 */
interface BypassEnds {
  readonly startElevation: number;
  readonly endElevation: number;
  readonly attached: readonly SegmentId[];
}

/** 规范长度放不下时依次试的变速车道长度（米）。 */
const FALLBACK_LENGTHS = [800, 600, 400, 300, 250, 200, 160, 130, 100, 80, 60, 40];

/** 出口、入口请求里相同的几项：横断面、设计速度、所在侧、变速车道设定。 */
function rampTail(o: RampOpts, site: RampSite & { readonly lane?: RampLaneSetting }, cs: string) {
  return {
    crossSectionId: cs,
    ...(o.speed !== undefined ? { designSpeedKmh: o.speed } : {}),
    side: site.rightSide ? ('right' as const) : ('left' as const),
    ...(site.lane ? { lane: site.lane } : {}),
  };
}

export class InterchangeBuilder {
  /** 路网 + 已规划各步的变更集。 */
  base: PlanBase;
  /** 已规划各步合成的变更集；还没有规划任何一步时 null。 */
  changeset: Changeset | null = null;
  /** 各步的警告，前面标上是哪一步。 */
  readonly warnings: string[] = [];

  /** farElevation 给定时，出口、入口的远端只吸附这个高程上的道路（样例立交只接地面道路）；不给时不分高程。 */
  constructor(
    root: PlanBase,
    private readonly farElevation?: number,
  ) {
    this.base = root;
  }

  /** 当前进度：restore 退回到这里（下穿式出入口试多个位置时，放一个位置带警告就退回换下一个）。 */
  snapshot(): { base: PlanBase; changeset: Changeset | null; warnings: number } {
    return { base: this.base, changeset: this.changeset, warnings: this.warnings.length };
  }

  restore(s: { base: PlanBase; changeset: Changeset | null; warnings: number }): void {
    this.base = s.base;
    this.changeset = s.changeset;
    this.warnings.length = s.warnings;
  }

  private take<T extends Result>(label: string, r: T): Extract<T, { ok: true }> {
    if (!r.ok) throw new BuildStepError(label, r.errors);
    this.warnings.push(...r.warnings.map((w) => `${label}：${w}`));
    this.changeset = this.changeset ? combineChangesets(this.changeset, r.changeset) : r.changeset;
    this.base = extendBase(this.base, r.changeset);
    return r as Extract<T, { ok: true }>;
  }

  /** 修路笔放点时的分合流点：点在主线哪一侧就是哪一侧的出入口；吸到接缝等处时按 checkRampSite 给出的实际位置。 */
  private siteAt(label: string, p: Vec2, kind: RampKind, cs: string): RampSite & { readonly lane?: RampLaneSetting } {
    const site = findRampSite(this.base, p, 2);
    if (!site) throw new BuildStepError(label, ['附近没有能接出入口的主线']);
    const req = { kind, segmentId: site.segmentId, s: site.s, crossSectionId: cs, ...(site.rightSide ? {} : { side: 'left' as const }) };
    let check = checkRampSite(this.base, req);
    // 模板的位置是固定的：规范长度放不下时，取放得下的最长一档（短于规范只是建议），一档都放不下才报错
    let lane: RampLaneSetting | undefined;
    if (check.errors.length > 0) {
      const fit = FALLBACK_LENGTHS.map((length) => ({ length, check: checkRampSite(this.base, { ...req, lane: { length } }) })).find((x) => x.check.errors.length === 0);
      if (!fit) throw new BuildStepError(label, check.errors);
      check = fit.check;
      lane = { length: fit.length };
    }
    const at = check.at ? { ...site, position: check.at.position, tangent: check.at.tangent, elevation: check.at.elevation } : site;
    return lane ? { ...at, lane } : at;
  }

  /** 修路笔点在道路上的远端：0.5 m 内的节点或路段，路端（只连一条路段的节点）带进入这条路的方向。 */
  private farAt(label: string, q: Vec2): { target: SnapTarget; position: Vec2; elevation: number; into?: Vec2 } {
    const snap = findSnap(this.base, q, 0.5, this.farElevation);
    if (!snap) throw new BuildStepError(label, ['远端附近没有道路']);
    if (snap.target.kind !== 'node') return { target: snap.target, position: snap.position, elevation: snap.elevation };
    const node = this.base.getNode(snap.target.nodeId)!;
    const into = node.segments.length === 1 ? outgoingTangent(this.base, node.segments[0]!, node.id) : undefined;
    return { target: snap.target, position: node.position, elevation: node.elevation, ...(into ? { into } : {}) };
  }

  /** 与 RampPen.solvePath 相同：按两端相切求候选，按 shape 选。选绕行时才求障碍（其余候选与障碍无关，省掉这一步）。 */
  private solve(
    label: string,
    from: { position: Vec2; direction?: Vec2 | undefined },
    end: Vec2,
    endDirection: Vec2 | undefined,
    o: RampOpts,
    code: RampCode,
    bypass?: BypassEnds,
  ): TangentCandidate {
    const cs = this.base.getCrossSection(o.cs ?? 'ramp-1-8m')!;
    const limits = rampCurveRadius(o.speed ?? cs.speedLimitKmh, code);
    const minRadius = o.limit ? limits.limit : limits.general;
    const avoid =
      endDirection && o.shape === 'bypass' && bypass
        ? bypassObstacles(this.base, { start: from.position, end, ...bypass, width: totalWidth(cs), radius: o.radius ?? minRadius })
        : null;
    const list = tangentCandidates({
      start: from.position,
      ...(from.direction ? { startDirection: from.direction } : {}),
      end,
      ...(endDirection ? { endDirection } : {}),
      minRadius,
      floorRadius: totalWidth(cs) / 2 + 2,
      ...(o.radius !== undefined ? { radius: o.radius } : {}),
      minPieceLength: MIN_SEGMENT_LENGTH,
      ...(avoid ? { avoid } : {}),
    });
    const pick = endDirection && o.shape ? list.find((c) => c.shape === o.shape) : pickTangentCandidate(list);
    if (!pick) throw new BuildStepError(label, [`求不出线形${o.shape === 'bypass' ? '（绕不过已有匝道）' : ''}`]);
    return pick;
  }

  /** 连接匝道：修路笔选匝道横断面，点分流处主线 a、（中间点）、合流处主线 b。 */
  connect(label: string, a: Vec2, b: Vec2, o: RampOpts = {}): void {
    const cs = o.cs ?? 'ramp-1-8m';
    const exit = this.siteAt(label, a, 'exit', cs);
    const entry = this.siteAt(label, b, 'entry', cs);
    const start = rampDrawStart(this.base, exit, 'exit', cs)!;
    const end = rampDrawStart(this.base, entry, 'entry', cs)!;
    const code = rampCodeOf(this.base, [exit.segmentId, entry.segmentId]);
    const strokes: RampStroke[] = [];
    let from = { position: start.position, direction: start.direction, elevation: start.elevation };
    for (const q of o.via ?? []) {
      const c = this.solve(label, from, q.position, undefined, { ...o, shape: undefined }, code);
      strokes.push({ type: 'path', beziers: c.pieces, end: q });
      from = { position: q.position, direction: c.endDirection, elevation: q.elevation };
    }
    const last = this.solve(label, from, end.position, scale(end.direction, -1), o, code, {
      startElevation: from.elevation,
      endElevation: end.elevation,
      attached: [exit.segmentId, entry.segmentId],
    });
    this.take(
      label,
      planConnectRamp(this.base, {
        exitSegmentId: exit.segmentId,
        exitS: exit.s,
        // 与 RampPen 相同：合流位置传选点本身，不传 checkRampSite 调整后的位置
        entryPosition: findRampSite(this.base, b, 2)!.position,
        strokes,
        pieces: last.pieces,
        startElevation: from.elevation,
        endElevation: end.elevation,
        crossSectionId: cs,
        ...(o.speed !== undefined ? { designSpeedKmh: o.speed } : {}),
        exitSide: exit.rightSide ? 'right' : 'left',
        entrySide: entry.rightSide ? 'right' : 'left',
        ...(exit.lane ? { exitLane: exit.lane } : {}),
        ...(entry.lane ? { entryLane: entry.lane } : {}),
      }),
    );
  }

  /** 集散车道：修路笔选集散车道横断面，在同一主线右侧点分流点 a、合流点 b。 */
  collector(label: string, a: Vec2, b: Vec2, cs = 'cd-1'): void {
    const exit = findRampSite(this.base, a, 2);
    const entry = findRampSite(this.base, b, 2);
    if (!exit || !entry) throw new BuildStepError(label, ['两端找不到主线']);
    this.take(label, planCollectorLane(this.base, { exit, entry, crossSectionId: cs }));
  }

  /** 出口：修路笔点主线上的分流点 a、（中间点）、道路上的远端 far。 */
  exit(label: string, a: Vec2, far: Vec2, o: RampOpts = {}): void {
    const cs = o.cs ?? 'ramp-1-8m';
    const site = this.siteAt(label, a, 'exit', cs);
    const start = rampDrawStart(this.base, site, 'exit', cs)!;
    const end = this.farAt(label, far);
    const code = rampCodeOf(this.base, [site.segmentId, ...targetSegments(this.base, end.target)]);
    const strokes: RampStroke[] = [];
    let from = { position: start.position, direction: start.direction };
    for (const q of o.via ?? []) {
      const c = this.solve(label, from, q.position, undefined, { ...o, shape: undefined }, code);
      strokes.push({ type: 'path', beziers: c.pieces, end: q });
      from = { position: q.position, direction: c.endDirection };
    }
    strokes.push({ type: 'path', beziers: this.solve(label, from, end.position, o.endDirection ?? end.into, o, code).pieces });
    this.take(
      label,
      planRamp(this.base, {
        kind: 'exit',
        segmentId: site.segmentId,
        s: site.s,
        far: end.target,
        farElevation: end.elevation,
        strokes,
        ...rampTail(o, site, cs),
      }),
    );
  }

  /**
   * 入口：修路笔先点道路上的起点 far、（中间点，按从起点往合流点的顺序），最后点主线上的合流点 b。
   * 与 RampPen.entryRequest 相同：从起点按顺序求到合流点（最后一笔两端相切），再整串倒过来交给 planRamp。
   * o.endDirection 是起点处驶离 far 的方向。
   */
  entry(label: string, far: Vec2, b: Vec2, o: RampOpts = {}): void {
    const cs = o.cs ?? 'ramp-1-8m';
    const site = this.siteAt(label, b, 'entry', cs);
    const merge = rampDrawStart(this.base, site, 'entry', cs)!;
    const start = this.farAt(label, far);
    const code = rampCodeOf(this.base, [site.segmentId, ...targetSegments(this.base, start.target)]);
    const away = o.endDirection ?? (start.into ? scale(start.into, -1) : undefined);
    const via = o.via ?? [];
    let pieces: CubicBezier[][];
    if (via.length === 0) {
      pieces = [[...this.solve(label, merge, start.position, away ? scale(away, -1) : undefined, o, code).pieces]];
    } else {
      pieces = [];
      let from: { position: Vec2; direction?: Vec2 | undefined } = { position: start.position, direction: away };
      for (const q of via) {
        const c = this.solve(label, from, q.position, undefined, { ...o, shape: undefined }, code);
        pieces.push([...c.pieces]);
        from = { position: q.position, direction: c.endDirection };
      }
      pieces.push([...this.solve(label, from, merge.position, scale(merge.direction, -1), o, code).pieces]);
      // 倒成从合流点往起点的绘制顺序
      pieces = pieces.map((bz) => [...bz].reverse().map(reverseBezier)).reverse();
    }
    const ends = [...via].reverse();
    const strokes: RampStroke[] = pieces.map((bz, j) => ({ type: 'path', beziers: bz, ...(j < ends.length ? { end: ends[j]! } : {}) }));
    this.take(
      label,
      planRamp(this.base, {
        kind: 'entry',
        segmentId: site.segmentId,
        s: site.s,
        far: start.target,
        farElevation: start.elevation,
        strokes,
        ...rampTail(o, site, cs),
      }),
    );
  }

  /** 普通路（修路工具的一笔）。 */
  road(label: string, req: AddRoadRequest): void {
    this.take(label, planAddRoad(this.base, req));
  }

  /**
   * 一对单行路（平行修路）：从 from 直线修到 to，横断面 cs，红线间距 gap。返回各条路在 from 一端的位置（从左到右）；
   * 两条路在 to 一端落到已有道路上时自动合幅成一条臂。
   * 高程按两端实际位置取：空地两端取地面，farOnRoad 时 to 一端取被交路的路面；坡地上整对单行路贴地。
   */
  onewayPair(label: string, from: Vec2, to: Vec2, cs: string, gap: number, farOnRoad: boolean): Vec2[] {
    const section = this.base.getCrossSection(cs)!;
    const startElevation = this.base.ground.heightAt(from.x, from.y);
    const endElevation = farOnRoad ? (findSnap(this.base, to, 2)?.elevation ?? this.base.ground.heightAt(to.x, to.y)) : this.base.ground.heightAt(to.x, to.y);
    const roads = layoutParallel([section, section], gap).map((l) => ({ crossSectionId: cs, ...l }));
    this.take(
      label,
      planParallelRoads(this.base, {
        pieces: [straightBezier(from, to)],
        roads,
        startElevation,
        endElevation,
        ...(this.base.ground.flat ? {} : { profile: 'terrain' as const }),
      }),
    );
    const d = Math.hypot(to.x - from.x, to.y - from.y);
    // layoutParallel 的偏移向笔线右侧为正：右法向 (dy, −dx)
    return roads.map((l) => ({ x: from.x + (l.offset * (to.y - from.y)) / d + 0, y: from.y - (l.offset * (to.x - from.x)) / d + 0 }));
  }

  /** p 处 0.5 m 内的路口节点。 */
  nodeAt(label: string, p: Vec2): NodeId {
    const snap = findSnap(this.base, p, 0.5);
    if (snap?.target.kind !== 'node') throw new BuildStepError(label, ['这里没有形成路口']);
    return snap.target.nodeId;
  }

  /** 设定路口控制。 */
  control(label: string, nodeId: NodeId, control: JunctionControl): void {
    this.take(label, planSetJunctionControl(this.base, nodeId, control));
  }
}

/** 中间点：位置和高程。 */
export function via(position: Vec2, elevation: number): RampPoint {
  return { position, elevation };
}
