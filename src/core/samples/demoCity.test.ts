import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { rampCurveRadius } from '../network/alignment';
import { rampCodeOf } from '../network/rampCode';
import { BUILTIN_CROSS_SECTIONS, openedMedianRuns } from '../network/crossSections';
import { rampSpacingWarnings } from '../network/rampChecks';
import { validateNetwork } from '../network/validate';
import { mapSideAt } from '../mapBounds';
import { demoCityFromFile } from './demoCitySnapshot';

// 读仓库里的快照文件；文件与 demoCity() 一致由 demoCitySnapshot.test.ts 检查
describe('示例城市', () => {
  const net = demoCityFromFile();
  const cache = new GeometryCache(net);
  const kindOf = (id: number) => cache.getJunction(id)!.kind;
  const isExpressway = (sid: number) => net.getSegment(sid)!.crossSectionId === 'expressway-1way-3';
  const isHighway = (sid: number) => net.getSegment(sid)!.crossSectionId === 'highway-1way-3';
  /** 城外西侧苜蓿叶立交（M5-P178）的范围：集散车道、匝道和它们在主线上的分合流点都在 x < −1800。 */
  const inCloverleaf = (id: number) => net.getNode(id)!.position.x < -1800;
  const nodeAt = (x: number, y: number) =>
    net.nodeIds().find((id) => {
      const p = net.getNode(id)!.position;
      return Math.abs(p.x - x) < 1e-6 && Math.abs(p.y - y) < 1e-6;
    })!;

  /** 路口 node 第 i 条臂的路段在路口一端（端口）的中央分隔带端面。 */
  const centralPortEnds = (node: number, i: number) => {
    const arm = cache.getJunction(node)!.arms[i]!;
    const g = cache.getSegment(arm.segmentId)!;
    const runs = openedMedianRuns(net.getCrossSection(net.getSegment(arm.segmentId)!.crossSectionId)!.elements);
    const tip = arm.end === 'start' ? 0 : g.stations.length - 1;
    return g.stripEnds.flatMap((e) => {
      const strip = g.surfaces[e.strip]!;
      const el = strip.element;
      const central = runs.some((r) => strip.elementIndex >= r.first && strip.elementIndex <= r.last);
      return e.tip === tip && central && el.kind === 'median' ? [{ style: el.style }] : [];
    });
  };

  it('搭建成功：路段数、出入口数在预期范围，有五岔路口和高架', () => {
    const arms = net.nodeIds().map((id) => net.getNode(id)!.segments.length);
    expect(net.segmentIds().length).toBeGreaterThanOrEqual(280);
    expect(net.segmentIds().length).toBeLessThanOrEqual(340);
    const deadEnds = net.nodeIds().filter((id) => net.getNode(id)!.segments.length === 1);
    expect(deadEnds.length).toBe(23);
    // 出入口分布在四边
    const pos = deadEnds.map((id) => net.getNode(id)!.position);
    expect(pos.some((p) => p.x < -700)).toBe(true);
    expect(pos.some((p) => p.x > 700)).toBe(true);
    expect(pos.some((p) => p.y < -700)).toBe(true);
    expect(pos.some((p) => p.y > 700)).toBe(true);
    expect(Math.max(...arms)).toBe(5);
    expect(net.nodeIds().some((id) => net.getNode(id)!.elevation === 8)).toBe(true);
  });

  it('双幅快速路：不用旧的双向快速路；城外 x = −768 菱形、x = 1040 半苜蓿、x = ±200 两组半菱形立交，共 6 个出口、6 个入口（不含西侧苜蓿叶），快速路上没有平面路口', () => {
    expect(net.segmentIds().some((sid) => net.getSegment(sid)!.crossSectionId === 'expressway-6')).toBe(false);
    const kinds = { diverge: 0, merge: 0 };
    for (const id of net.nodeIds()) {
      const k = kindOf(id);
      if ((k === 'diverge' || k === 'merge') && !inCloverleaf(id)) kinds[k]++;
      // 快速路、高速公路只接分合流、延续节点、两者相接的变宽点和地图边界上的出入口
      if (net.getNode(id)!.segments.some((sid) => isExpressway(sid) || isHighway(sid))) expect(['diverge', 'merge', 'continuation', 'transition', 'dead-end']).toContain(k);
    }
    expect(kinds).toEqual({ diverge: 6, merge: 6 });
    // 半菱形（提案"项目负责人的取舍"第 6 条 (b)）：x = −200 只接东行出口、西行入口，x = 200 只接西行出口、东行入口，
    // 匝道地面端在 y = ±56
    const rampEnd = (x: number, y: number) =>
      net.nodeIds().find((id) => {
        const p = net.getNode(id)!.position;
        return Math.abs(p.x - x) < 1e-6 && Math.abs(p.y - y) < 1e-6;
      });
    for (const x of [-200, 200]) {
      for (const y of [-56, 56]) {
        const id = rampEnd(x, y);
        expect(id, `(${x},${y})`).toBeDefined();
        expect(net.getNode(id!)!.segments.some((sid) => net.getSegment(sid)!.crossSectionId === 'ramp-1-8m')).toBe(true);
      }
    }
    expect(rampEnd(0, -56)).toBeUndefined();
    // 快速路西端在地图边界上（两幅各一进一出）；东端在半苜蓿外侧匝道的加速车道之后落地，接高速公路
    const ends = net.nodeIds().filter((id) => net.getNode(id)!.segments.length === 1 && net.getNode(id)!.segments.some(isExpressway));
    expect(ends.map((id) => net.getNode(id)!.position.x)).toEqual([-4000, -4000]);
    // 城外立交与半菱形之间的入口到出口不足 1000 m，贯通成辅助车道（M5-T15）：两端都满宽、接在合流点和分流点上，中间没有接缝
    const through = net.segmentIds().filter((sid) => {
      const seg = net.getSegment(sid)!;
      const aux = seg.auxLanes?.[0];
      return !inCloverleaf(seg.start) && aux !== undefined && aux.startTaper === undefined && aux.endTaper === undefined && kindOf(seg.start) === 'merge' && kindOf(seg.end) === 'diverge';
    });
    expect(through.length).toBe(4);
  });

  it('匝道坡度不超过 6%，出入口逐渐离开主线（鼻端离分合流点 80 m 以上）；x = −968 东行出口是双车道；只有交织段过短的警告', () => {
    let ramps = 0;
    let doubles = 0;
    for (const sid of net.segmentIds()) {
      const s = net.getSegment(sid)!;
      if (s.crossSectionId !== 'ramp-1-8m' && s.crossSectionId !== 'ramp-2-12m') continue;
      if (!inCloverleaf(s.start)) ramps++;
      if (s.crossSectionId === 'ramp-2-12m') doubles++;
      const dz = net.getNode(s.end)!.elevation - net.getNode(s.start)!.elevation;
      expect(Math.abs(dz) / net.getCurve(sid)!.length).toBeLessThanOrEqual(0.06);
    }
    // 菱形、半菱形的匝道各一段；半苜蓿的环形匝道、外侧匝道各 4 段（曲线、圆弧按 45° 拆成两段、直线）；
    // 主线 80、匝道 40 km/h 的 5 个单车道出口各多一段 50 km/h 的逐级限速段（M5-P160）
    expect(ramps).toBe(8 + 2 * (4 + 4) + 5);
    expect(doubles).toBe(1);
    for (const id of net.nodeIds()) {
      const k = kindOf(id);
      if (k !== 'diverge' && k !== 'merge') continue;
      for (const w of rampSpacingWarnings(net, id)) expect(w).toMatch(/^交织段过短/);
      // 苜蓿叶的鼻端距离见下面"苜蓿叶"一条（与样例场景 cloverleafCD 相同，环形匝道在集散车道上离开得快）
      if (inCloverleaf(id)) continue;
      expect(computeJunctionLayout(net, id)!.gore!.rampClip, `${net.getNode(id)!.position.x},${net.getNode(id)!.position.y}`).toBeGreaterThan(80);
    }
  });

  it('匝道半径不低于设计速度的规范极限值（按 rampCodeOf 选表；城市道路的立交按 CJJ 152：40 km/h 为 55 m，50 km/h 为 90 m）', () => {
    for (const sid of net.segmentIds()) {
      const s = net.getSegment(sid)!;
      if (!s.crossSectionId.startsWith('ramp')) continue;
      const speed = s.speedLimitKmh ?? BUILTIN_CROSS_SECTIONS.find((c) => c.id === s.crossSectionId)!.speedLimitKmh;
      expect(1 / net.getCurve(sid)!.maxCurvature, `路段 ${sid}（${s.crossSectionId}）`).toBeGreaterThanOrEqual(rampCurveRadius(speed, rampCodeOf(net, [sid])).limit);
    }
  });

  it('所有节点对齐 8 m 网格（匝道操作按变速车道长度切开快速路的延续节点、半苜蓿匝道圆弧拆段的节点、逐级限速段终点、苜蓿叶的节点除外）', () => {
    // 交点由两条路求交得到，有浮点误差
    const offGrid = (c: number) => Math.abs(c - Math.round(c / 8) * 8);
    let byRampLength = 0;
    let arcSplits = 0;
    let speedSteps = 0;
    const speedOfSeg = (sid: number) => net.getSegment(sid)!.speedLimitKmh;
    for (const id of net.nodeIds()) {
      const n = net.getNode(id)!;
      const off = Math.max(offGrid(n.position.x), offGrid(n.position.y));
      // 苜蓿叶的集散车道、匝道节点由修路笔的规划函数按变速车道长度和线形求出
      if (inCloverleaf(id)) continue;
      if (off > 1e-6 && kindOf(id) === 'continuation' && n.segments.every(isExpressway)) {
        byRampLength++;
        continue;
      }
      if (off > 1e-6 && kindOf(id) === 'continuation' && n.segments.every((sid) => net.getSegment(sid)!.crossSectionId === 'ramp-1-8m')) {
        if (speedOfSeg(n.segments[0]!) !== speedOfSeg(n.segments[1]!)) speedSteps++;
        else arcSplits++;
        continue;
      }
      expect(off, `节点 ${id} (${n.position.x},${n.position.y})`).toBeLessThan(1e-6);
    }
    // 快速路两端外侧入口的加速车道末端（合流点 + 250 m）、x = −968 双车道出口的减速车道起点（分流点 − 270 m）
    expect(byRampLength).toBe(3);
    // 半苜蓿四条匝道的 90° 圆弧各拆成两段
    expect(arcSplits).toBe(4);
    // 5 个单车道出口的逐级限速段终点（M5-P160）
    expect(speedSteps).toBe(5);
  });

  it('x = 1040 半苜蓿：东侧两个象限各一条环形匝道和一条外侧匝道，接在被交路同一个信号路口上；西侧没有匝道；x = 768 不设立交', () => {
    for (const y of [-176, 176]) {
      const id = nodeAt(1040, y);
      const j = cache.getJunction(id)!;
      const rampArms = j.arms.filter((a) => net.getSegment(a.segmentId)!.crossSectionId.startsWith('ramp'));
      expect(rampArms.length, `(1040, ${y})`).toBe(2);
      expect(rampArms.every((a) => net.getNode(net.getSegment(a.segmentId)!.start === id ? net.getSegment(a.segmentId)!.end : net.getSegment(a.segmentId)!.start)!.position.x > 1040)).toBe(true);
      expect(j.control!.kind).toBe('signal');
    }
    for (const y of [-56, 56]) expect(nodeAt(768, y)).toBeUndefined();
    // 环形匝道：从 x = 920 的分合流点沿匝道走到被交路，先过被交路到东侧（x > 1040 + 半径），再转回来
    for (const y of [-8, 8]) {
      let at = nodeAt(920, y);
      let prev: number | undefined;
      let east = -Infinity;
      while (Math.abs(net.getNode(at)!.position.x - 1040) > 1e-6) {
        const sid = net.getNode(at)!.segments.find((s) => s !== prev && net.getSegment(s)!.crossSectionId === 'ramp-1-8m')!;
        const seg = net.getSegment(sid)!;
        at = seg.start === at ? seg.end : seg.start;
        prev = sid;
        east = Math.max(east, net.getNode(at)!.position.x);
      }
      expect(net.getNode(at)!.position.y).toBeCloseTo(y * 22, 6);
      expect(east).toBeGreaterThan(1040 + 64);
    }
  });

  it('掉头开口两处：x = 0 次干路、y = 200 主干路的中央分隔带上', () => {
    const openings = net.nodeIds().filter((id) => net.getNode(id)!.uturnOpening);
    expect(openings.map((id) => net.getNode(id)!.position)).toEqual([
      { x: expect.closeTo(0, 6), y: expect.closeTo(-72, 6) },
      { x: expect.closeTo(504, 6), y: expect.closeTo(200, 6) },
    ]);
  });

  it('路口情况：分隔带道路相交并禁止掉头、四相位待转区、信号路口禁左、减速让行、支路十字先到先走', () => {
    const at = (x: number, y: number) => cache.getJunction(nodeAt(x, y))!;
    // (600, 200) 四个进口都禁止掉头，四条臂（三条四幅路、一条中央护栏三幅路）的中央分隔带都止于端口、端部半圆；
    // (600, −200) 能掉头，分隔带在掉头段上游端收口，端口处没有
    const banned = at(600, 200);
    expect(banned.approachBans.map((b) => b.noUturn)).toEqual([true, true, true, true]);
    const ends = banned.arms.map((_, i) => centralPortEnds(banned.nodeId, i));
    expect(ends.map((e) => e.length)).toEqual([1, 1, 1, 1]);
    expect(ends.flat().filter((e) => e.style === 'barrier')).toHaveLength(1);
    const open = at(600, -200);
    expect(open.arms.flatMap((_, i) => centralPortEnds(open.nodeId, i))).toEqual([]);
    for (const y of [-200, 200]) {
      const c = at(600, y).control!;
      expect(c.kind === 'signal' && c.plan.phases.length === 4 && c.plan.waitingZones?.length === 4, `(600, ${y})`).toBe(true);
    }
    expect(at(-400, -200).approachBans.filter((b) => b.noLeft).length).toBe(2);
    expect(at(512, -400).control).toMatchObject({ kind: 'unsignalized', signs: [{ sign: 'yield' }] });
    expect(at(-504, -304).control).toMatchObject({ kind: 'unsignalized', signs: [] });
  });

  it('y = 200 主干路北侧 x = 80 的右进右出支路：只能右转和主路直行，分隔带在路口端口处半圆收口；进出支路的车在 x = ±200 的掉头段掉头', () => {
    const j = cache.getJunction(nodeAt(80, 200))!;
    expect(new Set(j.movements.map((m) => m.turn))).toEqual(new Set(['right', 'straight']));
    const roundEnds = j.arms.filter((_, i) => centralPortEnds(j.nodeId, i).length > 0);
    expect(roundEnds.map((a) => net.getSegment(a.segmentId)!.crossSectionId)).toEqual(['arterial-4board-6', 'arterial-4board-6']);
    // 路口 (x, 200) 从另一端在 x = from 的臂驶入的掉头连接：zone 为真时都在掉头段里，为假时没有掉头
    const uturns = (x: number, from: number) => {
      const id = nodeAt(x, 200);
      const g = cache.getJunction(id)!;
      const arm = g.arms.find((a) => {
        const s = net.getSegment(a.segmentId)!;
        return Math.abs(net.getNode(s.start === id ? s.end : s.start)!.position.x - from) < 1e-6;
      })!;
      return g.connections.filter((c) => c.turn === 'uturn' && c.from.segment === arm.segmentId);
    };
    for (const [x, from] of [[200, 80], [-200, 0]] as const) {
      const u = uturns(x, from);
      expect(u.length, `(${x}, 200) 从 x = ${from} 驶入`).toBeGreaterThan(0);
      expect(u.every((c) => c.uturnZone)).toBe(true);
    }
    expect(uturns(0, 80)).toEqual([]);
  });

  it('双黄线全程平行：两条黄线相距 0.3 m，路口前不分开（M5-P102）', () => {
    const near = (p: { x: number; y: number }, line: readonly { x: number; y: number }[]) => {
      // 点到折线的距离；最近点落在折线两端时返回 null（另一条线已经结束）
      const first = line[0]!;
      const last = line[line.length - 1]!;
      const end = (q: { x: number; y: number }) => Math.hypot(q.x - first.x, q.y - first.y) < 1e-6 || Math.hypot(q.x - last.x, q.y - last.y) < 1e-6;
      let best = Infinity;
      let inner = false;
      for (let i = 0; i + 1 < line.length; i++) {
        const a = line[i]!;
        const b = line[i + 1]!;
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const len2 = dx * dx + dy * dy;
        const t = len2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2)) : 0;
        const q = { x: a.x + dx * t, y: a.y + dy * t };
        const d = Math.hypot(q.x - p.x, q.y - p.y);
        if (d < best) {
          best = d;
          inner = !end(q);
        }
      }
      return inner ? best : null;
    };
    let pairs = 0;
    for (const sid of net.segmentIds()) {
      const lines = cache.getSegment(sid)!.markings.filter((m) => m.kind === 'center-line').map((m) => m.points);
      for (const a of lines) {
        for (const b of lines) {
          if (a === b) continue;
          const ds = a.map((p) => near(p, b)).filter((d): d is number => d !== null);
          // 只看成对的双黄线（有一处相距约 0.3 m）
          if (!ds.some((d) => Math.abs(d - 0.3) < 0.05)) continue;
          pairs++;
          for (const d of ds) expect(d, `路段 ${sid}`).toBeCloseTo(0.3, 2);
        }
      }
    }
    expect(pairs).toBeGreaterThan(100);
  });

  it('对外出入口：快速路西端、东端高速公路、x = −2600 南北向高速公路两端，共 8 个断头在地图边界上', () => {
    const border = net
      .nodeIds()
      .filter((id) => net.getNode(id)!.segments.length === 1 && mapSideAt(net.getNode(id)!.position) !== null)
      .map((id) => `${net.getNode(id)!.position.x},${net.getNode(id)!.position.y}`)
      .sort();
    expect(border).toEqual(['-2592,-4000', '-2592,4000', '-2608,-4000', '-2608,4000', '-4000,-8', '-4000,8', '4000,-8', '4000,8']);
  });

  it('东端高速公路接快速路：西行一幅在 x = 1976 上游有 1000 m 的 100 km/h 过渡段，东行不设', () => {
    for (const y of [-8, 8]) expect(kindOf(nodeAt(1976, y))).toBe('transition');
    const limited = net.segmentIds().filter((sid) => isHighway(sid) && net.getSegment(sid)!.speedLimitKmh !== undefined);
    expect(limited).toHaveLength(1);
    const seg = net.getSegment(limited[0]!)!;
    expect(seg.speedLimitKmh).toBe(100);
    expect(net.getNode(seg.end)!.position).toEqual({ x: 1976, y: 8 });
    expect(net.getCurve(limited[0]!)!.length).toBeCloseTo(1000, 6);
  });

  it('苜蓿叶：四条集散车道、四条环形匝道（半径 60 m）、四条外侧匝道（50 km/h）都在 x −3120～−2080、y −520～520 内；高速公路在 |y| ≤ 1200 高 9 m', () => {
    // 集散车道的第一段：起点是主线上的分流点
    const mainline = (sid: number) => isExpressway(sid) || isHighway(sid);
    const cdChains = net.segmentIds().filter((sid) => net.getSegment(sid)!.crossSectionId === 'cd-1' && net.getNode(net.getSegment(sid)!.start)!.segments.some(mainline));
    expect(cdChains).toHaveLength(4);
    const radii: number[] = [];
    let outer = 0;
    for (const sid of net.segmentIds()) {
      const s = net.getSegment(sid)!;
      if (!inCloverleaf(s.start)) continue;
      if (s.crossSectionId === 'cd-1' || s.crossSectionId === 'ramp-1-8m') {
        for (const id of [s.start, s.end]) {
          const p = net.getNode(id)!.position;
          expect(p.x).toBeGreaterThanOrEqual(-3120 - 1e-6);
          expect(p.x).toBeLessThanOrEqual(-2080 + 1e-6);
          expect(Math.abs(p.y)).toBeLessThanOrEqual(520 + 1e-6);
        }
      }
      if (s.crossSectionId !== 'ramp-1-8m') continue;
      if (s.speedLimitKmh === 50) outer++;
      else radii.push(1 / net.getCurve(sid)!.maxCurvature);
    }
    // 外侧匝道各段都是 50 km/h；环形匝道锁定半径 60 m，修路笔把圆弧拟合成贝塞尔曲线，最小半径差约 0.03 m
    expect(outer).toBeGreaterThanOrEqual(4);
    expect(radii.filter((r) => r > 59.9 && r < 61)).toHaveLength(radii.filter((r) => r < 100).length);
    expect(radii.filter((r) => r < 61).length).toBeGreaterThanOrEqual(4);
    // 分合流点：四条集散车道两端和八条匝道两端各 12 个；鼻端离分合流点都在 20 m 以上（样例场景 cloverleafCD 同样）
    const ends = { diverge: 0, merge: 0 };
    for (const id of net.nodeIds()) {
      const k = kindOf(id);
      if (!inCloverleaf(id) || (k !== 'diverge' && k !== 'merge')) continue;
      ends[k]++;
      expect(computeJunctionLayout(net, id)!.gore!.rampClip).toBeGreaterThan(20);
    }
    expect(ends).toEqual({ diverge: 12, merge: 12 });
    for (const id of net.nodeIds()) {
      const n = net.getNode(id)!;
      if (n.segments.some(isHighway) && Math.abs(n.position.x + 2600) < 9 && Math.abs(n.position.y) <= 1200) expect(n.elevation).toBe(9);
    }
  });

  it('玩家设置（M5-P255）：展宽、路段横道、限行、禁止变道、实线长度、手动配时、行人档位各有放置', () => {
    const segs = net.segmentIds().map((id) => net.getSegment(id)!);
    expect(segs.filter((x) => x.startApproach?.turn === 'left' || x.endApproach?.turn === 'left')).toHaveLength(1);
    expect(segs.filter((x) => x.startApproach?.turn === 'right' || x.endApproach?.turn === 'right')).toHaveLength(1);
    const crossings = net.nodeIds().map((id) => net.getNode(id)!.midCrossing?.control).filter(Boolean);
    expect(crossings.sort()).toEqual(['button', 'zebra']);
    expect(segs.filter((x) => x.bannedVehicleTypes !== undefined)).toHaveLength(2);
    expect(segs.filter((x) => x.noLaneChange)).toHaveLength(2);
    expect(segs.filter((x) => x.approachSolidLength !== undefined)).toHaveLength(1);
    const control = net.getNode(nodeAt(0, -400))!.control;
    expect(control?.kind === 'signal' && control.plan && !control.plan.actuated).toBe(true);
    expect(net.getNode(nodeAt(0, -200))!.pedestrianLevel).toBe('high');
    expect(net.getNode(nodeAt(-768, -200))!.pedestrianLevel).toBe('low');
  });

  it('路网合法、几何不变量成立', () => {
    expect(validateNetwork(net)).toEqual([]);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
  });
});
