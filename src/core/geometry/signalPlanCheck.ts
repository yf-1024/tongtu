import { cycleLength, movementKey } from '../network/signals';
import type { Movement, SegmentId, SignalPhase, SignalPlan } from '../network/types';
import { pedestrianSetting } from './constants';
import { approachShortName } from './directions';
import { type ControlBasis, autoGreen, isOppositePair } from './junctionControl';
import type { JunctionGeometry, JunctionMovement, TurnType } from './types';

// 信号配时方案相对路口几何的检查（docs/modules/junction-control.md"配时方案检查"）：流向存在、冲突、待转区、受灯控右转。
// 修改操作用它拒绝不合法的方案，界面用同样的函数置灰和说明原因。

const TURN_NAMES: Readonly<Record<TurnType, string>> = { left: '左转', straight: '直行', right: '右转', uturn: '掉头' };

type Junction = ControlBasis & Pick<JunctionGeometry, 'movementConflicts'>;
/** 判断待转区条件用到的路口信息。 */
export type ZoneBasis = Pick<ControlBasis, 'arms' | 'movements'>;

function indexOf(j: Junction, m: Movement): number {
  return j.movements.findIndex((x) => x.from === m.from && x.to === m.to);
}

/** 进口道的名字，如"东进口"。 */
export function approachName(j: Pick<ControlBasis, 'arms'>, s: SegmentId): string {
  const arm = j.arms.find((a) => a.segmentId === s);
  return arm ? approachShortName(arm.angle) : `路段 ${s}`;
}

/** 流向的名字，如"东进口直行"。 */
export function movementName(j: Junction, m: Movement): string {
  const jm = j.movements[indexOf(j, m)];
  return `${approachName(j, m.from)}${jm ? TURN_NAMES[jm.turn] : `驶向路段 ${m.to}`}`;
}

/**
 * a、b 放进同一相位时的冲突说明，如"东进口直行与北进口直行冲突"；可以放进同一相位时为 null。
 * 冲突的两个流向来自相对的臂时允许（由让行规则解决：左转让对向直行，右转让对向左转）。
 */
export function conflictReason(j: Junction, a: Movement, b: Movement): string | null {
  const ia = indexOf(j, a);
  const ib = indexOf(j, b);
  if (ia < 0 || ib < 0 || !j.movementConflicts[ia]!.includes(ib)) return null;
  if (isOppositePair(j.oppositePairs, a.from, b.from)) return null;
  return `${movementName(j, a)}与${movementName(j, b)}冲突`;
}

/** 受灯控的流向：不是掉头，也不是不受灯控的右转。 */
export function isControlledMovement(m: JunctionMovement, controlledRight: ReadonlySet<SegmentId>): boolean {
  return m.turn !== 'uturn' && (m.turn !== 'right' || controlledRight.has(m.from));
}

/** 进口道能不能设右转受灯控：要有右转流向。可以时为 null。 */
export function controlledRightProblem(j: Junction, approach: SegmentId): string | null {
  return j.movements.some((m) => m.from === approach && m.turn === 'right') ? null : `${approachName(j, approach)}没有右转，不能设右转受灯控`;
}

/**
 * 进口道能不能设左转待转区：这个进口道有且只有一个左转流向；它第一次亮绿灯的相位，
 * 前一个相位（循环意义上）里同一进口道的直行亮绿灯、左转不亮。可以时为 null。
 */
export function waitingZoneProblem(j: ZoneBasis, plan: SignalPlan, approach: SegmentId): string | null {
  const name = approachName(j, approach);
  const lefts = j.movements.filter((m) => m.from === approach && m.turn === 'left');
  if (lefts.length !== 1) return `${name}${lefts.length === 0 ? '没有左转' : '有不止一个左转流向'}，不能设左转待转区`;
  const left = lefts[0]!;
  const straights = j.movements.filter((m) => m.from === approach && m.turn === 'straight');
  const has = (p: SignalPhase, m: JunctionMovement) => p.movements.some((x) => x.from === m.from && x.to === m.to);
  const n = plan.phases.length;
  const first = plan.phases.findIndex((p) => has(p, left));
  if (first < 0) return `${name}左转没有亮绿灯的相位，不能设左转待转区`;
  const prev = plan.phases[(first - 1 + n) % n]!;
  if (has(prev, left) || !straights.some((s) => has(prev, s))) {
    return `${name}左转第一次亮绿灯的前一个相位里，同一进口的直行要亮绿灯、左转不亮，才能设左转待转区`;
  }
  return null;
}

/**
 * 进口道能不能设直行待行区（GB 51038-2015 第 12.6.5 条"先放行横向道路左转，后放行本方向直行"）：这个进口道有直行流向；
 * 直行第一次亮绿灯的相位，前一个相位（循环意义上）是左转相位：这个进口道没有流向亮绿灯，有别的进口道的左转亮绿灯，
 * 没有直行亮绿灯（两相位里横向的左转与横向直行同一相位，横向直行一开始就穿过本方向的直行路径，待行区用不上）。可以时为 null。
 * 有没有专用直行车道、放不放得下、与其他待行区交不交叉是几何的事，见 waitingZones.ts 的 placeWaitingZones。
 */
export function straightWaitingZoneProblem(j: ZoneBasis, plan: SignalPlan, approach: SegmentId): string | null {
  const name = approachName(j, approach);
  const straights = j.movements.filter((m) => m.from === approach && m.turn === 'straight');
  if (straights.length === 0) return `${name}没有直行，不能设直行待行区`;
  const has = (p: SignalPhase, m: JunctionMovement) => p.movements.some((x) => x.from === m.from && x.to === m.to);
  const n = plan.phases.length;
  const first = plan.phases.findIndex((p) => straights.some((s) => has(p, s)));
  if (first < 0) return `${name}直行没有亮绿灯的相位，不能设直行待行区`;
  const prev = plan.phases[(first - 1 + n) % n]!;
  const turnOf = (x: Movement) => j.movements.find((m) => m.from === x.from && m.to === x.to)?.turn;
  const crossLeft = prev.movements.some((x) => x.from !== approach && turnOf(x) === 'left');
  if (prev.movements.some((x) => x.from === approach || turnOf(x) === 'straight') || !crossLeft) {
    return `${name}直行第一次亮绿灯的前一个相位要是别的进口的左转相位（这个进口没有流向、任何进口没有直行亮绿灯），才能设直行待行区`;
  }
  return null;
}

/** 方案放在这个路口上违反了哪些规则（中文），空数组表示合法。结构规则（范围、重复）见 controlRules.ts。 */
export function signalPlanProblems(j: Junction, plan: SignalPlan): string[] {
  const errors: string[] = [];
  const right = new Set(plan.controlledRight ?? []);
  const lit = new Set<string>();
  plan.phases.forEach((p, i) => {
    const valid: Movement[] = [];
    for (const m of p.movements) {
      const jm = j.movements[indexOf(j, m)];
      if (!jm) {
        errors.push(`第 ${i + 1} 个相位里的流向（路段 ${m.from} → ${m.to}）在这个路口不存在`);
        continue;
      }
      if (jm.turn === 'right' && !right.has(m.from)) {
        errors.push(`${approachName(j, m.from)}右转不受灯控，不能放进相位`);
        continue;
      }
      lit.add(movementKey(m));
      valid.push(m);
    }
    for (let a = 0; a < valid.length; a++) {
      for (let b = a + 1; b < valid.length; b++) {
        const r = conflictReason(j, valid[a]!, valid[b]!);
        if (r) errors.push(`第 ${i + 1} 个相位里${r}`);
      }
    }
  });
  for (const m of j.movements) {
    if (isControlledMovement(m, right) && !lit.has(movementKey(m))) errors.push(`${movementName(j, m)}没有在任何相位里亮绿灯`);
  }
  for (const s of plan.controlledRight ?? []) {
    const r = controlledRightProblem(j, s);
    if (r) errors.push(r);
  }
  for (const s of plan.waitingZones ?? []) {
    const r = waitingZoneProblem(j, plan, s);
    if (r) errors.push(r);
  }
  for (const s of plan.straightWaitingZones ?? []) {
    const r = straightWaitingZoneProblem(j, plan, s);
    if (r) errors.push(r);
  }
  return errors;
}

/**
 * 车道连接变了以后整理已存的方案：不再存在的流向从相位里去掉，因此空了的相位删掉（原来就空的行人专用相位保留），
 * 不再满足条件的受灯控右转、待转区、直行待行区去掉（受灯控右转去掉时它的右转流向也从相位里去掉）。
 * 新出现的受灯控流向放进同一进口道直行亮绿灯的相位（没有直行时跟这个进口道的其他流向，都没有时单独加一个相位）。
 * 整理后剩下不到 2 个相位、或者仍然不合法（例如新的连接让同一相位里出现了不允许的冲突）时返回 undefined，恢复自动配时。
 */
export function reconcilePlan(j: Junction, plan: SignalPlan): SignalPlan | undefined {
  const exists = (m: Movement) => indexOf(j, m) >= 0;
  const controlledRight = (plan.controlledRight ?? []).filter((s) => controlledRightProblem(j, s) === null);
  const right = new Set(controlledRight);
  const keep = (m: Movement) => exists(m) && (j.movements[indexOf(j, m)]!.turn !== 'right' || right.has(m.from));
  const phases: { movements: Movement[]; green: number; minGreen?: number }[] = [];
  for (const p of plan.phases) {
    const movements = p.movements.filter(keep).map((m) => ({ from: m.from, to: m.to }));
    // 原来就没有流向的相位是行人专用相位（pedestrianSignal.ts），保留；流向都没了才变空的删掉。行人开关关掉时都删掉（改动前的规则）
    if (movements.length === 0 && (p.movements.length > 0 || !pedestrianSetting.enabled)) continue;
    phases.push({ ...p, movements });
  }
  const lit = new Set(phases.flatMap((p) => p.movements.map(movementKey)));
  for (const m of j.movements) {
    if (!isControlledMovement(m, right) || lit.has(movementKey(m))) continue;
    const add = { from: m.from, to: m.to };
    const same = (turn: TurnType | null) => (p: { movements: Movement[] }) =>
      p.movements.some((x) => x.from === m.from && (turn === null || j.movements[indexOf(j, x)]!.turn === turn));
    let targets = phases.filter(same('straight'));
    if (targets.length === 0) targets = phases.filter(same(null));
    if (targets.length === 0) phases.push({ movements: [add], green: autoGreen([add], j) });
    else for (const p of targets) p.movements.push(add);
  }
  if (phases.length < 2) return undefined;
  const out: { -readonly [K in keyof SignalPlan]: SignalPlan[K] } = { ...plan, phases };
  if (controlledRight.length > 0) out.controlledRight = controlledRight;
  else delete out.controlledRight;
  const zones = (plan.waitingZones ?? []).filter((s) => waitingZoneProblem(j, out, s) === null);
  if (zones.length > 0) out.waitingZones = zones;
  else delete out.waitingZones;
  const straightZones = (plan.straightWaitingZones ?? []).filter((s) => straightWaitingZoneProblem(j, out, s) === null);
  if (straightZones.length > 0) out.straightWaitingZones = straightZones;
  else delete out.straightWaitingZones;
  // 相位变了周期也变了，相位差要落回 [0, 周期)
  out.offset = out.offset % cycleLength(out);
  return signalPlanProblems(j, out).length === 0 ? out : undefined;
}
