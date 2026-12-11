/** 镜头避让（ViewReveal）和浮动标签（FloatingLabel）共用的界面遮挡范围。 */

/** 挡住画面的底部界面：道路子面板、下方面板、时间条、操作提示条和工具条，以及开发者信息行。 */
export const BOTTOM_SELECTOR = '.tongtu-dock .tongtu-panel, .tongtu-dock .section-editor, .tongtu-dock .radial-bottom, .tongtu-dock .timeline-bar, .tongtu-dock .profile, .tongtu-dock .ui-toolbar, .tongtu-dock .ui-hint, .tongtu-dock .tongtu-dev-info';

/** 挡住画面的右侧界面：交通面板、路口面板。 */
export const SIDE_SELECTOR = '.tongtu-side .traffic-panel, .tongtu-side .junction-panel';

/** 顶部挡住画面的界面：右上路况条和菜单按钮。浮动标签放在光标上方时避开它们。 */
export const TOP_SELECTOR = '.tongtu-traffic-bar, .menu-button';

/** 窄窗口里右侧面板贴在底部，和底部界面一起算遮挡。 */
export const NARROW_BLOCKER_SELECTOR = `${BOTTOM_SELECTOR}, ${SIDE_SELECTOR}`;

/** 与 ui.css 的 max-width: 640px 一致（像素）。 */
export const NARROW_WIDTH = 640;

/** 选择器命中的、有尺寸的界面范围（页面 CSS 像素）；浮动标签和镜头避让共用同一套"什么算挡住画面"。 */
export function uiRects(selector: string, root: ParentNode = document): DOMRect[] {
  return [...root.querySelectorAll(selector)]
    .map((e) => e.getBoundingClientRect())
    .filter((r) => r.width > 0 && r.height > 0);
}
