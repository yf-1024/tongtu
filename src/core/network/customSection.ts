import { CELL_SIZE } from '../units';
import { isCombinedSectionId } from './combinedSection';
import { MAIN_SIDE_PREFIX, RING_CROSS_SECTION_IDS, isMotorUse, isWholeCells, totalWidth } from './crossSections';
import { SPEED_LIMIT_MAX_KMH, SPEED_LIMIT_MIN_KMH } from './rules';
import type { CrossSection, RoadClass } from './types';

// 玩家自定义横断面的编号和检查（docs/modules/cross-sections.md"自定义横断面"）。检查分档见 docs/design/road-rules.md。

export const CUSTOM_SECTION_PREFIX = 'custom-';

/** 自定义横断面能用的道路等级：快速路、高速公路、匝道依赖固定预设（单幅、变速车道、匝道接入），不开放。 */
export const CUSTOM_ROAD_CLASSES: readonly RoadClass[] = ['local', 'collector', 'arterial'];

/** 编辑模式里这条路的横断面能不能换成自定义横断面；能改返回 null，否则返回原因。环道读档时要求用环道横断面，主辅路的主幅要还原成原来的路型，都不开放。 */
export function sectionEditProblem(cs: CrossSection): string | null {
  if (isCombinedSectionId(cs.id)) return '主辅路不能直接改横断面，先「分开」';
  if (RING_CROSS_SECTION_IDS.has(cs.id)) return '环道的横断面不能改';
  if (cs.id.startsWith(MAIN_SIDE_PREFIX)) return '主辅路的主幅不能直接改横断面，先「分开」';
  if (!CUSTOM_ROAD_CLASSES.includes(cs.roadClass)) return '快速路、高速和匝道不能改横断面';
  return null;
}

export function isCustomSectionId(id: string): boolean {
  return id.startsWith(CUSTOM_SECTION_PREFIX);
}

/** 已有自定义横断面 id 里最大的号加 1；没有时是 1。没有删除，所以号不会复用。 */
export function nextCustomSectionId(existingIds: Iterable<string>): string {
  let max = 0;
  for (const id of existingIds) {
    if (!isCustomSectionId(id)) continue;
    const n = Number(id.slice(CUSTOM_SECTION_PREFIX.length));
    if (Number.isInteger(n) && n > max) max = n;
  }
  return `${CUSTOM_SECTION_PREFIX}${max + 1}`;
}

/** reject：拒绝，不能保存；advise：建议，照存，写出差多少。 */
export interface SectionProblem {
  readonly level: 'reject' | 'advise';
  readonly message: string;
  /** 问题所在的元素下标；整条横断面的问题没有。 */
  readonly elementIndex?: number;
}

/** 机动车道宽度的物理下限：大货车、大客车宽 2.5 m（`vehicleTypes.ts`），再留 0.25 m 余量。 */
export const MIN_MOTOR_LANE_WIDTH = 2.75;
/** 非机动车道宽度的下限：一条自行车道（CJJ 37-2012 表 5.3.3）。 */
export const MIN_BIKE_LANE_WIDTH = 1;

/** 表 5.3.2：设计速度大于 60 km/h 时大型车或混行车道 3.75 m，不大于 60 km/h 时 3.5 m。 */
export function minMotorLaneWidth(speedLimitKmh: number): number {
  return speedLimitKmh > 60 ? 3.75 : 3.5;
}

/** 表 5.3.5：路缘带宽度，设计速度小于 60 km/h 取 0.25 m，不小于 60 km/h 取 0.5 m。 */
export function minCurbWidth(speedLimitKmh: number): number {
  return speedLimitKmh >= 60 ? 0.5 : 0.25;
}

type Element = CrossSection['elements'][number];
const isPaint = (e?: Element) => e?.kind === 'median' && e.style === 'paint';
/** 凸起的分隔物：绿化带、护栏。 */
const isRaised = (e?: Element) => e?.kind === 'median' && e.style !== 'paint';
const isMotorLane = (e?: Element) => e?.kind === 'lane' && isMotorUse(e.use);

const fmt = (x: number) => Number(x.toFixed(2)).toString();

/** 横断面的拒绝和建议，拒绝在前。自定义横断面保存、应用到已建道路前都用它。 */
export function crossSectionProblems(cs: CrossSection): SectionProblem[] {
  const reject: SectionProblem[] = [];
  const advise: SectionProblem[] = [];
  const els = cs.elements;
  const no = (message: string, elementIndex?: number) => reject.push({ level: 'reject', message, elementIndex });
  const hint = (message: string, elementIndex?: number) => advise.push({ level: 'advise', message, elementIndex });

  if (!CUSTOM_ROAD_CLASSES.includes(cs.roadClass)) no('自定义横断面只能是支路、次干路或主干路');
  if (!(cs.speedLimitKmh >= SPEED_LIMIT_MIN_KMH && cs.speedLimitKmh <= SPEED_LIMIT_MAX_KMH)) {
    no(`限速 ${cs.speedLimitKmh} km/h 超出 ${SPEED_LIMIT_MIN_KMH}～${SPEED_LIMIT_MAX_KMH} km/h`);
  }
  if (!els.some((e) => e.kind === 'lane' && isMotorUse(e.use))) no('至少要有一条机动车道');

  els.forEach((e, i) => {
    if (!(e.width > 0)) no('元素宽度必须大于 0', i);
    else if (e.kind === 'lane' && isMotorUse(e.use) && e.width < MIN_MOTOR_LANE_WIDTH) {
      no(`机动车道 ${fmt(e.width)} m 放不下大型车，至少 ${MIN_MOTOR_LANE_WIDTH} m`, i);
    } else if (e.kind === 'lane' && e.use === 'bike' && e.width < MIN_BIKE_LANE_WIDTH) {
      no(`非机动车道 ${fmt(e.width)} m 太窄，至少 ${MIN_BIKE_LANE_WIDTH} m`, i);
    }
    if (e.kind === 'sidewalk' && !isEdgeSidewalk(els, i)) no('人行道只能在横断面最外侧', i);
  });

  // 行驶方向：左侧是反向（backward）车道、右侧是正向（forward）车道，不能交错
  const lanes = els.flatMap((e, i) => (e.kind === 'lane' ? [{ direction: e.direction, i }] : []));
  const firstForward = lanes.findIndex((l) => l.direction === 'forward');
  const backAfter = firstForward < 0 ? undefined : lanes.slice(firstForward).find((l) => l.direction === 'backward');
  if (backAfter) no('反向车道必须都在正向车道的左边（面向起点到终点看）', backAfter.i);

  const total = totalWidth(cs);
  if (!isWholeCells(total)) {
    const below = Math.floor(total / CELL_SIZE + 1e-9) * CELL_SIZE;
    const up = below + CELL_SIZE;
    const reduce = below > 0 ? `，或减 ${fmt(total - below)} m 到 ${fmt(below / CELL_SIZE)} 格` : '';
    no(`红线宽度 ${fmt(total)} m 不是 ${CELL_SIZE} m 的整数倍：再加 ${fmt(up - total)} m 到 ${fmt(up / CELL_SIZE)} 格${reduce}`);
  }

  const motorMin = minMotorLaneWidth(cs.speedLimitKmh);
  const curbMin = minCurbWidth(cs.speedLimitKmh);
  els.forEach((e, i) => {
    if (e.kind === 'lane' && isMotorUse(e.use) && e.width >= MIN_MOTOR_LANE_WIDTH && e.width < motorMin) {
      hint(`机动车道 ${fmt(e.width)} m，设计速度 ${cs.speedLimitKmh} km/h 时规范最小 ${fmt(motorMin)} m（CJJ 37 表 5.3.2），差 ${fmt(motorMin - e.width)} m`, i);
    }
    if (e.kind === 'lane' && e.use === 'bike' && e.width >= MIN_BIKE_LANE_WIDTH) {
      const inward = nearestMotorSide(cs, i);
      if (inward === 0) return;
      let j = i + inward;
      while (isPaint(els[j])) j += inward;
      const raised = isRaised(els[j]);
      const min = raised ? 3.5 : 2.5;
      if (e.width < min) {
        hint(
          raised
            ? `非机动车道 ${fmt(e.width)} m，与机动车道用分隔带隔开时单向不宜小于 3.5 m（CJJ 37 第 5.3.3 条第 3 款），差 ${fmt(min - e.width)} m`
            : `非机动车道 ${fmt(e.width)} m，与机动车道合并设置时不应小于 2.5 m（CJJ 37 第 5.3.3 条第 2 款），差 ${fmt(min - e.width)} m`,
          i,
        );
      }
    }
    // 路缘带：机动车道和凸起的分隔物（绿化带、护栏）之间的铺装
    if (e.kind === 'median' && e.style === 'paint' && e.width < curbMin) {
      const a = els[i - 1];
      const b = els[i + 1];
      if ((isMotorLane(a) && isRaised(b)) || (isMotorLane(b) && isRaised(a))) {
        hint(`路缘带 ${fmt(e.width)} m，设计速度 ${cs.speedLimitKmh} km/h 时规范最小 ${fmt(curbMin)} m（CJJ 37 表 5.3.5），差 ${fmt(curbMin - e.width)} m`, i);
      }
    }
  });

  if (cs.roadClass === 'arterial' && !els.some((e) => e.kind === 'median' && e.style !== 'paint')) {
    hint('主干路宜采用三幅路或四幅路（CJJ 37 第 5.2.3 条），这条横断面没有绿化带或护栏分隔');
  }

  return [...reject, ...advise];
}

/** 人行道在最外侧：从它往左或往右的元素全是人行道，连续几段也当一段宽的看。 */
function isEdgeSidewalk(els: readonly Element[], i: number): boolean {
  return els.slice(0, i + 1).every((e) => e.kind === 'sidewalk') || els.slice(i).every((e) => e.kind === 'sidewalk');
}

export function rejectProblems(problems: readonly SectionProblem[]): SectionProblem[] {
  return problems.filter((p) => p.level === 'reject');
}

/** 非机动车道 i 朝哪边是最近的机动车道：-1 左，1 右，0 没有机动车道。 */
function nearestMotorSide(cs: CrossSection, i: number): -1 | 0 | 1 {
  const els = cs.elements;
  for (let d = 1; d < els.length; d++) {
    const l = els[i - d];
    const r = els[i + d];
    if (l?.kind === 'lane' && isMotorUse(l.use)) return -1;
    if (r?.kind === 'lane' && isMotorUse(r.use)) return 1;
  }
  return 0;
}
