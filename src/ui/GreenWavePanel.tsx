import type { AppApi } from '../app/AppApi';
import type { GreenWaveInfo } from '../tools/greenWaveInfo';
import { Button, Stepper } from './components';
import { GreenWaveDiagram } from './GreenWaveDiagram';
import './panels.css';
import './signal.css';

// 信号模式里的绿波工具（docs/modules/green-wave.md"绿波工具"）。标题和外框由 TrafficSubPanel 给，
// 这里只有内容：车速和操作、说明、时距图在前，矮窗口里不用滚动就看得到完整的时距图，各路口的相位差在最后。

const SPEED_STEP = 5;
const OFFSET_STEP = 1;

export function GreenWavePanel({ app, wave }: { app: AppApi; wave: GreenWaveInfo }) {
  const edit = app.editGreenWave.bind(app);
  const rows = wave.diagram?.rows;
  const n = wave.nodeIds.length;
  const actuated = rows?.some((r) => r.actuated);
  const note =
    wave.problem ??
    `${wave.editing ? '更新这条绿波：' : ''}从第 1 个路口往第 ${n} 个路口协调：取最长周期，按车速推算相位差${actuated ? '；感应控制的路口改为定时控制' : ''}`;
  return (
    <div className="wave-body">
      <div className="panel-row">
        <span className="row-label">车速</span>
        <Stepper
          text={`${wave.speedKmh} km/h`}
          title="绿波车速"
          minusDisabled={wave.speedKmh <= wave.speedMin}
          plusDisabled={wave.speedKmh >= wave.speedMax}
          minusLabel="绿波车速减少"
          plusLabel="绿波车速增加"
          onMinus={() => edit({ kind: 'speed', delta: -SPEED_STEP })}
          onPlus={() => edit({ kind: 'speed', delta: SPEED_STEP })}
        />
      </div>
      <div className="panel-actions">
        <Button disabled={n === 0} onClick={() => edit({ kind: 'removeLast' })}>
          去掉最后一个
        </Button>
        <Button disabled={n === 0} onClick={() => edit({ kind: 'clear' })}>
          清空
        </Button>
        <Button kind="primary" blocked={wave.problem ?? undefined} onClick={() => edit({ kind: 'generate' })}>
          {wave.editing ? '更新绿波' : '生成绿波'}
        </Button>
      </div>
      {/* 不到 2 个路口时 problem 是下一步怎么点，不是错误 */}
      <div className={n >= 2 && wave.problem ? 'panel-note panel-warn' : 'panel-note'}>{note}</div>
      {wave.diagram && (
        <>
          <GreenWaveDiagram diagram={wave.diagram} />
          <div className="wave-legend">
            <i className="swatch green" />
            沿绿波方向直行的绿灯
            <i className="swatch band" />
            车速 {wave.speedKmh} km/h 的绿波带
          </div>
        </>
      )}
      {rows && (
        <div className="wave-stops">
          {rows.map((r, i) => (
            <div key={r.nodeId} className="wave-stop">
              <span className="phase-no">{i + 1}</span>
              <span className="panel-note wave-where">
                {Math.round(r.distance)} m · 周期 {r.cycle} s{r.actuated ? ' · 感应控制' : ''}
              </span>
              <span className="panel-note">相位差</span>
              <Stepper
                text={`${r.offset} s`}
                title={`第 ${i + 1} 个路口相位差`}
                minusLabel={`第 ${i + 1} 个路口相位差减少`}
                plusLabel={`第 ${i + 1} 个路口相位差增加`}
                onMinus={() => edit({ kind: 'offset', index: i, delta: -OFFSET_STEP })}
                onPlus={() => edit({ kind: 'offset', index: i, delta: OFFSET_STEP })}
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
