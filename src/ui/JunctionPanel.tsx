import { Fragment, useEffect, useRef, useState } from 'react';
import type { AppApi } from '../app/AppApi';
import { levelStyle } from '../app/junctionLevels';
import type { JunctionPanel as JunctionStatsPanel } from '../app/roadAnalysisPanel';
import { joinKindLabel } from '../core/network/joinMode';
import type { NodeId } from '../core/network/types';
import type { ControlMode, SignalEditInfo, SignalPlanInfo } from '../tools/signalEditTypes';
import { Button, Card, GroupTitle, Panel, Segmented, Switch } from './components';
import { PedestrianRow, SignsEditor } from './SignalPanel';
import { SignalPlanEditor } from './SignalPlanEditor';
import { blurAfter } from './signalWidgets';
import { useUiStore } from './store';
import { distanceText, hexColor } from './trafficFormat';
import { junctionVerdict } from './junctionVerdict';
import './junction-panel.css';

/** 排队条的满格长度（米）：最长的进口不到这么长时按它算，免得一两辆车就拉满。 */
const BAR_FULL = 40;

/** 四选一：label 是按钮上的短名，name 是副标题里的全名。 */
const CONTROL_ITEMS: { value: ControlMode; label: string; name: string; title: string }[] = [
  { value: 'signal', label: '信号', name: '信号灯', title: '装信号灯，按相位放行' },
  { value: 'allYield', label: '让行', name: '让行', title: '每个进口都设减速让行标志' },
  { value: 'priority', label: '主路优先', name: '主路优先', title: '主路进口不设标志，其余进口减速让行' },
  { value: 'none', label: '无控制', name: '无控制', title: '不设标志，先到先走' },
];

const controlName = (mode: ControlMode) => CONTROL_ITEMS.find((c) => c.value === mode)!.name;

/** 配时摘要里的相位数，如"两相位"。 */
const PHASE_COUNT_NAMES = ['', '一', '两', '三', '四', '五', '六'];

/** 在地图上操作的分组：这时右侧面板只禁用管制方式的分段控件，其余内容和副标题保持不变。 */
const MAP_STAGE_NAMES: Record<string, string> = { lanes: '车道方向', zone: '待转区', crosswalk: '人行横道', uturn: '掉头' };

/** 点路口的操作入口：id 是 EditTool 的分组。 */
const ACTIONS: { id: string; label: string }[] = [
  { id: 'lanes', label: '改车道方向' },
  { id: 'zone', label: '待转区' },
  { id: 'crosswalk', label: '人行横道' },
  { id: 'uturn', label: '允许掉头' },
];

/**
 * 编辑模式选中路口后的右侧面板（docs/design/ui-components.md"面板结构"）：标题写相交道路，副标题写实际管制方式、
 * 是否自动和进口数；先给结论（路况、各进口排队），再给管制方式（自动开关 + 四选一）、配时摘要和操作入口；
 * 改建为环岛单独一行，点了先确认。改红绿灯时间的配时编辑器在"调红绿灯时间"点开后接在下面，时间条仍在屏幕下方。
 * 打开车道连接、人行横道等分组时地图上操作，信号数据不再推送，面板沿用上一份：副标题和操作入口不变，管制方式只读。
 */
export function JunctionPanel({ app }: { app: AppApi }) {
  const stage = useUiStore((s) => s.radial.stage);
  const join = useUiStore((s) => s.radial.join);
  const edit = useUiStore((s) => s.junctionEdit);
  const delay = useUiStore((s) => s.junctionDelay);
  const analysis = useUiStore((s) => s.roadAnalysis);
  const roundabout = useUiStore((s) => s.roundabout);
  const [askingFor, setAskingFor] = useState<NodeId | null>(null);
  const live = edit.signal;
  const nodeId = (live ?? edit.junction ?? edit.marks)?.nodeId;
  // 点了"改建为环岛…"的路口；换了选中路口就收起，避免回到原路口时确认框自己又展开
  const askingRoundabout = askingFor !== null && askingFor === nodeId;
  useEffect(() => setAskingFor(null), [nodeId]);
  // 点待转区、车道方向等分组后工具不再推送信号数据，面板沿用同一个路口上一份：标题、副标题和操作入口不变
  const last = useRef<SignalEditInfo | null>(null);
  if (live) last.current = live;
  const signal = live ?? (last.current?.nodeId === nodeId ? last.current : null);
  const stats = analysis?.kind === 'junction' && analysis.node === nodeId ? analysis : null;
  const seconds = delay && delay.node === nodeId ? delay.seconds : null;
  const verdict = junctionVerdict(stats?.approaches ?? [], seconds);
  const level = levelStyle(verdict.level);
  const count = stats?.approaches.length ?? signal?.approaches.length;
  const kind =
    signal === null
      ? '路口'
      : `${controlName(signal.mode)}（${signal.auto ? '自动' : signal.plan?.autoPlan ? '自动配时' : '固定'}）`;
  const subtitle = [kind, count === undefined ? null : `${count} 个进口`, join ? joinKindLabel(join.current) : null].filter(Boolean).join(' · ');
  const toggle = (id: string) => blurAfter(() => app.setRadialGroup(stage === id ? null : id));
  // 只有信号编辑模式能改管制方式；在地图上点分组时控件灰掉并说明原因
  const mapStage = stage !== null && stage !== 'signal' ? MAP_STAGE_NAMES[stage] : undefined;
  const controlNote = live === null && mapStage ? `在${mapStage}编辑里改不了管制方式，改完这一项再回来改` : null;

  return (
    <div className="ui-scope junction-panel">
      <Panel title={nodeId === undefined ? '路口' : app.junctionName(nodeId)} subtitle={subtitle} onClose={() => app.closeEditSelection()}>
        <Card>
          <div className="jp-verdict">
            <span className="jp-dot" style={level ? { background: hexColor(level.color) } : undefined} />
            <span className="jp-verdict-text">{verdict.text}</span>
          </div>
          {verdict.wait && <div className="jp-wait">{verdict.wait}</div>}
        </Card>

        <GroupTitle>各进口排队</GroupTitle>
        {stats ? <Queues approaches={stats.approaches} /> : <div className="jp-note">暂无统计</div>}

        {signal && (
          <>
            <GroupTitle>管制方式</GroupTitle>
            <div className="jp-auto">
              <Switch
                on={signal.auto}
                title="开着时按各条道路的等级决定装不装信号灯，装灯时按车流配时；关掉时保留现在的控制"
                blocked={controlNote ?? undefined}
                onChange={(on) => app.editSignal(on ? { kind: 'control', choice: 'auto' } : { kind: 'keepControl' })}
              >
                由游戏自动决定
              </Switch>
            </div>
            <div className={signal.auto ? 'jp-control is-auto' : 'jp-control'}>
              <Segmented
                items={CONTROL_ITEMS.map((c) => {
                  const problem = c.value === 'signal' && signal.mode !== 'signal' ? signal.signalProblem : null;
                  return {
                    value: c.value,
                    label: c.label,
                    title: problem ?? (live !== null && signal.auto ? `开着自动；点它关掉自动，固定为${c.label}` : c.title),
                    disabled: live === null || problem !== null,
                  };
                })}
                value={signal.mode}
                onChange={(choice) => app.editSignal({ kind: 'control', choice })}
              />
            </div>
            {signal.plan && <PlanSummary plan={signal.plan} />}
            {controlNote && <div className="jp-note">{controlNote}</div>}
          </>
        )}

        {join && (
          <>
            <GroupTitle>主辅路接法</GroupTitle>
            <Segmented
              items={join.options.map((o) => ({
                value: o.kind,
                label: joinKindLabel(o.kind),
                disabled: !o.enabled && !o.current,
                title: o.current ? (join.reason ?? undefined) : (o.reason ?? o.cost),
              }))}
              value={join.current}
              onChange={(kind) => kind !== join.current && app.setJoinMode(kind)}
            />
          </>
        )}

        <GroupTitle>操作</GroupTitle>
        <div className="jp-actions">
          {signal?.plan && (
            <Button selected={stage === 'signal'} onClick={toggle('signal')}>
              调红绿灯时间
            </Button>
          )}
          {ACTIONS.map((a) => (
            <Button key={a.id} selected={stage === a.id} onClick={toggle(a.id)}>
              {a.label}
            </Button>
          ))}
        </div>
        <div className="jp-roundabout">
          {askingRoundabout ? (
            <div className="jp-confirm">
              <div>
                改建为环岛会拆掉这个路口重新建，中心岛半径 {roundabout.radius} m、环道 {roundabout.lanes} 车道（取环岛工具里的设置），建好可以一步撤销。
              </div>
              <div className="jp-confirm-actions">
                <Button onClick={() => setAskingFor(null)}>取消</Button>
                <Button
                  kind="danger"
                  selected
                  onClick={() => {
                    setAskingFor(null);
                    app.convertToRoundabout();
                  }}
                >
                  改建
                </Button>
              </div>
            </div>
          ) : (
            <Button kind="text" onClick={() => setAskingFor(nodeId ?? null)}>
              改建为环岛…
            </Button>
          )}
        </div>

        {live && !live.plan && (
          <>
            <GroupTitle>各进口让行标志</GroupTitle>
            <div className="tongtu-traffic-edit">
              {live.pedestrians && <PedestrianRow info={live.pedestrians} nodeId={live.nodeId} />}
              <SignsEditor app={app} signal={live} />
            </div>
          </>
        )}
        {stage === 'signal' && signal?.plan && (
          <div className="tongtu-traffic-edit">
            {signal.pedestrians && <PedestrianRow info={signal.pedestrians} nodeId={signal.nodeId} />}
            <SignalPlanEditor app={app} signal={signal} plan={signal.plan} />
          </div>
        )}
      </Panel>
    </div>
  );
}

function PlanSummary({ plan }: { plan: SignalPlanInfo }) {
  const phases = PHASE_COUNT_NAMES[plan.phases.length] ?? String(plan.phases.length);
  const line = `${phases}相位 · ${plan.actuated ? `最长周期 ${plan.cycle} s · 感应控制` : `周期 ${plan.cycle} s`}`;
  return (
    <div className="jp-plan">
      <div className="jp-plan-line">{line}</div>
      <div className="jp-plan-strip" aria-hidden title="一个周期里各相位绿灯、黄灯、全红占的比例">
        {plan.phases.map((p, i) => (
          <Fragment key={i}>
            <i className="jp-plan-green" style={{ flexGrow: p.green }} />
            <i className="jp-plan-yellow" style={{ flexGrow: plan.yellow }} />
            <i className="jp-plan-allred" style={{ flexGrow: plan.allRed }} />
          </Fragment>
        ))}
      </div>
    </div>
  );
}

function Queues({ approaches }: { approaches: JunctionStatsPanel['approaches'] }) {
  const full = Math.max(BAR_FULL, ...approaches.map((a) => a.queueLength));
  return (
    <div className="jp-queues">
      {approaches.map((a) => (
        <div key={`${a.segment}-${a.direction}`} className={`jp-queue${a.worst ? ' is-worst' : ''}`}>
          <span className="jp-queue-name">{a.name}</span>
          <span className="jp-bar">
            <i style={{ width: `${(a.queueLength / full) * 100}%` }} />
          </span>
          <span className="jp-queue-value">{a.queueCount === 0 ? '无排队' : `${a.queueCount} 辆 · ${distanceText(a.queueLength)}`}</span>
        </div>
      ))}
    </div>
  );
}
