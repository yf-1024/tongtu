// 降级说明：规则允许照建简化版时（进出口放不下变速车道或新增车道、主路下穿某侧不设进口道展宽），规划结果带的结构化原因。
// 预览标签、建成后圆盘中心都显示 text；code、part、gap 供测试和界面按类型处理。

export type DegradeCode =
  /** 分隔带宽度不够放车道，gap 是还差的宽度。 */
  | 'median-narrow'
  /** 这一侧没有可占用的绿化分隔带。 */
  | 'no-median'
  /** 贴紧分隔带的车道与开口的行驶方向不一致。 */
  | 'direction-mismatch'
  /** 路段不够长，gap 是还差的长度。 */
  | 'segment-short'
  /** 进口道展宽放不下（主路下穿）。 */
  | 'approach-widening';

/** 缺的是哪一部分：main 主路变速车道，side 辅路新增车道，approach 路口前的进口道展宽。 */
export type DegradePart = 'main' | 'side' | 'approach';

/** 缺的车道在路段上的位置（预览画虚线轮廓用）：弧长偏移相对进出口节点，沿路段 start → end 方向，s0 < s1；center 是横向位置（向右为正）。 */
export interface DegradeFootprint {
  readonly s0: number;
  readonly s1: number;
  readonly center: number;
  readonly width: number;
}

export interface Degrade {
  readonly code: DegradeCode;
  readonly part: DegradePart;
  /** 面向玩家的说明：缺什么、原因、差多少。 */
  readonly text: string;
  /** 差多少（米）；原因没有数值时没有。 */
  readonly gap?: number;
  readonly footprint?: DegradeFootprint;
}

/** 每种降级对应的改法（一句话）。 */
export const DEGRADE_FIX: Readonly<Record<DegradeCode, string>> = {
  'median-narrow': '把分隔带加宽到够放车道',
  'no-median': '换到有绿化分隔带的一侧放',
  'direction-mismatch': '换到车道方向一致的一侧放',
  'segment-short': '挪到离路口、路段端点更远处，或延长这段路',
  'approach-widening': '延长这条辅路，或加长主路下穿段',
};
