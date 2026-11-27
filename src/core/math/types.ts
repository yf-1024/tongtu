/**
 * 地面平面坐标，单位米。x 向东，y 向北。
 * 右手系：从上往下看，逆时针旋转为正角度。
 */
export interface Vec2 {
  readonly x: number;
  readonly y: number;
}

/**
 * 世界坐标，单位米。x、y 同 Vec2，z 为高程（向上，绝对高度；该处地面高度由 src/core/ground.ts 的 Ground 给出）。
 * core 层只用这套坐标；转换到 Three.js 只能经过 src/render/coords.ts。
 */
export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}
