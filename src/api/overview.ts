import { isIntersection } from '../core/geometry/types';
import type { NodeId } from '../core/network/types';
import { round } from './laneStats';
import { nodeLabel } from './labels';
import { got, requireSim } from './simBackend';
import type { ApiWorld, QueryDef } from './types';

export type ControlKind = 'signal' | 'signs' | 'none';

interface JunctionControl {
  readonly id: NodeId;
  /** 信号 / 无信号但设了让行或停车让行标志 / 无信号无标志。 */
  readonly control: ControlKind;
  readonly auto: boolean;
  readonly arms: number;
}

/** 全路网的平面路口和管制方式（按几何里生效的控制，?signals=off 的显示替换不计）。 */
function junctionControls({ geometry }: ApiWorld): JunctionControl[] {
  const out: JunctionControl[] = [];
  for (const id of geometry.nodeIds()) {
    const j = geometry.getJunction(id);
    if (!j || !isIntersection(j) || !j.control) continue;
    const c = j.control;
    out.push({ id, control: c.kind === 'signal' ? 'signal' : c.signs.length > 0 ? 'signs' : 'none', auto: c.auto, arms: j.arms.length });
  }
  return out;
}

export interface OverviewResult {
  readonly time: number;
  /** 路网上的机动车数（不含自行车）。 */
  readonly vehicles: number;
  /** 已生成、还没驶入路网的出发排队数。 */
  readonly waitingToDepart: number;
  readonly completedTrips: number;
  /** 近期完成的出行平均用时（秒）。 */
  readonly averageTripSeconds: number;
  /** 路网上车辆的平均车速（m/s）。 */
  readonly averageSpeedMps: number;
  /** 整体车速比：有观测的车道按长度加权的平均车速 ÷ 限速；没有观测为 null。 */
  readonly speedRatio: number | null;
  readonly junctions: { readonly total: number; readonly signal: number; readonly signs: number; readonly none: number };
  readonly busiest: readonly { readonly id: NodeId; readonly label: string; readonly delaySeconds: number; readonly maxQueueMeters: number }[];
}

export const overviewQuery: QueryDef<Record<string, never>, OverviewResult> = {
  name: 'overview',
  title: '读整体路况：在网机动车、出行完成情况、整体车速比、各管制方式路口数、最堵的 3 个路口',
  params: { type: 'object', description: '无参数', fields: {} },
  returns:
    '{ time（最近一份快照的模拟秒）, vehicles（在网机动车数，不含自行车）, waitingToDepart（出发排队数）, completedTrips（累计完成出行）, averageTripSeconds（近期平均出行用时，秒）, ' +
    'averageSpeedMps（在网机动车平均车速，m/s）, speedRatio（整体车速比，无观测为 null）, junctions（total、signal、signs 让行标志、none 无控制）, ' +
    'busiest（平均延误最大的 3 个路口：id、label、delaySeconds 秒/车、maxQueueMeters 排队最长进口的排队长度，米）}。',
  async run(world) {
    const { sim, time } = requireSim(world);
    const [overview, stats] = [got(await sim.overview(3), '概览'), sim.stats()!];
    const counts = { total: 0, signal: 0, signs: 0, none: 0 };
    for (const j of junctionControls(world)) {
      counts.total++;
      counts[j.control]++;
    }
    return {
      time,
      vehicles: stats.vehicles,
      waitingToDepart: stats.queued,
      completedTrips: stats.completedTrips,
      averageTripSeconds: round(stats.averageTripTime, 1),
      averageSpeedMps: round(stats.averageSpeed),
      speedRatio: overview.speedRatio === null ? null : round(overview.speedRatio, 3),
      junctions: counts,
      busiest: overview.busiest.map((b) => ({ id: b.node, label: nodeLabel(world.network, b.node), delaySeconds: round(b.delay, 1), maxQueueMeters: round(b.queueLength, 1) })),
    };
  },
};

export interface JunctionRow {
  readonly id: NodeId;
  readonly label: string;
  readonly x: number;
  readonly y: number;
  readonly control: ControlKind;
  readonly auto: boolean;
  readonly arms: number;
  /** 平均延误（秒/车）；没有观测为 null。 */
  readonly delaySeconds: number | null;
  readonly maxQueueMeters: number | null;
}

export interface JunctionsResult {
  readonly time: number;
  /** 符合筛选条件的路口数。 */
  readonly total: number;
  readonly items: readonly JunctionRow[];
}

export const junctionsQuery: QueryDef<{ control?: ControlKind; sort: 'delay' | 'id'; limit: number }, JunctionsResult> = {
  name: 'junctions',
  title: '列出全路网路口的管制方式、平均延误和最长排队',
  params: {
    type: 'object',
    description: '筛选和排序',
    fields: {
      control: {
        type: 'enum',
        values: ['signal', 'signs', 'none'],
        optional: true,
        description: '只列这种管制方式的路口',
        valueNotes: { signal: '信号', signs: '无信号但设了让行或停车让行标志', none: '无信号无标志' },
      },
      sort: { type: 'enum', values: ['delay', 'id'], default: 'delay', description: '排序：delay 平均延误从大到小，没有观测的排最后；id 按节点 id 升序' },
      limit: { type: 'integer', min: 1, max: 1000, default: 50, description: '最多返回几个' },
    },
  },
  returns:
    '{ time（模拟秒）, total（符合筛选的路口数）, items }。items 每项：id、label、x、y（米）、control（signal / signs / none）、auto（玩家没设过，自动决定）、arms（臂数）、' +
    'delaySeconds（平均延误，秒/车，无观测为 null）、maxQueueMeters（排队最长进口的排队长度，米，无观测为 null）。口径同交通管理面板。',
  async run(world, a) {
    const { sim, time } = requireSim(world);
    const observed = new Map(got(await sim.overview(null), '概览').busiest.map((b) => [b.node, b]));
    const rows = junctionControls(world)
      .filter((j) => a.control === undefined || j.control === a.control)
      .map((j): JunctionRow => {
        const node = world.network.getNode(j.id)!;
        const o = observed.get(j.id);
        return {
          id: j.id,
          label: nodeLabel(world.network, j.id),
          x: round(node.position.x),
          y: round(node.position.y),
          control: j.control,
          auto: j.auto,
          arms: j.arms,
          delaySeconds: o ? round(o.delay, 1) : null,
          maxQueueMeters: o ? round(o.queueLength, 1) : null,
        };
      });
    if (a.sort === 'delay') rows.sort((p, q) => (q.delaySeconds ?? -1) - (p.delaySeconds ?? -1) || p.id - q.id);
    else rows.sort((p, q) => p.id - q.id);
    return { time, total: rows.length, items: rows.slice(0, a.limit) };
  },
};
