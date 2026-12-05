import { describe, expect, it } from 'vitest';
import { showsGroundGrid } from './groundGrid';

describe('地面网格显示', () => {
  it('建造工具显示：道路及其子工具立交、替换', () => {
    for (const id of ['road', 'interchange', 'replace']) expect(showsGroundGrid(id)).toBe(true);
  });

  it('浏览、编辑、拆除、交通不显示', () => {
    for (const id of ['browse', 'edit', 'bulldoze', 'traffic']) expect(showsGroundGrid(id)).toBe(false);
  });

  it('没有当前工具时不显示', () => {
    expect(showsGroundGrid(null)).toBe(false);
  });
});
