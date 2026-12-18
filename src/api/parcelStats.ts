import type { ParcelStatsResult } from '../sim/engine/trips/parcelStats';
import { round } from './laneStats';
import { requireSim, got } from './simBackend';
import type { QueryDef } from './types';

// 地块的经营数据查询（docs/modules/parcel-trips.md"经营数据"）：只读。数据在模拟里算，这里取整后给调用方。

/** 取整：人数、岗位数取整，比例留 3 位，用时留 1 位。 */
export function roundParcelStats(r: ParcelStatsResult): ParcelStatsResult {
  const opt = (v: number | null, digits: number): number | null => (v === null ? null : round(v, digits));
  return {
    time: round(r.time, 1),
    city: {
      population: round(r.city.population, 0),
      commuteLimit: r.city.commuteLimit,
      avgCommuteMinutes: opt(r.city.avgCommuteMinutes, 1),
      commuteOverLimit: opt(r.city.commuteOverLimit, 3),
    },
    parcels: r.parcels.map((p) => ({
      ...p,
      kinds: p.kinds.map((k) => ({ kind: k.kind, area: round(k.area, 0) })),
      residents: round(p.residents, 0),
      access: { jobs15: round(p.access.jobs15, 0), jobs30: round(p.access.jobs30, 0), shop15: round(p.access.shop15, 0), shop30: round(p.access.shop30, 0) },
      commute: p.commute && { avgMinutes: opt(p.commute.avgMinutes, 1), overLimit: opt(p.commute.overLimit, 3) },
      door: p.door && { ...p.door, avgWait: opt(p.door.avgWait, 1) },
    })),
    events: r.events,
  };
}

export const parcelStatsQuery: QueryDef<{ marker?: number }, ParcelStatsResult> = {
  name: 'parcelStats',
  title: '读地块的经营数据：可达性、通勤用时、出行结果、门口排队、地块事件，和全城汇总',
  params: {
    type: 'object',
    description: '地块（可选）',
    fields: { marker: { type: 'integer', optional: true, description: '标记点 id（parcels 查询的 markers[].id）；不给时返回全部地块' } },
  },
  returns:
    '{ time（模拟秒）, city, parcels, events }。city：population（地块居住人口合计，居住建筑面积 ÷ 100 m² × 2.8 人）、commuteLimit（通勤用时限值 分钟，GB/T 51328 第 3.0.5 条：人口 ≥ 100 万为 60，否则 40）、' +
    'avgCommuteMinutes（居住人口加权的平均通勤用时 分钟）、commuteOverLimit（超过限值的比例 0～1）；通勤用时是按重力模型目的地权重和选方式概率算的期望（门到门），不是实际完成的出行。' +
    'parcels 每项：marker、kinds（出行类型 kind 和建筑面积 area 米²）、residents（居住人口）、access（jobs15、jobs30：15、30 分钟内按路网能到的岗位数；shop15、shop30：商业建筑面积 米²；三种方式门到门用时取最小，含本地块）、' +
    'commute（居住地块才有：avgMinutes、overLimit）、trips（以本地块为起点的累计：walk、bike、car 出行数，completed 已完成的出行（walk、bike、car：步行、骑车到达终点，车辆到达终点门或出入口），unreachable 没有可用方式或没有门，noDestination 找不到目的地，gaveUp 步行行人上限和门内等待过久放弃）、' +
    'door（没有车行门为 null：queued 门内排队的出行数，avgWait 已驶出的出行平均在门内等的秒数，gaveUp、departed 累计驶出、arrived 累计到达本地块的车数）、events。' +
    'events 每项：time（模拟秒）、marker、kind（built 建成 / rezoned 改性质 / cut 被修路切开：性质没变、用地面积变小）。各方式的完成数按起点地块统计；各方式的全城合计见 tripStats（交通面板）。',
  async run(world, a) {
    const { sim } = requireSim(world);
    if (a.marker !== undefined) {
      const one = roundParcelStats(got(await sim.parcelStats(a.marker), '地块经营数据'));
      return { ...one, parcels: one.parcels.filter((p) => p.marker === a.marker), events: one.events.filter((e) => e.marker === a.marker) };
    }
    return roundParcelStats(got(await sim.parcelStats(), '地块经营数据'));
  },
};
