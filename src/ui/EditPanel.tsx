import type { ReactNode } from 'react';
import type { AppApi } from '../app/AppApi';
import type { EditPanelInfo } from '../tools/RoadEditor';
import type { SignalControlChoice } from '../tools/signalEditTypes';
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

/** 圆盘半径（像素）；中心离屏幕边至少这么远，圆盘整个在屏幕内。 */
const RADIUS = 84;
const MARGIN = RADIUS + 46;

interface Group {
  readonly id: string;
  readonly label: string;
  /** 点了立刻执行，不打开分组（圆盘随之收起）。 */
  readonly act?: () => void;
}

/** 按钮点完就放掉焦点，否则空格（暂停 / 继续）会再按一次这个按钮。 */
const blurAfter = (fn: () => void) => (e: { currentTarget: HTMLElement }) => {
  e.currentTarget.blur();
  fn();
};

/**
 * 编辑模式选中路段、路口后的圆盘菜单（交互见 docs/design/ui.md"点选编辑"）：以点击处为中心的一圈分组；
 * 直接选值的分组在旁边展开一排值，点一下生效并收起；要在地图上操作的分组收起圆盘，右键回到圆盘；
 * 车道转向等需要面板的分组，面板在屏幕下方；信号配时的时间条单独在屏幕下方，其余配时内容在右侧面板。样式先简单做。
 */
export function EditPanel({ app }: { app: AppApi }) {
  const toolId = useUiStore((s) => s.activeToolId);
  const radial = useUiStore((s) => s.radial);
  const info = useUiStore((s) => s.edit);
  const junction = useUiStore((s) => s.junctionEdit);
  const delay = useUiStore((s) => s.junctionDelay);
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
  let values: ReactNode = null;
  if (kind === 'segment' && info) {
    title = info.itemCount > 1 ? `已选 ${info.itemCount} 处` : info.level === 'road' ? '整条路' : '一段路';
    sub = info.roadClass === null ? '道路等级不一致' : ROAD_CLASS_NAMES[info.roadClass];
    groups = [
      { id: 'speed', label: '限速' },
      { id: 'ban', label: '限行' },
      { id: 'lane', label: '变道' },
      { id: 'direction', label: '方向' },
      { id: 'height', label: '高度' },
      { id: 'uturnOpen', label: '掉头开口', act: () => app.addAtClick('uturn') },
      { id: 'crossing', label: '人行横道', act: () => app.addAtClick('crossing') },
      { id: 'delete', label: '删除', act: () => app.deleteSelectedRoad() },
    ];
    values = segmentValues(app, info, stage, set, done);
  } else {
    const signal = junction.signal;
    const nodeId = (signal ?? junction.junction ?? junction.marks)?.nodeId;
    title = `路口${nodeId !== undefined ? ` #${nodeId}` : ''}`;
    sub = delay && delay.node === nodeId && delay.seconds !== null ? `延误 ${Math.round(delay.seconds)} 秒/车` : '延误 —';
    groups = [
      { id: 'control', label: '控制方式' },
      { id: 'signal', label: '信号配时' },
      { id: 'lanes', label: '车道转向' },
      { id: 'zone', label: '待转区' },
      { id: 'crosswalk', label: '人行横道' },
      { id: 'uturn', label: '掉头' },
    ];
    if (stage === 'control' && signal) {
      const choices: { id: SignalControlChoice; label: string }[] = [
        { id: 'auto', label: '自动' },
        { id: 'signal', label: '信号灯' },
        { id: 'unsignalized', label: '无信号' },
      ];
      values = (
        <>
          {choices.map((c) => {
            const blocked = c.id === 'signal' && signal.choice !== 'signal' ? signal.signalProblem : null;
            return (
              <button
                key={c.id}
                type="button"
                className={signal.choice === c.id ? 'active' : ''}
                disabled={blocked !== null}
                title={blocked ?? undefined}
                onClick={blurAfter(() => {
                  app.editSignal({ kind: 'control', choice: c.id });
                  done();
                })}
              >
                {c.label}
              </button>
            );
          })}
        </>
      );
    }
  }

  const bottom = bottomPanel(app, stage, junction);
  const circleOpen = stage === 'menu' || groups.some((g) => g.id === stage && g.act === undefined && values !== null);
  const cx = Math.min(Math.max(radial.x, MARGIN), Math.max(MARGIN, window.innerWidth - MARGIN));
  const cy = Math.min(Math.max(radial.y, MARGIN), Math.max(MARGIN, window.innerHeight - MARGIN));
  return (
    <>
      {circleOpen && (
        <div className="tongtu-radial" style={{ left: cx, top: cy }}>
          <div className="tongtu-radial-center">
            <b>{title}</b>
            <span>{sub}</span>
          </div>
          {groups.map((g, i) => {
            const a = (i / groups.length) * 2 * Math.PI - Math.PI / 2;
            const x = Math.cos(a) * RADIUS;
            const y = Math.sin(a) * RADIUS;
            const open = stage === g.id;
            return (
              <button
                key={g.id}
                type="button"
                className={open ? 'tongtu-radial-item active' : 'tongtu-radial-item'}
                style={{ left: x, top: y }}
                onClick={blurAfter(() => {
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
            <div className="tongtu-radial-values" style={Math.cos(((groups.findIndex((g) => g.id === stage) / groups.length) * 2 - 0.5) * Math.PI) < 0 ? { right: RADIUS + 70 } : { left: RADIUS + 70 }}>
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

/** 路段分组旁的一排值（限速、限行、变道、方向）。 */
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
        {info.parts && (
          <div className="tongtu-radial-row">
            <span>幅</span>
            {info.parts.map((p, i) => (
              <button key={i} type="button" className={i === info.part ? 'active' : ''} onClick={blurAfter(() => app.selectRoadPart(i))}>
                {p.name}
              </button>
            ))}
          </div>
        )}
        {SPEED_OPTIONS.filter((v): v is number => v !== null).map((v) => (
          <button key={v} type="button" className={v === info.speedKmh ? 'active' : ''} onClick={blurAfter(() => { app.setRoadSpeed(v); done(); })}>
            {v}
          </button>
        ))}
        {info.speedKmh !== null && (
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
      </>
    );
  }
  if (stage === 'direction') {
    return info.oneWay ? (
      <button type="button" onClick={blurAfter(() => { app.reverseRoad(); done(); })}>
        反转方向
      </button>
    ) : (
      <span className="tongtu-radial-note">双向路没有方向可改</span>
    );
  }
  return null;
}

/** 需要面板的分组：屏幕下方的面板（车道转向、掉头与人行横道）。信号配时是下方的时间条加右侧的配时面板，不在这里。 */
function bottomPanel(app: AppApi, stage: string, junction: ReturnType<typeof useUiStore.getState>['junctionEdit']): ReactNode {
  if (stage === 'lanes') return <LaneLinksPanel app={app} junction={junction.junction} />;
  if (stage === 'crosswalk' || stage === 'uturn' || stage === 'zone') return <JunctionMarkPanel app={app} marks={junction.marks} />;
  return null;
}
