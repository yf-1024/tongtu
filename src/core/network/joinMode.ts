import { sideJoinSwitchOf } from '../geometry/junctionLayout';
import { type ControlEditResult, nodeEdit } from './controlOperations';
import type { RoadNetwork } from './RoadNetwork';
import type { JoinMode, NodeId } from './types';

// 路口接法的切换（docs/modules/side-join.md"界面"）。切换后原来的路口设定都按新接法重算，存着会和新接法对不上。

const fail = (...errors: string[]): ControlEditResult => ({ ok: false, errors, warnings: [] });

/** 切换接法时恢复默认的节点设定。 */
const RESET_FIELDS = ['laneLinks', 'control', 'uturnMode', 'uturnZoneLength', 'crosswalkEdits'] as const;

/** 切换横路丁字接主辅路的路口的接法；按横路等级的默认接法存为没有值，同掉头方式等设定。 */
export function planSetJoinMode(net: RoadNetwork, nodeId: NodeId, mode: JoinMode): ControlEditResult {
  const node = net.getNode(nodeId);
  if (!node) return fail(`节点 ${nodeId} 不存在`);
  const sw = sideJoinSwitchOf(net, nodeId);
  if (!sw) return fail('这个路口不是能做辅路接入口的横路丁字，不能切换接法');
  const byDefault: JoinMode = sw.site.crossClass === 'local' ? 'side' : 'full';
  const reset = RESET_FIELDS.some((k) => node[k] !== undefined);
  const result = nodeEdit(net, nodeId, (after) => {
    if (mode === byDefault) delete after.joinMode;
    else after.joinMode = mode;
    for (const k of RESET_FIELDS) delete after[k];
  });
  if (!result.ok || !reset) return result;
  return { ...result, warnings: ['路口的车道连接、信号与让行、掉头、人行横道设定已恢复默认'] };
}
