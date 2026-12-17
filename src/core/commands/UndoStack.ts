import { Emitter } from '../events';
import type { RoadNetwork } from '../network/RoadNetwork';
import { type Changeset, isEmptyChangeset } from './Changeset';

export const UNDO_LIMIT = 200;

export interface UndoEntry {
  /** 显示给玩家的操作名，例如"修路"、"删除路段"。 */
  readonly label: string;
  readonly changeset: Changeset;
}

export interface UndoStackState {
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly undoLabel: string | null;
  readonly redoLabel: string | null;
}

export interface UndoStackEvents {
  change: UndoStackState;
}

/**
 * 撤销栈：执行 = 正向应用变更集并入栈；撤销 = 反向应用；重做 = 再正向应用一次。
 * 所有修改都走 RoadNetwork.applyChangeset，所以路网只从一个入口发出变更事件。
 */
export class UndoStack {
  readonly events = new Emitter<UndoStackEvents>();
  private readonly done: UndoEntry[] = [];
  private readonly undone: UndoEntry[] = [];

  /**
   * run：执行一个变更集，返回实际应用的变更集（入栈的是它）。默认原样应用；
   * 带地块时由 ParcelCache.execute 在同一个变更集里补上地块修改，撤销、重做时整体应用，不再重新推算。
   */
  constructor(
    private readonly network: RoadNetwork,
    private readonly run: (changeset: Changeset) => Changeset = (cs) => {
      network.applyChangeset(cs, 'forward');
      return cs;
    },
  ) {}

  /** 执行一次修改并入栈；清空重做栈。空变更集不入栈。 */
  execute(label: string, changeset: Changeset): void {
    if (isEmptyChangeset(changeset)) return;
    this.done.push({ label, changeset: this.run(changeset) });
    if (this.done.length > UNDO_LIMIT) this.done.splice(0, this.done.length - UNDO_LIMIT);
    this.undone.length = 0;
    this.notify();
  }

  undo(): boolean {
    const e = this.done.pop();
    if (!e) return false;
    this.network.applyChangeset(e.changeset, 'backward');
    this.undone.push(e);
    this.notify();
    return true;
  }

  redo(): boolean {
    const e = this.undone.pop();
    if (!e) return false;
    this.network.applyChangeset(e.changeset, 'forward');
    this.done.push(e);
    this.notify();
    return true;
  }

  /** 清空历史（新建地图、读档时用）。 */
  clear(): void {
    this.done.length = 0;
    this.undone.length = 0;
    this.notify();
  }

  get canUndo(): boolean {
    return this.done.length > 0;
  }

  get canRedo(): boolean {
    return this.undone.length > 0;
  }

  state(): UndoStackState {
    return {
      canUndo: this.canUndo,
      canRedo: this.canRedo,
      undoLabel: this.done[this.done.length - 1]?.label ?? null,
      redoLabel: this.undone[this.undone.length - 1]?.label ?? null,
    };
  }

  private notify(): void {
    this.events.emit('change', this.state());
  }
}
