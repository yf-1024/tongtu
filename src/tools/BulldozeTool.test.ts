import { Group, Mesh } from 'three';
import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../core/geometry/GeometryCache';
import { RoadNetwork } from '../core/network/RoadNetwork';
import { addRoad, v } from '../core/testing/scenarios';
import type { RoadPick } from '../render/roads/RoadRenderer';
import { BulldozeTool } from './BulldozeTool';
import type { EditorContext } from './EditorContext';
import { createEditorActions } from '../app/editorActions';

/** 三条路连成 U 形，转角处各有一个只连两段的节点。 */
function setup() {
  const net = new RoadNetwork();
  addRoad(net, v(0, 0), v(100, 0));
  addRoad(net, v(100, 0), v(100, 100));
  addRoad(net, v(100, 100), v(0, 100));
  let pick: RoadPick | null = null;
  const editor = {
    network: net,
    geometry: new GeometryCache(net),
    revision: 0,
    pickRoad: () => pick,
    setHint() {},
    notify() {},
    execute() {},
    exitTool() {},
    vehicles: { pickAt: () => false, pickVehicleAt: () => false, hasSelection: false, clear() {} },
  } as unknown as EditorContext;
  Object.assign(editor, { actions: createEditorActions(() => ({ network: editor.network, geometry: editor.geometry }), (label, cs) => editor.execute(label, cs)) });
  const tool = new BulldozeTool(editor);
  const overlay = new Group();
  tool.activate({ overlay, pickGround: (x, y) => ({ x, y }), pickAboveGround: (x, y) => ({ x, y }) });
  const meshCount = () => overlay.children.filter((o) => o instanceof Mesh).length;
  const event = { screenX: 0, screenY: 0, ground: { x: 0, y: 0 }, button: 0, shiftKey: false, altKey: false };
  return {
    net,
    meshCount,
    hover(id: number) {
      pick = { kind: 'segment', id } as RoadPick;
      tool.onPointerMove(event);
      tool.update();
    },
    dragAcross(from: number, to: number) {
      pick = { kind: 'segment', id: from } as RoadPick;
      tool.onPointerDown(event);
      pick = { kind: 'segment', id: to } as RoadPick;
      tool.onPointerMove({ ...event, screenX: 50 });
      tool.update();
    },
  };
}

describe('拆除工具高亮节点', () => {
  it('拖选三段：三段加上全部随之消失的节点（两个转角和两个断头）都高亮', () => {
    const t = setup();
    const ids = [...t.net.segmentIds()].sort((a, b) => a - b);
    expect(ids.length).toBe(3);
    t.dragAcross(ids[0]!, ids[2]!);
    expect(t.meshCount()).toBe(3 + 4);
  });

  it('只悬停一段：与另一段共用的节点不高亮，只有断头节点高亮', () => {
    const t = setup();
    const ids = [...t.net.segmentIds()].sort((a, b) => a - b);
    t.hover(ids[0]!);
    expect(t.meshCount()).toBe(1 + 1);
  });
});
