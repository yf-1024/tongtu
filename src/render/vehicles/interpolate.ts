import type { VehicleSnapshot } from './VehicleSnapshot';

// 在两份快照之间插值车辆位置（docs/modules/vehicle-render.md"插值"）。纯计算，不依赖 three，Node 可测。

/** 每辆车输出的数：x、y、z、朝向（core 坐标）。 */
export const POSE_FLOATS = 4;

/**
 * 下一帧的显示时间：按真实时间和速度档位推进，再限制在 [previous 的时间, latest 的时间]。
 * 画面因此比模拟晚一步左右，在两份快照之间平滑移动；模拟跟不上时停在 latest，不倒退。
 * previousTime 为 null（只有一份快照）时直接取 latest 的时间。
 */
export function nextDisplayTime(
  t: number,
  dt: number,
  speed: number,
  previousTime: number | null,
  latestTime: number,
): number {
  if (previousTime === null) return latestTime;
  const next = t + dt * speed;
  if (next < previousTime) return previousTime;
  if (next > latestTime) return latestTime;
  return next;
}

/** 插值比例；只有一份快照或两份时间相同时为 1。 */
export function interpolationAlpha(t: number, previousTime: number | null, latestTime: number): number {
  if (previousTime === null || latestTime <= previousTime) return 1;
  const a = (t - previousTime) / (latestTime - previousTime);
  return a < 0 ? 0 : a > 1 ? 1 : a;
}

/** 沿较小的夹角从 a 转到 b（弧度）：从 179° 到 −179° 经过 180°。 */
export function lerpAngle(a: number, b: number, alpha: number): number {
  let d = (b - a) % (2 * Math.PI);
  if (d > Math.PI) d -= 2 * Math.PI;
  else if (d < -Math.PI) d += 2 * Math.PI;
  return a + d * alpha;
}

/**
 * 按编号对应两份快照里的同一辆车并插值。散列表和输出数组都复用，只在车辆变多时按两倍扩容，每帧不分配。
 * previous 换了（快照轮换）时才重建散列表。
 */
export class VehicleInterpolator {
  /** 每辆车 POSE_FLOATS 个数，按 latest 的顺序（跳过这一帧不画的车）；只有前 count × POSE_FLOATS 个有效。 */
  poses = new Float32Array(0);
  /** 这一帧画出的每辆车的编号，与 poses 同序。 */
  ids = new Uint32Array(0);
  /** 这一帧画出的每辆车的车型（core/vehicleTypes.ts），与 ids 同序。 */
  types = new Uint8Array(0);
  count = 0;

  private keys = new Uint32Array(0);
  private slots = new Int32Array(0);
  /** 槽位写入时的轮次；与当前轮次不同的槽位视为空，重建散列表时不必清空。 */
  private stamps = new Uint32Array(0);
  private round = 0;
  private mask = 0;
  private indexed: VehicleSnapshot | null = null;

  /** 计算插值结果，写进 poses / ids / count。 */
  update(previous: VehicleSnapshot | null, latest: VehicleSnapshot, alpha: number): void {
    const n = latest.count;
    if (this.ids.length < n) {
      const cap = growTo(this.ids.length, n);
      this.ids = new Uint32Array(cap);
      this.types = new Uint8Array(cap);
      this.poses = new Float32Array(cap * POSE_FLOATS);
    }
    const usePrevious = previous !== null && alpha < 1;
    if (usePrevious && previous !== this.indexed) this.index(previous);
    const out = this.poses;
    let m = 0;
    for (let k = 0; k < n; k++) {
      const id = latest.id(k);
      const j = usePrevious ? this.find(id) : -1;
      // 刚驶入的车（previous 里没有）在 α < 1 时不画：前车还画在插值位置，它的最新位置会压在前车身上
      if (usePrevious && j < 0) continue;
      this.ids[m] = id;
      this.types[m] = latest.type(k);
      const o = m * POSE_FLOATS;
      m++;
      if (j < 0) {
        out[o] = latest.x(k);
        out[o + 1] = latest.y(k);
        out[o + 2] = latest.z(k);
        out[o + 3] = latest.heading(k);
      } else {
        const p = previous!;
        out[o] = p.x(j) + (latest.x(k) - p.x(j)) * alpha;
        out[o + 1] = p.y(j) + (latest.y(k) - p.y(j)) * alpha;
        out[o + 2] = p.z(j) + (latest.z(k) - p.z(j)) * alpha;
        out[o + 3] = lerpAngle(p.heading(j), latest.heading(k), alpha);
      }
    }
    this.count = m;
  }

  /** 为 previous 建编号 → 序号的散列表（开放寻址，容量至少是车辆数的两倍）。 */
  private index(previous: VehicleSnapshot): void {
    this.indexed = previous;
    const n = previous.count;
    if (this.keys.length < n * 2) {
      const cap = growTo(this.keys.length, n * 2);
      this.keys = new Uint32Array(cap);
      this.slots = new Int32Array(cap);
      this.stamps = new Uint32Array(cap);
      this.round = 0;
      this.mask = cap - 1;
    }
    this.round++;
    if (this.round === 0xffffffff) {
      this.stamps.fill(0);
      this.round = 1;
    }
    for (let j = 0; j < n; j++) {
      const id = previous.id(j);
      let h = hash(id) & this.mask;
      while (this.stamps[h] === this.round) h = (h + 1) & this.mask;
      this.stamps[h] = this.round;
      this.keys[h] = id;
      this.slots[h] = j;
    }
  }

  private find(id: number): number {
    if (this.mask === 0) return -1;
    let h = hash(id) & this.mask;
    while (this.stamps[h] === this.round) {
      if (this.keys[h] === id) return this.slots[h]!;
      h = (h + 1) & this.mask;
    }
    return -1;
  }
}

/** 不小于 need 的容量：从 current（至少 64）起按两倍增加，结果是 2 的幂。 */
function growTo(current: number, need: number): number {
  let cap = Math.max(64, current);
  while (cap < need) cap *= 2;
  return cap;
}

/** 编号是递增的整数，散开后再取低位，避免连续编号挤在相邻槽位。 */
function hash(id: number): number {
  return Math.imul(id ^ (id >>> 16), 0x45d9f3b) >>> 0;
}
