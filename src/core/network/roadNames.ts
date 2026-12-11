import type { Changeset } from '../commands/Changeset';
import { cloneSegment, emptyChangeset } from '../commands/Changeset';
import { type CubicBezier, bezierTangent } from '../math/bezier';
import { dot, neg } from '../math/vec';
import type { NodeId, RoadClass, RoadSegment, SegmentId } from './types';
import type { PlanBase } from './planBase';
import type { NetworkView } from './view';

// 道路名：存在路段上（RoadSegment.name），一条路的各段同名。规则见 docs/design/roads.md"道路命名"。

/** 名字上限（字符数）：面板标题区放得下。 */
export const ROAD_NAME_MAX_LENGTH = 12;

/** 内置名字词干，按顺序取，用完后在词干后加序号再来一轮。 */
const STEMS: readonly string[] = [
  '人民', '建设', '东风', '中山', '解放', '和平', '胜利', '新华', '光明', '长江',
  '黄河', '友谊', '文化', '团结', '延安', '红旗', '朝阳', '迎宾', '振兴', '育才',
  '前进', '幸福', '民主', '复兴', '平安', '学府', '滨河', '花园', '金山', '青年',
  '西湖', '兴业', '凯旋', '康宁', '新民', '龙华', '春晖', '永安', '嘉禾', '昌盛',
];

const SUFFIX_PATTERN = /(快速路|大道|高速|路|街|巷)$/;

/** 按道路等级给词干加后缀；主干路和支路在两种后缀之间按词干序号交替，同样的路网总是得到同样的名字。 */
function withSuffix(stem: string, roadClass: RoadClass, index: number): string {
  switch (roadClass) {
    case 'highway':
      return `${stem}高速`;
    case 'expressway':
      return `${stem}快速路`;
    case 'arterial':
      return index % 2 === 0 ? `${stem}大道` : `${stem}路`;
    case 'collector':
      return `${stem}路`;
    default:
      return index % 2 === 0 ? `${stem}街` : `${stem}巷`;
  }
}

/** 取一个路网里没人用的名字：词干不与已有路名的词干重复，词干用完后加序号。 */
export function pickRoadName(base: PlanBase, roadClass: RoadClass): string {
  const used = new Set<string>();
  for (let id = 1; id < base.peekNextSegmentId(); id++) {
    const name = base.getSegment(id)?.name;
    if (name) used.add(name.replace(SUFFIX_PATTERN, ''));
  }
  for (let round = 1; ; round++) {
    for (let i = 0; i < STEMS.length; i++) {
      const stem = round === 1 ? STEMS[i]! : `${STEMS[i]!}${round}`;
      if (!used.has(stem)) return withSuffix(stem, roadClass, i);
    }
  }
}

/** 转角在这个范围内（约 30°）视为接着原路继续。 */
const CONTINUE_MAX_TURN_COS = Math.cos((30 * Math.PI) / 180);

/**
 * 新路接在已有道路的尽头（端点节点只连着那一条路）、道路等级相同、转角小于约 30° 时沿用的路名。
 * bezier 是新路的曲线，startNode / endNode 是新路两端吸附到的节点（没吸附到节点的一端传 null）；
 * 两端都符合条件时取起点那一端的名字。
 */
export function continuedRoadName(
  view: NetworkView,
  bezier: CubicBezier,
  roadClass: RoadClass,
  startNode: NodeId | null,
  endNode: NodeId | null,
): string | undefined {
  for (const [nodeId, outward] of [
    [startNode, bezierTangent(bezier, 0)],
    [endNode, neg(bezierTangent(bezier, 1))],
  ] as const) {
    if (nodeId === null) continue;
    const node = view.getNode(nodeId);
    if (!node || node.segments.length !== 1) continue;
    const old = view.getSegment(node.segments[0]!)!;
    if (old.name === undefined) continue;
    if (view.getCrossSection(old.crossSectionId)?.roadClass !== roadClass) continue;
    const curve = view.getCurve(old.id);
    if (!curve) continue;
    // 已有路段在节点处继续往前走的方向：新路从这里往外画，同向就是接着原路走
    const tangent = bezierTangent(curve.bezier, old.start === nodeId ? 0 : 1);
    const onward = old.start === nodeId ? neg(tangent) : tangent;
    if (dot(outward, onward) < CONTINUE_MAX_TURN_COS) continue;
    return old.name;
  }
  return undefined;
}

/** 同一条路：从 segmentId 出发，经共用的节点连到的、与它同名的路段（含自己）。没有名字的路段只有它自己。 */
export function sameRoadSegments(view: NetworkView, segmentId: SegmentId): SegmentId[] {
  const first = view.getSegment(segmentId);
  if (!first) return [];
  const name = first.name;
  if (!name) return [segmentId];
  const seen = new Set<SegmentId>([segmentId]);
  const queue = [segmentId];
  while (queue.length > 0) {
    const seg = view.getSegment(queue.pop()!)!;
    for (const nodeId of [seg.start, seg.end]) {
      for (const other of view.getNode(nodeId)?.segments ?? []) {
        if (seen.has(other) || view.getSegment(other)?.name !== name) continue;
        seen.add(other);
        queue.push(other);
      }
    }
  }
  return [...seen].sort((a, b) => a - b);
}

export type RenameResult = { readonly ok: true; readonly changeset: Changeset } | { readonly ok: false; readonly errors: string[] };

/** 改名：整条路（sameRoadSegments）一起改。新名字去掉首尾空白，不能为空、不能超过 ROAD_NAME_MAX_LENGTH；与原名相同时返回空变更集。 */
export function planRenameRoad(view: NetworkView, segmentId: SegmentId, rawName: string): RenameResult {
  const name = rawName.trim();
  if (!view.getSegment(segmentId)) return { ok: false, errors: ['路段不存在'] };
  if (name === '') return { ok: false, errors: ['路名不能为空'] };
  if (name.length > ROAD_NAME_MAX_LENGTH) return { ok: false, errors: [`路名不能超过 ${ROAD_NAME_MAX_LENGTH} 个字`] };
  const modified: { before: RoadSegment; after: RoadSegment }[] = [];
  for (const id of sameRoadSegments(view, segmentId)) {
    const before = cloneSegment(view.getSegment(id) as RoadSegment);
    if (before.name === name) continue;
    const after = cloneSegment(before);
    after.name = name;
    modified.push({ before, after });
  }
  const changeset = emptyChangeset();
  return { ok: true, changeset: { ...changeset, segments: { ...changeset.segments, modified } } };
}
