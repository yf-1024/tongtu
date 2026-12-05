// 行人的步态（docs/modules/pedestrians.md"画面"）：纯计算，不依赖 three。
// 相位按已走的距离算：一个完整步行周期（左右腿各迈一步）走 STRIDE 米；走得越快，同样时间里走过的距离越多，摆得也越快。
// 摆幅随步速加大；停下时摆幅回到 0，腿并拢站着。

/** 一个完整步行周期走过的距离（米）：左右腿各迈一步。 */
export const STRIDE_LENGTH = 1.4;
/** 摆幅（弧度）每 1 m/s 步速增加多少。 */
const SWING_PER_SPEED = 0.26;
/** 摆幅上限（弧度）。 */
const SWING_MAX = 0.42;
/** 起步后走这么多米达到全幅（米）：刚迈第一步时从站姿慢慢摆开，起脚不跳。 */
const SWING_RAMP = 0.4;

/** 每个人的步态占几个数：相位（弧度）、摆幅（弧度）。 */
export const PERSON_GAIT_FLOATS = 2;

/**
 * 按外观编号错开相位：同一个路口的人群步频相同，相位不同才不会整齐地同手同脚。
 * 用高 8 位，与摆位用的横向、排队错位（低 16 位）分开。
 */
function phaseOffset(look: number): number {
  return (((look >>> 16) & 0xff) / 0x100) * Math.PI * 2;
}

/**
 * 把某人此刻的步态写进 out[o]、out[o+1]：相位（弧度）和摆幅（弧度）。
 * speed 是本人的步速（m/s），distance 是他从起步、或走上当前这条边起已走的距离（米）。
 * 站着（speed ≤ 0）或还没迈出第一步（distance ≤ 0）时摆幅为 0，腿并拢；相位只由距离决定，停住就不再变。
 */
export function writeGait(out: Float32Array, o: number, look: number, speed: number, distance: number): void {
  out[o] = (Math.max(0, distance) / STRIDE_LENGTH) * Math.PI * 2 + phaseOffset(look);
  out[o + 1] = Math.min(Math.max(0, speed) * SWING_PER_SPEED, SWING_MAX) * Math.min(1, Math.max(0, distance) / SWING_RAMP);
}
