import { describe, expect, it } from 'vitest';
import { auxCenter, buildNet, divergeNet, mergeNet } from './rampTesting';
import { dualSplitNode, rampJunction } from './rampRules';
import { tangentControlPoint } from './view';
import { RoadNetwork } from './RoadNetwork';
import type { AuxLane } from './types';
import { validateNetwork } from './validate';

// 附加车道和匝道偏移的约束（docs/modules/ramp-data.md"合法性规则"）：每条约束一个正例、一个反例。

const errorsOf = (net: ReturnType<typeof buildNet>) => validateNetwork(net).join('；');

/** 一条 300 m 的路段，两端是断头。 */
function lone(aux: AuxLane[] | undefined, cs = 'expressway-1way-3', extra: { startShift?: number } = {}) {
  return buildNet({ 1: { x: 0, y: 0 }, 2: { x: 300, y: 0 } }, [{ id: 1, from: 1, to: 2, cs, aux, ...extra }]);
}

const both = (s: number, e: number, width = 4): AuxLane[] => [{ width, startTaper: s, endTaper: e }];

describe('合法的出口、入口', () => {
  it('出口（直接式）、入口（平行式）通过校验，并按结构认出分流、合流节点', () => {
    const d = divergeNet();
    expect(validateNetwork(d)).toEqual([]);
    expect(rampJunction(d, 3)).toEqual({ node: 3, kind: 'diverge', ramp: 4, upstream: 2, downstream: 3, auxSide: 2 });
    const m = mergeNet();
    expect(validateNetwork(m)).toEqual([]);
    expect(rampJunction(m, 2)).toEqual({ node: 2, kind: 'merge', ramp: 4, upstream: 1, downstream: 2, auxSide: 2 });
    expect(rampJunction(m, 3)).toBeNull();
  });

  it('附加车道中心：expressway-1way-3 最右车道外缘 4.5 m，加 4 m 车道的一半', () => {
    expect(auxCenter()).toBe(6.5);
  });
});

describe('附加车道加在哪里', () => {
  it('快速路或匝道（匝道之间的分合流，M5-P30）、全部机动车道同向：通过', () => {
    expect(validateNetwork(lone(both(60, 60)))).toEqual([]);
    expect(validateNetwork(lone(both(60, 60), 'ramp-1'))).toEqual([]);
  });

  it('不是快速路或匝道、有对向车道：拒绝', () => {
    expect(errorsOf(lone(both(60, 60), 'local-oneway-2'))).toMatch(/只能加在快速路、高速公路或匝道上/);
    expect(errorsOf(lone(both(60, 60), 'expressway-6'))).toMatch(/全部机动车道同向/);
  });

  it('带端点偏移的路段（匝道）不能加附加车道', () => {
    expect(errorsOf(lone(both(60, 60), 'expressway-1way-3', { startShift: 6.5 }))).toMatch(/匝道（带端点偏移的路段）不能加附加车道/);
  });

  it('最多 2 条且同宽；空数组不写；宽度为正', () => {
    expect(errorsOf(lone([...both(60, 60), ...both(60, 60), ...both(60, 60)]))).toMatch(/最多 2 条/);
    expect(errorsOf(lone([...both(60, 60), ...both(60, 60, 3.5)]))).toMatch(/宽度必须相同/);
    expect(errorsOf(lone([]))).toMatch(/空数组/);
    expect(errorsOf(lone(both(60, 60, 0)))).toMatch(/宽度 0 m 不是正数/);
  });
});

describe('渐变段长度', () => {
  it('每端至少 30 m', () => {
    expect(validateNetwork(lone(both(30, 30)))).toEqual([]);
    expect(errorsOf(lone(both(29, 60)))).toMatch(/起点渐变段 29 m，至少 30 m/);
    expect(errorsOf(lone(both(60, 0)))).toMatch(/终点渐变段 0 m/);
  });

  it('两端都渐变：之和 ≤ 路段长度 − 8 m', () => {
    expect(validateNetwork(lone(both(146, 146)))).toEqual([]);
    expect(errorsOf(lone(both(146, 147)))).toMatch(/两端渐变之和/);
  });

  it('只有一端渐变：渐变段可以占满整条路段（直接式出口），不能更长', () => {
    expect(validateNetwork(divergeNet())).toEqual([]);
    expect(errorsOf(divergeNet({ aux: [{ width: 4, startTaper: 81 }] }))).toMatch(/长于路段/);
  });
});

describe('附加车道每一端接什么', () => {
  it('(a) 渐变到 0：接断头、延续节点通过；接横断面过渡（不是延续）拒绝', () => {
    expect(validateNetwork(lone(both(60, 60)))).toEqual([]);
    expect(validateNetwork(divergeNet())).toEqual([]);
    // 节点 2 两侧横断面不同：2 条臂的过渡，不是延续节点
    const net = buildNet({ 1: { x: 0, y: 0 }, 2: { x: 200, y: 0 }, 3: { x: 500, y: 0 } }, [
      { id: 1, from: 1, to: 2, cs: 'expressway-1way-2-12m' },
      { id: 2, from: 2, to: 3, aux: both(60, 60) },
    ]);
    expect(errorsOf(net)).toMatch(/起点渐变到 0，这一端（节点 2）必须是延续节点或断头/);
  });

  it('(b) 满宽接分合流节点：只能是匝道驶出（分流的上游）或驶入（合流的下游）的那一段', () => {
    // 分流节点下游那一段在起点满宽：匝道不从它驶出
    const net = divergeNet({ otherAux: [{ width: 4, endTaper: 60 }] });
    expect(errorsOf(net)).toMatch(/路段 3：附加车道在起点满宽，但这一端（节点 3）的匝道不从这条路段驶出/);
    // 合流节点上游那一段在终点满宽
    expect(errorsOf(mergeNet({ otherAux: [{ width: 4, startTaper: 60 }] }))).toMatch(/路段 1：.*匝道不从这条路段驶入/);
  });

  it('(b) 满宽接断头、接路口：拒绝', () => {
    const dead = lone([{ width: 4, startTaper: 60 }]);
    expect(errorsOf(dead)).toMatch(/终点满宽，这一端（节点 2）必须是接匝道的分合流节点，或与相邻路段同宽的附加车道贯通/);
    const cross = buildNet({ 1: { x: 0, y: 0 }, 2: { x: 300, y: 0 }, 3: { x: 300, y: 200 }, 4: { x: 300, y: -200 } }, [
      { id: 1, from: 1, to: 2, aux: [{ width: 4, startTaper: 60 }] },
      { id: 2, from: 2, to: 3, cs: 'collector-4' },
      { id: 3, from: 2, to: 4, cs: 'collector-4' },
    ]);
    expect(errorsOf(cross)).toMatch(/路段 1：附加车道在终点满宽/);
  });

  it('(c) 满宽接延续节点：相邻路段同宽、在这里也满宽时通过（贯通或被切分过）', () => {
    const chain = (second: AuxLane[] | undefined) =>
      buildNet({ 1: { x: 0, y: 0 }, 2: { x: 200, y: 0 }, 3: { x: 450, y: 0 } }, [
        { id: 1, from: 1, to: 2, aux: [{ width: 4, startTaper: 60 }] },
        { id: 2, from: 2, to: 3, aux: second },
      ]);
    expect(validateNetwork(chain([{ width: 4, endTaper: 60 }]))).toEqual([]);
    expect(errorsOf(chain(undefined))).toMatch(/路段 1：附加车道在终点满宽/);
    expect(errorsOf(chain([{ width: 3.75, endTaper: 60 }]))).toMatch(/路段 1：附加车道在终点满宽/);
    expect(errorsOf(chain([{ width: 4, startTaper: 40, endTaper: 60 }]))).toMatch(/路段 1：附加车道在终点满宽/);
  });
});

describe('匝道端点偏移和分合流节点', () => {
  it('偏移值必须让匝道车道落在附加车道中线上', () => {
    expect(errorsOf(divergeNet({ shift: 6.4 }))).toMatch(/起点偏移 6.4 m，应为 6.5 m/);
    expect(errorsOf(mergeNet({ shift: 6.5 + 1e-5 }))).toMatch(/终点偏移/);
    expect(validateNetwork(mergeNet({ shift: 6.5 + 1e-7 }))).toEqual([]);
  });

  it('匝道在偏移端与主线相切（≤ 0.5°）', () => {
    expect(validateNetwork(divergeNet({ turnDeg: 0.4 }))).toEqual([]);
    expect(errorsOf(divergeNet({ turnDeg: 0.6 }))).toMatch(/与主线夹角 0.60°/);
    expect(errorsOf(mergeNet({ turnDeg: -1 }))).toMatch(/与主线夹角 1.00°/);
  });

  it('偏移只出现在恰好 3 条臂的节点上', () => {
    // 匝道接在断头上
    const net = buildNet({ 1: { x: 0, y: 0 }, 2: { x: 300, y: -100 } }, [{ id: 1, from: 1, to: 2, cs: 'ramp-1', startShift: 6.5 }]);
    expect(errorsOf(net)).toMatch(/节点 1：分合流节点（有路段在这里带端点偏移）必须恰好 3 条臂，现在 1 条/);
    // 偏移为 0 也算带偏移
    const zero = buildNet({ 1: { x: 0, y: 0 }, 2: { x: 300, y: 0 } }, [{ id: 1, from: 1, to: 2, startShift: 0 }]);
    expect(errorsOf(zero)).toMatch(/必须恰好 3 条臂/);
  });

  it('两条同为驶离的臂带偏移时按匝道分岔节点检查', () => {
    const net = divergeNet();
    const json = JSON.parse(JSON.stringify(net.toJSON()));
    json.segments.find((s: { id: number }) => s.id === 3).startShift = 1;
    const bad = RoadNetwork.fromJSON(json);
    expect(errorsOf(bad)).toMatch(/节点 3（匝道分岔节点）：路段 \d+ 必须是匝道/);
  });

  it('两条主线臂同向直通、基本横断面相同、折角 < 10°', () => {
    // 下游主线反向：两条主线臂都以终点接在节点上
    const rev = divergeNet();
    const json = JSON.parse(JSON.stringify(rev.toJSON()));
    const s3 = json.segments.find((s: { id: number }) => s.id === 3);
    [s3.start, s3.end] = [s3.end, s3.start];
    [s3.c1, s3.c2] = [s3.c2, s3.c1];
    expect(errorsOf(RoadNetwork.fromJSON(json))).toMatch(/两条主线臂必须同向直通/);

    expect(errorsOf(divergeNet({ otherCs: 'expressway-1way-2-12m' }))).toMatch(/基本横断面不同/);
    const angle = (deg: number) => {
      const r = (deg * Math.PI) / 180;
      return { x: 380 + 420 * Math.cos(r), y: 420 * Math.sin(r) };
    };
    expect(validateNetwork(divergeNet({ otherEnd: angle(9) }))).toEqual([]);
    expect(errorsOf(divergeNet({ otherEnd: angle(11) }))).toMatch(/折角 11.00°，必须小于 10.00°/);
  });

  it('匝道单向，机动车道与满宽的附加车道一一对应、同宽', () => {
    expect(errorsOf(divergeNet({ rampCs: 'local-2', shift: 6.5 }))).toMatch(/必须是单向的/);
    expect(errorsOf(divergeNet({ aux: null }))).toMatch(/匝道（路段 4）有 1 条机动车道，主线路段 2 在这一端满宽的附加车道有 0 条/);
    expect(errorsOf(divergeNet({ rampCs: 'ramp-2-12m' }))).toMatch(/有 2 条机动车道/);
    expect(errorsOf(divergeNet({ aux: [{ width: 3.75, startTaper: 80 }], shift: 6.375 }))).toMatch(/附加车道宽 3.75 m，与匝道车道宽 4 m 不同/);
  });

  it('分合流节点不能设定车道连接、控制方式', () => {
    expect(errorsOf(divergeNet({ nodeExtra: { control: { kind: 'signal' } } }))).toMatch(/分合流节点不是路口/);
  });
});

// ---------- 分幅点 ----------

/** expressway-6（1→2，向东）在节点 2 分成两幅 expressway-1way-3：驶离的一幅在南侧，驶入的一幅在北侧。 */
function splitNet(o: { shiftOut?: number; shiftIn?: number; turnDeg?: number; nodeExtra?: object } = {}) {
  const so = o.shiftOut ?? 8;
  const si = o.shiftIn ?? 8;
  const r = ((o.turnDeg ?? 0) * Math.PI) / 180;
  const east = { x: Math.cos(r), y: Math.sin(r) };
  const N = { x: 300, y: 0 };
  return buildNet(
    { 1: { x: 0, y: 0 }, 2: N, 3: { x: 700, y: -8 }, 4: { x: 700, y: 8 } },
    [
      { id: 1, from: 1, to: 2, cs: 'expressway-6' },
      { id: 2, from: 2, to: 3, c1: tangentControlPoint(N, east, so, 100, 'start'), c2: { x: 550, y: -8 }, startShift: so },
      { id: 3, from: 4, to: 2, c1: { x: 550, y: 8 }, c2: tangentControlPoint(N, { x: -1, y: 0 }, si, 100, 'end'), endShift: si },
    ],
    o.nodeExtra ? { 2: o.nodeExtra } : {},
  );
}

describe('分幅点', () => {
  it('两幅各带正偏移、车道对齐、相切：通过，按结构认出分幅点', () => {
    const net = splitNet();
    expect(validateNetwork(net)).toEqual([]);
    expect(dualSplitNode(net, 2)).toEqual({ node: 2, trunk: 1, parts: [2, 3] });
    expect(rampJunction(net, 2)).toBeNull();
  });

  it('偏移不等于单幅中心到双向路中心线的距离：拒绝，并给出应有的偏移', () => {
    expect(errorsOf(splitNet({ shiftOut: 7 }))).toMatch(/路段 2）的起点偏移 7 m 时车道对不上主干的车道（应为 8 m）/);
    expect(errorsOf(splitNet({ shiftIn: 9 }))).toMatch(/路段 3）的终点偏移 9 m 时车道对不上主干的车道（应为 8 m）/);
  });

  it('偏移为负（车道对不上）、与主干不相切、设了控制方式：拒绝', () => {
    expect(errorsOf(splitNet({ shiftOut: -8 }))).toMatch(/路段 2）的车道方向、用途或宽度与主干（路段 1）对应位置的车道不同/);
    expect(errorsOf(splitNet({ turnDeg: 3 }))).toMatch(/与主干（路段 1）夹角 3.00°，必须相切/);
    expect(errorsOf(splitNet({ nodeExtra: { control: { kind: 'signal' } } }))).toMatch(/分幅点不是路口/);
  });
});
