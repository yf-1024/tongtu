import { speedChangeLength } from '../network/rampConstants';
import { auxTaperAt, rampJunction } from '../network/rampRules';
import type { NodeId, SegmentId } from '../network/types';
import { speedOf } from '../network/segmentSpeed';
import type { NetworkView } from '../network/view';
import { nextAcrossNode } from './approachChain';
import type { SegmentEnd } from './types';

// 出入口的指路和警告标志的位置（docs/modules/junction-signs.md"出入口标志"）：
// - 出口预告：分流节点的主线上游，以减速车道渐变段起点为基准，2000、1000、500、0 m 各一块（GB 51038-2015 第 9.7.2 条）；
// - 注意合流：合流节点的匝道上，离合流节点 100 m（匝道限速 ≥ 60 km/h）或 50 m 处一块，匝道不够长时取中点（第 7.16.1 条）。
// 这里只算立在哪条路段的哪个弧长、朝哪个方向行驶；路边的立柱位置由渲染层按路段几何求。

/** 出口预告标志离减速车道渐变段起点的距离（米），GB 51038-2015 第 9.7.2 条。 */
export const EXIT_SIGN_DISTANCES = [2000, 1000, 500, 0] as const;
/** 注意合流标志离合流节点的前置距离（米）：匝道限速 ≥ 60 km/h 取 100，其余 50。 */
export function mergeSignDistance(speedKmh: number): number {
  return speedKmh >= 60 ? 100 : 50;
}

export type RampSignKind = 'exit' | 'merge';

export interface RampSign {
  readonly kind: RampSignKind;
  /** 出口预告：离减速车道渐变段起点的距离；注意合流：0。 */
  readonly distance: number;
  readonly segmentId: SegmentId;
  /** 在路段曲线上的弧长（从 start 节点算起）。 */
  readonly station: number;
  /** 车辆经过这里的行驶方向（沿路段方向为 forward）。 */
  readonly direction: 'forward' | 'backward';
  /** 左侧出入口：标志立在行驶方向左侧（中央分隔带一侧），牌面镜像。 */
  readonly left: boolean;
}

interface PathPart {
  readonly segmentId: SegmentId;
  /** 朝分流节点的一端。 */
  readonly toward: SegmentEnd;
  readonly length: number;
}

/**
 * 路网里所有出口预告、注意合流标志。出口预告沿主线往上游走过延续节点（正好连两条路段的节点），
 * 走到路口、断头、别的分合流节点就停，够不着的预告不立。
 */
export function rampSigns(view: NetworkView, nodeIds: readonly NodeId[]): RampSign[] {
  const out: RampSign[] = [];
  for (const nodeId of nodeIds) {
    const rj = rampJunction(view, nodeId);
    if (!rj) continue;
    const left = view.getSegment(rj.auxSide)?.auxLanes?.[0]?.left === true;
    if (rj.kind === 'diverge') out.push(...exitSigns(view, rj.upstream, left));
    else out.push(...mergeSign(view, nodeId, rj.ramp, left));
  }
  return out;
}

function exitSigns(view: NetworkView, upstream: SegmentId, left: boolean): RampSign[] {
  const parts: PathPart[] = [];
  let cur: SegmentId = upstream;
  let toward: SegmentEnd = 'end';
  const seen = new Set<SegmentId>();
  // 减速车道渐变段起点：从分流节点往上游，附加车道在哪条路段的起点处从 0 渐变出来
  let taperStart = 0;
  let found = false;
  for (;;) {
    const seg = view.getSegment(cur);
    const curve = view.getCurve(cur);
    if (!seg || !curve || seen.has(cur)) break;
    seen.add(cur);
    parts.push({ segmentId: cur, toward, length: curve.length });
    const aux = seg.auxLanes?.[0];
    if (!found && aux && auxTaperAt(aux, toward === 'end' ? 'start' : 'end') > 0) {
      taperStart = parts.reduce((s, p) => s + p.length, 0);
      found = true;
    }
    const next = nextAcrossNode(view, cur, toward === 'end' ? 'start' : 'end');
    if (!next) break;
    cur = next.segmentId;
    toward = next.end === 'end' ? 'end' : 'start';
  }
  // 减速车道由贯通的辅助车道延续过来（没有渐变段）时，按规范全长从分流节点往上游量
  if (!found) {
    const seg = view.getSegment(upstream);
    const speed = seg?.speedLimitKmh ?? view.getCrossSection(seg?.crossSectionId ?? '')?.speedLimitKmh ?? 80;
    const total = parts.reduce((sum, p) => sum + p.length, 0);
    taperStart = Math.min(total, speedChangeLength('decel', speed, (seg?.auxLanes?.length ?? 0) >= 2 ? 2 : 1).total);
  }
  const out: RampSign[] = [];
  for (const d of EXIT_SIGN_DISTANCES) {
    const at = pointOnPath(parts, taperStart + d);
    if (at) out.push({ kind: 'exit', distance: d, ...at, left });
  }
  return out;
}

/** 离分流节点 t 米（沿 parts 往上游）处的路段和弧长；超出 parts 时为 null。 */
function pointOnPath(parts: readonly PathPart[], t: number): Pick<RampSign, 'segmentId' | 'station' | 'direction'> | null {
  let before = 0;
  for (const p of parts) {
    if (t <= before + p.length + 1e-9) {
      const x = Math.max(0, t - before);
      // 朝节点的一端是 end：弧长从端口往回数；是 start：沿路段反方向行驶
      return p.toward === 'end'
        ? { segmentId: p.segmentId, station: p.length - x, direction: 'forward' }
        : { segmentId: p.segmentId, station: x, direction: 'backward' };
    }
    before += p.length;
  }
  return null;
}

function mergeSign(view: NetworkView, nodeId: NodeId, ramp: SegmentId, left: boolean): RampSign[] {
  const seg = view.getSegment(ramp);
  const curve = view.getCurve(ramp);
  if (!seg || !curve) return [];
  const speed = speedOf(view, seg);
  const d = Math.min(mergeSignDistance(speed), curve.length / 2);
  const end: SegmentEnd = seg.end === nodeId ? 'end' : 'start';
  return end === 'end'
    ? [{ kind: 'merge', distance: 0, segmentId: ramp, station: curve.length - d, direction: 'forward', left }]
    : [{ kind: 'merge', distance: 0, segmentId: ramp, station: d, direction: 'backward', left }];
}
