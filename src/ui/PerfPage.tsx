import { useEffect, useState } from 'react';
import type { AppApi } from '../app/AppApi';
import type { PerfReport } from '../app/perfReport';
import { LONG_FRAME_MS } from '../app/framePerf';
import { GroupTitle } from './components';

/** 读 App.perf() 的间隔（真实时间，毫秒）。窗口写满时一次读取约 2 ms（docs/performance.md），所以不高于 1 Hz。 */
const REFRESH_MS = 1000;

/** 信息视图"性能"页：按 加载 / 画面 / 模拟 / 内存 / 规模 分组，显示 App.perf() 的当前值。只在页面打开时读。 */
export function PerfPage({ app }: { app: AppApi }) {
  const [report, setReport] = useState<PerfReport>(() => app.perf());
  useEffect(() => {
    const timer = setInterval(() => setReport(app.perf()), REFRESH_MS);
    return () => clearInterval(timer);
  }, [app]);
  const { frame, sim, render, scale } = report;
  const load = sim.load;
  const loadMs = report.loadMs;
  return (
    <div className="perf-page">
      <div className="perf-group">
        <GroupTitle>加载（距页面导航开始）</GroupTitle>
        <dl className="stats-list">
          <Row label="首帧" value={ms(loadMs['首帧'], 0)} />
          <Row label="首份快照" value={ms(loadMs['首份快照'], 0)} />
        </dl>
      </div>
      <div className="perf-group">
        <GroupTitle>画面（最近约 2 分钟）</GroupTitle>
        <dl className="stats-list">
          <Row label="帧间隔 P50 / P95 / P99" value={`${ms(frame.intervalMs.median)} / ${ms(frame.intervalMs.p95)} / ${ms(frame.intervalMs.p99)}`} />
          <Row label={`卡顿帧占比（超过 ${LONG_FRAME_MS} ms）`} value={`${(frame.longFrameRatio * 100).toFixed(1)} %`} bad={frame.longFrameRatio > 0.05} />
          <Row label="帧内总耗时 中位数" value={ms(frame.insideMs.median)} />
          <Row label="其中三维渲染" value={ms(frame.slots.render.median)} />
          <Row label="其中车辆和行人实例" value={ms(frame.slots.instances.median)} />
          <Row label="绘制调用 / 三角形" value={`${Math.round(frame.drawCalls.median)} / ${(frame.triangles.median / 10000).toFixed(0)} 万`} />
        </dl>
      </div>
      <div className="perf-group">
        <GroupTitle>模拟</GroupTitle>
        <dl className="stats-list">
          <Row label="每步耗时（寻路）" value={load?.stepMs == null ? '—' : `${load.stepMs.toFixed(1)} ms（${load.routeMs!.toFixed(1)}）`} />
          <Row label="实际倍速" value={load ? `${load.actualSpeed.toFixed(1)}×` : '—'} />
          <Row label="请求往返 中位数" value={ms(sim.roundTripMs.median)} />
          <Row label="传输 中位数" value={ms(sim.transferMs.median)} />
          <Row label="快照大小" value={`${(sim.snapshotBytes / 1024).toFixed(0)} KB`} />
        </dl>
      </div>
      <div className="perf-group">
        <GroupTitle>内存</GroupTitle>
        <dl className="stats-list">
          <Row label="JS 堆" value={report.heapMB === null ? '浏览器不支持' : `${report.heapMB.toFixed(0)} MB`} />
          <Row label="几何体 / 贴图" value={`${render.geometries} / ${render.textures}`} />
        </dl>
      </div>
      <div className="perf-group">
        <GroupTitle>规模</GroupTitle>
        <dl className="stats-list">
          <Row label="路段" value={String(scale.segments)} />
          <Row label="车辆" value={String(scale.vehicles)} />
          <Row label="行人" value={String(scale.pedestrians)} />
        </dl>
      </div>
    </div>
  );
}

function ms(value: number | undefined, digits = 1): string {
  return value === undefined ? '—' : `${value.toFixed(digits)} ms`;
}

function Row({ label, value, bad }: { label: string; value: string; bad?: boolean }) {
  return (
    <div>
      <dt title={label}>{label}</dt>
      <dd className={bad ? 'bad' : undefined}>{value}</dd>
    </div>
  );
}
