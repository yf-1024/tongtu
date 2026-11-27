import type { Ground } from '../ground';

// 测试用的地面：证明"与地面比"的判断都经过 Ground，而不是写死 0。

/** 处处为 height 的平地（flat 为 true）：整个路网抬高 height 后，结果应与 0 高度的平地完全对应。 */
export function raisedGround(height: number): Ground {
  return { heightAt: () => height, flat: true };
}

/** 倾斜平面 z = base + gx·x + gy·y（flat 为 false，拾取走逐步查找）。 */
export function tiltedGround(base: number, gx: number, gy: number): Ground {
  return { heightAt: (x, y) => base + gx * x + gy * y, flat: false };
}

/** 起伏地面：两个方向的正弦波叠加，振幅 amplitude 米、波长 wavelength 米。 */
export function hillyGround(amplitude: number, wavelength: number): Ground {
  const k = (2 * Math.PI) / wavelength;
  return { heightAt: (x, y) => amplitude * Math.sin(k * x) * Math.cos(k * y), flat: false };
}
