import type { Changeset } from '../commands/Changeset';
import { DECK_THICKNESS, PIER_MIN_ELEVATION } from '../geometry/constants';
import { nodeType } from '../geometry/nodeType';
import { COVER_MIN_DEPTH, GROUND_BAND } from '../geometry/tunnel';
import type { Ground } from '../ground';
import { frameAt } from '../math/curve';
import { rightNormal } from '../math/vec';
import { SHORE_MARGIN, TUNNEL_BELOW_BED, clearanceAt, hasWater, shoreGap, waterLevelOf } from '../water';
import { totalWidth } from './crossSections';
import type { NodeId, SegmentId } from './types';
import { type NetworkView, type ReadonlyRoadSegment, segmentElevationAt } from './view';

// 水上修路规则（决策记录"水上修路规则"，取值在 core/water.ts，已按 GB 50139、CJJ 11 核对）：
// 路面在水里按离河床的高度分三种：贴地（压在水里，拒绝）、高架（桥，桥底离水面要够）、隧道（路面低于河床要够）；
// 水面以外，地面路、隧道敞开段、路口离岸线要 ≥ 10 m。都是拒绝，提示写差多少。
// 沿路按 SAMPLE_STEP 取点，横向取中线和两侧路缘；离岸线用 1 m 步长沿横向找水，所以是近似值（路基边坡脚按这 10 m 余量覆盖）。

/** 沿路取点的间距（米）。 */
const SAMPLE_STEP = 4;
/** 路口占地的近似半径（米）：路口离岸线按它加 SHORE_MARGIN 查。 */
const JUNCTION_RADIUS = 12;
/** 路口四周找水的方向数。 */
const JUNCTION_DIRECTIONS = 8;


export const WATER_ADVICE = '改桥或改隧道';

/** 水上问题的拒绝项和警告项：路面在水里、桥底净空、隧道覆土拒绝，离岸线过近只警告。 */
export interface WaterProblems {
  readonly errors: string[];
  readonly warnings: string[];
}

/** 同一类问题只留差得最多的一处，最后每类写一句。 */
class Worst {
  private readonly worst = new Map<string, { amount: number; text: (amount: number) => string; warning: boolean }>();
  add(kind: string, amount: number, text: (amount: number) => string, warning = false): void {
    const old = this.worst.get(kind);
    if (!old || amount > old.amount) this.worst.set(kind, { amount, text, warning });
  }
  errors(): string[] {
    return [...this.worst.values()].filter((w) => !w.warning).map((w) => w.text(w.amount));
  }
  warnings(): string[] {
    return [...this.worst.values()].filter((w) => w.warning).map((w) => w.text(w.amount));
  }
}

/**
 * 路面高程 z 的路面压在 (x, y) 的水上时的问题：贴地压在水里、桥下净空不够、隧道覆土不够。该点没有水时不记。
 */
function checkWet(worst: Worst, ground: Ground, x: number, y: number, z: number): void {
  const level = waterLevelOf(ground, x, y);
  if (level === -Infinity) return;
  const bed = ground.heightAt(x, y);
  const h = z - bed;
  if (h < -GROUND_BAND) {
    if (h > -TUNNEL_BELOW_BED) worst.add('cover', TUNNEL_BELOW_BED + h, () => '隧道覆土不足');
  } else if (h <= GROUND_BAND || z <= level) {
    // 贴着河床的路，或路面低于水面（没有桥底可言）：路在水里
    worst.add('inWater', level - bed, () => '路面位于水面以下');
  } else {
    const need = clearanceAt(ground, x, y);
    const gap = z - DECK_THICKNESS - level;
    if (gap < need) {
      worst.add('clearance', need - gap, () => '桥底净空不足');
    }
  }
}

/** 离地高度 h 的路面是不是地面路、浅路堤或隧道敞开段：它们的路基、边坡脚要离水岸。 */
function nearGround(h: number): boolean {
  return h >= -COVER_MIN_DEPTH && h <= PIER_MIN_ELEVATION;
}

/** 路段的水上问题；没有水系的地面直接返回空。 */
export function segmentWaterProblems(view: NetworkView, seg: ReadonlyRoadSegment): WaterProblems {
  const ground = view.ground;
  if (!hasWater(ground)) return { errors: [], warnings: [] };
  const curve = view.getCurve(seg.id);
  const cs = view.getCrossSection(seg.crossSectionId);
  if (!curve || !cs) return { errors: [], warnings: [] };
  const half = totalWidth(cs) / 2;
  const L = curve.length;
  const n = Math.max(1, Math.ceil(L / SAMPLE_STEP));
  const worst = new Worst();
  for (let k = 0; k <= n; k++) {
    const s = (L * k) / n;
    const f = frameAt(curve, s);
    const z = segmentElevationAt(view, seg, s, L);
    const right = rightNormal(f.tangent);
    const at = (u: number) => ({ x: f.point.x + right.x * u, y: f.point.y + right.y * u });
    let wet = false;
    for (const u of [0, -half, half]) {
      const p = at(u);
      if (waterLevelOf(ground, p.x, p.y) > -Infinity) wet = true;
      checkWet(worst, ground, p.x, p.y, z);
    }
    if (wet || !nearGround(z - ground.heightAt(f.point.x, f.point.y))) continue;
    // 断头端沿路的方向也要离岸线
    const deadEnd = (k === 0 && view.getNode(seg.start)?.segments.length === 1) || (k === n && view.getNode(seg.end)?.segments.length === 1);
    if (deadEnd) {
      const dir = k === 0 ? -1 : 1;
      const gap = shoreGap(ground, f.point.x, f.point.y, f.tangent.x * dir, f.tangent.y * dir);
      if (gap < SHORE_MARGIN) worst.add('shore', SHORE_MARGIN - gap, () => '路尽头距水岸过近', true);
    }
    for (const side of [-1, 1]) {
      const edge = at(side * half);
      const gap = shoreGap(ground, edge.x, edge.y, right.x * side, right.y * side);
      if (gap < SHORE_MARGIN) worst.add('shore', SHORE_MARGIN - gap, () => '道路距水岸过近', true);
    }
  }
  return { errors: worst.errors(), warnings: worst.warnings() };
}

/** 节点上的水上问题：平面路口离水岸，水下隧道里的掉头开口和路段人行横道。 */
export function nodeWaterProblems(view: NetworkView, nid: NodeId): WaterProblems {
  const ground = view.ground;
  if (!hasWater(ground)) return { errors: [], warnings: [] };
  const node = view.getNode(nid);
  if (!node) return { errors: [], warnings: [] };
  const { x, y } = node.position;
  const h = node.elevation - ground.heightAt(x, y);
  const errors: string[] = [];
  const warnings: string[] = [];
  const wet = waterLevelOf(ground, x, y) > -Infinity;
  if ((node.uturnOpening || node.midCrossing) && h < -GROUND_BAND && wet) errors.push('水下隧道不能设掉头开口或人行横道');
  if (nodeType(view, nid)?.kind === 'junction' && nearGround(h)) {
    const reach = JUNCTION_RADIUS + SHORE_MARGIN;
    let gap = reach;
    for (let i = 0; i < JUNCTION_DIRECTIONS; i++) {
      const a = (2 * Math.PI * i) / JUNCTION_DIRECTIONS;
      gap = Math.min(gap, shoreGap(ground, x, y, Math.cos(a), Math.sin(a), reach));
    }
    if (wet) errors.push('路口位于水面以下');
    else if (gap < reach) warnings.push('路口距水岸过近');
  }
  return { errors, warnings };
}

/**
 * 一次规划的水上检查：新路段、被改动的已有路段和被改动的节点；返回拒绝项和警告项。
 * 已有路段、节点规划前就不合格（旧存档、水系改版）的不因相邻编辑被拦。
 */
export function planWaterProblems(base: NetworkView, view: NetworkView, changeset: Changeset, newSegmentIds: readonly SegmentId[]): WaterProblems {
  if (!hasWater(view.ground)) return { errors: [], warnings: [] };
  const errors: string[] = [];
  const warnings: string[] = [];
  const has = (p: WaterProblems): boolean => p.errors.length > 0 || p.warnings.length > 0;
  const isNew = new Set(newSegmentIds);
  const changed = [...changeset.segments.added.map((x) => x.id), ...changeset.segments.modified.map((m) => m.after.id)];
  for (const sid of new Set([...newSegmentIds, ...changed])) {
    const seg = view.getSegment(sid);
    if (!seg) continue;
    const problems = segmentWaterProblems(view, seg);
    if (!has(problems)) continue;
    if (isNew.has(sid)) {
      errors.push(...problems.errors);
      warnings.push(...problems.warnings);
    } else {
      const before = base.getSegment(sid);
      const old = before ? segmentWaterProblems(base, before) : { errors: [], warnings: [] };
      if (old.errors.length === 0) errors.push(...problems.errors.map((p) => `改动的道路：${p}`));
      if (old.warnings.length === 0) warnings.push(...problems.warnings.map((p) => `改动的道路：${p}`));
    }
  }
  const nodes = new Set<NodeId>();
  for (const sid of newSegmentIds) {
    const seg = view.getSegment(sid);
    if (seg) nodes.add(seg.start).add(seg.end);
  }
  for (const n of changeset.nodes.added) nodes.add(n.id);
  for (const m of changeset.nodes.modified) nodes.add(m.after.id);
  for (const nid of [...nodes].sort((a, b) => a - b)) {
    const problems = nodeWaterProblems(view, nid);
    if (!has(problems)) continue;
    const old = base.getNode(nid) ? nodeWaterProblems(base, nid) : { errors: [], warnings: [] };
    if (old.errors.length === 0) errors.push(...problems.errors);
    if (old.warnings.length === 0) warnings.push(...problems.warnings);
  }
  return { errors: [...new Set(errors)], warnings: [...new Set(warnings)] };
}
