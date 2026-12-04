import { distance } from '../math/vec';
import { isCombinedSectionId } from '../network/combinedSection';
import { totalWidth } from '../network/crossSections';
import { innerPart, walkPart } from '../network/mainCrossSite';
import { dualSplitNode } from '../network/rampRules';
import type { NodeId, SegmentId } from '../network/types';
import { type NetworkView, segmentElevationAt } from '../network/view';
import { LAYER_DZ } from './tunnel';
import type { HiddenStrip, SegmentGeometry } from './types';

// 主路单独下穿、上跨（docs/modules/road-planning-combine-main-cross.md）：主幅从两侧辅路合成的组合路段的分隔带位置穿过。
// 主幅与辅路同层（高差不到 LAYER_DZ，敞开段、引道）的范围里分隔带不画，露出主幅；更深的暗埋段、桥上照常画。

/** 辅路组合路段 sid 上不画的分隔带范围；不是这种路段时返回空数组。 */
export function mainCrossHiddenStrips(view: NetworkView, sid: SegmentId, geo: SegmentGeometry): HiddenStrip[] {
  const seg = view.getSegment(sid)!;
  if (!isCombinedSectionId(seg.crossSectionId)) return [];
  const mains = new Set<SegmentId>();
  for (const n of [seg.start, seg.end]) {
    const inner = innerPart(view, n, sid);
    if (inner) for (const m of walkPart(view, n, inner.part).segs) mains.add(m);
  }
  if (mains.size === 0) return [];
  const samples: { x: number; y: number; z: number }[] = [];
  let width = Infinity;
  for (const m of mains) {
    const ms = view.getSegment(m)!;
    const c = view.getCurve(m)!;
    width = Math.min(width, totalWidth(view.getCrossSection(ms.crossSectionId)!));
    c.points.forEach((p, i) => samples.push({ x: p.x, y: p.y, z: segmentElevationAt(view, ms, c.stations[i]!, c.length) }));
  }
  const strips = geo.surfaces.map((s, k) => ({ s, k })).filter(({ s }) => s.element.kind === 'median' && s.left.length > 0 && distance(s.left[0]!, s.right[0]!) >= width);
  const out: HiddenStrip[] = [];
  const pts = geo.centerline.points;
  const hidden = pts.map((c) => {
    let best = Infinity;
    let z = 0;
    for (const p of samples) {
      const d = Math.hypot(p.x - c.x, p.y - c.y);
      if (d < best) {
        best = d;
        z = p.z;
      }
    }
    return best <= width && Math.abs(z - c.z) < LAYER_DZ;
  });
  for (const { k } of strips) {
    let from = -1;
    for (let i = 0; i <= hidden.length; i++) {
      // 四边形 i 到 i + 1 任一端同层就不画；条带被裁剪时序号按 stations 计
      const on = i + 1 < hidden.length && (hidden[i]! || hidden[i + 1]!);
      if (on && from < 0) from = i;
      if (!on && from >= 0) {
        out.push({ strip: k, from, to: i });
        from = -1;
      }
    }
  }
  return out;
}

/** 主幅（从合幅点经 2 臂节点连成的一条）上的路段变了，两端合幅点上的辅路组合路段要重算不画的分隔带。 */
export function mainCrossNeighbors(view: NetworkView, sid: SegmentId): SegmentId[] {
  const out: SegmentId[] = [];
  const seg = view.getSegment(sid);
  if (!seg) return out;
  for (const start of [seg.start, seg.end]) {
    let at: NodeId = start;
    let cur = sid;
    // 环形的路回到出发的节点时停
    for (const seen = new Set<NodeId>(); !seen.has(at); seen.add(at)) {
      const node = view.getNode(at)!;
      if (node.segments.length !== 2) break;
      const next = node.segments.find((x) => x !== cur);
      if (next === undefined) break;
      const ns = view.getSegment(next)!;
      cur = next;
      at = ns.start === at ? ns.end : ns.start;
    }
    if (dualSplitNode(view, at)) for (const o of view.getNode(at)!.segments) if (o !== sid && isCombinedSectionId(view.getSegment(o)!.crossSectionId)) out.push(o);
  }
  return out;
}
