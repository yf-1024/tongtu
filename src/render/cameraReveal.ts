import { PerspectiveCamera, Plane, Ray, Vector2, Vector3 } from 'three';
import { THREE_UP } from './coords';
import { placeOrbitCamera } from './orbitCamera';

// 镜头避让：选中的对象被底部面板挡住时，算出把它移到面板上方可见区域中部的镜头（只平移，放不下时拉远）。

/** 屏幕上的矩形（CSS 像素，相对画布左上角）。 */
export interface ScreenRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface OrbitPose {
  readonly target: Vector3;
  readonly distance: number;
  readonly yaw: number;
  readonly pitch: number;
}

/** 点离面板边缘至少这么多像素才算看得见。 */
const BLOCK_MARGIN = 4;
/** 每个距离上把包围框中心对准目标位置的迭代次数：透视下一次平移不能精确对准，两三次就够了。 */
const CENTER_ITERATIONS = 3;

/**
 * 镜头在 pose 时，points（Three.js 坐标）里有点落在 blockers 里或画面外，就返回新的目标点和距离：
 * 朝向、俯仰不变，点的包围框中心对准 free 的中心；在当前距离放不进 free 时拉远到刚好放得下（最多 maxDistance）。
 * 都看得见、或 free 太小时返回 null。groundY 给出目标点水平位置处地面的 Three.js y 值：目标点平移后落回地面。
 */
export function revealPose(
  fov: number,
  viewport: { readonly width: number; readonly height: number },
  pose: OrbitPose,
  points: readonly Vector3[],
  blockers: readonly ScreenRect[],
  free: ScreenRect,
  maxDistance: number,
  groundY: (target: Readonly<Vector3>) => number,
): { target: Vector3; distance: number } | null {
  if (points.length === 0 || free.right - free.left < 40 || free.bottom - free.top < 40) return null;
  const probe = new PerspectiveCamera(fov, viewport.width / viewport.height, 1, 100000);
  const project = (target: Vector3, distance: number): Vector2[] | null => {
    placeOrbitCamera(probe, target, distance, pose.yaw, pose.pitch);
    const out: Vector2[] = [];
    for (const p of points) {
      const v = p.clone().project(probe);
      if (v.z >= 1) return null;
      out.push(new Vector2(((v.x + 1) / 2) * viewport.width, ((1 - v.y) / 2) * viewport.height));
    }
    return out;
  };
  const now = project(pose.target, pose.distance);
  if (now && now.every((s) => visible(s, viewport, blockers))) return null;

  // 求平移量用的水平面取在这些点的平均高度上（不是地面）：平移镜头时，同一高度上的点在屏幕上整体移动，
  // 包围框中心和目标位置都要在对象所在的高度上取，高架上的对象才对得准
  const planeY = points.reduce((sum, p) => sum + p.y, 0) / points.length;
  const plane = new Plane(THREE_UP.clone(), -planeY);
  const ray = new Ray();
  const groundAt = (s: Vector2): Vector3 | null => {
    const ndc = new Vector3((s.x / viewport.width) * 2 - 1, -(s.y / viewport.height) * 2 + 1, 0.5);
    ray.origin.copy(probe.position);
    ray.direction.copy(ndc.unproject(probe)).sub(probe.position).normalize();
    return ray.intersectPlane(plane, new Vector3());
  };
  const goal = new Vector2((free.left + free.right) / 2, (free.top + free.bottom) / 2);
  /** 在 distance 上把包围框中心对准 free 的中心；返回目标点和是否整个放进了 free。 */
  const centered = (distance: number): { target: Vector3; fits: boolean } => {
    const target = pose.target.clone();
    for (let i = 0; i < CENTER_ITERATIONS; i++) {
      const s = project(target, distance);
      if (!s) break;
      const box = bounds(s);
      const from = groundAt(new Vector2((box.left + box.right) / 2, (box.top + box.bottom) / 2));
      const to = groundAt(goal);
      if (!from || !to) break;
      // 镜头整体平移 v 后，原来在屏幕某处的地面点变成 它 + v；要让 goal 处看到 from，v = from − to
      target.add(from.sub(to));
      target.y = groundY(target);
    }
    const s = project(target, distance);
    return { target, fits: !!s && inside(bounds(s), free) };
  };

  let best = centered(pose.distance);
  if (best.fits) return { target: best.target, distance: pose.distance };
  // 画面里的范围随距离单调变大，二分找刚好放得下的距离
  let lo = pose.distance;
  let hi = maxDistance;
  const far = centered(hi);
  if (!far.fits) return { target: far.target, distance: hi };
  best = far;
  while (hi - lo > Math.max(1, lo * 0.01)) {
    const mid = (lo + hi) / 2;
    const c = centered(mid);
    if (c.fits) {
      hi = mid;
      best = c;
    } else {
      lo = mid;
    }
  }
  return { target: best.target, distance: hi };
}

function visible(s: Vector2, viewport: { readonly width: number; readonly height: number }, blockers: readonly ScreenRect[]): boolean {
  if (s.x < 0 || s.y < 0 || s.x > viewport.width || s.y > viewport.height) return false;
  return !blockers.some(
    (b) => s.x > b.left - BLOCK_MARGIN && s.x < b.right + BLOCK_MARGIN && s.y > b.top - BLOCK_MARGIN && s.y < b.bottom + BLOCK_MARGIN,
  );
}

function bounds(s: readonly Vector2[]): ScreenRect {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const p of s) {
    left = Math.min(left, p.x);
    right = Math.max(right, p.x);
    top = Math.min(top, p.y);
    bottom = Math.max(bottom, p.y);
  }
  return { left, top, right, bottom };
}

function inside(a: ScreenRect, b: ScreenRect): boolean {
  return a.left >= b.left && a.right <= b.right && a.top >= b.top && a.bottom <= b.bottom;
}
