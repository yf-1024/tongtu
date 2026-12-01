import { Group, Mesh, type MeshBasicMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import type { Changeset } from '../core/commands/Changeset';
import { splitMiddle } from './RampPen';
import { computeJunctionLayout } from '../core/geometry/junctionLayout';
import type { Vec2 } from '../core/math/types';
import { rampCurveRadius } from '../core/network/alignment';
import { buildNet } from '../core/network/rampTesting';
import { LEFT_RAMP_WARNING } from '../core/network/rampTypes';
import type { RoadNetwork } from '../core/network/RoadNetwork';
import type { EditorContext, HintText, LabelLine, StatusReading } from './EditorContext';
import { RoadTool } from './RoadTool';
import type { ToolPointerEvent } from './Tool';

// 屏幕坐标直接当作 core 坐标（pickGround 原样返回、pickRoad 拾取不到），在 Node 里驱动匝道工具。

const v = (x: number, y: number): Vec2 => ({ x, y });

/** 一条 1200 m 向东的单幅 3 车道快速路：行车方向右侧是 y < 0。 */
function mainNet(): RoadNetwork {
  return buildNet({ 1: v(0, 0), 2: v(1200, 0) }, [{ id: 1, from: 1, to: 2 }]);
}

/** pickRoad 返回的路段 id：模拟光标直接落在那条路的路面上；null 是没落在路上。 */
function setup(net = mainNet(), picked: { id: number | null } = { id: null }) {
  let revision = 0;
  let label: readonly LabelLine[] = [];
  let hint: HintText = '';
  let reading: StatusReading | null = null;
  let exited = 0;
  const executed: { label: string; cs: Changeset }[] = [];
  const notices: string[] = [];
  const editor = {
    network: net,
    get revision() {
      return revision;
    },
    camera: { distance: 300 },
    execute(l: string, cs: Changeset) {
      net.applyChangeset(cs, 'forward');
      executed.push({ label: l, cs });
      revision++;
    },
    setHint(text: HintText) {
      hint = text;
    },
    setStatusReading(r: StatusReading | null) {
      reading = r;
    },
    notify(text: string) {
      notices.push(text);
    },
    pickRoad: () => (picked.id === null ? null : { kind: 'segment', id: picked.id }),
    showLabel(_x: number, _y: number, lines: readonly LabelLine[]) {
      label = lines;
    },
    hideLabel() {
      label = [];
    },
    showProfile() {},
    showWorldLabels() {},
    reveal() {},
    exitTool() {
      exited++;
    },
    vehicles: { pickAt: () => false, pickVehicleAt: () => false, hasSelection: false, clear() {} },
  } as unknown as EditorContext;
  const tool = new RoadTool(editor, () => {}, () => ({ grid: false, align: false, angle: false }));
  tool.slowPlanIntervalMs = 0;
  tool.rampPen.slowPlanIntervalMs = 0;
  const overlay = new Group();
  tool.activate({ overlay, pickGround: (x, y) => ({ x, y }), pickAboveGround: (x, y) => ({ x, y }) });
  tool.setCrossSection('ramp-1-8m');
  const event = (x: number, y: number): ToolPointerEvent => ({
    screenX: x,
    screenY: y,
    ground: { x, y },
    button: 0,
    shiftKey: false,
    ctrlKey: false,
    altKey: false,
  });
  return {
    net,
    tool,
    executed,
    notices,
    overlay,
    label: () => label.map((l) => l.text),
    labelLines: () => label,
    labelTones: () => label.map((l) => l.tone ?? 'plain'),
    hint: () => (typeof hint === 'string' ? hint : hint('mouse')),
    reading: () => reading,
    exited: () => exited,
    previewMeshes: () => overlay.children.filter((c) => c instanceof Mesh && c.renderOrder === 5).length,
    move(x: number, y: number) {
      tool.onPointerMove(event(x, y));
      tool.update();
    },
    click(x: number, y: number) {
      tool.onPointerDown(event(x, y));
      tool.onPointerUp(event(x, y));
      tool.update();
    },
    /** 在空地上双击：放下中间点再点一次，在那里完成。 */
    dbl(x: number, y: number) {
      tool.onPointerDown(event(x, y));
      tool.onPointerUp(event(x, y));
      tool.update();
      tool.onPointerDown(event(x, y));
      tool.onPointerUp(event(x, y));
      tool.update();
    },
    key(code: string) {
      const handled = tool.onKeyDown({ code, ctrlKey: false, metaKey: false, shiftKey: false } as KeyboardEvent);
      tool.update();
      return handled;
    },
    undo() {
      const last = executed.pop()!;
      net.applyChangeset(last.cs, 'backward');
      revision++;
      tool.update();
    },
  };
}

const pen = (t: ReturnType<typeof setup>) => t.tool.rampPen;
const stripMeshes = (overlay: Group) => overlay.children.filter((c) => c instanceof Mesh && c.renderOrder === 6) as Mesh[];

describe('修路笔选匝道：选点阶段的提示和附加车道范围', () => {
  it('光标在主线右侧、左侧：提示都是放分流点，都画出附加车道范围', () => {
    const t = setup();
    t.move(400, -5);
    expect(pen(t).mode).toBe('site');
    expect(t.hint()).toContain('分流点');
    t.move(400, 5);
    expect(pen(t).mode).toBe('site');
    expect(stripMeshes(t.overlay).length).toBeGreaterThan(0);
  });

  it('入口离主线尽头不够规范长度：缩短并警告，标签有警告，缩短和放不下的部分颜色不同', () => {
    const t = setup();
    t.click(1000, -150);
    t.move(1000, -5);
    expect(pen(t).mode).toBe('entry');
    expect(pen(t).lastSiteCheck?.errors).toEqual([]);
    const warnings = pen(t).lastSiteCheck?.warnings ?? [];
    expect(warnings.length).toBe(1);
    expect(t.label()).toContain(warnings[0]);
    const strips = stripMeshes(t.overlay);
    expect(strips.length).toBe(2);
    expect(new Set(strips.map((m) => (m.material as MeshBasicMaterial).color.getHex())).size).toBe(2);
  });

  it('入口缩到下限也放不下：标签有报错，点击不修', () => {
    const t = setup();
    t.click(1100, -150);
    t.move(1100, -5);
    const errors = pen(t).lastSiteCheck?.errors ?? [];
    expect(errors.length).toBe(1);
    expect(t.label()).toContain(errors[0]);
    t.click(1100, -5);
    expect(t.executed).toEqual([]);
    expect(t.notices).toEqual(errors);
  });

  it('选定分合流点后范围收起', () => {
    const t = setup();
    t.move(400, -5);
    expect(stripMeshes(t.overlay).length).toBe(1);
    t.click(400, -5);
    expect(stripMeshes(t.overlay).length).toBe(0);
  });
});

describe('修路笔选匝道：状态栏显示立交占地（M5-P190）', () => {
  it('附近没有匝道时不显示；画出口时含预览中的匝道；修好后光标回到主线上显示同一个数；换成普通路横断面后清掉', () => {
    const t = setup();
    t.move(400, -5);
    expect(pen(t).mode).toBe('site');
    expect(t.reading()).toBeNull();
    t.click(300, -5);
    t.move(500, -120);
    expect(pen(t).lastPlan?.ok).toBe(true);
    const preview = t.reading();
    expect(preview?.text).toMatch(/^立交占地 \d+\.\d hm²（枢纽立交宜 8～12 hm²）$/);
    expect(preview?.tone).toBe('info');
    t.dbl(500, -120);
    expect(t.executed.length).toBe(1);
    t.move(400, -5);
    expect(pen(t).mode).toBe('site');
    expect(t.reading()?.text).toBe(preview?.text);
    t.tool.setCrossSection('collector-4');
    t.move(410, -5);
    expect(t.reading()).toBeNull();
  });
});

describe('修路笔选匝道：对齐对面匝道口', () => {
  /** 双幅：东行 y = −8、西行 y = 8，护栏贴合；西行一幅 x = 600 处已有出口（匝道往北）。 */
  function dualNet(): RoadNetwork {
    const t = setup(buildNet({ 1: v(0, -8), 2: v(1200, -8), 3: v(1200, 8), 4: v(0, 8) }, [
      { id: 1, from: 1, to: 2 },
      { id: 2, from: 3, to: 4 },
    ]));
    t.click(600, 10);
    t.dbl(400, 140);
    expect(t.executed.length).toBe(1);
    return t.net;
  }

  it('东行一幅在对面分流点附近放合流点：吸附到垂直投影上并提示；离得远不吸附', () => {
    const t = setup(dualNet());
    t.click(400, -140);
    t.move(604, -14);
    expect(t.label()).toContain('对齐对面匝道口');
    t.click(604, -14);
    expect(t.executed.length).toBe(1);
    const merge = t.net.nodeIds().find((id) => computeJunctionLayout(t.net, id)?.kind === 'merge')!;
    expect(t.net.getNode(merge)!.position.x).toBeCloseTo(600, 6);
    t.move(620, -14);
    expect(t.label()).not.toContain('对齐对面匝道口');
  });
});

describe('修路笔选匝道：出口', () => {
  it('左侧出口：点主线左侧选点、画到左侧空地、双击完成，附加车道在左侧，提示有规范警告', () => {
    const t = setup();
    t.click(400, 5);
    expect(pen(t).mode).toBe('exit');
    t.move(600, 120);
    expect(pen(t).lastPlan?.ok).toBe(true);
    t.dbl(600, 120);
    expect(t.executed.map((e) => e.label)).toEqual(['修出口']);
    expect(t.notices.some((n) => n.includes(LEFT_RAMP_WARNING))).toBe(true);
    const aux = t.net.segmentIds().flatMap((id) => t.net.getSegment(id)!.auxLanes ?? []);
    expect(aux.length).toBeGreaterThan(0);
    expect(aux.every((a) => a.left)).toBe(true);
  });

  it('左侧入口：起点在左侧空地、终点点主线左侧，修出左侧入口', () => {
    const t = setup();
    t.click(400, 150);
    t.move(600, 5);
    expect(pen(t).mode).toBe('entry');
    t.click(600, 5);
    expect(t.executed.map((e) => e.label)).toEqual(['修入口']);
    expect(t.net.segmentIds().flatMap((id) => t.net.getSegment(id)!.auxLanes ?? []).every((a) => a.left)).toBe(true);
  });

  it('选分流点 → 预览 → 双击完成：一条可撤销的命令，结果与直接调 planRamp 一致', () => {
    const t = setup();
    t.click(400, -5);
    expect(pen(t).mode).toBe('exit');
    t.move(600, -120);
    const plan = pen(t).lastPlan;
    expect(plan?.ok).toBe(true);
    expect(t.previewMeshes()).toBeGreaterThan(2);
    expect(t.label().some((l) => l.startsWith('减速车道渐变段'))).toBe(true);
    t.dbl(600, -120);
    expect(t.executed.map((e) => e.label)).toEqual(['修出口']);
    expect(pen(t).active).toBe(false);
    expect(t.previewMeshes()).toBe(0);
    if (!plan?.ok) throw new Error();
    expect(computeJunctionLayout(t.net, plan.nodeId)?.kind).toBe('diverge');
    t.undo();
    expect(t.net.segmentCount).toBe(1);
  });

  it('远端在分流点后方：两端相切的线形绕成环形，仍能修', () => {
    const t = setup();
    t.click(600, -5);
    t.move(400, -120);
    const plan = pen(t).lastPlan;
    expect(plan?.ok).toBe(true);
    const solve = pen(t).lastSolve;
    if (!solve?.ok) throw new Error();
    expect(solve.cand.turnAngle).toBeGreaterThan(Math.PI);
  });

  it('取消：已选分流点时回到选点，再取消回到普通状态', () => {
    const t = setup();
    t.click(400, -5);
    t.move(600, -120);
    t.tool.onCancel();
    t.tool.update();
    expect(pen(t).active).toBe(false);
    expect(t.previewMeshes()).toBe(0);
  });

  it('修过一个出口后主线已被切开：下一次重新找主线位置，再修一个出口', () => {
    const t = setup();
    t.click(300, -5);
    t.dbl(500, -120);
    t.click(800, -5);
    t.move(1000, -120);
    expect(pen(t).lastPlan?.ok).toBe(true);
    t.dbl(1000, -120);
    expect(t.executed.length).toBe(2);
  });

  it('选好分流点后撤销了别的修改：按原位置重新找主线，继续修', () => {
    const t = setup();
    t.click(300, -5);
    t.dbl(500, -120);
    t.click(800, -5);
    t.undo();
    t.move(1000, -120);
    expect(pen(t).lastPlan?.ok).toBe(true);
  });

  it('双车道匝道、出入口单车道：匝道分两段', () => {
    const t = setup();
    t.tool.setCrossSection('ramp-2-12m');
    t.tool.setJunctionLanes('single');
    t.click(300, -5);
    t.move(650, -150);
    const plan = pen(t).lastPlan;
    expect(plan?.ok).toBe(true);
    if (plan?.ok) expect(plan.rampSegmentIds.length).toBe(2);
  });

  it('双车道匝道默认双车道变速车道：匝道一段', () => {
    const t = setup();
    expect(t.tool.getSettings().junctionLanes).toBe('double');
    t.tool.setCrossSection('ramp-2-12m');
    t.click(300, -5);
    t.move(650, -150);
    const plan = pen(t).lastPlan;
    expect(plan?.ok).toBe(true);
    if (plan?.ok) expect(plan.rampSegmentIds.length).toBe(1);
  });
});

describe('修路笔选匝道：设计速度', () => {
  it('选 80 km/h 修出口：标签按 80 km/h 对照半径，匝道限速 80；点回预设 40 后记为按预设', () => {
    const t = setup();
    t.tool.setRampSpeed(80);
    expect(t.tool.getSettings().rampSpeedKmh).toBe(80);
    t.click(400, -5);
    t.move(600, -120);
    expect(t.label().some((l) => l.startsWith('最小半径') && l.includes('一般值 280 / 极限值 255 m（限速 80 km/h）'))).toBe(true);
    t.dbl(600, -120);
    const ramps = t.net.segmentIds().filter((id) => t.net.getSegment(id)!.crossSectionId === 'ramp-1-8m');
    expect(ramps.length).toBeGreaterThan(0);
    expect(ramps.map((id) => t.net.getSegment(id)!.speedLimitKmh)).toEqual(ramps.map(() => 80));
    t.tool.setRampSpeed(40);
    expect(t.tool.getSettings().rampSpeedKmh).toBe(null);
  });

  it('1 车道选 50 再换 2 车道：等于新预设，记为按预设；不接主线的匝道类路写成所选速度', () => {
    const t = setup();
    t.tool.setRampSpeed(50);
    t.tool.setCrossSection('ramp-2-12m');
    expect(t.tool.getSettings().rampSpeedKmh).toBe(null);
    t.tool.setCrossSection('ramp-1-8m');
    t.tool.setRampSpeed(70);
    t.click(300, -300);
    t.dbl(500, -320);
    const ramps = t.net.segmentIds().filter((id) => t.net.getSegment(id)!.crossSectionId === 'ramp-1-8m');
    expect(ramps.length).toBeGreaterThan(0);
    expect(ramps.map((id) => t.net.getSegment(id)!.speedLimitKmh)).toEqual(ramps.map(() => 70));
  });
});

describe('修路笔选匝道：入口', () => {
  it('起点在空地、终点在主线右侧：入口，数据与直接调 planRamp 一致', () => {
    const t = setup();
    t.click(400, -120);
    t.move(600, -5);
    expect(pen(t).mode).toBe('entry');
    expect(t.hint()).toContain('合流点');
    const plan = pen(t).lastPlan;
    expect(plan?.ok).toBe(true);
    t.click(600, -5);
    expect(t.executed.map((e) => e.label)).toEqual(['修入口']);
    if (!plan?.ok) throw new Error();
    expect(computeJunctionLayout(t.net, plan.nodeId)?.kind).toBe('merge');
  });
});

describe('修路笔选匝道：连接匝道', () => {
  /** 南边向东的主线（y = 0，右侧在南）和北边向西的主线（y = −300，右侧在北）：两条右侧之间是空的。 */
  function twoMains(): RoadNetwork {
    return buildNet({ 1: v(0, 0), 2: v(1200, 0), 3: v(1200, -500), 4: v(0, -500) }, [
      { id: 1, from: 1, to: 2 },
      { id: 2, from: 3, to: 4 },
    ]);
  }

  it('起点、终点分别在两条主线右侧：一次修出出口和入口，一条撤销记录', () => {
    const t = setup(twoMains());
    t.click(300, -5);
    t.move(300, -495);
    expect(pen(t).mode).toBe('connect');
    expect(pen(t).lastConnectPlan?.ok).toBe(true);
    t.click(300, -495);
    expect(t.executed.map((e) => e.label)).toEqual(['修连接匝道']);
    const kinds = t.net.nodeIds().map((id) => computeJunctionLayout(t.net, id)?.kind);
    expect(kinds).toContain('diverge');
    expect(kinds).toContain('merge');
    t.undo();
    expect(t.net.segmentCount).toBe(2);
  });

  it('Tab 换线形：候选序号变化', () => {
    const t = setup(twoMains());
    t.click(300, -5);
    t.move(300, -495);
    const indexOf = () => {
      const sv = pen(t).lastSolve;
      return sv?.ok ? sv.index : -1;
    };
    const first = indexOf();
    t.key('Tab');
    expect(indexOf()).not.toBe(first);
  });

  it('连接匝道的候选最后一个是绕行（M5-P187），默认候选不变；修完后下一条从默认候选开始', () => {
    const t = setup(twoMains());
    t.click(300, -5);
    t.move(300, -495);
    const solve = () => {
      const sv = pen(t).lastSolve;
      if (!sv?.ok) throw new Error('求不出线形');
      return sv;
    };
    expect(solve().index).toBe(0);
    expect(solve().cand.shape).not.toBe('bypass');
    // 极限值候选（M5-P191）排在绕行之后：一般值候选的最后一个是绕行
    const list: { shape: string; limit: boolean }[] = [];
    for (let i = 0; i < solve().count; i++) {
      list.push({ shape: solve().cand.shape, limit: solve().limit });
      t.key('Tab');
    }
    const firstLimit = list.findIndex((c) => c.limit);
    expect(firstLimit).toBeGreaterThan(0);
    expect(list.slice(firstLimit).every((c) => c.limit)).toBe(true);
    expect(list[firstLimit - 1]!.shape).toBe('bypass');
    expect(list[list.length - 1]).toEqual({ shape: 'bypass', limit: true });
    for (let i = 0; i < firstLimit - 1; i++) t.key('Tab');
    expect(solve().cand.shape).toBe('bypass');
    expect(pen(t).lastConnectPlan?.ok).toBe(true);
    t.click(300, -495);
    expect(t.executed.map((e) => e.label)).toEqual(['修连接匝道']);
    t.click(900, -5);
    t.move(900, -495);
    expect(solve().index).toBe(0);
  });

  it('极限值候选（M5-P191）：半径取规范极限值，状态栏标"极限值"，低于一般值只提示不禁止', () => {
    const t = setup(twoMains());
    t.click(300, -5);
    t.move(300, -495);
    const solve = () => {
      const sv = pen(t).lastSolve;
      if (!sv?.ok) throw new Error('求不出线形');
      return sv;
    };
    expect(solve().limit).toBe(false);
    const curveLine = () => t.label().find((x) => x.startsWith('曲线 · '))!;
    expect(curveLine()).not.toContain('极限值');
    while (!solve().limit) t.key('Tab');
    // 两条城市快速路之间的连接匝道按 CJJ 152 取 40 km/h 一档
    const spec = rampCurveRadius(40, 'city');
    expect(solve().cand.radius).toBeCloseTo(spec.limit, 6);
    expect(spec.limit).toBeLessThan(spec.general);
    expect(curveLine()).toContain('极限值');
    expect(pen(t).lastRadiusSpans.some((x) => x.level === 'general')).toBe(true);
    expect(pen(t).lastRadiusSpans.some((x) => x.level === 'limit')).toBe(false);
    expect(pen(t).lastConnectPlan?.ok).toBe(true);
    t.click(300, -495);
    expect(t.executed.map((e) => e.label)).toEqual(['修连接匝道']);
  });

  it('每条匝道、每一笔从默认候选开始：放弃后重选起点、放下中间点、撤回中间点都回到默认候选（M5-P175）', () => {
    const t = setup(twoMains());
    const indexOf = () => {
      const sv = pen(t).lastSolve;
      return sv?.ok ? sv.index : -1;
    };
    t.click(300, -5);
    t.move(300, -495);
    const first = indexOf();
    t.key('Tab');
    expect(indexOf()).not.toBe(first);
    t.tool.onCancel();
    t.tool.update();
    t.click(300, -5);
    t.move(300, -495);
    expect(indexOf()).toBe(first);
    // 放中间点前按过 Tab：中间点之后的一笔仍从默认候选开始，与没按过的一样
    const viaThenMain = (tabs: number) => {
      const u = setup(twoMains());
      u.click(300, -5);
      u.move(600, -150);
      for (let i = 0; i < tabs; i++) u.key('Tab');
      u.click(600, -150);
      expect(pen(u).viaCount).toBe(1);
      u.move(300, -495);
      const sv = pen(u).lastSolve;
      return sv?.ok ? sv.index : -1;
    };
    expect(viaThenMain(3)).toBe(viaThenMain(0));
  });
});

describe('修路笔选匝道：集散车道', () => {
  it('选集散车道横断面，起点、终点都在同一主线右侧：修出集散车道', () => {
    const t = setup();
    t.tool.setCrossSection('cd-1');
    t.click(200, -10);
    t.move(800, -10);
    expect(pen(t).mode).toBe('connect');
    const plan = pen(t).lastConnectPlan;
    expect(plan?.ok, plan && !plan.ok ? plan.errors.join('；') : '').toBe(true);
    expect(t.label()[0]).toContain('集散车道');
    t.click(800, -10);
    expect(t.executed.map((e) => e.label)).toEqual(['修集散车道']);
    expect(t.notices.join('；')).toContain('已修集散车道');
  });

  it('选集散车道横断面：起点、终点的提示写集散车道，不写修出口（M5-P175）', () => {
    const t = setup();
    t.tool.setCrossSection('cd-1');
    expect(t.hint()).toContain('集散车道');
    t.move(200, -10);
    expect(t.hint()).toContain('修集散车道');
    expect(t.hint()).not.toContain('修出口');
    t.click(200, -10);
    t.move(500, -150);
    expect(pen(t).mode).toBe('exit');
    expect(t.hint()).toContain('修集散车道');
    t.move(800, -10);
    expect(t.hint()).toContain('修集散车道');
  });

  it('集散车道预览不带出口预览量出的净空（M5-P175）', () => {
    const net = buildNet({ 1: v(0, 0), 2: v(1200, 0), 3: v(500, -100), 4: v(500, 100) }, [
      { id: 1, from: 1, to: 2 },
      { id: 2, from: 3, to: 4, cs: 'local-2' },
    ]);
    const t = setup(net);
    t.tool.setCrossSection('cd-1');
    t.tool.onKeyDown({ code: 'PageUp', ctrlKey: false, metaKey: false, shiftKey: true } as KeyboardEvent);
    t.click(200, -10);
    // 出口模式：画到地面路另一侧，跨过它，标签有净空
    t.move(700, -150);
    expect(pen(t).mode).toBe('exit');
    expect(t.label().some((l) => l.startsWith('净空'))).toBe(true);
    t.tool.onKeyDown({ code: 'PageDown', ctrlKey: false, metaKey: false, shiftKey: true } as KeyboardEvent);
    t.move(1000, -10);
    expect(pen(t).mode).toBe('connect');
    expect(t.label().some((l) => l.startsWith('净空'))).toBe(false);
  });

  it('普通匝道横断面：同一主线同侧的第二点仍按出口画', () => {
    const t = setup();
    t.click(200, -10);
    t.move(800, -10);
    expect(pen(t).mode).toBe('exit');
  });
});

describe('修路笔选匝道：多笔、完成与撤回', () => {
  it('点空地放中间点、接着画下一笔；Enter 在光标处完成，匝道两段', () => {
    const t = setup();
    t.click(300, -5);
    t.click(460, -50);
    expect(pen(t).viaCount).toBe(1);
    expect(t.executed).toEqual([]);
    t.move(520, -250);
    const plan = pen(t).lastPlan;
    expect(plan?.ok).toBe(true);
    expect(t.key('Enter')).toBe(true);
    expect(t.executed.map((e) => e.label)).toEqual(['修出口']);
    if (!plan?.ok) throw new Error();
    expect(plan.rampSegmentIds.length).toBeGreaterThanOrEqual(2);
    expect(pen(t).viaCount).toBe(0);
  });

  it('光标停在刚放下的中间点上按 Enter：在这个中间点完成（M5-P182）', () => {
    const t = setup();
    t.click(300, -5);
    t.click(460, -50);
    expect(pen(t).viaCount).toBe(1);
    expect(t.key('Enter')).toBe(true);
    expect(t.executed.map((e) => e.label)).toEqual(['修出口']);
  });

  it('不接主线：光标停在刚放下的中间点上按 Enter，在这个中间点完成（M5-P182）', () => {
    const t = setup();
    t.click(300, -200);
    t.click(400, -160);
    t.click(500, -200);
    expect(pen(t).viaCount).toBe(2);
    expect(t.key('Enter')).toBe(true);
    expect(t.executed.map((e) => e.label)).toEqual(['修路']);
  });

  it('Backspace 去掉最后一个中间点；没有中间点时不处理', () => {
    const t = setup();
    t.click(300, -5);
    t.click(460, -50);
    expect(t.key('Backspace')).toBe(true);
    expect(pen(t).viaCount).toBe(0);
    expect(pen(t).active).toBe(true);
  });

  it('Esc 逐个撤回：中间点 → 分流点', () => {
    const t = setup();
    t.click(300, -5);
    t.click(460, -50);
    t.tool.onCancel();
    t.tool.update();
    expect(pen(t).viaCount).toBe(0);
    expect(pen(t).active).toBe(true);
    t.tool.onCancel();
    t.tool.update();
    expect(pen(t).active).toBe(false);
  });

  it('点在已有道路上直接完成', () => {
    const net = buildNet({ 1: v(0, 0), 2: v(1200, 0), 3: v(0, -200), 4: v(1200, -200) }, [
      { id: 1, from: 1, to: 2 },
      { id: 2, from: 3, to: 4, cs: 'collector-4' },
    ]);
    const t = setup(net);
    t.click(300, -5);
    t.click(560, -200);
    expect(t.executed.map((e) => e.label)).toEqual(['修出口']);
  });

  it('修好后的通知写 Ctrl+Z 撤销', () => {
    const t = setup();
    t.click(400, -5);
    t.dbl(600, -120);
    expect(t.notices.at(-1)).toMatch(/^已修出口（Ctrl\+Z 撤销）/);
  });

  it('2 车道匝道：按 4 切换出入口车道数；1 车道匝道不处理', () => {
    const t = setup();
    expect(t.key('Digit4')).toBe(false);
    t.tool.setCrossSection('ramp-2-12m');
    expect(t.key('Digit4')).toBe(true);
    expect(t.tool.getSettings().junctionLanes).toBe('single');
  });
});

describe('修路笔选匝道：标签里的线形数据和规范对照', () => {
  it('匝道长度、转角、最小半径、纵坡、出入口车道数', () => {
    const t = setup();
    t.click(400, -5);
    t.move(600, -120);
    const lines = t.label();
    expect(lines.some((l) => l.startsWith('匝道长度 '))).toBe(true);
    expect(lines.some((l) => l.startsWith('转角 '))).toBe(true);
    expect(lines.some((l) => l.startsWith('最小半径 ') && l.includes('限速 40 km/h'))).toBe(true);
    expect(lines.some((l) => l.startsWith('纵坡 ') && l.includes('限速 40 km/h'))).toBe(true);
    expect(lines).toContain('出入口 单车道变速车道');
  });

  it('抬高远端：纵坡一行上色', () => {
    const t = setup();
    t.click(400, -5);
    for (let i = 0; i < 8; i++) {
      t.tool.onKeyDown({ code: 'PageUp', shiftKey: false, ctrlKey: false, metaKey: false } as unknown as KeyboardEvent);
    }
    t.move(460, -60);
    // 城市快速路上的匝道按 CJJ 152 只有一个最大纵坡（40 km/h 为 8%）
    const grade = t.labelLines().find((l) => l.text.startsWith('纵坡 '))!;
    expect(grade.text).toContain('最大纵坡 8%');
    expect(grade.tone).toBe('warn');
  });
});

describe('修路笔选匝道：在双车道匝道断头上修分岔', () => {
  const trunk = () => buildNet({ 1: v(-600, 0), 2: v(0, 0) }, [{ id: 1, from: 1, to: 2, cs: 'ramp-2-12m' }]);

  it('选中断头，先画左分支、再画右分支，两条一起提交，一条撤销记录', () => {
    const t = setup(trunk());
    t.tool.setCrossSection('ramp-2-12m');
    t.move(2, 1);
    expect(t.label()[0]).toMatch(/断头：修匝道分岔/);
    t.click(2, 1);
    expect(pen(t).mode).toBe('fork');
    t.move(800, 60);
    expect(pen(t).lastForkPlan?.ok).toBe(true);
    t.dbl(800, 60);
    expect(t.executed).toHaveLength(0);
    t.move(800, -60);
    t.dbl(800, -60);
    expect(t.executed.map((e) => e.label)).toEqual(['修匝道分岔']);
    expect(computeJunctionLayout(t.net, 2)!.kind).toBe('ramp-fork');
    t.undo();
    expect(t.net.segmentIds()).toEqual([1]);
  });

  it('第 2 条分支还没画时 Esc 去掉第 1 条分支', () => {
    const t = setup(trunk());
    t.tool.setCrossSection('ramp-2-12m');
    t.click(2, 1);
    t.dbl(800, 60);
    t.tool.onCancel();
    t.tool.update();
    expect(t.hint()).toMatch(/第 1 条分支/);
  });
});

describe('splitMiddle', () => {
  const piece = (x0: number, x1: number) => ({ p0: v(x0, 0), p1: v(x0 + (x1 - x0) / 3, 0), p2: v(x0 + (2 * (x1 - x0)) / 3, 0), p3: v(x1, 0) });
  it('两段以上：在最接近一半长度的接点分开', () => {
    const r = splitMiddle([piece(0, 10), piece(10, 60), piece(60, 100)]);
    expect(r.first.length).toBe(2);
    expect(r.second.length).toBe(1);
    expect(r.ratio).toBeCloseTo(0.6, 3);
  });
  it('一段：在 t = 0.5 分开', () => {
    const r = splitMiddle([piece(0, 100)]);
    expect(r.first[0]!.p3.x).toBeCloseTo(50, 6);
    expect(r.second[0]!.p0.x).toBeCloseTo(50, 6);
  });
});


describe('修路笔选匝道：入口放中间点', () => {
  it('起点后点空地放中间点（不提交），再点主线右侧：入口带中间点，一条撤销记录，线形经过中间点', () => {
    const t = setup();
    t.click(300, -200);
    expect(t.executed).toEqual([]);
    t.click(400, -160);
    expect(t.executed).toEqual([]);
    expect(pen(t).viaCount).toBe(1);
    t.move(700, -5);
    expect(pen(t).mode).toBe('entry');
    const plan = pen(t).lastPlan;
    expect(plan?.ok).toBe(true);
    t.click(700, -5);
    expect(t.executed.map((e) => e.label)).toEqual(['修入口']);
    if (!plan?.ok) throw new Error();
    expect(computeJunctionLayout(t.net, plan.nodeId)?.kind).toBe('merge');
    // 中间点成了匝道上的节点
    expect(t.net.nodeIds().some((id) => Math.hypot(t.net.getNode(id)!.position.x - 400, t.net.getNode(id)!.position.y + 160) < 1e-6)).toBe(true);
    t.undo();
    expect(t.net.segmentCount).toBe(1);
  });

  it('不接主线：放了中间点后双击空地完成，沿中间点修一条匝道类路，一条撤销记录', () => {
    const t = setup();
    t.click(300, -200);
    t.click(400, -160);
    t.move(500, -200);
    expect(pen(t).mode).toBe('draft');
    t.dbl(500, -200);
    expect(t.executed.map((e) => e.label)).toEqual(['修路']);
    expect(t.net.segmentCount).toBeGreaterThanOrEqual(3);
    t.undo();
    expect(t.net.segmentCount).toBe(1);
  });

  it('Backspace 去掉入口的中间点；Esc 没有中间点时放弃起点', () => {
    const t = setup();
    t.click(300, -200);
    t.click(400, -160);
    expect(t.key('Backspace')).toBe(true);
    expect(pen(t).viaCount).toBe(0);
    t.tool.onCancel();
    t.tool.update();
    t.move(500, -200);
    expect(pen(t).mode).toBe('none');
  });
});

describe('修路笔选匝道：交叉点高差按各笔实际高程', () => {
  it('出口的中间点抬高：交叉点处的新路高程按中间点所在的那一笔插值，不按整条两端', () => {
    // 主线向东；一条南北向的地面路在 x = 700 横过匝道
    const n = buildNet({ 1: v(0, 0), 2: v(1200, 0), 3: v(700, -60), 4: v(700, -400) }, [
      { id: 1, from: 1, to: 2 },
      { id: 2, from: 3, to: 4, cs: 'local-2' },
    ]);
    const t = setup(n);
    t.click(300, -5);
    // 第一笔到中间点（离地 6 m），第二笔回到地面
    t.tool.onKeyDown({ code: 'PageUp', ctrlKey: false, metaKey: false, shiftKey: true } as KeyboardEvent);
    t.tool.onKeyDown({ code: 'PageUp', ctrlKey: false, metaKey: false, shiftKey: false } as KeyboardEvent);
    t.click(650, -150);
    expect(pen(t).viaCount).toBe(1);
    t.tool.onKeyDown({ code: 'PageDown', ctrlKey: false, metaKey: false, shiftKey: true } as KeyboardEvent);
    t.tool.onKeyDown({ code: 'PageDown', ctrlKey: false, metaKey: false, shiftKey: false } as KeyboardEvent);
    t.move(900, -250);
    const c = pen(t).crossings;
    expect(c.length).toBe(1);
    // 交点在第二笔上，离中间点很近：高程接近 6 m，远高于整条两端插值（不到 3 m）
    expect(c[0]!.newElevation).toBeGreaterThan(4);
  });
});

describe('修路笔选匝道：分流点吸到主线接缝上', () => {
  it('分流点离接缝不到 3 m：线形从接缝处画，规划通过（path 笔首段起点与节点一致）', () => {
    const net = buildNet({ 1: v(0, 0), 2: v(400, 0), 3: v(1200, 0) }, [
      { id: 1, from: 1, to: 2 },
      { id: 2, from: 2, to: 3 },
    ]);
    const t = setup(net);
    t.click(402, -5);
    t.move(700, -150);
    const plan = pen(t).lastPlan;
    expect(plan?.ok).toBe(true);
    if (!plan?.ok) throw new Error();
    expect(plan.nodeId).toBe(2);
  });
});

describe('修路笔选匝道：主线上方或下方的点按高差判断（M5-P169）', () => {
  const height = (t: ReturnType<typeof setup>, up: boolean, shift: boolean) =>
    t.tool.onKeyDown({ code: up ? 'PageUp' : 'PageDown', ctrlKey: false, metaKey: false, shiftKey: shift } as KeyboardEvent);

  it('入口：笔离主线高差够净空时在主线上方放中间点，调低后再点主线修入口', () => {
    // 起点在主线北侧，中间点跨过主线，合流点在主线南侧（右侧）
    const t = setup();
    t.click(200, 200);
    height(t, true, true);
    height(t, true, false);
    t.move(500, -3);
    expect(pen(t).mode).toBe('draft');
    expect(t.label().some((l) => l.startsWith('中间点：在') && l.includes('上方 6.0 m'))).toBe(true);
    t.click(500, -3);
    expect(t.executed).toEqual([]);
    expect(pen(t).viaCount).toBe(1);
    height(t, false, true);
    t.move(900, -5);
    expect(pen(t).mode).toBe('entry');
    expect(t.label().some((l) => l.startsWith('中间点：'))).toBe(false);
    expect(pen(t).lastPlan?.ok, t.label().join('\n')).toBe(true);
    t.click(900, -5);
    expect(t.executed.map((e) => e.label)).toEqual(['修入口']);
  });

  it('光标直接落在主线上：不论绘制高度，都接这条主线（#140）', () => {
    const picked = { id: null as number | null };
    const t = setup(undefined, picked);
    t.click(300, -200);
    height(t, true, true);
    height(t, true, false);
    picked.id = 1;
    t.move(900, -5);
    expect(pen(t).mode).toBe('entry');
    expect(t.label().some((l) => l.startsWith('中间点：'))).toBe(false);
    expect(pen(t).lastPlan?.ok, t.label().join('\n')).toBe(true);
    t.click(900, -5);
    expect(t.executed.map((e) => e.label)).toEqual(['修入口']);
  });

  it('主线离地 8 m、从地面起笔：直接点主线修入口，合流点用主线高程（#140）', () => {
    const picked = { id: 1 as number | null };
    const net = buildNet({ 1: v(0, 0), 2: v(1200, 0) }, [{ id: 1, from: 1, to: 2 }], { 1: { elevation: 8 }, 2: { elevation: 8 } });
    const t = setup(net, picked);
    picked.id = null;
    t.click(300, -200);
    picked.id = 1;
    t.move(900, -5);
    expect(pen(t).mode).toBe('entry');
    t.click(900, -5);
    expect(t.executed.map((e) => e.label)).toEqual(['修入口']);
    const nodes = t.executed[0]!.cs.nodes?.added ?? [];
    expect(nodes.some((n) => n.elevation === 8)).toBe(true);
  });

  it('连接匝道：两端都直接点在主线上，绘制高度抬高也接主线（#140）', () => {
    const picked = { id: null as number | null };
    const t = setup(buildNet({ 1: v(0, 0), 2: v(1200, 0), 3: v(1200, -500), 4: v(0, -500) }, [
      { id: 1, from: 1, to: 2 },
      { id: 2, from: 3, to: 4 },
    ]), picked);
    picked.id = 1;
    t.click(300, -5);
    height(t, true, true);
    picked.id = 2;
    t.move(300, -495);
    expect(pen(t).mode).toBe('connect');
  });

  it('高差不到净空（4 m）：仍是合流点', () => {
    const t = setup();
    t.click(300, -200);
    height(t, true, true);
    height(t, false, false);
    t.move(700, -5);
    expect(pen(t).mode).toBe('entry');
  });

  it('连接匝道：出口画到另一处主线上方够净空时放中间点，不修连接匝道', () => {
    const t = setup(buildNet({ 1: v(0, 0), 2: v(1200, 0), 3: v(1200, -500), 4: v(0, -500) }, [
      { id: 1, from: 1, to: 2 },
      { id: 2, from: 3, to: 4 },
    ]));
    t.click(300, -5);
    height(t, true, true);
    t.move(500, -495);
    expect(pen(t).mode).toBe('exit');
    t.click(500, -495);
    expect(t.executed).toEqual([]);
    expect(pen(t).viaCount).toBe(1);
    height(t, false, true);
    t.move(300, -495);
    expect(pen(t).mode).toBe('connect');
  });
});
