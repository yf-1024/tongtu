import { type ChangeSummary, summarizeChangeset } from './summary';
import { commitAction, planAction } from './commit';
import { applyRuntime, previewRuntime, runtimeProblems, type RuntimeArgs } from './actions/runtime';
import type { DoorResult } from './actions/doors';
import type { ActionDef, ActionHost, ApiWorld, CallResult, RuntimeSettings } from './types';

// 执行器：所有路网修改操作共用。预览只规划不提交；提交成功后进撤销栈；摘要由变更集统一生成。

export interface NetworkResult extends ChangeSummary {
  readonly kind: 'network';
  readonly action: string;
  /** true：已提交进撤销栈；false：只是预览。 */
  readonly applied: boolean;
  /** 变更集为空（已经是目标状态）。空变更集不入撤销栈。 */
  readonly empty: boolean;
  readonly warnings: readonly string[];
  /** 操作特有的返回值，如修路的新路段 id。 */
  readonly extra: Readonly<Record<string, unknown>>;
  /** 提交后撤销栈顶的记录名；预览为 null。 */
  readonly undoLabel: string | null;
}

export interface RuntimeResult {
  readonly kind: 'runtime';
  readonly action: string;
  readonly applied: boolean;
  readonly before: RuntimeSettings;
  readonly after: RuntimeSettings;
}

export type ActionResult = NetworkResult | RuntimeResult | DoorResult;

export interface HistoryResult {
  /** 是否真的撤销或重做了一步。 */
  readonly done: boolean;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoLabel: string | null;
  readonly redoLabel: string | null;
}

const fail = (errors: readonly string[]): CallResult<never> => ({ ok: false, errors: errors.map((message) => ({ path: '', message })) });

export function runNetworkAction(def: ActionDef<never>, world: ApiWorld, host: ActionHost, args: unknown, commit: boolean): CallResult<NetworkResult> {
  const r = commit ? commitAction(def, world, args as never, (label, cs) => host.undoStack.execute(label, cs)) : planAction(def, world, args as never);
  if (!r.ok) return fail(r.errors);
  const applied = commit && !r.empty;
  return {
    ok: true,
    value: {
      kind: 'network',
      action: def.name,
      applied,
      empty: r.empty,
      ...summarizeChangeset(r.changeset),
      warnings: r.warnings,
      extra: r.extra,
      undoLabel: applied ? def.title : null,
    },
  };
}

export async function runRuntimeAction(host: ActionHost, name: string, args: RuntimeArgs, commit: boolean): Promise<CallResult<RuntimeResult>> {
  const runtime = host.runtime;
  if (!runtime) return fail(['当前环境没有运行设置（没有模拟）']);
  const before = runtime.get();
  const problems = runtimeProblems(before, args);
  if (problems.length > 0) return fail(problems);
  let after: RuntimeSettings;
  if (commit) {
    try {
      after = await applyRuntime(runtime, args);
    } catch (e) {
      // 快进被拒（已经在快进、没有模拟）时，前面的设置已经生效
      return fail([e instanceof Error ? e.message : String(e)]);
    }
  } else {
    after = previewRuntime(before, args);
  }
  return { ok: true, value: { kind: 'runtime', action: name, applied: commit, before, after } };
}

export function stepHistory(host: ActionHost, direction: 'undo' | 'redo'): HistoryResult {
  const done = direction === 'undo' ? host.undoStack.undo() : host.undoStack.redo();
  const s = host.undoStack.state();
  return { done, canUndo: s.canUndo, canRedo: s.canRedo, undoLabel: s.undoLabel, redoLabel: s.redoLabel };
}
