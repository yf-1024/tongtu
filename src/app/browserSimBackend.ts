import type { SimBackend, VehiclePoint } from '../api';
import type { TrafficSim } from './TrafficSim';

// 游戏接口的浏览器模拟后端（src/api/simBackend.ts）：快照读最近一份，其余查询包装 TrafficSim 的回调式查询。

export function createBrowserSimBackend(traffic: TrafficSim): SimBackend {
  const ask = <T>(run: (callback: (value: T | null) => void) => void): Promise<T | null> => new Promise((resolve) => run(resolve));
  return {
    time: () => traffic.latestTime(),
    stats: () => traffic.latestSnapshot()?.stats() ?? null,
    signal(node) {
      const view = traffic.latestSnapshot();
      if (!view) return null;
      for (let i = 0; i < view.signalCount; i++) {
        if (view.signalNode(i) === node) return { phase: view.signalPhase(i), stage: view.signalStage(i), elapsed: view.signalElapsed(i) };
      }
      return null;
    },
    vehicles() {
      const view = traffic.latestSnapshot();
      if (!view) return [];
      const out: VehiclePoint[] = [];
      for (let k = 0; k < view.count; k++) out.push({ id: view.id(k), type: view.type(k), x: view.x(k), y: view.y(k), z: view.z(k), speed: view.speed(k) });
      return out;
    },
    overview: (limit) => ask((cb) => traffic.inspectOverview(limit, cb)),
    junction: (node) => ask((cb) => traffic.inspectJunction(node, cb)),
    parcelStats: (marker) => ask((cb) => traffic.inspectParcelStats(cb, marker)),
    roadUse: (segment) => ask((cb) => traffic.inspectRoadUse(segment, cb)),
    lanes: () => ask((cb) => traffic.inspectLaneLoad(cb)),
    vehicle: (id) => ask((cb) => traffic.inspect(id, cb)),
    doors: (op) =>
      new Promise((resolve, reject) =>
        traffic.doors(op, (r) => {
          if (r instanceof Error) reject(r);
          else resolve(r);
        }),
      ),
  };
}
