import { type BufferGeometry, Color, type Group, InstancedMesh, type MeshLambertMaterial, Matrix4, Quaternion, Vector3 } from 'three';
import type { Ground } from '../../core/ground';
import { type ParcelDoors, hasGarage } from '../../core/parcels/doors';
import { toThreeComponents } from '../coords';
import { createPaintMaterial } from '../instancePaint';
import { garageModel, gateModel, pedestrianModel } from './doorModels';

// 地块的门（docs/design/zoning.md"门"）：车库坡道入口、普通大门、人行门，每种一个实例化网格，摆在红线上、朝向道路。
// 断头路成的门就是路，不另画。路网或标记点改过（World.revision 变了）才重建。

const WHITE = new Color(0xffffff);
const UP = new Vector3(0, 1, 0);

interface Slot {
  readonly geometry: BufferGeometry;
  mesh: InstancedMesh | null;
}

export class DoorLayer {
  private readonly material: MeshLambertMaterial = createPaintMaterial();
  private readonly slots: Record<'garage' | 'gate' | 'pedestrian', Slot> = {
    garage: { geometry: garageModel(), mesh: null },
    gate: { geometry: gateModel(), mesh: null },
    pedestrian: { geometry: pedestrianModel(), mesh: null },
  };
  private revision = -1;

  constructor(private readonly parent: Group) {}

  needsUpdate(revision: number): boolean {
    return revision !== this.revision;
  }

  /** revision 变了时按 doors() 重摆全部门。 */
  update(revision: number, doors: () => readonly ParcelDoors[], ground: Ground): void {
    if (revision === this.revision) return;
    this.revision = revision;
    const placed: Record<keyof DoorLayer['slots'], Matrix4[]> = { garage: [], gate: [], pedestrian: [] };
    const pos = new Vector3();
    const rot = new Quaternion();
    const scale = new Vector3(1, 1, 1);
    for (const { marker, doors: list } of doors()) {
      for (const d of list) {
        if (d.kind === 'road') continue;
        const kind = d.kind === 'pedestrian' ? 'pedestrian' : hasGarage(marker.use) ? 'garage' : 'gate';
        toThreeComponents(d.point.x, d.point.y, ground.heightAt(d.point.x, d.point.y), pos);
        // 本地 +x 转到 core 的 outward：绕 three 的 y 轴转 atan2(oy, ox)
        rot.setFromAxisAngle(UP, Math.atan2(d.outward.y, d.outward.x));
        placed[kind].push(new Matrix4().compose(pos, rot, scale));
      }
    }
    for (const key of Object.keys(this.slots) as (keyof DoorLayer['slots'])[]) this.fill(this.slots[key], placed[key]);
  }

  dispose(): void {
    for (const slot of Object.values(this.slots)) {
      if (slot.mesh) this.parent.remove(slot.mesh);
      slot.mesh?.dispose();
      slot.geometry.dispose();
    }
    this.material.dispose();
  }

  private fill(slot: Slot, matrices: readonly Matrix4[]): void {
    if (!slot.mesh || slot.mesh.instanceMatrix.count < matrices.length) {
      if (slot.mesh) {
        this.parent.remove(slot.mesh);
        slot.mesh.dispose();
      }
      slot.mesh = new InstancedMesh(slot.geometry, this.material, Math.max(16, matrices.length * 2));
      slot.mesh.castShadow = true;
      slot.mesh.receiveShadow = true;
      // 包围球按实例算，门散在全图，不做视锥剔除
      slot.mesh.frustumCulled = false;
      // 着色器读实例颜色：建网格时就带上
      slot.mesh.setColorAt(0, WHITE);
      this.parent.add(slot.mesh);
    }
    matrices.forEach((m, i) => {
      slot.mesh!.setMatrixAt(i, m);
      slot.mesh!.setColorAt(i, WHITE);
    });
    slot.mesh.count = matrices.length;
    slot.mesh.instanceMatrix.needsUpdate = true;
    if (slot.mesh.instanceColor) slot.mesh.instanceColor.needsUpdate = true;
  }
}
