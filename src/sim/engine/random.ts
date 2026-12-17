// 带种子的随机数（sfc32）。模拟里所有随机都从这里取，保证同样的种子得到同样的结果。
// 不用 Math.random：它不能设种子；也不依赖 core/testing 的测试工具，它们只给测试用。

/** 出行生成用的流编号：出行序列与车辆序列分开，见 DemandGenerator。 */
export const DEMAND_STREAM = 1;
/** 行人过街到达用的流编号（pedestrians/pedestrians.ts）：与车辆、出行序列分开，关掉行人时车辆的随机数不变。 */
export const PEDESTRIAN_STREAM = 2;
/** 步行出行用的流编号（walking/walking.ts）：与机动车出行序列互不影响，步行倍数为 0 时不取用。 */
export const WALK_STREAM = 3;
/** 自行车出行用的流编号（biking/biking.ts）：与机动车、步行的序列互不影响，自行车倍数为 0 时不取用。 */
export const BIKE_STREAM = 4;
/** 地块出行用的流编号（trips/parcelTrips.ts）：没有地块时不取用，其余序列不受影响。 */
export const TRIP_STREAM = 5;

/** 由原种子和流编号得到另一条随机数序列的种子：确定、可复现，不同流编号的序列互不相关。 */
export function deriveSeed(seed: number, stream: number): number {
  let z = ((seed >>> 0) + Math.imul(stream, 0x9e3779b9)) >>> 0;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
  return (z ^ (z >>> 16)) >>> 0;
}

export class Random {
  private a: number;
  private b: number;
  private c: number;
  private d: number;

  constructor(seed: number) {
    // 用 splitmix32 把一个种子扩成四个状态字，再空转几次，避免相近的种子开头输出相近
    let x = seed >>> 0;
    const next = (): number => {
      x = (x + 0x9e3779b9) >>> 0;
      let z = x;
      z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
      z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
      return (z ^ (z >>> 16)) >>> 0;
    };
    this.a = next();
    this.b = next();
    this.c = next();
    this.d = next();
    for (let i = 0; i < 12; i++) this.nextU32();
  }

  /** [0, 2^32) 的整数。 */
  nextU32(): number {
    const t = (((this.a + this.b) >>> 0) + this.d) >>> 0;
    this.d = (this.d + 1) >>> 0;
    this.a = this.b ^ (this.b >>> 9);
    this.b = (this.c + (this.c << 3)) >>> 0;
    this.c = ((this.c << 21) | (this.c >>> 11)) >>> 0;
    this.c = (this.c + t) >>> 0;
    return t;
  }

  /** [0, 1) 的浮点数。 */
  next(): number {
    return this.nextU32() / 4294967296;
  }

  /** [lo, hi) 的浮点数。 */
  range(lo: number, hi: number): number {
    return lo + (hi - lo) * this.next();
  }

  /** [0, n) 的整数。 */
  int(n: number): number {
    return Math.floor(this.next() * n);
  }

  /** 均值为 mean 的指数分布：泊松到达的间隔。 */
  exponential(mean: number): number {
    return -Math.log(1 - this.next()) * mean;
  }
}
