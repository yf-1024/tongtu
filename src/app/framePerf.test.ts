import { describe, expect, it } from 'vitest';
import { FramePerf } from './framePerf';
import { Ring } from '../sim/ring';

describe('Ring', () => {
  it('分位数、占比和覆盖最旧的数据', () => {
    const r = new Ring(100);
    for (let i = 1; i <= 100; i++) r.push(i);
    expect(r.quantiles()).toEqual({ median: 51, p95: 96, p99: 100, max: 100 });
    expect(r.ratioAbove(90)).toBe(0.1);
    r.push(1000);
    expect(r.length).toBe(100);
    expect(r.quantiles().max).toBe(1000);
    expect(r.quantiles().median).toBe(52);
  });
});

describe('FramePerf', () => {
  it('分项耗时之和等于帧内耗时，move 不重复计', () => {
    let t = 0;
    const p = new FramePerf(() => t);
    p.begin();
    t += 2;
    p.lap('roads');
    t += 10;
    p.lap('sim');
    p.move('sim', 'instances', 4);
    t += 5;
    p.lap('render');
    p.end(0.02, 0.3, 120, 50000);
    const r = p.report();
    expect(r.insideMs.median).toBe(17);
    expect(r.slots.roads.median).toBe(2);
    expect(r.slots.sim.median).toBe(6);
    expect(r.slots.instances.median).toBe(4);
    expect(r.slots.render.median).toBe(5);
    expect(r.drawCalls.median).toBe(120);
    expect(r.longFrameRatio).toBe(0);
  });

  it('第一帧间隔为 0 不计入；超过 33 ms 的帧计入卡顿占比', () => {
    const p = new FramePerf(() => 0);
    for (const dt of [0, 0.016, 0.016, 0.05]) {
      p.begin();
      p.end(dt, 0, 0, 0);
    }
    const r = p.report();
    expect(r.frames).toBe(4);
    expect(r.longFrameRatio).toBeCloseTo(1 / 3);
    p.reset();
    expect(p.report().frames).toBe(0);
  });
});
