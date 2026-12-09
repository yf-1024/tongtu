import { BELOW_GROUND_EPS, COVER_PAST_PORTAL } from '../geometry/tunnel';
import { frameAt } from '../math/curve';
import { mainSplitSite, type MainSplitSite } from './mainCrossSite';
import { plannedLayout } from './planLayouts';
import { dualSplitNode } from './rampRules';
import type { NodeId, SegmentId } from './types';
import type { NetworkView } from './view';

// 主路下穿链路的可盖范围（docs/modules/road-planning-combine-main-cross.md"下穿"）：
// 暗埋段盖住被下穿路口两条辅路臂端口线之间、各自再往外 COVER_PAST_PORTAL（22.2 m）的范围，再往外深度再深也是敞开槽
// （决策记录"主路下穿暗埋段盖住路口和掉头段"）。端口线是辅路组合路段在退让处垂直于路段的横线；
// 主幅在组合路段的中间分隔带里、与它平行，采样点落在两条端口线之间或线外 22.2 m 以内就可盖。

/** 被下穿路口在一侧路段上的退让（`JunctionLayout.cuts` 的 `cutback`）；拿不到时返回 null，按可盖范围不限制处理。 */
export type CutbackOf = (node: NodeId, segment: SegmentId) => number | null;

/** 规划时用的退让：与几何层读同一个路口布局（`computeJunctionLayout` 的结果，规划期按内容复用）。 */
export function plannedCutbackOf(view: NetworkView): CutbackOf {
  return (node, sid) => {
    const layout = plannedLayout(view, node);
    if (!layout) return null;
    const i = layout.arms.findIndex((a) => a.segmentId === sid);
    return i >= 0 ? layout.cuts[i]!.cutback : null;
  };
}

/** 路口两侧端口线之间、各自再往外 COVER_PAST_PORTAL 的范围（世界坐标的半平面交）。 */
export interface CoverSlab {
  /** 点到两条端口线都在路口一侧，或在线外 COVER_PAST_PORTAL 以内时可盖。 */
  readonly contains: (p: { readonly x: number; readonly y: number }) => boolean;
}

/** 端口线：线上一点和朝路口外的单位方向；点在端口线朝路口一侧当且仅当 (q − p)·t ≤ 0。 */
interface PortalLine {
  readonly p: { readonly x: number; readonly y: number };
  readonly t: { readonly x: number; readonly y: number };
}

/**
 * 路段 sid 在 end 一端、离节点 cutback 处的端口线。路口在 end 端，另一端的合幅点在外面，
 * 所以朝路口外的方向是背离 end 端的切向。
 */
function portalLine(view: NetworkView, sid: SegmentId, end: 'start' | 'end', cutback: number): PortalLine | null {
  const c = view.getCurve(sid);
  if (!c) return null;
  const f = frameAt(c, end === 'start' ? cutback : Math.max(0, c.length - cutback));
  const sgn = end === 'end' ? -1 : 1;
  return { p: f.point, t: { x: f.tangent.x * sgn, y: f.tangent.y * sgn } };
}

/** 点相对端口线的有符号值：≤ 0 在路口一侧，> 0 在线外（可盖到 COVER_PAST_PORTAL）。 */
function sideOf(l: PortalLine, p: { readonly x: number; readonly y: number }): number {
  return (p.x - l.p.x) * l.t.x + (p.y - l.p.y) * l.t.y;
}

/** 主幅在地面以下（下穿）：与 mainCrossTrench 的判定相同。 */
function isUnderpass(view: NetworkView, site: MainSplitSite): boolean {
  return site.mainNodes.some((id) => {
    const node = view.getNode(id)!;
    return node.elevation < view.ground.heightAt(node.position.x, node.position.y) - BELOW_GROUND_EPS;
  });
}

/** 路口的可盖范围；两端退让拿不到时为 null。 */
function slabOf(view: NetworkView, site: MainSplitSite, cutbackOf: CutbackOf): CoverSlab | null {
  const a = portalOf(view, site, site.inSeg, cutbackOf);
  const b = portalOf(view, site, site.outSeg, cutbackOf);
  return a && b ? { contains: (p) => sideOf(a, p) <= COVER_PAST_PORTAL && sideOf(b, p) <= COVER_PAST_PORTAL } : null;
}

function portalOf(view: NetworkView, site: MainSplitSite, sid: SegmentId, cutbackOf: CutbackOf): PortalLine | null {
  const cut = cutbackOf(site.node, sid);
  if (cut === null) return null;
  return portalLine(view, sid, sid === site.inSeg ? 'end' : 'start', cut);
}

/**
 * 主路下穿链路（从合幅点经两条臂节点连到另一个合幅点）所在的被下穿路口：从路段两端的合幅点各找一次，
 * 一条链路下面有两个路口时两个都算。合幅点上分开的两件里，辅路组合路段通到路口，主幅接着走主路。
 */
function underpassSites(view: NetworkView, sid: SegmentId): MainSplitSite[] {
  const seg = view.getSegment(sid);
  if (!seg) return [];
  const out: MainSplitSite[] = [];
  for (const from of [seg.start, seg.end]) {
    let at: NodeId = from;
    let cur = sid;
    const seen = new Set<NodeId>([from]);
    for (;;) {
      const node = view.getNode(at);
      if (!node || node.segments.length !== 2) break;
      const next = node.segments.find((x) => x !== cur);
      if (next === undefined) break;
      const ns = view.getSegment(next);
      if (!ns) break;
      cur = next;
      at = ns.start === at ? ns.end : ns.start;
      if (seen.has(at)) break;
      seen.add(at);
    }
    const split = dualSplitNode(view, at);
    if (!split) continue;
    for (const part of split.parts) {
      const ps = view.getSegment(part);
      if (!ps) continue;
      const junction = ps.start === at ? ps.end : ps.start;
      const site = mainSplitSite(view, junction);
      if (!site || !site.mainChain.includes(sid) || out.some((s) => s.node === site.node) || !isUnderpass(view, site)) continue;
      out.push(site);
    }
  }
  return out;
}

/**
 * aId、bId 是同一条主路下穿链路的主幅路段和它穿过的辅路组合路段：主幅在这条组合路段的中间分隔带（或挖开的槽）里，
 * 两者在平面上的路面带重合是同一个下穿结构，不算两段道路重叠（planBase.ts 的 surfaceConflict 用）。
 */
export function isMainCrossPair(view: NetworkView, aId: SegmentId, bId: SegmentId): boolean {
  for (const [mainId, armId] of [[aId, bId], [bId, aId]] as const) {
    const arm = view.getSegment(armId);
    if (!arm) continue;
    for (const nid of [arm.start, arm.end]) {
      const site = mainSplitSite(view, nid);
      if (site && (site.inSeg === armId || site.outSeg === armId) && site.mainChain.includes(mainId)) return true;
    }
  }
  return false;
}

/** sid 是这个下穿路口的辅路组合路段时给出路口自身的可盖范围，否则为 null。 */
export function coverSlab(view: NetworkView, sid: SegmentId, cutbackOf: CutbackOf): CoverSlab | null {
  const seg = view.getSegment(sid);
  if (!seg) return null;
  for (const nid of [seg.start, seg.end]) {
    if ((view.getNode(nid)?.segments.length ?? 0) < 3) continue;
    const site = mainSplitSite(view, nid);
    if (!site || (site.inSeg !== sid && site.outSeg !== sid) || !isUnderpass(view, site)) continue;
    return slabOf(view, site, cutbackOf);
  }
  return null;
}

/**
 * 主路下穿链路上路段的可盖弧长区间（路段弧长，可能为空数组）；不是主路下穿链路的路段返回 null（不限制）。
 * 区间端点是采样点之间按到端口线的有符号距离线性插值出来的，正好落在端口线外 COVER_PAST_PORTAL 处（洞口）。
 */
export function coverRanges(view: NetworkView, sid: SegmentId, cutbackOf: CutbackOf): [number, number][] | null {
  const sites = underpassSites(view, sid);
  if (sites.length === 0) return null;
  const c = view.getCurve(sid);
  if (!c) return null;
  const slabs: { a: PortalLine; b: PortalLine }[] = [];
  for (const site of sites) {
    const a = portalOf(view, site, site.inSeg, cutbackOf);
    const b = portalOf(view, site, site.outSeg, cutbackOf);
    if (a && b) slabs.push({ a, b });
  }
  if (slabs.length === 0) return null;
  // 到各路口两条端口线的最短有符号距离：≤ COVER_PAST_PORTAL 表示落在某个可盖范围里
  const g = c.points.map((p) => Math.min(...slabs.map((s) => Math.max(sideOf(s.a, p), sideOf(s.b, p)))));
  const out: [number, number][] = [];
  let start: number | null = g[0]! <= COVER_PAST_PORTAL ? c.stations[0]! : null;
  for (let i = 1; i < g.length; i++) {
    const a = g[i - 1]!;
    const b = g[i]!;
    const inA = a <= COVER_PAST_PORTAL;
    const inB = b <= COVER_PAST_PORTAL;
    if (inA === inB) continue;
    // 阈值是 COVER_PAST_PORTAL：a、b 各减它后仍是线性插值，分母不变
    const t = (a - COVER_PAST_PORTAL) / (a - b);
    const s = c.stations[i - 1]! + (c.stations[i]! - c.stations[i - 1]!) * t;
    if (inB) start = s;
    else if (start !== null) {
      out.push([start, s]);
      start = null;
    }
  }
  if (start !== null) out.push([start, c.stations[c.stations.length - 1]!]);
  return out;
}
