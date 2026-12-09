import type { SampledCurve } from '../math/curve';
import { isCombinedSectionId } from '../network/combinedSection';
import { type CoverSlab } from '../network/coverRanges';
import { totalWidth } from '../network/crossSections';
import { GREEN_BAND_MIN, mainCrossTrench } from '../network/mainCrossTrench';
import { innerPart, walkPart } from '../network/mainCrossSite';
import { dualSplitNode } from '../network/rampRules';
import type { NodeId, SegmentId } from '../network/types';
import { type NetworkView, segmentElevationAt } from '../network/view';
import { endStation } from './frames';
import { COVER_MIN_DEPTH, LAYER_DZ, TUNNEL_WALL_THICKNESS } from './tunnel';
import type { SegmentEnd, SegmentGeometry, StripMargin, StripSpan, SurfaceStrip } from './types';

// 主路单独下穿、上跨（docs/modules/road-planning-combine-main-cross.md）：主幅从两侧辅路合成的组合路段的分隔带位置穿过。
// 分隔带按主幅的层分三种处理：主幅在地面或敞开段（高差不到 LAYER_DZ）不画，露出主幅或 U 形槽；主幅在暗埋段（盖板顶上是地面）
// 的范围照常画绿化分隔带，记下来供不种树、标志退回用；主幅上跨时也照常画。不画的范围里主幅外缘到辅路车道内缘可能有余宽，
// 补一条绿化窄条，免得露出地形草地（#291）。

/** 组合路段的分隔带处理：不画的范围、盖板顶上（暗埋段上方）的范围、以及不画范围里的绿化窄条（都是 surfaces 里的条带、stations 序号）。 */
export interface MainCrossStripRanges {
  readonly hiddenStrips: readonly StripSpan[];
  readonly coveredStrips: readonly StripSpan[];
  readonly marginStrips: readonly StripMargin[];
}

/** 主幅最近采样点：相对组合路面的高差、主幅中线离组合中心线的横向偏移（右正左负）、是否落在暗埋段的可盖范围里。 */
interface MainSample {
  readonly z: number;
  readonly lateral: number;
  readonly inCover: boolean;
}

/** 组合路段 sid 两端能走到的主幅路段（经 2 臂节点连成的一条）。 */
function mainSegmentsOf(view: NetworkView, sid: SegmentId): SegmentId[] {
  const seg = view.getSegment(sid)!;
  const mains = new Set<SegmentId>();
  for (const n of [seg.start, seg.end]) {
    const inner = innerPart(view, n, sid);
    if (inner) for (const m of walkPart(view, n, inner.part).segs) mains.add(m);
  }
  return [...mains];
}

/** 主幅各路段的采样点（位置和高程）；高差、掉头段放不放得下都按它比。 */
function mainSamplePoints(view: NetworkView, mains: Iterable<SegmentId>): { x: number; y: number; z: number }[] {
  const samples: { x: number; y: number; z: number }[] = [];
  for (const m of mains) {
    const ms = view.getSegment(m)!;
    const c = view.getCurve(m)!;
    c.points.forEach((p, i) => samples.push({ x: p.x, y: p.y, z: segmentElevationAt(view, ms, c.stations[i]!, c.length) }));
  }
  return samples;
}

/** 主幅各路段里最窄的横断面总宽：主幅离组合中心线远于它时不在分隔带下面。 */
function mainWidthOf(view: NetworkView, mains: Iterable<SegmentId>): number {
  let width = Infinity;
  for (const m of mains) width = Math.min(width, totalWidth(view.getCrossSection(view.getSegment(m)!.crossSectionId)!));
  return width;
}

/** 点 p 最近的主幅采样点（离得远于 width 时为 null）。 */
function nearestMain(samples: readonly { x: number; y: number; z: number }[], p: { x: number; y: number }, width: number): { x: number; y: number; z: number } | null {
  let near: { x: number; y: number; z: number } | null = null;
  let best = Infinity;
  for (const q of samples) {
    const d = Math.hypot(q.x - p.x, q.y - p.y);
    if (d < best) {
      best = d;
      near = q;
    }
  }
  return near && best <= width ? near : null;
}

const lerp2 = (a: { x: number; y: number }, b: { x: number; y: number }): { x: number; y: number } => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/** 条带第 j 个采样点是否横向包含点 p（p 落在左右缘之间）。 */
function contains(strip: SurfaceStrip, j: number, p: { x: number; y: number }): boolean {
  const l = strip.left[j]!;
  const r = strip.right[j]!;
  const dx = r.x - l.x;
  const dy = r.y - l.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-12) return false;
  const t = ((p.x - l.x) * dx + (p.y - l.y) * dy) / len2;
  return t > 0.02 && t < 0.98;
}

/** 条带是不是组合路段中间那条宽分隔带：条带中点横向包含中心线上的点（主幅居中）。 */
function holdsMain(strip: SurfaceStrip, center: readonly { x: number; y: number }[]): boolean {
  const j = Math.floor(strip.left.length / 2);
  const mid = lerp2(strip.left[j]!, strip.right[j]!);
  let best = 0;
  let bd = Infinity;
  center.forEach((p, i) => {
    const d = Math.hypot(p.x - mid.x, p.y - mid.y);
    if (d < bd) {
      bd = d;
      best = i;
    }
  });
  return contains(strip, j, center[best]!);
}

/** 点 p 在中心线第 i 个采样点处的横向偏移（右正左负，与横断面坐标同向）。 */
function lateralOf(center: readonly { x: number; y: number }[], i: number, p: { x: number; y: number }): number {
  const c = center[i]!;
  const a = center[Math.max(0, i - 1)]!;
  const b = center[Math.min(center.length - 1, i + 1)]!;
  const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
  const tx = (b.x - a.x) / len;
  const ty = (b.y - a.y) / len;
  return (p.x - c.x) * ty - (p.y - c.y) * tx;
}

/** 每个中心线采样点上主幅最近的采样点；主幅离它太远（不在分隔带下面）时是 null。 */
function mainSamples(view: NetworkView, mains: ReadonlySet<SegmentId>, geo: SegmentGeometry, width: number, slab: CoverSlab | null): (MainSample | null)[] {
  const samples = mainSamplePoints(view, mains);
  const c = geo.centerline.points;
  return c.map((p, i) => {
    const near = nearestMain(samples, p, width);
    if (!near) return null;
    return { z: near.z - p.z, lateral: lateralOf(c, i, near), inCover: slab ? slab.contains(near) : true };
  });
}

/**
 * 主路下穿时，组合路段 sid 从 end 端端口（退让 cutback 处）往外，主幅还在暗埋段（比路面低 COVER_MIN_DEPTH 以上）的长度。
 * 判断用主幅最近采样点比高差（同 mainCrossStripRanges）；组合路面高程取线性插值和端口节点高程里较大的那个：
 * 几何层在路口端按节点高程铺一段平坡，组合路段有纵坡时线性插值可能比实际路面高、主幅显得更深，取大的算出来偏短，宁短勿长。
 * 端口处就是地面或敞开段时返回 0；主幅不在这条路段的分隔带里（合幅段不是主辅路）时返回 null。
 * 掉头段和它上游端的端头都要落在这段里（#305）。
 */
export function mainCrossCoveredReach(view: NetworkView, sid: SegmentId, curve: SampledCurve, end: SegmentEnd, cutback: number): number | null {
  const seg = view.getSegment(sid);
  if (!seg || !isCombinedSectionId(seg.crossSectionId)) return null;
  const mains = mainSegmentsOf(view, sid);
  if (mains.length === 0) return null;
  const width = mainWidthOf(view, mains);
  const samples = mainSamplePoints(view, mains);
  const port = endStation(curve, end, cutback);
  const portZ = view.getNode(end === 'start' ? seg.start : seg.end)!.elevation;
  const n = curve.stations.length;
  let reach = 0;
  let prev: { d: number; offset: number } | null = null;
  // 从端口往外走：start 端沿弧长增大，end 端沿弧长减小
  for (let j = 0; j < n; j++) {
    const k = end === 'start' ? j : n - 1 - j;
    const s = curve.stations[k]!;
    const d = end === 'start' ? s - port : port - s;
    if (d < -1e-6) continue;
    const near = nearestMain(samples, curve.points[k]!, width);
    const roadZ = Math.max(segmentElevationAt(view, seg, s, curve.length), portZ);
    const offset = near === null ? null : near.z - roadZ;
    if (stateOf(offset) !== 'covered') {
      // 暗埋段边界落在两个采样点之间：按高差线性插值出边界位置，不按采样点取整（掉头段长度会差一两米）
      if (prev && offset !== null && offset > -COVER_MIN_DEPTH) {
        const t = (-COVER_MIN_DEPTH - prev.offset) / (offset - prev.offset);
        return prev.d + t * (d - prev.d);
      }
      return reach;
    }
    reach = d;
    prev = { d, offset: offset! };
  }
  return reach;
}

/** 采样点的状态：主幅在地面或敞开段（含接近地面、出了可盖范围的深段）= 不画，暗埋段 = 记下盖板顶上的范围，其余（上跨、不在主幅下面）= 照常。 */
type StripState = 'hidden' | 'covered' | 'green';

function stateOf(offset: number | null, inCover = true): StripState {
  if (offset === null) return 'green';
  if (Math.abs(offset) < LAYER_DZ) return 'hidden';
  return offset <= -COVER_MIN_DEPTH ? (inCover ? 'covered' : 'hidden') : 'green';
}

/** 四边形 i 的状态取两端高差的中点：洞口、接地点落在四边形中间时按实际分界归到一侧，不在采样点上提前切换。 */
function quadStates(samples: readonly (MainSample | null)[]): StripState[] {
  const out: StripState[] = [];
  for (let i = 0; i + 1 < samples.length; i++) {
    const a = samples[i]!;
    const b = samples[i + 1]!;
    // 可盖范围只有两端都在里面才算：界外哪怕一格也按敞开槽画，不画盖板顶上的分隔带
    if (a === null || b === null) {
      const one = a ?? b;
      out.push(stateOf(one === null ? null : one.z, one?.inCover ?? true));
    } else {
      out.push(stateOf((a.z + b.z) / 2, a.inCover && b.inCover));
    }
  }
  return out;
}

/** 把四边形的状态合并成条带上的连续范围（范围覆盖的四边形序号是 from 到 to − 1）。 */
function spansOf(strip: number, states: readonly StripState[], kind: 'hidden' | 'covered'): StripSpan[] {
  const out: StripSpan[] = [];
  let from = -1;
  for (let i = 0; i < states.length; i++) {
    const hit = states[i] === kind;
    if (hit && from < 0) from = i;
    if (!hit && from >= 0) {
      out.push({ strip, from, to: i });
      from = -1;
    }
  }
  if (from >= 0) out.push({ strip, from, to: states.length });
  return out;
}

/**
 * 不画的范围里主幅两侧的绿化窄条：槽墙外缘（主幅在地下、地面被挖开处）或主幅外缘（主幅已到地面）
 * 到条带边缘之间的地面。主幅高差为 null（已经离得远）的采样点没有窄条，范围在两端各收一格。
 * 主幅在槽内、槽墙外缘到辅路车道边不足 1.5 m 的一侧铺路面（pavedLeft、pavedRight），不铺绿化（#306）。
 */
function marginStripsOf(
  strip: number,
  surface: SurfaceStrip,
  spans: readonly StripSpan[],
  samples: readonly (MainSample | null)[],
  half: number,
  trench: { readonly trenchLeft: number; readonly trenchRight: number } | null,
  center: readonly { x: number; y: number }[],
): StripMargin[] {
  const out: StripMargin[] = [];
  // 槽墙外缘：挖开的地面从槽内缘再往外一个墙厚开始
  const wallLeft = trench ? trench.trenchLeft - TUNNEL_WALL_THICKNESS : null;
  const wallRight = trench ? trench.trenchRight + TUNNEL_WALL_THICKNESS : null;
  // 条带两缘在各采样点上的横向偏移；条带被裁过（点数与中心线不一致）时算不出宽度，不铺路面
  const edgeLeft = surface.left.length === center.length ? surface.left.map((p, i) => lateralOf(center, i, p)) : null;
  const edgeRight = surface.right.length === center.length ? surface.right.map((p, i) => lateralOf(center, i, p)) : null;
  for (const span of spans) {
    let from = span.from;
    let to = span.to;
    while (from <= to && samples[from] === null) from++;
    while (to >= from && samples[to] === null) to--;
    if (to - from < 1) continue;
    const left: number[] = [];
    const right: number[] = [];
    const pavedLeft: boolean[] = [];
    const pavedRight: boolean[] = [];
    for (let i = from; i <= to; i++) {
      const s = samples[i]!;
      // 主幅在地下时地面从槽墙外缘起，到地面后由主幅自己的绿化带接上
      const open = s.z < 0 && wallLeft !== null && wallRight !== null;
      left.push(open ? wallLeft : s.lateral - half);
      right.push(open ? wallRight : s.lateral + half);
      // 槽墙外缘到条带边缘不到 1.5 m 的一侧放不下立缘石和绿化，铺成路面（#306）
      pavedLeft.push(open && edgeLeft !== null && wallLeft! - edgeLeft[i]! < GREEN_BAND_MIN);
      pavedRight.push(open && edgeRight !== null && edgeRight[i]! - wallRight! < GREEN_BAND_MIN);
    }
    out.push({
      strip,
      from,
      to,
      left,
      right,
      ...(pavedLeft.includes(true) ? { pavedLeft } : {}),
      ...(pavedRight.includes(true) ? { pavedRight } : {}),
    });
  }
  return out;
}

/** 主辅路组合路段的分隔带处理；不是这种路段时返回空。slab 是这个下穿路口的可盖范围（network/coverRanges.ts），
 * 拿不到时为 null，按深度推出暗埋段。 */
export function mainCrossStripRanges(view: NetworkView, sid: SegmentId, geo: SegmentGeometry, slab: CoverSlab | null): MainCrossStripRanges {
  const empty: MainCrossStripRanges = { hiddenStrips: [], coveredStrips: [], marginStrips: [] };
  const seg = view.getSegment(sid)!;
  if (!isCombinedSectionId(seg.crossSectionId)) return empty;
  const mains = mainSegmentsOf(view, sid);
  if (mains.length === 0) return empty;
  const width = mainWidthOf(view, mains);
  const center = geo.centerline.points;
  const strips = geo.surfaces.map((s, k) => ({ s, k })).filter(({ s }) => s.element.kind === 'median' && s.element.style === 'green' && holdsMain(s, center));
  if (strips.length === 0) return empty;
  const samples = mainSamples(view, new Set(mains), geo, width, slab);
  const states = quadStates(samples);
  const trench = [seg.start, seg.end].map((n) => mainCrossTrench(view, n, sid)).find((t) => t !== null) ?? null;
  const hiddenStrips: StripSpan[] = [];
  const coveredStrips: StripSpan[] = [];
  const marginStrips: StripMargin[] = [];
  for (const { s, k } of strips) {
    const hidden = spansOf(k, states, 'hidden');
    hiddenStrips.push(...hidden);
    coveredStrips.push(...spansOf(k, states, 'covered'));
    marginStrips.push(...marginStripsOf(k, s, hidden, samples, width / 2, trench, center));
  }
  return { hiddenStrips, coveredStrips, marginStrips };
}

/** 主幅（从合幅点经 2 臂节点连成的一条）上的路段变了，两端合幅点上的辅路组合路段要重算分隔带处理。 */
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
