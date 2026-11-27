import { DoubleSide, type Group, Mesh, MeshBasicMaterial, RingGeometry } from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import type { Vec3 } from '../../core/math/types';
import { layFlat, toThree } from '../coords';

// 选中车辆的路线和起终点标记（docs/modules/vehicle-render.md"选中车辆的路线"）。
// WebGL 的普通线只有 1 像素宽，所以与修路引导线一样用按屏幕像素定宽的 Line2。

const LINE_COLOR = 0x3d8bf0;
const LINE_WIDTH_PX = 4;
/** 路线比路面高这么多（米），免得与路面深度冲突。 */
const LINE_LIFT = 0.3;
const RING_RADIUS = 6;
const RING_WIDTH = 1.2;
const RING_LIFT = 0.1;
const ORIGIN_COLOR = 0x2ecc71;
const DEST_COLOR = 0xe74c3c;

export class RouteOverlay {
  private readonly lineMaterial = new LineMaterial({ color: LINE_COLOR, linewidth: LINE_WIDTH_PX });
  private readonly line = new Line2(new LineGeometry(), this.lineMaterial);
  private readonly ringGeometry = layFlat(new RingGeometry(RING_RADIUS - RING_WIDTH, RING_RADIUS, 40));
  private readonly origin: Mesh;
  private readonly dest: Mesh;

  constructor(private readonly layer: Group) {
    this.line.renderOrder = 6;
    this.line.visible = false;
    this.origin = this.createRing(ORIGIN_COLOR);
    this.dest = this.createRing(DEST_COLOR);
    layer.add(this.line, this.origin, this.dest);
  }

  /** 路线折线（core 坐标，按行驶顺序）；少于两个点时隐藏。 */
  setPath(points: readonly Vec3[]): void {
    if (points.length < 2) {
      this.line.visible = false;
      return;
    }
    const arr = new Float32Array(points.length * 3);
    points.forEach((p, i) => {
      toThree({ x: p.x, y: p.y, z: p.z + LINE_LIFT }, _v);
      arr[i * 3] = _v.x;
      arr[i * 3 + 1] = _v.y;
      arr[i * 3 + 2] = _v.z;
    });
    // 渲染器按第一次绘制时的实例数缓存几何的最大实例数，点数变化后要换一个新几何
    const old = this.line.geometry;
    const geometry = new LineGeometry();
    geometry.setPositions(arr);
    this.line.geometry = geometry;
    old.dispose();
    this.line.visible = true;
  }

  /** 起点、终点出入口的位置（core 坐标）；为 null 的不画。 */
  setEnds(origin: Vec3 | null, dest: Vec3 | null): void {
    placeRing(this.origin, origin);
    placeRing(this.dest, dest);
  }

  clear(): void {
    this.line.visible = false;
    this.origin.visible = false;
    this.dest.visible = false;
  }

  dispose(): void {
    this.layer.remove(this.line, this.origin, this.dest);
    this.line.geometry.dispose();
    this.lineMaterial.dispose();
    this.ringGeometry.dispose();
    (this.origin.material as MeshBasicMaterial).dispose();
    (this.dest.material as MeshBasicMaterial).dispose();
  }

  private createRing(color: number): Mesh {
    const mesh = new Mesh(
      this.ringGeometry,
      new MeshBasicMaterial({
        color,
        side: DoubleSide,
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -8,
      }),
    );
    mesh.renderOrder = 6;
    mesh.visible = false;
    return mesh;
  }
}

function placeRing(mesh: Mesh, p: Vec3 | null): void {
  mesh.visible = p !== null;
  if (p) toThree({ x: p.x, y: p.y, z: p.z + RING_LIFT }, mesh.position);
}

const _v = toThree({ x: 0, y: 0, z: 0 });
