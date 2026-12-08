import type { CurveFrame } from '../math/curve';
import type { Vec2 } from '../math/types';
import { isExpresswayOrHighway, isMotorUse } from '../network/crossSections';
import { endLanes } from '../network/segmentProfile';
import type { LaneLink, UturnMode } from '../network/types';
import { UTURN_ZONE_LENGTH, UTURN_ZONE_NEAR, uturnSetting, uturnZoneFar, uturnZoneMinSegment } from './constants';
import { endFrame, lateralPoint } from './frames';
import { type ArmContext, armLaneClass } from './junctionArms';
import { type ArmLanes, type LaneEnd, armLanes, lanePart, leadingMotorLanes, mainSideArm } from './laneConnections';
import { type UturnRoute, uturnRoute } from './uturn';

// 路口掉头段（docs/design/lanes.md"掉头有三种"、docs/modules/junction-control.md"掉头段"）：≥ 3 条臂的路口上允许掉头的进口道，
// 在停止线上游边往上游 UTURN_ZONE_LENGTH 米内掉头，路口里不再掉头。掉头路径从掉头段上游端（离端口 UTURN_ZONE_FAR）的
// 进口车道出发，回到同一处的驶出车道，落在掉头段范围内：最左进口车道、中间分隔带和全部驶出机动车道。

/** 采样掉头段范围时沿路段的间距（米）。 */
const ZONE_SPACING = 2;

/** 一条臂上放得下的掉头段。 */
export interface UturnZoneShape {
  /** 掉头段长度（米）：节点的 uturnZoneLength，没有时取 UTURN_ZONE_LENGTH；暗埋段顶上放不下时按暗埋段缩短（最短 UTURN_ZONE_LENGTH_MIN）。 */
  readonly length: number;
  /** 掉头段上游端（离端口 UTURN_ZONE_FAR）处的路段坐标帧，掉头路径的起点、终点在它的横线上。 */
  readonly frame: CurveFrame;
  /** 掉头段范围（逆时针）：最左进口机动车道、中间分隔带和全部驶出机动车道，掉头路径必须落在里面。 */
  readonly polygon: readonly Vec2[];
  /** 掉头段上游端处的车道端点和进出方向。 */
  readonly lanes: ArmLanes;
  /**
   * 掉头段上游端的分隔带端头长度（米，小圆弧），不给时按半宽收口。
   * 主路下穿暗埋段顶上的掉头段给出：暗埋段放不下半宽端头，按小圆弧收口（constants.ts 的 UTURN_ZONE_COVERED_NOSE）。
   */
  readonly nose?: number;
}

/**
 * 臂 arm（这一端退让 cutback、另一端占用 farUsed：退让，变宽点再加渐变段，有进口道展宽再加展宽段和渐变段）的掉头段范围；放不下时为 null：
 * 路段扣掉两端之后短于 uturnZoneMinSegment(length)、有附加车道或端点偏移、两个方向缺一边的机动车道、默认掉头（defaultZoneUturn）放不下。
 * 车道位置取这一端的端部布置（endLanes）：进口道展宽段不短于 30 m，掉头段整个落在满宽的展宽段里，最左进口车道是新车道。
 */
export function uturnZoneShape(arm: ArmContext, cutback: number, farUsed: number, length: number = UTURN_ZONE_LENGTH): UturnZoneShape | null {
  const p = arm.profile;
  if (arm.shift !== undefined || p.firstAuxLane < p.lanes.length) return null;
  if (arm.curve.length - cutback - farUsed < uturnZoneMinSegment(length)) return null;
  const motor = endLanes(p, arm.segment, arm.end).filter((l) => isMotorUse(l.use));
  const forward = motor.filter((l) => l.direction === 'forward');
  const backward = motor.filter((l) => l.direction === 'backward');
  if (forward.length === 0 || backward.length === 0) return null;
  // 进口一侧只到最左进口车道的外侧边：掉头车不压进相邻的进口车道（那里有排队的车）。
  // 路段坐标里 forward 车道在右；这一端是 end 时进口是 forward
  const inForward = arm.end === 'end';
  const inner = inForward ? forward.reduce((a, b) => (b.left < a.left ? b : a)) : backward.reduce((a, b) => (b.right > a.right ? b : a));
  const left = inForward ? Math.min(...backward.map((l) => l.left)) : inner.left;
  const right = inForward ? inner.right : Math.max(...forward.map((l) => l.right));
  const near = cutback + UTURN_ZONE_NEAR;
  const far = cutback + uturnZoneFar(length);
  const n = Math.max(1, Math.ceil((far - near) / ZONE_SPACING));
  const frames = Array.from({ length: n + 1 }, (_, k) => endFrame(arm.curve, arm.end, near + ((far - near) * k) / n));
  const ls = frames.map((f) => lateralPoint(f, left, null));
  const rs = frames.map((f) => lateralPoint(f, right, null));
  // 路段坐标系里 left 在左；按"左边缘顺着路段方向、右边缘倒回来"排是顺时针还是逆时针取决于这一端是 start 还是 end，统一成逆时针
  const ring = [...rs, ...[...ls].reverse()];
  const polygon = arm.end === 'start' ? ring : ring.reverse();
  const frame = frames[n]!;
  const lanes = armLanes(arm, frame, null);
  if (!defaultZoneUturn(lanes, polygon)) return null;
  return { length, frame, polygon, lanes };
}

/** 掉头段里的默认掉头。 */
export interface ZoneUturn {
  readonly from: LaneEnd;
  readonly to: LaneEnd;
  readonly route: UturnRoute;
}

/**
 * 掉头段里的默认掉头：从最左侧进口机动车道出发，回到同一幅里转弯半径最大的驶出机动车道（半径相同取靠左的）；
 * 放不下时为 null。主辅路组合路段只掉回同一幅，不越过幅间分隔带：主幅掉回对向主幅，辅幅掉回对向辅幅。
 * 掉头段比路口窄，掉进最左驶出车道常常只能用很小的半径，掉进外侧车道半径更大。
 */
export function defaultZoneUturn(lanes: ArmLanes, polygon: readonly Vec2[]): ZoneUturn | null {
  // 同一个掉头段在布局（uturnZoneShape）和车道连接（laneConnections.ts）里各要一次，按这两个对象缓存
  const hit = zoneUturnMemo.get(lanes);
  if (hit && hit.polygon === polygon) return hit.result;
  const from = lanes.inbound.find((l) => isMotorUse(l.lane.use));
  let best: ZoneUturn | null = null;
  if (from) {
    // 主辅路组合路段里幅之间是实体分隔带，掉头段不开口，终点只能在起点同一幅
    const parts = mainSideArm(lanes.arm);
    const part = parts ? lanePart(parts, from.lane) : -1;
    for (const to of lanes.outbound) {
      if (!isMotorUse(to.lane.use)) continue;
      if (parts && lanePart(parts, to.lane) !== part) continue;
      const route = uturnRoute(from.point, lanes.inDir, to.point, polygon);
      if (route && (!best || route.radius > best.route.radius)) best = { from, to, route };
    }
  }
  zoneUturnMemo.set(lanes, { polygon, result: best });
  return best;
}

const zoneUturnMemo = new WeakMap<ArmLanes, { polygon: readonly Vec2[]; result: ZoneUturn | null }>();

/**
 * 臂 arm 在这个路口能不能掉头（与 laneConnections.ts 的默认规则、覆盖值一致）：节点有 laneLinks 时看其中有没有从这条路段掉回这条路段的连接，
 * 否则按默认规则（非快速路、默认开启掉头）；节点设为禁止掉头（mode = 'none'）时都不能。
 */
export function armAllowsUturn(arm: ArmContext, laneLinks: readonly LaneLink[] | undefined, mode?: UturnMode): boolean {
  if (mode === 'none') return false;
  if (laneLinks) return laneLinks.some((l) => l.from.segment === arm.segmentId && l.to.segment === arm.segmentId);
  // 组合路段按默认掉头用的最左侧进出车道所在幅判断（与 laneConnections.ts 的 uturnBanned 一致）
  const lead = arm.laneClasses ? leadingMotorLanes(arm) : null;
  const open = arm.laneClasses
    ? lead !== null && ![lead.from, lead.to].some((l) => isExpresswayOrHighway(armLaneClass(arm, l.laneIndex)))
    : !isExpresswayOrHighway(arm.crossSection.roadClass);
  return uturnSetting.defaultEnabled && open;
}
