import { type Camera, Vector3 } from 'three';
import type { Vec2 } from '../core/math/types';
import { toThreeXY } from '../render/coords';
import type { WorldLabel } from '../tools/EditorContext';
import { type ScreenPoint, type ScreenRect, chooseLabelAnchor, labelRect } from './labelPlacement';

/** 文字被挡住、要沿线挪开时，沿线取多少个候选点。 */
const LINE_SAMPLES = 48;

/**
 * 贴在场景某一点上的说明文字（引导线旁的说明）。直接操作 DOM，每帧按相机重新投影；
 * 数量很少（0–2 个），投影开销可以忽略。
 */
export class WorldLabels {
  private labels: readonly WorldLabel[] = [];
  private readonly els: HTMLDivElement[] = [];
  /** 每个元素的宽高，文字变化时重新量。 */
  private readonly sizes: { w: number; h: number }[] = [];
  private readonly v = new Vector3();

  constructor(private readonly container: HTMLElement = document.body) {}

  set(labels: readonly WorldLabel[]): void {
    this.labels = labels;
    while (this.els.length < labels.length) {
      const el = document.createElement('div');
      el.className = 'tongtu-world-label';
      this.container.appendChild(el);
      this.els.push(el);
      this.sizes.push({ w: 0, h: 0 });
    }
    this.els.forEach((el, i) => {
      const l = labels[i];
      el.style.display = l ? 'block' : 'none';
      el.classList.toggle('tongtu-world-label--active', !!l?.active);
      if (l && el.textContent !== l.text) {
        el.textContent = l.text;
        this.sizes[i] = { w: el.offsetWidth, h: el.offsetHeight };
      }
    });
  }

  /**
   * canvas 用来把投影坐标换成页面坐标；avoid 是光标和浮动标签占据的范围，
   * 说明文字落进去时沿所说明的线挪开。先放好的说明也要避开，免得两条引导线的说明叠在一起。
   */
  update(camera: Camera, canvas: HTMLElement, avoid: ScreenRect | null): void {
    if (this.labels.length === 0) return;
    const r = canvas.getBoundingClientRect();
    const bounds: ScreenRect = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    const taken: ScreenRect[] = avoid ? [avoid] : [];
    const project = (p: Vec2, elevation: number): ScreenPoint | null => {
      toThreeXY(p, elevation, this.v).project(camera);
      // 在相机背后或视锥之外
      if (this.v.z > 1 || Math.abs(this.v.x) > 1.2 || Math.abs(this.v.y) > 1.2) return null;
      return { x: r.left + ((this.v.x + 1) / 2) * r.width, y: r.top + ((1 - this.v.y) / 2) * r.height };
    };
    this.labels.forEach((l, i) => {
      const el = this.els[i]!;
      const preferred = project(l.position, l.elevation);
      if (!preferred) {
        el.style.visibility = 'hidden';
        return;
      }
      el.style.visibility = 'visible';
      const { w, h } = this.sizes[i]!;
      let p = preferred;
      if (l.line) {
        const candidates: ScreenPoint[] = [];
        for (let k = 0; k <= LINE_SAMPLES; k++) {
          const t = k / LINE_SAMPLES;
          const c = project(
            { x: l.line.from.x + (l.line.to.x - l.line.from.x) * t, y: l.line.from.y + (l.line.to.y - l.line.from.y) * t },
            l.elevation,
          );
          if (c) candidates.push(c);
        }
        p = chooseLabelAnchor(preferred, candidates, w, h, taken, bounds);
      }
      taken.push(labelRect(p, w, h));
      el.style.transform = `translate(${Math.round(p.x)}px, ${Math.round(p.y)}px) translate(-50%, -130%)`;
    });
  }

  dispose(): void {
    for (const el of this.els) el.remove();
    this.els.length = 0;
    this.sizes.length = 0;
  }
}
