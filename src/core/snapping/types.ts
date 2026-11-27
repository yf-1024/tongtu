import type { TransitionAlign } from '../geometry/transition';
import type { CubicBezier } from '../math/bezier';
import type { Vec2 } from '../math/types';
import type { SnapTarget } from '../network/operations';
import type { SegmentId } from '../network/types';

// 吸附与对齐的契约（M1.5）：修路工具（界面层）和吸附引擎（core）之间的约定。
// 规则见 docs/modules/snapping.md 和决策记录"吸附与对齐"。修改本文件属于架构变更。

export interface SnapSettings {
  /** 格点吸附（空地上）。 */
  readonly grid: boolean;
  /** 对齐：延长线、垂线、平行线、路口对位、引导线交点。 */
  readonly align: boolean;
  /** 角度锁定（15° 的倍数）和整格长度。 */
  readonly angle: boolean;
}

/** 正在放的是哪个点。 */
export type SnapRole = 'start' | 'control' | 'end';

export interface PlacedPoint {
  readonly position: Vec2;
  readonly elevation: number;
  readonly target: SnapTarget;
  /** 接在路端（断头）上、两条路宽度不同时的对齐方式（M5-T12b）：修路时作为 startAlign / endAlign。没有值是中心对齐。 */
  readonly align?: TransitionAlign;
  /** 起点吸在平行线或偏移线上时的那条线（SnapResult.parallelTo）：终点吸到同一条线上就沿它修。 */
  readonly parallelTo?: ParallelRef;
}

export interface SnapQuery {
  /** 光标射线与绘制高度（离地高度固定）的曲面的交点。 */
  readonly cursor: Vec2;
  /** 光标处的绘制高程（米，绝对高度）。只吸附高差 ≤ 1 m 的对象。 */
  readonly elevation: number;
  /** 对象吸附半径（米），随相机距离变化：光标离已有道路的路面或节点中心不超过它就吸附上去。 */
  readonly radius: number;
  readonly role: SnapRole;
  /** 新路的横断面，用于按红线间距对齐和格点奇偶。 */
  readonly crossSectionId: string;
  /** 已放下的起点；role 为 control / end 时必有。 */
  readonly start: PlacedPoint | null;
  /** 曲线控制点；曲线模式且 role 为 end 时有。 */
  readonly control: Vec2 | null;
  /** 连续绘制时，上一段末端的行进方向（单位向量）。 */
  readonly previousDirection: Vec2 | null;
  readonly settings: SnapSettings;
  /** 按住 Alt：只保留对已有道路的吸附，其余全部关闭。 */
  readonly free: boolean;
  /**
   * 平行修路：整组的总宽（米），格点奇偶和平行线间距按它算，不给则用 crossSectionId 的宽。
   * 单幅快速路可以是半格宽，两条贴合合起来才是整格。
   */
  readonly width?: number;
}

export type SnapKind =
  /** 已有节点。 */
  | 'node'
  /** 已有路段上的点。 */
  | 'segment'
  /** 已有路段中心线正上方或正下方的空地点：高差够净空，不与它相连（双层道路）。 */
  | 'along-segment'
  /** 路口对位：对准已有道路对面的支路，形成十字。 */
  | 'junction-align'
  /** 两条引导线的交点。 */
  | 'guide-intersection'
  /** 单条引导线。 */
  | 'extension'
  | 'perpendicular'
  | 'parallel'
  /** 角度锁定 + 整格长度。 */
  | 'angle'
  /** 格点（偶数格宽的道路）或格子中心（奇数格宽的道路）；半格宽的路见 snap.ts 的 gridPoint。 */
  | 'grid'
  | 'free';

export interface GuideLine {
  readonly kind: 'extension' | 'perpendicular' | 'parallel' | 'angle';
  /** 用于显示的线段，已裁剪到合适的长度。 */
  readonly from: Vec2;
  readonly to: Vec2;
  /** 显示在引导线旁的说明，例如"平行 · 间隔 30 格（240 m）"。 */
  readonly label: string;
  /** 弯曲的引导线（沿弯道的偏移线）按顺序的折线点，from、to 是它的两端；直线引导线没有。 */
  readonly path?: readonly Vec2[];
}

/**
 * 吸附点所在的平行线或偏移线：路段 segmentId 所在道路（offsetLine.ts 的 roadChainPieces，方向同这条路段）
 * 向右偏移 offset 米（左侧为负）的线。
 */
export interface ParallelRef {
  readonly segmentId: SegmentId;
  readonly offset: number;
}

export interface SnapResult {
  readonly position: Vec2;
  /** 吸附到对象时为对象高程；否则保持光标处的离地高度，即 查询高程 − 光标处地面 + 吸附点处地面。 */
  readonly elevation: number;
  readonly kind: SnapKind;
  /** 可直接作为 planAddRoad 的端点。 */
  readonly target: SnapTarget;
  /** 当前生效的引导线（0–2 条）。 */
  readonly guides: readonly GuideLine[];
  /** 给浮动标签的附加说明，例如"对位：与对面支路成十字"、"距相邻路口 240 m"。 */
  readonly notes: readonly string[];
  /** kind 为 'along-segment' 时：正下方（或正上方）那条路段和贝塞尔参数。 */
  readonly along?: AlongPoint;
  /**
   * 吸附到宽度不同的路端（断头）的中心、左侧或右侧红线端点时的对齐方式（docs/modules/snapping.md"扩展点""新增路端的对齐方式"），左右按新路的画线方向。
   * 这时 target 是断头节点，position 是新路这一端的中心线端点（alignedEndPoint），不一定在节点上。
   */
  readonly align?: TransitionAlign;
  /** 吸在直路的平行线或弯路的偏移线上时，这条线（docs/modules/snapping.md"偏移线"）。 */
  readonly parallelTo?: ParallelRef;
}

/** 已有路段中心线上的一点（贝塞尔参数 t），新路在它的正上方或正下方。 */
export interface AlongPoint {
  readonly segmentId: SegmentId;
  readonly t: number;
}

export interface MeasureInput {
  readonly start: PlacedPoint;
  readonly end: PlacedPoint;
  readonly control: Vec2 | null;
  readonly previousDirection: Vec2 | null;
  /** 新路沿已有道路正上方走时的实际曲线（依次相接），给了就不用 control。 */
  readonly path?: readonly CubicBezier[];
}

/** 给浮动标签用的测量值。角度单位为度。 */
export interface RoadMeasure {
  /** 弧长（米）。 */
  readonly length: number;
  /** 起点处的行进方位角：正北为 0，顺时针，[0, 360)。 */
  readonly startBearing: number;
  /** 终点处的行进方位角；直线时与 startBearing 相同。 */
  readonly endBearing: number;
  /** 曲线的最小转弯半径（米）；直线为 null。 */
  readonly minRadius: number | null;
  /**
   * 与起点处路口的交角：新路与已有各臂之间的最小夹角，不折算成锐角。
   * 只有接上后成为路口（≥ 3 条臂）才有值，否则为 null。直路上的丁字、十字路口里它就是锐角交角；
   * 在折角外侧接路时可能大于 90°。理由见决策记录"吸附与对齐"的实现约定。
   */
  readonly startJunctionAngle: number | null;
  /** 与终点处路口的交角，定义同上。 */
  readonly endJunctionAngle: number | null;
  /** 终点处的行进方向相对上一段末端方向的转角（度，左转为正）；没有上一段时为 null。 */
  readonly turnAngle: number | null;
  /** 坡度（%，上坡为正）。 */
  readonly grade: number;
  /**
   * 曲线的转角总量（度，非负）：切向沿曲线转过的角，相当于圆曲线的圆心角；直线为 0。最小半径是曲线上最弯的一处，
   * 两者合起来才看得出这段曲线急不急、长不长（M5-P65）。
   */
  readonly includedAngle: number;
  /**
   * 与已有道路立体交叉时的最小净空（米）：新路中心线与已有路段交叉或重合、按端点和节点高程算出的高差不小于平交上限处，
   * 取这些高差的最小值。没有立体交叉（不碰别的路、只有平交）时为 null。M5-P65 新增。
   */
  readonly clearance: number | null;
  /**
   * 与已有道路立体交叉的每一处（高差不小于平交上限），按在新路上的弧长排列：交点位置、新路和已有路在交点的高程、高差。
   * clearance 是其中高差的最小值。新路高程按两端线性插值，已有路高程含竖曲线。M5-P142 新增。
   */
  readonly crossings: readonly RoadCrossing[];
}

/** 新路与一条已有道路的立体交叉处。 */
export interface RoadCrossing {
  readonly position: Vec2;
  /** 新路在交点的高程（米，绝对高度）。 */
  readonly newElevation: number;
  /** 已有道路在交点的高程（米，绝对高度）。 */
  readonly otherElevation: number;
  /** 高差（米，非负）。 */
  readonly clearance: number;
}
