import { describe, expect, it } from 'vitest';
import { isSpeedStepNode, planMergeSpeedStep } from './mergeSpeedStep';
import { planMoveNode } from './moveNode';
import { buildNet } from './rampTesting';
import { mergeSeams } from './seamCleanup';
import { isEmptyChangeset } from '../commands/Changeset';
import { validateNetwork } from './validate';

const line = (speeds: [number | undefined, number | undefined], nodeExtra = {}) =>
  buildNet(
    { 1: { x: 0, y: 0 }, 2: { x: 100, y: 0 }, 3: { x: 200, y: 0 } },
    [
      { id: 1, from: 1, to: 2, cs: 'local-2', ...(speeds[0] ? { extra: { speedLimitKmh: speeds[0] } } : {}) },
      { id: 2, from: 2, to: 3, cs: 'local-2', ...(speeds[1] ? { extra: { speedLimitKmh: speeds[1] } } : {}) },
    ],
    { 2: nodeExtra },
  );

describe('逐级限速节点', () => {
  it('限速不同的延续节点是限速点，可以拖，结果合法', () => {
    const net = line([40, 30]);
    expect(isSpeedStepNode(net, 2)).toBe(true);
    const r = planMoveNode(net, { nodeId: 2, position: { x: 130, y: 0 } });
    if (!r.ok) throw new Error(r.errors.join());
    net.applyChangeset(r.changeset, 'forward');
    expect(validateNetwork(net)).toEqual([]);
  });

  it('删掉限速点：两段合成一段，限速取较低的', () => {
    const net = line([40, 30]);
    const r = planMergeSpeedStep(net, 2);
    if (!r.ok) throw new Error(r.errors.join());
    net.applyChangeset(r.changeset, 'forward');
    expect(net.getNode(2)).toBeUndefined();
    expect(net.getSegment(r.segmentId)!.speedLimitKmh).toBe(30);
    expect(validateNetwork(net)).toEqual([]);
  });

  it('限速相同的节点不是限速点', () => {
    expect(planMergeSpeedStep(line([40, 40]), 2).ok).toBe(false);
  });

  it('接缝合并不合掉限速点', () => {
    const net = line([40, 30]);
    expect(isEmptyChangeset(mergeSeams(net, [2], net.peekNextSegmentId()))).toBe(true);
  });

  it('接缝合并不合掉掉头开口、路段人行横道', () => {
    for (const extra of [{ uturnOpening: { from: [1] } }, { midCrossing: { control: 'zebra' } }]) {
      const net = line([undefined, undefined], extra);
      expect(isEmptyChangeset(mergeSeams(net, [2], net.peekNextSegmentId()))).toBe(true);
    }
  });
});
