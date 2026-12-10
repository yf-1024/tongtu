import type { CubicBezier } from '../core/math/bezier';
import type { TangentCandidate } from '../core/math/tangentPath';
import type { Vec2 } from '../core/math/types';
import type { CrossingMode } from '../core/network/crossingRoad';
import type { ParallelGroup } from '../core/network/parallelRoad';
import type { JunctionLanes } from '../core/network/rampTypes';
import type { AlongPoint, PlacedPoint, SnapResult } from '../core/snapping/types';
import type { EditorContext } from './EditorContext';

/** 形状：直线（任意方向，可折角），或曲线（自动子模式线形全自动，见 solveCurve；自由子模式手放控制点，见 solveFree）。 */
export type RoadMode = 'straight' | 'curve';

export interface RoadToolSettings {
  readonly crossSectionId: string;
  /** 平行开关：一笔同时修 2～4 条平行路，笔线是整组中心线。 */
  readonly parallel: boolean;
  /** 相邻平行路红线之间的间距（米），0 为贴合。 */
  readonly parallelGap: number;
  /** 整组从左到右的横断面，null 表示与主笔（crossSectionId）相同；长度就是条数（2～4）。 */
  readonly parallelSections: readonly (string | null)[];
  readonly mode: RoadMode;
  /**
   * 曲线模式的子模式：false 为自动（两端相切自动求），true 为自由（起点、控制点、终点，控制点是两条切线的交点）。
   * 切到直线、换横断面后保留；匝道笔、平行修路不用它（按自动）。
   */
  readonly curveFree: boolean;
  /** 匝道出入口车道数：选 2 车道匝道时 'double' 为两条车道宽的变速车道；1 车道匝道忽略。 */
  readonly junctionLanes: JunctionLanes;
  /** 匝道设计速度（km/h，RAMP_DESIGN_SPEEDS 之一）；null 表示按所选匝道横断面的预设限速。只对匝道类横断面生效。 */
  readonly rampSpeedKmh: number | null;
  /** 当前绘制的离地高度（米）：新放的点高程 = 该处地面 + 它。吸附到已有道路时用道路的高程。 */
  readonly height: number;
  /** 交叉方式：平交（默认）、下穿、上跨。下穿、上跨时这一笔与已有道路的平交点（或净空不足处）自动算纵断面做立体交叉。 */
  readonly crossing: CrossingMode;
  /** 纵断面方式：贴地（默认，两端在地面上时路面沿平顺后的地形起伏）或直线（两端高程连直线，跨谷的桥用它）。 */
  readonly profile: 'terrain' | 'straight';
  /**
   * 过水快捷方式：桥（按最低净空抬高）或隧道（按最低覆土压低），null 为不用。笔线不过水时不生效；
   * 修完一笔或换工具后复位，只是快捷方式，不是默认。
   */
  readonly waterCrossing: 'bridge' | 'tunnel' | null;
  /** 预览的笔线是否过水（由预览算出，面板据此显示桥 / 隧道按钮）。 */
  readonly overWater: boolean;
}

/** 绘制离地高度的上限（米）。 */
export const MAX_DRAW_HEIGHT = 30;

/** 两次点击离得太近时不算放下控制点。 */
export const MIN_PICK_DISTANCE = 1;

export interface PointerState {
  readonly x: number;
  readonly y: number;
  readonly alt: boolean;
  readonly shift: boolean;
}

/** 曲线模式的求解结果：选中的候选（含全部候选里的序号、个数），或求不出的原因。 */
export type CurveSolve = { readonly ok: true; readonly cand: TangentCandidate; readonly index: number; readonly count: number } | { readonly ok: false; readonly error: string };

/** 键入框：R 半径（米）或 G 坡度（%）共用。preset 是按 R 切到的规范档位名。 */
export interface EntryState {
  readonly kind: 'grade' | 'radius';
  readonly text: string;
  readonly preset?: string;
}

/** 曲线模式终点按住拖动：终点固定在按下处，拖出的方向作为到达方向。 */
export interface DragEnd {
  readonly hover: SnapResult;
  dir: Vec2 | null;
}

/** 修路笔当前状态的只读视图，供抽出去的规划、求解、标签函数读取（由 RoadTool 提供，每次读到的都是最新值）。 */
export interface PenState {
  readonly editor: EditorContext;
  readonly settings: RoadToolSettings;
  readonly start: PlacedPoint | null;
  readonly actualStart: PlacedPoint | null;
  readonly startAlong: AlongPoint | null;
  readonly startGroup: ParallelGroup | null;
  readonly hover: SnapResult | null;
  readonly curve: CurveSolve | null;
  readonly alongPath: CubicBezier[] | null;
  readonly control: Vec2 | null;
  readonly controlElevation: number;
  readonly dragEnd: DragEnd | null;
  readonly prevDir: Vec2 | null;
  readonly candidateIndex: number;
  readonly lockedRadius: number | null;
  readonly gradePercent: number | null;
  readonly entry: EntryState | null;
  readonly freeFallback: boolean;
  readonly alongSkipped: boolean;
}
