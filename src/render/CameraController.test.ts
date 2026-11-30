import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { hillyGround, tiltedGround } from '../core/testing/grounds';
import { wheelAction } from '../tools/wheelInput';
import { CameraController } from './CameraController';
import { THREE_NORTH, fromThree } from './coords';

function makeCamera(): CameraController {
  const c = new CameraController(new PerspectiveCamera(50, 1, 0.1, 10000), 5000);
  c.setViewportSize(800, 600);
  return c;
}

/** 让当前状态完全追上期望状态。 */
function settle(c: CameraController): void {
  c.update(10);
}

describe('触控板操作的相机换算', () => {
  it('双指滑动的平移量与同样像素的右键拖动相同', () => {
    const byTrackpad = makeCamera();
    const byDrag = makeCamera();
    // 手指向右下移动 (30, 20)：滚动增量为 (-30, -20)
    const a = wheelAction({ deltaX: -30, deltaY: -20, deltaMode: 0, ctrlKey: false, altKey: false }, 'trackpad');
    expect(a.kind).toBe('pan');
    if (a.kind === 'pan') byTrackpad.panByPixels(a.dx, a.dy);
    byDrag.panByPixels(30, 20);
    settle(byTrackpad);
    settle(byDrag);
    expect(byTrackpad.target.distanceTo(byDrag.target)).toBeLessThan(1e-9);
    // 地图跟着手指向右移动，所以目标点向西（Three.js −x）移动
    expect(byTrackpad.target.x).toBeLessThan(0);
  });

  it('按住 Alt 双指滑动的旋转、俯仰与同样像素的中键拖动相同', () => {
    const byTrackpad = makeCamera();
    const byDrag = makeCamera();
    const yaw0 = byTrackpad.yaw;
    const pitch0 = byTrackpad.pitch;
    // 手指向右上移动 (40, -25)
    const a = wheelAction({ deltaX: -40, deltaY: 25, deltaMode: 0, ctrlKey: false, altKey: true }, 'trackpad');
    expect(a.kind).toBe('rotate');
    if (a.kind === 'rotate') byTrackpad.rotateByPixels(a.dx, a.dy);
    byDrag.rotateByPixels(40, -25);
    settle(byTrackpad);
    settle(byDrag);
    expect(byTrackpad.yaw).toBeCloseTo(byDrag.yaw, 9);
    expect(byTrackpad.pitch).toBeCloseTo(byDrag.pitch, 9);
    expect(byTrackpad.yaw).toBeLessThan(yaw0);
    expect(byTrackpad.pitch).toBeLessThan(pitch0);
  });

  it('捏合张开（deltaY 为负）拉近相机', () => {
    const c = makeCamera();
    const d0 = c.distance;
    const a = wheelAction({ deltaX: 0, deltaY: -5, deltaMode: 0, ctrlKey: true, altKey: false }, 'trackpad');
    if (a.kind === 'zoom') c.zoomAt(400, 300, a.deltaPx);
    settle(c);
    expect(c.distance).toBeLessThan(d0);
  });
});

describe('看全一片区域', () => {
  it('矩形的四个角都在画面里，距离刚好放得下', () => {
    const c = makeCamera();
    c.frameGroundRect(-200, -900, 1300, 600, true);
    expect(c.target.x).toBeCloseTo(550, 6);
    expect(c.target.z).toBeCloseTo(-150, 6);
    const corners = [
      [-200, -900],
      [1300, -900],
      [-200, 600],
      [1300, 600],
    ].map(([x, z]) => new Vector3(x, 0, z).project(c.camera));
    const extent = Math.max(...corners.flatMap((p) => [Math.abs(p.x), Math.abs(p.y)]));
    // 角点都在画面里，而且贴近留好的边距（不是远远地缩成一小块）
    expect(extent).toBeLessThanOrEqual(0.86);
    expect(extent).toBeGreaterThan(0.8);
    expect(c.distance).toBeGreaterThan(400);
    expect(c.distance).toBeLessThan(3000);
  });
});

describe('镜头避让', () => {
  /** 800 × 600 的画面，下半部分是面板。 */
  const panel = { left: 150, top: 300, right: 650, bottom: 600 };
  const free = { left: 16, top: 16, right: 784, bottom: 284 };
  const toScreen = (c: CameraController, p: Vector3) => {
    const v = p.clone().project(c.camera);
    return { x: ((v.x + 1) / 2) * 800, y: ((1 - v.y) / 2) * 600 };
  };

  it('被面板挡住的点平移到面板上方可见区域的中部，距离不变', () => {
    const c = makeCamera();
    const d0 = c.distance;
    // 画面中心偏下、落在面板里的一个地面点
    const p = c.pickGroundThree(400, 450, 0)!;
    expect(c.reveal([p], [panel], free)).toBe(true);
    settle(c);
    const s = toScreen(c, p);
    expect(s.x).toBeCloseTo(400, 0);
    expect(s.y).toBeCloseTo(150, 0);
    expect(c.distance).toBeCloseTo(d0, 6);
  });

  it('看得见时不动镜头', () => {
    const c = makeCamera();
    const p = c.pickGroundThree(400, 150, 0)!;
    expect(c.reveal([p], [panel], free)).toBe(false);
  });

  it('当前距离放不下时拉远到刚好放得下', () => {
    const c = makeCamera();
    const d0 = c.distance;
    const a = c.pickGroundThree(400, 450, 0)!;
    // 沿视线方向往前 600 m：当前距离下一高一低放不进面板上方
    const b = a.clone().add(new Vector3(0, 0, -600));
    expect(c.reveal([a, b], [panel], free)).toBe(true);
    settle(c);
    expect(c.distance).toBeGreaterThan(d0);
    for (const p of [a, b]) {
      const s = toScreen(c, p);
      expect(s.y).toBeGreaterThanOrEqual(free.top - 1);
      expect(s.y).toBeLessThanOrEqual(free.bottom + 1);
    }
  });
});

describe('相机与地面', () => {
  const g = tiltedGround(4, 0.03, -0.02);
  const onGround = (c: CameraController) => {
    const t = fromThree(c.target as Vector3);
    return Math.abs(t.z - g.heightAt(t.x, t.y));
  };

  it('目标点总在地面上：换地面、平移、键盘移动、缩放、跟随之后', () => {
    const c = makeCamera();
    c.setGround(g);
    expect(onGround(c)).toBeLessThan(1e-9);
    c.panByPixels(120, -80);
    settle(c);
    expect(onGround(c)).toBeLessThan(1e-9);
    c.zoomAt(600, 150, -300);
    settle(c);
    expect(onGround(c)).toBeLessThan(1e-9);
    c.moveTargetTo(new Vector3(300, 50, -200));
    settle(c);
    expect(onGround(c)).toBeLessThan(1e-9);
    c.frameGroundRect(-500, -300, 200, 400, true);
    expect(onGround(c)).toBeLessThan(1e-9);
  });

  it('画面中心的光标射线打在地面上的目标点', () => {
    const c = makeCamera();
    c.setGround(g);
    c.panByPixels(200, 100);
    settle(c);
    const hit = c.pickAboveGround(400, 300, 0)!;
    const t = fromThree(c.target as Vector3);
    expect(Math.hypot(hit.x - t.x, hit.y - t.y, hit.z - t.z)).toBeLessThan(1e-3);
    const high = c.pickAboveGround(400, 300, 10)!;
    expect(high.z - g.heightAt(high.x, high.y)).toBeCloseTo(10, 6);
  });
});

describe('起伏地面上的相机', () => {
  it('把相机压低贴近山坡时，相机位置仍高于所在位置的地面', () => {
    const g = hillyGround(60, 400);
    const c = makeCamera();
    c.setGround(g);
    for (let i = 0; i < 12; i++) {
      c.moveTargetTo(new Vector3(37 * i, 0, -53 * i));
      c.zoomAt(400, 300, -3000);
      c.rotateByPixels(0, 400);
      settle(c);
      const p = fromThree(c.camera.position);
      expect(p.z).toBeGreaterThan(g.heightAt(p.x, p.y) + 2);
    }
  });
});

describe('指北针的朝向', () => {
  /** 目标点以北 50 m 的点投影到屏幕上，相对画面中心的方向：从屏幕正上方起顺时针的角度。 */
  function projectedNorth(c: CameraController): number {
    const p = c.target.clone().addScaledVector(THREE_NORTH, 50).project(c.camera);
    // NDC 的 y 向上；屏幕向右为 +x、向上为 +y 时，顺时针角 = atan2(x, y)
    return Math.atan2(p.x, p.y);
  }

  /** 中键向右拖 dx 像素后停稳（每像素转 0.3°，向右拖视线向右转）。 */
  function turned(dx: number): CameraController {
    const c = makeCamera();
    c.rotateByPixels(dx, 0);
    settle(c);
    return c;
  }

  it('开局朝北：指针指向屏幕正上方', () => {
    const c = makeCamera();
    expect(c.northScreenAngle).toBeCloseTo(0, 9);
    expect(projectedNorth(c)).toBeCloseTo(0, 6);
  });

  it('镜头朝东时指针指向屏幕左侧，朝西时指向右侧，朝南时指向下方', () => {
    // 视线向右转 90° 即朝东
    const east = turned(300);
    expect(east.northScreenAngle).toBeCloseTo(-Math.PI / 2, 9);
    expect(projectedNorth(east)).toBeCloseTo(-Math.PI / 2, 6);
    const west = turned(-300);
    expect(west.northScreenAngle).toBeCloseTo(Math.PI / 2, 9);
    expect(projectedNorth(west)).toBeCloseTo(Math.PI / 2, 6);
    const south = turned(600);
    expect(Math.abs(south.northScreenAngle)).toBeCloseTo(Math.PI, 9);
    expect(Math.abs(projectedNorth(south))).toBeCloseTo(Math.PI, 6);
  });

  it('斜向朝向时指针与画面里北方的左右一致', () => {
    // 视线向右转 30°（朝北偏东）：北在屏幕左上
    const c = turned(100);
    expect(c.northScreenAngle).toBeCloseTo(-Math.PI / 6, 9);
    expect(projectedNorth(c)).toBeLessThan(0);
    expect(projectedNorth(c)).toBeGreaterThan(-Math.PI / 2);
  });

  it('点击朝北后平滑转回北朝上，俯仰和距离不变，转较近的一侧', () => {
    const c = makeCamera();
    // 向右转 1.5 圈再多 60°，期望 yaw 累计到 −600°
    c.rotateByPixels(1800 + 200, 0);
    settle(c);
    const pitch = c.pitch;
    const distance = c.distance;
    c.faceNorth();
    c.update(1 / 60);
    // 第一帧只走了一小步，是平滑过去的
    expect(Math.abs(c.northScreenAngle)).toBeGreaterThan(0.1);
    settle(c);
    expect(c.northScreenAngle).toBeCloseTo(0, 9);
    expect(projectedNorth(c)).toBeCloseTo(0, 6);
    expect(c.pitch).toBeCloseTo(pitch, 12);
    expect(c.distance).toBeCloseTo(distance, 9);
    // −600° 最近的北朝上是 −720°，转 120° 而不是 240°
    expect(c.yaw).toBeCloseTo(-4 * Math.PI, 9);
  });
});
