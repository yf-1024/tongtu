// 匝道、变速车道、出入口标线的常数（单位：米、km/h）。
// 出处写法与 docs/standards/摘要/立交与匝道.md 相同：摘要的节号 + 规范条文；数值的取舍见摘要第 0 节。

/** 玩家可选的匝道设计速度（km/h）：JTG/T D21 表 4.3.2 定向、半定向匝道最高 80，环形匝道 40。 */
export const RAMP_DESIGN_SPEEDS = [40, 50, 60, 70, 80] as const;

/** 变速车道长度表收录的主线设计速度（km/h），升序。 */
export const RAMP_TABLE_SPEEDS = [60, 80, 100, 120] as const;
export type RampTableSpeed = (typeof RAMP_TABLE_SPEEDS)[number];

/** 变速车道的长度（米）。 */
export interface SpeedChangeLength {
  /** 变速段 L1：减速段或加速段。 */
  readonly change: number;
  /** 渐变段 L2：宽度从 0 到一个车道宽。 */
  readonly taper: number;
  /** 全长 L = L1 + L2（双车道再加 L3）。 */
  readonly total: number;
  /** 辅助车道长度 L3：只有双车道有。 */
  readonly aux?: number;
}

/**
 * 单车道减速车道（直接式）。摘要表 2.3，JTG/T D21-2014 表 10.2.5。
 * 城市规范没有长度表（摘要 2.8 节），参照公路。
 */
export const DECEL_LANE_LENGTHS: Readonly<Record<RampTableSpeed, SpeedChangeLength>> = {
  60: { change: 95, taper: 70, total: 165 },
  80: { change: 110, taper: 80, total: 190 },
  100: { change: 125, taper: 90, total: 215 },
  120: { change: 145, taper: 100, total: 245 },
};

/**
 * 单车道加速车道（平行式，表中括号外的值）。摘要表 2.3，JTG/T D21-2014 表 10.2.5；
 * 单车道加速车道用平行式见 CJJ 37 第 7.3.6 条。
 */
export const ACCEL_LANE_LENGTHS: Readonly<Record<RampTableSpeed, SpeedChangeLength>> = {
  60: { change: 155, taper: 60, total: 215 },
  80: { change: 180, taper: 70, total: 250 },
  100: { change: 200, taper: 80, total: 280 },
  120: { change: 230, taper: 90, total: 320 },
};

/**
 * 双车道减速车道。摘要表 2.3，JTG/T D21-2014 表 10.2.5（直接式）。
 */
export const DECEL_LANE_LENGTHS_2: Readonly<Record<RampTableSpeed, SpeedChangeLength>> = {
  60: { change: 140, taper: 60, aux: 180, total: 380 },
  80: { change: 170, taper: 70, aux: 200, total: 440 },
  100: { change: 190, taper: 80, aux: 250, total: 520 },
  120: { change: 225, taper: 90, aux: 300, total: 615 },
};

/** 双车道加速车道。摘要表 2.3，JTG/T D21-2014 表 10.2.5（双车道宜直接式，渐变段只有一个值）。 */
export const ACCEL_LANE_LENGTHS_2: Readonly<Record<RampTableSpeed, SpeedChangeLength>> = {
  60: { change: 270, taper: 140, aux: 250, total: 660 },
  80: { change: 310, taper: 150, aux: 300, total: 760 },
  100: { change: 350, taper: 160, aux: 350, total: 860 },
  120: { change: 400, taper: 180, aux: 400, total: 980 },
};

/** 按主线限速查表：取表中不低于限速的最小速度（长度偏长、偏安全），超过 120 按 120，低于 60 按 60。 */
export function rampTableSpeed(mainSpeedKmh: number): RampTableSpeed {
  for (const v of RAMP_TABLE_SPEEDS) if (mainSpeedKmh <= v) return v;
  return 120;
}

export function speedChangeLength(kind: 'decel' | 'accel', mainSpeedKmh: number, lanes: 1 | 2 = 1): SpeedChangeLength {
  const v = rampTableSpeed(mainSpeedKmh);
  if (lanes === 2) return kind === 'decel' ? DECEL_LANE_LENGTHS_2[v] : ACCEL_LANE_LENGTHS_2[v];
  return kind === 'decel' ? DECEL_LANE_LENGTHS[v] : ACCEL_LANE_LENGTHS[v];
}

/**
 * 主线纵坡修正系数：下坡的减速车道、上坡的加速车道加长。摘要 2.4 节，JTG/T D21-2014 表 10.2.6。
 * grade 是主线沿行驶方向的纵坡（dz/ds，上坡为正）；纵坡 ≤ 2% 或方向不对时为 1。
 */
export function speedChangeGradeFactor(kind: 'decel' | 'accel', grade: number): number {
  const i = kind === 'decel' ? -grade : grade;
  if (i <= 0.02) return 1;
  const steps = kind === 'decel' ? [1.1, 1.2, 1.3] : [1.2, 1.3, 1.4];
  if (i <= 0.03) return steps[0]!;
  if (i <= 0.04) return steps[1]!;
  return steps[2]!;
}

// ---- 附加车道的形状约束（validateNetwork 检查，匝道规划按它生成）----

/** 附加车道每端渐变段的最短长度（docs/modules/ramp-data.md"合法性规则"）。匝道规划按表 2.3 取 60 m 以上；立交模板和重画匝道放不下时缩短（SHORT_LANE_MIN_RATIO）可低到这个下限。 */
export const AUX_TAPER_MIN = 30;
/** 两端渐变之和 ≤ 路段长度 − 此值：保证中间至少有一格满宽。 */
export const AUX_FULL_MIN = 8;
/** 匝道偏移端点必须落在附加车道中心：startShift / endShift 与"主线基本中心线到附加车道中心的距离"之差的上限。 */
export const RAMP_SHIFT_TOLERANCE = 1e-6;
/** 匝道在偏移端的切向与主线直通方向夹角的上限（弧度）。 */
export const RAMP_TANGENT_TOLERANCE = (0.5 * Math.PI) / 180;

// ---- 出入口标线：摘要 5.0 节，GB 5768.3-2025 第 6.12 条、图 94；GB 51038-2015 第 12.11.2 条 ----

/** 粗虚线、粗实线的宽度。 */
export const RAMP_DIVIDER_WIDTH = 0.45;
/** 粗虚线的线段长、间隔。 */
export const RAMP_DASH = 3;
export const RAMP_DASH_GAP = 3;
/** 连接三角区尖端的粗实线的最短长度。 */
export const RAMP_SOLID_MIN = 2;
/**
 * 入口：三角区长度 + 粗实线长度 = 出入口段总长 × 此值。GB 51038-2015 第 12.11.3 条（允许 1/3～1/2，取下限，
 * 给变道留出最长的虚线段）；GB 5768.3-2025 没有规定比例，与它不冲突（摘要 5.3 节）。
 */
export const ENTRY_SOLID_FRACTION = 1 / 3;
/** 三角区边缘线宽。 */
export const GORE_OUTLINE_WIDTH = 0.2;
/** V 形线：宽、间距、与边缘线的夹角（弧度）。 */
export const GORE_CHEVRON_WIDTH = 0.45;
/** V 形线之间垂直净距 1 m（GB 5768.3-2025 图 94），沿主线约 2.05 m 一条。 */
export const GORE_CHEVRON_SPACING = 1;
export const GORE_CHEVRON_ANGLE = Math.PI / 4;

// ---- 分流鼻端偏置与路肩过渡：摘要 2.5、2.6 节，JTG/T D21-2014 第 10.2.2 条第 3 款、第 10.9.1 条 ----

/** 分流鼻端最小偏置值 C1（表 10.9.1-1）：鼻端与相邻车道边缘之间的路肩宽度下限。 */
export const NOSE_OFFSET = { decel: 3.0, mainline: 1.8, ramp: 2.5 } as const;
export type NoseKind = keyof typeof NOSE_OFFSET;
/** 分流鼻端最小偏置加宽值 C2（表 10.9.1-1）：匝道侧路肩在鼻端比断面宽出的量；主线相互分流不设。 */
export const NOSE_OFFSET_WIDENING = 0.6;
/** 偏置过渡段最短长度（第 10.9.1 条第 5 款）。外侧路肩从较宽者过渡到自身断面也用这个长度和下面的渐变率。 */
export const NOSE_TRANSITION_MIN = 10;
/** 表 10.9.1-2：偏置过渡段最大渐变率 1/n 的 n，按设计速度。 */
const NOSE_TRANSITION_RATIOS: readonly { readonly speed: number; readonly n: number }[] = [
  { speed: 40, n: 7 },
  { speed: 60, n: 8 },
  { speed: 80, n: 10 },
  { speed: 100, n: 11 },
  { speed: 120, n: 12 },
];

/** 偏置过渡段最大渐变率的分母：取不低于设计速度的最小一档（表中两档之间按较高一档，渐变更缓），超过 120 km/h 按 120。 */
export function noseTransitionRatio(speedKmh: number): number {
  return (NOSE_TRANSITION_RATIOS.find((r) => r.speed >= speedKmh) ?? NOSE_TRANSITION_RATIOS[NOSE_TRANSITION_RATIOS.length - 1]!).n;
}

/** 路肩宽度变化 width 米的过渡段长度：按设计速度的渐变率，不短于 NOSE_TRANSITION_MIN。 */
export function shoulderTransitionLength(width: number, speedKmh: number): number {
  return Math.max(NOSE_TRANSITION_MIN, width * noseTransitionRatio(speedKmh));
}

// ---- 主线车道数增减：摘要 3.2 节，GB 51038-2015 第 12.11.4 条 ----

/** 分流后主路减少车道（收掉的车道延续成减速车道）时出入口纵向标线的长度范围：100～300 m。 */
export const LANE_DROP_MARKING_MIN = 100;
export const LANE_DROP_MARKING_MAX = 300;

/**
 * 收掉的车道接出口时，出口前画出入口粗虚线的长度：取主线限速对应的单车道减速车道全长（与普通出口的减速车道一样长），
 * 限在 GB 51038 第 12.11.4 条的 100～300 m 之内。规范只给范围，取哪个值没有依据。
 */
export function laneDropMarkingLength(mainSpeedKmh: number): number {
  const total = DECEL_LANE_LENGTHS[rampTableSpeed(mainSpeedKmh)].total;
  return Math.min(LANE_DROP_MARKING_MAX, Math.max(LANE_DROP_MARKING_MIN, total));
}

/**
 * 主线基本车道数减少的渐变段起点：在立交外时离加速车道终点 ≥ 500 m，在立交内（入口为单车道）时离分流鼻端 ≥ 150 m。
 * JTG/T D21-2014 第 10.6.4 条（摘要 3.2 节），只警告。
 */
export const LANE_REDUCTION_AFTER_ACCEL = 500;
export const LANE_REDUCTION_AFTER_NOSE = 150;

// ---- 车辆行为用到的位置（几何层算 AuxLaneGeometry 时用）----

/**
 * 车道尽头停车点在加速车道终点渐变段内的位置：渐变段起点 + 此值 × 渐变段长度。
 * 此处车道还剩 75% 宽（ramp-1 的 4 m 车道剩 3 m），停下的车不压主线车道。没有规范依据。
 */
export const END_STOP_FRACTION = 0.25;
/**
 * 减速车道从哪里起允许换入：起点渐变段起点 + 此值 × 渐变段长度。
 * 渐变段前半宽度不到半个车道，车身大半会压在主线车道上。没有规范依据。
 */
export const DECEL_ENTRY_FROM = 0.5;

// ---- 主辅路进出口主路一侧的变速车道：CJJ 129-2009 第 7.3.1 条、表 7.3.1-1、表 7.3.1-2（PDF 第 14 页）----

/** 主路一侧变速车道的宽度（米）：CJJ 129-2009 第 7.3.1 条第 2 款"采用 3.5 m"。 */
export const SIDE_SPEED_LANE_WIDTH = 3.5;

/** 表 7.3.1-1 的单车道值：减速车道长、加速车道长、渐变段长（米），按主线设计速度 100 / 80 / 60 km/h。 */
const SIDE_SPEED_CHANGE: Readonly<Record<60 | 80 | 100, { readonly decel: number; readonly accel: number; readonly taper: number }>> = {
  100: { decel: 90, accel: 180, taper: 60 },
  80: { decel: 80, accel: 160, taper: 50 },
  60: { decel: 70, accel: 120, taper: 45 },
};

/**
 * 主辅路进出口的变速车道长度：表 7.3.1-1 单车道值，减速车道或加速车道长度乘表 7.3.1-2 的纵坡修正系数（speedChangeGradeFactor，
 * 数值与表相同），渐变段不修正。限速介于两档之间按低一档，低于 60 km/h 按 60 km/h，高于 100 km/h 按 100 km/h。
 * 返回渐变段长 taper 和变速车道总长 span（平行段 + 渐变段）。
 */
export function sideSpeedChangeLengths(kind: 'exit' | 'entry', mainSpeedKmh: number, grade: number): { readonly taper: number; readonly span: number } {
  const row = SIDE_SPEED_CHANGE[mainSpeedKmh >= 100 ? 100 : mainSpeedKmh >= 80 ? 80 : 60];
  const decel = kind === 'exit';
  return { taper: row.taper, span: (decel ? row.decel : row.accel) * speedChangeGradeFactor(decel ? 'decel' : 'accel', grade) + row.taper };
}

// ---- 主辅路进出口按分隔带宽度分档（决策记录"主辅路进出口按规范重画"的"分隔带窄时"）----

/** 车道旁导流线的最小宽度（米）：决策记录"分隔带窄时"取 0.5 m。 */
export const SIDE_GORE_MIN_WIDTH = 0.5;
/** 分隔带至少这么宽才带变速车道和新增车道（米）：变速车道 3.5 m 加最窄的导流线。窄于它是加长开口加导流线。 */
export const SIDE_LANES_MIN_MEDIAN = SIDE_SPEED_LANE_WIDTH + SIDE_GORE_MIN_WIDTH;
/** 车道旁剩余宽度不到这个值（米）不留绿化带和缘石，改画白实线围成的导流线：CJJ 193-2012 表 5.3.4 的最小分隔带宽度。 */
export const SIDE_GREEN_MIN_REST = 1.5;
/** 画线分隔段之间的绿化带短于这个长度（m）时不留（几米的一块绿化带无法养护，画面上也是碎片）。 */
export const SIDE_GREEN_MIN_RUN = 10;
/** 加长开口里斜向通道的宽度（米）：一条车道宽。 */
export const SIDE_CHANNEL_WIDTH = 3.5;
/** 加长开口里通道的斜率 1:N：GB 5768.3-2025 导流线与车道的渐变率，取 1:9。 */
export const SIDE_CHANNEL_SLOPE = 9;

/** 加长开口的长度（米）：两条路车道边之间的距离 gap，通道横移 gap + 通道宽，斜率 1:SIDE_CHANNEL_SLOPE。 */
export function sideChannelLength(gap: number): number {
  return SIDE_CHANNEL_SLOPE * (gap + SIDE_CHANNEL_WIDTH);
}

// ---- 主辅路进出口辅路一侧的新增车道（#352）----

/** 辅路一侧新增车道的宽度（米）：CJJ 152-2010 第 4.2.9 条的城市道路最小车行道宽度。 */
export const SIDE_LANE_WIDTH = 3.25;
/** 新增车道的满宽段长度（米）：游戏取值。 */
export const SIDE_LANE_FULL = 50;
/** 入口的新增车道在三角地带尖端前这一段是实线（米）：游戏取值。 */
export const SIDE_LANE_ENTRY_SOLID = 20;
/** 出口的新增车道在开口后这一段是实线（米）：游戏取值，让刚进辅路的车先进入新增车道。 */
export const SIDE_LANE_EXIT_SOLID = 20;
/** 入口的新增车道渐变段长度（米）：GB 5768.3-2025 第 7.1.2 条，宽度增加取 20～30 m 的上限。 */
export const SIDE_LANE_ENTRY_TAPER = 30;

/**
 * 出口的新增车道渐变段长度（米）：GB 5768.3-2025 第 7.1.2 条宽度缩减，V ≤ 60 km/h 时 L = V²W/155，V > 60 km/h 时 L = V·W，
 * 不短于表 4（40 km/h 为 30 m，取 AUX_TAPER_MIN），取到 0.5 m。
 */
export function sideLaneExitTaper(speedKmh: number, width: number): number {
  const l = speedKmh <= 60 ? (speedKmh * speedKmh * width) / 155 : speedKmh * width;
  return Math.max(AUX_TAPER_MIN, Math.round(l * 2) / 2);
}

// ---- 出入口间距（只警告）：摘要 3.3 节，按主线设计速度分档 ----

/** 主线出入口间距的一般值、最小值（米）。 */
export interface SpacingPair {
  readonly normal: number;
  readonly min: number;
}

/**
 * 按主线速度的出入口间距，速度降序。sameType：主线上相邻出口或相邻入口（JTG D20 表 11.5.5 的 L1；60 km/h 一档取
 * JTG/T D21 表 10.5.3）；exitToEntry：主线上出口到下游入口（表 11.5.5 的 L3，没有 60 km/h 一档，按 80 km/h）。
 */
export const RAMP_SPACING_TABLE: readonly { readonly speed: number; readonly sameType: SpacingPair; readonly exitToEntry: SpacingPair }[] = [
  { speed: 120, sameType: { normal: 400, min: 350 }, exitToEntry: { normal: 200, min: 150 } },
  { speed: 100, sameType: { normal: 350, min: 300 }, exitToEntry: { normal: 150, min: 150 } },
  { speed: 80, sameType: { normal: 310, min: 260 }, exitToEntry: { normal: 150, min: 120 } },
  { speed: 60, sameType: { normal: 270, min: 220 }, exitToEntry: { normal: 150, min: 120 } },
];

/** 按主线限速查出入口间距：取不低于限速的最小一档，高于 120 按 120，低于 60 按 60（同 rampGap）。 */
export function rampSpacing(mainSpeedKmh: number): (typeof RAMP_SPACING_TABLE)[number] {
  let row = RAMP_SPACING_TABLE[0]!;
  for (const r of RAMP_SPACING_TABLE) if (r.speed >= mainSpeedKmh) row = r;
  return row;
}
/** 入口到下游出口（交织段）短于此值时警告"交织段过短"。JTG D20 第 11.1.10 条。 */
export const WEAVE_MIN_LENGTH = 600;

/**
 * 入口合流点到下游出口分流点的主线距离小于此值时，两段变速车道自动贯通成一条辅助车道（M5-T15）。
 * JTG/T D21-2014 表 10.6.3 辅助车道连通的最小长度取一般值（摘要 3.2 节）；表里的长度含两端三角区，
 * 这里按两个分合流点之间的主线弧长比较，偏向多贯通。JTG D20 第 11.4.4 条第 2 款（< 1000 m 应贯通）与 80 km/h 一档一致。
 */
export const THROUGH_AUX_LENGTHS: Readonly<Record<RampTableSpeed, number>> = {
  60: 800,
  80: 1000,
  100: 1100,
  120: 1200,
};

/** 按主线限速查自动贯通的距离（查表方式同 speedChangeLength）。 */
export function throughAuxLength(mainSpeedKmh: number): number {
  return THROUGH_AUX_LENGTHS[rampTableSpeed(mainSpeedKmh)];
}

// ---- 匝道之间的分合流（M5-P30）----

/**
 * 匝道相互分、合流连接部渐变段最小长度（米），按分、合流速度。JTG/T D21-2014 表 10.4.3（第 10.4.3 条第 2 款"按宽度渐变设计"），
 * 公路规范，城市规范没有，参照。速度降序。
 */
export const RAMP_BRANCH_TAPERS: readonly { readonly speed: number; readonly diverge: number; readonly merge: number }[] = [
  { speed: 80, diverge: 80, merge: 120 },
  { speed: 70, diverge: 70, merge: 100 },
  { speed: 60, diverge: 60, merge: 90 },
  { speed: 50, diverge: 55, merge: 80 },
  { speed: 40, diverge: 50, merge: 70 },
  { speed: 35, diverge: 50, merge: 60 },
  { speed: 30, diverge: 50, merge: 50 },
];

/**
 * 匝道上合流点下游附加车道的满宽长度：JTG/T D21-2014 第 10.4.2 条第 2 款"增设一条辅助车道，辅助车道长度不应小于 100 m"。
 * 游戏不知道流量，不用第 1 款的直接合流（只适用于交通量较小时）。
 */
export const RAMP_MERGE_AUX = 100;

/**
 * 双车道匝道在双车道父匝道上合流（2 + 2 条合成 2 条）时附加车道的满宽长度：合流后车道数少于合流前之和减 1，车道不平衡，
 * JTG/T D21-2014 第 10.4.2 条第 3 款：车道不平衡时增设辅助车道，不小于 150 m。
 */
export const RAMP_MERGE_AUX_DOUBLE = 150;

/** 匝道相互分、合流的渐变段长度：取表中不低于速度的最小一档，高于 80 按 80，低于 30 按 30。 */
export function rampBranchTaper(kind: 'diverge' | 'merge', speedKmh: number): number {
  let row = RAMP_BRANCH_TAPERS[0]!;
  for (const r of RAMP_BRANCH_TAPERS) if (r.speed >= speedKmh) row = r;
  return row[kind];
}

/**
 * 相邻匝道口最小净距 L（米），按干道设计速度：CJJ 152-2010 表 5.3.5-4（第 5.3.5 条第 6 款）。速度降序。
 * 图 5.3.5-4：(a) 干道分合与匝道分合 0.75L；(b) 连续驶入或驶出 L；(c) 先驶出后驶入 0.5L；(d) 先驶入后驶出 1.25L～2L；
 * 注：(b)、(d) 不宜采用极限值。
 */
export const RAMP_GAP_TABLE: readonly { readonly speed: number; readonly limit: number; readonly normal: number }[] = [
  { speed: 120, limit: 165, normal: 330 },
  { speed: 100, limit: 140, normal: 280 },
  { speed: 80, limit: 110, normal: 220 },
  { speed: 60, limit: 80, normal: 160 },
  { speed: 50, limit: 70, normal: 140 },
  { speed: 40, limit: 55, normal: 110 },
];

/** 按干道设计速度查 L：取表中不低于速度的最小一档，高于 120 按 120，低于 40 按 40。 */
export function rampGap(speedKmh: number): { readonly limit: number; readonly normal: number } {
  let row = RAMP_GAP_TABLE[0]!;
  for (const r of RAMP_GAP_TABLE) if (r.speed >= speedKmh) row = r;
  return row;
}

/** 图 5.3.5-4 各种情况的 L 倍数（(d) 一般立交取下限 1.25）。 */
export const RAMP_GAP_FACTOR = { mainToRamp: 0.75, sameType: 1, exitToEntry: 0.5, weave: 1.25 } as const;

/**
 * 变速车道放不下规范长度时自动缩短，最短到规范长度的这个比例（渐变段不短于 AUX_TAPER_MIN、满宽段不短于 AUX_FULL_MIN）。
 * 用模拟测定（docs/modules/ramp-geometry.md"变速车道缩短"）。
 */
export const SHORT_LANE_MIN_RATIO = 0.5;

// ---- 集散车道（M5-P152，JTG/T D21-2014 第 10.7 节）----

/** 集散车道与主线之间分隔带的宽度（米），量红线到红线：第 10.7.3 条第 2 款"不宜小于 2.0 m"，分隔带在主线硬路肩之外（第 3 款）。 */
export const COLLECTOR_DIVIDER = 2;

/** 集散车道两端（分流点到合流点）沿主线最远多少米：规划时找合流点、检查时找所接主线都只走这么远。 */
export const COLLECTOR_MAX_LENGTH = 3000;

/**
 * 匝道上相邻分流鼻端最小间距（米），按主线设计速度：JTG/T D21-2014 表 10.5.1。集散车道（第 10.7.2 条第 2 款引用）和
 * 能找到所接主线的父匝道都按它比较。速度降序。
 */
export const RAMP_DIVERGE_GAP: readonly { readonly speed: number; readonly gap: number }[] = [
  { speed: 120, gap: 240 },
  { speed: 100, gap: 210 },
  { speed: 80, gap: 190 },
  { speed: 60, gap: 170 },
];

/** 集散道上相邻合流鼻端最小间距（米），按集散道设计速度：JTG/T D21-2014 表 10.5.2。速度降序。 */
export const COLLECTOR_MERGE_GAP: readonly { readonly speed: number; readonly gap: number }[] = [
  { speed: 80, gap: 210 },
  { speed: 70, gap: 180 },
  { speed: 60, gap: 160 },
  { speed: 50, gap: 140 },
  { speed: 40, gap: 120 },
  { speed: 35, gap: 110 },
  { speed: 30, gap: 100 },
];

/** 查表：取不低于速度的最小一档，高于最高档按最高档，低于最低档按最低档（同 rampGap）。 */
export function collectorGap(table: readonly { readonly speed: number; readonly gap: number }[], speedKmh: number): number {
  let row = table[0]!;
  for (const r of table) if (r.speed >= speedKmh) row = r;
  return row.gap;
}

// ---- 主线与匝道逐级限速（M5-P160）：GB 5768.5-2017 第 6.13 条 ----

/** 主线和匝道的限速差不宜超过此值（km/h）。 */
export const SPEED_STEP_MAX = 30;
/** 逐级限速段的限速不高于匝道设计速度上限（RAMP_DESIGN_SPEEDS 的最大值）。 */
export const SPEED_STEP_CAP = 80;
/** 逐级限速段的长度：从这一档按此减速度（m/s²）减到下一档的距离，不短于 SPEED_STEP_MIN_LENGTH，向上取整到 10 m。没有规范依据。 */
export const SPEED_STEP_DECEL = 1.5;
export const SPEED_STEP_MIN_LENGTH = 50;
/** 逐级限速段之后匝道至少还要留这么长按设计速度行驶，否则去掉最低一档。没有规范依据。 */
export const SPEED_STEP_REST = 30;

/**
 * 主线限速 mainKmh 到匝道限速 rampKmh 之间的逐级限速档位（降序，不含两端）：差超过 SPEED_STEP_MAX 时取
 * mainKmh − 30、mainKmh − 60……中高于 rampKmh 的值，不高于 SPEED_STEP_CAP。差不超过 30、或匝道已到上限时为空。
 */
export function speedSteps(mainKmh: number, rampKmh: number): number[] {
  if (mainKmh - rampKmh <= SPEED_STEP_MAX) return [];
  const out: number[] = [];
  for (let v = mainKmh - SPEED_STEP_MAX; v > rampKmh; v -= SPEED_STEP_MAX) {
    const level = Math.min(v, SPEED_STEP_CAP);
    if (level > rampKmh && out[out.length - 1] !== level) out.push(level);
  }
  return out;
}

/** 限速 levelKmh 的逐级限速段长度（米），下一档是 nextKmh。 */
export function speedStepLength(levelKmh: number, nextKmh: number): number {
  const v0 = levelKmh / 3.6;
  const v1 = nextKmh / 3.6;
  const brake = (v0 * v0 - v1 * v1) / (2 * SPEED_STEP_DECEL);
  return Math.max(SPEED_STEP_MIN_LENGTH, Math.ceil(brake / 10) * 10);
}

// ---- 设变速车道路段的主线圆曲线最小半径（只警告，M5-P160）：JTG/T D21-2014 表 5.5.1 ----

/**
 * 按主线设计速度的一般值、极限值（米），速度降序。只收 120、100 km/h：表中 80、60 km/h 两档是公路值，城市快速路不查
 * （提案"高速公路与对外交通"第 4 节）。
 */
export const MAIN_RADIUS_AT_SPEED_CHANGE: readonly { readonly speed: number; readonly normal: number; readonly limit: number }[] = [
  { speed: 120, normal: 2000, limit: 1500 },
  { speed: 100, normal: 1500, limit: 1000 },
];

/** 主线限速对应的半径要求：不低于 100 km/h 时取不低于限速的最小一档，低于 100 km/h 不查（null）。 */
export function mainRadiusAtSpeedChange(mainSpeedKmh: number): { readonly normal: number; readonly limit: number } | null {
  if (mainSpeedKmh < 100) return null;
  let row = MAIN_RADIUS_AT_SPEED_CHANGE[0]!;
  for (const r of MAIN_RADIUS_AT_SPEED_CHANGE) if (r.speed >= mainSpeedKmh) row = r;
  return row;
}

// ---- 高速公路与快速路直接相接处的逐级限速（M5-P163）：GB 5768.5-2017 第 6.13 条 ----

/** 衔接点上游过渡段每档比上一档低这么多（km/h）：120 接 80 时设 100（提案"高速公路与对外交通"第 3 节）。 */
export const SEAM_STEP_SIZE = 20;
/**
 * 过渡段每档的目标长度（米）。GB 5768.5-2017 附录 C（资料性）高速公路和城市快速路限速区最小长度 2.0 km，过渡段是两个
 * 限速区之间的一档，8 km 地图上取一半；上游放不下时缩短。
 */
export const SEAM_STEP_LENGTH = 1000;

/**
 * 上游限速 upKmh 接下游限速 downKmh 时衔接点上游的过渡段档位（降序，不含两端）：差超过 SPEED_STEP_MAX 时取
 * upKmh − 20、upKmh − 40……中高于 downKmh 的值。差不超过 30 时为空。
 */
export function seamSpeedSteps(upKmh: number, downKmh: number): number[] {
  if (upKmh - downKmh <= SPEED_STEP_MAX) return [];
  const out: number[] = [];
  for (let v = upKmh - SEAM_STEP_SIZE; v > downKmh; v -= SEAM_STEP_SIZE) out.push(v);
  return out;
}
