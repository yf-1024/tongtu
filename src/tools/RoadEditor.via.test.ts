import { Group } from 'three';
import { describe, expect, it } from 'vitest';
import type { Changeset } from '../core/commands/Changeset';
import { GeometryCache } from '../core/geometry/GeometryCache';
import type { Vec2 } from '../core/math/types';
import { distance } from '../core/math/vec';
import { RoadNetwork } from '../core/network/RoadNetwork';
import { chainBeziers, findRoadChain } from '../core/network/roadChain';
import { addRoad, v } from '../core/testing/scenarios';
import type { EditorContext } from './EditorContext';
import { RoadEditor } from './RoadEditor';
import type { ToolPointerEvent } from './Tool';

// 点选编辑的加弯点：路面上没有常驻的"可新增弯点"小方框，选中路后按 V 在光标处加一个弯点。

function setup() {
  const net = new RoadNetwork();
  addRoad(net, v(0, 0), v(400, 0), { cs: 'local-2' });
  const seed = net.segmentIds()[0]!;
  let revision = 0;
  const labels: string[] = [];
  const notes: string[] = [];
  const editor = {
    network: net,
    geometry: new GeometryCache(net),
    get revision() {
      return revision;
    },
    execute(label: string, cs: Changeset) {
      net.applyChangeset(cs, 'forward');
      labels.push(label);
      revision++;
    },
    notify(text: string, tone?: string) {
      notes.push(`${tone ?? 'info'}:${text}`);
    },
    pickRoad: () => ({ kind: 'segment', id: seed }),
    showProfile() {},
    showLabel() {},
    hideLabel() {},
    setHint() {},
    reveal() {},
  } as unknown as EditorContext;
  const tool = new RoadEditor(editor, () => {});
  tool.activate({ overlay: new Group(), pickGround: (x, y) => ({ x, y }), pickAboveGround: (x, y) => ({ x, y }) });
  tool.select(seed);
  const ev = (p: Vec2) =>
    ({ button: 0, screenX: p.x, screenY: p.y, ground: null, shiftKey: false, ctrlKey: false, altKey: false }) as ToolPointerEvent;
  const key = (code: string, mods: Partial<Pick<KeyboardEvent, 'ctrlKey' | 'metaKey' | 'altKey' | 'repeat'>> = {}) =>
    tool.onKeyDown({ code, key: code, ctrlKey: false, metaKey: false, altKey: false, repeat: false, ...mods } as KeyboardEvent);
  const drag = (from: Vec2, to: Vec2) => {
    tool.onPointerDown(ev(from));
    tool.onPointerMove(ev(to));
    tool.update();
    tool.onPointerUp(ev(to));
  };
  /** 路链沿方向的贝塞尔。 */
  const pieces = () => chainBeziers(net, findRoadChain(net, seed)!);
  return { net, tool, seed, labels, notes, ev, key, drag, pieces };
}

describe('点选编辑：加弯点（V 键）', () => {
  it('光标在路面上时按 V 加一个弯点，加完选中它，可以直接拖', () => {
    const t = setup();
    t.tool.onPointerMove(t.ev(v(250, 0)));
    expect(t.key('KeyV')).toBe(true);
    expect(t.labels).toEqual(['新增弯点']);
    // 新弯点画在光标吸附到的中心线上
    expect(t.tool.hitsHandle(t.ev(v(250, 0)))).toBe(true);
    t.drag(v(250, 0), v(250, 60));
    expect(t.labels).toEqual(['新增弯点', '重画道路']);
    // 重画后的路链经过拖到的位置
    expect(t.pieces().some((bz) => distance(bz.p0, v(250, 60)) < 1e-6 || distance(bz.p3, v(250, 60)) < 1e-6)).toBe(true);
  });

  it('路面上没有常驻的加弯点小方框，拖那里只是点选、不加弯点', () => {
    const t = setup();
    t.tool.onPointerMove(t.ev(v(200, 0)));
    // 以前固定在路链中点的"可新增弯点"小方框
    expect(t.tool.hitsHandle(t.ev(v(200, 0)))).toBe(false);
    t.drag(v(200, 0), v(220, 50));
    expect(t.labels).toEqual([]);
    expect(t.pieces()).toHaveLength(1);
  });

  it('Ctrl+V 不算加弯点，不抢浏览器快捷键', () => {
    const t = setup();
    t.tool.onPointerMove(t.ev(v(200, 0)));
    expect(t.key('KeyV', { ctrlKey: true })).toBe(false);
    expect(t.labels).toEqual([]);
  });

  it('光标离路口太近时按 V 只提示，不加弯点', () => {
    const t = setup();
    t.tool.onPointerMove(t.ev(v(2, 0)));
    expect(t.key('KeyV')).toBe(true);
    expect(t.labels).toEqual([]);
    expect(t.notes).toContain('info:弯点要离路的两端至少 8 m');
  });

  it('已经有弯点时，新弯点按路链顺序插进去', () => {
    const t = setup();
    t.tool.onPointerMove(t.ev(v(300, 0)));
    t.key('KeyV');
    t.tool.onPointerMove(t.ev(v(100, 0)));
    t.key('KeyV');
    const vias = (t.tool as unknown as { s: { vias: Vec2[] } }).s.vias;
    expect(vias.map((p) => Math.round(p.x))).toEqual([100, 300]);
  });

  it('弯点最多 4 个，按 V 只提示、不再提交', () => {
    const t = setup();
    for (const x of [80, 140, 200, 320]) {
      t.tool.onPointerMove(t.ev(v(x, 0)));
      t.key('KeyV');
    }
    expect(t.labels).toEqual(['新增弯点', '新增弯点', '新增弯点', '新增弯点']);
    t.tool.onPointerMove(t.ev(v(260, 0)));
    expect(t.key('KeyV')).toBe(true);
    expect(t.labels).toHaveLength(4);
    expect(t.notes).toContain('info:最多 4 个弯点');
  });
});
