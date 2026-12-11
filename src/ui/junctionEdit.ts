import type { TrafficEditInfo } from '../tools/trafficEditTypes';

/** 选中了路口（车道连接、路口标记或信号编辑），右侧显示路口面板。 */
export function hasJunctionEdit(info: TrafficEditInfo): boolean {
  return info.signal !== null || info.junction !== null || info.marks !== null;
}
