import { Group } from 'three';
import { describe, expect, it } from 'vitest';
import type { Changeset } from '../core/commands/Changeset';
import { GeometryCache } from '../core/geometry/GeometryCache';
import type { RoadNetwork } from '../core/network/RoadNetwork';
import type { NodeId } from '../core/network/types';
import { buildScenario } from '../core/testing/scenarios';
import type { EditorContext } from './EditorContext';
import { createEditorActions } from '../app/editorActions';
import { LaneLinkEditor } from './LaneLinkEditor';
import { junctionLaneDots } from './laneLinkEdit';
import type { ToolContext, ToolPointerEvent } from './Tool';

// 车道连接的点选：点进口连接点选中，点出口连接点连上，点连线删除，点空白或 Esc 取消。
// 手写 EditorContext 驱动工具，不用 vi.mock。

const same = (a: { segment: number; laneIndex: number }, b: { segment: number; laneIndex: number }) =>
  a.segment === b.segment && a.laneIndex === b.laneIndex;

function setup() {
  const net: RoadNetwork = buildScenario('cross');
  let geo = new GeometryCache(net);
  const node: NodeId = net.nodeIds().find((id) => net.getNode(id)!.segments.length >= 3)!;
  let revision = 0;
  let ground = { x: 0, y: 0 };
  let roadHit: { kind: 'segment'; id: number } | { kind: 'junction'; id: number } | null = null;
  const labels: string[] = [];
  const notices: string[] = [];
  const editor = {
    network: net,
    get geometry() {
      return geo;
    },
    get revision() {
      return revision;
    },
    execute(label: string, cs: Changeset) {
      net.applyChangeset(cs, 'forward');
      // 真实应用里 GeometryCache 会随路网变化更新；这里换成新实例，模拟同样的事
      geo = new GeometryCache(net);
      labels.push(label);
      revision++;
    },
    notify(text: string) {
      notices.push(text);
    },
    pickRoad: () => roadHit,
  } as unknown as EditorContext;
  Object.assign(editor, { actions: createEditorActions(() => ({ network: editor.network, geometry: editor.geometry }), (label, cs) => editor.execute(label, cs)) });
  const tool = new LaneLinkEditor(editor, () => {});
  tool.enter({ overlay: new Group(), pickGround: () => ground, pickAboveGround: () => ground } as unknown as ToolContext);
  tool.select(node);
  const dots = () => junctionLaneDots(net, geo, node);
  const click = (p: { x: number; y: number }) => {
    ground = p;
    return tool.press({ button: 0, screenX: 0, screenY: 0 } as unknown as ToolPointerEvent);
  };
  const move = (p: { x: number; y: number }) => {
    ground = p;
    tool.onPointerMove({ button: 0, screenX: 0, screenY: 0 } as unknown as ToolPointerEvent);
    tool.update();
  };
  /** 和这条进口车道没连着的出口连接点。 */
  const freeExit = (from: { segment: number; laneIndex: number }) => {
    const j = geo.getJunction(node)!;
    return dots().outbound.find(
      (d) => !j.connections.some((c) => same(c.from, from) && same(c.to, d.ref)),
    )!;
  };
  return { net, node, tool, dots, click, move, freeExit, labels, notices, current: () => geo, setRoadHit: (h: typeof roadHit) => { roadHit = h; } };
}

describe('车道连接的点选', () => {
  it('点进口连接点选中，再点出口连接点连上；同一条出口再点说明已经连着', () => {
    const t = setup();
    const a = t.dots().inbound[0]!;
    const b = t.freeExit(a.ref);
    expect(t.click(a.point)).toBe(true);
    expect(t.labels).toEqual([]);
    expect(t.click(b.point)).toBe(true);
    expect(t.labels).toEqual(['增加车道连接']);
    const links = t.net.getNode(t.node)!.laneLinks!;
    expect(links.some((l) => same(l.from, a.ref) && same(l.to, b.ref))).toBe(true);
    // 选中保持不变，同一条出口再点一次说明已经连着
    t.click(b.point);
    expect(t.labels).toEqual(['增加车道连接']);
    expect(t.notices.at(-1)).toBe('这两条车道已经连着');
  });

  it('点连线删除刚加的一条；删到默认后又没有了 laneLinks', () => {
    const t = setup();
    const a = t.dots().inbound[0]!;
    const b = t.freeExit(a.ref);
    t.click(a.point);
    t.click(b.point);
    // 真实应用里执行变更集后下一帧 update 会重算连线和连接点
    t.tool.update();
    const added = t.current().getJunction(t.node)!.connections.find((c) => same(c.from, a.ref) && same(c.to, b.ref))!;
    const mid = added.path.points[Math.floor(added.path.points.length / 2)]!;
    expect(t.click(mid)).toBe(true);
    expect(t.labels).toEqual(['增加车道连接', '删除车道连接']);
    expect(t.net.getNode(t.node)!.laneLinks).toBeUndefined();
  });

  it('点空白取消选中的进口车道；之后点出口连接点先说明要先点进口', () => {
    const t = setup();
    const a = t.dots().inbound[0]!;
    const b = t.dots().outbound[0]!;
    t.click(a.point);
    const blank = { x: t.net.getNode(t.node)!.position.x + 200, y: t.net.getNode(t.node)!.position.y + 200 };
    expect(t.click(blank)).toBe(true);
    expect(t.labels).toEqual([]);
    expect(t.click(b.point)).toBe(true);
    expect(t.notices.at(-1)).toBe('先点进口车道的连接点选中它，再点出口车道的连接点');
    expect(t.labels).toEqual([]);
  });

  it('从进口连接点拖过出口连接点：只选中进口车道，不建立连接', () => {
    const t = setup();
    const a = t.dots().inbound[0]!;
    const b = t.dots().outbound[0]!;
    t.click(a.point);
    t.move(b.point);
    // 拖动的松手由编辑工具转给子编辑器；LaneLinkEditor 没有 onPointerUp，移动本身不提交
    expect(t.labels).toEqual([]);
    expect(t.net.getNode(t.node)!.laneLinks).toBeUndefined();
  });

  it('选中进口车道后点别的路段：取消选中的车道，并把这一下交给编辑工具换选', () => {
    const t = setup();
    const a = t.dots().inbound[0]!;
    t.click(a.point);
    t.setRoadHit({ kind: 'segment', id: 2 });
    const onRoad = { x: t.net.getNode(t.node)!.position.x + 50, y: t.net.getNode(t.node)!.position.y };
    expect(t.click(onRoad)).toBe(false);
    // 换选之后没有选中的进口车道，再点出口只会说明要先点进口
    t.setRoadHit(null);
    expect(t.click(t.dots().outbound[0]!.point)).toBe(true);
    expect(t.notices.at(-1)).toBe('先点进口车道的连接点选中它，再点出口车道的连接点');
  });

  it('再点同一个进口连接点取消选中，点空白在没有选中时不算处理', () => {
    const t = setup();
    const a = t.dots().inbound[0]!;
    t.click(a.point);
    t.click(a.point);
    const blank = { x: t.net.getNode(t.node)!.position.x + 200, y: t.net.getNode(t.node)!.position.y + 200 };
    expect(t.click(blank)).toBe(false);
  });

  it('Esc 逐级退回：先取消进口车道，再取消路口，最后返回 false', () => {
    const t = setup();
    t.click(t.dots().inbound[0]!.point);
    expect(t.tool.info()?.nodeId).toBe(t.node);
    expect(t.tool.cancel()).toBe(true);
    expect(t.tool.info()?.nodeId).toBe(t.node);
    expect(t.tool.cancel()).toBe(true);
    expect(t.tool.info()).toBeNull();
    expect(t.tool.cancel()).toBe(false);
  });
});
