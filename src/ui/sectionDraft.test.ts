import { describe, expect, it } from 'vitest';
import { crossSectionProblems, rejectProblems } from '../core/network/customSection';
import { BUILTIN_CROSS_SECTIONS, totalWidth } from '../core/network/crossSections';
import { type SectionDraft, insertNewPart, insertPart, insertSpot, moveElement, padTarget, padToWholeCell, removeElement, stepWidth, toCrossSection } from './sectionDraft';

const base: SectionDraft = {
  name: '测试',
  roadClass: 'collector',
  speedLimitKmh: 40,
  elements: [
    { kind: 'sidewalk', width: 2 },
    { kind: 'lane', direction: 'backward', use: 'car', width: 3.5 },
    { kind: 'lane', direction: 'forward', use: 'car', width: 3.5 },
    { kind: 'sidewalk', width: 2 },
  ],
};

/** 内置预设 collector-4：24 m 单幅次干路，双向都有机动车道和两侧人行道。 */
const collector4: SectionDraft = BUILTIN_CROSS_SECTIONS.find((c) => c.id === 'collector-4')!;

describe('横断面草稿操作', () => {
  it('新车道方向取左边最近一条车道的方向，左边没有车道时为正向', () => {
    const after = insertPart(base, 2, 'car').elements[2]!;
    expect(after).toMatchObject({ kind: 'lane', direction: 'backward', use: 'car' });
    expect(insertPart(base, 0, 'bus').elements[0]).toMatchObject({ kind: 'lane', direction: 'forward', use: 'bus' });
  });

  it('没选中时新车道插在同向车道外侧、人行道内侧，分隔带插在两向车道之间', () => {
    expect(insertSpot(collector4, 'car')).toEqual({ index: 6, direction: 'forward' });
    expect(insertSpot(collector4, 'bus')).toEqual({ index: 6, direction: 'forward' });
    expect(insertSpot(collector4, 'bike')).toEqual({ index: 7, direction: 'forward' });
    expect(insertSpot(collector4, 'green')).toEqual({ index: 4 });
  });

  it('没选中时人行道加在最右侧，右端已经是人行道时加宽那一段', () => {
    const widened = insertNewPart(collector4, 'sidewalk');
    expect(widened.draft.elements).toHaveLength(collector4.elements.length);
    expect(widened.draft.elements[widened.index]).toMatchObject({ kind: 'sidewalk', width: 4.5 });

    const noSidewalk: SectionDraft = { ...collector4, elements: collector4.elements.slice(0, 7) };
    const appended = insertNewPart(noSidewalk, 'sidewalk');
    expect(appended.index).toBe(7);
    expect(appended.draft.elements[7]).toMatchObject({ kind: 'sidewalk', width: 2 });
  });

  it('没选中时加各种元件不会报位置类红色，只剩红线不是整格', () => {
    for (const kind of ['car', 'bus', 'bike', 'green', 'barrier', 'paint', 'sidewalk'] as const) {
      const { draft } = insertNewPart(collector4, kind);
      const messages = rejectProblems(crossSectionProblems(toCrossSection(draft, 'x'))).map((p) => p.message);
      expect(messages.every((m) => m.startsWith('红线宽度'))).toBe(true);
    }
  });

  it('同向只有别的车道时：机动车道贴内侧、非机动车道贴外侧', () => {
    const forwardBikeOnly: SectionDraft = {
      ...collector4,
      elements: [
        { kind: 'sidewalk', width: 4 },
        { kind: 'lane', direction: 'backward', use: 'car', width: 3.5 },
        { kind: 'lane', direction: 'forward', use: 'bike', width: 2.5 },
        { kind: 'sidewalk', width: 6 },
      ],
    };
    expect(insertSpot(forwardBikeOnly, 'car')).toEqual({ index: 2, direction: 'forward' });

    const backwardBikeOnly: SectionDraft = {
      ...collector4,
      elements: [
        { kind: 'sidewalk', width: 4 },
        { kind: 'lane', direction: 'backward', use: 'bike', width: 2.5 },
        { kind: 'sidewalk', width: 6 },
      ],
    };
    expect(insertSpot(backwardBikeOnly, 'car')).toEqual({ index: 2, direction: 'backward' });
  });

  it('单向横断面加分隔带放在车道外侧（正向在右、反向在左）', () => {
    const oneway: SectionDraft = {
      ...collector4,
      elements: [
        { kind: 'sidewalk', width: 3 },
        { kind: 'lane', direction: 'forward', use: 'bike', width: 2.5 },
        { kind: 'lane', direction: 'forward', use: 'car', width: 3.5 },
        { kind: 'sidewalk', width: 3 },
      ],
    };
    expect(insertSpot(oneway, 'green')).toEqual({ index: 3 });

    const backwardOnly: SectionDraft = {
      ...collector4,
      elements: [
        { kind: 'sidewalk', width: 2 },
        { kind: 'lane', direction: 'backward', use: 'bike', width: 2.5 },
        { kind: 'lane', direction: 'backward', use: 'car', width: 3.5 },
        { kind: 'sidewalk', width: 2 },
      ],
    };
    expect(insertSpot(backwardOnly, 'green')).toEqual({ index: 1 });
  });

  it('全是反向车道时新车道加在左侧、方向反向', () => {
    const backwardOnly: SectionDraft = {
      ...collector4,
      elements: [
        { kind: 'sidewalk', width: 2 },
        { kind: 'lane', direction: 'backward', use: 'bike', width: 2.5 },
        { kind: 'lane', direction: 'backward', use: 'car', width: 3.5 },
        { kind: 'lane', direction: 'backward', use: 'car', width: 3.5 },
        { kind: 'sidewalk', width: 2 },
      ],
    };
    expect(insertSpot(backwardOnly, 'car')).toEqual({ index: 2, direction: 'backward' });
    expect(insertSpot(backwardOnly, 'bike')).toEqual({ index: 1, direction: 'backward' });
  });

  it('不改传入的草稿', () => {
    const copy = JSON.stringify(base);
    insertPart(base, 1, 'green');
    removeElement(base, 0);
    moveElement(base, 0, 1);
    stepWidth(base, 1, 1);
    expect(JSON.stringify(base)).toBe(copy);
  });

  it('挪到边上不动；宽度加减一步 0.25 m，最小 0.25 m', () => {
    expect(moveElement(base, 0, -1)).toBe(base);
    expect(moveElement(base, 0, 1).elements[1]!.kind).toBe('sidewalk');
    expect(stepWidth(base, 0, 1).elements[0]!.width).toBe(2.25);
    const thin = { ...base, elements: [{ kind: 'sidewalk', width: 0.25 } as const] };
    expect(stepWidth(thin, 0, -1).elements[0]!.width).toBe(0.25);
  });

  it('补到整格：加宽最宽的非车道元素，红线正好整格；已是整格时不动', () => {
    expect(totalWidth(toCrossSection(base, 'x'))).toBe(11);
    expect(padTarget(base)).toBe(0);
    const padded = padToWholeCell(base, padTarget(base));
    expect(totalWidth(toCrossSection(padded, 'x'))).toBe(16);
    expect(rejectProblems(crossSectionProblems(toCrossSection(padded, 'x')))).toEqual([]);
    expect(padToWholeCell(padded, 0)).toBe(padded);
  });
});
