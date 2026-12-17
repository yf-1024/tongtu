import { type ClockState, DEFAULT_CLOCK, isClockTime } from '../core/dayClock';
import { RoadNetwork } from '../core/network/RoadNetwork';
import { validateNetwork } from '../core/network/validate';
import demoCityText from '../core/samples/demoCity.snapshot.json?raw';
import { parseSnapshot } from './snapshot';

// 开局读档。从 App 拆出来，传入存储对象，可以在 Node 里测试。

export const SAVE_KEY = 'tongtu.save';
/** 时刻和锁定状态单独一个键：时钟一直在走，不随路网的存档一起写。 */
export const CLOCK_KEY = 'tongtu.clock';

export interface LoadedWorld {
  readonly network: RoadNetwork;
  /** 没有存档、载入的是示例城市。 */
  readonly demo: boolean;
  readonly error?: string;
}

/**
 * 示例城市：读仓库里由 demoCity() 生成的快照文件（scripts/gen-demo-snapshot.mjs），不再逐条规划修路。
 * 文件随代码一起提交，读不出来是代码缺陷，直接抛错。
 */
export function loadDemoCity(): RoadNetwork {
  const r = parseSnapshot(demoCityText);
  if (!r.ok) throw new Error(`示例城市读取失败：${r.error}`);
  return r.snapshot.network;
}

/**
 * 读档。没有存档（第一次打开）或无法访问本地存储时载入示例城市；
 * 存档损坏时用空地图并提示，原存档另存一份，免得被自动保存覆盖。
 */
export function loadSave(storage: Pick<Storage, 'getItem' | 'setItem'>): LoadedWorld {
  let raw: string | null = null;
  try {
    raw = storage.getItem(SAVE_KEY);
  } catch {
    return { network: loadDemoCity(), demo: true, error: '无法访问本地存储，自动保存已关闭' };
  }
  if (raw === null) return { network: loadDemoCity(), demo: true };
  try {
    const net = RoadNetwork.fromJSON(JSON.parse(raw) as unknown);
    const problems = validateNetwork(net);
    if (problems.length > 0) throw new Error(problems[0]);
    return { network: net, demo: false };
  } catch (err) {
    let backedUp = false;
    try {
      storage.setItem(`${SAVE_KEY}.corrupt`, raw);
      backedUp = true;
    } catch {
      /* 备份失败也只能从空地图开始 */
    }
    console.error(backedUp ? `存档损坏（原存档已备份到 ${SAVE_KEY}.corrupt）` : `存档损坏（原存档备份到 ${SAVE_KEY}.corrupt 失败）`, err);
    return {
      network: new RoadNetwork(),
      demo: false,
      error: '存档损坏，已从空地图开始',
    };
  }
}

/** 读存档里的时刻；没有、无法访问本地存储或内容不对时从默认时刻开始，不锁定。 */
export function loadClock(storage: Pick<Storage, 'getItem'>): ClockState {
  const fallback = { time: DEFAULT_CLOCK, locked: false };
  try {
    const raw = storage.getItem(CLOCK_KEY);
    if (raw === null) return fallback;
    const d = JSON.parse(raw) as unknown;
    if (typeof d !== 'object' || d === null) return fallback;
    const { time, locked } = d as Record<string, unknown>;
    if (!isClockTime(time) || typeof locked !== 'boolean') return fallback;
    return { time, locked };
  } catch {
    return fallback;
  }
}
