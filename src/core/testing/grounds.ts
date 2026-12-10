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

/**
 * 一条沿 x 轴的直河：宽 width、河床中心比水面低 depth（抛物线剖面），水面高程 0，岸上地面高 0。
 * 有 waterLevelAt 和 riverAt（中心线是 y = 0）。
 */
export function riverGround(width: number, depth: number): Ground {
  const half = width / 2;
  const heightAt = (_x: number, y: number): number => {
    const t = Math.min(1, Math.abs(y) / half);
    return -depth * (1 - t * t);
  };
  return {
    heightAt,
    flat: false,
    waterLevelAt: (x, y) => (heightAt(x, y) < 0 ? 0 : -Infinity),
    riverAt: (_x, y) => ({ distance: Math.abs(y), width }),
  };
}
