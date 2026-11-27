import { Group, type InstancedMesh } from 'three';
import { describe, expect, it } from 'vitest';
import { GeometryCache } from '../../core/geometry/GeometryCache';
import { pedestrianLight } from '../../core/geometry/pedestrianSignal';
import type { SignalState } from '../../core/geometry/signalState';
import { junctionOf } from '../../core/testing/junctions';
import { displayedControl } from './displayControl';
import { PedestrianLights } from './PedestrianLights';

// 实例颜色的最大分量：亮灯接近 1，暗灯不到 0.1
function lit(mesh: InstancedMesh, i: number): boolean {
  const c = mesh.instanceColor!.array;
  return Math.max(c[i * 3]!, c[i * 3 + 1]!, c[i * 3 + 2]!) > 0.5;
}

function setup() {
  const { net, j } = junctionOf('cross');
  const cache = new GeometryCache(net);
  const control = displayedControl(j, true);
  if (control?.kind !== 'signal') throw new Error('cross 场景应显示为信号控制');
  const parent = new Group();
  const lights = new PedestrianLights(parent);
  lights.update(cache, true, true);
  const mesh = (name: string) => parent.getObjectByName(name) as InstancedMesh;
  const bands = cache.getCrossingBands(j.nodeId).filter((_, i) => cache.getCrosswalks(j.nodeId)[i]!.flow > 0);
  return { j, plan: control.plan, lights, parent, red: mesh('pedestrian-light-red'), green: mesh('pedestrian-light-green'), bands };
}

describe('行人灯头的灯色', () => {
  it('每个相位和阶段的红灯、绿灯与 pedestrianLight 一致，红绿不同时亮', () => {
    const { j, plan, lights, red, green, bands } = setup();
    expect(lights.heads).toBe(bands.length * 2);
    for (let phase = 0; phase < plan.phases.length; phase++) {
      for (const stage of ['green', 'yellow', 'allRed'] as const) {
        const state: SignalState = { phase, stage, elapsed: 0 };
        // time 0.1：绿闪处在亮的半秒
        lights.refresh(() => state, 0.1);
        bands.forEach((b, k) => {
          const light = pedestrianLight(j.movements, plan, state, b.segmentId);
          for (const i of [2 * k, 2 * k + 1]) {
            expect(lit(red, i)).toBe(light === 'red');
            expect(lit(green, i)).toBe(light !== 'red');
          }
        });
      }
    }
  });

  it('绿闪每秒一次、亮暗各半秒；关掉行人时不画灯头', () => {
    const { j, plan, lights, red, green, bands } = setup();
    let found = false;
    for (let phase = 0; phase < plan.phases.length && !found; phase++) {
      const state: SignalState = { phase, stage: 'yellow', elapsed: 0 };
      const k = bands.findIndex((b) => pedestrianLight(j.movements, plan, state, b.segmentId) === 'flash');
      if (k < 0) continue;
      found = true;
      for (const [time, on] of [[10.1, true], [10.6, false], [11.2, true], [11.7, false]] as const) {
        lights.refresh(() => state, time);
        expect(lit(green, 2 * k), `t = ${time}`).toBe(on);
        expect(lit(red, 2 * k)).toBe(false);
      }
    }
    expect(found).toBe(true);
    const parent = new Group();
    const off = new PedestrianLights(parent);
    off.update(new GeometryCache(junctionOf('cross').net), true, false);
    expect(off.heads).toBe(0);
    expect(parent.getObjectByName('pedestrian-light-red')).toBeUndefined();
  });
});
