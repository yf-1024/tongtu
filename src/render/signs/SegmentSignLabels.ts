import { type Camera, type Group, Sprite, SpriteMaterial } from 'three';
import type { GeometryCache } from '../../core/geometry/GeometryCache';
import type { Vec3 } from '../../core/math/types';
import type { SegmentId } from '../../core/network/types';
import { toThreeComponents } from '../coords';
import { orbitDistanceOf, speedLimitScreenSize } from './signScale';
import { speedLimitTexture } from './signTextures';
import { type SignSheet, speedPairSheet, vehicleBanSheet } from './vehicleSignTextures';

// 交通工具限速、限行模式下每段路中点的标志（docs/modules/junction-signs.md"限速标志""限行标志"）。默认镜头距离及更远时
// 屏幕上固定大小，远看也认得出数字；拉近时缩小，近处不比禁行圆牌大（signScale.ts）。几块标志拼成一张贴图时按块数放大，每块与单独一块一样大。

const LIFT = 1;
/** 单独设定过限速的路段画得更不透明，按道路默认的稍淡，一眼能看出改过哪些路。 */
const DEFAULT_OPACITY = 0.7;

export interface SpeedLimitLabel {
  readonly segmentId: SegmentId;
  readonly kmh: number;
  /** 单独设定的限速。 */
  readonly custom: boolean;
  /** 小客车以外车型的限速（低于 kmh 才有）。 */
  readonly otherKmh?: number;
}

export interface VehicleBanLabel {
  readonly segmentId: SegmentId;
  /** 限行车型掩码（RoadSegment.bannedVehicleTypes），不为 0。 */
  readonly mask: number;
}

/** 一段路中点的一张标志：key 相同的共用材质。 */
interface SegmentSign {
  readonly segmentId: SegmentId;
  readonly key: string;
  readonly opacity: number;
  readonly sheet: () => SignSheet;
}

export class SegmentSignLabels {
  private readonly materials = new Map<string, { material: SpriteMaterial; width: number; height: number }>();
  private readonly sprites: Sprite[] = [];

  constructor(private readonly parent: Group) {}

  showSpeedLimits(geometry: GeometryCache, labels: readonly SpeedLimitLabel[]): void {
    this.show(
      geometry,
      labels.map((l) => ({
        segmentId: l.segmentId,
        key: `speed:${l.kmh}:${l.otherKmh ?? ''}:${l.custom || l.otherKmh !== undefined}`,
        opacity: l.custom || l.otherKmh !== undefined ? 1 : DEFAULT_OPACITY,
        sheet: () => (l.otherKmh === undefined ? { texture: speedLimitTexture(l.kmh), width: 1, height: 1 } : speedPairSheet(l.kmh, l.otherKmh)),
      })),
    );
  }

  showVehicleBans(geometry: GeometryCache, labels: readonly VehicleBanLabel[]): void {
    this.show(
      geometry,
      labels.map((l) => ({ segmentId: l.segmentId, key: `ban:${l.mask}`, opacity: 1, sheet: () => vehicleBanSheet(l.mask) })),
    );
  }

  clear(): void {
    for (const s of this.sprites) s.removeFromParent();
    this.sprites.length = 0;
  }

  dispose(): void {
    this.clear();
    for (const { material } of this.materials.values()) {
      material.map?.dispose();
      material.dispose();
    }
    this.materials.clear();
  }

  private show(geometry: GeometryCache, signs: readonly SegmentSign[]): void {
    this.clear();
    for (const l of signs) {
      const g = geometry.getSegment(l.segmentId);
      const pts = g?.centerline.points;
      if (!pts || pts.length === 0) continue;
      const p = midpoint(pts, g.centerline.lengths);
      const m = this.material(l);
      const s = new Sprite(m.material);
      s.userData['width'] = m.width;
      s.userData['height'] = m.height;
      s.renderOrder = 9;
      s.onBeforeRender = fitToCamera;
      toThreeComponents(p.x, p.y, p.z + LIFT, s.position);
      this.parent.add(s);
      this.sprites.push(s);
    }
  }

  private material(l: SegmentSign): { material: SpriteMaterial; width: number; height: number } {
    let m = this.materials.get(l.key);
    if (!m) {
      const sheet = l.sheet();
      m = {
        material: new SpriteMaterial({ map: sheet.texture, sizeAttenuation: false, depthTest: false, transparent: true, opacity: l.opacity }),
        width: sheet.width,
        height: sheet.height,
      };
      this.materials.set(l.key, m);
    }
    return m;
  }
}

/**
 * 渲染每个标志之前按当前镜头距离设定大小。这个类由工具建，拿不到 CameraController，只能从渲染时的相机推出距离。
 * 渲染器在 onBeforeRender 之后才用 matrixWorld 算 modelViewMatrix，所以这里更新矩阵当帧就生效；只改缩放，不重建对象。
 */
function fitToCamera(this: Sprite, _r: unknown, _s: unknown, camera: Camera): void {
  const k = speedLimitScreenSize(orbitDistanceOf(camera));
  const w = k * (this.userData['width'] as number);
  const h = k * (this.userData['height'] as number);
  if (this.scale.x === w && this.scale.y === h) return;
  this.scale.set(w, h, 1);
  this.updateMatrixWorld();
}

/** 折线按长度的中点。 */
function midpoint(points: readonly Vec3[], lengths: readonly number[]): Vec3 {
  const half = lengths[lengths.length - 1]! / 2;
  for (let i = 1; i < points.length; i++) {
    if (lengths[i]! >= half) {
      const a = points[i - 1]!;
      const b = points[i]!;
      const seg = lengths[i]! - lengths[i - 1]!;
      const t = seg > 0 ? (half - lengths[i - 1]!) / seg : 0;
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, z: a.z + (b.z - a.z) * t };
    }
  }
  return points[0]!;
}
