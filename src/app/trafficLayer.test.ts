import { describe, expect, it } from 'vitest';
import { gridWithGateways } from '../sim/engine/testing';
import { EDGE_LANE } from '../sim/graph/types';
import { CONGESTION_BANDS, FLOW_BANDS, congestionColor, flowColor, layerColors, layerLanes } from './trafficLayer';

// 分析图层的数据到颜色（docs/modules/vehicles.md"分析图层"）：分档边界决定玩家看到的颜色，Worker 消息长度不符要能发现。

const [free, slow, jam, severe] = CONGESTION_BANDS.map((b) => b.color);
const GRAY = 0x9a9a9a;

describe('trafficLayer', () => {
  it('拥堵按车速比分档，边界值归上一档；没有观测（NaN）为灰', () => {
    expect([1.1, 0.5, 0.49, 0.35, 0.34, 0.25, 0.24, 0].map(congestionColor)).toEqual([free, free, slow, slow, jam, jam, severe, severe]);
    expect(congestionColor(NaN)).toBe(GRAY);
  });

  it('流量按辆/小时分档，不足 1 辆为灰', () => {
    const c = FLOW_BANDS.map((b) => b.color);
    expect([0, 0.9, 1, 199, 200, 500, 900, 1400, 3000].map(flowColor)).toEqual([GRAY, GRAY, c[4], c[4], c[3], c[2], c[1], c[0], c[0]]);
  });

  it('只画机动车道边；Worker 回来的数组长度与机动车边数不符时返回 null', () => {
    const g = gridWithGateways(3, 150, 100).g;
    const lanes = layerLanes(g);
    expect(lanes.edges.length).toBeGreaterThan(0);
    expect(Array.from(lanes.edges).every((e) => g.edgeKind[e] === EDGE_LANE && e < g.bikeEdgeStart)).toBe(true);
    const n = g.bikeEdgeStart;
    const ok = { speedRatio: new Float32Array(n).fill(0.3), flow: new Float32Array(n) };
    expect(Array.from(layerColors('congestion', lanes, ok)!)).toEqual(new Array(lanes.edges.length).fill(jam));
    expect(layerColors('flow', lanes, { speedRatio: new Float32Array(n - 1), flow: new Float32Array(n - 1) })).toBeNull();
  });
});
