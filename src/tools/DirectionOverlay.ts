import { BufferAttribute, BufferGeometry, type Group, MeshBasicMaterial, Vector3 } from 'three';
import type { LaneGeometry, Polyline3, SegmentGeometry } from '../core/geometry/types';
import type { Vec2, Vec3 } from '../core/math/types';
import { toThreeComponents } from '../render/coords';
import { PreviewMeshes } from './PreviewMeshes';

// 编辑模式选中路段时，在路面上画这条路的 start → end 方向（issue #247，提案"主辅路的路口接法和加辅路"第 3 条）：
// 沿一条车道中线画窄色带，沿线隔一段一个箭头，尖端朝 end。"加辅路"的左侧、右侧，进出口的驶出、驶入都按路段 start → end 说，
// 有了它就不用脑补哪一端是 start。起点一侧不另画标记：箭头尾巴就是 start 一侧，同一串箭头在接缝处也有起点标记会像中途又开始了。
// 不画在路段中心线上：主干路的中央分隔带（绿化 0.2 m、护栏更高）高出路面，中心线正好在它中间，色带和箭头会被挡住。
// 单独一层，不动 ChainHandles（#238 正在改）。拾取走 RoadRenderer 的路面网格和手柄的地面距离，这一层不参与，不挡点选和拖手柄。
// 只在选中、编辑时才有网格（RoadEditor 在选中变化时建，取消选中、切出编辑模式时清掉），浏览时没有，不加常规画面的绘制调用。

/** 色带的半宽（米）：压在一条车道中线附近，相邻车道还看得见。 */
const BAND_HALF_WIDTH = 0.8;
/** 高出路面（米）：在标线（+2 cm）之上，并配合 polygonOffset 避免和路面 z-fighting。 */
const LIFT = 0.12;
/** 箭头：间距、长度、半宽（米）。 */
const HEAD_SPACING = 24;
const HEAD_LENGTH = 7;
const HEAD_HALF_WIDTH = 3.2;
/** 选中高亮是蓝色，方向用绿色分开；贴地的一条带子，和虚影、手柄的绿色方形不混。 */
export const DIRECTION_COLOR = 0x2ed573;

/** 一条要画方向的路段中心线：从 start 到 end、已裁到两端路口外（路段中心线或最靠中央的同向车道中线）。 */
export type DirectionPath = Pick<Polyline3, 'points'>;

/**
 * 方向画在哪条线上：路段 start → end 方向最靠中央的一条机动车道（车道中线），没有这样的车道时用路段中心线。
 * 车道中线在路面上，避开中央分隔带；车道随进口道展宽、附加车道横移时中线也跟着让，位置和路面一致。
 */
export function directionPath(segment: Pick<SegmentGeometry, 'centerline' | 'lanes'>): DirectionPath {
  let best: LaneGeometry | null = null;
  for (const lane of segment.lanes) {
    if (lane.direction !== 'forward' || lane.use === 'bike') continue;
    if (best === null || Math.abs(lane.offset) < Math.abs(best.offset)) best = lane;
  }
  return best?.path ?? segment.centerline;
}

/** 同一时刻的方向指示：所有选中路段合成一个网格（一次绘制调用），换成新的选中时整块重建。 */
export class DirectionOverlay {
  private readonly material = new MeshBasicMaterial({
    color: DIRECTION_COLOR,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -8,
  });
  private readonly meshes = new PreviewMeshes(this.material, 6);
  private key: string | null = null;

  /** key 相同不重建；没有路段时清空。 */
  set(parent: Group, key: string, paths: readonly DirectionPath[]): void {
    if (key === this.key) return;
    this.key = key;
    const geometry = directionGeometry(paths);
    this.meshes.set(parent, geometry ? [geometry] : []);
  }

  clear(): void {
    this.meshes.clear();
    this.key = null;
  }
}

/** 沿每条中心线一段方向指示的网格（色带 + 朝 end 的箭头）；没有画得出来的中心线时返回 null。调用方负责 dispose。 */
export function directionGeometry(paths: readonly DirectionPath[]): BufferGeometry | null {
  const pos: number[] = [];
  const v = new Vector3();
  const put = (p: Vec3): void => {
    toThreeComponents(p.x, p.y, p.z + LIFT, v);
    pos.push(v.x, v.y, v.z);
  };
  const tri = (a: Vec3, b: Vec3, c: Vec3): void => {
    put(a);
    put(b);
    put(c);
  };
  for (const path of paths) addPath(path.points, tri);
  if (pos.length === 0) return null;
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  const normal = new Float32Array(pos.length);
  for (let i = 1; i < normal.length; i += 3) normal[i] = 1;
  geometry.setAttribute('normal', new BufferAttribute(normal, 3));
  geometry.computeBoundingSphere();
  return geometry;
}

/** 一条中心线上的色带和箭头。中心线少于两个点或长度不到 1 m 时不画。 */
function addPath(points: readonly Vec3[], tri: (a: Vec3, b: Vec3, c: Vec3) => void): void {
  if (points.length < 2) return;
  const cum = pathLengths(points);
  const total = cum[cum.length - 1]!;
  if (total < 1) return;
  // 色带：每个采样点按前后两点取单位切向，左右各半个带宽
  for (let i = 0; i + 1 < points.length; i++) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const t0 = pointTangent(points, i);
    const t1 = pointTangent(points, i + 1);
    const aL = { ...a, x: a.x - t0.y * BAND_HALF_WIDTH, y: a.y + t0.x * BAND_HALF_WIDTH };
    const aR = { ...a, x: a.x + t0.y * BAND_HALF_WIDTH, y: a.y - t0.x * BAND_HALF_WIDTH };
    const bL = { ...b, x: b.x - t1.y * BAND_HALF_WIDTH, y: b.y + t1.x * BAND_HALF_WIDTH };
    const bR = { ...b, x: b.x + t1.y * BAND_HALF_WIDTH, y: b.y - t1.x * BAND_HALF_WIDTH };
    tri(aL, aR, bR);
    tri(aL, bR, bL);
  }
  // 箭头：从 end 往回每 HEAD_SPACING 一个，末端一定有一个；路段比头长短时头和宽按路长一起缩，不压成横条
  const headLength = Math.min(HEAD_LENGTH, total * 0.6);
  const headHalfWidth = (HEAD_HALF_WIDTH * headLength) / HEAD_LENGTH;
  const tips = [total];
  for (let s = total - HEAD_SPACING; s >= headLength; s -= HEAD_SPACING) tips.unshift(s);
  for (const tip of tips) {
    const head = sampleAt(points, cum, tip);
    const base = sampleAt(points, cum, tip - headLength);
    const bl = { ...base.at, x: base.at.x - base.tangent.y * headHalfWidth, y: base.at.y + base.tangent.x * headHalfWidth };
    const br = { ...base.at, x: base.at.x + base.tangent.y * headHalfWidth, y: base.at.y - base.tangent.x * headHalfWidth };
    tri(bl, br, head.at);
  }
}

/** 各采样点之间的累计长度（米，按平面距离，高程差不计）。 */
function pathLengths(points: readonly Vec3[]): number[] {
  const out = [0];
  for (let i = 1; i < points.length; i++) out.push(out[i - 1]! + Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y));
  return out;
}

/** 采样点 i 处的单位切向（前后两点的方向，端点用相邻一点）。 */
function pointTangent(points: readonly Vec3[], i: number): Vec2 {
  const a = points[Math.max(0, i - 1)]!;
  const b = points[Math.min(points.length - 1, i + 1)]!;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  return len > 0 ? { x: dx / len, y: dy / len } : { x: 1, y: 0 };
}

/** 弧长 s 处的中心线点和单位切向。 */
function sampleAt(points: readonly Vec3[], cum: readonly number[], s: number): { at: Vec3; tangent: Vec2 } {
  const x = Math.min(Math.max(s, 0), cum[cum.length - 1]!);
  let i = 1;
  while (i < cum.length - 1 && cum[i]! < x) i++;
  const a = points[i - 1]!;
  const b = points[i]!;
  const span = cum[i]! - cum[i - 1]!;
  const t = span > 0 ? (x - cum[i - 1]!) / span : 0;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  return {
    at: { x: a.x + dx * t, y: a.y + dy * t, z: a.z + (b.z - a.z) * t },
    tangent: len > 0 ? { x: dx / len, y: dy / len } : { x: 1, y: 0 },
  };
}
