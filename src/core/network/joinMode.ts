import { emptyChangeset } from '../commands/Changeset';
import { sideJoinSwitchOf } from '../geometry/junctionLayout';
import { resetJunctionSettings } from './controlLinkage';
import { type ControlEditResult, nodeEdit } from './controlOperations';
import { checkPlannedChange, toPlanBase } from './planBase';
import type { RoadNetwork } from './RoadNetwork';
import type { JoinMode, NodeId } from './types';

// 路口接法的切换（docs/modules/side-join.md"界面"）。切换后原来的路口设定都按新接法重算，存着会和新接法对不上。

const fail = (...errors: string[]): ControlEditResult => ({ ok: false, errors, warnings: [] });

/** 切换横路丁字接主辅路的路口的接法；按横路等级的默认接法存为没有值，同掉头方式等设定。 */
export function planSetJoinMode(net: RoadNetwork, nodeId: NodeId, mode: JoinMode): ControlEditResult {
  const node = net.getNode(nodeId);
  if (!node) return fail(`节点 ${nodeId} 不存在`);
  const sw = sideJoinSwitchOf(net, nodeId);
  if (!sw) return fail('这个路口不是能做辅路接入口的横路丁字，不能切换接法');
  // 圆盘在撤销后不刷新，可能点到和当前生效接法相同的一项：什么也不做，别把撤销回来的设定又清掉
  if (sw.chosen === mode) return { ok: true, changeset: emptyChangeset(), warnings: [] };
  const byDefault: JoinMode = sw.site.crossClass === 'local' ? 'side' : 'full';
  let reset = false;
  const result = nodeEdit(net, nodeId, (after) => {
    if (mode === byDefault) delete after.joinMode;
    else after.joinMode = mode;
    reset = resetJunctionSettings(after);
  });
  if (!result.ok) return result;
  // 完整路口的路口多边形比接入口开口大：对目标接法算一次布局，放不下或和旁边的东西重叠时拒绝
  const errors: string[] = [];
  checkPlannedChange(toPlanBase(net), result.changeset, [], errors, []);
  if (errors.length) return { ok: false, errors, warnings: [] };
  if (!reset) return result;
  return { ...result, warnings: ['路口的车道连接、信号与让行、掉头、人行横道设定已恢复默认'] };
}
