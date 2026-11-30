import type { SegmentId } from '../core/network/types';

/** 工具当前是否需要地下视图（自动打开规则，决策记录"隧道建造与地下视图"）。 */
export interface XrayDemand {
  /** 光标周围的圆形透视。 */
  readonly circle: boolean;
  /** 沿这些路段的隧道部分透视。 */
  readonly segments: readonly SegmentId[];
}

/** 要求地下视图的工具实现它；App 每帧向当前工具查询。 */
export interface XrayDemandSource {
  xrayDemand(): XrayDemand | null;
}

export function xrayDemandOf(tool: object | null): XrayDemand | null {
  return tool && 'xrayDemand' in tool ? (tool as XrayDemandSource).xrayDemand() : null;
}
