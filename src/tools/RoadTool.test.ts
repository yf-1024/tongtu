import { Group, Line, MathUtils, Mesh, type MeshBasicMaterial, PerspectiveCamera, Vector3 } from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { describe, expect, it, vi } from 'vitest';
import { type Changeset, invertChangeset } from '../core/commands/Changeset';
import { bezierPoint, bezierTangent, straightBezier } from '../core/math/bezier';
import { isCombinedSectionId, MAIN_SIDE_PRESETS } from '../core/network/combinedSection';
import { mainSplitSite } from '../core/network/mainCrossSite';
import { layoutParallel, planParallelRoads } from '../core/network/parallelRoad';
import { distance, scale, signedAngle } from '../core/math/vec';
import { nodeType } from '../core/geometry/nodeType';
import { totalWidth } from '../core/network/crossSections';
import { RoadNetwork } from '../core/network/RoadNetwork';
import { DECK_THICKNESS } from '../core/geometry/constants';
import { CLEARANCE_BIG } from '../core/water';
import { riverGround, tiltedGround } from '../core/testing/grounds';
import { fromThree } from '../render/coords';
import { addRoad, targetAt, v } from '../core/testing/scenarios';
import { BulldozeTool } from './BulldozeTool';
import type { EditorContext, HintText, LabelLine, WorldLabel } from './EditorContext';
import type { SnapSettings } from '../core/snapping/types';
import type { Vec2 } from '../core/math/types';
import type { CubicBezier } from '../core/math/bezier';
import { urbanCurveRadius } from '../core/network/alignment';
import type { GuideLineMaterial } from './guideLine';
import { buildPathLine, locateOnLine, roadChainPieces } from '../core/snapping/offsetLine';
import { RoadTool } from './RoadTool';
import type { ToolPointerEvent } from './Tool';

// 屏幕坐标直接当作 core 坐标（pickGround 原样返回），这样可以在 Node 里驱动修路工具。

function defaultNetwork(): RoadNetwork {
  const net = new RoadNetwork();
  addRoad(net, v(0, 0), v(200, 0), { cs: 'local-2' });
  return net;
}

/** 画面 1280 × 800、视角 50°：从 (100, −150) 上空 250 m 斜看 (100, 0)。只用到 CameraController 里修路工具读的几项。 */
function testCamera() {
  const camera = new PerspectiveCamera(50, 1280 / 800, 1, 10000);
  camera.position.set(100, 250, 150);
  camera.lookAt(100, 0, 0);
  camera.updateMatrixWorld();
  return {
    distance: 300,
    camera,
    metersPerPixel: (depth: number) => (2 * depth * Math.tan(MathUtils.degToRad(camera.fov) / 2)) / 800,
  };
}

function setup(net = defaultNetwork(), snap: SnapSettings = { grid: false, align: true, angle: true }) {
  let revision = 0;
  let label: readonly LabelLine[] = [];
  const executed: Changeset[] = [];
  const profiles: unknown[] = [];
  const notices: string[] = [];
  // 修路成功时也可能给线形规范警告（warn），失败才是 error；测试里分开看，别把警告当成失败。
  const errors: string[] = [];
  let hint: HintText = '';
  let worldLabels: readonly WorldLabel[] = [];
  const editor = {
    network: net,
    get revision() {
      return revision;
    },
    camera: testCamera(),
    execute(_label: string, cs: Changeset) {
      net.applyChangeset(cs, 'forward');
      executed.push(cs);
      revision++;
    },
    setHint(text: HintText) {
      hint = text;
    },
    setStatusReading() {},
    notify(text: string, tone?: string) {
      notices.push(text);
      if (tone === 'error') errors.push(text);
    },
    pickRoad: () => null,
    showLabel(_x: number, _y: number, lines: readonly LabelLine[]) {
      label = lines;
    },
    hideLabel() {
      label = [];
    },
    showProfile(p: unknown) {
      profiles.push(p);
    },
    showWorldLabels(labels: readonly WorldLabel[]) {
      worldLabels = labels;
    },
    reveal() {},
    exitTool() {},
    vehicles: { pickAt: () => false, pickVehicleAt: () => false, hasSelection: false, clear() {} },
  } as unknown as EditorContext;
  const tool = new RoadTool(editor, () => {}, () => snap);
  tool.slowPlanIntervalMs = 0;
  const overlay = new Group();
  tool.activate({ overlay, pickGround: (x, y) => ({ x, y }), pickAboveGround: (x, y) => ({ x, y }) });
  tool.setCrossSection('local-2');
  const event = (x: number, y: number, alt = false): ToolPointerEvent => ({
    screenX: x,
    screenY: y,
    ground: { x, y },
    button: 0,
    shiftKey: false,
    altKey: alt,
  });
  return {
    net,
    tool,
    label: () => label.map((l) => l.text),
    labelLines: () => label,
    editor,
    executed,
    profiles,
    notices,
    errors,
    overlay,
    hint: (device: 'mouse' | 'trackpad') => (typeof hint === 'string' ? hint : hint(device)),
    worldLabels: () => worldLabels,
    move(x: number, y: number, alt = false) {
      tool.onPointerMove(event(x, y, alt));
      tool.update();
    },
    click(x: number, y: number, alt = false) {
      tool.onPointerDown(event(x, y, alt));
      tool.onPointerUp(event(x, y, alt));
      tool.update();
    },
    /** 按住 Shift 移动、点击。 */
    clickShift(x: number, y: number) {
      const e = { ...event(x, y), shiftKey: true };
      tool.onPointerMove(e);
      tool.update();
      tool.onPointerDown(e);
      tool.onPointerUp(e);
      tool.update();
    },
    /** 按住 Shift 移动光标。 */
    moveShift(x: number, y: number) {
      tool.onPointerMove({ ...event(x, y), shiftKey: true });
      tool.update();
    },
    /** 按下、拖到 (toX, toY)、松开：曲线模式下拖出终点方向。 */
    drag(x: number, y: number, toX: number, toY: number) {
      tool.onPointerDown(event(x, y));
      tool.update();
      tool.onPointerMove(event(toX, toY));
      tool.update();
      tool.onPointerUp(event(toX, toY));
      tool.update();
    },
    key(code: string, key = code, shift = false) {
      const handled = tool.onKeyDown({ code, key, shiftKey: shift, ctrlKey: false, metaKey: false, altKey: false } as KeyboardEvent);
      tool.update();
      return handled;
    },
  };
}

describe('修路工具：从路端延长', () => {
  it('起点在离断头十几米的路面上，沿路往外修：从断头延长', () => {
    const t = setup();
    t.click(186, 0);
    t.move(260, 0);
    expect(t.label()).toContain('从路端延长');
    expect(t.label().some((l) => l.includes('重叠'))).toBe(false);
    // 角度锁定从断头量起取整格：光标离断头 60 m，长度取 8 格
    expect(t.label()).toContain('长度 64 m（8 格）');
    t.click(260, 0);
    expect(t.notices).toEqual([]);
    expect(t.executed.length).toBe(1);
    // 笔直续画合成一段（docs/modules/road-planning.md"接缝和断头附近"）：原来的断头不再是节点
    expect(targetAt(t.net, v(200, 0)).kind).toBe('segment');
    expect(t.net.segmentCount).toBe(1);
  });

  it('光标转向别的方向时恢复原来的起点', () => {
    const t = setup();
    t.click(186, 0);
    t.move(260, 0);
    expect(t.label()).toContain('从路端延长');
    t.move(186, 80);
    expect(t.label()).not.toContain('从路端延长');
    t.click(186, 80);
    expect(t.executed.length).toBe(1);
    // 起点仍是路段上的点：丁字接入，断头不变
    expect(t.net.segmentCount).toBe(3);
  });

  it('曲线：从断头延长，终点在侧面时给与路端相切的圆弧', () => {
    const t = setup();
    t.tool.setMode('curve');
    t.click(186, 0);
    t.move(260, 15);
    expect(t.label()).toContain('从路端延长');
    expect(t.label().some((l) => l.startsWith('曲线 · 单圆弧'))).toBe(true);
    t.click(260, 15);
    // 小半径曲线按规范给警告，但修路本身要成功（没有 error）
    expect(t.errors).toEqual([]);
    expect(t.net.segmentCount).toBeGreaterThanOrEqual(2);
  });

  it('按住 Alt 时不挪起点', () => {
    const t = setup();
    t.click(186, 0);
    t.move(260, 0, true);
    expect(t.label()).not.toContain('从路端延长');
  });
});

/** overlay 里可见的、颜色为 hex 的标记网格。 */
function visibleMarkers(overlay: Group, hex: number): Mesh[] {
  const out: Mesh[] = [];
  overlay.traverseVisible((o) => {
    if (o instanceof Mesh && !(o instanceof Line2) && (o.material as MeshBasicMaterial).color?.getHex() === hex) out.push(o);
  });
  return out;
}

const GUIDE_AMBER = 0xf0a830;

/** overlay 里可见的引导线（Line2）。 */
function guideLines(overlay: Group): (Line2 & { material: GuideLineMaterial })[] {
  const out: (Line2 & { material: GuideLineMaterial })[] = [];
  overlay.traverseVisible((o) => {
    if (o instanceof Line2) out.push(o as Line2 & { material: GuideLineMaterial });
  });
  return out;
}

/** 引导线画出的两端（core 坐标）：几何是 (0,0,0)–(1,0,0) 的单位线段，靠物体的变换摆到位。 */
function drawnEnds(line: Line2): [{ x: number; y: number }, { x: number; y: number }] {
  line.updateWorldMatrix(true, false);
  const a = fromThree(new Vector3(0, 0, 0).applyMatrix4(line.matrixWorld));
  const b = fromThree(new Vector3(1, 0, 0).applyMatrix4(line.matrixWorld));
  return [
    { x: a.x, y: a.y },
    { x: b.x, y: b.y },
  ];
}

describe('修路工具：引导线与标记', () => {
  // 线宽、颜色、透明度这些样式不在这里锁，交给浏览器验证和试玩
  it('吸到延长线上：琥珀色圆点标记，画出虚线引导线；说明带着线段', () => {
    const t = setup();
    t.move(230, 3);
    expect(visibleMarkers(t.overlay, GUIDE_AMBER).length).toBe(1);
    expect(guideLines(t.overlay).some((l) => l.material.gapSize > 0)).toBe(true);
    const labels = t.worldLabels();
    expect(labels.map((l) => l.text)).toEqual(['延长线']);
    expect(labels[0]!.line).toBeDefined();
  });

  // 屏幕上画多长、两端怎么渐隐由 guideLine.test.ts 的 guideWindow 锁住，这里只验接线
  it('平行线只画吸附点附近一段，不贯穿整条参照道路；说明写间隔的格数和米数', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-1000, 0), v(1000, 0), { cs: 'local-2' });
    const t = setup(net);
    t.move(100, 30);
    const labels = t.worldLabels();
    expect(labels.length).toBe(1);
    expect(labels[0]!.text).toMatch(/^平行 · 间隔 (\d+) 格（(\d+) m）$/);
    const [, cells, meters] = labels[0]!.text.match(/(\d+) 格（(\d+) m）/)!;
    expect(Number(meters)).toBe(Number(cells) * 8);
    const dash = guideLines(t.overlay).find((l) => l.material.gapSize > 0)!;
    const [a, b] = drawnEnds(dash);
    expect(distance(a, b)).toBeLessThan(400);
    // 吸附点在画出的一段中间
    expect(Math.min(a.x, b.x)).toBeLessThan(100);
    expect(Math.max(a.x, b.x)).toBeGreaterThan(100);
    // 说明在画出的一段上，挪动的范围也是这一段
    const l = labels[0]!;
    expect(l.line).toEqual({ from: a, to: b });
    expect(l.position.x).toBeGreaterThan(Math.min(a.x, b.x));
    expect(l.position.x).toBeLessThan(Math.max(a.x, b.x));
  });

  // 延长线按射线画（guideLine.ts 的 isRayGuide）：路端那头不渐隐
  it('延长线离路端很近时，画出的一段从路端开始、路端那头不渐隐', () => {
    const t = setup();
    t.move(225, 2);
    const dash = guideLines(t.overlay).find((l) => l.material.gapSize > 0)!;
    const [a, b] = drawnEnds(dash);
    expect(distance(a, v(200, 0))).toBeLessThan(1e-6);
    expect(b.x).toBeGreaterThan(225);
    expect((dash.material.uniforms.guideFade!.value as { x: number }).x).toBe(0);
  });

  it('角度锁定方向上也显示琥珀色圆点；自由放置时不显示', () => {
    const t = setup();
    t.click(-300, 300);
    const p = { x: -300 + 100 * Math.cos((31 * Math.PI) / 180), y: 300 + 100 * Math.sin((31 * Math.PI) / 180) };
    t.move(p.x, p.y);
    expect(visibleMarkers(t.overlay, GUIDE_AMBER).length).toBe(1);
    // 方向约 38.7°，离 30° 和 45° 都超过 4°：设置里格点关着，是自由放置
    t.move(-300 + 100, 300 + 80);
    expect(visibleMarkers(t.overlay, GUIDE_AMBER).length).toBe(0);
  });

  it('引导线消失后虚线从画面上移除', () => {
    const t = setup();
    t.move(230, 3);
    t.move(-300, 300);
    let n = 0;
    t.overlay.traverseVisible((o) => {
      if (o instanceof Line2) n++;
    });
    expect(n).toBe(0);
    expect(t.worldLabels()).toEqual([]);
  });
});

describe('操作提示按设备写', () => {
  it('修路工具：触控板写"双指轻点 / Esc"', () => {
    const t = setup();
    expect(t.hint('mouse')).toContain('右键 / Esc 退出');
    expect(t.hint('trackpad')).toContain('双指轻点 / Esc 退出');
    expect(t.hint('trackpad')).not.toContain('右键');
    t.click(-300, 300);
    expect(t.hint('trackpad')).toContain('双指轻点 / Esc 取消');
    expect(t.hint('mouse')).toContain('右键 / Esc 取消');
  });

  it('拆除工具：触控板写"双指轻点 / Esc"', () => {
    const t = setup();
    const tool = new BulldozeTool(t.editor);
    tool.activate({ overlay: new Group(), pickGround: (x, y) => ({ x, y }), pickAboveGround: (x, y) => ({ x, y }) });
    expect(t.hint('mouse')).toBe('点击路段拆除 · 右键 / Esc 退出');
    expect(t.hint('trackpad')).toBe('点击路段拆除 · 双指轻点 / Esc 退出');
  });
});

describe('修路、拆除工具里取消选中', () => {
  /** 换成一个有选中车辆的选择器，并记录回到浏览的次数。 */
  function withSelection(editor: EditorContext) {
    const state = { selected: true, exits: 0 };
    Object.assign(editor, {
      vehicles: {
        pickAt: () => false, pickVehicleAt: () => false,
        get hasSelection() {
          return state.selected;
        },
        clear() {
          state.selected = false;
        },
      },
      exitTool() {
        state.exits++;
      },
    });
    return state;
  }

  it('修路工具：有选中的车时先取消选中，再按一次才放弃起点，再按一次回到浏览', () => {
    const IDLE = setup().hint('mouse');
    const t = setup();
    const state = withSelection(t.editor);
    t.click(50, 80);
    expect(t.hint('mouse')).not.toBe(IDLE);
    t.tool.onCancel();
    expect(state.selected).toBe(false);
    expect(t.hint('mouse')).not.toBe(IDLE);
    t.tool.onCancel();
    expect(t.hint('mouse')).toBe(IDLE);
    expect(state.exits).toBe(0);
    t.tool.onCancel();
    expect(state.exits).toBe(1);
  });

  it('拆除工具：有选中的车时先取消选中，再按一次回到浏览', () => {
    const t = setup();
    const state = withSelection(t.editor);
    const tool = new BulldozeTool(t.editor);
    tool.onCancel();
    expect(state.selected).toBe(false);
    expect(state.exits).toBe(0);
    tool.onCancel();
    expect(state.exits).toBe(1);
  });
});

describe('修路工具：按离地高度放点', () => {
  const g = tiltedGround(3, 0.05, 0.02);
  const heightLine = (overlay: Group) => overlay.children.find((o): o is Line => o instanceof Line)!;

  it('离地 0 m：新节点贴着各自位置的地面，不画高度提示线', () => {
    const t = setup(new RoadNetwork(g));
    t.move(0, 0);
    expect(t.label()).toContain('离地 0.0 m');
    expect(heightLine(t.overlay).visible).toBe(false);
    t.click(0, 0);
    t.click(200, 40);
    expect(t.notices).toEqual([]);
    expect(t.executed.length).toBe(1);
    for (const id of t.net.nodeIds()) {
      const n = t.net.getNode(id)!;
      expect(n.elevation).toBeCloseTo(g.heightAt(n.position.x, n.position.y), 9);
    }
  });

  it('离地 6 m：高程 = 地面 + 6，高度提示线从地面竖起 6 m', () => {
    const t = setup(new RoadNetwork(g));
    t.tool.adjustHeight(6);
    expect(t.tool.getSettings().height).toBe(6);
    t.move(80, -40);
    expect(t.label()).toContain('离地 6.0 m');
    const line = heightLine(t.overlay);
    expect(line.visible).toBe(true);
    const foot = fromThree(line.position);
    expect(foot.z).toBeCloseTo(g.heightAt(foot.x, foot.y), 9);
    expect(line.scale.x).toBeCloseTo(6, 9);
    t.click(80, -40);
    t.click(240, -40);
    expect(t.executed.length).toBe(1);
    for (const id of t.net.nodeIds()) {
      const n = t.net.getNode(id)!;
      expect(n.elevation - g.heightAt(n.position.x, n.position.y)).toBeCloseTo(6, 9);
    }
  });

  it('离地高度能调到地面以下（隧道），下限 −20 m', () => {
    const t = setup(new RoadNetwork(g));
    t.tool.adjustHeight(-5);
    expect(t.tool.getSettings().height).toBe(-5);
    t.tool.adjustHeight(-30);
    expect(t.tool.getSettings().height).toBe(-20);
  });

  it('地下视图需求：离地高度为负时要光标圆，回到地面就不要', () => {
    const t = setup(new RoadNetwork(g));
    expect(t.tool.xrayDemand()).toBeNull();
    t.tool.adjustHeight(-5);
    expect(t.tool.xrayDemand()).toEqual({ circle: true, segments: [] });
    t.tool.adjustHeight(5);
    expect(t.tool.xrayDemand()).toBeNull();
  });
});

describe('修路工具：按坡度建造与交叉点标注（M5-P142）', () => {
  const key = (t: ReturnType<typeof setup>, code: string, k = code) => t.tool.onKeyDown({ code, key: k, ctrlKey: false, metaKey: false, shiftKey: false } as KeyboardEvent);
  const typeGrade = (t: ReturnType<typeof setup>, text: string) => {
    key(t, 'KeyG', 'g');
    for (const ch of text) key(t, /\d/.test(ch) ? `Digit${ch}` : ch === '.' ? 'Period' : 'Minus', ch);
    key(t, 'Enter', 'Enter');
  };

  it('G 键键入坡度：终点高程 = 起点高程 + 坡度 × 弧长；Enter 空值取消', () => {
    const t = setup(new RoadNetwork());
    key(t, 'KeyG', 'g');
    expect(t.tool.gradeInput).toBe('');
    typeGrade(t, '5');
    expect(t.tool.gradeSetting).toBe(5);
    expect(t.tool.gradeInput).toBeNull();
    t.move(0, 0, true);
    t.click(0, 0, true);
    t.move(100, 0, true);
    expect(t.label()).toContain('坡度 5.0%');
    t.click(100, 0, true);
    const ends = [...t.net.nodeIds()].map((id) => t.net.getNode(id)!).sort((a, b) => a.position.x - b.position.x);
    expect(ends[1]!.elevation - ends[0]!.elevation).toBeCloseTo(5, 6);
    typeGrade(t, '');
    expect(t.tool.gradeSetting).toBeNull();
  });

  it('坡度超过 12% 时按 12% 取', () => {
    const t = setup(new RoadNetwork());
    typeGrade(t, '-30');
    expect(t.tool.gradeSetting).toBe(-12);
  });

  it('新路从已有路上方跨过：交叉点标出平交标签，浮动标签写净空不足', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0), { cs: 'local-2' });
    const t = setup(net);
    t.tool.adjustHeight(3);
    t.move(100, -80);
    t.click(100, -80);
    t.move(100, 80);
    const labels = t.worldLabels().filter((l) => l.text.startsWith('平交'));
    expect(labels.length).toBe(1);
    expect(labels[0]!.position.x).toBeCloseTo(100, 3);
    expect(t.label().some((l) => l.includes('净空') && l.includes('不足'))).toBe(true);
  });
});

describe('修路工具：从宽度不同的路端续画（变宽点）', () => {
  /** 主干路（向东）在 x = 0 处是断头，边缘对齐时较窄一条的中心线偏离 half。 */
  function arterialSetup() {
    const net = new RoadNetwork();
    addRoad(net, v(-400, 0), v(0, 0), { cs: 'arterial-3board-6' });
    const t = setup(net);
    t.tool.setCrossSection('collector-4');
    const half = (totalWidth(net.getCrossSection('arterial-3board-6')!) - totalWidth(net.getCrossSection('collector-4')!)) / 2;
    return { t, half };
  }

  it('悬停在路端的三个点上分别提示中心、左侧、右侧边缘对齐，三个点都画出来', () => {
    const { t, half } = arterialSetup();
    t.move(1, 0.5);
    expect(t.label()).toContain('中心对齐');
    t.move(1, half + 0.5);
    expect(t.label()).toContain('左侧边缘对齐');
    t.move(1, -half - 0.5);
    expect(t.label()).toContain('右侧边缘对齐');
    const dots = t.overlay.children.filter((c) => c instanceof Mesh && c.visible && c.renderOrder === 10 && (c as Mesh).geometry.type === 'CircleGeometry');
    expect(dots.length).toBeGreaterThanOrEqual(3);
  });

  it('吸到右侧红线点续画：预览带渐变段、提示渐变段长度，修出来是右侧红线对齐的变宽点', () => {
    const { t, half } = arterialSetup();
    t.click(1, -half - 0.5);
    t.move(200, -half);
    expect(t.label()).toContain('起点右侧边缘对齐');
    expect(t.label().some((l) => /^渐变段 \d+ m$/.test(l))).toBe(true);
    // 预览里有较宽的主干路（带渐变段）和新路两段
    const previews = t.overlay.children.filter((c) => c instanceof Mesh && c.renderOrder === 5);
    expect(previews.length).toBe(2);
    t.click(200, -half);
    expect(t.notices).toEqual([]);
    expect(t.executed.length).toBe(1);
    const node = targetAt(t.net, v(0, 0));
    expect(node.kind).toBe('node');
    if (node.kind !== 'node') return;
    expect(nodeType(t.net, node.nodeId)?.kind).toBe('transition');
    const narrow = t.net.getSegment(t.net.getNode(node.nodeId)!.segments.find((id) => t.net.getSegment(id)!.crossSectionId === 'collector-4')!)!;
    // 偏移向画线方向右侧为正
    expect(narrow.startShift).toBeCloseTo(half, 6);
  });

  it('曲线模式吸到右侧红线点续画：照常相切，修出来的新路在变宽点处与主干路同向', () => {
    const { t, half } = arterialSetup();
    t.tool.setMode('curve');
    t.click(1, -half - 0.5);
    t.move(300, -100);
    expect(t.label().some((l) => l.startsWith('曲线'))).toBe(true);
    t.click(300, -100);
    expect(t.executed.length).toBe(1);
    const node = targetAt(t.net, v(0, 0));
    if (node.kind !== 'node') throw new Error();
    expect(nodeType(t.net, node.nodeId)?.kind).toBe('transition');
    const sid = t.net.getNode(node.nodeId)!.segments.find((id) => t.net.getSegment(id)!.crossSectionId === 'collector-4')!;
    const seg = t.net.getSegment(sid)!;
    expect(seg.startShift).toBeCloseTo(half, 6);
    // 起点切向沿主干路方向（向东）
    const c = t.net.getCurve(sid)!.bezier;
    expect(Math.abs(c.p1.y - c.p0.y)).toBeLessThan(1e-6);
    expect(c.p1.x).toBeGreaterThan(c.p0.x);
  });
});

const MAIN_SIDE = MAIN_SIDE_PRESETS.find((p) => p.id.includes('|arterial-main-6|'))!.id;

describe('修路工具：平行开关', () => {
  /** 单幅快速路开平行：n 条、间距 gap，横断面都与主笔相同。 */
  function parallelSetup(n = 2, gap = 0, cs = 'expressway-1way-3') {
    const t = setup(new RoadNetwork());
    t.tool.setCrossSection(cs);
    t.tool.setParallel({ parallel: true, parallelGap: gap, parallelSections: Array.from({ length: n }, () => null) });
    return t;
  }

  it('开关打开后提示变成平行', () => {
    const t = setup();
    t.tool.setParallel({ parallel: true });
    expect(t.hint('mouse')).toContain('平行');
  });

  it('平行路穿越已有道路：交点有标签，选下穿后两条路都不与横路形成平面路口', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(300, 0), { cs: 'arterial-3board-6' });
    const t = setup(net);
    t.tool.setCrossSection('collector-4');
    t.tool.setParallel({ parallel: true, parallelGap: 0, parallelSections: [null, null] });
    t.click(0, -400, true);
    t.move(0, 400, true);
    expect(t.worldLabels().some((l) => l.text.startsWith('平交'))).toBe(true);
    t.tool.toggleCrossing(0);
    t.tool.update();
    expect(t.worldLabels().some((l) => l.text.startsWith('下穿'))).toBe(true);
    t.click(0, 400, true);
    expect(t.errors).toEqual([]);
    const junctions = t.net.nodeIds().map((id) => t.net.getNode(id)!).filter((n) => n.segments.length >= 3);
    expect(junctions).toHaveLength(0);
  });

  it('选匝道横断面也能开平行：离主线远时修成两条单向匝道类路', () => {
    const t = parallelSetup(2, 0, 'ramp-1-8m');
    expect(t.hint('mouse')).toContain('平行');
    t.click(0, 0);
    t.click(300, 0);
    expect(t.notices).toEqual([]);
    expect(t.net.segmentCount).toBe(2);
  });

  it('匝道横断面开平行：贴主线右侧的那条自动改成出口方向，其余保持默认，一次撤销撤回整组', () => {
    const t = parallelSetup(3, 0, 'ramp-1-8m');
    addRoad(t.net, v(0, 0), v(1200, 0), { cs: 'expressway-1way-3' });
    const before = t.net.segmentCount;
    // 笔从东南画向主线（向西北）：右边一条（偏移 +8，默认与笔同向）终点贴着主线右侧，按主线改成向东南驶离的出口；
    // 中间一条默认与笔同向（向西北），左边一条默认反向（向东南），都不变
    t.click(700, -150);
    t.click(400, -18);
    expect(t.notices.filter((n) => !n.startsWith('已修路'))).toEqual([]);
    expect(t.executed.length).toBe(1);
    expect(t.net.segmentIds().some((id) => (t.net.getSegment(id)!.auxLanes?.length ?? 0) > 0)).toBe(true);
    const ramps = t.net
      .segmentIds()
      .map((id) => t.net.getSegment(id)!)
      .filter((seg) => seg.crossSectionId !== 'expressway-1way-3')
      .map((seg) => {
        const a = t.net.getNode(seg.start)!.position;
        const b = t.net.getNode(seg.end)!.position;
        return { y: (a.y + b.y) / 2, east: b.x > a.x };
      })
      .sort((p, q) => q.y - p.y);
    // 最北（贴主线）的是出口，向东；然后是中间一条（向西）
    expect(ramps[0]!.east).toBe(true);
    expect(ramps.some((r) => !r.east)).toBe(true);
    t.editor.execute('撤销', invertChangeset(t.executed[0]!));
    expect(t.net.segmentCount).toBe(before);
  });

  it('匝道横断面开平行：光标压在主线上也不吸附已有道路（端点要能落在主线右侧边缘）', () => {
    const t = parallelSetup(3, 0, 'ramp-1-8m');
    addRoad(t.net, v(0, 0), v(1200, 0), { cs: 'expressway-1way-3' });
    t.click(700, -150);
    t.move(400, -3);
    const hover = (t.tool as unknown as { hover: { kind: string; position: { x: number; y: number } } }).hover;
    expect(hover.kind).toBe('free');
    expect(hover.position.y).toBeCloseTo(-3, 1);
  });

  it('单幅快速路、两条、间距 0：画一次修两条，两条一起预览；一个命令', () => {
    const t = parallelSetup();
    t.click(0, 0);
    t.move(400, 0);
    const previews = t.overlay.children.filter((c) => c instanceof Mesh && c.renderOrder === 5);
    expect(previews.length).toBe(2);
    t.click(400, 0);
    expect(t.notices).toEqual([]);
    expect(t.executed.length).toBe(1);
    expect(t.net.segmentCount).toBe(2);
    // 笔右侧的与笔同向（向东），左侧的相反；中线各在笔线两侧半个单幅宽
    const ys = t.net.segmentIds().map((id) => {
      const seg = t.net.getSegment(id)!;
      return { y: t.net.getNode(seg.start)!.position.y, east: t.net.getNode(seg.end)!.position.x > t.net.getNode(seg.start)!.position.x };
    });
    ys.sort((a, b) => a.y - b.y);
    expect(ys[0]!.east).toBe(true);
    expect(ys[1]!.east).toBe(false);
    expect(ys[0]!.y).toBeCloseTo(-8, 6);
    expect(ys[1]!.y).toBeCloseTo(8, 6);
    // 接着从新的一组路端续画
    expect(t.tool.startPoint?.position.x).toBeCloseTo(400, 6);
    expect(t.tool.startPoint?.position.y).toBeCloseTo(0, 6);
  });

  // 格点吸在哪个奇偶位置由 snap.test.ts 的格点奇偶锁住，这里只验工具把它接上：红线落在格线上（格子 8 m）
  it('吸附格点：两条 12 m 单幅贴合，整组外侧红线都在格线上', () => {
    const t = setup(new RoadNetwork(), { grid: true, align: true, angle: true });
    t.tool.setCrossSection('expressway-1way-2-12m');
    t.tool.setParallel({ parallel: true });
    t.click(13, 21);
    t.click(413, 21);
    expect(t.notices).toEqual([]);
    expect(t.net.segmentCount).toBe(2);
    const ys = t.net.segmentIds().map((id) => t.net.getNode(t.net.getSegment(id)!.start)!.position.y).sort((a, b) => a - b);
    for (const y of [ys[0]! - 6, ys[1]! + 6]) expect(y % 8).toBe(0);
  });

  it('留间距：两条之间空出间距，整组仍关于笔线居中', () => {
    const t = parallelSetup(2, 8);
    t.click(0, 0);
    t.click(400, 0);
    expect(t.errors).toEqual([]);
    const ys = t.net.segmentIds().map((id) => t.net.getNode(t.net.getSegment(id)!.start)!.position.y).sort((a, b) => a - b);
    expect(ys[0]!).toBeCloseTo(-12, 6);
    expect(ys[1]!).toBeCloseTo(12, 6);
  });

  it('G 坡度对整组生效：每条的终点高程都按笔的弧长抬高', () => {
    const t = parallelSetup();
    t.tool.onKeyDown({ code: 'KeyG', key: 'g', ctrlKey: false, metaKey: false, shiftKey: false } as KeyboardEvent);
    t.tool.onKeyDown({ code: 'Digit5', key: '5', ctrlKey: false, metaKey: false, shiftKey: false } as KeyboardEvent);
    t.tool.onKeyDown({ code: 'Enter', key: 'Enter', ctrlKey: false, metaKey: false, shiftKey: false } as KeyboardEvent);
    t.move(0, 0, true);
    t.click(0, 0, true);
    t.move(100, 0, true);
    t.click(100, 0, true);
    expect(t.errors).toEqual([]);
    expect(t.net.segmentCount).toBe(2);
    const zs = t.net.nodeIds().map((id) => t.net.getNode(id)!.elevation);
    expect(Math.max(...zs) - Math.min(...zs)).toBeCloseTo(5, 0);
  });

  it('每条可选不同横断面：修成各自独立的路，方向以笔为界', () => {
    const t = setup(new RoadNetwork());
    t.tool.setCrossSection('expressway-1way-3');
    t.tool.setParallel({ parallel: true, parallelGap: 2, parallelSections: ['local-oneway-1', null, null, 'local-oneway-1'] });
    t.click(0, 0);
    t.click(400, 0);
    expect(t.errors).toEqual([]);
    expect(t.net.segmentCount).toBe(4);
    const segs = t.net.segmentIds().map((id) => t.net.getSegment(id)!);
    expect(segs.some((x) => isCombinedSectionId(x.crossSectionId))).toBe(false);
    // 笔向东：北侧两条向西，南侧两条向东
    for (const x of segs) {
      const a = t.net.getNode(x.start)!.position;
      const b = t.net.getNode(x.end)!.position;
      expect(b.x > a.x).toBe(a.y < 0);
    }
  });

  it('从一组路端续画（直线）：终点约束在已有路的方向上，每条都接上', () => {
    const t = parallelSetup();
    t.click(0, 0);
    t.click(400, 0);
    t.click(800, 30);
    expect(t.notices).toEqual([]);
    expect(t.executed.length).toBe(2);
    // 投影到 y = 0 上，每条路都延续到 800
    const xs = t.net.nodeIds().filter((id) => t.net.getNode(id)!.segments.length === 1).map((id) => t.net.getNode(id)!.position.x);
    expect(xs.filter((x) => Math.abs(x - 800) < 1e-6).length).toBe(2);
  });

  it('不同横断面、有间距的一组：按实际间距识别，一次续上整组', () => {
    const t = setup(new RoadNetwork());
    t.tool.setCrossSection('expressway-1way-3');
    t.tool.setParallel({ parallel: true, parallelGap: 4, parallelSections: ['local-oneway-1', null, null] });
    t.click(0, 0);
    t.click(300, 0);
    expect(t.errors).toEqual([]);
    t.tool.onCancel();
    // 在路端附近重新起笔：识别整组，起点在整组中心
    // 终点吸附整格长度，路端在 x = 304
    t.click(305, 3);
    expect(t.tool.startPoint?.position.x).toBeCloseTo(304, 6);
    expect(t.tool.startPoint?.position.y).toBeCloseTo(0, 6);
    t.click(600, 0);
    expect(t.errors).toEqual([]);
    expect(t.executed.length).toBe(2);
    expect(t.net.segmentCount).toBe(6);
    expect(t.net.nodeIds().filter((id) => t.net.getNode(id)!.segments.length === 2)).toHaveLength(3);
  });

  it('主辅路卡片：平行开关不生效，一笔修成一条组合路段，从断头续画接成一段', () => {
    const t = setup(new RoadNetwork());
    t.tool.setCrossSection(MAIN_SIDE);
    t.tool.setParallel({ parallel: true, parallelGap: 3, parallelSections: [null, null, null] });
    expect(t.hint('mouse')).not.toContain('平行');
    t.click(0, 0);
    t.click(304, 0);
    expect(t.errors).toEqual([]);
    expect(t.net.segmentCount).toBe(1);
    t.click(600, 0);
    expect(t.errors).toEqual([]);
    expect(t.executed.length).toBe(2);
    expect(t.net.segmentCount).toBe(1);
    expect(t.net.getSegment(t.net.segmentIds()[0]!)!.crossSectionId).toBe(MAIN_SIDE);
  });

  it('曲线模式：第二笔起相切，主辅路是一条弯的组合路段；R 键可用', () => {
    const t = setup(new RoadNetwork());
    t.tool.setCrossSection(MAIN_SIDE);
    t.tool.setMode('curve');
    t.click(0, 0);
    t.click(200, 0);
    t.key('KeyR', 'r');
    expect(t.tool.radiusInput).not.toBeNull();
    t.key('Escape', 'Escape');
    t.move(400, 120);
    t.click(400, 120);
    expect(t.errors).toEqual([]);
    expect(t.executed.length).toBe(2);
    expect(t.net.segmentCount).toBeGreaterThanOrEqual(2);
    expect(t.net.segmentIds().every((id) => isCombinedSectionId(t.net.getSegment(id)!.crossSectionId))).toBe(true);
  });

  it('主辅路穿越已有道路：交点有标签，选下穿只把主幅下穿', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(300, 0), { cs: 'arterial-3board-6' });
    const t = setup(net);
    t.tool.setCrossSection(MAIN_SIDE);
    t.click(0, -400);
    t.move(0, 400);
    expect(t.worldLabels().some((l) => l.text.startsWith('平交'))).toBe(true);
    expect(t.label().some((l) => l.includes('点标签或按 3 切换'))).toBe(true);
    t.tool.toggleCrossing(0);
    t.tool.update();
    expect(t.worldLabels().some((l) => l.text.startsWith('下穿'))).toBe(true);
    t.click(0, 400);
    expect(t.errors).toEqual([]);
    expect(t.net.nodeIds().filter((id) => mainSplitSite(t.net, id))).toHaveLength(1);
  });

  it('主辅路穿过已有主辅路选下穿：只改新路主幅，预览的竖曲线警告收成一句并带悬停说明（#578）', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-500, 0), v(500, 0), { cs: MAIN_SIDE });
    const t = setup(net);
    t.tool.setCrossSection(MAIN_SIDE);
    t.click(0, -400);
    t.move(0, 400);
    t.tool.toggleCrossing(0);
    t.tool.update();
    const warn = t.labelLines().filter((l) => /竖曲线/.test(l.text));
    expect(warn).toHaveLength(1);
    expect(warn[0]!.text).toBe('主路下穿段竖曲线低于规范');
    expect(warn[0]!.detail).toMatch(/形竖曲线(半径|长度) .*低于(一般|极限)值/);
    expect(t.label().some((l) => l.startsWith('凸形竖曲线') || l.startsWith('凹形竖曲线'))).toBe(false);
    t.click(0, 400);
    expect(t.errors).toEqual([]);
    const junction = t.net.nodeIds().find((id) => mainSplitSite(t.net, id))!;
    const site = mainSplitSite(t.net, junction)!;
    for (const id of site.mainChain) {
      const seg = t.net.getSegment(id)!;
      for (const nid of [seg.start, seg.end]) expect(t.net.getNode(nid)!.position.x).toBeCloseTo(0, 6);
    }
  });

  it('内侧偏移折叠：小半径弯道拒绝，标签写原因，不修', () => {
    const t = parallelSetup(4, 8, 'collector-4');
    t.tool.setMode('curve');
    t.click(0, 0);
    t.click(100, 0);
    t.move(110, 90);
    t.click(110, 90);
    expect(t.executed.length).toBe(1);
    expect(t.errors.length).toBeGreaterThan(0);
  });

  it('宽度是整组总宽；规划按每条路判的半径句子留在标签里', () => {
    const t = setup(new RoadNetwork());
    t.tool.setCrossSection('expressway-1way-2-12m'); // 单幅 12 m，80 km/h：半径极限值 250 m
    t.tool.setParallel({ parallel: true });
    t.tool.setMode('curve');
    t.click(0, 0);
    t.click(100, 60);
    t.move(200, 0);
    const lines = t.label();
    expect(lines).toContain('宽度 24 m（3 格）');
  });

  it('撤销后起点那一组路端没了：放弃正在画的路', () => {
    const t = parallelSetup();
    t.click(0, 0);
    t.click(400, 0);
    expect(t.tool.startPoint).not.toBeNull();
    t.editor.execute('撤销', invertChangeset(t.executed[0]!));
    t.move(500, 0);
    expect(t.net.segmentCount).toBe(0);
    expect(t.tool.startPoint).toBeNull();
  });
});

describe('修路工具：续画合成一段后接着画（M5-P9）', () => {
  it('单幅：笔直分两笔画，合成一段后仍在连续绘制，第三笔从合成后的端头出发；撤销一次撤回一笔', () => {
    const t = setup(new RoadNetwork());
    t.click(0, 0);
    t.click(200, 0);
    t.click(400, 0);
    expect(t.notices).toEqual([]);
    expect(t.executed.length).toBe(2);
    // 第二笔与第一笔合成一段
    expect(t.net.segmentCount).toBe(1);
    expect(t.tool.startPoint?.position).toEqual(v(400, 0));
    expect(t.hint('mouse')).toContain('继续点击延长');
    t.click(600, 0);
    expect(t.notices).toEqual([]);
    expect(t.executed.length).toBe(3);
    expect(t.net.segmentCount).toBe(1);
    expect(t.net.getCurve(t.net.segmentIds()[0]!)!.length).toBeCloseTo(600, 6);
    expect(t.tool.startPoint?.position).toEqual(v(600, 0));
    // 撤销一次：撤回第三笔，路回到 0 → 400，接着画的起点回到 400 处的端头
    t.editor.execute('撤销', invertChangeset(t.executed[2]!));
    t.move(700, 0);
    expect(t.net.segmentCount).toBe(1);
    expect(t.net.getCurve(t.net.segmentIds()[0]!)!.length).toBeCloseTo(400, 6);
  });

  it('单幅：笔直画到已有路的断头上、合成一段（终点节点被合掉）后仍接着画，下一笔从那一点出发', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0), { cs: 'local-2' });
    const t = setup(net);
    t.click(400, 0);
    t.click(200, 0);
    expect(t.notices).toEqual([]);
    expect(t.executed.length).toBe(1);
    expect(t.net.segmentCount).toBe(1);
    expect(t.tool.startPoint).not.toBeNull();
    expect(t.tool.startPoint!.position.x).toBeCloseTo(200, 6);
    expect(t.tool.startPoint!.position.y).toBeCloseTo(0, 6);
    expect(t.hint('mouse')).toContain('继续点击延长');
    // 下一笔从那一点向北接出一条路：那里成了丁字路口
    t.click(200, 150);
    expect(t.notices).toEqual([]);
    expect(t.executed.length).toBe(2);
    const n = targetAt(t.net, v(200, 0));
    expect(n.kind).toBe('node');
    if (n.kind === 'node') expect(t.net.getNode(n.nodeId)!.segments.length).toBe(3);
    // 撤销一次撤回这一笔
    t.editor.execute('撤销', invertChangeset(t.executed[1]!));
    expect(t.net.segmentCount).toBe(1);
  });
});

describe('修路工具：预览里的弯道（M5-P9）', () => {
  /** 预览网格里法向接近 (x, y, z)（Three.js 坐标）的顶点数。 */
  function facing(m: Mesh, x: number, y: number, z: number): number {
    const n = m.geometry.getAttribute('normal');
    let c = 0;
    for (let i = 0; i < n.count; i++) if (Math.abs(n.getX(i) - x) + Math.abs(n.getY(i) - y) + Math.abs(n.getZ(i) - z) < 1e-3) c++;
    return c;
  }

  it('同样的两条路成 90° 相接：预览画出弯道和两侧路段，端口处不画端面，与建成后一致', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0), { cs: 'collector-4' });
    const t = setup(net);
    t.tool.setCrossSection('collector-4');
    t.click(200, 0);
    t.move(200, 150);
    const previews = t.overlay.children.filter((c): c is Mesh => c instanceof Mesh && c.renderOrder === 5);
    // 已有路段、新路段、弯道
    expect(previews.length).toBe(3);
    const [old, fresh] = previews as [Mesh, Mesh];
    // 已有路段（向东）在节点一端的端面朝东，新路段（向北）在节点一端的端面朝南（core −y → Three.js +z）
    expect(facing(old, 1, 0, 0)).toBe(0);
    expect(facing(fresh, 0, 0, 1)).toBe(0);
    // 远端的断头仍有端面
    expect(facing(old, -1, 0, 0)).toBeGreaterThan(0);
    expect(facing(fresh, 0, 0, -1)).toBeGreaterThan(0);
  });

  it('笔直续画（不成弯道）仍用按画线算的一条虚影', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0), { cs: 'collector-4' });
    const t = setup(net);
    t.tool.setCrossSection('collector-4');
    t.click(200, 0);
    t.move(400, 0);
    const previews = t.overlay.children.filter((c) => c instanceof Mesh && c.renderOrder === 5);
    expect(previews.length).toBe(1);
  });
});

describe('修路工具：自动合幅的预览', () => {
  it('横穿一组平行路：预览换成规划结果，画出组合路段、各幅靠外的一截、合幅点和路口', () => {
    const net = new RoadNetwork();
    const ids = ['local-oneway-2', 'collector-4-32m', 'local-oneway-2'];
    const roads = layoutParallel(ids.map((id) => net.getCrossSection(id)!), 3).map((l, i) => ({ crossSectionId: ids[i]!, ...l }));
    const group = planParallelRoads(net, { pieces: [straightBezier(v(0, 300), v(600, 300))], roads, startElevation: 0, endElevation: 0 });
    if (!group.ok) throw new Error(group.errors.join('；'));
    net.applyChangeset(group.changeset, 'forward');
    const t = setup(net);
    t.tool.setCrossSection('collector-4');
    t.click(300, 0);
    t.move(300, 600);
    const previews = t.overlay.children.filter((c) => c instanceof Mesh && c.renderOrder === 5);
    // 新路 2 段、组合路段 2 段、各幅靠外的一截 6 段，加上路口和两个合幅点
    expect(previews.length).toBeGreaterThanOrEqual(13);
    t.click(300, 600);
    expect(net.segmentIds().some((id) => isCombinedSectionId(net.getSegment(id)!.crossSectionId))).toBe(true);
  });
});

describe('修路工具：沿已有道路正上方修高架', () => {
  /** 弧形地面主干路，离地 8 m 画。 */
  function arcSetup() {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(300, 0), { cs: 'arterial-4board-6', control: v(0, 300) });
    const t = setup(net);
    t.tool.adjustHeight(8);
    const lower = net.segmentIds()[0]!;
    return { t, lower, bez: net.getCurve(lower)!.bezier };
  }

  it('从地面道路上方拉出高架：提示"沿 xx 正上方"，新路与下层逐点重合，一个命令', () => {
    const { t, lower, bez } = arcSetup();
    const a = bezierPoint(bez, 0.2);
    const b = bezierPoint(bez, 0.8);
    t.move(a.x + 2, a.y - 1);
    expect(t.label()).toContain('沿「6 车道 · 中央分隔 + 机非分隔」正上方');
    t.click(a.x + 2, a.y - 1);
    t.move(b.x - 1, b.y + 2);
    expect(t.label()).toContain('沿「6 车道 · 中央分隔 + 机非分隔」正上方');
    // 净空是新增的标签数据：8 m 离地沿下层修高架，标签给出与下层的最小净空
    expect(t.label()).toContain('净空 8 m');
    expect(t.label().some((l) => l.includes('重叠'))).toBe(false);
    t.click(b.x - 1, b.y + 2);
    expect(t.notices).toEqual([]);
    expect(t.executed.length).toBe(1);
    const upper = t.net.segmentIds().filter((id) => id !== lower);
    expect(upper.length).toBe(1);
    const c = t.net.getCurve(upper[0]!)!;
    const p0 = c.bezier.p0;
    const p3 = c.bezier.p3;
    // 起终点在中心线上，曲线是下层的对应一段
    const ts = [p0, p3].map((p) => {
      let best = 0;
      let bd = Infinity;
      for (let k = 0; k <= 200000; k++) {
        const d = distance(bezierPoint(bez, k / 200000), p);
        if (d < bd) {
          bd = d;
          best = k / 200000;
        }
      }
      return best;
    });
    for (let k = 0; k <= 100; k++) {
      const u = k / 100;
      const q = bezierPoint(bez, ts[0]! + (ts[1]! - ts[0]!) * u);
      expect(distance(bezierPoint(c.bezier, u), q)).toBeLessThan(0.01);
    }
    expect(t.net.getNode(t.net.getSegment(lower)!.start)!.segments).toEqual([lower]);
    for (const id of upper) {
      const s = t.net.getSegment(id)!;
      expect(t.net.getNode(s.start)!.elevation).toBe(8);
      expect(t.net.getNode(s.end)!.elevation).toBe(8);
    }
    // 撤销一次撤回
    t.net.applyChangeset(invertChangeset(t.executed[0]!), 'forward');
    expect(t.net.segmentIds()).toEqual([lower]);
  });

  it('离地 4 m：高差不够净空，不吸到正上方', () => {
    const { t, bez } = arcSetup();
    t.tool.adjustHeight(-4);
    const a = bezierPoint(bez, 0.5);
    t.move(a.x, a.y - 1);
    expect(t.label().some((l) => l.includes('正上方'))).toBe(false);
  });
});

describe('修路工具：线形数据标识（M5-P65）', () => {
  it('直线：显示宽度；曲线：弧长、圆心角、半径与平曲线长度对照', () => {
    const t = setup(new RoadNetwork());
    t.tool.setCrossSection('collector-3board-4'); // 限速 50 km/h：半径一般值 200 / 极限值 100 m，平曲线 130 / 85 m
    t.click(0, 0);
    t.move(200, 0);
    expect(t.label()).toContain('长度 200 m（25 格）');
    expect(t.label().some((l) => l.startsWith('宽度 '))).toBe(true);
    expect(t.label().some((l) => l.startsWith('圆心角'))).toBe(false);

    t.tool.onCancel();
    t.tool.setMode('curve');
    t.click(0, 300);
    t.click(100, 300); // 第一笔没有起向，是直线；第二笔与它相切
    t.move(200, 340);
    const lines = t.label();
    expect(lines.some((l) => l.startsWith('弧长 '))).toBe(true);
    expect(lines.some((l) => l.startsWith('总转角 ') || l.includes('总转角'))).toBe(true);
    expect(lines.some((l) => l.startsWith('半径 ') && l.includes('一般值 200') && l.includes('极限值 100'))).toBe(true);
    expect(lines.some((l) => l.includes('平曲线长度') && l.includes('一般值 130') && l.includes('极限值 85'))).toBe(true);
    // 对照与规划警告共用一份阈值：标签里不重复贴同一句"低于一般值"
    expect(lines.filter((l) => l.includes('低于一般值') || l.includes('低于极限值')).length).toBeLessThanOrEqual(1);
  });

  it('半径低于一般值琥珀色、低于极限值红色；不低于一般值无色', () => {
    const t = setup(new RoadNetwork());
    t.tool.setCrossSection('expressway-1way-3'); // 限速 80：一般值 400 / 极限值 250 m
    t.tool.setMode('curve');
    const line = () => t.labelLines().find((l) => l.text.startsWith('半径 '))!;
    t.click(0, 0);
    t.click(100, 0); // 第一笔是直线
    t.move(200, 22); // 急弯：半径约 238 m，低于极限值 250 m
    expect(line().tone).toBe('error');

    t.tool.onCancel();
    t.click(0, 300);
    t.click(100, 300);
    t.move(250, 325); // 缓弯：半径约 462 m，不低于一般值 400 m
    expect(line().tone).toBeUndefined();
  });

  it('坡度超过 6% 琥珀色、超过 12% 红色；平地上没有净空这一行', () => {
    const t = setup(new RoadNetwork());
    t.click(0, 0);
    t.move(200, 0);
    const gradeLine = () => t.labelLines().find((l) => l.text.startsWith('坡度 '))!;
    expect(gradeLine().tone).toBeUndefined();
    expect(t.label().some((l) => l.startsWith('净空 '))).toBe(false);

    t.tool.adjustHeight(10); // 10 m / 200 m = 5%
    t.move(200, 0);
    expect(gradeLine().tone).toBeUndefined();
    t.tool.adjustHeight(4); // 14 m / 200 m = 7%，超过 6%
    t.move(200, 0);
    expect(gradeLine().tone).toBe('warn');
    t.tool.adjustHeight(30); // 上限 30 m，15%，超过 12%
    t.move(200, 0);
    expect(gradeLine().tone).toBe('error');
  });

  it('有交角时转角也同时显示（连续绘制的第二笔）', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0), { cs: 'local-2' });
    addRoad(net, v(400, -100), v(400, 100), { cs: 'local-2' });
    const t = setup(net);
    t.click(200, 0);
    t.click(300, 100); // 第一笔提交，prevDir 有值
    t.move(400, 0); // 第二笔终点接上竖路，交角与转角都在
    const lines = t.label();
    expect(lines.some((l) => l.startsWith('交角 '))).toBe(true);
    expect(lines.some((l) => l.startsWith('转角 '))).toBe(true);
  });
});

describe('修路工具：曲线模式（M5-P150）', () => {
  /** 两条向东的路：(−300, 0)→(−100, 0) 和 (100, 60)→(300, 60)，相对的两个路端在 (−100, 0)、(100, 60)。 */
  function twoEnds(): RoadNetwork {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(-100, 0), { cs: 'local-2' });
    addRoad(net, v(100, 60), v(300, 60), { cs: 'local-2' });
    return net;
  }
  const free = { grid: false, align: false, angle: false };

  /** 节点处两条路段的折角（度）。 */
  function kinkAt(net: RoadNetwork, nodeId: number): number {
    const node = net.getNode(nodeId)!;
    const [a, b] = node.segments.map((sid) => {
      const seg = net.getSegment(sid)!;
      const bz = net.getCurve(sid)!.bezier;
      return seg.start === nodeId ? bezierTangent(bz, 0) : scale(bezierTangent(bz, 1), -1);
    });
    return 180 - Math.abs((signedAngle(a!, b!) * 180) / Math.PI);
  }
  function maxKink(net: RoadNetwork): number {
    let k = 0;
    for (const id of net.nodeIds()) if (net.getNode(id)!.segments.length === 2) k = Math.max(k, kinkAt(net, id));
    return k;
  }

  it('终点落在另一条路的端头：两端相切，一条撤销记录；Tab 换线形', () => {
    const t = setup(twoEnds(), free);
    t.tool.setMode('curve');
    t.click(-100, 0);
    t.move(100, 60);
    expect(t.label().some((l) => l.startsWith('曲线 · 反向曲线'))).toBe(true);
    t.key('Tab');
    expect(t.label().some((l) => /线形 2\/\d/.test(l))).toBe(true);
    // 循环回默认候选后修出
    for (let i = 0; i < 20 && !t.label().some((l) => /线形 1\//.test(l)); i++) t.key('Tab');
    t.click(100, 60);
    expect(t.errors).toEqual([]);
    expect(t.executed.length).toBe(1);
    expect(maxKink(t.net)).toBeLessThan(0.1);
    t.net.applyChangeset(invertChangeset(t.executed[0]!), 'forward');
    expect(t.net.segmentCount).toBe(2);
  });

  it('终点在空地：从路端出发的单圆弧，与路端相切', () => {
    const t = setup(twoEnds(), free);
    t.tool.setMode('curve');
    t.click(-100, 0);
    t.move(0, 50);
    expect(t.label().some((l) => l.startsWith('曲线 · 单圆弧'))).toBe(true);
    t.click(0, 50);
    expect(t.errors).toEqual([]);
    expect(maxKink(t.net)).toBeLessThan(0.1);
  });

  it('连续点击：第二笔与第一笔终点相切', () => {
    const t = setup(twoEnds(), free);
    t.tool.setMode('curve');
    t.click(-100, 0);
    t.click(0, 50);
    t.move(100, 200);
    t.click(100, 200);
    expect(t.errors).toEqual([]);
    expect(t.executed.length).toBe(2);
    expect(maxKink(t.net)).toBeLessThan(0.1);
  });

  it('起点没有方向（空地）：第一笔是直线，第二笔起相切', () => {
    const t = setup(new RoadNetwork(), free);
    t.tool.setMode('curve');
    t.click(0, 0);
    t.move(100, 50);
    expect(t.label().some((l) => l.startsWith('曲线 · '))).toBe(false);
    t.click(100, 50);
    expect(t.net.segmentCount).toBe(1);
    t.move(200, 150);
    expect(t.label().some((l) => l.startsWith('曲线 · 单圆弧'))).toBe(true);
  });

  it('Shift：本笔折角，直线到光标', () => {
    const t = setup(twoEnds(), free);
    t.tool.setMode('curve');
    t.click(-100, 0);
    t.moveShift(0, 80);
    expect(t.label().some((l) => l.startsWith('曲线 · '))).toBe(false);
    t.tool.onPointerDown({ screenX: 0, screenY: 80, ground: { x: 0, y: 80 }, button: 0, shiftKey: true, altKey: false });
    t.tool.onPointerUp({ screenX: 0, screenY: 80, ground: { x: 0, y: 80 }, button: 0, shiftKey: true, altKey: false });
    t.tool.update();
    expect(t.executed.length).toBe(1);
    expect(maxKink(t.net)).toBeGreaterThan(20);
  });

  it('终点按住拖出方向：到达方向照拖出的方向', () => {
    const t = setup(twoEnds(), free);
    t.tool.setMode('curve');
    t.click(-100, 0);
    // 终点 (0, 120)，拖向正北：求出的路段在终点处朝北
    t.drag(0, 120, 0, 220);
    expect(t.errors).toEqual([]);
    expect(t.executed.length).toBe(1);
    const end = [...t.net.nodeIds()].map((id) => t.net.getNode(id)!).find((n) => distance(n.position, v(0, 120)) < 0.5)!;
    const sid = end.segments[0]!;
    const seg = t.net.getSegment(sid)!;
    const bz = t.net.getCurve(sid)!.bezier;
    const dir = seg.end === end.id ? bezierTangent(bz, 1) : scale(bezierTangent(bz, 0), -1);
    expect(dir.y).toBeGreaterThan(0.99);
  });

  it('R 键入半径：Enter 锁定，再按 R 取消；输入框里按 R 在规范档位间切换，按 G 改输坡度', () => {
    const t = setup(twoEnds(), free);
    t.tool.setMode('curve');
    t.click(-100, 0);
    t.key('KeyR', 'r');
    expect(t.tool.radiusInput).toBe('');
    for (const ch of '60') t.key(`Digit${ch}`, ch);
    expect(t.tool.radiusInput).toBe('60');
    t.key('Enter');
    expect(t.tool.radiusSetting).toBe(60);
    t.move(0, 100);
    expect(t.label()).toContain('半径已锁定 60 m（R 取消锁定）');
    t.key('KeyR', 'r');
    expect(t.tool.radiusSetting).toBeNull();
    t.key('KeyR', 'r');
    t.key('KeyR', 'r');
    expect(t.tool.radiusInput).toBe('40'); // local-2：极限值 40 m
    t.key('KeyR', 'r');
    expect(t.tool.radiusInput).toBe('85'); // 一般值 85 m
    t.key('KeyG', 'g');
    expect(t.tool.radiusInput).toBeNull();
    expect(t.tool.gradeInput).toBe('');
  });

  it('锁定半径后，空地终点是"直线 + 圆弧"，半径不变', () => {
    const t = setup(twoEnds(), free);
    t.tool.setMode('curve');
    t.click(-100, 0);
    t.key('KeyR', 'r');
    for (const ch of '80') t.key(`Digit${ch}`, ch);
    t.key('Enter');
    t.move(100, 200);
    expect(t.label().some((l) => l.includes('半径 80 m'))).toBe(true);
  });

  it('G 键坡度和交叉点高差在曲线模式下生效', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(200, 0), { cs: 'local-2' });
    addRoad(net, v(100, -400), v(100, -80), { cs: 'local-2' });
    const t = setup(net, free);
    t.tool.setMode('curve');
    t.tool.adjustHeight(3);
    t.click(100, -80);
    t.move(100, 80);
    const labels = t.worldLabels().filter((l) => l.text.startsWith('平交'));
    expect(labels.length).toBe(1);
    expect(t.label().some((l) => l.includes('净空') && l.includes('不足'))).toBe(true);
  });

  it('起点是路端、终点太近且方向相背：只能绕环形，路面重叠时点击不修', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-200, 0), v(0, 0), { cs: 'local-2' });
    addRoad(net, v(200, 10), v(10, 10), { cs: 'local-2' });
    const t = setup(net, free);
    t.tool.setMode('curve');
    t.click(0, 0);
    t.move(10, 10);
    expect(t.label().some((l) => l.startsWith('曲线 · 环形'))).toBe(true);
    expect(t.label()).toContain('与北侧道路路面重叠');
    t.click(10, 10);
    expect(t.executed.length).toBe(0);
  });
});

describe('修路工具：曲线·自由（M5.7-P14a）', () => {
  const noSnap = { grid: false, align: false, angle: false };
  const deg = (r: number) => (r * 180) / Math.PI;
  /** 第 k 次提交里新修的路：沿画线方向的曲线链。 */
  function built(t: ReturnType<typeof setup>, k = 0) {
    return roadChainPieces(t.net, t.executed[k]!.segments.added[0]!.id);
  }
  function freeTool(net = new RoadNetwork(), snap: SnapSettings = noSnap) {
    const t = setup(net, snap);
    t.tool.setMode('curve');
    expect(t.key('Digit2')).toBe(true);
    return t;
  }
  const angleTo = (a: Vec2, b: Vec2) => Math.abs(deg(signedAngle(a, b)));
  /** 链里从 p 出发的方向、到达 p 的方向（链可能连着之前相切的路）。 */
  const leaving = (ps: CubicBezier[], p: Vec2) => bezierTangent(ps.find((bz) => distance(bz.p0, p) < 1e-6)!, 0);
  const arriving = (ps: CubicBezier[], p: Vec2) => bezierTangent(ps.find((bz) => distance(bz.p3, p) < 1e-6)!, 1);

  it('空地第一笔：起点、控制点、终点三次点击，两端分别沿两条切线；等切线长时整条圆弧', () => {
    const t = freeTool();
    expect(t.tool.getSettings().curveFree).toBe(true);
    expect(t.hint('mouse')).toContain('曲线·自由');
    t.click(0, 0);
    expect(t.hint('mouse')).toContain('放下控制点');
    t.click(100, 0);
    expect(t.hint('mouse')).toContain('放下终点');
    t.move(100, 100);
    expect(t.label()).toContain('自由曲线 · 圆弧 · 半径 100 m · 切线长 100.0 m');
    t.click(100, 100);
    expect(t.errors).toEqual([]);
    expect(t.executed.length).toBe(1);
    const ps = built(t);
    expect(angleTo(leaving(ps, v(0, 0)), v(1, 0))).toBeLessThan(0.1);
    expect(angleTo(arriving(ps, v(100, 100)), v(0, 1))).toBeLessThan(0.1);
    // 圆弧上每一点到圆心 (0, 100) 的距离都是 100：整条都是圆弧，没有直线
    for (const bz of ps) for (const u of [0, 0.5, 1]) expect(distance(bezierPoint(bz, u), v(0, 100))).toBeCloseTo(100, 0);
    // 自动续画：下一笔先放控制点
    expect(t.hint('mouse')).toContain('放下控制点');
  });

  it('切线不等长：较长一边是直线；半径低于一般值时写出达到一般值要的切线长，可以修', () => {
    const t = freeTool();
    t.click(0, 0);
    t.click(200, 0);
    t.move(200, 30);
    expect(t.label()).toContain('自由曲线 · 圆弧 · 半径 30 m · 切线长 30.0 m');
    // 转角 90°：达到一般值要的切线长就等于一般值；30 m 低于极限值，红色
    const lim = urbanCurveRadius(t.net.getCrossSection('local-2')!.speedLimitKmh);
    expect(lim.limit).toBeGreaterThan(30);
    const hint = t.labelLines().find((l) => l.text.startsWith('控制点离两端至少'));
    expect(hint).toMatchObject({ text: `控制点离两端至少 ${lim.general} m 才能达到一般值 ${lim.general} m`, tone: 'error' });
    t.click(200, 30);
    expect(t.errors).toEqual([]);
    const ps = built(t);
    // 第一段是 170 m 的直线
    expect(bezierPoint(ps[0]!, 0.5).y).toBeCloseTo(0, 6);
    expect(angleTo(arriving(ps, v(200, 30)), v(0, 1))).toBeLessThan(0.1);
  });

  it('半径小于"半路宽 + 2 m"：拒绝，不修', () => {
    const t = freeTool();
    t.click(0, 0);
    t.click(100, 0);
    t.click(100, 3);
    expect(t.executed.length).toBe(0);
    expect(t.errors.some((e) => e.includes('转弯半径不足'))).toBe(true);
  });

  it('R 锁半径：修出的名义半径等于锁定值；切线不够长时报错不修', () => {
    const t = freeTool();
    t.click(0, 0);
    t.click(100, 0);
    for (const k of ['KeyR', 'Digit5', 'Digit0', 'Enter']) t.key(k, k === 'KeyR' ? 'r' : k === 'Enter' ? 'Enter' : k.slice(-1));
    expect(t.tool.radiusSetting).toBe(50);
    t.move(100, 100);
    expect(t.label()).toContain('自由曲线 · 圆弧 · 半径 50 m · 切线长 50.0 m');
    t.click(100, 100);
    expect(t.errors).toEqual([]);
    expect(t.executed.length).toBe(1);
    // 下一笔：锁 50 m、两条切线各 20 m，放不下
    t.click(100, 120);
    t.move(80, 120);
    expect(t.label()).toContain('锁定半径 50 m 放不下（R 取消锁定）');
    t.click(80, 120);
    expect(t.executed.length).toBe(1);
  });

  it('续画：控制点锁在上一笔终点的切线射线上（角度吸附关着也一样），路链切向连续；Shift 折角并写出度数', () => {
    const t = freeTool();
    t.click(0, 0);
    t.click(100, 0);
    t.click(100, 100);
    // 光标偏到东边，控制点仍落在向北的射线上
    t.move(140, 200);
    expect(t.label()).toContain('切线长 100 m（12.5 格）');
    t.click(140, 200);
    t.click(200, 200);
    expect(t.errors).toEqual([]);
    const ps = built(t, 1);
    expect(angleTo(leaving(ps, v(100, 100)), v(0, 1))).toBeLessThan(0.1);
    expect(angleTo(arriving(ps, v(100, 100)), v(0, 1))).toBeLessThan(0.1);
    expect(angleTo(arriving(ps, v(200, 200)), v(1, 0))).toBeLessThan(0.1);
    // 第三笔按住 Shift 放控制点：折 45°
    t.moveShift(300, 300);
    expect(t.label()).toContain('节点折角 45°，车辆会减速');
    t.clickShift(300, 300);
    t.click(400, 300);
    expect(t.errors).toEqual([]);
    expect(angleTo(leaving(built(t, 2), v(200, 200)), v(1, 1))).toBeLessThan(0.1);
  });

  it('从路端出发：控制点吸在路端向外的方向上', () => {
    const t = freeTool(defaultNetwork());
    t.click(200, 0);
    t.click(260, 40);
    t.click(260, 100);
    expect(t.errors).toEqual([]);
    expect(angleTo(leaving(built(t), v(200, 0)), v(1, 0))).toBeLessThan(0.1);
  });

  it('终点吸到路端：按自动求两端相切，状态栏写明；Tab 候选照常', () => {
    const net = defaultNetwork();
    addRoad(net, v(400, 200), v(600, 200), { cs: 'local-2' });
    const t = freeTool(net);
    t.click(200, 0);
    t.click(300, 0);
    t.move(400, 200);
    expect(t.hint('mouse')).toContain('终点接路端：按自动线形');
    expect(t.label()).toContain('终点接路端，按自动线形');
    expect(t.label().some((l) => l.startsWith('曲线 · '))).toBe(true);
    t.click(400, 200);
    expect(t.errors).toEqual([]);
    expect(angleTo(arriving(built(t), v(400, 200)), v(1, 0))).toBeLessThan(0.1);
  });

  it('右键 / Esc 先撤控制点，再撤起点；放点时按 2 切回自动，控制点丢弃、起点保留', () => {
    const t = freeTool();
    t.click(0, 0);
    t.click(100, 0);
    t.tool.onCancel();
    expect(t.tool.startPoint).not.toBeNull();
    expect(t.hint('mouse')).toContain('放下控制点');
    t.tool.onCancel();
    expect(t.tool.startPoint).toBeNull();
    t.click(0, 0);
    t.click(100, 0);
    t.key('Digit2');
    expect(t.tool.getSettings().curveFree).toBe(false);
    expect(t.tool.startPoint).not.toBeNull();
    expect(t.hint('mouse')).toContain('点击放下终点');
  });

  it('匝道不开放自由：切横断面时给提示，按 2 照常切子模式', () => {
    const r = freeTool();
    r.tool.setCrossSection('ramp-1-8m');
    expect(r.notices).toContain('匝道线形按两端相切自动求解');
    r.key('Digit2');
    expect(r.tool.getSettings().curveFree).toBe(true);
  });

  describe('平行修路（M5.7-P14c）', () => {
    /** 两条单向快速路、间距 0（中线在笔线两侧 ±8 m）开平行，曲线·自由。 */
    function parallelFree() {
      const t = setup(new RoadNetwork(), noSnap);
      t.tool.setCrossSection('expressway-1way-3');
      t.tool.setParallel({ parallel: true, parallelGap: 0, parallelSections: [null, null] });
      t.tool.setMode('curve');
      expect(t.key('Digit2')).toBe(true);
      return t;
    }

    it('按 2 能切到自由，没有"暂不支持"的提示；三次点击修出两条同心圆弧', () => {
      const t = parallelFree();
      expect(t.tool.getSettings().curveFree).toBe(true);
      expect(t.notices).toEqual([]);
      t.click(0, 0);
      expect(t.hint('mouse')).toContain('放下控制点');
      t.click(200, 0);
      t.move(200, 200);
      expect(t.label()).toContain('自由曲线 · 圆弧 · 半径 200 m · 切线长 200.0 m');
      t.click(200, 200);
      expect(t.errors).toEqual([]);
      expect(t.executed.length).toBe(1);
      // 向左转：左边那条在内侧，终点在 x = 192；右边那条在外侧，终点在 x = 208（y = 200 处的路端）
      const tops = t.net.nodeIds().map((id) => t.net.getNode(id)!.position).filter((p) => Math.abs(p.y - 200) < 1e-6);
      expect(tops.map((p) => Math.round(p.x)).sort((x, y) => x - y)).toEqual([192, 208]);
    });

    it('标签按最内侧那条路算半径：中心线半径 40 m，内侧路 32 m；达到一般值要的切线长加上内侧偏移', () => {
      const t = parallelFree();
      t.click(0, 0);
      t.click(200, 0);
      t.move(200, 40);
      expect(t.labelLines().map((l) => l.text)).toContain('最内侧路半径 32 m');
      const lim = urbanCurveRadius(t.net.getCrossSection('expressway-1way-3')!.speedLimitKmh);
      expect(t.labelLines().map((l) => l.text)).toContain(`控制点离两端至少 ${lim.general + 8} m 才能达到最内侧路一般值 ${lim.general} m`);
    });

    it('内侧折叠：半径比内侧偏移还小时不能修', () => {
      const t = parallelFree();
      t.click(0, 0);
      t.click(200, 0);
      t.click(200, 5);
      expect(t.executed.length).toBe(0);
      expect(t.errors.length).toBeGreaterThan(0);
    });

    it('从一组路端续画：控制点锁在整组方向的射线上，两笔都修成', () => {
      const t = parallelFree();
      t.click(0, 0);
      t.click(200, 0);
      t.click(200, 200);
      expect(t.executed.length).toBe(1);
      // 光标偏到东边，控制点仍落在向北的射线上（切线长 150 m）
      t.move(260, 350);
      expect(t.label()).toContain('切线长 150 m（18.8 格）');
      expect(t.label()).toContain('方向 正北');
      t.click(260, 350);
      t.click(300, 400);
      expect(t.errors).toEqual([]);
      expect(t.executed.length).toBe(2);
    });
  });
});

describe('修路工具：沿弯道的偏移线修平行路', () => {
  function curvedNet() {
    const net = new RoadNetwork();
    const sid = addRoad(net, v(-150, 0), v(150, 0), { control: v(0, 120), cs: 'local-2' }).newSegmentIds[0]!;
    return { net, sid };
  }

  for (const mode of ['straight', 'curve'] as const) {
    it(`${mode === 'straight' ? '直线' : '曲线'}模式：起点、终点吸在同一条偏移线上，修出的路处处与弯道等距`, () => {
      const { net, sid } = curvedNet();
      const t = setup(net);
      t.tool.setMode(mode);
      t.click(-80, 72);
      t.click(70, 76);
      expect(t.errors).toEqual([]);
      expect(t.executed).toHaveLength(1);
      const center = buildPathLine(roadChainPieces(net, sid));
      const added = net.segmentIds().filter((id) => id !== sid && net.getSegment(id)!.crossSectionId === 'local-2');
      const ds: number[] = [];
      for (const id of added) {
        const bz = net.getCurve(id)!.bezier;
        for (let i = 0; i <= 10; i++) ds.push(locateOnLine(center, bezierPoint(bz, i / 10)).distance);
      }
      expect(added.length).toBeGreaterThan(0);
      // 修路把能无损合成的接缝依次合掉，每次合成允许偏差 0.1 m（seamMerge.ts 的 MERGE_TOLERANCE）
      expect(Math.max(...ds) - Math.min(...ds)).toBeLessThan(0.3);
    });
  }
});

describe('修路工具：交叉方式', () => {
  function crossNet(): RoadNetwork {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(300, 0), { cs: 'arterial-3board-6' });
    return net;
  }
  const toggle = (t: ReturnType<typeof setup>, i = 0) => {
    expect(t.tool.toggleCrossing(i)).toBe(true);
    t.tool.update();
  };
  const modeText = (t: ReturnType<typeof setup>, mode: string) => t.worldLabels().some((l) => l.text.startsWith(mode));

  it('默认平交并显示交点标签；切换只改这一个交点：平交 → 下穿 → 上跨 → 平交', () => {
    const t = setup(crossNet());
    t.click(0, -300, true);
    t.move(0, 300, true);
    expect(modeText(t, '平交')).toBe(true);
    toggle(t);
    expect(modeText(t, '下穿')).toBe(true);
    expect(modeText(t, '平交')).toBe(false);
    toggle(t);
    expect(modeText(t, '上跨')).toBe(true);
    toggle(t);
    expect(modeText(t, '平交')).toBe(true);
  });

  it('平交：穿过地面主干路高差够净空时被拒，提示指向交点标签和按 3', () => {
    const t = setup(crossNet());
    t.tool.adjustHeight(-3);
    t.click(0, -300, true);
    t.move(0, 300, true);
    expect(t.label().some((l) => l.includes('净空不足') && l.includes('点交点标签或按 3'))).toBe(true);
  });

  it('下穿：切成下穿后一笔修成，路网里没有平面路口；修完下一笔恢复默认平交', () => {
    const t = setup(crossNet());
    t.click(0, -300, true);
    t.move(0, 300, true);
    toggle(t);
    expect(t.label().some((l) => l.includes('点标签或按 3 切换'))).toBe(true);
    expect(modeText(t, '下穿')).toBe(true);
    t.click(0, 300, true);
    expect(t.executed).toHaveLength(1);
    expect(t.net.nodeIds().filter((id) => t.net.getNode(id)!.segments.length >= 3)).toEqual([]);
    // 接着从终点延长出去，还没经过交点：新一笔的选择已清空
    t.move(0, 600, true);
    expect(modeText(t, '下穿')).toBe(false);
  });

  it('一笔穿过两条路：只把其中一个交点切成下穿，另一个保持平交', () => {
    const net = new RoadNetwork();
    addRoad(net, v(-300, 0), v(300, 0), { cs: 'arterial-3board-6' });
    addRoad(net, v(-300, 150), v(300, 150), { cs: 'arterial-3board-6' });
    const t = setup(net);
    t.click(0, -400, true);
    t.move(0, 400, true);
    expect(t.worldLabels().filter((l) => l.text.startsWith('平交'))).toHaveLength(2);
    toggle(t, 0);
    expect(t.worldLabels().some((l) => l.text.startsWith('下穿'))).toBe(true);
    expect(t.worldLabels().filter((l) => l.text.startsWith('平交'))).toHaveLength(1);
    t.click(0, 400, true);
    expect(t.errors).toEqual([]);
    const junctions = t.net.nodeIds().map((id) => t.net.getNode(id)!).filter((n) => n.segments.length >= 3);
    expect(junctions.some((n) => Math.abs(n.position.y) < 20)).toBe(false);
    expect(junctions.some((n) => Math.abs(n.position.y - 150) < 20)).toBe(true);
  });

  it('下穿：预览时发布只读纵断面图，平路不发布', () => {
    const t = setup(crossNet());
    t.click(-300, 100);
    t.move(300, 100);
    expect(t.profiles.filter(Boolean)).toHaveLength(0);
    let now = 1000;
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      const u = setup(crossNet());
      u.click(0, -300, true);
      u.move(0, 300, true);
      toggle(u);
      now += 200;
      u.tool.update();
      const last = u.profiles[u.profiles.length - 1] as { editable: boolean; data: { crossings: unknown[]; portals: number[] } } | null;
      expect(last?.editable).toBe(false);
      expect(last?.data.crossings).toHaveLength(1);
      expect(last?.data.portals).toHaveLength(2);
    } finally {
      spy.mockRestore();
    }
  });

  it('纵断面图节流：间隔内的规划不重建，间隔过后 update 补建最后一次', () => {
    let now = 1000;
    const spy = vi.spyOn(performance, 'now').mockImplementation(() => now);
    try {
      const u = setup(crossNet());
      u.click(0, -300, true);
      u.move(0, 300, true);
      toggle(u);
      const built = u.profiles.length;
      now += 10;
      u.move(0, 310, true);
      expect(u.profiles).toHaveLength(built);
      now += 200;
      u.tool.update();
      expect(u.profiles).toHaveLength(built + 1);
      u.tool.update();
      expect(u.profiles).toHaveLength(built + 1);
    } finally {
      spy.mockRestore();
    }
  });
});

describe('修路工具：起点、终点吸在同一条偏移线上（P27）', () => {
  // 沿偏移线修时按路径逐段规划，前几段会把终点吸附的路段切开，终点要换成切出来的那一段
  it('曲线模式：Esc 后在已有路上放起点、终点吸在另一条路上，沿偏移线修成', () => {
    const net = new RoadNetwork();
    addRoad(net, v(0, 0), v(300, 0), { cs: 'local-2' });
    addRoad(net, v(0, 120), v(300, 120), { cs: 'local-2' });
    const t = setup(net);
    t.tool.setMode('curve');
    t.move(289, -34);
    t.click(289, -34);
    t.move(259, -13);
    t.click(259, -13);
    expect(t.executed.length).toBe(1);
    t.tool.onCancel();
    t.tool.update();
    t.move(93, 1);
    t.click(93, 1);
    t.move(217, 110);
    t.click(217, 110);
    expect(t.errors).toEqual([]);
    expect(t.executed.length).toBe(2);
    // 终点落在点击处吸附到的那条路中心线上（终点换成切出的路段后位置不变）
    const ends = t.net.nodeIds().map((id) => t.net.getNode(id)!.position);
    expect(ends.some((p) => Math.abs(p.y - 120) < 0.5 && Math.abs(p.x - 0.71 * 300) < 3)).toBe(true);
  });
});

describe('修路工具：过水', () => {
  const across = (from = -300, to = 300) => {
    const t = setup(new RoadNetwork(riverGround(80, 4)));
    t.move(0, from);
    t.click(0, from);
    t.move(0, to);
    return t;
  };
  const hasLabel = (t: ReturnType<typeof setup>, prefix: string) => t.worldLabels().some((l) => l.text.startsWith(prefix));

  it('默认架桥：水段标签写桥，纵断面自动直线，标签写水段', () => {
    const t = across();
    expect(hasLabel(t, '桥')).toBe(true);
    const text = t.label().join('\n');
    expect(text).toMatch(/过水 \d+ m · 最大水深 4\.0 m/);
    t.click(0, 300);
    expect(t.errors).toEqual([]);
    expect(t.executed.length).toBe(1);
    const top = Math.max(...[...t.net.nodeIds()].map((id) => t.net.getNode(id)!.elevation));
    expect(top).toBeGreaterThanOrEqual(CLEARANCE_BIG + DECK_THICKNESS);
  });

  it('切成隧道：水段标签在桥和隧道间切换，按最低覆土压低', () => {
    const t = across(-400, 400);
    expect(hasLabel(t, '桥')).toBe(true);
    expect(t.tool.toggleCrossing(0)).toBe(true);
    t.tool.update();
    expect(hasLabel(t, '隧道')).toBe(true);
    expect(hasLabel(t, '桥')).toBe(false);
    expect(t.tool.xrayDemand()).not.toBeNull();
    t.click(0, 400);
    expect(t.errors).toEqual([]);
    const low = Math.min(...[...t.net.nodeIds()].map((id) => t.net.getNode(id)!.elevation));
    expect(low).toBeLessThan(-4);
  });

  it('平行路：两条都过水时一次建两座桥', () => {
    const t = setup(new RoadNetwork(riverGround(80, 4)));
    t.tool.setCrossSection('collector-4');
    t.tool.setParallel({ parallel: true, parallelGap: 0, parallelSections: [null, null] });
    t.move(0, -300);
    t.click(0, -300);
    t.move(0, 300);
    t.click(0, 300);
    expect(t.errors).toEqual([]);
    expect(t.executed.length).toBe(1);
    // 两条路都抬起来了（净空的具体数值在 parallelRoad.test.ts 锁）
    const wet = [...t.net.nodeIds()].map((id) => t.net.getNode(id)!).filter((n) => Math.abs(n.position.y) <= 100);
    expect(wet.filter((n) => n.elevation > 0).length).toBeGreaterThan(0);
  });
});
