/**
 * 显示地面网格的工具：操作栏“建造”一类的道路及其子工具（立交、替换），它们要把东西放到地面上对位。
 * 浏览、编辑、拆除、交通工具不看网格。
 */
const GRID_TOOL_IDS: ReadonlySet<string> = new Set(['road', 'interchange', 'replace']);

/** 当前工具下是否显示地面网格（`Ground.setGridVisible`）。 */
export function showsGroundGrid(toolId: string | null): boolean {
  return toolId !== null && GRID_TOOL_IDS.has(toolId);
}
