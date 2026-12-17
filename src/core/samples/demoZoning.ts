import { BlockCache } from '../blocks/BlockCache';
import { GeometryCache } from '../geometry/GeometryCache';
import type { Vec2 } from '../math/types';
import type { RoadNetwork } from '../network/RoadNetwork';
import { planPlaceFacility } from '../parcels/facilityPlacement';
import { zoningOf } from '../parcels/landUse';
import { planSetParcelShops, planZoneParcels, type ParcelPlan } from '../parcels/operations';
import { ParcelCache } from '../parcels/ParcelCache';
import type { Intensity, LandUse, ParcelFacility } from '../parcels/types';

// 示例城市的用地规划：内环一带是办公、商业，往外是居住（低档），四个大居住街坊里放学校、医院等设施，
// 立交两端和南侧条形街坊是工业，北、南外圈和立交东侧的街坊是绿地。点是各地块里的一个点（路网不变时地块不变）。
// 布局理由见决策记录"示例城市的用地规划"。

interface ZoneSpec {
  readonly at: Vec2;
  readonly use: LandUse;
  readonly intensity: Intensity;
  /** 沿街底商。 */
  readonly shops?: boolean;
}

const z = (x: number, y: number, use: LandUse, intensity: Intensity, shops = false): ZoneSpec => ({ at: { x, y }, use, intensity, ...(shops ? { shops } : {}) });

/** 刷用地的地块（按地块内部一点定位）。 */
const ZONES: readonly ZoneSpec[] = [
  // 立交两侧的大街坊：西侧办公，东侧绿地
  z(225, -185, 'green', 'low'),
  z(-225, 106, 'office', 'low'),
  // 内环里南北两侧：办公、商业
  z(-281, -336, 'office', 'mid'),
  z(282, -336, 'office', 'mid'),
  z(-75, -363, 'commercial', 'low'),
  z(75, -316, 'commercial', 'low'),
  z(-231, 336, 'office', 'low'),
  z(231, 336, 'office', 'low'),
  // 内环外侧东西两条：居住，沿街底商
  z(-537, 0, 'residential', 'low', true),
  z(537, -106, 'residential', 'low', true),
  // 中环与内环之间：商业、办公沿 x = 0 主干路
  z(-133, 584, 'commercial', 'low'),
  z(133, 490, 'commercial', 'low'),
  z(-133, -490, 'office', 'mid'),
  z(133, -510, 'office', 'mid'),
  // 中环外侧斜角：居住低档，沿街带底商
  z(-410, 582, 'residential', 'low', true),
  z(406, 582, 'residential', 'low', true),
  z(-529, 425, 'residential', 'low', true),
  z(532, 421, 'residential', 'low', true),
  z(-532, -421, 'residential', 'low', true),
  z(529, -425, 'residential', 'low', true),
  z(-406, -582, 'residential', 'low', true),
  z(410, -582, 'residential', 'low', true),
  // 外圈大街坊：东西两侧居住，南北两侧绿地
  z(-579, 914, 'green', 'low'),
  z(574, 915, 'green', 'low'),
  z(-794, 597, 'residential', 'low'),
  z(798, 593, 'residential', 'low'),
  z(-798, -593, 'residential', 'low'),
  z(794, -597, 'residential', 'low'),
  z(-665, -915, 'green', 'low'),
  z(579, -914, 'green', 'low'),
  // 北侧中央大街坊：居住
  z(0, 868, 'residential', 'low', true),
  // 立交端的东西街坊：工业（物流）
  z(808, 106, 'industrial', 'low'),
  z(-808, 0, 'industrial', 'low'),
  // 南侧条形街坊：工业
  z(-133, -888, 'industrial', 'mid'),
  z(133, -944, 'industrial', 'mid'),
  z(-74, -659, 'industrial', 'low'),
  z(133, -714, 'industrial', 'mid'),
  z(-309, -686, 'industrial', 'low'),
  z(-183, -714, 'industrial', 'low'),
  z(-400, -918, 'industrial', 'low'),
];

/** 放设施：点要在已刷用地的居住地块里，设施从离点最近的临街边切出。 */
const FACILITY_SITES: readonly { readonly at: Vec2; readonly facility: ParcelFacility }[] = [
  // 西北、东北、西南、东南四个大居住街坊：各一所小学，加初中、医院
  { at: { x: -940, y: 600 }, facility: { kind: 'primary', scale: '36' } },
  { at: { x: -800, y: 330 }, facility: { kind: 'middle', scale: '24' } },
  { at: { x: 940, y: 600 }, facility: { kind: 'primary', scale: '24' } },
  { at: { x: 800, y: 860 }, facility: { kind: 'hospital', scale: 'general' } },
  { at: { x: -940, y: -600 }, facility: { kind: 'primary', scale: '36' } },
  { at: { x: -800, y: -330 }, facility: { kind: 'middle', scale: '36' } },
  { at: { x: 940, y: -600 }, facility: { kind: 'primary', scale: '24' } },
  { at: { x: 800, y: -330 }, facility: { kind: 'hospital', scale: 'community' } },
  // 中环外侧的居住街坊：派出所、政务中心、消防站
  { at: { x: -410, y: 590 }, facility: { kind: 'police', scale: 'standard' } },
  { at: { x: 410, y: 590 }, facility: { kind: 'government', scale: 'street' } },
  { at: { x: 410, y: -590 }, facility: { kind: 'fire', scale: 'level2' } },
];

/** 在 net 上规划用地、放设施。net 的路网搭好以后调用。 */
export function addDemoZoning(net: RoadNetwork): void {
  const parcels = new ParcelCache(net, new BlockCache(net, new GeometryCache(net)));
  const run = (what: string, plan: ParcelPlan): void => {
    if (!plan.ok) throw new Error(`示例城市${what}失败：${plan.errors.join('；')}`);
    parcels.execute(plan.changeset);
  };
  for (const s of ZONES) run(`刷用地 (${s.at.x},${s.at.y})`, planZoneParcels(parcels, [s.at], zoningOf(s.use, s.intensity)));
  for (const s of ZONES) {
    if (!s.shops) continue;
    const marker = parcels.markersIn(parcels.parcelAt(s.at)!)[0]!;
    run(`开底商 (${s.at.x},${s.at.y})`, planSetParcelShops(parcels, marker.id, true));
  }
  for (const f of FACILITY_SITES) run(`放设施 ${f.facility.kind} (${f.at.x},${f.at.y})`, planPlaceFacility(parcels, f.at, f.facility));
  parcels.dispose();
}
