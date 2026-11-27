import { MAP_SIDES, MAP_SIDE_TEXT, type MapSide, mapSideAt } from '../core/mapBounds';
import type { RoadClass } from '../core/network/types';
import type { NetworkView } from '../core/network/view';
import type { BorderTraffic } from '../sim/engine/Simulation';
import { ROAD_CLASS_RANK } from '../sim/graph/types';
import type { BorderTrafficRow } from '../ui/store';
import { ROAD_CLASS_NAMES } from '../ui/roadClassNames';

/** 同一条边上相距不超过这么远的对外出入口合成一行：双幅路的两幅各有一个断头，玩家看来是同一个出入口。 */
export const BORDER_GROUP_DISTANCE = 60;

interface Item {
  readonly side: MapSide;
  /** 沿边界的坐标：南北边取 x，东西边取 y。 */
  readonly along: number;
  readonly roadClass: RoadClass;
  readonly departed: number;
  readonly arrived: number;
}

/**
 * 交通面板"对外出入口"一栏的行：按边（北、东、南、西）和沿边坐标排序，相邻的合成一行，名称取"往北 · 道路等级"，重名的加序号。
 * 模拟的快照可能比路网旧一步，已不在路网里的节点跳过。
 */
export function borderTrafficRows(entries: readonly BorderTraffic[], view: NetworkView): BorderTrafficRow[] {
  const items: Item[] = [];
  for (const e of entries) {
    const node = view.getNode(e.node);
    const seg = node && view.getSegment(node.segments[0]!);
    const side = node && mapSideAt(node.position);
    if (!node || !seg || !side) continue;
    const roadClass = view.getCrossSection(seg.crossSectionId)!.roadClass;
    const along = side === 'north' || side === 'south' ? node.position.x : node.position.y;
    items.push({ side, along, roadClass, departed: e.departed, arrived: e.arrived });
  }
  items.sort((a, b) => MAP_SIDES.indexOf(a.side) - MAP_SIDES.indexOf(b.side) || a.along - b.along);
  const groups: Item[][] = [];
  for (const it of items) {
    const last = groups[groups.length - 1];
    const prev = last?.[last.length - 1];
    if (prev && prev.side === it.side && it.along - prev.along <= BORDER_GROUP_DISTANCE) last!.push(it);
    else groups.push([it]);
  }
  const used = new Map<string, number>();
  return groups.map((g) => {
    const top = g.reduce((a, b) => (ROAD_CLASS_RANK[b.roadClass] > ROAD_CLASS_RANK[a.roadClass] ? b : a)).roadClass;
    const base = `${MAP_SIDE_TEXT[g[0]!.side]} · ${ROAD_CLASS_NAMES[top]}`;
    const n = (used.get(base) ?? 0) + 1;
    used.set(base, n);
    return {
      label: n === 1 ? base : `${base} ${n}`,
      departed: g.reduce((s, x) => s + x.departed, 0),
      arrived: g.reduce((s, x) => s + x.arrived, 0),
    };
  });
}
