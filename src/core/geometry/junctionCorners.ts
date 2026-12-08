import { UTURN_ZONE_NEAR } from './constants';
import { type CornerShape, cornerShape, cornerStarts, hasWalk } from './corners';
import type { JunctionLayout } from './junctionLayout';

const shapeMemo = new WeakMap<JunctionLayout, CornerShape[]>();

/** 普通路口每个转角（臂 c 与臂 c+1 之间）的形状（corners.ts 的 cornerShape）；其他节点为空数组。 */
export function junctionCornerShapes(layout: JunctionLayout): CornerShape[] {
  // 接入口的转角是横路两侧的人行道块，由 sideJoin.ts 给出
  if (layout.kind !== 'junction' || layout.sideJoin) return [];
  const memo = shapeMemo.get(layout);
  if (memo) return memo;
  const { arms, cuts } = layout;
  const n = arms.length;
  const walks = arms.map((a, i) => ({ a: hasWalk(a, 'left'), b: hasWalk(arms[(i + 1) % n]!, 'right') }));
  const starts = arms.map((_, i) => cornerStarts(cuts[i]!.cutback, walks[i]!.a, cuts[(i + 1) % n]!.cutback, walks[i]!.b, layout.curbs[i] ?? null));
  // 每条臂这一端路段的分段点（两侧人行道起点、平坡段终点、掉头段两端，见 cornerEndCap 和 segment.ts），路口边界沿臂的边缘按同样的点采样
  const breaks = arms.map((_, i) => {
    const left = starts[i]!.startA;
    const right = starts[(i + n - 1) % n]!.startB;
    const z = layout.zones[i];
    const zone = z ? [cuts[i]!.cutback + UTURN_ZONE_NEAR, cuts[i]!.cutback + UTURN_ZONE_NEAR + z.length] : [];
    return [left, right, Math.max(left, right), ...zone];
  });
  const out = arms.map((a, i) => {
    const j = (i + 1) % n;
    const b = arms[j]!;
    return cornerShape(a, cuts[i]!.cutback, walks[i]!.a, b, cuts[j]!.cutback, walks[i]!.b, layout.curbs[i] ?? null, breaks[i]!, breaks[j]!);
  });
  shapeMemo.set(layout, out);
  return out;
}

/**
 * 每条臂两侧路段最外条带（人行道）起点离节点的距离，按离开方向的左右：转角路缘弧的起点在端口外时是弧起点，否则是端口。
 * 非普通路口都是端口。
 */
export function sidewalkStarts(layout: JunctionLayout): { left: number; right: number }[] {
  const shapes = junctionCornerShapes(layout);
  const n = layout.arms.length;
  return layout.arms.map((_, i) => {
    const cut = layout.cuts[i]!.cutback;
    if (shapes.length === 0) return { left: cut, right: cut };
    return { left: shapes[i]!.startA, right: shapes[(i + n - 1) % n]!.startB };
  });
}
