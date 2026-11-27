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

  constructor(
    private readonly network: RoadNetwork,
    private readonly limit = UNDO_LIMIT,
  ) {}

  /** 执行一次修改并入栈；清空重做栈。空变更集不入栈。 */
  execute(label: string, changeset: Changeset): void {
    if (isEmptyChangeset(changeset)) return;
    this.network.applyChangeset(changeset, 'forward');
    this.done.push({ label, changeset });
    if (this.done.length > this.limit) this.done.splice(0, this.done.length - this.limit);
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

  get undoCount(): number {
    return this.done.length;
  }

  get redoCount(): number {
    return this.undone.length;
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
