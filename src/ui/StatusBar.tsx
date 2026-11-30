import { useEffect, useState } from 'react';
import type { AppApi } from '../app/AppApi';
import { PauseIcon } from './icons';
import { coordText } from './coordText';
import { type SaveStatus, type SimLoadInfo, type SimSpeedUi, useUiStore } from './store';

const SAVE_TEXT: Readonly<Record<SaveStatus, string>> = {
  saved: '已保存',
  pending: '待保存…',
  error: '保存失败',
  off: '不保存',
};

const SPEEDS: readonly SimSpeedUi[] = [0, 1, 2, 4, 6];

/**
 * 最底部的通栏状态栏，三个区域各占各的位置、互不覆盖：
 * 左侧操作提示（常驻）、中间通知（自动消失）、右侧时间控制 / 车辆数 / 坐标 / 保存状态 / 帧率。
 * 提示和通知都只占一行，放不下时截断，悬停看全文（布局规则在 ui.css）。
 */
export function StatusBar({ app }: { app: AppApi }) {
  const cursor = useUiStore((s) => s.cursor);
  const fps = useUiStore((s) => s.fps);
  const simLoad = useUiStore((s) => s.simLoad);
  const hint = useUiStore((s) => s.hint);
  const reading = useUiStore((s) => s.statusReading);
  const notice = useUiStore((s) => s.notice);
  const detail = useUiStore((s) => s.labelDetail);
  const [expanded, setExpanded] = useState(false);
  // 报错换了或消失后收起，下一条不会一出现就撑高状态栏
  useEffect(() => setExpanded(false), [detail]);
  const saveStatus = useUiStore((s) => s.saveStatus);
  const speed = useUiStore((s) => s.simSpeed);
  const vehicles = useUiStore((s) => s.traffic?.vehicles ?? 0);
  const coord = coordText(cursor);
  return (
    <div className="tongtu-statusbar">
      {reading && (
        <span className={`tongtu-status-reading tone-${reading.tone}`} title={reading.title}>
          {reading.text}
        </span>
      )}
      <div className="tongtu-status-hint" title={hint}>
        {hint}
      </div>
      <div className="tongtu-status-notice">
        {detail ? (
          // 窄窗口里标签只留了报错的第一句：完整文字在这里（压过普通通知），点一下展开、再点收起
          <button
            type="button"
            className={expanded ? 'tongtu-notice tongtu-notice-detail tone-error expanded' : 'tongtu-notice tongtu-notice-detail tone-error'}
            title={detail}
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {detail}
          </button>
        ) : (
          notice && (
            <span key={notice.id} className={`tongtu-notice tone-${notice.tone}`} title={notice.text}>
              {notice.text}
            </span>
          )
        )}
      </div>
      <div className="tongtu-status-info">
        <div className="tongtu-speed" role="group" aria-label="模拟速度">
          {SPEEDS.map((s) => (
            <button
              key={s}
              type="button"
              className={speed === s ? 'active' : ''}
              title={s === 0 ? '暂停（空格）' : `${s} 倍速`}
              aria-pressed={speed === s}
              onClick={(e) => {
                // 不保留键盘焦点，否则之后按空格会同时触发这个按钮
                e.currentTarget.blur();
                app.setSimSpeed(s);
              }}
            >
              {s === 0 ? <PauseIcon /> : `${s}×`}
            </button>
          ))}
        </div>
        <span className="tongtu-status-vehicles">车辆 {vehicles.toLocaleString('en-US')}</span>
        <span className="tongtu-status-coord">{coord}</span>
        <span className={`tongtu-status-save save-${saveStatus}`}>{SAVE_TEXT[saveStatus]}</span>
        <span className="tongtu-status-fps">{fps} FPS</span>
        <SimLoadText speed={speed} load={simLoad} />
        <span className="tongtu-status-version" title="版本 · 提交 · 编译时间（北京时间）">
          v{__APP_VERSION__} · {__APP_COMMIT__} · {__APP_BUILD_TIME__}
        </span>
      </div>
    </div>
  );
}

/** 实际倍速低于设定倍速的这个比例时，按"跟不上"提示。 */
const SLOW_RATIO = 0.9;

function SimLoadText({ speed, load }: { speed: SimSpeedUi; load: SimLoadInfo | null }) {
  if (speed === 0) return <span className="tongtu-status-load">暂停</span>;
  if (!load) return <span className="tongtu-status-load">模拟 —</span>;
  const stepText = load.stepMs === null ? '—' : `${load.stepMs.toFixed(1)} ms（寻路 ${load.routeMs!.toFixed(1)}）`;
  const slow = !load.fastForward && load.actualSpeed < speed * SLOW_RATIO;
  const speedText = load.fastForward
    ? `快进中，实际 ${load.actualSpeed.toFixed(1)}×`
    : `设定 ${speed}×，实际 ${load.actualSpeed.toFixed(1)}×${slow ? '：模拟跟不上' : ''}`;
  const title = `${speedText}；每步耗时是模拟线程算一步的平均 CPU 时间（最近约 1 秒），括号里是其中寻路的部分；等寻路是每步寻路次数用完后排到下一步的车数（改道请求和出入口排头）`;
  return (
    <span className={slow ? 'tongtu-status-load slow' : 'tongtu-status-load'} title={title}>
      模拟 {stepText} · {load.actualSpeed.toFixed(1)}×
      {load.routeWaiting > 0 && <span className="tongtu-status-route-wait"> · 等寻路 {load.routeWaiting}</span>}
    </span>
  );
}
