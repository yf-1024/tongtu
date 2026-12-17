import { RoadNetwork } from '../core/network/RoadNetwork';
import { SCENARIOS, type ScenarioName, buildScenario } from '../core/testing/scenarios';
import { toThreeXY } from '../render/coords';
import type { SceneRenderer } from '../render/SceneRenderer';
import type { NoticeTone } from '../ui/store';
import { type ClockState, DEFAULT_CLOCK } from '../core/dayClock';
import { loadClock, loadSave } from './savedWorld';

/** 地图来源：普通存档，或者调试用的测试场景 / 压力场景（这两种不读写存档）。 */
export type WorldSource = { kind: 'save' } | { kind: 'scene'; name: string } | { kind: 'stress'; traffic: boolean };

export function parseSource(search: string): WorldSource {
  const params = new URLSearchParams(search);
  const scene = params.get('scene');
  if (scene) return { kind: 'scene', name: scene };
  const stress = params.get('stress');
  if (stress === 'grid' || stress === 'traffic') return { kind: 'stress', traffic: stress === 'traffic' };
  return { kind: 'save' };
}

export interface StartWorld {
  readonly network: RoadNetwork;
  /** 是否把整张路网放进画面（示例城市和测试场景）。 */
  readonly frameAll: boolean;
  readonly notice: { text: string; tone: NoticeTone; detail?: string } | null;
}

/** 开局的路网：测试场景、压力场景先给空地图（之后再生成），普通存档读本地存储。 */
export function startWorld(source: WorldSource): StartWorld {
  if (source.kind === 'scene') {
    const name = source.name;
    if (name in SCENARIOS) {
      return {
        network: buildScenario(name as ScenarioName),
        frameAll: true,
        notice: { text: `测试场景：${name}（不读写存档）`, tone: 'info' },
      };
    }
    return {
      network: new RoadNetwork(),
      frameAll: false,
      notice: { text: `未知的测试场景"${name}"，可用：${Object.keys(SCENARIOS).join('、')}`, tone: 'error' },
    };
  }
  if (source.kind === 'stress') {
    return {
      network: new RoadNetwork(),
      frameAll: false,
      notice: { text: `正在生成压力测试路网…`, tone: 'info' },
    };
  }
  // 访问 localStorage 本身也可能抛错（存储被禁用），放进函数里由 loadSave 捕获
  const loaded = loadSave({
    getItem: (k) => localStorage.getItem(k),
    setItem: (k, val) => localStorage.setItem(k, val),
  });
  let notice: StartWorld['notice'] = null;
  if (loaded.error) notice = { text: loaded.error, tone: 'error' };
  else if (loaded.demo) notice = { text: '已载入示例城市', tone: 'info' };
  return { network: loaded.network, frameAll: loaded.demo, notice };
}

/**
 * 开局时刻：URL 参数 ?clock= 优先（不锁定），其次普通存档里存的时刻和锁定状态，
 * 测试场景、压力场景不读存档，从默认时刻开始。
 */
export function startClock(urlClock: number | null, source: WorldSource): ClockState {
  if (urlClock !== null) return { time: urlClock, locked: false };
  if (source.kind !== 'save') return { time: DEFAULT_CLOCK, locked: false };
  // 访问 localStorage 本身也可能抛错（存储被禁用），放进函数里由 loadClock 捕获
  return loadClock({ getItem: (k) => localStorage.getItem(k) });
}

/**
 * 斜俯视、把整张路网放进画面：示例城市约 1.5 km 见方、corridor 场景 1.5 km 长，默认镜头（400 m）只看得到一角。
 * 示例城市和测试场景开局时用；读存档保持原来的镜头。immediate：开局直接到位，菜单里新建时平滑过去。
 */
export function frameWholeNetwork(renderer: SceneRenderer, network: RoadNetwork, immediate: boolean): void {
  let minX = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxZ = -Infinity;
  for (const id of network.nodeIds()) {
    const p = toThreeXY(network.getNode(id)!.position);
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.z);
    maxZ = Math.max(maxZ, p.z);
  }
  if (minX > maxX) return;
  renderer.cameraController.frameGroundRect(minX, minZ, maxX, maxZ, immediate);
}

/** 开局镜头：看向游戏坐标 (x, y)，画面放得下以它为中心、边长 2 × radius 米的方块。 */
export interface CameraParam {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
}

const DEFAULT_CAMERA_RADIUS = 60;

/** URL 参数 ?camera=x,y 或 ?camera=x,y,radius（米，默认 60）；格式不对或半径不大于 0 时为 null。 */
export function parseCamera(search: string): CameraParam | null {
  const raw = new URLSearchParams(search).get('camera');
  if (raw === null) return null;
  const parts = raw.split(',');
  if (parts.length < 2 || parts.length > 3 || parts.some((s) => s.trim() === '')) return null;
  const [x, y, radius = DEFAULT_CAMERA_RADIUS] = parts.map(Number);
  if (![x, y, radius].every((n) => Number.isFinite(n)) || radius! <= 0) return null;
  return { x: x!, y: y!, radius: radius! };
}

/** 按 ?camera= 立即定位镜头（朝北斜俯视，同 frameWholeNetwork）。 */
export function frameCamera(renderer: SceneRenderer, c: CameraParam): void {
  const p = toThreeXY(c);
  renderer.cameraController.frameGroundRect(p.x - c.radius, p.z - c.radius, p.x + c.radius, p.z + c.radius, true);
}
