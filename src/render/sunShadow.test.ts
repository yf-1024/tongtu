import { Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { LIGHT_RIGHT, LIGHT_UP, SUN_SHADOW, shadowHalf, shadowRadius, snapSunTarget } from './sunShadow';

const texelOf = (half: number, mapSize: number): number => (2 * half) / mapSize;

describe('太阳阴影', () => {
  it('中距离采样半径约 4 纹素，覆盖范围被上下限截住时反向缩放', () => {
    expect(shadowRadius(300)).toBeCloseTo(4, 6);
    expect(shadowRadius(15)).toBeLessThan(4);
    expect(shadowRadius(15)).toBeGreaterThanOrEqual(1);
    expect(shadowRadius(3000)).toBeGreaterThan(4);
    expect(shadowRadius(3000)).toBeLessThanOrEqual(6);
  });

  it('阴影范围随相机距离缩放，并限制在上下限之间', () => {
    expect(shadowHalf(300)).toBeCloseTo(270, 6);
    expect(shadowHalf(10)).toBe(40);
    expect(shadowHalf(3000)).toBe(1200);
  });

  it('目标点落在光源相机的纹素网格上，移动不超过半个纹素', () => {
    const half = 270;
    const mapSize = SUN_SHADOW.mapSize;
    const texel = texelOf(half, mapSize);
    const target = new Vector3(123.4, 5, -67.8);
    const snapped = snapSunTarget(target, half, mapSize, new Vector3());
    expect(snapped.dot(LIGHT_RIGHT) / texel).toBeCloseTo(Math.round(snapped.dot(LIGHT_RIGHT) / texel), 9);
    expect(snapped.dot(LIGHT_UP) / texel).toBeCloseTo(Math.round(snapped.dot(LIGHT_UP) / texel), 9);
    const delta = snapped.clone().sub(target);
    expect(Math.abs(delta.dot(LIGHT_RIGHT))).toBeLessThanOrEqual(texel / 2 + 1e-9);
    expect(Math.abs(delta.dot(LIGHT_UP))).toBeLessThanOrEqual(texel / 2 + 1e-9);
  });

  it('相机平移不到半个纹素时目标点不动，阴影边缘不闪', () => {
    const half = 270;
    const mapSize = SUN_SHADOW.mapSize;
    const texel = texelOf(half, mapSize);
    const base = snapSunTarget(new Vector3(123.4, 5, -67.8), half, mapSize, new Vector3());
    const moved = base.clone().addScaledVector(LIGHT_RIGHT, texel * 0.2).addScaledVector(LIGHT_UP, -texel * 0.2);
    expect(snapSunTarget(moved, half, mapSize, new Vector3()).distanceTo(base)).toBeLessThan(1e-9);
  });

  it('相机平移整数个纹素时目标点在光源空间也正好移整数个纹素，采样结果不变', () => {
    const half = 270;
    const mapSize = SUN_SHADOW.mapSize;
    const texel = texelOf(half, mapSize);
    const base = snapSunTarget(new Vector3(123.4, 5, -67.8), half, mapSize, new Vector3());
    const shifted = snapSunTarget(base.clone().addScaledVector(LIGHT_RIGHT, texel), half, mapSize, new Vector3());
    const delta = shifted.clone().sub(base);
    expect(delta.dot(LIGHT_RIGHT)).toBeCloseTo(texel, 9);
    expect(delta.dot(LIGHT_UP)).toBeCloseTo(0, 9);
  });
});
