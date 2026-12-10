import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../core/network/RoadNetwork';
import { addRoad, v } from '../core/testing/scenarios';
import { nodeAt } from '../sim/engine/testing';
import { busiestRows, junctionName } from './overviewWatch';

describe('概览页最堵路口', () => {
  it('路口名写进口里等级最高的两条路', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(0, 0));
    addRoad(net, v(0, 0), v(300, 0));
    addRoad(net, v(0, -300), v(0, 0));
    expect(junctionName(net, nodeAt(net, v(0, 0)))).toMatch(/^.+ × .+$/);
    expect(junctionName(net, nodeAt(net, v(300, 0)))).toMatch(/路口$/);
  });

  it('延误不超过 20 秒/车（未到轻度拥堵）的不列，路口已被删掉的不列', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(0, 0));
    addRoad(net, v(0, 0), v(300, 0));
    addRoad(net, v(0, -300), v(0, 0));
    const node = nodeAt(net, v(0, 0));
    const rows = busiestRows(
      [
        { node, delay: 25, queueLength: 40 },
        { node, delay: 20, queueLength: 0 },
        { node: 99999, delay: 100, queueLength: 0 },
      ],
      net,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.delay).toBe(25);
    expect(rows[0]!.level).toBe('light');
  });
});
