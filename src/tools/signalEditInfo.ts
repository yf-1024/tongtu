import { approachShortName, compassName } from '../core/geometry/directions';
import { SIGNAL_TEMPLATE_KINDS, defaultControlKind, defaultSignalPlan } from '../core/geometry/junctionControl';
import {
  conflictReason,
  controlledRightProblem,
  isControlledMovement,
  movementName,
  signalPlanProblems,
  straightWaitingZoneProblem,
  waitingZoneProblem,
} from '../core/geometry/signalPlanCheck';
import type { Crosswalk } from '../core/geometry/crosswalkFlow';
import { PED_RED_MAX, pedestrianGreenNeed, pedestrianTiming, releaseTable, timedCrosswalks } from '../core/geometry/pedestrianSignal';
import type { EffectiveControl, JunctionGeometry, JunctionMovement, StraightZoneIssue } from '../core/geometry/types';
import { waitingZoneStops } from '../core/geometry/waitingZones';
import { straightZoneIssueIfSet } from '../core/network/controlOperations';
import { actuatedMinGreen, cycleLength, planGap } from '../core/network/signals';
import { armMotorLanes } from '../core/network/laneLinks';
import type { ApproachSign, JunctionControl, NodeId, PedestrianLevel, RoadClass, SegmentId, SignalPlan } from '../core/network/types';
import type { NetworkView } from '../core/network/view';
import { displayedControl } from '../render/signals/displayControl';
import type {
  ControlMode,
  PedestrianInfo,
  SignalApproachInfo,
  SignalEditInfo,
  SignalMovementCell,
  SignalPedestrianRow,
  SignalPhaseRow,
  SignalPlanInfo,
  SignalTimelineRow,
} from './signalEditTypes';
import { SIGNAL_TEMPLATE_LABELS } from './signalEditTypes';
import { editPlan, templateProblem } from './signalPlanEdit';

// 信号模式子面板要显示的数据：从路口几何和生效的控制方式算出来，面板只管画。

const TURN_ORDER: Readonly<Record<JunctionMovement['turn'], number>> = { left: 0, straight: 1, right: 2, uturn: 3 };

type CellTurn = SignalMovementCell['turn'];

/** 名字相同的（两条臂朝向相近）补上序号区分。 */
export function disambiguate(names: readonly string[]): string[] {
  const counts = new Map<string, number>();
  for (const n of names) counts.set(n, (counts.get(n) ?? 0) + 1);
  const seen = new Map<string, number>();
  return names.map((n) => {
    if (counts.get(n)! < 2) return n;
    const k = (seen.get(n) ?? 0) + 1;
    seen.set(n, k);
    return `${n}（${k}）`;
  });
}

export const WAITING_TOO_SMALL = '路口太小，放不下待转区';

/** 规则上能设、但几何上一条左转连接都放不下待转区（不到 6 m，或不与前一相位的车流相交）时的原因。 */
function tooSmall(j: JunctionGeometry, plan: SignalPlan, s: SegmentId): string | null {
  return waitingZoneStops(j, plan, s).size === 0 ? WAITING_TOO_SMALL : null;
}

/** 直行待行区放不出来的原因（GB 51038-2015 第 12.6.4、12.6.6 条）。 */
export const STRAIGHT_ZONE_ISSUES: Readonly<Record<StraightZoneIssue, string>> = {
  noLane: '没有专用直行车道，不能设直行待行区',
  tooSmall: '路口太小，放不下直行待行区',
  crossing: '会与其他待行区的标线交叉，不能设直行待行区',
};

/** 有驶入流向的臂，按 arms 的顺序（方位角逆时针）。 */
function approachArms(j: JunctionGeometry) {
  return j.arms.filter((a, i) => j.arms.findIndex((b) => b.segmentId === a.segmentId) === i && j.movements.some((m) => m.from === a.segmentId));
}

/**
 * 界面上的流向名字。五岔路口一个进口有两个左转（或两个右转）时，只写"东进口左转"分不清，
 * 补上驶向哪个方向，如"东进口左转（往南）"；时间条的行也靠名字区分。
 */
function movementLabel(j: JunctionGeometry, m: JunctionMovement): string {
  const name = movementName(j, m);
  const same = j.movements.filter((x) => x.from === m.from && x.turn === m.turn).length;
  const to = j.arms.find((a) => a.segmentId === m.to);
  return same > 1 && to ? `${name}（往${compassName(to.angle)}）` : name;
}

/** 相位表里一个进口道的流向（不含掉头），左转、直行、右转的顺序。 */
function approachMovements(j: JunctionGeometry, s: SegmentId): JunctionMovement[] {
  return j.movements.filter((m) => m.from === s && m.turn !== 'uturn').sort((a, b) => TURN_ORDER[a.turn] - TURN_ORDER[b.turn]);
}

function phaseRows(j: JunctionGeometry, plan: SignalPlan, labels: ReadonlyMap<SegmentId, string>): SignalPhaseRow[] {
  const right = new Set(plan.controlledRight ?? []);
  return plan.phases.map((p, i) => {
    const approaches = [...labels].map(([s, label]) => ({
      segmentId: s,
      label,
      cells: approachMovements(j, s).map((m): SignalMovementCell => {
        const on = p.movements.some((x) => x.from === m.from && x.to === m.to);
        let blocked: string | null = null;
        if (!on && m.turn === 'right' && !right.has(m.from)) {
          blocked = '右转不受灯控（红灯时让行通过）：先在进口设置里打开这个进口的“右转受灯控”';
        } else if (!on) {
          const reasons = p.movements.map((x) => conflictReason(j, m, x)).filter((r): r is string => r !== null);
          if (reasons.length > 0) blocked = reasons.join('；');
        }
        return { from: m.from, to: m.to, turn: m.turn as CellTurn, name: movementLabel(j, m), on, blocked };
      }),
    }));
    const removed = editPlan(j, plan, { kind: 'deletePhase', phase: i });
    let deleteProblem: string | null = typeof removed === 'string' ? removed : null;
    if (deleteProblem === null && typeof removed !== 'string') {
      const problems = signalPlanProblems(j, removed);
      if (problems.length > 0) deleteProblem = `删掉后${problems[0]}`;
    }
    return { green: p.green, minGreen: plan.actuated ? (p.minGreen ?? p.green) : null, approaches, deleteProblem, walkOnly: p.movements.length === 0 };
  });
}

function timelineRows(j: JunctionGeometry, plan: SignalPlan): SignalTimelineRow[] {
  const right = new Set(plan.controlledRight ?? []);
  const rows: SignalTimelineRow[] = [];
  for (const arm of approachArms(j)) {
    for (const m of approachMovements(j, arm.segmentId)) {
      if (!isControlledMovement(m, right)) continue;
      const phases = plan.phases.flatMap((p, i) => (p.movements.some((x) => x.from === m.from && x.to === m.to) ? [i] : []));
      rows.push({ name: movementLabel(j, m), turn: m.turn as CellTurn, phases });
    }
  }
  return rows;
}

/** 横道的方位名（横穿的臂），如"北"；朝向相近的补序号。 */
function crosswalkNames(j: JunctionGeometry, crosswalks: readonly Crosswalk[]): string[] {
  const angles = new Map(j.arms.map((a) => [`${a.segmentId}:${a.end}`, a.angle]));
  return disambiguate(crosswalks.map((c) => compassName(angles.get(`${c.segmentId}:${c.end}`)!)));
}

/**
 * 每条要算行人最短绿灯的横道（timedCrosswalks）一行行人灯。时段按方案的绿灯（感应控制是最长绿灯）画；
 * 不足按最短绿灯判断（感应控制可能按最短绿灯结束相位）；行人红灯按最长绿灯算。
 */
function pedestrianRows(j: JunctionGeometry, plan: SignalPlan, crosswalks: readonly Crosswalk[]): SignalPedestrianRow[] {
  const names = crosswalkNames(j, crosswalks);
  const timed = timedCrosswalks(crosswalks);
  const table = releaseTable(plan.phases, j.movements, timed);
  const greens = plan.phases.map((p) => p.green);
  const mins = plan.actuated ? plan.phases.map(actuatedMinGreen) : greens;
  return timed.map((c, i) => {
    const gap = planGap(plan);
    const timing = pedestrianTiming(table[i]!, greens, gap);
    const need = pedestrianGreenNeed(c.walkLength);
    const walk = plan.actuated ? pedestrianTiming(table[i]!, mins, gap).shortestWalk : timing.shortestWalk;
    let short: string | null = null;
    if (walk === 0) short = '没有放行这条横道的相位';
    else if (walk < need - 1e-9) {
      const by = plan.actuated ? '按最短绿灯算' : '';
      short = `行人绿灯 ${walk} s（含绿闪${by ? `，${by}` : ''}），过街要 ${Math.ceil(need)} s，差 ${Math.ceil(need - walk)} s`;
    }
    return {
      name: names[crosswalks.indexOf(c)]!,
      need: Math.ceil(need),
      windows: timing.windows,
      short,
      longRed: timing.longestRed > PED_RED_MAX ? `行人红灯最长 ${timing.longestRed} s，超过 ${PED_RED_MAX} s` : null,
    };
  });
}

function planInfo(
  j: JunctionGeometry,
  plan: SignalPlan,
  autoPlan: boolean,
  labels: ReadonlyMap<SegmentId, string>,
  crosswalks: readonly Crosswalk[],
): SignalPlanInfo {
  return {
    phases: phaseRows(j, plan, labels),
    autoPlan,
    actuated: plan.actuated === true,
    offset: plan.offset,
    yellow: planGap(plan).yellow,
    allRed: planGap(plan).allRed,
    cycle: cycleLength(plan),
    templates: SIGNAL_TEMPLATE_KINDS.map((kind) => ({ kind, label: SIGNAL_TEMPLATE_LABELS[kind], problem: templateProblem(kind, j, plan) })),
    timeline: timelineRows(j, plan),
    pedestrians: pedestrianRows(j, plan, crosswalks),
  };
}

/**
 * 把当前生效的控制原样存成玩家的设定：自动配时的方案、自动无信号路口的默认标志都带上。
 * ?signals=off 只改画面和模拟是否启用自动装的灯，这里仍按 core 里生效的控制写，不写成"无信号"。
 */
export function keepControl(control: EffectiveControl): JunctionControl {
  return control.kind === 'signal' ? { kind: 'signal', plan: control.plan } : { kind: 'unsignalized', signs: control.signs };
}

/** 无信号路口按标志个数推出的控制方式：都有标志是让行，都没有是无控制，其余是主路优先。 */
export function modeOfSigns(signs: number, inboundArms: number): Exclude<ControlMode, 'signal'> {
  if (signs === 0) return 'none';
  return signs >= inboundArms ? 'allYield' : 'priority';
}

const CLASS_RANK: Readonly<Record<RoadClass, number>> = { local: 0, ramp: 1, collector: 1, arterial: 2, expressway: 3, highway: 4 };

/**
 * "主路优先"的让行标志：主路的进口没有标志，其余有驶入车道的进口减速让行。
 * 主路取道路等级最高的臂；最高等级的臂不是正好两条时，取含最高等级臂、机动车道数之和最多的一对相对臂。
 */
export function priorityRoadSigns(view: NetworkView, j: Pick<JunctionGeometry, 'nodeId' | 'oppositePairs'>): ApproachSign[] {
  const arms = armMotorLanes(view, j.nodeId);
  const rank = (s: SegmentId): number => {
    const seg = view.getSegment(s);
    const cs = seg && view.getCrossSection(seg.crossSectionId);
    return cs ? CLASS_RANK[cs.roadClass] : 0;
  };
  const top = Math.max(...arms.map((a) => rank(a.segmentId)));
  const best = arms.filter((a) => rank(a.segmentId) === top).map((a) => a.segmentId);
  let main: readonly SegmentId[] = best;
  if (best.length !== 2) {
    const lanes = (s: SegmentId) => {
      const a = arms.find((x) => x.segmentId === s);
      return a ? a.inbound.length + a.outbound.length : 0;
    };
    const pairs = j.oppositePairs.filter((p) => best.includes(p[0]) || best.includes(p[1]));
    const score = (p: readonly SegmentId[]) => rank(p[0]!) + rank(p[1]!) + (lanes(p[0]!) + lanes(p[1]!)) / 100;
    const pick = [...pairs].sort((a, b) => score(b) - score(a))[0];
    // 没有相对的臂（如三岔同级）时取等级和车道数排前两位的臂，否则全部算主路、一个标志都不设
    main = pick ?? [...arms].sort((a, b) => rank(b.segmentId) - rank(a.segmentId) || lanes(b.segmentId) - lanes(a.segmentId) || a.segmentId - b.segmentId).slice(0, 2).map((a) => a.segmentId);
  }
  return arms
    .filter((a) => a.inbound.length > 0 && !main.includes(a.segmentId))
    .map((a) => a.segmentId)
    .sort((a, b) => a - b)
    .map((approach) => ({ approach, sign: 'yield' as const }));
}

/** 每个有驶入车道的进口都减速让行（"让行"）。 */
export function allYieldSigns(view: NetworkView, nodeId: NodeId): ApproachSign[] {
  return armMotorLanes(view, nodeId)
    .filter((a) => a.inbound.length > 0)
    .map((a) => a.segmentId)
    .sort((a, b) => a - b)
    .map((approach) => ({ approach, sign: 'yield' as const }));
}

/**
 * 选中路口的信号模式数据；不是路口时为 null。autoSignals 为假（?signals=off）时自动装的灯按无信号显示。
 * crosswalks 是这个路口的横道（GeometryCache.getCrosswalks）。
 */
export function signalEditInfo(
  view: NetworkView,
  j: JunctionGeometry,
  autoSignals: boolean,
  crosswalks: readonly Crosswalk[],
): Omit<SignalEditInfo, 'pedestrians' | 'phase'> | null {
  const shown = displayedControl(j, autoSignals);
  const actual = j.control;
  if (!shown || !actual) return null;
  const node = view.getNode(j.nodeId);
  const arms = approachArms(j);
  const names = disambiguate(arms.map((a) => approachShortName(a.angle)));
  const labels = new Map(arms.map((a, i) => [a.segmentId, disambiguate(arms.map((b) => compassName(b.angle)))[i]!]));
  const autoPlanAvailable = defaultSignalPlan(j) !== null;
  const autoKind = autoSignals && autoPlanAvailable && defaultControlKind(view, j) === 'signal' ? 'signal' : 'unsignalized';
  const plan = shown.kind === 'signal' ? shown.plan : null;
  const signs = shown.kind === 'unsignalized' ? shown.signs : [];
  const approaches = arms.map((a, i): SignalApproachInfo => {
    const s = a.segmentId;
    const controlledRight = plan?.controlledRight?.includes(s) ?? false;
    const waitingZone = plan?.waitingZones?.includes(s) ?? false;
    const straightZone = plan?.straightWaitingZones?.includes(s) ?? false;
    const straightRule = plan ? straightWaitingZoneProblem(j, plan, s) : null;
    const issue = !plan || straightRule !== null ? null : straightZone ? (j.straightZoneIssues?.find((x) => x.approach === s)?.issue ?? null) : straightZoneIssueIfSet(view, j.nodeId, plan, s);
    return {
      segmentId: s,
      name: names[i]!,
      sign: signs.find((x) => x.approach === s)?.sign ?? null,
      controlledRight,
      rightProblem: controlledRight ? null : controlledRightProblem(j, s),
      waitingZone,
      waitingProblem: waitingZone || !plan ? null : (waitingZoneProblem(j, plan, s) ?? tooSmall(j, plan, s)),
      waitingNote: waitingZone && plan && waitingZoneStops(j, plan, s).size === 0 ? `${WAITING_TOO_SMALL}：现在没有画出，左转车照常在停止线前等` : null,
      straightZone,
      straightProblem: straightZone || !plan ? null : (straightRule ?? (issue ? STRAIGHT_ZONE_ISSUES[issue] : null)),
      straightNote: straightZone && issue ? `${STRAIGHT_ZONE_ISSUES[issue]}：现在没有画出，直行车照常在停止线前等` : null,
    };
  });
  return {
    nodeId: j.nodeId,
    mode: shown.kind === 'signal' ? 'signal' : modeOfSigns(signs.length, armMotorLanes(view, j.nodeId).filter((a) => a.inbound.length > 0).length),
    auto: node?.control === undefined,
    autoKind,
    approaches,
    plan: plan && shown.kind === 'signal' ? planInfo(j, plan, shown.autoPlan, labels, crosswalks) : null,
    signsBlocked: actual.kind === 'signal' && shown.kind === 'unsignalized' ? '自动装的灯已被调试参数 signals=off 关掉；要设让行标志，先在面板顶上选“让行”“主路优先”或“无控制”' : null,
    signalProblem: plan || autoPlanAvailable ? null : '这个路口没有能放进相位的流向，装不了信号灯',
  };
}

/** 选中路口的行人过街；没有横道时为 null。crosswalks 是这个路口的横道（GeometryCache.getCrosswalks）。 */
export function pedestrianInfo(j: JunctionGeometry, crosswalks: readonly Crosswalk[], level: PedestrianLevel): PedestrianInfo | null {
  if (crosswalks.length === 0) return null;
  const names = crosswalkNames(j, crosswalks);
  return { level, crosswalks: crosswalks.map((c, i) => ({ segmentId: c.segmentId, end: c.end, name: names[i]!, length: Math.round(c.length), flow: c.flow })) };
}
