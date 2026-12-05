import { describe, expect, it } from 'vitest';
import { PERSON_GAIT_FLOATS, STRIDE_LENGTH, writeGait } from './gait';

function gait(speed: number, distance: number, look = 0) {
  const out = new Float32Array(PERSON_GAIT_FLOATS);
  writeGait(out, 0, look, speed, distance);
  return { phase: out[0]!, amplitude: out[1]! };
}

describe('步态', () => {
  it('站着（步速 0）时摆幅为 0：等灯、排队的人腿并拢不抖；相位只由走过的距离定', () => {
    expect(gait(0, 0).amplitude).toBe(0);
    expect(gait(0, 5).amplitude).toBe(0);
    expect(gait(0, 5).phase).toBe(gait(1, 5).phase);
  });

  it('频率跟走的距离走：一个步行周期（左右各一步）走 STRIDE_LENGTH 米，快的人相位走得快', () => {
    const a = gait(1, 0.5);
    const b = gait(1, 0.5 + STRIDE_LENGTH);
    expect(b.phase - a.phase).toBeCloseTo(Math.PI * 2, 5);
    // 同样 1 s：1 m/s 走 1 m、2 m/s 走 2 m，相位差 = 2π × 1 / 步长
    expect(gait(2, 2).phase - gait(1, 1).phase).toBeCloseTo((Math.PI * 2) / STRIDE_LENGTH, 5);
  });

  it('步速越快摆幅越大，封顶；起步后 0.4 m 内从站姿慢慢摆开', () => {
    expect(gait(1.2, 5).amplitude).toBeGreaterThan(gait(1.0, 5).amplitude);
    expect(gait(3, 5).amplitude).toBe(gait(10, 5).amplitude);
    expect(gait(1.2, 0).amplitude).toBe(0);
    expect(gait(1.2, 0.2).amplitude).toBeCloseTo(gait(1.2, 5).amplitude / 2, 5);
  });

  it('外观编号错开相位：一群人不会整齐地同手同脚', () => {
    expect(gait(1.2, 5, 0x10000).phase - gait(1.2, 5, 0).phase).toBeCloseTo((Math.PI * 2) / 0x100, 5);
  });
});
