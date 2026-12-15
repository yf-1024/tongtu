import type { RoadNetwork } from '../core/network/RoadNetwork';
import { type PlanResult, planAddRoad } from '../core/network/operations';

/** 两个端点修一条直路：端点高程是 地面高程 + elevation（离地高度，0 为地面，默认 0）；返回规划结果，不抛错。 */
export function planStraightRoadResult(
  network: RoadNetwork,
  a: readonly [number, number],
  b: readonly [number, number],
  crossSectionId: string,
  opts: { readonly elevation?: number } = {},
): PlanResult {
  const h = opts.elevation ?? 0;
  return planAddRoad(network, {
    start: { kind: 'point', position: { x: a[0], y: a[1] } },
    end: { kind: 'point', position: { x: b[0], y: b[1] } },
    crossSectionId,
    startElevation: network.ground.heightAt(a[0], a[1]) + h,
    endElevation: network.ground.heightAt(b[0], b[1]) + h,
  });
}

/** 同 planStraightRoadResult，规划不成功时抛错，错误原文在 message 里（devApi.addRoad 用）。 */
export function planStraightRoad(
  network: RoadNetwork,
  a: readonly [number, number],
  b: readonly [number, number],
  crossSectionId: string,
  opts: { readonly elevation?: number } = {},
): PlanResult & { ok: true } {
  const plan = planStraightRoadResult(network, a, b, crossSectionId, opts);
  if (!plan.ok) throw new Error(`addRoad 失败：${plan.errors.join('；')}`);
  return plan;
}
