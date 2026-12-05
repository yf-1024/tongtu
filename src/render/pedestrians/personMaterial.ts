import type { MeshLambertMaterial } from 'three';
import { createPaintMaterial } from '../instancePaint';
import { HIP_HEIGHT, SHOULDER_HEIGHT } from './personModel';

// 行人材质：在 instancePaint 的实例颜色和最小屏幕尺寸放大之上，按实例属性 gait 摆腿、摆臂（docs/modules/pedestrians.md"画面"）。
// 顶点属性 legSide 标出属于哪条腿（+1、−1，0 不是腿），armSide 标出属于哪条手臂（+1、−1，0 不是手臂；手和袖子同侧），
// gait 是每人的相位和摆幅（gait.ts）。
// 旋转写在放大的代码之前（createPaintMaterial 在 begin_vertex 之后插入放大）：放大是绕本地原点（脚底）的等比放大，
// 先转再放大，远处放大的人腿、手臂仍接在身上、也按同一比例变长。

/** 向前迈的那条腿抬脚的高度（米）。 */
const FOOT_LIFT = 0.05;
/** 手臂的摆幅取腿的多少倍：与同侧的腿反相，摆得轻一些。 */
const ARM_SWING_RATIO = 0.7;

/**
 * 行人材质：摆腿、髋部随腿张开的程度下沉、向前迈的腿抬脚、手臂反相轻摆，都在几何本地坐标里做。
 * 腿绕髋部（y = HIP_HEIGHT）前后摆，手臂绕肩（y = SHOULDER_HEIGHT）：两条腿、两条手臂的 z 位置由 geometry 里顶点自身的 z 分开了，摆角左右相反。
 * 手臂的旋转写在髋部下沉之前，下沉把人连手臂一起降下去，肩头不会和上衣错开。
 */
export function createPersonMaterial(height: number, minPixels: number, maxScale: number): MeshLambertMaterial {
  const material = createPaintMaterial({ height, minPixels, maxScale });
  const compile = material.onBeforeCompile;
  material.onBeforeCompile = (shader, renderer) => {
    compile(shader, renderer);
    const hip = HIP_HEIGHT.toFixed(3);
    const shoulder = SHOULDER_HEIGHT.toFixed(3);
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
attribute float legSide;
attribute float armSide;
attribute vec2 gait;`,
      )
      .replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          // 腿绕髋部前后摆：本地 +x 是朝向，−y 是腿向下
          float swing = gait.y * sin(gait.x);
          float a = swing * legSide;
          float c = cos(a);
          float s = sin(a);
          vec2 rel = vec2(transformed.x, transformed.y - ${hip});
          transformed.x = c * rel.x - s * rel.y;
          transformed.y = ${hip} + s * rel.x + c * rel.y;
          // 手臂绕肩前后摆：和同侧的腿反相，摆幅小一些；手臂的 legSide 为 0，腿和上身的 armSide 为 0
          {
            float arm = -${ARM_SWING_RATIO} * swing * armSide;
            float ca = cos(arm);
            float sa = sin(arm);
            vec2 armRel = vec2(transformed.x, transformed.y - ${shoulder});
            transformed.x = ca * armRel.x - sa * armRel.y;
            transformed.y = ${shoulder} + sa * armRel.x + ca * armRel.y;
          }
          // 髋部随腿张开的程度下沉，两脚仍踏在出发点的高度上
          transformed.y -= ${hip} * (1.0 - cos(swing));
          // 向前迈的那条腿抬脚（cos 相位为正的一半），跨过去时不蹭地
          transformed.y += ${FOOT_LIFT.toFixed(3)} * max(0.0, cos(gait.x) * legSide);
        }`,
      );
  };
  const cacheKey = material.customProgramCacheKey;
  material.customProgramCacheKey = () => `${cacheKey()}-gait`;
  return material;
}
