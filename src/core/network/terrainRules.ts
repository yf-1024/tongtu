import { EMBANKMENT_MAX, terrainSurface } from '../geometry/terrainProfile';
import { nodeType } from '../geometry/nodeType';
import { GRADE_MAX } from './rules';
import { totalWidth } from './crossSections';
import { terrainCutFill, terrainMaxGrade, terrainOf } from './terrainSegment';
import type { NodeId } from './types';
import type { NetworkView, ReadonlyRoadSegment } from './view';

// 贴地路段的修路规则（docs/design/terrain.md"在地形上修路"）：坡度和路基高度超限拒绝，进口道纵坡提示或警告。

/** 进口道纵坡：路口一侧这么长一段（米）的平均坡度。 */
const APPROACH_LENGTH = 30;
/** 进口道纵坡超过此值（小数）提示"一般值已超，属困难情况"（CJJ 152-2010 第 4.3.4 条：宜不大于 2.5%，困难时不大于 3%）。 */
export const APPROACH_GRADE_GENERAL = 0.025;
/** 进口道纵坡超过此值（小数）警告。 */
export const APPROACH_GRADE_HARD = 0.03;

/** 贴地问题的拒绝项和警告项：坡度超过上限拒绝，路基太高只警告。 */
export interface TerrainProblems {
  readonly errors: string[];
  readonly warnings: string[];
}

/** 贴地规则被拒的错误：规划层据此改为直线重试（两道防线，文案给仍看到错误时的人看）。 */
export function isTerrainRuleError(text: string): boolean {
  return text.startsWith('地形坡度超过');
}

/** 贴地路段的问题：平顺后坡度超过物理上限拒绝，路面与原始地形高差超过路基高度上限只警告。不是贴地路段时都为空。 */
export function terrainSegmentProblems(view: NetworkView, seg: ReadonlyRoadSegment): TerrainProblems {
  const g = terrainMaxGrade(view, seg);
  if (g === null) return { errors: [], warnings: [] };
  if (Math.abs(g) > GRADE_MAX) return { errors: [`地形坡度超过 ${GRADE_MAX * 100}%`], warnings: [] };
  const cs = view.getCrossSection(seg.crossSectionId);
  const cut = terrainCutFill(view, seg, cs ? totalWidth(cs) / 2 : 0);
  if (cut > EMBANKMENT_MAX) return { errors: [], warnings: ['路基高度超过上限'] };
  return { errors: [], warnings: [] };
}

/** 路口节点上相连的贴地路段，靠路口一侧的进口道纵坡提示、警告；不是平面路口时为空。 */
export function approachGradeWarnings(view: NetworkView, nid: NodeId): string[] {
  const node = view.getNode(nid);
  if (!node || nodeType(view, nid)?.kind !== 'junction') return [];
  const out: string[] = [];
  for (const sid of node.segments) {
    const seg = view.getSegment(sid)!;
    const t = terrainOf(view, seg);
    if (!t) continue;
    const L = view.getCurve(sid)!.length;
    const len = Math.min(APPROACH_LENGTH, L);
    const z0 = node.elevation;
    const z1 = view.getNode(seg.start === nid ? seg.end : seg.start)!.elevation;
    const from = seg.start === nid ? 0 : L;
    const to = seg.start === nid ? len : L - len;
    const z = (s: number) => terrainSurface(s, 0, L, seg.start === nid ? z0 : z1, seg.start === nid ? z1 : z0, t.at);
    const grade = Math.abs(z(to) - z(from)) / len;
    if (grade > APPROACH_GRADE_HARD) out.push(`路口进口道纵坡超过 ${APPROACH_GRADE_HARD * 100}%`);
    else if (grade > APPROACH_GRADE_GENERAL) out.push('路口进口道纵坡偏大');
  }
  return out;
}
