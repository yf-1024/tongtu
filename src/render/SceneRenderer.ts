import {
  Color,
  DirectionalLight,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  Group,
  HemisphereLight,
  NeutralToneMapping,
  PCFShadowMap,
  PerspectiveCamera,
  Scene,
  Vector3,
  WebGLRenderer,
} from 'three';
import { AmbientOcclusion, parseAoScale } from './ambientOcclusion';
import { CameraController } from './CameraController';
import { setContactShadowsOn } from './contactShadow';
import type { Ground as GroundHeight } from '../core/ground';
import { MAP_HALF_SIZE, MAP_SIZE } from '../core/mapBounds';
import { MIN_HEIGHT_ABOVE_GROUND } from '../core/network/rules';
import { Ground } from './Ground';
import { HORIZON_COLOR, Sky } from './Sky';
import { elevationToThreeY, layFlat } from './coords';
import { CHUNK_CELLS, CHUNK_COUNT, terrainGeometry, terrainHeights } from './terrainMesh';
import { recordOrbitDistance } from './signs/signScale';
import { GRADED_SUN_SHADOW, LEGACY_SUN_SHADOW, SUN_DISTANCE, SUN_DIRECTION, type SunShadowSettings, shadowHalf, shadowRadius, snapSunTarget, snapSunTargetWorld } from './sunShadow';
import { XrayView } from './xray';

/** 地下视图的底面：比允许的最深路面再深几米，颜色接近深色土层。 */
const UNDERGROUND_FLOOR_COLOR = 0x262a27;
const UNDERGROUND_FLOOR_MARGIN = 5;

/** 起伏地面上底面网格的精度：每个格子含这么多个高度图格子。 */
const FLOOR_STRIDE = 4;

/** 调色关闭时的背景色（?look=off）：画面与旧版一致，天空就是一个颜色。 */
const SKY_COLOR = 0xbcd9f0;

/** URL 参数 ?look=off 关闭调色（色调映射和光照），画面与旧版一致；默认开启。 */
export function parseLookOn(search: string): boolean {
  return new URLSearchParams(search).get('look') !== 'off';
}

/** URL 参数 ?shadows=off 关闭太阳阴影（车辆贴地阴影不受影响）；默认开启。 */
export function parseShadowsOn(search: string): boolean {
  return new URLSearchParams(search).get('shadows') !== 'off';
}

/** 镜头目标点可超出地图边界的距离（米）：目标点只到边界时边界停在画面中线，会被下半屏的修路、交通面板挡住。 */
const CAMERA_OUTSIDE_MAP = 1000;

/**
 * 场景分层。M1-C 起往对应的组里放网格；渲染器自己只管地面。
 * 组内对象的增删、geometry 释放由放入者负责。
 */
export interface SceneLayers {
  readonly ground: Group;
  /** 路段网格，按路段 id 索引由调用方维护 */
  readonly segments: Group;
  /** 路口网格，按节点 id 索引由调用方维护 */
  readonly intersections: Group;
  readonly markings: Group;
  /** M2 起：InstancedMesh */
  readonly vehicles: Group;
  /** 工具预览（ToolContext.overlay 就是这个组） */
  readonly overlay: Group;
}

export class SceneRenderer {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly camera: PerspectiveCamera;
  readonly cameraController: CameraController;
  readonly layers: SceneLayers;
  readonly ground: Ground;
  /** 地下视图的透视状态：地面、道路材质共用，App 每帧配置。 */
  readonly xray = new XrayView();
  private readonly undergroundFloor: Mesh;
  private readonly sun: DirectionalLight;
  private readonly shadowSettings: SunShadowSettings;
  private readonly shadows: boolean;
  /** 是否开启调色（?look=off 时为 false）；道路材质是否加程序生成的细节跟着它走。 */
  readonly graded: boolean;
  /** 调色开启时的天空球；关闭时没有，背景是纯色，和旧版一致。 */
  private readonly sky: Sky | null;
  private readonly resizeObserver: ResizeObserver;
  /** ?ao=on / ?ao=half 时的环境光遮蔽流程；关闭时为 null，不创建任何后处理对象。 */
  private readonly ao: AmbientOcclusion | null;

  constructor(private readonly container: HTMLElement) {
    // 模板缓冲：隧道敞开段挖开地面（RoadRenderer 的挖开层）
    const aoScale = parseAoScale(window.location.search);
    // 开环境光遮蔽时场景画进自带多重采样的离屏目标，画布本身不需要抗锯齿
    this.renderer = new WebGLRenderer({ antialias: aoScale === null, stencil: true });
    this.ao = aoScale === null ? null : new AmbientOcclusion(aoScale);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.shadows = parseShadowsOn(window.location.search);
    this.renderer.shadowMap.enabled = this.shadows;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    // 禁止触控/浏览器手势抢走拖动
    this.renderer.domElement.style.touchAction = 'none';
    container.appendChild(this.renderer.domElement);

    this.graded = parseLookOn(window.location.search);
    this.shadowSettings = this.graded ? GRADED_SUN_SHADOW : LEGACY_SUN_SHADOW;
    // 关闭调色（?look=off）时画面与改动前一致：接触阴影整层不建
    setContactShadowsOn(this.graded);
    if (this.graded) {
      this.renderer.toneMapping = NeutralToneMapping;
      this.renderer.toneMappingExposure = 1.05;
    }
    // 关调色时背景是纯色；开调色时天空球盖满画面，背景色取地平线色兜底
    this.scene.background = new Color(this.graded ? HORIZON_COLOR : SKY_COLOR);
    this.sky = this.graded ? new Sky() : null;
    if (this.sky) this.scene.add(this.sky.root);

    this.camera = new PerspectiveCamera(45, 1, 0.5, 30000);
    this.cameraController = new CameraController(this.camera, MAP_HALF_SIZE + CAMERA_OUTSIDE_MAP);

    const makeGroup = (name: string): Group => {
      const g = new Group();
      g.name = name;
      this.scene.add(g);
      return g;
    };
    this.layers = {
      ground: makeGroup('ground'),
      segments: makeGroup('segments'),
      intersections: makeGroup('intersections'),
      markings: makeGroup('markings'),
      vehicles: makeGroup('vehicles'),
      overlay: makeGroup('overlay'),
    };

    this.ground = new Ground(undefined, this.graded, this.xray);
    this.layers.ground.add(this.ground.root);
    this.undergroundFloor = new Mesh(layFlat(new PlaneGeometry(MAP_SIZE, MAP_SIZE)), new MeshBasicMaterial({ color: UNDERGROUND_FLOOR_COLOR }));
    this.undergroundFloor.position.y = elevationToThreeY(MIN_HEIGHT_ABOVE_GROUND - UNDERGROUND_FLOOR_MARGIN);
    this.undergroundFloor.name = 'underground-floor';
    this.undergroundFloor.visible = false;
    this.layers.ground.add(this.undergroundFloor);

    const hemi = new HemisphereLight(0xeaf4ff, 0x6f8a52, this.graded ? 1.2 : 1.6);
    this.scene.add(hemi);

    this.sun = new DirectionalLight(0xfff3e0, this.graded ? 3.0 : 2.2);
    this.sun.castShadow = this.shadows;
    this.sun.shadow.mapSize.set(this.shadowSettings.mapSize, this.shadowSettings.mapSize);
    this.sun.shadow.radius = shadowRadius(this.cameraController.distance, this.graded);
    this.sun.shadow.bias = this.shadowSettings.bias;
    this.sun.shadow.normalBias = this.shadowSettings.normalBias;
    this.sun.shadow.camera.near = 1;
    this.sun.shadow.camera.far = SUN_DISTANCE * 2;
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);

    this.resizeObserver = new ResizeObserver(() => this.resize());
    this.resizeObserver.observe(container);
    this.resize();
  }

  resize(): void {
    const w = Math.max(1, this.container.clientWidth);
    const h = Math.max(1, this.container.clientHeight);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.setSize(w, h, false);
    this.cameraController.setViewportSize(w, h);
  }

  /** 换路网时调用：草地网格和相机都用新路网的地面。 */
  setGround(ground: GroundHeight): void {
    this.ground.setGround(ground);
    this.cameraController.setGround(ground);
    this.xray.setGround(ground);
    this.undergroundFloor.geometry.dispose();
    this.undergroundFloor.geometry = ground.flat
      ? layFlat(new PlaneGeometry(MAP_SIZE, MAP_SIZE))
      : terrainGeometry(terrainHeights(ground), {
          i0: 0,
          j0: 0,
          cells: CHUNK_COUNT * CHUNK_CELLS,
          stride: FLOOR_STRIDE,
          skirt: false,
          normals: false,
        });
  }

  /** 相机更新之后、渲染之前调用：让阴影范围、网格淡出跟随相机。 */
  syncToCamera(): void {
    const target = this.cameraController.target;
    const distance = this.cameraController.distance;
    recordOrbitDistance(this.camera, distance);

    // 阴影范围跟随目标点，并按距离缩放；按光源相机的纹素网格对齐，平移时阴影边缘不闪烁
    const half = shadowHalf(distance);
    const shadowCam = this.sun.shadow.camera;
    if (shadowCam.right !== half) {
      shadowCam.left = -half;
      shadowCam.right = half;
      shadowCam.top = half;
      shadowCam.bottom = -half;
      shadowCam.updateProjectionMatrix();
    }
    this.sun.shadow.radius = shadowRadius(distance, this.graded);
    const snapped = this.shadowSettings.snapToLight
      ? snapSunTarget(target, half, this.shadowSettings.mapSize, _snap)
      : snapSunTargetWorld(target, half, this.shadowSettings.mapSize, _snap);
    this.sun.target.position.copy(snapped);
    this.sun.position.copy(snapped).addScaledVector(SUN_DIRECTION, SUN_DISTANCE);
    this.sun.target.updateMatrixWorld();

    this.ground.syncToCamera(this.camera.position, distance);
    this.sky?.syncToCamera(this.camera.position);
    this.undergroundFloor.visible = this.xray.active;
  }

  render(): void {
    if (this.ao) this.ao.render(this.renderer, this.scene, this.camera);
    else this.renderer.render(this.scene, this.camera);
  }

  /**
   * 开发调试用：返回当前 3D 画布的 PNG data URL（不含界面面板）。
   * 画布没开 preserveDrawingBuffer，帧画完缓冲就清空，所以要在同一个同步段里先渲染再取图。
   * maxWidth 给出时按比例缩小，控制体积。
   */
  screenshot(opts: { maxWidth?: number } = {}): string {
    this.render();
    const src = this.renderer.domElement;
    const w = opts.maxWidth && opts.maxWidth < src.width ? opts.maxWidth : src.width;
    if (w === src.width) return src.toDataURL('image/png');
    const out = document.createElement('canvas');
    out.width = w;
    out.height = Math.round((src.height * w) / src.width);
    out.getContext('2d')!.drawImage(src, 0, 0, out.width, out.height);
    return out.toDataURL('image/png');
  }

  dispose(): void {
    this.resizeObserver.disconnect();
    this.ground.dispose();
    this.sky?.dispose();
    this.ao?.dispose();
    this.xray.dispose();
    this.undergroundFloor.geometry.dispose();
    (this.undergroundFloor.material as MeshBasicMaterial).dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

const _snap = new Vector3();
