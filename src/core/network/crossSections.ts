import { CELL_SIZE } from '../units';
import type { CrossSection, CrossSectionElement, LaneDirection, LaneUse, RoadClass } from './types';

// 内置横断面预设（docs/modules/cross-sections.md）。元素从左到右（面向 start → end）。
// 总宽度（红线宽度）是 CELL_SIZE 的整数倍：车道宽度固定，靠人行道、绿化带、路肩凑整。单幅快速路、匝道可以是半格宽
// （见 isValidWidth），双幅修路时两幅合起来仍是整格。
// name 只写变体名，界面用"分类名 · 变体名"组合显示。id 与变体名的命名规则见 docs/modules/cross-sections.md"命名规则"。

const sidewalk = (width: number): CrossSectionElement => ({ kind: 'sidewalk', width });
const lane = (direction: LaneDirection, width: number, use: LaneUse = 'car'): CrossSectionElement => ({
  kind: 'lane',
  direction,
  use,
  width,
});
const bike = (direction: LaneDirection, width: number): CrossSectionElement => lane(direction, width, 'bike');
const green = (width: number): CrossSectionElement => ({ kind: 'median', style: 'green', width });
const barrier = (width: number): CrossSectionElement => ({ kind: 'median', style: 'barrier', width });
/** 路肩、路缘带：与车道齐平的铺装，和车道之间画车行道边缘线。 */
const paint = (width: number): CrossSectionElement => ({ kind: 'median', style: 'paint', width });

function repeat<T>(n: number, x: T): T[] {
  return Array.from({ length: n }, () => x);
}

// 机动车道旁是凸起的分隔物（绿化带、护栏）时两侧各有一条路缘带（CJJ 37 表 5.3.5：设计速度 < 60 宽 0.25 m，≥ 60 宽 0.5 m），
// 宽度从绿化带里扣。取值依据见决策记录"默认道路清单"
export const BUILTIN_CROSS_SECTIONS: readonly CrossSection[] = [
  // 老城区窄巷：机动车和非机动车共用一条车道（GB/T 51328 第 10.3.3 条第 4 款），人行道取表 5.3.4 的最小值 2 m
  {
    id: 'local-oneway-1',
    roadClass: 'local',
    name: '单行 1 车道 · 机非混行',
    speedLimitKmh: 20,
    elements: [sidewalk(2), lane('forward', 4), sidewalk(2)],
  },
  {
    id: 'local-2',
    roadClass: 'local',
    name: '2 车道',
    speedLimitKmh: 30,
    // 非机动车道 2.5 m（CJJ 37 第 5.3.3 条：与机动车道合并设置时不应小于 2.5 m），人行道取表 5.3.4 的最小值 2 m
    elements: [sidewalk(2), bike('backward', 2.5), lane('backward', 3.5), lane('forward', 3.5), bike('forward', 2.5), sidewalk(2)],
  },
  {
    id: 'local-oneway-2',
    roadClass: 'local',
    name: '单行 2 车道',
    speedLimitKmh: 40,
    elements: [sidewalk(3), ...repeat(2, lane('forward', 3.5)), bike('forward', 3), sidewalk(3)],
  },
  // 生活性次干路，24 m 单幅路：人行道 2.5 m，低于表 5.3.4 一般值 3 m、高于最小值 2 m。测试夹具、压力场景也用它
  {
    id: 'collector-4',
    roadClass: 'collector',
    name: '4 车道',
    speedLimitKmh: 40,
    elements: [
      sidewalk(2.5),
      bike('backward', 2.5),
      ...repeat(2, lane('backward', 3.5)),
      ...repeat(2, lane('forward', 3.5)),
      bike('forward', 2.5),
      sidewalk(2.5),
    ],
  },
  // 用分隔带隔开的非机动车道取 3.5 m（CJJ 37 第 5.3.3 条第 3 款），机非分隔带 2 m
  {
    id: 'collector-3board-4',
    roadClass: 'collector',
    name: '4 车道 · 机非分隔',
    speedLimitKmh: 50,
    elements: [
      sidewalk(3.5),
      bike('backward', 3.5),
      paint(0.25),
      green(1.5),
      paint(0.25),
      ...repeat(2, lane('backward', 3.5)),
      ...repeat(2, lane('forward', 3.5)),
      paint(0.25),
      green(1.5),
      paint(0.25),
      bike('forward', 3.5),
      sidewalk(3.5),
    ],
  },
  // 中间带 1 m：护栏 0.5 m 加两侧路缘带。只设护栏不设设施带，比表 5.3.5 的 1.5 m 窄（注 3 允许按设施实际宽度定）
  {
    id: 'arterial-3board-6-barrier',
    roadClass: 'arterial',
    name: '6 车道 · 中央护栏 + 机非分隔',
    speedLimitKmh: 50,
    elements: [
      sidewalk(3.5),
      bike('backward', 3.5),
      paint(0.25),
      green(1.5),
      paint(0.25),
      ...repeat(3, lane('backward', 3.5)),
      paint(0.25),
      barrier(0.5),
      paint(0.25),
      ...repeat(3, lane('forward', 3.5)),
      paint(0.25),
      green(1.5),
      paint(0.25),
      bike('forward', 3.5),
      sidewalk(3.5),
    ],
  },
  {
    id: 'arterial-4board-6',
    roadClass: 'arterial',
    name: '6 车道 · 中央分隔 + 机非分隔',
    speedLimitKmh: 60,
    elements: [
      sidewalk(5),
      bike('backward', 3.5),
      paint(0.5),
      green(1.5),
      paint(0.5),
      ...repeat(3, lane('backward', 3.5)),
      paint(0.5),
      green(4),
      paint(0.5),
      ...repeat(3, lane('forward', 3.5)),
      paint(0.5),
      green(1.5),
      paint(0.5),
      bike('forward', 3.5),
      sidewalk(5),
    ],
  },
  {
    id: 'arterial-4board-8',
    roadClass: 'arterial',
    name: '8 车道 · 中央分隔 + 机非分隔',
    speedLimitKmh: 60,
    elements: [
      sidewalk(5),
      bike('backward', 3.5),
      paint(0.5),
      green(1.5),
      paint(0.5),
      ...repeat(4, lane('backward', 3.5)),
      paint(0.5),
      green(5),
      paint(0.5),
      ...repeat(4, lane('forward', 3.5)),
      paint(0.5),
      green(1.5),
      paint(0.5),
      bike('forward', 3.5),
      sidewalk(5),
    ],
  },
  // 单幅快速路：双幅快速路的一个行车方向，全部车道同向。左侧护栏贴着另一幅的护栏（两幅贴合），右侧路肩 3 m 各预设相同
  // （匝道偏移、三角区鼻端位置只取决于右侧元素）。总宽可以是半格，双幅合起来是整格；左侧路缘带按 CJJ 37 表 5.3.5
  // 取 0.5 m，凑宽度的余量放在左侧（决策记录"双幅快速路与匝道"）。
  {
    id: 'expressway-1way-2-12m',
    roadClass: 'expressway',
    name: '单幅 2 车道',
    speedLimitKmh: 80,
    elements: [barrier(0.5), paint(0.5), ...repeat(2, lane('forward', 3.75)), paint(3), barrier(0.5)],
  },
  {
    id: 'expressway-1way-3',
    roadClass: 'expressway',
    name: '单幅 3 车道',
    speedLimitKmh: 80,
    elements: [barrier(0.5), paint(0.75), ...repeat(3, lane('forward', 3.75)), paint(3), barrier(0.5)],
  },
  {
    id: 'expressway-1way-4-20m',
    roadClass: 'expressway',
    name: '单幅 4 车道',
    speedLimitKmh: 80,
    elements: [barrier(0.5), paint(1), ...repeat(4, lane('forward', 3.75)), paint(3), barrier(0.5)],
  },
  // 高速公路单向幅（JTG B01-2014 表 4.0.4、表 4.0.5-1，第 4.0.5 条）：左侧路缘带 0.75 m；右侧硬路肩含 0.5 m 右侧路缘带，
  // 取一般值 3.0 m 与"以小客车为主"的 2.5 m 之间，使每幅正好是半格的整数倍；土路肩 0.75 m 含护栏。
  // 硬路肩不通车，边缘线紧贴车道（JTG D82-2009 第 8.5.3 条）。取值见决策记录"高速公路与对外交通"
  {
    id: 'highway-1way-2',
    roadClass: 'highway',
    name: '单幅 2 车道',
    speedLimitKmh: 120,
    elements: [barrier(0.5), paint(0.75), ...repeat(2, lane('forward', 3.75)), paint(2.5), barrier(0.75)],
  },
  {
    id: 'highway-1way-3',
    roadClass: 'highway',
    name: '单幅 3 车道',
    speedLimitKmh: 120,
    elements: [barrier(0.5), paint(0.75), ...repeat(3, lane('forward', 3.75)), paint(2.75), barrier(0.75)],
  },
  {
    id: 'highway-1way-4',
    roadClass: 'highway',
    name: '单幅 4 车道',
    speedLimitKmh: 120,
    elements: [barrier(0.5), paint(0.75), ...repeat(4, lane('forward', 3.75)), paint(3), barrier(0.75)],
  },
  // 车道 3.75 m（CJJ 152 表 5.3.1-2），不设停车带（决策记录"匝道不设停车带"），余量平分到两侧路肩
  {
    id: 'ramp-1-8m',
    roadClass: 'ramp',
    name: '1 车道',
    speedLimitKmh: 40,
    elements: [barrier(0.5), paint(1.625), lane('forward', 3.75), paint(1.625), barrier(0.5)],
  },
  {
    id: 'ramp-2-12m',
    roadClass: 'ramp',
    name: '2 车道',
    speedLimitKmh: 50,
    elements: [barrier(0.5), paint(1.75), ...repeat(2, lane('forward', 3.75)), paint(1.75), barrier(0.5)],
  },
  // 集散车道（JTG/T D21 第 10.7 节）：横断面同匝道（第 10.7.3 条第 1 款按第 7 章选），设计速度与匝道一致、取中高值
  // （CJJ 37 第 3.2.3 条条文说明）；主线 80 km/h 时 0.4～0.7 倍是 32～56 km/h，取 50
  {
    id: 'cd-1',
    roadClass: 'ramp',
    name: '集散 1 车道',
    speedLimitKmh: 50,
    elements: [barrier(0.5), paint(1.625), lane('forward', 3.75), paint(1.625), barrier(0.5)],
  },
  {
    id: 'cd-2',
    roadClass: 'ramp',
    name: '集散 2 车道',
    speedLimitKmh: 50,
    elements: [barrier(0.5), paint(1.75), ...repeat(2, lane('forward', 3.75)), paint(1.75), barrier(0.5)],
  },
  // 主路：主辅路里的主路横断面，两侧最外是半条两侧分隔带（与辅路的人行道合成整条分隔带），不带人行道和非机动车道。
  // 单独成路段（分开段）时这半条分隔带就是路缘。红线宽度取整格（决策记录"主辅路是一条路"第 6 节）
  {
    id: 'arterial-main-6',
    roadClass: 'arterial',
    name: '主路 6 车道',
    speedLimitKmh: 60,
    elements: [
      green(2.5),
      paint(0.5),
      ...repeat(3, lane('backward', 3.5)),
      paint(0.5),
      green(4),
      paint(0.5),
      ...repeat(3, lane('forward', 3.5)),
      paint(0.5),
      green(2.5),
    ],
  },
  // 以下三种主路与 arterial-main-6 同理：车道位置与对应的完整横断面相同，外侧半条绿化带取整格
  {
    id: 'collector-main-4',
    roadClass: 'collector',
    name: '主路 4 车道',
    speedLimitKmh: 40,
    elements: [green(4.75), paint(0.25), ...repeat(2, lane('backward', 3.5)), ...repeat(2, lane('forward', 3.5)), paint(0.25), green(4.75)],
  },
  {
    id: 'arterial-main-6-barrier',
    roadClass: 'arterial',
    name: '主路 6 车道 · 中央护栏',
    speedLimitKmh: 50,
    elements: [
      green(4.75),
      paint(0.25),
      ...repeat(3, lane('backward', 3.5)),
      paint(0.25),
      barrier(0.5),
      paint(0.25),
      ...repeat(3, lane('forward', 3.5)),
      paint(0.25),
      green(4.75),
    ],
  },
  {
    id: 'arterial-main-8',
    roadClass: 'arterial',
    name: '主路 8 车道',
    speedLimitKmh: 60,
    elements: [
      green(2.5),
      paint(0.5),
      ...repeat(4, lane('backward', 3.5)),
      paint(0.5),
      green(5),
      paint(0.5),
      ...repeat(4, lane('forward', 3.5)),
      paint(0.5),
      green(2.5),
    ],
  },
  {
    id: 'expressway-main-6',
    roadClass: 'expressway',
    name: '主路 6 车道',
    speedLimitKmh: 80,
    elements: [
      green(3),
      paint(0.5),
      ...repeat(3, lane('backward', 3.75)),
      paint(0.75),
      barrier(1),
      paint(0.75),
      ...repeat(3, lane('forward', 3.75)),
      paint(0.5),
      green(3),
    ],
  },
  // 以下只留给旧存档（LEGACY_CROSS_SECTION_IDS）。旧存档里的路段只存 id，元素从这里取：改了元素宽度、旧存档读入会出错
  // （贴合的两幅分开、附加车道与匝道车道不同宽）的预设，原 id 保留原元素，新元素用新 id。
  {
    id: 'expressway-6',
    roadClass: 'expressway',
    name: '6 车道',
    speedLimitKmh: 80,
    elements: [
      barrier(0.5),
      paint(3),
      ...repeat(3, lane('backward', 3.75)),
      paint(0.75),
      barrier(1),
      paint(0.75),
      ...repeat(3, lane('forward', 3.75)),
      paint(3),
      barrier(0.5),
    ],
  },
  // M5-T17 之前的快速路、匝道宽度：凑整格的宽度都放在路肩上
  {
    id: 'expressway-1way-2',
    roadClass: 'expressway',
    name: '单幅 2 车道',
    speedLimitKmh: 80,
    elements: [barrier(0.5), paint(4.5), ...repeat(2, lane('forward', 3.75)), paint(3), barrier(0.5)],
  },
  {
    id: 'expressway-1way-4',
    roadClass: 'expressway',
    name: '单幅 4 车道',
    speedLimitKmh: 80,
    elements: [barrier(0.5), paint(5), ...repeat(4, lane('forward', 3.75)), paint(3), barrier(0.5)],
  },
  {
    id: 'ramp-2',
    roadClass: 'ramp',
    name: '2 车道',
    speedLimitKmh: 50,
    elements: [barrier(0.5), paint(3.75), ...repeat(2, lane('forward', 3.75)), paint(3.75), barrier(0.5)],
  },
  // 单车道匝道的旧横断面，车道 4 m。测试夹具（src/core/testing/scenarios.ts 等）也用它，那些场景验证的机制与车道宽度无关
  {
    id: 'ramp-1',
    roadClass: 'ramp',
    name: '1 车道',
    speedLimitKmh: 40,
    elements: [barrier(0.5), paint(1.5), lane('forward', 4), paint(1.5), barrier(0.5)],
  },
  // 环岛环道（docs/modules/roundabout.md）：单向，左侧紧贴中心岛（路缘 0.3 m，没有人行道：CJJ 152 第 4.6.3 条第 5 款），
  // 右侧人行道不小于相邻臂的（同条第 5 款，臂的人行道 2~3 m）。车道宽 = 3.5 m + 加宽 0.7 m（CJJ 152 表 4.6.3，中心岛半径 15~20 m 的小型车）；
  // 非机动车在最外侧车道和机动车混行（JTG/T 3322-2026 第 5.9.3 条）。宽度是半格的整数倍（allowsHalfCell）
  {
    id: 'ring-1',
    roadClass: 'local',
    name: '环道 1 车道',
    speedLimitKmh: 30,
    elements: [green(0.3), lane('forward', 4.5), sidewalk(3.2)],
  },
  {
    id: 'ring-2',
    roadClass: 'local',
    name: '环道 2 车道',
    speedLimitKmh: 30,
    elements: [green(0.3), ...repeat(2, lane('forward', 4.2)), sidewalk(3.3)],
  },
  // 32 m 单幅次干路，与 24 m 的 collector-4 用途重复，已下架：多出的宽度做成人行道和非机动车道之间的绿化带（路侧带，不算机非分隔）
  {
    id: 'collector-4-32m',
    roadClass: 'collector',
    name: '4 车道',
    speedLimitKmh: 40,
    elements: [
      sidewalk(3),
      green(3.5),
      bike('backward', 2.5),
      ...repeat(2, lane('backward', 3.5)),
      ...repeat(2, lane('forward', 3.5)),
      bike('forward', 2.5),
      green(3.5),
      sidewalk(3),
    ],
  },
  // 40 m 主干路的旧横断面：对向机动车道之间没有分隔设施（主干路应设中央分隔，GB 50647 第 3.2.2 条），已下架。测试夹具也用它，那些场景验证的机制与中央分隔无关
  {
    id: 'arterial-3board-6',
    roadClass: 'arterial',
    name: '6 车道 · 机非分隔',
    speedLimitKmh: 50,
    elements: [
      sidewalk(4),
      bike('backward', 3.5),
      paint(0.25),
      green(1.5),
      paint(0.25),
      ...repeat(3, lane('backward', 3.5)),
      ...repeat(3, lane('forward', 3.5)),
      paint(0.25),
      green(1.5),
      paint(0.25),
      bike('forward', 3.5),
      sidewalk(4),
    ],
  },
];

/**
 * 旧存档里的预设 id → 现在的 id。读存档时据此换名，所以旧 id 不能再分配给横断面不同的新预设。
 * 只改名、横断面不变时才放进这里；元素宽度变了的预设原 id 保留原元素（LEGACY_CROSS_SECTION_IDS），不换名。
 */
export const OLD_CROSS_SECTION_IDS: ReadonlyMap<string, string> = new Map([
  ['oneway-2', 'local-oneway-2'],
  ['collector-4-sep', 'collector-3board-4'],
  ['arterial-6', 'arterial-3board-6'],
  // arterial-2board-6 机非之间没有隔离，违反 GB 55011 第 3.4.6 条，已删除；同宽同车道数，换成 arterial-3board-6
  ['arterial-2board-6', 'arterial-3board-6'],
  ['arterial-3board', 'arterial-3board-6'],
  ['arterial-4board', 'arterial-4board-6'],
  ['arterial-8', 'arterial-4board-8'],
]);

export const BUILTIN_CROSS_SECTION_IDS: ReadonlySet<string> = new Set(BUILTIN_CROSS_SECTIONS.map((c) => c.id));

/**
 * 只为读旧存档保留的预设：仍在注册表里（旧路段照常显示和模拟），修路面板不显示。
 * expressway-6（双向快速路）：快速路改为双幅分建，每个方向一条单幅路。
 * expressway-1way-2、expressway-1way-4、ramp-2：M5-T17 改了宽度，新宽度用 `原 id-{总宽}m`。
 * ramp-1：M5-P106 车道 4 → 3.75 m，新元素是 ramp-1-8m。
 * collector-4-32m：M5-P106 下架，次干路单幅路改回 24 m 的 collector-4。
 * arterial-3board-6：M5-P106 换成有中央护栏的 arterial-3board-6-barrier。
 */
export const LEGACY_CROSS_SECTION_IDS: ReadonlySet<string> = new Set([
  'expressway-6',
  'expressway-1way-2',
  'expressway-1way-4',
  'ramp-2',
  'ramp-1',
  'collector-4-32m',
  'arterial-3board-6',
]);

/** 环岛环道的横断面：只由环岛工具使用（roundabout.ts），修路面板不显示。 */
export const RING_CROSS_SECTION_IDS: ReadonlySet<string> = new Set(['ring-1', 'ring-2']);

export function isRingSection(crossSectionId: string): boolean {
  return RING_CROSS_SECTION_IDS.has(crossSectionId);
}

/** 修路面板显示的预设，顺序同 BUILTIN_CROSS_SECTIONS。 */
export const PANEL_CROSS_SECTIONS: readonly CrossSection[] = BUILTIN_CROSS_SECTIONS.filter(
  (c) => !LEGACY_CROSS_SECTION_IDS.has(c.id) && !RING_CROSS_SECTION_IDS.has(c.id),
);

/** 集散车道的横断面：匝道等级，修路笔在同一主线同侧点两点时修集散车道（collectorLane.ts）。 */
export const COLLECTOR_CROSS_SECTION_IDS: ReadonlySet<string> = new Set(['cd-1', 'cd-2']);

export function isCollectorSection(crossSectionId: string): boolean {
  return COLLECTOR_CROSS_SECTION_IDS.has(crossSectionId);
}

/** 半格（米）：单幅快速路、匝道的宽度单位。 */
export const HALF_CELL = CELL_SIZE / 2;

/** 红线宽度占几格：整格宽度是整数，半格宽度（单幅快速路、匝道）是 x.5。 */
export function widthCells(cs: CrossSection): number {
  return Math.round(totalWidth(cs) / HALF_CELL) / 2;
}

/** 总宽度是否为格子边长的正整数倍（容许浮点误差）。 */
export function isWholeCells(width: number): boolean {
  return isMultipleOf(width, CELL_SIZE);
}

/** 总宽度是否为半格的奇数倍（例如 12 m、20 m）：红线只有一侧能落在格线上。 */
export function isHalfCellWidth(width: number): boolean {
  return isMultipleOf(width, HALF_CELL) && !isWholeCells(width);
}

function isMultipleOf(width: number, unit: number): boolean {
  const k = width / unit;
  return k >= 1 - 1e-9 && Math.abs(k - Math.round(k)) < 1e-6;
}

/** 快速路或高速公路：不设掉头，在规则上按同一类处理。 */
export function isExpresswayOrHighway(roadClass: RoadClass): boolean {
  return roadClass === 'expressway' || roadClass === 'highway';
}

/** 「换成主辅路」派生的主幅横断面 id 的前缀：`mainside:<原横断面>`（combinedSection.ts 生成和解析它）。 */
export const MAIN_SIDE_PREFIX = 'mainside:';

/**
 * 主路横断面：主路预设（id 为 `分类-main-车道数`，中央护栏的加 `-barrier`），或「换成主辅路」派生的主幅
 * （`mainside:*`）。两者外侧都是半条绿化带，非机动车走辅路；下穿槽只容主路、绿化带留在地面时按它判断。
 */
export function isMainSection(id: string): boolean {
  return (id.startsWith(MAIN_SIDE_PREFIX) && id.length > MAIN_SIDE_PREFIX.length) || /^[a-z]+-main-\d+(-barrier)?$/.test(id);
}

/** 高速公路"除小客车外"的默认限速（km/h，《道路交通安全法实施条例》第七十八条）：修路时写进路段的 otherSpeedLimitKmh。 */
export const HIGHWAY_OTHER_SPEED_KMH = 100;

/** 修路时写进新路段的"除小客车外"限速；横断面没有默认值时为 undefined。 */
export function defaultOtherSpeedLimit(cs: CrossSection): number | undefined {
  return cs.roadClass === 'highway' ? HIGHWAY_OTHER_SPEED_KMH : undefined;
}

/**
 * 单幅快速路：快速路或高速公路、全部车道同向（双幅的一个行车方向）。双向的 expressway-6 不是。
 * 能修成双幅、能接匝道的都是它。
 */
export function isSingleCarriageway(cs: CrossSection): boolean {
  if (!isExpresswayOrHighway(cs.roadClass)) return false;
  const lanes = laneInfos(cs);
  return lanes.length > 0 && lanes.every((l) => l.direction === 'forward');
}

/** 机动车道全部同向（单行道、单幅快速路、匝道、单向辅幅）；没有机动车道时为 false。 */
export function isOneWay(cs: CrossSection): boolean {
  const dirs = new Set(laneInfos(cs).filter((l) => isMotorUse(l.use)).map((l) => l.direction));
  return dirs.size === 1;
}

/**
 * 横断面的总宽度（红线宽度）是否合规：单幅快速路和匝道是半格（4 m）的整数倍，其他是整格的整数倍。
 * 单幅快速路成对修成双幅，两幅合起来仍是整格；匝道按规范宽度（双车道约 10.5～12 m）凑整格会多出半格路肩。
 */
export function isValidWidth(cs: CrossSection): boolean {
  const w = totalWidth(cs);
  return allowsHalfCell(cs) ? isMultipleOf(w, HALF_CELL) : isWholeCells(w);
}

/** 允许半格宽度的横断面：单幅快速路、匝道、环岛环道。 */
export function allowsHalfCell(cs: CrossSection): boolean {
  return cs.roadClass === 'ramp' || isSingleCarriageway(cs) || isRingSection(cs.id);
}

export function totalWidth(cs: CrossSection): number {
  let w = 0;
  for (const e of cs.elements) w += e.width;
  return w;
}

/**
 * 横向偏移约定（全项目通用）：offset 以中心线为 0，向右为正（右侧法向 = (d.y, -d.x)），
 * 所以从左到右排列的元素偏移单调递增，范围 [-总宽/2, +总宽/2]。
 */
export interface ElementSpan {
  readonly elementIndex: number;
  readonly element: CrossSectionElement;
  /** 左边缘偏移（较小值）。 */
  readonly left: number;
  /** 右边缘偏移（较大值）。 */
  readonly right: number;
}

export function elementSpans(cs: CrossSection): ElementSpan[] {
  const half = totalWidth(cs) / 2;
  const out: ElementSpan[] = [];
  let x = -half;
  cs.elements.forEach((element, elementIndex) => {
    const left = x;
    // 最后一个元素的右边缘直接取 +half，避免累加误差让左右不对称
    const right = elementIndex === cs.elements.length - 1 ? half : x + element.width;
    out.push({ elementIndex, element, left, right });
    x = right;
  });
  return out;
}

export interface LaneInfo {
  /** 只数车道元素，从左到右，从 0 开始。 */
  readonly laneIndex: number;
  readonly elementIndex: number;
  readonly direction: LaneDirection;
  readonly use: LaneUse;
  readonly width: number;
  /** 车道中线的横向偏移（向右为正）。 */
  readonly offset: number;
  readonly left: number;
  readonly right: number;
}

export function laneInfos(cs: CrossSection): LaneInfo[] {
  const out: LaneInfo[] = [];
  for (const span of elementSpans(cs)) {
    const e = span.element;
    if (e.kind !== 'lane') continue;
    out.push({
      laneIndex: out.length,
      elementIndex: span.elementIndex,
      direction: e.direction,
      use: e.use,
      width: e.width,
      offset: (span.left + span.right) / 2,
      left: span.left,
      right: span.right,
    });
  }
  return out;
}

/** 机动车道（含公交道）。 */
export function isMotorUse(use: LaneUse): boolean {
  return use === 'car' || use === 'bus';
}

/** 两个横断面元素序列是否完全相同。 */
export function sameElements(a: readonly CrossSectionElement[], b: readonly CrossSectionElement[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!sameElement(a[i]!, b[i]!)) return false;
  return true;
}

export function sameElement(a: CrossSectionElement, b: CrossSectionElement): boolean {
  if (a.kind !== b.kind || a.width !== b.width) return false;
  if (a.kind === 'lane' && b.kind === 'lane') return a.direction === b.direction && a.use === b.use;
  if (a.kind === 'median' && b.kind === 'median') return a.style === b.style;
  return true;
}

/** 掉头看（面向 end → start）时的横断面：顺序反转、方向互换。 */
export function mirroredElements(elements: readonly CrossSectionElement[]): CrossSectionElement[] {
  return [...elements].reverse().map((e) =>
    e.kind === 'lane' ? { ...e, direction: e.direction === 'forward' ? 'backward' : 'forward' } : e,
  );
}

/**
 * 对向机动车道之间连续的一串分隔带：两侧最近的车道是方向相反的机动车道，其中至少一条是实体（绿化带、护栏），
 * 两侧的路缘带也算在内。first、last 是这一串在 elements 里的首尾序号，first − 1、last + 1 是两侧的车道。
 * 掉头段和掉头开口里整串换成路面。
 */
export function openedMedianRuns(elements: readonly CrossSectionElement[]): { first: number; last: number }[] {
  const out: { first: number; last: number }[] = [];
  for (let k = 0; k < elements.length; k++) {
    const l = elements[k]!;
    if (l.kind !== 'lane' || !isMotorUse(l.use)) continue;
    let solid = false;
    let j = k + 1;
    for (; j < elements.length; j++) {
      const e = elements[j]!;
      if (e.kind !== 'median') break;
      if (e.style !== 'paint') solid = true;
    }
    const r = elements[j];
    if (solid && r && r.kind === 'lane' && isMotorUse(r.use) && r.direction !== l.direction) out.push({ first: k + 1, last: j - 1 });
  }
  return out;
}

/**
 * 两侧都是机动车道、连续的一串实体分隔带（绿化带、护栏），不管两侧车道方向是否相反：行人在横道上可以站上去过街。
 * 主辅路的辅路和主幅同向，主辅分隔带也是这样的串。first、last 是这一串在 elements 里的首尾序号。
 */
export function solidSeparatorRuns(elements: readonly CrossSectionElement[]): { first: number; last: number }[] {
  const out: { first: number; last: number }[] = [];
  for (let k = 0; k < elements.length; k++) {
    const l = elements[k]!;
    if (l.kind !== 'lane' || !isMotorUse(l.use)) continue;
    let solid = false;
    let j = k + 1;
    for (; j < elements.length; j++) {
      const e = elements[j]!;
      if (e.kind !== 'median') break;
      if (e.style !== 'paint') solid = true;
    }
    const r = elements[j];
    if (solid && r && r.kind === 'lane' && isMotorUse(r.use)) out.push({ first: k + 1, last: j - 1 });
  }
  return out;
}
