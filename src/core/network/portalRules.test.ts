import { describe, expect, it } from 'vitest';
import { addRampAt, addRoad, planRoad, v } from '../testing/scenarios';
import { portalMergeDistance, stoppingDistance } from './alignment';
import { portalWarnings } from './portalRules';
import { buildNet } from './rampTesting';
import { RoadNetwork } from './RoadNetwork';

// 洞口附近的规范提示（portalRules.ts）。路段 collector-4 限速 40 km/h：3 s 行程 33 m。

const warningsOf = (r: { ok: boolean; warnings?: readonly string[] }) => (r.ok ? (r.warnings ?? []).join('；') : 'FAIL');

describe('查表', () => {
  it('停车视距按 CJJ 37 表 6.2.7，速度就高不就低', () => {
    expect([20, 40, 50, 60, 80, 100].map(stoppingDistance)).toEqual([20, 40, 60, 70, 110, 160]);
    expect(stoppingDistance(45)).toBe(60);
  });
  it('洞口与汇流鼻端最小距离按 CJJ 221 表 6.3.5', () => {
    expect([30, 40, 50, 60, 80].map(portalMergeDistance)).toEqual([35, 35, 60, 85, 165]);
  });
});

describe('洞口内外 3 s 线形一致', () => {
  /** 0 → −5.5 m 的下坡 110 m（5%），洞口（离地 −4.7 m）离坡底 16 m；坡底变坡点两侧坡差由一般值竖曲线过渡。 */
  function shortSlope(): RoadNetwork {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(-190, 0), { z0: 0, z1: -5.5 });
    return net;
  }

  it('坡底变坡点有一般值竖曲线：不报纵坡不一致', () => {
    const net = shortSlope();
    const r = planRoad(net, v(-190, 0), v(100, 0), { z0: -5.5 });
    expect(r.ok).toBe(true);
    expect(warningsOf(r)).not.toMatch(/纵坡不一致/);
  });

  /** 下坡 5% 的隧道，坡底（节点 2）后 40 m 是路口（节点 3），坡底竖曲线被截短到半径低于一般值。 */
  function shortCurveNet(): RoadNetwork {
    return buildNet(
      { 1: { x: -300, y: 0 }, 2: { x: -190, y: 0 }, 3: { x: -150, y: 0 }, 4: { x: -150, y: -100 }, 5: { x: -150, y: 100 } },
      [
        { id: 1, from: 1, to: 2, cs: 'arterial-3board-6' },
        { id: 2, from: 2, to: 3, cs: 'arterial-3board-6' },
        { id: 3, from: 4, to: 3, cs: 'arterial-3board-6' },
        { id: 4, from: 3, to: 5, cs: 'arterial-3board-6' },
      ],
      { 1: { elevation: 0 }, 2: { elevation: -5.5 }, 3: { elevation: -5.5 }, 4: { elevation: -5.5 }, 5: { elevation: -5.5 } },
    );
  }

  it('坡底变坡点的竖曲线低于一般值：纵坡不一致', () => {
    expect(portalWarnings(shortCurveNet(), [1]).join('；')).toMatch(/纵坡不一致（-5\.0%～0\.0%/);
  });

  it('变坡点没有竖曲线且坡差超过 2%：纵坡不一致', () => {
    // 路段人行横道节点不生成竖曲线
    const net = buildNet(
      { 1: { x: -300, y: 0 }, 2: { x: -190, y: 0 }, 3: { x: 100, y: 0 } },
      [
        { id: 1, from: 1, to: 2, cs: 'arterial-3board-6' },
        { id: 2, from: 2, to: 3, cs: 'arterial-3board-6' },
      ],
      { 1: { elevation: 0 }, 2: { elevation: -5.5, midCrossing: { control: 'button' } }, 3: { elevation: -5.5 } },
    );
    expect(portalWarnings(net, [1]).join('；')).toMatch(/纵坡不一致（-5\.0%～0\.0%/);
  });

  it('洞口外侧的变坡点也查：竖曲线低于一般值时纵坡不一致', () => {
    // 平段 30 m → 平段 30 m → 4% 下坡，节点 2 是洞口外的变坡点，竖曲线被前一段截短到半径低于一般值
    const net = buildNet(
      { 1: { x: -240, y: 0 }, 2: { x: -210, y: 0 }, 3: { x: -160, y: 0 }, 4: { x: 100, y: 0 } },
      [
        { id: 1, from: 1, to: 2, cs: 'arterial-3board-6' },
        { id: 2, from: 2, to: 3, cs: 'arterial-3board-6' },
        { id: 3, from: 3, to: 4, cs: 'arterial-3board-6' },
      ],
      { 1: { elevation: -3.5 }, 2: { elevation: -3.5 }, 3: { elevation: -5.5 }, 4: { elevation: -5.5 } },
    );
    expect(portalWarnings(net, [2]).join('；')).toMatch(/纵坡不一致（-4\.0%～0\.0%/);
  });

  it('洞口离坡底够远：没有纵坡提示', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(-190, 0), { z0: 0, z1: -8 });
    const r = planRoad(net, v(-190, 0), v(100, 0), { z0: -8 });
    expect(r.ok).toBe(true);
    expect(warningsOf(r)).not.toMatch(/纵坡不一致/);
  });

  it('洞外是直线、洞内是弯道：平面不一致', () => {
    const net = shortSlope();
    expect(warningsOf(planRoad(net, v(-190, 0), v(0, 60), { z0: -5.5, control: v(-100, 0) }))).toMatch(/平面线形不一致（洞外直线，洞内半径/);
  });

  it('没有隧道的路不检查', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(0, 0));
    expect(warningsOf(planRoad(net, v(0, 0), v(300, 100), { control: v(100, 0) }))).toBe('');
  });
});

describe('接地点离路口', () => {
  it('无信号路口按 2 倍停车视距，信号路口按 1 倍', () => {
    const net = new RoadNetwork();
    // 支路（local，无信号）与支路相交；50 km/h 的下穿接上去
    addRoad(net, v(-100, 0), v(100, 0), { cs: 'local-2' });
    addRoad(net, v(0, -100), v(0, 0), { cs: 'local-2' });
    const r = planRoad(net, v(0, 0), v(0, 200), { z0: 0, z1: -7 });
    expect(warningsOf(r)).toMatch(/接地点离无信号路口只有 \d+ m，不足 2 倍停车视距 \d+ m/);
  });
});

describe('洞口与汇流鼻端', () => {
  it('进洞后很快汇流：警告', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-700, 0), v(-500, 0), { cs: 'expressway-1way-3', z0: 0, z1: -8 });
    addRoad(net, v(-500, 0), v(500, 0), { cs: 'expressway-1way-3', z0: -8 });
    // 洞口在坡上离地 −4.7 m 处（约 −620 m），入口接在洞口后 20 m 左右（洞口约在 −583 m）
    const r = addRampAt(net, 'entry', v(-560, 0), v(-760, -150), { farZ: 0 });
    expect(r.warnings.join('；')).toMatch(/进洞后汇流鼻端离洞口只有/);
  });
});
