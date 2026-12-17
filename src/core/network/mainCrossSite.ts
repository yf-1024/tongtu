import { BELOW_GROUND_EPS } from '../geometry/tunnel';
import { bezierTangent } from '../math/bezier';
import { dot } from '../math/vec';
import { isCombinedSectionId, parseCombinedSectionId, partOffsets } from './combinedSection';
import { isMainSection, totalWidth } from './crossSections';
import { dualSplitNode } from './rampRules';
import type { NodeId, SegmentId } from './types';
import type { NetworkView } from './view';

// 主路单独下穿、上跨后的路口（docs/modules/road-planning-combine-main-cross.md）：几何层（敞开段不画分隔带）和规划层共用的识别。

/** 已经分开的路口：两侧辅路合成的组合路段穿过路口，两端合幅点上另一件（主幅）从路口下面或上面过去。 */
export interface MainSplitSite {
  readonly node: NodeId;
  /** 终点、起点在路口上的两段辅路组合路段。 */
  readonly inSeg: SegmentId;
  readonly outSeg: SegmentId;
  /** 两端合幅点：inSeg 的起点、outSeg 的终点。 */
  readonly a: NodeId;
  readonly b: NodeId;
  /** 两端合幅点上的组合路段（终点在 a、起点在 b）。 */
  readonly trunkIn: SegmentId;
  readonly trunkOut: SegmentId;
  /** 主幅从 a 到 b 的各段，按 a → b 的顺序。 */
  readonly mainChain: readonly SegmentId[];
  /** 主幅从 a 到 b 的中间节点。 */
  readonly mainNodes: readonly NodeId[];
}

/** 节点上一对穿过这个点的组合路段：一条驶入、一条同横断面的驶出。 */
export interface ThroughPair {
  readonly inSeg: SegmentId;
  readonly outSeg: SegmentId;
}

/**
 * 节点上每一对组合路段：一条驶入、一条同横断面的驶出（主辅路穿过这个点）。节点上可能有多对（两条主辅路交叉时），
 * 顺序按节点路段列表；多个同横断面的驶出候选时取两端切向最接近直行的那个（两条横断面相同的主辅路也能分开）。
 */
export function throughPairs(view: NetworkView, nid: NodeId): ThroughPair[] {
  const node = view.getNode(nid);
  if (!node) return [];
  const segs = node.segments.map((id) => view.getSegment(id)!);
  const tangent = (id: SegmentId, at: 0 | 1) => bezierTangent(view.getCurve(id)!.bezier, at);
  const incoming = segs.filter((sa) => sa.end === nid && sa.start !== nid && isCombinedSectionId(sa.crossSectionId));
  // 两条横断面相同的主辅路交叉时，按两端切向最接近直行一一配对，先配最接近的
  const candidates: { inId: SegmentId; outId: SegmentId; d: number }[] = [];
  for (const sa of incoming) {
    const inDir = tangent(sa.id, 1);
    for (const sb of segs) {
      if (sb.id === sa.id || sb.start !== nid || sb.end === nid || sb.crossSectionId !== sa.crossSectionId) continue;
      candidates.push({ inId: sa.id, outId: sb.id, d: dot(inDir, tangent(sb.id, 0)) });
    }
  }
  candidates.sort((a, b) => b.d - a.d);
  const usedIn = new Set<SegmentId>();
  const usedOut = new Set<SegmentId>();
  const pairOf = new Map<SegmentId, SegmentId>();
  for (const c of candidates) {
    if (usedIn.has(c.inId) || usedOut.has(c.outId)) continue;
    usedIn.add(c.inId);
    usedOut.add(c.outId);
    pairOf.set(c.inId, c.outId);
  }
  return incoming.filter((sa) => pairOf.has(sa.id)).map((sa) => ({ inSeg: sa.id, outSeg: pairOf.get(sa.id)! }));
}

/** 节点上第一对穿过这个点的组合路段（`throughPairs` 的第一个）。 */
export function throughPair(view: NetworkView, nid: NodeId): ThroughPair | null {
  return throughPairs(view, nid)[0] ?? null;
}

/** 合幅点 nid 上落在组合路段 pair 中间分隔带里的那一件（以 trunk 为主干）；没有时返回 null。 */
export function innerPart(view: NetworkView, nid: NodeId, pair: SegmentId): { trunk: SegmentId; part: SegmentId } | null {
  const split = dualSplitNode(view, nid);
  if (!split || !split.parts.includes(pair) || !isCombinedSectionId(view.getSegment(split.trunk)!.crossSectionId)) return null;
  const inner = split.parts.filter((p) => p !== pair && gapContains(view, nid, split.trunk, pair, p));
  return inner.length === 1 ? { trunk: split.trunk, part: inner[0]! } : null;
}

/** 合幅点 nid 上，件 part 的路面是否整个落在件 pair 的一条分隔带里（主干 trunk 坐标系里比较）。 */
export function gapContains(view: NetworkView, nid: NodeId, trunk: SegmentId, pair: SegmentId, part: SegmentId): boolean {
  const k = view.getSegment(trunk)!;
  const trunkEnd = k.end === nid ? 'end' : 'start';
  const range = (sid: SegmentId): { lo: number; hi: number; seg: ReturnType<NetworkView['getSegment']> & object } => {
    const seg = view.getSegment(sid)!;
    const end = seg.start === nid ? 'start' : 'end';
    const shift = (end === 'start' ? seg.startShift : seg.endShift) ?? 0;
    const sign = (trunkEnd === 'end') === (end === 'start') ? 1 : -1;
    const w = totalWidth(view.getCrossSection(seg.crossSectionId)!);
    const a = sign * (shift - w / 2);
    const b = sign * (shift + w / 2);
    return { lo: Math.min(a, b), hi: Math.max(a, b), seg };
  };
  const p = range(part);
  const q = view.getSegment(pair)!;
  const parsed = parseCombinedSectionId(q.crossSectionId);
  if (!parsed) return false;
  const qEnd = q.start === nid ? 'start' : 'end';
  const qShift = (qEnd === 'start' ? q.startShift : q.endShift) ?? 0;
  const qSign = (trunkEnd === 'end') === (qEnd === 'start') ? 1 : -1;
  const offsets = partOffsets((id) => view.getCrossSection(id), parsed.parts, parsed.gaps);
  const widths = parsed.parts.map((x) => totalWidth(view.getCrossSection(x.crossSectionId)!));
  for (let i = 0; i + 1 < offsets.length; i++) {
    // 第 i、i+1 两幅之间的间距（本路段坐标）
    const x0 = qSign * (qShift + offsets[i]! + widths[i]! / 2);
    const x1 = qSign * (qShift + offsets[i + 1]! - widths[i + 1]! / 2);
    if (Math.min(x0, x1) <= p.lo + 1e-6 && Math.max(x0, x1) >= p.hi - 1e-6) return true;
  }
  return false;
}

/** 从合幅点 a 沿件 first 经过 2 条臂的节点走到另一个合幅点，返回经过的路段、中间节点和终点。 */
export function walkPart(view: NetworkView, a: NodeId, first: SegmentId): { segs: SegmentId[]; nodes: NodeId[]; far: NodeId } {
  const segs = [first];
  const nodes: NodeId[] = [];
  let cur = view.getSegment(first)!;
  let at = cur.start === a ? cur.end : cur.start;
  for (;;) {
    const node = view.getNode(at)!;
    if (node.segments.length !== 2) return { segs, nodes, far: at };
    const next = node.segments.find((x) => x !== cur.id);
    if (next === undefined || segs.includes(next)) return { segs, nodes, far: at };
    nodes.push(at);
    segs.push(next);
    cur = view.getSegment(next)!;
    at = cur.start === at ? cur.end : cur.start;
  }
}

/**
 * 主辅路分开段里下穿的主幅各段：从合幅点出发，整条主幅走到另一个合幅点，中间有一个节点在地面以下。
 * 上跨、平交的不算。槽两侧的半条绿化带不随主幅下到槽里，几何层按这个集合处理（#267）。
 */
export function mainUnderChains(view: NetworkView, nodes: Iterable<NodeId>): Set<SegmentId> {
  const out = new Set<SegmentId>();
  const belowGround = (id: NodeId): boolean => {
    const node = view.getNode(id)!;
    return node.elevation < view.ground.heightAt(node.position.x, node.position.y) - BELOW_GROUND_EPS;
  };
  for (const nid of nodes) {
    const split = dualSplitNode(view, nid);
    if (!split || !isCombinedSectionId(view.getSegment(split.trunk)!.crossSectionId)) continue;
    for (const part of split.parts) {
      const seg = view.getSegment(part);
      if (!seg || isCombinedSectionId(seg.crossSectionId) || !isMainSection(seg.crossSectionId)) continue;
      const walk = walkPart(view, nid, part);
      if (![nid, ...walk.nodes, walk.far].some(belowGround)) continue;
      for (const sid of walk.segs) out.add(sid);
    }
  }
  return out;
}

/**
 * 路口 nid 已经是主路单独下穿或上跨（两侧辅路合成的组合路段穿过路口，两端合幅点上主幅连成一条）时返回它。
 * 有两条主辅路交叉时 `throughPairs` 里有一对不是下穿后的辅路组合路段（另一条主辅路整条穿过路口），逐对试。
 */
export function mainSplitSite(view: NetworkView, nid: NodeId): MainSplitSite | null {
  if ((view.getNode(nid)?.segments.length ?? 0) < 3) return null;
  for (const pair of throughPairs(view, nid)) {
    const site = splitSiteOf(view, nid, pair);
    if (site) return site;
  }
  return null;
}

/** 主幅在地面以下（下穿）：主幅链上的节点有低于地面的。上跨的合幅点结构相同，但节点都在地面以上。 */
export function mainUnderpass(view: NetworkView, site: MainSplitSite): boolean {
  return site.mainNodes.some((id) => {
    const node = view.getNode(id)!;
    return node.elevation < view.ground.heightAt(node.position.x, node.position.y) - BELOW_GROUND_EPS;
  });
}

/** 按一对候选路段识别主路单独下穿或上跨的路口；这一对不是时返回 null。 */
function splitSiteOf(view: NetworkView, nid: NodeId, pair: ThroughPair): MainSplitSite | null {
  const sIn = view.getSegment(pair.inSeg)!;
  const sOut = view.getSegment(pair.outSeg)!;
  const ia = innerPart(view, sIn.start, pair.inSeg);
  const ib = innerPart(view, sOut.end, pair.outSeg);
  if (!ia || !ib) return null;
  const tIn = view.getSegment(ia.trunk)!;
  const tOut = view.getSegment(ib.trunk)!;
  if (tIn.end !== sIn.start || tOut.start !== sOut.end || tIn.crossSectionId !== tOut.crossSectionId) return null;
  const walk = walkPart(view, sIn.start, ia.part);
  if (walk.far !== sOut.end || walk.segs[walk.segs.length - 1] !== ib.part) return null;
  return { node: nid, inSeg: pair.inSeg, outSeg: pair.outSeg, a: sIn.start, b: sOut.end, trunkIn: ia.trunk, trunkOut: ib.trunk, mainChain: walk.segs, mainNodes: walk.nodes };
}

