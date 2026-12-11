import { describe, expect, it } from 'vitest';
import { BrowseTool } from './BrowseTool';
import type { EditorContext } from './EditorContext';

function setup(infoViewOpen: boolean) {
  const calls: string[] = [];
  const editor = {
    infoViewOpen,
    vehicles: {
      pickAt: () => {
        calls.push('pickAt');
        return true;
      },
      pickVehicleAt: () => {
        calls.push('pickVehicleAt');
        return true;
      },
      hasSelection: false,
      clear() {},
    },
  } as unknown as EditorContext;
  const tool = new BrowseTool(editor);
  const event = { screenX: 0, screenY: 0, ground: { x: 0, y: 0 }, button: 0, shiftKey: false, altKey: false };
  return { calls, click: () => tool.onPointerDown(event) };
}

describe('浏览工具点地图', () => {
  it('信息视图打开：先点车，没点到车再看路口、路段的统计', () => {
    const t = setup(true);
    t.click();
    expect(t.calls).toEqual(['pickAt']);
  });

  it('信息视图关着：只点车，点路和路口没有反应', () => {
    const t = setup(false);
    t.click();
    expect(t.calls).toEqual(['pickVehicleAt']);
  });
});
