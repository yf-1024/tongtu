import { describe, expect, it } from 'vitest';
import { isCombinedSectionId, parseCombinedSectionId } from '../../core/network/combinedSection';
import { laneInfos } from '../../core/network/crossSections';
import { partRange } from '../../core/network/mainSideRange';
import { planSetPartTraffic } from '../../core/network/partEdit';
import { MOTOR_TYPES, VEHICLE_TRUCK } from '../../core/vehicleTypes';
import { mainAndSideRoads } from '../../core/testing/combined';
import { compileNetwork } from './testing';

// 组合路段分幅限速：车道图里每条车道边按所在幅的限速（docs/modules/road-planning-combine.md"分幅限速"）。

describe('分幅限速、限行的车道图', () => {
  it('每条车道边取所在幅的限速；改一幅后只有这一幅的车道边变', () => {
    const { net, trunk } = mainAndSideRoads(3);
    const seg = net.getSegment(trunk)!;
    expect(isCombinedSectionId(seg.crossSectionId)).toBe(true);
    const parsed = parseCombinedSectionId(seg.crossSectionId)!;
    const counts = parsed.parts.map((p) => laneInfos(net.getCrossSection(p.crossSectionId)!).length);
    const r = planSetPartTraffic(net, partRange(net, trunk, 1), { speedLimitKmh: 25 });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    const { g } = compileNetwork(net);
    const preset = (i: number) => net.getCrossSection(parsed.parts[i]!.crossSectionId)!.speedLimitKmh / 3.6;
    // 车道号 → 幅序
    const partOf = counts.flatMap((n, i) => Array.from({ length: n }, () => i));
    let seen = 0;
    for (let e = 0; e < g.laneEdgeCount; e++) {
      if (g.edgeSegment[e] !== trunk) continue;
      const i = partOf[g.edgeLane[e]!]!;
      if (laneInfos(net.getCrossSection(parsed.parts[i]!.crossSectionId)!)[g.edgeLane[e]! - partOf.indexOf(i)]!.use === 'bike') continue;
      expect(g.edgeSpeed[e]).toBeCloseTo(i === 1 ? 25 / 3.6 : preset(i), 9);
      seen++;
    }
    expect(seen).toBeGreaterThan(0);
  });

  it('只禁主路这一幅的货车：主路车道边不许货车，辅路车道边照旧', () => {
    const { net, trunk } = mainAndSideRoads(3);
    const parsed = parseCombinedSectionId(net.getSegment(trunk)!.crossSectionId)!;
    const counts = parsed.parts.map((p) => laneInfos(net.getCrossSection(p.crossSectionId)!).length);
    const partOf = counts.flatMap((n, i) => Array.from({ length: n }, () => i));
    const truck = 1 << VEHICLE_TRUCK;
    const r = planSetPartTraffic(net, [{ segmentId: trunk, part: 1 }], { bannedVehicleTypes: truck });
    if (!r.ok) throw new Error(r.errors.join('；'));
    net.applyChangeset(r.changeset, 'forward');
    const { g } = compileNetwork(net);
    let seen = 0;
    for (let e = 0; e < g.laneEdgeCount; e++) {
      if (g.edgeSegment[e] !== trunk || (g.edgeVehicleTypes[e]! & MOTOR_TYPES) === 0) continue;
      expect((g.edgeVehicleTypes[e]! & truck) === 0).toBe(partOf[g.edgeLane[e]!] === 1);
      seen++;
    }
    expect(seen).toBeGreaterThan(0);
  });
});
