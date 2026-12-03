import { useRef, useState } from 'react';
import type { AppApi } from '../app/AppApi';
import { SIGNAL_ALL_RED_MAX, SIGNAL_ALL_RED_MIN, SIGNAL_GREEN_MAX, SIGNAL_GREEN_MIN, SIGNAL_YELLOW_MAX, SIGNAL_YELLOW_MIN } from '../core/network/signals';
import { scaleGreens } from '../tools/signalPlanEdit';
import type { SignalPedestrianRow, SignalPlanInfo } from '../tools/signalEditTypes';
import { useUiStore } from './store';
import { TURN_GLYPHS } from './signalWidgets';

// 配时时间条（docs/modules/traffic-edit.md"信号与让行页"），编辑模式选"信号与让行"并选信号后单独放在屏幕下方：第一行说明是自动配时还是自定义配时、周期、黄灯、全红；
// 一个周期一条横条，按相位分段画绿、黄、全红；下面每个受灯控的流向一行画自己的绿灯时段，再下面每条横道一行行人灯
// （绿、绿闪，其余是红）；竖线是现在走到周期的哪里。

const pct = (t: number, span: number) => `${(t / span) * 100}%`;

/** 正在拖的东西和已拖的秒数（整数，已限制在可拖范围内）：相位之间的分界线（index 是左边的相位）、黄灯、全红、条尾（周期）。 */
type Drag =
  | { readonly kind: 'shift'; readonly index: number; readonly delta: number }
  | { readonly kind: 'yellow' | 'allRed' | 'cycle'; readonly delta: number };

/** 拖分界线时，分界线两侧相位的绿灯各自最多能变多少秒：[最多往左挪, 最多往右挪]。 */
function shiftRange(plan: SignalPlanInfo, i: number): [number, number] {
  const a = plan.phases[i]!.green;
  const b = plan.phases[i + 1]!.green;
  return [Math.max(SIGNAL_GREEN_MIN - a, b - SIGNAL_GREEN_MAX), Math.min(SIGNAL_GREEN_MAX - a, b - SIGNAL_GREEN_MIN)];
}

function dragRange(plan: SignalPlanInfo, d: Drag): [number, number] {
  if (d.kind === 'shift') return shiftRange(plan, d.index);
  if (d.kind === 'yellow') return [SIGNAL_YELLOW_MIN - plan.yellow, SIGNAL_YELLOW_MAX - plan.yellow];
  if (d.kind === 'allRed') return [SIGNAL_ALL_RED_MIN - plan.allRed, SIGNAL_ALL_RED_MAX - plan.allRed];
  const total = plan.phases.reduce((a, p) => a + p.green, 0);
  return [plan.phases.length * SIGNAL_GREEN_MIN - total, plan.phases.length * SIGNAL_GREEN_MAX - total];
}

/** 拖动中的配时：各相位绿灯、黄灯、全红。 */
function preview(plan: SignalPlanInfo, d: Drag | null) {
  const greens = plan.phases.map((p) => p.green);
  if (d?.kind === 'shift') {
    greens[d.index]! += d.delta;
    greens[d.index + 1]! -= d.delta;
  }
  return {
    greens: d?.kind === 'cycle' ? scaleGreens(greens, d.delta) : greens,
    yellow: plan.yellow + (d?.kind === 'yellow' ? d.delta : 0),
    allRed: plan.allRed + (d?.kind === 'allRed' ? d.delta : 0),
  };
}

const ACTIONS = { yellow: 'yellow', allRed: 'allRed', cycle: 'cycle' } as const;

/**
 * 时间条（屏幕下方单独一条）：相位行的每一段是一个相位，点一段在地图上亮出它放行的流向。在条上直接拖：
 * 绿灯末端的分界线——前一个相位的绿灯加几秒、后一个减几秒，周期不变；黄灯块、全红块——改黄灯、全红（各相位共用）；
 * 条尾——改周期（各相位绿灯按比例缩放）。松手时提交，一次是一条撤销记录。
 */
export function SignalTimeline({ app, plan, selected }: { app: AppApi; plan: SignalPlanInfo; selected: number | null }) {
  const cursor = useUiStore((s) => s.signalCursor);
  const track = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  if (plan.cycle <= 0) return null;
  const { greens, yellow, allRed } = preview(plan, drag);
  const starts: number[] = [];
  let t = 0;
  for (const g of greens) {
    starts.push(t);
    t += g + yellow + allRed;
  }
  const cycle = t;
  // 拖长时整条按新周期缩放，拖短时保持原比例尺，条尾跟着光标
  const span = Math.max(plan.cycle, cycle);
  const startDrag = (base: Drag) => (e: React.PointerEvent<HTMLElement>) => {
    const box = track.current;
    if (!box) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    const secondsPerPx = plan.cycle / box.getBoundingClientRect().width;
    const [lo, hi] = dragRange(plan, base);
    let next: Drag = base;
    const move = (ev: PointerEvent) => {
      next = { ...base, delta: Math.min(hi, Math.max(lo, Math.round((ev.clientX - x0) * secondsPerPx))) };
      setDrag(next);
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      setDrag(null);
      if (next.delta === 0) return;
      if (next.kind === 'shift') app.editSignal({ kind: 'greenShift', phase: next.index, delta: next.delta });
      else app.editSignal({ kind: ACTIONS[next.kind], delta: next.delta });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };
  const cursorLeft = cursor === null || drag ? null : pct(Math.min(Math.max(cursor, 0), plan.cycle), span);
  const kind = plan.autoPlan ? '自动配时' : '自定义配时';
  const period = plan.actuated ? `最长周期 ${cycle} s（感应控制按来车缩短）` : `周期 ${cycle} s`;
  const beyond = cycle < span && <i className="beyond" style={{ left: pct(cycle, span), width: pct(span - cycle, span) }} />;
  return (
    <div className="tongtu-timeline">
      <div className="tongtu-timeline-caption">
        {kind} · {period} · 黄灯 {yellow} s · 全红 {allRed} s
        {plan.autoPlan && '（改动后存为自定义方案）'}
        <span className="tongtu-timeline-tip">拖绿灯末端改绿灯，拖黄色、红色块改黄灯、全红，拖条尾改周期</span>
      </div>
      <div className="tongtu-timeline-row">
        <span className="tongtu-timeline-label">相位</span>
        <div className="tongtu-timeline-track phases" ref={track}>
          {plan.phases.map((_, i) => {
            const g = greens[i]!;
            const s0 = starts[i]!;
            return (
              <span key={i}>
                <i
                  className={i === selected ? 'green pick selected' : 'green pick'}
                  style={{ left: pct(s0, span), width: pct(g, span) }}
                  title={`相位 ${i + 1}：绿灯 ${g} s · 点击在地图上亮出放行的流向`}
                  onClick={() => app.selectSignalPhase(i)}
                >
                  {i + 1} · {g}s
                </i>
                <i className="yellow" style={{ left: pct(s0 + g, span), width: pct(yellow, span) }} />
                <i className="allred" style={{ left: pct(s0 + g + yellow, span), width: pct(allRed, span) }} />
                <b
                  className="tongtu-timeline-grip"
                  style={{ left: pct(s0 + g + yellow / 2, span), width: pct(yellow, span) }}
                  title={`黄灯 ${yellow} s（各相位共用）· 左右拖动改黄灯`}
                  onPointerDown={startDrag({ kind: 'yellow', delta: 0 })}
                />
                <b
                  className="tongtu-timeline-grip"
                  style={{ left: pct(s0 + g + yellow + allRed / 2, span), width: pct(allRed, span) }}
                  title={`全红 ${allRed} s（各相位共用）· 左右拖动改全红`}
                  onPointerDown={startDrag({ kind: 'allRed', delta: 0 })}
                />
                {i < plan.phases.length - 1 && (
                  <b
                    className="tongtu-timeline-divider"
                    style={{ left: pct(s0 + g, span) }}
                    title="拖动改相位绿灯，周期不变"
                    onPointerDown={startDrag({ kind: 'shift', index: i, delta: 0 })}
                  />
                )}
              </span>
            );
          })}
          {beyond}
          <b className="tongtu-timeline-end" style={{ left: pct(cycle, span) }} title="拖动改周期，各相位绿灯按比例变" onPointerDown={startDrag({ kind: 'cycle', delta: 0 })} />
          {cursorLeft && <b className="tongtu-timeline-cursor" style={{ left: cursorLeft }} />}
        </div>
      </div>
      {plan.timeline.map((row) => (
        <div key={row.name} className="tongtu-timeline-row">
          <span className="tongtu-timeline-label" title={row.name}>
            {TURN_GLYPHS[row.turn]} {row.name}
          </span>
          <div className="tongtu-timeline-track movement">
            {row.phases.map((i) => (
              <span key={i}>
                <i className="green" style={{ left: pct(starts[i]!, span), width: pct(greens[i]!, span) }} />
                <i className="yellow" style={{ left: pct(starts[i]! + greens[i]!, span), width: pct(yellow, span) }} />
              </span>
            ))}
            {row.phases.length === 0 && <em>没有绿灯</em>}
            {beyond}
            {cursorLeft && <b className="tongtu-timeline-cursor" style={{ left: cursorLeft }} />}
          </div>
        </div>
      ))}
      {/* 拖动中行人灯按旧方案画不准，先藏起来；保留占位，时间条高度不变 */}
      <div style={{ display: 'contents', visibility: drag ? 'hidden' : undefined }}>
        {plan.pedestrians.map((row) => <PedestrianTrack key={row.name} row={row} cycle={plan.cycle} cursorLeft={cursorLeft} />)}
      </div>
      <div className="tongtu-timeline-row tongtu-timeline-scale">
        <span className="tongtu-timeline-label" />
        <div className="tongtu-timeline-track scale">
          <span>0</span>
          <span>{cycle} s</span>
        </div>
      </div>
    </div>
  );
}

/** 一段 [start, start + len) 画成一到两块：跨过周期末尾的部分从 0 接着画。 */
function wrapped(start: number, len: number, cycle: number): [number, number][] {
  const s = start % cycle;
  if (s + len <= cycle + 1e-9) return [[s, len]];
  return [
    [s, cycle - s],
    [0, s + len - cycle],
  ];
}

function PedestrianTrack({ row, cycle, cursorLeft }: { row: SignalPedestrianRow; cycle: number; cursorLeft: string | null }) {
  const note = [row.short, row.longRed].filter((x) => x !== null).join('；');
  return (
    <div className={row.short ? 'tongtu-timeline-row short' : 'tongtu-timeline-row'} title={note || undefined}>
      <span className="tongtu-timeline-label" title={`行人 ${row.name}：过街要 ${row.need} s`}>
        行人 {row.name} {row.need}s
      </span>
      <div className="tongtu-timeline-track movement walk">
        {row.windows.map((w, k) => (
          <span key={k}>
            {wrapped(w.start, w.green, cycle).map(([a, len], i) => (
              <i key={`g${i}`} className="green" style={{ left: pct(a, cycle), width: pct(len, cycle) }} />
            ))}
            {wrapped(w.start + w.green, w.flash, cycle).map(([a, len], i) => (
              <i key={`f${i}`} className="flash" style={{ left: pct(a, cycle), width: pct(len, cycle) }} />
            ))}
          </span>
        ))}
        {row.windows.length === 0 && <em>没有绿灯</em>}
        {cursorLeft && <b className="tongtu-timeline-cursor" style={{ left: cursorLeft }} />}
      </div>
    </div>
  );
}
