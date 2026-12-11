import { useEffect, useState } from 'react';
import { coordText } from './coordText';
import { Hint, Toast } from './components';
import { type NoticeTone, type SimLoadInfo, type SimSpeedUi, useUiStore } from './store';

/** 工具条上方的操作提示条：只说当前这一步，读数（如立交占地）放在提示前面。 */
export function HintBar() {
  const hint = useUiStore((s) => s.hint);
  const reading = useUiStore((s) => s.statusReading);
  return (
    <Hint>
      {reading && (
        <span className={`tongtu-hint-reading tone-${reading.tone}`} title={reading.title}>
          {reading.text}
        </span>
      )}
      <span title={hint}>{hint}</span>
    </Hint>
  );
}

const TOAST_KIND = { info: 'info', warn: 'warning', error: 'error' } as const satisfies Record<NoticeTone, string>;

/**
 * 屏幕顶部居中的通知。提示类几秒后自动消失；警告和错误留到玩家点 × 关掉或被新通知替换。
 * 窄窗口里标签只留了报错的第一句，完整文字放在这里（压过普通通知），点一下展开、再点收起。
 */
export function NoticeBar() {
  const notice = useUiStore((s) => s.notice);
  const detail = useUiStore((s) => s.labelDetail);
  const [expanded, setExpanded] = useState(false);
  // 报错换了或消失后收起，下一条不会一出现就撑得很高
  useEffect(() => setExpanded(false), [detail]);
  if (!detail && !notice) return null;
  return (
    <div className="tongtu-notice-bar">
      {detail ? (
        <div className={expanded ? 'tongtu-notice-detail expanded' : 'tongtu-notice-detail'} title={detail} onClick={() => setExpanded(!expanded)}>
          <Toast kind="error">{detail}</Toast>
        </div>
      ) : (
        notice && (
          <Toast key={notice.id} kind={TOAST_KIND[notice.tone]} onClose={notice.tone === 'info' ? undefined : () => useUiStore.setState({ notice: null })}>
            {notice.text}
          </Toast>
        )
      )}
    </div>
  );
}

/** 右下角的小字：光标在水面上时显示水深。 */
export function StatusInfo() {
  const waterDepth = useUiStore((s) => s.cursorWaterDepth);
  if (waterDepth === null) return null;
  return (
    <div className="tongtu-status-info">
      <span className="tongtu-status-water">水深 {waterDepth.toFixed(1)} m</span>
    </div>
  );
}

/** 开发者模式的坐标、帧率、模拟耗时、版本号：放在工具条上方一行的右侧，不压住工具条。 */
export function DevStatusInfo() {
  const cursor = useUiStore((s) => s.cursor);
  const fps = useUiStore((s) => s.fps);
  const devMode = useUiStore((s) => s.devMode);
  const simLoad = useUiStore((s) => s.simLoad);
  const speed = useUiStore((s) => s.simSpeed);
  if (!devMode) return null;
  return (
    <div className="tongtu-status-info tongtu-dev-info">
      <span className="tongtu-status-coord">{coordText(cursor)}</span>
      <span className={fps > 0 && fps < LOW_FPS ? 'tongtu-status-fps low' : 'tongtu-status-fps'}>{fps} FPS</span>
      <SimLoadText speed={speed} load={simLoad} />
      <span className="tongtu-status-version" title="版本 · 提交 · 编译时间（北京时间）">
        v{__APP_VERSION__} · {__APP_COMMIT__} · {__APP_BUILD_TIME__}
      </span>
    </div>
  );
}

/** 帧率低于这个值标红（对应 docs/performance.md 的卡顿帧：帧间隔超过 33 ms）。 */
const LOW_FPS = 30;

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
