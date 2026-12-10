import type { AppApi } from '../app/AppApi';
import { levelStyle } from '../app/junctionLevels';
import type { JunctionPanel as JunctionStatsPanel } from '../app/roadAnalysisPanel';
import { joinKindLabel } from '../core/network/joinMode';
import type { ControlMode } from '../tools/signalEditTypes';
import { Button, Card, GroupTitle, Panel, Segmented } from './components';
import { PedestrianRow, SignsEditor } from './SignalPanel';
import { SignalPlanEditor } from './SignalPlanEditor';
import { blurAfter } from './signalWidgets';
import { useUiStore } from './store';
import { distanceText, hexColor } from './trafficFormat';
import { junctionVerdict } from './junctionVerdict';
import './junction-panel.css';

/** 排队条的满格长度（米）：最长的进口不到这么长时按它算，免得一两辆车就拉满。 */
const BAR_FULL = 40;

const CONTROL_ITEMS: { value: ControlMode; label: string; title: string }[] = [
  { value: 'signal', label: '信号', title: '装信号灯，按相位放行' },
  { value: 'allYield', label: '让行', title: '每个进口都设减速让行标志' },
  { value: 'priority', label: '主路优先', title: '主路进口不设标志，其余进口减速让行' },
  { value: 'none', label: '无控制', title: '不设标志，先到先走' },
];

/** 点路口的操作入口：id 是 EditTool 的分组。 */
const ACTIONS: { id: string; label: string }[] = [
  { id: 'lanes', label: '改车道方向' },
  { id: 'zone', label: '待转区' },
  { id: 'crosswalk', label: '人行横道' },
  { id: 'uturn', label: '允许掉头' },
];

/**
 * 编辑模式选中路口后的右侧面板（docs/design/ui-components.md"面板结构"）：先给结论（路况、各进口排队），
 * 再给管制方式和操作入口；改红绿灯时间的配时编辑器在"调红绿灯时间"点开后接在下面，时间条仍在屏幕下方。
 * 打开车道连接、人行横道等分组时地图上操作，信号数据不再推送，这时面板不显示管制方式。
 */
export function JunctionPanel({ app }: { app: AppApi }) {
  const stage = useUiStore((s) => s.radial.stage);
  const join = useUiStore((s) => s.radial.join);
  const edit = useUiStore((s) => s.junctionEdit);
  const delay = useUiStore((s) => s.junctionDelay);
  const analysis = useUiStore((s) => s.roadAnalysis);
  const signal = edit.signal;
  const nodeId = (signal ?? edit.junction ?? edit.marks)?.nodeId;
  const stats = analysis?.kind === 'junction' && analysis.node === nodeId ? analysis : null;
  const seconds = delay && delay.node === nodeId ? delay.seconds : null;
  const verdict = junctionVerdict(stats?.approaches ?? [], seconds);
  const level = levelStyle(verdict.level);
  const count = stats?.approaches.length ?? signal?.approaches.length;
  const kind = signal === null ? '路口' : signal.mode === 'signal' ? '信号路口' : '无信号路口';
  const subtitle = [kind, count === undefined ? null : `${count} 个进口`, join ? joinKindLabel(join.current) : null].filter(Boolean).join(' · ');
  const toggle = (id: string) => blurAfter(() => app.setRadialGroup(stage === id ? null : id));

  return (
    <div className="ui-scope junction-panel">
      <Panel title="路口" subtitle={subtitle} onClose={() => app.closeEditSelection()}>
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
            <div className="jp-control">
              <Segmented
                items={CONTROL_ITEMS.map((c) => ({
                  value: c.value,
                  label: c.label,
                  title: c.value === 'signal' && signal.mode !== 'signal' && signal.signalProblem ? signal.signalProblem : c.title,
                  disabled: c.value === 'signal' && signal.mode !== 'signal' && signal.signalProblem !== null,
                }))}
                value={signal.mode}
                onChange={(choice) => app.editSignal({ kind: 'control', choice })}
              />
              {signal.auto ? (
                <span className="jp-note" title="次干路及以上的道路相交时装信号灯并自动配时">自动</span>
              ) : (
                <Button kind="text" onClick={() => app.editSignal({ kind: 'control', choice: 'auto' })}>
                  恢复自动
                </Button>
              )}
            </div>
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
            <Button kind="primary" selected={stage === 'signal'} onClick={toggle('signal')}>
              调红绿灯时间
            </Button>
          )}
          {ACTIONS.map((a) => (
            <Button key={a.id} selected={stage === a.id} onClick={toggle(a.id)}>
              {a.label}
            </Button>
          ))}
          <Button title="以这个路口为圆心建环岛，半径和车道数用环岛工具里的设置" onClick={() => app.convertToRoundabout()}>
            改建为环岛
          </Button>
        </div>

        {signal && !signal.plan && (
          <>
            <GroupTitle>各进口让行标志</GroupTitle>
            <div className="tongtu-traffic-edit tongtu-signal">
              {signal.pedestrians && <PedestrianRow info={signal.pedestrians} nodeId={signal.nodeId} />}
              <SignsEditor app={app} signal={signal} />
            </div>
          </>
        )}
        {stage === 'signal' && signal?.plan && (
          <div className="tongtu-traffic-edit tongtu-signal">
            {signal.pedestrians && <PedestrianRow info={signal.pedestrians} nodeId={signal.nodeId} />}
            <SignalPlanEditor app={app} signal={signal} plan={signal.plan} />
          </div>
        )}
      </Panel>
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
