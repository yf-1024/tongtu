import type { SegmentGeometry } from '../../core/geometry/types';
import type { RampSign } from '../../core/geometry/rampSigns';
import { roadsidePoint } from './laneReductionSigns';
import type { Vec3 } from '../../core/math/types';

// 出口预告、注意合流标志立在路边的位置（core 的 rampSigns 给路段和弧长，这里按路段几何求立柱底部）：
// 与"注意车道数变少"标志同一规则，车辆前进方向的右侧，有人行道时站在人行道上，没有时站在路面（快速路在护栏）外；
// 左侧出入口立在前进方向的左侧（中央分隔带一侧），按反方向行驶求路边点即得左侧。

export interface RampSignPlacement {
  readonly base: Vec3;
  readonly sign: RampSign;
}

export function rampSignPlacement(sign: RampSign, seg: SegmentGeometry | undefined): RampSignPlacement | null {
  if (!seg) return null;
  // 桥墩区间内是高架桥面：立柱立在桥面上，不悬在桥外
  const onDeck = seg.pierSpan !== null && sign.station >= seg.pierSpan.from && sign.station <= seg.pierSpan.to;
  const side = sign.left ? (sign.direction === 'forward' ? 'backward' : 'forward') : sign.direction;
  const base = roadsidePoint(seg, sign.station, side, onDeck);
  return base ? { base, sign } : null;
}
