import { type PerspectiveCamera, Vector3 } from 'three';
import { THREE_NORTH, THREE_UP } from './coords';

// 轨道相机的摆放：CameraController 和镜头避让（cameraReveal.ts）共用。

/** 把相机放到围绕 target 的轨道位置上并朝向 target（不更新投影矩阵）。 */
export function placeOrbitCamera(camera: PerspectiveCamera, target: Vector3, distance: number, yaw: number, pitch: number): void {
  const { forward } = groundAxes(yaw);
  camera.position
    .copy(target)
    .addScaledVector(forward, -distance * Math.cos(pitch))
    .addScaledVector(THREE_UP, distance * Math.sin(pitch));
  camera.up.copy(THREE_UP);
  camera.lookAt(target);
  camera.updateMatrixWorld();
}

const _forward = new Vector3();
const _right = new Vector3();

/** yaw 对应的地面前方和右方（Three.js 坐标，单位向量）。返回共享对象，用完即弃。 */
export function groundAxes(yaw: number): { forward: Vector3; right: Vector3 } {
  _forward.copy(THREE_NORTH).applyAxisAngle(THREE_UP, yaw);
  _right.crossVectors(_forward, THREE_UP).normalize();
  return { forward: _forward, right: _right };
}
