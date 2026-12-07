import { describe, expect, it } from 'vitest';
import { UndoStack } from './commands/UndoStack';
import { GeometryCache } from './geometry/GeometryCache';
import { checkGeometryInvariants } from './geometry/invariants';
import { planAddRoad, planRemoveSegment } from './network/operations';
import { mulberry32, randomRequest } from './testing/fuzz';
import { ACCEPT } from './testing/tier';
import { RoadNetwork } from './network/RoadNetwork';
import { validateNetwork } from './network/validate';

// 随机修路：规划接受的每一次修改都必须让路网保持合法、几何不变量全部成立。
// 这能发现"规划校验放过了几何处理不了的情况"一类的隐蔽 bug。

describe('随机修路（模糊测试）', () => {
  for (const seed of ACCEPT ? [1, 2] : [2]) {
    it(`种子 ${seed}：每次接受的修改都保持路网合法、几何不变量成立`, () => {
      const rnd = mulberry32(seed);
      const net = new RoadNetwork();
      const undo = new UndoStack(net);
      const cache = new GeometryCache(net);
      let accepted = 0;
      const snapshots: string[] = [JSON.stringify(net.contentJSON())];
      for (let i = 0; i < 120; i++) {
        const req = randomRequest(net, rnd);
        const r = planAddRoad(net, req);
        if (!r.ok) continue;
        const degradedBefore = new Set(net.nodeIds().filter((id) => cache.getJunction(id)!.degraded));
        undo.execute('修路', r.changeset);
        // 修路不能产生新的退化路口（退化只允许由删除路段产生）
        for (const id of net.nodeIds()) {
          if (cache.getJunction(id)!.degraded && !degradedBefore.has(id)) throw new Error(`第 ${i} 次修路产生了退化路口 ${id}`);
        }
        accepted++;
        snapshots.push(JSON.stringify(net.contentJSON()));
        const v = validateNetwork(net);
        if (v.length) throw new Error(`第 ${i} 次（${JSON.stringify(req)}）后路网不合法：${v.join('；')}`);
        const g = checkGeometryInvariants(net, cache, { allowDegraded: true });
        if (g.length) throw new Error(`第 ${i} 次（${JSON.stringify(req)}）后几何不变量失败：${g.slice(0, 5).join('；')}`);
        // 偶尔删一条路
        if (rnd() < 0.1 && net.segmentCount > 0) {
          const ids = net.segmentIds();
          const rm = planRemoveSegment(net, ids[Math.floor(rnd() * ids.length)]!);
          if (rm.ok) {
            undo.execute('删除', rm.changeset);
            snapshots.push(JSON.stringify(net.contentJSON()));
            expect(validateNetwork(net)).toEqual([]);
          }
        }
      }
      expect(accepted).toBeGreaterThan(15);
      // 增量缓存 = 全量重算
      const fresh = new GeometryCache(net);
      for (const id of net.segmentIds()) expect(cache.getSegment(id)).toEqual(fresh.getSegment(id));
      for (const id of net.nodeIds()) expect(cache.getJunction(id)).toEqual(fresh.getJunction(id));
      // 全部撤销、全部重做，每一步 JSON 都与当时完全相同
      const peakNode = net.peekNextNodeId();
      const peakSeg = net.peekNextSegmentId();
      for (let k = snapshots.length - 2; k >= 0; k--) {
        undo.undo();
        expect(JSON.stringify(net.contentJSON())).toBe(snapshots[k]);
        // 撤销不回退 id 计数器
        expect(net.peekNextNodeId()).toBe(peakNode);
        expect(net.peekNextSegmentId()).toBe(peakSeg);
      }
      for (let k = 1; k < snapshots.length; k++) {
        undo.redo();
        expect(JSON.stringify(net.contentJSON())).toBe(snapshots[k]);
      }
      expect(checkGeometryInvariants(net, cache, { allowDegraded: true })).toEqual([]);
    });
  }
});
