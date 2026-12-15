import { planAddMidCrossing } from '../core/network/midCrossings';
import { Group, Mesh, type MeshBasicMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import type { Changeset } from '../core/commands/Changeset';
import { GeometryCache } from '../core/geometry/GeometryCache';
import { RoadNetwork } from '../core/network/RoadNetwork';
import type { SegmentId } from '../core/network/types';
import { isCombinedSectionId, MAIN_SIDE_PRESETS, parseCombinedSectionId, SIDE_ROAD_SECTION_ID } from '../core/network/combinedSection';
import { planAddRoad } from '../core/network/operations';
import { planMainSideRoad } from '../core/testing/combined';
import { partBansOf, partSpeedsOf } from '../core/network/segmentSpeed';
import { VEHICLE_TRUCK } from '../core/vehicleTypes';
import { addRoad, v } from '../core/testing/scenarios';
import { DIRECTION_COLOR } from './DirectionOverlay';
import type { EditorContext } from './EditorContext';
import { createEditorActions } from '../app/editorActions';
import type { EditPanelInfo } from './editPanelInfo';
import { RoadEditor } from './RoadEditor';
import type { ToolPointerEvent } from './Tool';

// 点选编辑：点选两级、Shift 多选、面板改横断面 / 限速 / 方向、删除、右键逐级退回。

/** 路 A：(0,0)→(200,0)→(400,0) 两段（中间是变宽点以外的普通接缝）；路 B：(0,100)→(200,100) 一段，两条路不相连。 */
function setup(sectionB = 'local-2', build?: (net: RoadNetwork) => void) {
  const net = new RoadNetwork();
  if (build) build(net);
  else {
    addRoad(net, v(0, 0), v(200, 0), { cs: 'local-2' });
    addRoad(net, v(200, 0), v(400, 0), { cs: 'local-2', mergeSeams: false });
    addRoad(net, v(0, 100), v(200, 100), { cs: sectionB });
  }
  const ids = net.segmentIds();
  const a1 = ids[0]!;
  const a2 = ids[1]!;
  const b = ids[2]!;
  let revision = 0;
  let picked: SegmentId | null = null;
  const infos: (EditPanelInfo | null)[] = [];
  const labels: string[] = [];
  const hints: string[] = [];
  const errors: string[] = [];
  const editor = {
    network: net,
    geometry: new GeometryCache(net),
    get revision() {
      return revision;
    },
    execute(label: string, cs: Changeset) {
      net.applyChangeset(cs, 'forward');
      labels.push(label);
      revision++;
    },
    notify(text: string, tone?: string) {
      if (tone === 'error') errors.push(text);
    },
    pickRoad: () => (picked === null ? null : { kind: 'segment', id: picked }),
    showProfile() {},
    showLabel() {},
    hideLabel() {},
    setHint(hint: string | ((device: 'mouse' | 'trackpad') => string)) {
      hints.push(typeof hint === 'function' ? hint('mouse') : hint);
    },
    reveal() {},
  } as unknown as EditorContext;
  Object.assign(editor, { actions: createEditorActions(() => ({ network: editor.network, geometry: editor.geometry }), (label, cs) => editor.execute(label, cs)) });
  const tool = new RoadEditor(editor, (info) => infos.push(info));
  const overlay = new Group();
  tool.activate({ overlay, pickGround: (x, y) => ({ x, y }), pickAboveGround: (x, y) => ({ x, y }) });
  const click = (id: SegmentId | null, shiftKey = false) => {
    picked = id;
    tool.onPointerDown({ button: 0, screenX: 5, screenY: 5, ground: v(100, 0), shiftKey } as unknown as ToolPointerEvent);
    tool.update();
  };
  const info = () => {
    tool.update();
    return infos[infos.length - 1] ?? null;
  };
  const section = (id: SegmentId) => net.getSegment(id)!.crossSectionId;
  return { net, tool, a1, a2, b, click, info, section, labels, hints, errors, overlay };
}

/** 覆盖层里的方向指示网格（颜色即方向指示的绿色）。 */
function directionMeshes(overlay: Group): Mesh[] {
  return overlay.children
    .flatMap((child) => child.children)
    .filter((o): o is Mesh => o instanceof Mesh && (o.material as MeshBasicMaterial).color.getHex() === DIRECTION_COLOR);
}

describe('RoadEditor 点选', () => {
  it('点一段先选整条路，再点缩到一段，点空地取消', () => {
    const t = setup();
    t.click(t.a1);
    expect(t.info()).toMatchObject({ level: 'road', segmentCount: 2 });
    t.click(t.a1);
    expect(t.info()).toMatchObject({ level: 'segment', segmentCount: 1 });
    t.click(null);
    expect(t.info()).toBeNull();
  });

  it('直接清空选中（如编辑工具按 Esc 关圆盘）也会恢复未选中时的提示', () => {
    const t = setup();
    t.click(t.a1);
    expect(t.hints.at(-1)).toBe('拖方块重画 · 点圆盘改限速、限行等 · 右键 / Esc 退回');
    t.tool.select(null);
    expect(t.hints.at(-1)).toBe('点道路选中整条路，再点缩到一段 · 右键 / Esc 取消');
  });
  it('替换工具悬停的范围是整条路（点击后被换的范围），不只点中的一段', () => {
    const t = setup();
    expect(t.tool.replaceArea(t.a1, v(100, 0)).map((a) => a.segmentId)).toEqual([t.a1, t.a2]);
  });

  it('Shift 点另一条路多选，面板显示总段数；cancel 一次取消全部', () => {
    const t = setup();
    t.click(t.a1);
    t.click(t.b, true);
    expect(t.info()).toMatchObject({ itemCount: 2, segmentCount: 3 });
    expect(t.tool.cancel()).toBe(true);
    expect(t.info()).toBeNull();
    expect(t.tool.cancel()).toBe(false);
  });

  it('cancel 逐级退回：一段 → 整条路 → 取消', () => {
    const t = setup();
    t.click(t.a1);
    t.click(t.a1);
    t.tool.cancel();
    t.tool.update();
    expect(t.info()).toMatchObject({ level: 'road', segmentCount: 2 });
    t.tool.cancel();
    expect(t.info()).toBeNull();
  });

  it('选中路段画出 start → end 方向，取消选中、切出编辑模式后没有', () => {
    const t = setup();
    expect(directionMeshes(t.overlay)).toEqual([]);
    t.click(t.a1);
    expect(directionMeshes(t.overlay)).toHaveLength(1);
    t.tool.cancel();
    t.tool.update();
    expect(directionMeshes(t.overlay)).toEqual([]);
    t.click(t.b);
    expect(directionMeshes(t.overlay)).toHaveLength(1);
    t.tool.deactivate();
    expect(directionMeshes(t.overlay)).toEqual([]);
  });
});

describe('RoadEditor 面板修改', () => {
  it('整条路改横断面：两段一起改，一条撤销记录', () => {
    const t = setup();
    t.click(t.a1);
    t.tool.changeCrossSection('local-oneway-2');
    expect(t.section(t.a1)).toBe('local-oneway-2');
    expect(t.section(t.a2)).toBe('local-oneway-2');
    expect(t.section(t.b)).toBe('local-2');
    expect(t.labels).toEqual(['改横断面']);
  });

  it('替换：点任一段，把它所在的整条路换成新横断面', () => {
    const t = setup();
    t.tool.replaceSection(t.a2, 'local-oneway-2');
    expect(t.section(t.a1)).toBe('local-oneway-2');
    expect(t.section(t.a2)).toBe('local-oneway-2');
    expect(t.section(t.b)).toBe('local-2');
  });

  it('替换：主辅路卡片不能用来替换，路不变', () => {
    const t = setup();
    t.tool.replaceSection(t.a2, MAIN_SIDE_PRESETS[0]!.id);
    expect(t.section(t.a2)).toBe('local-2');
    expect(t.labels).toEqual([]);
  });

  it('限行和禁止变道设到所有选中的路段，面板显示全部禁止', () => {
    const t = setup();
    t.click(t.a1);
    t.tool.changeTraffic({ bannedVehicleTypes: 0b100, noLaneChange: true }, '改');
    expect(t.info()).toMatchObject({ bannedAll: 0b100, noLaneChange: 'all' });
    expect(t.net.getSegment(t.a2)!.bannedVehicleTypes).toBe(0b100);
    expect(t.net.getSegment(t.b)!.bannedVehicleTypes).toBeUndefined();
  });

  it('改名：选中的路整条改名，面板标题数据跟着变；撤销入栈', () => {
    const t = setup();
    t.click(t.a1);
    expect(t.info()!.roadName).toBeTruthy();
    t.tool.rename('光华路');
    expect(t.info()!.roadName).toBe('光华路');
    expect(t.net.getSegment(t.a1)!.name).toBe('光华路');
    expect(t.net.getSegment(t.b)!.name).not.toBe('光华路');
    expect(t.labels).toEqual(['改路名']);
  });

  it('换成主辅路：整条路链换成三幅组合横断面，圆盘变成「还原原来的路型」；还原后回到原横断面', () => {
    const t = setup();
    t.click(t.a1);
    expect(t.info()).toMatchObject({ canMakeMainSide: true, canRestorePlain: false });
    t.tool.makeMainSideRoad();
    // 两段一起换（同一条路链），主幅是 local-2 派生的
    expect(t.section(t.a1)).toBe(t.section(t.a2));
    expect(parseCombinedSectionId(t.section(t.a1))!.parts.map((p) => p.crossSectionId)).toEqual([SIDE_ROAD_SECTION_ID, 'mainside:local-2', SIDE_ROAD_SECTION_ID]);
    expect(t.info()).toMatchObject({ canMakeMainSide: false, canRestorePlain: true });
    t.tool.restorePlainRoad();
    expect([t.section(t.a1), t.section(t.a2)]).toEqual(['local-2', 'local-2']);
    expect(t.labels).toEqual(['换成主辅路', '还原原来的路型']);
  });

  it('只选一段改横断面：另一段不变', () => {
    const t = setup();
    t.click(t.a1);
    t.click(t.a1);
    t.tool.changeCrossSection('local-oneway-2');
    expect(t.section(t.a1)).toBe('local-oneway-2');
    expect(t.section(t.a2)).toBe('local-2');
  });

  it('套用范围：整条路、只这一段、所有用了同一横断面的路，都合成一条撤销记录', () => {
    const t = setup();
    t.click(t.a1);
    expect(t.tool.planApplySection('local-oneway-2', 'segment')).toBeNull();
    expect(t.tool.planApplySection('local-oneway-2', 'road')).toMatchObject({ changed: 2, ok: true });
    t.click(t.a1);
    expect(t.tool.planApplySection('local-oneway-2', 'segment')).toMatchObject({ changed: 1, ok: true });
    expect(t.tool.planApplySection('local-oneway-2', 'sameSection')).toMatchObject({ changed: 3, ok: true });
    expect(t.tool.applySection('local-oneway-2', 'sameSection')).toBe(true);
    expect([t.section(t.a1), t.section(t.a2), t.section(t.b)]).toEqual(['local-oneway-2', 'local-oneway-2', 'local-oneway-2']);
    expect(t.labels).toEqual(['改横断面']);
  });

  it('多选一起改限速，选中的限速不一致时面板为 null，改完一致', () => {
    const t = setup();
    t.click(t.a1);
    t.tool.changeSpeed(40);
    t.click(t.b, true);
    t.tool.update();
    expect(t.info()?.speedKmh).toBeNull();
    t.tool.changeSpeed(40);
    expect([t.a1, t.a2, t.b].map((id) => t.net.getSegment(id)!.speedLimitKmh)).toEqual([40, 40, 40]);
    expect(t.labels).toEqual(['改限速', '改限速']);
  });

  it('反转方向：单向路反转，双向路跳过', () => {
    const t = setup('local-oneway-2');
    const before = t.net.getSegment(t.b)!.start;
    t.click(t.b);
    expect(t.info()?.oneWay).toBe(true);
    t.tool.reverse();
    expect(t.net.getSegment(t.b)!.end).toBe(before);
    t.click(t.a1);
    t.tool.reverse();
    expect(t.labels).toEqual(['反转方向']);
  });

  it('删除选中的路：路段没了，选中取消', () => {
    const t = setup();
    t.click(t.b);
    t.tool.deleteSelected();
    expect(t.net.getSegment(t.b)).toBeUndefined();
    expect(t.info()).toBeNull();
  });

  it('放人行横道后被点的路段换了 id，选中落到新路段所在的整条路', () => {
    const t = setup();
    t.click(t.a1);
    const stations = t.net.getCurve(t.a1)!.stations;
    const r = planAddMidCrossing(t.net, t.a1, stations[stations.length - 1]! / 2, 'zebra');
    if (!r.ok) throw new Error(r.errors.join('；'));
    t.net.applyChangeset(r.changeset, 'forward');
    t.tool.followChangeset(r.changeset);
    expect(t.net.getSegment(t.a1)).toBeUndefined();
    expect(t.info()).toMatchObject({ level: 'road' });
  });

  it('点选组合路段：默认整条，幅选择按地图位置排；选一幅后限速、限行只改这一幅，一次一条撤销记录', () => {
    const group = ['local-oneway-2', 'collector-4', 'local-oneway-2'];
    const t = setup('local-2', (net) => {
      const plan = planMainSideRoad(net, v(0, 300), v(600, 300), group, 3);
      if (!plan.ok) throw new Error(plan.errors.join('；'));
      net.applyChangeset(plan.changeset, 'forward');
      const r = planAddRoad(net, { start: { kind: 'point', position: v(300, 0) }, end: { kind: 'point', position: v(300, 600) }, crossSectionId: 'collector-4', startElevation: 0, endElevation: 0 });
      if (!r.ok) throw new Error(r.errors.join('；'));
      net.applyChangeset(r.changeset, 'forward');
    });
    const trunk = t.net.segmentIds().find((id) => isCombinedSectionId(t.net.getSegment(id)!.crossSectionId))!;
    t.click(trunk);
    expect(t.info()).toMatchObject({ part: null, canSplit: true });
    expect(t.info()!.parts!.map((p) => p.name)).toEqual(['北辅路', '主路', '南辅路']);
    const main = t.info()!.parts![1]!.part;
    t.tool.selectPart(main);
    const before = partSpeedsOf(t.net, t.net.getSegment(trunk)!)!;
    t.tool.changeSpeed(30);
    expect(partSpeedsOf(t.net, t.net.getSegment(trunk)!)).toEqual(before.map((x, i) => (i === main ? 30 : x)));
    expect(t.info()).toMatchObject({ part: main, speedKmh: 30 });
    t.tool.changeTraffic({ bannedVehicleTypes: 1 << VEHICLE_TRUCK }, '修改限行');
    expect(partBansOf(t.net.getSegment(trunk)!)).toEqual(before.map((_, i) => (i === main ? 1 << VEHICLE_TRUCK : 0)));
    // 整条：货车只在一幅禁，不是全禁
    t.tool.selectPart(null);
    expect(t.info()).toMatchObject({ bannedAll: 0, bannedAny: 1 << VEHICLE_TRUCK });
    expect(t.errors).toEqual([]);
    expect(t.labels).toEqual(['改限速', '修改限行']);
  });
});
