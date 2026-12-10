import type { JunctionConnection } from './drafts';
import { RULE_FALLBACK, RULE_LEFT_ARC, RULE_RIGHT_SIDE, RULE_ROAD_CLASS, RULE_TURN, RULE_UTURN, TURN_LEFT, TURN_RIGHT, TURN_STRAIGHT, TURN_UTURN } from './types';

// 无信号路口的优先权（中国交规）：掉头让所有其他方向 → 道路等级 → 转向（直行 > 左转 > 右转）→ 右方来车优先。
// 让行标志先于这些规则，在 nodePart.ts 的 withSigns 里改写。
// 规则的取舍见 .agents/notes/implemented/feature/2026-10-29-无信号路口的让行规则.md。

/**
 * 两个进口臂的方位角之差在 180° ± 此值以内视为"正对面"，分不出谁在右方。
 * 接近正对面时"右方"在现实中也没有明确含义，交给兜底规则比按微小角度差判定更可预期。
 */
export const OPPOSITE_TOLERANCE = (10 * Math.PI) / 180;
/** 方位角之差小于此值视为同一条臂。 */
const SAME_ARM_TOLERANCE = 1e-6;

const TWO_PI = Math.PI * 2;

/** 两条左转路径长度差小于此值（米）视为一样长，按兜底规则。 */
const LEFT_ARC_TOLERANCE = 1;

/** 正对面两个进口的左转交叉：路径长的让路径短的（左转进外侧车道的大弧线让进内侧车道的）。返回优先方；分不出为 null。 */
function leftArcWinner(a: JunctionConnection, b: JunctionConnection): 0 | 1 | null {
  if (a.turn !== TURN_LEFT || b.turn !== TURN_LEFT || Math.abs(a.length - b.length) < LEFT_ARC_TOLERANCE) return null;
  return a.length < b.length ? 0 : 1;
}

/**
 * 转向的优先级，越大越优先。依据《道路交通安全法实施条例》第五十二条：
 * （三）转弯的机动车让直行的车辆先行；（四）相对方向行驶的右转弯的机动车让左转弯的车辆先行。
 */
const TURN_RANK: Readonly<Record<number, number>> = { [TURN_STRAIGHT]: 2, [TURN_LEFT]: 1, [TURN_RIGHT]: 0, [TURN_UTURN]: -1 };

export interface PriorityResult {
  /** 0 = a 优先，1 = b 优先。 */
  readonly winner: 0 | 1;
  readonly rule: number;
}

export function decidePriority(a: JunctionConnection, b: JunctionConnection): PriorityResult {
  // 实施条例第四十九条：掉头不得妨碍正常行驶的其他车辆和行人的通行。所以不论道路等级，掉头都让；两条都掉头时按其余规则
  const ua = a.turn === TURN_UTURN;
  const ub = b.turn === TURN_UTURN;
  if (ua !== ub) return { winner: ua ? 1 : 0, rule: RULE_UTURN };
  if (a.classRank !== b.classRank) return { winner: a.classRank > b.classRank ? 0 : 1, rule: RULE_ROAD_CLASS };
  const ta = TURN_RANK[a.turn]!;
  const tb = TURN_RANK[b.turn]!;
  if (ta !== tb) return { winner: ta > tb ? 0 : 1, rule: RULE_TURN };
  const side = rightSide(a, b);
  if (side !== 0) return { winner: side > 0 ? 1 : 0, rule: RULE_RIGHT_SIDE };
  const arc = leftArcWinner(a, b);
  if (arc !== null) return { winner: arc, rule: RULE_LEFT_ARC };
  return { winner: a.edge < b.edge ? 0 : 1, rule: RULE_FALLBACK };
}

/**
 * b 的来车是否在 a 的右方：1 = b 在右方，-1 = a 在右方，0 = 分不出（正对面）。
 * 臂的方位角是离开节点的方向，从 a 的臂逆时针转 (0, π) 到达的臂，对驶入 a 的司机来说在右手边。
 * 同一条臂的两条车道，靠右的车道算右方。
 */
export function rightSide(a: JunctionConnection, b: JunctionConnection): number {
  let delta = (b.armAngle - a.armAngle) % TWO_PI;
  if (delta < 0) delta += TWO_PI;
  if (delta < SAME_ARM_TOLERANCE || delta > TWO_PI - SAME_ARM_TOLERANCE) {
    // 驶入方向的右侧法向是 (d.y, -d.x)
    const dx = b.start.x - a.start.x;
    const dy = b.start.y - a.start.y;
    const side = dx * a.inDir.y - dy * a.inDir.x;
    return side > 0 ? 1 : side < 0 ? -1 : 0;
  }
  if (Math.abs(delta - Math.PI) <= OPPOSITE_TOLERANCE) return 0;
  return delta < Math.PI ? 1 : -1;
}

/**
 * 信号路口里同时放行的两条连接边谁优先（docs/modules/junction-conflicts.md"优先方（信号路口）"）：掉头让所有方向；不受灯控的（free）让受灯控的；
 * 再按转向（直行 > 左转 > 右转），不看道路等级；仍相同时与无信号路口一样按右方来车、兜底规则。
 */
export function decideSignalPriority(a: JunctionConnection, b: JunctionConnection, aFree: boolean, bFree: boolean): 0 | 1 {
  const ua = a.turn === TURN_UTURN;
  const ub = b.turn === TURN_UTURN;
  if (ua !== ub) return ua ? 1 : 0;
  if (aFree !== bFree) return aFree ? 1 : 0;
  // 以下同 decidePriority 去掉道路等级一条；40 × 40 网格有十几万个冲突，不为每个冲突复制对象
  const ta = TURN_RANK[a.turn]!;
  const tb = TURN_RANK[b.turn]!;
  if (ta !== tb) return ta > tb ? 0 : 1;
  const side = rightSide(a, b);
  if (side !== 0) return side > 0 ? 1 : 0;
  const arc = leftArcWinner(a, b);
  if (arc !== null) return arc;
  return a.edge < b.edge ? 0 : 1;
}
