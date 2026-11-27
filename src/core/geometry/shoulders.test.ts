import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../network/RoadNetwork';
import { RAMP_SCENARIOS, buildScenario } from '../testing/scenarios';
import { scenariosInTier } from '../testing/tier';
import { shoulderProblems } from '../testing/shoulders';
import { buildCloverleafCD, buildDirectionalY, buildTurbine } from '../testing/interchanges';
import { GeometryCache } from './GeometryCache';

// 出入口路肩（M5-P172，docs/modules/ramp-geometry.md"路肩加宽"）：护栏外缘在节点处连续、沿路变化率不超过 JTG/T D21 表 10.9.1-2，
// 分流鼻端两侧路肩满足表 10.9.1-1。

describe.each([
  ['cloverleafCD', buildCloverleafCD],
  ['turbine', buildTurbine],
  ['directionalY', buildDirectionalY],
] as const)('样例立交 %s 的出入口路肩', (_name, build) => {
  it('外缘连续、过渡不陡于规范渐变率、鼻端偏置满足', () => {
    const net = new RoadNetwork();
    build(net);
    expect(shoulderProblems(net, new GeometryCache(net))).toEqual([]);
  });
});

describe('匝道场景的出入口路肩', () => {
  const names = scenariosInTier([...RAMP_SCENARIOS].filter((n) => n !== 'cloverleafCD' && n !== 'turbine' && n !== 'directionalY'));
  it.each(names)('%s', (name) => {
    const net = buildScenario(name);
    expect(shoulderProblems(net, new GeometryCache(net))).toEqual([]);
  });
});
