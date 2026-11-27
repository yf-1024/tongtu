// 步行网络：车道图的一节（LaneGraph.walk），由车道图编译一起生成（docs/modules/walk-network.md）。
// 边是双向的，存一次；方向（from → to）只决定点的排列和弧长从哪端量起。
// 边编号：先是全部路段人行道边（路段 id 升序，路段内先左后右），再是全部节点上的边（节点 id 升序）。
// 顶点编号：节点 id 升序；节点内先是各横道两端的路缘点（按横道顺序，每条先右后左），再按转角顺序放转角上的顶点（A、a、b、B 中有的，按这个顺序）。

/** 路段人行道：沿人行道中线，从路段 start 端到 end 端。 */
export const WALK_SIDEWALK = 0;
/** 路口转角、2 条臂的节点、断头上把人行道和横道端连起来的边。 */
export const WALK_CORNER = 1;
/** 人行横道：从横穿的臂右侧路缘到左侧路缘（面向离开节点的方向看）。 */
export const WALK_CROSSWALK = 2;

export interface WalkGraph {
  readonly vertexCount: number;
  /** 每个顶点 3 个数：x, y, z。 */
  readonly vertexPoints: Float64Array;
  /** 第 v 个顶点连着的边：vertexEdges[vertexEdgeStart[v]] …（CSR，长度 vertexCount + 1），按边编号升序。 */
  readonly vertexEdgeStart: Uint32Array;
  readonly vertexEdges: Int32Array;

  readonly edgeCount: number;
  /** WALK_*。 */
  readonly edgeKind: Uint8Array;
  /** 两端的顶点；点从 from 排到 to。 */
  readonly edgeFrom: Int32Array;
  readonly edgeTo: Int32Array;
  /** 路径三维长度（米）。 */
  readonly edgeLength: Float64Array;
  /**
   * 有效宽度（米）。人行道：人行道宽减 0.5 m（GB 55011 第 3.4.5 条的有效宽度扣除）；
   * 转角：两侧人行道有效宽度的较小者（只有一侧有人行道时取那一侧）；横道：横道宽（沿臂方向）。
   */
  readonly edgeWidth: Float64Array;
  /** 人行道：所在路段 id；横道：横穿的路段 id；转角：转角挨着其左侧的那条臂（转角 c 的臂 c，见 walkPart.ts）的路段 id。 */
  readonly edgeSegment: Int32Array;
  /** 转角、横道：所在节点 id；人行道为 -1。 */
  readonly edgeNode: Int32Array;
  /** 横道：车道图的横道编号（LaneGraph.crosswalk*）；其余为 -1。 */
  readonly edgeCrosswalk: Int32Array;
  /** 第 e 条边的点是 pointStart[e] … pointStart[e+1]-1；布局同 LaneGraph.points、pointS。 */
  readonly pointStart: Uint32Array;
  readonly points: Float64Array;
  readonly pointS: Float64Array;
  /** 每条边的稳定键（walkPart.ts），跨次编译不变。 */
  readonly keys: readonly string[];
}
