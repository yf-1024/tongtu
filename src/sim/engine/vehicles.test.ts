import { describe, expect, it } from 'vitest';
import { VEHICLE_BIKE, VEHICLE_TRUCK } from '../../core/vehicleTypes';
import { Random } from './random';
import { RoutePool } from './routing/routePool';
import { VehicleStore } from './vehicles';

describe('车辆存储', () => {
  it('容量按两倍增长，已有数据保留', () => {
    const st = new VehicleStore(2);
    const slots = [st.add(), st.add(), st.add()];
    expect(slots).toEqual([0, 1, 2]);
    expect(st.capacity).toBe(4);
    st.s[0] = 12.5;
    st.add();
    st.add();
    expect(st.capacity).toBe(8);
    expect(st.s[0]).toBe(12.5);
    expect(st.count).toBe(5);
  });

  it('删除的槽位进空闲表复用，编号不复用', () => {
    const st = new VehicleStore(4);
    const a = st.add();
    const b = st.add();
    const idB = st.id[b]!;
    st.remove(b);
    expect(st.alive[b]).toBe(0);
    const c = st.add();
    expect(c).toBe(b);
    expect(st.id[c]).not.toBe(idB);
    expect(st.highWater).toBe(2);
    expect(st.count).toBe(2);
    expect(() => st.remove(5)).toThrow();
    st.remove(a);
    expect(st.count).toBe(1);
  });

  it('机动车数只数机动车，不含自行车，随添加和移除维护', () => {
    const st = new VehicleStore(4);
    const car = st.add();
    st.add(VEHICLE_BIKE);
    expect(st.count).toBe(2);
    expect(st.motorCount).toBe(1);
    st.remove(car);
    expect(st.motorCount).toBe(0);
    st.add(VEHICLE_BIKE);
    expect(st.motorCount).toBe(0);
    st.add(VEHICLE_TRUCK);
    expect(st.motorCount).toBe(1);
    expect(st.count).toBe(3);
  });
});

describe('路线池', () => {
  it('原地覆盖、追加和压紧后，每辆车的路线不变', () => {
    const st = new VehicleStore(8);
    // 每块 16 个数
    const pool = new RoutePool(4);
    const rng = new Random(3);
    const expected = new Map<number, number[]>();
    const slots = [st.add(), st.add(), st.add(), st.add()];
    for (let round = 0; round < 200; round++) {
      const slot = slots[rng.int(slots.length)]!;
      const len = 1 + rng.int(12);
      const route = Int32Array.from({ length: len }, () => rng.int(1000));
      pool.assign(st, slot, route, len);
      expected.set(slot, Array.from(route));
      for (const [s, r] of expected) {
        expect(Array.from({ length: st.routeLength[s]! }, (_, i) => pool.get(st.routeStart[s]!, i))).toEqual(r);
        // 一条路线只放在一块里
        expect((st.routeStart[s]! & 15) + st.routeLength[s]!).toBeLessThanOrEqual(16);
      }
    }
    // 只放了 4 条最长 12 的路线，压紧后总容量不会无限增长：不超过在用量（最多 48）的两倍加一块
    expect(pool.capacity).toBeLessThanOrEqual(2 * 48 + 16);
  });
});

describe('路线池（多辆车反复换路线）', () => {
  it('总容量不超过在用量峰值的两倍加一块，路线内容不变', () => {
    const st = new VehicleStore(8);
    // 每块 256 个数
    const pool = new RoutePool(8);
    const rng = new Random(5);
    const expected = new Map<number, number[]>();
    const slots = Array.from({ length: 200 }, () => st.add());
    let peak = 0;
    for (let round = 0; round < 5000; round++) {
      const slot = slots[rng.int(slots.length)]!;
      if (rng.next() < 0.2) {
        pool.release(st, slot);
        expected.delete(slot);
      } else {
        const len = 1 + rng.int(40);
        const route = Int32Array.from({ length: len }, () => rng.int(1000));
        pool.assign(st, slot, route, len);
        expected.set(slot, Array.from(route));
      }
      let live = 0;
      for (const r of expected.values()) live += r.length;
      peak = Math.max(peak, live);
      expect(pool.capacity).toBeLessThanOrEqual(2 * peak + 256);
    }
    for (const [s, r] of expected) expect(Array.from({ length: st.routeLength[s]! }, (_, i) => pool.get(st.routeStart[s]!, i))).toEqual(r);
  });
});

describe('随机数', () => {
  it('同样的种子得到同样的序列，不同种子不同', () => {
    const a = new Random(42);
    const b = new Random(42);
    const c = new Random(43);
    const xa = Array.from({ length: 5 }, () => a.next());
    expect(Array.from({ length: 5 }, () => b.next())).toEqual(xa);
    expect(Array.from({ length: 5 }, () => c.next())).not.toEqual(xa);
    for (const x of xa) expect(x >= 0 && x < 1).toBe(true);
  });
});
