import type { Changeset } from '../commands/Changeset';
import { ROAD_CLASS_NAMES } from './roadClassNames';
import { SPEED_LIMIT_MAX_KMH, SPEED_LIMIT_MIN_KMH } from './rules';
import type { AutoSignalClass, GreenWaveRecord, NetworkSettings, RoadClass, TrafficRules } from './types';

// 路网全局交通设定的读写、比较和存档格式（docs/modules/network.md"交通设定"）：
// 批量规则和各等级默认限速、自动装灯门槛，玩家建的绿波。

/** 各道路等级在存档和界面里的固定顺序。 */
export const ROAD_CLASS_ORDER: readonly RoadClass[] = ['local', 'collector', 'arterial', 'expressway', 'highway', 'ramp'];

export const DEFAULT_AUTO_SIGNAL_CLASS: AutoSignalClass = 'collector';

/** 没有设定时的批量规则（空对象，读到的都是 undefined）。 */
export const EMPTY_TRAFFIC_RULES: TrafficRules = {};

type Fail = (msg: string) => never;

function isObject(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

/** 自动装信号灯把哪些道路等级算作"要装灯"：门槛及以上，匝道始终算。 */
export function signalClassesOf(min: AutoSignalClass): ReadonlySet<RoadClass> {
  return min === 'arterial' ? new Set<RoadClass>(['arterial', 'expressway', 'highway', 'ramp']) : new Set<RoadClass>(['collector', 'arterial', 'expressway', 'highway', 'ramp']);
}

/**
 * 设定的规范形式：各等级限速按固定顺序写，空值不写键。
 * 存档写出用它，同一状态总是得到完全相同的 JSON。
 */
export function cloneNetworkSettings(s: NetworkSettings): NetworkSettings {
  const out: { rules?: TrafficRules; greenWaves?: readonly GreenWaveRecord[] } = {};
  if (s.rules) {
    const rules: { classSpeedsKmh?: Partial<Record<RoadClass, number>>; autoSignalClass?: AutoSignalClass } = {};
    if (s.rules.classSpeedsKmh) {
      const speeds: Partial<Record<RoadClass, number>> = {};
      for (const c of ROAD_CLASS_ORDER) {
        const v = s.rules.classSpeedsKmh[c];
        if (v !== undefined) speeds[c] = v;
      }
      if (Object.keys(speeds).length > 0) rules.classSpeedsKmh = speeds;
    }
    if (s.rules.autoSignalClass) rules.autoSignalClass = s.rules.autoSignalClass;
    if (Object.keys(rules).length > 0) out.rules = rules;
  }
  if (s.greenWaves && s.greenWaves.length > 0) {
    out.greenWaves = s.greenWaves.map((w) => ({
      id: w.id,
      nodes: [...w.nodes],
      speedKmh: w.speedKmh,
      stops: w.stops.map((t) => ({ node: t.node, signature: t.signature })),
    }));
  }
  return out;
}

/** 两个批量规则相同：没设和设成默认门槛算相同，各等级限速逐个比较。 */
export function sameTrafficRules(a: TrafficRules | undefined, b: TrafficRules | undefined): boolean {
  for (const c of ROAD_CLASS_ORDER) {
    if (a?.classSpeedsKmh?.[c] !== b?.classSpeedsKmh?.[c]) return false;
  }
  return (a?.autoSignalClass ?? DEFAULT_AUTO_SIGNAL_CLASS) === (b?.autoSignalClass ?? DEFAULT_AUTO_SIGNAL_CLASS);
}

function sameGreenWave(a: GreenWaveRecord, b: GreenWaveRecord): boolean {
  if (a.id !== b.id || a.speedKmh !== b.speedKmh || a.nodes.length !== b.nodes.length || a.stops.length !== b.stops.length) return false;
  if (a.nodes.some((n, i) => n !== b.nodes[i])) return false;
  return a.stops.every((t, i) => t.node === b.stops[i]!.node && t.signature === b.stops[i]!.signature);
}

export function sameNetworkSettings(a: NetworkSettings, b: NetworkSettings): boolean {
  if (!sameTrafficRules(a.rules, b.rules)) return false;
  const aw = a.greenWaves ?? [];
  const bw = b.greenWaves ?? [];
  return aw.length === bw.length && aw.every((w, i) => sameGreenWave(w, bw[i]!));
}

/** 换掉绿波记录；空列表时去掉这个字段。 */
export function withGreenWaves(settings: NetworkSettings, greenWaves: readonly GreenWaveRecord[]): NetworkSettings {
  return cloneNetworkSettings(greenWaves.length > 0 ? { ...settings, greenWaves } : { rules: settings.rules });
}

/** 换掉批量规则；空规则时去掉这个字段。 */
export function withRules(settings: NetworkSettings, rules: TrafficRules): NetworkSettings {
  return cloneNetworkSettings(sameTrafficRules(rules, EMPTY_TRAFFIC_RULES) ? { greenWaves: settings.greenWaves } : { ...settings, rules });
}

/** 设定有变化时给出变更集里的设定修改，没有变化时返回 undefined。 */
export function settingsChange(before: NetworkSettings, after: NetworkSettings): Pick<Changeset, 'settings'> | undefined {
  return sameNetworkSettings(before, after) ? undefined : { settings: { before, after } };
}

/** 存档里的 settings 字段：只查结构和类型，取值范围由 validateNetwork 检查。 */
export function parseNetworkSettings(x: unknown, fail: Fail): NetworkSettings {
  if (!isObject(x)) return fail('settings 不是对象');
  const out: { rules?: TrafficRules; greenWaves?: GreenWaveRecord[] } = {};
  const rules = x['rules'];
  if (rules !== undefined) out.rules = parseRules(rules, fail);
  const waves = x['greenWaves'];
  if (waves !== undefined) {
    if (!Array.isArray(waves)) fail('settings.greenWaves 不是数组');
    out.greenWaves = (waves as unknown[]).map((w) => parseGreenWave(w, fail));
  }
  return out;
}

function parseRules(x: unknown, fail: Fail): TrafficRules {
  if (!isObject(x)) return fail('settings.rules 不是对象');
  const out: { classSpeedsKmh?: Partial<Record<RoadClass, number>>; autoSignalClass?: AutoSignalClass } = {};
  const speeds = x['classSpeedsKmh'];
  if (speeds !== undefined) {
    if (!isObject(speeds)) fail('settings.rules.classSpeedsKmh 不是对象');
    const map: Partial<Record<RoadClass, number>> = {};
    for (const [key, value] of Object.entries(speeds as Record<string, unknown>)) {
      if (!ROAD_CLASS_ORDER.includes(key as RoadClass)) fail(`settings.rules.classSpeedsKmh 里的 ${key} 不是道路等级`);
      if (typeof value !== 'number' || !Number.isFinite(value)) fail(`settings.rules.classSpeedsKmh.${key} 不是有限数字`);
      map[key as RoadClass] = value as number;
    }
    out.classSpeedsKmh = map;
  }
  const min = x['autoSignalClass'];
  if (min !== undefined) {
    if (min !== 'collector' && min !== 'arterial') fail('settings.rules.autoSignalClass 只能是 collector 或 arterial');
    out.autoSignalClass = min as AutoSignalClass;
  }
  return out;
}

function parseGreenWave(x: unknown, fail: Fail): GreenWaveRecord {
  if (!isObject(x)) return fail('绿波记录不是对象');
  const id = x['id'];
  if (typeof id !== 'number' || !Number.isFinite(id)) fail('绿波记录的 id 不是有限数字');
  const nodes = x['nodes'];
  if (!Array.isArray(nodes)) fail('绿波记录的 nodes 不是数组');
  const speed = x['speedKmh'];
  if (typeof speed !== 'number' || !Number.isFinite(speed)) fail('绿波记录的 speedKmh 不是有限数字');
  const stops = x['stops'];
  if (!Array.isArray(stops)) fail('绿波记录的 stops 不是数组');
  return {
    id: id as number,
    nodes: (nodes as unknown[]).map((n) => {
      if (typeof n !== 'number' || !Number.isFinite(n)) fail('绿波记录的 nodes 里有非数字');
      return n as number;
    }),
    speedKmh: speed as number,
    stops: (stops as unknown[]).map((t) => {
      if (!isObject(t)) fail('绿波记录的 stops 元素不是对象');
      const node = t['node'];
      if (typeof node !== 'number' || !Number.isFinite(node)) fail('绿波记录的 stops.node 不是有限数字');
      const signature = t['signature'];
      if (typeof signature !== 'string') fail('绿波记录的 stops.signature 不是字符串');
      return { node: node as number, signature: signature as string };
    }),
  };
}

/** 批量规则的取值范围：各等级限速是限速范围内的整数。绿波记录的问题见 validateNetwork。 */
export function settingsProblems(s: NetworkSettings): string[] {
  const out: string[] = [];
  const speeds = s.rules?.classSpeedsKmh;
  if (speeds) {
    for (const c of ROAD_CLASS_ORDER) {
      const v = speeds[c];
      if (v === undefined) continue;
      if (!Number.isInteger(v) || v < SPEED_LIMIT_MIN_KMH || v > SPEED_LIMIT_MAX_KMH) {
        out.push(`${ROAD_CLASS_NAMES[c]}的默认限速 ${v} 不在 ${SPEED_LIMIT_MIN_KMH}–${SPEED_LIMIT_MAX_KMH} km/h 的整数范围内`);
      }
    }
  }
  return out;
}
