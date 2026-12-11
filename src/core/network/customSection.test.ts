import { describe, expect, it } from 'vitest';
import { compileNetwork } from '../../sim/graph/testing';
import { addRoad, v } from '../testing/scenarios';
import { RoadNetwork } from './RoadNetwork';
import { crossSectionProblems, nextCustomSectionId, rejectProblems, sectionEditProblem } from './customSection';
import type { CrossSection, CrossSectionElement } from './types';

const lane = (direction: 'forward' | 'backward', width = 3.5, use: 'car' | 'bus' | 'bike' = 'car'): CrossSectionElement => ({ kind: 'lane', direction, use, width });
const side = (width: number): CrossSectionElement => ({ kind: 'sidewalk', width });
const green = (width: number): CrossSectionElement => ({ kind: 'median', style: 'green', width });
const paint = (width: number): CrossSectionElement => ({ kind: 'median', style: 'paint', width });
const barrier = (width: number): CrossSectionElement => ({ kind: 'median', style: 'barrier', width });

function section(elements: CrossSectionElement[], over: Partial<CrossSection> = {}): CrossSection {
  return { id: 'custom-1', name: '测试', roadClass: 'collector', speedLimitKmh: 50, elements, ...over };
}

/** 16 m 二车道支路：人行道 2 + 车道 3.5 × 2 + 非机动车道 2.5 × 2 的拼法。 */
const local16 = [side(2), lane('backward', 2.5, 'bike'), lane('backward'), lane('forward'), lane('forward', 2.5, 'bike'), side(2)];
const messages = (cs: CrossSection, level: 'reject' | 'advise') => crossSectionProblems(cs).filter((p) => p.level === level).map((p) => p.message);

describe('自定义横断面检查', () => {
  it('合规的横断面没有问题', () => {
    expect(crossSectionProblems(section(local16, { roadClass: 'local', speedLimitKmh: 30 }))).toEqual([]);
  });

  it('红线不是整格：拒绝并写出加多少、减多少', () => {
    const cs = section([...local16.slice(0, 5), side(1.5)], { roadClass: 'local' });
    expect(messages(cs, 'reject')).toEqual(['红线宽度 15.5 m 不是 8 m 的整数倍：再加 0.5 m 到 2 格，或减 7.5 m 到 1 格']);
  });

  it('红线不到一格时只写加多少', () => {
    expect(messages(section([lane('forward'), side(1.5)]), 'reject')).toEqual(['红线宽度 5 m 不是 8 m 的整数倍：再加 3 m 到 1 格']);
  });

  it('拒绝：没有机动车道、方向交错、人行道不在最外侧、车道过窄、快速路等级', () => {
    expect(messages(section([side(4), lane('forward', 3.5, 'bike'), side(4)], { roadClass: 'local' }), 'reject')).toContain('至少要有一条机动车道');
    expect(messages(section([lane('forward'), lane('backward'), lane('forward'), lane('backward')]), 'reject')).toContain('反向车道必须都在正向车道的左边（面向起点到终点看）');
    expect(messages(section([side(2), lane('forward'), side(2), lane('forward'), side(2)]), 'reject')).toContain('人行道只能在横断面最外侧');
    expect(messages(section([lane('forward', 2.5), lane('forward', 3.5, 'bike'), side(2)], { roadClass: 'local' }), 'reject')).toContain('机动车道 2.5 m 放不下大型车，至少 2.75 m');
    expect(messages(section(local16, { speedLimitKmh: 0 }), 'reject')).toEqual(['限速 0 km/h 超出 10～120 km/h']);
    expect(messages(section(local16, { roadClass: 'expressway' }), 'reject')).toContain('自定义横断面只能是支路、次干路或主干路');
  });

  it('最外侧连续几段人行道合规（编辑器在已有的人行道外侧再加一段）', () => {
    expect(rejectProblems(crossSectionProblems(section([side(2), side(2), lane('backward'), lane('forward'), side(5)])))).toEqual([]);
    expect(rejectProblems(crossSectionProblems(section([side(2), lane('backward'), lane('forward'), side(2), side(5)])))).toEqual([]);
  });

  it('车道窄于规范只建议不拒绝：60 km/h 以下 3.5 m，以上 3.75 m', () => {
    const cs = section([side(4.75), lane('backward', 3.25), lane('forward', 3.25), side(4.75)], { roadClass: 'local', speedLimitKmh: 40 });
    expect(rejectProblems(crossSectionProblems(cs))).toEqual([]);
    expect(messages(cs, 'advise')).toHaveLength(2);
    expect(messages(cs, 'advise')[0]).toContain('规范最小 3.5 m');
    expect(messages({ ...cs, speedLimitKmh: 80 }, 'advise')[0]).toContain('规范最小 3.75 m');
  });

  it('非机动车道：与机动车道合并设置小于 2.5 m、分隔带隔开小于 3.5 m 都建议', () => {
    const merged = section([side(2), lane('backward', 2, 'bike'), lane('backward'), lane('forward'), lane('forward', 2, 'bike'), side(2)], { roadClass: 'local', speedLimitKmh: 30 });
    expect(messages(merged, 'advise')).toHaveLength(2);
    expect(messages(merged, 'advise')[0]).toContain('合并设置时不应小于 2.5 m');
    const divided = section([side(3), lane('backward', 3, 'bike'), paint(0.25), green(1.5), paint(0.25), lane('backward'), lane('forward'), paint(0.25), green(1.5), paint(0.25), lane('forward', 3, 'bike'), side(3)]);
    expect(messages(divided, 'advise')[0]).toContain('分隔带隔开时单向不宜小于 3.5 m');
  });

  it('路缘带按设计速度检查，主干路没有分隔带时建议', () => {
    const cs = section([side(3), lane('backward'), paint(0.25), barrier(0.5), paint(0.25), lane('forward'), side(3)], { roadClass: 'arterial', speedLimitKmh: 60 });
    expect(messages(cs, 'advise').filter((m) => m.startsWith('路缘带'))).toHaveLength(2);
    expect(messages(section(local16, { roadClass: 'arterial' }), 'advise').some((m) => m.includes('三幅路或四幅路'))).toBe(true);
  });
});

describe('自定义横断面注册', () => {
  it('id 取已有最大号加 1，重复注册和不合格都拒绝', () => {
    const net = new RoadNetwork();
    expect(net.nextCustomSectionId()).toBe('custom-1');
    net.registerCrossSection(section(local16, { roadClass: 'local' }));
    expect(net.nextCustomSectionId()).toBe('custom-2');
    expect(nextCustomSectionId(['custom-7', 'custom-2', 'local-2'])).toBe('custom-8');
    expect(() => net.registerCrossSection(section(local16, { roadClass: 'local' }))).toThrow(/已存在/);
    expect(() => net.registerCrossSection(section([lane('forward')], { id: 'custom-2' }))).toThrow(/不合格/);
  });

  it('存档往返保留自定义横断面', () => {
    const net = new RoadNetwork();
    net.registerCrossSection(section(local16, { roadClass: 'local' }));
    addRoad(net, v(0, 0), v(100, 0), { cs: 'custom-1' });
    const back = RoadNetwork.fromJSON(JSON.parse(JSON.stringify(net.toJSON())));
    expect(back.getCrossSection('custom-1')?.elements).toEqual(local16);
  });

  // 守的是：自定义元素排布（非对称人行道、公交专用道、中央护栏、单向）建出的路和 T 形路口，车道图能编译
  it.each([
    ['非对称', [side(1.5), lane('backward', 3.5), lane('forward', 3.5), lane('forward', 2.5, 'bike'), side(5)], 'local'],
    ['含公交专用道和中央护栏', [side(5), lane('backward', 2.5, 'bike'), paint(0.25), green(1), paint(0.25), lane('backward', 3.5, 'bus'), lane('backward'), lane('backward'), paint(0.25), barrier(0.5), paint(0.25), lane('forward'), lane('forward'), lane('forward', 3.5, 'bus'), paint(0.25), green(1), paint(0.25), lane('forward', 2.5, 'bike'), side(5)], 'arterial'],
    ['单行', [side(3), lane('forward'), lane('forward'), lane('forward', 3, 'bike'), side(3)], 'local'],
  ] as const)('%s的横断面能建路、接路口并编译车道图', (_name, elements, roadClass) => {
    const net = new RoadNetwork();
    const cs = section([...elements], { roadClass, speedLimitKmh: 40 });
    expect(rejectProblems(crossSectionProblems(cs))).toEqual([]);
    net.registerCrossSection(cs);
    addRoad(net, v(-150, 0), v(150, 0), { cs: 'custom-1' });
    addRoad(net, v(0, -150), v(0, 0), { cs: 'custom-1' });
    expect(compileNetwork(net).g.laneEdgeCount).toBeGreaterThan(0);
  });
});

describe('改横断面的入口限制', () => {
  it('普通城市道路能改；环道、主辅路主幅、组合横断面和快速路不能改', () => {
    expect(sectionEditProblem(section(local16))).toBeNull();
    expect(sectionEditProblem(section(local16, { id: 'ring-1' }))).toBe('环道的横断面不能改');
    expect(sectionEditProblem(section(local16, { id: 'mainside:arterial-4board-6' }))).toBe('主辅路的主幅不能直接改横断面，先「分开」');
    expect(sectionEditProblem(section(local16, { id: 'combo:1' }))).toBe('主辅路不能直接改横断面，先「分开」');
    expect(sectionEditProblem(section(local16, { roadClass: 'ramp' }))).toBe('快速路、高速和匝道不能改横断面');
  });
});
