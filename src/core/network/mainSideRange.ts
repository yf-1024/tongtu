import { frameAt } from '../math/curve';
import { rightNormal } from '../math/vec';
import { partEnds } from './autoCombine';
import { isCombinedSectionId, parseCombinedSectionId, partOffsets } from './combinedSection';
import { innerPart } from './mainCrossSite';
import { dualSplitNode } from './rampRules';
import { findRoadChain } from './roadChain';
import type { NodeId, RoadClass, SegmentId } from './types';
import type { NetworkView } from './view';

// 主辅路的整条范围和各幅（docs/modules/road-planning-combine-part.md）：
// 一条主辅路是组合路段加上合幅点另一侧各幅的路链（分开段、旧存档的平行路组），到路口或断头为止。

/** 道路等级高低：主幅取等级最高的幅。 */
const CLASS_ORDER: Readonly<Record<RoadClass, number>> = { ramp: 0, local: 1, collector: 2, arterial: 3, expressway: 4, highway: 5 };
/** 横向位置相差不到它（米）算同一处：合幅点上对幅、判断离中线一样近。 */
const SAME_LATERAL = 0.5;

/** 节点是合幅点（组合路段接各幅的分幅点）时返回组合路段和各幅；别的节点返回 null。 */
function fusePoint(view: NetworkView, nid: NodeId): { trunk: SegmentId; parts: readonly SegmentId[] } | null {
  const split = dualSplitNode(view, nid);
  if (!split || !isCombinedSectionId(view.getSegment(split.trunk)!.crossSectionId)) return null;
  return split;
}

/**
 * 路段 seed 所在的整条路：它的路链，路链端点是合幅点时穿过合幅点接上组合路段和各幅的路链，一直到路口或断头。
 * 不接合幅点的路就是它自己的路链。顺序是种子的路链在前，其余按找到的先后。
 */
export function wholeRoad(view: NetworkView, seed: SegmentId): SegmentId[] {
  const out: SegmentId[] = [];
  const seen = new Set<SegmentId>();
  const queue = [seed];
  while (queue.length > 0) {
    const sid = queue.shift()!;
    if (seen.has(sid)) continue;
    const chain = findRoadChain(view, sid)!;
    for (const s of chain.segments) {
      seen.add(s);
      out.push(s);
    }
    for (const nid of [chain.nodes[0]!, chain.nodes[chain.nodes.length - 1]!]) {
      const fuse = fusePoint(view, nid);
      if (!fuse) continue;
      for (const s of [fuse.trunk, ...fuse.parts]) if (!seen.has(s)) queue.push(s);
    }
  }
  return out;
}

/** 同一幅的一段：组合路段上的第 part 幅，或 part 为 null 的普通路段（分开段、平行路组里的这一幅）。 */
export interface PartPiece {
  readonly segmentId: SegmentId;
  readonly part: number | null;
}

/** 组合路段 sid 的各幅横向位置（按它自己的方向，从左到右）。 */
function offsetsOf(view: NetworkView, sid: SegmentId): number[] {
  const parsed = parseCombinedSectionId(view.getSegment(sid)!.crossSectionId)!;
  return partOffsets((id) => view.getCrossSection(id), parsed.parts, parsed.gaps);
}

const matchLateral = (offsets: readonly number[], lateral: number) => offsets.findIndex((o) => Math.abs(o - lateral) < SAME_LATERAL);

/**
 * 组合路段 trunk 第 part 幅在整条路上的各段：trunk 的路链上的这一幅；路链端点是以它为主干的合幅点时，
 * 这一幅在合幅点另一侧接的路链（直到下一个合幅点或路口），再下一个合幅点上的组合路段的同一幅，依此类推。
 */
export function partRange(view: NetworkView, trunk: SegmentId, part: number): PartPiece[] {
  const out: PartPiece[] = [];
  const done = new Set<SegmentId>();
  const queue: { trunk: SegmentId; part: number }[] = [{ trunk, part }];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (done.has(cur.trunk)) continue;
    const chain = findRoadChain(view, cur.trunk)!;
    const count = offsetsOf(view, cur.trunk).length;
    // 路链里与种子反向的路段横断面相同，左右颠倒：幅序从另一头数
    const seedForward = chain.forward[chain.segments.indexOf(cur.trunk)]!;
    const partOf = (i: number) => (chain.forward[i] === seedForward ? cur.part : count - 1 - cur.part);
    chain.segments.forEach((s, i) => {
      done.add(s);
      out.push({ segmentId: s, part: partOf(i) });
    });
    const ends = [
      { node: chain.nodes[0]!, i: 0 },
      { node: chain.nodes[chain.nodes.length - 1]!, i: chain.segments.length - 1 },
    ];
    for (const { node, i } of ends) {
      const seg = chain.segments[i]!;
      const pe = (partEnds(view, node, seg) ?? []).find((x) => Math.abs(x.lateral - offsetsOf(view, seg)[partOf(i)]!) < SAME_LATERAL);
      if (!pe || done.has(pe.seg.id)) continue;
      const partChain = findRoadChain(view, pe.seg.id)!;
      for (const s of partChain.segments) {
        done.add(s);
        out.push({ segmentId: s, part: null });
      }
      const farAtStart = partChain.nodes[0] !== node;
      const far = farAtStart ? partChain.nodes[0]! : partChain.nodes[partChain.nodes.length - 1]!;
      const farSeg = farAtStart ? partChain.segments[0]! : partChain.segments[partChain.segments.length - 1]!;
      const fuse = fusePoint(view, far);
      if (!fuse || !fuse.parts.includes(farSeg) || done.has(fuse.trunk)) continue;
      const lateral = partEnds(view, far, fuse.trunk)!.find((x) => x.seg.id === farSeg)!.lateral;
      const next = matchLateral(offsetsOf(view, fuse.trunk), lateral);
      if (next >= 0) queue.push({ trunk: fuse.trunk, part: next });
    }
  }
  return out;
}

/** 幅选择里的一幅：幅序（组合横断面从左到右）和名字。 */
export interface PartLabel {
  readonly part: number;
  readonly name: string;
}

/** 组合横断面 id 的各幅是不是主幅：等级最高的幅里离中线最近的（一样近的都是）。 */
export function mainParts(view: NetworkView, crossSectionId: string): boolean[] {
  const parsed = parseCombinedSectionId(crossSectionId)!;
  const offsets = partOffsets((id) => view.getCrossSection(id), parsed.parts, parsed.gaps);
  const ranks = parsed.parts.map((p) => CLASS_ORDER[view.getCrossSection(p.crossSectionId)!.roadClass]);
  const top = Math.max(...ranks);
  const center = (offsets[0]! + offsets[offsets.length - 1]!) / 2;
  const near = Math.min(...offsets.filter((_, i) => ranks[i] === top).map((o) => Math.abs(o - center)));
  return offsets.map((o, i) => ranks[i] === top && Math.abs(Math.abs(o - center) - near) < SAME_LATERAL);
}

/**
 * 组合路段 trunk 各幅的名字，按地图上的位置排（东西走向的路从北到南，其余从西到东）。
 * 主幅（等级最高、等级相同取离中线最近的，一样近的都是主幅）叫"主路"，其余叫"辅路"；同名的加方位。
 * 主路单独下穿、上跨时两侧辅路合成的组合路段，各幅都叫"辅路"。
 */
export function partLabels(view: NetworkView, trunk: SegmentId): PartLabel[] {
  const offsets = offsetsOf(view, trunk);
  const center = (offsets[0]! + offsets[offsets.length - 1]!) / 2;
  const seg = view.getSegment(trunk)!;
  // 主路单独下穿、上跨时两侧辅路合成的组合路段：主幅从分隔带位置穿过，这里的幅都是辅路
  const pair = innerPart(view, seg.start, trunk) !== null || innerPart(view, seg.end, trunk) !== null;
  const main = pair ? offsets.map(() => false) : mainParts(view, seg.crossSectionId);
  // 路段中点处各幅相对中线的方向
  const curve = view.getCurve(trunk)!;
  const { tangent } = frameAt(curve, curve.length / 2);
  const n = rightNormal(tangent);
  const eastWest = Math.abs(tangent.x) >= Math.abs(tangent.y);
  // 地图上的顺序键：东西走向按北坐标从大到小，其余按东坐标从小到大
  const key = offsets.map((o) => (eastWest ? -(o - center) * n.y : (o - center) * n.x));
  const roles = main.map((m) => (m ? '主路' : '辅路'));
  const names = roles.map((r, i) => {
    if (roles.filter((x) => x === r).length === 1) return r;
    const k = key[i]!;
    const side = eastWest ? (k < 0 ? '北' : '南') : k < 0 ? '西' : '东';
    return `${side}${r}`;
  });
  return offsets.map((_, i) => ({ part: i, name: names[i]! })).sort((a, b) => key[a.part]! - key[b.part]!);
}
