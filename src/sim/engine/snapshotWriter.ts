import { EDGE_CONNECTION, type LaneGraph } from '../graph/types';
import { RECORD_FLOATS } from '../snapshot';
import type { EngineState } from './state';

// 把车辆状态写进快照的记录区（格式见 ../snapshot.ts）：车身中心、朝向、速度，横向偏移已加进 x、y，变道时的转角已加进朝向。

/** 车头、车尾两点距离小于此值（米）时，朝向改用路径切线，避免两点重合时方向不确定。 */
const MIN_CHORD = 0.05;
/** 变道时车头转角正切的上限（约 14°）：低速时横向速度相对车速很大，车头不跟着横过来。 */
const MAX_TURN = 0.25;
/** 车速低于此值（m/s）时车头转角按 车速 / 此值 缩小，停着的车不原地转。 */
const STOP_SPEED = 0.3;
/** 横向偏移剩余不足此值（米）时车头转角按 偏移 / 此值 渐减，偏移走完时平顺回正。 */
const END_FADE = 1;

/**
 * 变道车车头转角的正切（不带方向）：正切 = 横向速度 / 车速，上限 MAX_TURN，停着时和偏移快走完时渐减。
 * 快照朝向和 laneChanger.ts 的 ghostRate（斜车身的横向展开量）共用，两处必须一致。
 */
export function headingTurn(lateralSpeed: number, speed: number, offset: number): number {
  return Math.min(MAX_TURN, lateralSpeed / Math.max(speed, 0.01)) * Math.min(1, speed / STOP_SPEED) * Math.min(1, Math.abs(offset) / END_FADE);
}

export class SnapshotWriter {
  // 最近一次 locate 的结果
  private x = 0;
  private y = 0;
  private z = 0;
  private tx = 1;
  private ty = 0;

  /** 按槽位顺序写入全部车辆，返回写入的车辆数。 */
  write(st: EngineState, f32: Float32Array, u32: Uint32Array): number {
    const { g, store } = st;
    let k = 0;
    for (let v = 0; v < store.highWater; v++) {
      if (store.alive[v] !== 1) continue;
      const e = store.edge[v]!;
      const s = store.s[v]!;
      const len = store.length[v]!;
      this.locate(g, e, s);
      const fx = this.x;
      const fy = this.y;
      const fz = this.z;
      let hx = this.tx;
      let hy = this.ty;
      this.locateRear(st, v, e, s - len);
      const dx = fx - this.x;
      const dy = fy - this.y;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d >= MIN_CHORD) {
        hx = dx / d;
        hy = dy / d;
      }
      const off = store.lateralOffset[v]!;
      const o = k * RECORD_FLOATS;
      u32[o] = store.id[v]!;
      // 右侧法向 = (d.y, −d.x)
      const shown = off + store.zoneOffset[v]!;
      f32[o + 1] = (fx + this.x) / 2 + shown * hy;
      f32[o + 2] = (fy + this.y) / 2 - shown * hx;
      f32[o + 3] = (fz + this.z) / 2;
      // 车头朝向实际移动方向：转角的正切 = 横向速度 / 车速（上限 MAX_TURN）。拥堵时车沿路很慢、偏移仍按时间走完，
      // 不按车速放大转角的话车身朝前不动、横着滑（M5-P57）
      const speed = store.v[v]!;
      const lat = st.laneChanger.lateralSpeed(v);
      const w = headingTurn(lat, speed, off);
      const turn = off > 0 ? w : -w;
      f32[o + 4] = Math.atan2(hy + turn * hx, hx - turn * hy);
      f32[o + 5] = store.v[v]!;
      u32[o + 6] = store.type[v]!;
      k++;
    }
    return k;
  }

  /**
   * 车尾在边 e 的弧长 s 处（可能为负，即还在上一条边上）。上一条边：连接边取进口车道；刚驶出路口的车取它的连接边；
   * 只有一条前驱的边取那条前驱；都不是时（例如刚出发的车）夹到本边起点。
   */
  private locateRear(st: EngineState, v: number, e: number, s: number): void {
    const { g, store } = st;
    // 掉头段里的掉头汇入驶出车道中间：车尾在汇入点之前时仍在连接边上，按连接边的弧长算
    const t = store.tailEdge[v]!;
    if (t >= 0 && g.edgeOutLane[t] === e && s < g.edgeEntryS[t]!) {
      this.locate(g, t, Math.max(0, g.edgeLength[t]! + s - g.edgeEntryS[t]!));
      return;
    }
    if (s >= 0) {
      this.locate(g, e, s);
      return;
    }
    let prev = -1;
    if (g.edgeKind[e] === EDGE_CONNECTION) prev = g.edgeInLane[e]!;
    else if (store.tailEdge[v]! >= 0 && g.edgeOutLane[store.tailEdge[v]!] === e) prev = store.tailEdge[v]!;
    else if (g.predStart[e + 1]! - g.predStart[e]! === 1) prev = g.pred[g.predStart[e]!]!;
    if (prev === -1) this.locate(g, e, 0);
    else this.locate(g, prev, Math.max(0, g.edgeLength[prev]! + s));
  }

  /** 边 e 上弧长 s 处的点和切线方向（水平单位向量），写在字段上。相邻采样点之间线性插值，点区间用二分查找。 */
  private locate(g: LaneGraph, e: number, s: number): void {
    const p0 = g.pointStart[e]!;
    const last = g.pointStart[e + 1]! - 1;
    const ps = g.pointS;
    const pts = g.points;
    if (last <= p0) {
      this.x = pts[p0 * 3]!;
      this.y = pts[p0 * 3 + 1]!;
      this.z = pts[p0 * 3 + 2]!;
      return;
    }
    // 找最后一个 pointS ≤ s 的点 lo（lo < last）
    let lo = p0;
    let hi = last;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (ps[mid]! <= s) lo = mid;
      else hi = mid;
    }
    const s0 = ps[lo]!;
    const s1 = ps[lo + 1]!;
    const t = s1 > s0 ? Math.min(1, Math.max(0, (s - s0) / (s1 - s0))) : 0;
    const ax = pts[lo * 3]!;
    const ay = pts[lo * 3 + 1]!;
    const az = pts[lo * 3 + 2]!;
    const bx = pts[lo * 3 + 3]!;
    const by = pts[lo * 3 + 4]!;
    const bz = pts[lo * 3 + 5]!;
    this.x = ax + (bx - ax) * t;
    this.y = ay + (by - ay) * t;
    this.z = az + (bz - az) * t;
    const dx = bx - ax;
    const dy = by - ay;
    const d = Math.sqrt(dx * dx + dy * dy);
    if (d > 1e-9) {
      this.tx = dx / d;
      this.ty = dy / d;
    }
  }
}
