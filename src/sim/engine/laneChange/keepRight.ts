import type { EngineState } from '../state';
import { FLAG_MANDATORY } from '../vehicles';
import { type LaneNeighbors, idmFor } from './neighbors';

// 不从右侧超车（docs/modules/lane-change.md"靠右行驶"）：左侧相邻车道上、本车前方最近的车（左前车）比本车慢、
// 且车速高于 noRightPassSpeed 时，本车的加速度不超过以左前车为前车算出的 IDM 加速度。
// 左、右都相对行驶方向（车道图的 edgeLeft / edgeRight）。
// 限制不低于 −b（舒适减速度）：左前车是另一条车道上的车，刚变道进来或刚找到时可能就在旁边，
// 这时按 IDM 会算出紧急制动；本车按舒适减速度落到它后面即可，不需要急刹。

/**
 * 车辆 slot（车头在边 e 的弧长 s 处）以车辆 x 为左前车时的加速度上限；x 的车头已按边长比例投影到 e 上，弧长为 xs。
 * 不受限制时返回 Infinity。
 */
export function rightPassCap(st: EngineState, slot: number, e: number, s: number, x: number, xs: number): number {
  const { store, config: c } = st;
  const vx = store.v[x]!;
  if (vx >= store.v[slot]! || vx <= c.noRightPassSpeed) return Infinity;
  return Math.max(-c.idmDecel, idmFor(st, slot, e, xs - store.length[x]! - s, vx));
}

/**
 * 车道边 lane 的左侧相邻车道上、车头弧长 s 处（lane 的弧长）前方最近的车；结果写在 nb.ahead（没有为 -1），
 * 返回它的车头投影到 lane 上的弧长。只看左侧车道的同一条边：左前车已驶入路口时不再限制。
 */
export function findLeftAhead(st: EngineState, nb: LaneNeighbors, lane: number, s: number, len: number): number {
  const g = st.g;
  const left = g.edgeLeft[lane]!;
  nb.ahead = -1;
  if (left === -1) return 0;
  const ratio = g.edgeLength[left]! / g.edgeLength[lane]!;
  nb.find(left, s * ratio, len);
  return nb.ahead === -1 ? 0 : st.store.s[nb.ahead]! / ratio;
}

/** 重新找车辆 slot 的左前车并记下；在强制变道范围内的车不记。 */
export function recordLeftLeader(st: EngineState, nb: LaneNeighbors, slot: number): void {
  const { g, store } = st;
  store.leftLeader[slot] = -1;
  const e = store.edge[slot]!;
  if (e >= g.laneEdgeCount || store.flags[slot]! & FLAG_MANDATORY) return;
  findLeftAhead(st, nb, e, store.s[slot]!, store.length[slot]!);
  if (nb.ahead === -1) return;
  store.leftLeader[slot] = nb.ahead;
  store.leftLeaderId[slot] = store.id[nb.ahead]!;
}

/**
 * 记下的左前车对车辆 slot 本步加速度的上限（每步计算加速度时调用）。左前车已离开、换了车道、不再在本车所在车道的
 * 左侧相邻车道上、或车头已落到本车车头之后时作废。不受限制时返回 Infinity。
 */
export function leftLeaderCap(st: EngineState, slot: number): number {
  const { g, store } = st;
  const x = store.leftLeader[slot]!;
  if (x === -1) return Infinity;
  const e = store.edge[slot]!;
  if (store.alive[x] !== 1 || store.id[x] !== store.leftLeaderId[slot] || e >= g.laneEdgeCount || store.edge[x] !== g.edgeLeft[e]) {
    store.leftLeader[slot] = -1;
    return Infinity;
  }
  const s = store.s[slot]!;
  const xs = (store.s[x]! * g.edgeLength[e]!) / g.edgeLength[store.edge[x]!]!;
  if (xs < s) {
    store.leftLeader[slot] = -1;
    return Infinity;
  }
  return rightPassCap(st, slot, e, s, x, xs);
}
