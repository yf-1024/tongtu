// 地块出行的模型参数和公式（docs/design/trips.md，决策记录"地块出行与一天的时钟"）。
// 纯数据和纯函数，不依赖模拟；模拟里的出行生成（sim/engine/trips/parcelTrips.ts）和测试共用。
// 取值来源：CJJ/T 141-2010 表 1 的高峰小时出行率（摘要 docs/standards/摘要/出行生成.md）；规范没有的值标"暂定"；方式选择系数按方式比例目标校准。

/** 出行目的。 */
export type TripPurpose = 'commute' | 'school' | 'shopping' | 'medical' | 'errand' | 'home';
export const TRIP_PURPOSES: readonly TripPurpose[] = ['commute', 'school', 'shopping', 'medical', 'errand', 'home'];
export const TRIP_PURPOSE_NAMES: Readonly<Record<TripPurpose, string>> = {
  commute: '通勤',
  school: '上学',
  shopping: '购物',
  medical: '就医',
  errand: '办事',
  home: '回家',
};

/** 出行方式：步行、骑车、开车。 */
export type TripMode = 'walk' | 'bike' | 'car';
export const TRIP_MODES: readonly TripMode[] = ['walk', 'bike', 'car'];
export const TRIP_MODE_NAMES: Readonly<Record<TripMode, string>> = { walk: '步行', bike: '骑车', car: '开车' };

/**
 * 出行用的地块类型：居住、商业、沿街底商、办公、工业，加上设施（#589 放设施后由标记点带出）。
 * 商住混合在建出行计划时拆成居住和商业两项（sim/parcelTripSync.ts）；沿街底商单独算一项，出行率按专营店取。
 */
export type TripKind = 'residential' | 'commercial' | 'shops' | 'office' | 'industrial' | 'primarySchool' | 'middleSchool' | 'hospital' | 'government';
export const TRIP_KIND_NAMES: Readonly<Record<TripKind, string>> = {
  residential: '居住',
  commercial: '商业',
  shops: '沿街底商',
  office: '办公',
  industrial: '工业',
  primarySchool: '小学',
  middleSchool: '初中',
  hospital: '医院',
  government: '政务中心',
};

// ---- 出行率 ----

/** 户均建筑面积（米²/户）：规范的居住出行率按户给，游戏按建筑面积算，用它换算。游戏假设，规范没有。 */
export const HOUSEHOLD_AREA = 100;

/** 户均人数（人/户）：居住人口 = 居住建筑面积 ÷ 户均建筑面积 × 户均人数，判断城市人口规模用。游戏假设，暂定。 */
export const PERSONS_PER_HOUSEHOLD = 2.8;

/** 城市人口达到这个数（万人以上）时通勤用时限值按大城市算（GB/T 51328 第 3.0.5 条）。 */
export const LARGE_CITY_POPULATION = 1_000_000;
/** 通勤用时限值（分钟，GB/T 51328 第 3.0.5 条）：100 万人以上城市 60，其余 40。 */
export function commuteLimitMinutes(population: number): number {
  return population >= LARGE_CITY_POPULATION ? 60 : 40;
}

/** 居住建筑面积（米²）对应的居住人口。 */
export function residentsOf(residentialArea: number): number {
  return (residentialArea / HOUSEHOLD_AREA) * PERSONS_PER_HOUSEHOLD;
}

/**
 * 高峰小时出行率（人次/百米²建筑面积·小时），居住是人次/户·小时。CJJ/T 141-2010 表 1（PDF 第 42～43 页）只给参考区间、没有推荐值，
 * 取区间中值：居住 T013 0.8～2.5 取 1.65；商业 T022 5～25 取 15；沿街底商 T021 5～20 取 12.5；办公 T043 2.0～5.5 取 3.75；
 * 小学 T074 12～25 取 18.5；中学 T073 6～12 取 9；综合医院 T062 3～12 取 7.5；行政办公 T041 1.0～2.5 取 1.75。
 * 工业规范没有值（表 1 写"依据调查数据或相关专项指标"），暂定 2.0。派出所目前不产生出行；如接入，按行政办公取 1.75。
 */
export const PEAK_RATE: Readonly<Record<TripKind, number>> = {
  residential: 1.65,
  commercial: 15,
  shops: 12.5,
  office: 3.75,
  industrial: 2,
  primarySchool: 18.5,
  middleSchool: 9,
  hospital: 7.5,
  government: 1.75,
};

/** 地块的小时出行量（人次/小时，出行率的高峰值）：居住按户数，其余按建筑面积。 */
export function hourlyTrips(kind: TripKind, floorArea: number): number {
  return kind === 'residential' ? (floorArea / HOUSEHOLD_AREA) * PEAK_RATE.residential : (floorArea / 100) * PEAK_RATE[kind];
}

/**
 * 出行率包括产生量和吸引量（CJJ/T 141-2010 第 2.0.4 条）：非居住地块的小时出行量只有这个比例是从它出发的（回家、货运），
 * 其余是别处的人来到它（由重力模型按吸引量分配）。规范没有给方向比，暂定 0.33：
 * 取 0.5 时示例城市全天回家的出行比居住地块一天的出发多 55%，晚高峰总出行约为早高峰的 1.9 倍；取 0.33 时两者相当，晚高峰约为早高峰的 1.3 倍。
 */
export const DEPARTURE_SHARE = 0.33;

/** 居住地块的出行量按目的分：通勤、上学、购物、就医、办事（和约为 1，各自在自己的高峰时刻达到这个份额）。暂定。 */
export const RESIDENT_PURPOSE_SHARE: Readonly<Partial<Record<TripPurpose, number>>> = {
  commute: 0.55,
  school: 0.15,
  shopping: 0.2,
  medical: 0.04,
  errand: 0.06,
};

// ---- 时段曲线 ----

/** 折线：[钟点, 值]，按钟点升序；范围外取 0。值是占各自高峰的比例（高峰 = 1）。 */
type Knots = readonly (readonly [number, number])[];

/** 在折线上按钟点（可以是小数）线性插值。 */
function interpolate(knots: Knots, hour: number): number {
  if (hour < knots[0]![0] || hour > knots[knots.length - 1]![0]) return 0;
  if (hour === knots[knots.length - 1]![0]) return knots[knots.length - 1]![1];
  let k = 0;
  while (knots[k + 1]![0] <= hour) k++;
  const [h0, v0] = knots[k]!;
  const [h1, v1] = knots[k + 1]!;
  return v0 + ((v1 - v0) * (hour - h0)) / (h1 - h0);
}

/** 居住地块出发的各目的的时段曲线。暂定，形状按常见的工作日早晚高峰。 */
const DEPART_CURVES: Readonly<Record<Exclude<TripPurpose, 'home'>, Knots>> = {
  commute: [[5, 0], [6, 0.25], [7, 0.8], [7.5, 1], [8, 0.9], [9, 0.3], [10, 0.1], [16, 0.1], [17, 0.03], [20, 0]],
  school: [[6, 0], [7, 0.6], [7.5, 1], [8, 0.6], [8.5, 0.05], [11.5, 0.05], [12, 0.15], [12.5, 0.05], [13, 0]],
  shopping: [[8, 0], [10, 0.5], [11, 0.6], [15, 0.5], [17, 0.8], [18.5, 1], [20, 0.7], [21.5, 0]],
  medical: [[7.5, 0], [9, 0.7], [10, 1], [11.5, 0.8], [13, 0.2], [14.5, 0.6], [16, 0.3], [17, 0]],
  errand: [[8.5, 0], [9.5, 0.8], [10.5, 1], [11.5, 0.5], [13.5, 0.3], [15, 0.8], [16.5, 0.2], [17.5, 0]],
};

/** 非居住地块出发回家的时段曲线，按地块类型。暂定。 */
const HOME_CURVES: Readonly<Record<Exclude<TripKind, 'residential'>, Knots>> = {
  office: [[15, 0], [16.5, 0.3], [17.5, 1], [18.5, 0.8], [19.5, 0.25], [21, 0.05], [22, 0]],
  industrial: [[15, 0], [16.5, 0.3], [17.5, 1], [18.5, 0.8], [19.5, 0.25], [21, 0.05], [22, 0]],
  commercial: [[10, 0], [12, 0.2], [14, 0.3], [17, 0.6], [19, 1], [20.5, 0.9], [22, 0.3], [23, 0]],
  shops: [[10, 0], [12, 0.2], [14, 0.3], [17, 0.6], [19, 1], [20.5, 0.9], [22, 0.3], [23, 0]],
  primarySchool: [[15, 0], [16, 0.6], [16.5, 1], [17.5, 0.5], [18, 0]],
  middleSchool: [[15.5, 0], [16.5, 0.7], [17, 1], [18, 0.5], [18.5, 0]],
  hospital: [[8, 0], [9, 0.4], [11, 1], [12, 0.5], [14, 0.5], [16, 0.8], [17, 0.2], [18, 0]],
  government: [[9, 0], [11, 0.8], [11.5, 1], [12, 0.4], [15, 0.7], [16.5, 1], [17.5, 0.3], [18, 0]],
};

/** 货运出行（在城外和工业、商业地块之间）的时段曲线：白天。暂定。 */
const FREIGHT_CURVE: Knots = [[5, 0], [7, 0.6], [9, 1], [16, 1], [19, 0.4], [22, 0]];
/** 过境车流的时段曲线：夜里少，白天多。暂定。 */
const THROUGH_CURVE: Knots = [[0, 0.2], [5, 0.2], [7, 0.8], [8, 1], [17, 1], [20, 0.6], [24, 0.2]];

/** 居住地块出发、目的为 purpose 的出行在钟点 hour 的曲线值（0～1）。 */
export function departCurve(purpose: Exclude<TripPurpose, 'home'>, hour: number): number {
  return interpolate(DEPART_CURVES[purpose], hour);
}

/** 非居住地块 kind 回家的出行在钟点 hour 的曲线值（0～1）。 */
export function homeCurve(kind: Exclude<TripKind, 'residential'>, hour: number): number {
  return interpolate(HOME_CURVES[kind], hour);
}

export function freightCurve(hour: number): number {
  return interpolate(FREIGHT_CURVE, hour);
}

export function throughCurve(hour: number): number {
  return interpolate(THROUGH_CURVE, hour);
}

/** 时刻（秒）换成钟点（小时）。 */
export function hourOf(clockSeconds: number): number {
  return clockSeconds / 3600;
}

// ---- 目的地 ----

/** 各目的能去的地块类型（docs/design/trips.md 表）。 */
export const DESTINATION_KINDS: Readonly<Record<TripPurpose, readonly TripKind[]>> = {
  commute: ['office', 'commercial', 'shops', 'industrial', 'primarySchool', 'middleSchool', 'hospital', 'government'],
  school: ['primarySchool', 'middleSchool'],
  shopping: ['commercial', 'shops'],
  medical: ['hospital'],
  errand: ['government'],
  home: ['residential'],
};

/** 通勤目的地的吸引量按岗位算：每个岗位占的建筑面积（米²/岗位）。暂定。 */
export const JOB_AREA: Readonly<Record<TripKind, number>> = {
  residential: Infinity,
  commercial: 35,
  shops: 35,
  office: 25,
  industrial: 60,
  primarySchool: 40,
  middleSchool: 40,
  hospital: 40,
  government: 30,
};

/** 地块 kind 对目的 purpose 的吸引量。通勤按岗位，其余按建筑面积。 */
export function attraction(purpose: TripPurpose, kind: TripKind, floorArea: number): number {
  if (!DESTINATION_KINDS[purpose].includes(kind)) return 0;
  return purpose === 'commute' ? floorArea / JOB_AREA[kind] : floorArea;
}

/** 没有路网用时时（用时表还没算完、新放的地块），重力模型把直线距离折成用时用的平均速度（米/秒）。暂定。 */
export const GRAVITY_SPEED = 6;
/** 重力模型的衰减时间常数（秒）：权重 = 吸引量 × exp(−用时 / 常数)，按目的分。暂定。 */
export const GRAVITY_DECAY: Readonly<Record<TripPurpose, number>> = {
  commute: 900,
  school: 600,
  shopping: 720,
  medical: 1200,
  errand: 900,
  home: 900,
};
/** 两地块中心的直线距离下限（米）：太近时权重不再升高。 */
export const MIN_DISTANCE = 100;

/** 重力模型用的用时（秒）下限：太近时权重不再升高。 */
export const MIN_GRAVITY_TIME = MIN_DISTANCE / GRAVITY_SPEED;

/** 用时 seconds（秒）的重力衰减因子；到不了（Infinity）为 0。 */
export function gravityDecay(purpose: TripPurpose, seconds: number): number {
  return Math.exp(-Math.max(seconds, MIN_GRAVITY_TIME) / GRAVITY_DECAY[purpose]);
}

/** 直线距离（米）折成的用时（秒），没有路网用时时给重力模型用。 */
export function straightGravityTime(distance: number): number {
  return distance / GRAVITY_SPEED;
}

/** 各目的有这个比例的出行去城外（对外出入口）：通勤、购物、回家。其余目的不出城。暂定。 */
export const OUTSIDE_SHARE: Readonly<Record<TripPurpose, number>> = { commute: 0.1, school: 0, shopping: 0.05, medical: 0, errand: 0, home: 0.1 };
/** 从城外进来的通勤、购物出行量，占城内居住地块同类出行量的比例。暂定。 */
export const INBOUND_SHARE: Readonly<Partial<Record<TripPurpose, number>>> = { commute: 0.1, shopping: 0.05 };
/** 每百米²建筑面积的货运出行率（辆/小时，工业、商业、沿街底商），一半从地块出城，一半从城外进来。暂定。 */
export const FREIGHT_RATE: Readonly<Partial<Record<TripKind, number>>> = { industrial: 0.3, commercial: 0.1, shops: 0.1 };
/** 货运车辆里大货车占的比例，其余是小货车。暂定。 */
export const FREIGHT_TRUCK_SHARE = 0.3;
/** 过境车流的高峰小时车数（辆/小时），倍数为 1 时。暂定。 */
export const THROUGH_PEAK = 600;

// ---- 出行方式 ----

/** 直线距离换成路程的绕行系数。暂定。 */
export const DETOUR = 1.3;
/** 步行速度（米/秒），和行人自由步速的中间值接近。 */
export const WALK_SPEED = 1.3;
/** 骑车速度（米/秒），CJJ 37 表 4.4.4 二、三级服务水平 3.5～5.5 的中间值。 */
export const BIKE_SPEED = 4.5;
/** 开车的平均速度（米/秒），含路口等待；只在没有路网用时时估算用。暂定。 */
export const CAR_SPEED = 7;
/** 骑车每端的取放车时间（秒）。暂定。 */
export const BIKE_OVERHEAD = 45;
/** 出行用时每多这么多秒，选中概率乘 e⁻¹。按方式比例目标校准（决策记录"地块出行的生成"）。 */
export const MODE_SCALE = 4000;
/**
 * 各方式折合成额外用时的秒数：步行 0，骑车、开车各加 2200 秒，让步行在短途更愿意被选。
 * 按方式比例目标（步行 35%、骑车 25%、开车 40%）校准；规范没有方式比例，目标由项目负责人定。
 */
export const MODE_PENALTY: Readonly<Record<TripMode, number>> = { walk: 0, bike: 2200, car: 2200 };
/** 门内步行速度（米/秒）。 */
export const INSIDE_WALK_SPEED = 1.2;

// ---- 停车 ----

/**
 * 配建停车位（个/百米²建筑面积；居住是个/户）。居住每户 1 个：GB/T 51149-2020 第 6.0.4 条；其余暂定。
 * 只用来算开车到达后的停车时间、影响方式选择，不限容量：满了不排队、不改去别处。
 */
export const PARKING_PER_UNIT: Readonly<Record<TripKind, number>> = {
  residential: 1,
  commercial: 0.6,
  shops: 0.6,
  office: 0.5,
  industrial: 0.2,
  primarySchool: 0.3,
  middleSchool: 0.3,
  hospital: 0.6,
  government: 0.5,
};

/** 地块的配建车位数。 */
export function parkingSpaces(kind: TripKind, floorArea: number): number {
  return kind === 'residential' ? (floorArea / HOUSEHOLD_AREA) * PARKING_PER_UNIT.residential : (floorArea / 100) * PARKING_PER_UNIT[kind];
}

/** 开进车库、找到车位的基础用时（秒）和车位紧张时最多放大的倍数。暂定。 */
export const PARK_BASE_TIME = 90;
export const PARK_MAX_FACTOR = 3;
/** 从车位走到目的地的步行时间（秒）。暂定。 */
export const PARK_WALK_TIME = 60;

/**
 * 开车到达地块后的停车时间（秒）：基础用时 × max(1, 占用率)，占用率 = 同时停着的车数 ÷ 车位数；
 * 同时停着的车数取小时出行量的一半（高峰小时到达的车假设平均停一小时、一半开车）。
 */
export function parkingTime(spaces: number, hourly: number): number {
  const use = spaces > 0 ? (hourly * 0.5) / spaces : PARK_MAX_FACTOR;
  return PARK_BASE_TIME * Math.min(PARK_MAX_FACTOR, Math.max(1, use)) + PARK_WALK_TIME;
}

/** 一种方式的估算用时（秒），null 表示这种方式不能用。 */
export type ModeTimes = Readonly<Record<TripMode, number | null>>;

/** 按用时选方式的概率（和为 1，不能用的方式为 0）；一种都不能用时全为 0。 */
export function modeProbabilities(times: ModeTimes): Record<TripMode, number> {
  const out: Record<TripMode, number> = { walk: 0, bike: 0, car: 0 };
  let sum = 0;
  let best = Infinity;
  for (const m of TRIP_MODES) {
    const t = times[m];
    if (t !== null) best = Math.min(best, t + MODE_PENALTY[m]);
  }
  for (const m of TRIP_MODES) {
    const t = times[m];
    if (t === null) continue;
    // 减去最短用时，避免用时很长时指数下溢到 0
    out[m] = Math.exp(-(t + MODE_PENALTY[m] - best) / MODE_SCALE);
    sum += out[m];
  }
  if (sum > 0) for (const m of TRIP_MODES) out[m] /= sum;
  return out;
}

/** 三种方式路上部分的用时（秒，不含门内步行、取放车、停车），Infinity 表示这种方式到不了。 */
export interface RoadTimes {
  walk: number;
  bike: number;
  car: number;
}

/** 没有路网用时时，按直线距离 distance（米）估的路上用时。 */
export function straightRoadTimes(distance: number): RoadTimes {
  const road = distance * DETOUR;
  return { walk: road / WALK_SPEED, bike: road / BIKE_SPEED, car: road / CAR_SPEED };
}

/** 三种方式的估算用时：路上用时（road）加两端的门内步行、取放车和停车；road 里是 Infinity 的方式不能用。 */
export function estimateTimes(input: {
  readonly road: Readonly<RoadTimes>;
  /** 起点、终点各自从建筑走到人行门的距离（米）。 */
  readonly walkInside: readonly [number, number];
  readonly parkingAtDestination: number;
}): ModeTimes {
  const { road } = input;
  const inside = (input.walkInside[0] + input.walkInside[1]) / INSIDE_WALK_SPEED;
  return {
    walk: Number.isFinite(road.walk) ? road.walk + inside : null,
    bike: Number.isFinite(road.bike) ? road.bike + inside + 2 * BIKE_OVERHEAD : null,
    car: Number.isFinite(road.car) ? road.car + PARK_BASE_TIME * 0.5 + input.parkingAtDestination : null,
  };
}
