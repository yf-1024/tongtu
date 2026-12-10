import { useEffect, useRef, useState } from 'react';
import type { AppApi, NewMapKind } from '../app/AppApi';
import type { GeneratedPreset } from '../core/terrain/generate';
import { type GeneratedTerrainJSON, newTerrain } from '../core/terrain/terrain';
import type { ScrollMode } from '../tools/wheelInput';
import { MenuIcon } from './icons';
import { shortcutRows } from './controlsHelp';
import { SnapshotPanel } from './SnapshotPanel';
import { useUiStore, wheelDeviceForHints } from './store';

const SCROLL_MODES: readonly (readonly [ScrollMode, string])[] = [
  ['auto', '自动'],
  ['mouse', '鼠标'],
  ['trackpad', '触控板'],
];

/** 新建地图的两种选择：二次确认里的说明和确认按钮文字。 */
const NEW_MAP_CONFIRM: Record<NewMapKind, { text: string; action: string }> = {
  empty: { text: '新建空地图？当前地图会被清空，不能撤销。', action: '清空' },
  demo: { text: '载入示例城市？当前地图会被替换，不能撤销。', action: '替换' },
};

/** 右上角的菜单按钮和弹出的菜单；没有选中、没有工具时按 Esc 也会打开（状态在 store 里）。 */
export function MenuButton({ app }: { app: AppApi }) {
  const menu = useUiStore((s) => s.menu);
  const scrollMode = useUiStore((s) => s.scrollMode);
  const devMode = useUiStore((s) => s.devMode);
  const hintDevice = useUiStore(wheelDeviceForHints);
  const root = useRef<HTMLDivElement>(null);
  const setMenu = (m: typeof menu) => useUiStore.setState({ menu: m });

  // 点到菜单以外的地方（包括画布）或按 Esc 就收起
  useEffect(() => {
    if (menu === 'closed') return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) useUiStore.setState({ menu: 'closed' });
    };
    // 这次 Esc 只关菜单、不交给当前工具：在捕获阶段拦下，ToolManager 在 window 冒泡阶段的监听就收不到
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      useUiStore.setState({ menu: 'closed' });
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [menu]);

  return (
    <div className="tongtu-menu-wrap" ref={root}>
      <button
        type="button"
        className={menu !== 'closed' ? 'tongtu-panel tongtu-menu-button active' : 'tongtu-panel tongtu-menu-button'}
        title="菜单（Esc）"
        aria-label="菜单"
        onClick={(e) => {
          e.currentTarget.blur();
          setMenu(menu === 'closed' ? 'main' : 'closed');
        }}
      >
        <MenuIcon />
      </button>
      {menu !== 'closed' && (
        <div className="tongtu-panel tongtu-menu" role="menu">
          {menu === 'main' && (
            <>
              <button type="button" className="tongtu-menu-item" onClick={() => setMenu('confirm-empty')}>
                新建空地图
              </button>
              <button type="button" className="tongtu-menu-item" onClick={() => setMenu('confirm-demo')}>
                载入示例城市
              </button>
              <button type="button" className="tongtu-menu-item" onClick={() => setMenu('snapshots')}>
                快照…
              </button>
              <button type="button" className="tongtu-menu-item" onClick={() => setMenu('shortcuts')}>
                快捷键说明
              </button>
              <div className="tongtu-menu-row">
                <span>滚动操作</span>
                <div className="tongtu-segmented">
                  {SCROLL_MODES.map(([mode, label]) => (
                    <button key={mode} type="button" className={scrollMode === mode ? 'active' : ''} onClick={() => app.setScrollMode(mode)}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="tongtu-menu-row">
                <span title="显示坐标、帧率、模拟耗时、版本号、性能页和出行率等调试滑杆">开发者模式</span>
                <div className="tongtu-segmented">
                  {([[false, '关'], [true, '开']] as const).map(([on, label]) => (
                    <button key={label} type="button" className={devMode === on ? 'active' : ''} onClick={() => app.setDevMode(on)}>
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}
          {(menu === 'confirm-empty' || menu === 'confirm-demo') && (
            <NewMapConfirm
              kind={menu === 'confirm-empty' ? 'empty' : 'demo'}
              onCancel={() => setMenu('main')}
              onConfirm={(kind, terrain) => {
                setMenu('closed');
                app.newMap(kind, terrain);
              }}
            />
          )}
          {menu === 'snapshots' && <SnapshotPanel app={app} onBack={() => setMenu('main')} onDone={() => setMenu('closed')} />}
          {menu === 'shortcuts' && (
            <div className="tongtu-shortcuts">
              <div className="tongtu-shortcuts-note">
                {hintDevice === 'mouse' ? '鼠标' : '触控板'}操作
                {scrollMode === 'auto' ? '（自动识别，按最近一次滚动的设备显示）' : '（在菜单的“滚动操作”里切换）'}
              </div>
              <table>
                <tbody>
                  {shortcutRows(hintDevice).map(([k, v]) => (
                    <tr key={k}>
                      <td>
                        <kbd>{k}</kbd>
                      </td>
                      <td>{v}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <button type="button" className="tongtu-btn" onClick={() => setMenu('main')}>
                返回
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const TERRAIN_PRESETS: readonly (readonly [GeneratedPreset, string])[] = [
  ['flat', '平地'],
  ['hills', '丘陵'],
  ['mountains', '山地'],
  ['riverside', '水乡平原'],
];

const MAX_SEED = 0xffffffff;

function randomSeed(): number {
  return Math.floor(Math.random() * (MAX_SEED + 1));
}

function NewMapConfirm(props: { kind: NewMapKind; onCancel: () => void; onConfirm: (kind: NewMapKind, terrain?: GeneratedTerrainJSON) => void }) {
  const c = NEW_MAP_CONFIRM[props.kind];
  const [preset, setPreset] = useState<GeneratedPreset>('flat');
  const [seedText, setSeedText] = useState(() => String(randomSeed()));
  // 种子必须是 32 位无符号整数，不合法时不能确认
  const seed = /^\d{1,10}$/.test(seedText) ? Number(seedText) : null;
  const seedValid = seed !== null && seed <= MAX_SEED;
  const pickTerrain = props.kind === 'empty';
  return (
    <div className="tongtu-menu-confirm">
      <div>{c.text}</div>
      {pickTerrain && (
        <>
          <div className="tongtu-segmented">
            {TERRAIN_PRESETS.map(([id, label]) => (
              <button key={id} type="button" className={preset === id ? 'active' : ''} onClick={() => setPreset(id)}>
                {label}
              </button>
            ))}
          </div>
          {preset !== 'flat' && (
            <div className="tongtu-seed-row">
              <label>
                种子
                <input type="text" inputMode="numeric" value={seedText} aria-invalid={!seedValid} onChange={(e) => setSeedText(e.target.value.trim())} />
              </label>
              <button type="button" className="tongtu-btn" onClick={() => setSeedText(String(randomSeed()))}>
                随机
              </button>
            </div>
          )}
          {preset !== 'flat' && !seedValid && <div>种子须为 0～4294967295 的整数</div>}
        </>
      )}
      <div className="tongtu-menu-actions">
        <button type="button" className="tongtu-btn" onClick={props.onCancel}>
          取消
        </button>
        <button
          type="button"
          className="tongtu-btn danger"
          disabled={pickTerrain && preset !== 'flat' && !seedValid}
          onClick={() => props.onConfirm(props.kind, pickTerrain ? newTerrain(preset, preset === 'flat' ? 0 : seed!) : undefined)}
        >
          {c.action}
        </button>
      </div>
    </div>
  );
}
