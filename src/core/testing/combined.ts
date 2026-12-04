import type { Vec2 } from '../math/types';
import { type CombinedPart, combinedSectionId, mainOnlyParts, partOffsets } from '../network/combinedSection';
import { straightBezier } from '../math/bezier';
import { type PlanResult, planAddRoad } from '../network/operations';
import { layoutParallel } from '../network/parallelRoad';
import type { PlanBase } from '../network/planBase';
import { RoadNetwork } from '../network/RoadNetwork';
import type { CrossSection, RoadNode, RoadSegment } from '../network/types';
import { tangentControlPoint } from '../network/view';

// 测试和场景用：一组平行路在合幅点（节点 2）接一条组合路段（合并路口决策记录"数据：组合横断面和合幅点"）；从 a 到 b 修一条直的主辅路。

export interface CombinedSplitNet {
  readonly net: RoadNetwork;
  /** 组合路段 id（1），合幅点节点 id（2）。 */
  readonly trunk: number;
  readonly node: number;
  /** 组里各条路的路段 id，与 parts 同序（组合路段上从左到右）。 */
  readonly partIds: number[];
}

export interface CombinedSplitOptions {
  /** 组合路段从合幅点驶离（节点 2 → 1，向南）；默认驶入（1 → 2，向北）。 */
  readonly trunkLeaves?: boolean;
  /** 各条路端点偏移在 partOffsets 结果上再加的量（米），按路段自己的偏移方向；用来造对不上的情形。 */
  readonly shiftError?: readonly number[];
  /** 各条路离开合幅点的方向偏转（度，逆时针）。 */
  readonly turnDeg?: readonly number[];
}

/**
 * 组合路段在节点 1 (0, 0) 与合幅点 (0, 200) 之间，组里各条路在合幅点的北侧，长 300 m 的直线，端点带偏移落在
 * 它在组合路段上的位置。parts 按组合路段上从左到右给出，reversed 是与组合路段方向相反的那条。
 */
export function combinedSplitNet(parts: readonly CombinedPart[], gaps: readonly number[], o: CombinedSplitOptions = {}): CombinedSplitNet {
  const net = new RoadNetwork();
  const lookup = (id: string) => net.getCrossSection(id);
  const csId = combinedSectionId(parts, gaps);
  const offsets = partOffsets(lookup, parts, gaps);
  const N: Vec2 = { x: 0, y: 200 };
  // 组合路段的方向和右侧
  const nodes: RoadNode[] = [
    { id: 1, position: { x: 0, y: 0 }, elevation: 0, segments: [1] },
    { id: 2, position: N, elevation: 0, segments: [1] },
  ];
  const segs: RoadSegment[] = [
    o.trunkLeaves
      ? { id: 1, start: 2, end: 1, c1: { x: 0, y: 133 }, c2: { x: 0, y: 67 }, crossSectionId: csId }
      : { id: 1, start: 1, end: 2, c1: { x: 0, y: 67 }, c2: { x: 0, y: 133 }, crossSectionId: csId },
  ];
  const partIds: number[] = [];
  parts.forEach((p, i) => {
    const id = 10 + i;
    const far = 10 + i;
    // 组合路段驶入时各条路的位置在组合路段右侧（东）为正；驶离时组合路段面向南，右侧是西
    const c = offsets[i]!;
    const r = ((o.turnDeg?.[i] ?? 0) * Math.PI) / 180;
    // 离开合幅点的方向：正北转 r
    const out: Vec2 = { x: -Math.sin(r), y: Math.cos(r) };
    // 与组合路段同向：组合路段驶入合幅点时这条从合幅点驶离；偏移按本路段切向的右侧，同向为 c、反向为 −c
    const leaves = !o.trunkLeaves !== p.reversed;
    const shift = (p.reversed ? -c : c) + (o.shiftError?.[i] ?? 0);
    // 路段 start → end 的切向；端点 = 节点 + 偏移 × 切向右法向
    const t: Vec2 = leaves ? out : { x: -out.x, y: -out.y };
    const p0: Vec2 = { x: N.x + shift * t.y, y: N.y - shift * t.x };
    const p3: Vec2 = { x: p0.x + 300 * out.x, y: p0.y + 300 * out.y };
    const mid: Vec2 = { x: p0.x + 200 * out.x, y: p0.y + 200 * out.y };
    nodes.push({ id: far, position: p3, elevation: 0, segments: [id] });
    nodes[1]!.segments.push(id);
    segs.push(
      leaves
        ? { id, start: 2, end: far, c1: tangentControlPoint(N, t, shift, 100, 'start'), c2: mid, crossSectionId: p.crossSectionId, startShift: shift }
        : { id, start: far, end: 2, c1: mid, c2: tangentControlPoint(N, t, shift, 100, 'end'), crossSectionId: p.crossSectionId, endShift: shift },
    );
    partIds.push(id);
  });
  net.applyChangeset({ nodes: { added: nodes, removed: [], modified: [] }, segments: { added: segs, removed: [], modified: [] } }, 'forward');
  return { net, trunk: 1, node: 2, partIds };
}

/** 主路 collector-4 加两侧单行辅路 local-oneway-2（西侧与组合路段反向），相邻红线间距都是 gap。 */
export function mainAndSideRoads(gap: number, o: CombinedSplitOptions = {}): CombinedSplitNet {
  return combinedSplitNet(
    [
      { crossSectionId: 'local-oneway-2', reversed: true },
      { crossSectionId: 'collector-4', reversed: false },
      { crossSectionId: 'local-oneway-2', reversed: false },
    ],
    [gap, gap],
    o,
  );
}

/** 按平行开关的布局把从左到右的几条路拼成组合横断面 id：带人行道的主路换成主路横断面，间距是相邻红线间距。 */
function layoutSectionId(lookup: (id: string) => CrossSection | undefined, ids: readonly string[], gap: number): string {
  const layout = layoutParallel(ids.map((id) => lookup(id)!), gap);
  const parts = mainOnlyParts(lookup, ids.map((id, i) => ({ crossSectionId: id, reversed: layout[i]!.reversed })));
  return combinedSectionId(parts, ids.slice(1).map(() => gap));
}

/**
 * 从 a 到 b 修一条直的主辅路（一条组合路段）：ids 从左到右，按平行开关的布局排、带人行道的主路换成主路横断面（layoutSectionId），
 * 相邻红线间距 gap。与修路面板选主辅路卡片画一笔相同；卡片之外的搭配（不同主路、间距）给场景和测试用。
 */
export function planMainSideRoad(network: RoadNetwork | PlanBase, a: Vec2, b: Vec2, ids: readonly string[], gap: number): PlanResult {
  const bez = straightBezier(a, b);
  return planAddRoad(network, {
    start: { kind: 'point', position: a },
    end: { kind: 'point', position: b },
    cubic: [bez.p1, bez.p2],
    crossSectionId: layoutSectionId((id) => network.getCrossSection(id), ids, gap),
    startElevation: 0,
    endElevation: 0,
    mergeSeams: false,
    lineWarnings: false,
  });
}
