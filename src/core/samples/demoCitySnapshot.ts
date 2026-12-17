import { RoadNetwork } from '../network/RoadNetwork';
import type { RoadNode } from '../network/types';
import demoCityText from './demoCity.snapshot.json?raw';

// 示例城市的快照文件 demoCity.snapshot.json 由 demoCity() 生成（scripts/gen-demo-snapshot.mjs）。测试和测试场景 demo 读它，
// 不逐条规划修路；文件与 demoCity() 一致由 demoCitySnapshot.test.ts 保证，所以这里不再校验。
// 页面载入示例城市走 src/app/savedWorld.ts 的 loadDemoCity（经 parseSnapshot 校验），core 不能依赖 app。

/** 快照文件里的路网数据（RoadNetwork.toJSON() 的格式）。 */
export function demoCityJSON(): unknown {
  return (JSON.parse(demoCityText) as { network: unknown }).network;
}

/**
 * 把示例城市加进空路网（测试场景 demo 的构建函数）。节点、路段、切分线和地块标记点作为一个只有新增的变更集应用，
 * 先建好的 GeometryCache 会跟着更新。id 计数器（含切分线、标记点）取最大 id + 1：文件里的计数器比它大时，一致性测试会失败。
 */
export function addDemoCityFromFile(net: RoadNetwork): void {
  const saved = RoadNetwork.fromJSON(demoCityJSON());
  for (const cs of saved.listCrossSections()) if (!net.getCrossSection(cs.id)) net.registerCrossSection(cs);
  net.applyChangeset(
    {
      nodes: { added: saved.nodeIds().map((id) => saved.getNode(id)! as RoadNode), removed: [], modified: [] },
      segments: { added: saved.segmentIds().map((id) => saved.getSegment(id)!), removed: [], modified: [] },
      splitLines: { added: saved.parcelData.splitLines(), removed: [], modified: [] },
      parcelMarkers: { added: saved.parcelData.markers(), removed: [], modified: [] },
    },
    'forward',
  );
}

/** 读快照文件得到的示例城市路网。 */
export function demoCityFromFile(): RoadNetwork {
  const net = new RoadNetwork();
  addDemoCityFromFile(net);
  return net;
}
