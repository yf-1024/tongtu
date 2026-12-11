import type { Vector3 } from 'three';
import type { Vec3 } from '../core/math/types';
import type { CameraController } from '../render/CameraController';
import type { ScreenRect } from '../render/cameraReveal';
import { toThree } from '../render/coords';

// 镜头避让：工具选中路口、路段或绿波路口后请求，被底部界面或右侧的交通面板挡住时平移镜头。
// 子面板的高度要等 React 按新的选中状态重新排版后才知道，所以隔几帧再量。

/** 请求后等这么多帧再量面板：zustand 推送后 React 在下一帧之前提交，留一帧余量。 */
const WAIT_FRAMES = 2;
/** 可见区域四周的留白（像素）。 */
const FREE_MARGIN = 16;
/** 挡住画面的底部界面：道路子面板、下方面板、时间条、操作提示条和工具条。左上角的车辆面板很小，不算。 */
const BOTTOM_SELECTOR = '.tongtu-dock .tongtu-panel, .tongtu-dock .section-editor, .tongtu-dock .radial-bottom, .tongtu-dock .timeline-bar, .tongtu-dock .profile, .tongtu-dock .ui-toolbar, .tongtu-dock .ui-hint';
/** 挡住画面的右侧界面：交通面板、路口面板。窄窗口里它们贴在底部，按底部界面算。 */
const SIDE_SELECTOR = '.tongtu-side .traffic-panel, .tongtu-side .junction-panel';
/** 与 ui.css 的 max-width: 640px 一致（像素）。 */
const NARROW_WIDTH = 640;

export class ViewReveal {
  private pending: { points: Vector3[]; frames: number } | null = null;

  constructor(
    private readonly camera: CameraController,
    private readonly ui: HTMLElement,
    private readonly canvas: HTMLElement,
  ) {}

  /** points 是 core 坐标；新的请求替换还没处理的旧请求。 */
  request(points: readonly Vec3[]): void {
    this.pending = points.length > 0 ? { points: points.map((p) => toThree(p)), frames: 0 } : null;
  }

  /** 每帧调用。 */
  frame(): void {
    const p = this.pending;
    if (!p || ++p.frames < WAIT_FRAMES) return;
    this.pending = null;
    const origin = this.canvas.getBoundingClientRect();
    const rel = (r: DOMRect): ScreenRect => ({
      left: r.left - origin.left,
      top: r.top - origin.top,
      right: r.right - origin.left,
      bottom: r.bottom - origin.top,
    });
    const rects = (selector: string) =>
      [...this.ui.querySelectorAll(selector)]
        .map((e) => e.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.height > 0)
        .map(rel);
    const narrow = origin.width <= NARROW_WIDTH;
    const bottom = rects(narrow ? `${BOTTOM_SELECTOR}, ${SIDE_SELECTOR}` : BOTTOM_SELECTOR);
    const side = narrow ? [] : rects(SIDE_SELECTOR);
    if (bottom.length + side.length === 0) return;
    const free = {
      left: FREE_MARGIN,
      top: FREE_MARGIN,
      right: Math.min(origin.width, ...side.map((b) => b.left)) - FREE_MARGIN,
      bottom: Math.min(origin.height, ...bottom.map((b) => b.top)) - FREE_MARGIN,
    };
    this.camera.reveal(p.points, [...bottom, ...side], free);
  }
}
