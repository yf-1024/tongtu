import { Simulation } from '../engine/Simulation';
import type { FromWorker, ToWorker } from './protocol';

// Worker 里的消息处理：只把消息转给 Simulation，再把快照送回。不依赖 Worker 的全局对象，测试里可以直接调用。

/** 快照缓冲区放不下时，新缓冲区按所需大小的这个倍数分配，车辆数小幅增长时不必每次都换。 */
const GROWTH = 1.5;

export type Post = (message: FromWorker, transfer: Transferable[]) => void;

export function createSimHost(post: Post): (message: ToWorker) => void {
  let sim: Simulation | null = null;
  return (msg) => {
    try {
      switch (msg.type) {
        case 'init':
          sim = new Simulation(msg.graph, msg.config, msg.seed);
          sim.setClockTime(msg.clock.time);
          sim.setClockLocked(msg.clock.locked);
          return;
        case 'updateGraph':
          requireSim(sim).setGraph(msg.graph, msg.splits);
          return;
        case 'setDemandRate':
          requireSim(sim).setDemandRate(msg.perMinute);
          return;
        case 'setClockTime':
          requireSim(sim).setClockTime(msg.time);
          return;
        case 'setClockLocked':
          requireSim(sim).setClockLocked(msg.locked);
          return;
        case 'setVehicleMix':
          requireSim(sim).setVehicleMix(msg.mix);
          return;
        case 'setWalkMultiplier':
          requireSim(sim).setWalkMultiplier(msg.multiplier);
          return;
        case 'tripParcels':
          requireSim(sim).syncTripParcels(msg.parcels);
          return;
        case 'setTripMultiplier':
          requireSim(sim).setTripMultiplier(msg.multiplier);
          return;
        case 'setBikeMultiplier':
          requireSim(sim).setBikeMultiplier(msg.multiplier);
          return;
        case 'inspect':
          post({ type: 'vehicleInfo', id: msg.id, info: requireSim(sim).vehicleInfo(msg.id) }, []);
          return;
        case 'inspectWalker':
          post({ type: 'walkerInfo', id: msg.id, info: requireSim(sim).walkerInfo(msg.id) }, []);
          return;
        case 'inspectCrosswalks':
          post({ type: 'crosswalkStats', node: msg.node, readings: requireSim(sim).crosswalkStats(msg.node) }, []);
          return;
        case 'inspectWalkLevels': {
          const levels = requireSim(sim).walkLevels();
          post({ type: 'walkLevels', levels }, levels ? [levels.buffer] : []);
          return;
        }
        case 'inspectEdgeTraffic': {
          const traffic = requireSim(sim).edgeTraffic();
          post({ type: 'edgeTraffic', traffic }, [traffic.speedRatio.buffer, traffic.flow.buffer]);
          return;
        }
        case 'inspectLaneLoad': {
          const load = requireSim(sim).laneLoad();
          post({ type: 'laneLoad', load }, [load.speed.buffer, load.speedRatio.buffer, load.flow.buffer, load.count.buffer, load.queued.buffer]);
          return;
        }
        case 'inspectRoadUse':
          post({ type: 'roadUse', use: requireSim(sim).roadUse(msg.segment) }, []);
          return;
        case 'inspectJunction':
          post({ type: 'junctionStats', stats: requireSim(sim).junctionStats(msg.node) }, []);
          return;
        case 'inspectOverview':
          post({ type: 'overview', overview: requireSim(sim).overview(overviewLimit(msg.limit)) }, []);
          return;
        case 'inspectParcelStats':
          post({ type: 'parcelStats', stats: requireSim(sim).parcelStats(msg.marker) }, []);
          return;
        case 'doors':
          post({ type: 'doors', result: requireSim(sim).doorOp(msg.op) }, []);
          return;
        case 'advance': {
          const s = requireSim(sim);
          const r0 = s.routeMs;
          const t0 = performance.now();
          const steps = s.advance(msg.seconds, msg.maxSteps);
          const advanceMs = performance.now() - t0;
          const routeMs = s.routeMs - r0;
          s.setPeopleView(msg.view);
          let buffer = msg.buffer;
          if (!s.writeSnapshot(buffer)) {
            buffer = new ArrayBuffer(Math.ceil(s.snapshotBytes() * GROWTH));
            s.writeSnapshot(buffer);
          }
          const walk = s.walkStats();
          const bike = s.bikeStats();
          post({ type: 'snapshot', buffer, steps, advanceMs, routeMs, routeWaiting: s.routeWaiting, borderTraffic: s.borderTraffic(), walk, bike, trips: s.tripStats(walk, bike) }, [buffer]);
          return;
        }
      }
    } catch (err) {
      const buffer = msg.type === 'advance' && msg.buffer.byteLength > 0 ? msg.buffer : null;
      post({ type: 'error', request: msg.type, message: err instanceof Error ? err.message : String(err), buffer }, buffer ? [buffer] : []);
    }
  };
}

function requireSim(sim: Simulation | null): Simulation {
  if (!sim) throw new Error('模拟还没有初始化');
  return sim;
}

/** Worker 消息入口校验：limit 为 null（全部）或非负整数；不合法的消息直接报错，不静默改成某个值。 */
function overviewLimit(limit: number | null): number | null {
  if (limit === null) return null;
  if (!Number.isInteger(limit) || limit < 0) throw new Error(`inspectOverview 的 limit 不合法：${String(limit)}`);
  return limit;
}
