import type { ReactNode } from 'react';

// 操作栏图标：线条风格，颜色跟随文字。

function Svg({ children, size = 20 }: { children: ReactNode; size?: number }) {
  return (
    <svg
      className="tongtu-icon"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export function MenuIcon() {
  return (
    <Svg>
      <path d="M4 7h16M4 12h16M4 17h16" />
    </Svg>
  );
}

export function RoadIcon() {
  return (
    <Svg>
      <path d="M8 3 5 21M16 3l3 18M12 4v3M12 10.5v3M12 17v3" />
    </Svg>
  );
}

export function ZoningIcon() {
  return (
    <Svg>
      <path d="M4 4h16v16H4zM12 4v16M12 12h8" />
    </Svg>
  );
}

export function BulldozeIcon() {
  return (
    <Svg>
      <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" />
    </Svg>
  );
}

export function EditIcon() {
  return (
    <Svg>
      <path d="M4 20l1-4L16 5l3 3L8 19l-4 1zM14 7l3 3" />
    </Svg>
  );
}

export function UndoIcon() {
  return (
    <Svg>
      <path d="M9 14 4 9l5-5" />
      <path d="M4 9h11a5 5 0 0 1 0 10h-3" />
    </Svg>
  );
}

export function RedoIcon() {
  return (
    <Svg>
      <path d="m15 14 5-5-5-5" />
      <path d="M20 9H9a5 5 0 0 0 0 10h3" />
    </Svg>
  );
}

export function CarIcon() {
  return (
    <Svg>
      <path d="M5 16V12l2-5h10l2 5v4M3 16h18M5 12h14" />
      <circle cx="7.5" cy="17.5" r="1.5" />
      <circle cx="16.5" cy="17.5" r="1.5" />
    </Svg>
  );
}

export function PauseIcon() {
  return (
    <svg className="tongtu-icon-small" viewBox="0 0 12 12" width="10" height="10" fill="currentColor" aria-hidden="true">
      <rect x="2" y="1.5" width="2.6" height="9" rx="0.6" />
      <rect x="7.4" y="1.5" width="2.6" height="9" rx="0.6" />
    </svg>
  );
}

/** 地下视图：地面线下面的隧道。 */
export function XrayIcon() {
  return (
    <Svg>
      <path d="M3 8h18M7 8v6a5 5 0 0 0 10 0V8M3 20h18" />
    </Svg>
  );
}

/** 信息视图：柱状图。 */
export function InfoIcon() {
  return (
    <Svg>
      <path d="M4 20h16M7 20v-7M12 20V6M17 20v-10" />
    </Svg>
  );
}

export function StraightIcon() {
  return (
    <Svg>
      <path d="M5 19 19 5" />
      <circle cx="5" cy="19" r="1.4" />
      <circle cx="19" cy="5" r="1.4" />
    </Svg>
  );
}

export function CurveIcon() {
  return (
    <Svg>
      <path d="M5 19C5 9 11 6 19 5" />
      <circle cx="5" cy="19" r="1.4" />
      <circle cx="19" cy="5" r="1.4" />
    </Svg>
  );
}

/** 平行：两条并排的线。 */
export function ParallelIcon() {
  return (
    <Svg>
      <path d="M8 4 4 20M13 4l-4 16M18 4l-4 16" />
    </Svg>
  );
}

export function GroundIcon() {
  return (
    <Svg>
      <path d="M3 14h18M3 18h18" />
      <path d="M7 14V9h10v5" />
    </Svg>
  );
}

export function ElevatedIcon() {
  return (
    <Svg>
      <path d="M3 10h18M6 10v10M18 10v10M3 20h18" />
    </Svg>
  );
}

export function TunnelIcon() {
  return (
    <Svg>
      <path d="M3 7h18M7 7v6a5 5 0 0 0 10 0V7M3 20h18" />
    </Svg>
  );
}

export function GridIcon() {
  return (
    <Svg>
      <path d="M4 4h16v16H4ZM4 12h16M12 4v16" />
    </Svg>
  );
}

export function AlignIcon() {
  return (
    <Svg>
      <path d="M4 20 20 4M4 12h8M12 20v-8" strokeDasharray="0" />
    </Svg>
  );
}

export function AngleIcon() {
  return (
    <Svg>
      <path d="M4 20h16M4 20 16 8M10 20a6 6 0 0 0-2-4.5" />
    </Svg>
  );
}

/** 交叉方式：平交、下穿、上跨。 */
export function CrossLevelIcon() {
  return (
    <Svg>
      <path d="M4 12h16M12 4v16" />
    </Svg>
  );
}

export function CrossUnderIcon() {
  return (
    <Svg>
      <path d="M12 4v16M3 10h18M3 14h4a5 5 0 0 0 10 0h4" />
    </Svg>
  );
}

export function CrossOverIcon() {
  return (
    <Svg>
      <path d="M12 4v16M3 14h4V9h10v5h4" />
    </Svg>
  );
}

export function TerrainIcon() {
  return (
    <Svg>
      <path d="M3 17c4-8 7-8 9-3s5 3 9-5" />
    </Svg>
  );
}

export function InterchangeIcon() {
  return (
    <Svg>
      <path d="M3 9h18M3 15h18M9 3v18M15 3v18" />
    </Svg>
  );
}

/** 以下图标带尺寸参数：规范里按钮、提示条 18 px，分段选择和列表行箭头 16 px，见 docs/design/ui-style.md。 */
export function ChevronRightIcon({ size = 16 }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="m9 5 7 7-7 7" />
    </Svg>
  );
}

export function CloseIcon({ size = 18 }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M6 6l12 12M18 6 6 18" />
    </Svg>
  );
}

export function CheckCircleIcon({ size = 18 }: { size?: number }) {
  return (
    <Svg size={size}>
      <circle cx="12" cy="12" r="9" />
      <path d="m8 12.5 2.8 2.8L16 9.5" />
    </Svg>
  );
}

export function WarningIcon({ size = 18 }: { size?: number }) {
  return (
    <Svg size={size}>
      <path d="M12 4 3 20h18L12 4zM12 10v5M12 17.5v.5" />
    </Svg>
  );
}

export function ErrorIcon({ size = 18 }: { size?: number }) {
  return (
    <Svg size={size}>
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7.5v5.5M12 16v.5" />
    </Svg>
  );
}
