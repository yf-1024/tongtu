import { junctionName } from '../api/labels';
import type { GeometryCache } from '../core/geometry/GeometryCache';
import { isIntersection } from '../core/geometry/types';
import { greenWaveStatus } from '../core/network/greenWave';
import type { RoadNetwork } from '../core/network/RoadNetwork';
import { DEFAULT_AUTO_SIGNAL_CLASS, ROAD_CLASS_ORDER } from '../core/network/trafficSettings';
import type { AutoSignalClass, GreenWaveId, NodeId, RoadClass } from '../core/network/types';
import { type ControlCategory, controlCategory } from '../render/signals/JunctionControlOverlay';
import { displayedControl } from '../render/signals/displayControl';
import type { BusyJunction } from '../sim/engine/junctionStats';
import type { TrafficSim } from './TrafficSim';

// 交通管理面板的路口清单：把全路网路口、管制方式和 Worker 查回来的平均延误拼成一张表。
// 面板打开时每 2 秒查一次，刚打开立刻查；关着不查。

const OPEN_INTERVAL = 2;
/** 查询等这么久（真实秒）还没结果就重发。 */
const RETRY_AFTER = 5;

/** 管制方式在清单里的名称。 */
export const CONTROL_NAMES: Readonly<Record<ControlCategory, string>> = { signal: '信号', signs: '让行', none: '无控制' };

export interface TrafficJunctionRow {
  readonly node: NodeId;
  /** 如"主干路 × 次干路"。 */
  readonly name: string;
  readonly category: ControlCategory;
  /** 管制方式是自动定的（玩家没设过）。 */
  readonly auto: boolean;
  /** 平均等待（秒/车）；没有观测时为 null。 */
  readonly delay: number | null;
}

export interface TrafficPanelCounts {
  readonly total: number;
  readonly signal: number;
  readonly signs: number;
  readonly none: number;
}

/** 绿波列表里的一行。state 为 ok 以外的行有 reason：失效的原因或"配时改过"。 */
export interface TrafficGreenWaveRow {
  readonly id: GreenWaveId;
  readonly state: 'ok' | 'changed' | 'broken';
  readonly reason: string | null;
  /** 所在道路。 */
  readonly road: string;
  /** 协调方向，如"东向"；节点都没了时是"–"。 */
  readonly direction: string;
  readonly count: number;
  readonly speedKmh: number;
}

/** 批量规则的当前值；各等级限速为 null 表示按横断面预设。 */
export interface TrafficRulesInfo {
  readonly classSpeedsKmh: Readonly<Record<RoadClass, number | null>>;
  readonly autoSignalClass: AutoSignalClass;
}

export interface TrafficPanelInfo {
  readonly counts: TrafficPanelCounts;
  /** 全路网路口，按平均等待从高到低；没有观测的排在最后。 */
  readonly rows: readonly TrafficJunctionRow[];
  /** 玩家建的绿波，按建立顺序。 */
  readonly greenWaves: readonly TrafficGreenWaveRow[];
  readonly rules: TrafficRulesInfo;
}

interface World {
  readonly network: RoadNetwork;
  readonly geometry: GeometryCache;
  readonly revision: number;
}

/** 全路网路口一行一个，带管制方式、是否自动和平均等待；delays 是 Worker 查回来的有观测路口。 */
export function trafficRows(network: RoadNetwork, geometry: GeometryCache, autoSignals: boolean, delays: readonly BusyJunction[]): TrafficPanelInfo {
  const delayOf = new Map(delays.map((d) => [d.node, d.delay]));
  const counts = { total: 0, signal: 0, signs: 0, none: 0 };
  const rows: TrafficJunctionRow[] = [];
  for (const node of geometry.nodeIds()) {
    const j = geometry.getJunction(node);
    if (!j || !isIntersection(j)) continue;
    const control = displayedControl(j, autoSignals);
    const category = control ? controlCategory(control) : 'none';
    counts.total++;
    counts[category]++;
    rows.push({ node, name: junctionName(network, node), category, auto: control?.auto ?? false, delay: delayOf.get(node) ?? null });
  }
  rows.sort((a, b) => (b.delay ?? -1) - (a.delay ?? -1) || a.node - b.node);
  const greenWaves = (network.settings.greenWaves ?? []).map((w): TrafficGreenWaveRow => {
    const s = greenWaveStatus(network, w, (id) => geometry.getJunction(id) ?? null);
    return { id: w.id, state: s.state, reason: s.reason, road: s.road, direction: s.direction, count: w.nodes.length, speedKmh: w.speedKmh };
  });
  const classSpeedsKmh = {} as Record<RoadClass, number | null>;
  for (const c of ROAD_CLASS_ORDER) classSpeedsKmh[c] = network.rules.classSpeedsKmh?.[c] ?? null;
  const rules: TrafficRulesInfo = { classSpeedsKmh, autoSignalClass: network.rules.autoSignalClass ?? DEFAULT_AUTO_SIGNAL_CLASS };
  return { counts, rows, greenWaves, rules };
}

export class TrafficPanelWatch {
  private timer = 0;
  /** 已发出、还没收到结果的查询已等待的真实时间（秒）；null 表示没有在等。 */
  private waited: number | null = null;
  private serial = 0;
  private wasOpen = false;
  /** 上一次查询回来的各路口平均等待。 */
  private delays: readonly BusyJunction[] = [];
  /** 延误属于哪个路网：换地图后节点 id 会重复，要丢掉上一张地图的延误。 */
  private delaysNetwork: RoadNetwork | null = null;
  /** 清单是按哪个路网版本拼的：路网变了要重新拼，把路口增删和管制方式改动的结果反映出来。 */
  private builtRevision = -1;

  constructor(
    private readonly traffic: TrafficSim,
    private readonly world: () => World,
    private readonly autoSignals: () => boolean,
    private readonly push: (info: TrafficPanelInfo) => void,
  ) {}

  /** 每帧调用：realDt 是真实时间（秒）；open 为交通管理清单是否打开。 */
  frame(open: boolean, realDt: number): void {
    if (!open) {
      // 关着时不查；作废在途的查询，免得关掉后旧结果又推进来
      if (this.wasOpen) this.serial++;
      this.wasOpen = false;
      this.timer = 0;
      this.waited = null;
      return;
    }
    if (!this.wasOpen) {
      this.wasOpen = true;
      this.timer = 0;
      // 刚打开先用现有的延误数值把清单推出去，不等查询
      this.builtRevision = -1;
    }
    const world = this.world();
    if (world.network !== this.delaysNetwork) {
      this.delaysNetwork = world.network;
      this.delays = [];
      this.builtRevision = -1;
      // 换地图前发出的查询可能带回上一张地图的延误：作废，这一帧重新查
      this.serial++;
      this.waited = null;
      this.timer = 0;
    }
    if (this.builtRevision !== world.revision) {
      this.builtRevision = world.revision;
      this.pushRows(world);
    }
    this.timer -= realDt;
    if (this.waited !== null) {
      this.waited += realDt;
      if (this.waited < RETRY_AFTER) return;
    }
    if (this.timer > 0 && this.waited === null) return;
    this.timer = OPEN_INTERVAL;
    this.waited = 0;
    const serial = ++this.serial;
    this.traffic.inspectOverview(null, (overview) => {
      // 关掉面板或重发后旧请求的回调晚到时丢弃
      if (serial !== this.serial) return;
      this.waited = null;
      if (!overview) {
        this.pushRows(this.world());
        return;
      }
      this.delays = overview.busiest;
      this.pushRows(this.world());
    });
  }

  private pushRows(world: World): void {
    this.push(trafficRows(world.network, world.geometry, this.autoSignals(), this.delays));
  }
}
