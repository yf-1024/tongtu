import { RAMP_TANGENT_TOLERANCE } from '../network/rampConstants';
import { alignAdvice, taperShortfall } from '../network/taperAdvice';
import { CUTBACK_FREE_END_MARGIN, UTURN_OPENING_HALF } from './constants';
import type { ArmContext } from './junctionArms';
import type { JunctionLayout, TransitionLayout } from './junctionLayout';
import { junctionOutlines, makePort } from './junctionOutline';
import { type SplitRoles, partExtent, partSign } from './laneConnections';
import type { JunctionKind } from './types';

const fmt = (x: number) => x.toFixed(1);

/**
 * 分幅点的形状问题：各件的方向与主干相差超过匝道相切的容差时端口之间会有楔形缝隙；
 * 两件的路面在端口处交叠时路面重叠。一件整个落在另一件的一条分隔带里（两侧辅路合成、中间是主路）不算交叠。
 */
export function splitProblem(arms: readonly ArmContext[], s: SplitRoles, bend: number): string | null {
  if (bend > RAMP_TANGENT_TOLERANCE) return '分幅点处各幅与主干方向不一致（必须相切）';
  const trunk = arms[s.trunk]!;
  const ext = s.parts.map((i) => partExtent(trunk, arms[i]!));
  for (let a = 0; a < ext.length; a++) {
    for (let b = a + 1; b < ext.length; b++) {
      const [p, q] = [ext[a]!, ext[b]!];
      if (!(p[1] > q[0] + 1e-6 && q[1] > p[0] + 1e-6)) continue;
      if (inMedian(trunk, arms[s.parts[a]!]!, q) || inMedian(trunk, arms[s.parts[b]!]!, p)) continue;
      return '分幅点处相邻两幅路面重叠（偏移太小）';
    }
  }
  return null;
}

/** 主干坐标系里的范围 r 是否整个落在 part 的一条分隔带里。 */
function inMedian(trunk: ArmContext, part: ArmContext, r: readonly [number, number]): boolean {
  const sign = partSign(trunk, part);
  return part.spans.some((sp) => {
    if (sp.element.kind !== 'median') return false;
    const x0 = sign * (part.shift! + sp.left);
    const x1 = sign * (part.shift! + sp.right);
    return Math.min(x0, x1) <= r[0] + 1e-6 && Math.max(x0, x1) >= r[1] - 1e-6;
  });
}

const FAR_NAMES: Record<JunctionKind, string> = {
  junction: '路口',
  transition: '另一个变宽点',
  continuation: '路段接缝',
  'dead-end': '路的尽头',
  merge: '匝道合流点',
  diverge: '匝道分流点',
  'dual-split': '分幅点',
  'ramp-fork': '匝道分岔节点',
};

/**
 * 渐变段放不下时的提示：写明需要多长、较宽的路从变宽点量到哪里、有多长，再给办法：
 * 把挡住的东西挪远差的米数（较宽的路另一端是断头时把路画长），以及换一种放得下的对齐方式或换宽度更接近的路。
 */
export function taperProblem(t: TransitionLayout, arms: readonly ArmContext[]): string {
  const used =
    t.farKind === 'junction' && t.farUsed > 0
      ? `，路口（到转角路缘弧起点）占去 ${fmt(t.farUsed)} m`
      : t.farKind === 'transition' && t.farUsed > 0
        ? `，那里的渐变段要 ${fmt(t.farUsed)} m`
        : '';
  const x = taperShortfall(t.required, t.available);
  // 玩家当场做得到的：另一端是断头时把较宽的路画长；是路口时较宽的路本来就比差的米数长，续画没用，要把路口挪到渐变段以外；
  // 其他（接缝等）续画较宽的路会把变宽点推远，可用长度跟着变长
  const move =
    t.farKind === 'dead-end'
      ? `把较宽的路再画长 ${x} m 以上`
      : t.farKind === 'junction'
        ? `把路口挪到离变宽点 ${Math.ceil(t.required + t.farUsed + CUTBACK_FREE_END_MARGIN - 1e-6)} m 以外`
        : `先把较宽的路续画 ${x} m 以上，再从新的端头接较窄的路`;
  return `车道变少的渐变段至少要 ${fmt(t.required)} m（GB 5768.3 第 7.1.2 条），较宽的路从变宽点到${FAR_NAMES[t.farKind]}只有 ${fmt(t.farDistance)} m${used}，只够 ${fmt(t.available)} m。办法：${move}，${alignAdvice(arms, t, t.available)}`;
}

/**
 * 路口形状是否合法（退让没有被截断，圆角形状没有退化）。
 * 规划时对受影响的节点调用：几何处理不好的情况在修路前就拒绝，而不是生成难看或错误的路面。
 */
export function junctionShapeProblem(layout: JunctionLayout): string | null {
  if (layout.crossing && layout.cuts.some((c) => c.capped)) return `路段人行横道离路口或别的横道太近（横道两侧各要 ${layout.cuts[0]!.required.toFixed(1)} m）`;
  if (layout.opening && layout.cuts.some((c) => c.capped)) return `掉头开口离路口或别的开口太近（开口两侧各要 ${UTURN_OPENING_HALF} m）`;
  if (layout.side && layout.cuts.some((c) => c.capped)) return `离路口或别的开口太近，放不下进出口（开口长 ${Math.ceil(layout.side.length)} m）`;
  if (layout.cuts.some((c) => c.capped)) return '路口离得太近或夹角太小，路口放不下（路面会重叠）';
  if (layout.problem) return layout.problem;
  if (layout.kind !== 'junction') return null;
  const ports = layout.arms.map((a, i) => makePort(a, layout.cuts[i]!.cutback, layout.miters[i]!));
  if (junctionOutlines(layout, ports).degraded) return '路口形状无法生成（道路宽度或角度差异太大）';
  return null;
}
