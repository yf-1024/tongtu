import { cloneAuxLane } from '../commands/Changeset';
import { AUX_LENGTH_EPS, auxTaperAt } from './rampRules';
import type { AuxLane, RoadSegment } from './types';
import type { ReadonlyRoadSegment } from './view';

// 切分路段时附加车道的分配（docs/modules/ramp-data.md"切分与合并"）。
// 附加车道贯穿整条路段，所以每一段都复制一份；起点渐变只留在第一段，终点渐变只留在最后一段，
// 切点处两侧都是满宽，按 rampRules 的 (c) 条贯通。

export type AuxSplitResult =
  /** 按 start → end 每段一项；原路段没有附加车道时每项都是 undefined。 */
  | { readonly ok: true; readonly auxLanes: readonly (AuxLane[] | undefined)[] }
  | { readonly ok: false; readonly error: string };

/**
 * 路段在弧长 at（升序，都在 (0, length) 内）处切成 at.length + 1 段时每段的附加车道。
 * 切点落在渐变段内时拒绝：切开后渐变段的宽度在切点处不是 0 也不是满宽，两侧接不上。
 * 带端点偏移的路段（匝道）也拒绝：偏移端的端点由节点位置和控制点求出，切出来的那段控制点变了，端点会移动。
 */
export function splitAuxLanes(seg: ReadonlyRoadSegment, length: number, at: readonly number[]): AuxSplitResult {
  const count = at.length + 1;
  if (seg.startShift !== undefined || seg.endShift !== undefined) {
    return { ok: false, error: '匝道接主线的一端带偏移，不能在中间切开' };
  }
  const aux = seg.auxLanes;
  if (!aux) return { ok: true, auxLanes: new Array<undefined>(count).fill(undefined) };
  if (at.length === 0) return { ok: true, auxLanes: [aux.map(cloneAuxLane)] };
  const first = at[0]!;
  const last = at[at.length - 1]!;
  for (const a of aux) {
    const ts = auxTaperAt(a, 'start');
    const te = auxTaperAt(a, 'end');
    if (first < ts - AUX_LENGTH_EPS || length - last < te - AUX_LENGTH_EPS) {
      return { ok: false, error: '切点落在附加车道的渐变段内' };
    }
  }
  const out: AuxLane[][] = [];
  for (let k = 0; k < count; k++) {
    out.push(
      aux.map((a) => {
        const p: { width: number; startTaper?: number; endTaper?: number; left?: true; part?: number } = { width: a.width };
        if (a.left) p.left = true;
        if (a.part !== undefined) p.part = a.part;
        if (k === 0 && a.startTaper !== undefined) p.startTaper = a.startTaper;
        if (k === count - 1 && a.endTaper !== undefined) p.endTaper = a.endTaper;
        return p;
      }),
    );
  }
  return { ok: true, auxLanes: out };
}

/** 把切出来的一段的附加车道写进路段快照：没有附加车道时去掉这个键（cloneSegment(原路段) 之后调用）。 */
export function setAuxLanes(piece: RoadSegment, aux: AuxLane[] | undefined): RoadSegment {
  if (aux) piece.auxLanes = aux;
  else delete piece.auxLanes;
  return piece;
}
