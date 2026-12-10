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
import type { Ground as GroundHeight } from '../core/ground';
import { MAP_HALF_SIZE, MAP_SIZE } from '../core/mapBounds';
import { MIN_HEIGHT_ABOVE_GROUND } from '../core/network/rules';
import { Ground } from './Ground';
import { HORIZON_COLOR, Sky } from './Sky';
import { elevationToThreeY, layFlat } from './coords';
import { CHUNK_CELLS, CHUNK_COUNT, terrainGeometry, terrainHeights } from './terrainMesh';
import { SUN_DISTANCE, SUN_DIRECTION, SUN_SHADOW, shadowHalf, shadowRadius, snapSunTarget } from './sunShadow';
import { XrayView } from './xray';

/** 地下视图的底面：比允许的最深路面再深几米，颜色接近深色土层。 */
const UNDERGROUND_FLOOR_COLOR = 0x262a27;
const UNDERGROUND_FLOOR_MARGIN = 5;

/** 起伏地面上底面网格的精度：每个格子含这么多个高度图格子。 */
const FLOOR_STRIDE = 4;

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
  private readonly sky: Sky;
  private readonly resizeObserver: ResizeObserver;
  /** ?ao=on / ?ao=half 时的环境光遮蔽流程；关闭时为 null，不创建任何后处理对象。 */
  private readonly ao: AmbientOcclusion | null;

  constructor(private readonly container: HTMLElement) {
    // 模板缓冲：隧道敞开段挖开地面（RoadRenderer 的挖开层）
    const aoScale = parseAoScale(window.location.search);
    // 开环境光遮蔽时场景画进自带多重采样的离屏目标，画布本身不需要抗锯齿
    this.renderer = new WebGLRenderer({ antialias: aoScale === null, stencil: true });
    this.ao = aoScale === null ? null : new AmbientOcclusion(aoScale);
    // 环境光遮蔽会在一帧里画多次；每帧在 render() 开头手动清零，才能读到整帧的绘制调用和三角形数
    this.renderer.info.autoReset = false;
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.domElement.style.display = 'block';
    this.renderer.domElement.style.width = '100%';
    this.renderer.domElement.style.height = '100%';
    // 禁止触控/浏览器手势抢走拖动
    this.renderer.domElement.style.touchAction = 'none';
    container.appendChild(this.renderer.domElement);

    this.renderer.toneMapping = NeutralToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    // 天空球盖满画面，背景色取地平线色兜底
    this.scene.background = new Color(HORIZON_COLOR);
    this.sky = new Sky();
    this.scene.add(this.sky.root);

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

    this.ground = new Ground(undefined, this.xray);
    this.layers.ground.add(this.ground.root);
    this.undergroundFloor = new Mesh(layFlat(new PlaneGeometry(MAP_SIZE, MAP_SIZE)), new MeshBasicMaterial({ color: UNDERGROUND_FLOOR_COLOR }));
    this.undergroundFloor.position.y = elevationToThreeY(MIN_HEIGHT_ABOVE_GROUND - UNDERGROUND_FLOOR_MARGIN);
    this.undergroundFloor.name = 'underground-floor';
    this.undergroundFloor.visible = false;
    this.layers.ground.add(this.undergroundFloor);

    const hemi = new HemisphereLight(0xeaf4ff, 0x6f8a52, 1.2);
    this.scene.add(hemi);

    this.sun = new DirectionalLight(0xfff3e0, 3.0);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(SUN_SHADOW.mapSize, SUN_SHADOW.mapSize);
    this.sun.shadow.radius = shadowRadius(this.cameraController.distance);
    this.sun.shadow.bias = SUN_SHADOW.bias;
    this.sun.shadow.normalBias = SUN_SHADOW.normalBias;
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
    this.sun.shadow.radius = shadowRadius(distance);
    const snapped = snapSunTarget(target, half, SUN_SHADOW.mapSize, _snap);
    this.sun.target.position.copy(snapped);
    this.sun.position.copy(snapped).addScaledVector(SUN_DIRECTION, SUN_DISTANCE);
    this.sun.target.updateMatrixWorld();

    this.ground.syncToCamera(this.camera.position, distance);
    this.sky.syncToCamera(this.camera.position);
    this.undergroundFloor.visible = this.xray.active;
  }

  render(): void {
    this.renderer.info.reset();
    if (this.ao) this.ao.render(this.renderer, this.scene, this.camera);
    else this.renderer.render(this.scene, this.camera);
  }

  /** 最近一次 render() 的绘制调用数、三角形数，以及当前 GPU 上的几何体和贴图数量（WebGLRenderer.info）。 */
  stats(): { readonly drawCalls: number; readonly triangles: number; readonly geometries: number; readonly textures: number } {
    const { render, memory } = this.renderer.info;
    return { drawCalls: render.calls, triangles: render.triangles, geometries: memory.geometries, textures: memory.textures };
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
    this.sky.dispose();
    this.ao?.dispose();
    this.xray.dispose();
    this.undergroundFloor.geometry.dispose();
    (this.undergroundFloor.material as MeshBasicMaterial).dispose();
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }
}

const _snap = new Vector3();
