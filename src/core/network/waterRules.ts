import type { Changeset } from '../commands/Changeset';
import { DECK_THICKNESS, PIER_MIN_ELEVATION } from '../geometry/constants';
import { nodeType } from '../geometry/nodeType';
import { COVER_MIN_DEPTH, GROUND_BAND } from '../geometry/tunnel';
import type { Ground } from '../ground';
import { frameAt } from '../math/curve';
import { rightNormal } from '../math/vec';
import { CLEARANCE_BIG, CLEARANCE_SMALL, SHORE_MARGIN, TUNNEL_BELOW_BED, clearanceAt, hasWater, isBigWater, shoreGap, waterLevelOf } from '../water';
import { totalWidth } from './crossSections';
import type { NodeId, SegmentId } from './types';
import { type NetworkView, type ReadonlyRoadSegment, segmentElevationAt } from './view';

// 水上修路规则（决策记录"水上修路规则"，取值在 core/water.ts，待按 CJJ 11、GB 50139 核对）：
// 路面在水里按离河床的高度分三种：贴地（压在水里，拒绝）、高架（桥，桥底离水面要够）、隧道（路面低于河床要够）；
// 水面以外，地面路、隧道敞开段、路口离岸线要 ≥ 10 m。都是拒绝，提示写差多少。
// 沿路按 SAMPLE_STEP 取点，横向取中线和两侧路缘；离岸线用 1 m 步长沿横向找水，所以是近似值（路基边坡脚按这 10 m 余量覆盖）。

/** 沿路取点的间距（米）。 */
const SAMPLE_STEP = 4;
/** 路口占地的近似半径（米）：路口离岸线按它加 SHORE_MARGIN 查。 */
const JUNCTION_RADIUS = 12;
/** 路口四周找水的方向数。 */
const JUNCTION_DIRECTIONS = 8;

const fmt = (x: number): string => x.toFixed(1);
/** 差值向上取到 0.1，避免显示"还差 0.0 m"。 */
const short = (x: number): string => (Math.ceil(x * 10 - 1e-9) / 10).toFixed(1);

export const WATER_ADVICE = '改桥或改隧道';

/** 同一类问题只留差得最多的一处，最后每类写一句。 */
class Worst {
  private readonly worst = new Map<string, { amount: number; text: (amount: number) => string }>();
  add(kind: string, amount: number, text: (amount: number) => string): void {
    const old = this.worst.get(kind);
    if (!old || amount > old.amount) this.worst.set(kind, { amount, text });
  }
  messages(): string[] {
    return [...this.worst.values()].map((w) => w.text(w.amount));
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
    if (h > -TUNNEL_BELOW_BED) worst.add('cover', TUNNEL_BELOW_BED + h, (lack) => `水下隧道路面只低于河床 ${fmt(-h)} m，要 ≥ ${TUNNEL_BELOW_BED} m（暗埋段深度加 3 m 覆土），还差 ${short(lack)} m：再往下压`);
  } else if (h <= GROUND_BAND || z <= level) {
    // 贴着河床的路，或路面低于水面（没有桥底可言）：路在水里
    worst.add('inWater', level - bed, (depth) => `路面压在水里（水深 ${fmt(depth)} m），${WATER_ADVICE}：桥底离水面 ≥ ${CLEARANCE_BIG} m（小河 ≥ ${CLEARANCE_SMALL} m），隧道路面低于河床 ≥ ${TUNNEL_BELOW_BED} m`);
  } else {
    const need = clearanceAt(ground, x, y);
    const gap = z - DECK_THICKNESS - level;
    if (gap < need) {
      const name = isBigWater(ground, x, y) ? '大河' : '小河';
      worst.add('clearance', need - gap, (lack) => `桥底${gap >= 0 ? `离水面 ${fmt(gap)} m` : `在水面下 ${fmt(-gap)} m`}，${name}要 ≥ ${need} m，还差 ${short(lack)} m：抬高桥面，或改隧道`);
    }
  }
}

/** 离地高度 h 的路面是不是地面路、浅路堤或隧道敞开段：它们的路基、边坡脚要离水岸。 */
function nearGround(h: number): boolean {
  return h >= -COVER_MIN_DEPTH && h <= PIER_MIN_ELEVATION;
}

/** 路段的水上问题；没有水系的地面直接返回空。 */
export function segmentWaterProblems(view: NetworkView, seg: ReadonlyRoadSegment): string[] {
  const ground = view.ground;
  if (!hasWater(ground)) return [];
  const curve = view.getCurve(seg.id);
  const cs = view.getCrossSection(seg.crossSectionId);
  if (!curve || !cs) return [];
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
      if (gap < SHORE_MARGIN) worst.add('shore', SHORE_MARGIN - gap, (lack) => `地面路的断头离水岸只有 ${fmt(gap)} m，要 ≥ ${SHORE_MARGIN} m，还差 ${short(lack)} m，${WATER_ADVICE}`);
    }
    for (const side of [-1, 1]) {
      const edge = at(side * half);
      const gap = shoreGap(ground, edge.x, edge.y, right.x * side, right.y * side);
      if (gap < SHORE_MARGIN) worst.add('shore', SHORE_MARGIN - gap, (lack) => `地面路离水岸只有 ${fmt(gap)} m，要 ≥ ${SHORE_MARGIN} m，还差 ${short(lack)} m，${WATER_ADVICE}`);
    }
  }
  return worst.messages();
}

/** 节点上的水上问题：平面路口离水岸，水下隧道里的掉头开口和路段人行横道。 */
export function nodeWaterProblems(view: NetworkView, nid: NodeId): string[] {
  const ground = view.ground;
  if (!hasWater(ground)) return [];
  const node = view.getNode(nid);
  if (!node) return [];
  const { x, y } = node.position;
  const h = node.elevation - ground.heightAt(x, y);
  const out: string[] = [];
  const wet = waterLevelOf(ground, x, y) > -Infinity;
  if ((node.uturnOpening || node.midCrossing) && h < -GROUND_BAND && wet) out.push('水下隧道里不能设掉头开口和路段人行横道');
  if (nodeType(view, nid)?.kind === 'junction' && nearGround(h)) {
    const reach = JUNCTION_RADIUS + SHORE_MARGIN;
    let gap = reach;
    for (let i = 0; i < JUNCTION_DIRECTIONS; i++) {
      const a = (2 * Math.PI * i) / JUNCTION_DIRECTIONS;
      gap = Math.min(gap, shoreGap(ground, x, y, Math.cos(a), Math.sin(a), reach));
    }
    if (wet) out.push(`路口压在水里，${WATER_ADVICE}`);
    else if (gap < reach) out.push(`路口离水岸只有约 ${fmt(Math.max(0, gap - JUNCTION_RADIUS))} m，要 ≥ ${SHORE_MARGIN} m（路口占地半径按 ${JUNCTION_RADIUS} m 算），${WATER_ADVICE}`);
  }
  return out;
}

/**
 * 一次规划的水上检查：新路段、被改动的已有路段和被改动的节点；返回拒绝原因。
 * 已有路段、节点规划前就不合格（旧存档、水系改版）的不因相邻编辑被拦。
 */
export function planWaterErrors(base: NetworkView, view: NetworkView, changeset: Changeset, newSegmentIds: readonly SegmentId[]): string[] {
  if (!hasWater(view.ground)) return [];
  const out: string[] = [];
  const isNew = new Set(newSegmentIds);
  const changed = [...changeset.segments.added.map((x) => x.id), ...changeset.segments.modified.map((m) => m.after.id)];
  for (const sid of new Set([...newSegmentIds, ...changed])) {
    const seg = view.getSegment(sid);
    if (!seg) continue;
    const problems = segmentWaterProblems(view, seg);
    if (problems.length === 0) continue;
    if (isNew.has(sid)) out.push(...problems);
    else {
      const before = base.getSegment(sid);
      if (before && segmentWaterProblems(base, before).length > 0) continue;
      out.push(...problems.map((p) => `切开或改动后的已有道路：${p}`));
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
    if (problems.length === 0) continue;
    if (base.getNode(nid) && nodeWaterProblems(base, nid).length > 0) continue;
    out.push(...problems);
  }
  return [...new Set(out)];
}
