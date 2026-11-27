import { DoubleSide, type Group, Mesh, MeshBasicMaterial, RingGeometry } from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import type { Vec3 } from '../../core/math/types';
import { layFlat, toThree } from '../coords';

// 选中的车在等谁：挡住它的车画一个圆环（每帧跟着车），挡住它的斑马线画一圈轮廓线（车辆详情，docs/modules/vehicle-render.md）。

const COLOR = 0xff9f1a;
const LINE_WIDTH_PX = 4;
/** 轮廓线、圆环比路面高这么多（米），免得与路面深度冲突。 */
const LIFT = 0.35;
const RING_RADIUS = 3.5;
const RING_WIDTH = 0.7;

export class WaitOverlay {
  private readonly lineMaterial = new LineMaterial({ color: COLOR, linewidth: LINE_WIDTH_PX });
  private readonly line = new Line2(new LineGeometry(), this.lineMaterial);
  private readonly ringGeometry = layFlat(new RingGeometry(RING_RADIUS - RING_WIDTH, RING_RADIUS, 32));
  private readonly ring: Mesh;

  constructor(private readonly layer: Group) {
    this.line.renderOrder = 7;
    this.line.visible = false;
    this.ring = new Mesh(
      this.ringGeometry,
      new MeshBasicMaterial({
        color: COLOR,
        side: DoubleSide,
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
        polygonOffset: true,
        polygonOffsetFactor: -2,
        polygonOffsetUnits: -8,
      }),
    );
    this.ring.renderOrder = 7;
    this.ring.visible = false;
    layer.add(this.line, this.ring);
  }

  /** 挡住本车的车的位置（core 坐标）；null 时隐藏。 */
  setVehicle(p: Vec3 | null): void {
    this.ring.visible = p !== null;
    if (p) toThree({ x: p.x, y: p.y, z: p.z + LIFT }, this.ring.position);
  }

  /** 挡住本车的横道带轮廓（core 坐标，首尾相接）；少于三个点时隐藏。 */
  setCrosswalk(outline: readonly Vec3[]): void {
    if (outline.length < 3) {
      this.line.visible = false;
      return;
    }
    const closed = [...outline, outline[0]!];
    const arr = new Float32Array(closed.length * 3);
    closed.forEach((p, i) => {
      toThree({ x: p.x, y: p.y, z: p.z + LIFT }, _v);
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

  clear(): void {
    this.line.visible = false;
    this.ring.visible = false;
  }

  dispose(): void {
    this.layer.remove(this.line, this.ring);
    this.line.geometry.dispose();
    this.lineMaterial.dispose();
    this.ringGeometry.dispose();
    (this.ring.material as MeshBasicMaterial).dispose();
  }
}

const _v = toThree({ x: 0, y: 0, z: 0 });
