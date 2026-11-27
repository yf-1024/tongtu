import { describe, expect, it } from 'vitest';
import { RoadNetwork } from './RoadNetwork';
import { SCENARIOS, addRampAt, addRoad, pointOnRamp, v } from '../testing/scenarios';
import { type Changeset, emptyChangeset } from '../commands/Changeset';
import { addScaled, rightNormal } from '../math/vec';
import { findRampSite } from './rampSite';
import { planRamp } from './rampPlan';
import { OverlayView } from './view';
import { INTERCHANGE_GAP, INTERCHANGE_ROAD_GAP, findInterchanges, interchangeNear, interchangeWith } from './interchangeFootprint';
import { totalWidth } from './crossSections';
import type { SegmentId } from './types';

const RAMP = 'ramp-1-8m';

function scene(name: keyof typeof SCENARIOS): RoadNetwork {
  const net = new RoadNetwork();
  SCENARIOS[name](net);
  return net;
}

describe('立交分组与占地', () => {
  it('一条直匝道：占地是路面矩形，没接别的路是枢纽立交', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0), { cs: RAMP });
    const [ic, ...rest] = findInterchanges(net, net.segmentIds());
    expect(rest).toEqual([]);
    expect(ic!.area).toBeCloseTo(200 * totalWidth(net.getCrossSection(RAMP)!), 6);
    expect(ic!.kind).toBe('hub');
  });

  it('路面边缘相距不超过 INTERCHANGE_GAP 的两条匝道算一座，超过算两座', () => {
    const w = totalWidth(new RoadNetwork().getCrossSection(RAMP)!);
    const near = new RoadNetwork();
    addRoad(near, v(0, 0), v(200, 0), { cs: RAMP });
    addRoad(near, v(0, INTERCHANGE_GAP + w - 1), v(200, INTERCHANGE_GAP + w - 1), { cs: RAMP });
    expect(findInterchanges(near, near.segmentIds()).length).toBe(1);
    const far = new RoadNetwork();
    addRoad(far, v(0, 0), v(200, 0), { cs: RAMP });
    addRoad(far, v(0, INTERCHANGE_GAP + w + 1), v(200, INTERCHANGE_GAP + w + 1), { cs: RAMP });
    expect(findInterchanges(far, far.segmentIds()).length).toBe(2);
  });

  it('两条匝道经地面道路相距不超过 INTERCHANGE_ROAD_GAP 算一座，超过算两座', () => {
    const pair = (gap: number) => {
      const net = new RoadNetwork();
      addRoad(net, v(0, 0), v(200, 0), { cs: RAMP });
      addRoad(net, v(200, 0), v(200 + gap, 0), { cs: 'local-2' });
      addRoad(net, v(200 + gap, 0), v(400 + gap, 0), { cs: RAMP });
      return findInterchanges(net, net.segmentIds()).length;
    };
    expect(pair(INTERCHANGE_ROAD_GAP - 10)).toBe(1);
    expect(pair(INTERCHANGE_ROAD_GAP + 10)).toBe(2);
  });

  it('匝道接到次干路（平面交叉）是一般立交', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0), { cs: RAMP });
    addRoad(net, v(200, 0), v(400, 0), { cs: 'collector-4' });
    expect(findInterchanges(net, net.segmentIds())[0]!.kind).toBe('general');
  });

  // 样例立交都是枢纽立交（快速路与快速路），各自合成一座；占地都远超 12 hm²（数字见 M5-P190 交付说明）
  it.each(['cloverleafCD', 'turbine', 'directionalY'] as const)('%s 是一座枢纽立交，含全部匝道', (name) => {
    const net = scene(name);
    const list = findInterchanges(net, net.segmentIds());
    expect(list.length).toBe(1);
    expect(list[0]!.kind).toBe('hub');
    const ramps = net.segmentIds().filter((id) => net.getCrossSection(net.getSegment(id)!.crossSectionId)!.roadClass === 'ramp');
    expect(list[0]!.segments).toEqual([...ramps].sort((a, b) => a - b));
    expect(list[0]!.area).toBeGreaterThan(12e4);
  });

  // 两半各自接被交路，匝道之间相距几百米，经被交路连成一座
  it.each(['spui', 'parcloA'] as const)('%s 是一座一般立交，含全部匝道', (name) => {
    const net = scene(name);
    const list = findInterchanges(net, net.segmentIds());
    expect(list.length).toBe(1);
    expect(list[0]!.kind).toBe('general');
    const ramps = net.segmentIds().filter((id) => net.getCrossSection(net.getSegment(id)!.crossSectionId)!.roadClass === 'ramp');
    expect(list[0]!.segments).toEqual([...ramps].sort((a, b) => a - b));
  });

  it('示例城市：一座枢纽立交（快速路接高速公路）、四座一般立交（菱形、半菱形、部分苜蓿叶）', () => {
    const net = scene('demo');
    const kinds = findInterchanges(net, net.segmentIds()).map((ic) => ic.kind);
    expect(kinds.sort()).toEqual(['general', 'general', 'general', 'general', 'hub']);
  });

  // turbine 去掉一条外侧右转匝道（与其余匝道不共用节点，只靠距离合进来），parcloA 去掉一个象限的匝道（只经被交路合进来），再加回来
  it.each(['turbine', 'parcloA'] as const)('interchangeWith：%s 新匝道与附近的立交合成一座，与一次算全部相同', (name) => {
    const net = scene(name);
    const all = findInterchanges(net, net.segmentIds())[0]!;
    const isRamp = (id: SegmentId) => net.getCrossSection(net.getSegment(id)!.crossSectionId)!.roadClass === 'ramp';
    const ramp = new Set<SegmentId>([all.segments[all.segments.length - 1]!]);
    for (let grew = true; grew; ) {
      grew = false;
      for (const id of [...ramp]) {
        const seg = net.getSegment(id)!;
        for (const n of [seg.start, seg.end]) {
          for (const o of net.getNode(n)!.segments) {
            if (isRamp(o) && !ramp.has(o)) {
              ramp.add(o);
              grew = true;
            }
          }
        }
      }
    }
    expect(ramp.size).toBeLessThan(all.segments.length);
    const without = findInterchanges(net, net.segmentIds().filter((id) => !ramp.has(id)));
    expect(without.length).toBe(1);
    const added = (ids: SegmentId[]): Changeset => ({ ...emptyChangeset(), segments: { added: ids.map((id) => net.getSegment(id)!), removed: [], modified: [] } });
    const merged = interchangeWith(net, without, added([...ramp]))!;
    expect(merged.segments).toEqual(all.segments);
    expect(merged.area).toBeCloseTo(all.area, 6);
    expect(interchangeWith(net, without, emptyChangeset())).toBeNull();
  });

  it('interchangeWith：在父匝道上修出口（切开父匝道）时，预览与修好后的分组、面积相同', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-3000, 0), v(3600, 0), { cs: 'expressway-1way-3' });
    const parent = addRampAt(net, 'exit', v(-2600, 0), v(-900, -400), { control: v(-1800, 0) });
    const site = findRampSite(net, pointOnRamp(net, parent.rampSegmentIds, 350), 2)!;
    const far = addScaled(addScaled(site.position, site.tangent, 300), rightNormal(site.tangent), 250);
    const plan = planRamp(net, { kind: 'exit', segmentId: site.segmentId, s: site.s, far: { kind: 'point', position: far }, farElevation: 0, control: null, crossSectionId: 'ramp-1' });
    if (!plan.ok) throw new Error(plan.errors.join('；'));
    expect(plan.changeset.segments.removed.length + plan.changeset.segments.modified.length).toBeGreaterThan(0);
    const preview = interchangeWith(new OverlayView(net, plan.changeset), findInterchanges(net, net.segmentIds()), plan.changeset)!;
    net.applyChangeset(plan.changeset, 'forward');
    const [built, ...rest] = findInterchanges(net, net.segmentIds());
    expect(rest).toEqual([]);
    expect(preview.segments).toEqual(built!.segments);
    expect(preview.area).toBeCloseTo(built!.area, 3);
  });

  it('interchangeNear：占地内和 INTERCHANGE_GAP 以内找得到，更远找不到', () => {
    const net = scene('cloverleafCD');
    const list = findInterchanges(net, net.segmentIds());
    expect(interchangeNear(list, v(0, 0))).toBe(list[0]);
    const maxX = Math.max(...list[0]!.outline.map((p) => p.x));
    expect(interchangeNear(list, v(maxX + INTERCHANGE_GAP - 1, 0))).toBe(list[0]);
    expect(interchangeNear(list, v(maxX + INTERCHANGE_GAP + 1, 0))).toBeNull();
  });
});
