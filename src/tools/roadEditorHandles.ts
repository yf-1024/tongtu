import { isSpeedStepNode } from "../core/network/mergeSpeedStep";
import { distance } from "../core/math/vec";
import { chainRedrawBlocker, chainVertex, type ChainVertex } from "../core/network/redrawChain";
import { rampLaneEnd } from "../core/network/rampLane";
import type { RoadChain } from "../core/network/roadChain";
import type { NodeId } from "../core/network/types";
import type { Handle } from "./ChainHandles";
import { type ChainHandle, HEIGHT_HANDLE_SIDE } from "./roadEditorTypes";
import type { RoadEditorState } from "./roadEditorState";

/** 选中的路链上要画的全部手柄：节点、变速车道自由端、高度、交点、弯点。 */
export function handleList(s: RoadEditorState, chain: RoadChain): ChainHandle[] {
  const first = chain.nodes[0]!;
  const last = chain.nodes[chain.nodes.length - 1]!;
  const list: (Handle & { via?: number; node?: NodeId; vertex?: boolean })[] = [];
  const dragNode = s.drag?.kind === "node" ? s.drag : null;
  for (const id of [first, last]) {
    const active =
      dragNode?.id === id ||
      (s.selection?.kind === "node" && s.selection.id === id);
    list.push({
      kind: "node",
      position:
        dragNode?.id === id ? dragNode.position : s.nodePosition(id),
      elevation: s.nodeElevation(id),
      active,
      node: id,
    });
  }
  // 选中的是路链中间的节点（在纵断面图上点的变坡点）：也画出它的手柄
  if (
    s.selection?.kind === "node" &&
    !list.some((h) => h.node === (s.selection as { id: NodeId }).id) &&
    chain.nodes.includes(s.selection.id)
  ) {
    const id = s.selection.id;
    list.push({
      kind: "node",
      position: s.nodePosition(id),
      elevation: s.nodeElevation(id),
      active: true,
      node: id,
    });
  }
  // 逐级限速切出的点：看得见，可拖、可删
  for (const id of chain.nodes.slice(1, -1)) {
    if (list.some((h) => h.node === id) || !isSpeedStepNode(s.editor.network, id)) continue;
    const active = dragNode?.id === id || (s.selection?.kind === "node" && s.selection.id === id);
    list.push({
      kind: "node",
      position: dragNode?.id === id ? dragNode.position : s.nodePosition(id),
      elevation: s.nodeElevation(id),
      active,
      node: id,
    });
  }
  for (const id of [first, last]) {
    const lane = s.drag?.kind === "lane" && s.drag.id === id ? s.drag : null;
    const end = rampLaneEnd(s.editor.network, id);
    if (!end || (s.drag && !lane)) continue;
    list.push({
      kind: "lane",
      position: lane ? lane.position : end.position,
      elevation: end.elevation,
      active: !!lane,
      node: id,
    });
  }
  const height = heightHandle(s, chain);
  if (height) list.push(height);
  const vias = s.currentVias();
  const mid = (s.nodeElevation(first) + s.nodeElevation(last)) / 2;
  const cv = !s.drag || s.drag.kind === "vertex" ? vertexInfo(s, chain) : null;
  if (cv) {
    const drag = s.drag?.kind === "vertex" ? s.drag : null;
    list.push({ kind: "vertex", position: drag ? drag.position : cv.vertex, elevation: mid, active: !!drag, vertex: true });
  }
  vias.forEach((p, i) => {
    const active =
      (s.drag?.kind === "via" && s.drag.index === i) ||
      (s.selection?.kind === "via" && s.selection.index === i);
    list.push({ kind: "via", position: p, elevation: mid, active, via: i });
  });
  return list;
}

/** 选中节点（或正拖它的高度）时，节点旁竖立的高度把手：放在路链在这个节点处的左侧 HEIGHT_HANDLE_SIDE 米，不与节点手柄重叠。 */
export function heightHandle(s: RoadEditorState, chain: RoadChain): (Handle & { node: NodeId }) | null {
  const d = s.drag;
  if (d && d.kind !== "height") return null;
  const id = d?.kind === "height" ? d.id : s.selection?.kind === "node" ? s.selection.id : null;
  if (id === null) return null;
  const k = chain.nodes.indexOf(id);
  if (k < 0) return null;
  const p = s.nodePosition(id);
  const toward = s.nodePosition(chain.nodes[k + 1] ?? chain.nodes[k - 1]!);
  const len = distance(p, toward) || 1;
  // 朝向相邻节点的方向转 90°（左侧）
  const side = { x: -(toward.y - p.y) / len, y: (toward.x - p.x) / len };
  return {
    kind: "height",
    position: { x: p.x + side.x * HEIGHT_HANDLE_SIDE, y: p.y + side.y * HEIGHT_HANDLE_SIDE },
    elevation: d?.kind === "height" ? d.elevation : s.nodeElevation(id),
    active: d?.kind === "height",
    node: id,
  };
}

/** 交点手柄的信息：路链没有弯点、不是匝道、没被拦下、形状是直线—单圆弧—直线，且至少一端没锁切向（两端都锁时交点固定）。 */
export function vertexInfo(s: RoadEditorState, chain: RoadChain): ChainVertex | null {
  if (s.vias.length > 0 || s.rampInfo()) return null;
  const net = s.editor.network;
  if (chainRedrawBlocker(net, chain)) return null;
  if (chain.nodes[0] === chain.nodes[chain.nodes.length - 1]) return null;
  const cv = chainVertex(net, chain);
  return cv && !(cv.lockStart && cv.lockEnd) ? cv : null;
}
