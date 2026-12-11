import { bezierPoint } from '../core/math/bezier';
import type { Vec2 } from '../core/math/types';
import type { NodeId, RoadClass, SegmentId } from '../core/network/types';
import { segmentBezier } from '../core/network/view';
import { nodeLabel, segmentLabel } from './labels';
import type { QueryDef, ApiWorld } from './types';

export type Near = readonly [x: number, y: number, radius: number];

export interface FoundNode {
  readonly id: NodeId;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  /** 节点高程（米，绝对高度）。 */
  readonly z: number;
  /** 相连路段数。 */
  readonly degree: number;
  readonly segments: readonly SegmentId[];
  /** 生效的路口控制方式；不是平面路口时为 null。 */
  readonly control: 'signal' | 'unsignalized' | null;
  /** 给了 near 时：到 near 圆心的距离（米）。 */
  readonly distance?: number;
}

export interface FoundSegment {
  readonly id: SegmentId;
  readonly label: string;
  readonly start: Vec2;
  readonly mid: Vec2;
  readonly end: Vec2;
  readonly startNode: NodeId;
  readonly endNode: NodeId;
  readonly crossSection: string;
  readonly roadClass: RoadClass | undefined;
  /** 两端节点上相连的其他路段数（不重复计）。 */
  readonly neighbors: number;
  /** 给了 near 时：中心线到 near 圆心的最短距离（米）。 */
  readonly distance?: number;
}

export interface NodeQuery {
  /** 相连路段数，等于这个值才返回。 */
  readonly degree?: number;
  /** [x, y, 半径]：只返回半径内的，按距离从近到远排序。 */
  readonly near?: Near;
  /** 生效的路口控制方式，等于这个值才返回（不是平面路口的节点不返回）。 */
  readonly control?: 'signal' | 'unsignalized';
}

export interface SegmentQuery {
  /** 横断面 id，等于这个值才返回。 */
  readonly crossSection?: string;
  readonly roadClass?: RoadClass;
  /** [x, y, 半径]：中心线到圆心的最短距离在半径内才返回，按距离从近到远排序。 */
  readonly near?: Near;
}

function distanceToPolyline(points: readonly Vec2[], x: number, y: number): number {
  let best = Infinity;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / len2));
    best = Math.min(best, Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy)));
  }
  return best;
}

function sortByDistance<T extends { readonly distance?: number }>(items: T[], near: Near | undefined): T[] {
  if (!near) return items;
  return items.filter((i) => i.distance! <= near[2]).sort((a, b) => a.distance! - b.distance!);
}

export function findNodes({ network, geometry }: ApiWorld, q: NodeQuery = {}): FoundNode[] {
  const out: FoundNode[] = [];
  for (const id of network.nodeIds()) {
    const n = network.getNode(id)!;
    if (q.degree !== undefined && n.segments.length !== q.degree) continue;
    const control = geometry.getJunction(id)?.control?.kind ?? null;
    if (q.control !== undefined && control !== q.control) continue;
    out.push({
      id,
      label: nodeLabel(network, id),
      x: n.position.x,
      y: n.position.y,
      z: n.elevation,
      degree: n.segments.length,
      segments: [...n.segments],
      control,
      ...(q.near ? { distance: Math.hypot(n.position.x - q.near[0], n.position.y - q.near[1]) } : {}),
    });
  }
  return sortByDistance(out, q.near);
}

export function findSegments({ network }: ApiWorld, q: SegmentQuery = {}): FoundSegment[] {
  const out: FoundSegment[] = [];
  for (const id of network.segmentIds()) {
    const s = network.getSegment(id)!;
    const roadClass = network.getCrossSection(s.crossSectionId)?.roadClass;
    if (q.crossSection !== undefined && s.crossSectionId !== q.crossSection) continue;
    if (q.roadClass !== undefined && roadClass !== q.roadClass) continue;
    const bezier = segmentBezier(network, s);
    const others = new Set([...network.getNode(s.start)!.segments, ...network.getNode(s.end)!.segments]);
    others.delete(id);
    out.push({
      id,
      label: segmentLabel(network, id),
      start: bezier.p0,
      mid: bezierPoint(bezier, 0.5),
      end: bezier.p3,
      startNode: s.start,
      endNode: s.end,
      crossSection: s.crossSectionId,
      roadClass,
      neighbors: others.size,
      ...(q.near ? { distance: distanceToPolyline(network.getCurve(id)!.points, q.near[0], q.near[1]) } : {}),
    });
  }
  return sortByDistance(out, q.near);
}

interface FindArgs {
  kind: 'node' | 'segment';
  near?: { x: number; y: number; radius: number };
  degree?: number;
  control?: 'signal' | 'unsignalized';
  roadClass?: RoadClass;
  crossSection?: string;
  limit: number;
}

export const findQuery: QueryDef<FindArgs, { total: number; items: (FoundNode | FoundSegment)[] }> = {
  name: 'find',
  title: '按坐标、度数、道路等级、管制方式找节点或路段',
  params: {
    type: 'object',
    description: '筛选条件，不给的条件不筛',
    fields: {
      kind: { type: 'enum', values: ['node', 'segment'], description: '找节点还是路段' },
      near: {
        type: 'object',
        optional: true,
        description: '圆形范围：节点看位置，路段看中心线到圆心的最短距离；结果按距离从近到远',
        fields: {
          x: { type: 'number', description: '圆心 x（米，向东）' },
          y: { type: 'number', description: '圆心 y（米，向北）' },
          radius: { type: 'number', min: 0, description: '半径（米）' },
        },
      },
      degree: { type: 'integer', min: 0, optional: true, description: '只找节点：相连路段数等于这个值' },
      control: { type: 'enum', values: ['signal', 'unsignalized'], optional: true, description: '只找节点：生效的路口控制方式（信号 / 无信号）；不是平面路口的节点不返回' },
      roadClass: {
        type: 'enum',
        values: ['local', 'collector', 'arterial', 'expressway', 'highway', 'ramp'],
        optional: true,
        description: '只找路段：道路等级',
      },
      crossSection: { type: 'string', optional: true, description: '只找路段：横断面 id' },
      limit: { type: 'integer', min: 1, max: 1000, default: 100, description: '最多返回几项' },
    },
  },
  returns:
    '{ total: 符合条件的总数, items: 前 limit 项 }。节点项：id、label、x、y、z（高程，米）、degree、segments（相连路段 id）、control（signal / unsignalized / null）；' +
    '路段项：id、label、start、mid、end（坐标，米）、startNode、endNode、crossSection、roadClass、neighbors（两端相连的其他路段数）；给了 near 时另有 distance（米）。',
  run(world, a) {
    const near = a.near ? ([a.near.x, a.near.y, a.near.radius] as const) : undefined;
    const all: (FoundNode | FoundSegment)[] =
      a.kind === 'node'
        ? findNodes(world, { degree: a.degree, control: a.control, near })
        : findSegments(world, { roadClass: a.roadClass, crossSection: a.crossSection, near });
    return { total: all.length, items: all.slice(0, a.limit) };
  },
};
