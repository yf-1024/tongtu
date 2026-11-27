import type { ArmContext } from '../geometry/junctionArms';
import { type TransitionAlign, type TransitionRoles, transitionRoles } from '../geometry/transition';
import { totalWidth } from './crossSections';

// 变宽相接放不下时报错里的办法（docs/modules/road-planning.md"变宽相接"）：换一种对齐方式要多长、放不放得下。只读计算，不改规划。

/** 换一种对齐方式时需要的渐变段（较宽路段坐标系里的对齐方式）。 */
export interface AlignOption {
  readonly align: TransitionAlign;
  readonly required: number;
}

/**
 * 较窄一条换成另外两种对齐方式时的渐变段长度，只列元素对应得上、比现在短、放得进 available 的，最短的在前。
 * arms、t 是变宽点的臂和角色（computeJunctionLayout 里的）；较窄一条的偏移按 TransitionRoles.offset 的约定换算。
 */
export function shorterAligns(arms: readonly ArmContext[], t: TransitionRoles, available: number): AlignOption[] {
  const W = arms[t.wide]!;
  const N = arms[t.narrow]!;
  const half = (totalWidth(W.crossSection) - totalWidth(N.crossSection)) / 2;
  const out: AlignOption[] = [];
  for (const align of ['center', 'left', 'right'] as const) {
    if (align === t.align) continue;
    const offset = align === 'center' ? 0 : align === 'right' ? half : -half;
    const shift = t.sameDirection ? offset : -offset;
    const r = transitionRoles(arms.map((a, i) => (i === t.narrow ? { ...a, shift } : a)));
    if (!r || r.align !== align) continue;
    if (r.required < t.required - 1e-6 && r.required <= available + 1e-6) out.push({ align, required: r.required });
  }
  return out.sort((a, b) => a.required - b.required);
}

/**
 * 换对齐方式的建议："或改用中心对齐（渐变段 Y m）"；换了更短但仍放不下时写出它要多长，让玩家知道差多少
 * （"改用中心对齐也要 Y m，仍放不下"）；没有更短的对齐方式时"或改用宽度更接近的道路"。
 * 左右是玩家在路端看到的吸附点的说法：面向较窄的路（从较宽的路往较窄的路看）。玩家多半是从较宽的路端接出较窄的路，
 * 这时与吸附点"按新路画线方向"的左右一致。
 */
export function alignAdvice(arms: readonly ArmContext[], t: TransitionRoles, available: number): string {
  const shorter = shorterAligns(arms, t, Infinity);
  const fit = shorter.find((o) => o.required <= available + 1e-6);
  const best = fit ?? shorter[0];
  if (!best) return '或改用宽度更接近的道路';
  const len = Math.ceil(best.required);
  let name: string;
  let note = '';
  if (best.align === 'center') name = '中心对齐';
  else if (t.align !== 'center') name = '另一侧边缘对齐';
  else {
    // 较宽路段驶离节点（end === 'start'）时，面向较窄的路与较宽路段的 start → end 相反
    const facing = arms[t.wide]!.end === 'end' ? best.align : best.align === 'left' ? 'right' : 'left';
    name = `${facing === 'left' ? '左' : '右'}侧边缘对齐`;
    note = '面向较窄的路，';
  }
  if (fit) return `或改用${name}（${note}渐变段 ${len} m）`;
  return `改用${name}${note ? '（面向较窄的路）' : ''}也要 ${len} m，仍放不下，或改用宽度更接近的道路`;
}

/** 渐变段还差多少（米，向上取整到整米）。 */
export function taperShortfall(required: number, available: number): number {
  return Math.max(1, Math.ceil(required - available - 1e-6));
}
