import { describe, expect, it } from 'vitest';
import { UndoStack } from '../commands/UndoStack';
import { GeometryCache } from '../geometry/GeometryCache';
import { buildJunctionGeometry } from '../geometry/junction';
import { addRoad, v } from '../testing/scenarios';
import { planSetSegmentTraffic } from './laneOperations';
import { RoadNetwork } from './RoadNetwork';
import { speedOf } from './segmentSpeed';
import { type RulesEditResult, planSetAutoSignalClass, planSetClassSpeedLimit } from './trafficRules';

function ok(r: RulesEditResult): Extract<RulesEditResult, { ok: true }> {
  if (!r.ok) throw new Error(r.errors.join('；'));
  return r;
}

describe('各等级默认限速', () => {
  it('只改这个等级里没单独设过限速的路段；撤销恢复横断面预设，存档往返保留', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(400, 0), { cs: 'local-2' });
    addRoad(net, v(0, 300), v(400, 300), { cs: 'local-2' });
    const [plain, own] = net.segmentIds();
    const ownSpeed = ok(planSetSegmentTraffic(net, own!, { speedLimitKmh: 20 }));
    net.applyChangeset(ownSpeed.changeset, 'forward');
    expect(speedOf(net, net.getSegment(plain!)!)).toBe(30);
    expect(speedOf(net, net.getSegment(own!)!)).toBe(20);

    const stack = new UndoStack(net);
    stack.execute('改支路默认限速', ok(planSetClassSpeedLimit(net, 'local', 40)).changeset);
    expect(speedOf(net, net.getSegment(plain!)!)).toBe(40);
    // 单独设过限速的路段不受影响
    expect(speedOf(net, net.getSegment(own!)!)).toBe(20);
    expect(net.rules.classSpeedsKmh).toEqual({ local: 40 });
    const saved = JSON.parse(JSON.stringify(net.toJSON()));
    expect(saved.settings.rules.classSpeedsKmh).toEqual({ local: 40 });
    expect(RoadNetwork.fromJSON(saved).toJSON()).toEqual(net.toJSON());

    stack.undo();
    expect(speedOf(net, net.getSegment(plain!)!)).toBe(30);
    expect(net.rules.classSpeedsKmh).toBeUndefined();
    // 没有设定时存档不写 settings 字段
    expect(net.toJSON().settings).toBeUndefined();
  });
});

describe('自动装灯门槛', () => {
  it('改为主干路及以上后次干路路口不再自动装灯，几何缓存跟着重算', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-200, 0), v(200, 0), { cs: 'collector-4' });
    addRoad(net, v(0, -200), v(0, 200), { cs: 'collector-4' });
    const cross = net.nodeIds().find((id) => net.getNode(id)!.segments.length === 4)!;
    const geo = new GeometryCache(net);
    expect(geo.getJunction(cross)!.control?.kind).toBe('signal');

    net.applyChangeset(ok(planSetAutoSignalClass(net, 'arterial')).changeset, 'forward');
    expect(geo.getJunction(cross)!.control?.kind).toBe('unsignalized');
    expect(buildJunctionGeometry(net, cross)!.control?.kind).toBe('unsignalized');
    expect(net.rules.autoSignalClass).toBe('arterial');
  });
});
