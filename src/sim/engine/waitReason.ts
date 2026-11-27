import { EDGE_CONNECTION } from '../graph/types';
import { JunctionGuard } from './junction/guard';
import { crosswalkBlocker, crosswalkStopCrossing } from './junction/crosswalkYield';
import { type ConflictProbe, J_WAIT_CONFLICT, J_WAIT_CONTROL, J_WAIT_EXIT, J_WAIT_PED, J_WAIT_QUEUE, approachPos, conflictsClear } from './junction/rules';
import type { EngineState } from './state';
import { LEADER_STOP } from './leader';
import { FLAG_HOLD, FLAG_JUNCTION_FORCED, FLAG_MANDATORY, FLAG_ZONE } from './vehicles';

// 单辆车为什么停着、在等谁（车辆详情）。只读：按车辆上一步的路口状态（junctionState）和登记表重算一次挡住它的对象，
// 不改任何模拟状态。只在查询选中的车时调用，热循环里没有这部分计算。

/** 等待的原因：红灯或停车让行、路口里让别的车、让行人、出口没有空位、前车挡着、变道、停着等变道。 */
export type WaitKind = 'none' | 'signal' | 'conflict' | 'pedestrian' | 'exit' | 'queue' | 'laneChange' | 'laneChangeWait';

export interface VehicleWait {
  readonly kind: WaitKind;
  /** 挡住它的车（编号和车型）；没有或挡住它的不是车时为 null。 */
  readonly blocker: { readonly id: number; readonly type: number } | null;
  /** 挡住它的横道（节点 id、横穿的臂的路段 id 和端）；不是横道为 null。 */
  readonly crosswalk: { readonly node: number; readonly segment: number; readonly end: number } | null;
}

const NONE: VehicleWait = { kind: 'none', blocker: null, crosswalk: null };
/** 路口里没有要等的车时，出口车道最后一辆车的车尾离本车车头近于这个距离（米）就算在等出口。 */
const EXIT_NEAR = 3;
/** 变道后横向偏移还没衰减完（米）：仍显示变道中。 */
const LANE_CHANGE_OFFSET = 0.3;

export function vehicleWait(st: EngineState, slot: number): VehicleWait {
  const { g, store, config: c } = st;
  const e = store.edge[slot]!;
  const conn = store.junctionEdge[slot]!;
  const state = store.junctionState[slot]!;
  const onConn = g.edgeKind[e] === EDGE_CONNECTION;
  const stopped = store.v[slot]! < c.waitSpeed;

  if (conn !== -1 && !onConn) {
    const pos = approachPos(g, e, store.s[slot]!, conn);
    switch (state) {
      case J_WAIT_CONTROL:
        return { kind: 'signal', blocker: null, crosswalk: null };
      case J_WAIT_QUEUE:
        return queue(st, slot);
      case J_WAIT_EXIT: {
        const rear = st.lists.rear[g.edgeOutLane[conn]!]!;
        return byVehicle(st, 'exit', rear);
      }
      case J_WAIT_PED:
        return pedestrian(st, crosswalkBlocker(st, slot, conn, pos, c.pedestrianTimeMargin));
      case J_WAIT_CONFLICT:
        return conflict(st, slot, conn, pos);
    }
  }

  if (onConn && stopped) {
    const pos = store.s[slot]!;
    // 待转区、直行待行区里的车在等自己的绿灯
    if ((store.flags[slot]! & FLAG_ZONE) !== 0) return { kind: 'signal', blocker: null, crosswalk: null };
    if ((store.flags[slot]! & FLAG_HOLD) !== 0) {
      // 许可左转在等待点前等：行人优先看（出口横道），再看对向的车
      const i = crosswalkStopCrossing(st, slot, e, pos);
      return i >= 0 ? pedestrian(st, i) : conflict(st, slot, e, pos);
    }
    const guard = new JunctionGuard(st, st.junctions.claims);
    guard.computeVehicles(slot);
    const i = crosswalkStopCrossing(st, slot, e, pos);
    if (i >= 0) {
      const walkGap = g.crossingSIn[i]! - pos;
      if (walkGap <= guard.gap) return pedestrian(st, i);
    }
    if (guard.blocker >= 0) return byVehicle(st, 'conflict', guard.blocker);
    const rear = st.lists.rear[g.edgeOutLane[e]!]!;
    if (rear >= 0 && g.edgeLength[e]! - pos + store.s[rear]! - store.length[rear]! < EXIT_NEAR) {
      return byVehicle(st, 'exit', rear);
    }
    return queueOf(st, slot, true);
  }

  if (!onConn) {
    if (Math.abs(store.lateralOffset[slot]!) > LANE_CHANGE_OFFSET || store.mergeGap[slot]! !== Infinity) {
      return { kind: 'laneChange', blocker: null, crosswalk: null };
    }
    if (stopped) return queueOf(st, slot, false);
  }
  return NONE;
}

/**
 * 停着、没有路口状态可以解释时的原因：前车（store.ahead 只链本边，前车可能在下游的边或路口连接上，所以按找前车的规则再查一次）、
 * 停在路口连接上前方是停车点（让出掉头横穿区、等掉头车汇入）算路口让行；停在车道上前方是停车点且在强制变道算停着等变道；都不是返回 none。
 */
function queueOf(st: EngineState, slot: number, onConn: boolean): VehicleWait {
  const { store, leader } = st;
  if (store.ahead[slot]! >= 0) return queue(st, slot);
  leader.find(slot, store.edge[slot]!, store.s[slot]!, store.cursor[slot]!, st.leaderRange(slot), -1);
  if (leader.leader >= 0) return byVehicle(st, 'queue', leader.leader);
  if (leader.leader === LEADER_STOP) {
    if (onConn) return { kind: 'conflict', blocker: null, crosswalk: null };
    if ((store.flags[slot]! & FLAG_MANDATORY) !== 0) return { kind: 'laneChangeWait', blocker: null, crosswalk: null };
  }
  return NONE;
}

function queue(st: EngineState, slot: number): VehicleWait {
  return byVehicle(st, 'queue', st.store.ahead[slot]!);
}

/** 挡住本车的是槽位 blocker 的车；blocker 为 -1 时只有原因没有对象。 */
function byVehicle(st: EngineState, kind: WaitKind, blocker: number): VehicleWait {
  const { store } = st;
  return { kind, blocker: blocker >= 0 ? { id: store.id[blocker]!, type: store.type[blocker]! } : null, crosswalk: null };
}

function pedestrian(st: EngineState, crossing: number): VehicleWait {
  if (crossing < 0) return { kind: 'pedestrian', blocker: null, crosswalk: null };
  const { g } = st;
  const w = g.crossingWalk[crossing]!;
  return { kind: 'pedestrian', blocker: null, crosswalk: { node: g.crosswalkNode[w]!, segment: g.crosswalkSegment[w]!, end: g.crosswalkEnd[w]! } };
}

/** 重算放行条件找挡住本车的第一辆车；conflictsClear 只多记一次统计计数，算完恢复。 */
function conflict(st: EngineState, slot: number, conn: number, pos: number): VehicleWait {
  const jc = st.junctions;
  const probe: ConflictProbe = { blocker: -1 };
  const checks = jc.conflictChecks;
  const forced = (st.store.flags[slot]! & FLAG_JUNCTION_FORCED) !== 0;
  conflictsClear(st, jc.claims, jc.turns, jc.reach, jc.arrival, slot, conn, pos, forced, Infinity, probe);
  jc.conflictChecks = checks;
  return byVehicle(st, 'conflict', probe.blocker);
}
