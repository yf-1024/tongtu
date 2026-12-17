import { describe, expect, it } from 'vitest';
import { UNDO_LIMIT, UndoStack } from '../commands/UndoStack';
import { RAMP_SCENARIOS, SCENARIOS, type ScenarioName, addRoad, buildScenario, planRoad, v } from '../testing/scenarios';
import { scenariosInTier } from '../testing/tier';
import { CELL_SIZE } from '../units';
import {
  BUILTIN_CROSS_SECTIONS,
  LEGACY_CROSS_SECTION_IDS,
  BUILTIN_CROSS_SECTION_IDS,
  OLD_CROSS_SECTION_IDS,
  PANEL_CROSS_SECTIONS,
  allowsHalfCell,
  defaultOtherSpeedLimit,
  elementSpans,
  isCollectorSection,
  isExpresswayOrHighway,
  isMotorUse,
  isRingSection,
  isSingleCarriageway,
  isValidWidth,
  laneInfos,
  mirroredElements,
  openedMedianRuns,
  totalWidth,
  widthCells,
} from './crossSections';
import type { CrossSection } from './types';
import { planRemoveSegment } from './operations';
import { RoadNetwork } from './RoadNetwork';
import { validateNetwork } from './validate';

describe('横断面预设', () => {
  const byId = Object.fromEntries(BUILTIN_CROSS_SECTIONS.map((c) => [c.id, c]));
  // 按规则逐个检查，不抄一张 id → 格数的表（那等于把 crossSections.ts 复写一遍，加预设就要跟着改）
  it('每种预设的总宽度是整格（8 m 的整数倍）；单幅快速路、匝道可以是半格', () => {
    for (const cs of BUILTIN_CROSS_SECTIONS) {
      const cells = totalWidth(cs) / CELL_SIZE;
      expect(widthCells(cs), cs.id).toBe(cells);
      expect(isValidWidth(cs), cs.id).toBe(true);
      expect(Number.isInteger(cells * 2), cs.id).toBe(true);
      // 半格宽只给单幅快速路、匝道
      if (!Number.isInteger(cells)) expect(allowsHalfCell(cs), cs.id).toBe(true);
    }
  });
  it('非机动车道和人行道宽度（CJJ 37 第 5.3.3 条、表 5.3.4）', () => {
    const bikes = (id: string) => byId[id]!.elements.filter((e) => e.kind === 'lane' && e.use === 'bike').map((e) => e.width);
    const walks = (id: string) => byId[id]!.elements.filter((e) => e.kind === 'sidewalk').map((e) => e.width);
    expect(bikes('local-2')).toEqual([2.5, 2.5]);
    expect(walks('local-2')).toEqual([2, 2]);
    // 用分隔带隔开的非机动车道 3.5 m，机非分隔带 2 m（路缘带 0.25 + 绿化带 1.5 + 路缘带 0.25）
    expect(byId['collector-3board-4']!.elements.map((e) => e.width)).toEqual([
      3.5, 3.5, 0.25, 1.5, 0.25, 3.5, 3.5, 3.5, 3.5, 0.25, 1.5, 0.25, 3.5, 3.5,
    ]);
    // 24 m 单幅路：人行道 2.5 m，非机动车道与机动车道同幅 2.5 m
    expect(byId['collector-4']!.elements.map((e) => e.width)).toEqual([2.5, 2.5, 3.5, 3.5, 3.5, 3.5, 2.5, 2.5]);
    // 机非混行支路：人行道取最小值 2 m，混行车道 4 m（GB/T 51328 第 10.3.3 条第 4 款）
    expect(byId['local-oneway-1']!.elements.map((e) => e.width)).toEqual([2, 4, 2]);
    // 40 m 主干路：中间带 = 路缘带 0.25 + 护栏 0.5 + 路缘带 0.25
    expect(byId['arterial-3board-6-barrier']!.elements.map((e) => e.width)).toEqual([
      3.5, 3.5, 0.25, 1.5, 0.25, 3.5, 3.5, 3.5, 0.25, 0.5, 0.25, 3.5, 3.5, 3.5, 0.25, 1.5, 0.25, 3.5, 3.5,
    ]);
    expect(byId['arterial-4board-6']!.elements.map((e) => e.width)).toEqual([
      5, 3.5, 0.5, 1.5, 0.5, 3.5, 3.5, 3.5, 0.5, 4, 0.5, 3.5, 3.5, 3.5, 0.5, 1.5, 0.5, 3.5, 5,
    ]);
    expect(byId['arterial-4board-8']!.elements.map((e) => e.width)).toEqual([
      5, 3.5, 0.5, 1.5, 0.5, ...[3.5, 3.5, 3.5, 3.5], 0.5, 5, 0.5, ...[3.5, 3.5, 3.5, 3.5], 0.5, 1.5, 0.5, 3.5, 5,
    ]);
    // 单车道匝道：车道 3.75 m，两侧路肩各 1.625 m（决策记录"匝道不设停车带"）；旧的 ramp-1 车道 4 m 只给旧存档
    expect(byId['ramp-1-8m']!.elements.map((e) => e.width)).toEqual([0.5, 1.625, 3.75, 1.625, 0.5]);
    expect(byId['ramp-1']!.elements.map((e) => e.width)).toEqual([0.5, 1.5, 4, 1.5, 0.5]);
    // 其余有非机动车道的预设本来就不小于 2.5 m
    for (const cs of BUILTIN_CROSS_SECTIONS) {
      for (const e of cs.elements) if (e.kind === 'lane' && e.use === 'bike') expect(e.width, cs.id).toBeGreaterThanOrEqual(2.5);
    }
  });
  it('id 与变体名符合命名规则（docs/modules/cross-sections.md"命名规则"）', () => {
    for (const cs of BUILTIN_CROSS_SECTIONS) {
      // 环道预设按用途命名（ring-车道数），不走这套规则
      if (isRingSection(cs.id)) continue;
      const n = namingFacts(cs);
      // 主路（两侧最外是半条分隔带、不带人行道）：id 写 `分类-main-车道数`、变体名写"主路 N 车道"
      const first = cs.elements[0]!;
      if (first.kind === 'median' && first.style === 'green') {
        expect(cs.id).toBe(`${cs.roadClass}-main-${n.motorLanes}${n.barrier ? '-barrier' : ''}`);
        expect(cs.name).toBe(`主路 ${n.motorLanes} 车道${n.barrier ? ' · 中央护栏' : ''}`);
        continue;
      }
      const boards = 1 + (n.center ? 1 : 0) + (n.side ? 2 : 0);
      // 单向快速路是双幅快速路的一幅：id 写 1way、变体名写"单幅"（docs/modules/cross-sections.md"命名规则"）
      const single = n.oneway && isExpresswayOrHighway(cs.roadClass);
      const oneway = single ? '1way' : n.oneway ? 'oneway' : null;
      // 集散车道是匝道等级的一组：id 写 cd、变体名前加"集散"
      const collector = isCollectorSection(cs.id);
      const id = [collector ? 'cd' : cs.roadClass, oneway, boards > 1 ? `${boards}board` : null, String(n.motorLanes), n.barrier ? 'barrier' : null]
        .filter((x) => x !== null)
        .join('-');
      // 改了元素宽度的预设：原 id 保留原元素只给旧存档，新元素在原 id 后加"-总宽m"
      const legacy = LEGACY_CROSS_SECTION_IDS.has(cs.id);
      const renamed = LEGACY_CROSS_SECTION_IDS.has(id) && !legacy;
      if (legacy && cs.id !== id) expect(cs.id, cs.name).toBe(`${id}-${totalWidth(cs)}m`);
      else expect(cs.id, cs.name).toBe(renamed ? `${id}-${totalWidth(cs)}m` : id);
      const seps = [n.barrier ? '中央护栏' : null, n.center ? '中央分隔' : null, n.side ? '机非分隔' : null, n.mixed ? '机非混行' : null].filter(
        (x) => x !== null,
      );
      const prefix = collector ? '集散 ' : single ? '单幅 ' : n.oneway ? '单行 ' : '';
      const name = `${prefix}${n.motorLanes} 车道${seps.length > 0 ? ` · ${seps.join(' + ')}` : ''}`;
      expect(cs.name, cs.id).toBe(name);
    }
  });
  it('面板的 23 个预设按道路等级排列，主干路都有中央分隔设施', () => {
    expect(PANEL_CROSS_SECTIONS.map((c) => c.id)).toEqual([
      'local-oneway-1',
      'local-2',
      'local-oneway-2',
      'collector-4',
      'collector-3board-4',
      'arterial-3board-6-barrier',
      'arterial-4board-6',
      'arterial-4board-8',
      'expressway-1way-2-12m',
      'expressway-1way-3',
      'expressway-1way-4-20m',
      'highway-1way-2',
      'highway-1way-3',
      'highway-1way-4',
      'ramp-1-8m',
      'ramp-2-12m',
      'cd-1',
      'cd-2',
      'arterial-main-6',
      'collector-main-4',
      'arterial-main-6-barrier',
      'arterial-main-8',
      'expressway-main-6',
    ]);
    for (const cs of PANEL_CROSS_SECTIONS.filter((c) => c.roadClass === 'arterial')) {
      expect(openedMedianRuns(cs.elements), cs.id).toHaveLength(1);
    }
  });
  it('机动车道旁是绿化带或护栏时两侧各有一条路缘带：限速 < 60 宽 0.25 m，≥ 60 宽 0.5 m（CJJ 37 表 5.3.5）', () => {
    for (const cs of PANEL_CROSS_SECTIONS.filter((c) => !isExpresswayOrHighway(c.roadClass) && c.roadClass !== 'ramp')) {
      const els = cs.elements;
      const strip = cs.speedLimitKmh < 60 ? 0.25 : 0.5;
      els.forEach((e, k) => {
        if (e.kind !== 'median' || e.style === 'paint') return;
        const nearMotor = [els[k - 2], els[k + 2]].some((x) => x?.kind === 'lane' && isMotorUse(x.use));
        if (!nearMotor) return;
        // 主路两侧最外的半条分隔带外侧没有元素
        if (k > 0) expect(els[k - 1], `${cs.id} ${k}`).toEqual({ kind: 'median', style: 'paint', width: strip });
        if (k < els.length - 1) expect(els[k + 1], `${cs.id} ${k}`).toEqual({ kind: 'median', style: 'paint', width: strip });
      });
    }
  });
  it('单幅快速路：全部车道同向，两侧最外是护栏，右路肩 3 m；expressway-6 和旧宽度的预设只留给旧存档，面板不显示', () => {
    for (const id of ['expressway-1way-2-12m', 'expressway-1way-3', 'expressway-1way-4-20m', 'expressway-1way-2', 'expressway-1way-4']) {
      const cs = byId[id]!;
      const els = cs.elements;
      expect(cs.roadClass).toBe('expressway');
      expect(cs.speedLimitKmh).toBe(80);
      for (const e of els) if (e.kind === 'lane') expect(e).toMatchObject({ direction: 'forward', use: 'car', width: 3.75 });
      expect(els[0]).toEqual({ kind: 'median', style: 'barrier', width: 0.5 });
      expect(els[els.length - 1]).toEqual({ kind: 'median', style: 'barrier', width: 0.5 });
      expect(els[els.length - 2]).toEqual({ kind: 'median', style: 'paint', width: 3 });
    }
    // 左侧路缘带：2 车道 0.5 m（CJJ 37 表 5.3.5），3 车道、4 车道凑整格 / 半格
    expect(byId['expressway-1way-2-12m']!.elements[1]).toEqual({ kind: 'median', style: 'paint', width: 0.5 });
    expect(byId['expressway-1way-3']!.elements[1]).toEqual({ kind: 'median', style: 'paint', width: 0.75 });
    expect(byId['expressway-1way-4-20m']!.elements[1]).toEqual({ kind: 'median', style: 'paint', width: 1 });
    // 双车道匝道两侧路肩各 1.75 m，总宽 12 m
    expect(byId['ramp-2-12m']!.elements.map((e) => e.width)).toEqual([0.5, 1.75, 3.75, 3.75, 1.75, 0.5]);
    expect([...LEGACY_CROSS_SECTION_IDS].sort()).toEqual([
      'arterial-3board-6',
      'collector-4-32m',
      'expressway-1way-2',
      'expressway-1way-4',
      'expressway-6',
      'ramp-1',
      'ramp-2',
    ]);
    expect(PANEL_CROSS_SECTIONS.map((c) => c.id)).toEqual(
      BUILTIN_CROSS_SECTIONS.map((c) => c.id).filter((id) => !LEGACY_CROSS_SECTION_IDS.has(id) && !isRingSection(id)),
    );
    // 旧宽度的单幅预设仍是单幅快速路（旧存档照常续画、接匝道），双向的 expressway-6 不是
    for (const id of ['expressway-1way-2', 'expressway-1way-4']) expect(isSingleCarriageway(byId[id]!)).toBe(true);
    expect(isSingleCarriageway(byId['expressway-6']!)).toBe(false);
  });
  it('单幅快速路、匝道的总宽是半格的整数倍，其他是整格；不合规的注册被拒绝', () => {
    const net = new RoadNetwork();
    const barrier = { kind: 'median' as const, style: 'barrier' as const, width: 0.5 };
    const lane = (width: number) => ({ kind: 'lane' as const, direction: 'forward' as const, use: 'car' as const, width });
    const shoulder = (width: number) => ({ kind: 'median' as const, style: 'paint' as const, width });
    const one = (id: string, roadClass: 'expressway' | 'ramp' | 'local', side: number) => ({
      id,
      name: id,
      roadClass,
      speedLimitKmh: 60,
      elements: [barrier, shoulder(side), lane(3), shoulder(side), barrier],
    });
    // 总宽 4 + 2 × side：side = 4 → 12 m（半格），side = 3 → 10 m
    net.registerCrossSection(one('exp-12', 'expressway', 4));
    net.registerCrossSection(one('ramp-12', 'ramp', 4));
    expect(() => net.registerCrossSection(one('exp-10', 'expressway', 3))).toThrow(/4 m 的整数倍/);
    expect(() => net.registerCrossSection(one('ramp-10', 'ramp', 3))).toThrow(/4 m 的整数倍/);
    // 支路、双向快速路仍要整格
    expect(() => net.registerCrossSection(one('local-12', 'local', 4))).toThrow(/整数倍/);
    const twoWay = [barrier, shoulder(5), lane(3), { ...lane(3), direction: 'backward' as const }, barrier];
    expect(() => net.registerCrossSection({ ...one('exp2-12', 'expressway', 0), elements: twoWay })).toThrow(/整数倍/);
  });
  it('注册不是整格宽度的横断面会被拒绝', () => {
    const net = new RoadNetwork();
    const base = { name: '自定义', roadClass: 'local' as const, speedLimitKmh: 30 };
    expect(() =>
      net.registerCrossSection({ ...base, id: 'bad', elements: [{ kind: 'lane', direction: 'forward', use: 'car', width: 3.5 }] }),
    ).toThrow(/整数倍/);
    expect(() => net.registerCrossSection({ ...base, id: 'empty', elements: [] })).toThrow(/整数倍/);
    net.registerCrossSection({
      ...base,
      id: 'ok',
      elements: [
        { kind: 'sidewalk', width: 2.25 },
        { kind: 'lane', direction: 'forward', use: 'car', width: 3.5 },
        { kind: 'sidewalk', width: 2.25 },
      ],
    });
    expect(net.getCrossSection('ok')).toBeDefined();
  });
  it('元素偏移从左到右递增，覆盖 [-总宽/2, 总宽/2]', () => {
    for (const cs of BUILTIN_CROSS_SECTIONS) {
      const spans = elementSpans(cs);
      const half = totalWidth(cs) / 2;
      expect(spans[0]!.left).toBe(-half);
      expect(spans[spans.length - 1]!.right).toBe(half);
      for (let i = 1; i < spans.length; i++) expect(spans[i]!.left).toBe(spans[i - 1]!.right);
    }
  });
  it('车道编号只数车道元素；backward 在左（中国右侧通行）', () => {
    const lanes = laneInfos(byId['arterial-3board-6']!);
    expect(lanes.length).toBe(8);
    expect(lanes.map((l) => l.laneIndex)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    expect(lanes[0]!.use).toBe('bike');
    expect(lanes[0]!.direction).toBe('backward');
    expect(lanes[7]!.direction).toBe('forward');
    for (const l of lanes) expect(l.direction === 'forward' ? l.offset > 0 : l.offset < 0).toBe(true);
  });
  it('镜像：顺序反转、方向互换', () => {
    const m = mirroredElements(byId['local-oneway-2']!.elements);
    expect(m.filter((e) => e.kind === 'lane').every((e) => e.kind === 'lane' && e.direction === 'backward')).toBe(true);
  });
  it('高速公路单向幅：中央护栏 0.5、左侧路缘带 0.75、车道 3.75、硬路肩 2.5 / 2.75 / 3.0、土路肩 0.75，每幅 12 / 16 / 20 m（JTG B01-2014 表 4.0.4、4.0.5-1）', () => {
    const shoulders: Record<string, [number, number, number]> = {
      'highway-1way-2': [2, 2.5, 12],
      'highway-1way-3': [3, 2.75, 16],
      'highway-1way-4': [4, 3, 20],
    };
    for (const [id, [lanes, shoulder, width]] of Object.entries(shoulders)) {
      const cs = byId[id]!;
      expect(cs.roadClass).toBe('highway');
      expect(cs.speedLimitKmh).toBe(120);
      expect(defaultOtherSpeedLimit(cs)).toBe(100);
      expect(isSingleCarriageway(cs)).toBe(true);
      expect(isValidWidth(cs)).toBe(true);
      expect(totalWidth(cs)).toBe(width);
      expect(cs.elements).toEqual([
        { kind: 'median', style: 'barrier', width: 0.5 },
        { kind: 'median', style: 'paint', width: 0.75 },
        ...Array.from({ length: lanes }, () => ({ kind: 'lane', direction: 'forward', use: 'car', width: 3.75 })),
        { kind: 'median', style: 'paint', width: shoulder },
        { kind: 'median', style: 'barrier', width: 0.75 },
      ]);
    }
    expect(defaultOtherSpeedLimit(byId['expressway-1way-3']!)).toBeUndefined();
  });
});

/**
 * 从元素推出命名规则用到的事实。按规格表的现有命名：
 * "分隔带"只认绿化带；快速路、匝道的护栏不算，城市道路对向之间的护栏是"中央护栏"（expressway-6 的变体名是"6 车道"）；
 * 匝道本来就是单向的，不写"单行"（ramp-2 的变体名是"2 车道"）；城市道路没有非机动车道是"机非混行"。
 */
function namingFacts(cs: CrossSection): {
  motorLanes: number;
  oneway: boolean;
  center: boolean;
  side: boolean;
  barrier: boolean;
  mixed: boolean;
} {
  const els = cs.elements;
  const motor = els.filter((e) => e.kind === 'lane' && isMotorUse(e.use));
  const city = !isExpresswayOrHighway(cs.roadClass) && cs.roadClass !== 'ramp';
  const barrier =
    city && openedMedianRuns(els).some((r) => els.slice(r.first, r.last + 1).some((e) => e.kind === 'median' && e.style === 'barrier'));
  const mixed = city && !els.some((e) => e.kind === 'lane' && e.use === 'bike');
  let center = false;
  let side = false;
  els.forEach((e, i) => {
    if (e.kind !== 'median' || e.style !== 'green') return;
    const left = els.slice(0, i).reverse().find((x) => x.kind === 'lane');
    const right = els.slice(i + 1).find((x) => x.kind === 'lane');
    if (left?.kind !== 'lane' || right?.kind !== 'lane') return;
    const lm = isMotorUse(left.use);
    const rm = isMotorUse(right.use);
    if (lm && rm && left.direction !== right.direction) center = true;
    if (lm !== rm) side = true;
  });
  const directions = new Set(motor.map((e) => (e.kind === 'lane' ? e.direction : null)));
  const oneway = cs.roadClass !== 'ramp' && directions.size === 1;
  return { motorLanes: motor.length, oneway, center, side, barrier, mixed };
}

describe('RoadNetwork', () => {
  // 按场景拆成单独的用例：全部场景合在一条用例里，机器忙时会超过单条超时
  it.each(scenariosInTier(Object.keys(SCENARIOS) as ScenarioName[]))('%s：序列化往返一致；版本号；不含几何', (name) => {
    const net = buildScenario(name);
    const json = net.toJSON();
    expect(json.version).toBe(1);
    const back = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(json)));
    expect(back.toJSON()).toEqual(json);
    // 没有匝道的场景（旧存档、M4 存档的样子）不写 M5 的新字段
    if (!RAMP_SCENARIOS.has(name)) expect(JSON.stringify(json)).not.toMatch(/auxLanes|startShift|endShift/);
    expect(validateNetwork(back)).toEqual([]);
    // 存档带 id 计数器，读档后原样恢复
    expect(json.nextNodeId).toBe(net.peekNextNodeId());
    expect(json.nextSegmentId).toBe(net.peekNextSegmentId());
    expect(back.peekNextNodeId()).toBe(net.peekNextNodeId());
    expect(back.peekNextSegmentId()).toBe(net.peekNextSegmentId());
    // contentJSON 就是去掉计数器的 toJSON
    const { nextNodeId: _n, nextSegmentId: _s, nextGreenWaveId: _g, nextSplitLineId: _l, nextParcelMarkerId: _m, ...content } = json;
    expect(net.contentJSON()).toEqual(content);
  });

  it('删除最大 id 的路段 → 存档 → 读档 → 新建对象不会拿到被删除的 id', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0));
    addRoad(net, v(0, 50), v(100, 50));
    const maxSeg = Math.max(...net.segmentIds());
    const deadNodes = [net.getSegment(maxSeg)!.start, net.getSegment(maxSeg)!.end];
    const rm = planRemoveSegment(net, maxSeg);
    if (!rm.ok) throw new Error();
    net.applyChangeset(rm.changeset, 'forward');
    expect(net.getSegment(maxSeg)).toBeUndefined();
    const back = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON())));
    const r = addRoad(back, v(0, 100), v(100, 100));
    for (const id of r.newSegmentIds) expect(id).toBeGreaterThan(maxSeg);
    for (const id of [r.startNodeId, r.endNodeId]) {
      expect(deadNodes).not.toContain(id);
      expect(id).toBeGreaterThan(Math.max(...deadNodes));
    }
  });

  it('读档时计数器不小于"现有最大 id + 1"（兼容没有计数器字段或值过小的存档）', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0));
    addRoad(net, v(0, 50), v(100, 50));
    const content = net.contentJSON();
    const old = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(content)));
    expect(old.peekNextNodeId()).toBe(5);
    expect(old.peekNextSegmentId()).toBe(3);
    const tooSmall = RoadNetwork.fromJSON({ ...content, nextNodeId: 1, nextSegmentId: 1 });
    expect(tooSmall.peekNextNodeId()).toBe(5);
    expect(tooSmall.peekNextSegmentId()).toBe(3);
    const larger = RoadNetwork.fromJSON({ ...content, nextNodeId: 40, nextSegmentId: 30 });
    expect(larger.peekNextNodeId()).toBe(40);
    expect(larger.peekNextSegmentId()).toBe(30);
    expect(() => RoadNetwork.fromJSON({ ...content, nextNodeId: 'x' })).toThrow(/nextNodeId/);
  });

  it('旧存档里改过名的预设 id 读入时换成新 id', () => {
    const net = new RoadNetwork();
    // 多个旧 id 指向同一个新 id 时，反查取第一个（arterial-3board-6 对应 arterial-6）
    const newToOld = new Map<string, string>();
    for (const [o, n] of OLD_CROSS_SECTION_IDS) if (!newToOld.has(n)) newToOld.set(n, o);
    const ids = ['local-oneway-2', 'arterial-3board-6', 'collector-3board-4', 'arterial-4board-8', 'local-2'];
    ids.forEach((cs, i) => addRoad(net, v(0, i * 200), v(200, i * 200), { cs }));
    const saved = JSON.parse(JSON.stringify(net.toJSON())) as { segments: { crossSectionId: string }[] };
    for (const seg of saved.segments) seg.crossSectionId = newToOld.get(seg.crossSectionId) ?? seg.crossSectionId;
    expect(saved.segments.map((x) => x.crossSectionId).sort()).toEqual(['arterial-6', 'arterial-8', 'collector-4-sep', 'local-2', 'oneway-2']);
    const back = RoadNetwork.fromJSON(saved);
    expect(back.toJSON()).toEqual(net.toJSON());
    expect(back.toJSON().segments.map((x) => x.crossSectionId).sort()).toEqual([...ids].sort());
  });

  it('已删除的 arterial-2board-6 读入时换成同宽同车道数的 arterial-3board-6', () => {
    expect(BUILTIN_CROSS_SECTION_IDS.has('arterial-2board-6')).toBe(false);
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0), { cs: 'arterial-3board-6' });
    const saved = JSON.parse(JSON.stringify(net.toJSON())) as { segments: { crossSectionId: string }[] };
    saved.segments[0]!.crossSectionId = 'arterial-2board-6';
    const back = RoadNetwork.fromJSON(saved);
    expect(back.toJSON().segments[0]!.crossSectionId).toBe('arterial-3board-6');
    expect(back.toJSON()).toEqual(net.toJSON());
  });

  it('存档自己注册了 id 与旧预设 id 相同的横断面时，路段仍引用它', () => {
    const net = new RoadNetwork();
    const custom: CrossSection = {
      id: 'arterial-6',
      name: '自定义',
      roadClass: 'arterial',
      speedLimitKmh: 50,
      elements: [
        { kind: 'sidewalk', width: 2.25 },
        { kind: 'lane', direction: 'forward', use: 'car', width: 3.5 },
        { kind: 'sidewalk', width: 2.25 },
      ],
    };
    net.registerCrossSection(custom);
    addRoad(net, v(0, 0), v(200, 0), { cs: 'arterial-6' });
    const back = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON())));
    const seg = back.getSegment(back.segmentIds()[0]!)!;
    expect(seg.crossSectionId).toBe('arterial-6');
    expect(back.getCrossSection('arterial-6')!.name).toBe('自定义');
    expect(back.toJSON()).toEqual(net.toJSON());
  });

  it('非法存档报中文错误', () => {
    expect(() => RoadNetwork.fromJSON(null)).toThrow(/路网存档格式错误/);
    expect(() => RoadNetwork.fromJSON({ version: 99, crossSections: [], nodes: [], segments: [] })).toThrow(/版本/);
    expect(() =>
      RoadNetwork.fromJSON({
        version: 1,
        crossSections: [],
        nodes: [],
        segments: [{ id: 1, start: 1, end: 2, c1: { x: 0, y: 0 }, c2: { x: 0, y: 0 }, crossSectionId: 'local-2' }],
      }),
    ).toThrow(/端点节点不存在/);
  });

  it('applyChangeset 发出只含 id 和切分记录的变更事件', () => {
    const net = new RoadNetwork();
    const events: unknown[] = [];
    net.events.on('change', (e) => events.push(e));
    addRoad(net, v(0, 0), v(100, 0));
    expect(events).toEqual([
      { nodes: { added: [1, 2], removed: [], modified: [] }, segments: { added: [1], removed: [], modified: [] }, splits: [], merges: [] },
    ]);
  });

  it('过期的变更集被拒绝（不会破坏路网）', () => {
    const net = new RoadNetwork();
    const r = planRoad(net, v(0, 0), v(100, 0));
    if (!r.ok) throw new Error('规划失败');
    net.applyChangeset(r.changeset, 'forward');
    expect(() => net.applyChangeset(r.changeset, 'forward')).toThrow(/不一致/);
    net.applyChangeset(r.changeset, 'backward');
    expect(() => net.applyChangeset(r.changeset, 'backward')).toThrow(/不一致/);
  });

  it('空间索引：按包围盒查询路段', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(100, 0));
    addRoad(net, v(1000, 1000), v(1100, 1000));
    expect(net.querySegments({ minX: 40, minY: -5, maxX: 60, maxY: 5 })).toEqual([1]);
    expect(net.querySegments({ minX: 1040, minY: 990, maxX: 1060, maxY: 1010 })).toEqual([2]);
    expect(net.querySegments({ minX: 500, minY: 500, maxX: 510, maxY: 510 })).toEqual([]);
  });
});

describe('撤销 / 重做', () => {
  it('执行 → 撤销后路网内容与执行前完全相同；重做后与执行后完全相同；计数器不回退', () => {
    const net = new RoadNetwork();
    const undo = new UndoStack(net);
    const snaps = [JSON.stringify(net.contentJSON())];
    const steps: [number, number, number, number][] = [
      [-100, 0, 100, 0],
      [0, -100, 0, 100],
      [-100, 50, 100, 50],
      [50, -100, 50, 100],
    ];
    for (const [x0, y0, x1, y1] of steps) {
      const r = planRoad(net, v(x0, y0), v(x1, y1));
      if (!r.ok) throw new Error(r.errors.join());
      undo.execute('修路', r.changeset);
      snaps.push(JSON.stringify(net.contentJSON()));
    }
    const rm = planRemoveSegment(net, net.segmentIds()[3]!);
    if (!rm.ok) throw new Error();
    undo.execute('删除路段', rm.changeset);
    snaps.push(JSON.stringify(net.contentJSON()));
    const peakNode = net.peekNextNodeId();
    const peakSeg = net.peekNextSegmentId();
    for (let k = snaps.length - 2; k >= 0; k--) {
      expect(undo.undo()).toBe(true);
      expect(JSON.stringify(net.contentJSON())).toBe(snaps[k]);
      expect(validateNetwork(net)).toEqual([]);
      // 撤销不回退 id 计数器（toJSON 里的计数器也一样）
      expect(net.peekNextNodeId()).toBe(peakNode);
      expect(net.peekNextSegmentId()).toBe(peakSeg);
      expect(net.toJSON().nextSegmentId).toBe(peakSeg);
    }
    expect(undo.undo()).toBe(false);
    for (let k = 1; k < snaps.length; k++) {
      expect(undo.redo()).toBe(true);
      expect(JSON.stringify(net.contentJSON())).toBe(snaps[k]);
    }
    expect(undo.redo()).toBe(false);
  });

  it('id 永不复用：撤销后再做新操作，新对象用新 id', () => {
    const net = new RoadNetwork();
    const undo = new UndoStack(net);
    const r1 = planRoad(net, v(0, 0), v(100, 0));
    if (!r1.ok) throw new Error();
    undo.execute('修路', r1.changeset);
    undo.undo();
    const r2 = planRoad(net, v(0, 50), v(100, 50));
    if (!r2.ok) throw new Error();
    undo.execute('修路', r2.changeset);
    expect(net.segmentIds()).toEqual([2]);
    expect(net.nodeIds()).toEqual([3, 4]);
    expect(undo.canRedo).toBe(false);
  });

  it('带标签、canUndo / canRedo、变更事件、上限 200', () => {
    const net = new RoadNetwork();
    const undo = new UndoStack(net);
    const states: { canUndo: boolean; canRedo: boolean; undoLabel: string | null }[] = [];
    undo.events.on('change', (s) => states.push(s));
    for (let i = 0; i < UNDO_LIMIT + 5; i++) {
      const r = planRoad(net, v(0, i * 35 - 3900), v(100, i * 35 - 3900), { cs: 'local-2' });
      if (!r.ok) throw new Error(r.errors.join());
      undo.execute(`修路 ${i}`, r.changeset);
    }
    expect(undo.state().undoLabel).toBe(`修路 ${UNDO_LIMIT + 4}`);
    undo.undo();
    expect(states[states.length - 1]).toMatchObject({ canUndo: true, canRedo: true, undoLabel: `修路 ${UNDO_LIMIT + 3}` });
    expect(undo.state().redoLabel).toBe(`修路 ${UNDO_LIMIT + 4}`);
    // 栈只留最近 UNDO_LIMIT 条：已撤销 1 条，再撤销到底
    let steps = 1;
    while (undo.undo()) steps++;
    expect(steps).toBe(UNDO_LIMIT);
  });
});
