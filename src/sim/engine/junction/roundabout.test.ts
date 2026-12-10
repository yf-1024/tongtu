import { describe, expect, it } from 'vitest';
import { RoadNetwork } from '../../../core/network/RoadNetwork';
import { planAddRoundabout } from '../../../core/network/roundabout';
import { addRoad, v } from '../../../core/testing/scenarios';
import { compileNetwork } from '../../graph/testing';
import { Simulation } from '../Simulation';

// 环岛（docs/modules/roundabout.md）：环道是单向弧段，臂进口让行。
// 本文件复现"环满锁死"和"环道内侧车道的车改不了道、绕圈"两个已知问题（根因和处理见模块页"已知问题"，在第 3 部分"模拟适配"里解决）。
// 用 it.fails 标记：问题修好后这些测试会变成"意外通过"，那时去掉 .fails。

function run(lanes: 1 | 2, ratePerMinute: number, minutes: number) {
  const net = new RoadNetwork();
  addRoad(net, v(-150, 0), v(150, 0), { cs: 'local-2' });
  addRoad(net, v(0, -150), v(0, 150), { cs: 'local-2' });
  const plan = planAddRoundabout(net, { center: v(0, 0), islandRadius: 20, lanes });
  if (!plan.ok) throw new Error(plan.errors.join('；'));
  net.applyChangeset(plan.changeset, 'forward');
  const sim = new Simulation(compileNetwork(net).g, { autoSignals: false, pedestrians: false, demandPerMinute: ratePerMinute, debugInvariants: true }, 1);
  for (let k = 0; k < minutes * 600; k++) sim.step();
  return sim;
}

describe('环岛通行', () => {
  it('1 车道、每分钟 20 次：通畅，没有车被防死锁兜底移除', () => {
    const sim = run(1, 20, 6);
    expect(sim.stats().gridlockRemovals).toBe(0);
    expect(sim.stats().completedTrips).toBeGreaterThan(90);
    expect(sim.invariants).toMatchObject({ overlaps: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  });

  it('2 车道、每分钟 60 次：没有车被防死锁兜底移除，没有车身重叠', () => {
    const sim = run(2, 60, 6);
    expect(sim.stats().gridlockRemovals).toBe(0);
    expect(sim.stats().completedTrips).toBeGreaterThan(250);
    expect(sim.invariants).toMatchObject({ overlaps: 0, overSpeed: 0, negativeSpeed: 0, offRoute: 0 });
  });

  // 已知问题 1：环道一圈的车道边很短（每段 12～14 m，其余在路口范围内），1 车道环岛容纳不了几辆车，环一满就整圈停住
  it.fails('1 车道、每分钟 40 次：不锁死', () => {
    expect(run(1, 40, 6).stats().gridlockRemovals).toBe(0);
  });

  // 已知问题 2：2 车道环岛里内侧车道的车要出环时没有足够长的车道边变道，只能重新寻路再绕一圈
  it.fails('2 车道、每分钟 60 次：车不因为走错车道重新寻路', () => {
    expect(run(2, 60, 6).stats().wrongLaneReroutes).toBe(0);
  });
});
