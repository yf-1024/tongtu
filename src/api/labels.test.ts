import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../core/network/RoadNetwork';
import { planRenameRoad } from '../core/network/roadNames';
import { addRoad, v } from '../core/testing/scenarios';
import { nodeAt } from '../sim/engine/testing';
import { junctionName, segmentLabel } from './labels';

function rename(net: RoadNetwork, at: { x: number; y: number }, name: string): void {
  const id = net.segmentIds().find((sid) => net.getCurve(sid)!.points.some((p) => Math.hypot(p.x - at.x, p.y - at.y) < 3))!;
  const r = planRenameRoad(net, id, name);
  if (!r.ok) throw new Error(r.errors.join());
  net.applyChangeset(r.changeset, 'forward');
}

describe('路名标签', () => {
  it('路口名用相交两条路的路名；路段标签带路名', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(300, 0));
    addRoad(net, v(0, -300), v(0, 300));
    rename(net, v(-250, 0), '人民路');
    rename(net, v(0, 250), '建设路');
    const name = junctionName(net, nodeAt(net, v(0, 0)));
    expect(name).toMatch(/^(人民路 × 建设路|建设路 × 人民路)$/);
    expect(segmentLabel(net, net.segmentIds()[0]!)).toMatch(/^.+路 #\d+$/);
  });

  it('同样两条路相交两次：加方位', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-400, 0), v(400, 0));
    addRoad(net, v(-200, -300), v(-200, 300));
    addRoad(net, v(200, -300), v(200, 300));
    rename(net, v(-300, 0), '人民路');
    rename(net, v(-200, 250), '建设路');
    rename(net, v(200, 250), '建设路');
    expect(junctionName(net, nodeAt(net, v(-200, 0)))).toMatch(/（西）$/);
    expect(junctionName(net, nodeAt(net, v(200, 0)))).toMatch(/（东）$/);
  });
});
