import type { AppApi } from '../app/AppApi';
import { XrayIcon } from './icons';
import { GatedButton } from './signalWidgets';
import { useUiStore } from './store';

/** 四个方向字，按从北起顺时针的角度排列。 */
const DIRECTIONS = [
  { text: '北', turn: 0 },
  { text: '东', turn: Math.PI / 2 },
  { text: '南', turn: Math.PI },
  { text: '西', turn: (3 * Math.PI) / 2 },
] as const;

/** 方向字中心离表盘中心的距离（像素），与 ui.css 里 .tongtu-compass 的 64 px 直径配套。 */
const LETTER_RADIUS = 21;

/**
 * 左上角的指北针：红色指针指向世界的北，随镜头水平旋转转动；四个方向字跟着绕圈移动但保持正立。点击转到北朝上。
 */
export function Compass({ app }: { app: AppApi }) {
  const angle = useUiStore((s) => s.northAngle);
  const xray = useUiStore((s) => s.xrayManual);
  return (
    <>
    <GatedButton className="tongtu-panel tongtu-compass" blocked={null} title="点击朝北" label="指北针，点击朝北" onClick={() => app.faceNorth()}>
      <svg className="tongtu-compass-needle" viewBox="-16 -16 32 32" aria-hidden="true" style={{ transform: `rotate(${angle}rad)` }}>
        <polygon points="0,-15 4,0 -4,0" fill="#e5483d" />
        <polygon points="0,15 4,0 -4,0" fill="#c9d3de" />
        <circle r="1.6" fill="#1b2129" />
      </svg>
      {DIRECTIONS.map((d) => {
        const a = angle + d.turn;
        // 屏幕坐标 y 向下：顺时针角 a 处的点在 (sin a, −cos a)
        const x = Math.sin(a) * LETTER_RADIUS;
        const y = -Math.cos(a) * LETTER_RADIUS;
        return (
          <span
            key={d.text}
            className={d.turn === 0 ? 'tongtu-compass-letter north' : 'tongtu-compass-letter'}
            style={{ transform: `translate(-50%, -50%) translate(${x.toFixed(1)}px, ${y.toFixed(1)}px)` }}
            aria-hidden="true"
          >
            {d.text}
          </span>
        );
      })}
    </GatedButton>
    <button
      type="button"
      className={xray ? 'tongtu-panel tongtu-xray-button active' : 'tongtu-panel tongtu-xray-button'}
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
