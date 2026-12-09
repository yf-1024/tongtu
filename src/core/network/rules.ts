// 路网规则常数（docs/modules/network.md、M1.md A6）。

/** 路段最小长度（米）。 */
export const MIN_SEGMENT_LENGTH = 8;
/** 交点 / 端点离已有节点不超过此距离时直接复用该节点。 */
export const NODE_REUSE_DISTANCE = 3;
/** 交点处高差小于此值视为平面交叉，生成路口。 */
export const AT_GRADE_MAX_DZ = 1;
/** 立体交叉的最小净空（高差）。 */
export const MIN_CLEARANCE = 5;
/**
 * 立体交叉的规范净空（高差）：规范净高 4.5 m 加桥面厚 1 m。
 * 不小于 MIN_CLEARANCE（大货车 4.0 m 加桥面厚 1 m，车辆刚能通过）、小于它时建议，小于 MIN_CLEARANCE 时拒绝。
 */
export const STANDARD_CLEARANCE = 5.5;
/** 坡度超过此值给警告。 */
export const GRADE_WARN = 0.06;
/** 坡度超过此值报错。 */
export const GRADE_MAX = 0.12;
/** 同一节点上两条路段的最小夹角。 */
export const MIN_ANGLE = (15 * Math.PI) / 180;
/** 弯道最小半径 = 半路宽 + 此值（否则内侧路面会翻折）。 */
export const MIN_RADIUS_MARGIN = 2;
/**
 * 节点离地高度的下限：负值是隧道（决策记录"下穿隧道"）。下穿通道一般 6～10 m 深，20 m 够两层下穿；与修路工具的上限 30 m 一样是游戏取值。
 */
export const MIN_HEIGHT_ABOVE_GROUND = -20;
/** 节点低于下限时的提示；what 是"起点"、"道路"之类的主语。 */
export function tooDeepMessage(what: string): string {
  return `${what}太深（离地不能低于 ${MIN_HEIGHT_ABOVE_GROUND} m）`;
}
/**
 * 离地高度下限检查的浮点余量（米）：贴着起伏地面修的路，在路段中间切出的节点高程是沿路段插值算出来的，
 * 与同一点的地面高度可能差 1e-12 m 量级。
 */
export const GROUND_TOLERANCE = 1e-6;
/** 路段单独设定的限速范围（km/h）。 */
export const SPEED_LIMIT_MIN_KMH = 10;
export const SPEED_LIMIT_MAX_KMH = 120;
/** 进口道实线长度的上限（米）；下限是 0。 */
export const APPROACH_SOLID_MAX = 100;
/**
 * 两条路红线贴合（双幅快速路两幅贴合、平行路间距 0）时允许的路面重叠（米）：重叠检查的路面带各外扩了余量，
 * 贴合的两条路重叠深度正好是两倍余量，再留这么多给偏移曲线的误差（≤ 0.02 m）和采样折线的弦高。
 */
export const GUARDRAIL_TOUCH_TOLERANCE = 0.05;
/** 外侧不是护栏的两条路按红线贴合豁免重叠时，两小段方向的最大夹角（弧度）：斜着碰到的不算贴合。 */
export const PARALLEL_TOUCH_ANGLE = (10 * Math.PI) / 180;
/** 高速公路禁止平交的提示（JTG B01-2014 第 3.1.1 条：高速公路全部控制出入）。 */
export const EXPRESSWAY_AT_GRADE_MESSAGE = '高速公路不能与其他道路平面相交，请修高架或下穿；接入用匝道工具';
/** 快速路平交的建议（CJJ 37-2012 第 3.1.1 条要求快速路控制出入，平交是局部降级，不拒绝）。 */
export const EXPRESSWAY_AT_GRADE_ADVICE = '快速路在这里平交，主路车要停车等灯，通行能力明显下降；做下穿或上跨可避免';

const oneDecimal = (x: number): string => x.toFixed(1);
/**
 * 低于 limit 的数值的显示：保留一位小数，但四舍五入后不小于 limit 时改保留两位（向下取），
 * 免得写出"4.5 m，低于 4.5 m"。
 */
export function belowLimitText(x: number, limit: number): string {
  const one = x.toFixed(1);
  return x < limit && Number(one) >= limit ? (Math.floor(x * 100 + 1e-9) / 100).toFixed(2) : one;
}
/** 差值向上取到 0.1，避免显示"还差 0.0 m"。 */
const shortText = (x: number): string => (Math.ceil(x * 10 - 1e-9) / 10).toFixed(1);
/** 立体交叉净空不够车辆通过时的拒绝文字：写差值和往哪挪。dz 是两条路路面的高差。 */
export function clearanceShortText(dz: number): string {
  const lack = MIN_CLEARANCE - dz;
  return `路面高差 ${belowLimitText(dz, MIN_CLEARANCE)} m，大货车（高 4 m）加桥面厚 1 m 至少要 ${MIN_CLEARANCE} m，还差 ${shortText(lack)} m：上面的路抬高或下面的路降低，合计 ${shortText(lack)} m`;
}
/** 立体交叉净空够车辆通过、但低于规范时的建议文字：写净高和差值。 */
export function clearanceBelowStandardText(dz: number): string {
  return `立体交叉净高约 ${belowLimitText(dz - 1, STANDARD_CLEARANCE - 1)} m，低于规范的 ${oneDecimal(STANDARD_CLEARANCE - 1)} m（差 ${shortText(STANDARD_CLEARANCE - dz)} m），大货车刚能通过`;
}
