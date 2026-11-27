import { BoxGeometry, type BufferGeometry, CanvasTexture, Matrix4, PlaneGeometry, SRGBColorSpace, Vector3 } from 'three';
import { type SignalState, movementLight } from '../../core/geometry/signalState';
import type { JunctionGeometry, SegmentGeometry } from '../../core/geometry/types';
import type { Vec2 } from '../../core/math/types';
import type { SegmentId, SignalPlan } from '../../core/network/types';
import { THREE_EAST, THREE_NORTH, THREE_UP } from '../coords';
import { signalLampSize } from '../signs/signScale';
import { type ApproachPoleOptions, NEAR_SIDE_DISTANCE, type PolePlacement, approachPoleOptions } from './signalPoles';

// 信号灯的灯组和灯色（GB 14886-2016 第 6.1 节表 5、表 6，第 6.1.4 条），以及灯头的网格。

/**
 * 一组信号灯：红、黄、绿三个分立的发光单元，横向安装，从左到右红、黄、绿（第 6.1.1 条）。
 * circle 是机动车信号灯（圆形），left、right 是左转、右转方向指示信号灯（箭头）。
 */
export type LampKind = 'left' | 'circle' | 'right';

export interface LampGroup {
  readonly kind: LampKind;
  /** 这组灯管的流向在 JunctionGeometry.movements 里的序号。 */
  readonly movements: readonly number[];
}

/**
 * 一个受控进口道的灯组组合，从驾驶员的左到右：
 * - 左转从不单独放行（每个相位、每个阶段左转与直行同色）时只有一组圆形灯：常规组合 1（第 6.1.4 条 a 项），左转跟随圆形灯。
 * - 左转与直行不同色（有单独的左转相位，或直行放行时左转禁行）时左转箭头灯组加圆形灯组：常规组合 2（b 项）。
 * - 右转受灯控时再加右转箭头灯组：特殊组合 1、2（c、d 项）。圆形灯红灯时右转可以通行（表 5 的说明），
 *   所以受灯控的右转一定要有自己的箭头灯。
 * - 没有直行时（T 形路口的支路）圆形灯管左转。只有受灯控的右转时只有右转箭头灯组。
 * 掉头不单独设灯（第 6.1.5 条是"可"增设），跟随的规则在 signalState.ts。不受灯控的右转、没有流向的进口道没有灯组。
 */
export function lampGroups(j: JunctionGeometry, plan: SignalPlan, approach: SegmentId): LampGroup[] {
  const of = (turn: string) => j.movements.flatMap((m, i) => (m.from === approach && m.turn === turn ? [i] : []));
  const left = of('left');
  const straight = of('straight');
  const right = plan.controlledRight?.includes(approach) ? of('right') : [];
  const out: LampGroup[] = [];
  if (straight.length > 0) {
    if (left.length > 0 && !sameLightAlways(j, plan, left, straight)) {
      out.push({ kind: 'left', movements: left });
      out.push({ kind: 'circle', movements: straight });
    } else {
      out.push({ kind: 'circle', movements: [...straight, ...left].sort((a, b) => a - b) });
    }
  } else if (left.length > 0) {
    out.push({ kind: 'circle', movements: left });
  }
  if (right.length > 0) out.push({ kind: 'right', movements: right });
  return out;
}

/**
 * 两组流向在方案的每个相位灯色都相同。只比绿灯阶段：一个相位里绿灯阶段同色，黄灯、全红阶段也同色
 * （黄灯只给这个相位绿灯的流向，全红时都是红灯）。
 */
function sameLightAlways(j: JunctionGeometry, plan: SignalPlan, a: readonly number[], b: readonly number[]): boolean {
  for (let phase = 0; phase < plan.phases.length; phase++) {
    const state: SignalState = { phase, stage: 'green', elapsed: 0 };
    if (lampLight(j, plan, state, a) !== lampLight(j, plan, state, b)) return false;
  }
  return true;
}

export type GroupLight = 'green' | 'yellow' | 'red' | 'off';

/** 几个流向（五岔路口可能有两个左转）合起来的灯色：有一个绿就是绿，其次黄，否则红。state 为 null 时不亮。 */
export function lampLight(j: JunctionGeometry, plan: SignalPlan, state: SignalState | null, movements: readonly number[]): GroupLight {
  if (!state) return 'off';
  let yellow = false;
  for (const i of movements) {
    const l = movementLight(j.movements, plan, state, j.movements[i]!);
    if (l === 'green') return 'green';
    if (l === 'yellow') yellow = true;
  }
  return yellow ? 'yellow' : 'red';
}

/**
 * 一个进口道各组灯当前亮哪个颜色。箭头灯与圆形灯同时为绿（或同时为黄）时箭头灯全灭：
 * 方向指示信号灯的绿色单元不得与机动车信号灯的绿色单元同亮，箭头灯全灭时相当于常规组合 1（表 5、表 6 的说明，第 6.1.7 条）。
 */
export function groupLights(j: JunctionGeometry, plan: SignalPlan, state: SignalState | null, groups: readonly LampGroup[]): GroupLight[] {
  const lights = groups.map((g) => lampLight(j, plan, state, g.movements));
  const ci = groups.findIndex((g) => g.kind === 'circle');
  const circle = ci >= 0 ? lights[ci] : undefined;
  return lights.map((l, i) => (i !== ci && l === circle && (l === 'green' || l === 'yellow') ? 'off' : l));
}

export interface SignalHeadPlacement extends PolePlacement {
  readonly approach: SegmentId;
  readonly groups: readonly LampGroup[];
}

/**
 * 每个受控进口道的灯头：一处主灯杆，停止线离它的灯头超过 NEAR_SIDE_DISTANCE 时进口右侧再加一处（signalPoles.ts），
 * 每处灯头上是同一套灯组。
 * 主灯杆按 ApproachPoleOptions.main 的顺序取第一个放得下的位置：灯头按实物大小（REAL_UNIT）不与已经放好的灯头重叠，
 * 灯杆离已有的灯杆不小于 MIN_POLE_GAP。两个进口道的直行出口是同一条臂时（Y 形路口、立交匝道接地面道路的路口），
 * 出口右侧同一处悬臂只挂正对着它的那个进口道的灯头，另一个进口道改用后面的位置。
 */
export function signalHeadPlacements(
  j: JunctionGeometry,
  plan: SignalPlan,
  segmentOf: (id: SegmentId) => SegmentGeometry | undefined,
): SignalHeadPlacement[] {
  const todo: { approach: SegmentId; groups: readonly LampGroup[]; options: ApproachPoleOptions }[] = [];
  const seen = new Set<number>();
  for (const arm of j.arms) {
    const s = arm.segmentId;
    if (seen.has(s)) continue;
    seen.add(s);
    const groups = lampGroups(j, plan, s);
    if (groups.length === 0) continue;
    const options = approachPoleOptions(j, s, segmentOf);
    if (options) todo.push({ approach: s, groups, options });
  }
  // sort 是稳定的：rank 相同时按臂的顺序
  todo.sort((a, b) => a.options.rank - b.options.rank);
  const out: SignalHeadPlacement[] = [];
  const fits = (p: PolePlacement, groups: number) =>
    out.every(
      (h) =>
        Math.hypot(h.base.x - p.base.x, h.base.y - p.base.y) >= MIN_POLE_GAP &&
        !convexOverlap(headFootprint(h, h.groups.length), headFootprint(p, groups)),
    );
  const mains: PolePlacement[] = [];
  for (const { approach, groups, options } of todo) {
    const main = options.main.find((p) => fits(p, groups.length)) ?? options.main[0]!;
    mains.push(main);
    out.push({ ...main, approach, groups });
  }
  // 进口一侧的增设是"可根据实际需要"，等每个进口道的主灯杆都放好以后再加，不占别的进口道的位置
  todo.forEach(({ approach, groups, options }, i) => {
    const main = mains[i]!;
    if (main === options.near) return;
    const a = headAnchor(main);
    const far = Math.hypot(a.x - options.stopLine.x, a.y - options.stopLine.y) > NEAR_SIDE_DISTANCE;
    if (far && fits(options.near, groups.length)) out.push({ ...options.near, approach, groups });
  });
  return out;
}

/** 两根灯杆之间的最小距离（米）。 */
const MIN_POLE_GAP = 1;

/** 灯头挂点的水平位置：悬臂末端，柱式时是杆顶。 */
export function headAnchor(p: PolePlacement): Vec2 {
  return p.armEnd ?? p.base;
}

/**
 * 灯头（groups 组灯的灯箱）在平面上的外形，四个角逆时针。unit 是一个发光单元的间距（米），
 * 默认按实物大小；画面里灯头随镜头距离放大，见 SignalLights.ts。
 */
export function headFootprint(p: PolePlacement, groups: number, unit = REAL_UNIT): Vec2[] {
  const a = headAnchor(p);
  const f = { x: Math.cos(p.heading), y: Math.sin(p.heading) };
  const l = { x: -f.y, y: f.x };
  const w = (((groups - 1) * GROUP_PITCH + HOUSING.width) / 2) * unit;
  const d0 = (REACH - FOOT_DEPTH / 2) * unit;
  const d1 = (REACH + FOOT_DEPTH / 2) * unit;
  const at = (d: number, s: number): Vec2 => ({ x: a.x + f.x * d + l.x * s, y: a.y + f.y * d + l.y * s });
  return [at(d0, -w), at(d1, -w), at(d1, w), at(d0, w)];
}

/** 两个凸多边形的内部相交（只碰到边不算）：分离轴检验。 */
export function convexOverlap(a: readonly Vec2[], b: readonly Vec2[]): boolean {
  for (const poly of [a, b]) {
    for (let i = 0; i < poly.length; i++) {
      const p = poly[i]!;
      const q = poly[(i + 1) % poly.length]!;
      const nx = q.y - p.y;
      const ny = p.x - q.x;
      let aMin = Infinity;
      let aMax = -Infinity;
      let bMin = Infinity;
      let bMax = -Infinity;
      for (const v of a) {
        const t = v.x * nx + v.y * ny;
        aMin = Math.min(aMin, t);
        aMax = Math.max(aMax, t);
      }
      for (const v of b) {
        const t = v.x * nx + v.y * ny;
        bMin = Math.min(bMin, t);
        bMax = Math.max(bMax, t);
      }
      if (aMax <= bMin + 1e-9 || bMax <= aMin + 1e-9) return false;
    }
  }
  return true;
}

// ---------- 网格 ----------
// 灯头的几何按"一个发光单元的间距 = 1"建在挂点的局部坐标里：本地 +x（东）是灯面朝向，实例矩阵再绕竖直轴转到灯面的方位角。
// 大小随镜头距离变时只改着色器里的缩放（SignalLights），不改实例矩阵；灯组在灯头上的横向位置也在着色器里加（按实例的属性），
// 这样一种外形（灯箱、圆形单元、左转箭头单元、右转箭头单元）只要一个 InstancedMesh。

/** 灯面法向的仰角：灯面朝外、斜向上，从游戏的俯视镜头里也看得到灯色和箭头。 */
const FACE_TILT = (55 * Math.PI) / 180;
const HOUSING = { width: 3.2, height: 1.2, depth: 0.5 } as const;
/** 相邻两组灯的中心距（按单元间距计）。 */
export const GROUP_PITCH = 3.5;
/** 发光单元的间距与 signalLampSize（禁行圆牌直径 × 0.65）之比：拉近时接近 400 mm 灯具的实物间距。 */
export const UNIT_RATIO = 0.75;
/** 按实物大小时发光单元的间距（米）：镜头拉到最近时的灯头大小，约 0.44 m。 */
export const REAL_UNIT = signalLampSize(0) * UNIT_RATIO;
const LAMP_SIZE = 0.9;
/** 倾斜的灯箱最高点在灯箱中心以上的高度：灯箱整个挂在挂点下面。 */
const HANG = (HOUSING.height / 2) * Math.cos(FACE_TILT) + (HOUSING.depth / 2) * Math.sin(FACE_TILT);
/**
 * 灯箱中心在挂点前方（灯面朝向）的距离：灯箱最靠后的一点也在挂点前面，
 * 悬臂和灯杆在灯箱后面，从驶来方向的斜俯视镜头里不压在灯面上。
 */
const REACH = (HOUSING.height / 2) * Math.sin(FACE_TILT) + (HOUSING.depth / 2) * Math.cos(FACE_TILT) + 0.1;
/** 倾斜的灯箱在平面上沿灯面朝向的长度（按单元间距计）。 */
const FOOT_DEPTH = HOUSING.height * Math.sin(FACE_TILT) + HOUSING.depth * Math.cos(FACE_TILT);

/**
 * 灯面坐标系：x 指向驾驶员的右侧（驶来的车面朝 −东，右侧是北），y 是灯面上的"上"，z 是灯面法向。
 * 箭头贴图的左就是驾驶员的左。
 */
function faceBasis(): Matrix4 {
  const c = Math.cos(FACE_TILT);
  const s = Math.sin(FACE_TILT);
  const x = new Vector3().copy(THREE_NORTH);
  const y = new Vector3().copy(THREE_EAST).multiplyScalar(-s).addScaledVector(THREE_UP, c);
  const z = new Vector3().copy(THREE_EAST).multiplyScalar(c).addScaledVector(THREE_UP, s);
  const at = new Vector3().copy(THREE_UP).multiplyScalar(-HANG).addScaledVector(THREE_EAST, REACH);
  return new Matrix4().makeBasis(x, y, z).setPosition(at);
}

/** 一组灯的灯箱（深灰色的盒子），中心在灯组的横向位置 0。 */
export function housingGeometry(): BufferGeometry {
  return new BoxGeometry(HOUSING.width, HOUSING.height, HOUSING.depth).applyMatrix4(faceBasis());
}

/** 一个发光单元：贴在灯箱正面的方片，圆形或箭头由贴图给出（圆片外透明），中心在横向位置 0。 */
export function lampGeometry(): BufferGeometry {
  return new PlaneGeometry(LAMP_SIZE, LAMP_SIZE).translate(0, 0, HOUSING.depth / 2 + 0.01).applyMatrix4(faceBasis());
}

/**
 * 圆形发光单元的贴图：白色圆片，圆片外透明，乘上按实例的颜色。
 * 不用 CircleGeometry：大地图上有近两万个圆形单元，每个几十个三角形，全图在画面里时比方片加贴图慢得多。
 */
export function circleLampTexture(): CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const g = canvas.getContext('2d')!;
  g.beginPath();
  g.arc(size / 2, size / 2, size / 2 - 2, 0, Math.PI * 2);
  g.fillStyle = '#ffffff';
  g.fill();
  const t = new CanvasTexture(canvas);
  t.colorSpace = SRGBColorSpace;
  return t;
}

/** 灯头上 n 组灯里第 i 组（从驾驶员的左到右）的中心，按单元间距计，灯头中心为 0。 */
export function groupOffset(i: number, n: number): number {
  return (i - (n - 1) / 2) * GROUP_PITCH;
}

/** 着色器里横向位置的局部向量：单元间距为 1 时沿驾驶员右侧 x 个单位。 */
export function slotVector(x: number, out: Vector3): Vector3 {
  return out.copy(THREE_NORTH).multiplyScalar(x);
}
