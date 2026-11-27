import { describe, expect, it } from 'vitest';
import {
  GESTURE_GAP_MS,
  PINCH_ZOOM_MAX_PX,
  type WheelDevice,
  type WheelMemory,
  type WheelSample,
  detectWheelDevice,
  wheelAction,
} from './wheelInput';

function sample(deltaX: number, deltaY: number, time: number, extra: Partial<WheelSample> = {}): WheelSample {
  return { deltaX, deltaY, deltaMode: 0, ctrlKey: false, time, ...extra };
}

/** 依次识别一串事件，返回每个事件的判断。 */
function detectAll(samples: readonly WheelSample[]): WheelDevice[] {
  let memory: WheelMemory | null = null;
  return samples.map((s) => {
    const device = detectWheelDevice(s, memory);
    memory = { device, time: s.time };
    return device;
  });
}

describe('滚轮来源识别', () => {
  it('按行滚动（deltaMode 为 1）判为鼠标', () => {
    expect(detectWheelDevice(sample(0, 3, 0, { deltaMode: 1 }), null)).toBe('mouse');
  });

  it('像素模式下整数大步长、没有 deltaX 的判为鼠标', () => {
    expect(detectWheelDevice(sample(0, 100, 0), null)).toBe('mouse');
    expect(detectWheelDevice(sample(0, -120, 0), null)).toBe('mouse');
  });

  it('带 deltaX、或数值是小数、或数值小的判为触控板', () => {
    expect(detectWheelDevice(sample(2, 0, 0), null)).toBe('trackpad');
    expect(detectWheelDevice(sample(0, 3.5, 0), null)).toBe('trackpad');
    expect(detectWheelDevice(sample(0, 4, 0), null)).toBe('trackpad');
  });

  it('触控板的连续事件整段判为触控板，中途出现像鼠标的大整数也不切换', () => {
    const events = [sample(0.5, 2, 0), sample(1, 6, 16), sample(0, 60, 32), sample(0, 100, 48), sample(0, 12, 64)];
    expect(detectAll(events)).toEqual(['trackpad', 'trackpad', 'trackpad', 'trackpad', 'trackpad']);
  });

  it('鼠标快速连滚整段判为鼠标，中途出现小数值也不切换', () => {
    const events = [sample(0, 100, 0), sample(0, 100, 40), sample(0, 4, 80), sample(0, 100, 120)];
    expect(detectAll(events)).toEqual(['mouse', 'mouse', 'mouse', 'mouse']);
  });

  it('间隔超过一次手势后重新判断', () => {
    const events = [sample(0, 100, 0), sample(1, 3, GESTURE_GAP_MS + 1)];
    expect(detectAll(events)).toEqual(['mouse', 'trackpad']);
  });

  it('按行滚动即使在触控板手势中也判为鼠标', () => {
    expect(detectWheelDevice(sample(0, 3, 10, { deltaMode: 1 }), { device: 'trackpad', time: 0 })).toBe('mouse');
  });
});

describe('滚轮 → 相机操作', () => {
  const ev = (deltaX: number, deltaY: number, mods: { ctrlKey?: boolean; altKey?: boolean; deltaMode?: number } = {}) => ({
    deltaX,
    deltaY,
    deltaMode: mods.deltaMode ?? 0,
    ctrlKey: mods.ctrlKey ?? false,
    altKey: mods.altKey ?? false,
  });

  it('带 ctrlKey 的判为捏合缩放，不论来源；放大量按比例放大并有上限', () => {
    const a = wheelAction(ev(0, -3, { ctrlKey: true }), 'trackpad');
    const b = wheelAction(ev(0, -3, { ctrlKey: true }), 'mouse');
    expect(a.kind).toBe('zoom');
    expect(b).toEqual(a);
    if (a.kind === 'zoom') expect(a.deltaPx).toBeLessThan(-3);
    const big = wheelAction(ev(0, 100, { ctrlKey: true }), 'mouse');
    expect(big).toEqual({ kind: 'zoom', deltaPx: PINCH_ZOOM_MAX_PX });
  });

  it('鼠标滚轮缩放，按行滚动换算成像素', () => {
    expect(wheelAction(ev(0, 100), 'mouse')).toEqual({ kind: 'zoom', deltaPx: 100 });
    expect(wheelAction(ev(0, 3, { deltaMode: 1 }), 'mouse')).toEqual({ kind: 'zoom', deltaPx: 99 });
  });

  it('触控板双指滑动平移，方向与手指移动方向一致（与滚动方向相反）', () => {
    expect(wheelAction(ev(5, -8), 'trackpad')).toEqual({ kind: 'pan', dx: -5, dy: 8 });
  });

  it('按住 Alt 的触控板双指滑动旋转、俯仰', () => {
    expect(wheelAction(ev(5, -8, { altKey: true }), 'trackpad')).toEqual({ kind: 'rotate', dx: -5, dy: 8 });
  });

  it('鼠标滚轮按住 Alt 仍是缩放', () => {
    expect(wheelAction(ev(0, 100, { altKey: true }), 'mouse')).toEqual({ kind: 'zoom', deltaPx: 100 });
  });
});
