import { describe, expect, it } from 'vitest';
import { buildScenario } from '../testing/scenarios';
import { junctionControlData } from '../geometry/junctionControl';
describe('探索', () => {
  it('场景', () => {
    const net = buildScenario('expresswayAtGrade');
    process.stderr.write(JSON.stringify(net.segmentIds().map((id) => [id, net.getSegment(id)!.crossSectionId.slice(0, 40)])) + '\n');
    expect(junctionControlData).toBeDefined();
  });
});
