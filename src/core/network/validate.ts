import { nodeHeightAboveGround } from '../ground';
import { BANNABLE_VEHICLE_TYPES } from '../vehicleTypes';
import { polylineIntersections } from '../math/polyline';
import { frameAt } from '../math/curve';
import { distance } from '../math/vec';
import { approachProblems } from './approachRules';
import { junctionSettingsProblems } from './controlRules';
import { laneLinkProblems } from './laneLinks';
import { rampProblems } from './rampRules';
import { elementSpans, isRingSection, totalWidth } from './crossSections';
import type { RoadSegment } from './types';
import { midCrossingProblems } from './midCrossings';
import { splitPointProblems } from './splitPoints';
import { junctionDetailProblems } from './junctionDetail';
import { sideOpeningProblems } from './sideOpenings';
import { greenWaveRecordProblems } from './greenWave';
import { settingsProblems } from './trafficSettings';
import { uturnOpeningProblems } from './uturnOpenings';
import type { RoadNetwork } from './RoadNetwork';
import {
  APPROACH_SOLID_MAX,
  MIN_CLEARANCE,
  GROUND_TOLERANCE,
  MIN_HEIGHT_ABOVE_GROUND,
  MIN_SEGMENT_LENGTH,
  SPEED_LIMIT_MAX_KMH,
  SPEED_LIMIT_MIN_KMH,
} from './rules';
import { segmentElevationAt } from './view';

/**
 * 检查 docs/modules/network.md 列出的全部不变量，返回违反项（中文描述），空数组表示通过。
 * 存档读入处（savedWorld、snapshot）和测试调用；对 2000 条路段的路网也只要几十毫秒。
 */
export function validateNetwork(net: RoadNetwork): string[] {
  const errors: string[] = [];
  const nodeIds = net.nodeIds();
  const segIds = net.segmentIds();

  // 1. 节点与路段双向一致；2. 没有孤立节点
  for (const id of nodeIds) {
    const n = net.getNode(id)!;
    if (n.segments.length === 0) errors.push(`节点 ${id} 没有关联路段（孤立节点）`);
    if (new Set(n.segments).size !== n.segments.length) errors.push(`节点 ${id} 的路段列表有重复`);
    for (const sid of n.segments) {
      const s = net.getSegment(sid);
      if (!s) errors.push(`节点 ${id} 引用了不存在的路段 ${sid}`);
      else if (s.start !== id && s.end !== id) errors.push(`节点 ${id} 引用的路段 ${sid} 并不以它为端点`);
    }
    // 5. 高程：离地不低于下限（负值是隧道）
    const above = nodeHeightAboveGround(net, n);
    if (!(above >= MIN_HEIGHT_ABOVE_GROUND - GROUND_TOLERANCE)) errors.push(`节点 ${id} 高程 ${n.elevation} 太深（离地 ${above}，下限 ${MIN_HEIGHT_ABOVE_GROUND}）`);
    // 6. 车道连接覆盖值
    if (n.laneLinks) errors.push(...laneLinkProblems(net, id, n.laneLinks));
    // 7. 路口控制（只查结构）
    errors.push(...junctionSettingsProblems(net, id, n.control));
    // 8. 掉头开口（只查结构；开口不生效时几何层按延续节点处理）
    if (n.uturnOpening) errors.push(...uturnOpeningProblems(net, id, n.uturnOpening));
    // 9. 路段人行横道（只查结构）
    if (n.midCrossing) errors.push(...midCrossingProblems(net, id));
    if (n.splitPoint) errors.push(...splitPointProblems(net, id));
    // 主辅路进出口（只查结构；不生效时几何层按延续节点处理）
    if (n.sideOpening) errors.push(...sideOpeningProblems(net, id, n.sideOpening));
    // 10. 路口细项：掉头方式、掉头段长度、人行横道设定
    errors.push(...junctionDetailProblems(net, id));
  }
  for (const sid of segIds) {
    const s = net.getSegment(sid)!;
    const a = net.getNode(s.start);
    const b = net.getNode(s.end);
    if (!a || !a.segments.includes(sid)) errors.push(`路段 ${sid} 的起点节点 ${s.start} 不存在或没有反向引用`);
    if (!b || !b.segments.includes(sid)) errors.push(`路段 ${sid} 的终点节点 ${s.end} 不存在或没有反向引用`);
    if (s.start === s.end) errors.push(`路段 ${sid} 首尾是同一个节点`);
    if (!net.getCrossSection(s.crossSectionId)) errors.push(`路段 ${sid} 的横断面 ${s.crossSectionId} 未注册`);
    errors.push(...segmentTrafficProblems(s).map((m) => `路段 ${sid}：${m}`));
    if (s.ring) errors.push(...ringProblems(net, s).map((m) => `路段 ${sid}：${m}`));
    if (!a || !b) continue;
    for (const [end, w] of [
      ['start', s.startApproach],
      ['end', s.endApproach],
    ] as const) {
      if (w) errors.push(...approachProblems(net, s, end, w).map((m) => `路段 ${sid} ${end === 'start' ? '起点' : '终点'}一端的进口道展宽：${m}`));
    }
    const c = net.getCurve(sid)!;
    // 5. 最小长度（留 1 mm 浮点余量）
    if (c.length < MIN_SEGMENT_LENGTH - 1e-3) errors.push(`路段 ${sid} 长度 ${c.length.toFixed(2)} m 小于 ${MIN_SEGMENT_LENGTH} m`);
  }

  // 8. 附加车道和匝道端点偏移
  errors.push(...rampProblems(net, segIds, nodeIds));

  // 3、4. 相交的路段必须共享节点，否则高差 ≥ 净空
  for (const sid of segIds) {
    const s = net.getSegment(sid)!;
    if (!net.getNode(s.start) || !net.getNode(s.end)) continue;
    const ca = net.getCurve(sid)!;
    const b = ca.bounds;
    for (const oid of net.querySegments(b)) {
      if (oid <= sid) continue;
      const o = net.getSegment(oid)!;
      if (!net.getNode(o.start) || !net.getNode(o.end)) continue;
      const cb = net.getCurve(oid)!;
      const ob = cb.bounds;
      if (ob.minX > b.maxX || ob.maxX < b.minX || ob.minY > b.maxY || ob.maxY < b.minY) continue;
      const shared = [s.start, s.end].filter((n) => n === o.start || n === o.end).map((n) => net.getNode(n)!.position);
      const res = polylineIntersections(ca.points, ca.stations, cb.points, cb.stations);
      // 中心线重合的双层道路：重合部分全程高差够净空（两条路的高程沿重合部分都是线性的，只看两端）
      for (const ov of res.overlaps) {
        const dz = Math.min(
          Math.abs(segmentElevationAt(net, s, ov.sa0, ca.length) - segmentElevationAt(net, o, ov.sb0, cb.length)),
          Math.abs(segmentElevationAt(net, s, ov.sa1, ca.length) - segmentElevationAt(net, o, ov.sb1, cb.length)),
        );
        if (dz < MIN_CLEARANCE && !medianHolds(net, s.crossSectionId, o.crossSectionId) && !medianHolds(net, o.crossSectionId, s.crossSectionId)) {
          errors.push(`路段 ${sid} 与 ${oid} 共线重叠（高差 ${dz.toFixed(2)} m）`);
        }
      }
      for (const x of res.crossings) {
        if (shared.some((p) => distance(p, x.point) < 0.5)) continue;
        const za = segmentElevationAt(net, s, x.sa, ca.length);
        const zb = segmentElevationAt(net, o, x.sb, cb.length);
        const dz = Math.abs(za - zb);
        // 中心线重合但实际是一幅落在另一条路的分隔带里（主路下穿、上跨时主幅与辅路组合路段的中心线重合；
        // 主幅平面是三次曲线、辅路是原曲线，曲线上两者差几厘米、采样后反复相交），同层不算相交。
        // 只放过近共线的两条中心线：分隔带能容纳另一条路的整个宽度，不代表两条路是同一走向，
        // 垂直横穿（没有共享节点）仍要报
        const ta = frameAt(ca, x.sa).tangent;
        const tb = frameAt(cb, x.sb).tangent;
        const parallel = Math.abs(ta.x * tb.y - ta.y * tb.x) < 0.05;
        if (
          dz < MIN_CLEARANCE &&
          !(parallel && (medianHolds(net, s.crossSectionId, o.crossSectionId) || medianHolds(net, o.crossSectionId, s.crossSectionId)))
        ) {
          errors.push(
            `路段 ${sid} 与 ${oid} 在 (${x.point.x.toFixed(1)}, ${x.point.y.toFixed(1)}) 相交但没有共享节点（高差 ${dz.toFixed(2)} m）`,
          );
        }
      }
    }
  }

  // 11. 全局交通设定：批量规则的取值范围、绿波记录的 id 唯一和结构
  errors.push(...settingsProblems(net.settings));
  const seenWaves = new Set<number>();
  for (const w of net.settings.greenWaves ?? []) {
    if (seenWaves.has(w.id)) errors.push(`绿波 id ${w.id} 重复`);
    seenWaves.add(w.id);
    errors.push(...greenWaveRecordProblems(w).map((m) => `绿波 ${w.id}：${m}`));
  }
  return errors;
}

/** 横断面 outer 的中间分隔带能否容下中心线重合的 inner 整个路面（主路单独下穿、上跨时主幅在辅路组合路段的分隔带位置上）。 */
function medianHolds(net: RoadNetwork, outer: string, inner: string): boolean {
  const half = totalWidth(net.getCrossSection(inner)!) / 2;
  return elementSpans(net.getCrossSection(outer)!).some((sp) => sp.element.kind === 'median' && sp.left <= -half + 1e-6 && sp.right >= half - 1e-6);
}

/** 路段交通属性（单独限速、进口道实线长度）超出范围的说明，空数组表示合法。 */
export function segmentTrafficProblems(s: {
  speedLimitKmh?: number;
  approachSolidLength?: number;
  otherSpeedLimitKmh?: number;
  bannedVehicleTypes?: number;
}): string[] {
  const out: string[] = [];
  const v = s.speedLimitKmh;
  if (v !== undefined && !(v >= SPEED_LIMIT_MIN_KMH && v <= SPEED_LIMIT_MAX_KMH)) {
    out.push(`限速 ${v} km/h 不在 ${SPEED_LIMIT_MIN_KMH}–${SPEED_LIMIT_MAX_KMH} 之间`);
  }
  const o = s.otherSpeedLimitKmh;
  if (o !== undefined && !(o >= SPEED_LIMIT_MIN_KMH && o <= SPEED_LIMIT_MAX_KMH)) {
    out.push(`除小客车外的限速 ${o} km/h 不在 ${SPEED_LIMIT_MIN_KMH}–${SPEED_LIMIT_MAX_KMH} 之间`);
  }
  const b = s.bannedVehicleTypes;
  if (b !== undefined && !(Number.isInteger(b) && b > 0 && (b & ~BANNABLE_VEHICLE_TYPES) === 0)) out.push(`限行车型 ${b} 不合法`);
  const L = s.approachSolidLength;
  if (L !== undefined && !(L >= 0 && L <= APPROACH_SOLID_MAX)) out.push(`进口道实线长度 ${L} m 不在 0–${APPROACH_SOLID_MAX} 之间`);
  return out;
}

/** 环道路段：用环道横断面，圆心和中心岛半径与同一环岛的第一条路段一致，环岛 id 指向存在的环道路段。 */
function ringProblems(net: RoadNetwork, s: RoadSegment): string[] {
  const out: string[] = [];
  if (!isRingSection(s.crossSectionId)) out.push('环道路段必须用环道横断面');
  const head = net.getSegment(s.ring!.id);
  if (!head?.ring) out.push(`环岛 ${s.ring!.id} 的第一条环道路段不存在`);
  else if (head.ring.center.x !== s.ring!.center.x || head.ring.center.y !== s.ring!.center.y || head.ring.islandRadius !== s.ring!.islandRadius) {
    out.push('圆心或中心岛半径与同一环岛的其他环道路段不一致');
  }
  return out;
}
