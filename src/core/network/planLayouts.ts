import type { Ground } from '../ground';
import { uturnSetting } from '../geometry/constants';
import { type JunctionLayout, computeJunctionLayout } from '../geometry/junctionLayout';
import type { CrossSection, NodeId, SegmentId, TrafficRules } from './types';
import type { NetworkView, ReadonlyRoadNode, ReadonlyRoadSegment } from './view';

// 规划时受影响节点的路口布局，跨规划复用（docs/modules/road-planning.md"规划的缓存"）。
// 画线时鼠标每动一下都在新的变更集上重新规划，变更集附近的节点每次都按"可能变了"重算布局，其实大多没变。
// 布局是只读视图的纯函数：记下计算时读到的内容，下次再读到相同的内容时布局必然相同，直接复用上次的布局对象；
// 复用同一个对象还让按布局对象缓存的路段、路口几何（GeometryCache.ts 的 planPierWorld）跟着命中。
// 节点、路段、横断面按内容比较：被切分路段的端点节点每次规划都是新建的对象，内容不变。曲线按它的输入（路段和两端节点）比较，
// 叠加视图里改过的路段每次都重建曲线对象。地面按对象比较（只读）。比较的就是内容本身，所以不分是哪个路网、哪个叠加视图，
// 同一次规划里在不同的叠加视图上算同一个路口（接缝合并、规划校验、规划基座）也能命中。

type Read =
  | readonly [kind: 'node', id: NodeId, value: ReadonlyRoadNode | undefined]
  | readonly [kind: 'segment', id: SegmentId, value: ReadonlyRoadSegment | undefined]
  | readonly [kind: 'crossSection', id: string, value: CrossSection | undefined]
  | readonly [kind: 'curve', id: SegmentId, value: CurveInputs | undefined]
  | readonly [kind: 'ground', id: 0, value: Ground]
  | readonly [kind: 'rules', id: 0, value: TrafficRules];

/** 曲线只取决于路段和两端节点（view.ts 的 segmentBezier）。 */
type CurveInputs = readonly [ReadonlyRoadSegment, ReadonlyRoadNode | undefined, ReadonlyRoadNode | undefined];

function curveInputs(view: NetworkView, id: SegmentId): CurveInputs | undefined {
  const seg = view.getSegment(id);
  return seg ? [seg, view.getNode(seg.start), view.getNode(seg.end)] : undefined;
}

/** 当前视图里这一项读取的内容；节点、路段、曲线输入复制一份，之后改了原对象也不影响比较。 */
function readNow(view: NetworkView, kind: Read[0], id: NodeId | SegmentId | string): unknown {
  switch (kind) {
    case 'node':
      return view.getNode(id as NodeId);
    case 'segment':
      return view.getSegment(id as SegmentId);
    case 'crossSection':
      return view.getCrossSection(id as string);
    case 'curve':
      return curveInputs(view, id as SegmentId);
    case 'ground':
      return view.ground;
    case 'rules':
      return view.rules;
  }
}

/** 只含普通对象、数组和基本类型的数据逐项相同（缺少的键和值为 undefined 的键算不同；0 和 −0 算不同，atan2 等对两者结果不同）。 */
function sameData(a: unknown, b: unknown): boolean {
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return Object.is(a, b);
  if (a === b) return true;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!sameData((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  }
  return true;
}

function sameRead(view: NetworkView, r: Read): boolean {
  const now = readNow(view, r[0], r[1]);
  return r[0] === 'ground' ? now === r[2] : sameData(now, r[2]);
}

/** 包一层视图，按读取顺序记下每个（种类、id）第一次读到的内容。 */
class RecordingView implements NetworkView {
  readonly reads: Read[] = [];
  private readonly seen = new Set<string>();

  constructor(private readonly view: NetworkView) {}

  private record(kind: Read[0], id: NodeId | SegmentId | string): void {
    const key = `${kind}:${id}`;
    if (this.seen.has(key)) return;
    this.seen.add(key);
    const v = readNow(this.view, kind, id);
    this.reads.push([kind, id, kind === 'ground' ? v : structuredClone(v)] as Read);
  }

  getNode(id: NodeId) {
    this.record('node', id);
    return this.view.getNode(id);
  }
  getSegment(id: SegmentId) {
    this.record('segment', id);
    return this.view.getSegment(id);
  }
  getCrossSection(id: string) {
    this.record('crossSection', id);
    return this.view.getCrossSection(id);
  }
  getCurve(id: SegmentId) {
    this.record('curve', id);
    return this.view.getCurve(id);
  }
  get ground() {
    this.record('ground', 0);
    return this.view.ground;
  }
  get rules() {
    this.record('rules', 0);
    return this.view.rules;
  }
}

interface Entry {
  readonly reads: readonly Read[];
  /** 掉头默认开关（全局设置，不经过视图读取；只有测试会改）。 */
  readonly uturnDefault: boolean;
  readonly layout: JunctionLayout | null;
}

/** 每个节点只留最近一次的布局，最多 MEMO_SIZE 个节点（画线时每次规划受影响的节点只有十几个）。 */
const memo = new Map<NodeId, Entry>();
const MEMO_SIZE = 256;

/** 节点 nid 在 view 上的路口布局，与 computeJunctionLayout(view, nid) 相同；规划时用。 */
export function plannedLayout(view: NetworkView, nid: NodeId): JunctionLayout | null {
  const last = memo.get(nid);
  if (last && last.uturnDefault === uturnSetting.defaultEnabled && last.reads.every((r) => sameRead(view, r))) return last.layout;
  const rec = new RecordingView(view);
  const layout = computeJunctionLayout(rec, nid);
  memo.delete(nid);
  memo.set(nid, { reads: rec.reads, uturnDefault: uturnSetting.defaultEnabled, layout });
  if (memo.size > MEMO_SIZE) memo.delete(memo.keys().next().value!);
  return layout;
}
