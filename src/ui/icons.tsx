import type { ReactNode } from 'react';

// 操作栏图标：线条风格，颜色跟随文字。

function Svg({ children }: { children: ReactNode }) {
  return (
    <svg
      className="tongtu-icon"
      viewBox="0 0 24 24"
      width="20"
      height="20"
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

export function BulldozeIcon() {
  return (
    <Svg>
      <path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6" />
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

export function LayersIcon() {
  return (
    <Svg>
      <path d="m12 4 8 4-8 4-8-4 8-4ZM4 12l8 4 8-4M4 16l8 4 8-4" />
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
