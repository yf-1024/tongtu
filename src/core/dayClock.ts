// 一天的时钟（docs/design/sim-time.md）：时刻按时段表变速前进，高峰走得慢。
// 车辆运动只用模拟秒；时刻只给按钟点变化的规则查，锁定、跳转只改时刻。

/** 一天的秒数；时刻取值 [0, DAY_SECONDS)。 */
export const DAY_SECONDS = 86400;

/** 一个时段：从 start 点起到下一个时段开始，1 倍速下每游戏小时用 minutesPerHour 分钟真实时间。 */
export interface DayPeriod {
  readonly name: string;
  /** 开始的钟点（时）。 */
  readonly start: number;
  readonly minutesPerHour: number;
}

/**
 * 时段表，按开始钟点升序；最后一段过了 24 点接到第一段之前。合计 1 倍速下一天 36 分钟。
 * 试玩时调这里的数值。跳转的目标就是各时段的开始。
 */
export const DAY_PERIODS: readonly DayPeriod[] = [
  { name: '早晨', start: 6, minutesPerHour: 1.5 },
  { name: '早高峰', start: 7, minutesPerHour: 5 },
  { name: '平峰', start: 9, minutesPerHour: 0.75 },
  { name: '晚高峰', start: 17, minutesPerHour: 5 },
  { name: '晚间', start: 19, minutesPerHour: 1.5 },
  { name: '夜间', start: 22, minutesPerHour: 0.5 },
];

/** 第一次打开游戏（没有存过时刻）和测试场景的开局时刻：早高峰之前。换地图时钟接着走。 */
export const DEFAULT_CLOCK = 6 * 3600;

/** 从 0 点起的分段：每段的开始时刻（秒）和每模拟秒走过的时刻秒数。0 点到第一个时段之间沿用最后一个时段。 */
const SEGMENT_START: number[] = [];
const SEGMENT_RATE: number[] = [];
{
  const last = DAY_PERIODS[DAY_PERIODS.length - 1]!;
  if (DAY_PERIODS[0]!.start > 0) {
    SEGMENT_START.push(0);
    SEGMENT_RATE.push(60 / last.minutesPerHour);
  }
  for (const p of DAY_PERIODS) {
    SEGMENT_START.push(p.start * 3600);
    SEGMENT_RATE.push(60 / p.minutesPerHour);
  }
}

function segmentAt(time: number): number {
  let k = 0;
  while (k + 1 < SEGMENT_START.length && SEGMENT_START[k + 1]! <= time) k++;
  return k;
}

/** 1 倍速下一天的模拟秒数。 */
export const DAY_SIM_SECONDS = DAY_PERIODS.reduce((sum, p, i) => {
  const end = i + 1 < DAY_PERIODS.length ? DAY_PERIODS[i + 1]!.start : DAY_PERIODS[0]!.start + 24;
  return sum + (end - p.start) * p.minutesPerHour * 60;
}, 0);

/** 时刻 time（秒）往后走 simSeconds 模拟秒后的时刻，过了 24 点回到 0 点。 */
export function advanceClock(time: number, simSeconds: number): number {
  let t = time;
  let left = simSeconds;
  while (left > 0) {
    const k = segmentAt(t);
    const rate = SEGMENT_RATE[k]!;
    const end = k + 1 < SEGMENT_START.length ? SEGMENT_START[k + 1]! : DAY_SECONDS;
    const need = (end - t) / rate;
    if (left < need) {
      t += left * rate;
      // 最后一段里浮点舍入可能正好得到 24 点
      if (t >= DAY_SECONDS) t -= DAY_SECONDS;
      break;
    }
    left -= need;
    t = end === DAY_SECONDS ? 0 : end;
  }
  return t;
}

/** 时刻所在的时段在 DAY_PERIODS 里的序号（0 点到第一个时段开始算最后一个时段）。 */
export function periodAt(time: number): number {
  const hour = time / 3600;
  for (let i = DAY_PERIODS.length - 1; i >= 0; i--) if (hour >= DAY_PERIODS[i]!.start) return i;
  return DAY_PERIODS.length - 1;
}

/** 时刻写成"07:32"（分钟向下取整）。 */
export function clockText(time: number): string {
  // 时刻由模拟秒累加得来，整点可能差一点点，加一个很小的量免得 7:00 显示成 6:59
  const minutes = Math.floor(time / 60 + 1e-6) % (24 * 60);
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

/** 读"7:30""07:30"写法的时刻（秒）；格式不对或超出 0:00～23:59 时为 null。URL 参数入口用。 */
export function parseClockText(text: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 3600 + min * 60;
}

/** 时钟状态：时刻（秒）和是否锁定。 */
export interface ClockState {
  readonly time: number;
  readonly locked: boolean;
}

/** 存档入口校验：时刻是 [0, DAY_SECONDS) 的有限数。 */
export function isClockTime(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < DAY_SECONDS;
}
