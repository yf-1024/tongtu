import { Group, Line } from 'three';
import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../core/geometry/GeometryCache';
import { RoadNetwork } from '../core/network/RoadNetwork';
import { addRoad, v } from '../core/testing/scenarios';
import type { Changeset } from '../core/commands/Changeset';
import type { EditorContext, LabelLine } from './EditorContext';
import { RoundaboutTool } from './RoundaboutTool';

function setup() {
  const net = new RoadNetwork();
  addRoad(net, v(-150, 0), v(150, 0), { cs: 'local-2' });
  addRoad(net, v(0, -150), v(0, 150), { cs: 'local-2' });
  const executed: { label: string; changeset: Changeset }[] = [];
  let labels: readonly LabelLine[] = [];
  const editor = {
    network: net,
    geometry: new GeometryCache(net),
    revision: 0,
    setHint() {},
    notify() {},
    hideLabel() {
      labels = [];
    },
    showLabel(_x: number, _y: number, lines: readonly LabelLine[]) {
      labels = lines;
    },
    execute(label: string, changeset: Changeset) {
      executed.push({ label, changeset });
    },
    exitTool() {},
  } as unknown as EditorContext;
  const tool = new RoundaboutTool(editor, () => {});
  const overlay = new Group();
  tool.activate({ overlay, pickGround: (x, y) => ({ x, y }), pickAboveGround: (x, y) => ({ x, y }) });
  const at = (x: number, y: number, screenX = x) => ({ screenX, screenY: y, ground: { x, y }, button: 0, shiftKey: false, altKey: false });
  return {
    tool,
    executed,
    overlay,
    labels: () => labels,
    move(x: number, y: number, screenX?: number) {
      tool.onPointerMove(at(x, y, screenX));
      tool.update();
    },
    down(x: number, y: number, screenX?: number) {
      tool.onPointerDown(at(x, y, screenX));
      tool.update();
    },
  };
}

const tones = (lines: readonly LabelLine[]) => lines.map((l) => l.tone);

describe('环岛工具', () => {
  it('点圆心、移动定半径、再点一下：放下一个环岛，标签为绿', () => {
    const t = setup();
    t.move(0, 0);
    t.down(0, 0);
    t.move(20, 0);
    expect(tones(t.labels())).toContain('ok');
    expect(t.overlay.children.some((o) => o instanceof Line)).toBe(true);
    t.down(20, 0);
    expect(t.executed.length).toBe(1);
    expect(t.executed[0]!.label).toBe('修环岛');
  });

  it('半径小于 10 m：标签为红，点击不放下', () => {
    const t = setup();
    t.down(0, 0);
    t.move(5, 0);
    expect(tones(t.labels())).toContain('error');
    t.down(5, 0);
    expect(t.executed.length).toBe(0);
  });

  it('半径 17 m（单车道环道，小于环道速度档的最小半径）：标签为黄，仍可放下', () => {
    const t = setup();
    t.tool.setLanes(1);
    t.down(0, 0);
    t.move(17, 0);
    expect(tones(t.labels())).toContain('warn');
    expect(tones(t.labels())).not.toContain('error');
    t.down(17, 0);
    expect(t.executed.length).toBe(1);
  });

  it('按住拖出半径、松开：直接放下', () => {
    const t = setup();
    t.down(0, 0);
    t.move(25, 0, 100);
    t.tool.onPointerUp();
    expect(t.executed.length).toBe(1);
  });

  it('只点圆心不拖动、松开：不放下；右键取消圆心', () => {
    const t = setup();
    t.down(0, 0);
    t.tool.onPointerUp();
    expect(t.executed.length).toBe(0);
    expect(t.tool.onCancel()).toBe(true);
  });
});
