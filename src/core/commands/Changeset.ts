import { cloneControl, sameControl } from '../network/signals';
import type { ApproachWidening, AuxLane, CrosswalkEdit, LaneLink, NetworkSettings, RoadNode, RoadSegment, SegmentId, UturnOpening } from '../network/types';
import type { ReadonlyRoadSegment } from '../network/view';
import type { ParcelMarker, SplitLine } from '../parcels/types';
// 变更集：对权威数据的一次修改的完整记录（architecture.md 第 6 节）。
// 记录完整对象快照，所以撤销 / 重做不需要任何额外信息，也不依赖当时的路网状态。

export interface Modification<T> {
  readonly before: T;
  readonly after: T;
}

export interface EntityChanges<T> {
  readonly added: readonly T[];
  readonly removed: readonly T[];
  readonly modified: readonly Modification<T>[];
}

/**
 * 一条路段被切成几段：whole 切成 pieces。pieces 按 whole 的 start → end 排列，方向、横断面都与 whole 相同。
 * 路段 id 变了，靠这条记录才能把 whole 上的车辆和经过 whole 的路线搬到 pieces 上（docs/modules/road-planning.md"切分和合并的记录"）。
 * piece 可以是临时路段（见 Changeset.tempSegments）。
 */
export interface SegmentSplit {
  readonly whole: SegmentId;
  readonly pieces: readonly SegmentId[];
  /** 切分点在 whole 上的位置：从 whole 起点量的弧长占 whole 长度的比例，升序，个数 = pieces.length − 1。 */
  readonly at: readonly number[];
}

export interface Changeset {
  readonly nodes: EntityChanges<RoadNode>;
  readonly segments: EntityChanges<RoadSegment>;
  /** 切分的路段（whole 在 segments.removed 里，pieces 在 segments.added 里）；没有时可以不写。 */
  readonly splits?: readonly SegmentSplit[];
  /** 合并的路段：pieces 合回 whole（pieces 在 segments.removed 里，whole 在 segments.added 里）。反向应用切分时出现。 */
  readonly merges?: readonly SegmentSplit[];
  /**
   * 只在切分、合并记录里出现、从未加入路网的路段 id，表示一段路面在这次修改中的去向。
   * 例如修路穿过接缝附近：A 切成 [P, T]，T 再与 B 合成 Q；断头外去掉的一截也是临时路段。
   * 记录按"先切分、后合并"的顺序就能把旧路段对应到新路段，撤销时同样成立。临时 id 同样不再分配给别的路段。
   */
  readonly tempSegments?: readonly SegmentId[];
  /** 全局交通设定（批量规则、绿波记录）的前后快照；应用时整体替换。没有时不写。 */
  readonly settings?: Modification<NetworkSettings>;
  /** 切分线的增删改；没有时不写。 */
  readonly splitLines?: EntityChanges<SplitLine>;
  /** 地块标记点的增删改；没有时不写。 */
  readonly parcelMarkers?: EntityChanges<ParcelMarker>;
}

export type ApplyDirection = 'forward' | 'backward';

export function emptyChangeset(): Changeset {
  return {
    nodes: { added: [], removed: [], modified: [] },
    segments: { added: [], removed: [], modified: [] },
  };
}

export function isEmptyChangeset(cs: Changeset): boolean {
  return (
    cs.nodes.added.length === 0 &&
    cs.nodes.removed.length === 0 &&
    cs.nodes.modified.length === 0 &&
    cs.segments.added.length === 0 &&
    cs.segments.removed.length === 0 &&
    cs.segments.modified.length === 0 &&
    cs.settings === undefined &&
    isEmptyEntity(cs.splitLines) &&
    isEmptyEntity(cs.parcelMarkers)
  );
}

/** 只改了切分线、标记点：路网和交通设定都没变。 */
export function isParcelOnlyChangeset(cs: Changeset): boolean {
  return isEmptyChangeset({ ...cs, splitLines: undefined, parcelMarkers: undefined });
}

function isEmptyEntity<T>(c: EntityChanges<T> | undefined): boolean {
  return !c || (c.added.length === 0 && c.removed.length === 0 && c.modified.length === 0);
}

/**
 * 反向变更集：新增 ↔ 删除，修改前 ↔ 修改后，切分 ↔ 合并。切分、合并记录按先后有意义（合出的临时路段再合进下一段），
 * 反向时倒序：模拟按"先切分、后合并"依次合成（composeSplits），倒序后先拆最后一次合并。
 */
export function invertChangeset(cs: Changeset): Changeset {
  return {
    nodes: invertEntity(cs.nodes),
    segments: invertEntity(cs.segments),
    splits: [...(cs.merges ?? [])].reverse(),
    merges: [...(cs.splits ?? [])].reverse(),
    tempSegments: cs.tempSegments ?? [],
    ...(cs.settings ? { settings: { before: cs.settings.after, after: cs.settings.before } } : {}),
    ...(cs.splitLines ? { splitLines: invertEntity(cs.splitLines) } : {}),
    ...(cs.parcelMarkers ? { parcelMarkers: invertEntity(cs.parcelMarkers) } : {}),
  };
}

/**
 * 两个依次应用的变更集合成一个：second 是在应用 first 之后的状态上规划的。
 * 先新增后删除的路段变成临时路段；切分、合并记录的合成见 combineRecords。
 */
export function combineChangesets(first: Changeset, second: Changeset): Changeset {
  const nodes = combineEntity(first.nodes, second.nodes);
  const segments = combineEntity(first.segments, second.segments);
  const rec = combineRecords(first, second);
  return {
    nodes: { added: nodes.added, removed: nodes.removed, modified: nodes.modified },
    segments: { added: segments.added, removed: segments.removed, modified: segments.modified },
    splits: rec.splits,
    merges: rec.merges,
    tempSegments: [...new Set([...rec.temps, ...(second.tempSegments ?? []), ...segments.vanished])].sort((a, b) => a - b),
    ...(first.settings || second.settings
      ? { settings: { before: (first.settings ?? second.settings!).before, after: (second.settings ?? first.settings!).after } }
      : {}),
    ...combineOptional('splitLines', first.splitLines, second.splitLines),
    ...combineOptional('parcelMarkers', first.parcelMarkers, second.parcelMarkers),
  };
}

const NO_CHANGES = { added: [], removed: [], modified: [] };

/** 在 cs 之后应用的切分线、标记点修改并进 cs（extra 只含这两项）。 */
export function withParcelChanges(cs: Changeset, extra: Pick<Changeset, 'splitLines' | 'parcelMarkers'>): Changeset {
  return {
    ...cs,
    ...combineOptional('splitLines', cs.splitLines, extra.splitLines),
    ...combineOptional('parcelMarkers', cs.parcelMarkers, extra.parcelMarkers),
  };
}

function combineOptional<K extends 'splitLines' | 'parcelMarkers', T extends { readonly id: number }>(
  key: K,
  a: EntityChanges<T> | undefined,
  b: EntityChanges<T> | undefined,
): Partial<Record<K, EntityChanges<T>>> {
  if (!a && !b) return {};
  const { added, removed, modified } = combineEntity<T>(a ?? NO_CHANGES, b ?? NO_CHANGES);
  return { [key]: { added, removed, modified } } as Partial<Record<K, EntityChanges<T>>>;
}

type MutableSplit = { whole: SegmentId; pieces: SegmentId[]; at: number[] };

const copyRecord = (x: SegmentSplit): MutableSplit => ({ whole: x.whole, pieces: [...x.pieces], at: [...x.at] });

/** 两组切分点（whole 上的比例）视为同一点的容差。 */
const CUT_EPS = 1e-9;

/**
 * 合成切分、合并记录。应用时所有切分在前、合并在后（模拟侧按这个顺序换算车辆所在路段），所以 second 切分 first 新增的路段时不能简单拼接：
 * - 切的是 first 切出的一段：并进 first 的那条切分记录（A 切成 [P, T]、T 再切成 [T1, T2] 记成 A 切成 [P, T1, T2]）；
 * - 切的是 first 合并出的路段 W（合并前各段 [P1, P2]）：改写成先在切点处切开 P1、P2，再把落在同一新段里的部分合并，中间部分用新的临时 id；
 * - 切的是 first 新修的路段：不记，合成后它从未在路网里出现过。
 * 切分点按弧长比例换算：切出的一段是原曲线的一截，弧长可加。
 * 新的临时 id 取两个变更集里最大的 id 之后；之后再合成时与后一步分配的 id 重复就换号（renameTemps）。
 */
function combineRecords(first: Changeset, second: Changeset): { splits: SegmentSplit[]; merges: SegmentSplit[]; temps: SegmentId[] } {
  const firstTemps = renameTemps(first, second);
  const splits = firstTemps.splits;
  const merges = firstTemps.merges;
  const temps = new Set(firstTemps.temps);
  const firstAdded = new Set(first.segments.added.map((s) => s.id));
  let nextTemp = 1 + Math.max(0, ...usedIds(first), ...usedIds(second), ...temps);
  const newTemp = () => {
    const id = nextTemp++;
    temps.add(id);
    return id;
  };
  /** 把 seg 在比例 at 处切成 pieces：seg 是 first 切出的一段时并进那条记录，是 first 新修的路段时不记。 */
  const cut = (seg: SegmentId, pieces: SegmentId[], at: number[]) => {
    const owner = splits.find((r) => r.pieces.includes(seg));
    if (owner) {
      const k = owner.pieces.indexOf(seg);
      const lo = k === 0 ? 0 : owner.at[k - 1]!;
      const hi = k === owner.pieces.length - 1 ? 1 : owner.at[k]!;
      owner.pieces.splice(k, 1, ...pieces);
      owner.at.splice(k, 0, ...at.map((f) => lo + f * (hi - lo)));
    } else if (!firstAdded.has(seg)) {
      splits.push({ whole: seg, pieces, at });
    }
  };
  for (const x of second.splits ?? []) {
    const mi = merges.findIndex((m) => m.whole === x.whole);
    if (mi < 0) {
      cut(x.whole, [...x.pieces], [...x.at]);
      continue;
    }
    // 合并成 W 再切开 W：按两组切点把 W 分成小段，每段属于一个合并前的段 P 和一个切出的段 Q
    const m = merges.splice(mi, 1)[0]!;
    const pBounds = [0, ...m.at, 1];
    const qBounds = [0, ...x.at, 1];
    const points = [...pBounds];
    for (const c of x.at) if (!points.some((p) => Math.abs(p - c) < CUT_EPS)) points.push(c);
    points.sort((a, b) => a - b);
    const which = (bounds: number[], mid: number) => bounds.findIndex((b, i) => i < bounds.length - 1 && mid > b && mid < bounds[i + 1]!);
    const parts = points.slice(0, -1).map((lo, i) => {
      const hi = points[i + 1]!;
      return { lo, hi, p: which(pBounds, (lo + hi) / 2), q: which(qBounds, (lo + hi) / 2) };
    });
    const partsOfQ = x.pieces.map((_, j) => parts.filter((t) => t.q === j));
    const ids = parts.map(() => 0);
    m.pieces.forEach((pid, i) => {
      const own = parts.map((t, k) => ({ t, k })).filter(({ t }) => t.p === i);
      if (own.length === 1) {
        ids[own[0]!.k] = pid;
        return;
      }
      // 小段恰好是整个 Q 时直接用 Q 的 id，否则是临时路段
      for (const { t, k } of own) ids[k] = partsOfQ[t.q]!.length === 1 ? x.pieces[t.q]! : newTemp();
      const span = pBounds[i + 1]! - pBounds[i]!;
      cut(pid, own.map(({ k }) => ids[k]!), own.slice(1).map(({ t }) => (t.lo - pBounds[i]!) / span));
    });
    x.pieces.forEach((qid, j) => {
      const own = parts.map((t, k) => ({ t, k })).filter(({ t }) => t.q === j);
      const from = own.map(({ k }) => ids[k]!);
      if (from.length === 1 && from[0] === qid) return;
      const span = qBounds[j + 1]! - qBounds[j]!;
      if (from.length === 1) cut(from[0]!, [qid], []);
      else merges.push({ whole: qid, pieces: from, at: own.slice(1).map(({ t }) => (t.lo - qBounds[j]!) / span) });
    });
  }
  merges.push(...(second.merges ?? []).map(copyRecord));
  return { splits, merges, temps: [...temps] };
}

/** first 的临时 id 与 second 用到的 id 重复时换成新号（只可能是 combineRecords 新分配的临时 id：它们不在规划所依据的路网里）。 */
function renameTemps(first: Changeset, second: Changeset): { splits: MutableSplit[]; merges: MutableSplit[]; temps: SegmentId[] } {
  const taken = new Set(usedIds(second));
  let next = 1 + Math.max(0, ...usedIds(first), ...taken);
  const map = new Map<SegmentId, SegmentId>();
  for (const t of first.tempSegments ?? []) if (taken.has(t)) map.set(t, next++);
  const re = (id: SegmentId) => map.get(id) ?? id;
  const fix = (x: SegmentSplit): MutableSplit => ({ whole: re(x.whole), pieces: x.pieces.map(re), at: [...x.at] });
  return {
    splits: (first.splits ?? []).map(fix),
    merges: (first.merges ?? []).map(fix),
    temps: (first.tempSegments ?? []).map(re),
  };
}

function usedIds(cs: Changeset): SegmentId[] {
  const out: SegmentId[] = [];
  for (const s of cs.segments.added) out.push(s.id);
  for (const s of cs.segments.removed) out.push(s.id);
  for (const m of cs.segments.modified) out.push(m.before.id);
  out.push(...(cs.tempSegments ?? []));
  for (const x of [...(cs.splits ?? []), ...(cs.merges ?? [])]) out.push(x.whole, ...x.pieces);
  return out;
}

function combineEntity<T extends { readonly id: number }>(
  a: EntityChanges<T>,
  b: EntityChanges<T>,
): EntityChanges<T> & { vanished: number[] } {
  const state = new Map<number, { before: T | null; after: T | null }>();
  for (const c of [a, b]) {
    for (const x of c.removed) {
      const e = state.get(x.id) ?? { before: x, after: x };
      e.after = null;
      state.set(x.id, e);
    }
    for (const x of c.added) {
      const e = state.get(x.id) ?? { before: null, after: null };
      e.after = x;
      state.set(x.id, e);
    }
    for (const m of c.modified) {
      const e = state.get(m.before.id) ?? { before: m.before, after: null };
      e.after = m.after;
      state.set(m.before.id, e);
    }
  }
  const added: T[] = [];
  const removed: T[] = [];
  const modified: Modification<T>[] = [];
  const vanished: number[] = [];
  for (const id of [...state.keys()].sort((x, y) => x - y)) {
    const { before, after } = state.get(id)!;
    if (before && after) modified.push({ before, after });
    else if (before) removed.push(before);
    else if (after) added.push(after);
    else vanished.push(id);
  }
  return { added, removed, modified, vanished };
}

function invertEntity<T>(c: EntityChanges<T>): EntityChanges<T> {
  return {
    added: c.removed,
    removed: c.added,
    modified: c.modified.map((m) => ({ before: m.after, after: m.before })),
  };
}

// 可选字段没有值时不写这个键，contentJSON 和快照比较才不会把"没有值"和"值为 undefined"当成两种状态

export function cloneNode(n: RoadNode): RoadNode {
  const out: RoadNode = {
    id: n.id,
    position: { x: n.position.x, y: n.position.y },
    elevation: n.elevation,
    segments: [...n.segments],
  };
  if (n.laneLinks) out.laneLinks = cloneLaneLinks(n.laneLinks);
  if (n.control) out.control = cloneControl(n.control);
  if (n.uturnOpening) out.uturnOpening = { from: [...n.uturnOpening.from] };
  if (n.sideOpening) out.sideOpening = { from: n.sideOpening.from, to: n.sideOpening.to };
  if (n.pedestrianLevel) out.pedestrianLevel = n.pedestrianLevel;
  if (n.midCrossing) out.midCrossing = { control: n.midCrossing.control };
  if (n.splitPoint) out.splitPoint = true;
  if (n.uturnMode) out.uturnMode = n.uturnMode;
  if (n.uturnZoneLength !== undefined) out.uturnZoneLength = n.uturnZoneLength;
  if (n.crosswalkEdits) out.crosswalkEdits = n.crosswalkEdits.map((e) => ({ ...e }));
  if (n.joinMode) out.joinMode = n.joinMode;
  if (n.approachDegrades) out.approachDegrades = n.approachDegrades.map((d) => ({ ...d }));
  return out;
}

export function cloneLaneLinks(links: readonly LaneLink[]): LaneLink[] {
  return links.map((l) => ({
    from: { segment: l.from.segment, laneIndex: l.from.laneIndex },
    to: { segment: l.to.segment, laneIndex: l.to.laneIndex },
  }));
}

export function cloneSegment(s: RoadSegment): RoadSegment {
  const out: RoadSegment = {
    id: s.id,
    start: s.start,
    end: s.end,
    c1: { x: s.c1.x, y: s.c1.y },
    c2: { x: s.c2.x, y: s.c2.y },
    crossSectionId: s.crossSectionId,
  };
  if (s.name !== undefined) out.name = s.name;
  if (s.profile !== undefined) out.profile = s.profile;
  if (s.speedLimitKmh !== undefined) out.speedLimitKmh = s.speedLimitKmh;
  if (s.partSpeedsKmh !== undefined) out.partSpeedsKmh = [...s.partSpeedsKmh];
  if (s.approachSolidLength !== undefined) out.approachSolidLength = s.approachSolidLength;
  if (s.noLaneChange !== undefined) out.noLaneChange = s.noLaneChange;
  if (s.otherSpeedLimitKmh !== undefined) out.otherSpeedLimitKmh = s.otherSpeedLimitKmh;
  if (s.bannedVehicleTypes !== undefined) out.bannedVehicleTypes = s.bannedVehicleTypes;
  if (s.partBannedVehicleTypes !== undefined) out.partBannedVehicleTypes = [...s.partBannedVehicleTypes];
  if (s.partNoLaneChange !== undefined) out.partNoLaneChange = [...s.partNoLaneChange];
  if (s.auxLanes !== undefined) out.auxLanes = s.auxLanes.map(cloneAuxLane);
  if (s.startShift !== undefined) out.startShift = s.startShift;
  if (s.endShift !== undefined) out.endShift = s.endShift;
  if (s.startApproach !== undefined) out.startApproach = { ...s.startApproach };
  if (s.endApproach !== undefined) out.endApproach = { ...s.endApproach };
  if (s.ring !== undefined) out.ring = { id: s.ring.id, center: { x: s.ring.center.x, y: s.ring.center.y }, islandRadius: s.ring.islandRadius };
  return out;
}

export function cloneAuxLane(a: AuxLane): AuxLane {
  const out: { width: number; startTaper?: number; endTaper?: number; left?: true; part?: number } = { width: a.width };
  if (a.startTaper !== undefined) out.startTaper = a.startTaper;
  if (a.endTaper !== undefined) out.endTaper = a.endTaper;
  if (a.left) out.left = true;
  if (a.part !== undefined) out.part = a.part;
  return out;
}

/** 两边都没有值算相同；没有值与空数组不同（存档里是两种写法）；有值时按顺序逐条比较。 */
function sameList<T>(a: readonly T[] | undefined, b: readonly T[] | undefined, eq: (x: T, y: T) => boolean): boolean {
  if (!a || !b) return a === b;
  return a.length === b.length && a.every((v, i) => eq(v, b[i]!));
}

export function sameAuxLanes(a: readonly AuxLane[] | undefined, b: readonly AuxLane[] | undefined): boolean {
  return sameList(a, b, (x, y) => x.width === y.width && x.startTaper === y.startTaper && x.endTaper === y.endTaper && x.left === y.left && x.part === y.part);
}

export function sameNode(a: RoadNode, b: RoadNode): boolean {
  if (a.id !== b.id || a.position.x !== b.position.x || a.position.y !== b.position.y) return false;
  if (a.elevation !== b.elevation || a.segments.length !== b.segments.length) return false;
  for (let i = 0; i < a.segments.length; i++) if (a.segments[i] !== b.segments[i]) return false;
  return (
    sameLaneLinks(a.laneLinks, b.laneLinks) &&
    sameControl(a.control, b.control) &&
    sameUturnOpening(a.uturnOpening, b.uturnOpening) &&
    a.sideOpening?.from === b.sideOpening?.from &&
    a.sideOpening?.to === b.sideOpening?.to &&
    a.pedestrianLevel === b.pedestrianLevel &&
    a.midCrossing?.control === b.midCrossing?.control &&
    a.splitPoint === b.splitPoint &&
    a.uturnMode === b.uturnMode &&
    a.uturnZoneLength === b.uturnZoneLength &&
    a.joinMode === b.joinMode &&
    sameList(a.approachDegrades, b.approachDegrades, (x, y) => x.segment === y.segment && x.text === y.text) &&
    sameCrosswalkEdits(a.crosswalkEdits, b.crosswalkEdits)
  );
}

function sameCrosswalkEdits(a: readonly CrosswalkEdit[] | undefined, b: readonly CrosswalkEdit[] | undefined): boolean {
  return sameList(a, b, (x, y) => x.segment === y.segment && x.removed === y.removed && x.shift === y.shift);
}

export function sameUturnOpening(a: UturnOpening | undefined, b: UturnOpening | undefined): boolean {
  if (!a || !b) return a === b;
  return samePartList(a.from, b.from);
}

/** 按顺序逐条比较；两边都没有值也算相同。 */
export function sameLaneLinks(a: readonly LaneLink[] | undefined, b: readonly LaneLink[] | undefined): boolean {
  return sameList(a, b, (x, y) => x.from.segment === y.from.segment && x.from.laneIndex === y.from.laneIndex && x.to.segment === y.to.segment && x.to.laneIndex === y.to.laneIndex);
}

/** 路段的交通属性字段（剖面、限速、分幅限速、进口道实线、禁变道、分车型限速、限行，含分幅限行和分幅禁变道）相同。 */
export function sameTrafficFields(a: RoadSegment | ReadonlyRoadSegment, b: RoadSegment | ReadonlyRoadSegment): boolean {
  return (
    a.profile === b.profile &&
    a.speedLimitKmh === b.speedLimitKmh &&
    samePartList(a.partSpeedsKmh, b.partSpeedsKmh) &&
    a.approachSolidLength === b.approachSolidLength &&
    a.noLaneChange === b.noLaneChange &&
    a.otherSpeedLimitKmh === b.otherSpeedLimitKmh &&
    a.bannedVehicleTypes === b.bannedVehicleTypes &&
    samePartList(a.partBannedVehicleTypes, b.partBannedVehicleTypes) &&
    samePartList(a.partNoLaneChange, b.partNoLaneChange)
  );
}

export function sameSegment(a: RoadSegment, b: RoadSegment): boolean {
  return (
    a.id === b.id &&
    a.start === b.start &&
    a.end === b.end &&
    a.c1.x === b.c1.x &&
    a.c1.y === b.c1.y &&
    a.c2.x === b.c2.x &&
    a.c2.y === b.c2.y &&
    a.crossSectionId === b.crossSectionId &&
    a.name === b.name &&
    sameTrafficFields(a, b) &&
    a.startShift === b.startShift &&
    a.endShift === b.endShift &&
    sameAuxLanes(a.auxLanes, b.auxLanes) &&
    sameApproach(a.startApproach, b.startApproach) &&
    sameApproach(a.endApproach, b.endApproach) &&
    sameRing(a.ring, b.ring)
  );
}

function sameRing(a: RoadSegment['ring'], b: RoadSegment['ring']): boolean {
  if (!a || !b) return a === b;
  return a.id === b.id && a.center.x === b.center.x && a.center.y === b.center.y && a.islandRadius === b.islandRadius;
}

/** 分幅限速相同（都没有值或逐幅相等）。 */
export function samePartList<T>(a: readonly T[] | undefined, b: readonly T[] | undefined): boolean {
  return sameList(a, b, (x, y) => x === y);
}

export function sameApproach(a: ApproachWidening | undefined, b: ApproachWidening | undefined): boolean {
  if (!a || !b) return a === b;
  return (
    a.turn === b.turn &&
    a.length === b.length &&
    a.taper === b.taper &&
    a.method === b.method &&
    (a.lanes ?? 1) === (b.lanes ?? 1) &&
    (a.exitLanes ?? 0) === (b.exitLanes ?? 0) &&
    a.newLaneWidth === b.newLaneWidth &&
    a.exitLaneWidth === b.exitLaneWidth
  );
}
