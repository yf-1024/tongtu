import { mirroredElements, totalWidth } from './crossSections';
import type { CrossSection, CrossSectionElement, RoadClass } from './types';

// 组合横断面：一组平行路（主辅路）在路口前后合成一条路段时用的横断面（合并路口决策记录"数据：组合横断面和合幅点"）。
// 每条车道在组合路段上的横向位置与原路段相同，合幅点上不需要横移。

/** 组里的一条路：横断面 id，以及它的方向是否与组合路段相反（相反时元素镜像）。 */
export interface CombinedPart {
  readonly crossSectionId: string;
  readonly reversed: boolean;
}

/** 组合横断面 id 的前缀。 */
const PREFIX = 'combo:';

/** 能合进组合横断面的等级，从低到高。快速路、高速公路、匝道不平交，不合幅。 */
const CLASS_RANK: Partial<Record<RoadClass, number>> = { local: 0, collector: 1, arterial: 2 };

export function isCombinedSectionId(id: string): boolean {
  return id.startsWith(PREFIX);
}

/**
 * 这条路能不能合进组合横断面：普通道路（支路、次干路、主干路），两侧最外是人行道（相邻两条的人行道合成分隔带），
 * 本身不是组合横断面。
 */
export function canCombine(cs: CrossSection): boolean {
  const first = cs.elements[0];
  const last = cs.elements[cs.elements.length - 1];
  return CLASS_RANK[cs.roadClass] !== undefined && first?.kind === 'sidewalk' && last?.kind === 'sidewalk' && !isCombinedSectionId(cs.id);
}

/**
 * 组合横断面的 id：各路横断面 id（反向的加 `~r`）与相邻两条之间的红线间距（米）交替，用 `|` 连接。
 * 同样的组合总是得到同一个 id，横断面只注册一次。
 */
export function combinedSectionId(parts: readonly CombinedPart[], gaps: readonly number[]): string {
  const tokens: string[] = [];
  parts.forEach((p, i) => {
    if (i > 0) tokens.push(String(gaps[i - 1]!));
    tokens.push(p.reversed ? `${p.crossSectionId}~r` : p.crossSectionId);
  });
  return PREFIX + tokens.join('|');
}

/** 从 id 读回各路和间距；格式不对或不是 combinedSectionId 的写法（如间距写成 3.0）时返回 null，同一组合只认一个 id。 */
export function parseCombinedSectionId(id: string): { parts: CombinedPart[]; gaps: number[] } | null {
  if (!isCombinedSectionId(id)) return null;
  const tokens = id.slice(PREFIX.length).split('|');
  if (tokens.length % 2 === 0) return null;
  const parts: CombinedPart[] = [];
  const gaps: number[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (i % 2 === 1) {
      const g = Number(t);
      if (t === '' || !Number.isFinite(g) || g < 0) return null;
      gaps.push(g);
    } else {
      const reversed = t.endsWith('~r');
      const crossSectionId = reversed ? t.slice(0, -2) : t;
      if (crossSectionId === '') return null;
      parts.push({ crossSectionId, reversed });
    }
  }
  return parts.length >= 2 && combinedSectionId(parts, gaps) === id ? { parts, gaps } : null;
}

/**
 * 按组内各路从左到右（面向组合路段 start → end）拼出组合横断面。反向的那条元素镜像；
 * 相邻两条之间，左边那条最右的人行道、右边那条最左的人行道加上红线间距合成一个绿化分隔带。
 * 道路等级取组内最高，限速取组内最低。有一条找不到或不能合（canCombine）时返回 null。
 */
export function combineSections(
  lookup: (id: string) => CrossSection | undefined,
  parts: readonly CombinedPart[],
  gaps: readonly number[],
): CrossSection | null {
  if (parts.length < 2 || gaps.length !== parts.length - 1) return null;
  const sections: CrossSection[] = [];
  for (const p of parts) {
    const cs = lookup(p.crossSectionId);
    if (!cs || !canCombine(cs)) return null;
    sections.push(cs);
  }
  const elements: CrossSectionElement[] = [];
  let carry = 0;
  sections.forEach((cs, i) => {
    const own = parts[i]!.reversed ? mirroredElements(cs.elements) : [...cs.elements];
    if (i > 0) {
      // 左边那条最右的人行道已经从 elements 里拿掉，宽度在 carry 里
      elements.push({ kind: 'median', style: 'green', width: carry + gaps[i - 1]! + own[0]!.width });
      own.shift();
    }
    if (i < sections.length - 1) carry = own.pop()!.width;
    elements.push(...own);
  });
  const roadClass = sections.reduce((a, cs) => (CLASS_RANK[cs.roadClass]! > CLASS_RANK[a]! ? cs.roadClass : a), sections[0]!.roadClass);
  return {
    id: combinedSectionId(parts, gaps),
    name: `组合 ${parts.length} 条`,
    roadClass,
    elements,
    speedLimitKmh: Math.min(...sections.map((cs) => cs.speedLimitKmh)),
  };
}

/**
 * 组里每条路的中线在组合路段上的横向位置（向右为正，面向组合路段 start → end）。
 * 合幅点上这条路的端点偏移：与组合路段同向时等于它，反向时取相反数（偏移按本路段自己的切向量）。
 */
export function partOffsets(lookup: (id: string) => CrossSection | undefined, parts: readonly CombinedPart[], gaps: readonly number[]): number[] {
  const widths = parts.map((p) => totalWidth(lookup(p.crossSectionId)!));
  const total = widths.reduce((a, w) => a + w, 0) + gaps.reduce((a, g) => a + g, 0);
  const out: number[] = [];
  let x = -total / 2;
  widths.forEach((w, i) => {
    out.push(x + w / 2);
    x += w + (gaps[i] ?? 0);
  });
  return out;
}

/** 端点偏移反向（路段与组合路段方向相反时）：0 仍是 0，不变成 -0（存档写成 0，读回后与原值不再逐位相同）。 */
export function oppositeShift(shift: number): number {
  return shift === 0 ? 0 : -shift;
}
