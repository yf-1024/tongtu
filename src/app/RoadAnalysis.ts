import type { Group } from 'three';
import type { GeometryCache } from '../core/geometry/GeometryCache';
import type { RoadNetwork } from '../core/network/RoadNetwork';
import { type RoadUseLine, RoadUseOverlay } from '../render/RoadUseOverlay';
import type { RoadPick } from '../render/roads/RoadRenderer';
import { type RouteLeg, buildRoutePath } from '../render/vehicles/routePath';
import type { RoadUse } from '../sim/engine/roadUse';
import { type RoadAnalysisPanel, GROUP_COLORS, approachName, headingName, junctionPanel, roadUsePanel } from './roadAnalysisPanel';
import type { TrafficSim } from './TrafficSim';
import { meanCarOffset, nodePoint } from './VehicleSelection';

// 点一条路或一个路口（docs/modules/sim-engine.md"路段用车与路口统计"）：选中、定时查询、画路线、面板数据。
// 信息视图打开时的浏览工具、编辑模式选中路口（App.syncJunctionAnalysis）、以及交通统计页点不到车时走这里。

/** 选中期间每隔这么久（真实时间，秒）查询一次。 */
const QUERY_INTERVAL = 1;

export interface RoadAnalysisOptions {
  readonly traffic: TrafficSim;
  readonly overlay: Group;
  /** 换地图时实例会被替换，每次用时再取。 */
  readonly world: () => { readonly network: RoadNetwork; readonly geometry: GeometryCache };
  readonly push: (panel: RoadAnalysisPanel | null) => void;
}

export class RoadAnalysis {
  private pick: RoadPick | null = null;
  private timer = 0;
  private graphRevision = -1;
  /** 每次选中或取消加 1；查询结果回来时选中的已经换了就丢弃。 */
  private serial = 0;
  private pending = false;
  private readonly overlay: RoadUseOverlay;

  constructor(private readonly opts: RoadAnalysisOptions) {
    this.overlay = new RoadUseOverlay(opts.overlay);
  }

  get hasSelection(): boolean {
    return this.pick !== null;
  }

  /** 选中 pick（路段或路口）；传 null 取消。返回是否选中了东西。 */
  select(pick: RoadPick | null): boolean {
    if (!pick) {
      this.clear();
      return false;
    }
    this.pick = pick;
    this.serial++;
    this.pending = false;
    this.query();
    return true;
  }

  clear(): void {
    if (!this.pick) return;
    this.pick = null;
    this.serial++;
    this.pending = false;
    this.overlay.clear();
    this.opts.push(null);
  }

  /** 每帧调用。dt 是真实时间（秒）。 */
  frame(dt: number): void {
    if (!this.pick) return;
    this.timer += dt;
    if (this.timer >= QUERY_INTERVAL || this.opts.traffic.graphRevision !== this.graphRevision) this.query();
  }

  dispose(): void {
    this.overlay.dispose();
  }

  private query(): void {
    const pick = this.pick;
    if (!pick || this.pending) return;
    this.timer = 0;
    this.pending = true;
    this.graphRevision = this.opts.traffic.graphRevision;
    const serial = this.serial;
    const done = () => {
      if (serial !== this.serial) return false;
      this.pending = false;
      return true;
    };
    if (pick.kind === 'segment') {
      this.opts.traffic.inspectRoadUse(pick.id, (use) => {
        if (!done()) return;
        // 出错，或选中的路段已被删掉：取消选中
        if (!use || !this.opts.world().network.getSegment(use.segment)) this.clear();
        else this.showRoad(use);
      });
    } else {
      this.opts.traffic.inspectJunction(pick.id, (stats) => {
        if (!done()) return;
        const { network, geometry } = this.opts.world();
        if (!stats || !network.getNode(stats.node)) {
          this.clear();
          return;
        }
        this.opts.push(
          junctionPanel(stats, (segment, direction) => {
            const g = geometry.getSegment(segment);
            return g ? approachName(g.centerline.points, direction) : "这条路";
          }),
        );
        const node = network.getNode(stats.node);
        this.overlay.setLines(node ? [{ points: [], color: 0xffffff, origin: { x: node.position.x, y: node.position.y, z: node.elevation }, dest: null }] : [], []);
      });
    }
  }

  private showRoad(use: RoadUse): void {
    const { network, geometry } = this.opts.world();
    const seg = geometry.getSegment(use.segment);
    if (!seg) return;
    const panel = roadUsePanel(use, (direction) => headingName(seg.centerline.points, direction));
    const lines: RoadUseLine[] = [];
    for (const d of use.directions) {
      d.groups.forEach((g, i) => {
        const legs: RouteLeg[] = [];
        for (const r of g.route) {
          const sg = geometry.getSegment(r.segment);
          // 结果比路网修改早时路段可能已经不在；这一组不画，等下一次查询
          if (!sg || !network.getSegment(r.segment)) return;
          legs.push({ centerline: sg.centerline.points, direction: r.direction, offset: meanCarOffset(sg.lanes, r.direction) });
        }
        lines.push({
          points: legs.length > 0 ? buildRoutePath(legs).points : [],
          color: GROUP_COLORS[i % GROUP_COLORS.length]!,
          origin: nodePoint(network, g.originNode),
          dest: nodePoint(network, g.destNode),
        });
      });
    }
    // 选中的路段：两个方向的中心线都高亮
    this.overlay.setLines(lines, seg.centerline.points);
    this.opts.push(panel);
  }
}
