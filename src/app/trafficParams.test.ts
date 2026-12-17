import { describe, expect, it } from 'vitest';
import { readTrafficParams } from './TrafficSim';
import { parseCamera } from './worldSource';

describe('模拟的 URL 参数', () => {
  it('?junction=priority 打开主干路优先，不写时用模拟配置的默认值（先到先走）', () => {
    expect(readTrafficParams('?junction=priority').junctionRule).toBe('priority');
    expect(readTrafficParams('').junctionRule).toBeNull();
    expect(readTrafficParams('?junction=other&seed=3')).toMatchObject({ junctionRule: null, seed: 3 });
  });

  it('?signals=off 让自动装的信号灯不生效，其他值和不写时生效', () => {
    expect(readTrafficParams('?signals=off').autoSignals).toBe(false);
    expect(readTrafficParams('').autoSignals).toBe(true);
    expect(readTrafficParams('?signals=on').autoSignals).toBe(true);
  });

  it('?pedestrians=off 不考虑行人，其他值和不写时考虑', () => {
    expect(readTrafficParams('?pedestrians=off').pedestrians).toBe(false);
    expect(readTrafficParams('').pedestrians).toBe(true);
  });

  it('&walk= 设本次的步行倍数，0～5 之外和不写时为 null', () => {
    expect(readTrafficParams('?walk=0').walk).toBe(0);
    expect(readTrafficParams('?walk=1.5').walk).toBe(1.5);
    expect(readTrafficParams('?walk=6').walk).toBeNull();
    expect(readTrafficParams('?walk=').walk).toBeNull();
    expect(readTrafficParams('').walk).toBeNull();
  });

  it('?clock=7:30 指定开局时刻，格式不对和不写时为 null', () => {
    expect(readTrafficParams('?clock=7:30').clock).toBe(7 * 3600 + 30 * 60);
    expect(readTrafficParams('?clock=7').clock).toBeNull();
    expect(readTrafficParams('').clock).toBeNull();
  });
});

describe('?camera= 镜头参数', () => {
  it('x,y 用默认半径 60，x,y,radius 用写的半径，允许负数和小数', () => {
    expect(parseCamera('?camera=10,-20')).toEqual({ x: 10, y: -20, radius: 60 });
    expect(parseCamera('?scene=cross&camera=-5.5,3,25')).toEqual({ x: -5.5, y: 3, radius: 25 });
  });

  it('没写、格式不对、半径不大于 0 时为 null', () => {
    expect(parseCamera('')).toBeNull();
    expect(parseCamera('?camera=1')).toBeNull();
    expect(parseCamera('?camera=1,2,3,4')).toBeNull();
    expect(parseCamera('?camera=a,2')).toBeNull();
    expect(parseCamera('?camera=1,,5')).toBeNull();
    expect(parseCamera('?camera=1,2,0')).toBeNull();
  });
});
