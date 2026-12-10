import { BufferAttribute, BufferGeometry, Vector3 } from 'three';
import type { JunctionGeometry } from '../core/geometry/types';
import { pointAtLength } from '../core/math/polyline';
import type { LaneEditResult } from '../core/network/laneOperations';
import {
  SIDE_OPENING_NAMES,
  type SideOpeningKind,
  planAddSideOpeningAuto,
  planRemoveSideOpening,
  sideOpeningChoices,
  sideOpeningDegrades,
  sideOpeningKind,
  sideOpeningMedianOffset,
  sideOpeningSegmentProblem,
} from '../core/network/sideOpenings';
import { DEGRADE_FIX } from '../core/network/degrades';
import type { NodeId, SegmentId } from '../core/network/types';
import type { ReadonlyRoadNode } from '../core/network/view';
import { toThreeComponents } from '../render/coords';
import { junctionOverlayGeometry } from '../render/roads/overlayGeometry';
import { footprintOutline, openingAreaGeometry } from './degradeGhost';
import type { LabelLine } from './EditorContext';
import { SegmentNodeEditor, type SegmentNodeText } from './SegmentNodeEditor';
import type { SideOpeningInfo } from './trafficEditTypes';

// 编辑模式路段圆盘的"出口""入口"（docs/modules/junction-settings.md"主辅路进出口"）：放置状态下沿分隔带放进出口，
// 用哪条分隔带按光标离哪条近定；点已有的删除，按住拖动沿路挪。选中已有的进出口出小面板，能删除。

/** 虚影箭头：杆宽、箭头长、箭头宽（米），高出路面的高度。 */
const ARROW_SHAFT = 1.6;
const ARROW_HEAD_LENGTH = 9;
const ARROW_HEAD_WIDTH = 5;
const ARROW_LIFT = 0.6;

export class SideOpeningEditor extends SegmentNodeEditor {
  private kind: SideOpeningKind = 'exit';

  protected get text(): SegmentNodeText {
    const name = SIDE_OPENING_NAMES[this.kind];
    return {
      hintSelected: '在面板里删除；按住可沿路拖动',
      hintIdle: `点主辅路的分隔带放${name}，点已有的选中`,
      notInJunction: `路口里不能放${name}，请点击主辅路`,
      addAction: `放${name}`,
      removeAction: '删除进出口',
      moveAction: '移动进出口',
      hoverOk: `点击放${name}`,
      hoverExisting: '点击删除，按住拖动挪位置',
    };
  }

  /** 放置状态放出口还是入口。 */
  setKind(kind: SideOpeningKind): void {
    this.kind = kind;
  }

  protected isMine(node: ReadonlyRoadNode): boolean {
    return node.sideOpening !== undefined;
  }

  /** 在光标离得最近的那条分隔带上放这一种进出口。 */
  protected planAdd(segmentId: SegmentId, s: number, at: { x: number; y: number }): LaneEditResult {
    const net = this.editor.network;
    const seg = net.getSegment(segmentId)!;
    const cs = net.getCrossSection(seg.crossSectionId)!;
    const lookup = (id: string) => net.getCrossSection(id);
    const name = SIDE_OPENING_NAMES[this.kind];
    const choices = sideOpeningChoices(lookup, cs).filter((c) => c.kind === this.kind);
    if (choices.length === 0) return { ok: false, errors: [sideOpeningSegmentProblem(seg, cs) ?? `这条路上不能设${name}`], warnings: [] };
    const c = net.getCurve(segmentId)!;
    const p = pointAtLength(c.points, c.stations, Math.min(Math.max(s, 0), c.length));
    // 向右为正的横向位置
    const lateral = (at.x - p.point.x) * p.tangent.y - (at.y - p.point.y) * p.tangent.x;
    const pick = choices.reduce((a, b) =>
      Math.abs(sideOpeningMedianOffset(lookup, cs, b.opening) - lateral) < Math.abs(sideOpeningMedianOffset(lookup, cs, a.opening) - lateral) ? b : a,
    );
    // 开口默认带主路变速车道；带不了（放不下、分隔带太窄）时退回加长开口加导流线，结果的 degrades 写明缺了什么
    return planAddSideOpeningAuto(net, segmentId, s, pick.opening);
  }

  /** 缺的变速车道、新增车道画成虚线轮廓。 */
  protected degradeGhost(segmentId: SegmentId, s: number, r: LaneEditResult & { ok: true }): BufferGeometry | null {
    const footprints = (r.degrades ?? []).flatMap((d) => (d.footprint ? [d.footprint] : []));
    return footprintOutline(this.editor.network, segmentId, s, footprints);
  }

  protected hoverWarnings(r: LaneEditResult & { ok: true }): LabelLine[] {
    const fixes = (r.degrades ?? []).map((d): LabelLine => ({ text: `改法：${DEGRADE_FIX[d.code]}`, tone: 'warn' }));
    return [...r.warnings.map((text): LabelLine => ({ text, tone: 'warn' })), ...fixes];
  }

  protected planRemove(nodeId: NodeId): LaneEditResult {
    return planRemoveSideOpening(this.editor.network, nodeId);
  }

  /** 虚影：只盖开口所在的一侧（驶出、驶入车道靠分隔带一侧的边界之间），加一支沿连接边的箭头，标出从哪幅驶向哪幅。 */
  protected ghostGeometry(j: JunctionGeometry): BufferGeometry {
    const area = j.bend?.sideArea;
    const base = (area && openingAreaGeometry(area, j.position.z + ARROW_LIFT / 2)) || junctionOverlayGeometry(j, this.editor.network.ground);
    const link = j.connections.find((c) => c.turn !== 'straight');
    if (!link) return base;
    return concat(base, arrowGeometry(link.path.points));
  }

  info(): SideOpeningInfo | null {
    const node = this.selectedNode();
    if (!node?.sideOpening) return null;
    const net = this.editor.network;
    const seg = net.getSegment(node.segments[0]!)!;
    const kind = sideOpeningKind((id) => net.getCrossSection(id), net.getCrossSection(seg.crossSectionId)!, node.sideOpening);
    return { nodeId: node.id, name: SIDE_OPENING_NAMES[kind], degrades: sideOpeningDegrades(net, node.id).map((d) => ({ text: d.text, fix: DEGRADE_FIX[d.code] })) };
  }
}

/** 沿折线的箭头（杆加箭头），三角形不加索引，法向朝上。 */
function arrowGeometry(points: readonly { x: number; y: number; z: number }[]): BufferGeometry {
  const pos: number[] = [];
  const v = new Vector3();
  const put = (x: number, y: number, z: number) => pos.push(...toThreeComponents(x, y, z + ARROW_LIFT, v).toArray());
  const tri = (a: number[], b: number[], c: number[]) => {
    put(a[0]!, a[1]!, a[2]!);
    put(b[0]!, b[1]!, b[2]!);
    put(c[0]!, c[1]!, c[2]!);
  };
  const n = points.length;
  let total = 0;
  for (let i = 1; i < n; i++) total += Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y);
  const shaftEnd = Math.max(0, total - ARROW_HEAD_LENGTH);
  let run = 0;
  let headBase: { x: number; y: number; z: number; dx: number; dy: number } | null = null;
  for (let i = 1; i < n; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    if (len < 1e-9) continue;
    const dx = (b.x - a.x) / len;
    const dy = (b.y - a.y) / len;
    const t1 = Math.min(len, shaftEnd - run);
    if (t1 > 0) {
      const e = { x: a.x + dx * t1, y: a.y + dy * t1, z: a.z + ((b.z - a.z) * t1) / len };
      const w = ARROW_SHAFT / 2;
      const l0 = [a.x - dy * w, a.y + dx * w, a.z];
      const r0 = [a.x + dy * w, a.y - dx * w, a.z];
      const l1 = [e.x - dy * w, e.y + dx * w, e.z];
      const r1 = [e.x + dy * w, e.y - dx * w, e.z];
      tri(l0, r0, r1);
      tri(l0, r1, l1);
      if (run + len >= shaftEnd && headBase === null) headBase = { ...e, dx, dy };
    }
    run += len;
  }
  const tip = points[n - 1]!;
  if (headBase) {
    const w = ARROW_HEAD_WIDTH / 2;
    tri([headBase.x - headBase.dy * w, headBase.y + headBase.dx * w, headBase.z], [headBase.x + headBase.dy * w, headBase.y - headBase.dx * w, headBase.z], [tip.x, tip.y, tip.z]);
  }
  const geom = new BufferGeometry();
  geom.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  const normal = new Float32Array(pos.length);
  for (let i = 1; i < normal.length; i += 3) normal[i] = 1;
  geom.setAttribute('normal', new BufferAttribute(normal, 3));
  return geom;
}

/** 两个不加索引、带 position 和 normal 的几何体首尾拼接。 */
function concat(a: BufferGeometry, b: BufferGeometry): BufferGeometry {
  const geom = new BufferGeometry();
  for (const key of ['position', 'normal'] as const) {
    const x = a.getAttribute(key).array as Float32Array;
    const y = b.getAttribute(key).array as Float32Array;
    const out = new Float32Array(x.length + y.length);
    out.set(x, 0);
    out.set(y, x.length);
    geom.setAttribute(key, new BufferAttribute(out, 3));
  }
  geom.computeBoundingSphere();
  return geom;
}
