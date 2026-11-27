import type { ConflictDraft, JunctionConnection } from './drafts';
import { type ChunkIndex, type FlatPaths, firstApproach, firstCrossing, firstDeparture } from './pathMath';
import { decidePriority } from './priority';
import { CONFLICT_CROSSING, CONFLICT_MERGE, TURN_UTURN } from './types';

/**
 * 合流冲突点：沿一条路径走，第一次离另一条路径小于此距离的位置（米）。
 * 两条路径的终点重合，取终点会让车辆在已经并排时才检查；取"两车中心线开始相距不到一个车宽多一点"处，
 * 让路口让行检查在车身开始重叠之前生效。比车道宽（≥ 3.5 m）小，相邻车道上并行的路径不会被误判。
 */
export const MERGE_CONFLICT_DISTANCE = 2.5;
/**
 * 两条自行车连接合流时的同一距离（米）：车宽 0.6 m 加 0.3 m 余量，比非机动车道的列宽（≥ 1.0 m）小。
 * 进口列数多于出口时同一条车道的两列从停止线起相距约 1 m、并进同一列，按 2.5 m 算冲突点就在停止线上，
 * 并排起步的两辆车里后起步的一辆在停止线上原地急刹。
 */
export const BIKE_MERGE_CONFLICT_DISTANCE = 0.9;
/**
 * 同一进口车道的两条连接，掉头路径离开另一条路径超过此距离（米）之后的交点才算交叉冲突。
 * 两条路径起点相同，掉头路径开头可能先沿进口方向直行一段，与直行路径重合；这段里的交点只是共同的起点。
 */
export const SPLIT_DISTANCE = 0.1;

/**
 * 两条路径不相交、但相距不超过此距离（米）时，车身会擦到，按交叉冲突处理（两车车宽之和的一半约 1.8 m，加上斜交时车头两角伸出的部分）。比车道宽（≥ 3.5 m）小，相邻车道上并行的路径不会被误判。
 */
export const NEAR_PASS_DISTANCE = 2.5;

/**
 * 一个路口内连接边两两之间的冲突，追加到 out。conns 按边编号升序。只算 i < j、from ≤ j < to 的对 (conns[i], conns[j])：
 * 机动车连接在前、自行车连接在后时，先算 [0, 机动车数)，再算 [机动车数, 总数)，机动车之间的冲突与没有自行车时逐项相同。
 * 出口车道相同是合流冲突；进口车道不同、路径相交的是交叉冲突（取第一个交点）。
 * 进口车道相同（分流）一般不算冲突；其中有掉头时，掉头路径分开后可能再横穿另一条（先向右摆再左转的掉头），
 * 这个交点算交叉冲突，否则跟在掉头车后面的直行车会开进它的车身。
 * 进口车道不同时，掉头与另一条路径相交两次的，两个交点各记一个交叉冲突（见 otherCrossing）；含自行车连接的对
 * （编号不小于 bikeStart 的连接参与）每个交点各记一个：两条自行车左转贴着路口边缘绕大弯，对向的两条会相交两次，二次过街路线还可能三次。
 *
 * 两条路径（进口车道、出口车道都不同）不相交却靠近到 NEAR_PASS_DISTANCE 以内时，也算交叉冲突，冲突点取各自路径
 * 第一次靠近到这个距离的位置。是否相交只取决于路径的细微形状，两条路径可能几乎相切而不相交，只看交点会漏掉：
 * - 默认掉头在两条最左侧车道相距小于 2r 时先向右摆、再以小半径转回（uturn.ts 的灯泡形），向右摆时压进相邻进口车道驶出的
 *   直行、右转路径，转回时靠近驶入相邻出口车道的右转、左转路径，最近不到 1 m。
 * - 停止线退后很远的两个对向进口的左转（combinedCross 的节点 27），路径关于路口中心对称，在中心附近相距约 0.5 m 擦过。
 */
export function findJunctionConflicts(
  g: FlatPaths,
  idx: ChunkIndex,
  conns: readonly JunctionConnection[],
  out: ConflictDraft[],
  from = 0,
  to = conns.length,
  bikeStart = to,
): void {
  for (let i = 0; i < to; i++) {
    const a = conns[i]!;
    for (let j = Math.max(i + 1, from); j < to; j++) {
      const b = conns[j]!;
      // 同一条进口非机动车道不同列、同一转向、驶向不同出口列的连接（并排骑，同一个绿灯一起起步）：路径一直相距
      // BIKE_MERGE_CONFLICT_DISTANCE 以上时互不避让；相交的、或靠近到这个距离的（二次过街路线按直行算，向右偏进待行区时横穿右侧列的直行；
      // 相邻列的左转在路口里收拢）车身会重叠，照常记交叉冲突，靠近的在最近处记。两列并进同一列按合流冲突避让。
      const sideBySide = j >= bikeStart && a.inGroup === b.inGroup && a.inLane !== b.inLane && a.outLane !== b.outLane && a.turn === b.turn;
      let kind: number;
      let sa: number;
      let sb: number;
      if (a.inLane === b.inLane) {
        if (a.turn !== TURN_UTURN && b.turn !== TURN_UTURN) continue;
        const [u, o] = a.turn === TURN_UTURN ? [a.edge, b.edge] : [b.edge, a.edge];
        const hit = firstCrossing(g, idx, u, o, firstDeparture(g, u, o, SPLIT_DISTANCE));
        if (hit === null) continue;
        kind = CONFLICT_CROSSING;
        [sa, sb] = u === a.edge ? [hit.sa, hit.sb] : [hit.sb, hit.sa];
      } else if (a.outLane === b.outLane) {
        // 掉头段里的掉头在路口外汇入驶出车道，路口里与别的连接不合流（引擎里的汇入让行：engine/leader.ts）
        if (a.entry > 0 || b.entry > 0) continue;
        kind = CONFLICT_MERGE;
        const d = i >= bikeStart ? BIKE_MERGE_CONFLICT_DISTANCE : MERGE_CONFLICT_DISTANCE;
        sa = firstApproach(g, idx, a.edge, b.edge, d);
        sb = firstApproach(g, idx, b.edge, a.edge, d);
      } else {
        const hit = firstCrossing(g, idx, a.edge, b.edge);
        kind = CONFLICT_CROSSING;
        if (hit !== null) {
          sa = hit.sa;
          sb = hit.sb;
        } else {
          // 驶向同一条非机动车道不同列的路径并排，相距约 1 m
          if (a.outGroup === b.outGroup && !sideBySide) continue;
          const near = sideBySide ? BIKE_MERGE_CONFLICT_DISTANCE : NEAR_PASS_DISTANCE;
          sa = firstApproach(g, idx, a.edge, b.edge, near);
          if (sa >= pathEnd(g, a.edge)) continue;
          sb = firstApproach(g, idx, b.edge, a.edge, near);
          if (sb >= pathEnd(g, b.edge)) continue;
          // 自行车连接与旁边车道的连接从停止线起就并排（第 0 列离相邻机动车道不到这个距离），各走各的不相交
          if (j >= bikeStart && sa === 0 && sb === 0) continue;
        }
      }
      const p = decidePriority(a, b);
      out.push({ kind, a: a.edge, b: b.edge, sa, sb, winner: p.winner, rule: p.rule });
      if (kind !== CONFLICT_CROSSING || a.inLane === b.inLane || (a.turn !== TURN_UTURN && b.turn !== TURN_UTURN && j < bikeStart)) continue;
      if (a.turn !== TURN_UTURN && b.turn !== TURN_UTURN) {
        // 含自行车连接的对：其余交点都记（二次过街路线较长，与对向左转可能相交三次）
        for (let h = firstCrossing(g, idx, a.edge, b.edge, sa + SECOND_CROSSING_GAP); h !== null; h = firstCrossing(g, idx, a.edge, b.edge, h.sa + SECOND_CROSSING_GAP)) {
          out.push({ kind, a: a.edge, b: b.edge, sa: h.sa, sb: h.sb, winner: p.winner, rule: p.rule });
        }
        continue;
      }
      const [u, o, su] = a.turn === TURN_UTURN ? [a.edge, b.edge, sa] : [b.edge, a.edge, sb];
      const extra = otherCrossing(g, idx, u, o, su);
      if (extra === null) continue;
      const [ea, eb] = u === a.edge ? [extra.sa, extra.sb] : [extra.sb, extra.sa];
      out.push({ kind, a: a.edge, b: b.edge, sa: ea, sb: eb, winner: p.winner, rule: p.rule });
    }
  }
}

/** 掉头路径上两个交点至少相隔多远（米）才分别记冲突：更近时两个交点的占用范围按车身宽度加宽后已经连在一起。 */
const SECOND_CROSSING_GAP = 1;

/**
 * 路径 u（掉头，或自行车连接对里的一条）与另一条路径 o 的第二个交点（沿 u 的弧长 sa、沿 o 的弧长 sb），recorded 是已记下的交点在 u 上的弧长；没有为 null。
 * 掉头的灯泡形路径深入路口约 15 m，与横穿路口的路径（例如左侧进口驶来的直行）进出各交一次；冲突只记一个交点时，
 * 车尾离开第一个交点后对方就可以驶入，在第二个交点与掉头车车身相交（cross 无信号加掉头时这类相交最多）。
 */
function otherCrossing(g: FlatPaths, idx: ChunkIndex, u: number, o: number, recorded: number): { sa: number; sb: number } | null {
  const first = firstCrossing(g, idx, u, o);
  if (first === null) return null;
  const second = firstCrossing(g, idx, u, o, first.sa + SECOND_CROSSING_GAP);
  if (second === null) return null;
  return Math.abs(first.sa - recorded) < Math.abs(second.sa - recorded) ? second : first;
}


/** 连接边 e 路径终点的弧长。 */
function pathEnd(g: FlatPaths, e: number): number {
  return g.pointS[g.pointStart[e + 1]! - 1]!;
}
