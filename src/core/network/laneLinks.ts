import { collectArms } from '../geometry/junctionArms';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { nodeType } from '../geometry/nodeType';
import { isIntersection } from '../geometry/types';
import { isExpresswayOrHighway, isMotorUse, laneInfos } from './crossSections';
import { laneRoadClass, laneRoadClassesOf } from './segmentSpeed';
import { addedLaneCount, endLanes, segmentProfile, segmentProfileLenient } from './segmentProfile';
import type { LaneLink, LaneRef, NodeId, RoadClass, SegmentId } from './types';
import type { NetworkView, ReadonlyRoadNode, ReadonlyRoadSegment } from './view';
import type { Changeset } from '../commands/Changeset';

// 车道连接覆盖值（RoadNode.laneLinks）的合法性规则。validateNetwork 和修改操作共用。

/** 节点一条臂上的机动车道：驶入节点的、驶离节点的车道号（升序）。 */
export interface ArmMotorLanes {
  readonly segmentId: SegmentId;
  readonly roadClass: RoadClass;
  readonly inbound: readonly number[];
  readonly outbound: readonly number[];
}

/**
 * 节点是不是路口（geometry/types.ts 的 isIntersection）：按几何层的节点类型判定，不只数臂数，
 * 分合流节点和 2 条臂的过渡都不是。
 */
export function isIntersectionNode(view: NetworkView, nodeId: NodeId): boolean {
  const node = view.getNode(nodeId);
  // 少于 2 条路段时最多 2 条臂（首尾同点的环），不用求节点类型
  if (!node || node.segments.length < 2) return false;
  const t = nodeType(view, nodeId);
  return !!t && isIntersection({ kind: t.kind, arms: collectArms(view, node) });
}

/** 节点每条臂的机动车道，按 node.segments 的顺序。 */
export function armMotorLanes(view: NetworkView, nodeId: NodeId): ArmMotorLanes[] {
  const node = view.getNode(nodeId);
  if (!node) return [];
  const out: ArmMotorLanes[] = [];
  for (const sid of node.segments) {
    const seg = view.getSegment(sid);
    const cs = seg && view.getCrossSection(seg.crossSectionId);
    if (!seg || !cs) continue;
    // 节点在路段 end 端时 forward 车道驶入，在 start 端时 backward 车道驶入
    const inDir = seg.end === nodeId ? 'forward' : 'backward';
    const p = segmentProfileLenient(view, seg);
    // 在这一端渐变到 0 的附加车道、宽度为 0 的车道（进口道展宽的新车道在另一端、减掉的出口车道）不进出这个节点
    const end = seg.end === nodeId ? 'end' : 'start';
    const motor = endLanes(p, seg, end)
      .filter((l) => isMotorUse(l.use))
      .sort((a, b) => a.laneIndex - b.laneIndex);
    out.push({
      segmentId: sid,
      roadClass: cs.roadClass,
      inbound: motor.filter((l) => l.direction === inDir).map((l) => l.laneIndex),
      outbound: motor.filter((l) => l.direction !== inDir).map((l) => l.laneIndex),
    });
  }
  return out;
}

export function laneRefKey(r: LaneRef): string {
  return `${r.segment}:${r.laneIndex}`;
}

export function laneLinkKey(l: LaneLink): string {
  return `${laneRefKey(l.from)}>${laneRefKey(l.to)}`;
}

function uturnOnExpressway(view: NetworkView, l: LaneLink): boolean {
  const seg = view.getSegment(l.from.segment)!;
  const classes = laneRoadClassesOf(view, seg);
  const cs = view.getCrossSection(seg.crossSectionId)!;
  return [l.from, l.to].some((r) => isExpresswayOrHighway(laneRoadClass(classes, cs, r.laneIndex)));
}

/** 一组车道连接放在这个节点上违反了哪些规则（中文），空数组表示合法。 */
export function laneLinkProblems(view: NetworkView, nodeId: NodeId, links: readonly LaneLink[]): string[] {
  const node = view.getNode(nodeId);
  if (!node) return [`节点 ${nodeId} 不存在`];
  if (!isIntersectionNode(view, nodeId)) return [`节点 ${nodeId} 不是路口，不能设定车道连接`];
  const errors: string[] = [];
  const arms = new Map(armMotorLanes(view, nodeId).map((a) => [a.segmentId, a]));
  const seen = new Set<string>();
  const linked = new Set<string>();
  for (const l of links) {
    const src = arms.get(l.from.segment);
    const dst = arms.get(l.to.segment);
    if (!src || !src.inbound.includes(l.from.laneIndex)) {
      errors.push(`节点 ${nodeId}：路段 ${l.from.segment} 的车道 ${l.from.laneIndex} 不是驶入这个路口的机动车道`);
      continue;
    }
    if (!dst || !dst.outbound.includes(l.to.laneIndex)) {
      errors.push(`节点 ${nodeId}：路段 ${l.to.segment} 的车道 ${l.to.laneIndex} 不是驶离这个路口的机动车道`);
      continue;
    }
    // 实施条例第八十二条：不得在高速公路上掉头，城市快速路同样处理
    // 组合路段按起终车道所在幅判断
    if (l.from.segment === l.to.segment && uturnOnExpressway(view, l)) {
      errors.push(`节点 ${nodeId}：快速路或高速公路（路段 ${l.from.segment}）不能掉头`);
    }
    const key = laneLinkKey(l);
    if (seen.has(key)) errors.push(`节点 ${nodeId}：车道连接 ${key} 重复`);
    seen.add(key);
    linked.add(laneRefKey(l.from));
  }
  // 接入口的主路、对侧辅路在节点上直通，不算连接：这两条组合臂的进口车道不要求有连接（docs/modules/side-join.md）
  const layout = computeJunctionLayout(view, nodeId);
  const passArms = layout?.sideJoin ? new Set(layout.sideJoin.through.map((i) => layout.arms[i]!.segmentId)) : null;
  // 十字接入口两侧的横路之间不能连：横路不能直穿主辅路（docs/modules/side-join.md）
  const crossSegs =
    layout?.sideJoin && layout.sideJoin.sides.length > 1
      ? new Set(layout.sideJoin.sides.map((s) => layout.arms[s.cross]!.segmentId))
      : null;
  if (crossSegs) {
    for (const l of links) {
      if (crossSegs.has(l.from.segment) && crossSegs.has(l.to.segment)) {
        errors.push(`节点 ${nodeId}：两条横路之间不能直接相连，横路不能直穿主辅路`);
      }
    }
  }
  for (const a of arms.values()) {
    if (passArms?.has(a.segmentId)) continue;
    for (const k of a.inbound) {
      if (!linked.has(`${a.segmentId}:${k}`)) errors.push(`节点 ${nodeId}：路段 ${a.segmentId} 的驶入车道 ${k} 没有任何连接`);
    }
  }
  return errors;
}

/**
 * 路段 seg 在节点 nodeId 那一端的进口道展宽加出来的车道（新车道、出口道展宽）的编号；没有展宽时为空。
 * 编号排在基本车道之后（docs/modules/approach-widening.md"有效横断面和车道编号"），终点一端的编号随起点一端加出来的条数而变。
 */
export function approachLaneAt(view: NetworkView, seg: ReadonlyRoadSegment, nodeId: NodeId): number[] {
  const base = laneInfos(view.getCrossSection(seg.crossSectionId)!).length;
  const count = (w: ReadonlyRoadSegment['startApproach']) => (w ? (w.lanes ?? 1) + (w.exitLanes ?? 0) : 0);
  const range = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i);
  if (seg.start === nodeId && seg.startApproach) return range(base, count(seg.startApproach));
  if (seg.end === nodeId && seg.endApproach) return range(base + count(seg.startApproach), count(seg.endApproach));
  return [];
}

/** 合并时与合成方向相反的路段按"车道数 − 1 − 车道号"对应车道用的车道数：不含进口道展宽加出来的车道（按 approachLaneAt 对应）。 */
export function mirrorLaneCount(view: NetworkView, seg: ReadonlyRoadSegment): number {
  const p = segmentProfile(view, seg);
  return p.lanes.length - addedLaneCount(p);
}

/** 节点上的路段在修改前、后的进口道展宽加出来的车道编号（approachLaneAt），按路段 id 查，按序一一对应。 */
export interface ApproachLaneLookup {
  readonly before: (segment: SegmentId) => readonly number[];
  readonly after: (segment: SegmentId) => readonly number[];
}

/**
 * 节点的路段列表变化后，车道连接覆盖值的去留。
 * renamed：这个节点上被切分或合并的路段 → 现在接着这个节点的那一段。
 * 换掉 renamed 里的路段后臂没有变：改指新路段，车道号不变（切分不改变方向和横断面）；
 * 臂变了（接上或删掉路段）：返回 undefined，恢复默认，因为旧连接里的转向关系对新的臂不再成立。
 * reversed：新路段与旧路段方向相反的旧路段 → 它的车道数。合并时反向的那段横断面左右对称，
 * 同一条车道在新路段上的车道号是"车道数 − 1 − 原车道号"。
 * keepOnArmChange：臂变了时也返回改指后的连接（可能引用已不存在的臂或车道，调用方按新路网筛掉、补默认），不恢复默认。
 * approach：进口道展宽的新车道按"这个节点上的新车道"对应（切分、合并后它的编号可能变）；新路段在这里没有新车道时恢复默认。
 */
export function carryLaneLinks(
  before: ReadonlyRoadNode,
  afterSegments: readonly SegmentId[],
  renamed: ReadonlyMap<SegmentId, SegmentId>,
  reversed: ReadonlyMap<SegmentId, number>,
  approach: ApproachLaneLookup,
  keepOnArmChange = false,
): LaneLink[] | undefined {
  if (!before.laneLinks) return undefined;
  const mapped = new Set(before.segments.map((s) => renamed.get(s) ?? s));
  const after = new Set(afterSegments);
  if (!keepOnArmChange && (mapped.size !== after.size || [...after].some((s) => !mapped.has(s)))) return undefined;
  let lost = false;
  const ref = (r: LaneRef): LaneRef => {
    const segment = renamed.get(r.segment) ?? r.segment;
    const k = approach.before(r.segment).indexOf(r.laneIndex);
    if (k >= 0) {
      const lane = approach.after(segment)[k];
      if (lane === undefined) lost = true;
      return { segment, laneIndex: lane ?? -1 };
    }
    const n = reversed.get(r.segment);
    return { segment, laneIndex: n === undefined ? r.laneIndex : n - 1 - r.laneIndex };
  };
  const links = before.laneLinks.map((l) => ({ from: ref(l.from), to: ref(l.to) }));
  // 臂变了时车道号对不上的连接留给 armChange.ts 按新路网筛掉
  return lost && !keepOnArmChange ? undefined : links;
}

/** 变更集里车道连接被清掉（恢复默认）的节点，升序。界面据此提示"路口的车道连接已恢复默认"。 */
export function laneLinksResetBy(cs: Changeset): NodeId[] {
  return cs.nodes.modified
    .filter((m) => m.before.laneLinks !== undefined && m.after.laneLinks === undefined)
    .map((m) => m.after.id)
    .sort((a, b) => a - b);
}
