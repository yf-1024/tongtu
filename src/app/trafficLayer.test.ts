import { describe, expect, it } from 'vitest';
import { planApproachWidening } from '../core/network/laneOperations';
import { RoadNetwork } from '../core/network/RoadNetwork';
import { addRoad, v } from '../core/testing/scenarios';
import { gridWithGateways } from '../sim/engine/testing';
import { compileNetwork } from '../sim/graph/testing';
import { EDGE_LANE } from '../sim/graph/types';
import { CONGESTION_BANDS, FLOW_BANDS, congestionColor, flowColor, laneCurves, layerColors, layerLanes } from './trafficLayer';

// 分析图层的数据到颜色（docs/modules/vehicles.md"分析图层"）：分档边界决定玩家看到的颜色，Worker 消息长度不符要能发现。

const [free, basic, light, medium, severe] = CONGESTION_BANDS.map((b) => b.color);

describe('trafficLayer', () => {
  it('拥堵按车速比分五档，分界值归下一档（下限不含、上限含）；没有观测（NaN）按畅通画', () => {
    expect([0.71, 0.7, 0.51, 0.5, 0.41, 0.4, 0.31, 0.3, 0].map(congestionColor)).toEqual([
      free, basic, basic, light, light, medium, medium, severe, severe,
    ]);
    expect(congestionColor(NaN)).toBe(free);
  });

  it('流量按辆/小时分档，没有车（0）归最低一档', () => {
    const c = FLOW_BANDS.map((b) => b.color);
    expect([0, 0.9, 1, 199, 200, 500, 900, 1400, 3000].map(flowColor)).toEqual([c[4], c[4], c[4], c[4], c[3], c[2], c[1], c[0], c[0]]);
  });

  it('只画机动车道边；Worker 回来的数组长度与机动车边数不符时返回 null', () => {
    const { g, cache } = gridWithGateways(3, 150, 100);
    const lanes = layerLanes(g, cache);
    expect(lanes.edges.length).toBeGreaterThan(0);
    expect(Array.from(lanes.edges).every((e) => g.edgeKind[e] === EDGE_LANE && e < g.bikeEdgeStart)).toBe(true);
    const n = g.bikeEdgeStart;
    const ok = { speedRatio: new Float32Array(n).fill(0.25), flow: new Float32Array(n) };
    expect(Array.from(layerColors('congestion', lanes, ok)!)).toEqual(new Array(lanes.edges.length).fill(severe));
    expect(layerColors('flow', lanes, { speedRatio: new Float32Array(n - 1), flow: new Float32Array(n - 1) })).toBeNull();
  });

  it('进口道展宽插进来的车道在横断面里宽度为 0，图层仍按 2 m 画，不会消失', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-400, 0), v(400, 0), { cs: 'collector-4' });
    addRoad(net, v(-200, -150), v(-200, 150), { cs: 'collector-4' });
    addRoad(net, v(200, -150), v(200, 150), { cs: 'collector-4' });
    const near = (id: number, x: number) => Math.hypot(net.getNode(id)!.position.x - x, net.getNode(id)!.position.y) < 1;
    const sid = net.segmentIds().find((s) => {
      const seg = net.getSegment(s)!;
      return (near(seg.start, -200) && near(seg.end, 200)) || (near(seg.start, 200) && near(seg.end, -200));
    })!;
    const plan = planApproachWidening(net, sid, 'end', { turn: 'left', length: 50, taper: 25 });
    if (!plan.ok) throw new Error(plan.errors.join('；'));
    net.applyChangeset(plan.changeset, 'forward');
    const { g, cache } = compileNetwork(net);
    const lanes = layerLanes(g, cache);
    const zeroWidth = lanes.edges.filter((e) => cache.getSegment(g.edgeSegment[e]!)!.lanes.find((l) => l.laneIndex === g.edgeLane[e]!)!.width === 0);
    expect(zeroWidth.length).toBeGreaterThan(0);
    for (let i = 0; i < lanes.edges.length; i++) expect(lanes.width[i]).toBeGreaterThan(0);
  });

  it('按道路画满车道宽，同组车道的色带拼成整条；按车道画车道宽的 60%', () => {
    const { g, cache } = gridWithGateways(3, 150, 100);
    const lanes = layerLanes(g, cache);
    // 找一个有两条以上车道的有向路段
    const counts = new Map<number, number[]>();
    lanes.group.forEach((k, i) => counts.set(k, [...(counts.get(k) ?? []), i]));
    const members = [...counts.values()].find((m) => m.length >= 2)!;
    const road = laneCurves(lanes, 'road');
    const lane = laneCurves(lanes, 'lane');
    for (const i of members) {
      expect(road[i]!.width).toBe(lanes.width[i]);
      expect(lane[i]!.width).toBeCloseTo(lanes.width[i]! * 0.6, 6);
    }
    // 车道的几何宽与实际车道宽一致
    const e = lanes.edges[members[0]!]!;
    const laneGeometry = cache.getSegment(g.edgeSegment[e]!)!.lanes.find((l) => l.laneIndex === g.edgeLane[e]!)!;
    expect(lanes.width[members[0]!]).toBe(laneGeometry.width);
  });

  it('按道路着色：同一有向路段的车道共用一种颜色，车速比取最低，流量按长度加权；按车道时各自着色', () => {
    const { g, cache } = gridWithGateways(3, 150, 100);
    const lanes = layerLanes(g, cache);
    // 找一个有两条以上车道的有向路段
    const counts = new Map<number, number[]>();
    lanes.group.forEach((k, i) => counts.set(k, [...(counts.get(k) ?? []), i]));
    const members = [...counts.values()].find((m) => m.length >= 2)!;
    const speedRatio = new Float32Array(g.bikeEdgeStart).fill(NaN);
    const flow = new Float32Array(g.bikeEdgeStart);
    const [a, b] = members.map((i) => lanes.edges[i]!);
    // a 车道很慢，b 车道畅通且车更多：路段取最差的 a（流量加权会让 b 盖住 a）
    speedRatio[a!] = 0.1;
    flow[a!] = 10;
    speedRatio[b!] = 1;
    flow[b!] = 900;
    const road = layerColors('congestion', lanes, { speedRatio, flow }, 'road')!;
    expect(new Set(members.map((i) => road[i])).size).toBe(1);
    expect(road[members[0]!]).toBe(severe);
    const lane = layerColors('congestion', lanes, { speedRatio, flow }, 'lane')!;
    expect(lane[members[0]!]).toBe(severe);
    expect(lane[members[1]!]).toBe(free);
    // 路段上其余车道没有观测：只有 a、b 参与；其他路段全部为畅通
    const flowColors = layerColors('flow', lanes, { speedRatio, flow }, 'road')!;
    expect(new Set(members.map((i) => flowColors[i])).size).toBe(1);
    const none = layerColors('congestion', lanes, { speedRatio: new Float32Array(g.bikeEdgeStart).fill(NaN), flow: new Float32Array(g.bikeEdgeStart) }, 'road')!;
    expect(new Set(none)).toEqual(new Set([free]));
  });
});
