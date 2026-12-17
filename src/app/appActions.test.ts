import { beforeEach, describe, expect, it } from 'vitest';
import type { RoadNetwork } from '../core/network/RoadNetwork';
import { useUiStore } from '../ui/store';
import { AppActions } from './AppActions';

class TestActions extends AppActions {
  perf(): never {
    return null as never;
  }
  get renderer(): never {
    return null as never;
  }
  get tools(): never {
    return null as never;
  }
  get roadTool(): never {
    return null as never;
  }
  get roadEditor(): never {
    return null as never;
  }
  get trafficTool(): never {
    return null as never;
  }
  get junctionTool(): never {
    return null as never;
  }
  get editTool(): never {
    return null as never;
  }
  get interchangeTool(): never {
    return null as never;
  }
  get roundaboutTool(): never {
    return null as never;
  }
  get traffic(): never {
    return null as never;
  }
  get network(): never {
    return null as never;
  }
  protected get selection(): never {
    return null as never;
  }
  protected get analysis(): never {
    return null as never;
  }
  protected get save(): never {
    return null as never;
  }
  protected setWorld(_network: RoadNetwork): void {}
}

describe('撤销、重做清掉通知', () => {
  beforeEach(() => useUiStore.setState({ notice: null }));

  it('撤销或重做后，旧操作的警告通知消失；没有可撤销、重做时保留', () => {
    const app = new TestActions();
    let undoOk = false;
    let redoOk = false;
    app.setHistoryHandlers({ undo: () => undoOk, redo: () => redoOk });

    app.notify('已改为让行；原手动配时（2 个相位）已丢失，Ctrl+Z 可撤销', 'warn');
    app.undo();
    expect(useUiStore.getState().notice).not.toBeNull();

    undoOk = true;
    app.undo();
    expect(useUiStore.getState().notice).toBeNull();

    app.notify('已改为让行', 'warn');
    redoOk = true;
    app.redo();
    expect(useUiStore.getState().notice).toBeNull();
  });
});
