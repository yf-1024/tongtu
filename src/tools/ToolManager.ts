import { type Group, Matrix4 } from 'three';
import type { Vec2 } from '../core/math/types';
import type { CameraController } from '../render/CameraController';
import { elevationToThreeY, fromThreeXY } from '../render/coords';
import type { Tool, ToolContext, ToolPointerEvent } from './Tool';
import { type ScrollMode, type WheelDevice, type WheelMemory, detectWheelDevice, wheelAction } from './wheelInput';

/** 右键按下后移动不到这个距离（像素）就松开，算“右键单击”。 */
const RIGHT_CLICK_SLOP_PX = 4;

export interface ToolManagerOptions {
  /** 接收指针和滚轮事件的元素（画布）。 */
  readonly surface: HTMLElement;
  readonly camera: CameraController;
  readonly overlay: Group;
  readonly onUndo: () => void;
  readonly onRedo: () => void;
  /** 全局快捷键（如 B 切到拆除）：在当前工具之后、相机之前处理；返回 true 表示已处理。 */
  readonly onShortcut?: (e: KeyboardEvent) => boolean;
  /** 浏览工具下按 Esc 而没有任何东西可取消时回调（用来打开菜单）。 */
  readonly onIdleEscape?: () => void;
  /** 菜单里的“滚动操作”；不提供时自动识别。 */
  readonly getScrollMode?: () => ScrollMode;
  /** 自动识别的滚轮来源变化时回调（手动指定时不调用），用于切换操作说明。 */
  readonly onWheelDeviceDetected?: (device: WheelDevice) => void;
}

type Listener = () => void;

// 按钮编号 → PointerEvent.buttons 中的位
const BUTTON_BITS = [1, 4, 2];

/**
 * 把画布上的鼠标、键盘输入分派给当前工具、全局快捷键和相机。
 * 指针在 UI 面板上时事件不会到达画布（#ui 的面板自己接收事件），所以这里不必判断。
 */
export class ToolManager {
  private readonly toolsById = new Map<string, Tool>();
  private active: Tool | null = null;
  private readonly listeners = new Set<Listener>();
  private readonly context: ToolContext;

  private pressedButtons = 0;
  private lastX = 0;
  private lastY = 0;
  private rightStartX = 0;
  private rightStartY = 0;
  private rightDragging = false;
  private cursor: Vec2 | null = null;
  /** 最后一次指针事件（画布内）：相机移动而指针不动时，用它合成一次移动事件。 */
  private lastPointer: { x: number; y: number; shiftKey: boolean; ctrlKey: boolean; altKey: boolean } | null = null;
  private readonly lastCameraMatrix = new Matrix4();
  private readonly disposers: (() => void)[] = [];
  private wheelMemory: WheelMemory | null = null;

  constructor(private readonly opts: ToolManagerOptions) {
    this.context = {
      pickGround: (x, y, elevation) => this.pickGround(x, y, elevation),
      pickAboveGround: (x, y, height) => this.pickAboveGround(x, y, height),
      overlay: opts.overlay,
    };
    this.attachListeners();
  }

  // ---------- 工具注册与切换 ----------

  register(tool: Tool): void {
    if (this.toolsById.has(tool.id)) throw new Error(`工具 id 重复：${tool.id}`);
    this.toolsById.set(tool.id, tool);
    this.notify();
  }

  get tools(): readonly Tool[] {
    return [...this.toolsById.values()];
  }

  get activeTool(): Tool | null {
    return this.active;
  }

  get activeToolId(): string | null {
    return this.active?.id ?? null;
  }

  setActive(id: string | null): void {
    const next = id === null ? null : this.toolsById.get(id);
    if (next === undefined) throw new Error(`未注册的工具：${id}`);
    if (next === this.active) return;
    this.active?.deactivate();
    this.active = next;
    this.active?.activate(this.context);
    this.notify();
  }

  /** 工具列表或当前工具变化时回调；返回取消订阅函数。 */
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** 光标处的地面坐标（core，光标射线与地面的交点）；光标不在画布上时为 null。 */
  get cursorGround(): Vec2 | null {
    return this.cursor;
  }

  /** 屏幕坐标（相对画布左上角，CSS 像素）→ 射线与高程 elevation 水平面的交点（core 坐标）。 */
  pickGround(screenX: number, screenY: number, elevation: number): Vec2 | null {
    const hit = this.opts.camera.pickGroundThree(screenX, screenY, elevationToThreeY(elevation));
    return hit ? fromThreeXY(hit) : null;
  }

  /** 屏幕坐标 → 光标射线与"离地 height 的曲面"的交点（core 坐标）。 */
  pickAboveGround(screenX: number, screenY: number, height: number): Vec2 | null {
    const hit = this.opts.camera.pickAboveGround(screenX, screenY, height);
    return hit ? { x: hit.x, y: hit.y } : null;
  }

  update(dt: number): void {
    this.active?.update?.(dt);
    this.opts.surface.style.cursor = this.active?.cursor?.() ?? '';
  }

  /**
   * 相机更新之后调用：相机动了而指针没动时，光标下的地面点已经变了，
   * 合成一次移动事件，让工具预览跟手、状态栏坐标也随之更新。
   */
  syncPointerToCamera(): void {
    const m = this.opts.camera.camera.matrixWorld;
    if (m.equals(this.lastCameraMatrix)) return;
    this.lastCameraMatrix.copy(m);
    this.resendPointer();
  }

  /** 用最后一次指针位置合成一次移动事件。 */
  private resendPointer(): void {
    const p = this.lastPointer;
    if (!p) return;
    const ground = this.pickAboveGround(p.x, p.y, 0);
    this.cursor = ground;
    this.active?.onPointerMove?.({
      screenX: p.x,
      screenY: p.y,
      ground,
      button: -1,
      shiftKey: p.shiftKey,
      ctrlKey: p.ctrlKey,
      altKey: p.altKey,
    });
  }

  dispose(): void {
    this.setActive(null);
    for (const d of this.disposers) d();
    this.disposers.length = 0;
    this.listeners.clear();
  }

  // ---------- 输入 ----------

  private attachListeners(): void {
    const el = this.opts.surface;
    const on = <K extends keyof HTMLElementEventMap>(
      target: HTMLElement,
      type: K,
      fn: (e: HTMLElementEventMap[K]) => void,
      options?: AddEventListenerOptions,
    ): void => {
      target.addEventListener(type, fn, options);
      this.disposers.push(() => target.removeEventListener(type, fn, options));
    };
    const onWindow = <K extends keyof WindowEventMap>(
      type: K,
      fn: (e: WindowEventMap[K]) => void,
    ): void => {
      window.addEventListener(type, fn);
      this.disposers.push(() => window.removeEventListener(type, fn));
    };

    on(el, 'pointerdown', (e) => this.onButtonChange(e));
    on(el, 'pointerup', (e) => this.onButtonChange(e));
    on(el, 'pointermove', (e) => this.onPointerMove(e));
    on(el, 'pointerleave', () => {
      if (this.pressedButtons === 0) {
        this.cursor = null;
        this.lastPointer = null;
      }
    });
    on(el, 'pointercancel', (e) => this.resetPointer(e));
    on(el, 'lostpointercapture', (e) => this.resetPointer(e));
    on(el, 'contextmenu', (e) => e.preventDefault());
    on(el, 'wheel', (e) => this.onWheel(e), { passive: false });
    // 中键按下时浏览器会进入自动滚动模式，要拦掉
    on(el, 'auxclick', (e) => e.preventDefault());
    on(el, 'mousedown', (e) => {
      if (e.button === 1) e.preventDefault();
    });

    onWindow('keydown', (e) => this.onKeyDown(e));
    onWindow('keyup', (e) => {
      if (e.key === 'Alt') this.setAlt(false);
      this.opts.camera.onKeyUp(e);
    });
    onWindow('blur', () => {
      // Alt+Tab 切走时收不到 Alt 的松开事件
      this.setAlt(false);
      this.opts.camera.releaseAllKeys();
    });
  }

  private onWheel(e: WheelEvent): void {
    // 也拦掉捏合时浏览器自带的页面缩放
    e.preventDefault();
    if (this.active?.onWheel?.(e)) return;
    const action = wheelAction(e, this.wheelDevice(e));
    const cam = this.opts.camera;
    if (action.kind === 'zoom') {
      const p = this.localPoint(e);
      cam.zoomAt(p.x, p.y, action.deltaPx);
    } else if (action.kind === 'pan') {
      cam.panByPixels(action.dx, action.dy);
    } else {
      cam.rotateByPixels(action.dx, action.dy);
    }
  }

  private wheelDevice(e: WheelEvent): WheelDevice {
    const mode = this.opts.getScrollMode?.() ?? 'auto';
    if (mode !== 'auto') return mode;
    // 带 ctrlKey 的一律缩放，与来源无关；也不记入手势，免得按住 Ctrl 转鼠标滚轮改变来源判断
    if (e.ctrlKey) return 'trackpad';
    const sample = { deltaX: e.deltaX, deltaY: e.deltaY, deltaMode: e.deltaMode, ctrlKey: e.ctrlKey, time: e.timeStamp };
    const device = detectWheelDevice(sample, this.wheelMemory);
    if (device !== this.wheelMemory?.device) this.opts.onWheelDeviceDetected?.(device);
    this.wheelMemory = { device, time: e.timeStamp };
    return device;
  }

  private localPoint(e: MouseEvent): { x: number; y: number } {
    const r = this.opts.surface.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private toToolEvent(e: PointerEvent, x: number, y: number): ToolPointerEvent {
    return {
      screenX: x,
      screenY: y,
      ground: this.pickAboveGround(x, y, 0),
      button: e.button,
      shiftKey: e.shiftKey,
      ctrlKey: e.ctrlKey,
      altKey: e.altKey,
    };
  }

  /**
   * 处理按钮按下/松开。另一个按钮已经按着时再按下，浏览器只发 pointermove（button ≠ -1），
   * 所以 pointermove 里也会走到这里。
   */
  private onButtonChange(e: PointerEvent): void {
    const bit = BUTTON_BITS[e.button];
    if (bit === undefined) return;
    const wasDown = (this.pressedButtons & bit) !== 0;
    const isDown = (e.buttons & bit) !== 0;
    if (wasDown === isDown) return;
    const { x, y } = this.localPoint(e);
    this.lastX = x;
    this.lastY = y;

    if (isDown) {
      this.pressedButtons |= bit;
      // 拖出画布（甚至窗口）时仍能收到移动和松开；指针已失效时会抛错，忽略即可
      try {
        this.opts.surface.setPointerCapture(e.pointerId);
      } catch {
        /* 无需处理 */
      }
      if (e.button === 0) {
        this.active?.onPointerDown?.(this.toToolEvent(e, x, y));
      } else if (e.button === 1) {
        e.preventDefault();
      } else if (e.button === 2) {
        this.rightStartX = x;
        this.rightStartY = y;
        this.rightDragging = false;
      }
    } else {
      this.pressedButtons &= ~bit;
      if (e.button === 0) {
        this.active?.onPointerUp?.(this.toToolEvent(e, x, y));
      } else if (e.button === 2 && !this.rightDragging) {
        this.active?.onCancel?.();
      }
      if (this.pressedButtons === 0 && this.opts.surface.hasPointerCapture(e.pointerId)) {
        this.opts.surface.releasePointerCapture(e.pointerId);
      }
    }
  }

  private onPointerMove(e: PointerEvent): void {
    if (e.button !== -1) this.onButtonChange(e);
    const { x, y } = this.localPoint(e);
    const dx = x - this.lastX;
    const dy = y - this.lastY;
    this.lastX = x;
    this.lastY = y;

    if (this.pressedButtons & 4) {
      this.opts.camera.rotateByPixels(dx, dy);
    }
    if (this.pressedButtons & 2) {
      if (this.rightDragging) {
        this.opts.camera.panByPixels(dx, dy);
      } else if (Math.hypot(x - this.rightStartX, y - this.rightStartY) >= RIGHT_CLICK_SLOP_PX) {
        // 超过阈值才开始平移，并补上阈值内累积的位移，免得单击时画面抖一下
        this.rightDragging = true;
        this.opts.camera.panByPixels(x - this.rightStartX, y - this.rightStartY);
      }
    }

    const ev = this.toToolEvent(e, x, y);
    this.cursor = ev.ground;
    this.lastPointer = { x, y, shiftKey: e.shiftKey, ctrlKey: e.ctrlKey, altKey: e.altKey };
    this.active?.onPointerMove?.(ev);
  }

  private resetPointer(e: PointerEvent): void {
    // 捕获丢失（如切出窗口）时清掉按钮状态，但不把它当成右键单击
    if (e.type === 'lostpointercapture' && this.pressedButtons === 0) return;
    this.pressedButtons = 0;
    this.rightDragging = false;
    this.active?.onPointerCancel?.();
  }

  /** Alt 按下 / 松开时指针不一定在动，补发一次移动事件，让工具立即切换自由放置。 */
  private setAlt(alt: boolean): void {
    const p = this.lastPointer;
    if (!p || p.altKey === alt) return;
    this.lastPointer = { ...p, altKey: alt };
    this.resendPointer();
  }

  private onKeyDown(e: KeyboardEvent): void {
    if (isTextInput(e.target)) return;
    if (e.key === 'Alt') {
      // 不让浏览器把焦点移到菜单栏
      e.preventDefault();
      this.setAlt(true);
      return;
    }

    if (this.active?.onKeyDown?.(e)) {
      e.preventDefault();
      return;
    }

    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.code === 'KeyZ') {
      e.preventDefault();
      if (e.shiftKey) this.opts.onRedo();
      else this.opts.onUndo();
      return;
    }
    if (mod && e.code === 'KeyY') {
      e.preventDefault();
      this.opts.onRedo();
      return;
    }
    if (e.code === 'Escape') {
      // 先记下是不是浏览：其他工具的 onCancel 会同步切回浏览，不能把这次 Esc 再算成空闲
      const wasBrowse = this.active?.id === 'browse';
      const handled = this.active?.onCancel?.();
      if (wasBrowse && handled !== true) this.opts.onIdleEscape?.();
      return;
    }
    if (!mod && !e.altKey && this.opts.onShortcut?.(e)) {
      e.preventDefault();
      return;
    }

    if (this.opts.camera.onKeyDown(e)) e.preventDefault();
  }

  private notify(): void {
    for (const l of this.listeners) l();
  }
}

function isTextInput(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
}
