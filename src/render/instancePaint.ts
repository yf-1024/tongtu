import { type BufferGeometry, type Camera, MeshLambertMaterial, type Object3D, type Scene, Vector2, type WebGLRenderer } from 'three';

// 车辆、行人、自行车的实例化材质（docs/modules/vehicle-render.md"车身和颜色"）。
// 顶点属性 paint（0～1）决定这个顶点吃多少实例颜色：颜色 = 顶点色 × mix(1, 实例颜色, paint)。
// 车窗、车灯、轮胎、皮肤这类固定色的部位 paint = 0，在任何车身色、衣服色下都一样；车身、上衣 paint = 1。
// 固定色和实例色放在同一个网格里，一种模型只需一次绘制调用。

/** 最小显示尺寸：模型投影到屏幕上的高度低于 minPixels 像素时，以原点（脚底、车底）为中心放大，最多 maxScale 倍。 */
export interface MinScreenSize {
  /** 模型的高（米），按它算投影高度。 */
  readonly height: number;
  readonly minPixels: number;
  readonly maxScale: number;
}

/**
 * 带 paint 属性的 Lambert 材质；给了 minSize 时远看按屏幕大小放大。
 * 放大只在顶点着色器里做（按实例原点到相机的深度），不改实例矩阵，拾取仍按真实尺寸。
 */
export function createPaintMaterial(minSize?: MinScreenSize): MeshLambertMaterial {
  const m = new MeshLambertMaterial({ vertexColors: true });
  // 屏幕高度对应的归一化设备坐标是 2；minNdc = 最小像素数换成的归一化高度，每次绘制前按画布高度更新
  const minNdc = { value: 0 };
  m.onBeforeCompile = (shader) => {
    let vs = shader.vertexShader
      .replace('#include <color_pars_vertex>', '#include <color_pars_vertex>\nattribute float paint;\nuniform float minNdc;')
      .replace('#include <color_vertex>', 'vColor = vec4(color * mix(vec3(1.0), instanceColor, paint), 1.0);');
    if (minSize) {
      shader.uniforms.minNdc = minNdc;
      // projectionMatrix[1][1] / 深度 = 每米在归一化设备坐标里的高度
      vs = vs.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        {
          vec4 origin = modelViewMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0);
          float ndcPerMeter = projectionMatrix[1][1] / max(-origin.z, 0.001);
          transformed *= clamp(minNdc / (${minSize.height.toFixed(3)} * ndcPerMeter), 1.0, ${minSize.maxScale.toFixed(3)});
        }`,
      );
    }
    shader.vertexShader = vs;
  };
  m.customProgramCacheKey = () => (minSize ? `paint-${minSize.height}-${minSize.maxScale}` : 'paint');
  if (minSize) {
    m.onBeforeRender = (renderer: WebGLRenderer, _s: Scene, _c: Camera, _g: BufferGeometry, _o: Object3D) => {
      renderer.getSize(_size);
      minNdc.value = (2 * minSize.minPixels) / Math.max(_size.y, 1);
    };
  }
  return m;
}

const _size = new Vector2();
