import type { AppApi } from '../app/AppApi';
import { SIGNAL_GREEN_MAX, SIGNAL_GREEN_MIN } from '../core/network/signals';
import type { SignalEditInfo, SignalPhaseRow, SignalPlanInfo } from '../tools/signalEditTypes';
import { Button, Stepper, Switch } from './components';
import { GatedButton, TURN_GLYPHS } from './signalWidgets';
import './panels.css';
import './signal.css';

// 信号灯的配时编辑器（docs/modules/traffic-edit.md"信号与让行页"）：模板、相位表、进口设置、感应控制和相位差。
// 时间条（周期、黄灯、全红在条上拖）不在这里，单独放在屏幕下方（SignalTimeline）。

const GREEN_STEP = 5;
const OFFSET_STEP = 5;

interface Props {
  readonly app: AppApi;
  readonly signal: SignalEditInfo;
  readonly plan: SignalPlanInfo;
}

export function SignalPlanEditor({ app, signal, plan }: Props) {
  const edit = app.editSignal.bind(app);
  return (
    <div className="panel-stack">
      <PedestrianNotes plan={plan} />
      <div className="signal-templates">
        <span className="row-label">模板</span>
        {plan.templates.map((t) => (
          <Button key={t.kind} blocked={t.problem ?? undefined} onClick={() => edit({ kind: 'template', template: t.kind })}>
            {t.label}
          </Button>
        ))}
      </div>
      <div className="phases">
        {plan.phases.map((p, i) => (
          <PhaseCard key={i} app={app} index={i} count={plan.phases.length} phase={p} />
        ))}
      </div>
      <div className="panel-actions">
        <Button onClick={() => edit({ kind: 'addPhase' })}>＋ 加一个相位</Button>
        {plan.pedestrians.length > 0 && (
          <Button title="各方向行人同时过街，机动车全部红灯（不受灯控的右转让行）" onClick={() => edit({ kind: 'addWalkPhase' })}>
            ＋ 行人专用相位
          </Button>
        )}
        <span className="panel-note">点箭头切换这个相位放行的流向；灰色表示会冲突，悬停查看原因</span>
      </div>
      <ApproachTable app={app} signal={signal} />
      <div className="signal-extra">
        <Switch on={plan.actuated} onChange={(on) => edit({ kind: 'actuated', on })} title="有车才放行、按来车延长绿灯；不参与绿波">
          感应控制
        </Switch>
        <div className="panel-row">
          <span className="row-label">相位差</span>
          <Stepper
            text={`${plan.offset} s`}
            title={plan.actuated ? '感应控制不用相位差' : '相位差'}
            disabled={plan.actuated}
            minusLabel="相位差减少"
            plusLabel="相位差增加"
            onMinus={() => edit({ kind: 'offset', delta: -OFFSET_STEP })}
            onPlus={() => edit({ kind: 'offset', delta: OFFSET_STEP })}
          />
        </div>
      </div>
    </div>
  );
}

/** 行人绿灯不足、行人红灯太长的提示：只提示，方案照常生效。 */
function PedestrianNotes({ plan }: { plan: SignalPlanInfo }) {
  const notes = plan.pedestrians.flatMap((r) => [r.short, r.longRed].filter((x) => x !== null).map((x) => `行人 ${r.name}：${x}`));
  if (notes.length === 0) return null;
  return (
    <ul className="ped-notes">
      {notes.map((n) => (
        <li key={n}>{n}</li>
      ))}
    </ul>
  );
}

/** 进口设置：一行一个进口，右转受灯控开关（待转区、待行区在地图上点）。 */
function ApproachTable({ app, signal }: { app: AppApi; signal: SignalEditInfo }) {
  const edit = app.editSignal.bind(app);
  return (
    <div className="approach-table" role="table" aria-label="进口设置">
      <div className="head" role="row">
        <span role="columnheader">进口</span>
        <span role="columnheader">右转受灯控</span>
      </div>
      {signal.approaches.map((a) => (
        <div key={a.segmentId} role="row">
          <span role="cell">{a.name}</span>
          <span role="cell">
            <Switch
              on={a.controlledRight}
              blocked={a.rightProblem ?? undefined}
              aria-label={`${a.name}右转受灯控`}
              title="打开后右转跟随灯色；关闭时红灯也能右转，让行通过"
              onChange={(on) => edit({ kind: 'controlledRight', approach: a.segmentId, on })}
            />
          </span>
        </div>
      ))}
    </div>
  );
}

/** 一个相位一行：序号、绿灯、各进口的箭头、上移 / 下移 / 删除；放不下时箭头换到第二行。 */
function PhaseCard(props: { app: AppApi; index: number; count: number; phase: SignalPhaseRow }) {
  const { app, index: i, count, phase } = props;
  const edit = app.editSignal.bind(app);
  const green = (
    <Stepper
      text={`${phase.green} s`}
      title={phase.minGreen === null ? '绿灯时长' : '最长绿灯'}
      minusDisabled={phase.green <= SIGNAL_GREEN_MIN}
      plusDisabled={phase.green >= SIGNAL_GREEN_MAX}
      minusLabel={`相位 ${i + 1} ${phase.minGreen === null ? '绿灯' : '最长绿灯'}减少`}
      plusLabel={`相位 ${i + 1} ${phase.minGreen === null ? '绿灯' : '最长绿灯'}增加`}
      onMinus={() => edit({ kind: 'green', phase: i, delta: -GREEN_STEP })}
      onPlus={() => edit({ kind: 'green', phase: i, delta: GREEN_STEP })}
    />
  );
  return (
    <div className="phase">
      <span className="phase-no" title={`相位 ${i + 1}`}>
        {i + 1}
      </span>
      {phase.minGreen === null ? (
        green
      ) : (
        <span className="phase-greens">
          <span className="panel-note">最长</span>
          {green}
          <span className="panel-note">最短</span>
          <Stepper
            text={`${phase.minGreen} s`}
            title="最短绿灯"
            minusDisabled={phase.minGreen <= SIGNAL_GREEN_MIN}
            plusDisabled={phase.minGreen >= phase.green}
            minusLabel={`相位 ${i + 1} 最短绿灯减少`}
            plusLabel={`相位 ${i + 1} 最短绿灯增加`}
            onMinus={() => edit({ kind: 'minGreen', phase: i, delta: -GREEN_STEP })}
            onPlus={() => edit({ kind: 'minGreen', phase: i, delta: GREEN_STEP })}
          />
        </span>
      )}
      {phase.walkOnly && <span className="phase-walk">行人专用</span>}
      <span className="phase-moves">
        {phase.approaches.map((a) => (
          <span key={a.segmentId} className="phase-approach">
            <span className="phase-approach-name">{a.label}</span>
            {a.cells.map((c) => (
              <GatedButton
                key={`${c.from}>${c.to}`}
                className={c.on ? `phase-arrow on ${c.turn}` : `phase-arrow ${c.turn}`}
                blocked={c.blocked}
                pressed={c.on}
                title={c.name}
                label={c.name}
                onClick={() => edit({ kind: 'movement', phase: i, from: c.from, to: c.to })}
              >
                {TURN_GLYPHS[c.turn]}
              </GatedButton>
            ))}
          </span>
        ))}
      </span>
      <span className="phase-tools">
        <Button kind="text" iconOnly title="上移" aria-label={`相位 ${i + 1} 上移`} disabled={i === 0} onClick={() => edit({ kind: 'movePhase', phase: i, delta: -1 })}>
          ▲
        </Button>
        <Button kind="text" iconOnly title="下移" aria-label={`相位 ${i + 1} 下移`} disabled={i === count - 1} onClick={() => edit({ kind: 'movePhase', phase: i, delta: 1 })}>
          ▼
        </Button>
        <Button
          kind="text"
          iconOnly
          title="删除这个相位"
          aria-label={`删除相位 ${i + 1}`}
          blocked={phase.deleteProblem ?? undefined}
          onClick={() => edit({ kind: 'deletePhase', phase: i })}
        >
          ✕
        </Button>
      </span>
    </div>
  );
}
