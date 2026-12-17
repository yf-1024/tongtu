import { describe, expect, it } from 'vitest';
import { UndoStack } from '../commands/UndoStack';
import { GeometryCache } from '../geometry/GeometryCache';
import { planAddRoad, planRemoveSegment } from '../network/operations';
import { RoadNetwork } from '../network/RoadNetwork';
import type { AddRoadRequest } from '../network/operations';
import { BUILTIN_CROSS_SECTIONS } from '../network/crossSections';
import { mulberry32, randomRequest } from '../testing/fuzz';
import { roadRequest, v } from '../testing/scenarios';
import { ACCEPT } from '../testing/tier';
import { BlockCache, computeBlocks } from './BlockCache';
import { checkBlockInvariants, checkBlocksClearOfRoads } from './invariants';

// 随机修路、删路、撤销、重做：每一步的增量结果都必须与全量重算逐字段相同，
// 事件描述的变化必须恰好把上一步的结果变成这一步的结果，所有街坊满足不变量。

// 快速路平交有建议、高速公路平交被拒，都不当地面道路选
const GROUND_SECTIONS = BUILTIN_CROSS_SECTIONS.filter((c) => c.roadClass !== 'expressway' && c.roadClass !== 'highway' && c.roadClass !== 'ramp');
const NARROW_SECTIONS = GROUND_SECTIONS.filter((c) => c.roadClass === 'local' || c.roadClass === 'collector');
const LATTICE_SPACING = 128;

/**
 * 偏向围合出街坊的随机修路：端点取格点（容易与已有道路相交、首尾相接），
 * 夹杂弯道、宽窄不同的道路、断头路、高架，以及落在格子中间的短路（容易成为孤岛）。
 * 路口每条臂最多用路段长的 45%，格点太密或主干路太多时修路常因路口放不下被拒绝，围不出足够的街坊。
 * 转角路缘弧按 GB 50647 取半径后，两条 arterial-4board-8 正交的路口每条臂要 43 m，路段至少约 96 m，斜交更长，
 * 所以格点间距取 128 m，一半的地面道路只从支路和次干路里选。
 */
function blockyRequest(net: RoadNetwork, rnd: () => number): AddRoadRequest {
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;
  const lattice = () => (Math.floor(rnd() * 7) - 3) * LATTICE_SPACING;
  if (rnd() < 0.12) {
    const c = v(lattice() + LATTICE_SPACING / 2, lattice() + LATTICE_SPACING / 2);
    const ang = rnd() * Math.PI * 2;
    const half = 10 + rnd() * 6;
    return roadRequest(net, v(c.x - Math.cos(ang) * half, c.y - Math.sin(ang) * half), v(c.x + Math.cos(ang) * half, c.y + Math.sin(ang) * half), {
      cs: 'local-2',
    });
  }
  const elevated = rnd() < 0.1;
  const z = elevated ? 8 : 0;
  const a = v(lattice(), lattice());
  let b = v(lattice(), lattice());
  if (rnd() < 0.7) b = rnd() < 0.5 ? v(a.x, b.y) : v(b.x, a.y);
  const curved = rnd() < 0.2;
  const k = (rnd() * 2 - 1) * 0.4;
  const control = curved ? v((a.x + b.x) / 2 + (b.y - a.y) * k, (a.y + b.y) / 2 - (b.x - a.x) * k) : undefined;
  const cs = elevated ? 'expressway-6' : pick(rnd() < 0.5 ? NARROW_SECTIONS : GROUND_SECTIONS).id;
  return roadRequest(net, a, b, { cs, z0: z, z1: z, ...(control ? { control } : {}) });
}

describe('街坊识别（模糊测试）', () => {
  const totals = { blocks: 0, holes: 0, steps: 0 };
  for (const seed of ACCEPT ? [1, 2, 3, 2024] : [2024]) {
    it(`种子 ${seed}：增量 = 全量，事件准确，不变量成立`, () => {
      const rnd = mulberry32(seed);
      const net = new RoadNetwork();
      const undo = new UndoStack(net);
      const geo = new GeometryCache(net);
      const cache = new BlockCache(net, geo);

      // 只靠事件维护的镜像：key → 街坊的 JSON
      const mirror = new Map<string, string>();
      cache.events.on('change', (e) => {
        for (const k of e.removed) {
          expect(mirror.has(k)).toBe(true);
          mirror.delete(k);
        }
        for (const k of e.added) {
          expect(mirror.has(k)).toBe(false);
          mirror.set(k, JSON.stringify(cache.getBlock(k)));
        }
        for (const k of e.changed) {
          const now = JSON.stringify(cache.getBlock(k));
          expect(mirror.get(k)).not.toBe(now);
          mirror.set(k, now);
        }
      });

      let maxBlocks = 0;
      let maxHoles = 0;
      const check = (what: string) => {
        const inc = cache.blocks();
        const full = computeBlocks(net, geo);
        expect(inc, `${what}：增量与全量不同`).toEqual(full);
        const errs = [...checkBlockInvariants(net, inc), ...checkBlocksClearOfRoads(net, geo, inc)];
        if (errs.length) throw new Error(`${what}：${errs.slice(0, 5).join('；')}`);
        expect(new Map(inc.map((b) => [b.key, JSON.stringify(b)])), `${what}：事件镜像不一致`).toEqual(mirror);
        maxBlocks = Math.max(maxBlocks, inc.length);
        for (const b of inc) maxHoles = Math.max(maxHoles, b.holes.length);
      };

      let steps = 0;
      // 日常档只走 50 步：增量维护另有确定性测试锁住（blocks.test.ts 的变更事件、ramps.test.ts 的增量更新），
      // 这里只看随机组合下的回归；验收档 10 个种子各 200 步
      for (let i = 0; i < (ACCEPT ? 200 : 50); i++) {
        const r = planAddRoad(net, rnd() < 0.7 ? blockyRequest(net, rnd) : randomRequest(net, rnd, 250));
        if (!r.ok) continue;
        undo.execute('修路', r.changeset);
        steps++;
        check(`第 ${i} 次修路后`);
        if (rnd() < 0.25 && net.segmentCount > 0) {
          const ids = net.segmentIds();
          const rm = planRemoveSegment(net, ids[Math.floor(rnd() * ids.length)]!);
          if (rm.ok) {
            undo.execute('删除', rm.changeset);
            steps++;
            check(`第 ${i} 次删路后`);
          }
        }
      }
      expect(steps).toBeGreaterThan(15);
      totals.blocks += maxBlocks;
      totals.holes += maxHoles;
      totals.steps += steps;

      // 增量的几何缓存 + 增量的街坊 = 全新的几何缓存 + 全量街坊
      expect(cache.blocks()).toEqual(computeBlocks(net, new GeometryCache(net)));

      // 全部撤销再全部重做：每一步都检查
      for (let k = 0; k < steps; k++) {
        undo.undo();
        check(`撤销第 ${k} 步后`);
      }
      expect(cache.size).toBe(0);
      for (let k = 0; k < steps; k++) {
        undo.redo();
        check(`重做第 ${k} 步后`);
      }
    }, 120000);
  }

  // 阈值按种子 1、2、3、2024 合计定
  it.runIf(ACCEPT)('随机路网确实围合出了足够多的街坊和洞（否则上面的检查没有意义）', () => {
    expect(totals.steps).toBeGreaterThan(150);
    // 四个种子的实测下限（格点间距 128 m；96 m 时转角半径按规范取值后只有 21 个）
    expect(totals.blocks).toBeGreaterThan(10);
    expect(totals.holes).toBeGreaterThan(0);
  });
});
