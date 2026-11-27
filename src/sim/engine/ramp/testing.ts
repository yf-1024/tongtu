import { type Changeset, cloneSegment } from '../../../core/commands/Changeset';
import { setAuxLanes, splitAuxLanes } from '../../../core/network/auxSplit';
import type { Vec2 } from '../../../core/math/types';
import { buildNet } from '../../../core/network/rampTesting';
import { type RampKind, type RampSide } from '../../../core/network/rampTypes';
import { findRampSite } from '../../../core/network/rampSite';
import { planRamp } from '../../../core/network/rampPlan';
import type { RoadNetwork } from '../../../core/network/RoadNetwork';
import type { NodeId, RoadNode, RoadSegment, SegmentId } from '../../../core/network/types';
import { type Compiled, compileNetwork } from '../../graph/testing';
import type { LaneGraph } from '../../graph/types';
import { Random } from '../random';
import type { SplitRecord } from '../segmentSplits';
import type { Simulation } from '../Simulation';

// 匝道模拟测试共用的工具（只给测试用）：用匝道操作（planRamp）在单幅快速路上修出口、入口，按固定的到达率放车。

const v = (x: number, y: number): Vec2 => ({ x, y });

/** 一条从 (0,0) 向东到 (length,0) 的单幅快速路（expressway-1way-3，3 车道，80 km/h），两端是断头（出入口）。 */
export function mainline(length: number, cs = 'expressway-1way-3'): RoadNetwork {
  return buildNet({ 1: v(0, 0), 2: v(length, 0) }, [{ id: 1, from: 1, to: 2, cs }]);
}

export interface RampResult {
  /** 分合流节点、匝道远端节点（出入口）。 */
  readonly node: NodeId;
  readonly far: NodeId;
  readonly rampSegments: readonly SegmentId[];
  readonly auxSegments: readonly SegmentId[];
  readonly through: boolean;
  readonly changeset: Changeset;
}

/**
 * 在向东的直线主线 x 处修出口（far 是终点）或入口（far 是起点），匝道横断面 cs，直接应用到路网上。
 * 修过匝道后主线已被切开，每次都按坐标重新找位置。
 */
export function addRamp(net: RoadNetwork, kind: RampKind, x: number, far: Vec2, cs = 'ramp-1', junctionLanes?: 'single' | 'double', side: RampSide = 'right'): RampResult {
  const site = findRampSite(net, v(x, side === 'left' ? 1 : -1), 2);
  if (!site) throw new Error(`x = ${x} 处没有主线`);
  const r = planRamp(net, { kind, segmentId: site.segmentId, s: site.s, far: { kind: 'point', position: far }, farElevation: 0, crossSectionId: cs, ...(junctionLanes ? { junctionLanes } : {}), ...(side === 'left' ? { side } : {}) });
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  return { node: r.nodeId, far: r.farNodeId, rampSegments: r.rampSegmentIds, auxSegments: r.auxSegmentIds, through: r.through, changeset: r.changeset };
}

/** 变更集里的切分、合并记录（正向应用时），给 Simulation.setGraph。 */
export function splitRecords(cs: Changeset): SplitRecord[] {
  return [...(cs.splits ?? []).map((s) => ({ ...s, merge: false })), ...(cs.merges ?? []).map((s) => ({ ...s, merge: true }))];
}

/** 坐标 x（0.5 m 内）、y = 0 的主线节点。 */
export function mainNode(net: RoadNetwork, x: number): NodeId {
  for (const id of net.nodeIds()) {
    const p = net.getNode(id)!.position;
    if (Math.abs(p.x - x) < 0.5 && Math.abs(p.y) < 0.5) return id;
  }
  throw new Error(`x = ${x} 处没有主线节点`);
}

/** 路段 sid 上车道号为 lane 的车道边。 */
export function laneEdge(g: LaneGraph, sid: SegmentId, lane: number): number {
  for (let e = 0; e < g.laneEdgeCount; e++) if (g.edgeSegment[e] === sid && g.edgeLane[e] === lane) return e;
  throw new Error(`路段 ${sid} 没有车道 ${lane}`);
}

/** 路段 sid 上的附加车道边（车道号最大、有车道尽头或单向相邻的那条）。 */
export function auxEdge(g: LaneGraph, sid: SegmentId): number {
  let best = -1;
  for (let e = 0; e < g.laneEdgeCount; e++) if (g.edgeSegment[e] === sid && (best === -1 || g.edgeLane[e]! > g.edgeLane[best]!)) best = e;
  return best;
}

/** 一种出行：从出入口 origin 到 dest，每小时 perHour 辆。 */
export interface Flow {
  readonly origin: NodeId;
  readonly dest: NodeId;
  readonly perHour: number;
}

/**
 * 按泊松到达放车：每步对每种出行以 perHour × 步长 / 3600 的概率加一次出行（每步最多一辆）。
 * 用独立的随机数，不影响模拟自己的随机数序列。
 */
export class Arrivals {
  private readonly rng: Random;
  /** 每种出行已经加入的出行数。 */
  readonly added: number[];

  constructor(
    private readonly flows: readonly Flow[],
    seed: number,
  ) {
    this.rng = new Random(seed);
    this.added = flows.map(() => 0);
  }

  step(sim: Simulation, dt: number): void {
    this.flows.forEach((f, i) => {
      if (this.rng.next() < (f.perHour * dt) / 3600) {
        sim.addTrip(f.origin, f.dest);
        this.added[i]!++;
      }
    });
  }
}

/** 车辆状态的全部数组（截到 highWater）和统计（去掉实际耗时），比较两次运行是否逐项相同用。 */
export function captureState(sim: Simulation): Record<string, unknown> {
  const st = sim.engine.store;
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(st)) {
    if (ArrayBuffer.isView(val) && k !== 'free') out[k] = Array.from((val as Float64Array).subarray(0, st.highWater));
  }
  const { stepMs: _, ...stats } = sim.stats();
  out.stats = stats;
  const ramp = sim.engine.laneChanger.ramp;
  out.ramp = [ramp.merges, ramp.hardYields, ramp.zipperSteps];
  return out;
}

/** 在弧长 at 处把向东的直线路段 sid 切成两段（新节点、新路段 id 接着计数器），附加车道按 splitAuxLanes 分配；返回变更集，不应用。 */
export function splitStraight(net: RoadNetwork, sid: SegmentId, at: number): Changeset {
  const seg = net.getSegment(sid)!;
  const a = net.getNode(seg.start)!;
  const b = net.getNode(seg.end)!;
  const length = Math.hypot(b.position.x - a.position.x, b.position.y - a.position.y);
  const r = splitAuxLanes(seg, length, [at]);
  if (!r.ok) throw new Error(r.error);
  const lerp = (t: number): Vec2 => ({ x: a.position.x + (b.position.x - a.position.x) * t, y: a.position.y + (b.position.y - a.position.y) * t });
  const t = at / length;
  const mid = net.peekNextNodeId();
  const s1 = net.peekNextSegmentId();
  const s2 = s1 + 1;
  const piece = (id: SegmentId, start: NodeId, end: NodeId, t0: number, t1: number, k: number): RoadSegment =>
    setAuxLanes(
      { ...cloneSegment(seg as RoadSegment), id, start, end, c1: lerp(t0 + (t1 - t0) / 3), c2: lerp(t0 + ((t1 - t0) * 2) / 3) },
      r.auxLanes[k] ? [...r.auxLanes[k]!] : undefined,
    );
  const node = (id: NodeId): RoadNode => {
    const n = net.getNode(id)!;
    return { ...n, position: { ...n.position }, segments: [...n.segments] } as RoadNode;
  };
  return {
    nodes: {
      added: [{ id: mid, position: lerp(t), elevation: a.elevation, segments: [s1, s2] }],
      removed: [],
      modified: [
        { before: node(seg.start), after: { ...node(seg.start), segments: a.segments.map((x) => (x === sid ? s1 : x)) } },
        { before: node(seg.end), after: { ...node(seg.end), segments: b.segments.map((x) => (x === sid ? s2 : x)) } },
      ],
    },
    segments: { added: [piece(s1, seg.start, mid, 0, t, 0), piece(s2, mid, seg.end, t, 1, 1)], removed: [cloneSegment(seg as RoadSegment)], modified: [] },
    splits: [{ whole: sid, pieces: [s1, s2], at: [t] }],
  };
}

export { compileNetwork, type Compiled };
