import type { Group } from 'three';
import type { Vec2 } from '../core/math/types';

// 工具接口：ToolManager（M1-B）和具体工具（M1-C 起）之间的约定。

export interface ToolPointerEvent {
  readonly screenX: number;
  readonly screenY: number;
  /** 光标射线与地面（路网的 Ground）的交点；没有交点时为 null。其他高度用 ToolContext.pickGround、pickAboveGround。 */
  readonly ground: Vec2 | null;
  /** 0 = 左键，1 = 中键，2 = 右键 */
  readonly button: number;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}

export interface ToolContext {
  /** 屏幕坐标 → 光标射线与水平面 z = elevation（绝对高程）的交点。用于在某个路口、某条路的高度上拾取。 */
  pickGround(screenX: number, screenY: number, elevation: number): Vec2 | null;
  /** 屏幕坐标 → 光标射线与"离地 height 的曲面"的交点（平地时就是水平面）。用于按离地高度放东西。 */
  pickAboveGround(screenX: number, screenY: number, height: number): Vec2 | null;
  /** 工具可以把预览对象（虚影、吸附标记等）放进这个组；工具停用时必须清空自己放的东西。 */
  readonly overlay: Group;
}

export interface Tool {
  readonly id: string;
  activate(ctx: ToolContext): void;
  deactivate(): void;
  /** 指针在 UI 面板上时不会收到事件。右键拖动属于相机，不会传给工具。 */
  onPointerDown?(e: ToolPointerEvent): void;
  onPointerMove?(e: ToolPointerEvent): void;
  onPointerUp?(e: ToolPointerEvent): void;
  /** 指针被浏览器取消或丢失捕获（如切出窗口），按下的状态作废：松开事件不会再来。 */
  onPointerCancel?(): void;
  /** 没按键时指针移出画布（移到面板上）：光标旁的提示要收起。 */
  onPointerLeave?(): void;
  /** 右键单击（没有拖动）或按 Esc。返回 true 表示取消了一项东西（选中、拖动等），浏览工具靠它判断 Esc 是否该打开菜单。 */
  onCancel?(): boolean | void;
  /** 返回 true 表示已处理，ToolManager 不再把这个按键交给其他处理者。 */
  onKeyDown?(e: KeyboardEvent): boolean;
  /** 滚轮。返回 true 表示已处理，相机不再缩放、平移。 */
  onWheel?(e: WheelEvent): boolean;
  /** 指针当前位置下的光标：'pointer' 能点，'grab' 能拖，null 为默认。ToolManager 每帧读取并设到画布上。 */
  cursor?(): 'pointer' | 'grab' | null;
  /** 每帧调用一次。 */
  update?(dtSeconds: number): void;
}
