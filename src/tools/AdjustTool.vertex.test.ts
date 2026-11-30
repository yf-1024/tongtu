import { Group } from 'three';
import { describe, expect, it } from 'vitest';
import type { Changeset } from '../core/commands/Changeset';
import { bezierTangent } from '../core/math/bezier';
import { vertexArc } from '../core/math/tangentPath';
import type { Vec2 } from '../core/math/types';
import { distance, signedAngle } from '../core/math/vec';
import { RoadNetwork } from '../core/network/RoadNetwork';
import { chainBeziers, findRoadChain } from '../core/network/roadChain';
import { planAlongRoad } from '../core/snapping/alongRoad';
import { addRoad, v } from '../core/testing/scenarios';
import { AdjustTool } from './AdjustTool';
import type { EditorContext } from './EditorContext';
import type { ToolPointerEvent } from './Tool';

// 调整工具的交点手柄：选中直线—单圆弧—直线的路，拖切线交点改半径和切点。

/** (0,0) → 交点 (200,0) → (200,100) 的交点法圆弧；crossRoad 为真时起点接一条垂直的路，起点切向被锁。 */
function setup(crossRoad: boolean) {
  const net = new RoadNetwork();
  if (crossRoad) addRoad(net, v(0, -100), v(0, 0), { cs: 'local-2' });
  const arc = vertexArc({ start: v(0, 0), vertex: v(200, 0), end: v(200, 100), minRadius: 20, minPieceLength: 8 })!;
  const r = planAlongRoad(net, { start: crossRoad ? { kind: 'node', nodeId: net.nodeIds().find((id) => net.getNode(id)!.position.y === 0)! } : { kind: 'point', position: v(0, 0) }, end: { kind: 'point', position: v(200, 100) }, path: arc.pieces, crossSectionId: 'local-2', startElevation: 0, endElevation: 0 });
  if (!r.ok) throw new Error(r.errors.join());
  net.applyChangeset(r.changeset, 'forward');
  let revision = 0;
  const executed: Changeset[] = [];
  const errors: string[] = [];
  const editor = {
    network: net,
    geometry: { getSegment: () => ({ centerline: { points: [{ x: 100, y: 0, z: 0 }], lengths: [0] } }) },
    get revision() {
      return revision;
    },
    execute(_label: string, cs: Changeset) {
      net.applyChangeset(cs, 'forward');
      executed.push(cs);
      revision++;
    },
    notify(text: string, tone?: string) {
      if (tone === 'error') errors.push(text);
    },
    showProfile() {},
    showLabel() {},
    hideLabel() {},
    setHint() {},
    reveal() {},
  } as unknown as EditorContext;
  const tool = new AdjustTool(editor, () => {});
  tool.activate({ overlay: new Group(), pickGround: (x, y) => ({ x, y }), pickAboveGround: (x, y) => ({ x, y }) });
  tool.select(r.newSegmentIds[0]!);
  tool.update();
  const ev = (p: Vec2) => ({ button: 0, screenX: p.x, screenY: p.y }) as ToolPointerEvent;
  const drag = (from: Vec2, to: Vec2) => {
    tool.onPointerDown(ev(from));
    tool.onPointerMove(ev(to));
    tool.update();
    tool.onPointerUp(ev(to));
  };
  /** 修出的路链（从 (0,0) 一端起）。 */
  const pieces = () => {
    const seed = net.segmentIds().find((id) => net.getNode(net.getSegment(id)!.end)!.position.y === 100 || net.getNode(net.getSegment(id)!.start)!.position.y === 100)!;
    const chain = findRoadChain(net, seed)!;
    return chainBeziers(net, chain);
  };
  return { net, executed, errors, drag, pieces };
}

describe('调整工具：交点手柄（M5.7-P14d）', () => {
  it('两端都自由：拖交点到 (150, 0) 提交一次，终点切向变成"交点 → 终点"', () => {
    const t = setup(false);
    t.drag(v(200, 0), v(150, 0));
    expect(t.errors).toEqual([]);
    expect(t.executed).toHaveLength(1);
    const ps = t.pieces();
    expect(Math.abs(signedAngle(bezierTangent(ps[ps.length - 1]!, 1), v(50, 100)))).toBeLessThan(1e-6);
    expect(distance(ps[ps.length - 1]!.p3, v(200, 100))).toBeLessThan(1e-6);
  });

  it('起点连着别的路：交点被限制在起点切线射线上，起点切向不变', () => {
    const t = setup(true);
    // 光标拖到射线外 (150, 60)，交点落在射线上 (150, 0)
    t.drag(v(200, 0), v(150, 60));
    expect(t.errors).toEqual([]);
    expect(t.executed).toHaveLength(1);
    const ps = t.pieces();
    const first = ps.find((bz) => distance(bz.p0, v(0, 0)) < 1e-6)!;
    expect(Math.abs(signedAngle(bezierTangent(first, 0), v(1, 0)))).toBeLessThan(1e-6);
    const last = ps.find((bz) => distance(bz.p3, v(200, 100)) < 1e-6)!;
    expect(Math.abs(signedAngle(bezierTangent(last, 1), v(50, 100)))).toBeLessThan(1e-6);
  });

  it('半径太小时松手报错、不提交', () => {
    const t = setup(false);
    t.drag(v(200, 0), v(0.5, 0));
    expect(t.executed).toHaveLength(0);
    expect(t.errors).toHaveLength(1);
  });
});
