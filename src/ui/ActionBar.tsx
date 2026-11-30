import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { AppApi, NewMapKind } from '../app/AppApi';
import type { GeneratedPreset } from '../core/terrain/generate';
import { type GeneratedTerrainJSON, newTerrain } from '../core/terrain/terrain';
import { BulldozeIcon, CarIcon, LayersIcon, MenuIcon, RedoIcon, RoadIcon, UndoIcon, XrayIcon } from './icons';
import { TRAFFIC_LAYER_LEGENDS, type TrafficLayerBy, type TrafficLayerKind } from '../app/trafficLayer';
import type { ScrollMode } from '../tools/wheelInput';
import { shortcutRows } from './controlsHelp';
import { SnapshotPanel } from './SnapshotPanel';
import { useUiStore, wheelDeviceForHints } from './store';

const TOOL_ICONS: Record<string, () => ReactNode> = {
  road: RoadIcon,
  bulldoze: BulldozeIcon,
  traffic: CarIcon,
};

const SCROLL_MODES: readonly (readonly [ScrollMode, string])[] = [
  ['auto', '自动'],
  ['mouse', '鼠标'],
  ['trackpad', '触控板'],
];

const LAYER_BY_ITEMS: readonly (readonly [TrafficLayerBy, string])[] = [
  ['road', '按道路'],
  ['lane', '按车道'],
];

type MenuView = 'closed' | 'main' | 'confirm-empty' | 'confirm-demo' | 'snapshots' | 'shortcuts' | 'layers';

const LAYER_ITEMS: readonly (readonly [TrafficLayerKind, string])[] = [
  ['congestion', '拥堵'],
  ['flow', '流量'],
];

/** 新建地图的两种选择：二次确认里的说明和确认按钮文字。 */
const NEW_MAP_CONFIRM: Record<NewMapKind, { text: string; action: string }> = {
  empty: { text: '新建空地图？当前地图会被清空，不能撤销。', action: '清空' },
  demo: { text: '载入示例城市？当前地图会被替换，不能撤销。', action: '替换' },
};

/** 底部居中的操作栏：菜单 | 各工具类别 | 撤销 | 重做。只显示已经实现的类别。 */
export function ActionBar({ app }: { app: AppApi }) {
  const tools = useUiStore((s) => s.tools);
  const activeToolId = useUiStore((s) => s.activeToolId);
  const history = useUiStore((s) => s.history);
  const scrollMode = useUiStore((s) => s.scrollMode);
  const hintDevice = useUiStore(wheelDeviceForHints);
  const trafficLayer = useUiStore((s) => s.trafficLayer);
  const trafficLayerBy = useUiStore((s) => s.trafficLayerBy);
  const xrayManual = useUiStore((s) => s.xrayManual);
  const [menu, setMenu] = useState<MenuView>('closed');
  const root = useRef<HTMLDivElement>(null);

  // 点到菜单以外的地方（包括画布）或按 Esc 就收起
  useEffect(() => {
    if (menu === 'closed') return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setMenu('closed');
    };
    // 这次 Esc 只关菜单、不交给当前工具：在捕获阶段拦下，ToolManager 在 window 冒泡阶段的监听就收不到
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setMenu('closed');
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [menu]);

  return (
    <div className="tongtu-actionbar-wrap" ref={root}>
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
                    <button
                      key={mode}
                      type="button"
                      className={scrollMode === mode ? 'active' : ''}
                      onClick={() => app.setScrollMode(mode)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}
          {menu === 'layers' && (
            <>
              {LAYER_ITEMS.map(([kind, label]) => (
                <button
                  key={kind}
                  type="button"
                  className={trafficLayer === kind ? 'tongtu-menu-item active' : 'tongtu-menu-item'}
                  title={TRAFFIC_LAYER_LEGENDS[kind].title}
                  onClick={() => {
                    setMenu('closed');
                    // 再点当前图层就关掉
                    app.setTrafficLayer(trafficLayer === kind ? null : kind);
                  }}
                >
                  {label}
                </button>
              ))}
              {LAYER_BY_ITEMS.map(([by, label]) => (
                <button
                  key={by}
                  type="button"
                  className={trafficLayerBy === by ? 'tongtu-menu-item active' : 'tongtu-menu-item'}
                  title={by === 'road' ? '每个行驶方向一种颜色，取各车道里最拥堵的' : '每条车道各一种颜色，能看出转向车道排队'}
                  onClick={() => app.setTrafficLayerBy(by)}
                >
                  {label}
                </button>
              ))}
              {trafficLayer && (
                <button
                  type="button"
                  className="tongtu-menu-item"
                  onClick={() => {
                    setMenu('closed');
                    app.setTrafficLayer(null);
                  }}
                >
                  关闭图层
                </button>
              )}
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
      <div className="tongtu-panel tongtu-actionbar">
        <BarButton
          label="菜单"
          icon={<MenuIcon />}
          active={menu !== 'closed'}
          onClick={() => setMenu(menu === 'closed' ? 'main' : 'closed')}
        />
        <div className="tongtu-bar-sep" />
        {tools
          .filter((t) => t.id !== 'browse' && !t.parent)
          .map((t) => {
            const Icon = TOOL_ICONS[t.id];
            // 归属这个类别的工具（如匝道工具归道路）启用时也算这个类别
            const active = t.id === activeToolId || tools.some((c) => c.id === activeToolId && c.parent === t.id);
            return (
              <BarButton
                key={t.id}
                label={t.label}
                icon={Icon ? <Icon /> : null}
                active={active}
                // 再点一次当前工具回到浏览
                onClick={() => app.setActiveTool(active ? 'browse' : t.id)}
              />
            );
          })}
        <BarButton
          label="图层"
          icon={<LayersIcon />}
          active={menu === 'layers' || trafficLayer !== null}
          onClick={() => setMenu(menu === 'layers' ? 'closed' : 'layers')}
        />
        <BarButton
          label="地下"
          icon={<XrayIcon />}
          active={xrayManual}
          title="地下视图：整个画面透视，看隧道（U）"
          onClick={() => app.setXrayManual(!xrayManual)}
        />
        <div className="tongtu-bar-sep" />
        <BarButton
          label="撤销"
          icon={<UndoIcon />}
          disabled={!history.canUndo}
          title={history.undoLabel ? `撤销：${history.undoLabel}（Ctrl+Z）` : '没有可撤销的操作'}
          onClick={() => app.undo()}
        />
        <BarButton
          label="重做"
          icon={<RedoIcon />}
          disabled={!history.canRedo}
          title={history.redoLabel ? `重做：${history.redoLabel}（Ctrl+Y）` : '没有可重做的操作'}
          onClick={() => app.redo()}
        />
      </div>
    </div>
  );
}

const TERRAIN_PRESETS: readonly (readonly [GeneratedPreset, string])[] = [
  ['flat', '平地'],
  ['hills', '丘陵'],
  ['mountains', '山地'],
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

function BarButton(props: {
  label: string;
  icon: ReactNode;
  active?: boolean;
  disabled?: boolean;
  title?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={props.active ? 'tongtu-bar-button active' : 'tongtu-bar-button'}
      disabled={props.disabled}
      title={props.title}
      aria-label={props.label}
      onClick={(e) => {
        // 不保留键盘焦点，否则之后按空格（暂停 / 继续）会同时触发这个按钮
        e.currentTarget.blur();
        props.onClick();
      }}
    >
      {props.icon}
      <span>{props.label}</span>
    </button>
  );
}
