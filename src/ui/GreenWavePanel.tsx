import type { AppApi } from '../app/AppApi';
import type { GreenWaveInfo } from '../tools/greenWaveInfo';
import { GreenWaveDiagram } from './GreenWaveDiagram';
import { GatedButton, SecondsStepper, blurAfter } from './signalWidgets';

// 信号模式里的绿波工具（docs/modules/green-wave.md"绿波工具"）。标题行（含"完成"）固定在顶部，其余内容在下面滚动；
// 车速和操作按钮、说明、时距图在前，矮窗口里不用滚动就看得到完整的时距图，各路口的相位差在最后。

const SPEED_STEP = 5;
const OFFSET_STEP = 1;

export function GreenWavePanel({ app, wave }: { app: AppApi; wave: GreenWaveInfo }) {
  const edit = app.editGreenWave.bind(app);
  const rows = wave.diagram?.rows;
  const n = wave.nodeIds.length;
  const actuated = rows?.some((r) => r.actuated);
  const note =
    wave.problem ??
    `从第 1 个路口往第 ${n} 个路口协调：取最长周期，按车速推算相位差${actuated ? '；感应控制的路口改为定时控制' : ''}`;
  return (
    <div className="tongtu-traffic-edit tongtu-wave">
      <div className="tongtu-traffic-row tongtu-wave-head">
        <span>
          <b>绿波</b> · 已选 {n} 个路口
        </span>
        <button type="button" className="tongtu-btn tongtu-btn-small" onClick={blurAfter(() => edit({ kind: 'exit' }))}>
          完成
        </button>
      </div>
      <div className="tongtu-wave-body">
        <div className="tongtu-traffic-row">
          <span className="tongtu-elev-row">
            <span>车速</span>
            <SecondsStepper
              value={wave.speedKmh}
              step={SPEED_STEP}
              min={wave.speedMin}
              max={wave.speedMax}
              unit="km/h"
              label="绿波车速"
              onChange={(d) => edit({ kind: 'speed', delta: d })}
            />
          </span>
          <span className="tongtu-wave-actions">
            <button type="button" className="tongtu-btn tongtu-btn-small" disabled={n === 0} onClick={blurAfter(() => edit({ kind: 'removeLast' }))}>
              去掉最后一个
            </button>
            <button type="button" className="tongtu-btn tongtu-btn-small" disabled={n === 0} onClick={blurAfter(() => edit({ kind: 'clear' }))}>
              清空
            </button>
            <GatedButton className="tongtu-btn tongtu-btn-small primary" blocked={wave.problem} onClick={() => edit({ kind: 'generate' })}>
              生成绿波
            </GatedButton>
          </span>
        </div>
        {/* 不到 2 个路口时 problem 是下一步怎么点，不是错误 */}
        <div className={n >= 2 && wave.problem ? 'tongtu-traffic-note warn' : 'tongtu-traffic-note'}>{note}</div>
        {wave.diagram && (
          <>
            <GreenWaveDiagram diagram={wave.diagram} />
            <div className="tongtu-wave-legend">
              <i className="swatch green" />
              沿绿波方向直行的绿灯
              <i className="swatch band" />
              车速 {wave.speedKmh} km/h 的绿波带
            </div>
          </>
        )}
        {rows && (
          <div className="tongtu-wave-stops">
            {rows.map((r, i) => (
              <div key={r.nodeId} className="tongtu-wave-stop">
                <span className="tongtu-phase-no">{i + 1}</span>
                <span className="tongtu-traffic-note tongtu-wave-where">
                  {Math.round(r.distance)} m · 周期 {r.cycle} s{r.actuated ? ' · 感应控制' : ''}
                </span>
                <span className="tongtu-traffic-note">相位差</span>
                <SecondsStepper
                  value={r.offset}
                  step={OFFSET_STEP}
                  min={-Infinity}
                  max={Infinity}
                  label={`第 ${i + 1} 个路口相位差`}
                  onChange={(d) => edit({ kind: 'offset', index: i, delta: d })}
                />
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
