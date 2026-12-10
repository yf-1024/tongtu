import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { AppApi, NewMapKind } from '../app/AppApi';
import type { GeneratedPreset } from '../core/terrain/generate';
import { type GeneratedTerrainJSON, newTerrain } from '../core/terrain/terrain';
import type { ScrollMode } from '../tools/wheelInput';
import { Button, Segmented } from './components';
import { MenuIcon } from './icons';
import { shortcutRows } from './controlsHelp';
import { SnapshotPanel } from './SnapshotPanel';
import { useUiStore, wheelDeviceForHints } from './store';
import './panels.css';

const SCROLL_MODE_ITEMS: { value: ScrollMode; label: string }[] = [
  { value: 'auto', label: '自动' },
  { value: 'mouse', label: '鼠标' },
  { value: 'trackpad', label: '触控板' },
];

const DEV_MODE_ITEMS: { value: 'off' | 'on'; label: string }[] = [
  { value: 'off', label: '关' },
  { value: 'on', label: '开' },
];

/** 新建地图的两种选择：二次确认里的说明和确认按钮文字。 */
const NEW_MAP_CONFIRM: Record<NewMapKind, { text: string; action: string }> = {
  empty: { text: '新建空地图？当前地图会被清空，不能撤销。', action: '清空' },
  demo: { text: '载入示例城市？当前地图会被替换，不能撤销。', action: '替换' },
};

/** 菜单里的一行操作。 */
function MenuItem({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <Button kind="text" onClick={onClick}>
      {children}
    </Button>
  );
}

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
    <div className="menu-wrap" ref={root}>
      <button
        type="button"
        className={menu !== 'closed' ? 'ui-glass menu-button is-open' : 'ui-glass menu-button'}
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
        <div className="ui-glass menu" role="menu">
          {menu === 'main' && (
            <>
              <MenuItem onClick={() => setMenu('confirm-empty')}>新建空地图</MenuItem>
              <MenuItem onClick={() => setMenu('confirm-demo')}>载入示例城市</MenuItem>
              <MenuItem onClick={() => setMenu('snapshots')}>快照…</MenuItem>
              <MenuItem onClick={() => setMenu('shortcuts')}>快捷键说明</MenuItem>
              <div className="menu-row">
                <span>滚动操作</span>
                <Segmented value={scrollMode} onChange={(mode) => app.setScrollMode(mode)} items={SCROLL_MODE_ITEMS} />
              </div>
              <div className="menu-row">
                <span title="显示坐标、帧率、模拟耗时、版本号、性能页和出行率等调试滑杆">开发者模式</span>
                <Segmented
                  value={devMode ? 'on' : 'off'}
                  onChange={(v) => app.setDevMode(v === 'on')}
                  items={DEV_MODE_ITEMS}
                />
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
            <div className="shortcuts">
              <div className="shortcuts-note">
                {hintDevice === 'mouse' ? '鼠标' : '触控板'}操作
                {scrollMode === 'auto' ? '（自动识别，按最近一次滚动的设备显示）' : '（在菜单的“滚动操作”里切换）'}
              </div>
              {/* 表格单独滚动，"返回"按钮固定留在菜单底部 */}
              <div className="shortcuts-scroll">
                <table>
                  <tbody>
                    {shortcutRows(hintDevice).map(([k, v]) => (
                      <tr key={k}>
                        <td>
                          <kbd className="ui-kbd">{k}</kbd>
                        </td>
                        <td>{v}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <Button onClick={() => setMenu('main')}>返回</Button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

const TERRAIN_PRESET_ITEMS: { value: GeneratedPreset; label: string }[] = [
  { value: 'flat', label: '平地' },
  { value: 'hills', label: '丘陵' },
  { value: 'mountains', label: '山地' },
  { value: 'riverside', label: '水乡平原' },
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
    <div className="menu-confirm">
      <div>{c.text}</div>
      {pickTerrain && (
        <>
          <Segmented value={preset} onChange={setPreset} items={TERRAIN_PRESET_ITEMS} />
          {preset !== 'flat' && (
            <div className="seed-row">
              <label>
                种子
                <input className="text-input" type="text" inputMode="numeric" value={seedText} aria-invalid={!seedValid} onChange={(e) => setSeedText(e.target.value.trim())} />
              </label>
              <Button onClick={() => setSeedText(String(randomSeed()))}>随机</Button>
            </div>
          )}
          {preset !== 'flat' && !seedValid && <div className="panel-warn">种子须为 0～4294967295 的整数</div>}
        </>
      )}
      <div className="menu-actions">
        <Button onClick={props.onCancel}>取消</Button>
        <Button
          kind="danger"
          selected
          disabled={pickTerrain && preset !== 'flat' && !seedValid}
          onClick={() => props.onConfirm(props.kind, pickTerrain ? newTerrain(preset, preset === 'flat' ? 0 : seed!) : undefined)}
        >
          {c.action}
        </Button>
      </div>
    </div>
  );
}
