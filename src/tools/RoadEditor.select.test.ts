import { Group } from 'three';
import { describe, expect, it } from 'vitest';
import type { Changeset } from '../core/commands/Changeset';
import { GeometryCache } from '../core/geometry/GeometryCache';
import { RoadNetwork } from '../core/network/RoadNetwork';
import type { SegmentId } from '../core/network/types';
import { planRamp } from '../core/network/rampPlan';
import { apply, exitReq, mainNet } from '../core/network/rampPlanTesting';
import { addRoad, v } from '../core/testing/scenarios';
import type { EditorContext } from './EditorContext';
import { type EditPanelInfo, RoadEditor } from './RoadEditor';
import type { ToolPointerEvent } from './Tool';

// 点选编辑：点选两级、Shift 多选、面板改横断面 / 限速 / 方向、删除、右键逐级退回。

/** 路 A：(0,0)→(200,0)→(400,0) 两段（中间是变宽点以外的普通接缝）；路 B：(0,100)→(200,100) 一段，两条路不相连。 */
function setup(sectionB = 'local-2') {
  const net = new RoadNetwork();
  addRoad(net, v(0, 0), v(200, 0), { cs: 'local-2' });
  addRoad(net, v(200, 0), v(400, 0), { cs: 'local-2', mergeSeams: false });
  addRoad(net, v(0, 100), v(200, 100), { cs: sectionB });
  const ids = net.segmentIds();
  const a1 = ids[0]!;
  const a2 = ids[1]!;
  const b = ids[2]!;
  let revision = 0;
  let picked: SegmentId | null = null;
  const infos: (EditPanelInfo | null)[] = [];
  const labels: string[] = [];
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
    setHint() {},
    reveal() {},
  } as unknown as EditorContext;
  const tool = new RoadEditor(editor, (info) => infos.push(info));
  tool.activate({ overlay: new Group(), pickGround: (x, y) => ({ x, y }), pickAboveGround: (x, y) => ({ x, y }) });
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
  return { net, tool, a1, a2, b, click, info, section, labels, errors };
}

describe('RoadEditor 点选', () => {
  it('点一段先选整条路，再点缩到一段，点空地取消', () => {
    const t = setup();
    t.click(t.a1);
    expect(t.info()).toMatchObject({ level: 'road', segmentCount: 2, crossSectionId: 'local-2' });
    t.click(t.a1);
    expect(t.info()).toMatchObject({ level: 'segment', segmentCount: 1 });
    t.click(null);
    expect(t.info()).toBeNull();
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

  it('只选一段改横断面：另一段不变', () => {
    const t = setup();
    t.click(t.a1);
    t.click(t.a1);
    t.tool.changeCrossSection('local-oneway-2');
    expect(t.section(t.a1)).toBe('local-oneway-2');
    expect(t.section(t.a2)).toBe('local-2');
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
    t.tool.addAtClick('crossing');
    expect(t.errors).toEqual([]);
    expect(t.net.getSegment(t.a1)).toBeUndefined();
    expect(t.info()).toMatchObject({ level: 'road' });
  });
});

describe('RoadEditor 变速车道面板', () => {
  function rampSetup() {
    const net = mainNet();
    const r = apply(net, planRamp(net, exitReq(net, 400)));
    let revision = 0;
    const infos: (EditPanelInfo | null)[] = [];
    const errors: string[] = [];
    const labels: string[] = [];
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
      pickRoad: () => null,
      showProfile() {},
      showLabel() {},
      hideLabel() {},
      setHint() {},
      reveal() {},
    } as unknown as EditorContext;
    const tool = new RoadEditor(editor, (info) => infos.push(info));
    tool.activate({ overlay: new Group(), pickGround: (x, y) => ({ x, y }), pickAboveGround: (x, y) => ({ x, y }) });
    const seg = net.segmentIds()[0]!;
    (tool as unknown as { sel: unknown }).sel = { level: 'road', seeds: [seg] };
    (tool as unknown as { selection: unknown }).selection = { kind: 'node', id: r.nodeId };
    const info = () => {
      tool.syncPanel();
      return infos[infos.length - 1] ?? null;
    };
    return { net, tool, info, labels, errors };
  }

  it('选中分流点：面板给出变速车道现状，改形式后一条撤销记录，改过的项记为玩家设定', () => {
    const t = rampSetup();
    const before = t.info()?.rampLane;
    expect(before?.state.kind).toBe('exit');
    expect(before?.custom).toEqual({});
    t.tool.changeRampLane({ form: before!.state.form === 'direct' ? 'parallel' : 'direct' });
    expect(t.errors).toEqual([]);
    expect(t.labels).toEqual(['改变速车道']);
    const after = t.info()?.rampLane;
    expect(after?.state.form).not.toBe(before!.state.form);
    expect(after?.custom.form).toBe(after!.state.form);
    t.tool.changeRampLane({ form: null, length: null, through: null, laneChange: null });
    expect(t.info()?.rampLane?.custom).toEqual({});
  });

  it('改得放不下：拒绝并提示，路网不变', () => {
    const t = rampSetup();
    t.info();
    t.tool.changeRampLane({ length: 100000 });
    expect(t.errors.length).toBe(1);
    expect(t.labels).toEqual([]);
  });
});
