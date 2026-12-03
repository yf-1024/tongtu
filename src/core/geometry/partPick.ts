import type { Vec2 } from '../math/types';
import { isCombinedSectionId, parseCombinedSectionId } from '../network/combinedSection';
import { segmentProfileLenient } from '../network/segmentProfile';
import type { SegmentId } from '../network/types';
import type { NetworkView } from '../network/view';
import type { SegmentGeometry } from './types';

// 点在组合路段的哪一幅：按点落在哪个横断面元素的路面条带上判断。进口道展宽的渐变段里各元素横向位置会变，
// 按横断面算出的静态幅偏移在那里可能落到相邻一幅。

/** 点 p 落在路段几何 sg 的哪条路面条带上：条带的元素序号（有效横断面 segmentProfile 的 elements 里）和点在条带内从左到右的位置（0～1）。 */
export function surfaceAt(sg: SegmentGeometry, p: Vec2): { readonly elementIndex: number; readonly across: number } | null {
  for (const strip of sg.surfaces) {
    const { left, right } = strip;
    for (let i = 0; i + 1 < left.length; i++) {
      const across = quadAcross(left[i]!, right[i]!, right[i + 1]!, left[i + 1]!, p);
      if (across !== null) return { elementIndex: strip.elementIndex, across };
    }
  }
  return null;
}

/**
 * 组合路段 segmentId 上点 p 属于哪一幅（从左到右的幅序）：p 不在任何路面条带上、或不是组合路段时返回 null。
 * 两幅之间的分隔带按中线分给左右两幅。
 */
export function combinedPartAt(view: NetworkView, sg: SegmentGeometry, segmentId: SegmentId, p: Vec2): number | null {
  const seg = view.getSegment(segmentId);
  if (!seg || !isCombinedSectionId(seg.crossSectionId)) return null;
  const hit = surfaceAt(sg, p);
  if (!hit) return null;
  const cs = view.getCrossSection(seg.crossSectionId)!;
  // 有效横断面里插入的元素（展宽新车道、附加车道）是新对象，按引用对回基本横断面的元素序号
  const elements = segmentProfileLenient(view, seg).elements;
  let base = 0;
  for (let i = 0; i < hit.elementIndex; i++) if (elements[i] === cs.elements[base]) base++;
  const parsed = parseCombinedSectionId(seg.crossSectionId)!;
  const counts = parsed.parts.map((part, i) => {
    const n = view.getCrossSection(part.crossSectionId)!.elements.length;
    // 相邻两幅的人行道合成了分隔带：中间的幅两侧各少一个元素，两头的幅只少靠里的一个
    return n - (i > 0 ? 1 : 0) - (i < parsed.parts.length - 1 ? 1 : 0);
  });
  let start = 0;
  for (let k = 0; k < counts.length; k++) {
    const end = start + counts[k]!;
    if (base < end) return k;
    // base === end 是第 k 幅与第 k + 1 幅之间的分隔带
    if (base === end) return hit.across < 0.5 ? k : k + 1;
    start = end + 1;
  }
  return counts.length - 1;
}

/** 点 p 在四边形 a（左前）b（右前）c（右后）d（左后）内时，返回它从左边 ad 到右边 bc 的相对位置（0～1）；不在内返回 null。 */
function quadAcross(a: Vec2, b: Vec2, c: Vec2, d: Vec2, p: Vec2): number | null {
  if (!inTriangle(a, b, c, p) && !inTriangle(a, c, d, p)) return null;
  const toLeft = segmentDistance(a, d, p);
  const toRight = segmentDistance(b, c, p);
  const sum = toLeft + toRight;
  return sum === 0 ? 0.5 : toLeft / sum;
}

function cross(o: Vec2, a: Vec2, b: Vec2): number {
  return (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
}

function inTriangle(a: Vec2, b: Vec2, c: Vec2, p: Vec2): boolean {
  const d1 = cross(a, b, p);
  const d2 = cross(b, c, p);
  const d3 = cross(c, a, p);
  const neg = d1 < 0 || d2 < 0 || d3 < 0;
  const pos = d1 > 0 || d2 > 0 || d3 > 0;
  return !(neg && pos);
}

function segmentDistance(a: Vec2, b: Vec2, p: Vec2): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - a.x - dx * t, p.y - a.y - dy * t);
}
