import type { AppApi } from '../app/AppApi';
import { SIGNAL_ALL_RED_MAX, SIGNAL_ALL_RED_MIN, SIGNAL_GREEN_MAX, SIGNAL_GREEN_MIN, SIGNAL_YELLOW_MAX, SIGNAL_YELLOW_MIN } from '../core/network/signals';
import type { SignalEditInfo, SignalPhaseRow, SignalPlanInfo } from '../tools/signalEditTypes';
import { SignalTimeline } from './SignalTimeline';
import { GatedButton, SecondsStepper, TURN_GLYPHS, blurAfter } from './signalWidgets';

// 信号灯的配时编辑器（docs/modules/traffic-edit.md"信号与让行页"）。从上到下按"先看懂、再修改"排：时间条（配时概览）、模板、
// 相位表、进口设置、感应控制和相位差；时间条和相位表在矮窗口里也不用滚动就看得到。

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
    <>
      <SignalTimeline plan={plan} />
      <PedestrianNotes plan={plan} />
      <div className="tongtu-signal-templates">
        <span className="tongtu-traffic-note">模板</span>
        {plan.templates.map((t) => (
          <GatedButton key={t.kind} className="tongtu-speed-option" blocked={t.problem} onClick={() => edit({ kind: 'template', template: t.kind })}>
            {t.label}
          </GatedButton>
        ))}
      </div>
      <div className="tongtu-phases">
        {plan.phases.map((p, i) => (
          <PhaseCard key={i} app={app} index={i} count={plan.phases.length} phase={p} />
        ))}
      </div>
      <div className="tongtu-phase-foot">
        <button type="button" className="tongtu-btn tongtu-btn-small" onClick={blurAfter(() => edit({ kind: 'addPhase' }))}>
          ＋ 加一个相位
        </button>
        {plan.pedestrians.length > 0 && (
          <button
            type="button"
            className="tongtu-btn tongtu-btn-small"
            title="各方向行人同时过街，机动车全部红灯（不受灯控的右转让行）"
            onClick={blurAfter(() => edit({ kind: 'addWalkPhase' }))}
          >
            ＋ 行人专用相位
          </button>
        )}
        <span className="tongtu-traffic-note">点箭头切换这个相位放行的流向；灰色表示会冲突，悬停查看原因</span>
      </div>
      <ApproachTable app={app} signal={signal} />
      <div className="tongtu-traffic-row tongtu-signal-extra">
        <span className="tongtu-toggles">
          <GatedButton
            className={plan.actuated ? 'tongtu-toggle on' : 'tongtu-toggle'}
            blocked={null}
            pressed={plan.actuated}
            title="有车才放行、按来车延长绿灯；不参与绿波"
            onClick={() => edit({ kind: 'actuated', on: !plan.actuated })}
          >
            感应控制
          </GatedButton>
        </span>
        <div className="tongtu-elev-row">
          <span>黄灯</span>
          <SecondsStepper value={plan.yellow} step={1} min={SIGNAL_YELLOW_MIN} max={SIGNAL_YELLOW_MAX} label="黄灯" onChange={(d) => edit({ kind: 'yellow', delta: d })} />
        </div>
        <div className="tongtu-elev-row">
          <span>全红</span>
          <SecondsStepper value={plan.allRed} step={1} min={SIGNAL_ALL_RED_MIN} max={SIGNAL_ALL_RED_MAX} label="全红" onChange={(d) => edit({ kind: 'allRed', delta: d })} />
        </div>
        <div className="tongtu-elev-row">
          <span>相位差</span>
          <SecondsStepper
            value={plan.offset}
            step={OFFSET_STEP}
            min={-Infinity}
            max={Infinity}
            label="相位差"
            disabledReason={plan.actuated ? '感应控制不用相位差' : null}
            onChange={(d) => edit({ kind: 'offset', delta: d })}
          />
        </div>
      </div>
    </>
  );
}

/** 行人绿灯不足、行人红灯太长的提示：只提示，方案照常生效。 */
function PedestrianNotes({ plan }: { plan: SignalPlanInfo }) {
  const notes = plan.pedestrians.flatMap((r) => [r.short, r.longRed].filter((x) => x !== null).map((x) => `行人 ${r.name}：${x}`));
  if (notes.length === 0) return null;
  return (
    <ul className="tongtu-ped-notes">
      {notes.map((n) => (
        <li key={n}>{n}</li>
      ))}
    </ul>
  );
}

/** 进口设置：一行一个进口，三列开关。 */
function ApproachTable({ app, signal }: { app: AppApi; signal: SignalEditInfo }) {
  const edit = app.editSignal.bind(app);
  return (
    <div className="tongtu-approach-table" role="table" aria-label="进口设置">
      <div className="head" role="row">
        <span role="columnheader">进口</span>
        <span role="columnheader">右转受灯控</span>
        <span role="columnheader">左转待转区</span>
        <span role="columnheader">直行待行区</span>
      </div>
      {signal.approaches.map((a) => (
        <div key={a.segmentId} role="row">
          <span role="cell">{a.name}</span>
          <span role="cell">
            <GatedButton
              className={a.controlledRight ? 'tongtu-switch on' : 'tongtu-switch'}
              blocked={a.rightProblem}
              pressed={a.controlledRight}
              label={`${a.name}右转受灯控`}
              title="打开后右转跟随灯色；关闭时红灯也能右转，让行通过"
              onClick={() => edit({ kind: 'controlledRight', approach: a.segmentId, on: !a.controlledRight })}
            >
              <i />
            </GatedButton>
          </span>
          <span role="cell">
            <GatedButton
              className={a.waitingZone ? 'tongtu-switch on' : 'tongtu-switch'}
              blocked={a.waitingProblem}
              pressed={a.waitingZone}
              label={`${a.name}左转待转区`}
              title={a.waitingNote ?? '直行绿灯时左转车先驶入待转区等候'}
              onClick={() => edit({ kind: 'waitingZone', approach: a.segmentId, on: !a.waitingZone })}
            >
              <i />
            </GatedButton>
          </span>
          <span role="cell">
            <GatedButton
              className={a.straightZone ? 'tongtu-switch on' : 'tongtu-switch'}
              blocked={a.straightProblem}
              pressed={a.straightZone}
              label={`${a.name}直行待行区`}
              title={a.straightNote ?? '横向左转绿灯时直行车先驶入待行区等候，路口的信息牌亮"直行进入待行区"'}
              onClick={() => edit({ kind: 'straightWaitingZone', approach: a.segmentId, on: !a.straightZone })}
            >
              <i />
            </GatedButton>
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
    <SecondsStepper
      value={phase.green}
      step={GREEN_STEP}
      min={SIGNAL_GREEN_MIN}
      max={SIGNAL_GREEN_MAX}
      label={`相位 ${i + 1} ${phase.minGreen === null ? '绿灯' : '最长绿灯'}`}
      onChange={(d) => edit({ kind: 'green', phase: i, delta: d })}
    />
  );
  return (
    <div className="tongtu-phase">
      <span className="tongtu-phase-no" title={`相位 ${i + 1}`}>
        {i + 1}
      </span>
      {phase.minGreen === null ? (
        green
      ) : (
        <span className="tongtu-phase-greens">
          <span className="tongtu-traffic-note">最长</span>
          {green}
          <span className="tongtu-traffic-note">最短</span>
          <SecondsStepper
            value={phase.minGreen}
            step={GREEN_STEP}
            min={SIGNAL_GREEN_MIN}
            max={phase.green}
            label={`相位 ${i + 1} 最短绿灯`}
            onChange={(d) => edit({ kind: 'minGreen', phase: i, delta: d })}
          />
        </span>
      )}
      {phase.walkOnly && <span className="tongtu-phase-walk">行人专用</span>}
      <span className="tongtu-phase-moves">
        {phase.approaches.map((a) => (
          <span key={a.segmentId} className="tongtu-phase-approach">
            <span className="tongtu-phase-approach-name">{a.label}</span>
            {a.cells.map((c) => (
              <GatedButton
                key={`${c.from}>${c.to}`}
                className={c.on ? `tongtu-arrow on ${c.turn}` : `tongtu-arrow ${c.turn}`}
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
      <span className="tongtu-phase-tools">
        <button type="button" className="tongtu-step" title="上移" aria-label={`相位 ${i + 1} 上移`} disabled={i === 0} onClick={blurAfter(() => edit({ kind: 'movePhase', phase: i, delta: -1 }))}>
          ▲
        </button>
        <button
          type="button"
          className="tongtu-step"
          title="下移"
          aria-label={`相位 ${i + 1} 下移`}
          disabled={i === count - 1}
          onClick={blurAfter(() => edit({ kind: 'movePhase', phase: i, delta: 1 }))}
        >
          ▼
        </button>
        <GatedButton className="tongtu-step" blocked={phase.deleteProblem} title="删除这个相位" label={`删除相位 ${i + 1}`} onClick={() => edit({ kind: 'deletePhase', phase: i })}>
          ✕
        </GatedButton>
      </span>
    </div>
  );
}
