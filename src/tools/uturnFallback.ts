import { approachShortName } from '../core/geometry/directions';
import type { JunctionGeometry } from '../core/geometry/types';
import type { UturnChoice } from '../core/network/junctionDetail';
import type { SegmentId } from '../core/network/types';
import { disambiguate } from './signalEditInfo';

// 掉头方式设成路段掉头段、但这条臂的路段放不下掉头段（docs/design/lanes.md"掉头有三种"）：掉头退回路口里，
// 路口标记页里要看得出来是哪几个进口（docs/modules/junction-detail.md"界面"）。

/** 掉头退回路口里的一条臂。 */
export interface UturnFallbackArm {
  readonly segmentId: SegmentId;
  /** 界面用的进口道名字，如"东进口"。 */
  readonly name: string;
}

/**
 * 掉头方式是路段掉头段时退回路口里掉头的臂：这条臂有掉头连接、但连接不在掉头段里（路段太短放不下，`uturnZone` 为假）。
 * 路口内掉头方式下所有掉头连接都不在掉头段里，不是退回，返回空。
 */
export function uturnFallbackArms(j: JunctionGeometry, choice: UturnChoice): UturnFallbackArm[] {
  if (choice !== 'zone') return [];
  const names = disambiguate(j.arms.map((a) => approachShortName(a.angle)));
  return j.arms.flatMap((arm, i) =>
    j.connections.some((c) => c.turn === 'uturn' && !c.uturnZone && c.from.segment === arm.segmentId)
      ? [{ segmentId: arm.segmentId, name: names[i]! }]
      : [],
  );
}

