import { DoubleSide, type Group, Mesh, MeshBasicMaterial, RingGeometry } from 'three';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import type { Vec3 } from '../core/math/types';
import { layFlat, toThree } from './coords';

// 路段用车（docs/modules/render.md"路段用车叠加层"）：经过选中路段的各组车的路线，每组一种颜色，起终点各一个圆环。
// 与选中车辆的路线（RouteOverlay）一样用按屏幕像素定宽的 Line2。

const LINE_WIDTH_PX = 4;
const LINE_LIFT = 0.3;
const RING_RADIUS = 5;
const RING_WIDTH = 1;
const RING_LIFT = 0.1;

export interface RoadUseLine {
  /** 折线（core 坐标，按行驶顺序）。 */
  readonly points: readonly Vec3[];
  /** 十六进制 sRGB 颜色。 */
  readonly color: number;
  /** 起点、终点出入口的位置；没有为 null。 */
  readonly origin: Vec3 | null;
  readonly dest: Vec3 | null;
}

export class RoadUseOverlay {
  private readonly objects: (Line2 | Mesh)[] = [];
  private readonly ringGeometry = layFlat(new RingGeometry(RING_RADIUS - RING_WIDTH, RING_RADIUS, 32));

  constructor(private readonly layer: Group) {}

  /** 换成这组线；每次调用先清掉上一组。 */
  setLines(lines: readonly RoadUseLine[], highlight: readonly Vec3[]): void {
    this.clear();
    // 选中的路段：白色粗线，画在各组路线下面
    if (highlight.length >= 2) this.addLine(highlight, 0xffffff, LINE_WIDTH_PX * 2, 5);
    for (const l of lines) {
      if (l.points.length >= 2) this.addLine(l.points, l.color, LINE_WIDTH_PX, 6);
      this.addRing(l.origin, l.color);
      this.addRing(l.dest, l.color);
    }
  }

  clear(): void {
    for (const o of this.objects) {
      o.removeFromParent();
      if (o instanceof Line2) {
        o.geometry.dispose();
        (o.material as LineMaterial).dispose();
      } else (o.material as MeshBasicMaterial).dispose();
    }
    this.objects.length = 0;
  }

  dispose(): void {
    this.clear();
    this.ringGeometry.dispose();
  }

  private addLine(points: readonly Vec3[], color: number, width: number, order: number): void {
    const arr = new Float32Array(points.length * 3);
    points.forEach((p, i) => {
      toThree({ x: p.x, y: p.y, z: p.z + LINE_LIFT }, _v);
      arr[i * 3] = _v.x;
      arr[i * 3 + 1] = _v.y;
      arr[i * 3 + 2] = _v.z;
    });
    const geometry = new LineGeometry();
    geometry.setPositions(arr);
    const line = new Line2(geometry, new LineMaterial({ color, linewidth: width }));
    line.renderOrder = order;
    this.layer.add(line);
    this.objects.push(line);
  }

  private addRing(p: Vec3 | null, color: number): void {
    if (!p) return;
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
    toThree({ x: p.x, y: p.y, z: p.z + RING_LIFT }, mesh.position);
    this.layer.add(mesh);
    this.objects.push(mesh);
  }
}

const _v = toThree({ x: 0, y: 0, z: 0 });
