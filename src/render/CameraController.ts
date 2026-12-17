import { MathUtils, PerspectiveCamera, Plane, Raycaster, Vector2, Vector3 } from 'three';
import { FLAT_GROUND, type Ground, rayGroundHit } from '../core/ground';
import type { Vec3 } from '../core/math/types';
import { type ScreenRect, revealPose } from './cameraReveal';
import { THREE_NORTH, THREE_UP, elevationToThreeY, fromThree, fromThreeXY, toThree, toThreeXY } from './coords';
import { groundAxes, placeOrbitCamera } from './orbitCamera';

const MIN_DISTANCE = 15;
/** 画面四角的归一化设备坐标。 */
const CORNERS = [
  [-1, -1],
  [1, -1],
  [1, 1],
  [-1, 1],
] as const;
const _ndc = new Vector2();
const _hit = new Vector3();
const MAX_DISTANCE = 3000;
const MIN_PITCH = MathUtils.degToRad(15);
const MAX_PITCH = MathUtils.degToRad(89);

/** 阻尼系数（1/秒）：越大越跟手。 */
const DAMPING = 10;
const KEY_PAN_SPEED = 1.0; // 每秒平移 = 距离 × 该值
const KEY_YAW_SPEED = MathUtils.degToRad(90);
const KEY_PITCH_SPEED = MathUtils.degToRad(45);
const DRAG_YAW_PER_PX = MathUtils.degToRad(0.3);
const DRAG_PITCH_PER_PX = MathUtils.degToRad(0.2);
const WHEEL_ZOOM_PER_PX = 0.0015;
/** 看全一片区域时的俯仰：斜俯视，既看得出路网的形状，又有立体感。 */
const OVERVIEW_PITCH = MathUtils.degToRad(55);
/** 看全一片区域时，区域的角点在画面里最多到 NDC 的这个比例，四周留出边距（也给界面面板留位置）。 */
const OVERVIEW_FILL = 0.85;
/** 起伏地面上，相机比它所在位置的地面至少高这么多（米），再加近裁剪面距离。 */
const CAMERA_CLEARANCE = 2;

/** 存进快照的镜头：目标点（core 坐标，米）、距离（米）、yaw、pitch（弧度，同 OrbitState）。 */
export interface CameraView {
  readonly x: number;
  readonly y: number;
  readonly distance: number;
  readonly yaw: number;
  readonly pitch: number;
}

interface OrbitState {
  /** 目标点（Three.js 坐标），总在地面上 */
  target: Vector3;
  distance: number;
  /** 绕竖直轴的旋转；0 = 朝北 */
  yaw: number;
  /** 俯仰；90° = 正俯视 */
  pitch: number;
}

const CAMERA_KEYS = new Set([
  'KeyW', 'KeyA', 'KeyS', 'KeyD',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'KeyQ', 'KeyE', 'KeyR', 'KeyF',
]);

/**
 * 围绕地面目标点的轨道相机。所有输入先改“期望状态”，每帧让当前状态指数逼近，得到平滑的阻尼手感。
 * 只处理相机本身；鼠标按钮的分派在 ToolManager。
 */
export class CameraController {
  private readonly desired: OrbitState;
  private readonly current: OrbitState;
  private readonly heldKeys = new Set<string>();
  /** 已松开、但还要在下一帧生效一次的键：按下和松开落在同一帧之间时，轻点也能挪一点 */
  private readonly pendingRelease = new Set<string>();
  /** 手动平移（右键拖动、触控板滑动、WASD）的次数：跟随车辆时据此判断玩家是否动过相机。缩放和旋转不计。 */
  panCount = 0;
  private viewportWidth = 1;
  private viewportHeight = 1;
  private readonly raycaster = new Raycaster();
  private readonly groundPlane = new Plane(THREE_UP.clone(), 0);
  /** 地面高度：目标点放在地面上，滚轮缩放的锚点、光标拾取都打在地面上。 */
  private ground: Ground = FLAT_GROUND;

  constructor(
    readonly camera: PerspectiveCamera,
    /** 目标点允许的范围：|x|、|z| ≤ boundsHalfSize */
    private readonly boundsHalfSize: number,
  ) {
    this.desired = {
      target: new Vector3(0, 0, 0),
      distance: 400,
      yaw: 0,
      pitch: MathUtils.degToRad(50),
    };
    this.current = { ...this.desired, target: this.desired.target.clone() };
    this.applyToCamera();
  }

  /** 当前（已平滑）的目标点，Three.js 坐标。 */
  get target(): Readonly<Vector3> {
    return this.current.target;
  }

  get distance(): number {
    return this.current.distance;
  }

  /** 目标点处一个屏幕像素对应的距离（米）。 */
  get worldPerPixel(): number {
    return (2 * this.current.distance * Math.tan(MathUtils.degToRad(this.camera.fov) / 2)) / this.viewportHeight;
  }

  /** 换路网时调用：目标点随之落到新的地面上。 */
  setGround(ground: Ground): void {
    this.ground = ground;
    this.placeTarget(this.desired.target);
    this.placeTarget(this.current.target);
    this.applyToCamera();
  }

  get yaw(): number {
    return this.current.yaw;
  }

  get pitch(): number {
    return this.current.pitch;
  }

  /** 世界的北（core +y）在画面里的方向：从屏幕正上方起顺时针的角度（弧度，−π ~ π），按当前（已平滑）的镜头。 */
  get northScreenAngle(): number {
    // 画面中心处，屏幕向上对应地面前方，屏幕向右对应地面右方
    const { forward, right } = groundAxes(this.current.yaw);
    return Math.atan2(THREE_NORTH.dot(right), THREE_NORTH.dot(forward));
  }

  /** 平滑转到北朝上（yaw 为 2π 的整数倍），俯仰和距离不变；转较近的一侧，最多转半圈。 */
  faceNorth(): void {
    const turn = 2 * Math.PI;
    this.desired.yaw = Math.round(this.desired.yaw / turn) * turn;
  }

  setViewportSize(width: number, height: number): void {
    this.viewportWidth = Math.max(1, width);
    this.viewportHeight = Math.max(1, height);
    this.camera.aspect = this.viewportWidth / this.viewportHeight;
    this.camera.updateProjectionMatrix();
  }

  /** 返回 true 表示这是相机按键。 */
  onKeyDown(e: KeyboardEvent): boolean {
    if (e.ctrlKey || e.metaKey || e.altKey) return false;
    if (!CAMERA_KEYS.has(e.code)) return false;
    this.heldKeys.add(e.code);
    this.pendingRelease.delete(e.code);
    return true;
  }

  onKeyUp(e: KeyboardEvent): void {
    if (this.heldKeys.has(e.code)) this.pendingRelease.add(e.code);
  }

  /** 窗口失焦时松开所有键，避免“卡键”一直平移。 */
  releaseAllKeys(): void {
    this.heldKeys.clear();
    this.pendingRelease.clear();
  }

  /** 中键拖动。 */
  rotateByPixels(dx: number, dy: number): void {
    // 像第一人称转头：向右拖，视线向右转（yaw 正方向是向左转）
    this.desired.yaw -= dx * DRAG_YAW_PER_PX;
    this.desired.pitch = clampPitch(this.desired.pitch + dy * DRAG_PITCH_PER_PX);
  }

  /** 右键拖动：抓住地面拖动。 */
  panByPixels(dx: number, dy: number): void {
    const d = this.desired;
    const worldPerPx =
      (2 * d.distance * Math.tan(MathUtils.degToRad(this.camera.fov) / 2)) / this.viewportHeight;
    // 斜视时屏幕纵向对应的地面距离被拉长；限制放大倍数免得低俯仰时一下飞出去
    const forwardScale = worldPerPx / Math.max(Math.sin(d.pitch), 0.35);
    const { forward, right } = groundAxes(d.yaw);
    d.target.addScaledVector(right, -dx * worldPerPx);
    d.target.addScaledVector(forward, dy * forwardScale);
    this.placeTarget(d.target);
    if (dx !== 0 || dy !== 0) this.panCount++;
  }

  /** 镜头要到的位置（期望状态，不受平滑影响）。 */
  getView(): CameraView {
    const d = this.desired;
    const p = fromThreeXY(d.target);
    return { x: p.x, y: p.y, distance: d.distance, yaw: d.yaw, pitch: d.pitch };
  }

  /** 恢复快照里的镜头；距离、俯仰、目标点限制在允许范围内。immediate 同 frameGroundRect。 */
  setView(view: CameraView, immediate: boolean): void {
    const d = this.desired;
    toThreeXY(view, 0, d.target);
    this.placeTarget(d.target);
    d.distance = MathUtils.clamp(view.distance, MIN_DISTANCE, MAX_DISTANCE);
    d.yaw = view.yaw;
    d.pitch = clampPitch(view.pitch);
    if (immediate) {
      const c = this.current;
      c.target.copy(d.target);
      c.distance = d.distance;
      c.yaw = d.yaw;
      c.pitch = d.pitch;
      this.applyToCamera();
    }
  }

  /** 镜头平滑飞到 p（Three.js 坐标）上方：目标点移到 p，离目标点超过 maxDistance 时拉近到 maxDistance；朝向和俯仰不变，不计入手动平移。 */
  flyTo(p: Readonly<Vector3>, maxDistance: number): void {
    this.moveTargetTo(p);
    this.desired.distance = Math.min(this.desired.distance, maxDistance);
  }

  /** 把目标点移到 p（Three.js 坐标，只取水平位置，高度落到地面上），用于跟随车辆；不计入手动平移。 */
  moveTargetTo(p: Readonly<Vector3>): void {
    const d = this.desired;
    d.target.copy(p);
    this.placeTarget(d.target);
  }

  /**
   * 朝北斜俯视，把地面上的矩形（Three.js 的 x、z 范围）整个放进画面。immediate 为真时直接到位（开局），
   * 否则和其他输入一样平滑过去。距离不超过最大距离；放不下时取最大距离。
   */
  frameGroundRect(minX: number, minZ: number, maxX: number, maxZ: number, immediate: boolean): void {
    const d = this.desired;
    d.target.set((minX + maxX) / 2, 0, (minZ + maxZ) / 2);
    this.placeTarget(d.target);
    d.yaw = 0;
    d.pitch = OVERVIEW_PITCH;
    const probe = new PerspectiveCamera(this.camera.fov, this.camera.aspect, 1, 100000);
    const corners = [
      new Vector3(minX, 0, minZ),
      new Vector3(maxX, 0, minZ),
      new Vector3(minX, 0, maxZ),
      new Vector3(maxX, 0, maxZ),
    ];
    for (const c of corners) c.y = this.groundY(c);
    const fits = (distance: number): boolean => {
      placeOrbitCamera(probe, d.target, distance, d.yaw, d.pitch);
      return corners.every((c) => {
        const p = c.clone().project(probe);
        return p.z < 1 && Math.abs(p.x) <= OVERVIEW_FILL && Math.abs(p.y) <= OVERVIEW_FILL;
      });
    };
    // 画面里的范围随距离单调变大，二分找刚好放得下的距离
    let lo = MIN_DISTANCE;
    let hi = MAX_DISTANCE;
    if (fits(lo)) hi = lo;
    else if (!fits(hi)) lo = hi;
    while (hi - lo > 1) {
      const mid = (lo + hi) / 2;
      if (fits(mid)) hi = mid;
      else lo = mid;
    }
    d.distance = hi;
    if (immediate) {
      const c = this.current;
      c.target.copy(d.target);
      c.distance = d.distance;
      c.yaw = d.yaw;
      c.pitch = d.pitch;
      this.applyToCamera();
    }
  }

  /**
   * 镜头避让：points（Three.js 坐标）有落在 blockers（界面面板）里或画面外的，就平滑平移镜头，
   * 让它们的包围框中心到 free 的中心，放不下时拉远（见 cameraReveal.ts）。返回是否动了镜头。不计入手动平移。
   */
  reveal(points: readonly Vector3[], blockers: readonly ScreenRect[], free: ScreenRect): boolean {
    const d = this.desired;
    const viewport = { width: this.viewportWidth, height: this.viewportHeight };
    const pose = revealPose(this.camera.fov, viewport, d, points, blockers, free, MAX_DISTANCE, (t) => this.groundY(t));
    if (!pose) return false;
    d.target.copy(pose.target);
    this.placeTarget(d.target);
    d.distance = pose.distance;
    return true;
  }

  /**
   * 镜头看到的地面范围：画面四角的视线与目标点所在高度的水平面的交点，取 core 坐标的外接矩形。
   * 视线打不到这个平面（朝天）或交点水平距离超过 maxReach 时，取视线水平方向上 maxReach 处。镜头比目标点高出 maxHeight 以上时为 null。
   */
  groundViewRect(maxHeight: number, maxReach: number): { minX: number; minY: number; maxX: number; maxY: number } | null {
    const cam = this.camera;
    const o = cam.position;
    const planeY = this.current.target.y;
    if (o.y - planeY > maxHeight) return null;
    cam.updateMatrixWorld();
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [nx, ny] of CORNERS) {
      _ndc.set(nx, ny);
      this.raycaster.setFromCamera(_ndc, cam);
      const d = this.raycaster.ray.direction;
      const flat = Math.hypot(d.x, d.z);
      let t = d.y < -1e-6 ? (planeY - o.y) / d.y : Infinity;
      if (!this.ground.flat) {
        // 起伏地面：视线与地面的第一个交点；打不到地面（朝天、超出查找范围）时取 maxReach 处
        const hit = rayGroundHit(fromThree(o), fromThree(d), this.ground);
        t = hit ? o.distanceTo(toThree(hit)) : Infinity;
      }
      if (flat * t > maxReach) t = flat > 1e-9 ? maxReach / flat : 0;
      const { x, y } = fromThreeXY(_hit.set(o.x + d.x * t, planeY, o.z + d.z * t));
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
    return { minX, minY, maxX, maxY };
  }

  /** 沿视线 depth 米处一个屏幕像素对应的距离（米）。 */
  metersPerPixel(depth: number): number {
    return (2 * depth * Math.tan(MathUtils.degToRad(this.camera.fov) / 2)) / this.viewportHeight;
  }

  /** 屏幕坐标（相对画布，CSS 像素）处的光标射线。返回共享对象，用完即弃。 */
  screenRay(screenX: number, screenY: number): Raycaster {
    const ndc = new Vector2((screenX / this.viewportWidth) * 2 - 1, -(screenY / this.viewportHeight) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    return this.raycaster;
  }

  /** 滚轮朝光标缩放：光标下的地面点在缩放前后保持在光标下。 */
  zoomAt(screenX: number, screenY: number, deltaPx: number): void {
    const d = this.desired;
    const newDistance = MathUtils.clamp(
      d.distance * Math.exp(deltaPx * WHEEL_ZOOM_PER_PX),
      MIN_DISTANCE,
      MAX_DISTANCE,
    );
    const k = newDistance / d.distance;
    const hit = this.pickAboveGround(screenX, screenY, 0);
    if (hit) {
      // 以光标点为中心做位似变换：目标点和相机位置同比缩向光标点，视线方向不变；目标点再落回地面
      const anchor = toThree(hit);
      d.target.sub(anchor).multiplyScalar(k).add(anchor);
      this.placeTarget(d.target);
    }
    d.distance = newDistance;
  }

  /**
   * 屏幕坐标（相对画布，CSS 像素）→ 光标射线与"离地 height 的曲面"的交点（core 坐标）；没有交点时为 null。
   * 平地时就是与水平面求交。
   */
  pickAboveGround(screenX: number, screenY: number, height: number): Vec3 | null {
    const ray = this.screenRay(screenX, screenY).ray;
    return rayGroundHit(fromThree(ray.origin), fromThree(ray.direction), this.ground, height);
  }

  /** 屏幕坐标（相对画布，CSS 像素）→ 射线与 Three.js 水平面 y = planeY 的交点。用于"与某条路同高"的拾取。 */
  pickGroundThree(screenX: number, screenY: number, planeY: number): Vector3 | null {
    const ndc = new Vector2(
      (screenX / this.viewportWidth) * 2 - 1,
      -(screenY / this.viewportHeight) * 2 + 1,
    );
    this.raycaster.setFromCamera(ndc, this.camera);
    this.groundPlane.constant = -planeY;
    return this.raycaster.ray.intersectPlane(this.groundPlane, new Vector3());
  }

  update(dt: number): void {
    this.applyHeldKeys(dt);
    for (const code of this.pendingRelease) this.heldKeys.delete(code);
    this.pendingRelease.clear();

    const c = this.current;
    const d = this.desired;
    const a = 1 - Math.exp(-DAMPING * dt);
    c.target.lerp(d.target, a);
    // 距离在对数空间插值，远近缩放的手感一致
    c.distance = Math.exp(MathUtils.lerp(Math.log(c.distance), Math.log(d.distance), a));
    c.yaw = MathUtils.lerp(c.yaw, d.yaw, a);
    c.pitch = MathUtils.lerp(c.pitch, d.pitch, a);

    this.applyToCamera();
  }

  private applyHeldKeys(dt: number): void {
    if (this.heldKeys.size === 0) return;
    const k = this.heldKeys;
    const d = this.desired;
    const axis = (pos: boolean, neg: boolean): number => (pos ? 1 : 0) - (neg ? 1 : 0);
    const moveF = axis(k.has('KeyW') || k.has('ArrowUp'), k.has('KeyS') || k.has('ArrowDown'));
    const moveR = axis(k.has('KeyD') || k.has('ArrowRight'), k.has('KeyA') || k.has('ArrowLeft'));
    if (moveF !== 0 || moveR !== 0) {
      const step = d.distance * KEY_PAN_SPEED * dt;
      const { forward, right } = groundAxes(d.yaw);
      d.target.addScaledVector(forward, moveF * step).addScaledVector(right, moveR * step);
      this.placeTarget(d.target);
      this.panCount++;
    }
    d.yaw += axis(k.has('KeyQ'), k.has('KeyE')) * KEY_YAW_SPEED * dt;
    d.pitch = clampPitch(d.pitch + axis(k.has('KeyR'), k.has('KeyF')) * KEY_PITCH_SPEED * dt);
  }

  private applyToCamera(): void {
    const c = this.current;
    placeOrbitCamera(this.camera, c.target, c.distance, c.yaw, c.pitch);
    // 近裁剪面随距离放大，保住远景的深度精度
    const near = MathUtils.clamp(c.distance * 0.02, 0.3, 40);
    if (!this.ground.flat) {
      // 相机不入地：低于所在位置的地面时抬高，仍朝向目标点
      const lowest = this.groundY(this.camera.position) + CAMERA_CLEARANCE + near;
      if (this.camera.position.y < lowest) {
        this.camera.position.y = lowest;
        this.camera.lookAt(c.target);
        this.camera.updateMatrixWorld();
      }
    }
    if (Math.abs(this.camera.near - near) > 1e-3) {
      this.camera.near = near;
      this.camera.updateProjectionMatrix();
    }
  }

  /** 目标点限制在地图范围内，并放到地面上。 */
  private placeTarget(t: Vector3): void {
    const h = this.boundsHalfSize;
    t.x = MathUtils.clamp(t.x, -h, h);
    t.z = MathUtils.clamp(t.z, -h, h);
    t.y = this.groundY(t);
  }

  /** Three.js 点 t 的水平位置处地面的 Three.js y 值。 */
  private groundY(t: Readonly<Vector3>): number {
    const p = fromThreeXY(t as Vector3);
    return elevationToThreeY(this.ground.heightAt(p.x, p.y));
  }
}

function clampPitch(p: number): number {
  return MathUtils.clamp(p, MIN_PITCH, MAX_PITCH);
}
