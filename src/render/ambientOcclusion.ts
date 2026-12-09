import {
  BufferAttribute,
  BufferGeometry,
  DepthStencilFormat,
  DepthTexture,
  HalfFloatType,
  LinearFilter,
  Matrix4,
  Mesh,
  NearestFilter,
  OrthographicCamera,
  RGBAFormat,
  Scene,
  ShaderMaterial,
  UnsignedByteType,
  UnsignedInt248Type,
  Vector2,
  WebGLRenderTarget,
  type PerspectiveCamera,
  type WebGLRenderer,
} from 'three';

// 屏幕空间环境光遮蔽（决策记录"环境光遮蔽试验"）：场景先画进带深度纹理的离屏目标，
// 只用深度图算遮蔽（不二次渲染场景），模糊后乘到画面上，再做色调映射和输出。

/** URL 参数 ?ao=on（全分辨率）、?ao=half（半分辨率）；其余值或不带参数为关，返回 null。 */
export function parseAoScale(search: string): number | null {
  const v = new URLSearchParams(search).get('ao');
  if (v === 'on') return 1;
  if (v === 'half') return 0.5;
  return null;
}

/** 采样半径（米）。 */
const RADIUS = 1.6;
/** 离相机多远开始淡出、多远完全关闭（米）：远处深度精度不够，且遮蔽小于一个像素。 */
const FADE_START = 120;
const FADE_END = 320;
/** 遮蔽强度：0 不变，1 最暗时全黑。 */
const STRENGTH = 0.9;
/** 多重采样抗锯齿的样本数。 */
const MSAA_SAMPLES = 4;

const VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const AO_FRAGMENT = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tDepth;
uniform mat4 uProjInv;
uniform mat4 uProj;
uniform vec2 uDepthTexel;
uniform vec2 uFullSize;
uniform float uRadius;
uniform float uFadeStart;
uniform float uFadeEnd;
uniform float uStrength;

vec3 viewPos(vec2 uv) {
  float d = texture2D(tDepth, uv).r;
  vec4 v = uProjInv * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  return v.xyz / v.w;
}

// 4×4 重复的抖动值，模糊那一步正好抹平整张 4×4
float tileNoise() {
  int x = int(gl_FragCoord.x) & 3;
  int y = int(gl_FragCoord.y) & 3;
  int xx = x ^ y;
  int idx = ((y & 1) << 3) | ((xx & 1) << 2) | ((y & 2)) | ((xx & 2) >> 1);
  return (float(idx) + 0.5) / 16.0;
}

void main() {
  float depth = texture2D(tDepth, vUv).r;
  // 画面最外一圈取不到完整的邻域（法线算不出），不做遮蔽
  vec2 edge = min(vUv, 1.0 - vUv) / uDepthTexel;
  if (depth >= 1.0 || min(edge.x, edge.y) < 2.0) { gl_FragColor = vec4(1.0); return; }
  vec3 p = viewPos(vUv);
  float dist = -p.z;
  float fade = 1.0 - smoothstep(uFadeStart, uFadeEnd, dist);
  // 屏幕上的采样半径（全分辨率像素）
  float radiusPx = uRadius * uProj[1][1] * 0.5 * uFullSize.y / dist;
  if (fade <= 0.0 || radiusPx < 1.5) { gl_FragColor = vec4(1.0); return; }
  radiusPx = min(radiusPx, 48.0);

  // 法线：左右、上下各取离得近的一侧，边缘处不被远处像素带偏
  vec3 pl = viewPos(vUv - vec2(uDepthTexel.x, 0.0));
  vec3 pr = viewPos(vUv + vec2(uDepthTexel.x, 0.0));
  vec3 pd = viewPos(vUv - vec2(0.0, uDepthTexel.y));
  vec3 pu = viewPos(vUv + vec2(0.0, uDepthTexel.y));
  vec3 dx = abs(pl.z - p.z) < abs(pr.z - p.z) ? p - pl : pr - p;
  vec3 dy = abs(pd.z - p.z) < abs(pu.z - p.z) ? p - pd : pu - p;
  vec3 n = normalize(cross(dx, dy));
  if (dot(n, -p) < 0.0) n = -n;

  float noise = tileNoise();
  const int N = 12;
  float occ = 0.0;
  for (int i = 0; i < N; i++) {
    float t = (float(i) + noise) / float(N);
    float angle = (float(i) + noise) * 2.399963;
    vec2 dir = vec2(cos(angle), sin(angle));
    float r = (0.15 + 0.85 * t) * radiusPx;
    vec2 uv = vUv + dir * r * uDepthTexel;
    if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) continue;
    if (texture2D(tDepth, uv).r >= 1.0) continue;
    vec3 v = viewPos(uv) - p;
    float d2 = dot(v, v);
    float h = dot(n, v) * inversesqrt(max(d2, 1e-6));
    float range = 1.0 - clamp(d2 / (uRadius * uRadius), 0.0, 1.0);
    occ += max(h - 0.05, 0.0) * range;
  }
  float ao = 1.0 - uStrength * clamp(occ / float(N) * 4.0, 0.0, 1.0);
  gl_FragColor = vec4(mix(1.0, ao, fade));
}`;

const BLUR_FRAGMENT = /* glsl */ `
precision highp float;
varying vec2 vUv;
uniform sampler2D tAo;
uniform sampler2D tDepth;
uniform mat4 uProjInv;
uniform vec2 uAoTexel;

float viewZ(vec2 uv) {
  float d = texture2D(tDepth, uv).r;
  vec4 v = uProjInv * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
  return v.z / v.w;
}

// 4×4 方框模糊，按深度差降权，不跨物体边缘
void main() {
  float zc = viewZ(vUv);
  float tol = 0.1 + 0.02 * -zc;
  float sum = 0.0;
  float wsum = 0.0;
  for (int j = 0; j < 4; j++) {
    for (int i = 0; i < 4; i++) {
      vec2 uv = vUv + (vec2(float(i), float(j)) - 1.5) * uAoTexel;
      float w = max(0.0, 1.0 - abs(viewZ(uv) - zc) / tol);
      sum += texture2D(tAo, uv).r * w;
      wsum += w;
    }
  }
  gl_FragColor = vec4(wsum > 0.0 ? sum / wsum : 1.0);
}`;

const COMPOSITE_FRAGMENT = /* glsl */ `
varying vec2 vUv;
uniform sampler2D tColor;
uniform sampler2D tAo;
uniform sampler2D tDepth;
void main() {
  vec4 c = texture2D(tColor, vUv);
  gl_FragColor = vec4(c.rgb * texture2D(tAo, vUv).r, 1.0);
  // 天空材质自己声明不做色调映射（toneMapped: false），深度为 1 的像素保持这一点
  if (texture2D(tDepth, vUv).r < 1.0) {
    #include <tonemapping_fragment>
  }
  #include <colorspace_fragment>
}`;

function fullScreenTriangle(): BufferGeometry {
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  g.setAttribute('uv', new BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
  return g;
}

/**
 * 带环境光遮蔽的渲染流程。场景画进带深度和模板的多重采样目标（隧道挖开用模板缓冲），
 * 深度图 → 遮蔽图 → 模糊 → 乘到画面上并做色调映射、色彩空间输出，最后一步画到屏幕。
 */
export class AmbientOcclusion {
  private readonly sceneTarget: WebGLRenderTarget;
  private readonly aoTarget: WebGLRenderTarget;
  private readonly blurTarget: WebGLRenderTarget;
  private readonly aoMaterial: ShaderMaterial;
  private readonly blurMaterial: ShaderMaterial;
  private readonly compositeMaterial: ShaderMaterial;
  private readonly quad: Mesh;
  private readonly quadScene = new Scene();
  private readonly quadCamera = new OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly triangle = fullScreenTriangle();
  private readonly projInv = new Matrix4();
  private readonly size = new Vector2();

  /** scale：遮蔽图相对画面的分辨率比例（1 或 0.5）。 */
  constructor(private readonly scale: number) {
    const depthTexture = new DepthTexture(1, 1, UnsignedInt248Type);
    depthTexture.format = DepthStencilFormat;
    depthTexture.minFilter = NearestFilter;
    depthTexture.magFilter = NearestFilter;
    this.sceneTarget = new WebGLRenderTarget(1, 1, {
      type: HalfFloatType,
      samples: MSAA_SAMPLES,
      depthBuffer: true,
      stencilBuffer: true,
      depthTexture,
    });
    const aoOptions = { type: UnsignedByteType, format: RGBAFormat, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false } as const;
    this.aoTarget = new WebGLRenderTarget(1, 1, aoOptions);
    this.blurTarget = new WebGLRenderTarget(1, 1, aoOptions);

    this.aoMaterial = new ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: AO_FRAGMENT,
      uniforms: {
        tDepth: { value: depthTexture },
        uProjInv: { value: new Matrix4() },
        uProj: { value: new Matrix4() },
        uDepthTexel: { value: new Vector2() },
        uFullSize: { value: new Vector2() },
        uRadius: { value: RADIUS },
        uFadeStart: { value: FADE_START },
        uFadeEnd: { value: FADE_END },
        uStrength: { value: STRENGTH },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.blurMaterial = new ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: BLUR_FRAGMENT,
      uniforms: {
        tAo: { value: this.aoTarget.texture },
        tDepth: { value: depthTexture },
        uProjInv: { value: new Matrix4() },
        uAoTexel: { value: new Vector2() },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.compositeMaterial = new ShaderMaterial({
      vertexShader: VERTEX,
      fragmentShader: COMPOSITE_FRAGMENT,
      uniforms: { tColor: { value: this.sceneTarget.texture }, tAo: { value: this.blurTarget.texture }, tDepth: { value: depthTexture } },
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new Mesh(this.triangle, this.aoMaterial);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
  }

  /** 画布缓冲尺寸变了就调用（像素，已乘设备像素比）。 */
  setSize(width: number, height: number): void {
    this.sceneTarget.setSize(width, height);
    const aw = Math.max(1, Math.round(width * this.scale));
    const ah = Math.max(1, Math.round(height * this.scale));
    this.aoTarget.setSize(aw, ah);
    this.blurTarget.setSize(aw, ah);
    this.aoMaterial.uniforms.uDepthTexel!.value.set(1 / width, 1 / height);
    this.aoMaterial.uniforms.uFullSize!.value.set(width, height);
    this.blurMaterial.uniforms.uAoTexel!.value.set(1 / aw, 1 / ah);
  }

  render(renderer: WebGLRenderer, scene: Scene, camera: PerspectiveCamera): void {
    renderer.getDrawingBufferSize(this.size);
    if (this.size.x !== this.sceneTarget.width || this.size.y !== this.sceneTarget.height) this.setSize(this.size.x, this.size.y);

    renderer.setRenderTarget(this.sceneTarget);
    renderer.render(scene, camera);

    this.projInv.copy(camera.projectionMatrixInverse);
    this.aoMaterial.uniforms.uProjInv!.value.copy(this.projInv);
    this.aoMaterial.uniforms.uProj!.value.copy(camera.projectionMatrix);
    this.blurMaterial.uniforms.uProjInv!.value.copy(this.projInv);

    this.quad.material = this.aoMaterial;
    renderer.setRenderTarget(this.aoTarget);
    renderer.render(this.quadScene, this.quadCamera);
    this.quad.material = this.blurMaterial;
    renderer.setRenderTarget(this.blurTarget);
    renderer.render(this.quadScene, this.quadCamera);
    this.quad.material = this.compositeMaterial;
    renderer.setRenderTarget(null);
    renderer.render(this.quadScene, this.quadCamera);
  }

  dispose(): void {
    this.sceneTarget.dispose();
    this.sceneTarget.depthTexture?.dispose();
    this.aoTarget.dispose();
    this.blurTarget.dispose();
    this.aoMaterial.dispose();
    this.blurMaterial.dispose();
    this.compositeMaterial.dispose();
    this.triangle.dispose();
  }
}
