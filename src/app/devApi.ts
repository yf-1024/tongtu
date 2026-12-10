import { Vector3, type PerspectiveCamera } from 'three';
import { bezierPoint } from '../core/math/bezier';
import type { Vec2 } from '../core/math/types';
import type { RoadNetwork } from '../core/network/RoadNetwork';
import { type PlanResult, planAddRoad } from '../core/network/operations';
import type { NodeId, RoadClass, SegmentId } from '../core/network/types';
import { segmentBezier } from '../core/network/view';
import { toThree } from '../render/coords';
import type { App } from './App';
import type { PerfReport } from './perfReport';
import { frameCamera } from './worldSource';

// 开发用的页面方法（window.tongtu 上的 find、toScreen、click、drag、lookAt、saveShot、addRoad），
// 只给开发和测试用，用法见 docs/process/playtest.md。不在玩家界面里出现，参数错误直接抛错。

export type Near = readonly [x: number, y: number, radius: number];

export interface FoundNode {
  readonly id: NodeId;
  readonly x: number;
  readonly y: number;
  /** 节点高程（米，绝对高度）。 */
  readonly z: number;
  /** 相连路段数。 */
  readonly degree: number;
  readonly segments: readonly SegmentId[];
  /** 给了 near 时：到 near 圆心的距离（米）。 */
  readonly distance?: number;
}

export interface FoundSegment {
  readonly id: SegmentId;
  readonly start: Vec2;
  readonly mid: Vec2;
  readonly end: Vec2;
  readonly startNode: NodeId;
  readonly endNode: NodeId;
  readonly crossSection: string;
  readonly roadClass: RoadClass | undefined;
  /** 两端节点上相连的其他路段数（不重复计）。 */
  readonly neighbors: number;
  /** 给了 near 时：中心线到 near 圆心的最短距离（米）。 */
  readonly distance?: number;
}

export interface NodeQuery {
  /** 相连路段数，等于这个值才返回。 */
  readonly degree?: number;
  /** [x, y, 半径]：只返回半径内的，按距离从近到远排序。 */
  readonly near?: Near;
}

export interface SegmentQuery {
  /** 横断面 id，等于这个值才返回。 */
  readonly crossSection?: string;
  readonly roadClass?: RoadClass;
  /** [x, y, 半径]：中心线到圆心的最短距离在半径内才返回，按距离从近到远排序。 */
  readonly near?: Near;
}

function distanceToPolyline(points: readonly Vec2[], x: number, y: number): number {
  let best = Infinity;
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len2 = dx * dx + dy * dy;
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / len2));
    best = Math.min(best, Math.hypot(x - (a.x + t * dx), y - (a.y + t * dy)));
  }
  return best;
}

function sortByDistance<T extends { readonly distance?: number }>(items: T[], near: Near | undefined): T[] {
  if (!near) return items;
  return items.filter((i) => i.distance! <= near[2]).sort((a, b) => a.distance! - b.distance!);
}

export function findNodes(network: RoadNetwork, q: NodeQuery = {}): FoundNode[] {
  const out: FoundNode[] = [];
  for (const id of network.nodeIds()) {
    const n = network.getNode(id)!;
    if (q.degree !== undefined && n.segments.length !== q.degree) continue;
    out.push({
      id,
      x: n.position.x,
      y: n.position.y,
      z: n.elevation,
      degree: n.segments.length,
      segments: [...n.segments],
      ...(q.near ? { distance: Math.hypot(n.position.x - q.near[0], n.position.y - q.near[1]) } : {}),
    });
  }
  return sortByDistance(out, q.near);
}

export function findSegments(network: RoadNetwork, q: SegmentQuery = {}): FoundSegment[] {
  const out: FoundSegment[] = [];
  for (const id of network.segmentIds()) {
    const s = network.getSegment(id)!;
    const roadClass = network.getCrossSection(s.crossSectionId)?.roadClass;
    if (q.crossSection !== undefined && s.crossSectionId !== q.crossSection) continue;
    if (q.roadClass !== undefined && roadClass !== q.roadClass) continue;
    const bezier = segmentBezier(network, s);
    const others = new Set([...network.getNode(s.start)!.segments, ...network.getNode(s.end)!.segments]);
    others.delete(id);
    out.push({
      id,
      start: bezier.p0,
      mid: bezierPoint(bezier, 0.5),
      end: bezier.p3,
      startNode: s.start,
      endNode: s.end,
      crossSection: s.crossSectionId,
      roadClass,
      neighbors: others.size,
      ...(q.near ? { distance: distanceToPolyline(network.getCurve(id)!.points, q.near[0], q.near[1]) } : {}),
    });
  }
  return sortByDistance(out, q.near);
}

export interface ScreenPoint {
  /** 画布内的 CSS 像素，原点在画布左上角。 */
  readonly x: number;
  readonly y: number;
  /** 点在相机前方且在画布范围内。 */
  readonly visible: boolean;
}

/** core 坐标 → 画布 CSS 像素。z 缺省取该点的地面高程。相机的矩阵要已更新（改完镜头后调 updateMatrixWorld）。 */
export function projectToCanvas(
  camera: PerspectiveCamera,
  size: { readonly width: number; readonly height: number },
  ground: { heightAt(x: number, y: number): number },
  x: number,
  y: number,
  z?: number,
): ScreenPoint {
  camera.updateMatrixWorld();
  const p = toThree({ x, y, z: z ?? ground.heightAt(x, y) }, new Vector3()).project(camera);
  const sx = ((p.x + 1) / 2) * size.width;
  const sy = ((1 - p.y) / 2) * size.height;
  return { x: sx, y: sy, visible: p.z < 1 && sx >= 0 && sx <= size.width && sy >= 0 && sy <= size.height };
}

/** 两个端点修一条直路：端点高程是 地面高程 + elevation（离地高度，默认 0）。规划不成功时抛错，错误原文在 message 里。 */
export function planDevRoad(
  network: RoadNetwork,
  a: readonly [number, number],
  b: readonly [number, number],
  crossSectionId: string,
  opts: { readonly elevation?: number } = {},
): PlanResult & { ok: true } {
  const h = opts.elevation ?? 0;
  const plan = planAddRoad(network, {
    start: { kind: 'point', position: { x: a[0], y: a[1] } },
    end: { kind: 'point', position: { x: b[0], y: b[1] } },
    crossSectionId,
    startElevation: network.ground.heightAt(a[0], a[1]) + h,
    endElevation: network.ground.heightAt(b[0], b[1]) + h,
  });
  if (!plan.ok) throw new Error(`addRoad 失败：${plan.errors.join('；')}`);
  return plan;
}

const nextFrame = () => new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
const DEG = Math.PI / 180;
const POINTER_ID = 1;

export interface DevApi {
  find: {
    nodes(q?: NodeQuery): FoundNode[];
    segments(q?: SegmentQuery): FoundSegment[];
  };
  /** core 坐标 → 画布 CSS 像素；z 缺省取地面高程。 */
  toScreen(x: number, y: number, z?: number): ScreenPoint;
  /** 在 core 坐标 (x, y) 处按下再松开鼠标左键（派发 pointermove、pointerdown、pointerup 到画布）。 */
  click(x: number, y: number): Promise<void>;
  /** 左键在第一个点按下，经过各点拖动（相邻点之间插 steps 次移动，默认 4），在最后一个点松开。 */
  drag(points: readonly (readonly [number, number])[], opts?: { steps?: number }): Promise<void>;
  /** 镜头定位：同 ?camera=x,y,半径（朝北斜俯视）；给 yaw、pitch（度，yaw 0 是北朝上）时再转到该朝向，距离不变。 */
  lookAt(x: number, y: number, radius: number, opts?: { yaw?: number; pitch?: number }): void;
  /** 画布截图交给 scripts/shot-receiver.mjs 存成 <名称>.png，返回写入的文件路径。接收器没开时抛错并说明怎么开。 */
  saveShot(name: string, opts?: { maxWidth?: number }): Promise<string>;
  /** 走变更集修一条直路（可撤销，同玩家修的路），返回新路段 id。elevation 是离地高度（米，默认 0）。 */
  addRoad(a: readonly [number, number], b: readonly [number, number], crossSectionId: string, opts?: { elevation?: number }): SegmentId[];
  /**
   * 量基线用：先把模拟快进 warmupSeconds（模拟秒，让车辆数到稳态），再清空帧统计，真实时间过 seconds 秒，
   * 其间每 sampleSeconds 秒记一次堆和 GPU 资源数。页面要在前台（后台不出帧）。
   */
  perfMeasure(opts: { seconds: number; warmupSeconds?: number; sampleSeconds?: number }): Promise<PerfMeasure>;
}

export interface PerfSample {
  /** 距测量开始的秒数。 */
  readonly t: number;
  readonly heapMB: number | null;
  readonly geometries: number;
  readonly textures: number;
  readonly vehicles: number;
}

export interface PerfMeasure {
  /** 测量结束时的 perf()，统计窗口为测量期间的帧。 */
  readonly report: PerfReport;
  readonly samples: readonly PerfSample[];
}

export type DevApp = App & DevApi;

export function createDevApi(app: App): DevApi {
  const canvas = () => app.renderer.renderer.domElement;
  const camera = () => app.renderer.camera;
  const toScreen: DevApi['toScreen'] = (x, y, z) => {
    const rect = canvas().getBoundingClientRect();
    return projectToCanvas(camera(), rect, app.network.ground, x, y, z);
  };
  const dispatch = (type: 'pointerdown' | 'pointermove' | 'pointerup', x: number, y: number, held: boolean): void => {
    const rect = canvas().getBoundingClientRect();
    const down = type === 'pointerdown';
    canvas().dispatchEvent(
      new PointerEvent(type, {
        bubbles: true,
        cancelable: true,
        pointerId: POINTER_ID,
        pointerType: 'mouse',
        isPrimary: true,
        clientX: rect.left + x,
        clientY: rect.top + y,
        // 只有按下和松开事件带 button 0；按着左键移动时 button 是 -1、buttons 是 1
        button: type === 'pointermove' ? -1 : 0,
        buttons: down || (type === 'pointermove' && held) ? 1 : 0,
      }),
    );
  };
  const screenPoint = (p: readonly [number, number]): ScreenPoint => {
    const s = toScreen(p[0], p[1]);
    if (!s.visible) throw new Error(`点 (${p[0]}, ${p[1]}) 不在画面内，先 lookAt 把镜头移过去`);
    return s;
  };
  const drag: DevApi['drag'] = async (points, opts = {}) => {
    const steps = opts.steps ?? 4;
    // 先全部换算：中途有点不在画面内时抛错，不能留下按下了没松开的状态
    const screen = points.map(screenPoint);
    const first = screen[0]!;
    dispatch('pointermove', first.x, first.y, false);
    await nextFrame();
    dispatch('pointerdown', first.x, first.y, true);
    let prev = first;
    for (const next of screen.slice(1)) {
      for (let i = 1; i <= steps; i++) {
        dispatch('pointermove', prev.x + ((next.x - prev.x) * i) / steps, prev.y + ((next.y - prev.y) * i) / steps, true);
        await nextFrame();
      }
      prev = next;
    }
    dispatch('pointerup', prev.x, prev.y, false);
    await nextFrame();
  };

  return {
    find: { nodes: (q) => findNodes(app.network, q), segments: (q) => findSegments(app.network, q) },
    toScreen,
    click: (x, y) => drag([[x, y]]),
    drag,
    lookAt(x, y, radius, opts = {}) {
      frameCamera(app.renderer, { x, y, radius });
      if (opts.yaw === undefined && opts.pitch === undefined) return;
      const cc = app.renderer.cameraController;
      cc.setView(
        {
          x,
          y,
          distance: cc.distance,
          yaw: opts.yaw === undefined ? cc.yaw : opts.yaw * DEG,
          pitch: opts.pitch === undefined ? cc.pitch : opts.pitch * DEG,
        },
        true,
      );
    },
    async saveShot(name, opts) {
      const noReceiver = '截图接收器没开：在 worktree 根目录运行 node scripts/shot-receiver.mjs <输出目录>（后台运行），再重试';
      const found = await fetch('/__shot-receiver').catch(() => null);
      if (!found?.ok) throw new Error(noReceiver);
      const { port } = (await found.json()) as { port: number };
      const file = name.endsWith('.png') ? name : `${name}.png`;
      const sent = await fetch(`http://localhost:${port}/${encodeURIComponent(file)}`, { method: 'POST', body: app.screenshot(opts) }).catch(() => null);
      if (!sent?.ok) throw new Error(noReceiver);
      return sent.text();
    },
    async perfMeasure({ seconds, warmupSeconds = 0, sampleSeconds = 10 }) {
      if (warmupSeconds > 0) await app.traffic.fastForward(warmupSeconds);
      app.perfReset();
      const samples: PerfSample[] = [];
      const start = performance.now();
      const sample = (): void => {
        const r = app.perf();
        samples.push({ t: (performance.now() - start) / 1000, heapMB: r.heapMB, geometries: r.render.geometries, textures: r.render.textures, vehicles: r.scale.vehicles });
      };
      sample();
      while (performance.now() - start < seconds * 1000) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(sampleSeconds * 1000, seconds * 1000 - (performance.now() - start) + 1)));
        sample();
      }
      return { report: app.perf(), samples };
    },
    addRoad(a, b, crossSectionId, opts) {
      const plan = planDevRoad(app.network, a, b, crossSectionId, opts);
      app.undoStack.execute('开发接口修路', plan.changeset);
      return plan.newSegmentIds;
    },
  };
}
