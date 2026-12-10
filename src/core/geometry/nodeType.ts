import { isExpresswayOrHighway } from '../network/crossSections';
import { mainPart } from '../network/combinedSection';
import { type SegmentProfile, endLanes, partAuxAnchor } from '../network/segmentProfile';
import { nodeOnTerrain } from '../network/terrainSegment';
import type { CrossSection, NodeId } from '../network/types';
import type { NetworkView, ReadonlyRoadNode, ReadonlyRoadSegment } from '../network/view';
import { CONTINUATION_MAX_DEVIATION, PIER_MIN_ELEVATION } from './constants';
import { type SideOpeningLanes, sideOpeningLaneLength, sideOpeningLanes } from './sideOpening';
import { inTunnel } from './tunnel';
import { endFrame } from './frames';
import { type ArmContext, bendBetween, collectArms, fullPartAux, throughBend } from './junctionArms';
import { type ForkRoles, type RampRoles, type SplitRoles, partSign } from './laneConnections';
import { type TransitionRoles, transitionRoles } from './transition';
import type { JunctionKind } from './types';

/** 节点的类型；延续、分合流节点和分幅点另带折角。相邻路口的退让上限只取决于这两项。 */
export interface NodeType {
  readonly kind: JunctionKind;
  /** 延续节点的折角（弧度）；分合流节点是主线两臂的折角，分幅点是各幅与主干方向偏差的最大值；其他类型为 0。 */
  readonly bend: number;
}

export interface Classified extends NodeType {
  readonly ramp: RampRoles | null;
  readonly split: SplitRoles | null;
  readonly fork: ForkRoles | null;
  readonly transition: TransitionRoles | null;
}

/**
 * 按臂判断类型：1 条臂是断头；2 条臂、横断面接得上、折角 < 10° 是延续；接不上但折角 < 10°、元素能对应上
 * （transition.ts 的 transitionRoles）是变宽点；3 条臂时先认分合流节点（rampRoles）；3～5 条臂认分幅点（splitRoles）；
 * 3 条臂再认匝道分岔节点（forkRoles）；其余是路口。
 */
export function classify(arms: readonly ArmContext[]): Classified {
  const plain = (kind: JunctionKind, bend: number): Classified => ({ kind, bend, ramp: null, split: null, fork: null, transition: null });
  if (arms.length <= 1) return plain('dead-end', 0);
  if (arms.length === 2) {
    const bend = throughBend(arms[0]!, arms[1]!);
    if (bend !== null && bend < CONTINUATION_MAX_DEVIATION) return plain('continuation', bend);
    if (bend === null) {
      // 主辅路进出口：一臂或两臂各带一条满宽的占用分隔带的附加车道（主路一侧的变速车道、辅路一侧的新增车道），按基本横断面比较
      const baseElements = (x: ArmContext) => (x.segment.auxLanes === undefined ? x.endElements : x.crossSection.elements);
      const onlyPartAux = arms.every((x) => x.segment.auxLanes === undefined || (x.segment.auxLanes.length === 1 && fullPartAux(x) !== null));
      if (onlyPartAux && arms.some((x) => fullPartAux(x) !== null)) {
        const b = throughBend(arms[0]!, arms[1]!, baseElements(arms[0]!), baseElements(arms[1]!));
        if (b !== null && b < CONTINUATION_MAX_DEVIATION) return plain('continuation', b);
      }
      const b = bendBetween(arms[0]!, arms[1]!);
      const transition = b < CONTINUATION_MAX_DEVIATION ? transitionRoles(arms) : null;
      if (transition) return { kind: 'transition', bend: b, ramp: null, split: null, fork: null, transition };
    }
  }
  if (arms.length === 3) {
    const ramp = rampRoles(arms);
    if (ramp) return { kind: ramp.kind, bend: ramp.bend, ramp, split: null, fork: null, transition: null };
  }
  if (arms.length >= 3 && arms.length <= 5) {
    const split = splitRoles(arms);
    if (split) return { kind: 'dual-split', bend: split.bend, ramp: null, split: { trunk: split.trunk, parts: split.parts }, fork: null, transition: null };
  }
  if (arms.length === 3) {
    const fork = forkRoles(arms);
    if (fork) return { kind: 'ramp-fork', bend: fork.bend, ramp: null, split: null, fork, transition: null };
  }
  return plain('junction', 0);
}

/**
 * 分合流节点：3 条不同的路段，恰好一条（匝道）在这个节点上带偏移，另外两条一条驶入、一条驶出（主线上游、下游），
 * 去掉带附加车道那一臂满宽的附加车道后，两条主线臂按 endElements 能直通、折角 < 10°。
 * 匝道离开节点为分流，驶入为合流。匝道在哪一侧、偏移对不对不在这里判断：三角区做不出来时由 computeGore 报问题，
 * 偏移值由 validateNetwork（rampRules.ts）检查。
 */
function rampRoles(arms: readonly ArmContext[]): (RampRoles & { bend: number }) | null {
  const shifted = [0, 1, 2].filter((i) => arms[i]!.shift !== undefined);
  if (shifted.length !== 1) return null;
  if (new Set(arms.map((a) => a.segmentId)).size !== 3) return null;
  const ramp = shifted[0]!;
  const others = [0, 1, 2].filter((i) => i !== ramp);
  const up = others.find((i) => arms[i]!.end === 'end');
  const down = others.find((i) => arms[i]!.end === 'start');
  if (up === undefined || down === undefined) return null;
  const kind = arms[ramp]!.end === 'start' ? 'diverge' : 'merge';
  const aux = kind === 'diverge' ? up : down;
  const gore = kind === 'diverge' ? down : up;
  // 带附加车道的一臂按基本横断面比较（满宽的附加车道接匝道，渐变到 0 的本来就不在 endElements 里）
  const a = arms[aux]!;
  const bend = throughBend(a, arms[gore]!, a.crossSection.elements);
  if (bend === null || bend >= CONTINUATION_MAX_DEVIATION) return null;
  return { kind, ramp, up, down, aux, gore, bend };
}

/**
 * 这一端驶入、驶离节点的车道用途，各按行驶方向从左到右（渐变到 0 的附加车道不算）。
 * 与 laneConnections.ts 的 armLanes 顺序相同。
 */
function endLaneUses(arm: ArmContext): { inbound: string[]; outbound: string[] } {
  const p = arm.profile;
  const fwd: string[] = [];
  const bwd: string[] = [];
  if (p.approaches.start || p.approaches.end) {
    for (const l of endLanes(p, arm.segment, arm.end)) (l.direction === 'forward' ? fwd : bwd).push(l.use);
    bwd.reverse();
    return arm.end === 'end' ? { inbound: fwd, outbound: bwd } : { inbound: bwd, outbound: fwd };
  }
  for (const l of p.lanes) {
    if (l.laneIndex >= p.firstAuxLane) {
      const a = arm.segment.auxLanes?.[l.laneIndex - p.firstAuxLane];
      const taper = arm.end === 'start' ? a?.startTaper : a?.endTaper;
      if (taper !== undefined && taper > 0) continue;
    }
    (l.direction === 'forward' ? fwd : bwd).push(l.use);
  }
  bwd.reverse();
  return arm.end === 'end' ? { inbound: fwd, outbound: bwd } : { inbound: bwd, outbound: fwd };
}

/**
 * 分幅点（合幅点）：各臂是不同的路段，恰好一条不带偏移（主干：双向路或组合路段），其余 2～4 件带偏移；
 * 一件是一幅，或几幅合成的组合路段（不相邻的几幅合成时，中间的分隔带里是另一件，如主路单独下穿时的两侧辅路）。
 * 各件的车道换到主干坐标系后从左到右排，逐条方向、用途与主干这一端的车道相同：各件中线位置互不相同时逐件拼接，
 * 否则按车道的横向位置排（不能有两条车道在同一位置）；各件与主干方向偏差 < 10°。件按中线位置从左到右排（中线相同时按路段 id）。
 * 车道中线对不对得上由 validateNetwork（rampRules.ts）检查，路面重叠由 splitProblem 报。
 * 两件同为驶离或驶入、主干是快速路或匝道时不认（那是匝道分岔节点，见 forkRoles）。
 */
function splitRoles(arms: readonly ArmContext[]): (SplitRoles & { bend: number }) | null {
  const shifted = arms.flatMap((a, i) => (a.shift !== undefined ? [i] : []));
  if (shifted.length < 2 || shifted.length !== arms.length - 1) return null;
  if (new Set(arms.map((a) => a.segmentId)).size !== arms.length) return null;
  const trunk = arms.findIndex((a) => a.shift === undefined);
  const t = arms[trunk]!;
  // 两幅同为驶离或驶入、主干是快速路或匝道时是匝道分岔节点（forkRoles）的形状
  const rc = t.crossSection.roadClass;
  if (shifted.length === 2 && arms[shifted[0]!]!.end === arms[shifted[1]!]!.end && (rc === 'ramp' || isExpresswayOrHighway(rc))) return null;
  const center = (i: number) => partSign(t, arms[i]!) * arms[i]!.shift!;
  const parts = [...shifted].sort((i, j) => center(i) - center(j) || arms[i]!.segmentId - arms[j]!.segmentId);
  const flip = (d: string) => (d === 'forward' ? 'backward' : 'forward');
  const want = endLanes(t.profile, t.segment, t.end).map((l) => `${l.use}/${l.direction}`);
  const lanesOf = (i: number) => {
    const a = arms[i]!;
    const sign = partSign(t, a);
    return endLanes(a.profile, a.segment, a.end).map((l) => ({ pos: sign * (a.shift! + l.offset), key: `${l.use}/${sign === 1 ? l.direction : flip(l.direction)}` }));
  };
  const matches = (got: readonly { key: string }[]) => want.length > 0 && want.length === got.length && want.every((u, k) => u === got[k]!.key);
  // 各件中线位置互不相同时逐件拼接（件之间路面重叠由 splitProblem 报）；不行再按车道的横向位置排（一件落在另一件的分隔带里）
  const distinct = parts.every((p, k) => k === 0 || center(p) - center(parts[k - 1]!) > 1e-6);
  const byPart = parts.flatMap((i) => lanesOf(i).sort((a, b) => a.pos - b.pos));
  const byLane = parts.flatMap(lanesOf).sort((a, b) => a.pos - b.pos);
  const laneApart = byLane.every((l, k) => k === 0 || l.pos - byLane[k - 1]!.pos > 1e-6);
  if (!(distinct && matches(byPart)) && !(laneApart && matches(byLane))) return null;
  const bend = Math.max(...parts.map((i) => bendBetween(t, arms[i]!)));
  if (bend >= CONTINUATION_MAX_DEVIATION) return null;
  return { trunk, parts, bend };
}

/**
 * 匝道分岔节点：3 条不同的路段，两条在这个节点上带偏移、同为驶离（分岔）或同为驶入（汇合），偏移较小的是左分支；
 * 第三条（主干）分岔时驶入、汇合时驶离节点，主干在节点上的车道 = 左分支的车道接右分支的车道（条数、用途逐条相同），
 * 两条分支与主干的方向偏差都 < 10°。车道中线对不对得上由 validateNetwork（rampRules.ts）检查。
 */
function forkRoles(arms: readonly ArmContext[]): (ForkRoles & { bend: number }) | null {
  const shifted = [0, 1, 2].filter((i) => arms[i]!.shift !== undefined);
  if (shifted.length !== 2) return null;
  if (new Set(arms.map((a) => a.segmentId)).size !== 3) return null;
  const [a, b] = shifted as [number, number];
  const end = arms[a]!.end;
  if (arms[b]!.end !== end) return null;
  const trunk = [0, 1, 2].find((i) => !shifted.includes(i))!;
  const kind = end === 'start' ? 'diverge' : 'merge';
  if (arms[trunk]!.end === end) return null;
  const [left, right] = arms[a]!.shift! < arms[b]!.shift! ? [a, b] : [b, a];
  if (!(arms[left]!.shift! < arms[right]!.shift!)) return null;
  const t = endLaneUses(arms[trunk]!);
  const l = endLaneUses(arms[left]!);
  const r = endLaneUses(arms[right]!);
  const pick = (u: { inbound: string[]; outbound: string[] }, trunkSide: boolean) => ((kind === 'diverge') === trunkSide ? u.inbound : u.outbound);
  const tl = pick(t, true);
  const joined = [...pick(l, false), ...pick(r, false)];
  if (tl.length === 0 || tl.length !== joined.length || tl.some((u, k) => u !== joined[k])) return null;
  if (pick(t, false).length !== 0 || pick(l, true).length !== 0 || pick(r, true).length !== 0) return null;
  const bend = Math.max(bendBetween(arms[trunk]!, arms[left]!), bendBetween(arms[trunk]!, arms[right]!));
  if (bend >= CONTINUATION_MAX_DEVIATION) return null;
  return { kind, trunk, left, right, bend };
}

/**
 * 分合流节点、分幅点、匝道分岔节点上有几条臂离开节点的切向相同（匝道与三角区一侧的主线臂、各幅、两条分支），
 * 方位角相等或只差舍入误差，按方位角排出的先后不代表它们在平面上的左右。这里按左右重排，让 arms 是真正的逆时针顺序：
 * 面向离开节点的方向，偏右的在前、偏左的在后，最后是另一侧的臂。
 * 分合流节点、匝道分岔节点按端口中心（节点处的曲线端点）的左右排两条臂；分幅点按各幅在主干上的横向位置排，主干位置不动。
 * 其他类型的节点原样返回。
 */
export function orderBySide(arms: ArmContext[], type: Classified): ArmContext[] {
  if (type.split) return orderSplit(arms, type.split);
  const pair = type.ramp ? [type.ramp.gore, type.ramp.ramp] : type.fork ? [type.fork.left, type.fork.right] : null;
  if (!pair || arms.length !== 3) return arms;
  const [p, q] = pair as [number, number];
  const a = arms[p]!;
  const b = arms[q]!;
  const pa = endFrame(a.curve, a.end, 0).point;
  const pb = endFrame(b.curve, b.end, 0).point;
  const side = a.outward.x * (pb.y - pa.y) - a.outward.y * (pb.x - pa.x);
  if (Math.abs(side) < 1e-6) return arms;
  const [right, left] = side > 0 ? [p, q] : [q, p];
  if ((right + 1) % 3 === left) return arms;
  const out = [...arms];
  out[right] = arms[left]!;
  out[left] = arms[right]!;
  return out;
}

/**
 * 分幅点：主干之后依次是面向各幅离开方向从右到左的各幅。主干驶入节点时各幅离开方向就是主干坐标系的正方向，
 * 偏右即主干坐标系里偏右；主干驶离节点时相反。
 */
function orderSplit(arms: ArmContext[], s: SplitRoles): ArmContext[] {
  const n = arms.length;
  const rightFirst = arms[s.trunk]!.end === 'end' ? [...s.parts].reverse() : s.parts;
  if (rightFirst.every((p, j) => p === (s.trunk + 1 + j) % n)) return arms;
  const out = [...arms];
  rightFirst.forEach((p, j) => {
    out[(s.trunk + 1 + j) % n] = arms[p]!;
  });
  return out;
}

/** 只判断节点类型，不算退让（相邻路口确定退让上限、增量重算判断影响范围时用）。 */
export function nodeType(view: NetworkView, nodeId: NodeId): NodeType | null {
  const node = view.getNode(nodeId);
  if (!node) return null;
  const arms = collectArms(view, node);
  const c = classify(arms);
  if (openingFrom(view, node, arms, c) || crossingFrom(view, node, arms, c) || sideOpeningFrom(view, node, arms, c)) return { kind: 'junction', bend: 0 };
  return { kind: c.kind, bend: c.bend };
}

/**
 * 离地高度 h 处能不能设掉头开口、路段人行横道：桥上（高于 PIER_MIN_ELEVATION）不能，隧道里（inTunnel）也不能。
 */
export function onSurfaceLevel(h: number): boolean {
  return h <= PIER_MIN_ELEVATION && !inTunnel(h);
}

/**
 * 掉头开口生效的条件（docs/modules/junction-settings.md"掉头开口"）：节点带 uturnOpening、本来是延续节点（2 条不同路段、
 * 横断面接得上、折角 < 10°）、两条臂都能放开口（openingArmProblem）、离地高度在 onSurfaceLevel 范围内（桥上不得掉头，
 * 实施条例第四十九条）、from 里至少有一条是这个节点的臂。返回允许掉头的臂序号；不生效时为 null，节点按延续节点处理。
 */
export function openingFrom(view: NetworkView, node: ReadonlyRoadNode, arms: readonly ArmContext[], type: NodeType): number[] | null {
  const o = node.uturnOpening;
  if (!o || type.kind !== 'continuation' || arms.length !== 2 || arms[0]!.segmentId === arms[1]!.segmentId) return null;
  if (!nodeOnTerrain(view, node) && !onSurfaceLevel(node.elevation - view.ground.heightAt(node.position.x, node.position.y))) return null;
  if (arms.some((a) => openingArmProblem(a.segment, a.crossSection, a.profile) !== null)) return null;
  const from = arms.flatMap((a, i) => (o.from.includes(a.segmentId) ? [i] : []));
  return from.length ? from : null;
}

/** 一臂满宽的、占用分隔带的附加车道（变速车道或辅路新增车道）。 */
export interface SideOpeningLaneSlot {
  /** 这条臂在 arms 里的序号。 */
  readonly arm: number;
}

/** 两臂统一后的元素槽位（组合横断面元素顺序）：主路一侧、辅路一侧的槽位，以及两者之间的分隔带；槽位没有车道时为 null。 */
export interface SideOpeningSlots {
  readonly median: number;
  readonly main: number | null;
  readonly side: number | null;
}

/** 生效的主辅路进出口：sideOpeningLanes 的结果，另带驶出车道所在的臂（上游一臂）在 arms 里的序号。 */
export interface SideOpeningLayout extends SideOpeningLanes {
  /** 上游一臂（车辆从这条臂驶入开口）在 arms 里的序号。 */
  readonly upstream: number;
  /** 出口（从主幅驶向辅幅）；false 是入口。 */
  readonly exit: boolean;
  /**
   * 主路一侧的变速车道（满宽接开口）：在 arms 里的序号、车道和分隔带在这一臂 endElements 里的序号。
   * 出口在上游一臂、入口在下游一臂。没有时为 null。
   */
  readonly speedChange: SideOpeningLaneSlot | null;
  /**
   * 辅路一侧的新增车道（满宽接开口）：出口在下游一臂、入口在上游一臂。没有时为 null。
   */
  readonly sideLane: SideOpeningLaneSlot | null;
  /** 两臂的元素要按它补成同样的个数（junctionLayout）；两条车道都没有时为 null。 */
  readonly slots: SideOpeningSlots | null;
}

/**
 * 主辅路进出口生效的条件（docs/modules/junction-settings.md"主辅路进出口"）：节点带 sideOpening、本来是延续节点、
 * 两条臂是同一个组合横断面且方向一致（一条驶入节点、一条驶离）、没有端点偏移、不在桥上或隧道里（onSurfaceLevel）、
 * 两幅相邻且有同向车道（sideOpeningLanes）。两臂各可带一条满宽的占用分隔带的附加车道（变速车道、辅路新增车道）。
 * 不生效时为 null，节点按延续节点处理。
 */
export function sideOpeningFrom(view: NetworkView, node: ReadonlyRoadNode, arms: readonly ArmContext[], type: NodeType): SideOpeningLayout | null {
  const o = node.sideOpening;
  if (!o || type.kind !== 'continuation' || arms.length !== 2 || arms[0]!.segmentId === arms[1]!.segmentId) return null;
  const [a, b] = arms as [ArmContext, ArmContext];
  if (a.end === b.end || a.crossSection.id !== b.crossSection.id) return null;
  if (arms.some((x) => x.shift !== undefined)) return null;
  // 每条臂最多一条满宽的占用分隔带的附加车道；两条车道不能占同一幅
  const full = arms.map((x) => fullPartAux(x));
  if (full.some((x, i) => x !== null && arms[i]!.segment.auxLanes?.length !== 1)) return null;
  // 这一端不满宽的附加车道不是进出口的车道，两臂元素个数对不上，弯道画不出来
  if (arms.some((x, i) => full[i] === null && x.profile.firstAuxLane < x.profile.lanes.length)) return null;
  if (full[0] && full[1] && full[0].part === full[1]!.part) return null;
  if (!nodeOnTerrain(view, node) && !onSurfaceLevel(node.elevation - view.ground.heightAt(node.position.x, node.position.y))) return null;
  const lookup = (id: string) => view.getCrossSection(id);
  const base = sideOpeningLanes(lookup, a.crossSection, o);
  if (!base) return null;
  const main = mainPart(lookup, a.crossSection);
  if (main === null || (o.from !== main && o.to !== main)) return null;
  const other = o.to === main ? o.from : o.to;
  // 沿路段方向（forward）行驶时从路段终点在节点上的一臂驶入
  const upstream = arms.findIndex((x) => x.end === (base.from.direction === 'forward' ? 'end' : 'start'));
  const found: { slot: SideOpeningLaneSlot; lane: SideOpeningLanes['from']; insertAt: number; baseMedian: number; main: boolean }[] = [];
  for (let i = 0; i < 2; i++) {
    const aux = full[i];
    if (!aux) continue;
    const isMain = aux.part === main;
    if (!isMain && aux.part !== other) return null;
    // 车道贴向另一幅一侧；主路一侧的在主幅靠另一幅的一侧，辅路一侧的在辅幅靠主幅的一侧
    const left = isMain ? other < main : main < other;
    if ((aux.left === true) !== left) return null;
    const profile = arms[i]!.profile;
    const lane = profile.lanes[profile.firstAuxLane];
    const anchor = partAuxAnchor(lookup, a.crossSection, aux.part!, left);
    if (!lane || !anchor) return null;
    found.push({ slot: { arm: i }, lane, insertAt: anchor.insertAt, baseMedian: anchor.medianAt, main: isMain });
  }
  // 两条车道占用同一条分隔带
  if (new Set(found.map((x) => x.baseMedian)).size > 1) return null;
  const sc = found.find((x) => x.main);
  const sl = found.find((x) => !x.main);
  // 出口从主路一侧的变速车道（没有时基本横断面的驶出车道）驶向辅路一侧的新增车道（没有时基本横断面的驶入车道）；入口反过来
  const exit = o.from === main;
  // 变速车道和新增车道分别在开口的上游、下游：出口的变速车道在上游、新增车道在下游，入口反过来
  if (sc && sc.slot.arm !== (exit ? upstream : 1 - upstream)) return null;
  if (sl && sl.slot.arm !== (exit ? 1 - upstream : upstream)) return null;
  const slots: SideOpeningSlots | null =
    found.length === 0 ? null : { median: found[0]!.baseMedian, main: sc?.insertAt ?? null, side: sl?.insertAt ?? null };
  const from = exit ? (sc?.lane ?? base.from) : (sl?.lane ?? base.from);
  const to = exit ? (sl?.lane ?? base.to) : (sc?.lane ?? base.to);
  const length = found.length === 0 ? base.length : sideOpeningLaneLength(from.offset, to.offset);
  return { ...base, from, to, length, upstream, exit, speedChange: sc?.slot ?? null, sideLane: sl?.slot ?? null, slots };
}

/**
 * 路段人行横道生效的条件：节点带 midCrossing、本来是延续节点、两条臂都能放横道（midCrossingArmProblem）、不在桥上或隧道里（onSurfaceLevel）。
 * 不生效时节点按延续节点处理（没有横道）。
 */
export function crossingFrom(view: NetworkView, node: ReadonlyRoadNode, arms: readonly ArmContext[], type: NodeType): boolean {
  if (!node.midCrossing || type.kind !== 'continuation' || arms.length !== 2 || arms[0]!.segmentId === arms[1]!.segmentId) return false;
  if (!nodeOnTerrain(view, node) && !onSurfaceLevel(node.elevation - view.ground.heightAt(node.position.x, node.position.y))) return false;
  return arms.every((a) => midCrossingArmProblem(a.segment, a.crossSection, a.profile) === null);
}

/**
 * 路段能不能放掉头开口；不能时返回原因（规划操作直接用作提示）。
 * 要有两个方向的机动车道；快速路、匝道不能（lanes.md"快速路的臂除外"，实施条例第八十二条）；带附加车道或端点偏移的不能。
 */
export function openingArmProblem(seg: ReadonlyRoadSegment, cs: CrossSection, profile: SegmentProfile): string | null {
  if (isExpresswayOrHighway(cs.roadClass) || cs.roadClass === 'ramp') return '快速路、高速公路和匝道上不能设掉头开口';
  const motor = cs.elements.filter((e) => e.kind === 'lane' && e.use !== 'bike');
  const dirs = new Set(motor.map((e) => (e.kind === 'lane' ? e.direction : null)));
  if (dirs.size < 2) return '单向路上不能设掉头开口';
  if (profile.firstAuxLane < profile.lanes.length) return '带附加车道的路段上不能设掉头开口';
  if (seg.startShift !== undefined || seg.endShift !== undefined) return '接在匝道或变宽点上的路段不能设掉头开口';
  return null;
}

/**
 * 路段能不能放路段人行横道；不能时返回原因。
 * 要有两个方向的机动车道（单向路不做）；快速路、高速公路、匝道不能（行人不得进入）；带附加车道或端点偏移的不能（横道要跨过整个车行道，附加车道在这里变宽会让横道长度不定）。
 */
export function midCrossingArmProblem(seg: ReadonlyRoadSegment, cs: CrossSection, profile: SegmentProfile): string | null {
  if (isExpresswayOrHighway(cs.roadClass) || cs.roadClass === 'ramp') return '快速路、高速公路和匝道上不能设路段人行横道';
  const motor = cs.elements.filter((e) => e.kind === 'lane' && e.use !== 'bike');
  const dirs = new Set(motor.map((e) => (e.kind === 'lane' ? e.direction : null)));
  if (dirs.size < 2) return '单向路上不能设路段人行横道';
  if (profile.firstAuxLane < profile.lanes.length) return '带附加车道的路段上不能设路段人行横道';
  if (seg.startShift !== undefined || seg.endShift !== undefined) return '接在匝道或变宽点上的路段不能设路段人行横道';
  return null;
}

export function sameNodeType(a: NodeType | null, b: NodeType | null): boolean {
  if (a === null || b === null) return a === b;
  return a.kind === b.kind && a.bend === b.bend;
}
