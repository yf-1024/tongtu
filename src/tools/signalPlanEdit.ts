import { signalTemplate, templateApplies, type SignalTemplateKind } from '../core/geometry/junctionControl';
import { type SignalCrosswalk, pedestrianGreenNeed, pedestrianMinGreens } from '../core/geometry/pedestrianSignal';
import { straightWaitingZoneProblem, waitingZoneProblem } from '../core/geometry/signalPlanCheck';
import type { JunctionGeometry, JunctionMovement } from '../core/geometry/types';
import {
  SIGNAL_ALL_RED,
  SIGNAL_ALL_RED_MAX,
  SIGNAL_ALL_RED_MIN,
  SIGNAL_GREEN_MAX,
  SIGNAL_GREEN_MIN,
  SIGNAL_YELLOW,
  SIGNAL_YELLOW_MAX,
  SIGNAL_YELLOW_MIN,
  cycleLength,
  planGap,
} from '../core/network/signals';
import type { Movement, SegmentId, SignalPlan } from '../core/network/types';
import type { SignalPlanAction } from './signalEditTypes';

// 配时编辑器的纯函数（docs/modules/traffic-edit.md"信号与让行页"）：按面板的一次操作从当前方案算出新方案。
// 冲突、流向没有绿灯这类规则不在这里查：交给 planSetJunctionControl，被拒绝时把原因告诉玩家。

export type PlanJunction = Pick<JunctionGeometry, 'arms' | 'movements' | 'movementConflicts' | 'oppositePairs'> & {
  /** 模板的绿灯、行人专用相位的绿灯要满足的横道（pedestrianSignal.ts 的 timedCrosswalks）；没有时不考虑行人。 */
  readonly crosswalks?: readonly SignalCrosswalk[];
};

/** "加一个相位"的绿灯时长（秒）。 */
export const NEW_PHASE_GREEN = 20;
/** 打开感应控制时每个相位的最短绿灯（不超过这个相位的绿灯）。 */
export const DEFAULT_MIN_GREEN = 10;
/** 行人专用相位的绿灯按它取整（与面板上加减绿灯的步长相同）。 */
const WALK_PHASE_STEP = 5;

type MutablePhase = { movements: Movement[]; green: number; minGreen?: number };
type MutablePlan = {
  phases: MutablePhase[];
  offset: number;
  actuated?: boolean;
  yellow?: number;
  allRed?: number;
  controlledRight?: SegmentId[];
  waitingZones?: SegmentId[];
  straightWaitingZones?: SegmentId[];
};

function copy(plan: SignalPlan): MutablePlan {
  const out: MutablePlan = {
    phases: plan.phases.map((p) => ({ ...p, movements: p.movements.map((m) => ({ from: m.from, to: m.to })) })),
    offset: plan.offset,
  };
  if (plan.actuated !== undefined) out.actuated = plan.actuated;
  if (plan.yellow !== undefined) out.yellow = plan.yellow;
  if (plan.allRed !== undefined) out.allRed = plan.allRed;
  if (plan.controlledRight) out.controlledRight = [...plan.controlledRight];
  if (plan.waitingZones) out.waitingZones = [...plan.waitingZones];
  if (plan.straightWaitingZones) out.straightWaitingZones = [...plan.straightWaitingZones];
  return out;
}

const has = (p: { movements: readonly Movement[] }, m: Movement) => p.movements.some((x) => x.from === m.from && x.to === m.to);
const clampGreen = (g: number) => Math.min(SIGNAL_GREEN_MAX, Math.max(SIGNAL_GREEN_MIN, g));

/**
 * 时间条上拖条尾改周期：各相位绿灯按比例缩放，使绿灯总和变化 delta 秒（每个相位限制在绿灯上下限内，取整后的零头从绿灯最长的相位补起）。
 * 时间条拖动时的预览和提交共用。
 */
export function scaleGreens(greens: readonly number[], delta: number): number[] {
  const total = greens.reduce((a, g) => a + g, 0);
  const target = total + delta;
  const out = greens.map((g) => clampGreen(Math.round((g * target) / total)));
  let diff = target - out.reduce((a, g) => a + g, 0);
  const step = Math.sign(diff);
  while (diff !== 0) {
    let best = -1;
    out.forEach((g, i) => {
      const room = step > 0 ? g < SIGNAL_GREEN_MAX : g > SIGNAL_GREEN_MIN;
      if (room && (best < 0 || g > out[best]!)) best = i;
    });
    if (best < 0) break;
    out[best]! += step;
    diff -= step;
  }
  return out;
}

/** 空列表、没有值的可选字段不写键（与 clonePlan 的约定相同）；相位差落回 [0, 周期)。 */
function tidy(plan: MutablePlan): SignalPlan {
  if (plan.controlledRight?.length === 0) delete plan.controlledRight;
  if (plan.waitingZones?.length === 0) delete plan.waitingZones;
  if (plan.straightWaitingZones?.length === 0) delete plan.straightWaitingZones;
  if (!plan.actuated) delete plan.actuated;
  // 与默认值相同时不写键：同一状态只有一种存法
  if (plan.yellow === SIGNAL_YELLOW) delete plan.yellow;
  if (plan.allRed === SIGNAL_ALL_RED) delete plan.allRed;
  for (const p of plan.phases) if (p.minGreen === undefined) delete p.minGreen;
  const cycle = cycleLength(plan);
  plan.offset = cycle > 0 ? ((plan.offset % cycle) + cycle) % cycle : 0;
  return plan;
}

/** 受灯控的右转放进同一进口道直行亮绿灯的相位（没有直行时跟左转，再没有时跟这个进口道的任何流向，都没有时单独一个相位）。 */
function attachRight(j: PlanJunction, plan: MutablePlan, approach: SegmentId): void {
  const rights = j.movements.filter((m) => m.from === approach && m.turn === 'right');
  const turnOf = (x: Movement) => j.movements.find((m) => m.from === x.from && m.to === x.to)?.turn;
  const withTurn = (turn: JunctionMovement['turn'] | null) =>
    plan.phases.filter((p) => p.movements.some((x) => x.from === approach && (turn === null || turnOf(x) === turn)));
  let targets = withTurn('straight');
  if (targets.length === 0) targets = withTurn('left');
  if (targets.length === 0) targets = withTurn(null);
  for (const r of rights) {
    const m = { from: r.from, to: r.to };
    if (targets.length === 0) {
      const phase: MutablePhase = { movements: [m], green: NEW_PHASE_GREEN };
      if (plan.actuated) phase.minGreen = Math.min(DEFAULT_MIN_GREEN, phase.green);
      plan.phases.push(phase);
      targets = [phase];
      continue;
    }
    for (const p of targets) if (!has(p, m)) p.movements.push(m);
  }
}

/** 模板不适用的原因；适用时为 null。 */
export function templateProblem(kind: SignalTemplateKind, j: PlanJunction, plan: SignalPlan): string | null {
  if (!templateApplies(kind, j)) {
    if (kind === 'tee') return '只适用于丁字路口（三条路，其中两条相对）';
    return '只适用于十字路口（四条路，两两相对）';
  }
  if (!signalTemplate(kind, j, { controlledRight: plan.controlledRight })) return '这个路口按这个模板排不出 2 个以上的相位';
  return null;
}

/** 按一次操作改方案；做不到时返回原因。 */
export function editPlan(j: PlanJunction, current: SignalPlan, action: SignalPlanAction): SignalPlan | string {
  const plan = copy(current);
  const phase = 'phase' in action ? plan.phases[action.phase] : undefined;
  if ('phase' in action && !phase) return '这个相位已经不在了';
  switch (action.kind) {
    case 'template': {
      const problem = templateProblem(action.template, j, current);
      if (problem) return problem;
      const t = copy(signalTemplate(action.template, j, { controlledRight: current.controlledRight, crosswalks: j.crosswalks, gap: planGap(current) })!);
      t.offset = current.offset;
      if (current.yellow !== undefined) t.yellow = current.yellow;
      if (current.allRed !== undefined) t.allRed = current.allRed;
      if (current.actuated) {
        t.actuated = true;
        for (const p of t.phases) p.minGreen = Math.min(DEFAULT_MIN_GREEN, p.green);
        t.phases = pedestrianMinGreens(t.phases, j.movements, j.crosswalks ?? [], planGap(current)).map((p) => ({ ...p, movements: [...p.movements] }));
      }
      // 换了模板以后相位顺序变了，还满足条件的待转区、直行待行区才保留
      const zones = (current.waitingZones ?? []).filter((s) => waitingZoneProblem(j, t, s) === null);
      if (zones.length > 0) t.waitingZones = zones;
      const straight = (current.straightWaitingZones ?? []).filter((s) => straightWaitingZoneProblem(j, t, s) === null);
      if (straight.length > 0) t.straightWaitingZones = straight;
      return tidy(t);
    }
    case 'movement': {
      const m = { from: action.from, to: action.to };
      if (has(phase!, m)) phase!.movements = phase!.movements.filter((x) => x.from !== m.from || x.to !== m.to);
      else phase!.movements.push(m);
      return tidy(plan);
    }
    case 'green': {
      phase!.green = clampGreen(phase!.green + action.delta);
      if (phase!.minGreen !== undefined) phase!.minGreen = Math.min(phase!.minGreen, phase!.green);
      return tidy(plan);
    }
    case 'greenShift': {
      // 时间条上拖相位 phase 和下一个相位之间的分界线：前一个相位的绿灯加 delta，后一个减 delta，周期不变
      const next = plan.phases[action.phase + 1];
      if (!next) return '最后一个相位的右边没有分界线';
      const a = phase!.green + action.delta;
      const b = next.green - action.delta;
      if (a < SIGNAL_GREEN_MIN || b < SIGNAL_GREEN_MIN) return `绿灯至少 ${SIGNAL_GREEN_MIN} s`;
      if (a > SIGNAL_GREEN_MAX || b > SIGNAL_GREEN_MAX) return `绿灯最多 ${SIGNAL_GREEN_MAX} s`;
      phase!.green = a;
      next.green = b;
      for (const p of [phase!, next]) if (p.minGreen !== undefined) p.minGreen = Math.min(p.minGreen, p.green);
      return tidy(plan);
    }
    case 'cycle': {
      const greens = scaleGreens(plan.phases.map((p) => p.green), action.delta);
      if (greens.every((g, i) => g === plan.phases[i]!.green)) return action.delta > 0 ? `各相位绿灯已到 ${SIGNAL_GREEN_MAX} s` : `各相位绿灯已到 ${SIGNAL_GREEN_MIN} s`;
      plan.phases.forEach((p, i) => {
        p.green = greens[i]!;
        if (p.minGreen !== undefined) p.minGreen = Math.min(p.minGreen, p.green);
      });
      return tidy(plan);
    }
    case 'minGreen': {
      if (phase!.minGreen === undefined) return '定时控制没有最短绿灯';
      phase!.minGreen = Math.min(phase!.green, Math.max(SIGNAL_GREEN_MIN, phase!.minGreen + action.delta));
      return tidy(plan);
    }
    case 'movePhase': {
      const k = action.phase + action.delta;
      if (k < 0 || k >= plan.phases.length) return action.delta < 0 ? '已经是第一个相位' : '已经是最后一个相位';
      [plan.phases[action.phase], plan.phases[k]] = [plan.phases[k]!, plan.phases[action.phase]!];
      return tidy(plan);
    }
    case 'deletePhase': {
      if (plan.phases.length <= 2) return '至少要 2 个相位';
      plan.phases.splice(action.phase, 1);
      return tidy(plan);
    }
    case 'addPhase': {
      const p: MutablePhase = { movements: [], green: NEW_PHASE_GREEN };
      if (plan.actuated) p.minGreen = Math.min(DEFAULT_MIN_GREEN, p.green);
      plan.phases.push(p);
      return tidy(plan);
    }
    case 'addWalkPhase': {
      const crosswalks = j.crosswalks ?? [];
      if (crosswalks.length === 0) return '这个路口没有要过街的行人';
      // 单独一个相位放行：绿灯 + 绿闪（黄灯）≥ 最长横道的行人最短绿灯；按"加减绿灯"的步长取整
      const need = Math.max(...crosswalks.map((c) => pedestrianGreenNeed(c.walkLength))) - planGap(current).yellow;
      const p: MutablePhase = { movements: [], green: clampGreen(Math.ceil(need / WALK_PHASE_STEP) * WALK_PHASE_STEP) };
      // 感应控制下这个相位没有车辆来延长，按最短绿灯结束，所以最短绿灯取满
      if (plan.actuated) p.minGreen = p.green;
      plan.phases.push(p);
      return tidy(plan);
    }
    case 'controlledRight': {
      const list = (plan.controlledRight ?? []).filter((s) => s !== action.approach);
      if (action.on) {
        plan.controlledRight = [...list, action.approach];
        attachRight(j, plan, action.approach);
      } else {
        plan.controlledRight = list;
        const isRight = (x: Movement) =>
          x.from === action.approach && j.movements.some((m) => m.from === x.from && m.to === x.to && m.turn === 'right');
        // 去掉右转后空了的相位删掉（相位只剩不到 2 个时保留，交给检查说明）
        plan.phases = plan.phases
          .map((p) => ({ ...p, movements: p.movements.filter((x) => !isRight(x)) }))
          .filter((p, i, all) => p.movements.length > 0 || current.phases[i]!.movements.length === 0 || all.length <= 2);
      }
      return tidy(plan);
    }
    case 'waitingZone': {
      const list = (plan.waitingZones ?? []).filter((s) => s !== action.approach);
      plan.waitingZones = action.on ? [...list, action.approach] : list;
      return tidy(plan);
    }
    case 'straightWaitingZone': {
      const list = (plan.straightWaitingZones ?? []).filter((s) => s !== action.approach);
      plan.straightWaitingZones = action.on ? [...list, action.approach] : list;
      return tidy(plan);
    }
    case 'actuated': {
      plan.actuated = action.on;
      for (const p of plan.phases) {
        if (action.on) p.minGreen = Math.min(DEFAULT_MIN_GREEN, p.green);
        else delete p.minGreen;
      }
      return tidy(plan);
    }
    case 'offset': {
      plan.offset += action.delta;
      return tidy(plan);
    }
    case 'yellow': {
      const v = planGap(plan).yellow + action.delta;
      if (v < SIGNAL_YELLOW_MIN || v > SIGNAL_YELLOW_MAX) return `黄灯要在 ${SIGNAL_YELLOW_MIN}–${SIGNAL_YELLOW_MAX} s 之间`;
      plan.yellow = v;
      return tidy(plan);
    }
    case 'allRed': {
      const v = planGap(plan).allRed + action.delta;
      if (v < SIGNAL_ALL_RED_MIN || v > SIGNAL_ALL_RED_MAX) return `全红要在 ${SIGNAL_ALL_RED_MIN}–${SIGNAL_ALL_RED_MAX} s 之间`;
      plan.allRed = v;
      return tidy(plan);
    }
  }
}

/** 每次修改的撤销记录名。 */
export function planActionLabel(action: SignalPlanAction): string {
  switch (action.kind) {
    case 'template':
      return '套用配时模板';
    case 'movement':
      return '改相位的放行流向';
    case 'green':
    case 'greenShift':
    case 'minGreen':
      return '改绿灯时长';
    case 'cycle':
      return '改周期';
    case 'movePhase':
      return '调整相位顺序';
    case 'deletePhase':
      return '删除相位';
    case 'addPhase':
      return '增加相位';
    case 'addWalkPhase':
      return '增加行人专用相位';
    case 'controlledRight':
      return action.on ? '右转受灯控' : '右转不受灯控';
    case 'waitingZone':
      return action.on ? '设左转待转区' : '取消左转待转区';
    case 'straightWaitingZone':
      return action.on ? '设直行待行区' : '取消直行待行区';
    case 'actuated':
      return action.on ? '改为感应控制' : '改为定时控制';
    case 'offset':
      return '改相位差';
    case 'yellow':
      return '改黄灯时长';
    case 'allRed':
      return '改全红时长';
  }
}
