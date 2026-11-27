import { useRef, useState } from 'react';
import type { AppApi } from '../app/AppApi';
import { type Snapshot, defaultSnapshotName } from '../app/snapshot';
import type { SnapshotEntry } from '../app/snapshotStore';
import { useUiStore } from './store';

/** 正在二次确认的操作：载入、删除本地的一份，或用导入的文件替换当前地图。 */
type Confirm =
  | { readonly kind: 'load'; readonly entry: SnapshotEntry }
  | { readonly kind: 'delete'; readonly entry: SnapshotEntry }
  | { readonly kind: 'import'; readonly snapshot: Snapshot };

/** 菜单里的快照面板：存快照、快照列表（载入、导出、删除）、导出当前地图、从文件导入。 */
export function SnapshotPanel(props: { app: AppApi; onBack: () => void; onDone: () => void }) {
  const { app } = props;
  const snapshots = useUiStore((s) => s.snapshots);
  const [name, setName] = useState(() => defaultSnapshotName(new Date()));
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  if (confirm) {
    const text =
      confirm.kind === 'delete'
        ? `删除快照"${confirm.entry.name}"？不能撤销。`
        : `载入快照"${confirm.kind === 'load' ? confirm.entry.name : confirm.snapshot.name}"？当前地图会被替换，不能撤销。`;
    const run = () => {
      if (confirm.kind === 'load') app.loadSnapshot(confirm.entry.id);
      else if (confirm.kind === 'import') app.applySnapshot(confirm.snapshot);
      else app.deleteSnapshot(confirm.entry.id);
      setConfirm(null);
      if (confirm.kind !== 'delete') props.onDone();
    };
    return (
      <div className="tongtu-menu-confirm">
        <div>{text}</div>
        <div className="tongtu-menu-actions">
          <button type="button" className="tongtu-btn" onClick={() => setConfirm(null)}>
            取消
          </button>
          <button type="button" className="tongtu-btn danger" onClick={run}>
            {confirm.kind === 'delete' ? '删除' : '替换'}
          </button>
        </div>
      </div>
    );
  }

  const onFile = async (file: File) => {
    const snapshot = app.parseSnapshotFile(await file.text());
    if (snapshot) setConfirm({ kind: 'import', snapshot });
  };

  return (
    <div className="tongtu-snapshots">
      <div className="tongtu-snapshot-save">
        <input
          type="text"
          value={name}
          maxLength={60}
          aria-label="快照名字"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') app.saveSnapshot(name);
          }}
        />
        <button type="button" className="tongtu-btn" onClick={() => app.saveSnapshot(name)}>
          存快照
        </button>
      </div>
      {snapshots.length === 0 ? (
        <div className="tongtu-snapshot-empty">还没有快照</div>
      ) : (
        <ul className="tongtu-snapshot-list">
          {snapshots.map((e) => (
            <li key={e.id}>
              <div className="tongtu-snapshot-info">
                <span className="tongtu-snapshot-name" title={e.name}>
                  {e.name}
                </span>
                <span className="tongtu-snapshot-meta">
                  {new Date(e.savedAt).toLocaleString('zh-CN', { hour12: false })} · {e.segments} 条路段
                </span>
              </div>
              <button type="button" className="tongtu-btn" onClick={() => setConfirm({ kind: 'load', entry: e })}>
                载入
              </button>
              <button type="button" className="tongtu-btn" onClick={() => app.exportSnapshot(e.id)}>
                导出
              </button>
              <button type="button" className="tongtu-btn" onClick={() => setConfirm({ kind: 'delete', entry: e })}>
                删除
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="tongtu-menu-actions">
        <button type="button" className="tongtu-btn" onClick={() => app.exportSnapshot(null)}>
          导出当前地图
        </button>
        <button type="button" className="tongtu-btn" onClick={() => fileInput.current?.click()}>
          从文件导入…
        </button>
        <button type="button" className="tongtu-btn" onClick={props.onBack}>
          返回
        </button>
      </div>
      <input
        ref={fileInput}
        type="file"
        accept=".json,application/json"
        hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          // 清空，同一个文件改过后再选一次也会触发 change
          e.target.value = '';
          if (file) void onFile(file);
        }}
      />
    </div>
  );
}
