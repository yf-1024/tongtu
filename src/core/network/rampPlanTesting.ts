import type { Vec2 } from '../math/types';
import type { Changeset } from '../commands/Changeset';
import { buildNet } from './rampTesting';
import { type RampRequest } from './rampTypes';
import { findRampSite } from './rampSite';
import { planRamp } from './rampPlan';
import { planRemoveSegment } from './operations';
import type { NodeId, SegmentId } from './types';
import type { RoadNetwork } from './RoadNetwork';


// 匝道规划、检查、拆除测试共用的造路网和请求辅助（只给测试用）。

export const v = (x: number, y: number): Vec2 => ({ x, y });

/** 一条 1200 m 向东的单幅 3 车道快速路（路段 1，节点 1→2）；z 是终点高程（起点 0）。 */
export function mainNet(z = 0): RoadNetwork {
  return buildNet({ 1: v(0, 0), 2: v(1200, 0) }, [{ id: 1, from: 1, to: 2 }], z ? { 1: { elevation: z } } : {});
}

/** 与 mainNet 相同位置的单幅 3 车道高速公路：匝道按 JTG/T D21 对照（rampCode.ts）。 */
export function highwayNet(): RoadNetwork {
  return buildNet({ 1: v(0, 0), 2: v(1200, 0) }, [{ id: 1, from: 1, to: 2, cs: 'highway-1way-3' }]);
}

/** 向东的直线主线，长 length，限速 speed km/h（路段单独设的限速）。 */
export function longNet(length: number, speed?: number): RoadNetwork {
  return buildNet({ 1: v(0, 0), 2: v(length, 0) }, [{ id: 1, from: 1, to: 2, ...(speed ? { extra: { speedLimitKmh: speed } } : {}) }]);
}

/** 主线上 x 处（向东的直线主线，路段可能已被切开）。 */
export function siteAt(net: RoadNetwork, x: number): { segmentId: number; s: number } {
  const site = findRampSite(net, v(x, -1), 2)!;
  return { segmentId: site.segmentId, s: site.s };
}

export function exitReq(net: RoadNetwork, x: number, far: Vec2 = v(x + 200, -120), extra: Partial<RampRequest> = {}): RampRequest {
  return { kind: 'exit', ...siteAt(net, x), far: { kind: 'point', position: far }, farElevation: 0, crossSectionId: 'ramp-1', ...extra };
}

export function entryReq(net: RoadNetwork, x: number, far: Vec2 = v(x - 200, -120), extra: Partial<RampRequest> = {}): RampRequest {
  return { kind: 'entry', ...siteAt(net, x), far: { kind: 'point', position: far }, farElevation: 0, crossSectionId: 'ramp-1', ...extra };
}

export type Ok = Extract<ReturnType<typeof planRamp>, { ok: true }>;

export function apply(net: RoadNetwork, r: ReturnType<typeof planRamp>): Ok {
  if (!r.ok) throw new Error(r.errors.join('；'));
  net.applyChangeset(r.changeset, 'forward');
  return r;
}

export function applyCs(net: RoadNetwork, r: { ok: boolean; changeset?: Changeset; errors?: string[] }): void {
  if (!r.ok) throw new Error(r.errors!.join('；'));
  net.applyChangeset(r.changeset!, 'forward');
}

export function errorOf(r: ReturnType<typeof planRamp>): string {
  return r.ok ? '' : r.errors.join('；');
}

/** 路网里的全部路段（与路段、节点 id 无关）：按端点排列，坐标和附加车道等数值取到 1e-6。 */
export function shape(net: RoadNetwork): string {
  const r = (x: number) => Math.round(x * 1e6) / 1e6;
  const p = (q: Vec2) => `${r(q.x)},${r(q.y)}`;
  const segs = net.segmentIds().map((id) => {
    const s = net.getSegment(id)!;
    const a = net.getNode(s.start)!;
    const b = net.getNode(s.end)!;
    const { id: _id, start: _s, end: _e, c1, c2, ...rest } = s;
    void _id;
    void _s;
    void _e;
    return `${p(a.position)}@${a.elevation}>${p(b.position)}@${b.elevation} ${p(c1)} ${p(c2)} ${JSON.stringify(rest, (_k, x: unknown) => (typeof x === 'number' ? r(x) : x))}`;
  });
  return segs.sort().join('\n');
}

export const segAt = (net: RoadNetwork, x0: number, x1: number) =>
  net.segmentIds().find((id) => {
    const s = net.getSegment(id)!;
    return Math.abs(net.getNode(s.start)!.position.x - x0) < 1e-6 && Math.abs(net.getNode(s.end)!.position.x - x1) < 1e-6;
  });



/** 匝道接分合流节点的那一段（主线与匝道限速差超过 30 km/h 时匝道切成几段逐级限速段，M5-P160）。 */
export function nearRampSegment(net: RoadNetwork, r: { nodeId: NodeId; rampSegmentIds: readonly SegmentId[] }): SegmentId {
  return r.rampSegmentIds.find((id) => {
    const s = net.getSegment(id)!;
    return s.start === r.nodeId || s.end === r.nodeId;
  })!;
}

/** 拆掉整条匝道：先拆接分合流节点的一段，再拆其余各段。返回各步的变更集，撤销时用 undoAll 倒序撤。 */
export function removeRamp(net: RoadNetwork, r: { nodeId: NodeId; rampSegmentIds: readonly SegmentId[] }): Changeset[] {
  const near = nearRampSegment(net, r);
  const out: Changeset[] = [];
  for (const id of [near, ...r.rampSegmentIds.filter((x) => x !== near)]) {
    const rm = planRemoveSegment(net, id);
    if (!rm.ok) throw new Error(rm.errors.join('；'));
    net.applyChangeset(rm.changeset, 'forward');
    out.push(rm.changeset);
  }
  return out;
}

export function undoAll(net: RoadNetwork, changesets: readonly Changeset[]): void {
  for (const c of [...changesets].reverse()) net.applyChangeset(c, 'backward');
}
