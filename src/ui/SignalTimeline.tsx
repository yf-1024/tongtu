import { useRef, useState } from 'react';
import type { AppApi } from '../app/AppApi';
import { SIGNAL_GREEN_MAX, SIGNAL_GREEN_MIN } from '../core/network/signals';
import type { SignalPedestrianRow, SignalPlanInfo } from '../tools/signalEditTypes';
import { useUiStore } from './store';
import { TURN_GLYPHS } from './signalWidgets';

// 配时时间条（docs/modules/traffic-edit.md"信号与让行页"），也是配时编辑器顶部的概览：第一行说明是自动配时还是自定义配时和周期；
// 一个周期一条横条，按相位分段画绿、黄、全红；下面每个受灯控的流向一行画自己的绿灯时段，再下面每条横道一行行人灯
// （绿、绿闪，其余是红）；竖线是现在走到周期的哪里。

const pct = (t: number, cycle: number) => `${(t / cycle) * 100}%`;

/** 拖分界线时，分界线两侧相位的绿灯各自最多能变多少秒：[最多往左挪, 最多往右挪]。 */
function dragRange(plan: SignalPlanInfo, i: number): [number, number] {
  const a = plan.phases[i]!.green;
  const b = plan.phases[i + 1]!.green;
  return [Math.max(SIGNAL_GREEN_MIN - a, b - SIGNAL_GREEN_MAX), Math.min(SIGNAL_GREEN_MAX - a, b - SIGNAL_GREEN_MIN)];
}

/**
 * 时间条（地图上的信号时间条）：相位行的每一段是一个相位，点一段在地图上亮出它放行的流向；
 * 相邻两段之间的分界线可以拖，前一个相位的绿灯加几秒、后一个减几秒，周期不变，松手时提交，一次是一条撤销记录。
 */
export function SignalTimeline({ app, plan, selected }: { app: AppApi; plan: SignalPlanInfo; selected: number | null }) {
  const cursor = useUiStore((s) => s.signalCursor);
  const track = useRef<HTMLDivElement>(null);
  /** 正在拖的分界线：左边相位的序号和已拖的秒数（整数，已限制在可拖范围内）。 */
  const [drag, setDrag] = useState<{ index: number; delta: number } | null>(null);
  const cycle = plan.cycle;
  if (cycle <= 0) return null;
  const greens = plan.phases.map((p, i) => p.green + (drag && i === drag.index ? drag.delta : 0) - (drag && i === drag.index + 1 ? drag.delta : 0));
  const starts: number[] = [];
  let t = 0;
  for (const g of greens) {
    starts.push(t);
    t += g + plan.yellow + plan.allRed;
  }
  const startDrag = (index: number) => (e: React.PointerEvent<HTMLElement>) => {
    const box = track.current;
    if (!box) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const x0 = e.clientX;
    const secondsPerPx = cycle / box.getBoundingClientRect().width;
    const [lo, hi] = dragRange(plan, index);
    let delta = 0;
    const move = (ev: PointerEvent) => {
      delta = Math.min(hi, Math.max(lo, Math.round((ev.clientX - x0) * secondsPerPx)));
      setDrag({ index, delta });
    };
    const end = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      setDrag(null);
      if (delta !== 0) app.editSignal({ kind: 'greenShift', phase: index, delta });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  };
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
        <div className="tongtu-timeline-track phases" ref={track}>
          {plan.phases.map((_, i) => (
            <span key={i}>
              <i
                className={i === selected ? 'green pick selected' : 'green pick'}
                style={{ left: pct(starts[i]!, cycle), width: pct(greens[i]!, cycle) }}
                title={`相位 ${i + 1}：绿灯 ${greens[i]} s · 点击在地图上亮出放行的流向`}
                onClick={() => app.selectSignalPhase(i)}
              >
                {i + 1} · {greens[i]}s
              </i>
              <i className="yellow" style={{ left: pct(starts[i]! + greens[i]!, cycle), width: pct(plan.yellow, cycle) }} />
              <i className="allred" style={{ left: pct(starts[i]! + greens[i]! + plan.yellow, cycle), width: pct(plan.allRed, cycle) }} />
              {i < plan.phases.length - 1 && (
                <b
                  className="tongtu-timeline-divider"
                  style={{ left: pct(starts[i + 1]!, cycle) }}
                  title="拖动改相位绿灯，周期不变"
                  onPointerDown={startDrag(i)}
                />
              )}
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
                <i className="green" style={{ left: pct(starts[i]!, cycle), width: pct(greens[i]!, cycle) }} />
                <i className="yellow" style={{ left: pct(starts[i]! + greens[i]!, cycle), width: pct(plan.yellow, cycle) }} />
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
