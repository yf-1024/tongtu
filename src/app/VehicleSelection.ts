import type { Group } from 'three';
import { Vector3 } from 'three';
import type { GeometryCache } from '../core/geometry/GeometryCache';
import type { LaneGeometry } from '../core/geometry/types';
import type { Vec3 } from '../core/math/types';
import type { RoadNetwork } from '../core/network/RoadNetwork';
import type { CameraController } from '../render/CameraController';
import { toThreeComponents } from '../render/coords';
import { RouteOverlay } from '../render/vehicles/RouteOverlay';
import { WaitOverlay } from '../render/vehicles/WaitOverlay';
import { type RouteLeg, type RoutePath, buildRoutePath, trimRoutePath } from '../render/vehicles/routePath';
import type { VehicleInfo } from '../sim/engine/vehicleInfo';
import type { WalkerInfo } from '../sim/engine/walking/walkerSnapshot';
import type { VehicleDetails, VehiclePanelInfo } from '../ui/store';
import type { TrafficSim } from './TrafficSim';

// 点一辆车或一个步行出行的人（docs/modules/sim-engine.md"主线程接线"、walk-trips.md"画面"）：选中、查询、路线和起终点标记、跟随、信息面板的数据。
// 先找车，光标下没有车再找人。

/** 选中期间每隔这么久（真实时间，秒）查询一次。 */
const QUERY_INTERVAL = 0.5;
/** 路线起点（车辆的投影）移动超过这么多米才重建折线，免得每帧都换几何。 */
const TRIM_STEP = 0.5;
const MPS_TO_KMH = 3.6;

export interface VehicleSelectionOptions {
  readonly traffic: TrafficSim;
  readonly camera: CameraController;
  readonly overlay: Group;
  /** 换地图时实例会被替换，每次用时再取。 */
  readonly world: () => { readonly network: RoadNetwork; readonly geometry: GeometryCache };
  /** 面板数据变化时调用（只在查询结果回来、选中或取消时，不是每帧）。 */
  readonly push: (info: VehiclePanelInfo | null) => void;
}

export class VehicleSelection {
  private id: number | null = null;
  private kind: 'vehicle' | 'person' = 'vehicle';
  /** 车已离开路网：面板保留，路线、标记、跟随都去掉。 */
  private gone = false;
  private follow = false;
  private info: VehicleInfo | null = null;
  private walker: WalkerInfo | null = null;
  private elapsed = 0;
  /** 每次选中加 1；查询结果回来时选中的已经换了就丢弃。 */
  private serial = 0;
  private queryTimer = 0;
  private graphRevision = -1;
  private panCount = 0;
  private path: RoutePath | null = null;
  private lastTrim: { x: number; y: number } | null = null;
  private readonly overlay: RouteOverlay;
  private readonly waitOverlay: WaitOverlay;
  private readonly pose = { x: 0, y: 0, z: 0 };
  private readonly blockerPose = { x: 0, y: 0, z: 0 };
  /** 正在等的车的编号；不是在等车时为 null。 */
  private blockerId: number | null = null;
  /** 当前画着轮廓的横道（节点:路段:端）；没有为 ''，免得每次查询重画同一条。 */
  private crosswalkKey = '';

  constructor(private readonly opts: VehicleSelectionOptions) {
    this.overlay = new RouteOverlay(opts.overlay);
    this.waitOverlay = new WaitOverlay(opts.overlay);
  }

  get hasSelection(): boolean {
    return this.id !== null;
  }

  /** 屏幕坐标处有车或步行出行的人就选中并返回 true；都没有就取消选中并返回 false。 */
  pickAt(screenX: number, screenY: number): boolean {
    const cam = this.opts.camera;
    const traffic = this.opts.traffic;
    const mpp = (d: number) => cam.metersPerPixel(d);
    let kind: 'vehicle' | 'person' = 'vehicle';
    let id = traffic.vehicles.pick(cam.screenRay(screenX, screenY), mpp);
    if (id === null) {
      kind = 'person';
      id = traffic.walkers.pick(cam.screenRay(screenX, screenY), mpp);
    }
    if (id === null) {
      this.clear();
      return false;
    }
    if (id !== this.id || kind !== this.kind) this.select(kind, id);
    return true;
  }

  clear(): void {
    if (this.id === null) return;
    this.id = null;
    this.serial++;
    this.reset();
    this.opts.traffic.vehicles.setSelected(null);
    this.opts.push(null);
  }

  setFollow(on: boolean): void {
    if (this.id === null || this.gone) on = false;
    this.follow = on;
    this.panCount = this.opts.camera.panCount;
    this.pushPanel();
  }

  /** 每帧调用，在 TrafficSim.frame 之后（车辆位置已更新）、相机更新之前。dt 是真实时间（秒）。 */
  frame(dt: number): void {
    const id = this.id;
    if (id === null || this.gone) return;
    const traffic = this.opts.traffic;
    this.queryTimer += dt;
    if (this.queryTimer >= QUERY_INTERVAL || traffic.graphRevision !== this.graphRevision) this.query();
    if (this.kind === 'person') {
      // 人可能只是这一帧没画（镜头太高、刚走完横道的那一步）；走完、被移除由查询结果判断
      if (!traffic.walkers.poseOf(id, this.pose)) return;
    } else if (!traffic.vehicles.poseOf(id, this.pose)) {
      // 快照里已经没有这辆车（到达终点，或所在的路被拆掉）
      this.leave();
      return;
    }

    if (this.follow) {
      if (this.opts.camera.panCount !== this.panCount) {
        this.follow = false;
        this.pushPanel();
      } else {
        this.opts.camera.moveTargetTo(toThreeComponents(this.pose.x, this.pose.y, this.pose.z, _target));
      }
    }
    this.updateLine(false);
    this.updateBlocker();
  }

  dispose(): void {
    this.overlay.dispose();
    this.waitOverlay.dispose();
  }

  private select(kind: 'vehicle' | 'person', id: number): void {
    this.id = id;
    this.kind = kind;
    this.serial++;
    this.reset();
    this.opts.traffic.vehicles.setSelected(kind === 'vehicle' ? id : null);
    this.pushPanel();
    this.query();
  }

  private reset(): void {
    this.gone = false;
    this.follow = false;
    this.info = null;
    this.walker = null;
    this.elapsed = 0;
    this.path = null;
    this.lastTrim = null;
    this.overlay.clear();
    this.clearWait();
  }

  private clearWait(): void {
    this.blockerId = null;
    this.crosswalkKey = '';
    this.waitOverlay.clear();
  }

  private leave(): void {
    this.gone = true;
    this.follow = false;
    this.path = null;
    this.overlay.clear();
    this.clearWait();
    this.opts.traffic.vehicles.setSelected(null);
    this.pushPanel();
  }

  private query(): void {
    const id = this.id!;
    const serial = this.serial;
    const traffic = this.opts.traffic;
    this.queryTimer = 0;
    this.graphRevision = traffic.graphRevision;
    if (this.kind === 'person') {
      traffic.inspectWalker(id, (info) => {
        if (serial !== this.serial || this.gone) return;
        if (!info) {
          this.leave();
          return;
        }
        this.walker = info;
        const now = traffic.latestTime();
        this.elapsed = now === null ? 0 : Math.max(0, now - info.departTime);
        this.overlay.setEnds(info.origin, info.dest);
        const points: Vec3[] = [];
        for (let i = 0; i < info.path.length; i += 3) points.push({ x: info.path[i]!, y: info.path[i + 1]!, z: info.path[i + 2]! });
        this.path = points.length > 1 ? { points, secondLegEnd: info.nearPoints } : null;
        this.updateLine(true);
        this.pushPanel();
      });
      return;
    }
    traffic.inspect(id, (info) => {
      if (serial !== this.serial || this.gone) return;
      if (!info) {
        this.leave();
        return;
      }
      this.info = info;
      const now = traffic.latestTime();
      this.elapsed = now === null ? 0 : Math.max(0, now - info.departTime);
      this.rebuildPath(info);
      this.applyWait(info);
      this.pushPanel();
    });
  }

  /** 按查询结果更新挡住本车的对象：车每帧跟着画圆环（updateBlocker），横道画一次轮廓。 */
  private applyWait(info: VehicleInfo): void {
    const { network, geometry } = this.opts.world();
    const { blocker, crosswalk } = info.wait;
    this.blockerId = blocker ? blocker.id : null;
    if (!blocker) this.waitOverlay.setVehicle(null);
    const key = crosswalk ? `${crosswalk.node}:${crosswalk.segment}:${crosswalk.end}` : '';
    if (key === this.crosswalkKey) return;
    this.crosswalkKey = key;
    if (!crosswalk) {
      this.waitOverlay.setCrosswalk([]);
      return;
    }
    // getCrossingBands 与 getCrosswalks 同序
    const index = geometry.getCrosswalks(crosswalk.node).findIndex((w) => w.segmentId === crosswalk.segment && w.end === (crosswalk.end === 1 ? 'end' : 'start'));
    const band = index >= 0 ? geometry.getCrossingBands(crosswalk.node)[index] : undefined;
    // 查询结果比路网修改早时节点可能已删，等下一次查询
    const node = network.getNode(crosswalk.node);
    this.waitOverlay.setCrosswalk(band && node ? band.outline.map((p) => ({ x: p.x, y: p.y, z: node.elevation })) : []);
  }

  private updateBlocker(): void {
    if (this.blockerId === null) return;
    const found = this.opts.traffic.vehicles.poseOfOther(this.blockerId, this.blockerPose);
    this.waitOverlay.setVehicle(found ? this.blockerPose : null);
  }

  /** 按查询结果重建整条路线折线和起终点标记。路线里的路段在主线程的路网里已经没有时（结果比路网修改早），等下一次查询。 */
  private rebuildPath(info: VehicleInfo): void {
    const { network, geometry } = this.opts.world();
    // 自行车走非机动车道的列和自己的路口路线（二次过街先直行到待行区再转出），用模拟给出的实际路径；终点在路边
    if (info.path.length > 0) {
      const points: Vec3[] = [];
      for (let i = 0; i < info.path.length; i += 3) points.push({ x: info.path[i]!, y: info.path[i + 1]!, z: info.path[i + 2]! });
      this.overlay.setEnds(null, points[points.length - 1]!);
      this.path = points.length > 1 ? { points, secondLegEnd: info.nearPoints } : null;
      this.updateLine(true);
      return;
    }
    this.overlay.setEnds(nodePoint(network, info.originNode), nodePoint(network, info.destNode));
    const legs: RouteLeg[] = [];
    for (const r of info.route) {
      const g = geometry.getSegment(r.segment);
      if (!network.getSegment(r.segment) || !g) {
        this.path = null;
        this.overlay.setPath([]);
        return;
      }
      legs.push({ centerline: g.centerline.points, direction: r.direction, offset: meanCarOffset(g.lanes, r.direction) });
    }
    this.path = legs.length > 0 ? buildRoutePath(legs) : null;
    this.updateLine(true);
  }

  /** 路线从车辆当前位置开始：车辆向前走了 TRIM_STEP 以上（或路线刚重建）时重新裁剪。 */
  private updateLine(force: boolean): void {
    if (!this.path) {
      this.overlay.setPath([]);
      return;
    }
    const p = this.pose;
    const last = this.lastTrim;
    if (!force && last && Math.hypot(p.x - last.x, p.y - last.y) < TRIM_STEP) return;
    this.lastTrim = { x: p.x, y: p.y };
    const line = trimRoutePath(this.path, p.x, p.y);
    // 行人画在人行道中线旁边（横向分散），路线走中线：先从人脚下接到中线上
    if (this.kind === 'person') line.unshift({ x: p.x, y: p.y, z: line[0]?.z ?? p.z });
    this.overlay.setPath(line);
  }

  private pushPanel(): void {
    if (this.id === null) return;
    if (this.kind === 'person') {
      const w = this.walker;
      this.opts.push({
        kind: 'person',
        id: this.id,
        type: null,
        status: this.gone ? 'gone' : w?.rerouting ? 'rerouting' : (w?.status ?? 'walking'),
        speedKmh: w ? w.speed * MPS_TO_KMH : null,
        elapsedSeconds: w ? this.elapsed : null,
        remainingMeters: w ? w.remaining : null,
        follow: this.follow,
        details: null,
      });
      return;
    }
    const info = this.info;
    this.opts.push({
      kind: 'vehicle',
      id: this.id,
      type: info ? info.type : null,
      status: this.gone ? 'gone' : info?.routeInvalid ? 'rerouting' : 'driving',
      speedKmh: info ? info.speed * MPS_TO_KMH : null,
      elapsedSeconds: info ? this.elapsed : null,
      remainingMeters: info ? info.remainingDistance : null,
      follow: this.follow,
      details: info && !this.gone ? vehicleDetails(info) : null,
    });
  }
}

function vehicleDetails(info: VehicleInfo): VehicleDetails {
  const { wait } = info;
  return {
    wait: wait.kind,
    blocker: wait.blocker ? 'vehicle' : wait.crosswalk ? 'crosswalk' : null,
    blockerType: wait.blocker ? wait.blocker.type : null,
    originNode: info.originNode,
    destNode: info.destNode,
    speedLimitKmh: info.speedLimit * MPS_TO_KMH,
    desiredKmh: info.desiredSpeed * MPS_TO_KMH,
    stopSeconds: info.stopSeconds,
    delaySeconds: info.delaySeconds,
  };
}

export function nodePoint(network: RoadNetwork, id: number): Vec3 | null {
  const n = id >= 0 ? network.getNode(id) : undefined;
  return n ? { x: n.position.x, y: n.position.y, z: n.elevation } : null;
}

/** 方向 direction（0 正向，1 反向）上全部机动车道横向偏移的平均值；没有机动车道时为 0（画在中心线上）。 */
export function meanCarOffset(lanes: readonly LaneGeometry[], direction: number): number {
  const want = direction === 1 ? 'backward' : 'forward';
  let sum = 0;
  let n = 0;
  for (const l of lanes) {
    if (l.direction !== want || l.use === 'bike') continue;
    sum += l.offset;
    n++;
  }
  return n > 0 ? sum / n : 0;
}

const _target = new Vector3();
