import { describe, expect, it } from 'vitest';
import { elementSpans, laneInfos, sameElements, totalWidth } from './crossSections';
import { RoadNetwork } from './RoadNetwork';
import { auxWidthAt, endElements, segmentProfile, segmentProfileLenient, sideExtentsAt } from './segmentProfile';
import type { AuxLane, CrossSection, RoadSegment } from './types';

const net = new RoadNetwork();
const cs = net.getCrossSection('expressway-1way-3')!;

function seg(auxLanes?: AuxLane[]): RoadSegment {
  return { id: 1, start: 1, end: 2, c1: { x: 0, y: 0 }, c2: { x: 0, y: 0 }, crossSectionId: cs.id, auxLanes };
}

describe('有效横断面', () => {
  it('没有机动车道的横断面加附加车道：segmentProfile 抛错，segmentProfileLenient 只取基本横断面', () => {
    const own = new RoadNetwork();
    const noMotor: CrossSection = {
      id: 'test-no-motor',
      roadClass: 'local',
      name: '只有人行道',
      speedLimitKmh: 30,
      elements: [
        { kind: 'sidewalk', width: 3 },
        { kind: 'lane', direction: 'forward', use: 'bike', width: 2 },
        { kind: 'sidewalk', width: 3 },
      ],
    };
    own.registerCrossSection(noMotor);
    const s: RoadSegment = { ...seg([{ width: 4, startTaper: 80 }]), crossSectionId: noMotor.id };
    expect(() => segmentProfile(own, s)).toThrow();
    const p = segmentProfileLenient(own, s);
    expect(p.lanes).toEqual(laneInfos(noMotor));
    expect(p.firstAuxLane).toBe(p.lanes.length);
  });

  it('没有附加车道：与 cs.elements、elementSpans、laneInfos 逐位相同', () => {
    for (const s of [seg(), seg([])]) {
      const p = segmentProfile(net, s);
      expect(p.base).toBe(cs);
      expect(p.elements).toBe(cs.elements);
      expect(p.spans).toEqual(elementSpans(cs));
      expect(p.lanes).toEqual(laneInfos(cs));
      expect(p.firstAuxLane).toBe(3);
    }
  });

  it('附加车道插在最右侧机动车道之后、右路肩之前；基本元素位置不变，右侧元素右移满宽', () => {
    const p = segmentProfile(net, seg([{ width: 4, startTaper: 80 }]));
    const base = elementSpans(cs);
    // 护栏 0.5、路缘带 0.75、3 条车道、附加车道、路肩 3、护栏 0.5
    expect(p.elements.length).toBe(cs.elements.length + 1);
    expect(p.elements[5]).toEqual({ kind: 'lane', direction: 'forward', use: 'car', width: 4 });
    expect(p.elements[6]).toBe(cs.elements[5]);
    for (let i = 0; i < 5; i++) expect(p.spans[i]).toEqual(base[i]);
    expect(p.spans[0]!.left).toBe(-totalWidth(cs) / 2);
    expect(p.spans[5]).toMatchObject({ elementIndex: 5, left: base[4]!.right, right: base[4]!.right + 4 });
    expect(p.spans[6]).toMatchObject({ elementIndex: 6, left: base[5]!.left + 4, right: base[5]!.right + 4 });
    expect(p.spans[7]).toMatchObject({ elementIndex: 7, left: base[6]!.left + 4, right: base[6]!.right + 4 });
    for (let i = 1; i < p.spans.length; i++) expect(p.spans[i]!.left).toBe(p.spans[i - 1]!.right);
  });

  it('车道：基本车道编号和位置不变，附加车道编号 = 基本车道数 + k', () => {
    const p = segmentProfile(net, seg([{ width: 4, endTaper: 70 }, { width: 3.5 }]));
    const base = laneInfos(cs);
    expect(p.firstAuxLane).toBe(3);
    expect(p.lanes.map((l) => l.laneIndex)).toEqual([0, 1, 2, 3, 4]);
    for (let i = 0; i < 3; i++) expect(p.lanes[i]).toEqual(base[i]);
    const right = base[2]!.right;
    expect(p.lanes[3]).toEqual({
      laneIndex: 3,
      elementIndex: 5,
      direction: 'forward',
      use: 'car',
      width: 4,
      offset: right + 2,
      left: right,
      right: right + 4,
    });
    expect(p.lanes[4]).toMatchObject({ laneIndex: 4, elementIndex: 6, width: 3.5, left: right + 4, right: right + 7.5 });
    for (const l of p.lanes) expect(p.elements[l.elementIndex]!.kind).toBe('lane');
  });

  it('左侧有机动车道以外的车道时，附加车道仍插在最右侧机动车道之后', () => {
    const local = net.getCrossSection('local-oneway-2')!;
    const p = segmentProfile(net, { ...seg([{ width: 3.5 }]), crossSectionId: local.id });
    // 人行道、2 条车道、附加车道、非机动车道、人行道
    expect(p.elements.map((e) => (e.kind === 'lane' ? e.use : e.kind))).toEqual(['sidewalk', 'car', 'car', 'car', 'bike', 'sidewalk']);
    expect(p.lanes.map((l) => [l.laneIndex, l.elementIndex])).toEqual([
      [0, 1],
      [1, 2],
      [2, 4],
      [3, 3],
    ]);
  });
});

describe('附加车道宽度', () => {
  const L = 300;
  it('没有渐变段时全程满宽', () => {
    const a: AuxLane = { width: 4 };
    for (const s of [0, 1, 150, 299, 300]) expect(auxWidthAt(a, s, L)).toBe(4);
  });

  it('起点渐变：起点宽度为 0，渐变段内线性增加，之后满宽', () => {
    const a: AuxLane = { width: 4, startTaper: 80 };
    expect(auxWidthAt(a, 0, L)).toBe(0);
    expect(auxWidthAt(a, 20, L)).toBe(1);
    expect(auxWidthAt(a, 40, L)).toBe(2);
    expect(auxWidthAt(a, 80, L)).toBe(4);
    expect(auxWidthAt(a, 200, L)).toBe(4);
    expect(auxWidthAt(a, L, L)).toBe(4);
  });

  it('终点渐变：终点宽度为 0', () => {
    const a: AuxLane = { width: 3.5, endTaper: 70 };
    expect(auxWidthAt(a, 0, L)).toBe(3.5);
    expect(auxWidthAt(a, L - 70, L)).toBe(3.5);
    expect(auxWidthAt(a, L - 35, L)).toBe(1.75);
    expect(auxWidthAt(a, L, L)).toBe(0);
  });

  it('两端都渐变；弧长截到 [0, 长度]', () => {
    const a: AuxLane = { width: 4, startTaper: 40, endTaper: 40 };
    expect(auxWidthAt(a, 0, 100)).toBe(0);
    expect(auxWidthAt(a, 50, 100)).toBe(4);
    expect(auxWidthAt(a, 100, 100)).toBe(0);
    expect(auxWidthAt(a, -5, 100)).toBe(0);
    expect(auxWidthAt(a, 120, 100)).toBe(0);
    // 两段渐变重叠时取较小值
    expect(auxWidthAt({ width: 4, startTaper: 80, endTaper: 80 }, 30, 100)).toBe(1.5);
  });

  it('外缘：左侧恒为基本总宽一半，右侧加上附加车道当前宽度', () => {
    const plain = seg();
    const p0 = segmentProfile(net, plain);
    expect(sideExtentsAt(p0, plain, 50, L)).toEqual({ left: 8, right: 8 });
    const s = seg([{ width: 4, startTaper: 80 }]);
    const p = segmentProfile(net, s);
    expect(sideExtentsAt(p, s, 0, L)).toEqual({ left: 8, right: 8 });
    expect(sideExtentsAt(p, s, 40, L)).toEqual({ left: 8, right: 10 });
    expect(sideExtentsAt(p, s, 150, L)).toEqual({ left: 8, right: 12 });
    expect(sideExtentsAt(p, s, L, L)).toEqual({ left: 8, right: 12 });
  });
});

describe('端部元素', () => {
  it('没有附加车道：与横断面元素相同', () => {
    const s = seg();
    const p = segmentProfile(net, s);
    for (const end of ['start', 'end'] as const) expect(sameElements(endElements(p, s, end), cs.elements)).toBe(true);
  });

  it('渐变到 0 的一端去掉附加车道，满宽的一端保留', () => {
    const s = seg([{ width: 4, startTaper: 80 }]);
    const p = segmentProfile(net, s);
    expect(sameElements(endElements(p, s, 'start'), cs.elements)).toBe(true);
    expect(sameElements(endElements(p, s, 'end'), p.elements)).toBe(true);
    const e = seg([{ width: 4, endTaper: 70 }]);
    const pe = segmentProfile(net, e);
    expect(sameElements(endElements(pe, e, 'start'), pe.elements)).toBe(true);
    expect(sameElements(endElements(pe, e, 'end'), cs.elements)).toBe(true);
  });

  it('两条附加车道只去掉在这一端渐变的那条', () => {
    const s = seg([{ width: 4 }, { width: 3.5, startTaper: 60 }]);
    const p = segmentProfile(net, s);
    const start = endElements(p, s, 'start');
    expect(start.length).toBe(cs.elements.length + 1);
    expect(start[5]).toEqual({ kind: 'lane', direction: 'forward', use: 'car', width: 4 });
    expect(endElements(p, s, 'end').length).toBe(cs.elements.length + 2);
  });
});
