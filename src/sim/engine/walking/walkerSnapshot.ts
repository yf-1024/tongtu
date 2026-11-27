import { type PeopleView, WALKER_FLOATS } from '../../snapshot';
import { type Pedestrians, personLook } from '../pedestrians/pedestrians';
import { type WalkPose, walkLocate } from './walkPlaces';
import type { Person, Walking } from './walking';

// 步行出行的人写进快照、单人查询（docs/modules/walk-trips.md"画面"）。只读 Walking 的状态，不改变模拟。
// 人行道（含转角）上的人写位置、朝向和速度；在横道上的人由 Pedestrians.writePeople 写横道记录，这里不写。

/** 人离人行道有效宽度两侧边线至少这么远（米），与横道上的人（peoplePlacement.ts 的 EDGE_MARGIN）相同。 */
const EDGE_MARGIN = 0.35;

const _pose: WalkPose = { x: 0, y: 0, z: 0, tx: 1, ty: 0 };

/** 人 p 在时刻 now 沿走向在当前边上已走的距离。 */
function walkedOnEdge(p: Person, now: number): number {
  return Math.min(p.uEnd, p.u0 + p.speed * (now - p.t0));
}

/**
 * 把 view 范围内、不在横道上的人写进人行道行人记录区（格式见 ../../snapshot.ts），返回写入的人数；view 为 null 时不写。
 * 位置：当前边上的点，沿走向的右侧法向加横向偏移 =（外观编号低 16 位映射到 [−0.5, 0.5)）×（有效宽度 − 2 × EDGE_MARGIN），
 * 同一个人在各条边上靠同一侧，相对走向不变。
 */
export function writeWalkers(walking: Walking, now: number, view: PeopleView | null, f32: Float32Array, u32: Uint32Array): number {
  if (!view) return 0;
  const walk = walking.walk;
  let k = 0;
  for (const p of walking.persons.values()) {
    if (p.crossing) continue;
    const item = p.route[p.at]!;
    const e = item >> 1;
    const u = walkedOnEdge(p, now);
    const forward = (item & 1) === 0;
    walkLocate(walk, e, forward ? u : walk.edgeLength[e]! - u, _pose);
    const hx = forward ? _pose.tx : -_pose.tx;
    const hy = forward ? _pose.ty : -_pose.ty;
    const look = personLook(p.id);
    const off = ((look & 0xffff) / 0x10000 - 0.5) * Math.max(0, walk.edgeWidth[e]! - 2 * EDGE_MARGIN);
    // 走向的右侧法向 = (hy, −hx)
    const x = _pose.x + off * hy;
    const y = _pose.y - off * hx;
    if (x < view.minX || x > view.maxX || y < view.minY || y > view.maxY) continue;
    const o = k * WALKER_FLOATS;
    u32[o] = p.id;
    f32[o + 1] = x;
    f32[o + 2] = y;
    f32[o + 3] = _pose.z;
    f32[o + 4] = Math.atan2(hy, hx);
    f32[o + 5] = u < p.uEnd ? p.speed : 0;
    f32[o + 6] = u - p.u0;
    u32[o + 7] = look;
    k++;
  }
  return k;
}

/** 选中的行人的查询结果（Simulation.walkerInfo）。 */
export interface WalkerInfo {
  readonly id: number;
  /** 步行中（人行道、转角上）/ 在横道端等灯 / 正在过横道。 */
  readonly status: 'walking' | 'waiting' | 'crossing';
  /** 当前速度（m/s）：等灯时为 0，过横道时为本人步速。 */
  readonly speed: number;
  /** 出发的模拟时刻（秒）。 */
  readonly departTime: number;
  /** 起点、终点（core 坐标）。 */
  readonly origin: { readonly x: number; readonly y: number; readonly z: number };
  readonly dest: { readonly x: number; readonly y: number; readonly z: number };
  /**
   * 从当前位置到终点的路线折线，沿人行道、转角、横道的中线，每点 x、y、z 依次排列。
   * 在横道端等的人从横道起端画起，正在过横道的人从横道上的当前位置画起。换图后路线对不上、等重新寻路时只到当前边末端。
   */
  readonly path: readonly number[];
  /** path 里当前边和下一条边的点数：主线程按人的位置裁剪路线时只在这一段里找投影。 */
  readonly nearPoints: number;
  /** 剩余路程（米），即 path 的长度。 */
  readonly remaining: number;
  /** 换图后路线对不上，走到当前边末端时重新寻路。 */
  readonly rerouting: boolean;
}

/** 编号为 id 的人的状态和剩余路线；不在路网上时为 null。 */
export function walkerInfo(walking: Walking, pedestrians: Pedestrians, now: number, id: number): WalkerInfo | null {
  const p = walking.persons.get(id);
  if (!p) return null;
  const walk = walking.walk;
  const path: number[] = [];
  let nearPoints = 0;
  let remaining = 0;
  const push = (x: number, y: number, z: number) => {
    const n = path.length;
    if (n >= 3) {
      const d = Math.hypot(x - path[n - 3]!, y - path[n - 2]!, z - path[n - 1]!);
      if (d < 1e-6) return;
      remaining += d;
    }
    path.push(x, y, z);
  };
  // 第 i 项边沿走向从 a 走到 b（沿走向量的距离）
  const addEdge = (item: number, a: number, b: number) => {
    const e = item >> 1;
    const len = walk.edgeLength[e]!;
    const forward = (item & 1) === 0;
    const sOf = (u: number) => (forward ? u : len - u);
    walkLocate(walk, e, sOf(a), _pose);
    push(_pose.x, _pose.y, _pose.z);
    const p0 = walk.pointStart[e]!;
    const p1 = walk.pointStart[e + 1]!;
    for (let j = 0; j < p1 - p0; j++) {
      const q = forward ? p0 + j : p1 - 1 - j;
      const u = forward ? walk.pointS[q]! : len - walk.pointS[q]!;
      if (u <= a || u >= b) continue;
      push(walk.points[q * 3]!, walk.points[q * 3 + 1]!, walk.points[q * 3 + 2]!);
    }
    walkLocate(walk, e, sOf(b), _pose);
    push(_pose.x, _pose.y, _pose.z);
  };
  // 正在过横道的人从横道上的当前位置算起
  let crossed = 0;
  if (p.crossing) {
    const w = walk.edgeCrosswalk[p.route[p.at]! >> 1]!;
    const x = pedestrians.people[w]!.walking.find((q) => q.person === p.id);
    const length = walk.edgeLength[p.route[p.at]! >> 1]!;
    // 走完的那一步 Pedestrians 已移出他、Walking 下一步才接回：按走完算
    crossed = x ? Math.min(length, Math.max(0, (now - x.start) * x.speed)) : length;
  }
  const destU = (item: number) => ((item & 1) === 0 ? p.destS : walk.edgeLength[item >> 1]! - p.destS);
  const last = p.broken ? p.at : p.route.length - 1;
  for (let i = p.at; i <= last; i++) {
    const item = p.route[i]!;
    const a = i === p.at ? (p.crossing ? crossed : walkedOnEdge(p, now)) : 0;
    const b = i === p.route.length - 1 && !p.broken ? destU(item) : walk.edgeLength[item >> 1]!;
    addEdge(item, a, Math.max(a, b));
    if (i <= p.at + 1) nearPoints = path.length / 3;
  }
  walkLocate(walk, p.destEdge, p.destS, _pose);
  let status: WalkerInfo['status'] = 'walking';
  let speed = p.speed;
  if (p.crossing) {
    const w = walk.edgeCrosswalk[p.route[p.at]! >> 1]!;
    const waiting = pedestrians.people[w]!.waiting.some((x) => x.person === p.id);
    status = waiting ? 'waiting' : 'crossing';
    speed = waiting ? 0 : p.free;
  }
  return {
    id,
    status,
    speed,
    departTime: p.depart,
    origin: { x: p.ox, y: p.oy, z: p.oz },
    dest: { x: _pose.x, y: _pose.y, z: _pose.z },
    path,
    nearPoints,
    remaining,
    rerouting: p.broken,
  };
}
