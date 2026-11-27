import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

// 信号模式子面板共用的小部件。

/** 按钮点完就放掉焦点，否则空格（暂停 / 继续）会再按一次这个按钮。 */
export function blurAfter(fn: () => void) {
  return (e: { currentTarget: HTMLElement }) => {
    e.currentTarget.blur();
    fn();
  };
}

/** 浮动提示离按钮的距离和离窗口边缘的最小距离（像素）。 */
const TIP_GAP = 6;
const TIP_EDGE = 8;

/**
 * 按钮旁的浮动提示：默认在按钮上方，上方放不下时在下方，左右不超出窗口。
 * 挂在 #ui 下而不是按钮旁边：子面板有 backdrop-filter 和滚动，按钮旁的 fixed 元素会被子面板裁掉。
 */
function FloatTip({ anchor, text, warn }: { anchor: DOMRect; text: string; warn: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const left = Math.min(Math.max(anchor.left + anchor.width / 2 - w / 2, TIP_EDGE), window.innerWidth - TIP_EDGE - w);
    const above = anchor.top - TIP_GAP - h;
    el.style.left = `${left}px`;
    el.style.top = `${above >= TIP_EDGE ? above : anchor.bottom + TIP_GAP}px`;
    el.style.visibility = 'visible';
  }, [anchor, text]);
  const root = document.getElementById('ui') ?? document.body;
  return createPortal(
    <div ref={ref} className={warn ? 'tongtu-tip warn' : 'tongtu-tip'} role="tooltip">
      {text}
    </div>,
    root,
  );
}

/**
 * 悬停时在按钮旁显示 text 的浮动提示。浏览器自带的 title 提示要停一会儿才出现，disabled 的按钮上也不出现，
 * 所以说明文字都用它。
 */
export function useTip(text: string | null, warn = false) {
  const [anchor, setAnchor] = useState<DOMRect | null>(null);
  return {
    show: (el: HTMLElement) => setAnchor(el.getBoundingClientRect()),
    hide: () => setAnchor(null),
    node: anchor && text ? <FloatTip anchor={anchor} text={text} warn={warn} /> : null,
  };
}

/**
 * blocked 不为 null 时按钮不可用：样式变灰，点击不执行，悬停和点击时在按钮旁的浮动提示里说明原因；
 * 可用时悬停显示 title。没有用 disabled 属性，是因为 disabled 的按钮收不到鼠标事件。
 */
export function GatedButton(props: {
  readonly className: string;
  readonly blocked: string | null;
  readonly title?: string;
  readonly onClick: () => void;
  readonly children: ReactNode;
  readonly label?: string;
  readonly pressed?: boolean;
}) {
  const { className, blocked, title, onClick, children, label, pressed } = props;
  const tip = useTip(blocked ?? title ?? null, !!blocked);
  return (
    <>
      <button
        type="button"
        className={blocked ? `${className} blocked` : className}
        aria-disabled={blocked ? true : undefined}
        aria-label={label}
        aria-pressed={pressed}
        onMouseEnter={(e) => tip.show(e.currentTarget)}
        onMouseLeave={tip.hide}
        onClick={(e) => {
          e.currentTarget.blur();
          if (blocked) tip.show(e.currentTarget);
          else onClick();
        }}
      >
        {children}
      </button>
      {tip.node}
    </>
  );
}

/** 秒数的 −、+ 两个按钮。disabledReason 不为 null 时两个按钮都不可用，悬停说明原因。 */
export function SecondsStepper(props: {
  readonly value: number;
  readonly step: number;
  readonly min: number;
  readonly max: number;
  readonly onChange: (delta: number) => void;
  readonly label: string;
  readonly disabledReason?: string | null;
  readonly unit?: string;
}) {
  const { value, step, min, max, onChange, label, disabledReason, unit = 's' } = props;
  const button = (sign: -1 | 1) => {
    const aria = `${label}${sign < 0 ? '减少' : '增加'}`;
    const glyph = sign < 0 ? '−' : '+';
    if (disabledReason) {
      return (
        <GatedButton className="tongtu-step" blocked={disabledReason} label={aria} onClick={() => undefined}>
          {glyph}
        </GatedButton>
      );
    }
    return (
      <button
        type="button"
        className="tongtu-step"
        aria-label={aria}
        disabled={sign < 0 ? value <= min : value >= max}
        onClick={blurAfter(() => onChange(sign * step))}
      >
        {glyph}
      </button>
    );
  };
  return (
    <div className="tongtu-elev-row">
      {button(-1)}
      <span className="tongtu-elev">
        {value} {unit}
      </span>
      {button(1)}
    </div>
  );
}

/** 流向箭头的字符。 */
export const TURN_GLYPHS = { left: '↰', straight: '↑', right: '↱' } as const;
