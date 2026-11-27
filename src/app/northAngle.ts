/** 朝向变化超过这个角度（弧度，约 0.5°）才推给界面；镜头不转时界面不重渲染。 */
export const NORTH_ANGLE_STEP = (0.5 * Math.PI) / 180;

/** 指北针朝向的推送判断：每帧调用，与上次推送的角度相差超过 NORTH_ANGLE_STEP 时返回新角度，否则返回 null。 */
export class NorthAnglePush {
  private last: number | null = null;

  frame(angle: number): number | null {
    if (this.last !== null && Math.abs(angleDifference(angle, this.last)) <= NORTH_ANGLE_STEP) return null;
    this.last = angle;
    return angle;
  }
}

/** a − b 折算到 −π ~ π：179° 和 −179° 只差 2°。 */
function angleDifference(a: number, b: number): number {
  const turn = 2 * Math.PI;
  const d = (a - b) % turn;
  return d > Math.PI ? d - turn : d < -Math.PI ? d + turn : d;
}
