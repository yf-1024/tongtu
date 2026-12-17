import { useEffect, useRef, useState } from 'react';
import type { AppApi } from '../app/AppApi';
import { DAY_PERIODS, clockText, periodAt } from '../core/dayClock';
import { Button, Switch } from './components';
import { useUiStore } from './store';

/** 工具条最左边的时刻：上面钟点，下面时段名或"锁定"；点开锁定开关和跳到各时段开始的按钮。 */
export function ClockButton({ app }: { app: AppApi }) {
  const clock = useUiStore((s) => s.traffic?.clock ?? null);
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  // 点到弹出框以外的地方或按 Esc 就收起；这次 Esc 不交给当前工具
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open]);

  const period = clock ? DAY_PERIODS[periodAt(clock.time)]!.name : '';
  return (
    <div className="clock-wrap" ref={root}>
      <button
        type="button"
        className={open ? 'ui-tool clock-button is-selected' : 'ui-tool clock-button'}
        title="时刻：锁定、跳到某个时段"
        disabled={!clock}
        onClick={(e) => {
          e.currentTarget.blur();
          setOpen(!open);
        }}
      >
        <span className="clock-time">{clock ? clockText(clock.time) : '--:--'}</span>
        <span>{clock?.locked ? '锁定' : period}</span>
      </button>
      {open && clock && (
        <div className="ui-glass clock-menu">
          <Switch on={clock.locked} onChange={(on) => app.setClockLocked(on)} title="时钟停在当前时刻，车照常跑">
            锁定时刻
          </Switch>
          <div className="clock-menu-title">跳到</div>
          {DAY_PERIODS.map((p) => (
            <Button
              key={p.start}
              kind="text"
              title={`时钟跳到 ${p.start}:00，路上的车不变`}
              onClick={() => {
                app.setClockTime(p.start * 3600);
                setOpen(false);
              }}
            >
              <span className="clock-menu-name">{p.name}</span>
              <span className="clock-menu-start">{p.start}:00</span>
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}
