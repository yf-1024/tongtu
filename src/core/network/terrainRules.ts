import { EMBANKMENT_MAX, terrainSurface } from '../geometry/terrainProfile';
import { nodeType } from '../geometry/nodeType';
import { GRADE_MAX } from './rules';
import { totalWidth } from './crossSections';
import { terrainCutFill, terrainMaxGrade, terrainOf } from './terrainSegment';
import type { NodeId } from './types';
import type { NetworkView, ReadonlyRoadSegment } from './view';

// 贴地路段的修路规则（docs/design/terrain.md"在地形上修路"）：坡度和路基高度超限拒绝，进口道纵坡提示或警告。

const fmt = (x: number) => x.toFixed(1);

/** 进口道纵坡：路口一侧这么长一段（米）的平均坡度。 */
const APPROACH_LENGTH = 30;
/** 进口道纵坡超过此值（小数）提示"一般值已超，属困难情况"（CJJ 152-2010 第 4.3.4 条：宜不大于 2.5%，困难时不大于 3%）。 */
export const APPROACH_GRADE_GENERAL = 0.025;
/** 进口道纵坡超过此值（小数）警告。 */
export const APPROACH_GRADE_HARD = 0.03;

/** 贴地规则被拒的错误：规划层据此改为直线重试（两道防线，文案给仍看到错误时的人看）。 */
export function isTerrainRuleError(text: string): boolean {
  return text.startsWith('地形太陡') || text.startsWith('路基太高');
}

/** 贴地路段的错误：平顺后坡度超过物理上限，或路面与原始地形高差超过路基高度上限。不是贴地路段时为空。 */
export function terrainSegmentErrors(view: NetworkView, seg: ReadonlyRoadSegment): string[] {
  const g = terrainMaxGrade(view, seg);
  if (g === null) return [];
  const hint = '调整高度改用高架或隧道';
  if (Math.abs(g) > GRADE_MAX) return [`地形太陡（坡度 ${fmt(Math.abs(g) * 100)}%，最大 ${GRADE_MAX * 100}%），${hint}`];
  const cs = view.getCrossSection(seg.crossSectionId);
  const cut = terrainCutFill(view, seg, cs ? totalWidth(cs) / 2 : 0);
  if (cut > EMBANKMENT_MAX) return [`路基太高（路面与地面高差 ${fmt(cut)} m，最大 ${EMBANKMENT_MAX} m），${hint}`];
  return [];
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
    if (grade > APPROACH_GRADE_HARD) out.push(`路口进口道纵坡 ${fmt(grade * 100)}%，超过困难情况的 ${APPROACH_GRADE_HARD * 100}%（CJJ 152 第 4.3.4 条）`);
    else if (grade > APPROACH_GRADE_GENERAL) out.push(`路口进口道纵坡 ${fmt(grade * 100)}%，超过一般值 ${APPROACH_GRADE_GENERAL * 100}%，属困难情况（CJJ 152 第 4.3.4 条）`);
  }
  return out;
}
