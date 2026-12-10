// 地形生成用的确定性噪声：只用整数哈希、加减乘除和 Math.floor，各浏览器逐位相同。

/** 无符号 32 位整数哈希，结果除以 2^32 得 [0, 1)。 */
export function hash01(ix: number, iy: number, seed: number): number {
  let z = (Math.imul(ix, 0x27d4eb2d) ^ Math.imul(iy, 0x165667b1) ^ seed) >>> 0;
  z = Math.imul(z ^ (z >>> 15), 0x85ebca6b);
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
  z = (z ^ (z >>> 16)) >>> 0;
  return z / 4294967296;
}

/** 一层值噪声，格点值用哈希、格内做平滑插值，结果在 [0, 1)。u、v 非负。 */
export function valueNoise(u: number, v: number, seed: number): number {
  const iu = Math.floor(u);
  const iv = Math.floor(v);
  const fu = u - iu;
  const fv = v - iv;
  const su = fu * fu * (3 - 2 * fu);
  const sv = fv * fv * (3 - 2 * fv);
  const a = hash01(iu, iv, seed);
  const b = hash01(iu + 1, iv, seed);
  const c = hash01(iu, iv + 1, seed);
  const d = hash01(iu + 1, iv + 1, seed);
  const top = a + su * (b - a);
  const bottom = c + su * (d - c);
  return top + sv * (bottom - top);
}
