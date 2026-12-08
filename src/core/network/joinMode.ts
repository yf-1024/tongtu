import { sideJoinChoice } from '../geometry/junctionLayout';
import { sideJoinAt } from '../geometry/sideJoin';
import { type ControlEditResult, nodeEdit } from './controlOperations';
import type { RoadNetwork } from './RoadNetwork';
import type { JoinMode, NodeId } from './types';

// 路口接法的切换（docs/modules/side-join.md"界面"）：辅路接入口和完整路口之间改，车道连接、控制方式、
// 掉头设置、路口人行横道设定按新的接法恢复默认。

const fail = (...errors: string[]): ControlEditResult => ({ ok: false, errors, warnings: [] });

/**
 * 切换横路丁字接主辅路口路的接法。只对能做接入口的路口有效（sideJoinChoice 非 null）；
 * 与按横路等级的默认相同时清掉 joinMode。原来有路口设定时提示已恢复默认。
 */
export function planSetJoinMode(net: RoadNetwork, nodeId: NodeId, mode: JoinMode): ControlEditResult {
  const node = net.getNode(nodeId);
  if (!node) return fail(`节点 ${nodeId} 不存在`);
  if (sideJoinChoice(net, nodeId) === null) return fail('这个路口不是能做辅路接入口的横路丁字，不能切换接法');
  const site = sideJoinAt(net, nodeId)!;
  const byDefault: JoinMode = site.crossClass === 'local' ? 'side' : 'full';
  const reset = !!(node.laneLinks || node.control || node.uturnMode !== undefined || node.uturnZoneLength !== undefined || node.crosswalkEdits);
  const result = nodeEdit(net, nodeId, (after) => {
    if (mode === byDefault) delete after.joinMode;
    else after.joinMode = mode;
    delete after.laneLinks;
    delete after.control;
    delete after.uturnMode;
    delete after.uturnZoneLength;
    delete after.crosswalkEdits;
  });
  if (!result.ok || !reset) return result;
  return { ...result, warnings: ['路口的车道连接、信号与让行、掉头设置已恢复默认'] };
}
