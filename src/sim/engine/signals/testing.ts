import { UndoStack } from '../../../core/commands/UndoStack';
import { planSetApproachSign, planSetJunctionControl } from '../../../core/network/controlOperations';
import type { ApproachSignKind, JunctionControl, NodeId, SegmentId } from '../../../core/network/types';
import { compileLaneGraph } from '../../graph/compile';
import type { Compiled } from '../../graph/testing';
import { EDGE_CONNECTION, type LaneGraph, TURN_LEFT } from '../../graph/types';
import type { EngineState } from '../state';
import { entryCrossing } from '../junction/crosswalkYield';
import { FLAG_HOLD } from '../vehicles';
import { LIGHT_GREEN, LIGHT_YELLOW } from './controller';

// 信号灯、让行标志测试共用的工具（只给测试用）。

/** 改节点的控制方式后重新编译。 */
export function withControl(c: Compiled, node: NodeId, control: JunctionControl | null): LaneGraph {
  const r = planSetJunctionControl(c.net, node, control);
  if (!r.ok) throw new Error(r.errors.join('；'));
  new UndoStack(c.net).execute('控制方式', r.changeset);
  return compileLaneGraph(c.net, c.cache);
}

/**
 * 把每个自动配时的信号路口固定为同样相位、同样绿灯的定时方案后重新编译。自动配时是感应控制，
 * 要和 fixedTimeState 逐步对照、或者测相位差（绿波）的测试先用它。
 */
export function pinFixedTime(c: Compiled): Compiled {
  const autoNodes = c.cache.nodeIds().filter((id) => {
    const j = c.cache.getJunction(id);
    return j?.control?.kind === 'signal' && j.control.autoPlan;
  });
  for (const id of autoNodes) {
    const control = c.cache.getJunction(id)!.control!;
    if (control.kind !== 'signal') continue;
    const { actuated: _actuated, ...fixed } = control.plan;
    const plan = { ...fixed, phases: fixed.phases.map(({ minGreen: _minGreen, ...p }) => p) };
    const r = planSetJunctionControl(c.net, id, { kind: 'signal', plan });
    if (!r.ok) throw new Error(r.errors.join('；'));
    new UndoStack(c.net).execute('固定为定时方案', r.changeset);
  }
  return { net: c.net, cache: c.cache, g: compileLaneGraph(c.net, c.cache) };
}

/** 给进口设让行标志后重新编译。 */
export function withSign(c: Compiled, node: NodeId, approach: SegmentId, sign: ApproachSignKind): LaneGraph {
  const r = planSetApproachSign(c.net, node, approach, sign);
  if (!r.ok) throw new Error(r.errors.join('；'));
  new UndoStack(c.net).execute('让行标志', r.changeset);
  return compileLaneGraph(c.net, c.cache);
}

export interface Entry {
  readonly id: number;
  readonly edge: number;
  readonly time: number;
  /** 驶入时这条连接边的灯色（LIGHT_*）。 */
  readonly light: number;
  /** 所在信号路口（启用编号）当时的相位、阶段；不在信号路口为 -1。 */
  readonly phase: number;
  readonly stage: number;
  /** 驶入前在进口车道上的最低车速（m/s，最后 STOP_WINDOW 米内）。 */
  readonly minSpeed: number;
}

/** 进口车道末端多少米内的最低车速记入 Entry.minSpeed。 */
const STOP_WINDOW = 5;

/** 每步调用：记下每辆车驶入连接边的时刻和当时的灯色。 */
export class EntryLog {
  readonly entries: Entry[] = [];
  private readonly lastEdge = new Map<number, number>();
  private readonly minSpeed = new Map<number, number>();

  update(st: EngineState): void {
    const { g, store, signals } = st;
    const alive = new Set<number>();
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1) continue;
      const id = store.id[v]!;
      alive.add(id);
      const e = store.edge[v]!;
      if (g.edgeKind[e] !== EDGE_CONNECTION && g.edgeLength[e]! - store.s[v]! <= STOP_WINDOW) {
        this.minSpeed.set(id, Math.min(this.minSpeed.get(id) ?? Infinity, store.v[v]!));
      }
      if (g.edgeKind[e] === EDGE_CONNECTION && this.lastEdge.get(id) !== e) {
        const s = g.edgeSignal[e]!;
        let i = -1;
        for (let k = 0; k < signals.count; k++) if (signals.graphSignal[k] === s) i = k;
        this.entries.push({
          id,
          edge: e,
          time: st.time,
          light: signals.edgeLight(e),
          phase: i >= 0 ? signals.phase[i]! : -1,
          stage: i >= 0 ? signals.stage[i]! : -1,
          minSpeed: this.minSpeed.get(id) ?? Infinity,
        });
        this.minSpeed.delete(id);
      }
      this.lastEdge.set(id, e);
    }
    for (const id of this.lastEdge.keys()) if (!alive.has(id)) this.lastEdge.delete(id);
  }
}

/** 停止线附近（进口车道末端 near 米内、或连接边上）减速度超过 limit 的车·步。 */
/** 车速低于它的车是停着的：间距小于 s0 时 IDM 给出很大的负加速度，但车速已是 0，不是急刹。 */
const MOVING_SPEED = 0.3;

export class HardBrakes {
  count = 0;
  /** 其中所接近（或正在通过）的连接边当时是黄灯的。 */
  yellow = 0;
  constructor(
    private readonly limit = 4,
    private readonly near = 30,
  ) {}

  update(st: EngineState): void {
    const { g, store } = st;
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1 || store.acc[v]! >= -this.limit || store.v[v]! < MOVING_SPEED) continue;
      const e = store.edge[v]!;
      if (g.edgeKind[e] === EDGE_CONNECTION || store.junctionEdge[v] !== -1) {
        if (g.edgeKind[e] !== EDGE_CONNECTION && g.edgeLength[e]! - store.s[v]! > this.near) continue;
        this.count++;
        if (st.signals.edgeLight(store.junctionEdge[v]!) === LIGHT_YELLOW) this.yellow++;
      }
    }
  }
}

/**
 * 每步调用：两相位许可左转（M4-B2）里在路口中停住等空档的车（FLAG_HOLD）。记下等过的车、
 * 不是左转却停在路口里的车·步，以及自己的灯不是绿灯以来在路口里等得最久的时间（清尾要多久）；
 * 车尾压着行人绿灯的本进口横道的车·步（M5-P232，应为 0），和车尾压着本进口横道（行人红灯）的车·步。
 */
export class HeldLeftWatch {
  readonly heldIds = new Set<number>();
  notLeft = 0;
  clearMax = 0;
  onWalkGreen = 0;
  onCrosswalk = 0;
  private readonly since = new Map<number, number>();

  update(st: EngineState): void {
    const { g, store, signals } = st;
    const seen = new Set<number>();
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1 || (store.flags[v]! & FLAG_HOLD) === 0) continue;
      const e = store.edge[v]!;
      if (g.edgeKind[e] !== EDGE_CONNECTION) continue;
      if (g.edgeTurn[e] !== TURN_LEFT) this.notLeft++;
      const i = entryCrossing(g, e);
      if (i >= 0 && store.s[v]! - store.length[v]! < g.crossingSOut[i]!) {
        this.onCrosswalk++;
        if (signals.walkGreenNow(g.crossingWalk[i]!)) this.onWalkGreen++;
      }
      const id = store.id[v]!;
      this.heldIds.add(id);
      if (signals.edgeLight(e) === LIGHT_GREEN) continue;
      seen.add(id);
      const t0 = this.since.get(id) ?? st.time;
      this.since.set(id, t0);
      this.clearMax = Math.max(this.clearMax, st.time - t0);
    }
    for (const id of this.since.keys()) if (!seen.has(id)) this.since.delete(id);
  }
}
