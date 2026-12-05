import { MeshLambertMaterial } from 'three';

// 树的材质：顶点色（树种）乘实例色（每棵树的明度和色相），平直着色。
// 风动在顶点着色器里做：按世界位置和时间给实例矩阵变换后的顶点加一段水平位移，
// 越靠树顶位移越大、只在相机附近生效。实例矩阵不动，绘制调用不变。

/** 摆动方向（Three.js 坐标的水平单位向量）。 */
const WIND_DIRECTION = { x: 0.8, z: 0.6 };
/** 到相机这个距离（米）以内满幅摆动。 */
const WIND_NEAR = 150;
/** 到相机超过这个距离（米）不摆：远处的树不参与。 */
const WIND_FAR = 300;
/** 相机附近树顶的水平摆幅（米，按实例缩放放大）。 */
const WIND_AMPLITUDE = 0.25;
/** 摆动的角速度（弧度/秒），周期约 8 秒。 */
const WIND_SPEED = 0.8;
/** 一阵风的波长（米）：沿风向相邻的树相位接近。 */
const WIND_WAVELENGTH = 140;
/** 树高（米）：位移按离地高度的平方增长，树干根部不动。 */
const TREE_HEIGHT = 8;
/** 每棵树自己的相位偏移幅度（弧度），相邻的树不齐步走。 */
const WIND_PHASE_SPREAD = 6.2831853;

/** 替换 WebGL 的 project_vertex：实例矩阵之后加风动位移，其余照原样。 */
const WIND_PROJECT_VERTEX = `
vec4 windLocal = vec4( transformed, 1.0 );
vec2 windOrigin = vec2( 0.0 );
float windScale = 1.0;

#ifdef USE_INSTANCING

	windLocal = instanceMatrix * windLocal;
	windOrigin = ( instanceMatrix * vec4( 0.0, 0.0, 0.0, 1.0 ) ).xz;
	windScale = length( instanceMatrix[ 1 ].xyz );

#endif

{
	float windDistance = length( ( modelViewMatrix * windLocal ).xyz );
	float windFade = 1.0 - smoothstep( ${WIND_NEAR.toFixed(1)}, ${WIND_FAR.toFixed(1)}, windDistance );
	// 相位按树脚的位置取：整棵树一起摆，同一排树不同步
	float windSeed = fract( sin( dot( windOrigin, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 );
	float windPhase = windTime * ${WIND_SPEED.toFixed(2)}
		+ dot( windOrigin, WIND_DIRECTION ) * ${((Math.PI * 2) / WIND_WAVELENGTH).toFixed(5)}
		+ windSeed * ${WIND_PHASE_SPREAD.toFixed(4)};
	float windSway = sin( windPhase ) + 0.3 * sin( windPhase * 2.1 + 1.7 );
	float windBend = clamp( transformed.y / ${TREE_HEIGHT.toFixed(1)}, 0.0, 1.0 );
	windLocal.xz += WIND_DIRECTION * ( windFade * windScale * windBend * windBend * windSway * ${WIND_AMPLITUDE.toFixed(2)} );
}

vec4 mvPosition = modelViewMatrix * windLocal;
gl_Position = projectionMatrix * mvPosition;
`;

export interface TreeMaterial {
  readonly material: MeshLambertMaterial;
  /** 每帧调用：风动的时间（秒）。 */
  setTime(seconds: number): void;
}

/** 树的材质。graded 为真（调色开启）时加风动；?look=off 时不加，画面与改动前逐像素相同。 */
export function createTreeMaterial(graded: boolean): TreeMaterial {
  const material = new MeshLambertMaterial({ vertexColors: true, flatShading: true });
  if (!graded) return { material, setTime: () => {} };
  const time = { value: 0 };
  material.onBeforeCompile = (shader) => {
    shader.uniforms.windTime = time;
    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
uniform float windTime;
const vec2 WIND_DIRECTION = vec2( ${WIND_DIRECTION.x.toFixed(1)}, ${WIND_DIRECTION.z.toFixed(1)} );`,
      )
      .replace('#include <project_vertex>', WIND_PROJECT_VERTEX);
  };
  material.customProgramCacheKey = () => 'tongtu-tree-wind';
  return {
    material,
    setTime: (seconds) => {
      time.value = seconds;
    },
  };
}
