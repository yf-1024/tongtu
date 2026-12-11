import { isIntersection } from '../core/geometry/types';
import type { NodeId } from '../core/network/types';
import { type JoinInfo, type JoinKind, joinInfoOf, joinKindLabel, planSetJoinMode } from '../core/network/joinMode';
import { pointAtLength, projectOnPolyline } from '../core/math/polyline';
import type { EditorContext } from './EditorContext';
import { type ScreenDir, screenDirection } from './screenDirection';
import { type RingLanes, planAddRoundabout } from '../core/network/roundabout';
import { cancelKeys, resetNotice } from './hints';
import type { RoadEditor } from './RoadEditor';
import type { Tool, ToolContext, ToolPointerEvent } from './Tool';
import type { TrafficTool } from './TrafficTool';
import type { WheelDevice } from './wheelInput';
import type { XrayDemand, XrayDemandSource } from './xrayDemand';

/** 选中路口：状态栏只写当前能做的操作。 */
const JUNCTION_HINT = (d: WheelDevice): string => `在右侧面板改信号、让行、车道方向 · 点路口外或 ${cancelKeys(d)} 取消选中`;

/** Alt + 滚轮改节点高度：滚动量累计这么多像素算一格。 */
const WHEEL_STEP_PX = 40;

/** 路段圆盘上进入放置状态的分组：掉头开口、路段人行横道、主辅路出口和入口、分段点。 */
const PLACE_GROUPS: Readonly<Record<string, 'uturn' | 'crossing' | 'exit' | 'entry' | 'split'>> = { uturnOpen: 'uturn', crossing: 'crossing', sideExit: 'exit', sideEntry: 'entry', splitPoint: 'split' };

/** 圆盘往屏幕上方挪开。 */
const UP: ScreenDir = { x: 0, y: -1 };

/** 没有接法项时共用的空列表：同一引用，update() 才不会每帧当成变化推给界面。 */
const NO_JOIN: JoinInfo | null = null;

/**
 * 圆盘菜单的阶段：null 没有选中；'menu' 在点击处弹出分组圆盘；'idle' 选中但圆盘已收起（只显示地图上的把手）；
 * 'small' 选中了掉头开口或路段人行横道（没有圆盘，直接显示它们的小面板）；其余是打开的分组 id，由界面决定显示什么
 * （值排、底部面板，或收起圆盘后在地图上操作）。路段的 'uturnOpen'、'crossing'、'splitPoint' 是放置状态（PLACE_GROUPS）。
 */
export type RadialStage = string | null;


/**
 * 道路编辑模式（底栏"编辑"按钮、快捷键 E）：点路就是编辑它（点选编辑，由 RoadEditor 处理）。
 * 点路段、路口（至少三条路相交）选中它并在点击处弹出圆盘菜单（RadialStage）；点路段上的掉头开口、人行横道直接出小面板（junction 是嵌入的交通工具，只管这些选中对象的编辑）。
 * 路、路口同一时刻只选一个。节点、弯点等把手只在这个模式里显示；光标移到能点、能拖的东西上会高亮，能拖的显示拖动光标。
 */
export class EditTool implements Tool, XrayDemandSource {
  readonly id = 'edit';

  constructor(
    private readonly editor: EditorContext,
    private readonly roads: RoadEditor,
    private readonly junction: TrafficTool,
    /** 阶段或圆盘位置（相对画布的 CSS 像素）变了：推给界面。 */
    private readonly onStage: (stage: RadialStage, x: number, y: number, join: JoinInfo | null, away: ScreenDir | null) => void = () => {},
  ) {
    junction.onNodeEdit = (cs) => roads.followChangeset(cs);
  }

  private stage: RadialStage = null;
  private wheelSum = 0;
  private at = { x: 0, y: 0 };
  /** 圆盘往屏幕哪个方向挪开，免得盖住选中的路和把手；null 不挪。 */
  private away: ScreenDir | null = null;
  private ctx: ToolContext | null = null;
  private lastJoin: JoinInfo | null = NO_JOIN;
  /** 圆盘接法项的缓存，按路网版本号和路口 id 失效：撤销、重做、换地形都算一次版本。 */
  private joinCache: { key: string; info: JoinInfo | null } = { key: '', info: NO_JOIN };

  private setStage(stage: RadialStage, at = this.at, away: ScreenDir | null = this.away): void {
    this.stage = stage;
    this.at = at;
    this.away = away;
    // 圆盘只在 menu 阶段画，切换接法、打开分组时不用再算一遍
    this.lastJoin = stage === 'menu' ? this.joinTargets() : NO_JOIN;
    // 选中路口、加车道或路段放置页时提示由交通工具的当前页写：圆盘顶层写总的操作，各分组页写这一页的操作；点选编辑暂停改写
    const onJunction = this.junction.selectedJunction !== null;
    const onWiden = stage === 'widen';
    // 路段圆盘的放置页（掉头开口、人行横道、进出口、分段）里没有选中路口，提示同样由这一页的子编辑器写
    const onPlace = this.placing;
    this.roads.pauseHint(onJunction || onWiden || onPlace);
    this.junction.setHintOwner(onWiden || onPlace || (onJunction && stage !== null && stage !== 'menu'));
    if (onWiden || onPlace) this.editor.setHint(this.junction.hintText());
    else if (onJunction && stage !== null) this.editor.setHint(stage === 'menu' ? JUNCTION_HINT : this.junction.hintText());
    this.onStage(stage, at.x, at.y, this.lastJoin, away);
  }

  private joinTargets(): JoinInfo | null {
    const nid = this.junction.selectedJunction;
    if (this.stage === null || nid === null) return NO_JOIN;
    const key = `${this.editor.revision}|${nid}`;
    if (key !== this.joinCache.key) this.joinCache = { key, info: joinInfoOf(this.editor.network, nid) };
    return this.joinCache.info;
  }

  /** 选中路口切换接法（路口圆盘"仅辅路""平交""主路下穿""主路上跨"）。 */
  setJoinMode(target: JoinKind): void {
    const nid = this.junction.selectedJunction;
    if (nid === null) return;
    const r = planSetJoinMode(this.editor.network, nid, target);
    if (!r.ok) {
      for (const e of r.errors) this.editor.notify(e, 'error');
      return;
    }
    this.editor.execute(joinKindLabel(target), r.changeset);
    for (const w of r.warnings) this.editor.notify(w, 'warn');
    this.roads.followChangeset(r.changeset);
    this.setStage('idle');
  }

  /** 选中路口改建为环岛：圆心取路口位置，半径和车道数由调用方给（环岛工具的设置）；成功后环岛取代这个路口，选中取消。 */
  convertToRoundabout(islandRadius: number, lanes: RingLanes): void {
    const nid = this.junction.selectedJunction;
    if (nid === null) return;
    const node = this.editor.network.getNode(nid);
    if (!node) return;
    const r = planAddRoundabout(this.editor.network, { center: node.position, islandRadius, lanes });
    if (!r.ok) {
      for (const e of r.errors) this.editor.notify(e, 'error');
      return;
    }
    this.editor.execute('改建为环岛', r.changeset);
    for (const w of r.warnings) this.editor.notify(w, 'warn');
    const notice = resetNotice(r);
    if (notice) this.editor.notify(notice, 'info');
    this.closeSelection();
  }

  /** 打开圆盘上的一个分组（或 null 回到圆盘）。路口的分组切到对应的页，让地图上只显示这一类的把手；路段的掉头开口、人行横道进入放置状态。 */
  openGroup(group: string | null): void {
    if (this.stage === null || this.stage === 'small') return;
    const place = group === null ? undefined : PLACE_GROUPS[group];
    if (this.placing) this.junction.clearJunction();
    if (this.stage === 'widen' && group !== 'widen') this.junction.clearWiden();
    // 进口道加车道针对选中的这一段路，切到展宽页并把它标出来
    if (group === 'widen') {
      const id = this.roads.selectedSeed;
      if (id !== null) this.junction.startWidening(id);
    }
    if (place) this.junction.startPlacing(place);
    const markKind = group === 'crosswalk' || group === 'uturn' || group === 'zone' ? group : null;
    // 回到面板顶层时切回信号页：路口面板的管制方式要用信号页的数据
    const backToSignal = group === null && this.junction.selectedJunction !== null;
    const page = group === 'lanes' ? 'links' : markKind ? 'marks' : group === 'signal' || backToSignal ? 'signal' : null;
    if (page !== null) this.junction.switchJunctionPage(page);
    if (markKind) this.junction.setMarkKind(markKind);
    this.setStage(group ?? 'menu');
  }

  /** 路口面板右上角的关闭：取消选中，与在面板顶层按 Esc 相同。 */
  closeSelection(): void {
    if (this.stage === null) return;
    this.junction.clearJunction();
    this.roads.select(null);
    this.setStage(null);
  }

  /** 交通管理清单点一行：选中这个路口，右侧换成路口面板；不是路口返回 false。 */
  selectJunction(id: NodeId): boolean {
    const j = this.editor.geometry.getJunction(id);
    if (!j || !isIntersection(j)) return false;
    this.roads.select(null);
    if (!this.junction.selectJunction(id)) return false;
    // 圆盘位置随便给屏幕中间：选中路口时右侧出面板，不画圆盘
    this.setStage('menu', { x: window.innerWidth / 2, y: window.innerHeight / 2 }, UP);
    return true;
  }

  /** 在放掉头开口或路段人行横道。 */
  private get placing(): boolean {
    return this.stage !== null && PLACE_GROUPS[this.stage] !== undefined;
  }

  activate(ctx: ToolContext): void {
    this.ctx = ctx;
    this.roads.activate(ctx);
    this.junction.activate(ctx);
  }

  deactivate(): void {
    this.setStage(null);
    this.junction.clearJunction();
    this.roads.select(null);
    this.junction.deactivate();
    this.roads.deactivate();
    this.roads.pauseHint(false);
  }

  onPointerDown(e: ToolPointerEvent): void {
    if (e.button !== 0) return;
    if (this.placing) {
      this.junction.onPointerDown(e);
      return;
    }
    if (this.roads.hitsHandle(e)) {
      // 拖把手时圆盘收起
      if (this.stage === 'menu') this.setStage('idle');
    } else {
      if (this.junction.pressLaneLink(e) || this.junction.pressMark(e)) return;
      // 点路段是编辑，不再显示路段用车
      const pick = e.shiftKey ? null : this.editor.pickRoad(e.screenX, e.screenY);
      if (pick?.kind === 'junction') {
        this.roads.select(null);
        const j = this.editor.geometry.getJunction(pick.id);
        const node = this.editor.network.getNode(pick.id);
        const at = { x: e.screenX, y: e.screenY };
        if (j && isIntersection(j)) {
          // 圆盘开着时再点同一个路口：收起圆盘、取消选中，与点路口外相同
          if (this.stage === 'menu' && this.junction.selectedJunction === pick.id) {
            this.junction.clearJunction();
            this.setStage(null);
            this.roads.select(null);
            return;
          }
          // 在分组（车道连接、信号等）里点到路口的空白处会退回圆盘，说一声免得误以为操作丢了
          if (this.stage !== null && this.stage !== 'menu' && this.stage !== 'idle' && this.junction.selectedJunction === pick.id) this.editor.notify('点在空白处，已退回圆盘；要继续请再点分组', 'info');
          this.junction.pickJunction(e);
          this.junction.switchJunctionPage('signal');
          this.setStage('menu', at, UP);
        } else if (node?.uturnOpening !== undefined) {
          this.junction.pickSmallNode('uturn', e);
          this.setStage('small', at);
        } else if (node?.midCrossing !== undefined) {
          this.junction.pickSmallNode('crossing', e);
          this.setStage('small', at);
        } else if (node?.sideOpening !== undefined) {
          this.junction.pickSmallNode('side', e);
          this.setStage('small', at);
        } else {
          // 分流点、合流点等不是路口，没有可编辑的内容
          this.junction.clearJunction();
          this.setStage(null);
        }
        return;
      }
      // 在分组（车道连接、信号等）里点空白会取消选中；说一句，并告诉怎样只退回圆盘
      const inGroup = this.stage !== null && this.stage !== 'menu' && this.stage !== 'idle' && this.stage !== 'small' && this.junction.selectedJunction !== null;
      this.junction.clearJunction();
      this.roads.onPointerDown(e);
      if (inGroup && pick === null) this.editor.notify('已取消选中路口；按 Esc 或右键只退回圆盘', 'info');
      this.setStage(pick?.kind === 'segment' ? 'menu' : null, { x: e.screenX, y: e.screenY }, pick?.kind === 'segment' ? this.awayFromRoad(pick.id, e) : null);
      return;
    }
    this.roads.onPointerDown(e);
  }

  /** 圆盘弹出时往路的一侧（屏幕上偏上的那侧）挪开：点击处路的屏幕方向转 90°；方向算不出时直接往上。 */
  private awayFromRoad(id: number, e: ToolPointerEvent): ScreenDir {
    const net = this.editor.network;
    const seg = net.getSegment(id);
    const curve = net.getCurve(id);
    if (!seg || !curve || !e.ground) return UP;
    const z = (net.getNode(seg.start)!.elevation + net.getNode(seg.end)!.elevation) / 2;
    const s = projectOnPolyline(curve.points, curve.stations, e.ground).s;
    const t = pointAtLength(curve.points, curve.stations, s).tangent;
    const dir = screenDirection(this.ctx, { x: e.screenX, y: e.screenY }, z, t.x, t.y);
    if (!dir) return UP;
    // 垂直于路的两个方向里取朝上的
    const n = { x: -dir.y, y: dir.x };
    return n.y > 0 ? { x: -n.x, y: -n.y } : n;
  }

  onPointerMove(e: ToolPointerEvent): void {
    if (this.placing) {
      this.junction.onPointerMove(e);
      return;
    }
    this.roads.hover(e);
    this.junction.hoverJunction(e);
    this.roads.onPointerMove(e);
  }

  onPointerUp(e: ToolPointerEvent): void {
    this.junction.releasePointer();
    this.roads.onPointerUp(e);
  }

  onPointerCancel(): void {
    this.junction.cancelPointer();
    this.roads.onPointerCancel();
  }

  onKeyDown(e: KeyboardEvent): boolean {
    // 放置状态下路段编辑不响应（选中的路段在放置时不显示）
    if (this.placing) return false;
    return this.roads.onKeyDown(e);
  }

  /** Alt + 滚轮：选中了节点时改它的高度（向上滚升高，每次触发 1 m）；累计滚动量够一格才改，一个事件最多改一步。 */
  onWheel(e: WheelEvent): boolean {
    if (this.placing || !e.altKey || !this.roads.hasNodeSelected) {
      this.wheelSum = 0;
      return false;
    }
    this.wheelSum += e.deltaY;
    if (Math.abs(this.wheelSum) >= WHEEL_STEP_PX) {
      this.roads.nudgeNodeHeight(this.wheelSum < 0 ? 1 : -1);
      this.wheelSum = 0;
    }
    return true;
  }

  update(): void {
    this.roads.update();
    this.junction.update();
    // 撤销、重做不经过工具操作，圆盘开着时重新算一次接法项
    if (this.stage !== 'menu') return;
    const join = this.joinTargets();
    if (join === this.lastJoin) return;
    this.lastJoin = join;
    this.onStage(this.stage, this.at.x, this.at.y, join, this.away);
  }

  xrayDemand(): XrayDemand | null {
    return this.roads.xrayDemand();
  }

  cursor(): 'pointer' | 'grab' | null {
    if (this.placing) return this.junction.placeCursor();
    return this.junction.markCursor() ?? this.roads.cursor();
  }

  /** 逐级退回：选中的车道连接点，打开的分组回圆盘，选中的路口（先车道再路口）、路的编辑（拖动、半径、一段回整条路、取消选中），都没有了就退出编辑模式。 */
  onCancel(): boolean {
    if (this.junction.cancelLaneLinkPick()) return true;
    if (this.stage !== null && this.stage !== 'menu' && this.stage !== 'idle' && this.stage !== 'small') {
      this.openGroup(null);
      return true;
    }
    if (this.stage === 'menu') {
      // 圆盘上再退一步：取消选中
      this.junction.clearJunction();
      this.roads.select(null);
      this.setStage(null);
      return true;
    }
    if (this.junction.cancelJunction()) {
      this.setStage(null);
      return true;
    }
    if (this.roads.cancel()) {
      if (!this.roads.hasSelection) this.setStage(null);
      return true;
    }
    this.editor.exitTool();
    return true;
  }
}
