import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../geometry/GeometryCache';
import { checkGeometryInvariants } from '../geometry/invariants';
import { computeJunctionLayout } from '../geometry/junctionLayout';
import { rampCurveRadius } from '../network/alignment';
import { rampCodeOf } from '../network/rampCode';
import { BUILTIN_CROSS_SECTIONS } from '../network/crossSections';
import { rampSpacingWarnings } from '../network/rampChecks';
import { validateNetwork } from '../network/validate';
import { mainSplitSite } from '../network/mainCrossSite';
import { mapSideAt } from '../mapBounds';
import { demoCityFromFile } from './demoCitySnapshot';

// 读仓库里的快照文件；文件与 demoCity() 一致由 demoCitySnapshot.test.ts 检查
describe('示例城市', () => {
  const net = demoCityFromFile();
  const cache = new GeometryCache(net);
  const kindOf = (id: number) => cache.getJunction(id)!.kind;
  const isExpressway = (sid: number) => net.getSegment(sid)!.crossSectionId === 'expressway-1way-3';
  const isHighway = (sid: number) => net.getSegment(sid)!.crossSectionId === 'highway-1way-3';
  /** 城外西侧苜蓿叶立交的范围：集散车道、匝道和它们在主线上的分合流点都在 x < −2400。 */
  const inCloverleaf = (id: number) => net.getNode(id)!.position.x < -2400;
  const nodeAtOrNone = (x: number, y: number) =>
    net.nodeIds().find((id) => {
      const p = net.getNode(id)!.position;
      return Math.abs(p.x - x) < 0.5 && Math.abs(p.y - y) < 0.5;
    });
  const nodeAt = (x: number, y: number) => nodeAtOrNone(x, y)!;

  it('搭建成功：路段数、出入口数在预期范围，有高架和隧道', () => {
    expect(net.segmentIds().length).toBeGreaterThanOrEqual(360);
    expect(net.segmentIds().length).toBeLessThanOrEqual(400);
    const deadEnds = net.nodeIds().filter((id) => net.getNode(id)!.segments.length === 1);
    expect(deadEnds.length).toBe(16);
    expect(Math.max(...net.nodeIds().map((id) => net.getNode(id)!.segments.length))).toBe(4);
    expect(net.nodeIds().some((id) => net.getNode(id)!.elevation === 8)).toBe(true);
    expect(net.nodeIds().some((id) => net.getNode(id)!.elevation === -7)).toBe(true);
  });

  it('环线放射：三圈环线与南北向放射线相交，斜向放射线垂直穿过各圈环线的圆角顶点', () => {
    for (const y of [-450, 450, -620, 620, -1000]) expect(nodeAt(0, y), `(0, ${y})`).toBeDefined();
    // 内环圆角顶点 (±425, ±425) 是丁字路口，次干路环 (±582.5)、中环 (±937.5) 是十字路口
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        expect(net.getNode(nodeAt(sx * 425, sy * 425))!.segments.length, '内环').toBe(3);
        expect(net.getNode(nodeAt(sx * 582.5, sy * 582.5))!.segments.length, '次干路环').toBe(4);
        expect(net.getNode(nodeAt(sx * 937.5, sy * 937.5))!.segments.length, '中环').toBe(4);
      }
    }
  });

  it('主要道路换主辅路：外环整圈（立交两段除外）和 x = 0 南段，外环主路在 5 个放射线路口下穿', () => {
    const combo = 'combo:local-oneway-2~r|0|mainside:arterial-3board-6-barrier|0|local-oneway-2';
    const sideCombo = 'combo:local-oneway-2~r|32|local-oneway-2';
    const near = (nid: number, p: { x: number; y: number }) => Math.abs(net.getNode(nid)!.position.x - p.x) < 1 && Math.abs(net.getNode(nid)!.position.y - p.y) < 1;
    const segmentBetween = (a: { x: number; y: number }, b: { x: number; y: number }) => {
      const sid = net.segmentIds().find((id) => {
        const s = net.getSegment(id)!;
        return (near(s.start, a) && near(s.end, b)) || (near(s.start, b) && near(s.end, a));
      });
      if (sid === undefined) throw new Error(`(${a.x},${a.y})—(${b.x},${b.y}) 之间没有路段`);
      return sid;
    };
    const csOf = (a: { x: number; y: number }, b: { x: number; y: number }) => net.getSegment(segmentBetween(a, b))!.crossSectionId;
    // 外环换成主辅路
    for (const [a, b] of [
      [{ x: 250, y: -1000 }, { x: 750, y: -1000 }],
      [{ x: -750, y: -1000 }, { x: -440, y: -1000 }],
      [{ x: 250, y: 1000 }, { x: -250, y: 1000 }],
      [{ x: -250, y: 1000 }, { x: -750, y: 1000 }],
      [{ x: 1000, y: -520 }, { x: 1000, y: -280 }],
      [{ x: 1000, y: -280 }, { x: 1000, y: -144 }],
      [{ x: 1000, y: 144 }, { x: 1000, y: 280 }],
      [{ x: 1000, y: 280 }, { x: 1000, y: 750 }],
      [{ x: -1000, y: -750 }, { x: -1000, y: -280 }],
      [{ x: -1000, y: -280 }, { x: -1000, y: -56 }],
      [{ x: -1000, y: 56 }, { x: -1000, y: 280 }],
      [{ x: -1000, y: 280 }, { x: -1000, y: 750 }],
    ] as const) {
      expect(csOf(a, b), `(${a.x},${a.y})—(${b.x},${b.y})`).toBe(combo);
    }
    // 与快速路立交相接的两段不换
    expect(csOf({ x: 1000, y: -144 }, { x: 1000, y: 144 })).toBe('arterial-3board-6-barrier');
    expect(csOf({ x: -1000, y: -56 }, { x: -1000, y: 56 })).toBe('arterial-3board-6-barrier');
    // x = 0 从南端到 (0, 620) 换，含隧道的北段和 (0, 0) 立交段不换
    for (const [a, b] of [
      [{ x: 0, y: -1600 }, { x: 0, y: -1000 }],
      [{ x: 0, y: -620 }, { x: 0, y: -450 }],
      [{ x: 0, y: -450 }, { x: 0, y: -280 }],
      [{ x: 0, y: 280 }, { x: 0, y: 450 }],
      [{ x: 0, y: 450 }, { x: 0, y: 620 }],
    ] as const) {
      expect(csOf(a, b), `(${a.x},${a.y})—(${b.x},${b.y})`).toBe(combo);
    }
    // (0, 0) 立交段（y = −280～280）保持原横断面：换主辅路后桥下的 x = 0 变宽，快速路的桥墩放不下
    expect(csOf({ x: 0, y: -280 }, { x: 0, y: 0 })).toBe('arterial-3board-6-barrier');
    expect(csOf({ x: 0, y: 0 }, { x: 0, y: 280 })).toBe('arterial-3board-6-barrier');
    expect(csOf({ x: 0, y: 620 }, { x: 0, y: 680 })).toBe('arterial-3board-6-barrier');
    expect(csOf({ x: 0, y: 680 }, { x: 0, y: 960 })).toBe('arterial-3board-6-barrier');
    // 5 个路口：外环主幅下穿，路口上留着两侧辅路合成的组合路段
    for (const [x, y] of [[0, -1000], [937.5, 937.5], [-937.5, 937.5], [937.5, -937.5], [-937.5, -937.5]] as const) {
      const arms = net.getNode(nodeAt(x, y))!.segments.filter((sid) => net.getSegment(sid)!.crossSectionId === sideCombo);
      expect(arms, `(${x}, ${y})`).toHaveLength(2);
    }
    // 5 个路口的合幅点和主幅单独一段都能认出来：(0, −1000) 上两条路都是主辅路，逐对试时取主幅下穿的那一对
    for (const [x, y] of [[0, -1000], [937.5, 937.5], [-937.5, 937.5], [937.5, -937.5], [-937.5, -937.5]] as const) {
      expect(mainSplitSite(net, nodeAt(x, y)), `(${x}, ${y})`).not.toBeNull();
    }
  });

  it('双幅快速路：不用旧的双向快速路；快速路上没有平面路口，城里 3 座立交共 6 个出口、6 个入口（不含西侧苜蓿叶）', () => {
    expect(net.segmentIds().some((sid) => net.getSegment(sid)!.crossSectionId === 'expressway-6')).toBe(false);
    const kinds = { diverge: 0, merge: 0 };
    for (const id of net.nodeIds()) {
      const k = kindOf(id);
      if ((k === 'diverge' || k === 'merge') && !inCloverleaf(id)) kinds[k]++;
      // 快速路、高速公路只接分合流、延续节点、两者相接的变宽点、双幅分叉和地图边界上的出入口
      if (net.getNode(id)!.segments.some((sid) => isExpressway(sid) || isHighway(sid))) expect(['diverge', 'merge', 'continuation', 'transition', 'dead-end']).toContain(k);
    }
    expect(kinds).toEqual({ diverge: 6, merge: 6 });
    // 快速路西端在地图边界上（两幅各一进一出）
    const ends = net.nodeIds().filter((id) => net.getNode(id)!.segments.length === 1 && net.getNode(id)!.segments.some(isExpressway));
    expect(ends.map((id) => net.getNode(id)!.position.x)).toEqual([-4000, -4000]);
  });

  it('立交：中心单点菱形、中环西侧菱形、中环东侧部分苜蓿叶；匝道坡度不超过 6%，出入口逐渐离开主线；只有交织段过短的警告', () => {
    expect(cache.getJunction(nodeAt(0, 0))!.control!.kind).toBe('signal');
    for (const y of [-56, 56]) {
      expect(net.getNode(nodeAt(-1000, y))!.segments.some((sid) => net.getSegment(sid)!.crossSectionId === 'ramp-1-8m'), `(-1000, ${y})`).toBe(true);
    }
    for (const y of [-144, 144]) expect(cache.getJunction(nodeAt(1000, y))!.control!.kind, `(1000, ${y})`).toBe('signal');
    let ramps = 0;
    for (const sid of net.segmentIds()) {
      const s = net.getSegment(sid)!;
      if (!s.crossSectionId.startsWith('ramp') || inCloverleaf(s.start)) continue;
      ramps++;
      const dz = net.getNode(s.end)!.elevation - net.getNode(s.start)!.elevation;
      expect(Math.abs(dz) / net.getCurve(sid)!.length).toBeLessThanOrEqual(0.06);
    }
    expect(ramps).toBeGreaterThan(24);
    for (const id of net.nodeIds()) {
      const k = kindOf(id);
      if (k !== 'diverge' && k !== 'merge') continue;
      for (const w of rampSpacingWarnings(net, id)) expect(w).toMatch(/^交织段过短/);
      // 鼻端离分合流点 20 m 以上（部分苜蓿叶的出口最短约 29 m，同样例场景苜蓿叶的下限）
      expect(computeJunctionLayout(net, id)!.gore!.rampClip, `${net.getNode(id)!.position.x},${net.getNode(id)!.position.y}`).toBeGreaterThan(20);
    }
  });

  it('匝道半径不低于设计速度的规范极限值（按 rampCodeOf 选表）', () => {
    for (const sid of net.segmentIds()) {
      const s = net.getSegment(sid)!;
      // 主线 80、匝道 40 km/h 的出入口在分合流点这一段是 50 km/h 的逐级限速段（M5-P160），半径按匝道的 40 km/h 设计
      if (!s.crossSectionId.startsWith('ramp')) continue;
      const speed = s.speedLimitKmh ?? BUILTIN_CROSS_SECTIONS.find((c) => c.id === s.crossSectionId)!.speedLimitKmh;
      // 部分苜蓿叶模板（x > 0）的出入口逐级限速段；城西苜蓿叶的外侧匝道（50 km/h）照查
      if (speed === 50 && net.getNode(s.start)!.position.x > 0) continue;
      expect(1 / net.getCurve(sid)!.maxCurvature, `路段 ${sid}（${s.crossSectionId}）`).toBeGreaterThanOrEqual(rampCurveRadius(speed, rampCodeOf(net, [sid])).limit);
    }
  });

  it('下穿：x = 0 北向放射线在 (0, 960)～(0, 1040) 深 7 m，从中环北侧下面穿过，和中环之间没有路口', () => {
    for (const y of [960, 1040]) expect(net.getNode(nodeAt(0, y))!.elevation).toBe(-7);
    expect(nodeAtOrNone(0, 1000)).toBeUndefined();
    const above = net.segmentIds().filter((sid) => {
      const s = net.getSegment(sid)!;
      const a = net.getNode(s.start)!.position;
      const b = net.getNode(s.end)!.position;
      return Math.abs(a.y - 1000) < 0.5 && Math.abs(b.y - 1000) < 0.5 && Math.min(a.x, b.x) < 0 && Math.max(a.x, b.x) > 0;
    });
    expect(above).toHaveLength(1);
  });

  it('掉头开口一处：次干路环北侧 (125, 620)', () => {
    const openings = net.nodeIds().filter((id) => net.getNode(id)!.uturnOpening);
    expect(openings.map((id) => net.getNode(id)!.position)).toEqual([{ x: expect.closeTo(125, 6), y: expect.closeTo(620, 6) }]);
  });

  it('路口情况：环线上的路口有信号、信号路口禁左、减速让行、支路十字先到先走；主辅路十字默认仅辅路', () => {
    const at = (x: number, y: number) => cache.getJunction(nodeAt(x, y))!;
    expect(at(250, 620).approachBans.filter((b) => b.noLeft).length).toBe(2);
    expect(at(250, -800).control).toMatchObject({ kind: 'unsignalized', signs: [{ sign: 'yield' }] });
    expect(at(-125, -800).control).toMatchObject({ kind: 'unsignalized', signs: [] });
    expect(at(-125, -800).arms.length).toBe(4);
    for (const [x, y] of [[0, 620], [250, 620]] as const) expect(at(x, y).control!.kind, `(${x}, ${y})`).toBe('signal');
    // 主辅路十字默认仅辅路（#347）：无信号，横路进口让行
    for (const [x, y] of [[0, 450], [0, -450], [0, -620], [0, -800]] as const) {
      expect(at(x, y).control!.kind, `(${x}, ${y})`).toBe('unsignalized');
      expect(computeJunctionLayout(net, nodeAt(x, y))!.sideJoin?.sides, `(${x}, ${y})`).toHaveLength(2);
    }
  });

  it('内环北侧 x = −120 的右进右出支路：只能右转和主路直行', () => {
    const j = cache.getJunction(nodeAt(-120, 450))!;
    expect(new Set(j.movements.map((m) => m.turn))).toEqual(new Set(['right', 'straight']));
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

  it('对外出入口：快速路西端、东端高速公路、x = −3100 南北向高速公路两端，共 8 个断头在地图边界上', () => {
    const border = net
      .nodeIds()
      .filter((id) => net.getNode(id)!.segments.length === 1 && mapSideAt(net.getNode(id)!.position) !== null)
      .map((id) => `${net.getNode(id)!.position.x},${net.getNode(id)!.position.y}`)
      .sort();
    expect(border).toEqual(['-3092,-4000', '-3092,4000', '-3108,-4000', '-3108,4000', '-4000,-8', '-4000,8', '4000,-8', '4000,8']);
  });

  it('东端高速公路接快速路：西行一幅在 x = 2700 上游有 1000 m 的 100 km/h 过渡段，东行不设', () => {
    for (const y of [-8, 8]) expect(kindOf(nodeAt(2700, y))).toBe('transition');
    const limited = net.segmentIds().filter((sid) => isHighway(sid) && net.getSegment(sid)!.speedLimitKmh !== undefined);
    expect(limited).toHaveLength(1);
    const seg = net.getSegment(limited[0]!)!;
    expect(seg.speedLimitKmh).toBe(100);
    expect(net.getNode(seg.end)!.position).toEqual({ x: 2700, y: 8 });
    expect(net.getCurve(limited[0]!)!.length).toBeCloseTo(1000, 6);
  });

  it('苜蓿叶：四条集散车道、四条环形匝道（半径 60 m）、四条外侧匝道（50 km/h）都在 x −3620～−2580、y −520～520 内；高速公路在 |y| ≤ 1200 高 9 m', () => {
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
          expect(p.x).toBeGreaterThanOrEqual(-3620 - 1e-6);
          expect(p.x).toBeLessThanOrEqual(-2580 + 1e-6);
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
      if (n.segments.some(isHighway) && Math.abs(n.position.x + 3100) < 9 && Math.abs(n.position.y) <= 1200) expect(n.elevation).toBe(9);
    }
  });

  it('玩家设置（M5-P255）：展宽、路段横道、限行、禁止变道、实线长度、手动配时、行人档位各有放置', () => {
    const segs = net.segmentIds().map((id) => net.getSegment(id)!);
    // 玩家在中环南侧设的两处展宽；外环 5 处下穿的辅路组合路段另有下穿自动加的左转、出口道，不算玩家设置
    const hasTurn = (nid: number, turn: 'left' | 'right') =>
      net.getNode(nid)!.segments.some((sid) => {
        const s = net.getSegment(sid)!;
        return s.startApproach?.turn === turn || s.endApproach?.turn === turn;
      });
    expect(hasTurn(nodeAt(0, -620), 'left')).toBe(true);
    expect(hasTurn(nodeAt(250, -620), 'right')).toBe(true);
    const crossings = net.nodeIds().map((id) => net.getNode(id)!.midCrossing?.control).filter(Boolean);
    expect(crossings.sort()).toEqual(['button', 'zebra']);
    // 斑马线原来在外环 (125, −1000)，(0, −1000) 做主路下穿后移到中环南侧 x = 0 路口以东
    expect(net.getNode(nodeAt(150, -620))!.midCrossing?.control).toBe('zebra');
    expect(segs.filter((x) => x.bannedVehicleTypes !== undefined)).toHaveLength(2);
    // 禁止变道跟着斑马线移到中环南侧两段
    expect(segs.filter((x) => x.noLaneChange).map((s) => `${Math.round(net.getNode(s.start)!.position.x)}..${Math.round(net.getNode(s.end)!.position.x)}`).sort()).toEqual(['0..150', '150..250']);
    expect(segs.filter((x) => x.approachSolidLength !== undefined)).toHaveLength(1);
    // 原来接到外环上的 x = −125 支路只留在中环南侧，南端断头
    expect(nodeAtOrNone(-125, -1000)).toBeUndefined();
    expect(net.getNode(nodeAt(-125, -880))!.segments).toHaveLength(1);
    const control = net.getNode(nodeAt(-250, -620))!.control;
    expect(control?.kind === 'signal' && control.plan && !control.plan.actuated).toBe(true);
    expect(net.getNode(nodeAt(0, -450))!.pedestrianLevel).toBe('high');
    expect(net.getNode(nodeAt(250, 620))!.pedestrianLevel).toBe('low');
  });

  it('外环南侧两处支路丁字、8 处次干路丁字都是辅路接入口；4 处主辅路十字两侧各一个接入口', () => {
    for (const [x, y] of [
      [-440, -1000],
      [-360, -1000],
      [250, -1000],
      [-250, -1000],
      [250, 1000],
      [-250, 1000],
      [1000, 280],
      [1000, -280],
      [-1000, 280],
      [-1000, -280],
    ] as const) {
      const layout = computeJunctionLayout(net, nodeAt(x, y))!;
      expect(layout.sideJoin, `${x}, ${y}`).not.toBeNull();
      expect(layout.sideJoin!.sides, `${x}, ${y}`).toHaveLength(1);
    }
    for (const [x, y] of [[0, 450], [0, -450], [0, -620], [0, -800]] as const) {
      const layout = computeJunctionLayout(net, nodeAt(x, y))!;
      expect(layout.sideJoin, `${x}, ${y}`).not.toBeNull();
      expect(layout.sideJoin!.sides, `${x}, ${y}`).toHaveLength(2);
    }
  });

  it('路网合法、几何不变量成立', () => {
    expect(validateNetwork(net)).toEqual([]);
    expect(checkGeometryInvariants(net, cache)).toEqual([]);
  });
});
