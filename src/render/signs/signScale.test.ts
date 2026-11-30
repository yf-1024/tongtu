import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import {
  SIGN_FULL_DISTANCE,
  SPEED_LIMIT_NEAR,
  SPEED_LIMIT_SCREEN_SIZE,
  TURN_BAN_SIGN_MIN,
  TURN_BAN_SIGN_SIZE,
  orbitDistanceOf,
  recordOrbitDistance,
  speedLimitScreenSize,
  turnBanSignSize,
} from './signScale';

describe('标志随镜头距离的大小', () => {
  it('默认距离及更远时与原来一样', () => {
    for (const d of [SIGN_FULL_DISTANCE, 1000, 3000]) {
      expect(turnBanSignSize(d)).toBe(TURN_BAN_SIGN_SIZE);
      expect(speedLimitScreenSize(d)).toBe(SPEED_LIMIT_SCREEN_SIZE);
    }
  });

  it('拉近时缩小，禁行圆牌最小接近实物；两者连续', () => {
    let prevBan = Infinity;
    let prevSpeed = SPEED_LIMIT_SCREEN_SIZE * SIGN_FULL_DISTANCE;
    for (let d = SIGN_FULL_DISTANCE; d >= 15; d -= 0.5) {
      const ban = turnBanSignSize(d);
      const speedWorld = speedLimitScreenSize(d) * d;
      expect(ban).toBeLessThanOrEqual(prevBan);
      expect(ban).toBeGreaterThanOrEqual(TURN_BAN_SIGN_MIN);
      expect(Math.abs(speedWorld - prevSpeed)).toBeLessThan(0.1);
      expect(speedWorld).toBeLessThanOrEqual(prevSpeed + 1e-9);
      // 近处限速标志不比禁行圆牌大
      if (d <= SPEED_LIMIT_NEAR) expect(speedWorld).toBeLessThanOrEqual(ban + 1e-9);
      prevBan = ban;
      prevSpeed = speedWorld;
    }
    expect(turnBanSignSize(15)).toBe(TURN_BAN_SIGN_MIN);
  });

  it('从相机推出的镜头距离', () => {
    const cam = new PerspectiveCamera(45, 1, 0.5, 30000);
    const pitch = (50 * Math.PI) / 180;
    const target = new Vector3(120, 0, -40);
    cam.position.set(target.x, 250 * Math.sin(pitch), target.z + 250 * Math.cos(pitch));
    cam.lookAt(target);
    cam.updateMatrixWorld();
    expect(orbitDistanceOf(cam)).toBeCloseTo(250, 6);
  });

  it('目标点在高处时用记下的镜头距离，不按相机高度推', () => {
    const cam = new PerspectiveCamera(45, 1, 0.5, 30000);
    const pitch = (50 * Math.PI) / 180;
    // 目标点在 200 m 高的山上：相机高度 200 + 250·sin
    const target = new Vector3(0, 200, 0);
    cam.position.set(0, target.y + 250 * Math.sin(pitch), 250 * Math.cos(pitch));
    cam.lookAt(target);
    cam.updateMatrixWorld();
    expect(orbitDistanceOf(cam)).toBeGreaterThan(400);
    recordOrbitDistance(cam, 250);
    expect(orbitDistanceOf(cam)).toBe(250);
  });
});
