import { Mesh, MeshBasicMaterial, type Object3D, RingGeometry } from 'three';
import type { PlanBlocker } from '../core/network/planBlocker';
import type { Ground } from '../core/ground';
import { layFlat, toThreeXY } from '../render/coords';

/** 圈在路面（或地面）上的高度抬升（米），避免被路面压住。 */
const LIFT = 0.4;
/** 拒绝色：与预览的"拒绝"红相近，但更亮，圈在红色虚影上也看得见。 */
const RING_COLOR = 0xff3b30;

/**
 * 规划被拒时在地图上圈出冲突对象（PlanBlocker）：一个红圈，圆心和半径取自 blocker。
 * 修路预览、拖动节点、拖弯点共用。
 */
export class BlockerRing {
  private readonly material = new MeshBasicMaterial({ color: RING_COLOR, depthTest: false, transparent: true, opacity: 0.95 });
  // 单位圆环，靠缩放摆到半径；环宽占半径的 12%
  private readonly ring = new Mesh(layFlat(new RingGeometry(0.88, 1, 48)), this.material);

  constructor() {
    this.ring.renderOrder = 12;
    this.ring.visible = false;
  }

  show(parent: Object3D | null, blocker: PlanBlocker | null | undefined, ground: Ground): void {
    if (!parent || !blocker) {
      this.hide();
      return;
    }
    if (this.ring.parent !== parent) parent.add(this.ring);
    const p = blocker.position;
    // 冲突对象在高架或隧道里时取它所在的高程
    toThreeXY(p, (blocker.elevation ?? ground.heightAt(p.x, p.y)) + LIFT, this.ring.position);
    this.ring.scale.setScalar(blocker.radius);
    this.ring.visible = true;
  }

  hide(): void {
    this.ring.visible = false;
  }

  dispose(): void {
    this.ring.removeFromParent();
  }
}
