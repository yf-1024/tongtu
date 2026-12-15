import { type NetworkJSON, RoadNetwork } from '../core/network/RoadNetwork';
import { validateNetwork } from '../core/network/validate';
import type { CameraView } from '../render/CameraController';
import { isMultiplier, isVehicleMixPercent } from '../ui/store';

// 快照：玩家手动存下、可以导出成文件的一份现场。只有路网和界面设置，车辆和信号相位等模拟状态不在里面，
// 载入后车流从零开始（与自动存档相同）。示例城市也以这种格式提交在仓库里（core/samples/demoCity.snapshot.json）。

export const SNAPSHOT_FORMAT = 'tongtu-snapshot';
/** 改名前导出的文件和本地存储里的旧快照用这个格式名，读入时照常接受。 */
const LEGACY_SNAPSHOT_FORMAT = 'sky3-snapshot';
export const SNAPSHOT_VERSION = 1;

/** 交通设置：出行率（每分钟出行次数）、交通组成（各车型整数百分比，和为 100）、步行倍数、自行车倍数（0～5；旧快照没有，载入时保持当前值）。 */
export interface SnapshotTraffic {
  readonly demandPerMinute: number;
  readonly vehicleMixPercent: readonly number[];
  readonly walkMultiplier?: number;
  readonly bikeMultiplier?: number;
}

/** 文件里的样子。traffic、camera 可以没有：载入时保持当前的交通设置，镜头放下整张路网。 */
export interface SnapshotJSON {
  readonly format: typeof SNAPSHOT_FORMAT;
  readonly version: typeof SNAPSHOT_VERSION;
  readonly name: string;
  /** 保存时间，ISO 8601。 */
  readonly savedAt: string;
  readonly network: NetworkJSON;
  readonly traffic?: SnapshotTraffic;
  readonly camera?: CameraView;
}

export interface Snapshot {
  readonly name: string;
  readonly savedAt: string;
  readonly network: RoadNetwork;
  readonly traffic?: SnapshotTraffic;
  readonly camera?: CameraView;
}

export function snapshotJSON(s: Snapshot): SnapshotJSON {
  return {
    format: SNAPSHOT_FORMAT,
    version: SNAPSHOT_VERSION,
    name: s.name,
    savedAt: s.savedAt,
    network: s.network.toJSON(),
    ...(s.traffic
      ? {
          traffic: {
            demandPerMinute: s.traffic.demandPerMinute,
            vehicleMixPercent: [...s.traffic.vehicleMixPercent],
            ...(s.traffic.walkMultiplier !== undefined ? { walkMultiplier: s.traffic.walkMultiplier } : {}),
            ...(s.traffic.bikeMultiplier !== undefined ? { bikeMultiplier: s.traffic.bikeMultiplier } : {}),
          },
        }
      : {}),
    ...(s.camera ? { camera: { ...s.camera } } : {}),
  };
}

export type ParsedSnapshot = { readonly ok: true; readonly snapshot: Snapshot } | { readonly ok: false; readonly error: string };

/** 读入快照文本（本地存储、导入的文件、示例城市文件）的唯一入口：全部校验在这里，不通过时返回中文错误。 */
export function parseSnapshot(text: string): ParsedSnapshot {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: '不是有效的 JSON 文件' };
  }
  try {
    return { ok: true, snapshot: readSnapshot(data) };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function readSnapshot(data: unknown): Snapshot {
  const fail = (msg: string): never => {
    throw new Error(msg);
  };
  const failField = (msg: string, detail: string): never => {
    console.warn(`快照校验失败：${detail}`);
    return fail(msg);
  };
  if (typeof data !== 'object' || data === null || Array.isArray(data)) return fail('不是通途快照文件');
  const d = data as Record<string, unknown>;
  if (d['format'] !== SNAPSHOT_FORMAT && d['format'] !== LEGACY_SNAPSHOT_FORMAT) fail('不是通途快照文件');
  if (d['version'] !== SNAPSHOT_VERSION) fail(`不支持的快照版本 ${String(d['version'])}`);
  if (typeof d['name'] !== 'string') fail('快照缺少名字');
  if (typeof d['savedAt'] !== 'string') fail('快照缺少保存时间');
  const network = RoadNetwork.fromJSON(d['network']);
  const problems = validateNetwork(network);
  if (problems.length > 0) fail(`路网不合法：${problems[0]}`);
  const snapshot: { -readonly [K in keyof Snapshot]: Snapshot[K] } = {
    name: d['name'] as string,
    savedAt: d['savedAt'] as string,
    network,
  };
  const traffic = d['traffic'];
  if (traffic !== undefined) {
    const t = (typeof traffic === 'object' && traffic !== null ? traffic : {}) as Record<string, unknown>;
    const demand = t['demandPerMinute'];
    if (typeof demand !== 'number' || !Number.isFinite(demand) || demand < 0) failField('快照的出行率无效', '出行率应为非负数');
    if (!isVehicleMixPercent(t['vehicleMixPercent'])) failField('快照的交通组成无效', '应为每种车型一个非负整数百分比，和为 100');
    const walk = t['walkMultiplier'];
    if (walk !== undefined && !isMultiplier(walk)) failField('快照的步行倍数无效', '应为 0～5 的数');
    const bike = t['bikeMultiplier'];
    if (bike !== undefined && !isMultiplier(bike)) failField('快照的自行车倍数无效', '应为 0～5 的数');
    snapshot.traffic = {
      demandPerMinute: demand as number,
      vehicleMixPercent: t['vehicleMixPercent'] as number[],
      ...(walk !== undefined ? { walkMultiplier: walk as number } : {}),
      ...(bike !== undefined ? { bikeMultiplier: bike as number } : {}),
    };
  }
  const camera = d['camera'];
  if (camera !== undefined) {
    const c = (typeof camera === 'object' && camera !== null ? camera : {}) as Record<string, unknown>;
    const keys = ['x', 'y', 'distance', 'yaw', 'pitch'] as const;
    if (!keys.every((k) => typeof c[k] === 'number' && Number.isFinite(c[k]))) fail('快照的镜头位置不对');
    snapshot.camera = { x: c['x'] as number, y: c['y'] as number, distance: c['distance'] as number, yaw: c['yaw'] as number, pitch: c['pitch'] as number };
  }
  return snapshot;
}

/** 默认的快照名："快照 2026-11-16 14:05"（本地时间）。 */
export function defaultSnapshotName(now: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `快照 ${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())}`;
}

/** 导出文件名：去掉文件名里不能用的字符。 */
export function snapshotFileName(name: string): string {
  const safe = name.replace(/[\\/:*?"<>|]/g, '-').trim();
  return `${safe || '通途快照'}.json`;
}
