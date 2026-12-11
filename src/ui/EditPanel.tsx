import { type ReactNode, useEffect, useState } from 'react';
import type { AppApi } from '../app/AppApi';
import type { EditPanelInfo } from '../tools/editPanelInfo';
import { ROAD_NAME_MAX_LENGTH } from '../core/network/roadNames';
import { Button, Stepper } from './components';
import { JunctionEditPanel } from './JunctionEditPanel';
import { JunctionPanel } from './JunctionPanel';
import { hasJunctionEdit } from './junctionEdit';
import { SignalTimeline } from './SignalTimeline';
import { ROAD_CLASS_NAMES } from './roadClassNames';
import { JunctionMarkPanel, LaneLinksPanel, WideningPanel } from './TrafficEditPanels';
import { useUiStore } from './store';
import { BANNABLE_TYPES, SPEED_OPTIONS, otherSpeedOptions, setBan } from './vehicleRuleOptions';
import './radial.css';
import './signal.css';

/** 实线长度每步（米）和上限。 */
const SOLID_STEP = 10;
const SOLID_MAX = 100;

/** 圆盘半径（像素）；中心有幅选择时中心变宽，按钮排成横向的椭圆。中心离屏幕边至少半径加 46，圆盘整个在屏幕内。 */
const RADIUS = 84;
const RADIUS_PARTS = { x: 156, y: 100 };

interface Group {
  readonly id: string;
  readonly label: string;
  /** 点了立刻执行，不打开分组（圆盘随之收起）。 */
  readonly act?: () => void;
  /** 灰掉不能点，悬停写原因。 */
  readonly disabled?: boolean;
  /** 悬停时在圆盘中心显示的说明。 */
  readonly hint?: string;
}

/** 按钮点完就放掉焦点，否则空格（暂停 / 继续）会再按一次这个按钮。 */
const blurAfter = (fn: () => void) => (e: { currentTarget: HTMLElement }) => {
  e.currentTarget.blur();
  fn();
};

/**
 * 编辑模式选中路段后的圆盘菜单、选中路口后的右侧面板（交互见 docs/design/ui.md"点选编辑"）。
 * 路段：以点击处为中心的一圈分组；直接选值的分组在旁边展开一排值，点一下生效并收起；要在地图上操作的分组收起圆盘，右键回到圆盘。
 * 路口：右侧 JunctionPanel；车道连接等分组的面板在屏幕下方，改红绿灯时间时时间条单独在屏幕下方。
 * 路段的"掉头开口""人行横道"和主辅路的"出口""入口"进入放置状态：圆盘收起，在路上点放下，右键回到圆盘。样式先简单做。
 */
export function EditPanel({ app }: { app: AppApi }) {
  const toolId = useUiStore((s) => s.activeToolId);
  const radial = useUiStore((s) => s.radial);
  const info = useUiStore((s) => s.edit);
  const junction = useUiStore((s) => s.junctionEdit);
  const [hint, setHint] = useState<string | null>(null);
  // 选中或圆盘阶段变了，上一条悬停说明不再适用
  useEffect(() => setHint(null), [info, radial.stage]);
  if (toolId !== 'edit' || radial.stage === null) return null;
  const stage = radial.stage;
  const hasJunction = hasJunctionEdit(junction);
  if (stage === 'small') return <JunctionEditPanel app={app} edit={junction} />;
  if (hasJunction) return <JunctionPanel app={app} />;
  if (!info) return null;

  const set = (patch: Parameters<AppApi['setRoadTraffic']>[0], label: string, keepOpen = false) =>
    () => {
      app.setRoadTraffic(patch, label);
      if (!keepOpen) app.setRadialGroup('idle');
    };
  const done = () => app.setRadialGroup('idle');

  const title = info.itemCount > 1 ? `已选 ${info.itemCount} 处` : info.roadName ?? (info.level === 'road' ? '整条路' : '一段路');
  const sub = info.roadClass === null ? '道路等级不一致' : ROAD_CLASS_NAMES[info.roadClass];
  const groups: Group[] = [
    { id: 'speed', label: '限速' },
    { id: 'ban', label: '限行' },
    { id: 'lane', label: '变道' },
    // 进口道加车道针对一段路，多选时不放
    { id: 'widen', label: '进口道加车道', disabled: info.itemCount > 1, ...(info.itemCount > 1 ? { hint: '一次只给一段路加车道' } : {}) },
    // 路名在整条路上，一次只改一条路，匝道没有路名
    { id: 'rename', label: '改名', disabled: info.roadName === null, ...(info.roadName === null ? { hint: info.itemCount > 1 ? '一次只给一条路改名' : '这条路没有路名' } : {}) },
    { id: 'section', label: '改横断面', disabled: info.sectionEditReason !== null, ...(info.sectionEditReason !== null ? { hint: info.sectionEditReason } : {}), act: () => app.editRoadSection() },
    // 双向路没有方向可改（双向改单行走建造菜单的"替换"）
    ...(info.oneWay ? [{ id: 'reverse', label: '反转', act: () => app.reverseRoad() }] : []),
    // 只改一幅的高度要主幅单独下穿、上跨，选了一幅时不放
    ...(info.part === null ? [{ id: 'height', label: '高度' }] : []),
    // 单行路放不下掉头开口
    ...(info.oneWay ? [] : [{ id: 'uturnOpen', label: '掉头开口' }]),
    { id: 'crossing', label: '人行横道' },
    // 把这条路在点的位置分成两条，分别改横断面和限速
    { id: 'splitPoint', label: '在此分段', disabled: info.splitReason !== null, ...(info.splitReason !== null ? { hint: info.splitReason } : {}) },
    // 主辅路（组合路段）在分隔带上放进出口
    ...(info.parts ? [{ id: 'sideExit', label: '出口' }, { id: 'sideEntry', label: '入口' }] : []),
    ...(info.canSplit && info.part === null ? [{ id: 'split', label: '分开', act: () => app.splitRoad() }] : []),
    ...(info.canJoin ? [{ id: 'join', label: '合成一条', act: () => app.joinRoad() }] : []),
    // 普通路：整条路换成两侧主辅路；用「换成主辅路」换出来的道路：换回原来的路型
    ...(info.canMakeMainSide ? [{ id: 'makeMainSide', label: '换成主辅路', act: () => app.makeMainSideRoad() }] : []),
    ...(info.canRestorePlain ? [{ id: 'restorePlain', label: '还原原来的路型', act: () => app.restorePlainRoad() }] : []),
    { id: 'delete', label: '删除', act: () => app.deleteSelectedRoad() },
  ];
  const reason = info.splitReason;
  const values = segmentValues(app, info, stage, set, done);

  // "进口道加车道"没有值排，和值排一样保持圆盘，再点一次这个分组退回
  const circleOpen = stage === 'menu' || groups.some((g) => g.id === stage && g.act === undefined && (values !== null || g.id === 'widen'));
  const parts = info.parts;
  // 中心放宽（选幅、接法说明）时，按钮排成更大的椭圆，不压到中心
  const wide = parts !== null || reason !== null || info.sectionEditReason !== null;
  // 分组超过 11 个时按钮挤在一起，每多一个半径加 8 像素
  const radius = RADIUS + Math.max(0, groups.length - 11) * 8;
  const rx = wide ? RADIUS_PARTS.x : radius;
  const ry = wide ? RADIUS_PARTS.y : radius;
  // 圆盘往选中的路旁边挪开（挪出按钮圈的半径加一点余量），不盖住选中的路和把手
  const px = radial.x + (radial.away ? radial.away.x * (rx + 30) : 0);
  const py = radial.y + (radial.away ? radial.away.y * (ry + 30) : 0);
  const cx = Math.min(Math.max(px, rx + 46), Math.max(rx + 46, window.innerWidth - rx - 46));
  const cy = Math.min(Math.max(py, ry + 46), Math.max(ry + 46, window.innerHeight - ry - 46));
  const angleAt = (i: number) => (i / groups.length) * 2 * Math.PI - Math.PI / 2;
  // 值面板放在选中分组所在的一侧、圆盘外侧；窄窗口放不下时换到另一侧，仍放不下就夹在屏幕里
  const valuesPlacement = (() => {
    if (!values) return null;
    const width = Math.min(300, window.innerWidth - 16);
    const maxLeft = window.innerWidth - 8 - width;
    const cos = Math.cos(angleAt(groups.findIndex((g) => g.id === stage)));
    const sides = cos < 0 ? [cx - rx - 70 - width, cx + rx + 70] : [cx + rx + 70, cx - rx - 70 - width];
    return { width, left: Math.max(8, Math.min(sides.find((x) => x >= 8 && x <= maxLeft) ?? sides[0]!, maxLeft)) };
  })();
  return (
    <>
      {circleOpen && (
        <div className="radial" style={{ left: cx, top: cy }}>
          <div className={parts ? 'radial-center parts' : wide ? 'radial-center wide' : 'radial-center'}>
            <b>{title}</b>
            <span>{sub}</span>
            {(hint ?? reason) !== null && <span className="radial-reason">{hint ?? reason}</span>}
            {parts && info && (
              <div className="radial-parts">
                <button type="button" className={info.part === null ? 'active' : ''} onClick={blurAfter(() => app.selectRoadPart(null))}>
                  整条
                </button>
                {parts.map((p) => (
                  <button
                    key={p.part}
                    type="button"
                    className={[p.part === info.part ? 'active' : '', p.part === info.hintPart ? 'hint' : ''].join(' ').trim()}
                    onClick={blurAfter(() => app.selectRoadPart(p.part))}
                  >
                    {p.name}
                  </button>
                ))}
              </div>
            )}
          </div>
          {groups.map((g, i) => {
            const a = angleAt(i);
            const x = Math.cos(a) * rx;
            const y = Math.sin(a) * ry;
            const open = stage === g.id;
            return (
              <button
                key={g.id}
                type="button"
                className={['radial-item', open ? 'active' : '', g.disabled ? 'disabled' : ''].join(' ').trim()}
                style={{ left: x, top: y }}
                aria-disabled={g.disabled || undefined}
                onMouseEnter={() => g.hint !== undefined && setHint(g.hint)}
                onMouseLeave={() => setHint(null)}
                onClick={blurAfter(() => {
                  setHint(null);
                  if (g.disabled) return;
                  if (g.act) {
                    g.act();
                    done();
                  } else app.setRadialGroup(open ? 'menu' : g.id);
                })}
              >
                {g.label}
              </button>
            );
          })}
          {values && valuesPlacement && (
            <div className="radial-values" style={{ left: valuesPlacement.left - cx, width: valuesPlacement.width }}>
              {values}
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** 改路名：输入框加确认，回车也能确认；名字没变时不动路网。 */
function RenameBox({ app, name, done }: { app: AppApi; name: string; done: () => void }) {
  const [text, setText] = useState(name);
  const commit = () => {
    if (text.trim() !== name) app.renameRoad(text);
    done();
  };
  return (
    <div className="radial-row">
      <input
        className="text-input"
        type="text"
        value={text}
        maxLength={ROAD_NAME_MAX_LENGTH}
        aria-label="路名"
        autoFocus
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
        }}
      />
      <Button onClick={commit}>确定</Button>
    </div>
  );
}

/** 路段分组旁的一排值（限速、限行、变道）。 */
function segmentValues(
  app: AppApi,
  info: EditPanelInfo,
  stage: string,
  set: (patch: Parameters<AppApi['setRoadTraffic']>[0], label: string, keepOpen?: boolean) => () => void,
  done: () => void,
): ReactNode {
  if (stage === 'rename' && info.roadName !== null) return <RenameBox key={info.roadName} app={app} name={info.roadName} done={done} />;
  if (stage === 'speed') {
    return (
      <>
        {SPEED_OPTIONS.filter((v): v is number => v !== null).map((v) => (
          <Button key={v} selected={v === info.speedKmh} onClick={() => { app.setRoadSpeed(v); done(); }}>
            {v}
          </Button>
        ))}
        {info.speedKmh !== null && info.part === null && (
          <div className="radial-row">
            <span>货车、大客车</span>
            {otherSpeedOptions(info.speedKmh).map((v) => (
              <Button key={v ?? 'same'} selected={v === info.otherSpeedKmh} onClick={set({ otherSpeedLimitKmh: v }, '修改除小客车外的限速')}>
                {v === null ? '同路段' : v}
              </Button>
            ))}
          </div>
        )}
      </>
    );
  }
  if (stage === 'ban') {
    return (
      <>
        {BANNABLE_TYPES.map((t) => {
          const on = ((info.bannedAll >> t.type) & 1) === 1;
          return (
            <Button key={t.type} selected={on} onClick={set({ bannedVehicleTypes: setBan(info.bannedAny, t.type, !on) }, '修改限行')}>
              禁止{t.name}
            </Button>
          );
        })}
      </>
    );
  }
  if (stage === 'lane') {
    const solid = info.solidLength;
    return (
      <>
        <Button selected={info.noLaneChange === 'none'} onClick={set({ noLaneChange: false }, '取消整段禁止变道')}>
          允许变道
        </Button>
        <Button selected={info.noLaneChange === 'all'} onClick={set({ noLaneChange: true }, '整段禁止变道')}>
          整段禁止
        </Button>
        {info.part === null && (
          <div className="radial-row">
            <span>进口道实线</span>
            <Stepper
              text={solid === null ? '不一致' : `${solid} m`}
              minusDisabled={solid === null || solid <= 0}
              plusDisabled={solid === null || solid >= SOLID_MAX}
              onMinus={set({ approachSolidLength: Math.max(0, (solid ?? 0) - SOLID_STEP) }, '修改进口道实线长度', true)}
              onPlus={set({ approachSolidLength: Math.min(SOLID_MAX, (solid ?? 0) + SOLID_STEP) }, '修改进口道实线长度', true)}
            />
          </div>
        )}
      </>
    );
  }
  return null;
}

/**
 * 路口模式下屏幕下方的面板：车道连接、待转区等标记的分组面板，以及改红绿灯时间时的时间条。
 * 由 UiRoot 放进底部 dock 和工具条一起排布，右侧的路口面板按它的高度收缩，两边不互相遮挡。
 */
export function EditBottomPanel({ app }: { app: AppApi }) {
  const toolId = useUiStore((s) => s.activeToolId);
  const radial = useUiStore((s) => s.radial);
  const junction = useUiStore((s) => s.junctionEdit);
  if (toolId !== 'edit' || radial.stage === null || radial.stage === 'small') return null;
  if (radial.stage === 'widen') {
    return <div className="ui-glass radial-bottom"><WideningPanel app={app} segment={junction.segment} /></div>;
  }
  if (!hasJunctionEdit(junction)) return null;
  const bottom = bottomPanel(app, radial.stage, junction);
  return (
    <>
      {bottom && <div className="ui-glass radial-bottom">{bottom}</div>}
      {radial.stage === 'signal' && junction.signal?.plan && (
        <div className="ui-glass timeline-bar">
          <SignalTimeline app={app} plan={junction.signal.plan} selected={junction.signal.phase} />
        </div>
      )}
    </>
  );
}

/** 需要面板的分组：屏幕下方的面板（车道连接、掉头与人行横道）。"信号与让行"是下方的时间条加右侧面板，不在这里。 */
function bottomPanel(app: AppApi, stage: string, junction: ReturnType<typeof useUiStore.getState>['junctionEdit']): ReactNode {
  if (stage === 'lanes') return <LaneLinksPanel app={app} junction={junction.junction} />;
  if (stage === 'crosswalk' || stage === 'uturn' || stage === 'zone') return <JunctionMarkPanel app={app} marks={junction.marks} />;
  return null;
}
