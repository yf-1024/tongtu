import type { Vec2 } from '../../core/math/types';

// 冲突检测的中间数据：每个路口的冲突先收集成普通对象，打包时由 pack.ts 写进 TypedArray。

export interface ConflictDraft {
  readonly kind: number;
  /** a < b。 */
  readonly a: number;
  readonly b: number;
  readonly sa: number;
  readonly sb: number;
  /** 0 = a 优先，1 = b 优先。 */
  readonly winner: number;
  readonly rule: number;
}

/** 一个路口里的一条连接边，冲突检测和优先权判定需要的信息。 */
export interface JunctionConnection {
  readonly edge: number;
  /** 进口车道边、出口车道边。 */
  readonly inLane: number;
  readonly outLane: number;
  /** 进口、出口车道（非机动车道不分列）；机动车连接与 inLane、outLane 相同。同一条非机动车道不同列的路径并排，靠近不算冲突。 */
  readonly inGroup: number;
  readonly outGroup: number;
  readonly classRank: number;
  readonly turn: number;
  /** 汇入驶出车道的弧长（LaneGraph.edgeEntryS）；大于 0 的连接边在路口外汇入，与同一驶出车道的其他连接边在路口里不合流。 */
  readonly entry: number;
  /** 进口臂离开节点方向的方位角，[0, 2π)。 */
  readonly armAngle: number;
  /** 进口臂驶入节点的方向（单位向量）。 */
  readonly inDir: Vec2;
  /** 路径起点。 */
  readonly start: Vec2;
  /** 路径长度（米）。 */
  readonly length: number;
}
