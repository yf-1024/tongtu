import { Group } from 'three';
import { describe, expect, it } from 'vitest';
import type { Changeset } from '../core/commands/Changeset';
import { GeometryCache } from '../core/geometry/GeometryCache';
import { RoadNetwork } from '../core/network/RoadNetwork';
import { addRoad, v } from '../core/testing/scenarios';
import { RoadEditor } from './RoadEditor';
import type { EditorContext, ProfileUi } from './EditorContext';

// 纵断面图上拖变坡点：预览、松手提交、规划不通过时的提示。

/** 中间节点（200, 0）把一条直路分成两段，选中后路链有 3 个节点。 */
function setup() {
  const net = new RoadNetwork();
  addRoad(net, v(0, 0), v(200, 0), { cs: 'local-2' });
  addRoad(net, v(200, 0), v(400, 0), { cs: 'local-2', mergeSeams: false });
  const seed = net.segmentIds()[0]!;
  const middle = net.getSegment(seed)!.end;
  let revision = 0;
  const profiles: (ProfileUi | null)[] = [];
  const executed: Changeset[] = [];
  const errors: string[] = [];
  const reveals: unknown[] = [];
  const editor = {
    network: net,
    geometry: new GeometryCache(net),
    get revision() {
      return revision;
    },
    execute(_label: string, cs: Changeset) {
      net.applyChangeset(cs, 'forward');
      executed.push(cs);
      revision++;
    },
    notify(text: string, tone?: string) {
      if (tone === 'error') errors.push(text);
    },
    showProfile: (p: ProfileUi | null) => profiles.push(p),
    showLabel() {},
    hideLabel() {},
    setHint() {},
    reveal: (points: unknown) => reveals.push(points),
  } as unknown as EditorContext;
  const tool = new RoadEditor(editor, () => {});
  tool.activate({ overlay: new Group(), pickGround: (x, y) => ({ x, y }), pickAboveGround: (x, y) => ({ x, y }) });
  tool.select(seed);
  tool.update();
  return { net, tool, middle, profiles, executed, errors, reveals, last: () => profiles[profiles.length - 1] };
}

describe('RoadEditor 纵断面图拖变坡点', () => {
  it('选中路后发布可编辑的纵断面图，并请镜头避让一次', () => {
    const t = setup();
    expect(t.last()?.editable).toBe(true);
    expect(t.last()?.data.nodes).toHaveLength(3);
    t.tool.update();
    expect(t.reveals).toHaveLength(1);
    expect((t.reveals[0] as { x: number }[])[0]!.x).toBeCloseTo(100);
  });

  it('拖动中预览新高程，路网不变；松手提交一次改高度', () => {
    const t = setup();
    t.tool.previewProfileNode(t.middle, 3);
    expect(t.last()?.error).toBeNull();
    expect(t.last()?.selectedNode).toBe(t.middle);
    const node = t.last()!.data.nodes.find((n) => n.nodeId === t.middle)!;
    expect(node.elevation).toBeCloseTo(3, 1);
    expect(t.net.getNode(t.middle)!.elevation).toBe(0);
    expect(t.executed).toHaveLength(0);

    t.tool.commitProfileNode(t.middle, 3);
    expect(t.executed).toHaveLength(1);
    expect(t.net.getNode(t.middle)!.elevation).toBeCloseTo(3, 1);
  });

  it('规划不通过时图上给出原因、路网不变；松手报错不提交', () => {
    const t = setup();
    t.tool.previewProfileNode(t.middle, -30);
    expect(t.last()?.error).toBeTruthy();
    t.tool.commitProfileNode(t.middle, -30);
    expect(t.executed).toHaveLength(0);
    expect(t.errors).toHaveLength(1);
    expect(t.net.getNode(t.middle)!.elevation).toBe(0);
  });

  it('高度变化不到 0.05 m 时松手不提交', () => {
    const t = setup();
    t.tool.previewProfileNode(t.middle, 0.02);
    t.tool.commitProfileNode(t.middle, 0.02);
    expect(t.executed).toHaveLength(0);
  });

  it('取消拖动后图回到路网当前内容', () => {
    const t = setup();
    t.tool.previewProfileNode(t.middle, 3);
    t.tool.cancelProfileDrag();
    t.tool.update();
    const node = t.last()!.data.nodes.find((n) => n.nodeId === t.middle)!;
    expect(node.elevation).toBe(0);
  });
});
