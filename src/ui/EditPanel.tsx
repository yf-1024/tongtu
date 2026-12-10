import { type ReactNode, useState } from 'react';
import type { AppApi } from '../app/AppApi';
import { CUSTOM_ROAD_CLASSES } from '../core/network/customSection';
import { joinKindLabel } from '../core/network/joinMode';
import type { EditPanelInfo } from '../tools/editPanelInfo';
import { JunctionEditPanel } from './JunctionEditPanel';
import { SignalPanel } from './SignalPanel';
import { SignalTimeline } from './SignalTimeline';
import { ROAD_CLASS_NAMES } from './roadClassNames';
import { JunctionMarkPanel, LaneLinksPanel } from './TrafficEditPanels';
import { useUiStore } from './store';
import { BANNABLE_TYPES, SPEED_OPTIONS, otherSpeedOptions, setBan } from './vehicleRuleOptions';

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
  /** 接法项：当前接法，高亮，点了不变。 */
  readonly current?: boolean;
  /** 接法项：灰掉不能点，悬停写原因。 */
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
 * 编辑模式选中路段、路口后的圆盘菜单（交互见 docs/design/ui.md"点选编辑"）：以点击处为中心的一圈分组；
 * 直接选值的分组在旁边展开一排值，点一下生效并收起；要在地图上操作的分组收起圆盘，右键回到圆盘；
 * 车道连接等需要面板的分组，面板在屏幕下方；"信号与让行"选信号时时间条单独在屏幕下方，其余内容在右侧面板。
 * 路段的"掉头开口""人行横道"和主辅路的"出口""入口"进入放置状态：圆盘收起，在路上点放下，右键回到圆盘。样式先简单做。
 */
export function EditPanel({ app }: { app: AppApi }) {
  const toolId = useUiStore((s) => s.activeToolId);
  const radial = useUiStore((s) => s.radial);
  const info = useUiStore((s) => s.edit);
  const junction = useUiStore((s) => s.junctionEdit);
  const delay = useUiStore((s) => s.junctionDelay);
  const [hint, setHint] = useState<string | null>(null);
  if (toolId !== 'edit' || radial.stage === null) return null;
  const stage = radial.stage;
  const hasJunction = junction.signal !== null || junction.junction !== null || junction.marks !== null;
  if (stage === 'small') return <JunctionEditPanel app={app} edit={junction} />;
  const kind = hasJunction ? 'junction' : info ? 'segment' : null;
  if (kind === null) return null;

  const set = (patch: Parameters<AppApi['setRoadTraffic']>[0], label: string, keepOpen = false) =>
    blurAfter(() => {
      app.setRoadTraffic(patch, label);
      if (!keepOpen) app.setRadialGroup('idle');
    });
  const done = () => app.setRadialGroup('idle');

  let groups: Group[];
  let title: string;
  let sub: string;
  let reason: string | null = null;
  let values: ReactNode = null;
  if (kind === 'segment' && info) {
    title = info.itemCount > 1 ? `已选 ${info.itemCount} 处` : info.level === 'road' ? '整条路' : '一段路';
    sub = info.roadClass === null ? '道路等级不一致' : ROAD_CLASS_NAMES[info.roadClass];
    // 改横断面：从这条路的横断面改起，存成新的一份再套用；主辅路、快速路、高速、匝道不开放
    const sectionReason =
      info.itemCount > 1
        ? '一次只改一条路的横断面'
        : info.canSplit
          ? '主辅路不能直接改横断面，先「分开」'
          : info.roadClass === null || !CUSTOM_ROAD_CLASSES.includes(info.roadClass)
            ? '快速路、高速和匝道不能改横断面'
            : null;
    groups = [
      { id: 'speed', label: '限速' },
      { id: 'ban', label: '限行' },
      { id: 'lane', label: '变道' },
      { id: 'section', label: '改横断面', disabled: sectionReason !== null, ...(sectionReason !== null ? { hint: sectionReason } : {}), act: () => app.editRoadSection() },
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
    reason = info.splitReason;
    values = segmentValues(app, info, stage, set, done);
  } else {
    const signal = junction.signal;
    const nodeId = (signal ?? junction.junction ?? junction.marks)?.nodeId;
    title = "路口";
    sub = delay && delay.node === nodeId && delay.seconds !== null ? `延误 ${Math.round(delay.seconds)} 秒/车` : '延误 —';
    groups = [
      { id: 'signal', label: '信号与让行' },
      { id: 'lanes', label: '车道连接' },
      { id: 'zone', label: '待转区' },
      { id: 'crosswalk', label: '人行横道' },
      { id: 'uturn', label: '掉头' },
      // 主辅路路口：四种接法都列出，当前项高亮，不能切的灰掉
      ...(radial.join?.options.map((o) => ({
        id: `join-${o.kind}`,
        label: joinKindLabel(o.kind),
        act: () => app.setJoinMode(o.kind),
        current: o.current,
        disabled: !o.enabled && !o.current,
        hint: o.current ? radial.join!.reason : (o.reason ?? o.cost),
      })) ?? []),
    ];
    if (radial.join) {
      title += ` · ${joinKindLabel(radial.join.current)}`;
      reason = radial.join.reason;
    }
  }

  const bottom = bottomPanel(app, stage, junction);
  const circleOpen = stage === 'menu' || groups.some((g) => g.id === stage && g.act === undefined && values !== null);
  const parts = kind === 'segment' && info ? info.parts : null;
  // 中心放宽（选幅、接法说明）时，按钮排成更大的椭圆，不压到中心
  const wide = parts !== null || reason !== null;
  const rx = wide ? RADIUS_PARTS.x : RADIUS;
  const ry = wide ? RADIUS_PARTS.y : RADIUS;
  // 圆盘往选中的路旁边挪开（挪出按钮圈的半径加一点余量），不盖住选中的路和把手
  const px = radial.x + (radial.away ? radial.away.x * (rx + 30) : 0);
  const py = radial.y + (radial.away ? radial.away.y * (ry + 30) : 0);
  const cx = Math.min(Math.max(px, rx + 46), Math.max(rx + 46, window.innerWidth - rx - 46));
  const cy = Math.min(Math.max(py, ry + 46), Math.max(ry + 46, window.innerHeight - ry - 46));
  return (
    <>
      {circleOpen && (
        <div className="tongtu-radial" style={{ left: cx, top: cy }}>
          <div className={parts ? 'tongtu-radial-center parts' : reason !== null ? 'tongtu-radial-center wide' : 'tongtu-radial-center'}>
            <b>{title}</b>
            <span>{sub}</span>
            {reason !== null && <span className="tongtu-radial-reason">{hint ?? reason}</span>}
            {parts && info && (
              <div className="tongtu-radial-parts">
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
            const a = (i / groups.length) * 2 * Math.PI - Math.PI / 2;
            const x = Math.cos(a) * rx;
            const y = Math.sin(a) * ry;
            const open = stage === g.id;
            return (
              <button
                key={g.id}
                type="button"
                className={['tongtu-radial-item', open || g.current ? 'active' : '', g.disabled ? 'disabled' : ''].join(' ').trim()}
                style={{ left: x, top: y }}
                aria-disabled={g.disabled || undefined}
                onMouseEnter={() => g.hint !== undefined && setHint(g.hint)}
                onMouseLeave={() => setHint(null)}
                onClick={blurAfter(() => {
                  setHint(null);
                  if (g.disabled || g.current) return;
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
          {values && (
            <div className="tongtu-radial-values" style={Math.cos(((groups.findIndex((g) => g.id === stage) / groups.length) * 2 - 0.5) * Math.PI) < 0 ? { right: rx + 70 } : { left: rx + 70 }}>
              {values}
            </div>
          )}
        </div>
      )}
      {bottom && <div className="tongtu-panel tongtu-subpanel tongtu-traffic tongtu-radial-bottom signal">{bottom}</div>}
      {stage === 'signal' && junction.signal && (
        <>
          <div className="tongtu-panel tongtu-subpanel tongtu-traffic tongtu-radial-side signal">
            <SignalPanel app={app} signal={junction.signal} wave={null} />
          </div>
          {junction.signal.plan && (
            <div className="tongtu-panel tongtu-timeline-bar">
              <SignalTimeline app={app} plan={junction.signal.plan} selected={junction.signal.phase} />
            </div>
          )}
        </>
      )}
    </>
  );
}

/** 路段分组旁的一排值（限速、限行、变道）。 */
function segmentValues(
  app: AppApi,
  info: EditPanelInfo,
  stage: string,
  set: (patch: Parameters<AppApi['setRoadTraffic']>[0], label: string, keepOpen?: boolean) => (e: { currentTarget: HTMLElement }) => void,
  done: () => void,
): ReactNode {
  if (stage === 'speed') {
    return (
      <>
        {SPEED_OPTIONS.filter((v): v is number => v !== null).map((v) => (
          <button key={v} type="button" className={v === info.speedKmh ? 'active' : ''} onClick={blurAfter(() => { app.setRoadSpeed(v); done(); })}>
            {v}
          </button>
        ))}
        {info.speedKmh !== null && info.part === null && (
          <div className="tongtu-radial-row">
            <span>货车、大客车</span>
            {otherSpeedOptions(info.speedKmh).map((v) => (
              <button key={v ?? 'same'} type="button" className={v === info.otherSpeedKmh ? 'active' : ''} onClick={set({ otherSpeedLimitKmh: v }, '修改除小客车外的限速')}>
                {v === null ? '同路段' : v}
              </button>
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
            <button key={t.type} type="button" className={on ? 'active' : ''} onClick={set({ bannedVehicleTypes: setBan(info.bannedAny, t.type, !on) }, '修改限行')}>
              禁止{t.name}
            </button>
          );
        })}
      </>
    );
  }
  if (stage === 'lane') {
    const solid = info.solidLength;
    return (
      <>
        <button type="button" className={info.noLaneChange === 'none' ? 'active' : ''} onClick={set({ noLaneChange: false }, '取消整段禁止变道')}>
          允许变道
        </button>
        <button type="button" className={info.noLaneChange === 'all' ? 'active' : ''} onClick={set({ noLaneChange: true }, '整段禁止变道')}>
          整段禁止
        </button>
        {info.part === null && (
          <div className="tongtu-radial-row">
            <span>进口道实线</span>
            <button type="button" disabled={solid === null || solid <= 0} onClick={set({ approachSolidLength: Math.max(0, (solid ?? 0) - SOLID_STEP) }, '修改进口道实线长度', true)}>
              −
            </button>
            <span>{solid === null ? '不一致' : `${solid} m`}</span>
            <button type="button" disabled={solid === null || solid >= SOLID_MAX} onClick={set({ approachSolidLength: Math.min(SOLID_MAX, (solid ?? 0) + SOLID_STEP) }, '修改进口道实线长度', true)}>
              +
            </button>
          </div>
        )}
      </>
    );
  }
  return null;
}

/** 需要面板的分组：屏幕下方的面板（车道连接、掉头与人行横道）。"信号与让行"是下方的时间条加右侧面板，不在这里。 */
function bottomPanel(app: AppApi, stage: string, junction: ReturnType<typeof useUiStore.getState>['junctionEdit']): ReactNode {
  if (stage === 'lanes') return <LaneLinksPanel app={app} junction={junction.junction} />;
  if (stage === 'crosswalk' || stage === 'uturn' || stage === 'zone') return <JunctionMarkPanel app={app} marks={junction.marks} />;
  return null;
}
