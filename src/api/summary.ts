import type { Changeset, EntityChanges } from '../core/commands/Changeset';

// 结果摘要：从变更集统一生成，各操作不各写一份。预览和提交返回同样的内容。

export interface FieldChange {
  readonly field: string;
  readonly before: unknown;
  readonly after: unknown;
}

export interface ModifiedItem {
  readonly id: number;
  readonly fields: readonly FieldChange[];
}

export interface EntitySummary {
  readonly added: readonly number[];
  readonly removed: readonly number[];
  readonly modified: readonly ModifiedItem[];
}

export interface ChangeSummary {
  readonly nodes: EntitySummary;
  readonly segments: EntitySummary;
  /** 路段切分：whole 被切成 pieces。 */
  readonly splits: readonly { readonly whole: number; readonly pieces: readonly number[] }[];
  /** 路段合并：pieces 合成 whole。 */
  readonly merges: readonly { readonly whole: number; readonly pieces: readonly number[] }[];
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** 顶层字段逐个比较，前后不同的列出（对象字段按 JSON 值比较）。 */
export function fieldChanges(before: object, after: object): FieldChange[] {
  const b = before as Record<string, unknown>;
  const a = after as Record<string, unknown>;
  const out: FieldChange[] = [];
  for (const field of new Set([...Object.keys(b), ...Object.keys(a)])) {
    if (!sameValue(b[field], a[field])) out.push({ field, before: b[field] ?? null, after: a[field] ?? null });
  }
  return out;
}

function summarizeEntities<T extends { readonly id: number }>(c: EntityChanges<T>): EntitySummary {
  return {
    added: c.added.map((x) => x.id),
    removed: c.removed.map((x) => x.id),
    modified: c.modified.map((m) => ({ id: m.after.id, fields: fieldChanges(m.before, m.after) })),
  };
}

export function summarizeChangeset(cs: Changeset): ChangeSummary {
  return {
    nodes: summarizeEntities(cs.nodes),
    segments: summarizeEntities(cs.segments),
    splits: (cs.splits ?? []).map((s) => ({ whole: s.whole, pieces: s.pieces })),
    merges: (cs.merges ?? []).map((s) => ({ whole: s.whole, pieces: s.pieces })),
  };
}
