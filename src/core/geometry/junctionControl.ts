import { isMotorUse, laneInfos } from '../network/crossSections';
import type { SignalGap } from '../network/signals';
import { DEFAULT_AUTO_SIGNAL_CLASS, signalClassesOf } from '../network/trafficSettings';
import type { NetworkView } from '../network/view';
import type { ApproachSign, AutoSignalClass, CrossSection, JunctionControl, Movement, RoadClass, SegmentId, SignalPhase, SignalPlan } from '../network/types';
import type { JunctionLayout } from './junctionLayout';
import { junctionCrosswalks } from './crosswalkFlow';
import { armLaneTable, lanePart, mainSideArm } from './laneConnections';
import { buildMovements, computeMovementConflicts, findOppositePairs } from './movements';
import { type SignalCrosswalk, pedestrianGreens, pedestrianMinGreens, timedCrosswalks } from './pedestrianSignal';
import { waitingZoneStops } from './waitingZones';
import type {
  EffectiveControl,
  JunctionArm,
  JunctionGeometry,
  JunctionMovement,
  LaneConnection,
  OppositePair,
  SegmentEnd,
  SegmentEndCap,
} from './types';

// 默认控制方式、配时模板和自动配时（docs/modules/junction-control.md"默认控制方式""配时模板和自动配时"）。
// 这些规则要用到流向、转向和车道数，都从几何的结果算，所以放在几何层；修改操作和界面调用它们。

/** 算控制方式用到的路口信息（JunctionGeometry 满足它）。 */
export interface ControlBasis {
  readonly arms: readonly Pick<JunctionArm, 'segmentId' | 'angle'>[];
  readonly movements: readonly JunctionMovement[];
  readonly oppositePairs: readonly OppositePair[];
  /** 臂的左转展宽新增的车道（laneIndex），按路段 id；右转展宽新增的车道增加直行能力，不在里面。 */
  readonly widenedLanes?: ReadonlyMap<SegmentId, readonly number[]>;
  /** 主辅路臂的辅幅车道（laneIndex），按路段 id；辅幅不和主幅左转抢绿灯，不计入进口车道数。 */
  readonly sideLanes?: ReadonlyMap<SegmentId, readonly number[]>;
}

export type SignalTemplateKind = 'twoPhase' | 'fourPhase' | 'tee' | 'rotation';

export const SIGNAL_TEMPLATE_KINDS: readonly SignalTemplateKind[] = ['twoPhase', 'fourPhase', 'tee', 'rotation'];

/** 让行标志规则里的主要道路等级：次干路及以上（GB 51038-2015 第 13.6.2 条），加匝道。 */
const MAJOR_CLASSES: ReadonlySet<RoadClass> = new Set<RoadClass>(['collector', 'arterial', 'expressway', 'highway', 'ramp']);
const FREEWAY_CLASSES: ReadonlySet<RoadClass | undefined> = new Set<RoadClass | undefined>(['expressway', 'highway', 'ramp']);

/** 自动配时的绿灯：clamp(10 + 4 × L, 15, 40) 秒。 */
const AUTO_GREEN_BASE = 10;
const AUTO_GREEN_PER_LANE = 4;
const AUTO_GREEN_MIN = 15;
const AUTO_GREEN_MAX = 40;
/** 自动配时用两相位的最大进口车道数：进口车道数最多的进口不超过它时用 twoPhase（左转与对向直行同一相位、许可左转）。 */
const AUTO_TWO_PHASE_MAX_LANES = 3;

export function isOppositePair(pairs: readonly OppositePair[], a: SegmentId, b: SegmentId): boolean {
  return pairs.some(([x, y]) => (x === a && y === b) || (x === b && y === a));
}

/**
 * 快速路、高速公路与匝道之间的连接点（不是平面路口，不装灯、不提示平交）：臂全是这三类，
 * 并且有匝道或高速公路臂，或不足 3 条臂（快速路之间的延续、弯道）。只有快速路的 ≥ 3 条臂的节点是快速路平交。
 */
export function isFreewayLink(classes: readonly (RoadClass | undefined)[]): boolean {
  if (!classes.every((c) => FREEWAY_CLASSES.has(c))) return false;
  return classes.length < 3 || classes.some((c) => c === 'ramp' || c === 'highway');
}

/**
 * 按道路等级的默认控制方式：臂 ≥ 3 条且有快速路臂的路口装信号灯；否则门槛等级及以上（默认次干路）的臂 ≥ 3 条，
 * 或者正好 2 条且不是相对的臂（两条不同的路相交，不是一条路穿过）时装信号灯。匝道始终算作要装灯。
 * classOf 给出每条臂所在路段的道路等级，minClass 是批量规则里的自动装灯门槛。
 */
export function defaultControlKindBy(
  basis: Pick<ControlBasis, 'arms' | 'oppositePairs'>,
  classOf: (s: SegmentId) => RoadClass | undefined,
  minClass: AutoSignalClass = DEFAULT_AUTO_SIGNAL_CLASS,
): 'signal' | 'unsignalized' {
  const classes = basis.arms.map((a) => classOf(a.segmentId));
  if (isFreewayLink(classes)) return 'unsignalized';
  // 快速路平交：主路车要停车等灯，3 条臂及以上都装灯（不走下面"主干路直行、支路让行"的优先规则）
  if (basis.arms.length >= 3 && classes.includes('expressway')) return 'signal';
  const majorClasses = signalClassesOf(minClass);
  const major = basis.arms.filter((a) => {
    const c = classOf(a.segmentId);
    return c !== undefined && majorClasses.has(c);
  });
  if (major.length >= 3) return 'signal';
  if (major.length === 2 && !isOppositePair(basis.oppositePairs, major[0]!.segmentId, major[1]!.segmentId)) return 'signal';
  return 'unsignalized';
}

export function defaultControlKind(view: NetworkView, basis: ControlBasis): 'signal' | 'unsignalized' {
  return defaultControlKindBy(
    basis,
    (s) => {
      const seg = view.getSegment(s);
      return seg ? view.getCrossSection(seg.crossSectionId)?.roadClass : undefined;
    },
    view.rules.autoSignalClass ?? DEFAULT_AUTO_SIGNAL_CLASS,
  );
}

/**
 * 自动方式的无信号路口按道路等级默认的让行标志（GB 51038-2015 第 13.6.2 条第 1 款：支路与次干路以上道路相交，
 * 支路进口道设停车让行线）：有次干路以上（MAJOR_CLASSES）的臂时，approaches 里每条支路的进口道设停车让行，按路段 id 排序。
 * 同等级道路相交时没有标志，先到先走。减速让行（第 13.6.3 条：环形交叉口、没有加速车道的入口等）不作默认。
 */
export function defaultApproachSigns(
  arms: readonly Pick<JunctionArm, 'segmentId'>[],
  approachesIn: readonly SegmentId[],
  classOf: (s: SegmentId) => RoadClass | undefined,
): ApproachSign[] {
  const hasMajor = arms.some((a) => {
    const c = classOf(a.segmentId);
    return c !== undefined && MAJOR_CLASSES.has(c);
  });
  if (!hasMajor) return [];
  const minor = new Set(approachesIn.filter((s) => classOf(s) === 'local'));
  return [...minor].sort((a, b) => a - b).map((approach) => ({ approach, sign: 'stop' }));
}

/** 有机动车道驶入节点的臂所在的路段（end 端接节点时是 forward 车道，start 端是 backward 车道），按 arms 的顺序、不重复。 */
export function inboundMotorArms(arms: readonly { segmentId: SegmentId; end: SegmentEnd; crossSection: CrossSection }[]): SegmentId[] {
  const out: SegmentId[] = [];
  for (const a of arms) {
    const dir = a.end === 'end' ? 'forward' : 'backward';
    if (out.includes(a.segmentId)) continue;
    if (laneInfos(a.crossSection).some((l) => l.direction === dir && isMotorUse(l.use))) out.push(a.segmentId);
  }
  return out;
}

/** 辅路接入口各横路进口的让行标志：玩家设过用玩家的，默认减速让行；驶离主辅路的单向横路没有进口道，不设。 */
function sideJoinApproachSigns(layout: JunctionLayout): ApproachSign[] {
  const inbound = inboundMotorArms(layout.arms);
  const control = layout.node.control;
  const out: ApproachSign[] = [];
  for (const s of layout.sideJoin!.sides) {
    const cross = layout.arms[s.cross]!.segmentId;
    if (!inbound.includes(cross)) continue;
    const player = control?.kind === 'unsignalized' ? control.signs.find((x) => x.approach === cross) : undefined;
    out.push(player ?? { approach: cross, sign: 'yield' });
  }
  return out;
}

/**
 * 路段一端在路口的让行标志和停止线（SegmentEndCap 的 sign、noStopLine），与 junctionControlData 给出的生效控制方式一致：
 * 信号路口和没有标志的无信号路口每个进口道画停止线；无信号路口里有进口道设了让行标志时，设了的画让行线，
 * 没设的是优先方向，不画停止线（GB 51038-2015 第 13.5.1 条：停止线设在需要车辆停止的位置）。
 * 路段几何只依赖路口的 layout（车道连接要等路段几何算完），所以这里按 layout 重新判定一次。
 */
export function capControl(layout: JunctionLayout, segmentId: SegmentId): Pick<SegmentEndCap, 'sign' | 'noStopLine'> {
  if (layout.kind !== 'junction' || layout.arms.length < 3) return {};
  const control = layout.node.control;
  // 辅路接入口：只有横路进口设减速让行，主路和两条辅路是优先方向，不画停止线
  if (layout.sideJoin) {
    const sign = sideJoinApproachSigns(layout).find((s) => s.approach === segmentId);
    return sign ? { sign: sign.sign } : { noStopLine: true };
  }
  let signs: readonly ApproachSign[];
  if (control?.kind === 'signal') return {};
  if (control?.kind === 'unsignalized') {
    signs = control.signs;
  } else {
    const classOf = classOfArms(layout);
    if (defaultControlKindBy({ arms: layout.arms, oppositePairs: findOppositePairs(layout.arms) }, classOf, layout.autoSignalClass) === 'signal') return {};
    signs = defaultApproachSigns(layout.arms, inboundMotorArms(layout.arms), classOf);
  }
  const sign = signs.find((s) => s.approach === segmentId)?.sign;
  if (sign) return { sign };
  return signs.length > 0 ? { noStopLine: true } : {};
}

function classOfArms(layout: JunctionLayout): (s: SegmentId) => RoadClass | undefined {
  const bySegment = new Map(layout.arms.map((a) => [a.segmentId, a.crossSection.roadClass]));
  return (s) => bySegment.get(s);
}

/** 进口道的车道数：这条臂有流向的驶入车道数；左转展宽新增的车道、主辅路臂的辅幅车道不算（加左转候车道不改变自动配时选哪种模板）。 */
function approachLanes(basis: ControlBasis, s: SegmentId): number {
  const skip = [...(basis.widenedLanes?.get(s) ?? []), ...(basis.sideLanes?.get(s) ?? [])];
  const lanes = new Set<number>();
  for (const m of basis.movements) if (m.from === s) for (const k of m.fromLanes) if (!skip.includes(k)) lanes.add(k);
  return lanes.size;
}

/** 有驶入流向的臂，按 arms 的顺序。 */
function approaches(basis: ControlBasis): SegmentId[] {
  const out: SegmentId[] = [];
  for (const a of basis.arms) {
    if (!out.includes(a.segmentId) && basis.movements.some((m) => m.from === a.segmentId)) out.push(a.segmentId);
  }
  return out;
}

/** 相对的臂按两条臂的进口车道数之和从多到少排（相同时保持 oppositePairs 的顺序）。 */
function pairsByLanes(basis: ControlBasis): OppositePair[] {
  const w = (p: OppositePair) => approachLanes(basis, p[0]) + approachLanes(basis, p[1]);
  return basis.oppositePairs.map((p, i) => ({ p, i, w: w(p) })).sort((a, b) => b.w - a.w || a.i - b.i).map((x) => x.p);
}

const toMovement = (m: JunctionMovement): Movement => ({ from: m.from, to: m.to });

/**
 * 相位的流向组：from 属于 approachesIn、转向属于 turns 的流向（不含掉头和右转，右转另外按受灯控与否挂上）。
 */
function pick(basis: ControlBasis, approachesIn: readonly SegmentId[], turns: readonly JunctionMovement['turn'][]): JunctionMovement[] {
  return basis.movements.filter((m) => approachesIn.includes(m.from) && turns.includes(m.turn) && m.turn !== 'uturn' && m.turn !== 'right');
}

/** 绿灯 = clamp(10 + 4 × L, 15, 40)，L 是相位里单个流向占用的进口车道数的最大值。 */
export function autoGreen(phase: readonly Movement[], basis: ControlBasis): number {
  let L = 0;
  for (const m of phase) {
    const jm = basis.movements.find((x) => x.from === m.from && x.to === m.to);
    if (jm) L = Math.max(L, jm.fromLanes.length);
  }
  return Math.min(AUTO_GREEN_MAX, Math.max(AUTO_GREEN_MIN, AUTO_GREEN_BASE + AUTO_GREEN_PER_LANE * L));
}

/**
 * 受灯控的右转挂到同一进口道直行亮绿灯的相位（没有直行时跟左转，都没有时跟这个进口道任何流向所在的相位，
 * 这个进口道在哪个相位里都没有时自己单独一个相位）。
 */
function attachRights(basis: ControlBasis, phases: JunctionMovement[][], controlledRight: ReadonlySet<SegmentId>): JunctionMovement[][] {
  const out = phases.map((p) => [...p]);
  for (const r of basis.movements) {
    if (r.turn !== 'right' || !controlledRight.has(r.from)) continue;
    const has = (turn: JunctionMovement['turn'] | null) => (p: JunctionMovement[]) =>
      p.some((m) => m.from === r.from && (turn === null || m.turn === turn));
    let targets = out.filter(has('straight'));
    if (targets.length === 0) targets = out.filter(has('left'));
    if (targets.length === 0) targets = out.filter(has(null));
    if (targets.length === 0) {
      out.push([r]);
      continue;
    }
    for (const p of targets) p.push(r);
  }
  return out;
}

export interface TemplateOptions {
  /** 右转受灯控的进口道；没有时右转都不受灯控。 */
  readonly controlledRight?: readonly SegmentId[];
  /** 绿灯要满足行人最短绿灯的横道（timedCrosswalks 的结果）；没有时不考虑行人。 */
  readonly crosswalks?: readonly SignalCrosswalk[];
  /** 黄灯、全红；没有时取默认值。行人最短绿灯按它算。 */
  readonly gap?: SignalGap;
}

/** 模板适用的路口形状：四条臂、两对相对的臂；三条臂、一对相对的臂；任何路口。 */
export function templateApplies(kind: SignalTemplateKind, basis: ControlBasis): boolean {
  const n = basis.arms.length;
  const p = basis.oppositePairs.length;
  if (kind === 'twoPhase' || kind === 'fourPhase') return n === 4 && p === 2;
  if (kind === 'tee') return n === 3 && p === 1;
  return true;
}

/**
 * 按模板生成配时方案；模板不适用于这个路口、或者生成的相位不到 2 个时返回 null。
 * 绿灯按自动配时的规则：autoGreen，再按 opts.crosswalks 加长到满足行人最短绿灯（pedestrianGreens）。
 */
export function signalTemplate(kind: SignalTemplateKind, basis: ControlBasis, opts: TemplateOptions = {}): SignalPlan | null {
  if (!templateApplies(kind, basis)) return null;
  let groups: JunctionMovement[][];
  if (kind === 'twoPhase' || kind === 'fourPhase') {
    const [p1, p2] = pairsByLanes(basis) as [OppositePair, OppositePair];
    groups =
      kind === 'twoPhase'
        ? [pick(basis, p1, ['left', 'straight']), pick(basis, p2, ['left', 'straight'])]
        : [pick(basis, p1, ['straight']), pick(basis, p1, ['left']), pick(basis, p2, ['straight']), pick(basis, p2, ['left'])];
  } else if (kind === 'tee') {
    const main = basis.oppositePairs[0]!;
    const side = basis.arms.map((a) => a.segmentId).filter((s) => s !== main[0] && s !== main[1]);
    const withLeft = main.filter((s) => basis.movements.some((m) => m.from === s && m.turn === 'left'));
    groups = [pick(basis, main, ['straight']), pick(basis, withLeft, ['left', 'straight']), pick(basis, side, ['left', 'straight'])];
  } else {
    groups = approaches(basis).map((s) => pick(basis, [s], ['left', 'straight']));
  }
  const nonEmpty = groups.filter((g) => g.length > 0);
  const withRights = attachRights(basis, nonEmpty, new Set(opts.controlledRight ?? []));
  if (withRights.length < 2) return null;
  const auto: SignalPhase[] = withRights.map((g) => {
    const movements = g.map(toMovement);
    return { movements, green: autoGreen(movements, basis) };
  });
  const phases = pedestrianGreens(auto, basis.movements, opts.crosswalks ?? [], opts.gap);
  const plan: { phases: SignalPhase[]; offset: number; controlledRight?: SegmentId[] } = { phases, offset: 0 };
  if (opts.controlledRight && opts.controlledRight.length > 0) plan.controlledRight = [...opts.controlledRight];
  return plan;
}

/**
 * 自动配时：四条臂、两对相对的臂时，进口车道数最多的进口 ≤ 3 条用 twoPhase，否则 fourPhase；
 * 三条臂、一对相对的臂用 tee；其余用 rotation。选中的模板生成不出方案时退回 rotation，仍然不行时返回 null。
 * 感应控制（绿灯按模板算出的时长为最长、AUTO_MIN_GREEN 为最短），相位差 0，右转不受灯控。
 * 给出 basis.crosswalks 时最长、最短绿灯都满足这些横道的行人最短绿灯（pedestrianMinGreens）。
 * fourPhase 时给出路口的车道连接（basis.connections）就把放得下左转待转区的进口道都设上待转区，其余模板没有待转区，
 * 没有直行待行区。为什么三车道进口也用两相位、为什么自动配时用感应控制、为什么四相位默认开待转区，
 * 见决策记录"路口控制的数据与默认配时"。
 */
export function defaultSignalPlan(
  basis: ControlBasis & { readonly connections?: readonly LaneConnection[]; readonly crosswalks?: readonly SignalCrosswalk[] },
): SignalPlan | null {
  let kind: SignalTemplateKind = 'rotation';
  if (templateApplies('twoPhase', basis)) {
    // 只看有左转流向的进口：四相位是为了分开左转和对向直行，不能左转的进口车道再多也不需要
    const leftApproaches = approaches(basis).filter((s) => basis.movements.some((m) => m.from === s && m.turn === 'left'));
    const maxLanes = Math.max(0, ...leftApproaches.map((s) => approachLanes(basis, s)));
    kind = maxLanes <= AUTO_TWO_PHASE_MAX_LANES ? 'twoPhase' : 'fourPhase';
  } else if (templateApplies('tee', basis)) {
    kind = 'tee';
  }
  const opts = { crosswalks: basis.crosswalks ?? [] };
  const plan = signalTemplate(kind, basis, opts) ?? (kind === 'rotation' ? null : signalTemplate('rotation', basis, opts));
  if (!plan) return null;
  const withMin = plan.phases.map((p) => ({ ...p, minGreen: Math.min(AUTO_MIN_GREEN, p.green) }));
  const out: SignalPlan = { ...plan, phases: pedestrianMinGreens(withMin, basis.movements, opts.crosswalks), actuated: true };
  const connections = basis.connections;
  if (kind !== 'fourPhase' || !connections) return out;
  const zones = approaches(basis).filter((s) => waitingZoneStops({ ...basis, connections }, out, s).size > 0);
  return zones.length > 0 ? { ...out, waitingZones: zones } : out;
}

/** 自动配时（感应控制）每个相位的最短绿灯（秒）。 */
const AUTO_MIN_GREEN = 10;

/**
 * 生效的控制方式。节点有 control 时用它（plan 没有值时补上自动配时），没有时按道路等级自动决定，auto 为真：
 * 自动方式的无信号路口带 defaultApproachSigns 的让行标志，approachesIn 是有机动车道驶入的臂（inboundMotorArms）。
 * 要装信号灯、但自动配时生成不出方案（例如每个进口道都只有右转）时，按无信号、没有标志处理。
 */
export function effectiveControlBy(
  control: JunctionControl | undefined,
  basis: ControlBasis,
  classOf: (s: SegmentId) => RoadClass | undefined,
  approachesIn: readonly SegmentId[],
  connections?: readonly LaneConnection[],
  crosswalks?: readonly SignalCrosswalk[],
  minClass: AutoSignalClass = DEFAULT_AUTO_SIGNAL_CLASS,
): EffectiveControl {
  const auto = control === undefined;
  if (control?.kind === 'unsignalized') return { kind: 'unsignalized', signs: control.signs, auto };
  if (control?.kind === 'signal' && control.plan) return { kind: 'signal', plan: control.plan, auto, autoPlan: false };
  const kind = control?.kind ?? defaultControlKindBy(basis, classOf, minClass);
  if (kind === 'signal') {
    const plan = defaultSignalPlan({ ...basis, connections, crosswalks });
    if (plan) return { kind: 'signal', plan, auto, autoPlan: true };
    return { kind: 'unsignalized', signs: [], auto };
  }
  return { kind: 'unsignalized', signs: defaultApproachSigns(basis.arms, approachesIn, classOf), auto };
}

type ControlData = Pick<JunctionGeometry, 'movements' | 'movementConflicts' | 'oppositePairs' | 'control'>;

const NO_CONTROL: ControlData = { movements: [], movementConflicts: [], oppositePairs: [], control: null };

/** 机动车道连接归成的流向（buildMovements）；掉头段里的掉头不在路口里，不受信号灯控制，不算流向。 */
export function junctionMovements(layout: JunctionLayout, connections: readonly LaneConnection[]): JunctionMovement[] {
  const lanesOf = new Map(layout.arms.map((a) => [a.segmentId, armLaneTable(a)]));
  const isMotor = (k: number) => {
    if (connections[k]!.uturnZone) return false;
    const from = connections[k]!.from;
    const lane = lanesOf.get(from.segment)?.[from.laneIndex];
    return lane !== undefined && isMotorUse(lane.use);
  };
  return buildMovements(connections, isMotor, layout.arms);
}

/** 流向、流向冲突、相对的臂和生效的控制方式；只有 ≥ 3 条臂的路口有。 */
export function junctionControlData(layout: JunctionLayout, connections: readonly LaneConnection[]): ControlData {
  const { arms } = layout;
  if (layout.crossing) return crossingControlData(layout, connections);
  if (layout.kind !== 'junction' || arms.length < 3) return NO_CONTROL;
  const movements = junctionMovements(layout, connections);
  const oppositePairs = findOppositePairs(arms);
  // 辅路接入口：无信号，横路进口减速让行（玩家改过时用玩家设的标志）
  if (layout.sideJoin) {
    return {
      movements,
      movementConflicts: computeMovementConflicts(movements, connections),
      oppositePairs,
      control: { kind: 'unsignalized', signs: sideJoinApproachSigns(layout), auto: layout.node.control === undefined },
    };
  }
  const widenedLanes = new Map<SegmentId, readonly number[]>();
  for (const a of arms) {
    const w = a.profile.approaches[a.end];
    if (w?.widening.turn === 'left') widenedLanes.set(a.segmentId, w.newLanes);
  }
  const sideLanes = new Map<SegmentId, readonly number[]>();
  for (const a of arms) {
    const info = mainSideArm(a);
    if (!info) continue;
    sideLanes.set(a.segmentId, armLaneTable(a).filter((l) => l && isMotorUse(l.use) && info.side.includes(lanePart(info, l))).map((l) => l.laneIndex));
  }
  const basis = { arms, movements, oppositePairs, widenedLanes, sideLanes };
  return {
    movements,
    movementConflicts: computeMovementConflicts(movements, connections),
    oppositePairs,
    control: effectiveControlBy(
      layout.node.control,
      basis,
      classOfArms(layout),
      inboundMotorArms(arms),
      connections,
      timedCrosswalks(junctionCrosswalks(layout)),
      layout.autoSignalClass,
    ),
  };
}

/** 按钮信号的最短绿灯（秒）：行人专用相位放行后，车辆相位至少绿这么久才会再被行人呼叫打断。 */
const BUTTON_VEHICLE_MIN_GREEN = 10;

/**
 * 路段人行横道（2 条臂）：流向是两个方向的直行。斑马线没有控制；按钮信号是感应控制的两相位方案：
 * 相位 1 放行全部流向，相位 2 没有流向（行人专用）、只在有行人按钮呼叫时放行，绿灯满足行人最短绿灯。
 */
function crossingControlData(layout: JunctionLayout, connections: readonly LaneConnection[]): ControlData {
  const { arms } = layout;
  const movements = junctionMovements(layout, connections);
  const oppositePairs = findOppositePairs(arms);
  const movementConflicts = computeMovementConflicts(movements, connections);
  if (layout.node.midCrossing?.control !== 'button' || movements.length === 0) {
    return { movements, movementConflicts, oppositePairs, control: null };
  }
  const crosswalks = junctionCrosswalks(layout);
  const all = movements.map(toMovement);
  const auto: SignalPhase[] = [
    { movements: all, green: autoGreen(all, { arms, movements, oppositePairs }) },
    { movements: [], green: AUTO_GREEN_MIN },
  ];
  const raised = pedestrianGreens(auto, movements, crosswalks);
  const withMin = raised.map((p) => ({ ...p, minGreen: Math.min(p.movements.length === 0 ? AUTO_MIN_GREEN : BUTTON_VEHICLE_MIN_GREEN, p.green) }));
  const plan: SignalPlan = { phases: pedestrianMinGreens(withMin, movements, crosswalks), offset: 0, actuated: true, walkOnCall: true };
  return { movements, movementConflicts, oppositePairs, control: { kind: 'signal', plan, auto: false, autoPlan: true } };
}
