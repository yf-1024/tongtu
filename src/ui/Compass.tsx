import type { AppApi } from '../app/AppApi';
import { XrayIcon } from './icons';
import { useUiStore } from './store';
import './panels.css';

/** 四个方向字，按从北起顺时针的角度排列。 */
const DIRECTIONS = [
  { text: '北', turn: 0 },
  { text: '东', turn: Math.PI / 2 },
  { text: '南', turn: Math.PI },
  { text: '西', turn: (3 * Math.PI) / 2 },
] as const;

/** 方向字中心离表盘中心的距离（像素），与 panels.css 里 .compass 的 64 px 直径配套。 */
const LETTER_RADIUS = 21;

/**
 * 左上角的指北针：红色指针指向世界的北，随镜头水平旋转转动；四个方向字跟着绕圈移动但保持正立。点击转到北朝上。
 */
export function Compass({ app }: { app: AppApi }) {
  const angle = useUiStore((s) => s.northAngle);
  const xray = useUiStore((s) => s.xrayManual);
  return (
    <>
      <button
        type="button"
        className="ui-glass compass"
        title="点击朝北"
        aria-label="指北针，点击朝北"
        onClick={(e) => {
          e.currentTarget.blur();
          app.faceNorth();
        }}
      >
        <svg className="compass-needle" viewBox="-16 -16 32 32" aria-hidden="true" style={{ transform: `rotate(${angle}rad)` }}>
          <polygon points="0,-15 4,0 -4,0" fill="var(--ui-error)" />
          <polygon points="0,15 4,0 -4,0" fill="var(--ui-knob)" />
          <circle r="1.6" fill="var(--ui-panel)" />
        </svg>
        {DIRECTIONS.map((d) => {
          const a = angle + d.turn;
          // 屏幕坐标 y 向下：顺时针角 a 处的点在 (sin a, −cos a)
          const x = Math.sin(a) * LETTER_RADIUS;
          const y = -Math.cos(a) * LETTER_RADIUS;
          return (
            <span
              key={d.text}
              className={d.turn === 0 ? 'compass-letter north' : 'compass-letter'}
              style={{ transform: `translate(-50%, -50%) translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)` }}
              aria-hidden="true"
            >
              {d.text}
            </span>
          );
        })}
      </button>
      <button
        type="button"
        className={xray ? 'ui-glass xray-button is-on' : 'ui-glass xray-button'}
        title="地下视图：整个画面透视，看隧道（U）"
        aria-label="地下视图"
        aria-pressed={xray}
        onClick={(e) => {
          e.currentTarget.blur();
          app.setXrayManual(!xray);
        }}
      >
        <XrayIcon />
        <span>地下</span>
      </button>
    </>
  );
}
