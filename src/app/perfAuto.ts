import type { App } from './App';
import type { DevApi, PerfMeasure } from './devApi';
import { frameCamera } from './worldSource';

// 开发模式下按 URL 参数自动跑一套性能测量并把结果发给 scripts/perf-run.mjs：
// ?perfAuto=<接收端口>&perfPlan=<JSON 数组>。用法和输出见 docs/performance.md。

export interface PerfStep {
  readonly name: string;
  /** [x, y, 半径]：测量前把镜头移到这里；省略时用开局镜头。 */
  readonly camera?: readonly [number, number, number];
  readonly warmupSeconds?: number;
  readonly seconds: number;
  readonly sampleSeconds?: number;
  /** 测量前把全部地块刷成居住、商业、商住混合的混合用地（量满用地时的画面开销）。 */
  readonly zoneAll?: boolean;
}

export interface PerfAutoResult {
  readonly environment: {
    readonly userAgent: string;
    readonly gpu: string | null;
    readonly width: number;
    readonly height: number;
    readonly devicePixelRatio: number;
    readonly cores: number;
  };
  /** 开局各阶段距页面导航开始的毫秒数（在第一步开始前读取）。 */
  readonly loadMs: Readonly<Record<string, number>>;
  readonly steps: readonly { readonly name: string; readonly measure: PerfMeasure }[];
}

function gpuName(): string | null {
  const gl = document.createElement('canvas').getContext('webgl2');
  const ext = gl?.getExtension('WEBGL_debug_renderer_info');
  return gl && ext ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : null;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** 没有 perfAuto 参数时什么也不做。 */
export async function runPerfAuto(app: App, dev: DevApi, search: string): Promise<void> {
  const port = new URLSearchParams(search).get('perfAuto');
  if (!port) return;
  try {
    await runPlan(app, dev, search, port);
  } catch (e) {
    // 量不下去时把原因交给 perf-run.mjs，免得它干等到超时
    await fetch(`http://127.0.0.1:${port}/`, { method: 'POST', body: JSON.stringify({ error: String(e) }) });
  }
}

async function runPlan(app: App, dev: DevApi, search: string, port: string): Promise<void> {
  const params = new URLSearchParams(search);
  const plan = JSON.parse(params.get('perfPlan') ?? '[]') as PerfStep[];
  // 等首份快照，开局阶段的时间点才齐
  while (app.traffic.latestSnapshot() === null) await sleep(200);
  await sleep(1500);
  const loadMs = app.perf().loadMs;
  const steps: PerfAutoResult['steps'][number][] = [];
  for (const step of plan) {
    if (step.camera) {
      const [x, y, radius] = step.camera;
      frameCamera(app.renderer, { x, y, radius });
      await sleep(1500);
    }
    if (step.zoneAll) await zoneAllParcels(dev);
    steps.push({ name: step.name, measure: await dev.perfMeasure(step) });
  }
  const result: PerfAutoResult = {
    environment: { userAgent: navigator.userAgent, gpu: gpuName(), width: innerWidth, height: innerHeight, devicePixelRatio, cores: navigator.hardwareConcurrency },
    loadMs,
    steps,
  };
  await fetch(`http://127.0.0.1:${port}/`, { method: 'POST', body: JSON.stringify(result) });
}

const ZONE_CYCLE = [
  ['residential', 'mid'],
  ['commercial', 'mid'],
  ['mixed', 'mid'],
  ['residential', 'low'],
] as const;

/** 全部地块轮流刷四种用地和档，每次最多 250 个点。 */
async function zoneAllParcels(dev: DevApi): Promise<void> {
  const items = ((await dev.api.call('parcels', {})) as { value: { items: { point: { x: number; y: number } }[] } }).value.items;
  for (let u = 0; u < ZONE_CYCLE.length; u++) {
    const points = items.filter((_, i) => i % ZONE_CYCLE.length === u).map((i) => i.point);
    for (let k = 0; k < points.length; k += 250) await dev.api.apply('zoneParcels', { points: points.slice(k, k + 250), use: ZONE_CYCLE[u]![0], intensity: ZONE_CYCLE[u]![1] });
  }
  await sleep(2000);
}
