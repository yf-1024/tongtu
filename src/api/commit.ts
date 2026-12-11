import type { Changeset } from '../core/commands/Changeset';
import { isEmptyChangeset } from '../core/commands/Changeset';
import type { ActionDef, ActionPlan, ApiWorld } from './types';

// 路网修改的唯一提交路径：规划 → 变更集非空才交给撤销栈。接口执行器和界面工具都走这里。

export type PlannedAction =
  | { readonly ok: true; readonly empty: boolean; readonly changeset: Changeset; readonly warnings: readonly string[]; readonly extra: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly errors: readonly string[] };

/** 只规划，不提交（预览）。 */
export function planAction<A>(def: ActionDef<A>, world: ApiWorld, args: A): PlannedAction {
  const plan: ActionPlan = def.plan(world, args);
  if (!plan.ok) return { ok: false, errors: plan.errors };
  return { ok: true, empty: isEmptyChangeset(plan.changeset), changeset: plan.changeset, warnings: plan.warnings, extra: plan.extra ?? {} };
}

/** 规划并提交。label 是撤销记录名，默认用操作的 title；变更集为空时不提交。 */
export function commitAction<A>(
  def: ActionDef<A>,
  world: ApiWorld,
  args: A,
  execute: (label: string, changeset: Changeset) => void,
  label: string = def.title,
): PlannedAction {
  const r = planAction(def, world, args);
  if (r.ok && !r.empty) execute(label, r.changeset);
  return r;
}
