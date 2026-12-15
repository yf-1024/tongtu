import type { Vec2 } from '../math/types';
import { type Changeset } from '../commands/Changeset';
import { type RampRadiusSpan, type RampStroke } from './rampPath';
import type { SnapTarget } from './operations';
import type { NodeId, SegmentId } from './types';
import type { RampCode } from './alignment';
import type { WaterChoice, WaterMode } from './waterCrossing';

// 匝道规划的请求、结果类型和共用常数（docs/modules/ramp-data.md"匝道操作"）。

/** 双车道匝道近主线一端换成的单车道匝道横断面（第一版只接单车道变速车道）。 */
export const SINGLE_LANE_RAMP = 'ramp-1-8m';

/** 出入口（主线上的变速车道）的车道数：单车道、双车道。 */
export type JunctionLanes = 'single' | 'double';

/** 入口：双车道匝道收成单车道，在鼻端前至少这么远完成（JTG/T D21 第 10.2.7 条）。 */
export const ENTRY_TRANSITION_BEFORE_NOSE = 60;

/**
 * 出口：单车道过渡为双车道，起点距鼻端至少 40 m、过渡段至少 70 m（JTG/T D21 第 10.2.7 条）。
 * 过渡节点放在距鼻端 40 m 处，70 m 的加宽渐变段（geometry/transition.ts 的 RAMP_WIDENING_TAPER）从节点起向匝道远端走。
 */
export const EXIT_TRANSITION_AFTER_NOSE = 40;

/** 弧长比较的余量（米）。 */
export const U_EPS = 1e-6;

export type RampKind = 'exit' | 'entry';

/** 变速车道形式：直接式（整条是渐变段）、平行式（满宽段加渐变段）。 */
export type LaneForm = 'direct' | 'parallel';

/**
 * 变速车道的玩家设定，每项缺省时自动取默认值：形式（出口单车道直接式，其余平行式）、长度（按主线限速和纵坡查表）、
 * 贯通（入口到下游出口默认贯通；false 断开，true 在两点距离超过自动贯通距离时仍贯通）、
 * 车道数增减（false 取消，变回普通变速车道）。放不下拒绝，短于规范长度给建议，不自动缩短。
 */
export interface RampLaneSetting {
  readonly form?: LaneForm;
  /** 变速车道全长（米，沿主线从分合流点量到渐变端）。 */
  readonly length?: number;
  readonly through?: boolean;
  readonly laneChange?: boolean;
}

export interface RampRequest {
  /** 出口（分流）或入口（合流）。 */
  readonly kind: RampKind;
  /** 主线路段（单幅快速路）和分合流点在它上面离起点的弧长。 */
  readonly segmentId: SegmentId;
  readonly s: number;
  /** 匝道远端（出口是终点、入口是起点）：已有节点、已有路段上的点或空地。 */
  readonly far: SnapTarget;
  /** 远端是空地时的高程。 */
  readonly farElevation: number;
  /**
   * 形状控制点（二次曲线控制点的含义）。匝道在主线一端必须与主线相切，控制点投影到过分合流点、沿主线切向的直线上使用；
   * 不给时取远端在这条直线上投影距离的一半。
   */
  readonly control?: Vec2 | null;
  /**
   * 匝道的笔（M5-P66，按绘制顺序，从分合流点往远端）：除最后一笔外都带终点（中间点），最后一笔的终点是 far。
   * 给了时不看 control；不给时等于一笔曲线、控制点取 control。
   */
  readonly strokes?: readonly RampStroke[];
  /** 匝道横断面：单向路（ramp-1-8m、ramp-2-12m）。多车道且出入口为单车道时，近主线一段自动换成单车道（SINGLE_LANE_RAMP）。 */
  readonly crossSectionId: string;
  /** 出入口车道数：'double' 且匝道有 2 条机动车道时，变速车道也是两条车道宽、近主线一端不换单车道；缺省 'single'。 */
  readonly junctionLanes?: JunctionLanes;
  /**
   * 匝道设计速度（km/h，M5-P144，档位 RAMP_DESIGN_SPEEDS）：最小半径、最大纵坡按它对照，匝道每一段的限速写成它。
   * 不给或等于 crossSectionId 的预设限速时与以前相同：各段不写限速，按各自横断面的预设。
   */
  readonly designSpeedKmh?: number;
  /** 变速车道的玩家设定；缺省的项按规范自动取值（RampLaneSetting）。 */
  readonly lane?: RampLaneSetting;
  /** 接在主线行车方向的哪一侧；缺省右侧。左侧出入口（M5-P134）给警告、不拒绝。 */
  readonly side?: RampSide;
  /**
   * 判定匝道用哪本规范（rampCode.ts）时，主线和远端之外另外算上的路段。连接匝道先修的出口一半远端是空地，
   * 要把合流处的主线算进来，两半才用同一本。
   */
  readonly codeRoads?: readonly SegmentId[];
  /**
   * 过水快捷方式：笔线过水时按最低净空（桥）或最低覆土（隧道）定纵断面，坡度取匝道最大纵坡；
   * water 是旧整笔方式，不给 waterDefault / waterChoices 时每个水段都按它；不过水时不起作用。
   */
  readonly water?: WaterMode;
  /** 逐水段：给了就处理笔线上全部水段，没被 waterChoices 列出的按它（默认桥）。 */
  readonly waterDefault?: WaterMode;
  /** 逐水段选择：按沿笔线从起点数的水段序号覆盖默认过水方式。 */
  readonly waterChoices?: readonly WaterChoice[];
}

/** 出入口在主线行车方向的哪一侧。 */
export type RampSide = 'left' | 'right';

/** 左侧出入口的警告（JTG/T D21 第 5.6.2 条：次交通流宜统一于主交通流右侧分流；第 6.3.1 条：左转弯匝道不宜采用左出、左进）。 */
export const LEFT_RAMP_WARNING = '左侧出入口，车辆从最左侧车道进出';

/**
 * 匝道的线形数据（沿行车方向，M5-P65）：浮动标签上的匝道长度、转角、最小半径、纵坡和出入口车道数都取这里，
 * 与规范的对照用同一份数据（alignment.ts），工具不再自己算几何。匝道分成几段（多笔、圆弧、双车道匝道近主线一端换单车道）时
 * 按整条匝道算。
 */
export interface RampShape {
  /** 匝道全长（米，采样弧长，从分合流点算到远端）。 */
  readonly length: number;
  /** 总转角（度，非负）：行车方向沿匝道转过的角，相当于圆曲线的圆心角。 */
  readonly turnDeg: number;
  /** 最小半径（米）：曲线上最弯的一处；直线为 null。 */
  readonly minRadius: number | null;
  /** 各路段的纵坡（%，沿行车方向，上坡为正），按行车顺序，每个路段单独算。 */
  readonly grades: readonly number[];
  /** 纵坡（%，上坡为正）：各路段里相对规范限值最陡的一段（标签对照用）。 */
  readonly grade: number;
  /** 规范对照用的匝道设计速度（km/h）：请求的 designSpeedKmh，没有时是玩家选的横断面的预设限速。 */
  readonly speedKmh: number;
  /** 规范对照用哪本（rampCode.ts）：城市道路立交 CJJ 152，公路与公路立交 JTG/T D21。 */
  readonly code: RampCode;
  /** 实际采用的出入口车道数：2 车道匝道选双车道变速车道时才是 'double'。 */
  readonly junctionLanes: JunctionLanes;
  /** 半径低于规范一般值、极限值的区段（沿行车方向），匝道工具在预览上标出（M5-P67）。 */
  readonly radiusSpans: readonly RampRadiusSpan[];
}

/** 主线车道数增减（摘要 3.2 节）：add 是入口的附加车道延伸成新增车道，drop 是收掉的车道延续成出口的减速车道。 */
export type LaneChange = 'add' | 'drop';

export type RampPlanResult =
  | {
      readonly ok: true;
      readonly changeset: Changeset;
      readonly warnings: string[];
      /** 分合流节点。 */
      readonly nodeId: NodeId;
      /** 匝道路段，按行车方向排列（每一笔、圆弧的每一段各一条；双车道匝道近主线一端换单车道时另有车道数过渡节点）。 */
      readonly rampSegmentIds: SegmentId[];
      /** 匝道远端节点。 */
      readonly farNodeId: NodeId;
      /** 带这条变速车道（或贯通后的辅助车道）的主线路段，按行车方向排列。 */
      readonly auxSegmentIds: SegmentId[];
      /** 是否与已有的变速车道贯通成了辅助车道。 */
      readonly through: boolean;
      /** 主线车道数增减：附加车道延伸成变宽点新增的车道（add），或变宽点收掉的车道延续成减速车道（drop）；没有为 null。 */
      readonly laneChange: LaneChange | null;
      /** 实际采用的变速车道长度：出口是渐变段 L2，入口是全长 L（含纵坡修正）。 */
      readonly length: number;
      /** 匝道本身的线形数据（不是变速车道的）。 */
      readonly shape: RampShape;
      readonly laneLinksReset: NodeId[];
      readonly controlReset: NodeId[];
    }
  | { readonly ok: false; readonly errors: string[]; readonly warnings: string[] };

export const fmt = (x: number, digits = 1) => x.toFixed(digits);
