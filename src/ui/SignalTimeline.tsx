import { SIGNAL_ALL_RED, SIGNAL_YELLOW } from '../core/network/signals';
import type { SignalPedestrianRow, SignalPlanInfo } from '../tools/signalEditTypes';
import { useUiStore } from './store';
import { TURN_GLYPHS } from './signalWidgets';

// 配时时间条（docs/modules/traffic-edit.md"信号与让行页"），也是配时编辑器顶部的概览：第一行说明是自动配时还是自定义配时和周期；
// 一个周期一条横条，按相位分段画绿、黄、全红；下面每个受灯控的流向一行画自己的绿灯时段，再下面每条横道一行行人灯
// （绿、绿闪，其余是红）；竖线是现在走到周期的哪里。

const pct = (t: number, cycle: number) => `${(t / cycle) * 100}%`;

export function SignalTimeline({ plan }: { plan: SignalPlanInfo }) {
  const cursor = useUiStore((s) => s.signalCursor);
  const cycle = plan.cycle;
  if (cycle <= 0) return null;
  const starts: number[] = [];
  let t = 0;
  for (const p of plan.phases) {
    starts.push(t);
    t += p.green + SIGNAL_YELLOW + SIGNAL_ALL_RED;
  }
  const cursorLeft = cursor === null ? null : pct(Math.min(Math.max(cursor, 0), cycle), cycle);
  const kind = plan.autoPlan ? '自动配时' : '自定义配时';
  const period = plan.actuated ? `最长周期 ${cycle} s（感应控制按来车缩短）` : `周期 ${cycle} s`;
  return (
    <div className="tongtu-timeline">
      <div className="tongtu-timeline-caption">
        {kind} · {period}
        {plan.autoPlan && '（改动后存为自定义方案）'}
      </div>
      <div className="tongtu-timeline-row">
        <span className="tongtu-timeline-label">相位</span>
        <div className="tongtu-timeline-track">
          {plan.phases.map((p, i) => (
            <span key={i}>
              <i className="green" style={{ left: pct(starts[i]!, cycle), width: pct(p.green, cycle) }}>
                {i + 1}
              </i>
              <i className="yellow" style={{ left: pct(starts[i]! + p.green, cycle), width: pct(SIGNAL_YELLOW, cycle) }} />
              <i className="allred" style={{ left: pct(starts[i]! + p.green + SIGNAL_YELLOW, cycle), width: pct(SIGNAL_ALL_RED, cycle) }} />
            </span>
          ))}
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
                <i className="green" style={{ left: pct(starts[i]!, cycle), width: pct(plan.phases[i]!.green, cycle) }} />
                <i className="yellow" style={{ left: pct(starts[i]! + plan.phases[i]!.green, cycle), width: pct(SIGNAL_YELLOW, cycle) }} />
              </span>
            ))}
            {row.phases.length === 0 && <em>没有绿灯</em>}
            {cursorLeft && <b className="tongtu-timeline-cursor" style={{ left: cursorLeft }} />}
          </div>
        </div>
      ))}
      {plan.pedestrians.map((row) => (
        <PedestrianTrack key={row.name} row={row} cycle={cycle} cursorLeft={cursorLeft} />
      ))}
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
