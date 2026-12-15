import type { LabelLine } from '../tools/EditorContext';
import type { ScreenRect } from './labelPlacement';
import { BOTTOM_SELECTOR, NARROW_BLOCKER_SELECTOR, NARROW_WIDTH, SIDE_SELECTOR, TOP_SELECTOR, uiRects } from './uiObstacles';

/** 标签离窗口边缘、底部界面的最小距离（像素）。 */
const EDGE_MARGIN = 4;

/** 报错的第一句（含句号）；只有一句时原样返回。 */
export function firstSentence(text: string): string {
  const i = text.indexOf('。');
  return i < 0 || i === text.length - 1 ? text : text.slice(0, i + 1);
}

/**
 * 光标旁的浮动标签。跟着指针每次移动都要更新，所以直接操作 DOM，不经过 React
 * （否则每次移动都会触发一次 React 渲染）。
 */
export class FloatingLabel {
  private readonly el: HTMLDivElement;
  private lastKey = '';
  private rect: ScreenRect | null = null;
  private detail: string | null = null;

  /** 不能放进 React 的根容器：React 首次渲染会清空容器里已有的节点。onDetail：窄窗口里被截短的报错全文（没有时 null）。 */
  constructor(
    container: HTMLElement = document.body,
    private readonly onDetail?: (text: string | null) => void,
  ) {
    this.el = document.createElement('div');
    this.el.className = 'tongtu-float-label';
    this.el.style.display = 'none';
    container.appendChild(this.el);
  }

  /**
   * away：屏幕上从光标指向正在画的曲线的方向（单位向量）；给了就把标签放在背向曲线的那一侧，不盖住预览。
   * 放不下（靠边）时仍翻到另一侧。
   */
  show(x: number, y: number, lines: readonly LabelLine[], away?: { readonly x: number; readonly y: number } | null): void {
    if (lines.length === 0) return this.hide();
    if (window.innerWidth <= NARROW_WIDTH) {
      const full = lines.filter((l) => l.tone === 'error' && firstSentence(l.text) !== l.text).map((l) => l.text);
      this.setDetail(full.length ? full.join(' ') : null);
      lines = lines.map((l) => (l.tone === 'error' ? { ...l, text: firstSentence(l.text) } : l));
    } else this.setDetail(null);
    this.el.style.display = 'block';
    const key = lines.map((l) => `${l.tone ?? ''}|${l.text}|${l.detail ?? ''}`).join('\n');
    if (key !== this.lastKey) {
      this.lastKey = key;
      this.el.replaceChildren(
        ...lines.map((l) => {
          const d = document.createElement('div');
          d.textContent = l.text;
          if (l.tone) d.className = `tone-${l.tone}`;
          if (l.detail) d.title = l.detail;
          return d;
        }),
      );
    }
    // 靠近窗口右 / 下边缘时翻到光标另一侧，免得被裁掉；再夹在窗口里。
    // 宽度由 CSS 限制（长报错自动换行）。底部的面板、提示条和工具条也算下边缘、右侧的交通面板也算右边缘：标签不压住它们（M5-P9）
    const w = this.el.offsetWidth;
    const h = this.el.offsetHeight;
    const right = this.rightLimit(x, y - 18 - h, y + 18 + h);
    // 偏好的一侧：默认右下；曲线在右边就放左边，曲线在下边就放上边
    const toLeft = !!away && away.x > 0.2;
    const toTop = !!away && away.y > 0.2;
    const leftSide = x - 18 - w;
    const rightSide = x + 18;
    let left = toLeft ? (leftSide < EDGE_MARGIN ? rightSide : leftSide) : rightSide + w > right ? leftSide : rightSide;
    left = Math.max(EDGE_MARGIN, Math.min(left, right - w));
    const bottom = this.bottomLimit(left, left + w);
    const aboveSide = y - 18 - h;
    const belowSide = y + 18;
    let top = toTop ? (aboveSide < EDGE_MARGIN ? belowSide : aboveSide) : belowSide + h > bottom ? aboveSide : belowSide;
    top = Math.max(EDGE_MARGIN, Math.min(top, bottom - h));
    // 窗口太矮、上下放不下时优先不盖住右上的路况条和菜单；被挤下来正好压住光标、下方又放得下时改放到下方，别挡住正在编辑的点
    const ceiling = this.topLimit(left, left + w);
    const pushedOntoCursor = toTop && ceiling > aboveSide && ceiling + h > y && belowSide >= ceiling && belowSide + h <= bottom;
    top = pushedOntoCursor ? belowSide : Math.max(top, ceiling);
    this.el.style.transform = `translate(${Math.round(left)}px, ${Math.round(top)}px)`;
    this.rect = {
      left: Math.min(x, left),
      top: Math.min(y, top),
      right: Math.max(x, left + w),
      bottom: Math.max(y, top + h),
    };
  }

  /** 光标在 x、标签可能占据纵向范围 [y0, y1] 时能往右放到哪里：窗口右边，或这个范围里光标右边的右侧面板的左沿。 */
  private rightLimit(x: number, y0: number, y1: number): number {
    let right = window.innerWidth - EDGE_MARGIN;
    // 窄窗口里右侧面板贴在底部，算在 bottomLimit 里，不算这里的右沿
    if (window.innerWidth <= NARROW_WIDTH) return right;
    for (const r of uiRects(SIDE_SELECTOR)) {
      if (r.left > x && r.bottom > y0 && r.top < y1) right = Math.min(right, r.left - EDGE_MARGIN);
    }
    return right;
  }

  /** 横向范围 [x0, x1] 里与顶部界面（路况条、菜单）重叠时，标签上沿至少要放到它们下方；没有重叠为 0。 */
  private topLimit(x0: number, x1: number): number {
    let top = 0;
    for (const r of uiRects(TOP_SELECTOR)) {
      if (r.right < x0 || r.left > x1) continue;
      top = Math.max(top, r.bottom + EDGE_MARGIN);
    }
    return top;
  }

  /** 横向范围 [x0, x1] 里标签能往下放到哪里：窗口底边，或与这个范围重叠的底部界面的上沿。 */
  private bottomLimit(x0: number, x1: number): number {
    let bottom = window.innerHeight - EDGE_MARGIN;
    const narrow = window.innerWidth <= NARROW_WIDTH;
    for (const r of uiRects(narrow ? NARROW_BLOCKER_SELECTOR : BOTTOM_SELECTOR)) {
      if (r.right < x0 || r.left > x1) continue;
      bottom = Math.min(bottom, r.top - EDGE_MARGIN);
    }
    return bottom;
  }

  private setDetail(text: string | null): void {
    if (text === this.detail) return;
    this.detail = text;
    this.onDetail?.(text);
  }

  hide(): void {
    this.setDetail(null);
    this.el.style.display = 'none';
    this.rect = null;
  }

  /** 光标和标签合起来占据的屏幕范围（页面 CSS 像素）；隐藏时为 null。 */
  get area(): ScreenRect | null {
    return this.rect;
  }

  dispose(): void {
    this.el.remove();
  }
}
